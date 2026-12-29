// Inline applications sometimes install a fetch router backed by embedded JSON.
// Its explicit new URL(input, location.href) ignores <base> in about:srcdoc.
// Keep the adapter local to that preview. Do not intercept network requests,
// rewrite authored scripts, or bake expiring preview credentials into the shim.
export function offlineFetchUrlShim(source: string): string {
  if (!/\bwindow\.fetch\s*=(?!=)/.test(source)
    || !/\bnew\s+Response\s*\(/.test(source)
    || !/\bnew\s+URL\s*\([^;\n]{1,256},\s*(?:window\.)?location\.href\s*\)/.test(source)) return '';

  return String.raw`
  if (location.href === 'about:srcdoc') {
    let router;
    let routes;
    window.URL = new Proxy(window.URL, {
      construct(NativeURL, args, target) {
        if (args[1] !== 'about:srcdoc' || typeof args[0] !== 'string' || args[0].startsWith('#')) {
          return Reflect.construct(NativeURL, args, target);
        }
        // Only recognize literal pathname checks in the installed mock, not
        // arbitrary /api/ substrings in the page, query string or asset path.
        if (router !== window.fetch) {
          router = window.fetch;
          const handler = typeof router === 'function' ? Function.prototype.toString.call(router) : '';
          routes = /\bnew\s+Response\s*\(/.test(handler)
            ? new Set(Array.from(handler.matchAll(/\.pathname\s*===?\s*['"](\/api\/[^'"]+)['"]/g), m => m[1]))
            : null;
        }
        if (!routes) return Reflect.construct(NativeURL, args, target);
        const url = Reflect.construct(NativeURL, [args[0], document.baseURI], target);
        // Clients can pre-resolve ./api/... before passing it to the router.
        // Strip only the exact host-injected directory, including subfolders.
        if (routes.size && document.querySelector('base[data-od-project-preview-base]')) {
          const base = new NativeURL(document.baseURI);
          if (url.origin === base.origin && base.pathname.endsWith('/') && url.pathname.startsWith(base.pathname)) {
            const path = url.pathname.slice(base.pathname.length - 1);
            if (routes.has(path)) url.pathname = path;
          }
        }
        return url;
      }
    });
  }`;
}
