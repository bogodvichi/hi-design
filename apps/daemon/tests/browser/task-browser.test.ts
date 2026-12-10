import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { openPrivateBrowser } from '../../src/browser/private-browser.js';
import { createTaskBrowserService, parseTaskBrowserCommand } from '../../src/browser/task-browser.js';

vi.mock('../../src/browser/private-browser.js', () => ({ openPrivateBrowser: vi.fn() }));
vi.mock('../../src/browser/task-browser-network.js', () => ({
  startTaskBrowserProxy: async () => ({ port: 4567, close() {} }),
}));

const preview = 'http://127.0.0.1:5789/';
const service = createTaskBrowserService('unused');
const command = vi.fn();
const frame = (path: string, loaderId: string, urlFragment?: string) => ({
  frameTree: { frame: { id: 'main', url: new URL(path, preview).href, loaderId, urlFragment } },
});

afterEach(async () => {
  await service.shutdown();
  vi.useRealTimers();
  command.mockReset();
});

it('waits for the navigation loader, allows a same-origin redirect, and observes fragment changes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const close = vi.fn(async () => {});
  vi.mocked(openPrivateBrowser).mockImplementationOnce(async (_root, _port, signal) => ({
    command, signal, close, events: new EventEmitter(), defaultWorld: () => 'context', iframe: async () => undefined,
  }));
  const trees = [frame('/', 'initial'), frame('/', 'initial'), frame('/final', 'next'), frame('/final', 'next', '#details')];
  const navigations = [{ frameId: 'main', loaderId: 'initial' }, { frameId: 'main', loaderId: 'next' }, { frameId: 'main' }];
  command.mockImplementation(async (method: string) => {
    if (method === 'Page.getFrameTree') return trees.shift();
    if (method === 'Page.navigate') return navigations.shift();
  });
  expect(await service.execute('run', 'unused', { operation: 'open', target: { kind: 'preview' } }, preview)).toEqual({ state: 'open', url: preview });

  const next = service.execute('run', 'unused', { operation: 'navigate', path: '/redirect' }, preview);
  const resolved = vi.fn();
  void next.then(resolved);
  await vi.advanceTimersByTimeAsync(0);
  expect(resolved).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(75);
  expect(await next).toEqual({ state: 'open', url: `${preview}final` });
  expect(await service.execute('run', 'unused', { operation: 'navigate', path: '/final#details' }, preview)).toEqual({ state: 'open', url: `${preview}final#details` });
  await service.closeRun('run');
  expect(close).toHaveBeenCalledOnce();
});

it('reports when the Run does not have a browser or a managed preview', async () => {
  expect(await service.execute('run', 'unused', { operation: 'logs' })).toMatchObject({ state: 'unavailable', code: 'BROWSER_NOT_OPEN' });
  expect(await service.execute('run', 'unused', { operation: 'open', target: { kind: 'preview' } })).toMatchObject({ state: 'unavailable', code: 'PREVIEW_NOT_READY' });
});

it('validates new wait, native input and screenshot arguments at the same command boundary', () => {
  expect(parseTaskBrowserCommand({ operation: 'waitFor', selector: '#submit' })).toEqual({ operation: 'waitFor', selector: '#submit', state: 'visible', timeoutMs: 3500 });
  expect(parseTaskBrowserCommand({ operation: 'fill', selector: 'input', value: '' })).toEqual({ operation: 'fill', selector: 'input', value: '' });
  expect(parseTaskBrowserCommand({ operation: 'screenshot' })).toEqual({ operation: 'screenshot' });
  expect(() => parseTaskBrowserCommand({ operation: 'waitFor', selector: 'input', timeoutMs: 15_001 })).toThrow('Invalid task browser command');
  expect(() => parseTaskBrowserCommand({ operation: 'press', key: 'Alt' })).toThrow('Invalid task browser command');
  expect(() => parseTaskBrowserCommand({ operation: 'screenshot', region: { x: -1, y: 0, width: 10, height: 10 } })).toThrow('Invalid task browser command');
});
