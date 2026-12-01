import { PREVIEW_COMMENT_PAGE_ID_PATTERN } from '@open-design/contracts';
import { createPilotLayout } from '../page-edit-pilot/layout';
import { createPilotPageNavigation } from '../page-edit-pilot/navigation';
import { controlPreviewMarker, controlStateSelector, previewStateSelector } from '../page-edit-pilot/interaction-styles';
import {
  pilotNodeMarker, pilotStyleKeys, pilotStyleMarker, pilotTableMarker,
  type PilotInspection, type PilotRuntimeCommand, type PilotRuntimeConfig, type PilotRuntimeEvent, type PilotRuntimeToken, type PilotStyleState, type PilotTextAttribute,
} from '../page-edit-pilot/protocol';
import type { PilotDraft, PilotElementEdit, PilotOrder, StyleKey } from '../page-edit-pilot/source';

// Serialized as a standalone script. Keep browser logic inside this function.
function runPilot(
  revision: string, marker: string, sheetMarker: string, tableMarker: string, keys: readonly StyleKey[],
  layout: ReturnType<typeof createPilotLayout>,
  createNavigation: typeof createPilotPageNavigation, pageIdPattern: RegExp,
  stateMarker: string, stateSelector: typeof controlStateSelector, previewSelector: typeof previewStateSelector,
) {
  const tagged = `[${marker}]`;
  const disabled = ':disabled,[disabled],[aria-disabled="true"],.is-disabled,.disabled';
  const overlay = 'dialog,[role="dialog"],[role="alertdialog"],.el-dialog__wrapper,.el-drawer__wrapper';
  const projectedRows = '.el-table__body > tbody > tr.el-table__row';
  const selectedAttr = 'data-od-page-pilot-selected';
  const editAttr = 'data-od-page-pilot-inspecting';
  type VueComponent = {
    $el: Element;
    $props: Record<string, unknown>;
    $options: { name?: string };
    $parent?: VueComponent;
  };
  let config: PilotRuntimeConfig | undefined;
  let draft: PilotDraft = { elements: {}, tokens: {}, orders: {} };
  let previous = draft;
  let version = 0;
  let active = true;
  let interacting = false;
  let selected = '';
  let styleState: PilotStyleState = 'normal';
  let previewControl: HTMLElement | undefined;
  let stateSheetsDirty = true;
  const processedSelectors = new WeakMap<CSSStyleRule, { original: string; preview: string }>();
  let selectedElement: HTMLElement | undefined;
  let selectedAncestors: string[] = [];
  let highlighted: HTMLElement | undefined;
  let indexed = new Map<string, HTMLElement>();
  let instances = new Map<string, HTMLElement[]>();
  let hits = new WeakMap<Element, string>();
  let tableHits = new WeakMap<Element, { row?: string; columns: Map<string, string> }>();
  let hosts = new Map<string, HTMLElement[]>();
  let indexDirty = true;
  let reapply = false;
  let updateLayers = true;
  let inspectionDirty = true;
  let pendingFrame = 0;
  let pendingTimer = 0;
  let report = '';
  let lastLayers = '';
  let expanded = new Set<string>();
  let search = '';
  let inspectBaseline: { element: HTMLElement; fields: Partial<PilotInspection['fields']> } | undefined;
  const sourceStyles = new Map<string, HTMLElement>();
  const baseline = new WeakMap<HTMLElement, {
    styles: Map<string, { value: string; priority: string }>;
    texts: Map<number, { node: Text; original: string; applied: string }>;
    props: Map<string, unknown>;
  }>();
  const declarations = new Map<string, CSSStyleDeclaration>();
  let documentStyle: HTMLStyleElement | undefined;
  let projectionStyle: HTMLStyleElement | undefined;
  let interactionStyle: HTMLStyleElement | undefined;

  function send(data: PilotRuntimeEvent) {
    parent.postMessage({ ...data, channel: 'od:page-pilot', revision }, '*');
  }
  const navigation = createNavigation(pageIdPattern, state => send({ type: 'navigation', state }));

  function synchronizeInteractionStyles(el?: HTMLElement) {
    const control = active && !interacting && config!.nodes[selected]?.interactionStates ? el : undefined;
    if (previewControl !== control) previewControl?.removeAttribute(stateMarker);
    previewControl = control;
    if (!control) return;
    if (stateSheetsDirty) {
      stateSheetsDirty = false;
      inspectBaseline = undefined;
      function visit(rules: CSSRuleList) {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule && processedSelectors.get(rule)?.preview !== rule.selectorText) {
            const original = rule.selectorText;
            const selector = previewSelector(original, stateMarker);
            if (selector !== original) rule.selectorText = selector;
            processedSelectors.set(rule, { original, preview: rule.selectorText });
          }
          if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules);
        }
      }
      for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
        if (sheet === documentStyle?.sheet || sheet === interactionStyle?.sheet) continue;
        try { visit(sheet.cssRules); } catch { /* cross-origin stylesheets cannot be inspected */ }
      }
    }
    const force = styleState === 'focus-visible' ? 'focus focus-visible' : styleState === 'active' ? 'hover active' : styleState;
    if (control.getAttribute(stateMarker) !== force) control.setAttribute(stateMarker, force);
  }

  function refreshIndex() {
    if (!indexDirty) return false;
    indexDirty = false;
    const next = new Map<string, HTMLElement>();
    const grouped = new Map<string, HTMLElement[]>();
    const nextHits = new WeakMap<Element, string>();
    const nextTableHits = new WeakMap<Element, { row?: string; columns: Map<string, string> }>();
    const nextHosts = new Map<string, HTMLElement[]>();
    const duplicate = new Set<string>();
    const checkedOverlays = new Map<Element, boolean>();
    const activePages = document.querySelectorAll('[data-od-page-id][data-od-page-active]');
    const activePage = activePages.length === 1 ? activePages[0] : undefined;
    function visible(el: HTMLElement): boolean {
      const page = activePage && el.closest('[data-od-page-id]');
      if (page && page !== activePage) return false;
      const parent = el.closest(overlay);
      if (!parent) return true;
      let visible = checkedOverlays.get(parent);
      if (visible === undefined) {
        visible = parent.getClientRects().length > 0 && getComputedStyle(parent).visibility !== 'hidden';
        checkedOverlays.set(parent, visible);
      }
      return visible;
    }
    function add(id: string, el: HTMLElement) {
      const matches = grouped.get(id);
      if (matches) matches.push(el);
      else grouped.set(id, [el]);
      if (!next.has(id)) next.set(id, el);
      nextHits.set(el, id);
    }
    for (const el of document.querySelectorAll<HTMLElement>(tagged)) {
      const id = el.getAttribute(marker)!;
      const node = Object.hasOwn(config!.nodes, id) ? config!.nodes[id] : undefined;
      if (!node || duplicate.has(id) || !visible(el)) continue;
      if (node.projection) {
        const elements = nextHosts.get(id);
        if (elements) elements.push(el);
        else nextHosts.set(id, [el]);
        continue;
      }
      if (next.has(id) && !node.repeated) {
        next.delete(id);
        grouped.delete(id);
        duplicate.add(id);
      } else {
        const root = node.tag.startsWith('el-') ? componentFor(el, node.tag)?.$el : undefined;
        add(id, root instanceof HTMLElement ? root : el);
        nextHits.set(el, id);
      }
    }
    for (const [id, node] of Object.entries(config!.nodes)) {
      const projection = node.projection;
      if (!projection) continue;
      const tables = grouped.get(projection.tableId);
      if (!tables) continue;
      for (const table of tables) {
        let mapping = nextTableHits.get(table);
        if (!mapping) {
          mapping = { columns: new Map() };
          nextTableHits.set(table, mapping);
        }
        const className = projection.columnClass;
        if (className) mapping.columns.set(className, id); else mapping.row = id;
        const header = 'th.' + className + ':not(.is-hidden)';
        const hit = className
          ? table.querySelector<HTMLElement>(':is(.el-table__fixed,.el-table__fixed-right) ' + header)
            ?? table.querySelector<HTMLElement>(header) ?? table.querySelector<HTMLElement>('td.' + className + ':not(.is-hidden)')
          : table.querySelector<HTMLElement>(projectedRows);
        if (hit?.closest('[' + tableMarker + ']') === table && !next.has(id)) next.set(id, hit);
      }
    }
    indexed = next;
    instances = grouped;
    hits = nextHits;
    tableHits = nextTableHits;
    hosts = nextHosts;
    updateLayers = true;
    return true;
  }

  function hitId(el: Element) {
    const sourceId = hits.get(el);
    if (sourceId || !el.matches('td,th,tr') || el.classList.contains('is-hidden')) return sourceId;
    const table = el.closest('[' + tableMarker + ']');
    const mapping = table ? tableHits.get(table) : undefined;
    if (!mapping) return;
    if (el.matches(projectedRows)) return mapping.row;
    for (const name of el.classList) {
      const column = mapping.columns.get(name);
      if (column) return column;
    }
  }

  function nodeState(el: HTMLElement) {
    let state = baseline.get(el);
    if (!state) {
      state = { styles: new Map(), texts: new Map(), props: new Map() };
      baseline.set(el, state);
    }
    return state;
  }

  function textSlot(el: HTMLElement, key: number, original: string, tag: string) {
    const saved = baseline.get(el)?.texts.get(key);
    if (saved && el.contains(saved.node) && [saved.original, saved.applied].includes(saved.node.data)) return saved.node;
    const candidate = el.childNodes[key];
    if (candidate instanceof Text && candidate.data.trim() === original.trim()) return candidate;
    const sameText = (node: Node): node is Text => node instanceof Text && node.data.trim() === original.trim();
    const matches = [...el.childNodes].filter(sameText);
    if (matches.length === 0 && (tag === 'el-button' || tag === 'h-button')) {
      // HUI renders a plain Vue button label inside an unmarked slot span.
      // Never search through a separately mapped child or pick an ambiguous match.
      for (const span of el.children) {
        if (span.tagName === 'SPAN' && !span.hasAttribute(marker) && span.children.length === 0) {
          matches.push(...[...span.childNodes].filter(sameText));
        }
      }
    }
    return matches.length === 1 ? matches[0] : undefined;
  }

  function componentFor(el: HTMLElement, tag: string) {
    const expected = tag.replaceAll('-', '');
    for (let root: HTMLElement | null = el; root; root = root.parentElement) {
      // Some components forward template attributes to their inner control.
      if (root !== el && root.hasAttribute(marker) && root.getAttribute(marker) !== el.getAttribute(marker)) return;
      let vm: VueComponent | undefined = (root as HTMLElement & { __vue__?: VueComponent }).__vue__;
      while (vm?.$el === root) {
        if (vm.$options?.name?.replaceAll('-', '').toLowerCase() === expected && vm.$props) return vm;
        vm = vm.$parent;
      }
    }
  }

  function attributeTarget(el: HTMLElement, tag: string, key: PilotTextAttribute) {
    const property = key === 'empty-text' ? 'emptyText' : key;
    const props = tag.startsWith('el-') ? componentFor(el, tag)?.$props : undefined;
    if (props && Object.hasOwn(props, property)) {
      return { read: () => props[property], write: (value: unknown) => { props[property] = value; } };
    }
    if (!tag.startsWith('el-')) {
      return { read: () => el.getAttribute(key), write: (value: unknown) => {
        if (typeof value === 'string') el.setAttribute(key, value); else el.removeAttribute(key);
      } };
    }
  }

  function applyElement(id: string, el: HTMLElement, before?: PilotElementEdit, after?: PilotElementEdit) {
    const node = config!.nodes[id]!;
    const state = nodeState(el);
    if (!node.boundStyle && !node.projection) for (const key of [...keys, 'display'] as const) {
      const value = key === 'display' ? (after?.hidden && !node.protected ? 'none' : undefined)
        : node.interactionStates ? undefined : after?.styles?.[key];
      let original = state.styles.get(key);
      if (value === undefined) {
        if (!original) continue;
        if (original.value) el.style.setProperty(key, original.value, original.priority);
        else el.style.removeProperty(key);
        state.styles.delete(key);
        continue;
      }
      if (!CSS.supports(key, value)) continue;
      if (!original) {
        original = { value: el.style.getPropertyValue(key), priority: el.style.getPropertyPriority(key) };
        state.styles.set(key, original);
      }
      const priority = key === 'display' ? 'important' : original.priority;
      if (el.style.getPropertyValue(key) !== value || el.style.getPropertyPriority(key) !== priority) el.style.setProperty(key, value, priority);
    }
    for (const key of Object.keys(node.attributes) as PilotTextAttribute[]) {
      const value = after?.attributes?.[key];
      if (value === undefined && !state.props.has(key)) continue;
      const target = attributeTarget(el, node.tag, key);
      if (!target) continue;
      if (!state.props.has(key)) state.props.set(key, target.read());
      const next = value ?? state.props.get(key);
      if (next !== target.read()) target.write(next);
      if (value === undefined) state.props.delete(key);
    }
    for (const { key, value: source } of node.texts) {
      const next = after?.texts?.[key];
      const old = state.texts.get(key);
      if (next === undefined) {
        if (old && el.contains(old.node) && old.node.data === old.applied) old.node.data = old.original;
        state.texts.delete(key);
        continue;
      }
      const text = textSlot(el, key, source, node.tag);
      if (!text) continue;
      const original = old?.node === text ? old.original : text.data;
      const applied = (original.match(/^\s*/)?.[0] ?? '') + next + (original.match(/\s*$/)?.[0] ?? '');
      if (text.data !== applied) text.data = applied;
      state.texts.set(key, { node: text, original, applied });
    }
    if (before?.variant !== undefined || before?.size !== undefined || after?.variant !== undefined || after?.size !== undefined) {
      const vm = componentFor(el, 'el-button');
      if (!vm) return;
      for (const [property, enabled, value] of [['type', node.variant, after?.variant], ['size', node.size, after?.size]] as const) {
        if (!enabled) continue;
        if (value !== undefined) {
          if (!state.props.has(property)) state.props.set(property, vm.$props[property]);
          vm.$props[property] = value === 'default' ? (property === 'type' ? 'default' : '') : value;
        } else if (state.props.has(property)) {
          vm.$props[property] = state.props.get(property);
          state.props.delete(property);
        }
      }
    }
  }

  function tokenDeclaration(id: string, token: PilotRuntimeToken) {
    const existing = declarations.get(id);
    if (existing) return existing;
    const normalized = (value: string) => value.replaceAll("'", '"').replace(/\s+/g, '');
    const selector = normalized(token.selector);
    const context = token.context.map(normalized);
    let found: CSSStyleDeclaration | undefined;
    function visit(rules: CSSRuleList, path: string[]) {
      for (const rule of rules) {
        if ('cssRules' in rule) {
          const group = rule as CSSGroupingRule;
          visit(group.cssRules, [...path, normalized(group.cssText.split('{', 1)[0] ?? '')]);
        }
        if (rule instanceof CSSStyleRule && normalized(processedSelectors.get(rule)?.original ?? rule.selectorText) === selector
          && context.join('|') === path.join('|') && rule.style.getPropertyValue(token.name)
          && (rule.style.getPropertyPriority(token.name) === 'important') === token.important) {
          found = rule.style;
        }
      }
    }
    for (const style of document.querySelectorAll<HTMLStyleElement>(`style[${sheetMarker}]`)) {
      if (style.getAttribute(sheetMarker) !== token.sheet || !style.sheet) continue;
      const media = style.media && style.media !== 'all' ? [normalized('@media ' + style.media)] : [];
      visit(style.sheet.cssRules, media);
    }
    if (found) declarations.set(id, found);
    return found;
  }

  function applyOrder(value: PilotOrder, slots: string[]) {
    const sourceParent = config!.nodes[slots[0] ?? '']?.parentId;
    if (!sourceParent || value.slots.some(id => !config!.nodes[id]?.sortable || config!.nodes[id]?.parentId !== sourceParent)) return;
    const nodes = slots.map(id => indexed.get(id));
    const container = nodes[0]?.parentElement;
    if (!container || nodes.some(node => node?.parentElement !== container)) return;
    const desired = nodes as HTMLElement[];
    const set = new Set(desired);
    const current = [...container.children].filter(element => set.has(element as HTMLElement));
    if (current.every((el, index) => el === desired[index])) return;
    const positions = current.map(element => {
      const slot = document.createComment('');
      element.replaceWith(slot);
      return slot;
    });
    positions.forEach((slot, index) => slot.replaceWith(desired[index]!));
    updateLayers = true;
  }

  function applyDraft() {
    const rules: string[] = [];
    const interactionRules: string[] = [];
    for (const id of new Set([...Object.keys(previous.elements), ...Object.keys(draft.elements)])) {
      const node = config!.nodes[id];
      if (!node) continue;
      for (const el of (node.projection ? hosts : instances).get(id) ?? []) {
        applyElement(id, el, previous.elements[id], draft.elements[id]);
      }
      if (node.projectionSelector) {
        const declarations = Object.entries(draft.elements[id]?.styles ?? {}).flatMap(([key, value]) =>
          (key === 'font-size' || key === 'color' || key === 'background-color') && CSS.supports(key, value)
            ? [key + ':' + value + '!important'] : []);
        if (declarations.length) rules.push(node.projectionSelector + '{' + declarations.join(';') + '}');
      }
      const element = draft.elements[id];
      if (node.interactionStates && (element?.styles || element?.stateStyles)) for (const state of ['normal', ...node.interactionStates] as const) {
        const styles = state === 'normal' ? element.styles : element.stateStyles?.[state];
        if (!styles) continue;
        const declarations = keys.flatMap(key => {
          const value = styles[key];
          return value && CSS.supports(key, value) ? [key + ':' + value + '!important'] : [];
        });
        if (declarations.length) {
          const selector = stateSelector('[' + marker + '="' + id + '"]', state);
          interactionRules.push(previewSelector(selector, stateMarker) + '{' + declarations.join(';') + '}');
        }
      }
    }
    if (projectionStyle && projectionStyle.textContent !== rules.join('\n')) projectionStyle.textContent = rules.join('\n');
    if (!interactionStyle && interactionRules.length) {
      interactionStyle = document.createElement('style');
      document.body.append(interactionStyle);
    }
    const interactionCss = interactionRules.join('\n');
    if (interactionStyle && interactionStyle.textContent !== interactionCss) interactionStyle.textContent = interactionCss;
    for (const id of new Set([...Object.keys(previous.tokens), ...Object.keys(draft.tokens)])) {
      const token = config!.tokens[id];
      if (token) {
        const value = draft.tokens[id] ?? token.value;
        const declaration = tokenDeclaration(id, token);
        if (declaration && declaration.getPropertyValue(token.name).trim() !== value) {
          declaration.setProperty(token.name, value, token.important ? 'important' : '');
        }
      }
    }
    for (const id of new Set([...Object.keys(previous.orders), ...Object.keys(draft.orders)])) {
      const order = draft.orders[id] ?? previous.orders[id]!;
      applyOrder(order, draft.orders[id]?.order ?? order.slots);
    }
    previous = draft;
  }

  function inspect(id: string, el: HTMLElement): PilotInspection {
    const node = config!.nodes[id]!;
    const parent = el.parentElement;
    const item = el.matches('a,button') && parent?.matches('li,div,span') && layout.actionFor(parent) === el
      && indexed.get(parent.getAttribute(marker) ?? '') === parent ? parent : el;
    const itemId = node.projection ? id : item.getAttribute(marker) ?? id;
    const hidden = new Set(Object.keys(draft.elements).filter(id => draft.elements[id]?.hidden));
    const group = node.protected || node.projection ? [] : layout.sortingGroup(item, hidden, sourceStyles);
    const sortable = group.every(id => config!.nodes[id]?.sortable) ? group : [];
    const canHide = !config!.nodes[itemId]?.protected && !config!.nodes[itemId]?.boundStyle
      && (hidden.has(itemId) || (layout.actionFor(item)
        ? sortable.filter(id => !hidden.has(id)).length > 1 && layout.hidesOptionalAction(item)
        : layout.optionalElement(item, sortable.length > 1)));
    if (inspectBaseline?.element !== el) inspectBaseline = { element: el, fields: {} };
    const fields: PilotInspection['fields'] = {};
    if (!node.boundStyle && !draft.elements[id]?.hidden) for (const key of keys) {
      const size = key === 'width' || key === 'height';
      if ((size && (node.projection || !layout.supportsSize(el, key))) || (el.matches('img') && (key === 'color' || key === 'font-size'))) continue;
      if (!inspectBaseline.fields[key]) {
        const draftSheet = node.projection ? projectionStyle?.sheet : interactionStyle?.sheet;
        if (draftSheet) draftSheet.disabled = true;
        try {
          const target = node.tag === 'table-rows' ? (el.firstElementChild as HTMLElement | null) ?? el : el;
          const inlineOverride = !node.projection && !node.interactionStates && draft.elements[id]?.styles?.[key] !== undefined;
          const original = layout.originalStyleValue(target, sourceStyles.get(id) ?? el, key, inlineOverride);
          inspectBaseline.fields[key] = { original, resolved: '', fill: size ? layout.fillDimension(key, el) : undefined };
        } finally {
          if (draftSheet) draftSheet.disabled = false;
        }
      }
      const computed = getComputedStyle(el);
      const resolved = node.tag === 'table-rows' && key === 'background-color'
        ? getComputedStyle(el.firstElementChild ?? el).getPropertyValue(key).trim() : computed.getPropertyValue(key).trim();
      const readOnly = Boolean(node.interactionStates) && sourceStyles.get(id)?.style.getPropertyPriority(key) === 'important';
      fields[key] = { ...inspectBaseline.fields[key]!, resolved, readOnly };
    }
    const computed = getComputedStyle(el);
    const names = new Set(Object.values(config!.tokens).map(token => token.name));
    for (const name of computed) if (name.startsWith('--')) names.add(name);
    const theme: string[] = [];
    for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
      for (const attribute of ['data-hui-theme-scope', 'data-theme', 'data-color-scheme', 'data-color-mode', 'hui-theme']) {
        const themeName = ancestor.getAttribute(attribute);
        if (themeName) theme.push(themeName);
      }
      for (const name of ancestor.classList) if (name.startsWith('theme-')) theme.push(name.slice(6));
    }
    if (document.documentElement.classList.contains('dark') || document.body.classList.contains('dark')) theme.push('dark');
    theme.push(computed.colorScheme, matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const attributeHost = node.projection ? hosts.get(id)?.[0] : el;
    return {
      id, itemId, sortable, canHide, fields, version, styleState,
      texts: node.texts.filter(({ key, value }) => textSlot(el, key, value, node.tag)).map(({ key }) => key),
      attributes: attributeHost ? (Object.keys(node.attributes) as PilotTextAttribute[]).filter(key => attributeTarget(attributeHost, node.tag, key)) : [],
      theme,
      variant: node.variant && !!componentFor(el, 'el-button'), size: node.size && !!componentFor(el, 'el-button'),
      variables: [...names].slice(0, 1800).flatMap(name => {
        const value = computed.getPropertyValue(name).trim();
        return value && value.length <= 300 ? [{ name, value }] : [];
      }),
    };
  }

  function layerParent(id: string, el: Element): string | null {
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const hit = hitId(ancestor);
      if (hit && hit !== id && indexed.has(hit)) return hit;
    }
    const parent = config!.nodes[id]?.parentId;
    const sourceParent = parent ? indexed.get(parent) : undefined;
    return parent && sourceParent && !el.contains(sourceParent) ? parent : null;
  }

  function layerPath(id: string, el: HTMLElement) {
    const ancestors = new Set<string>();
    for (let parent = layerParent(id, el); parent && parent !== id && !ancestors.has(parent); parent = layerParent(parent, indexed.get(parent)!)) {
      ancestors.add(parent);
    }
    return [...ancestors];
  }

  function reportLayers() {
    const initialId = !selected ? [...indexed.keys()].find(id => config!.nodes[id]?.tag === 'h1') ?? indexed.keys().next().value : undefined;
    const open = new Set(expanded);
    if (initialId) for (const parent of layerPath(initialId, indexed.get(initialId)!)) open.add(parent);
    const parents = new Map<string, string | null>();
    const visibility = new Map<string, boolean>();
    function parentFor(id: string) {
      if (!parents.has(id)) parents.set(id, layerParent(id, indexed.get(id)!));
      return parents.get(id) ?? null;
    }
    function isVisible(id: string): boolean {
      const known = visibility.get(id);
      if (known !== undefined) return known;
      const parent = parentFor(id);
      visibility.set(id, false);
      const visible = !parent || (open.has(parent) && isVisible(parent));
      visibility.set(id, visible);
      return visible;
    }
    const items = [...indexed].flatMap(([id, el]) => {
      const parentId = parentFor(id);
      // Include one extra level so a collapsed item can show its expand affordance.
      if (!search && parentId && !isVisible(parentId)) return [];
      const node = config!.nodes[id]!;
      const copy = node.texts[0];
      const label = (el.getAttribute('aria-label') || el.getAttribute('alt') || draft.elements[id]?.attributes?.label || draft.elements[id]?.attributes?.title
        || draft.elements[id]?.attributes?.placeholder || node.label || (copy && (draft.elements[id]?.texts?.[copy.key] ?? copy.value))
        || (layout.actionFor(el) ? el.textContent : '') || el.id || node.tag).replace(/\s+/g, ' ').trim().slice(0, 100);
      if (search && !`${label} ${node.tag}`.toLowerCase().includes(search)) return [];
      return [{ id, parentId: search ? null : parentId, label }];
    });
    const serialized = JSON.stringify(items);
    if (serialized !== lastLayers) {
      lastLayers = serialized;
      send({ type: 'layers', items, initialId });
    }
  }

  function render() {
    cancelAnimationFrame(pendingFrame);
    window.clearTimeout(pendingTimer);
    pendingFrame = 0;
    pendingTimer = 0;
    if (!config || !document.body) return;
    const indexedAgain = refreshIndex();
    if (indexedAgain || reapply || previous !== draft) {
      reapply = false;
      applyDraft();
      inspectionDirty = true;
    }
    if (updateLayers) {
      updateLayers = false;
      reportLayers();
    }
    const el = selectedElement?.isConnected && hitId(selectedElement) === selected && indexed.has(selected)
      ? selectedElement : indexed.get(selected);
    synchronizeInteractionStyles(el);
    const nextHighlight = active && !interacting ? el : undefined;
    if (highlighted !== nextHighlight) {
      highlighted?.removeAttribute(selectedAttr);
      nextHighlight?.setAttribute(selectedAttr, '');
      highlighted = nextHighlight;
    }
    if (!active || interacting || !inspectionDirty) return;
    if (el) selectedAncestors = layerPath(selected, el);
    else if (selected) {
      const fallback = selectedAncestors.find(id => indexed.has(id)) ?? indexed.keys().next().value;
      if (fallback) {
        select(fallback);
        send({ type: 'selected', id: fallback, ancestors: layerPath(fallback, indexed.get(fallback)!) });
        return;
      }
    }
    inspectionDirty = false;
    const value = el ? inspect(selected, el) : null;
    const serialized = JSON.stringify(value);
    if (serialized !== report) {
      report = serialized;
      send({ type: 'inspection', value });
    }
  }

  function schedule() {
    if (pendingFrame || pendingTimer) return;
    pendingFrame = requestAnimationFrame(render);
    // Electron can withhold frame callbacks from an occluded editor canvas.
    pendingTimer = window.setTimeout(render, 120);
  }

  function select(id: string, scroll = false) {
    if (selected !== id) styleState = 'normal';
    if (selected !== id || scroll) selectedElement = undefined;
    selected = id;
    inspectionDirty = true;
    if (scroll) indexed.get(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    schedule();
  }

  function updateMode() {
    document.documentElement.toggleAttribute(editAttr, active && !interacting);
    schedule();
  }

  function selectionClick(event: Event) {
    if (!active || interacting || !config) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click' && event.type !== 'pointerup') return;
    const pointer = event as PointerEvent;
    if (event.type === 'pointerup' && (!pointer.isPrimary || pointer.button !== 0)) return;
    if (refreshIndex()) reapply = true;
    const hit = event.target instanceof Element ? event.target : null;
    const disabledControl = hit?.closest(`${tagged}:is(${disabled})`);
    for (let el = disabledControl instanceof HTMLElement ? disabledControl : hit instanceof HTMLElement ? hit : hit?.parentElement; el; el = el.parentElement) {
      const id = hitId(el);
      if (!id || !indexed.has(id)) continue;
      const node = config.nodes[id]!;
      const target = !node.repeated && !node.projection ? indexed.get(id)! : el;
      if (selected !== id || selectedElement !== target) {
        select(id);
        selectedElement = target;
        send({ type: 'selected', id, ancestors: layerPath(id, target) });
      }
      break;
    }
  }

  for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'submit']) {
    window.addEventListener(name, selectionClick, { capture: true });
  }
  for (const name of ['pointermove', 'mousemove', 'wheel']) {
    window.addEventListener(name, event => {
      if (active && !interacting && config) event.stopImmediatePropagation();
    }, { capture: true, passive: true });
  }
  function key(event: KeyboardEvent) {
    if (!active || !config) return;
    if (event.key === 'Control' && !event.repeat) {
      interacting = event.type === 'keydown';
      updateMode();
      send({ type: 'control', held: interacting });
      event.stopImmediatePropagation();
      return;
    }
    if (!interacting) {
      const input = event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]');
      const scrolling = !input && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key);
      if (!scrolling && event.key !== 'Tab') event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
  window.addEventListener('keydown', key, true);
  window.addEventListener('keyup', key, true);

  const observer = new MutationObserver(records => {
    let relevant = false;
    for (const record of records) {
      if (record.type === 'childList') {
        if (record.target !== interactionStyle && record.target !== documentStyle && record.target !== projectionStyle
          && (record.target instanceof HTMLStyleElement || [...record.addedNodes].some(node =>
            node instanceof HTMLStyleElement || node instanceof HTMLLinkElement && node.rel === 'stylesheet'))) {
          stateSheetsDirty = true;
          relevant = true;
        }
        if ([...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element
          && (node.matches(tagged) || node.querySelector(tagged) || (record.target instanceof Element
            && record.target.closest('[' + tableMarker + ']'))))) {
          indexDirty = true;
          relevant = true;
        }
        if (record.target instanceof Element && draft.elements[record.target.closest(tagged)?.getAttribute(marker) ?? '']?.texts) {
          reapply = true;
          relevant = true;
        }
      } else if (record.type === 'characterData') {
        if (draft.elements[record.target.parentElement?.closest(tagged)?.getAttribute(marker) ?? '']?.texts) {
          reapply = true;
          relevant = true;
        }
      } else if (record.attributeName === marker || record.attributeName === 'data-od-page-id'
        || record.attributeName === 'data-od-page-active' || (record.target instanceof Element && record.target.matches(overlay)
        && (record.attributeName !== 'style' || /(?:^|;)\s*display:\s*none\b/i.test(record.oldValue ?? '')
          !== /(?:^|;)\s*display:\s*none\b/i.test(record.target.getAttribute('style') ?? '')))) {
        indexDirty = true;
        relevant = true;
      } else if (record.attributeName !== 'style' && record.target instanceof Element && indexed.get(selected)
        && record.target.contains(indexed.get(selected)!)) {
        inspectBaseline = undefined;
        relevant = true;
      }
    }
    if (relevant) {
      inspectionDirty = true;
      schedule();
    }
  });
  function invalidateInspection() {
    inspectBaseline = undefined;
    inspectionDirty = true;
    schedule();
  }
  window.addEventListener('resize', invalidateInspection);
  window.addEventListener('load', invalidateInspection, { once: true });
  window.addEventListener('load', event => {
    if (event.target instanceof HTMLLinkElement && event.target.rel === 'stylesheet') {
      stateSheetsDirty = true;
      invalidateInspection();
    }
  }, true);
  document.addEventListener('od:preview-page-change', invalidateInspection);
  window.addEventListener('hashchange', invalidateInspection);
  document.addEventListener('DOMContentLoaded', schedule, { once: true });

  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.channel !== 'od:page-pilot' || event.data.revision !== revision) return;
    const data = event.data as PilotRuntimeCommand;
    if (data.type === 'init') {
      config = data.config;
      for (const [id, node] of Object.entries(config.nodes)) {
        const el = document.createElement('div');
        el.style.cssText = node.style;
        sourceStyles.set(id, el);
      }
      if (!documentStyle) {
        documentStyle = document.createElement('style');
        document.head.append(documentStyle);
        projectionStyle = document.createElement('style');
        document.head.append(projectionStyle);
      }
      const probe = document.createElement('div').style;
      probe.color = config.accent;
      documentStyle.textContent = `html[${editAttr}] ${tagged}:is(${disabled}){pointer-events:auto!important}
        [${stateMarker}]{transition:none!important}
        html[${editAttr}] [${selectedAttr}]{outline:2px solid ${probe.color || 'Highlight'}!important;outline-offset:-2px!important}`;
      observer.observe(document.documentElement, {
        subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true,
        attributeFilter: [marker, 'class', 'style', 'hidden', 'open', 'data-od-page-id', 'data-od-page-active',
          'data-theme', 'data-hui-theme-scope', 'data-color-scheme', 'data-color-mode'],
      });
      indexDirty = true;
      updateMode();
    } else if (data.type === 'draft') {
      draft = data.draft;
      version = data.version;
      updateLayers = true;
      schedule();
    } else if (data.type === 'select') select(data.id, data.scroll);
    else if (data.type === 'browse') {
      expanded = new Set(data.expanded);
      search = data.search;
      updateLayers = true;
      schedule();
    }
    else if (data.type === 'navigate' && active && (data.step === -1 || data.step === 1)) void navigation.go(data.step);
    else if (data.type === 'style-state' && data.id === selected
      && (data.state === 'normal' || config?.nodes[selected]?.interactionStates?.includes(data.state))) {
      styleState = data.state;
      stateSheetsDirty = true;
      invalidateInspection();
    }
    else if (data.type === 'mode') {
      active = data.active;
      interacting = data.interacting;
      updateMode();
    }
  });
  send({ type: 'ready' });
}

export function buildPagePilotRuntimeBridge(revision: string) {
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  const marker = json(pilotNodeMarker);
  // The TS test runner can preserve function names via an outer helper.
  return `<script data-od-page-pilot-bridge>(function(){const __name=(fn)=>fn;(${runPilot.toString()})(
    ${json(revision)},${marker},${json(pilotStyleMarker)},${json(pilotTableMarker)},${json(pilotStyleKeys)},
    (${createPilotLayout.toString()})(${marker}),(${createPilotPageNavigation.toString()}),${PREVIEW_COMMENT_PAGE_ID_PATTERN},
    ${json(controlPreviewMarker)},(${controlStateSelector.toString()}),(${previewStateSelector.toString()}));})();</script>`;
}
