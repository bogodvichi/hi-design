import type { ProjectPreviewUrlResponse } from '@open-design/contracts';

const MAX_PREVIEW_MODULE_PRELOADS = 8;

function parseModulePreview(html: string): DocumentFragment | null {
  if (typeof document === 'undefined' || !/<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)) return null;
  const template = document.createElement('template');
  template.innerHTML = html;
  const content = template.content;
  if (content.querySelector(
    'base, meta[http-equiv="content-security-policy" i], meta[name="referrer" i], '
    + 'script[type="module" i][crossorigin="use-credentials" i], script[type="module" i][integrity], script[type="module" i][referrerpolicy]',
  )) return null;
  return content;
}

/** Only the legacy fallback for documents authored as local ES modules uses a scoped base directly. */
export function canUseScopedModulePreview(html: string): boolean {
  const content = parseModulePreview(html);
  if (!content?.querySelector('script[type="importmap" i]')) return false;
  return Array.from(content.querySelectorAll('script[type="module" i][src]')).some(script => {
    const src = script.getAttribute('src')?.trim();
    return src && !/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(src) && /\.m?js(?:[?#]|$)/i.test(src);
  });
}

function scopedScriptUrl(value: string | null, base: URL, scope: string): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== base.protocol || url.host !== base.host || url.username || url.password
      || !url.pathname.startsWith(scope) || !/\.m?js$/i.test(url.pathname)) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

export function buildScopedModulePreloadLinks(
  html: string,
  baseHref: string,
  dependencies?: ProjectPreviewUrlResponse['modulePreloadDependencies'],
): string {
  let base: URL;
  try { base = new URL(baseHref); }
  catch { return ''; }
  if (!['http:', 'https:', 'od:'].includes(base.protocol)) return '';
  const scope = /^\/api\/projects\/[^/]+\/preview\/[\w-]+\//.exec(base.pathname)?.[0];
  if (!scope) return '';
  const content = parseModulePreview(html);
  const modules = content?.querySelectorAll('script[type="module" i]');
  if (!content || !modules?.length) return '';

  const existing = new Set(Array.from(content.querySelectorAll('link[rel~="modulepreload" i], link[rel~="preload" i][as="script" i]'),
    link => scopedScriptUrl(link.getAttribute('href'), base, scope)));
  const candidates = Array.from(modules, script => script.getAttribute('src'));
  const maps = content.querySelectorAll('script[type="importmap" i]');
  if (maps.length === 1) {
    try {
      const map = JSON.parse(maps[0]!.textContent ?? '');
      if (map?.integrity) return '';
      if (!map?.scopes && map?.imports && typeof map.imports === 'object') {
        for (const [key, value] of Object.entries(map.imports)) {
          if (!key.endsWith('/') && typeof value === 'string'
            && /^(?:\.\.?\/|\/|[a-z][a-z\d+.-]*:)/i.test(value)) candidates.push(value);
        }
      }
    } catch { /* A malformed map remains the browser's responsibility. */ }
  }

  const urls = new Set(candidates.map(value => scopedScriptUrl(value, base, scope))
    .filter((url): url is string => !!url));
  const children = new Set<string>();
  for (const entry of dependencies ?? []) {
    if (typeof entry?.module !== 'string' || !Array.isArray(entry.imports)) continue;
    const module = scopedScriptUrl(entry.module, base, scope);
    if (!module || !urls.has(module)) continue;
    for (const value of entry.imports) {
      const url = typeof value === 'string' ? scopedScriptUrl(value, base, scope) : null;
      if (url && !urls.has(url)) children.add(url);
    }
  }
  return [...urls, ...children].filter(url => !existing.has(url)).slice(0, MAX_PREVIEW_MODULE_PRELOADS).map(url => {
    const link = document.createElement('link');
    // Fetch the bytes without resolving the module graph before the authored import map.
    link.rel = 'preload';
    link.setAttribute('as', 'script');
    link.setAttribute('crossorigin', 'anonymous');
    if (children.has(url)) link.setAttribute('fetchpriority', 'low');
    link.href = url;
    link.setAttribute('data-od-preview-module-preload', '');
    return link.outerHTML;
  }).join('');
}
