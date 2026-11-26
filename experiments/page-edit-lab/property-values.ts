type BindingChoice = { name: string; resolved: string };

let activeVariablePopup: { element: HTMLElement; position: () => void } | undefined;
let variablePopupFrame = 0;
let variablePopupId = 0;

function closeVariablePopup() {
  const current = activeVariablePopup;
  activeVariablePopup = undefined;
  if (current?.element.matches(':popover-open')) current.element.hidePopover();
}

function scheduleVariablePopupPosition() {
  if (!activeVariablePopup || variablePopupFrame) return;
  variablePopupFrame = requestAnimationFrame(() => {
    variablePopupFrame = 0;
    activeVariablePopup?.position();
  });
}
addEventListener('resize', scheduleVariablePopupPosition);
addEventListener('scroll', scheduleVariablePopupPosition, true);
addEventListener('blur', () => {
  if (activeVariablePopup) setTimeout(() => {
    if (document.activeElement instanceof HTMLIFrameElement) closeVariablePopup();
  }, 0);
});

function searchableVariables(label: string, getChoices: () => BindingChoice[], binding: RegExpExecArray | null, onPick: (name: string) => boolean) {
  const area = node('div', undefined, 'variable-select');
  const popup = node('div', undefined, 'variable-options');
  popup.id = `variable-popup-${++variablePopupId}`;
  popup.popover = 'auto';
  popup.setAttribute('role', 'group');
  popup.setAttribute('aria-label', `${label}变量选项`);
  const search = node('input');
  search.type = 'search';
  search.placeholder = '按名称或值搜索';
  search.setAttribute('aria-label', `${label}变量搜索`);
  const list = node('div', undefined, 'variable-option-list');
  let choices: BindingChoice[] | undefined;
  const active = binding?.[1];
  const toggle = node('button');
  toggle.type = 'button';
  toggle.setAttribute('popovertarget', popup.id);
  toggle.append(node('span', active || '选择变量', 'variable-label'));
  toggle.className = 'variable-toggle';
  toggle.title = binding?.[0] ?? '';
  toggle.setAttribute('aria-label', `${label}变量 · ${active || '选择变量'}`);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', popup.id);

  function isOpen() { return popup.matches(':popover-open'); }
  function position() {
    if (!isOpen() || !toggle.isConnected) {
      if (activeVariablePopup?.element === popup) activeVariablePopup = undefined;
      return;
    }
    const gap = 4;
    const edge = 8;
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const anchor = toggle.getBoundingClientRect();
    const clip = toggle.closest('.pane-body')?.getBoundingClientRect();
    if (!anchor.width || anchor.bottom <= Math.max(0, clip?.top ?? 0) || anchor.top >= Math.min(height, clip?.bottom ?? height)) {
      popup.hidePopover();
      return;
    }
    const maxWidth = Math.max(0, width - edge * 2);
    popup.style.minWidth = `${Math.min(anchor.width, maxWidth)}px`;
    popup.style.maxWidth = `${maxWidth}px`;
    popup.style.maxHeight = '';
    const below = height - anchor.bottom - gap - edge;
    const above = anchor.top - gap - edge;
    const flip = popup.offsetHeight > below && above > below;
    popup.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
    popup.style.left = `${Math.max(edge, Math.min(anchor.left, width - popup.offsetWidth - edge))}px`;
    popup.style.top = `${Math.max(edge, flip ? anchor.top - gap - popup.offsetHeight : anchor.bottom + gap)}px`;
  }
  function draw() {
    const query = search.value.trim().toLowerCase();
    const filtered = (choices ??= getChoices()).filter(({ name, resolved }) => (name + ' ' + resolved).toLowerCase().includes(query));
    list.replaceChildren(...filtered.map(({ name, resolved }) => {
      const item = button('', () => {
        if (onPick(name)) { popup.hidePopover(); toggle.focus(); }
      });
      item.append(node('code', name), node('small', resolved));
      item.setAttribute('aria-pressed', String(active === name));
      return item;
    }));
    if (!filtered.length) list.append(node('p', '没有匹配的变量'));
  }
  popup.addEventListener('beforetoggle', (event) => {
    const opening = (event as ToggleEvent).newState === 'open';
    toggle.setAttribute('aria-expanded', String(opening));
    if (opening) { popup.style.visibility = 'hidden'; draw(); }
  });
  popup.addEventListener('toggle', () => {
    if (isOpen()) {
      activeVariablePopup = { element: popup, position };
      position();
      popup.style.visibility = '';
      if (isOpen()) search.focus({ preventScroll: true });
    } else if (activeVariablePopup?.element === popup) activeVariablePopup = undefined;
  });
  search.oninput = () => { draw(); position(); };
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      popup.hidePopover();
      toggle.focus();
    }
    if (event.key === 'ArrowDown' && event.target === toggle) {
      event.preventDefault();
      if (!isOpen()) toggle.click();
      else search.focus();
    } else if (event.key === 'ArrowDown' && event.target === search) {
      event.preventDefault();
      list.querySelector('button')?.focus();
    }
    if (event.key === 'Enter' && event.target === search) list.querySelector('button')?.click();
  });
  area.addEventListener('focusout', () => setTimeout(() => {
    if (isOpen() && !area.contains(document.activeElement)) popup.hidePopover();
  }, 0));
  popup.append(search, list);
  area.append(toggle, popup);
  return area;
}

type ValueControlsOptions = {
  label: string;
  fieldLabel: string;
  value: string;
  resolved: string;
  color: boolean;
  canBind: boolean;
  choices: () => BindingChoice[];
  presets?: string[];
  sizing?: { mode: 'auto' | 'fit' | 'fill'; label: string; value: string; selected: boolean }[];
  restore?: { action: () => void; value: string };
  commit: (value: string) => boolean;
};

function cssValueControls(options: ValueControlsOptions) {
  const { label, fieldLabel, value, resolved, color, choices, presets, sizing, commit } = options;
  const binding = readVariableBinding(value);
  const items: [string, string][] = [['direct', '赋值']];
  if (options.canBind || binding) items.push(['variable', '变量']);
  for (const strategy of sizing ?? []) items.push([strategy.mode, strategy.label]);
  const selectedSizing = sizing?.find((strategy) => strategy.selected);
  const originalMode = binding ? 'variable' : selectedSizing?.mode ?? 'direct';
  const row = node('div', undefined, 'value-controls');
  const editor = node('div', undefined, 'value-control');
  const mode = selectField(`${label}方式`, items, originalMode, (selected) => {
    const strategy = sizing?.find(({ mode }) => mode === selected);
    if (strategy && selected !== originalMode && !commit(strategy.value)) mode.value = originalMode;
    draw(mode.value);
  });
  const reset = resetValueButton(label, () => {
    if (options.restore) options.restore.action();
    else {
      mode.value = originalMode;
      draw(originalMode);
      mode.focus();
    }
  }, options.restore?.value ?? value);
  mode.className = 'value-mode';
  row.append(mode, editor);
  function draw(selectedMode: string) {
    const strategy = sizing?.find(({ mode }) => mode === selectedMode);
    if (strategy) row.dataset.sizeMode = strategy.mode;
    else delete row.dataset.sizeMode;
    reset.hidden = !options.restore && selectedMode === originalMode;
    editor.replaceChildren();
    if (strategy) {
      const result = node('div', resolved, 'size-result');
      result.setAttribute('aria-label', `${label}实际尺寸`);
      editor.append(result);
      return;
    }
    if (selectedMode === 'variable') {
      editor.append(searchableVariables(label, choices, binding, (name) => name === binding?.[1] || commit(variableReference(name, binding?.[2]))));
      return;
    }
    const input = node('input');
    input.value = binding ? resolved || binding[2] || '' : selectedSizing ? resolved || value : value;
    input.setAttribute('aria-label', fieldLabel);
    input.spellcheck = false;
    function apply() {
      const next = input.value.trim();
      if (readVariableBinding(next)) {
        notify('请通过「变量」模式选择引用');
        return;
      }
      if (binding || next !== value) commit(next);
    }
    input.onchange = apply;
    input.onkeydown = (event) => { if (event.key === 'Enter') apply(); };
    if (presets?.length) {
      const list = node('datalist');
      list.id = 'values-' + Math.random().toString(36).slice(2);
      list.append(...presets.map((entry) => option(entry, entry)));
      input.setAttribute('list', list.id);
      editor.append(list);
    }
    if (!color) { editor.append(input); return; }
    const combined = node('div', undefined, 'color-value');
    const swatch = node('input');
    swatch.type = 'color';
    swatch.value = hexColor(input.value || resolved);
    swatch.setAttribute('aria-label', `${label}取色`);
    const colorSample = node('span', undefined, 'color-sample');
    colorSample.setAttribute('aria-hidden', 'true');
    colorSample.style.setProperty('--value-swatch', input.value || resolved);
    const picker = node('div', undefined, 'color-picker');
    picker.append(colorSample, swatch);
    swatch.oninput = () => {
      colorSample.style.setProperty('--value-swatch', swatch.value);
      input.value = swatch.value;
    };
    swatch.onchange = () => { input.value = swatch.value; apply(); };
    combined.append(picker, input);
    editor.append(combined);
  }
  draw(mode.value);
  return { row, reset };
}

function drawStyle(el: HTMLElement, source: HTMLElement, key: StyleKey, patch: ElementEdit) {
  const label = styleLabels[key];
  const active = patch.styles?.[key];
  const computed = el.ownerDocument.defaultView!.getComputedStyle(el);
  const display = computed.getPropertyValue(key).trim();
  const original = originalStyleValue(el, source, key, !!active) || display;
  const current = (active && safeStyle(key, active)) || original;
  const available = [...new Set(tokens.map(({ name }) => name))].map((name) => ({
    name, resolved: computed.getPropertyValue(name).trim(),
  })).filter((token) => compatibleToken(key, token.resolved));
  const id = selected;
  function commit(input: string) {
    const binding = readVariableBinding(input);
    const value: Value = binding ? { mode: 'variable', value: binding[1], fallback: binding[2] } : { mode: 'direct', value: input };
    const css = safeStyle(key, value);
    if (!css || (binding && !available.some(({ name }) => name === binding[1]))) {
      notify('此值超出属性范围');
      return false;
    }
    if (css !== current) editElement(id, label, (next) => {
      if (css === original) {
        if (next.styles) delete next.styles[key];
      } else (next.styles ??= {})[key] = value;
    });
    return true;
  }
  const isColor = key.includes('color');
  const presets = key === 'width' ? ['50%'] : key === 'font-size' ? ['clamp(14px, 2vw, 26px)'] : undefined;
  const sizing = key === 'width' || key === 'height' ? dimensionModes(key, el, current) : undefined;
  const control = cssValueControls({
    label, fieldLabel: label + (isColor ? '值' : '数值'), value: current, resolved: display, color: isColor,
    canBind: available.length > 0, choices: () => available, presets, sizing, commit,
    restore: active ? { value: original, action: () => editElement(id, label, (next) => {
      if (next.styles) delete next.styles[key];
    }) } : undefined,
  });
  const hint = display && readVariableBinding(current) ? `当前解析为 ${display}` : undefined;
  return propertyField(label, control.row, control.reset, hint);
}

function dimensionModes(key: 'width' | 'height', el: HTMLElement, current: string) {
  const modes: ValueControlsOptions['sizing'] = [
    { mode: 'auto', label: '自动', value: 'auto', selected: current === 'auto' },
  ];
  if (CSS.supports(key, 'fit-content')) {
    modes.push({ mode: 'fit', label: '按内容自适应', value: 'fit-content', selected: current === 'fit-content' });
  }
  const fill = fillDimension(key, el);
  if (fill) modes.push({ mode: 'fill', label: '填充容器', value: fill, selected: current === fill || current === '100%' });
  return modes;
}

function fillDimension(key: 'width' | 'height', el: HTMLElement) {
  const parent = el.parentElement;
  if (!parent) return;
  const window = el.ownerDocument.defaultView!;
  const container = window.getComputedStyle(parent);
  if (!['block', 'flow-root', 'flex', 'inline-flex', 'grid', 'inline-grid'].includes(container.display)) return;
  const flex = container.display.includes('flex');
  if (key === 'width' && flex && container.flexDirection.startsWith('row')) return;
  const shrinkWrapping = container.display.startsWith('inline-') || container.cssFloat !== 'none'
    || container.position === 'absolute' || container.position === 'fixed';
  if ((key === 'height' || shrinkWrapping) && !hasIndependentSize(key, parent, container)) return;
  if (key === 'height') {
    if (!container.display.includes('grid') && (!flex || container.flexDirection.startsWith('column'))) {
      const competingText = [...parent.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      const competingElement = [...parent.children].some((child) => {
        if (child === el) return false;
        const style = window.getComputedStyle(child);
        return style.display !== 'none' && style.position !== 'absolute' && style.position !== 'fixed';
      });
      if (competingText || competingElement) return;
    }
  }
  if (CSS.supports(key, 'stretch')) return 'stretch';
  const style = window.getComputedStyle(el);
  const margins = key === 'width' ? [style.marginLeft, style.marginRight] : [style.marginTop, style.marginBottom];
  return style.boxSizing === 'border-box' && margins.every((value) => parseFloat(value) === 0) ? '100%' : undefined;
}

function hasIndependentSize(key: 'width' | 'height', parent: HTMLElement, computed: CSSStyleDeclaration) {
  const source = originalStyleValue(parent, parent, key, false);
  const binding = readVariableBinding(source);
  const value = binding ? computed.getPropertyValue(binding[1]).trim() || binding[2] || '' : source;
  // A computed pixel size alone can come from the element's children.
  return /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|r?em|ch|[dls]?v[wh]|vmin|vmax)$/i.test(value) && parseFloat(value) > 0;
}
