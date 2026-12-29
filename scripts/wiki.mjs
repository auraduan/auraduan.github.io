import fs from 'node:fs';
import path, { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createMarkdownProcessor, parseFrontmatter } from '@astrojs/markdown-remark';
import remarkMath from 'remark-math';

const root = fileURLToPath(new URL('../', import.meta.url));
const noteDir = 'src/content/wiki';
const assetDir = 'public/wiki-assets';
const manifest = 'wiki.manifest.json';
const fail = message => { throw new Error(message); };
const key = s => s.normalize('NFC').toLowerCase();
const digest = (file, data) => createHash('sha256').update(
  file.startsWith(noteDir + '/') ? data.toString().replaceAll('\r\n', '\n') : data
).digest('hex');
const within = (p, dir) => p === dir || p.startsWith(dir + '/');
const safe = name => typeof name === 'string' && name.length && !/[\\:#?%|\[\]\x00-\x1f]/.test(name)
  && name.split('/').every(part => part && !part.startsWith('.') && !/[. ]$/.test(part));

function list(dir, source = false, prefix = '') {
  const out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (source && item.name.startsWith('.')) continue;
    const name = prefix + item.name;
    if (item.isSymbolicLink()) fail('发现符号链接或目录联接，已停止。');
    if (item.isDirectory()) out.push(...list(path.join(dir,item.name), source, name + '/'));
    else if (item.isFile()) out.push(name);
    else fail('不支持的文件类型。');
  }
  return out;
}

// 只接收精确的库内路径。排除规则覆盖目录授权和单文件授权。
function validate(cfg) {
  const fields = ['includeDirectories','includeNotes','includeAttachments','exclude'];
  if (!cfg || typeof cfg.vault !== 'string' || !path.isAbsolute(cfg.vault)
      || Object.keys(cfg).some(k => k !== 'vault' && !fields.includes(k))) fail('请检查本地配置字段及库的绝对路径。');
  for (const k of fields) if (!Array.isArray(cfg[k]) || cfg[k].some(p => !safe(p))) fail('路径配置无效：' + k);
}

const sensitive = /(?:-----BEGIN [\w ]*PRIVATE KEY-----|github_pat_|gh[pousr]_[\w]{15,}|sk-[\w-]{16,}|AKIA[A-Z0-9]{16}|(?:password|api[_-]?key|token|密码|口令|密钥)\s*[:=：]\s*\S|\b[A-Z]:[\\/]|file:\/\/|obsidian:\/\/|\/(?:home|Users)\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|1[3-9]\d{9}\b|<!--|%%|<script\b)/i;
const clean = s => { if (sensitive.test(s)) fail('可能包含敏感信息、私有注释或本地路径。'); };

async function parseNote(raw) {
  const { content, frontmatter } = parseFrontmatter(raw.replace(/^\uFEFF/, ''));
  if ([frontmatter.title, frontmatter.type, frontmatter.category, frontmatter.tags]
      .flat().some(v => typeof v === 'string' && v.includes('随笔'))) return null;
  if (('publish' in frontmatter && frontmatter.publish !== true)
      || ('private' in frontmatter && frontmatter.private !== false)
      || ('draft' in frontmatter && frontmatter.draft !== false))
    fail('笔记元数据禁止公开，请加入排除清单。');
  const title = frontmatter.title;
  if (title !== undefined && (typeof title !== 'string' || /[\r\n]/.test(title))) fail('标题格式无效。');
  clean(content + '\n' + (title || ''));
  const refs = [];
  function inspect(node) {
    if (['html','definition','linkReference','imageReference'].includes(node.type)) fail('不接受原始 HTML 或引用式链接。');
    if (node.type === 'link' || node.type === 'image') {
      if (node.type === 'link' && /^https?:\/\//i.test(node.url)) {
        const external = new URL(node.url);
        if (external.username || external.password || /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(external.hostname)) fail('不允许凭据和内网地址。');
        clean(decodeURIComponent(node.url));
        return;
      }
      const label = node.alt || node.children?.map(n => n.value || '').join('') || '';
      refs.push({ start: node.position.start.offset, end: node.position.end.offset,
        target: decodeURIComponent(node.url), label, embed: node.type === 'image', markdown: true });
      return;
    }
    if (node.type === 'text') {
      const start = node.position.start.offset;
      const text = content.slice(start, node.position.end.offset);
      const re = /(!?)\[\[([^\[\]\n]+)\]\]/g;
      for (const m of text.matchAll(re)) {
        const [target,label = ''] = m[2].split('|').map(s => s.trim());
        refs.push({ start: start + m.index, end: start + m.index + m[0].length, target, label, embed: !!m[1] });
      }
      if (/\[\[|\]\]/.test(text.replace(re,''))) fail('无法解析的双链。');
    }
    node.children?.forEach(inspect);
  }
  const md = await createMarkdownProcessor({ syntaxHighlight: false, remarkPlugins: [remarkMath, () => inspect] });
  const { metadata } = await md.render(content);
  return { content, title, refs, headings: metadata.headings.map(h => key(h.text.replaceAll('\u2009',''))) };
}

export async function collect(cfg, base = root) {
  validate(cfg);
  const vault = fs.realpathSync(cfg.vault);
  const blog = fs.realpathSync(base);
  const inside = (a,b) => { const r = path.relative(a,b); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };
  if (inside(vault,blog) || inside(blog,vault)) fail('博客与知识库必须相互独立。');
  const files = list(vault,true);
  const lookup = new Map(files.map(f => [key(f),f]));
  if (lookup.size !== files.length) fail('库内存在路径大小写或规范化冲突。');
  const excluded = f => f.includes('随笔') || cfg.exclude.some(p => within(key(f), key(p)));
  const selected = files.filter(f => f.endsWith('.md') && !excluded(f)
    && (cfg.includeNotes.includes(f) || cfg.includeDirectories.some(p => within(f,p))));
  const notes = new Map();
  const output = new Map();
  for (const f of selected) {
    if (!safe(f) || /(^|\/)(AGENTS|SKILL)\.md$/i.test(f)) fail('路径不兼容或包含管理文件。');
    clean(f);
    try {
      const note = await parseNote(fs.readFileSync(path.join(vault,f),'utf8'));
      if (note) notes.set(f,note);
    }
    catch { fail(f + ' 未通过隐私或格式检查，请检查元数据、注释、密钥、路径和链接。'); }
  }
  function resolve(from, ref) {
    const [part, anchor] = ref.target.split(/#(.*)/s);
    const name = part && !/\.(?:md|png|jpe?g|gif|webp|pdf|csv|txt)$/i.test(part) ? part + '.md' : part;
    const local = posix.join(posix.dirname(from), name);
    const candidates = files.filter(f => key(f).endsWith('/' + key(name)));
    const exact = lookup.get(key(name));
    const relative = lookup.get(key(local));
    const target = !part ? from : (ref.markdown || !name.includes('/') ? relative || exact : exact || relative)
      || (candidates.length === 1 ? candidates[0] : null);
    if (!target || !safe(target) || excluded(target)) fail('链接缺失、重名或指向排除项：' + from);
    const isNote = notes.has(target);
    if (isNote) {
      if (ref.embed) fail('暂不支持整篇嵌入：' + from);
      if (anchor && !notes.get(target).headings.includes(key(anchor))) fail('小节不存在：' + from);
    } else {
      if (!cfg.includeAttachments.includes(target) || !/\.(png|jpe?g|webp|gif|pdf|csv|txt)$/i.test(target)
          || anchor || (ref.embed && !/\.(png|jpe?g|webp|gif)$/i.test(target))) fail('目标未授权或附件格式不支持：' + from);
      clean(target);
      const data = fs.readFileSync(path.join(vault,target));
      if (/\.(txt|csv)$/i.test(target)) clean(data.toString('utf8'));
      else if (/^\s*(?:<|---)/.test(data.subarray(0,100).toString())) fail('附件格式与内容不符。');
      output.set(assetDir + '/' + target, data);
    }
    const label = ref.label || (part ? posix.basename(part).replace(/\.md$/i,'') : '') + (anchor ? '#' + anchor : '');
    if (/[\[\]|\r\n]/.test(label)) fail('链接标签无效：' + from);
    const dest = isNote ? target.slice(0,-3) : target;
    return (ref.embed ? '!' : '') + '[[' + dest + (anchor ? '#' + anchor : '') + '|' + label + ']]';
  }
  for (const [file,note] of notes) {
    let body = note.content;
    for (const ref of note.refs.reverse()) body = body.slice(0,ref.start) + resolve(file,ref) + body.slice(ref.end);
    // 保存源文件修改时间，避免构建机器或批量同步改变排序。
    const updatedAt = fs.statSync(path.join(vault,file)).mtime.toISOString();
    const header = '---\nupdatedAt: ' + JSON.stringify(updatedAt) + '\ntitle: ' + JSON.stringify(note.title || posix.basename(file,'.md')) + '\n---\n';
    output.set(noteDir + '/' + file, Buffer.from(header + body.replaceAll('\r\n','\n')));
  }
  return output;
}


// 仅替换清单完整匹配的受管目录，外部修改和未知文件都要求先人工核对。
export function reconcile(output, mode, base = root) {
  const file = p => path.join(base,p);
  const dirs = [noteDir,assetDir];
  for (const rel of [...dirs,manifest]) {
    let target = base;
    for (const part of rel.split('/')) {
      target = path.join(target,part);
      if (fs.lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink()) fail('输出路径不能包含符号链接。');
    }
  }
  const previous = JSON.parse(fs.readFileSync(file(manifest),'utf8'));
  const current = {};
  for (const dir of dirs) {
    if (!fs.existsSync(file(dir))) continue;
    for (const name of list(file(dir))) {
      const rel = dir + '/' + name;
      current[rel] = digest(rel,fs.readFileSync(file(rel)));
    }
  }
  const changes = (a,b) => [...new Set([...Object.keys(a),...Object.keys(b)])].sort().filter(k => a[k] !== b[k]);
  if (changes(previous,current).length) fail('输出与清单不符，已保留现有文件。');
  if (mode === 'verify') return 0;
  const next = {};
  for (const [rel,data] of [...output].sort(([a],[b]) => a.localeCompare(b))) {
    if (!safe(rel) || !dirs.some(d => rel.startsWith(d + '/'))) fail('非法输出位置。');
    next[rel] = digest(rel,data);
  }
  const diff = changes(current,next);
  for (const k of diff) console.log(!next[k] ? '移除' : !current[k] ? '新增' : '更新', k);
  console.log('公开文件 ' + output.size + '，变化 ' + diff.length);
  if (!diff.length || mode === 'preview') return diff.length;
  if (mode !== 'sync') fail('公开输出已过期，请核对预览并同步后重新构建。');
  const stage = fs.mkdtempSync(file('.wiki-stage-'));
  const swaps = [];
  let keep = false;
  try {
    for (const [rel,data] of output) {
      const dest = path.join(stage,rel);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,data);
    }
    fs.writeFileSync(path.join(stage,manifest),JSON.stringify(next,null,2) + '\n');
    for (const rel of [...dirs,manifest]) {
      const dest = file(rel);
      const old = path.join(stage,'old-' + swaps.length);
      const fresh = path.join(stage,rel);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      if (fs.existsSync(dest)) fs.renameSync(dest,old);
      swaps.push({dest,old,fresh});
      if (fs.existsSync(fresh)) fs.renameSync(fresh,dest);
    }
  } catch (err) {
    keep = true;
    for (const {dest,old,fresh} of swaps.reverse()) {
      if (fs.existsSync(dest)) fs.renameSync(dest,fresh);
      if (fs.existsSync(old)) fs.renameSync(old,dest);
    }
    keep = false;
    throw err;
  } finally {
    if (!keep) fs.rmSync(stage,{recursive:true,force:true});
  }
  return diff.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const mode = process.argv[2];
    if (mode === 'verify') {
      reconcile(null,mode);
      process.exit(0);
    }
    if (!['preview','sync','check'].includes(mode)) fail('未知命令。');
    if (!fs.existsSync(path.join(root,'wiki.local.json'))) fail('请从 wiki.example.json 创建 wiki.local.json 并填写库路径。');
    const cfg = JSON.parse(fs.readFileSync(path.join(root,'wiki.local.json'),'utf8'));
    reconcile(await collect(cfg),mode);
  } catch (e) {
    console.error('Wiki 检查停止：' + e.message);
    process.exitCode = 1;
  }
}
