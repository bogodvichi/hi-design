import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { findBrowserExecutables, isolatedBrowserArguments } from '../browser-sessions.js';
import { TaskBrowserError } from './task-browser-error.js';

interface Message {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}

export type BrowserCommand = <T = unknown>(method: string, params?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

/** Keep the browser debugging channel in the daemon process. */
export async function openPrivateBrowser(profileRoot: string, proxyPort: number, signal: AbortSignal) {
  const failures: string[] = [];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  for (const executable of findBrowserExecutables()) {
    signal.throwIfAborted();
    if (deadline.aborted) break;
    try {
      return await launchBrowser(executable, profileRoot, proxyPort, signal, deadline);
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : 'Unknown startup error';
      failures.push(`${basename(executable)}: ${reason}`);
    }
  }
  if (!failures.length) throw new TaskBrowserError('BROWSER_MISSING', 'No compatible system browser is available');
  throw new TaskBrowserError('BROWSER_START_FAILED', `Could not start the task browser (${failures.join('; ')})`);
}

async function launchBrowser(executable: string, profileRoot: string, proxyPort: number, signal: AbortSignal, deadline: AbortSignal) {
  await mkdir(profileRoot, { recursive: true });
  const profile = await mkdtemp(join(profileRoot, 'task-browser-'));
  const cleanup = () => rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  let child: ReturnType<typeof spawn>;
  try {
    deadline.throwIfAborted();
    child = spawn(executable, ['--remote-debugging-pipe', '--disable-extensions', ...isolatedBrowserArguments(profile, proxyPort), 'about:blank'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true,
    });
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const stopped = new AbortController();
  const active = AbortSignal.any([signal, stopped.signal]);
  const replies = new EventEmitter();
  const events = new EventEmitter();
  const defaultWorlds = new Map<string, string>();
  events.on('Runtime.executionContextCreated', ({ context }) => {
    if (context?.auxData?.isDefault && typeof context.auxData.frameId === 'string' && typeof context.uniqueId === 'string') {
      defaultWorlds.set(context.auxData.frameId, context.uniqueId);
    }
  });
  events.on('Runtime.executionContextDestroyed', ({ executionContextUniqueId }) => {
    for (const [frameId, id] of defaultWorlds) if (id === executionContextUniqueId) defaultWorlds.delete(frameId);
  });
  let serial = 0;
  let buffered = '';
  let closing: Promise<void> | undefined;

  const abort = (reason = 'The task browser closed') => stopped.abort(new TaskBrowserError('BROWSER_CLOSED', reason));
  child.once('error', (error: NodeJS.ErrnoException) => abort(`Browser process could not start (${error.code ?? error.message})`));
  input.on('error', () => abort());
  output.on('error', () => abort());
  const exited = new Promise<void>(resolve => child.once('close', (code, termination) => {
    abort(`The task browser closed (exit ${termination ?? code ?? 'unknown'})`);
    resolve();
  }));
  output.setEncoding('utf8').on('data', (chunk: string) => {
    buffered += chunk;
    for (let end = buffered.indexOf('\0'); end >= 0; end = buffered.indexOf('\0')) {
      const raw = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      let message: Message;
      try { message = JSON.parse(raw) as Message; } catch { abort(); return; }
      if (message.id !== undefined) replies.emit(String(message.id), message);
      else if (message.method) events.emit(message.method, message.params);
    }
    if (buffered.length > 12_000_000) abort();
  });

  const close = () => closing ??= (async () => {
    abort();
    input.destroy(); output.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await cleanup();
  })();
  const closeOnAbort = () => { void close().catch(() => {}); };
  signal.addEventListener('abort', closeOnAbort, { once: true });
  void exited.then(closeOnAbort);

  async function send<T>(method: string, params: Record<string, unknown>, sessionId?: string, requestSignal?: AbortSignal): Promise<T> {
    const deadline = AbortSignal.any([active, AbortSignal.timeout(8000), ...(requestSignal ? [requestSignal] : [])]);
    deadline.throwIfAborted();
    const id = ++serial;
    const reply = once(replies, String(id), { signal: deadline });
    input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    const [message] = await reply.catch(error => { deadline.throwIfAborted(); throw error; }) as [Message];
    if (message.error) throw new Error(message.error.message);
    return message.result as T;
  }

  try {
    const startup = AbortSignal.any([deadline, AbortSignal.timeout(10_000)]);
    const { targetInfos } = await send<{ targetInfos: Array<{ targetId: string; type: string; url: string }> }>('Target.getTargets', {}, undefined, startup);
    const page = targetInfos.find(item => item.type === 'page' && item.url === 'about:blank');
    if (!page) throw new Error('Could not find the isolated browser tab');
    const { sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', { targetId: page.targetId, flatten: true }, undefined, startup);
    const command: BrowserCommand = (method, params = {}, requestSignal) => send(method, params, sessionId, requestSignal);
    const frameCommands = new Map<string, BrowserCommand>();
    events.on('Target.detachedFromTarget', detail => {
      if (typeof detail?.targetId === 'string') frameCommands.delete(detail.targetId);
    });
    await command('Page.enable', {}, startup);
    await command('Runtime.enable', {}, startup);
    await command('Network.enable', {}, startup);
    return {
      command, events, signal: active, defaultWorld: (frameId: string) => defaultWorlds.get(frameId),
      async iframe(parentFrameId: string, accepts: (url: string) => boolean, requestSignal?: AbortSignal) {
        const { targetInfos } = await send<{ targetInfos: Array<{ targetId: string; type: string; url: string; parentFrameId?: string }> }>('Target.getTargets', {}, undefined, requestSignal);
        const target = targetInfos.find(item => item.type === 'iframe' && item.parentFrameId === parentFrameId && accepts(item.url));
        if (!target) return;
        let invoke = frameCommands.get(target.targetId);
        if (!invoke) {
          const attached = await send<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true }, undefined, requestSignal);
          invoke = (method, params = {}, requestSignal) => send(method, params, attached.sessionId, requestSignal);
          await invoke('Runtime.enable', {}, requestSignal);
          await invoke('Network.enable', {}, requestSignal);
          frameCommands.set(target.targetId, invoke);
        }
        return invoke;
      },
      close: async () => { signal.removeEventListener('abort', closeOnAbort); await close(); },
    };
  } catch (error) {
    signal.removeEventListener('abort', closeOnAbort);
    await close().catch(() => {});
    throw error;
  }
}
