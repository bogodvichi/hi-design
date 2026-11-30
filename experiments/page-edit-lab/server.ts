import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(folder, '../..');
const dependencies = path.resolve(process.env.PAGE_EDIT_LAB_DEPS || path.join(root, '.tmp/page-edit-lab-deps'));
const requireVue = createRequire(path.join(dependencies, 'package.json'));
const requireStore = createRequire(path.join(root, 'package.json'));
const port = Number(process.env.PAGE_EDIT_LAB_PORT || 4317);
const localURL = `http://127.0.0.1:${port}`;
const posix = path.posix;
const packages = new Set(['vue', 'vue-router', 'pinia']);
const assets = new Set(['.png', '.jpg', '.jpeg', '.svg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf']);
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

type FileInput = { path: string; data: string; binary?: boolean };
type SfcNode = {
  type: number; tagType?: number; tag?: string; props?: SfcProp[]; children?: SfcNode[];
  loc: { start: { offset: number }; end: { offset: number }; source: string };
};
type SfcProp = SfcNode & { name: string; arg?: { content?: string }; value?: { content: string } };

function assetData(file: FileInput) {
  return `data:${MIME[posix.extname(file.path).toLowerCase()] || 'application/octet-stream'};base64,${file.binary ? file.data : Buffer.from(file.data).toString('base64')}`;
}
function safePath(name: string) {
  return name.length <= 350 && !name.startsWith('/') && !/[\\:\0]/.test(name)
    && name.split('/').every((part) => part && part !== '..' && part !== '.' && part !== 'node_modules');
}
function isCss(filename: string) { return posix.extname(filename).toLowerCase() === '.css'; }

async function compile(inputs: FileInput[], entry: string) {
  const vue = requireVue('@vue/compiler-sfc') as {
    parse: (...args: any[]) => any;
    compileScript: (...args: any[]) => any;
    compileTemplate: (...args: any[]) => any;
    compileStyle: (...args: any[]) => any;
  };
  const esbuild = requireStore('./node_modules/.pnpm/esbuild@0.28.0/node_modules/esbuild') as typeof import('../../node_modules/.pnpm/esbuild@0.28.0/node_modules/esbuild/lib/main.js');
  const files = new Map<string, FileInput>();
  for (const item of inputs) {
    if (!item || typeof item.path !== 'string' || typeof item.data !== 'string' || !safePath(item.path) || files.has(item.path)) {
      throw new Error('导入目录包含重复或无效路径');
    }
    files.set(item.path, item);
  }
  const html = files.get(entry)?.data;
  if (!html || !/\.html?$/i.test(entry)) throw new Error('缺少 Vue 工程的 HTML 入口');
  const sites: Record<string, unknown> = {};
  const anchor = 'data-od-lab-node';
  const css = new Map<string, string>();
  function resolve(from: string, ref: string) {
    if (!ref || /^(?:[\w-]+:|\/\/|#)/.test(ref)) return;
    const target = ref.replace(/[?#].*$/, '');
    let candidate: string;
    try {
      candidate = decodeURIComponent(target.startsWith('@/') ? 'src/' + target.slice(2) : target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(from), target));
    } catch { return; }
    const candidates = [candidate, 'public/' + candidate, ...['.ts', '.js', '.vue', '.json', '/index.ts', '/index.js'].map((suffix) => candidate + suffix)];
    return candidates.find((name) => files.has(name));
  }
  function cssAssets(contents: string, filename: string) {
    return contents.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, _quote, reference: string) => {
      const name = resolve(filename, reference.trim());
      return name && assets.has(posix.extname(name)) ? `url("${assetData(files.get(name)!)}")` : whole;
    });
  }
  function component(input: FileInput) {
    const id = createHash('sha256').update(input.path).digest('hex').slice(0, 12);
    const first = vue.parse(input.data, { filename: input.path });
    if (first.errors.length) throw new Error(String(first.errors[0]));
    const template = first.descriptor.template;
    if (!template || template.src || template.lang) throw new Error(`${input.path} 需要使用内联 HTML template`);
    const inserts: { start: number; value: string }[] = [];
    function visit(ast: SfcNode, repeat = false, parent?: number, position = 0) {
      const props = ast.props ?? [];
      const directives = props.filter(({ type }) => type === 7);
      const repeated = repeat || directives.some(({ name }) => name === 'for');
      if (ast.type === 1 && ast.tagType === 0 && ast.tag && !repeated && !props.some(({ name }) => name === anchor)) {
        const open = ast.loc.start.offset + ast.tag.length + 1;
        if (input.data.slice(ast.loc.start.offset, open).toLowerCase() === '<' + ast.tag.toLowerCase()) {
          const key = 'v' + id + '-' + inserts.length;
          const plainStyle = props.find(({ type, name }) => type === 6 && name === 'style');
          const children = ast.children ?? [];
          const literal = children.filter(({ type }) => type !== 3);
          const text = literal.length === 1 && literal[0].type === 2 && !directives.some(({ name }) => ['text', 'html'].includes(name))
            && !['textarea', 'option', 'script', 'style'].includes(ast.tag)
            ? [{ start: literal[0].loc.start.offset, end: literal[0].loc.end.offset, value: literal[0].loc.source.trim() }]
            : [];
          sites[key] = {
            file: input.path, open, original: ast.tag,
            ...(parent !== undefined && !directives.some(({ name }) => ['if', 'else', 'else-if', 'show', 'memo', 'once'].includes(name))
              ? { sortable: { parent, position, start: ast.loc.start.offset, end: ast.loc.end.offset } } : {}),
            ...(plainStyle ? { style: { start: plainStyle.loc.start.offset, end: plainStyle.loc.end.offset, value: plainStyle.value?.content ?? '' } } : {}),
            boundStyle: directives.some(({ name, arg }) => name === 'show' || (name === 'bind' && (!arg?.content || arg.content === 'style'))),
            text,
          };
          inserts.push({ start: open, value: ` ${anchor}="${key}"` });
        }
      }
      const siblings = (ast.children ?? []).filter((child) => child.type !== 3 && (child.type !== 2 || child.loc.source.trim()));
      for (let index = 0; index < siblings.length; index++) {
        visit(siblings[index], repeated, ast.tagType === 0 ? ast.loc.start.offset : undefined, index);
      }
    }
    visit(template.ast as SfcNode);
    let instrumented = input.data;
    for (const { start, value } of inserts.sort((a, b) => b.start - a.start)) {
      instrumented = instrumented.slice(0, start) + value + instrumented.slice(start);
    }
    const { descriptor } = vue.parse(instrumented, { filename: input.path });
    const scope = descriptor.styles.some((style: { scoped?: boolean }) => style.scoped);
    const templateOptions = { id, scoped: scope, transformAssetUrls: { includeAbsolute: true } };
    const makeFs = {
      fileExists: (name: string) => files.has(name.replace(/^\//, '')),
      readFile: (name: string) => files.get(name.replace(/^\//, ''))?.data,
    };
    let code = 'const __component = {};';
    const loader = descriptor.script?.lang === 'ts' || descriptor.scriptSetup?.lang === 'ts' ? 'ts' : 'js';
    if (descriptor.script || descriptor.scriptSetup) {
      if (descriptor.script?.src || ![undefined, 'ts', 'js'].includes(descriptor.script?.lang)
        || ![undefined, 'ts', 'js'].includes(descriptor.scriptSetup?.lang)) throw new Error(`${input.path} 的 script 语言尚未适配`);
      const script = vue.compileScript(descriptor, {
        id, inlineTemplate: !!descriptor.scriptSetup, genDefaultAs: '__component',
        templateOptions, fs: makeFs,
      });
      code = script.content;
      if (!descriptor.scriptSetup) code += compileRender();
    } else code += compileRender();
    function compileRender() {
      const result = vue.compileTemplate({ source: descriptor.template.content, filename: input.path, ...templateOptions });
      if (result.errors.length) throw new Error(String(result.errors[0]));
      return '\n' + result.code + '\n__component.render = render;';
    }
    descriptor.styles.forEach((style: { lang?: string; src?: string; module?: boolean; scoped?: boolean; content: string }, index: number) => {
      if (style.lang || style.src || style.module) throw new Error(`${input.path} 的样式预处理暂未适配`);
      const compiled = vue.compileStyle({ source: cssAssets(style.content, input.path), filename: input.path, id: 'data-v-' + id, scoped: style.scoped });
      if (compiled.errors.length) throw new Error(String(compiled.errors[0]));
      css.set(input.path + '#' + index, compiled.code);
    });
    if (scope) code += '\n__component.__scopeId = ' + JSON.stringify('data-v-' + id) + ';';
    return { contents: code + '\nexport default __component;', loader: loader as 'js' | 'ts' };
  }
  const modulePattern = /<script\b(?=[^>]*\btype\s*=\s*["']module["'])([^>]*)>([\s\S]*?)<\/script>/gi;
  const startup = [...html.matchAll(modulePattern)].map((match, index) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
    if (src) {
      const resolved = resolve(entry, src);
      if (!resolved) throw new Error(`无法定位模块入口：${src}`);
      return 'import ' + JSON.stringify('/' + resolved) + ';';
    }
    const virtual = posix.join(posix.dirname(entry), `__od-lab-inline-${index}.js`);
    files.set(virtual, { path: virtual, data: match[2] });
    return 'import ' + JSON.stringify('/' + virtual) + ';';
  });
  if (!startup.length) throw new Error('Vue 工程需要在 index.html 中声明 type="module" 的入口');
  const virtualEntry = '__od-lab-entry.js';
  files.set(virtualEntry, { path: virtualEntry, data: startup.join('\n') });
  const result = await esbuild.build({
    absWorkingDir: dependencies, entryPoints: [virtualEntry], outfile: 'runtime.js', bundle: true, write: false,
    platform: 'browser', format: 'iife', logLevel: 'silent', target: 'es2020',
    define: {
      'process.env.NODE_ENV': '"production"', '__VUE_OPTIONS_API__': 'true',
      '__VUE_PROD_DEVTOOLS__': 'false', '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false',
      'import.meta.env.MODE': '"production"', 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.PROD': 'true', 'import.meta.env.DEV': 'false',
    },
    plugins: [{
      name: 'selected-folder',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'entry-point') return { path: virtualEntry, namespace: 'lab' };
          if (args.namespace !== 'lab') return;
          if (!/^[./]/.test(args.path) && !args.path.startsWith('@/') && args.kind !== 'import-rule' && args.kind !== 'url-token') {
            if (packages.has(args.path)) return build.resolve(args.path, { resolveDir: dependencies, kind: args.kind });
            return { errors: [{ text: `暂未适配项目依赖 ${args.path}` }] };
          }
          const target = resolve(args.importer, args.path);
          return target ? { path: target, namespace: 'lab' } : { errors: [{ text: `找不到 ${args.path}（${args.importer}）` }] };
        });
        build.onLoad({ filter: /.*/, namespace: 'lab' }, ({ path: name }) => {
          const file = files.get(name)!;
          const ext = posix.extname(name);
          if (ext === '.vue') return component(file);
          if (assets.has(ext)) return { contents: 'export default ' + JSON.stringify(assetData(file)), loader: 'js' };
          if (isCss(name)) return { contents: cssAssets(file.data, name), loader: 'css' };
          if (['.ts', '.js', '.mjs', '.json', '.tsx', '.jsx'].includes(ext)) {
            return { contents: file.data, loader: ext === '.mjs' ? 'js' : ext.slice(1) as 'ts' };
          }
          return { errors: [{ text: `文件类型尚未适配：${name}` }] };
        });
      },
    }],
  });
  const compiledScript = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? '';
  const bundledCss = result.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';
  function cssTag(text: string, file?: string, block?: string, media?: string) {
    const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const attrs = (file ? ` data-od-lab-css-file="${escapeAttr(file)}"` : '')
      + (block !== undefined ? ` data-od-lab-css-block="${block}"` : '') + (media ? ` media="${escapeAttr(media)}"` : '');
    return `<style${attrs}>${text.replace(/<\/style/gi, '<\\/style')}</style>`;
  }
  const labels = [...bundledCss.matchAll(/^\/\* lab:([^\r\n*]+?) \*\/\s*/gm)];
  const external = !labels.length ? [cssTag(bundledCss)] : [
    ...(labels[0].index > 0 ? [cssTag(bundledCss.slice(0, labels[0].index))] : []),
    ...labels.map((match, index) => cssTag(bundledCss.slice(match.index + match[0].length, labels[index + 1]?.index), match[1])),
  ];
  const styleTag = [...css].map(([key, text]) => {
    const parts = key.split('#');
    return cssTag(text, parts.slice(0, -1).join('#'), parts.at(-1));
  }).concat(external).join('\n');
  const scriptTag = '<script>' + compiledScript.replace(/<\/script/gi, '<\\/script') + '</script>';
  let inlineCss = 0;
  const compiledHtml = html.replace(modulePattern, '<script></script>').replace(/<style\b/gi, () =>
    `<style data-od-lab-css-inline="${inlineCss++}"`).replace(/<link\b[^>]*>/gi, (tag) => {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const resolved = href && resolve(entry, href);
    const media = /\bmedia\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (resolved && isCss(resolved) && /stylesheet/i.test(tag)) return cssTag(cssAssets(files.get(resolved)!.data, resolved), resolved, undefined, media);
    return tag;
  });
  const styled = /<\/head>/i.test(compiledHtml) ? compiledHtml.replace(/<\/head>/i, () => styleTag + '</head>') : styleTag + compiledHtml;
  const rendered = /<\/body>/i.test(styled) ? styled.replace(/<\/body>/i, () => scriptTag + '</body>') : styled + scriptTag;
  return { html: rendered, sites };
}

createServer(async (request, response) => {
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}`) { response.writeHead(403).end(); return; }
  if (request.method === 'GET' && request.url === '/') {
    const entry = path.join(folder, 'dist/index.html');
    if (!existsSync(entry)) { response.writeHead(404).end('Build the lab first.'); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(readFileSync(entry));
    return;
  }
  if (request.method !== 'POST' || request.url !== '/compile'
    || request.headers.origin !== localURL || request.headers['content-type'] !== 'application/json') {
    response.writeHead(404).end(); return;
  }
  try {
    let length = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      length += chunk.length;
      if (length > 25_000_000) { response.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const { files, entry } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!Array.isArray(files) || files.length > 1500 || typeof entry !== 'string') throw new Error('目录过大或缺少入口');
    const result = await compile(files, entry);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: message }));
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`页面就地编辑：${localURL}`);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', localURL], { windowsHide: true }, () => {});
  }
});
