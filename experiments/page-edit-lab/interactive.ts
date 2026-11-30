// This function is serialized into the isolated frame. It must be self-contained.
function artifactBridge() {
  const marker = 'data-od-lab-node';
  let channel = '';
  let keysAbort: AbortController | undefined;
  let patches: { id: string; text?: Record<number, string>; styles?: Record<string, string>; hidden?: boolean }[] = [];
  let variables: Record<string, string> = {};
  let variableStyles: { index: number; text: string }[] = [];
  let inlineVariables: { selector: string; name: string; value: string; priority: string }[] = [];
  let orders: { original: string[]; current: string[] }[] = [];
  let rollback: (() => void)[] = [];
  function send(data: object) { parent.postMessage({ channel, ...data }, '*'); }
  function restore() {
    for (const undo of rollback.reverse()) undo();
    rollback = [];
  }
  function style(el: HTMLElement, key: string, value: string, priority = '') {
    const original = el.style.getPropertyValue(key);
    const prior = el.style.getPropertyPriority(key);
    el.style.setProperty(key, value, priority);
    const applied = el.style.getPropertyValue(key);
    rollback.push(() => {
      if (el.style.getPropertyValue(key) !== applied) return;
      if (original) el.style.setProperty(key, original, prior);
      else el.style.removeProperty(key);
    });
  }
  function apply() {
    for (const [name, value] of Object.entries(variables)) style(document.documentElement, name, value, 'important');
    const sheets = document.querySelectorAll('style');
    for (const update of variableStyles) {
      const element = sheets[update.index];
      if (!element) continue;
      const prior = element.textContent;
      element.textContent = update.text;
      rollback.push(() => { if (element.textContent === update.text) element.textContent = prior; });
    }
    for (const update of inlineVariables) {
      try {
        const el = document.querySelector<HTMLElement>(update.selector);
        if (el) style(el, update.name, update.value, update.priority);
      } catch { /* The captured scope is unavailable in this state. */ }
    }
    for (const patch of patches) {
      const matches = document.querySelectorAll<HTMLElement>(`[${marker}="${patch.id}"]`);
      if (matches.length !== 1) continue;
      const el = matches[0];
      for (const [name, value] of Object.entries(patch.styles ?? {})) style(el, name, value);
      if (patch.hidden) style(el, 'display', 'none', 'important');
      if (patch.text) {
        // The focused Vue adapter exposes text only on literal leaf nodes.
        const text = [...el.childNodes].find((node) => node.nodeType === 3 && node.textContent?.trim());
        if (text && Object.keys(patch.text).length === 1) {
          const original = text.textContent;
          const value = Object.values(patch.text)[0];
          text.textContent = value;
          rollback.push(() => { if (text.textContent === value) text.textContent = original; });
        }
      }
    }
    applyOrders();
  }
  function applyOrders() {
    for (const order of orders) {
      const ordered = order.current.map((id) => {
        const matches = document.querySelectorAll(`[${marker}="${id}"]`);
        return matches.length === 1 ? matches[0] : undefined;
      });
      const parentElement = ordered[0]?.parentElement;
      if (!parentElement || ordered.some((el) => el?.parentElement !== parentElement)) continue;
      const nodes = ordered as Element[];
      const before = [...parentElement.children].filter((el) => nodes.includes(el));
      if (before.every((el, index) => el === nodes[index])) continue;
      function rearrange(from: Element[], to: Element[]) {
        if (!from.every((el) => el.parentElement === parentElement)) return;
        const slots = from.map((el) => {
          const slot = document.createComment('');
          el.replaceWith(slot);
          return slot;
        });
        slots.forEach((slot, index) => slot.replaceWith(to[index]));
      }
      rearrange(before, nodes);
      rollback.push(() => rearrange(nodes, before));
    }
  }
  function snapshot() {
    restore();
    const html = document.documentElement.cloneNode(true) as HTMLElement;
    const sourceControls = [...document.querySelectorAll('input,textarea,select')];
    html.querySelectorAll('input,textarea,select').forEach((copy, index) => {
      const original = sourceControls[index];
      if (original instanceof HTMLInputElement && copy instanceof HTMLInputElement) {
        if (['checkbox', 'radio'].includes(original.type)) copy.toggleAttribute('checked', original.checked);
        else if (!['password', 'file', 'hidden'].includes(original.type)) copy.setAttribute('value', original.value);
      } else if (original instanceof HTMLTextAreaElement) copy.textContent = original.value;
      else if (original instanceof HTMLSelectElement && copy instanceof HTMLSelectElement) {
        Array.from(copy.options).forEach((option, position) => option.toggleAttribute('selected', !!original.options[position]?.selected));
      }
    });
    html.querySelectorAll('script,object,embed,iframe,base,meta[http-equiv],link').forEach((el) => el.remove());
    // A closed dialog may have generated markup, but without a source target
    // the editor treats that markup as view-only.
    send({ type: 'snapshot', html: '<!doctype html>' + html.outerHTML, x: scrollX, y: scrollY });
    apply();
  }
  addEventListener('message', (event) => {
    if (event.source !== parent || typeof event.data?.channel !== 'string') return;
    const data = event.data;
    if (!channel && data.type === 'init') channel = data.channel;
    if (data.channel !== channel) return;
    if (data.type === 'init') {
      keysAbort?.abort();
      keysAbort = new AbortController();
      const options = { capture: true, signal: keysAbort.signal };
      addEventListener('keyup', (event) => {
        if (event.key === 'Control') send({ type: 'release' });
      }, options);
      addEventListener('keydown', (event) => {
        if (event.ctrlKey && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          event.stopImmediatePropagation();
          send({ type: 'history', redo: event.shiftKey });
        }
      }, options);
      addEventListener('pointerdown', (event) => {
        if (!event.ctrlKey) send({ type: 'release' });
      }, options);
      addEventListener('click', (event) => {
        const link = (event.target as Element | null)?.closest('a[href]');
        const href = link?.getAttribute('href');
        if (!href || href.startsWith('#')) return;
        event.preventDefault();
        send({ type: 'navigate', href });
      }, options);
      snapshot();
    }
    if (data.type === 'snapshot') snapshot();
    if (data.type === 'scroll') scrollTo(Number(data.x) || 0, Number(data.y) || 0);
    if (data.type === 'patch') {
      restore();
      patches = data.patches ?? [];
      variables = data.variables ?? {};
      variableStyles = data.variableStyles ?? [];
      inlineVariables = data.inlineVariables ?? [];
      orders = data.orders ?? [];
      apply();
    }
  });
  new MutationObserver(() => { if (orders.length) applyOrders(); }).observe(document, { childList: true, subtree: true });
}

function cleanRuntimeSnapshot(html: string, allowed: (id: string) => boolean) {
  const doc = documentFor(html);
  const seen = new Map<string, number>();
  for (const el of doc.querySelectorAll(`[${marker}]`)) {
    const id = el.getAttribute(marker)!;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  for (const el of doc.querySelectorAll(`[${marker}]`)) {
    const id = el.getAttribute(marker)!;
    if (!allowed(id) || seen.get(id) !== 1) el.removeAttribute(marker);
  }
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = artifactCsp;
  doc.head.prepend(policy);
  return doc;
}

function restoreCapturedBaseline(html: string, sample: Sample, liveState: EditState) {
  const doc = cleanRuntimeSnapshot(html, (id) => /^n\d+$/.test(id));
  const originalDoc = documentFor(sample.html);
  const original = indexed(originalDoc);
  const current = indexed(doc, true);
  function restoreStyle(target: HTMLElement, source: HTMLElement, key: string) {
    const value = source.style.getPropertyValue(key);
    if (value) target.style.setProperty(key, value, source.style.getPropertyPriority(key));
    else target.style.removeProperty(key);
  }
  for (const [id, patch] of Object.entries(liveState.elements)) {
    const el = current.get(id);
    const source = original.get(id);
    if (!el || !source) continue;
    for (const key of Object.keys(patch.styles ?? {})) restoreStyle(el, source, key);
    if (patch.hidden) restoreStyle(el, source, 'display');
    if (patch.texts) {
      const values = new Map(textSlots(source).map(({ index, value }) => [index, value]));
      for (const { node, index, value } of textSlots(renderedTextSlot(el))) {
        if (patch.texts[index] === value.trim() && values.has(index)) node.textContent = values.get(index)!;
      }
    }
    if (sample.mode === 'hui' && el.matches('.el-button')) {
      if (patch.variant) {
        el.classList.remove(...huiVariants.map((variant) => `el-button--${variant}`));
        const type = source.getAttribute('type');
        if (type) el.classList.add(`el-button--${type}`);
      }
      if (patch.size) {
        el.classList.remove(...huiSizes.map((size) => `el-button--${size}`));
        const size = source.getAttribute('size');
        if (size) el.classList.add(`el-button--${size}`);
      }
    }
  }
  reorderNodes(doc, current, Object.values(liveState.orders).map(({ original, current }) => ({ original: current, current: original })));
  for (const name of Object.keys(liveState.variables)) restoreStyle(doc.documentElement, originalDoc.documentElement, name);
  const baseline = Object.fromEntries(Object.entries(liveState.tokenEdits ?? {}).map(([id, edit]) => [id, { ...edit, value: edit.original }]));
  applyVariableEdits(doc, baseline, current);
  return serialize(doc);
}

function runtimeEdits(state: EditState) {
  return Object.entries(state.elements).filter(([id]) => /^v[\w-]+$/.test(id)).map(([id, patch]) => ({
    id, text: patch.texts, hidden: patch.hidden,
    styles: Object.fromEntries(styleKeys.flatMap((key) => {
      const setting = patch.styles?.[key];
      const value = setting && safeStyle(key, setting);
      return value ? [[key, value]] : [];
    })),
  }));
}
