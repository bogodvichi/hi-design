// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { buildApplicationBridgeSrcdoc } from '../../src/runtime/srcdoc';

afterEach(() => { document.body.innerHTML = ''; });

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
