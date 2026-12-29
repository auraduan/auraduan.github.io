// 仅在含图表的笔记加载 Mermaid，保留原始文本以便切换主题或渲染失败时回退。
const sources = new WeakMap<HTMLElement, string>();
let revision = 0;
async function draw() {
  const version = ++revision;
  const charts = document.querySelectorAll<HTMLElement>('.wiki-chart');
  if (!charts.length) return;
  const { default: mermaid } = await import('mermaid');
  if (version !== revision) return;
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
    theme: document.documentElement.classList.contains('dark') ? 'dark' : 'neutral' });
  for (const [index, chart] of charts.entries()) {
    const source = sources.get(chart) ?? chart.textContent ?? '';
    sources.set(chart, source);
    try {
      const { svg } = await mermaid.render('diagram-' + version + '-' + index, source);
      if (version !== revision) return;
      chart.innerHTML = svg;
    } catch {
      if (version === revision) chart.textContent = source;
    }
  }
}
let dark = document.documentElement.classList.contains('dark');
new MutationObserver(() => {
  const next = document.documentElement.classList.contains('dark');
  if (next !== dark) { dark = next; void draw(); }
}).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
document.addEventListener('astro:page-load', draw);
