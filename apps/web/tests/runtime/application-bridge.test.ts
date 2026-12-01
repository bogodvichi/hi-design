// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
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
