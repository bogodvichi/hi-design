import { load } from 'cheerio';

/**
 * Mirror of the daemon's task-side offline-preview check
 * (`apps/daemon/src/artifacts/offline-preview.ts`). The share-link service
 * rebuilds a public tree from the stored manifest, so it has to apply the
 * same rule at share time: a page is published only when it opens directly
 * from a file:// URL. Keep the two implementations in sync.
 */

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

const SOURCE_DIRECTORY_SEGMENTS = new Set(['src', 'source']);
const OUTPUT_DIRECTORY_SEGMENTS = new Set([
  '.output',
  'build',
  'dist',
  'out',
  'output',
  'preview-dist',
]);

export function isHtmlPath(filePath: string): boolean {
  return /\.(?:html?|xhtml)$/iu.test(filePath);
}

/** `src`/`source` pages are source code; a compiled output ancestor wins. */
export function isHiddenSourceHtmlPath(filePath: string): boolean {
  if (!isHtmlPath(filePath)) return false;
  const segments = filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
  const directories = segments.slice(0, -1);
  if (directories.some(segment => OUTPUT_DIRECTORY_SEGMENTS.has(segment.toLowerCase()))) return false;
  return directories.some(segment => SOURCE_DIRECTORY_SEGMENTS.has(segment.toLowerCase()));
}

export type ShareHtmlPathClass = 'output' | 'source' | 'check';

export function classifyShareHtmlPath(filePath: string): ShareHtmlPathClass | null {
  if (!isHtmlPath(filePath)) return null;
  const segments = filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
  const directories = segments.slice(0, -1);
  if (directories.some(segment => OUTPUT_DIRECTORY_SEGMENTS.has(segment.toLowerCase()))) return 'output';
  return directories.some(segment => SOURCE_DIRECTORY_SEGMENTS.has(segment.toLowerCase())) ? 'source' : 'check';
}

function isAllowedReference(value: string): boolean {
  const raw = value.trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('?')
    || /^(?:data:|https?:)/i.test(raw)) return true;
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

function assertCssReferences(css: string): void {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of withoutComments.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi,
  )) {
    if (!isAllowedReference(match[1] ?? match[2] ?? match[3] ?? '')) {
      throw new Error('Offline-previewable HTML must use file-relative or http(s) asset paths');
    }
  }
  for (const match of withoutComments.matchAll(
    /@import\s+(?:"([^"]*)"|'([^']*)')/gi,
  )) {
    if (!isAllowedReference(match[1] ?? match[2] ?? '')) {
      throw new Error('Offline-previewable HTML must use file-relative or http(s) asset paths');
    }
  }
}

/** Static check for HTML that can open directly from a file:// URL. */
export function assertOfflinePreviewableHtml(html: string): void {
  const document = load(html);
  document('script').each((_, node) => {
    const type = document(node).attr('type')?.trim().toLowerCase();
    if (type === 'module') {
      throw new Error('Offline-previewable HTML must use classic scripts, without ES modules');
    }
  });

  for (const [selector, attributes] of RESOURCE_ATTRIBUTES) {
    document(selector).each((_, node) => {
      for (const attribute of attributes) {
        const value = document(node).attr(attribute);
        if (value !== undefined && !isAllowedReference(value)) {
          throw new Error('Offline-previewable HTML must use file-relative or http(s) asset paths');
        }
      }
    });
  }
  document('[srcset]').each((_, node) => {
    const value = document(node).attr('srcset') ?? '';
    if (referencesInSrcset(value).some(reference => !isAllowedReference(reference))) {
      throw new Error('Offline-previewable HTML must use file-relative or http(s) asset paths');
    }
  });
  document('style').each((_, node) => assertCssReferences(document(node).text()));
  document('[style]').each((_, node) => assertCssReferences(document(node).attr('style') ?? ''));
}

export function isOfflinePreviewableHtml(html: string): boolean {
  try {
    assertOfflinePreviewableHtml(html);
    return true;
  } catch {
    return false;
  }
}
