import { posix } from 'node:path';

export const shareAssetPath = (path: string) => path.split('/').map(part =>
  encodeURIComponent(part).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)).join('/');

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]!));

export const imageReference = /^[^?#]*\.(?:svg|png|jpe?g|webp|gif|ico|avif|bmp)(?:[?#]|$)/i;

export function createShareAssetResolver(
  files: Iterable<{ path: string; digest: string }>, keyFor?: (path: string) => string,
) {
  const manifest = new Set<string>();
  const blobs = new Map<string, string>();
  for (const file of files) {
    manifest.add(file.path);
    if (!blobs.has(file.digest)) blobs.set(file.digest, file.path);
  }
  const origin = 'https://share.invalid';
  return function resolve(ref: string, from: string, documentPath = from) {
    if (!ref || ref.startsWith('#') || ref.startsWith('//') || /^(?:data|blob):/i.test(ref)) return ref;
    // The task share already serves document-relative references as written.
    if (!keyFor && !ref.startsWith('/')) return ref;
    try {
      const url = new URL(ref, `${origin}/${shareAssetPath(from)}`);
      const blob = /\/hdw\/api\/workspaces\/[^/]+\/blobs\/([a-f0-9]{64})$/i.exec(url.pathname);
      let path = blob ? blobs.get(blob[1]!.toLowerCase())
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
      // Keep the existing explicit module specifiers for signed imports and preloads.
      if (keyFor && !imageReference.test(path)) {
        const relativeRoot = '../'.repeat(from.split('/').length - 1) || './';
        return `${relativeRoot}${shareAssetPath(path)}?asset_key=${keyFor(path)}${url.hash}`;
      }
      if (keyFor) url.searchParams.set('asset_key', keyFor(path));
      const relative = !blob && !ref.startsWith('/')
        ? ref.split(/[?#]/, 1)[0]
        : shareAssetPath(posix.relative(posix.dirname(from), path));
      return relative + url.search + url.hash;
    } catch {
      return ref;
    }
  };
}

export function rewriteShareMarkup(source: string, type: 'html' | 'css', asset: (ref: string) => string) {
  if (type === 'html') {
    source = source.replace(/(\s(?:src|href|poster|data-src)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (match, prefix, double, single, bare) => {
        const ref = (double ?? single ?? bare).replace(/&amp;/g, '&');
        const url = asset(ref);
        return url === ref ? match : `${prefix}"${escapeHtml(url)}"`;
      });
    source = source.replace(/(\s+srcset\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, _quote, list: string) =>
      /^\s*data:/i.test(list) ? match : `${prefix}"${escapeHtml(list.replace(/(^|,)\s*([^\s,]+)/g, (_part, delimiter, ref) => `${delimiter} ${asset(ref)}`))}"`);
  }
  source = source.replace(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (match, double, single, bare) => {
    const ref = double ?? single ?? bare;
    const url = asset(ref);
    return ref === url ? match : `url(${double !== undefined ? `"${url}"` : single !== undefined ? `'${url}'` : url})`;
  }).replace(/(@import\s+)(["'])(.*?)\2/gi, (_match, prefix, quote, ref) => `${prefix}${quote}${asset(ref)}${quote}`);
  return source;
}
