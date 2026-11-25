import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(folder, 'dist');
const read = (name: string) => readFileSync(path.join(folder, name), 'utf8');
const mime: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.gif': 'image/gif', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.ico': 'image/x-icon',
};

function packagePage(filename: string) {
  const source = realpathSync(filename);
  const root = path.dirname(source);
  function local(from: string, reference: string): string | undefined {
    if (!reference || /^(?:[a-z]+:|[/\\#])/i.test(reference)) return;
    try {
      const disk = realpathSync(path.resolve(path.dirname(from), decodeURIComponent(reference.split(/[?#]/)[0])));
      const relative = path.relative(root, disk);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
      if (statSync(disk).size <= 2_000_000) return disk;
    } catch { return; }
  }
  function embed(from: string, reference: string) {
    const disk = local(from, reference);
    const type = disk && mime[path.extname(disk).toLowerCase()];
    return disk && type ? `data:${type};base64,${readFileSync(disk).toString('base64')}` : reference;
  }
  const href = /\bhref\s*=\s*["']([^"']+)["']/i;
  const src = /\bsrc\s*=\s*["']([^"']+)["']/i;
  const html = readFileSync(source, 'utf8').replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag)) return tag;
    const file = local(source, href.exec(tag)?.[1] ?? '');
    if (!file || path.extname(file).toLowerCase() !== '.css') return tag;
    const media = /\bmedia\s*=\s*(["']).*?\1/i.exec(tag)?.[0] ?? '';
    const css = readFileSync(file, 'utf8').replace(/url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi, (_, _quote, url: string) => `url("${embed(file, url)}")`).replace(/<\/style/gi, '<\\/style');
    return `<style ${media}>${css}</style>`;
  }).replace(/<(?:img|source)\b[^>]*>/gi, (tag) => tag.replace(src, (_, reference: string) => `src="${embed(source, reference)}"`))
    .replace(/<script\b([^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*)>\s*<\/script>/gi, (tag, attributes: string) => {
      const file = local(source, src.exec(attributes)?.[1] ?? '');
      if (!file || path.extname(file).toLowerCase() !== '.js') return tag;
      const safe = readFileSync(file, 'utf8').replace(/<\/script/gi, '<\\/script');
      return `<script ${attributes.replace(src, '')}>${safe}\n</script>`;
    });
  return html;
}

const samples = [{
  name: '园区访客服务',
  note: '对照样例 · 无全局变量 / 无组件库',
  html: read('plain.html'),
  mode: 'static',
}];
const inputs = [
  ['--lanz', '澜智 · 产品落地页', '本地 HiDesign 成果 · 外部样式 / 响应式布局', 'static'],
  ['--cloud', '综安云 · 控制台', '本地 HiDesign 成果 · CSS 变量 / 响应式布局', 'static'],
  ['--hui', '综安云 · HUI 人员信息', '本地 HiDesign 成果 · HUI 按钮编辑区域', 'hui'],
] as const;
for (const [flag, name, note, mode] of inputs) {
  const index = process.argv.indexOf(flag);
  if (index < 0) continue;
  const filename = process.argv[index + 1];
  if (!filename || filename.startsWith('--')) throw new Error(`缺少 ${flag} 的 HTML 文件路径`);
  samples.push({ name, note, mode, html: packagePage(filename) });
}

mkdirSync(output, { recursive: true });
const compiled = path.join(output, 'lab.js');
execFileSync(process.execPath, [
  path.resolve(folder, '../../node_modules/typescript/bin/tsc'),
  '--strict', '--skipLibCheck', '--target', 'ES2022', '--lib', 'ES2022,DOM,DOM.Iterable', '--module', 'none',
  '--outFile', compiled, ...['interactive.ts', 'engine.ts', 'variables.ts', 'author-style.ts', 'folders.ts', 'property-values.ts', 'variable-panel.ts', 'ui.ts'].map((name) => path.join(folder, name)),
], { stdio: 'inherit' });
const bundle = read('index.html').replace('/* LAB_CSS */', () => read('lab.css'))
  .replace('/* LAB_ZIP */', () => readFileSync(path.resolve(folder, '../../node_modules/.pnpm/fflate@0.8.3/node_modules/fflate/umd/index.js'), 'utf8'))
  .replace('/* LAB_CSS_TREE */', () => readFileSync(path.resolve(folder, '../../node_modules/.pnpm/css-tree@3.2.1/node_modules/css-tree/dist/csstree.js'), 'utf8').replace(/<\/script/gi, '<\\/script'))
  .replace('/* LAB_JS */', () => readFileSync(compiled, 'utf8').replace(/<\/script/gi, '<\\/script'))
  .replace('/* LAB_SAMPLES */', () => JSON.stringify(samples).replace(/</g, '\\u003c'));
writeFileSync(path.join(output, 'index.html'), bundle);
console.log(path.join(output, 'index.html'));
