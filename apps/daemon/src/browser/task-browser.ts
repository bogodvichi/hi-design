import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { compiledArtifactPath, COMPILED_OUTPUT_DIRECTORY, assertCompiledOutputFile } from '../artifacts/compiled-artifact.js';
import { setTimeout as delay } from 'node:timers/promises';
import { TASK_BROWSER_KEYS, type TaskBrowserCommand, type TaskBrowserErrorCode, type TaskBrowserKey,
  type TaskBrowserResponse, type TaskBrowserTarget } from '@open-design/contracts';
import { openPrivateBrowser, type BrowserCommand } from './private-browser.js';
import { TaskBrowserError } from './task-browser-error.js';
import { startTaskBrowserFrame, startTaskBrowserProxy, taskBrowserHtml } from './task-browser-network.js';

type LivePage = Awaited<ReturnType<typeof openPrivateBrowser>>;
type DocumentFrame = { id: string; url: string; urlFragment?: string; loaderId: string; unreachableUrl?: string };
type Frame = { frame: DocumentFrame; childFrames?: Frame[] };
type TaskFrame = DocumentFrame & { command: BrowserCommand };
type Session = {
  controller: AbortController;
  busy: boolean;
  page?: LivePage;
  closeNetwork?: () => void;
  url?: URL;
  entry?: URL;
  target: TaskBrowserTarget;
  logs: NonNullable<TaskBrowserResponse['logs']>;
};

const text = (input: unknown, limit: number): input is string =>
  typeof input === 'string' && input.trim().length > 0 && input.length <= limit && !input.includes('\0');
const integer = (input: unknown, min: number, max: number): input is number =>
  typeof input === 'number' && Number.isInteger(input) && input >= min && input <= max;
const DEFAULT_WAIT_MS = 3500;
const MAX_WAIT_MS = 15_000;

export function parseTaskBrowserCommand(value: unknown): TaskBrowserCommand {
  if (!value || typeof value !== 'object' || !('operation' in value)) throw new Error('Browser operation is required');
  const input = value as Record<string, unknown>;
  const operation = input.operation;
  switch (operation) {
    case 'open': {
      const target = input.target as Record<string, unknown> | undefined;
      if (target?.kind === 'preview') return { operation, target: { kind: target.kind } };
      if (target?.kind === 'runner-file' && text(target.file, 1024) && text(target.buildId, 128)
        && target.file === assertCompiledOutputFile(target.file) && !target.file.includes(':')) {
        return { operation, target: { kind: target.kind, file: target.file, buildId: target.buildId } };
      }
      if ((target?.kind === 'file' || target?.kind === 'iframe') && text(target.file, 1024)) {
        return { operation, target: { kind: target.kind, file: target.file } };
      }
      break;
    }
    case 'navigate': if (text(input.path, 2048) && input.path.startsWith('/')) return { operation, path: input.path }; break;
    case 'evaluate': if (text(input.expression, 32_768)) return { operation, expression: input.expression }; break;
    case 'click': case 'hover': if (text(input.selector, 1024)) return { operation, selector: input.selector }; break;
    case 'fill': {
      const { selector, value } = input;
      if (text(selector, 1024) && typeof value === 'string' && value.length <= 16_384 && !value.includes('\0')) return { operation, selector, value };
      break;
    }
    case 'press': {
      const key = TASK_BROWSER_KEYS.find(key => key === input.key);
      if (key) return { operation, key };
      break;
    }
    case 'waitFor': {
      const { selector, state = 'visible', timeoutMs = DEFAULT_WAIT_MS } = input;
      if (text(selector, 1024) && (state === 'visible' || state === 'enabled' || state === 'attached' || state === 'hidden')
        && integer(timeoutMs, 1, MAX_WAIT_MS)) return { operation, selector, state, timeoutMs };
      break;
    }
    case 'viewport': {
      const { width, height } = input;
      if (integer(width, 240, 1920) && integer(height, 240, 2160)) return { operation, width, height };
      break;
    }
    case 'screenshot': {
      if (input.region === undefined) return { operation };
      const region = input.region as Record<string, unknown> | null;
      const { x, y, width, height } = region ?? {};
      if (integer(x, 0, 1919) && integer(y, 0, 2159) && integer(width, 1, 1920) && integer(height, 1, 2160)) {
        return { operation, region: { x, y, width, height } };
      }
      break;
    }
    case 'logs': case 'close': return { operation };
  }
  throw new Error('Invalid task browser command');
}

function record(session: Session, level: string, message: unknown) {
  if (typeof message !== 'string' || !message.trim()) return;
  session.logs.push({ level, text: message.slice(0, 800) });
  if (session.logs.length > 80) session.logs.shift();
}

function isTargetDocument(session: Session, href: string): boolean {
  const url = URL.parse(href);
  if (!url || !session.url) return false;
  if (isOffline(session.target)) {
    url.hash = '';
    return url.href === session.url.href;
  }
  return url.origin === session.url.origin;
}

async function taskFrame(session: Session, page: LivePage, signal?: AbortSignal): Promise<TaskFrame | undefined> {
  const { frameTree } = await page.command<{ frameTree: Frame }>('Page.getFrameTree', {}, signal);
  if (!isTargetDocument(session, frameTree.frame.url)) return;
  if (!session.entry) return { ...frameTree.frame, command: page.command };
  const inProcess = frameTree.childFrames?.[0]?.frame;
  if (inProcess && isTargetDocument(session, inProcess.url)) return { ...inProcess, command: page.command };
  const command = await page.iframe(frameTree.frame.id, url => isTargetDocument(session, url), signal);
  if (!command) return;
  const { frameTree: child } = await command<{ frameTree: Frame }>('Page.getFrameTree', {}, signal);
  if (isTargetDocument(session, child.frame.url)) return { ...child.frame, command };
}

async function waitForPage<T>(page: LivePage, timeoutMs: number, message: string,
  check: (signal: AbortSignal) => Promise<T | undefined>): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([page.signal, timeout]);
  try {
    for (;;) {
      const result = await check(signal);
      signal.throwIfAborted();
      if (result !== undefined) return result;
      await delay(75, undefined, { signal });
    }
  } catch (error) {
    if (page.signal.aborted) throw new TaskBrowserError('BROWSER_CLOSED', 'The task browser closed');
    if (timeout.aborted) throw new TaskBrowserError('PAGE_TIMEOUT', message);
    throw error;
  }
}

function waitForTaskFrame(session: Session, page: LivePage) {
  return waitForPage(page, DEFAULT_WAIT_MS, 'No page in the task browser scope is ready', signal => taskFrame(session, page, signal));
}

const frameUrl = (frame: DocumentFrame) => frame.url + (frame.urlFragment ?? '');

async function navigate(session: Session, page: LivePage, url: URL): Promise<string> {
  const navigation = await page.command<{ frameId: string; loaderId?: string; errorText?: string; isDownload?: boolean }>('Page.navigate', { url: url.href });
  if (navigation.errorText || navigation.isDownload) {
    const message = navigation.errorText ?? 'The navigation started a download';
    throw new TaskBrowserError('NAVIGATION_FAILED', message);
  }
  return waitForPage(page, DEFAULT_WAIT_MS, 'The target page did not finish navigating in time', async signal => {
    const { frameTree } = await page.command<{ frameTree: Frame }>('Page.getFrameTree', {}, signal);
    const frame = frameTree.frame;
    if (frame.id !== navigation.frameId) return;
    // Cross-document redirects retain the loader. Same-document navigation has no new loader.
    if (navigation.loaderId ? frame.loaderId !== navigation.loaderId : frameUrl(frame) !== url.href) return;
    if (frame.unreachableUrl || !isTargetDocument(session, frame.url)) {
      throw new TaskBrowserError('NAVIGATION_FAILED', 'Navigation did not reach the task browser scope');
    }
    if (session.entry) {
      const child = await taskFrame(session, page, signal);
      return child && frameUrl(child);
    }
    return frameUrl(frame);
  });
}

async function evaluate(session: Session, page: LivePage, frame: TaskFrame, expression: string,
  { isolated = false, signal, userGesture = false }: { isolated?: boolean; signal?: AbortSignal; userGesture?: boolean } = {}) {
  // Pin the call to the selected frame's document so a concurrent navigation
  // cannot redirect evaluation into a different site or local file.
  let context: { contextId: number } | { uniqueContextId: string };
  if (isolated) {
    const { executionContextId } = await frame.command<{ executionContextId: number }>('Page.createIsolatedWorld', {
      frameId: frame.id, worldName: 'HiDesign task browser',
    }, signal);
    context = { contextId: executionContextId };
  } else {
    const uniqueContextId = page.defaultWorld(frame.id);
    if (!uniqueContextId) throw new Error('The task document JavaScript context is not ready');
    context = { uniqueContextId };
  }
  const scope = isOffline(session.target)
    ? `location.href.split('#')[0] === ${JSON.stringify(session.url?.href)}`
    : `new URL(location.href).origin === ${JSON.stringify(session.url?.origin)}`;
  const outcome = await frame.command<{ result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
    'Runtime.evaluate', {
      ...context, awaitPromise: true, returnByValue: true, userGesture,
      expression: `(() => { if (!(${scope})) throw Error('Task document changed'); return (0,eval)(${JSON.stringify(expression)}); })()`,
    }, signal,
  );
  if (outcome.exceptionDetails) throw new Error((outcome.exceptionDetails.exception?.description ?? outcome.exceptionDetails.text ?? 'Browser evaluation failed').slice(0, 1000));
  const value = outcome.result?.value ?? null;
  if (JSON.stringify(value).length > 131_072) throw new Error('Browser evaluation result exceeds 128 KB');
  return value;
}

function sameDocument(previous: TaskFrame, current?: TaskFrame) {
  return current?.id === previous.id && current.loaderId === previous.loaderId;
}

async function waitForElement(session: Session, page: LivePage, request: Extract<TaskBrowserCommand, { operation: 'waitFor' }>) {
  const { selector, state = 'visible', timeoutMs = DEFAULT_WAIT_MS } = request;
  const expression = `(() => {
    const elements = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const visible = element => element.checkVisibility({checkVisibilityCSS:true}) && element.getClientRects().length > 0;
    switch (${JSON.stringify(state)}) {
      case 'attached': return elements.length > 0;
      case 'visible': return elements.some(visible);
      case 'hidden': return !elements.some(visible);
      case 'enabled': return elements.some(element => visible(element) && !element.matches(':disabled,[aria-disabled="true"]'));
    }
  })()`;
  await waitForPage(page, timeoutMs, `Timed out waiting for ${state} element: ${selector}`, async signal => {
    const frame = await taskFrame(session, page, signal);
    if (!frame) return;
    try {
      if (await evaluate(session, page, frame, expression, { isolated: true, signal }) && sameDocument(frame, await taskFrame(session, page, signal))) return true;
    } catch (error) {
      if (sameDocument(frame, await taskFrame(session, page, signal))) throw error;
    }
  });
}

function pointerExpression(selector: string, click: boolean) {
  return `(async () => {
    const matches = document.querySelectorAll(${JSON.stringify(selector)});
    const el = matches.length === 1 ? matches[0] : null;
    if (!el || !el.checkVisibility({checkVisibilityCSS:true}) || (${click} && el.matches(':disabled,[aria-disabled="true"]'))) {
      throw Error(${JSON.stringify(click ? 'Expected one visible, enabled control' : 'Expected one visible element')});
    }
    el.scrollIntoView({block:'center',inline:'center'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r = el.getBoundingClientRect();
    const x = (Math.max(0,r.left) + Math.min(innerWidth,r.right))/2;
    const y = (Math.max(0,r.top) + Math.min(innerHeight,r.bottom))/2;
    if (!el.contains(document.elementFromPoint(x,y))) throw Error('The control is obscured');
    return {x,y};
  })()`;
}

function selectEditableExpression(selector: string) {
  return `(() => {
    const matches = document.querySelectorAll(${JSON.stringify(selector)});
    const el = matches.length === 1 ? matches[0] : null;
    const input = el instanceof HTMLInputElement && ['text','search','tel','url','email','password'].includes(el.type);
    if (!el || !el.checkVisibility({checkVisibilityCSS:true}) || (!input && !(el instanceof HTMLTextAreaElement) && !el.isContentEditable)
      || el.matches(':disabled,[aria-disabled="true"],[readonly],[aria-readonly="true"]')) throw Error('Expected one visible, editable control');
    el.focus();
    if (document.activeElement !== el && !el.contains(document.activeElement)) throw Error('The editable control could not be focused');
    if (input || el instanceof HTMLTextAreaElement) el.select();
    else {
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  })()`;
}

const virtualKey: Record<TaskBrowserKey, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, Space: 32, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

async function pressKey(page: LivePage, key: TaskBrowserKey) {
  const character = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : undefined;
  const keyParams = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: virtualKey[key] };
  await page.command('Input.dispatchKeyEvent', { type: character ? 'keyDown' : 'rawKeyDown', ...keyParams, text: character });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...keyParams });
}

function operationError(error: unknown, code: TaskBrowserErrorCode) {
  if (error instanceof TaskBrowserError) return error;
  if (error instanceof Error && error.name === 'TimeoutError') return new TaskBrowserError('PAGE_TIMEOUT', 'The browser command timed out');
  return new TaskBrowserError(code, error instanceof Error ? error.message : 'The browser command failed', { cause: error });
}

const failureCodes: Partial<Record<TaskBrowserCommand['operation'], TaskBrowserErrorCode>> = {
  navigate: 'NAVIGATION_FAILED', evaluate: 'EVALUATION_FAILED', waitFor: 'EVALUATION_FAILED',
  click: 'INTERACTION_FAILED', hover: 'INTERACTION_FAILED', fill: 'INTERACTION_FAILED', press: 'INTERACTION_FAILED', screenshot: 'SCREENSHOT_FAILED',
};

function isOffline(target: TaskBrowserTarget): target is { kind: 'file'; file: string } | Extract<TaskBrowserTarget, { kind: 'runner-file' }> {
  return target.kind === 'file' || target.kind === 'runner-file';
}

async function restrictRunnerFiles(page: LivePage, directory: string) {
  // The HTTP proxy cannot mediate file:// subresources or document redirects.
  page.events.on('Fetch.requestPaused', async ({ requestId, request }) => {
    let allowed = false;
    try {
      const file = fileURLToPath(request.url);
      const relative = path.relative(directory, file);
      allowed = !relative.includes(':') && await compiledArtifactPath(directory, relative) === file
        && (await lstat(file)).isFile();
    } catch { /* Deny missing files and paths outside the output directory. */ }
    await page.command(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
      allowed ? { requestId } : { requestId, errorReason: 'AccessDenied' }).catch(() => {});
  });
  await page.command('Fetch.enable', { patterns: [{ urlPattern: 'file:*' }] });
}

export function createTaskBrowserService(profileRoot: string) {
  const sessions = new Map<string, Session>();

  async function closeRun(runId: string) {
    const session = sessions.get(runId);
    if (!session) return;
    sessions.delete(runId);
    session.controller.abort();
    session.closeNetwork?.();
    await session.page?.close();
  }

  async function open(runId: string, root: string, target: TaskBrowserTarget, previewUrl?: string): Promise<TaskBrowserResponse> {
    const session: Session = { target, controller: new AbortController(), busy: true, logs: [] };
    // Reserve the session before any asynchronous setup so Run cleanup can stop it.
    const previous = closeRun(runId);
    sessions.set(runId, session);
    try {
      await previous;
      let teardown: (() => void) | undefined;
      if (target.kind === 'preview') {
        const url = previewUrl && URL.parse(previewUrl);
        if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
          throw new TaskBrowserError('PREVIEW_NOT_READY', 'Start this conversation’s managed preview before opening the browser');
        }
        session.url = url;
      } else if (isOffline(target)) {
        const file = await taskBrowserHtml(root, target.file);
        if (target.kind === 'runner-file' && file !== path.join(await realpath(root), assertCompiledOutputFile(target.file))) {
          throw new Error('Runner HTML must be inside preview-dist without symbolic links');
        }
        session.url = pathToFileURL(file);
      } else {
        const frame = await startTaskBrowserFrame(root, target.file);
        session.url = frame.url;
        session.entry = frame.entry;
        teardown = session.closeNetwork = frame.close;
      }
      const proxy = await startTaskBrowserProxy(isOffline(target) ? undefined : session.url);
      session.closeNetwork = () => { proxy.close(); teardown?.(); };
      const signal = session.controller.signal;
      signal.throwIfAborted();
      const page = session.page = await openPrivateBrowser(profileRoot, proxy.port, signal);
      if (target.kind === 'runner-file') {
        const directory = path.join(await realpath(root), COMPILED_OUTPUT_DIRECTORY);
        if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a real preview-dist directory');
        await restrictRunnerFiles(page, directory);
      }
      page.events.on('Runtime.consoleAPICalled', event => {
        const args: Array<{ value?: unknown; description?: string }> = Array.isArray(event?.args) ? event.args.slice(0, 4) : [];
        record(session, typeof event?.type === 'string' ? event.type : 'log',
          args.map(arg => arg?.value ?? arg?.description ?? '').join(' '));
      });
      page.events.on('Runtime.exceptionThrown', event => {
        record(session, 'error', event?.exceptionDetails?.exception?.description ?? event?.exceptionDetails?.text);
      });
      page.events.on('Network.responseReceived', event => {
        const response = event?.response;
        if (typeof response?.status === 'number' && response.status >= 400) record(session, 'network', `${response.status} ${response.url}`);
      });
      page.events.on('Network.loadingFailed', event => {
        if (!event?.canceled) record(session, 'network', event?.errorText);
      });
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      let url: string;
      try { url = await navigate(session, page, session.url); } catch (error) { throw operationError(error, 'NAVIGATION_FAILED'); }
      if (isOffline(target)) {
        // Page.navigate commits before scripts and styles finish loading. Keep
        // the tab open for diagnosis even when a required local asset failed.
        await waitForPage(page, MAX_WAIT_MS, 'Offline page did not finish loading', async signal => {
          const frame = await taskFrame(session, page, signal);
          if (frame && await evaluate(session, page, frame, 'document.readyState === "complete"', { isolated: true, signal })) return true;
          return undefined;
        });
        const logs = session.logs.filter(log => log.level === 'network' || log.level === 'error');
        if (logs.length) return { state: 'open', url, logs };
      }
      return { state: 'open', url };
    } catch (error) {
      const cancelled = session.controller.signal.aborted;
      if (sessions.get(runId) === session) await closeRun(runId).catch(() => {});
      else { session.closeNetwork?.(); await session.page?.close().catch(() => {}); }
      const failure = cancelled ? new TaskBrowserError('BROWSER_CLOSED', 'The task browser closed') : operationError(error, 'BROWSER_OPERATION_FAILED');
      return { state: 'unavailable', code: failure.code, message: failure.message };
    } finally { session.busy = false; }
  }

  async function execute(runId: string, root: string, request: TaskBrowserCommand, previewUrl?: string): Promise<TaskBrowserResponse> {
    const session = sessions.get(runId);
    if (request.operation === 'close') { await closeRun(runId); return { state: 'closed' }; }
    if (session?.busy) throw new TaskBrowserError('BROWSER_BUSY', 'Wait for the current browser command to finish');
    if (request.operation === 'open') return open(runId, root, request.target, previewUrl);
    const page = session?.page;
    if (!session || !page || !session.url) return { state: 'unavailable', code: 'BROWSER_NOT_OPEN', message: 'Open the task browser first' };
    if (page.signal.aborted) {
      await closeRun(runId).catch(() => {});
      return { state: 'unavailable', code: 'BROWSER_CLOSED', message: 'The task browser closed. Open it again to continue.' };
    }
    if (session.target.kind === 'preview' && (!previewUrl || new URL(previewUrl).origin !== session.url.origin)) {
      await closeRun(runId);
      return { state: 'unavailable', code: 'PREVIEW_NOT_READY', message: 'The managed preview changed. Open a browser for the current preview.' };
    }
    session.busy = true;
    try {
      switch (request.operation) {
        case 'navigate': {
          if (session.target.kind !== 'preview') throw new Error('Open another task file to switch artifacts');
          const url = new URL(request.path, session.url);
          if (url.origin !== session.url.origin || url.username || url.password) throw new Error('Navigation must stay in this preview');
          return { state: 'open', url: await navigate(session, page, url) };
        }
        case 'viewport':
          await page.command('Emulation.setDeviceMetricsOverride', { width: request.width, height: request.height, deviceScaleFactor: 1, mobile: false });
          return { state: 'open' };
        case 'evaluate': {
          const frame = await waitForTaskFrame(session, page);
          return { state: 'open', value: await evaluate(session, page, frame, request.expression) };
        }
        case 'waitFor':
          await waitForElement(session, page, request);
          return { state: 'open', value: true };
        case 'hover':
        case 'click': {
          const frame = await waitForTaskFrame(session, page);
          const click = request.operation === 'click';
          const point = await evaluate(session, page, frame, pointerExpression(request.selector, click), { isolated: true }) as { x: number; y: number };
          if (!sameDocument(frame, await taskFrame(session, page))) throw new Error('Task document changed');
          await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
          if (click) {
            await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
            await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
          }
          return { state: 'open', value: true };
        }
        case 'fill': {
          const frame = await waitForTaskFrame(session, page);
          // Chromium blocks scripted focus inside an opaque sandboxed frame without a user gesture.
          await evaluate(session, page, frame, selectEditableExpression(request.selector), { isolated: true, userGesture: true });
          if (!sameDocument(frame, await taskFrame(session, page))) throw new Error('Task document changed');
          if (request.value) await page.command('Input.insertText', { text: request.value });
          else await pressKey(page, 'Backspace');
          return { state: 'open', value: true };
        }
        case 'press': {
          await waitForTaskFrame(session, page);
          await pressKey(page, request.key);
          return { state: 'open', value: true };
        }
        case 'logs': return { state: 'open', logs: [...session.logs] };
        case 'screenshot': {
          const frame = await waitForTaskFrame(session, page);
          const params: Record<string, unknown> = { format: 'png', captureBeyondViewport: false };
          if (request.region) {
            const { x, y, width, height } = request.region;
            const { cssVisualViewport: viewport } = await page.command<{ cssVisualViewport: {
              pageX: number; pageY: number; clientWidth: number; clientHeight: number;
            } }>('Page.getLayoutMetrics');
            if (x + width > viewport.clientWidth || y + height > viewport.clientHeight) throw new Error('The screenshot region must fit inside the current viewport');
            params.clip = { x: viewport.pageX + x, y: viewport.pageY + y, width, height, scale: 1 };
          }
          const { data } = await page.command<{ data: string }>('Page.captureScreenshot', params);
          if (!data || data.length > 4_000_000) throw new Error('Browser screenshot is unavailable or exceeds 3 MB');
          // Avoid returning an image taken across a document change.
          if (!sameDocument(frame, await taskFrame(session, page))) throw new Error('Task document changed');
          return { state: 'open', screenshot: data };
        }
      }
    } catch (error) {
      if (page.signal.aborted) throw new TaskBrowserError('BROWSER_CLOSED', 'The task browser closed');
      throw operationError(error, failureCodes[request.operation] ?? 'BROWSER_OPERATION_FAILED');
    } finally { session.busy = false; }
  }

  return { execute, closeRun, async shutdown() { await Promise.allSettled([...sessions.keys()].map(closeRun)); } };
}

export type TaskBrowserService = ReturnType<typeof createTaskBrowserService>;
