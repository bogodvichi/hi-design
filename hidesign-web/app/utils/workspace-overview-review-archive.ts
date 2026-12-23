import { parse } from '@babel/parser';
import { load } from 'cheerio';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import postcss from 'postcss';
import { validOverviewPath, type WorkspaceOverviewItem } from '../../packages/contracts/src/api/workspace-overview.ts';
import { overviewSharePath } from './workspace-overview-share.ts';
import { loadOverviewReviewNavigation } from './workspace-overview-review-navigation.ts';
import { readOverviewReviewExternal } from './workspace-overview-review-external.ts';

export interface ReviewArchiveFile { path: string; digest: string; size: number }
export interface ReviewArchiveTask {
  taskId: string;
  version: number;
  manifest: string;
  files: readonly ReviewArchiveFile[];
}
export interface ReviewArchiveReference { itemId: string; taskId: string; path: string }
export class ReviewArchiveError extends Error {}
class MissingArchiveEntry extends ReviewArchiveError {}

const ORIGIN = 'https://overview-review.invalid';
const MAX_BYTES = 500 * 1024 * 1024;
const htmlFile = /\.html?$/i;
const scriptFile = /\.[cm]?js$/i;
const imageReference = /\.(?:svg|png|jpe?g|webp|gif|ico|avif|bmp)(?:[?#]|$)/i;
interface DocumentBase { taskId: string; path: string; url: URL }
function relativeUrl(from: string, target: string) {
  const relative = posix.relative(posix.dirname(from), target);
  return `${relative.startsWith('../') ? '' : './'}${overviewSharePath(relative)}`;
}
export async function buildOverviewReviewArchive(input: {
  workspaceId: string;
  revision: number;
  items: WorkspaceOverviewItem[];
  tasks: ReviewArchiveTask[];
  references: ReviewArchiveReference[];
  readBlob: (digest: string) => Promise<Buffer>;
  readExternal?: typeof readOverviewReviewExternal;
}, interaction?: {
  player: string;
  addMetadata: (zip: JSZip, archivePath: (taskId: string, path: string) => string) => void;
}) {
  const { workspaceId, revision, items, tasks, references, readBlob, readExternal = readOverviewReviewExternal } = input;
  const pages = references.filter(reference => htmlFile.test(reference.path));
  if (!pages.length) throw new ReviewArchiveError('成果总览中没有可评审的 HTML 文件');
  const byTask = new Map(tasks.map(task => [task.taskId, {
    ...task, byPath: new Map(task.files.map(file => [file.path, file])),
  }]));
  const byItem = new Map(references.map(reference => [reference.itemId, reference]));
  const zip = new JSZip();
  const visited = new Set<string>();
  const usedTasks = new Set<string>();
  const pending: Array<{ taskId: string; file: ReviewArchiveFile; document?: DocumentBase; external?: URL }> = [];
  const externalContent = new Map<string, Awaited<ReturnType<typeof readExternal>>>();
  const deadline = AbortSignal.timeout(120000);
  const scripts = new Map<string, string>();
  const fontsByTask = new Map<string, ReviewFonts>();
  const playerNames = new Set(['index', 'start']);
  const pageTargets = new Map<string, string>();
  function archivePath(taskId: string, path: string) {
    const original = `tasks/${taskId}/${path}`;
    if (!interaction || !htmlFile.test(path)) return original;
    const assigned = pageTargets.get(original);
    if (assigned) return assigned;
    // 羽点通过文件名识别入口，并用页面文件名作为定位批注的键。
    const dir = posix.dirname(path);
    const extension = posix.extname(path);
    let name = posix.basename(path, extension);
    let target = path;
    while (playerNames.has(name.toLowerCase()) || (target !== path && byTask.get(taskId)?.byPath.has(target))) {
      name += '-review';
      target = posix.join(dir, name + extension);
    }
    playerNames.add(name.toLowerCase());
    const archiveTarget = `tasks/${taskId}/${target}`;
    pageTargets.set(original, archiveTarget);
    return archiveTarget;
  }
  function missing(taskId: string, path: string): never {
    throw new ReviewArchiveError(`缺少评审文件：${taskId}/${path}`);
  }
  function enqueue(taskId: string, path: string, document?: DocumentBase) {
    const file = byTask.get(taskId)?.byPath.get(path);
    if (!file) throw new MissingArchiveEntry(`缺少评审文件：${taskId}/${path}`);
    const target = JSON.stringify([taskId, path, scriptFile.test(path) ? document?.taskId : null,
      scriptFile.test(path) ? document?.path : null]);
    if (!visited.has(target)) {
      visited.add(target);
      usedTasks.add(taskId);
      pending.push({ taskId, file, document });
    }
  }
  for (const page of pages) {
    archivePath(page.taskId, page.path);
    enqueue(page.taskId, page.path);
  }

  let bytes = 0;
  for (let cursor = 0; cursor < pending.length; cursor++) {
    const { taskId, file, document, external } = pending[cursor]!;
    const outputPath = external ? file.path : archivePath(taskId, file.path);
    let remote = external && externalContent.get(external.href);
    if (external && !remote) {
      remote = await readExternal(external, deadline).catch((error: unknown) => {
        const resource = `${external.origin}${external.pathname}`;
        if (error instanceof DOMException && error.name === 'TimeoutError') {
          throw new ReviewArchiveError(`下载评审稿所需资源超时，请重试：${resource}`);
        }
        throw new ReviewArchiveError(`无法读取评审依赖：${resource}`);
      });
      externalContent.set(external.href, remote);
    }
    const content = remote?.bytes ?? await readBlob(file.digest).catch(() => missing(taskId, file.path));
    bytes += content.length;
    if (bytes >= MAX_BYTES || pending.length > 20000) throw new ReviewArchiveError('评审稿资源超过打包上限');

    const fileBase = remote?.url ?? new URL(`/${overviewSharePath(file.path)}`, ORIGIN);
    function resolve(ref: string, base = fileBase, navigation = false,
      context = document, referenceFromDocument = false, worker = false, extension = ''): string {
      const value = ref.trim();
      if (!value || value.startsWith('#') || /^data:/i.test(value)) return ref;
      let url: URL;
      let path: string;
      try {
        url = new URL(value, base);
        path = decodeURIComponent(url.pathname.slice(1));
      } catch { return missing(taskId, value); }
      const explicit = /^(?:api\/)?hdw\/api\/workspaces\/([^/]+)\/overview\/references\/([^/]+)\/content\/(.+)$/.exec(path);
      const blob = /^(?:api\/)?hdw\/api\/workspaces\/([^/]+)\/blobs\/([a-f0-9]{64})$/.exec(path);
      const raw = /^api\/projects\/([^/]+)\/raw\/(.+)$/.exec(path);
      let owner = referenceFromDocument && context ? context.taskId : taskId;
      const from = referenceFromDocument && context ? archivePath(context.taskId, context.path) : outputPath;
      if (!external && explicit) {
        const reference = byItem.get(explicit[2]!);
        if (!reference || explicit[1] !== workspaceId) return missing(taskId, value);
        owner = reference.taskId;
        path = explicit[3]!;
        if (path !== reference.path && !htmlFile.test(reference.path)) return missing(owner, path);
      } else if (!external && blob) {
        if (blob[1] !== workspaceId) return missing(taskId, value);
        const matches = tasks.flatMap(task => task.files
          .filter(entry => entry.digest === blob[2]).map(entry => ({ taskId: task.taskId, path: entry.path })));
        const local = matches.filter(entry => entry.taskId === owner);
        const match = local.length === 1 ? local[0] : matches.length === 1 ? matches[0] : undefined;
        if (!match) return missing(taskId, value);
        ({ taskId: owner, path } = match);
      } else if (!external && raw) {
        owner = raw[1]!;
        path = raw[2]!;
      } else if (url.origin !== ORIGIN) {
        if (navigation && /^(https?:|mailto:|tel:|javascript:)$/i.test(url.protocol)) return url.href;
        const fragment = url.hash;
        url.hash = '';
        const ext = extension || /\.[a-zA-Z0-9]{1,12}$/.exec(url.pathname)?.[0] || '';
        const digest = createHash('sha256').update(url.href).digest('hex');
        const target = `external/${digest}${ext}`;
        const refContext = worker ? undefined : context;
        const key = JSON.stringify([target, scriptFile.test(target) ? refContext?.taskId : null,
          scriptFile.test(target) ? refContext?.path : null]);
        if (!visited.has(key)) {
          visited.add(key);
          pending.push({ taskId, file: { path: target, digest, size: 0 }, document: refContext, external: url });
        }
        return `${relativeUrl(from, target)}${fragment}`;
      }
      if (!path || path.endsWith('/')) path += 'index.html';
      if (!validOverviewPath(path)) return missing(owner, path);
      enqueue(owner, path, worker ? undefined : context);
      return `${relativeUrl(from, archivePath(owner, path))}${url.search}${url.hash}`;
    }

    let output: Buffer | string = content;
    const fonts = fontsByTask.get(taskId) ?? new ReviewFonts();
    fontsByTask.set(taskId, fonts);
    const source = () => content.toString('utf8');
    const mime = remote?.contentType.split(';')[0];
    if (htmlFile.test(file.path) || /\.svg$/i.test(file.path) || mime === 'text/html' || mime === 'image/svg+xml') {
      const svg = /\.svg$/i.test(file.path) || mime === 'image/svg+xml';
      fonts.documents.push(outputPath);
      const $ = load(source(), svg ? { xml: true } : {});
      const baseHref = $('base[href]').first().attr('href');
      const base = baseHref ? new URL(baseHref, fileBase) : fileBase;
      const context = remote ? document : { taskId, path: file.path, url: base };
      $('base').removeAttr('href');
      $('link[rel=preconnect],link[rel=dns-prefetch]').remove();
      $('[src],[href],[poster],[srcset],[imagesrcset],[xlink\\:href],object[data],input[formaction],form[action]').each((_i, element) => {
        const node = $(element);
        const tag = element.tagName.toLowerCase();
        const rel = node.attr('rel')?.toLowerCase().split(/\s+/) ?? [];
        for (const attribute of ['src', 'href', 'poster', 'xlink:href', 'data', 'action', 'formaction']) {
          if (attribute === 'data' && tag !== 'object') continue;
          const value = node.attr(attribute);
          if (value === undefined) continue;
          const extension = tag === 'script' || rel.includes('modulepreload') ? '.js'
            : rel.includes('stylesheet') ? '.css' : rel.includes('manifest') ? '.webmanifest'
              : tag === 'iframe' ? '.html' : '';
          const resolved = resolve(value, base, (attribute === 'href' && (tag === 'a' || tag === 'area'
            || rel.includes('canonical') || rel.includes('alternate'))) || attribute === 'action' || attribute === 'formaction', context, false, false, extension);
          if (resolved !== value) node.attr(attribute, resolved).removeAttr('integrity');
        }
        for (const attribute of ['srcset', 'imagesrcset']) {
          const list = node.attr(attribute);
          if (list) node.attr(attribute, rewriteSrcset(list, ref => resolve(ref, base)));
        }
      });
      $('[style]').each((_i, element) => {
        const node = $(element);
        node.attr('style', rewriteCssUrls(node.attr('style')!, ref => resolve(ref, base)));
      });
      $('style').each((_i, element) => {
        const node = $(element);
        node.text(rewriteCss(node.html() ?? '', fonts, (ref, extension) => resolve(ref, base, false, context, false, false, extension)));
      });
      $('script:not([src])').each((_i, element) => {
        const node = $(element);
        const type = node.attr('type')?.trim().toLowerCase();
        if (type === 'importmap') {
          const map = parseFile(file.path, () => JSON.parse(node.html() ?? '{}'));
          for (const bindings of [map.imports, ...Object.values(map.scopes ?? {})]) {
            for (const [key, value] of Object.entries(bindings ?? {})) {
              if (typeof value === 'string') bindings[key] = resolve(value, base, false, context);
            }
          }
          node.text(JSON.stringify(map).replace(/</g, '\\u003c'));
        } else if (!type || type === 'module' || /(?:java|ecma)script/.test(type)) {
          node.text(parseFile(file.path, () => rewriteScript(node.html() ?? '', (ref, _fromDocument, worker, extension) =>
            resolve(ref, base, false, context, false, worker, extension))));
        }
      });
      output = $.html();
    } else if (/\.css$/i.test(file.path) || mime === 'text/css') {
      output = parseFile(file.path, () => rewriteCss(source(), fonts, (ref, extension) => resolve(ref, fileBase, false, document, false, false, extension)));
    } else if (scriptFile.test(file.path) || /(?:java|ecma)script/i.test(mime ?? '')) {
      output = parseFile(file.path, () => rewriteScript(source(), (ref, fromDocument, worker, extension) =>
        resolve(ref, fromDocument ? document?.url ?? fileBase : fileBase, false, document, fromDocument, worker, extension)));
      const prior = scripts.get(outputPath);
      if (prior !== undefined && prior !== output) {
        throw new ReviewArchiveError(`多个页面对同一脚本使用了不同的依赖路径：${taskId}/${file.path}`);
      }
      scripts.set(outputPath, output);
    } else if (/\.webmanifest$/i.test(file.path)) {
      const manifest = JSON.parse(source());
      for (const icon of [...(manifest.icons ?? []), ...(manifest.screenshots ?? []),
        ...(manifest.shortcuts ?? []).flatMap((shortcut: { icons?: unknown[] }) => shortcut.icons ?? [])]) {
        if (typeof icon.src === 'string') icon.src = resolve(icon.src);
      }
      output = JSON.stringify(manifest);
    }
    zip.file(outputPath, output);
  }

  for (const fonts of fontsByTask.values()) await fonts.check(zip);
  const navigation = await loadOverviewReviewNavigation(items, pages.map(page => ({
    ...page, archivePath: archivePath(page.taskId, page.path),
  })), interaction?.player);
  zip.file('index.html', navigation);
  if (interaction) {
    zip.file('start.html', navigation);
    interaction.addMetadata(zip, archivePath);
  }
  zip.file('overview.json', JSON.stringify({
    revision, items, pages,
    versions: tasks.filter(task => usedTasks.has(task.taskId)).map(({ taskId, version, manifest }) => ({ taskId, version, manifest })),
  }));
  const result = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (result.length >= MAX_BYTES) throw new ReviewArchiveError('评审稿 ZIP 必须小于 500 MB');
  return result;
}

function rewriteSrcset(value: string, rewrite: (ref: string) => string) {
  return value.replace(/(^|,)\s*(data:[^\s]+|[^\s,]+)([^,]*)/gi,
    (_match, delimiter, ref, descriptor) => `${delimiter} ${rewrite(ref)}${descriptor}`);
}

function rewriteCssUrls(value: string, rewrite: (ref: string) => string) {
  return value.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
    (_match, double, single, bare) => `url(${JSON.stringify(rewrite(double ?? single ?? bare))})`);
}

// A shared stylesheet may declare several equivalent formats and entire unused icon sets.
// Defer checking unavailable families until every page and @import has been visited.
class ReviewFonts {
  documents: string[] = [];
  private missing = new Map<string, MissingArchiveEntry>();
  private rules: Array<{ selector: string; value: string }> = [];

  rewrite(css: postcss.Root, rewrite: (ref: string) => string) {
    css.walkAtRules(/^font-face$/i, face => {
      let family = '';
      let missing: MissingArchiveEntry | undefined;
      let available = false;
      face.walkDecls(/^font-family$/i, decl => { family = decl.value.trim().replace(/^['"]|['"]$/g, '').toLowerCase(); });
      face.walkDecls(/^src$/i, decl => {
        if (!family) {
          decl.value = rewriteCssUrls(decl.value, rewrite);
          return;
        }
        const sources = postcss.list.comma(decl.value).flatMap(source => {
          try {
            const rewritten = rewriteCssUrls(source, rewrite);
            if (/url\(/i.test(source)) available = true;
            return [rewritten];
          } catch (error) {
            if (!(error instanceof MissingArchiveEntry)) throw error;
            missing ??= error;
            return [];
          }
        });
        if (sources.length) decl.value = sources.join(', ');
        else decl.remove();
      });
      if (missing && !available) {
        this.missing.set(family, missing);
        face.remove();
      }
    });
    css.walkDecls(/^(font|font-family|--.+)$/i, decl => {
      if (decl.parent?.type === 'rule') this.rules.push({ selector: decl.parent.selector, value: decl.value.toLowerCase() });
    });
  }

  async check(zip: JSZip) {
    if (!this.missing.size) return;
    for (const path of this.documents) {
      const $ = load(await zip.file(path)!.async('string'));
      const inline = $('[style],[face],[font-family]').toArray().map(node =>
        [node.attribs.style, node.attribs.face, node.attribs['font-family']].join(' ').toLowerCase());
      for (const [family, error] of this.missing) {
        const name = family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const matches = new RegExp(`(?:^|[\\s"':,(])${name}(?=$|[\\s"';,)!])`);
        if (inline.some(value => matches.test(value))) throw error;
        for (const { selector, value } of this.rules) {
          if (!matches.test(value)) continue;
          // Interactive states may be inactive in the static document. Only rule out simple selectors.
          const elements = selector.replace(/::?(?:before|after|hover|active|focus(?:-visible|-within)?)\b/gi, '');
          if (!elements.trim() || elements.includes(':')) throw error;
          try { if (!$.root().find(elements).length) continue; } catch { /* Cannot prove the font is unused. */ }
          throw error;
        }
      }
    }
  }
}

function rewriteCss(source: string, fonts: ReviewFonts, rewrite: (ref: string, extension?: string) => string) {
  const css = postcss.parse(source);
  fonts.rewrite(css, rewrite);
  css.walkDecls(node => {
    if (node.parent?.type === 'atrule' && /^font-face$/i.test(node.parent.name) && /^src$/i.test(node.prop)) return;
    node.value = rewriteCssUrls(node.value, rewrite);
  });
  css.walkAtRules(node => {
    const isImport = node.name.toLowerCase() === 'import';
    if (isImport && /^["']/.test(node.params)) {
      node.params = node.params.replace(/^(["'])(.*?)\1/, (_match, _quote, ref) => JSON.stringify(rewrite(ref, '.css')));
    } else {
      node.params = rewriteCssUrls(node.params, ref => rewrite(ref, isImport ? '.css' : undefined));
    }
  });
  return css.toString();
}

function parseFile<T>(path: string, parse: () => T): T {
  try { return parse(); }
  catch (error) {
    if (error instanceof ReviewArchiveError) throw error;
    throw new ReviewArchiveError(`无法解析评审依赖：${path}`);
  }
}

function rewriteScript(source: string, rewrite: (ref: string, fromDocument?: boolean, worker?: boolean, extension?: string) => string) {
  const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx', 'importAttributes'] });
  const edits: Array<{ start: number; end: number; value: string }> = [];
  function literalValue(node: any): string | undefined {
    return node?.type === 'StringLiteral' ? node.value
      : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : undefined;
  }
  function literal(node: any, module = false, fromDocument = false, worker = false) {
    const value = literalValue(node);
    if (typeof value !== 'string' || (module && !/^(?:\.{1,2}\/|\/|[a-z]+:)/i.test(value))) return;
    const extension = (module || worker) && !/\.[a-z0-9]+(?:[?#]|$)/i.test(new URL(value, ORIGIN).pathname) ? '.js' : undefined;
    const result = rewrite(value, fromDocument, worker, extension);
    if (result !== value) edits.push({ start: node.start, end: node.end, value: JSON.stringify(result).replace(/</g, '\\u003c') });
  }
  function visit(node: any) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) {
      literal(node.source, true);
    }
    if (node.type === 'ObjectProperty' && (node.key.value === 'src' || (!node.computed && node.key.name === 'src'))) {
      const value = literalValue(node.value);
      if (value && !/^(?:blob|data):/i.test(value) && imageReference.test(value)) {
        // A runtime image src resolves against the HTML document, even in an imported module.
        literal(node.value, false, true);
      }
    }
    if (node.type === 'CallExpression') {
      if (node.callee.type === 'Import') literal(node.arguments[0], true);
      if (node.callee.name === 'fetch') literal(node.arguments[0], false, true);
      if (node.callee.name === 'importScripts') node.arguments.forEach((argument: unknown) => literal(argument));
    }
    if (node.type === 'NewExpression') {
      if (node.callee.name === 'URL' && node.arguments[1]?.object?.type === 'MetaProperty') literal(node.arguments[0]);
      if (['Worker', 'SharedWorker'].includes(node.callee.name)) {
        literal(node.arguments[0], false, true, true);
      }
    }
    Object.values(node).forEach(visit);
  }
  visit(ast.program);
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + value + source.slice(end);
  }
  return source;
}
