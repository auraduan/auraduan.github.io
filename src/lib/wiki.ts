import { getCollection, type CollectionEntry } from 'astro:content';
import { posix } from 'node:path';
import { existsSync } from 'node:fs';

export type Note = CollectionEntry<'wiki'>;
export const url = (id: string) => '/wiki/' + id.split('/').map(encodeURIComponent).join('/') + '/';
export const folder = (id: string) => id.split('/').slice(0, -1).join('/');
export const title = (n: Note) => n.data.title || posix.basename(n.id);
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export const wikiDate = (date: Date) => dateFormat.format(date);
export const byUpdate = (a: Note, b: Note) =>
  (b.data.updatedAt?.getTime() ?? 0) - (a.data.updatedAt?.getTime() ?? 0) || a.id.localeCompare(b.id, 'zh-CN');

// 仅更换显示名称，原始路径仍用于链接、授权及同步。
export function displayFolder(path: string) {
  return path.replace(/^05 (?=控制工程)/, '03 ').replace(/^06 (?=计算机)/, '04 ')
    .replace(/^03 (?=电子与硬件)/, '05 ').replace(/^04 (?=建模与案例)/, '06 ')
    .replace('汽车与智能驾驶', '汽车与自动驾驶')
    .replace('Automotive Technology & Intelligent Driving', 'Automotive Technology & Autonomous Driving');
}
const normalize = (s: string) => s.normalize('NFC').replaceAll('\u2009', '').toLowerCase();

function resolve(notes: Note[], from: Note, raw: string) {
  const [path, heading] = raw.split(/#(.*)/s);
  const name = normalize(path.replace(/\.md$/i, ''));
  const local = posix.join(folder(from.id), name);
  const exact = (id: string) => notes.find(n => normalize(n.id) === id);
  const matches = notes.filter(n => normalize(n.id).endsWith('/' + name) || normalize(title(n)) === name);
  const target = !name ? from : (name.includes('/') ? exact(name) || exact(local) : exact(local) || exact(name))
    || (matches.length === 1 ? matches[0] : undefined);
  if (!target) {
    if (/\.[a-z0-9]+$/i.test(path) && !/[\\:]/.test(path) && !path.split('/').includes('..')
        && existsSync(posix.join('public/wiki-assets', path))) {
      return { href: '/wiki-assets/' + path.split('/').map(encodeURIComponent).join('/') };
    }
    throw new Error(from.id + '：链接缺失或重名，请指定完整路径 → ' + raw);
  }
  const section = heading && target.rendered?.metadata?.headings?.find(h => normalize(h.text) === normalize(heading));
  if (heading && !section) throw new Error(from.id + '：找不到小节 → ' + raw);
  return { target, href: url(target.id) + (section ? '#' + encodeURIComponent(section.slug) : '') };
}

export async function wikiIndex() {
  if (!existsSync('src/content/wiki')) return [];
  const notes = (await getCollection('wiki')).sort((a,b) => displayFolder(a.id).localeCompare(displayFolder(b.id), 'zh-CN', { numeric: true }));
  const incoming = new Map(notes.map(n => [n.id, new Set<Note>()]));
  const pages = notes.map(note => {
    const related = new Set<Note>();
    const rendered = note.rendered!;
    for (const [, encoded] of rendered.html.matchAll(/<img\b[^>]*\bsrc="\/wiki-assets\/([^"]+)"/g)) {
      const path = decodeURIComponent(encoded);
      if (/[\\:]/.test(path) || path.split('/').includes('..') || !existsSync(posix.join('public/wiki-assets', path))) {
        throw new Error(note.id + '：图片路径无效 → ' + path);
      }
    }
    const html = rendered.html.replace(/href="\/__wiki__\/([^"]+)"/g, (_, key) => {
      const { href, target } = resolve(notes, note, decodeURIComponent(key));
      if (target && target !== note) {
        related.add(target);
        incoming.get(target.id)!.add(note);
      }
      return 'href="' + href + '"';
    });
    return { entry: { ...note, rendered: { ...rendered, html } }, related: [...related] };
  });
  return pages.map(page => ({ ...page, backlinks: [...incoming.get(page.entry.id)!], notes }));
}
