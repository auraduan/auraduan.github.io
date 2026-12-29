import type { Root, PhrasingContent, Parent, Blockquote } from 'mdast';

const text = (value: string) => ({ type: 'text' as const, value });

// 使用临时链接保留 Markdown 的转义和排版，等全部笔记的标题锚点生成后再解析。
function split(value: string): PhrasingContent[] {
  const nodes: PhrasingContent[] = [];
  let start = 0;
  for (const match of value.matchAll(/(!?)\[\[([^\[\]\n]+)\]\]/g)) {
    const [raw, embed, body] = match;
    const [target, label] = body.split('|').map(s => s.trim());
    if (!target) continue;
    if (match.index! > start) nodes.push(text(value.slice(start, match.index)));
    const name = target.split('/').pop()!;
    if (embed && /\.(png|jpe?g|gif|svg|webp|avif)$/i.test(target)) {
      const size = label?.match(/^(\d+)(?:x(\d+))?$/);
      nodes.push({ type: 'image', url: '/wiki-assets/' + target.split('/').map(encodeURIComponent).join('/'),
        alt: size ? name : label || name, data: { hProperties: size ? { width: Number(size[1]), ...(size[2] && { height: Number(size[2]) }) } : {} } });
    } else {
      nodes.push({ type: 'link', url: '/__wiki__/' + encodeURIComponent(target).replace(/'/g,'%27'),
        children: [text(label || name.replace(/^#/, ''))] });
    }
    start = match.index! + raw.length;
  }
  if (start < value.length) nodes.push(text(value.slice(start)));
  return nodes;
}

function callout(node: Blockquote) {
  const first = node.children[0];
  if (first?.type !== 'paragraph') return;
  const head = first.children[0];
  if (head?.type !== 'text') return;
  const marker = head.value.match(/^\[!([^\]\s]+)\]([+-]?)[ \t]*([^\n]*)\n?/);
  if (!marker) return;
  const [, kind, toggle, title] = marker;
  head.value = head.value.slice(marker[0].length);
  if (!head.value) first.children.shift();
  if (!first.children.length) node.children.shift();
  node.data = { hName: toggle ? 'details' : 'aside', hProperties: {
    className: ['callout'], 'data-callout': kind.toLowerCase(), open: toggle === '+',
  }};
  node.children.unshift({ type: 'paragraph', children: [text(title || kind)],
    data: { hName: toggle ? 'summary' : 'p', hProperties: { className: ['callout-title'] } } });
}

function walk(node: Parent) {
  node.children = node.children.flatMap((child): Parent['children'] => {
    if (child.type === 'text') return split(child.value);
    if (child.type === 'code' && child.lang === 'mermaid') {
      return [{ type: 'paragraph', data: { hName: 'pre', hProperties: { className: ['wiki-chart'] } },
        children: [text(child.value)] }];
    }
    if (child.type === 'blockquote') callout(child);
    if ('children' in child && child.type !== 'link' && child.type !== 'linkReference') walk(child);
    return [child];
  });
}

export default function remarkWiki() {
  return (tree: Root, file: { path: string }) => {
    if (file.path?.replaceAll('\\', '/').includes('/content/wiki/')) walk(tree);
  };
}
