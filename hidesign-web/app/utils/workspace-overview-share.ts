import { createHmac, timingSafeEqual } from 'node:crypto';
import { posix } from 'node:path';
import { load } from 'cheerio';
import type { WorkspaceOverviewItem, WorkspaceOverviewSource } from '../../../packages/contracts/src/api/workspace-overview.ts';
import { buildPreviewSandboxShim, isPreviewExecutableScriptType } from '../../../packages/contracts/src/runtime/preview-sandbox-shim.ts';
import { buildShareCommentSelection } from './share-preview-comments.ts';

export const overviewSharePath = (path: string) => path.split('/').map(part =>
  encodeURIComponent(part).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)).join('/');

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]!));

type OverviewPreviewSource = Pick<WorkspaceOverviewSource, 'id' | 'preview' | 'name' | 'path' | 'updated'>;

export function overviewPreviewData(
  title: string,
  base: string,
  items: WorkspaceOverviewItem[],
  sources: OverviewPreviewSource[],
  fileUrl: (item: WorkspaceOverviewItem, source: OverviewPreviewSource) => string =
    (item, source) => `${base}references/${encodeURIComponent(item.id)}/content/${overviewSharePath(source.path)}`,
) {
  const bySourceId = new Map(sources.map(source => [source.id, source]));
  const files = items.flatMap(item => {
    if (item.kind === 'folder') return [];
    const source = bySourceId.get(item.sourceId);
    const previewable = source && source.preview !== 'unsupported';
    return [{
      referenceId: item.id,
      name: item.name,
      filePath: source?.path ?? '',
      url: previewable ? fileUrl(item, source) : undefined,
      interactive: source?.preview === 'html',
      home: source?.preview === 'html' && /^(index|home|main|default)\.html?$/i.test(source.name),
      updated: source?.updated,
      unavailable: !source ? '源文件不可用' : !previewable ? '无法预览' : undefined,
    }];
  });
  const directory = items.map(item => item.kind === 'folder'
    ? { id: item.id, parentId: item.parentId, name: item.name, kind: item.kind }
    : { id: item.id, parentId: item.parentId, kind: item.kind });
  return { files, overview: { title, directory } };
}

export function overviewShareHasExecutableScripts(html: string): boolean {
  if (!/<script[\s/>]/i.test(html)) return false;
  const $ = load(html);
  $('template').remove();
  return $('script').toArray().some(script => isPreviewExecutableScriptType(script.attribs.type));
}

export function injectOverviewReviewBridge(html: string, allowRuntime: boolean) {
  // Keep the executable artifact opaque to the share page. The bridge exchanges
  // viewport coordinates only; comment text, session and mutations stay in the parent.
  const script = `${allowRuntime ? buildPreviewSandboxShim() : ''}<script>(function(){
    if (window.parent === window) return;
    function reportScroll() {
      window.parent.postMessage({type:'overview-review-scroll', x:window.scrollX, y:window.scrollY,
        anchorBridge:typeof window.__odScheduleCommentTargets === 'function'}, location.origin);
    }
    window.addEventListener('scroll', reportScroll, {passive:true});
    window.addEventListener('message', function(event) {
      if (event.source !== window.parent || event.origin !== location.origin || !event.data) return;
      if (event.data.type === 'overview-review-measure') reportScroll();
      if (event.data.type === 'overview-review-goto' && Number.isFinite(event.data.x) && Number.isFinite(event.data.y)) {
        window.scrollTo(Math.max(0,event.data.x - innerWidth / 2), Math.max(0,event.data.y - innerHeight / 2));
        reportScroll();
      }
    });
  })();</script>`;
  html += buildShareCommentSelection();
  const head = /<head(?:\s[^>]*)?>/i;
  if (head.test(html)) return html.replace(head, match => match + script);
  return html.replace(/^(\s*<!doctype[^>]*>)?/i, match => match + script);
}

export function overviewAssetKey(linkId: string, referenceId: string, sourceId: string, manifest: string, path: string) {
  return createHmac('sha256', linkId).update(JSON.stringify([referenceId, sourceId, manifest, path])).digest('base64url');
}

export function validOverviewAssetKey(value: unknown, expected: string) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
    && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rewriteImportMaps(html: string, asset: (url: string) => string): string {
  if (!/importmap/i.test(html)) return html;
  const $ = load(html, { sourceCodeLocationInfo: true });
  $('template').remove();
  const isUrl = /^(?:\.{1,2}\/|\/|[a-z][a-z\d+.-]*:)/i;
  const bindings = (entries: unknown) => isRecord(entries)
    ? Object.fromEntries(Object.entries(entries).map(([specifier, address]) => [
      isUrl.test(specifier) ? asset(specifier) : specifier,
      typeof address === 'string' && isUrl.test(address) ? asset(address) : address,
    ]))
    : entries;
  for (const script of $('script:not([src])').toArray().reverse()) {
    if (script.attribs.type?.trim().toLowerCase() !== 'importmap') continue;
    const { startTag, endTag } = script.sourceCodeLocation ?? {};
    if (!startTag || !endTag) continue;
    const raw = html.slice(startTag.endOffset, endTag.startOffset);
    let map: unknown;
    try { map = JSON.parse(raw); } catch { continue; }
    if (!isRecord(map)) continue;
    if ('imports' in map) map.imports = bindings(map.imports);
    if (isRecord(map.scopes)) map.scopes = Object.fromEntries(
      Object.entries(map.scopes).map(([scope, entries]) => [asset(scope), bindings(entries)]),
    );
    if (isRecord(map.integrity)) map.integrity = Object.fromEntries(
      Object.entries(map.integrity).map(([url, integrity]) => [asset(url), integrity]),
    );
    const rewritten = JSON.stringify(map).replace(/</g, '\\u003c');
    html = html.slice(0, startTag.endOffset) + rewritten + html.slice(endTag.startOffset);
  }
  return html;
}

/** Give static imports and assets URLs that authorize just the named file. */
export function rewriteOverviewShareAssets(
  source: string, owner: string, type: 'html' | 'css' | 'js',
  files: readonly { path: string; digest: string }[], keyFor: (path: string) => string,
  documentPath = owner,
) {
  const manifest = new Set(files.map(file => file.path));
  const origin = 'https://overview.invalid';
  function asset(ref: string, from = owner) {
    if (!ref || ref.startsWith('#')) return ref;
    try {
      const url = new URL(ref, `${origin}/${overviewSharePath(from)}`);
      const blob = /\/hdw\/api\/workspaces\/[^/]+\/blobs\/([a-f0-9]{64})$/.exec(url.pathname);
      let path = blob ? files.find(file => file.digest === blob[1])?.path
        : url.origin === origin ? decodeURIComponent(url.pathname.slice(1)) : undefined;
      if (!blob && path && ref.startsWith('/') && url.origin === origin) {
        // A build can mount its root at any directory containing the entry point.
        for (let dir = posix.dirname(documentPath); dir !== '.'; dir = posix.dirname(dir)) {
          const candidate = `${dir}/${path}`;
          if (!manifest.has(candidate)) continue;
          path = candidate;
          break;
        }
      }
      if (!path || !manifest.has(path)) return ref;
      // Root-level module imports still need an explicit relative prefix.
      const relativeRoot = '../'.repeat(from.split('/').length - 1) || './';
      return `${relativeRoot}${overviewSharePath(path)}?asset_key=${keyFor(path)}${url.hash}`;
    } catch {
      return ref;
    }
  }
  if (type === 'html') {
    source = source.replace(/(\s(?:src|href|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (match, prefix, double, single, bare) => {
        const ref = (double ?? single ?? bare).replace(/&amp;/g, '&');
        const url = asset(ref);
        return url === ref ? match : `${prefix}"${escapeHtml(url)}"`;
      });
    source = source.replace(/(\s+srcset\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, _quote, list: string) =>
      /^\s*data:/i.test(list) ? match : `${prefix}"${escapeHtml(list.replace(/(^|,)\s*([^\s,]+)/g, (_part, delimiter, ref) => `${delimiter} ${asset(ref)}`))}"`);
  }
  if (type === 'html' || type === 'css') {
    source = source.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (match, double, single, bare) => {
      const ref = double ?? single ?? bare;
      const url = asset(ref);
      return ref === url ? match : `url(${double !== undefined ? `"${url}"` : single !== undefined ? `'${url}'` : url})`;
    }).replace(/(@import\s+)(["'])(.*?)\2/gi, (_match, prefix, quote, ref) => `${prefix}${quote}${asset(ref)}${quote}`);
  }
  if (type === 'html' || type === 'js') {
    source = source.replace(/(\b(?:from\s+|import\s*(?:\(\s*)?))(["'])((?:\.{1,2}\/|\/)[^"'\r\n]+)\2/g,
      (_match, prefix, quote, ref) => `${prefix}${quote}${asset(ref)}${quote}`);
  }
  if (type === 'js') {
    // Preview data assigns these image paths to DOM src, relative to the HTML.
    source = source.replace(/([,{]\s*(?:"src"|'src'|src)\s*:\s*)(["'])([^"'\\\r\n]+)\2/g,
      (match, prefix, quote, ref: string) => {
        if (!/\.(?:svg|png|jpe?g|webp|gif|ico|avif|bmp)(?:[?#]|$)/i.test(ref)) return match;
        return `${prefix}${quote}${asset(ref, documentPath)}${quote}`;
      });
  }
  return type === 'html' ? rewriteImportMaps(source, asset) : source;
}
