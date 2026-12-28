import { load } from 'cheerio';

const RESOURCE_ATTRIBUTES: ReadonlyArray<readonly [selector: string, attributes: readonly string[]]> = [
  ['script[src]', ['src']],
  ['link[href]', ['href']],
  ['base[href]', ['href']],
  ['img[src]', ['src']],
  ['source[src]', ['src']],
  ['video', ['src', 'poster']],
  ['audio[src]', ['src']],
  ['track[src]', ['src']],
  ['iframe[src]', ['src']],
  ['embed[src]', ['src']],
  ['object', ['data', 'codebase']],
  ['input[src]', ['src']],
  ['image', ['href', 'xlink:href']],
  ['use', ['href', 'xlink:href']],
  ['feimage', ['href', 'xlink:href']],
];

export function isHtmlPath(filePath: string): boolean {
  return /\.(?:html?|xhtml)$/iu.test(filePath);
}

function isAllowedReference(value: string, mode: 'preview' | 'file'): boolean {
  const raw = value.trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('?')
    || /^data:/i.test(raw)) return true;
  if (/^https?:/i.test(raw)) return mode === 'preview';
  if (raw.startsWith('//') || raw.startsWith('/') || raw.startsWith('\\')
    || raw.includes('\\') || /^[a-z]:/i.test(raw)) return false;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return false;
  }
  if (decoded.startsWith('//') || decoded.startsWith('/')
    || decoded.startsWith('\\') || decoded.includes('\\')
    || /^[a-z]:/i.test(decoded)) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(decoded);
}

function referencesInSrcset(value: string): string[] {
  const references: string[] = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && /[\s,]/.test(value[index]!)) index += 1;
    if (index >= value.length) break;
    const start = index;
    const isData = /^data:/i.test(value.slice(index));
    if (isData) {
      while (index < value.length && !/\s/.test(value[index]!)) index += 1;
      references.push(value.slice(start, index));
      continue;
    }
    while (index < value.length && !/[\s,]/.test(value[index]!)) index += 1;
    const reference = value.slice(start, index);
    if (reference) references.push(reference);
    if (value[index] === ',') {
      index += 1;
      continue;
    }
    while (index < value.length && value[index] !== ',') index += 1;
    if (value[index] === ',') index += 1;
  }
  return references;
}

function assertCssReferences(css: string, check: (value: string) => void): void {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of withoutComments.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi,
  )) {
    check(match[1] ?? match[2] ?? match[3] ?? '');
  }
  for (const match of withoutComments.matchAll(
    /@import\s+(?:"([^"]*)"|'([^']*)')/gi,
  )) {
    check(match[1] ?? match[2] ?? '');
  }
}

/**
 * A TypeScript module entry cannot run in any browser; other module forms
 * (inline or compiled `.js`) work from a static HTTP server.
 */
function hasTsModuleEntry(document: ReturnType<typeof load>): boolean {
  return document('script[type="module" i][src]').toArray().some(node => {
    const src = (document(node).attr('src') ?? '').trim();
    const pathname = src.replace(/[?#].*$/, '');
    return /\.ts$/i.test(pathname);
  });
}

/** Static check for HTML that can open from a static HTTP server. */
export function assertOfflinePreviewableHtml(html: string): void {
  const document = load(html);
  if (hasTsModuleEntry(document)) {
    throw new Error('Offline-previewable HTML must not reference TypeScript module entries');
  }
  assertResourcePaths(document, 'preview');
}

/** Explicit file:// delivery has no HTTP origin for module loads. */
export function assertFileDeliveryHtml(html: string): void {
  const document = load(html);
  if (document('script[type]').toArray().some(node => document(node).attr('type')?.trim().toLowerCase() === 'module')) {
    throw new Error('Offline HTML must use classic scripts, without ES modules. Bundle scripts before delivery.');
  }
  assertResourcePaths(document, 'file');
}

function assertResourcePaths(document: ReturnType<typeof load>, mode: 'preview' | 'file'): void {
  const check = (value: string) => {
    if (!isAllowedReference(value, mode)) {
      throw new Error(mode === 'file'
        ? 'Offline HTML must use file-relative paths or embedded data URLs. Bundle network resources locally.'
        : 'Offline-previewable HTML must use file-relative or http(s) asset paths');
    }
  };
  for (const [selector, attributes] of RESOURCE_ATTRIBUTES) {
    document(selector).each((_, node) => {
      for (const attribute of attributes) {
        const value = document(node).attr(attribute);
        if (value !== undefined) check(value);
      }
    });
  }
  document('[srcset]').each((_, node) => {
    const value = document(node).attr('srcset') ?? '';
    referencesInSrcset(value).forEach(check);
  });
  document('style').each((_, node) => assertCssReferences(document(node).text(), check));
  document('[style]').each((_, node) => assertCssReferences(document(node).attr('style') ?? '', check));
}

export function isOfflinePreviewableHtml(html: string): boolean {
  try {
    assertOfflinePreviewableHtml(html);
    return true;
  } catch {
    return false;
  }
}

/** A TypeScript module entry hides a page from the grid and blocks sharing. */
export function hasModuleScriptHtml(html: string): boolean {
  return hasTsModuleEntry(load(html));
}

export interface OfflinePreviewHtmlCheck {
  ok: boolean;
  moduleHtml: boolean;
}

export function checkOfflinePreviewableHtml(html: string): OfflinePreviewHtmlCheck {
  const moduleHtml = hasModuleScriptHtml(html);
  return {
    ok: !moduleHtml && isOfflinePreviewableHtml(html),
    moduleHtml,
  };
}
