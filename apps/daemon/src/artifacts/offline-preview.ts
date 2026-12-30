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
  multiViewHtml: boolean;
}

export function checkOfflinePreviewableHtml(html: string): OfflinePreviewHtmlCheck {
  const document = load(html);
  const moduleHtml = hasTsModuleEntry(document);
  let ok = false;
  if (!moduleHtml) {
    try {
      assertResourcePaths(document, 'preview');
      ok = true;
    } catch {
      // The explicit check below owns the final classification.
    }
  }
  return {
    ok,
    moduleHtml,
    multiViewHtml: hasMultiViewHtmlDocument(document),
  };
}

const VIEW_SWITCH_CALL = /(?:classList\s*\.\s*(?:add|remove|toggle|replace)\s*\(|\.style\s*\.\s*(?:display|visibility)\s*=|\.hidden\s*=|setAttribute\s*\(\s*['"](?:hidden|aria-hidden|style)['"]|toggleAttribute\s*\(\s*['"]hidden['"]|\.style\s*\.\s*setProperty\s*\(|\.showModal\s*\(\s*\)|\.close\s*\(\s*\))/i;
const DOM_RENDER_CALL = /(?:\.innerHTML\s*=|\.outerHTML\s*=|\.textContent\s*=|\.replaceChildren\s*\(|\.insertAdjacentHTML\s*\(|\.appendChild\s*\(|\.insertBefore\s*\(|\.replaceChild\s*\()/i;
const VIEW_INTENT = /(?:pages?|views?|screens?|routes?|navigat|router|showPage|switchView|renderRoute)/i;
/** Script names an explicit page/view switch, not only a class toggle. */
const EXPLICIT_VIEW_SWITCH = /(?:showPage|switchView|renderRoute|setPage|setView|selectPage|selectView|activatePage|activateView|goToPage|navigateTo|currentPage|activePage|currentView|activeView|pageId|viewId|routeName)/i;
const ROUTE_EVENT = /(?:addEventListener\s*\(\s*['"](?:hashchange|popstate)['"]|on(?:hashchange|popstate)\s*=)/i;
const HISTORY_CHANGE = /(?:\bhistory\s*\.\s*(?:pushState|replaceState)\s*\(|\blocation\s*\.\s*hash\s*=)/i;
const ROUTE_SOURCE = /(?:location\s*\.\s*(?:hash|pathname|href|search)|\bURLSearchParams\b|hashchange|popstate)/i;
/** Navigation that only swaps a local panel, list or overlay is not page-level. */
const LOCAL_NAVIGATION = /(?:^|[^a-z0-9])(?:tabs?|tablist|tabpanel|breadcrumbs?|pagination|pager|toc|dropdowns?|popover|tooltips?|stepper|wizard|timeline|filters?|toolbar|actions?)(?:$|[^a-z0-9])|table of contents/i;
/** Page-shell navigation containers that are not `<nav>` or `role=navigation`. */
const PAGE_SHELL_NAVIGATION = /(?:^|[^a-z0-9])(?:nav|navs|navigation|sidenav|sidebar|sidebars|tabbar|menus?|primarynav|mainnav|globalnav|appnav|bottomnav|topnav|headernav|footernav)(?:$|[^a-z0-9])/i;
const NAVIGATION_ENTRY_SELECTOR = [
  'a[href]',
  'area[href]',
  '[data-route]',
  '[data-page]',
  '[data-view]',
  '[data-screen]',
  '[data-target]',
  '[data-nav]',
  '[data-nav-target]',
  '[onclick]',
  '[data-action]',
].join(',');
const VIEW_ROOT_ATTRIBUTES = ['id', 'data-page', 'data-view', 'data-screen', 'data-route', 'data-od-page-id'] as const;
const GENERIC_VIEW_TOKENS = new Set([
  'page', 'pages', 'view', 'views', 'screen', 'screens', 'route', 'routes',
  'main', 'content', 'app', 'root', 'container', 'wrapper', 'body', 'html',
  'layout', 'shell', 'panel', 'section', 'item', 'items',
]);
type CheerioNode = ReturnType<ReturnType<typeof load>> extends ArrayLike<infer N> ? N : never;

function identifierText(...values: Array<string | undefined>): string {
  return values
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase();
}

function namedViewTokens(...values: Array<string | undefined>): string[] {
  const text = identifierText(...values);
  const tokens = text.split(/[^a-z0-9]+/u).filter(Boolean);
  if (tokens.some(token => token === 'tab' || token === 'tabs' || token === 'tabpanel')) return [];
  if (!/(?:^|[^a-z0-9])(?:pages?|views?|screens?|routes?)(?:$|[^a-z0-9])/i.test(text)) return [];
  return tokens;
}

function inlineJavaScript(document: ReturnType<typeof load>, nodes: readonly unknown[]): string {
  const parts: string[] = [];
  document('script').each((_, node) => {
    const element = document(node);
    const type = element.attr('type')?.trim().toLowerCase() ?? '';
    if (type && !/(?:java|ecma)script|module/.test(type)) return;
    if (!element.attr('src')) parts.push(element.html() ?? element.text());
  });
  for (const node of nodes) {
    const attributes = (node as { attribs?: Record<string, string> }).attribs ?? {};
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith('on')) parts.push(value);
    }
  }
  return parts.join('\n');
}

function viewRoots(document: ReturnType<typeof load>, nodes: readonly CheerioNode[]): CheerioNode[] {
  const roots: CheerioNode[] = [];
  for (const node of nodes) {
    const tag = ((node as { tagName?: string }).tagName ?? '').toLowerCase();
    if (!tag || tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript') continue;
    const element = document(node);
    const role = element.attr('role')?.toLowerCase();
    if (role === 'tabpanel' || role === 'tab') continue;
    const hasDirectMarker = element.attr('data-page') !== undefined
      || element.attr('data-view') !== undefined
      || element.attr('data-screen') !== undefined
      || element.attr('data-route') !== undefined
      || element.attr('data-od-page-id') !== undefined;
    const tokens = namedViewTokens(
      element.attr('id'),
      element.attr('class'),
      element.attr('data-page'),
      element.attr('data-view'),
      element.attr('data-screen'),
      element.attr('data-route'),
    );
    if (hasDirectMarker || tokens.length > 0) roots.push(node);
  }
  const rootSet = new Set(roots);
  return roots.filter((node) => {
    let parent = (node as unknown as { parent?: CheerioNode }).parent;
    while (parent) {
      if (rootSet.has(parent)) return false;
      parent = (parent as unknown as { parent?: CheerioNode }).parent;
    }
    return true;
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Element ancestors between a node and `<body>`, ignoring html/body themselves. */
function pageShellDepth(node: unknown): number {
  let depth = 0;
  let parent = (node as { parent?: unknown }).parent;
  while (parent) {
    const tag = ((parent as { tagName?: string }).tagName ?? '').toLowerCase();
    if (!tag || tag === 'html' || tag === 'body') break;
    depth += 1;
    if (depth > 2) break;
    parent = (parent as { parent?: unknown }).parent;
  }
  return depth;
}

function navigationEntryTarget(
  document: ReturnType<typeof load>,
  node: CheerioNode,
): string | null {
  const element = document(node);
  for (const attribute of [
    'href',
    'data-route',
    'data-page',
    'data-view',
    'data-screen',
    'data-target',
    'data-nav',
    'data-nav-target',
    'data-action',
    'onclick',
  ]) {
    const value = element.attr(attribute)?.trim();
    if (value) return value;
  }
  return null;
}

function navigationEntryTargets(document: ReturnType<typeof load>, group: CheerioNode): Set<string> {
  const targets = new Set<string>();
  document(group).find(NAVIGATION_ENTRY_SELECTOR).each((_, node) => {
    const target = navigationEntryTarget(document, node);
    if (target) targets.add(target);
  });
  return targets;
}

function isLocalNavigationGroup(document: ReturnType<typeof load>, node: CheerioNode): boolean {
  const element = document(node);
  if (element.attr('role')?.trim().toLowerCase() === 'tablist') return true;
  return LOCAL_NAVIGATION.test(identifierText(
    element.attr('id'),
    element.attr('class'),
    element.attr('data-component'),
    element.attr('data-role'),
    element.attr('data-type'),
    element.attr('aria-label'),
  ));
}

/**
 * Page-shell navigation groups: an explicit navigation landmark, or a
 * top-level header/footer/aside, or a shell-level container named like the
 * application navigation. Local tab strips, breadcrumbs, pagination, table of
 * contents, dropdowns and toolbars are rejected.
 */
function findNavigationGroups(
  document: ReturnType<typeof load>,
  nodes: readonly CheerioNode[],
): CheerioNode[] {
  const groups: CheerioNode[] = [];
  const seen = new Set<CheerioNode>();
  const add = (node: CheerioNode): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (isLocalNavigationGroup(document, node)) return;
    if (navigationEntryTargets(document, node).size >= 2) groups.push(node);
  };

  document('nav, [role="navigation"]').each((_, node) => add(node));
  for (const node of nodes) {
    const tag = ((node as { tagName?: string }).tagName ?? '').toLowerCase();
    if (!tag) continue;
    if (tag !== 'header' && tag !== 'footer' && tag !== 'aside') {
      const element = document(node);
      const name = identifierText(
        element.attr('id'),
        element.attr('class'),
        element.attr('data-component'),
      );
      if (!PAGE_SHELL_NAVIGATION.test(name) || pageShellDepth(node) > 2) continue;
      add(node);
      continue;
    }
    if (pageShellDepth(node) > 2) continue;
    add(node);
  }
  return groups;
}

/** Names a script can use to reach one view root: its full id or any specific token. */
function viewRootIdentifiers(
  document: ReturnType<typeof load>,
  roots: readonly CheerioNode[],
): string[][] {
  return roots.map((node) => {
    const identifiers = new Set<string>();
    const add = (value: string | undefined): void => {
      for (const chunk of (value ?? '').split(/\s+/)) {
        const normalized = identifierText(chunk);
        if (!normalized) continue;
        if (/[^a-z0-9]/i.test(normalized)) identifiers.add(normalized);
        for (const token of normalized.split(/[^a-z0-9]+/u).filter(Boolean)) {
          if (token.length < 3 || GENERIC_VIEW_TOKENS.has(token)) continue;
          identifiers.add(token);
        }
      }
    };
    const element = document(node);
    for (const attribute of VIEW_ROOT_ATTRIBUTES) add(element.attr(attribute));
    add(element.attr('class'));
    return [...identifiers];
  });
}

function scriptReferencesIdentifier(script: string, identifier: string): boolean {
  const pattern = /^[a-z0-9]+$/i.test(identifier)
    // A bare word needs a boundary so `home` does not match `homepage`.
    ? new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(identifier)}(?:$|[^a-z0-9_-])`, 'i')
    // A compound id such as `page-home` is only ever written out in full.
    : new RegExp(escapeRegExp(identifier), 'i');
  return pattern.test(script);
}

function countReferencedViewRoots(script: string, rootIdentifiers: readonly (readonly string[])[]): number {
  let count = 0;
  for (const identifiers of rootIdentifiers) {
    if (identifiers.some(identifier => scriptReferencesIdentifier(script, identifier))) count += 1;
    if (count >= 2) return count;
  }
  return count;
}

/**
 * View containers a script addresses or renders without putting them in the
 * static DOM: `getElementById('page-home')`, `querySelector('#view-settings')`,
 * `data-page="home"` and `id="page-home"` inside template strings. Only names
 * that carry a page/view/screen/route token count, so ordinary element ids
 * (`app`, `list`, `detail`) never become views.
 */
function scriptViewRootNames(script: string): Set<string> {
  const names = new Set<string>();
  const add = (value: string | undefined): void => {
    for (const chunk of (value ?? '').split(/\s+/)) {
      const name = chunk.trim();
      if (name && namedViewTokens(name).length > 0) names.add(name.toLowerCase());
    }
  };
  for (const match of script.matchAll(/\bgetElementById\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) add(match[1]);
  for (const match of script.matchAll(/\bquerySelector(?:All)?\s*\(\s*['"]#([\w-]+)/g)) add(match[1]);
  for (const match of script.matchAll(/\bdata-(?:page|view|screen|route)\s*=\s*\\?["']([\w-]+)\\?["']/g)) add(`page-${match[1]}`);
  for (const match of script.matchAll(/\b(?:id|class)\s*=\s*\\?["']([^"'\\]+)\\?["']/g)) add(match[1]);
  return names;
}

/**
 * Detect the one shape that hurts review markers: a single document that acts
 * as an application shell and swaps whole page-level views. Anchor scrolling,
 * ordinary tabs, local panels and standalone detail overlays are not enough.
 * The page's local scripts count too: a mount shell renders its views and
 * navigation from script templates.
 */
function hasMultiViewHtmlDocument(
  document: ReturnType<typeof load>,
  externalScripts: readonly string[] = [],
): boolean {
  const nodes = document('body *').toArray();
  const script = [inlineJavaScript(document, nodes), ...externalScripts].join('\n');
  if (nodes.length === 0 && !script) return false;

  const roots = viewRoots(document, nodes);
  const rootIdentifiers = viewRootIdentifiers(document, roots);
  const domIdentifiers = new Set(rootIdentifiers.flat());
  const scriptRoots = [...scriptViewRootNames(script)].filter(name => !domIdentifiers.has(name));
  const referencedRoots = countReferencedViewRoots(script, rootIdentifiers) + scriptRoots.length;
  const hasSwitch = VIEW_SWITCH_CALL.test(script);
  const hasRender = DOM_RENDER_CALL.test(script);
  const viewIntent = VIEW_INTENT.test(script);
  const routeEvent = ROUTE_EVENT.test(script)
    || (HISTORY_CHANGE.test(script) && ROUTE_SOURCE.test(script));
  const rootsPresent = roots.length + scriptRoots.length >= 2;
  const switchEvidence = hasSwitch
    && (referencedRoots >= 2 || (rootsPresent && EXPLICIT_VIEW_SWITCH.test(script)));
  const routeEvidence = routeEvent
    && (hasRender || switchEvidence)
    && (rootsPresent || viewIntent);

  const navigationGroups = findNavigationGroups(document, nodes);
  if (navigationGroups.length === 0) {
    // A client-side router can replace page-level views without a navigation
    // landmark, but it still needs route events plus real content rendering.
    // A script-rendered shell carries both its navigation and its views in
    // templates: two switched view roots plus real rendering is enough.
    return routeEvidence || (scriptRoots.length >= 2 && hasSwitch && hasRender);
  }
  return switchEvidence || routeEvidence;
}

/**
 * Static multi-view check over the page and the local scripts it loads.
 * Inline scripts are read from the markup; `externalScripts` are the already
 * resolved sources of `<script src>` references, in document order.
 */
export function hasMultiViewHtml(html: string, externalScripts: readonly string[] = []): boolean {
  return hasMultiViewHtmlDocument(load(html), externalScripts);
}
