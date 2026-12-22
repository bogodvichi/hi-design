import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { parse } from '@babel/parser';
import { load } from 'cheerio';
import postcss from 'postcss';
import { createShareAssetResolver, imageReference, rewriteShareMarkup, shareAssetPath as overviewSharePath } from './share-assets.ts';
import type { WorkspaceOverviewItem, WorkspaceOverviewSource } from '../../packages/contracts/src/api/workspace-overview.ts';
import { SHARE_REVIEW_LOOPBACK } from '../../packages/contracts/src/api/auth.ts';
import { isPreviewExecutableScriptType } from '../../packages/contracts/src/runtime/preview-sandbox-shim.ts';
import { isApprovedFontStylesheetHref } from '../../packages/contracts/src/runtime/preview-fonts.ts';

export { overviewSharePath };

// The opaque artifact srcDoc inherits this policy. Its scoped asset policy
// further restricts each document, including network access and the base URL.
export const OVERVIEW_SHARE_PAGE_CSP =
  `default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: data: blob:; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; font-src 'self' https: data:; frame-src 'self'; connect-src 'self' ${SHARE_REVIEW_LOOPBACK}; base-uri 'self'; form-action 'none'`;

export function overviewShareArtifactPolicy(allowRuntime: boolean): string {
  const embeddedRuntime = allowRuntime ? " data: blob: 'unsafe-eval'" : '';
  return `sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' https:${embeddedRuntime}; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; font-src 'self' https: data:; frame-src 'self'; base-uri 'none'; form-action 'none'`;
}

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

function rewriteViteDependencyMap(source: string, asset: (url: string) => string): string {
  return source.replace(
    /(__vite__mapDeps\b[\s\S]*?\bm\.f\s*=\s*\[)([\s\S]*?)(\])/g,
    (_match: string, prefix: string, dependencies: string, suffix: string) => `${prefix}${dependencies.replace(
      /(["'])((?:\.{1,2}\/|\/)[^"'\r\n]*)\1/g,
      (_dependency: string, quote: string, ref: string) => {
        const url = asset(ref);
        // Vite checks the entire URL for a .css suffix. A fragment keeps the signed request intact.
        const cssFragment = ref.endsWith('.css') && !url.endsWith('.css') ? '#style.css' : '';
        return `${quote}${url}${cssFragment}${quote}`;
      },
    )}${suffix}`,
  );
}

// Keep layout rules, conditional imports and cascade layers in the original sheet.
export function splitOverviewFonts(css: string) {
  const fonts: string[] = [];
  if (!/@(?:import|font-face)/i.test(css)) return { css, fonts };
  try {
    const sheet = postcss.parse(css);
    const rules = sheet.nodes.filter(node => node.type !== 'comment');
    if (rules.length && rules.every(node => node.type === 'atrule' && node.name.toLowerCase() === 'font-face')) {
      return { css, fonts, fontOnly: true };
    }
    for (const node of [...sheet.nodes]) {
      if (node.type === 'comment') continue;
      if (node.type !== 'atrule' || node.nodes || !/^(charset|layer|import)$/i.test(node.name)) break;
      if (node.name.toLowerCase() !== 'import') continue;
      const match = /^(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^'"\s()]+))\s*\)|"([^"]+)"|'([^']+)')$/i.exec(node.params);
      const ref = match?.slice(1).find(Boolean);
      if (!ref || !isApprovedFontStylesheetHref(ref)) continue;
      fonts.push(ref);
      node.remove();
    }
    return { css: fonts.length ? sheet.toString() : css, fonts };
  } catch {
    return { css, fonts: [] };
  }
}

export async function overviewFontImports(html: string, documentPath: string, readSheet: (path: string, key: string) => Promise<string | undefined>) {
  const $ = load(html);
  $('template').remove();
  const base = new URL(overviewSharePath(documentPath), 'https://overview.invalid/');
  // Empty lists mark a whole font sheet. Other entries defer only the listed imports.
  const fonts: Record<string, string[]> = {};
  for (const link of $('link[rel~="stylesheet" i][href]:not([integrity],[disabled],[media])').toArray()) {
    const href = link.attribs.href;
    if (!href || Object.hasOwn(fonts, href) || !URL.canParse(href, base)) continue;
    if (isApprovedFontStylesheetHref(href)) {
      fonts[href] = [];
      continue;
    }
    const url = new URL(href, base);
    const key = url.searchParams.get('asset_key');
    if (!key || url.origin !== base.origin || !/\.css$/i.test(url.pathname)) continue;
    const css = await readSheet(url.pathname.slice(1), key);
    if (!css) continue;
    const result = splitOverviewFonts(css);
    if (result.fontOnly || result.fonts.length) fonts[href] = result.fonts;
  }
  return fonts;
}

// A template can obtain its src from a function that assembles the file name at
// runtime. Only reuse URLs explicitly referenced as images by this same script.
function rewriteImageInterpolations(source: string, images: Map<string, string>) {
  if (!images.size || !/<img\b[^<>]*?\ssrc\s*=\s*["']\$\{/i.test(source)) return source;
  const insertions: { at: number; text: string }[] = [];
  const name = '__odShareImage_' + createHash('sha256').update(source).digest('hex').slice(0, 16);
  function visit(node: any) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'TemplateLiteral') {
      for (let i = 0; i < node.expressions.length; i++) {
        const before = node.quasis[i];
        const after = node.quasis[i + 1];
        const quote = /<img\b[^<>]*?\ssrc\s*=\s*(["'])$/i.exec(before.value.raw)?.[1];
        if (!quote || !after.value.raw.startsWith(quote)) continue;
        // Wrap the entire interpolation so the original expression runs exactly once.
        insertions.push({ at: before.end + 2, text: name + '((' }, { at: after.start - 1, text: '))' });
      }
    }
    Object.values(node).forEach(visit);
  }
  try {
    visit(parse(source, { sourceType: 'unambiguous', plugins: ['jsx', 'importAttributes'] }).program);
  } catch {
    return source;
  }
  if (!insertions.length) return source;
  for (const { at, text } of insertions.sort((a, b) => b.at - a.at)) {
    source = source.slice(0, at) + text + source.slice(at);
  }
  // One hoisted lookup per script, including when several classic scripts share a page.
  const cases = Array.from(images, ([ref, url]) => `case ${JSON.stringify(ref)}:return ${JSON.stringify(url)};`).join('');
  return `${source}\nfunction ${name}(src){switch(src){${cases}default:return src;}}\n`;
}

/** Give static imports and assets URLs that authorize just the named file. */
export function rewriteOverviewShareAssets(
  source: string, owner: string, type: 'html' | 'css' | 'js',
  files: readonly { path: string; digest: string }[], keyFor: (path: string) => string,
  documentPath = owner,
) {
  const resolve = createShareAssetResolver(files, keyFor);
  const asset = (ref: string, from = owner) => resolve(ref, from, documentPath);
  if (type !== 'js') source = rewriteShareMarkup(source, type, asset);
  if (type === 'html' || type === 'js') {
    source = source.replace(/(\b(?:from\s*|import\s*(?:\(\s*)?))(["'])((?:\.{1,2}\/|\/)[^"'\r\n]+)\2/g,
      (_match, prefix, quote, ref) => `${prefix}${quote}${asset(ref)}${quote}`);
  }
  if (type === 'js') {
    // Preview data assigns these image paths to DOM src, relative to the HTML.
    const images = new Map<string, string>();
    source = source.replace(/([,{]\s*["']?(?:src|image)["']?\s*:\s*|<img\b[^<>]*?\ssrc\s*=\s*)(["'])([^"'\\\r\n]+)\2/gi,
      (match, prefix, quote, ref: string) => {
        if (!imageReference.test(ref)) return match;
        const url = asset(ref, documentPath);
        if (url !== ref) images.set(ref, url);
        return `${prefix}${quote}${url}${quote}`;
      });
    source = rewriteImageInterpolations(source, images);
    source = rewriteViteDependencyMap(source, asset);
  }
  return type === 'html' ? rewriteImportMaps(source, asset) : source;
}
