import { applyProjectFileTextEdits } from '@open-design/contracts';
import { emptyManualEditStyles, MANUAL_EDIT_STYLE_PROPS, type ManualEditFields, type ManualEditPatch, type ManualEditStyles } from './types';
import { interactionRules, replaceInteractionRules } from './interaction-styles';
import { FLOW_CONTAINERS, RESTRICTED_CHILDREN } from './layout-drag';
import { manualEditDomPathForElement, MANUAL_EDIT_DISCOVERY_SELECTOR } from './bridge';
import { manualEditRuntimeSelector, NESTED_TARGET_KEYS, syncNestedOverrides, uniqueRuntimeElement } from './runtime-target';
import type { SourceChange, SourceEdit, SourceNode } from './source-edit-plan';
import { requestSourceEdits, type SourceEditRequest } from './source-edit-worker-client';
import { nestedScriptArgument, nestedSrcdocInstallerSource } from '../runtime/nested-srcdoc';

const MANUAL_EDIT_RUNTIME_OVERRIDES_ID = 'od-manual-edit-runtime-overrides';
const MANUAL_EDIT_RUNTIME_APPLY_ID = 'od-manual-edit-runtime-apply';
const NESTED_MANUAL_EDIT_APPLY_ID = 'od-manual-edit-nested-apply';
export const RUNTIME_OVERRIDE_APPLIER_SOURCE = `
(function () {
  function readOverrides() {
    var node = document.getElementById('od-manual-edit-runtime-overrides');
    if (!node) return {};
    try {
      var parsed = JSON.parse(node.textContent || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }
  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/"/g, '\\\\"');
  }
  var uniqueElement = ${uniqueRuntimeElement.toString()};
  var syncNested = ${syncNestedOverrides.toString()};
  var keyedSheet;
  function byId(id) {
    if (id.startsWith('runtime:body ')) return uniqueElement(id.slice(8));
    if (id.indexOf('runtime:') === 0) return document.querySelector(id.slice('runtime:'.length));
    return document.querySelector('[data-od-id="' + cssEscape(id) + '"]');
  }
  function textValue(value) {
    return value == null ? '' : String(value);
  }
  function applyAll() {
    var data = readOverrides();
    if (data.states || data.keyedStyles) {
      if (!keyedSheet) {
        keyedSheet = document.createElement('style');
        document.head.appendChild(keyedSheet);
      }
      var scopes = {};
      for (var id of Object.keys(data.states || {})) {
        if (id.startsWith('runtime:body ')) scopes[id.slice(8)] = data.states[id].scope;
      }
      syncNested(data.keyedStyles || {}, scopes, keyedSheet, uniqueElement);
    }
    Object.keys(data.text || {}).forEach(function (id) {
      var el = byId(id);
      var value = textValue(data.text[id]);
      if (el && el.textContent !== value) el.textContent = value;
    });
    Object.keys(data.links || {}).forEach(function (id) {
      var el = byId(id);
      var value = data.links[id] || {};
      if (!el) return;
      var text = textValue(value.text);
      var href = textValue(value.href);
      if (el.textContent !== text) el.textContent = text;
      if (href && el.getAttribute('href') !== href) el.setAttribute('href', href);
    });
    Object.keys(data.images || {}).forEach(function (id) {
      var el = byId(id);
      var value = data.images[id] || {};
      if (!el) return;
      var src = textValue(value.src);
      var alt = textValue(value.alt);
      if (src && el.getAttribute('src') !== src) el.setAttribute('src', src);
      if (el.getAttribute('alt') !== alt) el.setAttribute('alt', alt);
    });
    Object.keys(data.attrs || {}).forEach(function (id) {
      var el = byId(id);
      var attrs = data.attrs[id] || {};
      if (!el) return;
      Object.keys(attrs).forEach(function (name) {
        if (!/^[a-zA-Z_:][a-zA-Z0-9_:.-]*$/.test(name)) return;
        if (/^data-od-/.test(name)) return;
        var value = textValue(attrs[name]);
        if (value.trim() === '') {
          if (el.hasAttribute(name)) el.removeAttribute(name);
        } else if (el.getAttribute(name) !== value) {
          el.setAttribute(name, value);
        }
      });
    });
    Object.keys(data.html || {}).forEach(function (id) {
      var el = byId(id);
      if (!el) return;
      var template = document.createElement('template');
      template.innerHTML = textValue(data.html[id]);
      if (template.content.children.length !== 1) return;
      var next = template.content.children[0];
      if (!next.getAttribute('data-od-id')) next.setAttribute('data-od-id', id);
      if (el.outerHTML === next.outerHTML) return;
      el.replaceWith(next);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyAll, { once: true });
  else applyAll();
  var root = document.body;
  if (window.MutationObserver && root) {
    var pending = 0;
    new MutationObserver(function (changes) {
      if (pending || changes.every(function(change) { return change.target.closest?.('[data-od-edit-guides-layer]'); })) return;
      pending = window.setTimeout(function () {
        pending = 0;
        applyAll();
      }, 0);
    }).observe(root, { childList: true, subtree: true, attributeFilter: ${JSON.stringify(NESTED_TARGET_KEYS)} });
  }
})();`;
interface RuntimeContentOverrides {
  states?: Record<string, { scope: string; css: string }>;
  text?: Record<string, string>;
  links?: Record<string, { text: string; href: string }>;
  images?: Record<string, { src: string; alt: string }>;
  attrs?: Record<string, Record<string, string>>;
  html?: Record<string, string>;
}

type ManualEditElementPatch = Extract<ManualEditPatch, { id: string }>;

export interface ManualEditPatchResult {
  ok: boolean;
  source: string;
  movedId?: string;
  error?: string;
  code?: 'MANUAL_EDIT_LAST_RENDERED_ELEMENT';
}

export function applyManualEditPatch(source: string, patch: ManualEditPatch): ManualEditPatchResult {
  if (patch.kind === 'set-full-source') return { ok: true, source: patch.source };

  const doc = parseSource(source);
  if (!doc) return { ok: false, source, error: 'Could not parse source.' };
  const result = editManualDocument(doc, patch);
  return result.ok ? { ...result, source: serializeSource(doc, source) } : { ...result, source };
}

/** Preserve untouched source and use the existing DOM edit rules for both save paths. */
export async function prepareManualEditSource(
  source: string,
  patch: ManualEditPatch,
  resolveEdits: (request: SourceEditRequest) => Promise<SourceEdit[] | null> = requestSourceEdits,
): Promise<ManualEditPatchResult & { edits?: SourceEdit[] }> {
  if (patch.kind === 'set-full-source') return { ok: true, source: patch.source };
  const doc = parseSource(source);
  if (!doc) return { ok: false, source, error: 'Could not parse source.' };
  if (patch.kind === 'move-element') {
    const move = moveElement(doc, patch);
    if (!move) return { ok: false, source };
    const changes = [move.change];
    const edits = await resolveEdits({ kind: 'ranges', source, changes })
      ?? (await import('./source-edit-plan')).buildSourceRangeEdits(source, changes);
    if (!edits) return { ok: false, source };
    const next = applyProjectFileTextEdits(source, edits);
    // Reject parser repairs, implicit closing tags and ambiguous locations.
    // A structural edit must round-trip to exactly the requested DOM.
    const parsed = parseSource(next);
    doc.body.normalize();
    parsed?.body.normalize();
    if (!parsed || !doc.body.isEqualNode(parsed.body)) return { ok: false, source };
    return { ok: true, source: next, edits, movedId: move.movedId };
  }
  const collectChanges = planManualEditChanges(doc, source, patch);
  const result = editManualDocument(doc, patch);
  if (!result.ok) return { ...result, source };
  const changes = collectChanges?.();
  if (changes) {
    const edits = changes.length ? await resolveEdits({ kind: 'ranges', source, changes }) : [];
    if (edits) return { ok: true, source: applyProjectFileTextEdits(source, edits), edits };
  }
  return { ok: true, source: serializeSource(doc, source) };
}

function editManualDocument(
  doc: Document,
  patch: Exclude<ManualEditPatch, { kind: 'set-full-source' }>,
): Omit<ManualEditPatchResult, 'source'> {

  if (patch.kind === 'move-element') {
    const move = moveElement(doc, patch);
    return move ? { ok: true, movedId: move.movedId } : { ok: false };
  }
  if (patch.kind === 'set-token') {
    const changed = setCssToken(doc, patch.token, patch.value);
    return changed
      ? { ok: true }
      : { ok: false, error: `Token not found: ${patch.token}` };
  }

  const el = findEditableElement(doc, patch.id);
  if (patch.kind === 'set-style' && patch.interaction) {
    const { scope } = patch.interaction;
    const rules = interactionRules(patch.interaction, patch.styles);
    if (!rules) return { ok: false };
    if (manualEditRuntimeSelector(patch.id)?.startsWith('iframe#')) {
      // A srcdoc target has no element in the parent source. Keep its state
      // rules with the frame-local overrides, never on the parent document.
      const overrides = readRuntimeContentOverrides(doc);
      const states = overrides.states ??= {};
      const previous = states[patch.id];
      const prefix = patch.id.split(' > ')[0] + ' > ';
      if ((previous && previous.scope !== scope) || Object.entries(states).some(([id, entry]) =>
        id !== patch.id && id.startsWith(prefix) && entry.scope === scope)) return { ok: false };
      states[patch.id] = { scope, css: replaceInteractionRules(previous?.css ?? '', rules) };
      runtimeOverridesElement(doc).textContent = safeJsonForScript(overrides);
      ensureNestedRuntimeOverrideApplier(doc);
      return { ok: true };
    }
    if (!el || (el.hasAttribute('data-od-state-key') && el.getAttribute('data-od-state-key') !== scope)
      || Array.from(doc.querySelectorAll('[data-od-state-key="' + scope + '"]')).some(other => other !== el)) return { ok: false };
    el.setAttribute('data-od-state-key', scope);
    let sheet = doc.querySelector('style[data-od-state-styles]');
    if (!sheet) {
      sheet = doc.createElement('style');
      sheet.setAttribute('data-od-state-styles', '');
      doc.head.appendChild(sheet);
    }
    sheet.textContent = replaceInteractionRules(sheet.textContent ?? '', rules);
    return { ok: true };
  }
  if (!el) {
    const runtimeSelector = manualEditRuntimeSelector(patch.id);
    if (runtimeSelector) {
      let dynamic: { ok: boolean };
      if (patch.kind === 'set-style' || patch.kind === 'remove-element') {
        setRuntimeStyleOverride(doc, patch.id, patch.kind === 'remove-element' ? { display: 'none' } : patch.styles);
        dynamic = { ok: true };
      } else {
        dynamic = setRuntimeContentOverride(doc, patch);
      }
      if (dynamic.ok && runtimeSelector.startsWith('iframe#')) ensureNestedRuntimeOverrideApplier(doc);
      return dynamic.ok
        ? { ok: true }
        : { ok: false, error: `Unsupported runtime patch: ${patch.kind}` };
    }
    const dynamic = applyDynamicBrandKitPatch(doc, patch);
    return dynamic.ok
      ? { ok: true }
      : { ok: false, error: `Target not found: ${patch.id}` };
  }

  if (patch.kind === 'set-text') {
    if (hasElementChildren(el)) {
      const soleText = findSoleMeaningfulTextNode(el);
      if (!soleText) {
        return { ok: false, error: 'This element contains nested markup. Use the HTML tab instead.' };
      }
      soleText.nodeValue = patch.value;
    } else {
      el.textContent = patch.value;
    }
  } else if (patch.kind === 'set-link') {
    if (hasElementChildren(el)) {
      const currentText = el.textContent?.trim() ?? '';
      if (patch.text.trim() !== currentText) {
        // The label changed on a link that has element children (e.g. an
        // icon `<span>` beside a label `<span>`). Route the edit to the one
        // text node that carries the visible label instead of refusing
        // outright — see findSoleMeaningfulTextNode for the safety bound.
        const soleText = findSoleMeaningfulTextNode(el);
        if (!soleText) {
          return { ok: false, error: 'This link contains nested markup. Use the HTML tab to change its label.' };
        }
        soleText.nodeValue = patch.text;
      }
    } else {
      el.textContent = patch.text;
    }
    el.setAttribute('href', patch.href);
  } else if (patch.kind === 'set-image') {
    el.setAttribute('src', patch.src);
    el.setAttribute('alt', patch.alt);
  } else if (patch.kind === 'set-style') {
    setInlineStyles(el as HTMLElement, patch.styles);
  } else if (patch.kind === 'set-attributes') {
    setAttributes(el, patch.attributes);
  } else if (patch.kind === 'set-outer-html') {
    const replaced = replaceOuterHtml(doc, el, patch.html);
    if (!replaced.ok) {
      return {
        ok: false,
        error: 'error' in replaced ? replaced.error : 'Could not replace element HTML.',
      };
    }
  } else if (patch.kind === 'remove-element') {
    if (!el.parentElement) {
      return { ok: false, error: 'Cannot remove the root element.' };
    }
    if (el.parentElement === doc.body && isLastRenderableBodyChild(doc, el)) {
      return { ok: false, code: 'MANUAL_EDIT_LAST_RENDERED_ELEMENT', error: 'Cannot remove the last rendered element in the document.' };
    }
    el.remove();
  }

  return { ok: true };
}

function moveElement(doc: Document, patch: Extract<ManualEditPatch, { kind: 'move-element' }>) {
  function unique(id: string) {
    if (!id || manualEditRuntimeSelector(id)) return null;
    if (id === '__body__') return doc.body;
    const matches = doc.querySelectorAll(`[data-od-id="${cssEscape(id)}"],[data-od-source-path="${cssEscape(id)}"]`);
    if (matches.length) return matches.length === 1 ? matches[0]! : null;
    return /^path-\d+(?:-\d+)*$/.test(id) ? findElementByPath(doc, id) : null;
  }
  const el = unique(patch.id);
  const parent = unique(patch.parent);
  const from = unique(patch.from);
  const before = patch.before === null ? null : unique(patch.before);
  if (!el || !parent || !from || el.parentElement !== from || !doc.body.contains(el)
    || !doc.body.contains(parent) || el.contains(parent) || el === before
    || (patch.before !== null && before?.parentElement !== parent)
    || (parent === from && el.nextElementSibling === before)) return null;
  if (!el.matches(MANUAL_EDIT_DISCOVERY_SELECTOR) || el.matches(RESTRICTED_CHILDREN)
    || el.querySelector('script,style,base,link') || el.closest('template,[contenteditable=true]')) return null;
  for (const container of [parent, from]) {
    if (!container.matches(FLOW_CONTAINERS)
      || container.matches('ol,ul') !== el.matches('li')
      || Array.from(container.childNodes).some(node => node.nodeType === 3 && node.textContent?.trim())) return null;
  }
  const change: SourceChange = {
    kind: 'move', node: sourceNode(el), anchor: sourceNode(before ?? parent), at: before ? 'before' : 'end',
  };
  parent.insertBefore(el, before);
  const movedId = el.getAttribute('data-od-id') || el.getAttribute('data-od-source-path') || manualEditDomPathForElement(el);
  return { change, movedId };
}

function sourceNode(node: Node): SourceNode {
  const path: number[] = [];
  let current = node;
  while (current.parentNode) {
    const parent = current.parentNode;
    path.push(Array.prototype.indexOf.call(parent.childNodes, current));
    current = parent;
  }
  return { name: node.nodeType === 1 ? (node as Element).localName : node.nodeName, path: path.reverse() };
}

function escapeSourceText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function planManualEditChanges(doc: Document, source: string, patch: ManualEditPatch): (() => SourceChange[]) | null {
  if (!('id' in patch)) return null;
  if (manualEditRuntimeSelector(patch.id)) {
    if (patch.id.startsWith('runtime:iframe#') && !doc.getElementById(NESTED_MANUAL_EDIT_APPLY_ID)) return null;
    return isManualEditFullHtmlDocument(source) ? planRuntimeOverrideChanges(doc) : null;
  }
  if (patch.kind === 'set-style' && patch.interaction) {
    const el = findEditableElement(doc, patch.id);
    if (!el) return null;
    const node = sourceNode(el);
    const name = 'data-od-state-key';
    const before = el.getAttribute(name);
    const collect = planRuntimeOverrideChanges(doc);
    if (!collect) return null;
    return () => {
      const changes = collect();
      if (!before) changes.push({ kind: 'attribute', node, name, before, value: name + '="' + patch.interaction!.scope + '"' });
      return changes;
    };
  }
  if (patch.kind !== 'set-text' && patch.kind !== 'set-style' && patch.kind !== 'set-link' && patch.kind !== 'set-image') return null;
  const el = findEditableElement(doc, patch.id);
  if (!el || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;
  const element = sourceNode(el);
  const attrs = (patch.kind === 'set-link' ? ['href'] : patch.kind === 'set-image' ? ['src', 'alt'] : patch.kind === 'set-style' ? ['style'] : [])
    .map((name) => ({ name, before: el.getAttribute(name) }));
  const editsText = patch.kind === 'set-text' || patch.kind === 'set-link';
  const nestedText = editsText && hasElementChildren(el) ? findSoleMeaningfulTextNode(el) : null;
  const text = nestedText ? sourceNode(nestedText) : element;
  const textBefore = editsText ? (nestedText ?? el).textContent ?? '' : '';
  if (editsText && /^(?:script|style|textarea|plaintext|xmp|iframe|noembed|noframes|noscript|template|pre|listing)$/i.test(
    nestedText?.parentElement?.localName ?? el.localName,
  )) return null;

  return () => {
    const changes: SourceChange[] = [];
    for (const { name, before } of attrs) {
      const value = el.getAttribute(name);
      if (value !== before) changes.push({
        kind: 'attribute', node: element, name, before,
        value: value == null ? '' : `${name}="${escapeSourceText(value).replaceAll('"', '&quot;')}"`,
      });
    }
    if (editsText) {
      const value = (nestedText ?? el).textContent ?? '';
      if (value !== textBefore) {
        changes.push({ kind: nestedText ? 'text' : 'content', node: text, before: textBefore, value: escapeSourceText(value) });
      }
    }
    return changes;
  };
}

function planRuntimeOverrideChanges(doc: Document): (() => SourceChange[]) | null {
  const existing = doc.getElementById(MANUAL_EDIT_RUNTIME_OVERRIDES_ID);
  if (existing && existing.localName !== 'script') return null;
  const readElements = [
    () => doc.querySelector('style[data-od-manual-edit-runtime-overrides]'),
    () => doc.getElementById(MANUAL_EDIT_RUNTIME_OVERRIDES_ID),
    () => doc.getElementById(MANUAL_EDIT_RUNTIME_APPLY_ID),
    () => doc.querySelector('style[data-od-state-styles]'),
    () => doc.getElementById(NESTED_MANUAL_EDIT_APPLY_ID),
  ];
  const payload = doc.getElementById('od-brand-payload');
  const head = sourceNode(doc.head);
  const body = sourceNode(doc.body);
  const jsonAnchor = payload ? sourceNode(payload) : head;
  const before = readElements.map((read) => {
    const node = read();
    return node ? { node: sourceNode(node), value: node.textContent ?? '' } : null;
  });
  return () => {
    const changes: SourceChange[] = [];
    readElements.forEach((read, index) => {
      const node = read();
      if (!node) return;
      const previous = before[index];
      if (!previous) {
        changes.push({
          kind: 'insert', node: index === 1 ? jsonAnchor : index === 2 ? body : head,
          at: index === 1 && payload ? 'after' : 'end', value: node.outerHTML,
        });
      } else if (node.textContent !== previous.value) {
        changes.push({ kind: 'content', node: previous.node, before: previous.value, value: node.textContent ?? '' });
      }
    });
    return changes;
  };
}

export function readManualEditFields(source: string, id: string): ManualEditFields {
  const doc = readSourceDocument(source);
  const el = doc ? findEditableElement(doc, id) : null;
  if (!el) {
    const overrides = doc && manualEditRuntimeSelector(id) ? readRuntimeContentOverrides(doc) : {};
    return overrides.links?.[id] ?? overrides.images?.[id] ?? (overrides.text?.[id] !== undefined ? { text: overrides.text[id] } : {});
  }
  const kind = inferKind(el);
  if (kind === 'link') {
    return {
      text: el.textContent?.trim() ?? '',
      href: el.getAttribute('href') ?? '',
    };
  }
  if (kind === 'image') {
    return {
      src: el.getAttribute('src') ?? '',
      alt: el.getAttribute('alt') ?? '',
    };
  }
  return { text: el.textContent?.trim() ?? '' };
}

export function readManualEditRuntimeCss(source: string): string | null {
  const doc = readSourceDocument(source);
  return doc ? doc.querySelector('style[data-od-manual-edit-runtime-overrides]')?.textContent ?? '' : null;
}

export function readManualEditStyles(source: string, id: string): ManualEditStyles {
  const doc = readSourceDocument(source);
  const el = doc ? findEditableElement(doc, id) : null;
  if (!doc) return emptyManualEditStyles();
  const style = el ? (el as HTMLElement).style : doc.createElement('div').style;
  const selector = manualEditRuntimeSelector(id);
  if (!el && selector) {
    const css = doc.querySelector('style[data-od-manual-edit-runtime-overrides]')?.textContent ?? '';
    style.cssText = css.match(runtimeStyleRulePattern(selector))?.[1] ?? '';
  }
  return MANUAL_EDIT_STYLE_PROPS.reduce<ManualEditStyles>((acc, key) => {
    acc[key] = (style[key as unknown as keyof CSSStyleDeclaration] as string | undefined) ?? '';
    return acc;
  }, {} as ManualEditStyles);
}

export function readManualEditAttributes(source: string, id: string): Record<string, string> {
  const doc = readSourceDocument(source);
  const el = doc ? findEditableElement(doc, id) : null;
  if (!el) return doc && manualEditRuntimeSelector(id) ? readRuntimeContentOverrides(doc).attrs?.[id] ?? {} : {};
  const attrs: Record<string, string> = {};
  Array.from(el.attributes).forEach((attr) => {
    if (attr.name === 'data-od-runtime-id') return;
    attrs[attr.name] = attr.value;
  });
  return attrs;
}

export function readManualEditOuterHtml(source: string, id: string): string {
  const doc = readSourceDocument(source);
  if (doc && manualEditRuntimeSelector(id)) return readRuntimeContentOverrides(doc).html?.[id] ?? '';
  return (doc ? findEditableElement(doc, id)?.outerHTML : '') ?? '';
}

let readSnapshot: { source: string; document: Document } | undefined;

function readSourceDocument(source: string): Document | null {
  if (readSnapshot?.source === source) return readSnapshot.document;
  const parsed = parseSource(source);
  readSnapshot = parsed ? { source, document: parsed } : undefined;
  return parsed;
}

function parseSource(source: string): Document | null {
  if (typeof DOMParser !== 'undefined') {
    return new DOMParser().parseFromString(source, 'text/html');
  }
  if (typeof document !== 'undefined') {
    const doc = document.implementation.createHTMLDocument('');
    doc.documentElement.innerHTML = source;
    return doc;
  }
  return null;
}

function serializeSource(doc: Document, originalSource: string): string {
  if (!isManualEditFullHtmlDocument(originalSource)) {
    return (doc.head.querySelector('style[data-od-state-styles]')?.outerHTML ?? '') + doc.body.innerHTML;
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

export function isManualEditFullHtmlDocument(source: string): boolean {
  const normalized = firstSourceToken(source).slice(0, 32).toLowerCase();
  return normalized.startsWith('<!doctype') || normalized.startsWith('<html');
}

function firstSourceToken(source: string): string {
  let rest = source.trimStart();
  while (rest.startsWith('<!--') || rest.startsWith('<?')) {
    const close = rest.startsWith('<!--') ? '-->' : '?>';
    const end = rest.indexOf(close);
    if (end === -1) return rest;
    rest = rest.slice(end + close.length).trimStart();
  }
  return rest;
}

function inferKind(el: Element): 'text' | 'link' | 'image' | 'container' {
  const explicit = el.getAttribute('data-od-edit');
  if (explicit === 'text' || explicit === 'link' || explicit === 'image' || explicit === 'container') return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'img') return 'image';
  if (['section', 'main', 'nav', 'div', 'article', 'header', 'footer'].includes(tag)) return 'container';
  return 'text';
}

function findEditableElement(doc: Document, id: string): Element | null {
  if (id === '__body__') return doc.body;
  if (manualEditRuntimeSelector(id)) return null;
  return (
    doc.querySelector(`[data-od-id="${cssEscape(id)}"]`) ??
    doc.querySelector(`[data-od-runtime-id="${cssEscape(id)}"]`) ??
    doc.querySelector(`[data-od-source-path="${cssEscape(id)}"]`) ??
    findElementByPath(doc, id)
  );
}

function applyDynamicBrandKitPatch(doc: Document, patch: ManualEditPatch): { ok: boolean } {
  if (!doc.getElementById('od-brand-payload')) return { ok: false };
  if (patch.kind === 'set-style') {
    setRuntimeStyleOverride(doc, patch.id, patch.styles);
    return { ok: true };
  }
  if (patch.kind === 'remove-element') {
    setRuntimeStyleOverride(doc, patch.id, { display: 'none' } as Partial<ManualEditStyles>);
    return { ok: true };
  }
  if (!manualEditPatchHasId(patch)) return { ok: false };
  return updateBrandKitPayload(doc, patch);
}

function updateBrandKitPayload(doc: Document, patch: ManualEditElementPatch): { ok: boolean } {
  const script = doc.getElementById('od-brand-payload');
  if (!script) return { ok: false };
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(script.textContent || '{}') as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
  const brand = ensureRecord(payload, 'brand');
  let changed = false;
  if (patch.kind === 'set-text') {
    changed = setBrandKitTextValue(brand, patch.id, patch.value);
  } else if (patch.kind === 'set-link' && patch.id === 'brand-source') {
    brand.sourceUrl = patch.href;
    changed = true;
  } else if (patch.kind === 'set-image') {
    changed = setBrandKitImageValue(brand, patch.id, patch.src, patch.alt);
  }
  if (!changed) return setRuntimeContentOverride(doc, patch);
  clearRuntimeContentOverride(doc, patch.id);
  script.textContent = safeJsonForScript(payload);
  return { ok: true };
}

function manualEditPatchHasId(patch: ManualEditPatch): patch is ManualEditElementPatch {
  return 'id' in patch;
}

function setBrandKitTextValue(brand: Record<string, unknown>, id: string, value: string): boolean {
  if (id === 'brand-name') {
    brand.name = value;
    return true;
  }
  if (id === 'brand-tagline') {
    brand.tagline = value;
    return true;
  }
  if (id === 'brand-description') {
    brand.description = value;
    return true;
  }
  if (id === 'brand-source') {
    brand.sourceUrl = value;
    return true;
  }
  if (id === 'brand-logo-notes') {
    ensureRecord(brand, 'logo').notes = value;
    return true;
  }
  if (id === 'brand-voice-tone') {
    ensureRecord(brand, 'voice').tone = value;
    return true;
  }
  if (id === 'brand-imagery-style') {
    ensureRecord(brand, 'imagery').style = value;
    return true;
  }
  if (id === 'brand-imagery-treatment') {
    ensureRecord(brand, 'imagery').treatment = value;
    return true;
  }
  if (id === 'brand-imagery-subjects') {
    ensureRecord(brand, 'imagery').subjects = splitBrandListValue(value);
    return true;
  }
  if (id === 'brand-imagery-avoid') {
    ensureRecord(brand, 'imagery').avoid = splitBrandListValue(value);
    return true;
  }
  const adjectiveMatch = id.match(/^brand-voice-adjective-(\d+)$/);
  if (adjectiveMatch) {
    const voice = ensureRecord(brand, 'voice');
    const adjectives = ensureArray(voice, 'adjectives');
    adjectives[Number(adjectiveMatch[1])] = value;
    return true;
  }
  const pillarMatch = id.match(/^brand-voice-pillar-(\d+)$/);
  if (pillarMatch) {
    const voice = ensureRecord(brand, 'voice');
    const pillars = ensureArray(voice, 'messagingPillars');
    pillars[Number(pillarMatch[1])] = value;
    return true;
  }
  if (id === 'brand-voice-vocab-use' || id === 'brand-voice-vocab-avoid') {
    const vocabulary = ensureRecord(ensureRecord(brand, 'voice'), 'vocabulary');
    vocabulary[id === 'brand-voice-vocab-use' ? 'use' : 'avoid'] = splitBrandListValue(value);
    return true;
  }
  const colorMatch = id.match(/^brand-color-(hex|name|role|usage)-(\d+)$/);
  if (colorMatch) {
    const colors = ensureArray(brand, 'colors');
    const entry = ensureArrayRecord(colors, Number(colorMatch[2]));
    entry[colorMatch[1]!] = value;
    return true;
  }
  const imageMatch = id.match(/^brand-image-(caption|kind)-(\d+)$/);
  if (imageMatch) {
    const imagery = ensureRecord(brand, 'imagery');
    const samples = ensureArray(imagery, 'samples');
    const entry = ensureArrayRecord(samples, Number(imageMatch[2]));
    entry[imageMatch[1]!] = value;
    return true;
  }
  return false;
}

function setBrandKitImageValue(brand: Record<string, unknown>, id: string, src: string, alt: string): boolean {
  if (id === 'brand-logo-img') {
    const logo = ensureRecord(brand, 'logo');
    logo.primary = src;
    if (alt) logo.notes = alt;
    return true;
  }
  if (id === 'brand-hero-img') {
    const imagery = ensureRecord(brand, 'imagery');
    const samples = ensureArray(imagery, 'samples');
    const entry = ensureArrayRecord(samples, 0);
    entry.file = src;
    if (alt) entry.caption = alt;
    return true;
  }
  const logoThumbMatch = id.match(/^brand-logo-thumb-(\d+)$/);
  if (logoThumbMatch) {
    const logo = ensureRecord(brand, 'logo');
    const index = Number(logoThumbMatch[1]);
    if (index === 0) {
      logo.primary = src;
      if (alt) logo.notes = alt;
      return true;
    }
    const alternates = ensureArray(logo, 'alternates');
    alternates[index - 1] = src;
    return true;
  }
  const imageMatch = id.match(/^brand-image-img-(\d+)$/);
  if (!imageMatch) return false;
  const imagery = ensureRecord(brand, 'imagery');
  const samples = ensureArray(imagery, 'samples');
  const entry = ensureArrayRecord(samples, Number(imageMatch[1]));
  entry.file = src;
  if (alt) entry.caption = alt;
  return true;
}

function splitBrandListValue(value: string): string[] {
  return value
    .split(/\s*(?:·|,|，)\s*/g)
    .map((part) => part.trim())
    .filter(Boolean);
}

function setRuntimeContentOverride(doc: Document, patch: ManualEditPatch): { ok: boolean } {
  const overrides = readRuntimeContentOverrides(doc);
  if (patch.kind === 'set-text') {
    overrides.text = { ...(overrides.text ?? {}), [patch.id]: patch.value };
  } else if (patch.kind === 'set-link') {
    overrides.links = { ...(overrides.links ?? {}), [patch.id]: { text: patch.text, href: patch.href } };
  } else if (patch.kind === 'set-image') {
    overrides.images = { ...(overrides.images ?? {}), [patch.id]: { src: patch.src, alt: patch.alt } };
  } else if (patch.kind === 'set-attributes') {
    overrides.attrs = { ...(overrides.attrs ?? {}), [patch.id]: patch.attributes };
  } else if (patch.kind === 'set-outer-html') {
    overrides.html = { ...(overrides.html ?? {}), [patch.id]: patch.html };
  } else {
    return { ok: false };
  }
  writeRuntimeContentOverrides(doc, overrides);
  return { ok: true };
}

function clearRuntimeContentOverride(doc: Document, id: string): void {
  const existing = doc.getElementById(MANUAL_EDIT_RUNTIME_OVERRIDES_ID);
  if (!existing) return;
  const overrides = readRuntimeContentOverrides(doc);
  delete overrides.text?.[id];
  delete overrides.links?.[id];
  delete overrides.images?.[id];
  delete overrides.attrs?.[id];
  delete overrides.html?.[id];
  writeRuntimeContentOverrides(doc, overrides);
}

function readRuntimeContentOverrides(doc: Document): RuntimeContentOverrides {
  const script = doc.getElementById(MANUAL_EDIT_RUNTIME_OVERRIDES_ID);
  if (!script) return {};
  try {
    const parsed = JSON.parse(script.textContent || '{}') as RuntimeContentOverrides;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeRuntimeContentOverrides(doc: Document, overrides: RuntimeContentOverrides): void {
  const script = runtimeOverridesElement(doc);
  script.textContent = safeJsonForScript(pruneRuntimeContentOverrides(overrides));
  ensureRuntimeOverrideApplier(doc);
}

function pruneRuntimeContentOverrides(overrides: RuntimeContentOverrides): RuntimeContentOverrides {
  const next: RuntimeContentOverrides = {};
  if (overrides.states && Object.keys(overrides.states).length) next.states = overrides.states;
  if (overrides.text && Object.keys(overrides.text).length > 0) next.text = overrides.text;
  if (overrides.links && Object.keys(overrides.links).length > 0) next.links = overrides.links;
  if (overrides.images && Object.keys(overrides.images).length > 0) next.images = overrides.images;
  if (overrides.attrs && Object.keys(overrides.attrs).length > 0) next.attrs = overrides.attrs;
  if (overrides.html && Object.keys(overrides.html).length > 0) next.html = overrides.html;
  return next;
}

function runtimeOverridesElement(doc: Document): HTMLScriptElement {
  const existing = doc.getElementById(MANUAL_EDIT_RUNTIME_OVERRIDES_ID);
  if (existing?.tagName.toLowerCase() === 'script') return existing as HTMLScriptElement;
  const script = doc.createElement('script');
  script.id = MANUAL_EDIT_RUNTIME_OVERRIDES_ID;
  script.type = 'application/json';
  const payload = doc.getElementById('od-brand-payload');
  if (payload?.parentNode) payload.parentNode.insertBefore(script, payload.nextSibling);
  else (doc.head || doc.documentElement).appendChild(script);
  return script;
}

function ensureRuntimeOverrideApplier(doc: Document): void {
  if (doc.getElementById(MANUAL_EDIT_RUNTIME_APPLY_ID)) return;
  const script = doc.createElement('script');
  script.id = MANUAL_EDIT_RUNTIME_APPLY_ID;
  script.textContent = RUNTIME_OVERRIDE_APPLIER_SOURCE;
  (doc.body || doc.documentElement).appendChild(script);
}

function ensureNestedRuntimeOverrideApplier(doc: Document): void {
  const existing = doc.getElementById(NESTED_MANUAL_EDIT_APPLY_ID);
  // Upgrade generated appliers that could only reach the first frame.
  if (existing && (existing.localName !== 'script' || existing.textContent?.includes('__odBeforeFrameStyles'))) return;
  const script = existing ?? doc.createElement('script');
  script.id = NESTED_MANUAL_EDIT_APPLY_ID;
  script.style.display = 'none';
  script.textContent = `(function(){
    const __name = fn => fn;
    ${nestedSrcdocInstallerSource()}
    const childApplier = ${nestedScriptArgument(RUNTIME_OVERRIDE_APPLIER_SOURCE)};
    const childInstaller = document.currentScript.outerHTML;
    install(function(frame, html, points) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_-]{0,100}$/.test(frame.id)) return html;
      const prefix = 'iframe#' + frame.id + ' > ';
      const idPrefix = 'runtime:' + prefix;
      const source = document.getElementById('od-manual-edit-runtime-overrides');
      let data = {};
      try { data = JSON.parse(source?.textContent || '{}'); } catch (_) {}
      const nested = {};
      let hasDescendants = false;
      for (const kind of ['text', 'links', 'images', 'attrs', 'html', 'states']) {
        const values = Object.entries(data[kind] || {}).filter(([id]) => id.startsWith(idPrefix));
        if (values.some(([id]) => id.startsWith(idPrefix + 'iframe#'))) hasDescendants = true;
        if (values.length) nested[kind] = Object.fromEntries(values.map(([id, value]) => ['runtime:' + id.slice(idPrefix.length), value]));
      }
      const rules = document.querySelector('style[data-od-manual-edit-runtime-overrides]')?.sheet?.cssRules;
      const positional = [];
      for (const rule of Array.from(rules || [])) {
        if (!rule.selectorText?.startsWith(prefix)) continue;
        const selector = rule.selectorText.slice(prefix.length);
        if (selector.startsWith('iframe#')) hasDescendants = true;
        if (selector.startsWith('body > ') || selector.startsWith('iframe#')) positional.push(rule.cssText.slice(prefix.length));
        else (nested.keyedStyles ||= {})[selector] = rule.style.cssText;
      }
      const css = positional.join('\\n');
      if (!Object.keys(nested).length) {
        if (!css) return html;
        window.__odBeforeFrameStyles?.(frame, html);
      }
      const encode = value => JSON.stringify(value).replace(/</g, '\\\\u003c');
      const content = (hasDescendants ? childInstaller : '')
        + '<scr' + 'ipt type="application/json" id="od-manual-edit-runtime-overrides">' + encode(nested) + '</scr' + 'ipt>';
      const style = '<scr' + 'ipt>(()=>{const s=document.createElement("style");s.setAttribute("data-od-manual-edit-runtime-overrides","");s.textContent=' + encode(css)
        + ';document.head.append(s)})()</scr' + 'ipt>';
      const stateCss = Object.entries(nested.states || {}).filter(([id]) => id.startsWith('runtime:body ')).map(([, entry]) => entry.css).join('\\n');
      const stateStyle = stateCss ? '<scr' + 'ipt>(()=>{const s=document.createElement("style");'
        + 's.setAttribute("data-od-state-styles","");s.textContent=' + encode(stateCss)
        + ';document.head.append(s)})()</scr' + 'ipt>' : '';
      const apply = stateStyle + '<scr' + 'ipt>' + childApplier + '</scr' + 'ipt>';
      html = points.bodyEnd < 0
        ? html + apply
        : html.slice(0, points.bodyEnd) + apply + html.slice(points.bodyEnd);
      if (points.headOpen >= 0) {
        return html.slice(0, points.headOpen) + content + style + html.slice(points.headOpen);
      }
      return points.doctypeEnd >= 0
        ? html.slice(0, points.doctypeEnd) + content + style + html.slice(points.doctypeEnd)
        : content + style + html;
    });
  })();`;
  if (!existing) doc.head.prepend(script);
}

function ensureRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const current = parent[key];
  if (current && typeof current === 'object' && !Array.isArray(current)) return current as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  parent[key] = next;
  return next;
}

function ensureArray(parent: Record<string, unknown>, key: string): unknown[] {
  const current = parent[key];
  if (Array.isArray(current)) return current;
  const next: unknown[] = [];
  parent[key] = next;
  return next;
}

function ensureArrayRecord(array: unknown[], index: number): Record<string, unknown> {
  while (array.length <= index) array.push({});
  const current = array[index];
  if (current && typeof current === 'object' && !Array.isArray(current)) return current as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  array[index] = next;
  return next;
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/<\//g, '<\\/')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function setRuntimeStyleOverride(doc: Document, id: string, styles: Partial<ManualEditStyles>): void {
  const style = runtimeStyleElement(doc);
  const runtimeSelector = manualEditRuntimeSelector(id);
  const selector = runtimeSelector || `[data-od-id="${cssStringEscape(id)}"]`;
  if (runtimeSelector) {
    const previous = doc.createElement('div');
    previous.style.cssText = (style.textContent ?? '').match(runtimeStyleRulePattern(selector))?.[1] ?? '';
    setInlineStyles(previous, styles);
    styles = Object.fromEntries(MANUAL_EDIT_STYLE_PROPS.map((key) => [key, previous.style[key as keyof CSSStyleDeclaration]]));
  }
  const cleaned = removeRuntimeStyleRule(style.textContent ?? '', selector);
  const body = Object.entries(styles)
    .map(([name, value]) => {
      if (typeof value !== 'string' || value.trim() === '') return '';
      return `  ${camelToKebab(name)}: ${value.trim()} !important;`;
    })
    .filter(Boolean)
    .join('\n');
  style.textContent = body ? `${cleaned}\n${selector} {\n${body}\n}\n`.trimStart() : cleaned.trim();
}

function runtimeStyleElement(doc: Document): HTMLStyleElement {
  const existing = doc.querySelector<HTMLStyleElement>('style[data-od-manual-edit-runtime-overrides]');
  if (existing) return existing;
  const style = doc.createElement('style');
  style.setAttribute('data-od-manual-edit-runtime-overrides', '');
  (doc.head || doc.documentElement).appendChild(style);
  return style;
}

function removeRuntimeStyleRule(css: string, selector: string): string {
  return css.replace(runtimeStyleRulePattern(selector), '\n').trim();
}

function runtimeStyleRulePattern(selector: string): RegExp {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\n?${escaped}\\s*\\{([^}]*)\\}\\s*`);
}

function findElementByPath(doc: Document, id: string): Element | null {
  if (!id.startsWith('path-')) return null;
  const indexes = id
    .slice('path-'.length)
    .split('-')
    .map((part) => Number(part));
  if (indexes.some((index) => !Number.isInteger(index) || index < 0)) return null;
  let current: Element | null = doc.body;
  for (const index of indexes) {
    current = current?.children.item(index) ?? null;
    if (!current) return null;
  }
  return current;
}

function hasElementChildren(el: Element): boolean {
  return Array.from(el.children).some((child) => child.nodeType === 1);
}

/**
 * The one text node in `el`'s subtree that carries visible (non-whitespace)
 * text, if — and only if — there is exactly one. An element with element
 * children can still be a safe target for a flat text edit when every
 * sibling/descendant besides that single node is decorative (an icon
 * `<span>`/`<svg>`, empty wrapper markup, or pure whitespace): the new value
 * has nowhere ambiguous to go, so the caller can overwrite that node in place
 * and leave the surrounding structure untouched.
 *
 * Returns null the moment a second meaningful text node shows up (genuine
 * mixed inline content like `<p><strong>Nested</strong> copy</p>`) — that
 * case has no unambiguous target, so the caller must keep refusing the patch
 * and point the user at the HTML tab instead of guessing which fragment they
 * meant to change.
 */
function findSoleMeaningfulTextNode(el: Element): Text | null {
  // Walk childNodes/nodeType directly (nodeType 3 = text, 1 = element)
  // instead of TreeWalker/NodeFilter — this code runs against a parsed
  // Document that may not come with a full global DOM realm attached.
  let found: Text | null = null;
  let ambiguous = false;
  const visit = (node: Node): void => {
    if (ambiguous) return;
    const children = node.childNodes;
    for (let i = 0; i < children.length && !ambiguous; i++) {
      const child = children[i]!;
      if (child.nodeType === 3) {
        const text = child as unknown as Text;
        const parentTag = (child.parentElement?.tagName ?? '').toLowerCase();
        const isInert = parentTag === 'script' || parentTag === 'style' || parentTag === 'template';
        if (!isInert && (text.nodeValue ?? '').trim() !== '') {
          if (found) {
            ambiguous = true;
            return;
          }
          found = text;
        }
      } else if (child.nodeType === 1) {
        visit(child);
      }
    }
  };
  visit(el);
  return ambiguous ? null : found;
}

function setInlineStyles(el: HTMLElement, styles: Partial<ManualEditStyles>): void {
  for (const [name, value] of Object.entries(styles)) {
    const cssName = camelToKebab(name);
    if (typeof value !== 'string' || value.trim() === '') el.style.removeProperty(cssName);
    else el.style.setProperty(cssName, value.trim());
  }
}

function setAttributes(el: Element, attributes: Record<string, string>): void {
  const protectedAttrs = new Set(['data-od-id', 'data-od-edit', 'data-od-label', 'data-od-runtime-id']);
  for (const [name, value] of Object.entries(attributes)) {
    if (!isSafeAttributeName(name) || protectedAttrs.has(name)) continue;
    if (value.trim() === '') el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
}

function replaceOuterHtml(doc: Document, el: Element, html: string): { ok: true } | { ok: false; error: string } {
  const template = doc.createElement('template');
  template.innerHTML = html.trim();
  const elements = Array.from(template.content.children);
  if (elements.length !== 1) return { ok: false, error: 'Replacement HTML must contain exactly one root element.' };
  const next = elements[0]!;
  if (el.getAttribute('data-od-id') && !next.getAttribute('data-od-id')) {
    next.setAttribute('data-od-id', el.getAttribute('data-od-id') ?? '');
  }
  if (el.getAttribute('data-od-edit') && !next.getAttribute('data-od-edit')) {
    next.setAttribute('data-od-edit', el.getAttribute('data-od-edit') ?? '');
  }
  el.replaceWith(next);
  return { ok: true };
}

function isLastRenderableBodyChild(doc: Document, el: Element): boolean {
  const renderableBodyChildren = Array.from(doc.body.children).filter((child) => {
    if (child === el) return true;
    return !isNonRenderableBodyChild(child);
  });
  return renderableBodyChildren.length === 1 && renderableBodyChildren[0] === el;
}

function isNonRenderableBodyChild(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript';
}

function setCssToken(doc: Document, token: string, value: string): boolean {
  const styles = Array.from(doc.querySelectorAll('style'));
  const pattern = new RegExp(`(${escapeRegExp(token)}\\s*:\\s*)([^;]+)(;)`);
  for (const style of styles) {
    const text = style.textContent ?? '';
    if (!pattern.test(text)) continue;
    style.textContent = text.replace(pattern, `$1${value}$3`);
    return true;
  }
  return false;
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return value.replace(/"/g, '\\"');
}

function cssStringEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function camelToKebab(value: string): string {
  return value.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
}

function isSafeAttributeName(value: string): boolean {
  return /^[a-zA-Z_:][a-zA-Z0-9_:.-]*$/.test(value);
}
