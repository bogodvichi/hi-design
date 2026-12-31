// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { PreviewCommentPosition } from '@open-design/contracts';
import { JSDOM } from 'jsdom';
import { buildApplicationBridgeSrcdoc } from '../../src/runtime/srcdoc';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

it('targets the application document without executing authored scripts or patching the carrier DOM', () => {
  const frame = document.createElement('iframe');
  frame.setAttribute('data-od-application', '');
  document.body.append(frame);
  const app = frame.contentWindow!;
  const appDocument = frame.contentDocument!;
  appDocument.body.innerHTML = '<div id="root"><button>Runtime node</button></div><h1>Heading</h1>';
  const carrierFocus = HTMLElement.prototype.focus;
  const source = '<!doctype html><html><body><div id="root"></div><h1>Heading</h1><script>window.authoredExecuted=true;</script></body></html>';
  const bridge = buildApplicationBridgeSrcdoc(source, { previewScrollbars: true, transportActivationGeneration: 'generation' });
  const parsed = new DOMParser().parseFromString(bridge, 'text/html');
  expect(parsed.querySelectorAll('script')).toHaveLength(1);
  new Function('parent', parsed.querySelector('script')!.textContent!)(window);
  expect(appDocument.querySelector('h1')?.getAttribute('data-od-source-path')).toBe('path-1');
  expect(appDocument.querySelector('#root')?.hasAttribute('data-od-source-path')).toBe(false);
  expect(appDocument.querySelector('button')?.hasAttribute('data-od-source-path')).toBe(false);
  expect((app as unknown as { authoredExecuted?: boolean }).authoredExecuted).toBeUndefined();
  expect(HTMLElement.prototype.focus).toBe(carrierFocus);
  app.dispatchEvent(new MessageEvent('message', { data: { type: 'od-edit-mode', enabled: true }, source: window }));
  expect(appDocument.documentElement.hasAttribute('data-od-edit-mode')).toBe(true);
  expect(document.documentElement.hasAttribute('data-od-edit-mode')).toBe(false);
  app.dispatchEvent(new MessageEvent('message', { data: { type: 'od-edit-mode', enabled: false }, source: window }));
  expect(appDocument.documentElement.hasAttribute('data-od-edit-mode')).toBe(false);
});

it('restores a comment to a dynamically mounted application view after starting on another view', async () => {
  const frame = document.createElement('iframe');
  frame.setAttribute('data-od-application', '');
  document.body.append(frame);
  const app = frame.contentWindow!;
  const appDocument = frame.contentDocument!;
  appDocument.body.innerHTML = '<div id="app"></div>';
  const root = appDocument.querySelector('#app')!;
  const postMessage = vi.spyOn(app.parent, 'postMessage').mockImplementation(() => {});
  const bridge = buildApplicationBridgeSrcdoc('<div id="app"></div>', {});
  const parsed = new DOMParser().parseFromString(bridge, 'text/html');
  new Function('parent', parsed.querySelector('script')!.textContent!)(window);

  const render = async (pageId: string) => {
    if (!['detail-a', 'detail-b'].includes(pageId)) return false;
    await Promise.resolve();
    const view = appDocument.createElement('main');
    view.setAttribute('data-od-page-id', pageId);
    view.setAttribute('data-od-page-active', '');
    const title = appDocument.createElement('h1');
    title.setAttribute('data-od-id', 'title');
    title.textContent = pageId;
    const rect = new DOMRect(20, 20, 120, 30);
    title.getBoundingClientRect = () => rect;
    title.getClientRects = () => Object.assign([rect], { item: () => rect });
    view.append(title);
    root.replaceChildren(view);
    appDocument.dispatchEvent(new Event('od:preview-page-change'));
    return true;
  };
  Object.defineProperty(app, 'odShowPage', { value: render });
  const fromHost = (data: object) => app.dispatchEvent(new MessageEvent('message', { data, source: app.parent }));
  const messages = (type: string) => postMessage.mock.calls.map(([data]) => data).filter(data => data.type === type);
  const comment = { id: 'comment-a', elementId: 'title', selector: '[data-od-id="title"]', pageId: 'detail-a' };
  fromHost({ type: 'od:comment-mode', enabled: true });
  fromHost({ type: 'od:comment-watch-anchors', comments: [comment] });
  await render('detail-b');
  expect(messages('od:comment-targets').at(-1)).toMatchObject({
    pageId: 'detail-b', hiddenCommentIds: ['comment-a'],
  });

  fromHost({ type: 'od:comment-focus', requestId: 'restore', ...comment });
  await vi.waitFor(() => expect(messages('od:comment-focus-result').at(-1)).toMatchObject({
    requestId: 'restore', text: 'detail-a', position: { pageId: 'detail-a' },
  }));
  await render('detail-b');
  expect(messages('od:comment-targets').at(-1)).toMatchObject({
    pageId: 'detail-b', hiddenCommentIds: ['comment-a'],
  });
});

it.each([0, 415])('captures an application comment and restores it across a new preview lease and Tab (extra ms per frame: %i)', async frameDelay => {
  const source = '<!doctype html><html><body><div id="app"></div></body></html>';
  const messages: Array<{ type: string; [key: string]: unknown }> = [];
  const apps: JSDOM[] = [];
  const requestId = 'saved-application-comment';
  let onFocusResult: (message: unknown) => void;
  const focusResult = new Promise<unknown>(resolve => { onFocusResult = resolve; });

  function mount(savedSource: string, lease: string, cameraActive: boolean) {
    const dom = new JSDOM(source, {
      url: `http://preview.localhost/_od/${lease}/index.html?odApplicationGeneration=${lease}`,
      pretendToBeVisual: true,
    });
    apps.push(dom);
    const app = dom.window;
    const doc = app.document;
    vi.spyOn(app, 'postMessage').mockImplementation(data => {
      if (data.type === 'od:comment-focus-result' && data.requestId === requestId) onFocusResult(data);
      else if (data.type === 'od:comment-target') messages.push(data);
    });
    doc.querySelector('body')!.innerHTML = `
      <div role="tablist">
        <button id="pile" role="tab" aria-selected="${!cameraActive}" aria-controls="piles">Piles</button>
        <button id="camera" role="tab" aria-selected="${cameraActive}" aria-controls="cameras">Cameras</button>
      </div>
      <section id="piles" role="tabpanel" aria-labelledby="pile" ${cameraActive ? 'hidden' : ''}>Pile list</section>
      <section id="cameras" role="tabpanel" aria-labelledby="camera" ${cameraActive ? '' : 'hidden'}>
        <p id="device">CAM-RD-02</p>
      </section>`;
    const target = doc.querySelector<HTMLElement>('#device')!;
    const rect = new DOMRect(20, 20, 120, 30);
    for (const el of doc.body.querySelectorAll<HTMLElement>('*')) {
      el.getBoundingClientRect = () => rect;
      el.getClientRects = () => Object.assign([rect], { item: () => rect });
    }
    doc.querySelector('#camera')!.addEventListener('click', () => {
      doc.querySelector('#pile')!.setAttribute('aria-selected', 'false');
      doc.querySelector('#camera')!.setAttribute('aria-selected', 'true');
      doc.querySelector('#piles')!.setAttribute('hidden', '');
      doc.querySelector('#cameras')!.removeAttribute('hidden');
    });
    const bridge = buildApplicationBridgeSrcdoc(savedSource, { commentArtifactSource: savedSource });
    const parsed = new DOMParser().parseFromString(bridge, 'text/html');
    new Function('parent', parsed.querySelector('script')!.textContent!)({
      document: { querySelector: () => ({ contentWindow: app }) },
    });
    const fromHost = (data: object) => app.dispatchEvent(new app.MessageEvent('message', {
      data, source: app as unknown as Window,
    }));
    fromHost({ type: 'od:comment-mode', enabled: true });
    return { target, doc, fromHost };
  }

  try {
    if (frameDelay) vi.useFakeTimers({ toFake: ['Date'] });
    const first = mount(source, 'first-scope', true);
    first.target.dispatchEvent(new first.doc.defaultView!.MouseEvent('click', {
      bubbles: true, altKey: true, clientX: 30, clientY: 30,
    }));
    const draft = messages.find(message => message.type === 'od:comment-target')!;
    const position = draft.position as PreviewCommentPosition;
    expect(position).toMatchObject({
      anchorId: expect.stringMatching(/^auto_/),
      artifactAnchor: { display: { steps: [expect.objectContaining({ kind: 'view' })] } },
    });
    expect(first.target.getAttribute('data-comment-anchor')).toBe(position.anchorId);

    const second = mount(source, 'second-scope', false);
    if (frameDelay) {
      // Preserve JSDOM's frame ordering, but make two frame intervals span 830 ms.
      const app = second.doc.defaultView!;
      const advanceFrame = () => {
        vi.advanceTimersByTime(frameDelay);
        app.requestAnimationFrame(advanceFrame);
      };
      app.requestAnimationFrame(advanceFrame);
    }
    second.fromHost({ ...draft, type: 'od:comment-focus', requestId });
    expect(await focusResult).toMatchObject({
      outcome: 'located', text: 'CAM-RD-02',
    });
    expect(second.doc.querySelector('#camera')!.getAttribute('aria-selected')).toBe('true');
    expect(second.target.getAttribute('data-comment-anchor')).toBe(position.anchorId);
  } finally {
    apps.forEach(dom => dom.window.close());
    if (frameDelay) vi.useRealTimers();
  }
});

it('keeps nested application URLs and activates the existing picker and editor for same-origin frames', async () => {
  const dom = new JSDOM('<body><iframe id="details" src="/?view=devices"></iframe></body>', {
    url: 'https://app.localhost/index.html?odPreviewScope=scope', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    const app = dom.window;
    const frame = app.document.querySelector('iframe')!;
    const child = frame.contentWindow!;
    child.document.open();
    child.document.write('<body><h2>Devices</h2></body>');
    child.document.close();
    const bridge = buildApplicationBridgeSrcdoc('<div id="root"></div>', {
      selectionBridge: true, editBridge: true, commentArtifactSource: '<div id="root"></div>',
    });
    const parsed = new DOMParser().parseFromString(bridge, 'text/html');
    new Function('parent', parsed.querySelector('script')!.textContent!)({
      document: { querySelector: () => ({ contentWindow: app }) },
    });
    expect(frame.hasAttribute('srcdoc')).toBe(false);
    expect(frame.getAttribute('src')).toBe('/?view=devices');
    expect(frame.hasAttribute('data-od-nested-preview-frame')).toBe(true);
    // JSDOM has no layout. The bridge only relays picks from visible frames.
    Object.defineProperty(frame, 'getClientRects', { value: () => [new app.DOMRect(0, 0, 400, 300)] });
    const received = vi.spyOn(app, 'postMessage').mockImplementation(() => {});
    app.dispatchEvent(new app.MessageEvent('message', {
      source: child, data: { type: 'od:comment-target', elementId: 'title', selector: 'h2' },
    }));
    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      elementId: expect.stringMatching(/^nested-frame:details@[a-f0-9]{16}\|title$/),
    }), '*', []);
    const send = vi.spyOn(child, 'postMessage');
    for (const type of ['od:comment-mode', 'od-edit-mode']) {
      app.dispatchEvent(new app.MessageEvent('message', { source: app as unknown as Window, data: { type, enabled: true } }));
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type, enabled: true }), '*');
    }
  } finally { dom.window.close(); }
});
