import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { collectProcessTreePids, createCommandInvocation, listProcessSnapshots, stopProcesses } from '@open-design/platform';
import type { BuildRecipe, DevelopmentResult, DeveloperToolsStatus, PreviewLaunchConfig } from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { beginCompiledArtifact, compiledArtifactPath, completeCompiledArtifact, failCompiledArtifact, readCompiledArtifact } from '../artifacts/compiled-artifact.js';

type Entry = {
  key: string; root: string; config?: PreviewLaunchConfig; lastLaunch?: PreviewLaunchConfig;
  child?: ChildProcess; controller?: AbortController;
  childClosed?: Promise<void>;
  status: DeveloperToolsStatus; queue: Promise<unknown>;
};
const emptyStatus = (): DeveloperToolsStatus => ({
  preview: { state: 'stopped', url: null, pid: null, error: null, output: '', canRestart: false, generation: 0 }, build: null,
});

/** Realpath containment also rejects task-relative symlinks escaping an imported workspace. */
export const developerToolsFile = compiledArtifactPath;

function launchConfig(value: PreviewLaunchConfig): PreviewLaunchConfig {
  if (!value || typeof value.command !== 'string' || !value.command.trim() || value.command.includes('\0')
    || !Array.isArray(value.args) || value.args.length > 128
    || !value.args.every(arg => typeof arg === 'string' && arg.length <= 32_768 && !arg.includes('\0'))
    || !value.args.some(arg => arg.includes('{port}'))
    || value.cwd !== undefined && typeof value.cwd !== 'string'
    || value.path !== undefined && (typeof value.path !== 'string' || !value.path.startsWith('/') || value.path.startsWith('//'))) {
    throw new Error('Expected {command,args,cwd?,path?}; args must contain {port}');
  }
  return { command: value.command, args: [...value.args], cwd: value.cwd ?? '.', path: value.path ?? '/' };
}

async function allocatePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate preview port');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

export function createDeveloperToolsService(db?: SqliteDb) {
  const entries = new Map<string, Entry>();
  let closed = false;
  const entryFor = (key: string, root: string) => {
    let entry = entries.get(key);
    if (!entry) {
      entry = { key, root, status: emptyStatus(), queue: Promise.resolve() };
      const row = db?.prepare('SELECT config_json FROM managed_preview_launches WHERE conversation_id = ? AND task_root = ?')
        .get(key, root) as { config_json: string } | undefined;
      if (row) {
        entry.config = entry.lastLaunch = launchConfig(JSON.parse(row.config_json));
        entry.status.preview.canRestart = true;
      }
      entries.set(key, entry);
    }
    if (entry.root !== root) throw new Error('Task directory changed; stop its previous preview before starting another');
    return entry;
  };
  const snapshot = (entry?: Entry): DeveloperToolsStatus => structuredClone(entry?.status ?? emptyStatus());
  const serial = <T>(entry: Entry, operation: () => Promise<T>): Promise<T> => {
    const next = entry.queue.catch(() => {}).then(operation);
    entry.queue = next;
    return next;
  };
  async function stopOwned(entry: Entry) {
    entry.status.preview.state = 'stopping';
    entry.controller?.abort();
    const child = entry.child;
    if (child?.pid) {
      const alive = child.exitCode === null && child.signalCode === null;
      const pids = collectProcessTreePids(await listProcessSnapshots(), [child.pid])
        .filter(pid => alive || pid !== child.pid);
      // Detached POSIX groups retain children even if the launcher has already exited.
      if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ } }
      const result = await stopProcesses(pids, { termGraceMs: 1500, killGraceMs: 1500 });
      if (result.remainingPids.length) throw new Error('Preview processes did not stop');
      if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } }
    }
    await entry.childClosed;
    delete entry.child;
    delete entry.childClosed;
    Object.assign(entry.status.preview, { state: 'stopped', pid: null, url: null, error: null });
  }
  async function startOwned(entry: Entry, raw: PreviewLaunchConfig) {
    if (closed) throw new Error('Daemon is shutting down');
    const config = launchConfig(raw), cwd = await developerToolsFile(entry.root, config.cwd!);
    if (!(await stat(cwd)).isDirectory()) throw new Error('Preview cwd must be a directory');
    if (entry.child) await stopOwned(entry);
    const port = await allocatePort(), origin = `http://127.0.0.1:${port}`;
    const url = new URL(config.path!, origin);
    if (url.origin !== origin) throw new Error('Preview path must stay on its allocated local origin');
    const controller = new AbortController();
    entry.config = config; entry.controller = controller;
    Object.assign(entry.status.preview, { state: 'starting', url: null, pid: null, error: null, output: '', canRestart: true,
      generation: entry.status.preview.generation + 1, ownership: 'managed', instanceId: randomUUID() });
    // Engineering tools receive normal OS/toolchain inputs, never daemon credentials.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^(?:OD_|VELA_|AMR_|CODEX_|CLAUDE_|OPENAI_|ANTHROPIC_)/i.test(name)
      && !/(?:TOKEN|SECRET|COOKIE|PASSWORD|API_KEY)/i.test(name)));
    const args = config.args.map(arg => arg.replaceAll('{port}', String(port)));
    const command = config.command === 'node' ? process.execPath : config.command;
    const invocation = createCommandInvocation({ command, args, env });
    const child = spawn(invocation.command, invocation.args, {
      cwd, env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.child = child; entry.status.preview.pid = child.pid ?? null;
    entry.childClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
    const append = (bytes: Buffer) => { entry.status.preview.output = (entry.status.preview.output + bytes.toString()).slice(-8192); };
    child.stdout?.on('data', append); child.stderr?.on('data', append);
    const failed = (message: string) => {
      if (entry.child !== child || entry.status.preview.state === 'stopping') return;
      Object.assign(entry.status.preview, { state: 'failed', url: null, pid: null, error: message });
      controller.abort(new Error(message));
    };
    child.once('error', error => failed(error.message));
    child.once('exit', (code, signal) => {
      if (entry.child !== child || entry.status.preview.state === 'stopping') return;
      const message = `Preview exited (${code ?? signal ?? 'unknown'})`;
      failed(message);
      // Reap mock-server descendants immediately if the supervising launcher crashes.
      void serial(entry, async () => {
        if (entry.child !== child) return;
        await stopOwned(entry);
        Object.assign(entry.status.preview, { state: 'failed', error: message });
      }).catch(error => { entry.status.preview.error = String(error); });
    });
    try {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        controller.signal.throwIfAborted();
        let ready = false;
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]) });
          await response.body?.cancel();
          // Redirects stay the browser's responsibility; 4xx/5xx do not mean ready.
          ready = response.status >= 200 && response.status < 400;
        } catch { controller.signal.throwIfAborted(); }
        if (ready) {
          controller.signal.throwIfAborted();
          db?.prepare('INSERT OR REPLACE INTO managed_preview_launches (conversation_id, task_root, config_json) VALUES (?, ?, ?)')
            .run(entry.key, entry.root, JSON.stringify(config));
          entry.lastLaunch = config;
          Object.assign(entry.status.preview, { state: 'running', url: url.href });
          return snapshot(entry);
        }
        await delay(250, undefined, { signal: controller.signal });
      }
      throw new Error('Preview did not become HTTP-ready within 60 seconds');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await stopOwned(entry);
      Object.assign(entry.status.preview, { state: 'failed', error: message });
      return snapshot(entry);
    }
  }
  return {
    preparePreview(key: string, root: string) {
      const entry = entryFor(key, root);
      return serial(entry, async () => {
        if (entry.status.preview.state === 'stopped' && entry.lastLaunch) {
          try { await startOwned(entry, entry.lastLaunch); }
          catch (error) {
            Object.assign(entry.status.preview, { state: 'failed', error: String(error) });
          }
        }
        return { status: snapshot(entry), config: entry.config };
      });
    },
    async isCurrentPreviewReady(key: string, root: string, expected: Extract<DevelopmentResult, { kind: 'preview' }>) {
      const entry = entryFor(key, root);
      const matches = () => {
        const preview = entry.status.preview;
        return preview.state === 'running' && preview.url === expected.url
          && preview.generation === expected.generation && preview.instanceId === expected.instanceId;
      };
      if (!matches()) return false;
      try {
        const response = await fetch(expected.url, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
        await response.body?.cancel();
        return response.status >= 200 && response.status < 400 && matches();
      } catch {
        return false;
      }
    },
    pageEditingPreview(key: string, root: string) {
      const entry = entryFor(key, root);
      return { preview: { ...entry.status.preview }, cwd: entry.config?.cwd };
    },
    async status(key: string, root: string) {
      const entry = entryFor(key, root);
      entry.status.build = await readCompiledArtifact(root, key);
      if (entry.status.preview.ownership === 'external' && entry.status.preview.url) {
        try {
          const response = await fetch(entry.status.preview.url, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
          await response.body?.cancel();
          if (response.status < 200 || response.status >= 400) throw new Error(`HTTP ${response.status}`);
          Object.assign(entry.status.preview, { state: 'running', error: null });
        } catch { Object.assign(entry.status.preview, { state: 'failed', error: 'External preview is unavailable' }); }
      }
      return snapshot(entry);
    },
    async beginBuild(key: string, root: string, input?: { file: string; sourceFile: string; buildId?: string }) {
      const entry = entryFor(key, root);
      entry.status.build = await beginCompiledArtifact(root, key, input);
      return snapshot(entry);
    },
    attach(key: string, root: string, rawUrl: string) {
      const entry = entryFor(key, root);
      return serial(entry, async () => {
        const url = new URL(rawUrl);
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
          || !url.port || url.username || url.password) throw new Error('Expected a local HTTP preview URL with an explicit port');
        if (entry.child) {
          if (entry.status.preview.url === url.href) return snapshot(entry);
          throw new Error('Stop the managed preview before attaching another service');
        }
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        if (response.status < 200 || response.status >= 400) throw new Error(`Preview is not HTTP-ready (${response.status})`);
        if (entry.status.preview.ownership === 'external' && entry.status.preview.state === 'running' && entry.status.preview.url === url.href) return snapshot(entry);
        delete entry.config;
        delete entry.lastLaunch;
        db?.prepare('DELETE FROM managed_preview_launches WHERE conversation_id = ?').run(key);
        Object.assign(entry.status.preview, { state: 'running', url: url.href, pid: null, error: null, output: '',
          ownership: 'external', canRestart: false, generation: entry.status.preview.generation + 1, instanceId: randomUUID() });
        return snapshot(entry);
      });
    },
    start(key: string, root: string, config: PreviewLaunchConfig) {
      const entry = entryFor(key, root);
      return serial(entry, () => entry.status.preview.state === 'running' ? Promise.resolve(snapshot(entry)) : startOwned(entry, config));
    },
    stop(key: string, root: string, instanceId?: string) {
      const entry = entryFor(key, root);
      if (instanceId && instanceId !== entry.status.preview.instanceId) return Promise.reject(new Error('Preview instance changed; refresh before controlling it'));
      entry.controller?.abort(new Error('Preview stopped'));
      return serial(entry, async () => {
        if (instanceId && instanceId !== entry.status.preview.instanceId) throw new Error('Preview instance changed');
        await stopOwned(entry); return snapshot(entry);
      });
    },
    restart(key: string, root: string, instanceId?: string) {
      const entry = entryFor(key, root);
      if (instanceId && instanceId !== entry.status.preview.instanceId) return Promise.reject(new Error('Preview instance changed; refresh before controlling it'));
      entry.controller?.abort(new Error('Preview restarted'));
      return serial(entry, async () => {
        if (instanceId && instanceId !== entry.status.preview.instanceId) throw new Error('Preview instance changed');
        if (!entry.config) throw new Error('No managed preview configuration; ask AI to start preview first');
        await stopOwned(entry); return startOwned(entry, entry.config);
      });
    },
    async completeBuild(key: string, root: string, file: string, buildId: string, sourceFile?: string, recipe?: BuildRecipe) {
      const entry = entryFor(key, root);
      entry.status.build = await completeCompiledArtifact(root, key, buildId, file, sourceFile, recipe);
      return snapshot(entry);
    },
    async failBuild(key: string, root: string, buildId: string, error: string) {
      const entry = entryFor(key, root);
      entry.status.build = await failCompiledArtifact(root, key, buildId, error);
      return snapshot(entry);
    },
    async shutdown() {
      closed = true;
      for (const entry of entries.values()) entry.controller?.abort(new Error('Daemon stopped'));
      await Promise.allSettled([...entries.values()].map(entry => serial(entry, () => stopOwned(entry))));
      entries.clear();
    },
  };
}

export type DeveloperToolsService = ReturnType<typeof createDeveloperToolsService>;
