/**
 * Cross-runtime preview guard constants plus daemon-safe script builders.
 *
 * The srcDoc runtime consumes the shared redirect protocol constants; the
 * daemon uses the inert script builders to install equivalent passive guards
 * in a real-URL response without importing browser-app private source.
 */

export { createPoweredPreviewScanner, htmlNeedsPoweredPreview } from './powered-preview-scan.js';
export { buildPreviewSandboxShim, isPreviewExecutableScriptType } from './preview-sandbox-shim.js';
export { isApprovedFontStylesheetHref } from './preview-fonts.js';

export const PREVIEW_REDIRECT_GUARD_MAX_HOPS = 15;
export const PREVIEW_REDIRECT_GUARD_WINDOW_MS = 4000;
export const PREVIEW_REDIRECT_GUARD_SELF_REFRESH_MIN_DELAY_MS = 2000;
export const PREVIEW_REDIRECT_LOOP_MESSAGE = 'od:redirect-loop-blocked';
/**
 * URL preview responses above this size stay byte-for-byte streamable so the
 * daemon can honor Range requests and avoid buffering a very large document.
 * Callers must not claim URL guards are installed above this boundary.
 */
export const PREVIEW_URL_GUARD_MAX_HTML_BYTES = 2 * 1024 * 1024;

/** Bound full-document preloading and the extra scan after a powered hint. */
export const PREVIEW_NESTED_PRELOAD_MAX_HTML_BYTES = 16 * 1024 * 1024;

/** Matches the two writes intercepted by the nested preview bridge. */
export function previewHtmlWritesSrcdoc(source: string): boolean {
  return /(?:\.\s*srcdoc|\[\s*['"]srcdoc['"]\s*\])\s*=(?!=)|\bsetAttribute\s*\(\s*['"]srcdoc['"]/i.test(source);
}

/** Preserve the established Babel preview adapter. */
export function previewHtmlKeepsLegacyTransport(source: string): boolean {
  return /<script\b[^>]*\btype\s*=\s*["']?text\/babel\b/i.test(source);
}

export function isLocalVue2Script(src: string, template?: string): boolean {
  const path = src.trim();
  if (!path || /^(?:[a-z][\w+.-]*:|[\\/]{2}|#)/i.test(path)) return false;
  // Explicit bindings allow probing the live runtime even in a renamed bundle.
  return /(?:^|\/)vue(?:\.esm(?:\.browser)?)?(?:\.min)?\.js(?:[?#].*)?$/i.test(path)
    || Boolean(template && /(?:v-bind:|:)data-comment-(?:row-key|col-key|project-anchor)\s*=/i.test(template));
}

export function localVue2Module(importMap: string): string | null {
  try {
    const vue = (JSON.parse(importMap) as { imports?: { vue?: unknown } } | null)?.imports?.vue;
    return typeof vue === 'string' && /(?:^|\/)vue\.esm(?:\.browser)?(?:\.min)?\.js(?:[?#].*)?$/i.test(vue)
      && isLocalVue2Script(vue) ? vue : null;
  } catch {
    return null;
  }
}

export function previewHtmlHasVueCommentBindings(source: string): boolean {
  return /\bdata-comment-(?:project-anchor|row-key|col-key)\b/.test(source);
}

export function previewHtmlNeedsDocumentUrl(source: string, options?: { vueCommentSrcdoc?: boolean }): boolean {
  if (previewHtmlKeepsLegacyTransport(source)) return false;
  if (/\bhistory\s*\.\s*(?:pushState|replaceState)\s*\(|\b(?:BrowserRouter|createBrowserRouter|createWebHistory)\b/.test(source)) return true;
  // A standalone Vue 2 template must receive its directive before the root
  // compiles. Keep its isolated origin and use the application's srcDoc shell.
  if (options?.vueCommentSrcdoc && previewHtmlHasVueCommentBindings(source)
    && [...source.matchAll(/<script\b[^>]*\btype\s*=\s*(?:"importmap"|'importmap'|importmap(?=\s|>))[^>]*>([\s\S]*?)<\/script\s*>/gi)]
      .some(([, map]) => localVue2Module(map!))) return false;
  return (source.match(/<script\b[^>]*>/gi) ?? []).some((tag) => {
    if (!/(?:^|\s)type\s*=\s*(?:"module"|'module'|module(?=\s|>))/i.test(tag)) return false;
    const match = tag.match(/(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const src = match?.[1] ?? match?.[2] ?? match?.[3];
    return src === undefined || (!!src && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(src));
  });
}

export function previewHtmlHasLoadTimeLocationNavigation(source: string): boolean {
  if (/\blocation\s*\.\s*(?:reload|replace|assign)\s*\(/i.test(source)) return true;
  if (/\blocation\s*\.\s*href\s*=[^=]/i.test(source)) return true;
  if (/\b(?:window|document|self|top|parent)\s*\.\s*location\s*=[^=]/i.test(source)) return true;
  return false;
}

export function buildPreviewFocusGuard(): string {
  return `<script data-od-preview-focus-guard>(function(){
  var guardKey = Symbol.for('open-design.preview-focus-guard');
  // document.open() clears listeners but keeps the Window and its prototypes.
  // Rebind the existing guard instead of wrapping its focus methods again.
  if (typeof window[guardKey] === 'function') {
    window[guardKey]();
    return;
  }
  var lastTrustedInputAt = 0;
  var commentFocusId = '';
  var commentFocusUntil = 0;
  var commentFocusSelectors = [];
  function receiveCommentFocus(event){
    if (!event.isTrusted || event.source !== window.parent) return;
    var data = event.data;
    if (data?.type === 'od:comment-focus-cancel' && data.requestId === commentFocusId) {
      commentFocusSelectors = [];
    }
    if (data?.type !== 'od:comment-focus' || typeof data.requestId !== 'string'
      || data.requestId === commentFocusId) return;
    commentFocusId = data.requestId;
    commentFocusUntil = Date.now() + 2000;
    var steps = data.position?.artifactAnchor?.display?.steps;
    commentFocusSelectors = Array.isArray(steps) ? steps.filter(function(step){
      return step?.action === 'focus' && typeof step.trigger?.selector === 'string' && step.trigger.selector.length <= 1024;
    }).map(function(step){ return step.trigger.selector; }) : [];
    if (Array.isArray(data.interactionSteps)) commentFocusSelectors.push(...data.interactionSteps.filter(function(step){
      return step?.triggerAction === 'focus' && typeof step.trigger === 'string' && step.trigger.length <= 1024;
    }).map(function(step){ return step.trigger; }));
  }
  function consumeCommentFocus(target, options){
    if (options?.preventScroll !== true || Date.now() >= commentFocusUntil) return false;
    for (var i = 0; i < commentFocusSelectors.length; i++) {
      try {
        var matches = document.querySelectorAll(commentFocusSelectors[i]);
        if (matches.length === 1 && matches[0] === target) {
          commentFocusSelectors.splice(i, 1);
          return true;
        }
      } catch (_) {}
    }
    return false;
  }
  function userActivated(){
    return Date.now() - lastTrustedInputAt < 1000;
  }
  function markTrustedInput(event){
    if (event && event.isTrusted) lastTrustedInputAt = Date.now();
  }
  function bindFocusGuard(){
    lastTrustedInputAt = 0;
    commentFocusId = '';
    commentFocusUntil = 0;
    commentFocusSelectors = [];
    window.addEventListener('message', receiveCommentFocus);
    document.addEventListener('pointerdown', markTrustedInput, true);
    document.addEventListener('keydown', markTrustedInput, true);
  }
  Object.defineProperty(window, guardKey, { value:bindFocusGuard });
  bindFocusGuard();
  try {
    var nativeWindowFocus = window.focus && window.focus.bind(window);
    Object.defineProperty(window, 'focus', {
      configurable: true,
      writable: true,
      value: function(){
        if (userActivated() && nativeWindowFocus) return nativeWindowFocus();
      }
    });
  } catch (_) {}
  try {
    var nativeElementFocus = HTMLElement.prototype.focus;
    Object.defineProperty(HTMLElement.prototype, 'focus', {
      configurable: true,
      writable: true,
      value: function(options){
        if (consumeCommentFocus(this, options) || userActivated()) return nativeElementFocus.call(this, options);
      }
    });
  } catch (_) {}
})();</script>`;
}

export function buildPreviewRedirectGuard(
  options: { blockLoadTimeScriptRedirect?: boolean } = {},
): string {
  return `<script data-od-preview-redirect-guard>(function(){
  var NAME_PREFIX = '__odRedirectGuard=';
  var MAX_HOPS = ${PREVIEW_REDIRECT_GUARD_MAX_HOPS};
  var WINDOW_MS = ${PREVIEW_REDIRECT_GUARD_WINDOW_MS};
  var SELF_MIN_DELAY_MS = ${PREVIEW_REDIRECT_GUARD_SELF_REFRESH_MIN_DELAY_MS};
  var MESSAGE_TYPE = ${JSON.stringify(PREVIEW_REDIRECT_LOOP_MESSAGE)};
  var BLOCK_LOAD_TIME_SCRIPT_REDIRECT = ${options.blockLoadTimeScriptRedirect ? 'true' : 'false'};
  function nowMs(){ try { return Date.now(); } catch (_) { return 0; } }
  function readState(){
    try {
      var raw = window.name;
      if (typeof raw === 'string' && raw.indexOf(NAME_PREFIX) === 0) {
        var parsed = JSON.parse(raw.slice(NAME_PREFIX.length));
        if (parsed && typeof parsed.hops === 'number' && typeof parsed.windowStart === 'number') return parsed;
      }
    } catch (_) {}
    return null;
  }
  function writeState(state){
    try { window.name = NAME_PREFIX + JSON.stringify({ hops: state.hops, windowStart: state.windowStart }); } catch (_) {}
  }
  function clearState(){
    try { if (typeof window.name === 'string' && window.name.indexOf(NAME_PREFIX) === 0) window.name = ''; } catch (_) {}
  }
  function nextState(){
    var t = nowMs();
    var prev = readState();
    var withinWindow = prev && (t - prev.windowStart) <= WINDOW_MS;
    return { hops: (withinWindow ? prev.hops : 0) + 1, windowStart: withinWindow ? prev.windowStart : t };
  }
  function scheduleCandidateReset(state){
    try {
      if (typeof setTimeout !== 'function') return;
      setTimeout(function(){
        try {
          var current = readState();
          if (current && current.hops === state.hops && current.windowStart === state.windowStart) clearState();
        } catch (_) {}
      }, WINDOW_MS + 1);
    } catch (_) {}
  }
  function report(hops){
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: MESSAGE_TYPE, hops: hops }, '*');
      }
    } catch (_) {}
  }
  function recordScriptRedirectCandidate(){
    if (!BLOCK_LOAD_TIME_SCRIPT_REDIRECT) return;
    var state = nextState();
    if (state.hops > MAX_HOPS) {
      clearState();
      report(state.hops);
      return;
    }
    writeState(state);
    scheduleCandidateReset(state);
  }
  function metaRefreshes(){
    var out = [];
    try {
      var metas = document.getElementsByTagName('meta');
      for (var i = 0; i < metas.length; i++) {
        var equiv = metas[i].getAttribute ? metas[i].getAttribute('http-equiv') : null;
        if (equiv && String(equiv).toLowerCase() === 'refresh') out.push(metas[i]);
      }
    } catch (_) {}
    return out;
  }
  function parseContent(meta){
    var content = '';
    try { content = String(meta.getAttribute('content') || ''); } catch (_) {}
    var delayMatch = content.match(/^\\s*([0-9]+(?:\\.[0-9]+)?)/);
    var delayMs = delayMatch ? Math.round(parseFloat(delayMatch[1]) * 1000) : 0;
    var urlMatch = content.match(/[;,]\\s*url\\s*=\\s*['"]?\\s*([^'"\\s]+)/i);
    return { delayMs: delayMs, url: urlMatch ? urlMatch[1] : '' };
  }
  function currentArtifactHref(){
    try {
      var href = String(location.href || '');
      if (href === 'about:srcdoc') return String(document.baseURI || href);
      return href;
    } catch (_) { return ''; }
  }
  function isSelfTarget(url){
    if (!url) return true;
    try {
      var base = document.baseURI || location.href;
      return new URL(url, base).href === currentArtifactHref();
    } catch (_) { return false; }
  }
  function isFastSrcdocUrlHop(parsed){
    if (!parsed.url || parsed.delayMs > SELF_MIN_DELAY_MS) return false;
    try { return String(location.href || '') === 'about:srcdoc'; } catch (_) { return false; }
  }
  function neutralize(metas){
    for (var i = 0; i < metas.length; i++) {
      try { if (metas[i].parentNode) metas[i].parentNode.removeChild(metas[i]); } catch (_) {}
    }
    try { if (window.stop) window.stop(); } catch (_) {}
  }
  function evaluate(){
    var metas = metaRefreshes();
    if (!metas.length) {
      if (!BLOCK_LOAD_TIME_SCRIPT_REDIRECT) clearState();
      return;
    }
    var selfLoop = false;
    for (var i = 0; i < metas.length; i++) {
      var parsed = parseContent(metas[i]);
      if (parsed.delayMs <= SELF_MIN_DELAY_MS && isSelfTarget(parsed.url)) { selfLoop = true; break; }
      if (isFastSrcdocUrlHop(parsed)) { selfLoop = true; break; }
    }
    var state = nextState();
    if (selfLoop || state.hops > MAX_HOPS) {
      neutralize(metas);
      clearState();
      report(state.hops);
      return;
    }
    writeState(state);
  }
  recordScriptRedirectCandidate();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', evaluate);
  else evaluate();
})();</script>`;
}
