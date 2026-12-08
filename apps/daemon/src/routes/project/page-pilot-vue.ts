import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { parse as parseModule } from '@babel/parser';
import type { Node } from '@babel/types';
import { compileScript, compileStyle, compileTemplate, parse } from '@vue/compiler-sfc';
import type { PagePilotRange, PagePilotVueNode, PagePilotVuePreview } from '@open-design/contracts';
import { load } from 'cheerio';
import { build, type Loader } from 'esbuild';

const marker = 'data-od-page-pilot';
const sheetMarker = 'data-od-page-pilot-style';
const require = createRequire(import.meta.url);
const editable = new Set('main section article div aside header footer nav ul ol li h1 h2 h3 h4 h5 h6 p span a button img figure figcaption label input textarea select option optgroup summary details dialog blockquote strong small table caption thead tbody tfoot colgroup col tr td th dl dt dd form fieldset legend output progress meter'.split(' '));
const editableComponents = new Set(('h-button h-input h-select h-table h-date-picker el-button el-input el-input-number '
  + 'el-date-picker el-time-picker el-time-select el-select el-option el-option-group el-switch el-checkbox el-checkbox-group '
  + 'el-radio el-radio-group el-slider el-cascader el-autocomplete el-table el-dialog el-drawer el-popover el-tooltip '
  + 'el-tabs el-tab-pane el-pagination').split(' '));

type TemplatePart = {
  type: number; tagType?: number; tag?: string; name?: string;
  content?: string;
  props?: TemplatePart[]; children?: TemplatePart[]; value?: { content: string }; arg?: { content?: string };
  loc: { source: string; start: { offset: number }; end: { offset: number } };
};

function range(part: TemplatePart['loc'], offset = 0): PagePilotRange {
  return { startOffset: part.start.offset + offset, endOffset: part.end.offset + offset };
}

function templateSites(template: TemplatePart, prefix: string, offset = 0) {
  const nodes: PagePilotVueNode[] = [];
  const insertions: { at: number; text: string }[] = [];
  function visit(node: TemplatePart, parentId: string | null, conditional: boolean, repeated: boolean) {
    const directives = node.props?.filter(prop => prop.type === 7) ?? [];
    repeated ||= directives.some(prop => prop.name === 'for' || prop.name === 'slot');
    conditional ||= repeated || directives.some(prop => ['if', 'else', 'else-if', 'show', 'once', 'memo'].includes(prop.name ?? ''));
    const name = node.tag?.replace(/\B([A-Z])/g, '-$1').toLowerCase();
    if (node.type === 1 && node.tag && name && (node.tagType === 0 ? editable.has(name) : editableComponents.has(name))) {
      const span = range(node.loc, offset);
      const tag = /^<(?:[^"'<>]|"[^"]*"|'[^']*')*>/.exec(node.loc.source)?.[0];
      if (tag && !node.props?.some(prop => prop.name === marker)) {
        const startTag = { startOffset: span.startOffset, endOffset: span.startOffset + tag.length };
        const closing = /<\/[^<>]+>$/.exec(node.loc.source)?.[0];
        const endTag = closing && closing.length < node.loc.source.length
          ? { startOffset: span.endOffset - closing.length, endOffset: span.endOffset } : undefined;
        const id = prefix + '-' + span.startOffset;
        const attrs = (node.props ?? []).filter(prop => prop.type === 6 && prop.name).map(prop => ({
          name: prop.name!, value: prop.value?.content ?? '', range: range(prop.loc, offset),
        }));
        for (const binding of directives.filter(prop => prop.name === 'bind')) {
          attrs.push({ name: binding.arg?.content ? ':' + binding.arg.content : 'v-bind', value: '', range: range(binding.loc, offset) });
        }
        const texts = ['textarea', 'select'].includes(name) || directives.some(prop => ['html', 'text'].includes(prop.name ?? ''))
          ? [] : (node.children ?? []).flatMap((child, key) => child.type === 2 && child.content?.trim()
            ? [{ key, value: child.content, range: range(child.loc, offset) }] : []);
        nodes.push({ id, tag: name, range: span, startTag, ...(endTag ? { endTag } : {}), parentId, attrs, texts, conditional, repeated,
          boundStyle: directives.some(prop => prop.name === 'show' || (prop.name === 'bind' && (!prop.arg || prop.arg.content === 'style'))),
        });
        insertions.push({ at: span.startOffset + node.tag.length + 1, text: ' ' + marker + '="' + id + '"' });
        parentId = id;
      }
    }
    for (const child of node.children ?? []) visit(child, parentId, conditional, repeated);
  }
  visit(template, null, false, false);
  return { nodes, insertions };
}

export function instrumentPagePilotVue(filePath: string, source: string) {
  const hash = createHash('sha256').update(filePath).digest('hex').slice(0, 12);
  const parsed = parse(source, { filename: filePath });
  const template = parsed.descriptor.template;
  if (parsed.errors.length || !template?.ast || template.src || template.lang) return null;
  const { nodes, insertions } = templateSites(template.ast as unknown as TemplatePart, 'v' + hash);
  let instrumented = source;
  for (const { at, text } of insertions.reverse()) instrumented = instrumented.slice(0, at) + text + instrumented.slice(at);
  const globalStyles = parsed.descriptor.styles.flatMap((style, index) => style.scoped || style.lang || style.src || style.module
    ? [] : [{ sheet: filePath + '#' + index, range: range(style.loc) }]);
  return { hash, instrumented, component: { filePath, source, nodes, globalStyles } };
}

function instrumentBrowserVueTemplates(filePath: string, source: string) {
  if (!/(?:\btemplate|["']template["'])\s*:\s*`/.test(source)) return;
  const opening = '<template>';
  const prefix = 'v' + createHash('sha256').update(filePath).digest('hex').slice(0, 12);
  const nodes: PagePilotVueNode[] = [];
  const insertions: { at: number; text: string }[] = [];
  function visit(node: Node) {
    if (node.type === 'ObjectProperty' && !node.computed
      && (node.key.type === 'Identifier' && node.key.name === 'template' || node.key.type === 'StringLiteral' && node.key.value === 'template')
      && node.value.type === 'TemplateLiteral' && !node.value.expressions.length && node.value.start != null && node.value.end != null) {
      const start = node.value.start + 1;
      const raw = source.slice(start, node.value.end - 1);
      // Escapes can change the text's length. Only map templates with direct source offsets.
      if (raw.replace(/\r\n?/g, '\n') !== node.value.quasis[0]?.value.cooked) return;
      const parsed = parse(opening + raw + '</template>');
      const template = parsed.descriptor.template;
      if (parsed.errors.length || !template?.ast || template.content !== raw) return;
      const mapped = templateSites(template.ast as unknown as TemplatePart, prefix, start - opening.length);
      // Roots in separate template literals can appear as siblings in the DOM.
      nodes.push(...mapped.nodes.map(node => node.parentId === null ? { ...node, conditional: true } : node));
      insertions.push(...mapped.insertions);
      return;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(child => { if (child?.type) visit(child); });
      else if (value?.type) visit(value);
    }
  }
  visit(parseModule(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program);
  if (!nodes.length) return;
  let contents = source;
  for (const { at, text } of insertions.sort((a, b) => b.at - a.at)) contents = contents.slice(0, at) + text + contents.slice(at);
  return { contents, component: { filePath, source, nodes, globalStyles: [] } };
}

function safeProjectPath(value: string) {
  return !!value && !/[\\:\0]/.test(value) && !value.startsWith('/')
    && value.split('/').every(segment => segment && !segment.startsWith('.') && segment !== 'node_modules');
}

function cssAsModule(sheet: string, css: string) {
  return '{ const style = document.createElement("style"); style.setAttribute(' + JSON.stringify(sheetMarker)
    + ',' + JSON.stringify(sheet) + '); style.textContent=' + JSON.stringify(css) + ';document.head.append(style); }';
}

export async function preparePagePilotVue(
  entry: string, html: string, read: (path: string) => Promise<string | null>,
): Promise<PagePilotVuePreview | null> {
  const modules = /<script\b(?=[^>]*\btype\s*=\s*["']module["'])([^>]*)>([\s\S]*?)<\/script>/gi;
  const startup = [...html.matchAll(modules)];
  if (!startup.length) return null;
  const files = new Map<string, string>();
  const components: PagePilotVuePreview['components'] = [];
  const stylesheets = new Map<string, string>();
  const entryFolder = posix.dirname(entry);
  const virtual = (name: string) => posix.join(entryFolder, name);
  const importMapScript = /\bimportmap\b/i.test(html) ? load(html)('script[type="importmap" i]').first().text() : '';
  const importMap = new Map(Object.entries((importMapScript ? JSON.parse(importMapScript)?.imports : null) ?? {}));
  let browserVueUsed = false;
  function component(filePath: string, source: string) {
    const prepared = instrumentPagePilotVue(filePath, source);
    if (!prepared) throw new Error('Unsupported template: ' + filePath);
    const { hash, instrumented } = prepared;
    const { descriptor } = parse(instrumented, { filename: filePath });
    const scriptLang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang;
    if (descriptor.script?.src || (scriptLang && !['js', 'ts'].includes(scriptLang))) throw new Error('Unsupported component script: ' + filePath);
    const scoped = descriptor.styles.some(style => style.scoped);
    const scope = 'data-v-' + hash;
    const templateOptions = { id: hash, scoped, transformAssetUrls: false as const };
    const script = descriptor.script || descriptor.scriptSetup ? compileScript(descriptor, {
      id: hash, inlineTemplate: !!descriptor.scriptSetup, genDefaultAs: '__component', templateOptions,
      fs: { fileExists: path => files.has(path.replace(/^\//, '')), readFile: path => files.get(path.replace(/^\//, '')) },
    }).content : 'const __component = {};';
    let code = script + '\n';
    if (!descriptor.scriptSetup) {
      const rendered = compileTemplate({ ...templateOptions, source: descriptor.template!.content, filename: filePath });
      if (rendered.errors.length) throw new Error(String(rendered.errors[0]));
      code += rendered.code + '\n__component.render = render;\n';
    }
    descriptor.styles.forEach((style, index) => {
      if (style.src || style.lang || style.module) throw new Error('Unsupported component style: ' + filePath);
      const compiled = compileStyle({ source: style.content, filename: filePath, id: scope, scoped: Boolean(style.scoped) });
      if (compiled.errors.length) throw new Error(String(compiled.errors[0]));
      const sheet = filePath + '#' + index;
      code += cssAsModule(sheet, compiled.code) + '\n';
    });
    components.push(prepared.component);
    if (scoped) code += '__component.__scopeId = ' + JSON.stringify(scope) + ';\n';
    return { contents: code + 'export default __component;', loader: (scriptLang === 'ts' ? 'ts' : 'js') as Loader };
  }

  async function locate(from: string, ref: string): Promise<string | undefined> {
    let value: string;
    try { value = decodeURIComponent(ref); } catch { return; }
    if (/^[\w-]+:|^\/\//.test(value)) return;
    const base = value.startsWith('@/') ? posix.join(entryFolder, 'src', value.slice(2))
      : value.startsWith('/') ? posix.join(entryFolder, value.slice(1)) : posix.join(posix.dirname(from), value);
    if (!safeProjectPath(base)) return;
    const candidates = posix.extname(base) ? [base]
      : [base, ...['.ts', '.js', '.vue', '.json', '/index.ts', '/index.js'].map(ext => base + ext)];
    for (const path of candidates) {
      if (files.has(path)) return path;
      if (!/\.(?:vue|[cm]?[jt]s|json|css)$/i.test(path)) continue;
      const loaded = await read(path);
      if (loaded !== null) { files.set(path, loaded); return path; }
    }
  }

  const imports: string[] = [];
  for (const [index, match] of startup.entries()) {
    const ref = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? '')?.[1];
    const name = virtual('__od-page-pilot-inline-' + index + '.js');
    if (!ref) files.set(name, match[2] ?? '');
    const target = ref ? await locate(entry, ref) : name;
    if (!target) return null;
    imports.push('import ' + JSON.stringify('/' + target) + ';');
  }
  const input = virtual('__od-page-pilot-entry.js');
  files.set(input, imports.join('\n'));
  const bundled = await build({
    entryPoints: [input], bundle: true, write: false, format: 'iife', platform: 'browser',
    target: 'es2020', logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"', '__VUE_OPTIONS_API__': 'true', '__VUE_PROD_DEVTOOLS__': 'false',
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': 'false',
      'import.meta.env.PROD': 'true', 'import.meta.env.DEV': 'false', 'import.meta.env.BASE_URL': '"/"',
      'import.meta.env.MODE': '"production"',
    },
    plugins: [{
      name: 'page-pilot-project',
      setup(context) {
        context.onResolve({ filter: /.*/ }, async args => {
          if (args.kind === 'entry-point') return { path: input, namespace: 'pilot' };
          if (args.namespace !== 'pilot') return;
          if (importMap.has(args.path)) {
            const ref = importMap.get(args.path);
            const target = typeof ref === 'string' && /^(?:\.{1,2}\/|\/(?!\/))/.test(ref) ? await locate(entry, ref) : undefined;
            if (!target) return { errors: [{ text: 'Unsupported project import map entry: ' + args.path }] };
            if (args.path === 'vue') browserVueUsed = true;
            return { path: target, namespace: 'pilot' };
          }
          if (args.path === 'vue') return { path: require.resolve('vue/dist/vue.runtime.esm-bundler.js') };
          const existing = args.path.startsWith('/') && files.has(args.path.slice(1)) ? args.path.slice(1) : undefined;
          const target = existing ?? await locate(args.importer, args.path);
          return target ? { path: target, namespace: 'pilot' } : { errors: [{ text: 'Unsupported project import: ' + args.path }] };
        });
        context.onLoad({ filter: /.*/, namespace: 'pilot' }, ({ path }) => {
          const source = files.get(path)!;
          const ext = posix.extname(path).toLowerCase();
          if (ext === '.vue') return component(path, source);
          if (ext === '.css') {
            stylesheets.set(path, source);
            return { contents: cssAsModule(path, source), loader: 'js' };
          }
          const loader: Loader = ext === '.json' ? 'json' : ['.ts', '.mts', '.cts'].includes(ext) ? 'ts' : 'js';
          if (importMap.has('vue') && path !== input && !posix.basename(path).startsWith('__od-page-pilot-inline-') && loader !== 'json') {
            const mapped = instrumentBrowserVueTemplates(path, source);
            if (mapped) {
              components.push(mapped.component);
              return { contents: mapped.contents, loader };
            }
          }
          return { contents: source, loader };
        });
      },
    }],
  });
  if (!components.some(component => browserVueUsed || /\.vue$/i.test(component.filePath))) return null;
  const script = '<script>' + bundled.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script') + '</script>';
  // Preserve the entry HTML's source offsets for its own annotated elements.
  const stripped = html.replace(modules, match => ' '.repeat(match.length));
  const preview = /<\/body\s*>/i.test(stripped) ? stripped.replace(/<\/body\s*>/i, close => script + close) : stripped + script;
  return { html: preview, entrySource: html, components, stylesheets: [...stylesheets].map(([filePath, text]) => ({ filePath, text })) };
}
