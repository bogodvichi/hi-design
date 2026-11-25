const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const samplePicker = byId<HTMLSelectElement>('examples');
const frame = byId<HTMLIFrameElement>('preview');
const live = byId<HTMLIFrameElement>('live');
const tree = byId('tree');
const inspector = byId('inspector');
const viewport = byId<HTMLSelectElement>('viewport');
const search = byId<HTMLInputElement>('search');
const statusText = byId('status');
const showVariables = byId<HTMLButtonElement>('variables');
const showLive = byId<HTMLButtonElement>('runtime');
const back = byId<HTMLButtonElement>('back');
const undo = byId<HTMLButtonElement>('undo');
const redo = byId<HTMLButtonElement>('redo');

const samples: Sample[] = JSON.parse(byId('lab-samples').textContent || '[]');
let sample = samples[0];
let state = cleanState();
let sourceNodes = new Map<string, HTMLElement>();
let targets: Target[] = [];
let tokens: Token[] = [];
let selected = '';
let outlined: HTMLElement | undefined;
let restoreOutline = () => {};
let past: EditState[] = [];
let future: EditState[] = [];
let variablesOpen = false;
let liveOpen = false;
let heldControl = false;
let stickyLive = false;
let liveLoaded = false;
let liveDirty = true;
let captured: string | undefined;
let liveChannel = '';
let liveBaseState = cleanState();
let frameReady = false;
let previewScroll = { x: 0, y: 0 };
let preserveInspectorFocus = false;
let storageKey = '';
let pendingNotice = '';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, value?: string, className?: string) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = value;
  if (className) el.className = className;
  return el;
}
function button(label: string, action: () => void) {
  const el = node('button', label);
  el.type = 'button';
  el.onclick = action;
  return el;
}
function option(value: string, label: string) {
  const el = node('option', label);
  el.value = value;
  return el;
}
function selectField(label: string, values: [string, string][], value: string, onChange: (value: string) => void) {
  const select = node('select');
  select.setAttribute('aria-label', label);
  select.append(...values.map(([key, title]) => option(key, title)));
  select.value = value;
  select.onchange = () => onChange(select.value);
  return select;
}
function field(label: string, input: HTMLElement, hint?: string) {
  const wrapper = node('label', undefined, 'field');
  wrapper.append(node('span', label), input);
  if (hint) wrapper.append(node('small', hint));
  return wrapper;
}
function resetValueButton(label: string, action: () => void, original?: string) {
  const control = button('恢复原值', action);
  control.className = 'reset-value';
  control.setAttribute('aria-label', `恢复${label}原值`);
  if (original) control.title = original;
  return control;
}
function propertyField(label: string, input: HTMLElement, reset?: (() => void) | HTMLButtonElement, hint?: string, original?: string) {
  const editor = node('div', undefined, 'field');
  const header = node('div', undefined, 'property-header');
  header.append(node('span', label));
  if (reset) header.append(typeof reset === 'function' ? resetValueButton(label, reset, original) : reset);
  editor.append(header, input);
  if (hint) editor.append(node('small', hint));
  return editor;
}
function section(label: string) {
  const el = node('section', undefined, 'section');
  el.append(node('h3', label));
  inspector.append(el);
  return el;
}
function notify(text: string) { statusText.textContent = text; }
function lookup(id: string) {
  return frame.contentDocument?.querySelector<HTMLElement>(`[${marker}="${id}"]`) ?? undefined;
}
function fingerprint(html: string) {
  let hash = 2166136261;
  for (let i = 0; i < html.length; i++) hash = Math.imul(hash ^ html.charCodeAt(i), 16777619);
  return `${html.length}-${hash >>> 0}`;
}
function stored<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined; } catch { return; }
}
function keyFor(item: Sample) {
  return 'od-page-lab:v2:' + (item.folder ? item.folder.id + ':' + item.folder.entry : fingerprint(item.html));
}
function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    localStorage.setItem('od-page-lab:active', sample.name);
    return true;
  } catch { return false; }
}
function refreshPicker() {
  samplePicker.replaceChildren(...samples.map(({ name }, i) => option(String(i), name)));
  samplePicker.value = String(samples.indexOf(sample));
}
function openSample(next: Sample) {
  sample = next;
  storageKey = keyFor(next);
  state = stored<EditState>(storageKey) ?? cleanState();
  sourceNodes = indexed(documentFor(next.html));
  selected = '';
  tokens = [];
  targets = [];
  past = [];
  future = [];
  variablesOpen = false;
  variableQuery = '';
  selectedVariableSet = 'all';
  openVariableGroups.clear();
  previewScroll = { x: 0, y: 0 };
  search.value = '';
  stickyLive = false;
  heldControl = false;
  captured = undefined;
  liveLoaded = false;
  liveDirty = true;
  setLive(false);
  showPersistentInteraction();
  showVariables.hidden = true;
  showLive.hidden = false;
  byId('export').textContent = next.folder ? '下载目录 ZIP' : '下载 HTML';
  byId('source-note').textContent = next.note;
  refreshPicker();
  pendingNotice = persist() ? '已打开页面' : '本地存储不可用，可下载 HTML 保留修改';
  drawTree();
  drawInspector();
  if (sample.mode === 'vue') {
    frameReady = false;
    notify('正在渲染 Vue 工程');
    ensureLive();
  } else render();
}
function render(keepScroll = false, preserveFocus = false) {
  const window = frame.contentWindow;
  if (keepScroll && frameReady && window) previewScroll = { x: window.scrollX, y: window.scrollY };
  frameReady = false;
  preserveInspectorFocus = preserveFocus;
  frame.srcdoc = renderArtifact(sample, state, 'edit', captured);
  undo.disabled = !past.length;
  redo.disabled = !future.length;
}
function apply(label: string, change: (next: EditState) => void) {
  if (!frameReady || stickyLive) return;
  const next = structuredClone(state);
  change(next);
  if (JSON.stringify(state) === JSON.stringify(next)) return;
  past.push(state);
  if (past.length > 65) past.shift();
  future = [];
  state = next;
  syncLive();
  pendingNotice = persist() ? `已保存 · ${label}` : `${label} · 请下载 HTML 保留修改`;
  render(true);
}
function editElement(id: string, label: string, change: (next: ElementEdit) => void) {
  apply(label, (next) => {
    const patch = next.elements[id] ?? {};
    change(patch);
    if (patch.styles && !Object.keys(patch.styles).length) delete patch.styles;
    if (patch.texts && !Object.keys(patch.texts).length) delete patch.texts;
    if (Object.keys(patch).length) next.elements[id] = patch;
    else delete next.elements[id];
  });
}
function travel(direction: 'undo' | 'redo') {
  if (!frameReady || stickyLive) return;
  const [from, to] = direction === 'undo' ? [past, future] : [future, past];
  const next = from.pop();
  if (!next) return;
  to.push(state);
  state = next;
  syncLive();
  const label = direction === 'undo' ? '已撤销' : '已重做';
  pendingNotice = persist() ? label : `${label} · 请下载 HTML 保留修改`;
  render(true);
}
function sendLive(message: object) {
  live.contentWindow?.postMessage({ channel: liveChannel, ...message }, '*');
}
function ensureLive() {
  if (!liveDirty) return;
  liveChannel = `${Date.now()}-${Math.random()}`;
  liveLoaded = false;
  liveDirty = false;
  // Vue template edits are applied through the isolated preview channel. The
  // live component instance survives editing and Ctrl release.
  liveBaseState = sample.mode === 'vue' ? cleanState() : state;
  live.srcdoc = renderArtifact(sample, liveBaseState, 'live');
}
function syncLive() {
  if (sample.mode === 'vue') {
    if (liveLoaded) sendLive({
      type: 'patch', patches: runtimeEdits(state), variables: state.variables, orders: Object.values(state.orders),
      variableStyles: variableUpdates(sample.html, state.tokenEdits),
      inlineVariables: Object.values(state.tokenEdits ?? {}).filter(({ address }) => address.inline).map(({ address, value }) => ({
        selector: address.inlineNode ? `[${marker}="${CSS.escape(address.inlineNode)}"]` : address.selector,
        name: address.name, value, priority: address.important ? 'important' : '',
      })),
    });
  } else {
    liveDirty = true;
    if (liveOpen) ensureLive();
  }
}
function setLive(value: boolean) {
  const wasLive = liveOpen;
  const currentWindow = frame.contentWindow;
  if (value && !wasLive && frameReady && currentWindow) {
    previewScroll = { x: currentWindow.scrollX, y: currentWindow.scrollY };
  }
  liveOpen = value;
  byId('canvas').dataset.interactive = String(value);
  frame.inert = value;
  frame.setAttribute('aria-hidden', String(value));
  live.hidden = !value;
  if (value) {
    ensureLive();
    if (liveLoaded) sendLive({ type: 'scroll', ...previewScroll });
  } else if (wasLive && liveLoaded) sendLive({ type: 'snapshot' });
}
function showPersistentInteraction() {
  showLive.textContent = stickyLive ? '返回编辑' : '试用原交互';
  showLive.setAttribute('aria-pressed', String(stickyLive));
  byId('visual-status').textContent = stickyLive ? '交互预览 · 当前编辑已应用' : '';
  showVariables.disabled = stickyLive;
  undo.disabled = stickyLive || !past.length;
  redo.disabled = stickyLive || !future.length;
  drawInspector();
}
live.onload = () => {
  if (!liveChannel || liveDirty) return;
  sendLive({ type: 'init' });
};
addEventListener('message', (event) => {
  if (event.source !== live.contentWindow || event.origin !== 'null' || event.data?.channel !== liveChannel || liveDirty) return;
  const data = event.data;
  if (data.type === 'release' && heldControl) { heldControl = false; setLive(stickyLive); }
  if (data.type === 'history' && heldControl && !stickyLive) {
    heldControl = false;
    setLive(false);
    travel(data.redo ? 'redo' : 'undo');
  }
  if (data.type === 'snapshot' && typeof data.html === 'string' && data.html.length < 24_000_000) {
    const initial = !liveLoaded;
    liveLoaded = true;
    if (initial && sample.mode === 'vue') syncLive();
    if (initial && liveOpen) sendLive({ type: 'scroll', ...previewScroll });
    if (!liveOpen) {
      const html: string = sample.mode === 'vue' ? data.html : restoreCapturedBaseline(data.html, sample, liveBaseState);
      captured = html;
      previewScroll = { x: Number(data.x) || 0, y: Number(data.y) || 0 };
      if (sample.mode === 'vue') sourceNodes = indexed(cleanRuntimeSnapshot(html, (id) => !!sample.vue?.[id]), true);
      render(false, !initial);
    }
  }
  if (data.type === 'navigate' && sample.folder && typeof data.href === 'string') {
    const folder = folders.get(sample.folder.id);
    const entry = localRef(sample.folder.entry, data.href);
    if (folder && entry && /\.html?$/i.test(entry) && folder.files.has(entry)) void openFolderEntry(folder, entry);
  }
});
function choose(id: string, scrollTo = false) {
  if (stickyLive || !frameReady) return;
  selected = id;
  variablesOpen = false;
  markSelection();
  drawTree();
  drawInspector();
  if (scrollTo) lookup(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function markSelection() {
  restoreOutline();
  outlined = lookup(selected);
  if (!outlined || !outlined.getClientRects().length) return;
  const chosen = outlined;
  const original = chosen.style.getPropertyValue('outline');
  const priority = chosen.style.getPropertyPriority('outline');
  chosen.style.setProperty('outline', '2px solid #3456de', 'important');
  restoreOutline = () => {
    if (original) chosen.style.setProperty('outline', original, priority);
    else chosen.style.removeProperty('outline');
  };
}
function drawTree() {
  const query = search.value.trim().toLowerCase();
  const list = targets.filter((target) => !query || `${target.title} ${target.tag}`.toLowerCase().includes(query));
  byId('count').textContent = String(list.length);
  tree.replaceChildren(...list.map((target) => {
    const item = button('', () => choose(target.id, true));
    item.append(node('span', target.tag, 'tag'), node('span', target.title, 'item-name'));
    item.style.paddingLeft = `${7 + (query ? 0 : Math.min(target.depth, 7) * 10)}px`;
    item.setAttribute('aria-current', String(target.id === selected));
    item.dataset.hidden = String(!!state.elements[target.id]?.hidden);
    item.title = target.title + (state.elements[target.id]?.hidden ? ' · 已隐藏' : '');
    return item;
  }));
}

const styleLabels: Record<StyleKey, string> = {
  width: '宽度', height: '高度', 'font-size': '字号', color: '文字颜色', 'background-color': '背景颜色',
};
let colorSampleContext: CanvasRenderingContext2D | null | undefined;
function hexColor(raw: string) {
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
  if (/^#[0-9a-f]{3,4}$/i.test(raw)) return '#' + [...raw.slice(1, 4)].map((part) => part + part).join('');
  if (/^#[0-9a-f]{8}$/i.test(raw)) return raw.slice(0, 7);
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(raw);
  if (match) return '#' + match.slice(1).map((value) => Number(value).toString(16).padStart(2, '0')).join('');
  if (!CSS.supports('color', raw)) return '#000000';
  if (colorSampleContext === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    colorSampleContext = canvas.getContext('2d', { willReadFrequently: true });
  }
  const context = colorSampleContext;
  if (!context) return '#000000';
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = '#000000';
  context.fillStyle = raw;
  context.fillRect(0, 0, 1, 1);
  return '#' + [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((value) => value.toString(16).padStart(2, '0')).join('');
}
function move(id: string, group: string[], delta: number) {
  const index = group.indexOf(id);
  const destination = index + delta;
  if (index < 0 || destination < 0 || destination >= group.length) return;
  const groupKey = [...group].sort().join('-');
  apply('调整同组顺序', (next) => {
    const original = next.orders[groupKey]?.original ?? group;
    const current = [...group];
    [current[index], current[destination]] = [current[destination], current[index]];
    if (current.every((item, i) => item === original[i])) delete next.orders[groupKey];
    else next.orders[groupKey] = { original, current };
  });
}
function arrangementFor(el: HTMLElement) {
  function groupFor(item: HTMLElement) {
    const group = sortingGroup(item, state.elements, sourceNodes);
    if (sample.mode === 'vue' && !sourceOrderSites(sample, group)) return [];
    const groupKey = [...group].sort().join('-');
    if (Object.entries(state.orders).some(([key, order]) => key !== groupKey && order.current.some((id) => group.includes(id)))) return [];
    return group;
  }
  if (actionFor(el) === el && el.parentElement?.hasAttribute(marker) && actionFor(el.parentElement) === el) {
    const item = el.parentElement;
    const id = item.getAttribute(marker)!;
    const group = groupFor(item);
    if (group.length || state.elements[id]?.hidden) return { id, item, group };
  }
  return { id: el.getAttribute(marker)!, item: el, group: groupFor(el) };
}
function drawInspector() {
  closeVariablePopup();
  inspector.replaceChildren();
  back.hidden = !variablesOpen;
  byId('inspector-label').textContent = variablesOpen ? '整体变量' : '元素属性';
  if (stickyLive) {
    inspector.append(node('p', '试用页面原有交互，返回编辑后可继续调整。')); return;
  }
  if (variablesOpen) { drawVariables(); return; }
  const target = targets.find((item) => item.id === selected);
  const source = sourceNodes.get(selected);
  const el = lookup(selected);
  if (!target || !source || !el) {
    inspector.append(node('p', '在画布或左侧结构中选择要调整的元素。')); return;
  }
  const id = selected;
  const patch = state.elements[id] ?? {};
  const vueTarget = sample.vue?.[id];
  const identity = node('div', undefined, 'identity');
  identity.append(node('h3', target.title), node('p', `<${source.localName}>${patch.hidden ? ' · 已隐藏' : ''}${vueTarget ? ' · ' + vueTarget.file : ''}`));
  inspector.append(identity);
  const slots = sample.mode !== 'vue' || vueTarget?.text.length ? textSlots(source) : [];
  if (!patch.hidden && slots.length) {
    const content = section('文案');
    slots.forEach(({ index, value }, position) => {
      const label = slots.length === 1 ? '文案' : `文本段 ${position + 1}`;
      const input = node('textarea');
      input.setAttribute('aria-label', label);
      input.maxLength = 3000;
      input.value = patch.texts?.[index] ?? value.trim();
      const actions = node('div', undefined, 'actions');
      actions.append(button('应用文案', () => {
        if (sample.mode !== 'static' && /{{|}}/.test(input.value)) {
          notify('Vue 文案仅支持纯文本，请去掉连续的花括号。'); return;
        }
        editElement(id, '文案', (next) => {
          if (input.value === value.trim()) {
            if (next.texts) delete next.texts[index];
          } else (next.texts ??= {})[index] = input.value;
        });
      }));
      if (patch.texts?.[index] !== undefined) actions.append(button('恢复文案', () => editElement(id, '恢复文案', (next) => {
        if (next.texts) delete next.texts[index];
      })));
      content.append(field(label, input), actions);
    });
  }
  const hasVariant = variantCapable(source, sample);
  const hasSize = sizeCapable(source, sample);
  if (!patch.hidden && (hasVariant || hasSize)) {
    const controls = section('HUI 按钮');
    const original = source.getAttribute('type') || 'default';
    if (hasVariant) {
      const change = (variant: string) => editElement(id, '切换控件变体', (next) => {
        if (variant === original) delete next.variant;
        else next.variant = variant;
      });
      controls.append(propertyField('控件变体', selectField('控件变体', [['default', '默认'], ['primary', '主按钮'], ['text', '文字按钮']], patch.variant ?? original, change),
        patch.variant ? () => change(original) : undefined));
    }
    const originalSize = source.getAttribute('size') || 'default';
    if (hasSize) {
      const change = (size: string) => editElement(id, '切换控件尺寸', (next) => {
        if (size === originalSize) delete next.size;
        else next.size = size;
      });
      controls.append(propertyField('控件尺寸', selectField('控件尺寸', [['default', '默认'], ['large', '大'], ['small', '小'], ['mini', '迷你']], patch.size ?? originalSize, change),
        patch.size ? () => change(originalSize) : undefined));
    }
  }
  if (!patch.hidden && !vueTarget?.boundStyle) {
    const styles = section('外观与尺寸');
    for (const key of styleKeys) {
      if ((key === 'width' || key === 'height') && !supportsSize(el, key)) continue;
      if ((key === 'color' || key === 'font-size') && el.matches('img')) continue;
      styles.append(drawStyle(el, source, key, patch));
    }
  }
  const arrangement = section('顺序与显隐');
  const { group, item, id: itemId } = arrangementFor(el);
  const hidden = state.elements[itemId]?.hidden;
  const action = actionFor(item);
  const peers = group.filter((peer) => !state.elements[peer]?.hidden);
  const canHide = hidden || (!sample.vue?.[itemId]?.boundStyle && (action
    ? peers.length > 1 && hidesOptionalAction(item) : optionalElement(item, peers.length > 1)));
  if (item !== el) arrangement.append(node('p', '顺序与显隐应用于整项。'));
  if (!group.length && !canHide) arrangement.append(node('p', '此元素的顺序和显隐受保护。'));
  if (canHide || group.length) {
    const actions = node('div', undefined, 'actions');
    if (canHide) actions.append(button(hidden ? '恢复显示' : '隐藏元素', () => editElement(itemId, hidden ? '恢复显示' : '隐藏元素', (next) => {
      if (next.hidden) delete next.hidden;
      else next.hidden = true;
    })));
    if (group.length > 1) {
      const before = button('前移', () => move(itemId, group, -1));
      const after = button('后移', () => move(itemId, group, 1));
      before.disabled = group[0] === itemId;
      after.disabled = group.at(-1) === itemId;
      actions.append(before, after);
    }
    arrangement.append(actions);
  }
  if (state.elements[id]) arrangement.append(button('恢复元素设置', () => apply('恢复元素设置', (next) => { delete next.elements[id]; })));
}
function inspectVisual() {
  const doc = frame.contentDocument;
  if (!doc || stickyLive) return;
  const el = lookup(selected);
  const clipped = el && el.clientWidth > 0 && el.clientHeight > 0
    && (el.scrollWidth > el.clientWidth + 4 || el.scrollHeight > el.clientHeight + 4);
  byId('visual-status').textContent = doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 4
    ? '页面存在水平溢出' : clipped ? '选中元素存在内容溢出' : '';
}
frame.onload = () => {
  const doc = frame.contentDocument;
  if (!doc?.head.querySelector('meta[http-equiv="Content-Security-Policy"]')) return;
  frameReady = true;
  targets = inspectTargets(doc);
  tokens = inspectTokens(doc, state.tokenEdits);
  if (migrateLegacyVariables()) return;
  showVariables.hidden = !tokens.length;
  if (!targets.some((target) => target.id === selected)) {
    selected = targets.find((target) => target.tag === 'h1' && target.visible)?.id
      ?? targets.find((target) => target.visible)?.id ?? '';
  }
  const disabledControl = ':disabled, [disabled], [aria-disabled="true"], .is-disabled, .disabled';
  const disabledTarget = `[${marker}]:is(${disabledControl})`;
  // Keep disabled controls hit-testable in the selection frame.
  for (const el of doc.querySelectorAll<HTMLElement>(disabledTarget)) {
    if (doc.defaultView!.getComputedStyle(el).pointerEvents === 'none') {
      el.style.setProperty('pointer-events', 'auto', 'important');
    }
  }
  function selectFrom(el: Element) {
    closeVariablePopup();
    const disabledId = el.closest(disabledTarget)?.getAttribute(marker);
    const hitId = el.closest(`[${marker}]`)?.getAttribute(marker);
    const target = targets.find(({ id }) => id === disabledId) ?? targets.find(({ id }) => id === hitId);
    if (target) choose(target.id);
  }
  // Native disabled controls receive pointer events but suppress click.
  let pressedDisabled: { control: Element; pointerId: number } | undefined;
  doc.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const control = (event.target as Element).closest(':disabled');
    pressedDisabled = control ? { control, pointerId: event.pointerId } : undefined;
  }, true);
  doc.addEventListener('pointerup', (event) => {
    if (pressedDisabled?.pointerId !== event.pointerId) return;
    const { control } = pressedDisabled;
    pressedDisabled = undefined;
    const hit = doc.elementFromPoint(event.clientX, event.clientY);
    if (event.button === 0 && hit?.closest(':disabled') === control) selectFrom(hit);
  }, true);
  doc.addEventListener('pointercancel', (event) => {
    if (pressedDisabled?.pointerId === event.pointerId) pressedDisabled = undefined;
  }, true);
  doc.addEventListener('click', (event) => {
    event.preventDefault();
    selectFrom(event.target as Element);
  }, true);
  doc.addEventListener('submit', (event) => event.preventDefault());
  doc.addEventListener('keydown', editShortcut);
  doc.addEventListener('keyup', releaseShortcut);
  frame.contentWindow?.scrollTo(previewScroll.x, previewScroll.y);
  markSelection();
  drawTree();
  if (!preserveInspectorFocus || !inspector.contains(document.activeElement)) drawInspector();
  preserveInspectorFocus = false;
  inspectVisual();
  if (pendingNotice) { notify(pendingNotice); pendingNotice = ''; }
};
function migrateLegacyVariables() {
  const previous = Object.entries(state.variables);
  if (!previous.length) return false;
  let updated = false;
  for (const [name, value] of previous) {
    if (!cleanCssValue(value)) continue;
    const definition = tokens.filter((token) => token.name === name && !token.address.inline && !token.address.media
      && !token.address.contexts.length && /^(?:html|:root)$/.test(token.address.selector)).at(-1);
    if (!definition) continue;
    const edits = state.tokenEdits ??= {};
    edits[definition.id] ??= { address: definition.address, original: definition.value, value };
    delete state.variables[name];
    updated = true;
  }
  if (updated) {
    persist();
    syncLive();
    render();
  }
  return updated;
}
samplePicker.onchange = () => {
  const choice = samples[Number(samplePicker.value)];
  const folder = choice.folder && folders.get(choice.folder.id);
  if (folder && !choice.html) void openFolderEntry(folder, choice.folder!.entry);
  else openSample(choice);
};
search.oninput = drawTree;
back.onclick = () => { variablesOpen = false; drawInspector(); };
showVariables.onclick = () => { variablesOpen = !variablesOpen; drawInspector(); };
showLive.onclick = () => {
  stickyLive = !stickyLive;
  setLive(stickyLive || heldControl);
  showPersistentInteraction();
};
undo.onclick = () => travel('undo');
redo.onclick = () => travel('redo');
viewport.onchange = () => {
  frame.style.width = live.style.width = viewport.value === 'auto' ? '100%' : viewport.value + 'px';
};
let observedWidth = 0;
new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  if (!width || width === observedWidth) return;
  observedWidth = width;
  if (frameReady && !stickyLive) { inspectVisual(); drawInspector(); }
}).observe(frame);
function editShortcut(event: KeyboardEvent) {
  if (event.key === 'Control' && !event.repeat) {
    heldControl = true;
    if (!liveOpen) setLive(true);
    return;
  }
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
  if ((event.target as Element | null)?.closest?.('input,textarea,[contenteditable=true]')) return;
  event.preventDefault();
  if (heldControl && !stickyLive) { heldControl = false; setLive(false); }
  travel(event.shiftKey ? 'redo' : 'undo');
}
function releaseShortcut(event: KeyboardEvent) {
  if (event.key !== 'Control' || !heldControl) return;
  heldControl = false;
  setLive(stickyLive);
}
document.addEventListener('keydown', editShortcut);
document.addEventListener('keyup', releaseShortcut);
window.addEventListener('blur', () => setTimeout(() => {
  if (heldControl && !document.hasFocus()) { heldControl = false; setLive(stickyLive); }
}, 0));
byId('export').onclick = () => {
  const folder = sample.folder ? folders.get(sample.folder.id) : undefined;
  let contents: Blob;
  try {
    contents = folder ? new Blob([folderZip(folder, samples, sample, state)], { type: 'application/zip' })
      : new Blob([renderArtifact(sample, state, 'export')], { type: 'text/html;charset=utf-8' });
  } catch { notify('导出失败，无法生成目录副本'); return; }
  const url = URL.createObjectURL(contents);
  const link = node('a');
  link.href = url;
  link.download = (folder?.name ?? sample.name).replace(/[\\/:*?"<>|]/g, '_') + ' - 编辑版' + (folder ? '.zip' : '.html');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify(folder ? '已生成目录 ZIP 下载' : '已生成 HTML 下载');
};

const folderInput = byId<HTMLInputElement>('folder');
byId('import-folder').onclick = () => folderInput.click();
let openingFolder = 0;
async function openFolderEntry(folder: Folder, entry: string) {
  const request = ++openingFolder;
  const index = samples.findIndex((item) => item.folder?.id === folder.id && item.folder.entry === entry);
  if (index >= 0 && samples[index].html) { openSample(samples[index]); return; }
  try {
    notify('正在载入目录中的页面');
    const next = await prepareFolderSample(folder, entry);
    if (openingFolder !== request) return;
    if (index >= 0) samples[index] = next;
    else samples.push(next);
    openSample(next);
  } catch (error) {
    if (openingFolder !== request) return;
    refreshPicker();
    notify(error instanceof Error ? error.message : '无法载入该目录');
  }
}
folderInput.onchange = async () => {
  const files = [...folderInput.files ?? []];
  folderInput.value = '';
  if (!files.length) return;
  try {
    const folder = await readFolder(files);
    const entries = entriesFor(folder);
    if (!entries.length) throw new Error('目录内没有 HTML 入口');
    folders.set(folder.id, folder);
    for (const entry of entries) {
      if (samples.some((item) => item.folder?.id === folder.id && item.folder.entry === entry)) continue;
      samples.push({ name: folder.name + ' / ' + entry, note: '', html: '', mode: 'static', folder: { id: folder.id, entry, source: folder.files.get(entry)!.data } });
    }
    refreshPicker();
    await openFolderEntry(folder, entries[0]);
  } catch (error) { notify(error instanceof Error ? error.message : '无法读取目录'); }
};

const files = byId<HTMLInputElement>('files');
byId('import').onclick = () => files.click();
files.onchange = async () => {
  const selectedFiles = [...files.files ?? []];
  files.value = '';
  const html = selectedFiles.filter(({ name }) => /\.html?$/i.test(name));
  if (html.length !== 1 || selectedFiles.reduce((sum, file) => sum + file.size, 0) > 5_000_000) {
    notify('请选择 1 个 HTML，可同时选择 CSS 和图片，合计不超过 5 MB。'); return;
  }
  try {
    const doc = documentFor(await html[0].text());
    const assets = new Map(selectedFiles.filter((file) => file !== html[0]).map((file) => [file.name, file]));
    function fileFor(reference: string) {
      if (/^(?:[\w-]+:|[/\\#])/.test(reference)) return;
      return assets.get(decodeURIComponent(reference.split(/[?#]/)[0].split('/').at(-1)!));
    }
    async function dataFile(file: File) {
      const reader = new FileReader();
      return new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }
    const cssAssets = new Map<string, string>();
    for (const [name, file] of assets) {
      if (file.type.startsWith('image/') || /\.woff2?$/i.test(name)) cssAssets.set(name, await dataFile(file));
    }
    for (const link of doc.querySelectorAll('link[rel=stylesheet][href]')) {
      const file = fileFor(link.getAttribute('href')!);
      if (!file || !/\.css$/i.test(file.name)) continue;
      const style = doc.createElement('style');
      const media = link.getAttribute('media');
      if (media) style.setAttribute('media', media);
      style.textContent = (await file.text()).replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (original, _quote, ref: string) => {
        const asset = fileFor(ref.trim());
        const data = asset && cssAssets.get(asset.name);
        return data ? `url("${data}")` : original;
      }).replace(/<\/style/gi, '<\\/style');
      link.replaceWith(style);
    }
    for (const image of doc.querySelectorAll('img[src]')) {
      const file = fileFor(image.getAttribute('src')!);
      const data = file && cssAssets.get(file.name);
      if (data) { image.setAttribute('src', data); image.removeAttribute('srcset'); }
    }
    const next: Sample = { name: html[0].name, note: '本机导入 · 静态编辑预览', mode: 'static', html: serialize(doc) };
    const duplicate = samples.findIndex((item) => item.name === next.name && item.note.startsWith('本机导入'));
    if (duplicate < 0) samples.push(next);
    else samples[duplicate] = next;
    openSample(next);
    try { localStorage.setItem('od-page-lab:import', JSON.stringify(next)); }
    catch { pendingNotice = '已打开页面 · 重新打开时请再次导入该文件'; }
  } catch { notify('读取文件失败，请检查文件是否可以本地打开。'); }
};
const imported = stored<Sample>('od-page-lab:import');
if (imported?.html && imported.note.startsWith('本机导入')) samples.push(imported);
const previous = stored<string>('od-page-lab:active');
openSample(samples.find((item) => item.name === previous) ?? samples[0]);
