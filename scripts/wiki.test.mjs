import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collect,reconcile } from './wiki.mjs';

function sandbox(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'wiki-test-'));
  t.after(() => fs.rmSync(tmp,{ recursive:true, force:true }));
  const vault = path.join(tmp,'vault');
  const base = path.join(tmp,'blog');
  fs.mkdirSync(base);
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(base,'wiki.manifest.json'),'{}');
  function put(name, text) {
    const f = path.join(vault,name);
    fs.mkdirSync(path.dirname(f),{ recursive:true });
    fs.writeFileSync(f,text);
    return f;
  }
  const cfg = { vault, includeDirectories:[], includeNotes:[], includeAttachments:[], exclude:[] };
  const run = async mode => reconcile(await collect(cfg,base),mode,base);
  return {cfg,base,put,run,read: () => collect(cfg,base)};
}

test('空授权、预览、增改、幂等、改名、删除与撤权', async t => {
  const {cfg,base,put,run} = sandbox(t);
  const file = put('01 甲/一.md','初稿');
  put('01 甲/隐藏/二.md','不公开');
  assert.equal(await run('check'),0);
  cfg.includeDirectories.push('01 甲');
  cfg.exclude.push('01 甲/隐藏');
  assert.equal(await run('preview'),1);
  assert(!fs.existsSync(path.join(base,'src')));
  await assert.rejects(run('check'),/过期/);
  assert.equal(await run('sync'),1);
  assert.equal(await run('sync'),0);
  put('01 甲/一.md','修订');
  assert.equal(await run('sync'),1);
  const moved = path.join(cfg.vault,'01 甲/三.md');
  fs.renameSync(file,moved);
  assert.equal(await run('sync'),2);
  cfg.includeDirectories = [];
  assert.equal(await run('sync'),1);
  cfg.includeNotes = ['01 甲/三.md'];
  assert.equal(await run('sync'),1);
  fs.unlinkSync(moved);
  assert.equal(await run('sync'),1);
  assert(!fs.existsSync(path.join(base,'src/content/wiki')));
});

test('同名路径、别名、标题、附件单独授权、私有元数据剥离和失效链接', async t => {
  const {cfg,put,read,run} = sandbox(t);
  const source = '---\ntitle: 自定义标题\nsecret: 私有标记\n---\n[[定义#示例|参考]] [说明](../乙/定义.md) ![[图.png|200]] [[数据.csv]]';
  const file = put('甲/文章.md',source);
  put('甲/定义.md','## 示例\n\n正文');
  put('乙/定义.md','## 其他');
  put('附件/图.png',Buffer.from('test'));
  put('附件/数据.csv','x,y');
  put('附件/孤立.txt','未引用');
  cfg.includeNotes.push('甲/文章.md');
  await assert.rejects(read(),/未授权/);
  cfg.includeDirectories = ['甲','乙'];
  await assert.rejects(read(),/未授权/);
  cfg.includeAttachments = ['附件/图.png','附件/数据.csv','附件/孤立.txt'];
  const out = await read();
  assert.equal(out.size,5);
  const doc = out.get('src/content/wiki/甲/文章.md').toString();
  for (const wanted of ['自定义标题','[[甲/定义#示例|参考]]','[[乙/定义|说明]]','![[附件/图.png|200]]']) assert(doc.includes(wanted),doc);
  assert(!doc.includes('私有标记'));
  assert.equal(await run('sync'),5);
  assert.equal(fs.readFileSync(file,'utf8'),source);
  cfg.exclude = ['附件'];
  await assert.rejects(read(),/排除/);
  cfg.exclude = [];
  put('甲/文章.md','[[定义#无此标题]]');
  await assert.rejects(read(),/小节/);
  put('甲/文章.md','只保留正文');
  assert.equal(await run('sync'),3);
});

test('隐私、重名、越界与输出保护', async t => {
  const {cfg,base,put,run,read} = sandbox(t);
  cfg.includeNotes = ['甲.md'];
  put('一/术语.md','正文'); put('二/术语.md','正文');
  for (const body of ['[[术语]]','[[不存在]]','%%隐私%%','token: secret','---\nprivate: true\n---\n正文','[内部](http://localhost:8080/)','![](file:///tmp/img)','<script>bad</script>']) {
    put('甲.md',body);
    await assert.rejects(read());
  }
  put('甲.md','正文 [外部](https://example.org/guide)');
  cfg.includeDirectories.push('..');
  await assert.rejects(read(),/路径/);
  cfg.includeDirectories = [];
  await run('sync');
  const dest = path.join(base,'src/content/wiki/甲.md');
  fs.writeFileSync(dest,'手工改动');
  cfg.includeNotes = [];
  await assert.rejects(run('sync'),/清单/);
  assert.equal(fs.readFileSync(dest,'utf8'),'手工改动');
});

test('随笔目录、文件名、标题和标签不进入 Wiki', async t => {
  const {cfg,put,read} = sandbox(t);
  cfg.includeDirectories = ['01 示例'];
  put('01 示例/99 数学思考与随笔/一.md','私有');
  put('01 示例/学习随笔.md','私有');
  put('01 示例/二.md','---\ntitle: 读书随笔\n---\n私有');
  put('01 示例/三.md','---\ntags: [随笔]\n---\n私有');
  put('01 示例/四.md','正常笔记');
  assert.deepEqual([...(await read()).keys()],['src/content/wiki/01 示例/四.md']);
  put('01 示例/四.md','[[学习随笔]]');
  await assert.rejects(read(),/排除/);
});
