import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { RUNTIME_OVERRIDE_APPLIER_SOURCE } from '../../src/edit-mode/source-patches';
import {
  buildManualEditBridge,
  buildManualEditBridgeStyle,
  buildManualEditKeyboardGuard,
  isMeaningfulManualEditElement,
  isManualEditHostNode,
  isSourceMappableManualEditElement,
  manualEditDomPathForElement,
  manualEditStableIdForElement,
} from '../../src/edit-mode/bridge';

describe('manual edit temporary interaction', () => {
  it('replays the latest tab HTML and text after a list rerender, without reverting to saved values', () => {
    const tab = 'runtime:body > span:nth-of-type(1)';
    const title = 'runtime:body > h1:nth-of-type(1)';
    const saved = { html: { [tab]: '<span><i></i>园区</span>' }, text: { [title]: '设备' } };
    const dom = new JSDOM(
      `<head><script type="application/json" id="od-manual-edit-runtime-overrides">${JSON.stringify(saved)}</script></head>
       <body><span>普通列表</span><h1>标题</h1>${buildManualEditBridge(true)}</body>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const { window } = dom;
    const send = (data: unknown) => window.dispatchEvent(new window.MessageEvent('message', { source: window.parent, data }));
    try {
      for (const label of ['园区东', '园区东门']) {
        send({ type: 'od-edit-preview-content', patch: { kind: 'set-outer-html', id: tab, html: '<span><i></i>' + label + '</span>' } });
        send({ type: 'od-edit-preview-text', id: title, value: label + '设备' });
        const read = () => [window.document.querySelector('span')?.textContent, window.document.querySelector('h1')?.textContent];
        expect(read()).toEqual([label, label + '设备']);
        window.document.querySelector('span')!.textContent = '普通列表';
        window.document.querySelector('h1')!.textContent = '标题';
        window.eval(RUNTIME_OVERRIDE_APPLIER_SOURCE);
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        expect(read()).toEqual([label, label + '设备']);
      }
    } finally {
      window.close();
    }
  });

  it('keeps the guide menu inside a native surface and removes it when the surface closes', () => {
    const dom = new JSDOM(
      `<dialog open><button>Save</button></dialog><main>Outside</main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously' },
    );
    try {
      const win = dom.window;
      const { document } = win;
      const surface = document.querySelector('dialog')!;
      const button = surface.querySelector('button')!;
      // jsdom lacks the top layer. Model only its boundary and show operation.
      const show = vi.fn();
      win.HTMLElement.prototype.showPopover = show;
      const closest = button.closest.bind(button);
      vi.spyOn(button, 'closest').mockImplementation(selector =>
        selector === ':modal, :popover-open' ? surface : closest(selector));
      const post = vi.spyOn(win.parent, 'postMessage');
      button.click();
      expect(show).toHaveBeenCalled();
      expect(surface.querySelector('[data-od-edit-guides-layer][popover="manual"] .od-edit-guide-label button')).toBeTruthy();
      surface.dispatchEvent(new win.MouseEvent('pointerover', { bubbles: true }));
      expect(post).toHaveBeenCalledWith({
        type: 'od-edit-hover', target: expect.objectContaining({
          text: 'Save', outerHtml: expect.not.stringContaining('data-od-edit-guides-layer'),
        }),
      }, '*');
      button.click();
      surface.dispatchEvent(Object.assign(new win.Event('beforetoggle'), { newState: 'closed' }));
      expect(document.querySelector('[data-od-edit-guides-layer]')).toBeNull();
      document.querySelector('main')!.click();
      expect(document.querySelector('body > [data-od-edit-guides-layer]:not([popover]) .od-edit-guide-box-selected')).toBeTruthy();
    } finally {
      dom.window.close();
    }
  });

  it('syncs the host modifier without changing selection and resets on blur or exit', () => {
    const dom = new JSDOM(`<a href="#details">Details</a>${buildManualEditBridge(false)}`, { runScripts: 'dangerously' });
    try {
      const win = dom.window;
      const send = (data: object) => win.dispatchEvent(new win.MessageEvent('message', { source: win.parent, data }));
      const link = win.document.querySelector('a')!;
      const root = win.document.documentElement;
      send({ type: 'od-edit-mode', enabled: true, altHint: 'Hold {key} to interact' });
      link.dispatchEvent(new win.MouseEvent('pointerover', { bubbles: true }));
      link.click();
      expect(link.hasAttribute('data-od-editing')).toBe(false);
      const hint = win.document.querySelector<HTMLElement>('[data-od-edit-alt-hint]')!;
      expect(hint.textContent).toMatch(/^Hold .* to interact$/);
      send({ type: 'od-edit-modifiers', altKey: true });
      expect(root.hasAttribute('data-od-edit-interacting')).toBe(true);
      expect(link.hasAttribute('data-od-edit-selected')).toBe(true);
      win.dispatchEvent(new win.Event('blur'));
      expect(root.hasAttribute('data-od-edit-interacting')).toBe(false);
      send({ type: 'od-edit-modifiers', altKey: true });
      send({ type: 'od-edit-mode', enabled: false });
      expect(root.hasAttribute('data-od-edit-interacting')).toBe(false);
      expect(hint.hidden).toBe(true);
    } finally {
      dom.window.close();
    }
  });

  it.each([['MacIntel', '⌥ Option'], ['Win32', 'Alt'], ['Linux x86_64', 'Alt']])(
    'selects by default and passes gestures through while holding the modifier on %s',
    (platform, key) => {
      const dom = new JSDOM(
        `<button data-od-id="open">Open</button><aside hidden></aside>${buildManualEditBridgeStyle()}${buildManualEditBridge(true)}`,
        { runScripts: 'dangerously', beforeParse(win) {
          Object.defineProperty(win.navigator, 'platform', { value: platform });
        } },
      );
      try {
        const { document, MouseEvent, KeyboardEvent } = dom.window;
        const button = document.querySelector('button')!;
        const menu = document.querySelector('aside')!;
        const events: string[] = [];
        const dispatch = (type: string, altKey = false) =>
          button.dispatchEvent(new MouseEvent(type, { altKey, bubbles: true, cancelable: true }));
        for (const type of ['pointerdown', 'pointerup', 'click']) {
          button.addEventListener(type, () => events.push(type));
        }
        button.onclick = () => { menu.hidden = false; };
        dispatch('pointerover');
        const hint = document.querySelector<HTMLElement>('[data-od-edit-alt-hint]')!;
        expect(hint.textContent).toContain(key);
        for (const type of ['pointerdown', 'pointerup', 'click']) dispatch(type);
        expect(events).toEqual([]);
        expect(button.hasAttribute('data-od-edit-selected')).toBe(true);
        dom.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
        expect(hint.hidden).toBe(true);
        expect(dispatch('dragstart', true)).toBe(true);
        for (const type of ['pointerdown', 'pointerup', 'click']) dispatch(type, true);
        expect(events).toEqual(['pointerdown', 'pointerup', 'click']);
        dom.window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
        expect(menu.hidden).toBe(false);
        expect(dispatch('click')).toBe(false);
        expect(events).toHaveLength(3);
      } finally {
        dom.window.close();
      }
    },
  );
});

describe('manual edit bridge target normalization', () => {
  it('includes the direct parent, siblings and descendants in the local hierarchy', () => {
    const dom = new JSDOM(
      `<main data-od-id="cards"><section data-od-id="back"><span data-od-id="item">Hidden behind</span></section><div data-od-id="front">Top</div></main><footer>Unrelated</footer>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    try {
      const { document } = dom.window;
      const post = vi.spyOn(dom.window.parent, 'postMessage');
      document.querySelector('div')!.click();
      const trigger = document.querySelector<HTMLButtonElement>('.od-edit-guide-label button')!;
      expect(trigger).toBeTruthy();
      const outsidePress = vi.fn();
      document.addEventListener('pointerdown', outsidePress);
      trigger.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      expect(outsidePress).not.toHaveBeenCalled();
      trigger.click();
      const tree = post.mock.calls.find(([message]) => message.type === 'od-edit-tree')?.[0];
      expect(tree.nodes.map(({ id, depth }: { id: string; depth: number }) => [id, depth]))
        .toEqual([['cards', 0], ['back', 1], ['item', 2], ['front', 1]]);
      dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-pick', id: 'item' } }));
      expect(document.querySelector('[data-od-edit-selected]')?.getAttribute('data-od-id')).toBe('item');
      expect(post).toHaveBeenCalledWith({ type: 'od-edit-select', target: expect.objectContaining({ id: 'item' }) }, '*');
      expect(document.querySelector('[data-od-editing]')).toBeNull();
    } finally {
      dom.window.close();
    }
  });

  it('keeps disclosure, form and custom wrappers selectable without flattening their children', () => {
    const dom = new JSDOM(
      `<main><faq-list><details open><summary>Question</summary><p>Answer</p></details>
       <details><summary>Next</summary><p>Other</p></details><form><fieldset><legend>Info</legend></fieldset></form>
       <script type="application/json">{}</script><svg><path /></svg><template><p>Template</p></template>
       </faq-list></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    try {
      const { document } = dom.window;
      const post = vi.spyOn(dom.window.parent, 'postMessage');
      const details = document.querySelector('details')!;
      details.click();
      expect(document.querySelector('[data-od-edit-selected]')).toBe(details);
      document.querySelector<HTMLButtonElement>('.od-edit-guide-label button')!.click();
      const tree = post.mock.calls.find(([message]) => message.type === 'od-edit-tree')?.[0];
      expect(tree.nodes.map(({ tag, depth }: { tag: string; depth: number }) => [tag, depth])).toEqual([
        ['faq-list', 0], ['details', 1], ['summary', 2], ['p', 2], ['details', 1], ['summary', 2], ['p', 2],
        ['form', 1], ['fieldset', 2], ['legend', 3], ['svg', 1],
      ]);
      dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-pick', id: tree.nodes[4].id } }));
      expect(document.querySelector('[data-od-edit-selected]')).toBe(document.querySelectorAll('details')[1]);
      expect(Array.from(document.querySelectorAll('details'), item => item.open)).toEqual([true, false]);
    } finally {
      dom.window.close();
    }
  });

  it('keeps preview scrollbar chrome out of edit targets and lets it handle clicks', () => {
    const dom = new JSDOM(
      `<main><p>Design content</p></main><div class="od-scrollbar-layer"><div class="od-scrollbar-track"><div class="od-scrollbar-thumb"></div></div></div>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');
    try {
      const track = dom.window.document.querySelector('.od-scrollbar-track')!;
      expect(isMeaningfulManualEditElement(track, { width: 8, height: 200 })).toBe(false);
      const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
      track.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(postMessage.mock.calls.some(([message]) => ['od-edit-select', 'od-edit-background'].includes(message.type))).toBe(false);
      expect(track.hasAttribute('data-od-runtime-id')).toBe(false);
    } finally {
      dom.window.close();
    }
  });

  it('selects each runtime-rendered line of text inside a recommendation card', () => {
    const dom = new JSDOM(
      `<div id="root" data-od-source-path="path-0"></div>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.document.getElementById('root')!.innerHTML = '<div class="card"><span class="label">建议动作</span><h3 class="action">建议调整目标拆解</h3><p class="signal"><strong>经营信号</strong> <span class="detail">进入客流未达到当前目标</span></p><p class="related">关联图表：客流目标达成分析</p></div>';
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');
    try {
      for (const selector of ['.label', '.action', '.detail', '.related']) {
        postMessage.mockClear();
        const el = dom.window.document.querySelector(selector)!;
        el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
        const selection = postMessage.mock.calls.find(([message]) => message.type === 'od-edit-select')?.[0];
        expect(selection?.target).toMatchObject({ className: selector.slice(1), kind: 'text' });
        dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-text-finish', commit: false } }));
      }
    } finally {
      dom.window.close();
    }
  });

  it('selects each runtime-rendered nested div instead of its source-authored root', () => {
    const dom = new JSDOM(
      `<div id="root" data-od-source-path="path-0"></div>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const root = dom.window.document.getElementById('root')!;
    root.innerHTML = '<div class="dashboard"><div class="card"><div class="chart"></div></div><div class="sidebar"></div></div>';
    vi.spyOn(dom.window.Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 100, height: 80,
      top: 0, right: 100, bottom: 80, left: 0,
      toJSON: () => ({}),
    });
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');
    for (const selector of ['.dashboard', '.card', '.chart', '.sidebar']) {
      postMessage.mockClear();
      const el = root.querySelector(selector)!;
      el.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
      el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(postMessage).toHaveBeenCalledWith({
        type: 'od-edit-select',
        target: expect.objectContaining({ className: selector.slice(1), kind: 'container' }),
      }, '*');
    }
    dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    const bulk = postMessage.mock.calls.find(([message]) => message.type === 'od-edit-targets')?.[0];
    expect(bulk.targets.map((target: { className: string }) => target.className)).toEqual([
      '', 'dashboard', 'card', 'chart', 'sidebar',
    ]);
    dom.window.close();
  });

  it('prefers explicit data-od-id over generated ids', () => {
    const dom = new JSDOM('<main><h1 data-od-id="hero">Title</h1></main>');
    const target = dom.window.document.querySelector('h1')!;

    expect(manualEditStableIdForElement(target)).toBe('hero');
    expect(target.getAttribute('data-od-runtime-id')).toBeNull();
  });

  it('generates stable DOM path ids for unannotated elements', () => {
    const dom = new JSDOM('<main><section><p>First</p><p>Second</p></section></main>');
    const target = dom.window.document.querySelectorAll('p')[1]!;

    expect(manualEditDomPathForElement(target)).toBe('path-0-0-1');
    expect(manualEditStableIdForElement(target)).toBe('path-0-0-1');
    expect(manualEditStableIdForElement(target)).toBe('path-0-0-1');
    expect(target.getAttribute('data-od-runtime-id')).toBe('path-0-0-1');
  });

  it('generates DOM path ids against source-shaped children, ignoring host shim nodes', () => {
    const dom = new JSDOM(
      '<script data-od-sandbox-shim></script><main><section><p>First</p><p>Second</p></section></main><script data-od-edit-bridge></script>',
    );
    const target = dom.window.document.querySelectorAll('p')[1]!;

    expect(isManualEditHostNode(dom.window.document.querySelector('[data-od-sandbox-shim]')!)).toBe(true);
    expect(manualEditDomPathForElement(target)).toBe('path-0-0-1');
  });

  it('discovers meaningful elements and ignores tiny or irrelevant elements', () => {
    const dom = new JSDOM('<main><h1 data-od-source-path="path-0-0">Title</h1><script>1</script></main>');
    const title = dom.window.document.querySelector('h1')!;
    const script = dom.window.document.querySelector('script')!;

    expect(isMeaningfulManualEditElement(title, { width: 80, height: 24 })).toBe(true);
    expect(isMeaningfulManualEditElement(title, { width: 3, height: 24 })).toBe(false);
    expect(isMeaningfulManualEditElement(script, { width: 80, height: 24 })).toBe(false);
  });

  it('keeps source-mappable display:none targets available for the layers panel', async () => {
    const posts: Array<{ type?: string; targets?: Array<{ id: string; isHidden?: boolean }> }> = [];
    const dom = new JSDOM(
      `<main>
        <h1 data-od-source-path="path-0-0">Visible title</h1>
        <section data-od-source-path="path-0-1" style="display:none">
          <p data-od-source-path="path-0-1-0">Hidden author notes</p>
        </section>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const visible = dom.window.document.querySelector('h1')!;
    const hiddenSection = dom.window.document.querySelector('section')!;
    const hiddenParagraph = dom.window.document.querySelector('p')!;
    visible.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 160, height: 32,
      top: 0, right: 160, bottom: 32, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    hiddenSection.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 0, height: 0,
      top: 0, right: 0, bottom: 0, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    hiddenParagraph.getBoundingClientRect = hiddenSection.getBoundingClientRect;
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; targets?: Array<{ id: string; isHidden?: boolean }> });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0));

    const targetsMessage = posts.find((message) => message.type === 'od-edit-targets');
    expect(targetsMessage?.targets?.map((target) => target.id)).toEqual([
      'path-0-0',
      'path-0-1',
      'path-0-1-0',
    ]);
    expect(targetsMessage?.targets?.find((target) => target.id === 'path-0-1')?.isHidden).toBe(true);
    expect(targetsMessage?.targets?.find((target) => target.id === 'path-0-1-0')?.isHidden).toBe(true);

    dom.window.close();
  });

  it('treats hidden containers as layout editable targets', async () => {
    const posts: Array<{ type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> }> = [];
    const dom = new JSDOM(
      `<main>
        <section data-od-source-path="path-0-0" style="display:none">
          <p data-od-source-path="path-0-0-0">Hidden layout copy</p>
        </section>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const section = dom.window.document.querySelector('section')!;
    const paragraph = dom.window.document.querySelector('p')!;
    section.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 0, height: 0,
      top: 0, right: 0, bottom: 0, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    paragraph.getBoundingClientRect = section.getBoundingClientRect;
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0));

    const targetsMessage = posts.find((message) => message.type === 'od-edit-targets');
    const hiddenSection = targetsMessage?.targets?.find((target) => target.id === 'path-0-0');
    const hiddenParagraph = targetsMessage?.targets?.find((target) => target.id === 'path-0-0-0');
    expect(hiddenSection?.isHidden).toBe(true);
    expect(hiddenSection?.isLayoutContainer).toBe(true);
    expect(hiddenParagraph?.isLayoutContainer).toBe(false);

    dom.window.close();
  });

  it('does not treat visibility-hidden block containers as layout editable targets', async () => {
    const posts: Array<{ type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> }> = [];
    const dom = new JSDOM(
      `<main>
        <section data-od-source-path="path-0-0" style="visibility:hidden">
          <p data-od-source-path="path-0-0-0">Hidden block copy</p>
        </section>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const section = dom.window.document.querySelector('section')!;
    const paragraph = dom.window.document.querySelector('p')!;
    section.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 160, height: 32,
      top: 0, right: 160, bottom: 32, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    paragraph.getBoundingClientRect = () => ({
      x: 8, y: 8, width: 140, height: 20,
      top: 8, right: 148, bottom: 28, left: 8,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0));

    const targetsMessage = posts.find((message) => message.type === 'od-edit-targets');
    const hiddenSection = targetsMessage?.targets?.find((target) => target.id === 'path-0-0');
    expect(hiddenSection?.isHidden).toBe(true);
    expect(hiddenSection?.isLayoutContainer).toBe(false);

    dom.window.close();
  });

  it('does not treat block containers hidden only by an ancestor as layout editable targets', async () => {
    const posts: Array<{ type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> }> = [];
    const dom = new JSDOM(
      `<main>
        <div data-od-source-path="path-0-0" style="display:none">
          <section data-od-source-path="path-0-0-0">Nested hidden section</section>
        </div>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const wrapper = dom.window.document.querySelector('div')!;
    const section = dom.window.document.querySelector('section')!;
    wrapper.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 0, height: 0,
      top: 0, right: 0, bottom: 0, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    section.getBoundingClientRect = wrapper.getBoundingClientRect;
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; targets?: Array<{ id: string; isHidden?: boolean; isLayoutContainer?: boolean }> });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0));

    const targetsMessage = posts.find((message) => message.type === 'od-edit-targets');
    const hiddenSection = targetsMessage?.targets?.find((target) => target.id === 'path-0-0-0');
    expect(hiddenSection?.isHidden).toBe(true);
    expect(hiddenSection?.isLayoutContainer).toBe(false);

    dom.window.close();
  });

  it('does not mark visibility:visible descendants as hidden', async () => {
    const posts: Array<{ type?: string; targets?: Array<{ id: string; isHidden?: boolean }> }> = [];
    const dom = new JSDOM(
      `<main>
        <section data-od-source-path="path-0-0" style="visibility:hidden">
          <p data-od-source-path="path-0-0-0" style="visibility:visible">Visible child copy</p>
        </section>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const section = dom.window.document.querySelector('section')!;
    const visibleChild = dom.window.document.querySelector('p')!;
    section.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 160, height: 32,
      top: 0, right: 160, bottom: 32, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    visibleChild.getBoundingClientRect = () => ({
      x: 8, y: 8, width: 140, height: 20,
      top: 8, right: 148, bottom: 28, left: 8,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; targets?: Array<{ id: string; isHidden?: boolean }> });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    await new Promise((resolve) => dom.window.setTimeout(resolve, 0));

    const targetsMessage = posts.find((message) => message.type === 'od-edit-targets');
    expect(targetsMessage?.targets?.find((target) => target.id === 'path-0-0')?.isHidden).toBe(true);
    expect(targetsMessage?.targets?.find((target) => target.id === 'path-0-0-0')?.isHidden).toBe(false);

    dom.window.close();
  });

  it('allows runtime text selection while distinguishing it from source-mapped text', () => {
    const dom = new JSDOM('<main><h1>Runtime title</h1><p data-od-source-path="path-0-1">Source text</p></main>');
    const runtimeTitle = dom.window.document.querySelector('h1')!;
    const sourceText = dom.window.document.querySelector('p')!;

    expect(isSourceMappableManualEditElement(runtimeTitle)).toBe(false);
    expect(isSourceMappableManualEditElement(sourceText)).toBe(true);
    expect(isMeaningfulManualEditElement(runtimeTitle, { width: 80, height: 24 })).toBe(true);
  });

  it('omits selected outerHTML from bulk target posts but includes it for selected targets', () => {
    const dom = new JSDOM('<main data-od-id="card">Card</main>' + buildManualEditBridge(true), { runScripts: 'dangerously' });
    try {
      const { document } = dom.window;
      const main = document.querySelector('main')!;
      vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(0, 0, 100, 40));
      const post = vi.spyOn(dom.window.parent, 'postMessage');
      document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
      main.click();
      expect(post.mock.calls.find(([data]) => data.type === 'od-edit-targets')?.[0].targets[0])
        .toMatchObject({ id: 'card', outerHtml: '' });
      expect(post.mock.calls.find(([data]) => data.type === 'od-edit-select')?.[0].target.outerHtml)
        .toContain('>Card</main>');
    } finally {
      dom.window.close();
    }
  });

  it('selects and announces ordinary HTML elements after srcdoc source-path annotation', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><section data-od-source-path="path-0-0"><h1 data-od-source-path="path-0-0-0">Plain title</h1><p data-od-source-path="path-0-0-1">Plain body</p></section></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 160, height: 36,
      top: 0, right: 160, bottom: 36, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(title.getAttribute('data-od-runtime-id')).toBe('path-0-0-0');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-hover',
      target: expect.objectContaining({ id: 'path-0-0-0', label: 'Plain title' }),
    }, '*');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-select',
      target: expect.objectContaining({ id: 'path-0-0-0', kind: 'text' }),
    }, '*');

    dom.window.close();
  });

  it('selects runtime-inserted text using a separate runtime address', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Source title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const runtimePill = dom.window.document.createElement('span');
    runtimePill.className = 'status-pill ready';
    runtimePill.textContent = 'Brand ready';
    dom.window.document.body.appendChild(runtimePill);
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    runtimePill.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    runtimePill.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(runtimePill.getAttribute('data-od-runtime-id')).toMatch(/^runtime:/);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-select',
      target: expect.objectContaining({ className: 'status-pill ready', kind: 'text' }),
    }, '*');

    dom.window.close();
  });

  it('selects runtime-inserted brand kit elements that carry stable data-od-id markers', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><div id="root"></div></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.createElement('h1');
    title.setAttribute('data-od-id', 'brand-name');
    title.setAttribute('data-od-edit', 'text');
    title.textContent = 'Runtime brand';
    title.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 180, height: 42,
      top: 0, right: 180, bottom: 42, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.document.getElementById('root')?.appendChild(title);
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-hover',
      target: expect.objectContaining({ id: 'brand-name', label: 'Runtime brand' }),
    }, '*');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-select',
      target: expect.objectContaining({ id: 'brand-name', kind: 'text' }),
    }, '*');

    dom.window.close();
  });

  it('adds stable ids to legacy runtime brand kit elements before selection', () => {
    const dom = new JSDOM(
      `<script id="od-brand-payload" type="application/json">{"brand":{"name":"Runtime brand"}}</script><main data-od-source-path="path-0"><div id="root"></div></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.createElement('h1');
    title.className = 'kit-title';
    title.textContent = 'Runtime brand';
    title.getBoundingClientRect = () => ({
      x: 0, y: 0, width: 180, height: 42,
      top: 0, right: 180, bottom: 42, left: 0,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.document.getElementById('root')?.appendChild(title);
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(title.getAttribute('data-od-id')).toBe('brand-name');
    expect(title.getAttribute('data-od-edit')).toBe('text');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-hover',
      target: expect.objectContaining({ id: 'brand-name', label: 'Runtime brand' }),
    }, '*');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-select',
      target: expect.objectContaining({ id: 'brand-name', kind: 'text' }),
    }, '*');

    dom.window.close();
  });

  it('draws hover reference guides through the hovered element edges without a selection', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));

    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer).not.toBeNull();
    const box = layer.querySelector('.od-edit-guide-box-hover') as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.style.left).toBe('10px');
    expect(box.style.top).toBe('20px');
    expect(box.style.width).toBe('160px');
    expect(box.style.height).toBe('36px');
    const verticals = Array.from(
      layer.querySelectorAll('.od-edit-guide-line-v.od-edit-guide-line-reference'),
    ) as HTMLElement[];
    expect(verticals.map((line) => line.style.left)).toEqual(['10px', '170px']);
    const horizontals = Array.from(
      layer.querySelectorAll('.od-edit-guide-line-h.od-edit-guide-line-reference'),
    ) as HTMLElement[];
    expect(horizontals.map((line) => line.style.top)).toEqual(['20px', '56px']);

    dom.window.close();
  });

  it('keeps selected chrome when guides are disabled and the pointer moves to another element', () => {
    const dom = new JSDOM(
      `<h1 data-od-id="title">Title</h1><p data-od-id="other">Other</p>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    for (const el of dom.window.document.querySelectorAll('h1, p')) {
      el.getBoundingClientRect = () => ({ x: 10, y: 30, width: 160, height: 36, top: 30, right: 170, bottom: 66, left: 10 } as DOMRect);
    }
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-selected-target', id: 'title' } }));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-guides-mode', enabled: false } }));
    dom.window.document.querySelector('p')!.dispatchEvent(new dom.window.Event('pointermove', { bubbles: true }));
    expect(dom.window.document.querySelector('.od-edit-guide-box-selected')).not.toBeNull();
    expect(dom.window.document.querySelector('.od-edit-guide-label')?.textContent).toBeTruthy();
    expect(dom.window.document.querySelector('.od-edit-guide-box-hover')).toBeNull();
    dom.window.close();
  });

  it('announces inline drafts while keeping selection and preserves the caret on an unchanged save echo', () => {
    const dom = new JSDOM(`<h1 data-od-id="title">Title</h1>${buildManualEditBridge(true)}`, { runScripts: 'dangerously', url: 'http://localhost' });
    const title = dom.window.document.querySelector('h1')!;
    title.getBoundingClientRect = () => ({ x: 0, y: 0, width: 160, height: 36, top: 0, right: 160, bottom: 36, left: 0 } as DOMRect);
    const post = vi.spyOn(dom.window.parent, 'postMessage');
    title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    title.textContent = 'New title';
    title.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true }));
    expect(post).toHaveBeenCalledWith({ type: 'od-edit-text-draft', id: 'title', value: 'New title' }, '*');
    expect(title.hasAttribute('data-od-edit-selected')).toBe(true);
    const textNode = title.firstChild;
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-preview-text', id: 'title', value: 'New title' } }));
    expect(title.firstChild).toBe(textNode);
    title.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(post).toHaveBeenCalledWith({ type: 'od-edit-text-draft', id: 'title', value: 'Title' }, '*');
    dom.window.close();
  });

  it('previews image fields and link labels without replacing their surrounding markup', () => {
    const dom = new JSDOM(`<a data-od-id="link"><span aria-hidden="true"></span><span>Old label</span></a><img data-od-id="image" src="old.png">${buildManualEditBridge(true)}`, { runScripts: 'dangerously', url: 'http://localhost' });
    const label = dom.window.document.querySelector('a span:last-child');
    for (const patch of [
      { kind: 'set-link', id: 'link', text: 'New label', href: '/new' },
      { kind: 'set-image', id: 'image', src: 'new.png', alt: 'New image' },
    ]) dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-preview-content', patch } }));
    expect(dom.window.document.querySelector('a span:last-child')).toBe(label);
    expect(label?.textContent).toBe('New label');
    expect(dom.window.document.querySelector('a')?.getAttribute('href')).toBe('/new');
    expect(dom.window.document.querySelector('img')?.getAttribute('src')).toBe('new.png');
    expect(dom.window.document.querySelector('img')?.getAttribute('alt')).toBe('New image');
    dom.window.close();
  });

  it('draws the same element hover guides again after edit mode exits and re-enters', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.children.length).toBeGreaterThan(0);

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: false },
    }));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    expect(layer.children.length).toBe(0);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    expect(layer.querySelector('.od-edit-guide-box-hover')).not.toBeNull();

    dom.window.close();
  });

  it('recovers hover guides from pointer movement inside an element after edit mode re-enters', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: false },
    }));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: true },
    }));
    expect(layer.children.length).toBe(0);

    // Electron can preserve the iframe's pointer hit target while the toolbar
    // toggles edit mode. In that case movement within the same element emits
    // pointermove but no fresh pointerover.
    title.dispatchEvent(new dom.window.Event('pointermove', { bubbles: true }));
    expect(layer.querySelector('.od-edit-guide-box-hover')).not.toBeNull();

    dom.window.close();
  });

  it.each(['menu', 'document'])('leaves navigation handled by a %s listener inside the prototype', (handler) => {
    const dom = new JSDOM(
      `<base href="http://localhost/api/projects/project-1/preview/scope-1/">
       <a href="business/move.html"><span>入住管理</span></a><iframe></iframe>${buildManualEditBridge(false)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    try {
      const { document } = dom.window;
      const post = vi.spyOn(dom.window.parent, 'postMessage').mockImplementation(() => {});
      const menu = document.querySelector('a')!;
      const content = document.querySelector('iframe')!;
      const listener = handler === 'menu' ? menu : document;
      listener.addEventListener('click', (event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        content.src = menu.href;
      });

      document.querySelector('span')!.click();

      expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'od:preview-open-file' }), '*');
      expect(content.src).toBe(menu.href);
    } finally {
      dom.window.close();
    }
  });

  it.each([false, true])('hands same-project HTML links to the host (editing %s)', (editing) => {
    const posts: Array<{ type?: string; fileName?: string }> = [];
    const dom = new JSDOM(
      `<base href="http://localhost/api/projects/project-1/raw/today.html"><main data-od-source-path="path-0"><a href="discover.html?variant=a">Discover</a></main>${buildManualEditBridge(editing)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; fileName?: string });
    }) as typeof dom.window.parent.postMessage;
    const link = dom.window.document.querySelector('a')!;
    const click = new dom.window.MouseEvent('click', {
      altKey: editing,
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(posts).toContainEqual({
      type: 'od:preview-open-file',
      fileName: 'discover.html',
      search: '?variant=a',
      hash: '',
    });

    dom.window.close();
  });

  it('hands capability-scoped preview links to the host without losing their project path', () => {
    const posts: Array<{ type?: string; fileName?: string }> = [];
    const dom = new JSDOM(
      `<base href="http://localhost/api/projects/project-1/preview/scope-1/pages/"><main data-od-source-path="path-0"><a href="profile.html?variant=a">Profile</a></main>${buildManualEditBridge(false)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; fileName?: string });
    }) as typeof dom.window.parent.postMessage;
    const link = dom.window.document.querySelector('a')!;
    const click = new dom.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(posts).toContainEqual({
      type: 'od:preview-open-file',
      fileName: 'pages/profile.html',
      search: '?variant=a',
      hash: '',
    });

    dom.window.close();
  });

  it('keeps a nested preview directory inside the project-relative link path', () => {
    const posts: Array<{ type?: string; fileName?: string }> = [];
    const dom = new JSDOM(
      `<base href="http://localhost/api/projects/project-1/preview/scope-1/preview/pages/index.html"><main data-od-source-path="path-0"><a href="profile.html">Profile</a></main>${buildManualEditBridge(false)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; fileName?: string });
    }) as typeof dom.window.parent.postMessage;
    const link = dom.window.document.querySelector('a')!;
    const click = new dom.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(posts).toContainEqual({
      type: 'od:preview-open-file',
      fileName: 'preview/pages/profile.html',
      search: '',
      hash: '',
    });

    dom.window.close();
  });

  it('only offers a grab cursor at the edge of a draggable selection', () => {
    const dom = new JSDOM(
      `<main data-od-id="list"><div data-od-id="card">Card</div></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    try {
      const doc = dom.window.document;
      const card = doc.querySelector('div')!;
      card.getBoundingClientRect = () => new dom.window.DOMRect(10, 20, 160, 40);
      dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-selected-target', id: 'card' } }));
      function hover(x: number, y: number) {
        card.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
        return doc.documentElement.hasAttribute('data-od-layout-grab');
      }
      expect(hover(10, 40)).toBe(true);
      expect(hover(80, 40)).toBe(false);
      expect(hover(80, 20)).toBe(true);
      doc.dispatchEvent(new dom.window.Event('pointerleave'));
      expect(doc.documentElement.hasAttribute('data-od-layout-grab')).toBe(false);
      card.style.position = 'absolute';
      expect(hover(10, 40)).toBe(false);
    } finally {
      dom.window.close();
    }
  });

  it('previews an insertion and commits the sibling order without mutating inline styles', () => {
    const posts: unknown[] = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-id="a">A</h1><h1 data-od-id="b">B</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const doc = dom.window.document;
    const [a, b] = doc.querySelectorAll('h1');
    b!.getBoundingClientRect = () => new dom.window.DOMRect(10, 70, 160, 40);
    doc.elementFromPoint = () => b!;
    dom.window.parent.postMessage = (message: unknown) => { posts.push(message); };
    const pointer = (type: string, y: number) =>
      a!.dispatchEvent(new dom.window.MouseEvent(type, { clientX: 60, clientY: y, button: 0, bubbles: true }));
    pointer('pointerdown', 40);
    pointer('pointermove', 105);
    expect(doc.querySelector('.od-edit-drop-line')).toBeTruthy();
    pointer('pointerup', 105);
    expect(a!.getAttribute('style')).toBeNull();
    expect(posts).toContainEqual({ type: 'od-edit-drag-commit', id: 'a', from: 'path-0', parent: 'path-0', before: null });
    expect(doc.querySelector('.od-edit-drop-line')).toBeNull();
    posts.length = 0;
    pointer('pointerdown', 40);
    pointer('pointermove', 105);
    pointer('pointercancel', 105);
    pointer('pointerup', 105);
    expect(posts).not.toContainEqual(expect.objectContaining({ type: 'od-edit-drag-commit' }));
    dom.window.close();
  });

  it('treats a sub-threshold press as a click, not a drag (no transform, no commit)', () => {
    const posts: Array<{ type?: string }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Tap me</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36, top: 20, right: 170, bottom: 56, left: 10, toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string });
    }) as typeof dom.window.parent.postMessage;

    const pointer = (type: string, x: number, y: number) =>
      title.dispatchEvent(new dom.window.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
    pointer('pointerdown', 100, 100);
    pointer('pointermove', 102, 101); // 2px — under the threshold
    pointer('pointerup', 102, 101);

    expect(title.style.transform).toBe('');
    expect(posts.some((message) => message.type === 'od-edit-drag-commit')).toBe(false);

    dom.window.close();
  });

  it('clears hover reference guides when the pointer leaves all targets', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.children.length).toBeGreaterThan(0);

    dom.window.document.body.dispatchEvent(new dom.window.Event('pointermove', { bubbles: true }));
    expect(layer.children.length).toBe(0);

    dom.window.close();
  });

  it('clears hover reference guides on the host hover-reset signal', () => {
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.children.length).toBeGreaterThan(0);

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-hover-reset' },
    }));
    expect(layer.children.length).toBe(0);

    dom.window.close();
  });

  it('restores the last hover reference guides for capture via od-edit-guides-restore', () => {
    const posts: Array<{ type?: string; id?: string | null; restored?: boolean }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; id?: string | null; restored?: boolean });
    }) as typeof dom.window.parent.postMessage;

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-hover-reset' } }));
    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.children.length).toBe(0);

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-guides-restore', id: 'cap-1', maxAgeMs: 60000 },
    }));

    expect(layer.querySelectorAll('.od-edit-guide-line-reference').length).toBe(4);
    expect(layer.querySelector('.od-edit-guide-box-hover')).not.toBeNull();
    const result = posts.find((message) => message.type === 'od-edit-guides-restore:result');
    // Restored from memory (hover already cleared) → not live: the host owes
    // a post-capture hover-reset.
    expect(result).toMatchObject({ id: 'cap-1', restored: true, live: false });

    // The host's post-capture hover-reset must clear the restored guides again.
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-hover-reset' } }));
    expect(layer.children.length).toBe(0);

    dom.window.close();
  });

  it('does not restore guides when the hover memory is older than maxAgeMs', async () => {
    const posts: Array<{ type?: string; restored?: boolean }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; restored?: boolean });
    }) as typeof dom.window.parent.postMessage;

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'od-edit-hover-reset' } }));
    await new Promise((resolve) => setTimeout(resolve, 25));

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-guides-restore', maxAgeMs: 5 },
    }));

    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.children.length).toBe(0);
    const result = posts.find((message) => message.type === 'od-edit-guides-restore:result');
    expect(result).toMatchObject({ restored: false });

    dom.window.close();
  });

  it('reports restored:false when no hover ever happened', () => {
    const posts: Array<{ type?: string; restored?: boolean }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; restored?: boolean });
    }) as typeof dom.window.parent.postMessage;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-guides-restore', maxAgeMs: 60000 },
    }));

    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]');
    expect(layer?.children.length ?? 0).toBe(0);
    const result = posts.find((message) => message.type === 'od-edit-guides-restore:result');
    expect(result).toMatchObject({ restored: false });

    dom.window.close();
  });

  it('re-renders guides on restore while a hover is still live', () => {
    const posts: Array<{ type?: string; restored?: boolean }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('h1') as HTMLElement;
    title.getBoundingClientRect = () => ({
      x: 10, y: 20, width: 160, height: 36,
      top: 20, right: 170, bottom: 56, left: 10,
      toJSON: () => ({}),
    } as DOMRect);
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; restored?: boolean });
    }) as typeof dom.window.parent.postMessage;

    title.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-guides-restore', maxAgeMs: 60000 },
    }));

    const layer = dom.window.document.querySelector('[data-od-edit-guides-layer]')!;
    expect(layer.querySelectorAll('.od-edit-guide-line-reference').length).toBe(4);
    const result = posts.find((message) => message.type === 'od-edit-guides-restore:result');
    // Hover is still active → live: the host must NOT clear the guides after
    // the capture or they'd vanish under the stationary cursor.
    expect(result).toMatchObject({ restored: true, live: true });

    dom.window.close();
  });

  it('posts the screenshot hotkey on a double Command tap but not on the both-Metas chord', () => {
    const posts: Array<{ type?: string }> = [];
    const dom = new JSDOM(
      `<main data-od-source-path="path-0"><h1 data-od-source-path="path-0-0">Plain title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string });
    }) as typeof dom.window.parent.postMessage;
    // Real key events target the focused element and pass documentElement on
    // the way — the detector deliberately sits there to escape the keyboard
    // guard's window/document wrapping, so dispatch from <body>, not window.
    const keydown = (key: string, code: string) =>
      dom.window.document.body.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key, code, bubbles: true }),
      );
    const keyup = (code: string) =>
      dom.window.document.body.dispatchEvent(
        new dom.window.KeyboardEvent('keyup', { key: 'Meta', code, bubbles: true }),
      );

    // Both-Metas chord (module capture gesture) must NOT fire the hotkey.
    keydown('Meta', 'MetaLeft');
    keydown('Meta', 'MetaRight');
    keyup('MetaLeft');
    keyup('MetaRight');
    expect(posts.some((message) => message.type === 'od-edit-screenshot-hotkey')).toBe(false);

    // A Meta chord like ⌘C cancels the pending tap.
    keydown('Meta', 'MetaLeft');
    keydown('c', 'KeyC');
    keyup('MetaLeft');
    keydown('Meta', 'MetaLeft');
    keyup('MetaLeft');
    expect(posts.some((message) => message.type === 'od-edit-screenshot-hotkey')).toBe(false);

    // Clear the pending tap left by the block above before the real gesture.
    keydown('Escape', 'Escape');

    // Two quick bare taps fire exactly once.
    keydown('Meta', 'MetaLeft');
    keyup('MetaLeft');
    keydown('Meta', 'MetaLeft');
    keyup('MetaLeft');
    expect(posts.filter((message) => message.type === 'od-edit-screenshot-hotkey').length).toBe(1);

    dom.window.close();
  });

  it('prefers the deepest source-mapped child over an annotated group on hover', async () => {
    const posts: Array<{ type?: string; target?: { id: string; label?: string } }> = [];
    const dom = new JSDOM(
      `<main>
        <section data-od-id="hero-group">
          <span data-od-source-path="path-0-0-0">Small label</span>
        </section>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const span = dom.window.document.querySelector('span')!;
    dom.window.parent.postMessage = ((message: unknown) => {
      posts.push(message as { type?: string; target?: { id: string; label?: string } });
    }) as typeof dom.window.parent.postMessage;

    span.dispatchEvent(new dom.window.Event('pointerover', { bubbles: true }));

    const hover = posts.find((message) => message.type === 'od-edit-hover');
    expect(hover?.target?.id).toBe('path-0-0-0');
    expect(hover?.target?.label).toBe('Small label');

    dom.window.close();
  });

  it('acks live preview style patches by id and version', () => {
    const bridge = buildManualEditBridge(true);

    expect(bridge).toContain("type: 'od-edit-preview-style-applied'");
    expect(bridge).toContain('version: Number(version) || 0, ok: true');
    expect(bridge).toContain("ok: false, error: 'Target not found'");
  });

  it('renders selection chrome through the guides layer instead of element outlines', () => {
    const style = buildManualEditBridgeStyle();

    // Hover/selection feedback moved off per-element outlines (which artifact
    // CSS resets could override) and onto a fixed, top-of-stack guides layer.
    expect(style).toContain('html[data-od-edit-mode] [data-od-edit-selected] {\n  outline: none !important;');
    expect(style).toContain('[data-od-edit-guides-layer] {');
    expect(style).toContain('z-index: 2147483646');
    expect(style).toContain('pointer-events: none');
    expect(style).toContain('[data-od-edit-guides-layer] .od-edit-guide-box-hover');
    expect(style).toContain('[data-od-edit-guides-layer] .od-edit-guide-box-selected');
    expect(style).toContain('[data-od-edit-guides-layer] .od-edit-guide-handle');
    expect(style).toContain('[data-od-edit-guides-layer] .od-edit-guide-measure');
  });

  it('moves the runtime selected marker between selected targets', () => {
    const dom = new JSDOM(
      `<main>
        <h1 data-od-id="title">Title</h1>
        <p data-od-id="body">Body</p>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('[data-od-id="title"]')!;
    const body = dom.window.document.querySelector('[data-od-id="body"]')!;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-selected-target', id: 'title' },
    }));
    expect(title.getAttribute('data-od-edit-selected')).toBe('true');
    expect(body.hasAttribute('data-od-edit-selected')).toBe(false);

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-selected-target', id: 'body' },
    }));
    expect(title.hasAttribute('data-od-edit-selected')).toBe(false);
    expect(body.getAttribute('data-od-edit-selected')).toBe('true');

    dom.window.close();
  });

  it('clears runtime selected markers for null selection and edit-mode exit', () => {
    const dom = new JSDOM(
      `<main>
        <h1 data-od-id="title">Title</h1>
        <p data-od-id="body" data-od-edit-selected="true">Body</p>
      </main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const body = dom.window.document.querySelector('[data-od-id="body"]')!;

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-selected-target', id: null },
    }));
    expect(body.hasAttribute('data-od-edit-selected')).toBe(false);

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-selected-target', id: 'body' },
    }));
    expect(body.getAttribute('data-od-edit-selected')).toBe('true');

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-mode', enabled: false },
    }));
    expect(body.hasAttribute('data-od-edit-selected')).toBe(false);

    dom.window.close();
  });

  it('keeps runtime selection marker out of source-shaped target data', () => {
    const dom = new JSDOM('<main data-od-id="card" data-od-edit-state="hover" data-od-edit-selected="true">Card</main>'
      + buildManualEditBridge(true), { runScripts: 'dangerously' });
    try {
      const post = vi.spyOn(dom.window.parent, 'postMessage');
      dom.window.document.querySelector('main')!.click();
      const target = post.mock.calls.find(([data]) => data.type === 'od-edit-select')?.[0].target;
      expect(target.attributes).toEqual({ 'data-od-id': 'card' });
      expect(target.outerHtml).toBe('<main data-od-id="card">Card</main>');
    } finally {
      dom.window.close();
    }
  });

  it('marks flex/grid targets as layout containers', () => {
    const bridge = buildManualEditBridge(true);

    expect(bridge).toContain('isLayoutContainer: isLayoutContainer(el)');
    expect(bridge).toContain("display.indexOf('flex') >= 0 || display.indexOf('grid') >= 0");
  });

  it('turns text targets into inline editors and commits changed text on explicit finish', () => {
    const dom = new JSDOM(
      `<main><h1 data-od-id="title">Original title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('[data-od-id="title"]') as HTMLElement;
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 8,
      clientY: 8,
    }));
    expect(title.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(title.getAttribute('data-od-editing')).toBe('true');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-select',
      target: expect.objectContaining({
        id: 'title',
        kind: 'text',
      }),
    }, '*');

    title.textContent = 'Edited title';

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-text-finish', commit: true },
    }));

    expect(title.hasAttribute('contenteditable')).toBe(false);
    expect(title.hasAttribute('data-od-editing')).toBe(false);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-text-commit',
      id: 'title',
      value: 'Edited title',
    }, '*');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-text-session',
      id: 'title',
      active: false,
      committed: true,
      changed: true,
    }, '*');

    dom.window.close();
  });

  // #3646 focus-loss half: once editing, blurring the iframe (e.g. moving the
  // pointer to the host's floating inspector) must NOT end the session or
  // commit. Only an explicit finish (Enter/Escape/od-edit-text-finish) commits.
  it('keeps the inline edit active on blur and commits only on explicit finish', () => {
    const dom = new JSDOM(
      `<main><h1 data-od-id="title">Original title</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('[data-od-id="title"]') as HTMLElement;
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 8,
      clientY: 8,
    }));
    title.textContent = 'Edited title';
    title.dispatchEvent(new dom.window.FocusEvent('blur', { bubbles: false }));

    // Blur is no longer a commit trigger — the session stays live.
    expect(title.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(title.getAttribute('data-od-editing')).toBe('true');
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'od-edit-text-commit',
    }), '*');

    // The host drives the commit explicitly.
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'od-edit-text-finish', commit: true },
    }));

    expect(title.hasAttribute('contenteditable')).toBe(false);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-text-commit',
      id: 'title',
      value: 'Edited title',
    }, '*');

    dom.window.close();
  });

  // #3646 / review fix: clicking empty background while editing must commit and
  // end the session (and tell the host), so host and iframe never desync.
  it('commits an in-flight inline edit when clicking empty background', () => {
    const dom = new JSDOM(
      `<main><h1 data-od-id="title">Original</h1></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const title = dom.window.document.querySelector('[data-od-id="title"]') as HTMLElement;
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    title.textContent = 'Edited';
    dom.window.document.body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(postMessage).toHaveBeenCalledWith({
      type: 'od-edit-text-commit',
      id: 'title',
      value: 'Edited',
    }, '*');
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'od-edit-text-session',
      id: 'title',
      active: false,
    }), '*');
    expect(postMessage).toHaveBeenCalledWith({ type: 'od-edit-background' }, '*');
    expect(title.hasAttribute('contenteditable')).toBe(false);

    dom.window.close();
  });

  it('cancels inline text edits with Escape without posting a commit', () => {
    const dom = new JSDOM(
      `<main><p data-od-id="body">Original body</p></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const body = dom.window.document.querySelector('[data-od-id="body"]') as HTMLElement;
    const postMessage = vi.spyOn(dom.window.parent, 'postMessage');

    body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    body.textContent = 'Draft body';
    body.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    }));

    expect(body.textContent).toBe('Original body');
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'od-edit-text-commit',
    }), '*');

    dom.window.close();
  });

  it('removes a window keydown listener registered with the original callback, so the wrapper is not left firing', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();

    dom.window.addEventListener('keydown', listener);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1);

    dom.window.removeEventListener('keydown', listener);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1);

    dom.window.close();
  });

  it('removes a document keydown listener registered with the original callback, so the wrapper is not left firing', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();

    dom.window.document.addEventListener('keydown', listener);
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1);

    dom.window.document.removeEventListener('keydown', listener);
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1);

    dom.window.close();
  });

  it('treats duplicate addEventListener with the same callback and capture as a no-op, matching native behavior', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();

    dom.window.addEventListener('keydown', listener, true);
    dom.window.addEventListener('keydown', listener, true); // duplicate — should be no-op
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1); // fires once, not twice

    dom.window.removeEventListener('keydown', listener, true); // single remove clears it
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1); // no longer fires

    dom.window.close();
  });

  it('matches the capture flag when removing a wrapped keydown listener', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const bubbleListener = vi.fn();
    const captureListener = vi.fn();

    dom.window.addEventListener('keydown', bubbleListener, false);
    dom.window.addEventListener('keydown', captureListener, true);

    dom.window.removeEventListener('keydown', bubbleListener, false);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(bubbleListener).not.toHaveBeenCalled();
    expect(captureListener).toHaveBeenCalledTimes(1);

    dom.window.close();
  });

  it('cleans up wrapped entry after a once:true listener fires, allowing re-registration', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();

    dom.window.addEventListener('keydown', listener, { once: true, capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1); // once fires once

    // After once fires, the browser removed the handler; re-adding the same callback should work
    dom.window.addEventListener('keydown', listener, { once: true, capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'b' }));
    expect(listener).toHaveBeenCalledTimes(2); // re-registered and fired again

    dom.window.close();
  });

  it('cleans up wrapped entry when an AbortSignal aborts, allowing re-registration', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();
    const controller = new dom.window.AbortController();

    dom.window.addEventListener('keydown', listener, { signal: controller.signal, capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).toHaveBeenCalledTimes(1);

    controller.abort(); // browser removes the handler; our bookkeeping must also drop the entry

    // Re-adding the same callback/capture should now succeed (not be treated as a duplicate)
    const controller2 = new dom.window.AbortController();
    dom.window.addEventListener('keydown', listener, { signal: controller2.signal, capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'b' }));
    expect(listener).toHaveBeenCalledTimes(2);

    dom.window.close();
  });

  it('allows re-adding a once listener after it was suppressed by the edit guard', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();

    // Set editingEl so shouldBlock() returns true for events inside it
    const editable = dom.window.document.createElement('div');
    editable.setAttribute('data-od-editing', 'true');
    dom.window.document.body.appendChild(editable);
    (dom.window as any).__odEditGuard.editingEl = editable;

    // Register a once listener on window (capture phase) — dispatch from inside editable so guard suppresses it
    dom.window.addEventListener('keydown', listener, { once: true, capture: true });
    editable.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(listener).not.toHaveBeenCalled(); // suppressed by guard

    // The once handler was consumed (both by browser and our bookkeeping)
    // Re-adding the same callback should work
    (dom.window as any).__odEditGuard.editingEl = null; // clear guard so next event fires
    dom.window.addEventListener('keydown', listener, { once: true, capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'b' }));
    expect(listener).toHaveBeenCalledTimes(1); // re-registered and fired

    dom.window.close();
  });

  it('does not leave a stale entry when addEventListener is called with an already-aborted signal', () => {
    const guardHtml = buildManualEditKeyboardGuard();
    const dom = new JSDOM(
      `<!DOCTYPE html><html><body>${guardHtml}</body></html>`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const listener = vi.fn();
    const controller = new dom.window.AbortController();
    controller.abort(); // already aborted before registration

    // Registering with an already-aborted signal should not leave a stale entry
    dom.window.addEventListener('keydown', listener, { signal: controller.signal, capture: true });

    // The listener should not fire (browser ignores registration with aborted signal)
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
    expect(listener).not.toHaveBeenCalled();

    // Re-registering the same callback/capture should succeed (not be blocked by a stale dedup entry)
    dom.window.addEventListener('keydown', listener, { capture: true });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'b' }));
    expect(listener).toHaveBeenCalledTimes(1);

    dom.window.close();
  });

  it('blocks clicks on unmapped elements while edit mode is enabled', () => {
    const dom = new JSDOM(
      `<main><button id="cta">Launch</button></main>${buildManualEditBridge(true)}`,
      { runScripts: 'dangerously', url: 'http://localhost' },
    );
    const button = dom.window.document.getElementById('cta') as HTMLButtonElement;
    const clicked = vi.fn();
    button.addEventListener('click', clicked);

    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    const result = button.dispatchEvent(event);

    expect(result).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(clicked).not.toHaveBeenCalled();

    dom.window.close();
  });
});
