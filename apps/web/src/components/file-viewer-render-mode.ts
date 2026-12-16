/**
 * Decide between two HTML preview render strategies in FileViewer:
 *
 *   - URL-load: <iframe src="/api/projects/:id/raw/:file"> — the browser
 *     fetches each <script src> / <link href> as its own request. Source
 *     maps work, DevTools shows real filenames, per-asset HTTP caching
 *     applies, and a single broken file no longer takes down the whole
 *     iframe. This is the right default for multi-file artifacts (e.g.
 *     React prototypes that ship dozens of `.jsx` files).
 *
 *   - srcDoc inline: build a self-contained document (via buildSrcdoc),
 *     optionally with relative assets concatenated in by inlineRelative-
 *     Assets, and pass it via the iframe's srcDoc attribute. Required
 *     when we need to inject host-side bridges that cannot be served from
 *     the artifact itself (deck navigation, inspect/tweak controls), and
 *     useful as an explicit opt-in for self-contained exports.
 *
 * The two helpers below isolate the decision so it's directly unit-
 * testable without dragging the whole FileViewer React tree into a
 * jsdom harness.
 */

import { htmlNeedsPoweredPreview, isLocalVue2Script, previewHtmlHasVueCommentBindings, previewHtmlKeepsLegacyTransport, previewHtmlNeedsDocumentUrl } from '@open-design/contracts/runtime/preview-guards';

export { htmlNeedsPoweredPreview };

export interface UrlLoadDecision {
  /** Whether the viewer is showing the rendered preview vs. the raw source. */
  mode: 'preview' | 'source';
  /** The isolated application keeps its bridges and state in srcDoc. */
  applicationRuntime?: boolean;
  /** The task workspace needs editing and comment bridges from first paint. */
  taskToolbarBridges?: boolean;
  /** Treat as a slide deck — needs the deck postMessage bridge. */
  isDeck: boolean;
  /** Comment mode uses the srcDoc selection and observation bridge. */
  commentMode: boolean;
  /** Explicit HTML prototype page navigation needs the srcDoc comment bridge. */
  commentPages?: boolean;
  /** Modal comment state uses the same srcDoc bridge throughout the preview. */
  commentDialogs?: boolean;
  /** Persisted artifact evidence is projected by the srcDoc selection bridge. */
  artifactCommentEvidence?: boolean;
  /** The Vue 2 comment directive is registered before the artifact mounts. */
  vueCommentProjection?: boolean;
  /** Inspect mode is active — needs the srcdoc selection bridge for live tuning. */
  inspectMode?: boolean;
  /** Direct text edit is active. Needs host-owned srcDoc injection for source-path round trips. */
  editMode?: boolean;
  /** The artifact has its own script that listens for edit postMessages while URL-loaded. */
  urlModeBridge?: boolean;
  /** The URL-loaded artifact response includes the screenshot snapshot bridge. */
  urlSnapshotBridge?: boolean;
  /** Tweaks palette popover open or palette committed — needs the palette bridge. */
  paletteActive?: boolean;
  /** Draw annotations need a snapshot bridge for screenshot export. */
  drawMode?: boolean;
  /**
   * Artifact ships the class based tweaks template (`.tw-panel` / `.tw-hidden`)
   * and therefore needs the srcDoc tweaks bridge so the toolbar toggle can
   * detect availability and drive panel visibility. The bridge is injected by
   * buildSrcdoc and has no equivalent on the URL load path.
   */
  tweaksBridge?: boolean;
  /** User explicitly opted into the inline path via ?forceInline=1. */
  forceInline: boolean;
  /** The artifact needs the opaque-origin Web Storage/history sandbox shim. */
  needsSandboxShim?: boolean;
  /** The daemon-served URL response includes the sandbox shim. */
  urlSandboxGuard?: boolean;
  /**
   * The source references project files by site-root path (`/assets/x.css`),
   * confirmed against the project's file list (see
   * `file-viewer-preview-assets.ts`). URL-load resolves those against the app
   * origin root and 404s; only the srcDoc pipeline rewrites them into
   * resolvable asset URLs.
   */
  projectRootAssetRefs?: boolean;
  /**
   * The HTML source contains patterns that steal focus on load (e.g.
   * `window.focus()`, `element.focus()`). When true, forces the srcDoc path
   * so `injectPreviewFocusGuard` can suppress the focus grab.
   */
  needsFocusGuard?: boolean;
  /** The daemon-served URL response includes the focus guard. */
  urlFocusGuard?: boolean;
  /**
   * The HTML source contains a self-redirecting directive (a
   * `<meta http-equiv="refresh">`, or a load-time `location` navigation /
   * `location.reload()`) that can loop forever and freeze the preview. When
   * true, forces the srcDoc path so `injectPreviewRedirectGuard` (injected by
   * buildSrcdoc) is present to detect and break the loop.
   */
  needsRedirectGuard?: boolean;
  /** The daemon-served URL response includes the redirect-loop guard. */
  urlRedirectGuard?: boolean;
}

/**
 * Detect the class based tweaks template in an artifact source string.
 * Looks for the fixed `.tw-panel` / `.tw-hidden` selectors the skill ships in
 * `design-templates/tweaks/assets/wrap.html`. Returns false for null / empty
 * input so callers can pass `source` directly without a guard.
 */
export function hasTweaksTemplate(source: string | null | undefined): boolean {
  if (!source) return false;
  return /\btw-(?:panel|hidden)\b/.test(source);
}

/**
 * Returns true when an HTML file's preview iframe should load directly
 * from its raw URL (via `<iframe src=...>`) rather than through the
 * srcDoc inline path. Pure function — caller is responsible for the
 * non-HTML / source-mode early returns.
 */
export function shouldUrlLoadHtmlPreview(d: UrlLoadDecision): boolean {
  if (d.mode !== 'preview') return false;
  if (d.applicationRuntime || d.taskToolbarBridges) return false;
  if (d.isDeck || d.commentPages || d.commentDialogs || d.artifactCommentEvidence || d.vueCommentProjection) return false;
  if (d.commentMode) return false;
  // Inspect needs the selection bridge injected via buildSrcdoc; a raw
  // URL-loaded iframe has no listener to apply per-element overrides.
  if (d.inspectMode) return false;
  if (d.editMode) return false;
  // Palette tweaks need the srcDoc-side bridge — `<iframe src=URL>` has
  // no parent-injected listener to recolor against.
  if (d.paletteActive) return false;
  // Draw can stay on the URL-loaded iframe once the raw preview route has
  // injected its snapshot bridge; otherwise fall back to srcDoc so capture
  // still has a bridge to talk to.
  if (d.drawMode && !d.urlSnapshotBridge) return false;
  // The class based tweaks template relies on the srcDoc tweaks bridge
  // emitting `od:tweaks-available` on mount; on the URL load path the bridge
  // is never injected, so the toolbar toggle would stay disabled even though
  // the artifact ships a `.tw-panel`.
  if (d.tweaksBridge) return false;
  if (d.forceInline) return false;
  if (d.needsSandboxShim && !d.urlSandboxGuard) return false;
  if (d.needsFocusGuard && !d.urlFocusGuard) return false;
  // A self-redirecting document needs the redirect-loop guard on whichever
  // transport owns the document, or the iframe can reload itself forever
  // (nexu-io/open-design#710).
  if (d.needsRedirectGuard && !d.urlRedirectGuard) return false;
  // Root-relative project asset refs only resolve after the srcDoc pipeline
  // normalizes them (normalizeRootRelativeProjectAssetRefs); the URL-load
  // path serves the document untouched and the browser 404s each asset.
  if (d.projectRootAssetRefs) return false;
  return true;
}

export function hasUrlModeBridge(source: string | null | undefined): boolean {
  if (!source) return false;
  return /<script\b[^>]*\bsrc\s*=\s*["'][^"']*\bod-direct-edit\.js\b[^"']*["'][^>]*>/i.test(source);
}

export function htmlNeedsVueCommentProjection(source: string | null | undefined): boolean {
  if (!source || !previewHtmlHasVueCommentBindings(source)) return false;
  return [...source.matchAll(/<script\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
    .some(([, quoted, singleQuoted, unquoted]) => isLocalVue2Script(quoted ?? singleQuoted ?? unquoted!, source));
}

/**
 * Read the `forceInline` opt-out from a URL search string or an existing
 * URLSearchParams. Accepts `1`, `true`, `yes`, `on` (case-insensitive).
 * Anything else — including `0`, `false`, an unrelated value, or a
 * missing parameter — returns false.
 */
export function parseForceInline(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return false;
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const value = params.get('forceInline');
  if (value === null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

/**
 * Return true when the HTML source contains patterns that fail under the
 * URL-load iframe's bare `sandbox="allow-scripts"` (no `allow-same-origin`).
 *
 * The preview needs `injectSandboxShim` before any user script, which
 * polyfills `localStorage` / `sessionStorage` so artifacts that read them at
 * mount don't throw `SecurityError` and unmount the React tree. Settled,
 * bounded on-disk HTML can receive this guard from the daemon URL response;
 * in-memory or large streaming HTML remains on srcDoc.
 *
 * Scope is narrow on purpose. This helper detects three reliable signals
 * visible in the *document* source and requests the corresponding guard:
 *
 *   - `<script type="text/babel">` (quoted or unquoted): Babel-standalone
 *     XHR-fetches and evals sibling `.jsx`/`.tsx` files at runtime.
 *     Agent-emitted React prototypes in this style routinely read Web
 *     Storage from `useState` initializers.
 *   - Direct `localStorage` / `sessionStorage` mentions in the document
 *     source (covers inline scripts and plain HTML that calls them).
 *   - Any external `<script src="…">` (including `type="module"`): the
 *     parent string scan can't see the linked subresource's body, and
 *     agent-emitted artifacts commonly read Web Storage from an external
 *     `boot.js` / `app.js` at module eval (issue #2361). Conservatively
 *     guard any external script response so the shim is in place
 *     before that read happens. The alternative — fetching every script
 *     URL ahead of the iframe and scanning it — would duplicate work the
 *     browser is about to do and add round trips on every preview load,
 *     so the heuristic favors a passive guard over those additional requests.
 *
 * Remaining known limitation: dynamically injected scripts
 * (`document.createElement('script'); s.src = '…'; head.appendChild(s)`)
 * are still invisible to this scan because the literal `<script src=…>`
 * tag never appears in the source. Such artifacts will still URL-load and
 * still throw on Web Storage access at startup. Workaround for now: users
 * can opt the artifact into srcDoc with `?forceInline=1` or by toggling
 * Tweaks.
 *
 * Pure string scan — caller passes the same `source` already fetched for
 * preview rendering, so this adds no extra I/O. Heuristic by design: false
 * positives add a passive guard to that preview; false negatives are the same
 * blank-preview the user already hits.
 */
/**
 * Return true when the HTML source may call `.focus()` at load time, which
 * would steal focus from the host page in a URL-loaded iframe. The daemon URL
 * response or srcDoc path injects `injectPreviewFocusGuard` to suppress this.
 *
 * Detection covers two cases:
 *
 *   1. Inline `.focus(` calls and `autofocus` attributes — directly visible
 *      in the document source.
 *   2. External `<script src=...>` references — we cannot inspect the linked
 *      file's content, so we conservatively assume it may call focus.
 *
 * False positives add a passive focus guard, which is the safe direction.
 */
export function htmlNeedsFocusGuard(source: string): boolean {
  if (/\.\s*focus\s*\(/i.test(source)) return true;
  if (/\bautofocus\b/i.test(source)) return true;
  if (/<script\b[^>]*\bsrc\s*=/i.test(source)) return true;
  return false;
}

/** Local modules and authored storage need the same task origin as Workers. */
export function htmlNeedsApplicationPreview(source: string | null | undefined, poweredRequired = false): boolean {
  if (!source) return poweredRequired;
  // Babel artifacts retain their established source adapter.
  if (previewHtmlKeepsLegacyTransport(source)) return false;
  if (previewHtmlNeedsDocumentUrl(source)) return true;
  return poweredRequired || htmlNeedsPoweredPreview(source) || /\b(?:local|session)Storage\b/.test(source);
}

export function htmlNeedsSandboxShim(source: string): boolean {
  // Quote-optional: HTML5 permits unquoted attribute values
  // (`<script type=text/babel src=app.jsx>`). The trailing `\b` rejects
  // same-prefix word continuations like `text/babelish`. Hyphenated variants
  // (`text/babel-other`) still match because `\b` treats `-` as a non-word
  // boundary, but that's a harmless false positive — srcDoc fallback is
  // the safe direction. Tightening to a `(?=[\s>"'])` lookahead would also
  // reject hyphenated variants if a real case ever surfaces.
  if (/<script\s[^>]*\btype\s*=\s*["']?text\/babel\b/i.test(source)) return true;
  if (/\b(?:local|session)Storage\b/.test(source)) return true;
  // External `<script ... src=...>` — see issue #2361. `\s[^>]*?` requires at
  // least one whitespace after `<script` (so we don't match `<scripts>`-like
  // text or self-closing-ish edge cases) and stays non-greedy to keep the
  // search bounded to the tag itself. Lazy match avoids spilling into
  // unrelated `src=` attributes on later tags in the same document.
  if (/<script\s[^>]*?\bsrc\s*=/i.test(source)) return true;
  return false;
}

/**
 * Return true when the HTML source contains a self-redirecting directive that
 * can loop forever and freeze the preview iframe (nexu-io/open-design#710).
 * When true, FileViewer requires `injectPreviewRedirectGuard` on whichever
 * transport owns the document so the loop can be detected and broken.
 *
 * Detection covers the two families that produce the freeze:
 *
 *   1. `<meta http-equiv="refresh">` — the canonical HTML redirect; a
 *      self-target or a cycle reloads the frame endlessly.
 *   2. Inline load-time `location` navigation — `location.reload()`,
 *      `location.replace(...)`, `location.assign(...)`, or assigning
 *      `location`/`location.href`/`window.location`. Any of these run at parse
 *      time can re-navigate the frame in a loop. A redirect hidden exclusively
 *      in an external script is not statically visible to this source scan.
 *
 * Pure string scan over the same `source` already fetched for preview — no
 * extra I/O. Heuristic by design: a false positive adds a passive guard; a
 * false negative is the same unguarded preview as before.
 */
export function htmlNeedsRedirectGuard(source: string | null | undefined): boolean {
  if (!source) return false;
  // <meta http-equiv="refresh" ...> in any attribute order / quoting.
  if (/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?\s*refresh\b/i.test(source)) return true;
  // location.reload() / location.replace(...) / location.assign(...).
  if (/\blocation\s*\.\s*(?:reload|replace|assign)\s*\(/i.test(source)) return true;
  // location.href = ...  (an assignment, not a read — `=` not followed by `=`).
  if (/\blocation\s*\.\s*href\s*=[^=]/i.test(source)) return true;
  // window.location = ... / document.location = ... / self|top|parent.location = ...
  if (/\b(?:window|document|self|top|parent)\s*\.\s*location\s*=[^=]/i.test(source)) return true;
  return false;
}
