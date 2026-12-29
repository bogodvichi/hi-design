import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { collectProcessTreePids, createCommandInvocation, listProcessSnapshots, stopProcesses } from '@open-design/platform';
import type {
  BuildRecipe, DevelopmentResult, DeveloperToolsStatus, PreviewLaunchConfig,
  ProcessPreviewLaunchConfig, RepresentativePageObservation, StaticPreviewLaunchConfig,
  TaskCommandLogScope, TaskCommandRunResult,
} from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { failPendingBuildResult } from '../storage/development-results.js';
import { verifyViteEntryModules, viteEntry } from './vite-preview.js';
import { closeStaticPreviewServer, startStaticPreviewServer, type PreviewResourceReader } from './static-preview-server.js';
import { runTaskCommandWithLogs, type LoggedCommandProcess } from './task-command-logs.js';
import { resolveNodeCommand, withNodeRuntimeEnv } from '../node-bin.js';
import {
  isGeneratedTaskProcessFile,
  newTaskProcessFiles,
  normalizeTaskProcessFileCandidate,
  readTaskProcessFileState,
  snapshotTaskProcessFiles,
  type TaskProcessFileState,
} from '../task-process-files.js';
import { registerTaskTempFiles } from '../task-temp-files.js';
import {
  abandonCompiledArtifact, beginCompiledArtifact, compiledArtifactPath, completeCompiledArtifact, declareCompiledArtifactOutput, readCompiledArtifactStatus,
  failCompiledArtifact, resolveCompiledArtifactStatus,
} from '../artifacts/compiled-artifact.js';

type Entry = {
  key: string; root: string; runtimeRoot?: string; config?: PreviewLaunchConfig; lastLaunch?: PreviewLaunchConfig;
  child?: ChildProcess; server?: Server; controller?: AbortController;
  childClosed?: Promise<void>;
  representativeRun?: string;
  previewConfigRegistered?: boolean;
  /** A task being deleted must not start a new preview behind the force-stop. */
  abandoned?: boolean;
  /**
   * An agent turn that is still working on this conversation's preview or
   * build. Failures are withheld while it is alive so the panel does not offer
   * a restart/recompile button for a problem the agent is already fixing.
   */
  attempt?: { runId?: string; awaitingUntil: number; startedAt: number };
  /** Failure withheld while `attempt` is alive; published once it expires. */
  heldPreviewFailure?: { error: string; output: string };
  heldBuildFailure?: { buildId: string; error: string };
  status: DeveloperToolsStatus; queue: Promise<unknown>;
};
const emptyStatus = (): DeveloperToolsStatus => ({
  preview: { state: 'stopped', url: null, pid: null, error: null, output: '', canRestart: false, generation: 0 }, build: null,
  artifactPresent: false,
});
// A fresh Vite dev server can spend over a minute loading its config and
// pre-bundling dependencies on Windows. Keep the wait bounded but generous.
const PREVIEW_START_TIMEOUT_MS = 5 * 60_000;
const MAX_STATIC_PREVIEWS = 64;
// A user-triggered prompt needs this long to reach an agent Run before the
// "no agent is working on it" fallback applies.
const AGENT_ATTEMPT_AWAIT_MS = 2 * 60_000;
// Even a very long agent turn must not keep a dead preview in "starting"
// forever; this is the outer bound of a withheld failure.
const AGENT_ATTEMPT_MAX_MS = 60 * 60_000;

/** Root attribution lets a task delete find commands that have no live entry yet. */
type TrackedCommandProcess = LoggedCommandProcess & { root: string; runtimeRoot?: string };
type TrackedBuildProcess = TrackedCommandProcess & {
  buildId: string;
  stopRequested: boolean;
};

/** Realpath containment also rejects task-relative symlinks escaping an imported workspace. */
export const developerToolsFile = compiledArtifactPath;

/**
 * Prompt-preview owns every documented preview recipe so agents do not need to
 * pass the launch command through a shell. Shell policy may reject
 * ``start --config-file`` even though status/prompt-preview are allowed.
 */
async function projectPreview(root: string, runtimeRoot?: string, inferStatic = false): Promise<PreviewLaunchConfig | undefined> {
  let file: string;
  try { file = await developerToolsFile(runtimeRoot ?? root, 'preview.config.json'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // Only an explicit preview action may infer a standalone launch. Never
      // displace a saved recipe, package runner, or linked working tree.
      if (!inferStatic || runtimeRoot) return undefined;
      const packageFile = await stat(path.join(root, 'package.json')).catch((cause) => {
        if (cause.code !== 'ENOENT') throw cause;
        return null;
      });
      if (packageFile) return undefined;
      const index = await developerToolsFile(root, 'index.html').catch(() => null);
      if (!index || !(await stat(index)).isFile()) return undefined;
      return staticLaunchConfig({ static: true });
    }
    throw error;
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > 64 * 1024) throw new Error('Expected a small preview.config.json file');
  const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (!raw || typeof raw !== 'object') return undefined;
  if (isStaticLaunchConfig(raw)) return staticLaunchConfig(raw);
  if (!isProcessLaunchConfig(raw)) return undefined;
  if (!['node', process.execPath].includes(raw.command) || !isStringArray(raw.args)) return undefined;
  const args = raw.args;
  const [bin] = args;
  const isVite = typeof bin === 'string' && bin.replaceAll('\\', '/').replace(/^\.\//, '') === viteEntry;
  if (!isVite) return processLaunchConfig(raw);
  const expected = new Map([['--host', '127.0.0.1'], ['--port', '{port}']]);
  let strict = false;
  for (let index = 1; index < args.length; index++) {
    const flag = args[index];
    if (flag === undefined) return processLaunchConfig(raw);
    if (isVite && flag === '--strictPort' && !strict) { strict = true; continue; }
    if (!expected.has(flag) || args[++index] !== expected.get(flag)) {
      return processLaunchConfig(raw);
    }
    expected.delete(flag);
  }
  if (isVite && expected.size) return processLaunchConfig(raw);
  const config = processLaunchConfig({ ...raw, command: 'node',
    args: [viteEntry, '--host', '127.0.0.1', '--port', '{port}', '--strictPort'] });
  const executionRoot = runtimeRoot ?? root;
  await developerToolsFile(executionRoot, config.cwd!);
  try {
    const entry = await developerToolsFile(executionRoot, path.join(config.cwd!, viteEntry));
    if (!(await stat(entry)).isFile()) throw new Error('Vite entry is not a file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Vite is not installed in the preview project. Install its dependencies and retry.');
    throw error;
  }
  return config;
}

function processLaunchConfig(value: ProcessPreviewLaunchConfig): ProcessPreviewLaunchConfig {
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

function staticLaunchConfig(value: StaticPreviewLaunchConfig): StaticPreviewLaunchConfig {
  if (!value || value.static !== true || 'command' in value || 'args' in value
    || value.cwd !== undefined && typeof value.cwd !== 'string'
    || value.path !== undefined && (typeof value.path !== 'string' || !value.path.startsWith('/') || value.path.startsWith('//'))
    || value.spa !== undefined && typeof value.spa !== 'boolean') {
    throw new Error('Expected {static:true,cwd?,path?,spa?} for the built-in static preview');
  }
  return { static: true, cwd: value.cwd ?? '.', path: value.path ?? '/',
    ...(value.spa === undefined ? {} : { spa: value.spa }) };
}

function isViteDevServerInvocation(command: string, args: readonly string[]): boolean {
  const commandBase = path.basename(command).toLowerCase();
  if (/^vite(?:\.(?:cmd|bat|ps1|exe))?$/.test(commandBase)) return !args.includes('build');
  if (!['node', 'node.exe'].includes(commandBase)) return false;
  const vitePath = args[0]?.replaceAll('\\', '/').replace(/^\.\//, '');
  return vitePath !== undefined && (vitePath === viteEntry || vitePath.endsWith(`/${viteEntry}`))
    && !args.includes('build');
}

function isStaticLaunchConfig(value: PreviewLaunchConfig): value is StaticPreviewLaunchConfig {
  return typeof value === 'object' && value !== null && 'static' in value;
}

function isProcessLaunchConfig(value: PreviewLaunchConfig): value is ProcessPreviewLaunchConfig {
  return typeof value === 'object' && value !== null && 'command' in value;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function normalizeLaunchConfig(value: PreviewLaunchConfig): PreviewLaunchConfig {
  return isStaticLaunchConfig(value) ? staticLaunchConfig(value) : processLaunchConfig(value);
}

/** Convert the retired npx serve recipe so old receipts restart on the built-in server. */
function migrateStaticServeConfig(value: PreviewLaunchConfig): PreviewLaunchConfig {
  if (isStaticLaunchConfig(value)) return value;
  if (!/^npx(?:\.(?:cmd|exe))?$/i.test(path.basename(value.command))
    || !value.args.some(arg => /^serve(?:@[^@\s]+)?$/.test(arg))) return value;
  return staticLaunchConfig({ static: true, cwd: value.cwd ?? '.', path: value.path ?? '/',
    ...(value.args.some(arg => arg === '-s' || arg === '--single') ? { spa: true } : {}) });
}

async function allocatePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate preview port');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

export function createDeveloperToolsService(
  db?: SqliteDb,
  observePage?: (url: string) => Promise<RepresentativePageObservation>,
  releaseRuntimeSync?: (runtimeRoot: string) => Promise<void>,
  listActiveRunIds?: (conversationId: string) => readonly string[],
  readPreviewResource?: (conversationId: string, root: string, file: string) => ReturnType<PreviewResourceReader>,
) {
  const entries = new Map<string, Entry>();
  const buildProcesses = new Map<string, TrackedBuildProcess>();
  const commandProcesses = new Map<string, Set<TrackedCommandProcess>>();
  const startedBuilds = new Map<string, string>();
  let closed = false;
  const entryFor = (key: string, root: string, runtimeRoot?: string) => {
    let entry = entries.get(key);
    if (!entry) {
      entry = { key, root, ...(runtimeRoot ? { runtimeRoot } : {}), status: emptyStatus(), queue: Promise.resolve() };
      const row = db?.prepare('SELECT config_json FROM managed_preview_launches WHERE conversation_id = ?')
        .get(key) as { config_json: string } | undefined;
      if (row) {
        const saved = migrateStaticServeConfig(normalizeLaunchConfig(JSON.parse(row.config_json)));
        // Older HTML cards saved a task-root static launch for the clicked
        // file. Do not bring it back as the project's default preview. An
        // explicit preview.config.json is still read by preparePreview.
        const pageLaunch = isStaticLaunchConfig(saved) && saved.cwd === '.' && saved.spa === undefined
          && /\.x?html?$/i.test(saved.path ?? '');
        if (!pageLaunch) {
          entry.config = entry.lastLaunch = saved;
          entry.status.preview.canRestart = true;
        }
      }
      entries.set(key, entry);
    }
    let filesContextChanged = false;
    if (entry.root !== root) {
      entry.root = root;
      filesContextChanged = true;
    }
    if (runtimeRoot && entry.runtimeRoot !== runtimeRoot) {
      entry.runtimeRoot = runtimeRoot;
      filesContextChanged = true;
    }
    if (filesContextChanged) delete entry.previewConfigRegistered;
    return entry;
  };
  const snapshot = (entry?: Entry): DeveloperToolsStatus => {
    const status = structuredClone(entry?.status ?? emptyStatus());
    if (status.preview.state !== 'running') delete status.preview.representativePage;
    return status;
  };
  const attemptActive = (entry: Entry): boolean => {
    const attempt = entry.attempt;
    // Withholding is only possible while agent Runs are observable; without
    // the observer every failure is published immediately, as before.
    if (!attempt || closed || !listActiveRunIds) return false;
    if (Date.now() - attempt.startedAt > AGENT_ATTEMPT_MAX_MS) return false;
    const active = listActiveRunIds(entry.key);
    if (attempt.runId) return active.includes(attempt.runId);
    return active.length > 0 || Date.now() < attempt.awaitingUntil;
  };
  const failPreview = (entry: Entry, error: string) => {
    if (attemptActive(entry)) {
      // Withheld: the panel keeps showing "starting" instead of a retry button.
      entry.heldPreviewFailure = { error, output: entry.status.preview.output };
      Object.assign(entry.status.preview, {
        state: 'starting', url: null, pid: null, error, canRestart: true,
      });
      return;
    }
    Object.assign(entry.status.preview, { state: 'failed', url: null, pid: null, error });
  };
  /**
   * Publish a withheld failure once nothing is working on it any more. Called
   * from status reads so the panel settles on its own instead of waiting for
   * the next user action.
   */
  const settle = async (entry: Entry): Promise<void> => {
    if (attemptActive(entry)) return;
    if (entry.heldPreviewFailure) {
      const held = entry.heldPreviewFailure;
      delete entry.heldPreviewFailure;
      if (entry.status.preview.state !== 'running') {
        Object.assign(entry.status.preview, { state: 'failed', url: null, pid: null, error: held.error });
      }
    }
    if (entry.heldBuildFailure && !buildProcesses.has(entry.key)) {
      const held = entry.heldBuildFailure;
      delete entry.heldBuildFailure;
      const runId = entry.status.build?.runId ?? entry.attempt?.runId;
      try {
        entry.status.build = await failCompiledArtifact(entry.root, entry.key, held.buildId, held.error, { restorePreparation: true });
      } catch {
        // The receipt moved on and is owned by a newer attempt.
        return;
      }
      if (db && runId) failPendingBuildResult(db, entry.key, runId, held.buildId, held.error);
    }
  };
  // A new lease continues the old one only while it is still live; otherwise
  // the hour-long ceiling would already be spent and failures would never be
  // withheld again.
  const leaseStartedAt = (entry: Entry, now: number): number =>
    entry.attempt && attemptActive(entry) ? entry.attempt.startedAt : now;
  const serial = <T>(entry: Entry, operation: () => Promise<T>): Promise<T> => {
    const next = entry.queue.catch(() => {}).then(operation);
    entry.queue = next;
    return next;
  };
  const registerPreviewConfig = async (root: string, runtimeRoot?: string): Promise<boolean> => {
    try {
      const executionRoot = runtimeRoot ?? root;
      const file = await developerToolsFile(executionRoot, 'preview.config.json');
      if (!(await stat(file)).isFile()) return false;
      await registerTaskTempFiles(root, ['preview.config.json']);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn('[developer-tools] Could not register preview.config.json:', error);
      }
      return false;
    }
  };
  const ensurePreviewConfigRegistered = async (entry: Entry): Promise<void> => {
    if (entry.previewConfigRegistered) return;
    if (await registerPreviewConfig(entry.root, entry.runtimeRoot)) entry.previewConfigRegistered = true;
  };
  /**
   * Helper files a managed process creates are recorded in the task manifest,
   * not copied into the task directory. Registration failure must never turn a
   * completed build or a started preview into a failure.
   */
  const registerProcessFiles = async (
    taskRoot: string,
    sourceRoot: string,
    before: ReadonlyMap<string, TaskProcessFileState> | null,
  ) => {
    if (!before) return;
    try {
      const created = await newTaskProcessFiles(sourceRoot, before);
      if (created.length) await registerTaskTempFiles(taskRoot, created);
    } catch (error) {
      console.warn('[developer-tools] Could not register generated process files:', error);
    }
  };

  /**
   * Stop a whole process tree with SIGTERM-then-SIGKILL escalation. It refuses
   * to report success while anything survives, so a caller that must not
   * orphan a process (a task delete) can abort instead of proceeding.
   */
  async function forceStopTree(rootPid: number, pids: number[], label: string): Promise<void> {
    // Detached POSIX groups retain children even if the launcher has already exited.
    if (process.platform !== 'win32') { try { process.kill(-rootPid, 'SIGTERM'); } catch { /* already exited */ } }
    const result = await stopProcesses(pids, { termGraceMs: 1500, killGraceMs: 1500 });
    if (result.remainingPids.length) throw new Error(`${label} did not stop`);
    if (process.platform !== 'win32') { try { process.kill(-rootPid, 'SIGKILL'); } catch { /* already exited */ } }
  }

  async function stopBuildProcess(key: string): Promise<boolean> {
    const tracked = buildProcesses.get(key);
    if (!tracked) return startedBuilds.delete(key);
    tracked.stopRequested = true;
    if (tracked.pid) {
      const pids = collectProcessTreePids(await listProcessSnapshots(), [tracked.pid]);
      await forceStopTree(tracked.pid, pids, 'Build processes');
    }
    await tracked.closed;
    if (buildProcesses.get(key) === tracked) buildProcesses.delete(key);
    startedBuilds.delete(key);
    return true;
  }
  /** Stop the conversation's non-build logged commands (dev servers, installs, ...). */
  async function stopLoggedCommands(key: string): Promise<void> {
    const running = commandProcesses.get(key);
    if (!running) return;
    const builds = new Set<LoggedCommandProcess>(buildProcesses.values());
    const failures: string[] = [];
    await Promise.all([...running].map(async tracked => {
      // A build command is stopped through stopBuildProcess, which also clears its receipt.
      if (builds.has(tracked)) return;
      if (!tracked.pid) return;
      try {
        const pids = collectProcessTreePids(await listProcessSnapshots(), [tracked.pid]);
        await forceStopTree(tracked.pid, pids, 'Command processes');
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        return;
      }
      await tracked.closed;
    }));
    if (failures.length) throw new Error([...new Set(failures)].join('; '));
  }
  async function stopOwned(entry: Entry) {
    entry.status.preview.state = 'stopping';
    delete entry.status.preview.representativePage;
    delete entry.heldPreviewFailure;
    entry.controller?.abort();
    const server = entry.server;
    if (server) {
      delete entry.server;
      await closeStaticPreviewServer(server);
    }
    const child = entry.child;
    if (child?.pid) {
      const alive = child.exitCode === null && child.signalCode === null;
      const pids = collectProcessTreePids(await listProcessSnapshots(), [child.pid])
        .filter(pid => alive || pid !== child.pid);
      await forceStopTree(child.pid, pids, 'Preview processes');
    }
    await entry.childClosed;
    delete entry.child;
    delete entry.childClosed;
    Object.assign(entry.status.preview, { state: 'stopped', pid: null, url: null, error: null });
  }
  async function startStaticOwned(entry: Entry, config: StaticPreviewLaunchConfig, cwd: string) {
    if ([...entries.values()].filter(item => item.server).length >= MAX_STATIC_PREVIEWS) {
      throw new Error(`Cannot start more than ${MAX_STATIC_PREVIEWS} static previews; stop an existing preview first`);
    }
    const controller = new AbortController();
    entry.config = config; entry.controller = controller;
    Object.assign(entry.status.preview, { state: 'starting', url: null, pid: null, error: null, output: '', canRestart: true,
      generation: entry.status.preview.generation + 1, ownership: 'managed', instanceId: randomUUID() });
    try {
      // A Git runner serves the page, but registered resources belong to the
      // task that launched this preview. Recheck its access on every request.
      const taskRoot = entry.root;
      const preview = await startStaticPreviewServer({
        root: cwd, spa: config.spa === true,
        legacyGitResources: Boolean(entry.runtimeRoot) && config.cwd === '.',
        ...(config.cwd === '.' && readPreviewResource
          ? { readResource: (file: string) => readPreviewResource(entry.key, taskRoot, file) } : {}),
      });
      entry.server = preview.server;
      controller.signal.throwIfAborted();
      const url = new URL(config.path!, preview.origin);
      if (url.origin !== preview.origin) throw new Error('Preview path must stay on its allocated local origin');
      const response = await fetch(url, {
        redirect: 'manual', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      });
      await response.body?.cancel();
      if (response.status < 200 || response.status >= 400) {
        throw new Error(`Static preview is not HTTP-ready (${response.status})`);
      }
      controller.signal.throwIfAborted();
      // Persist the effective SPA mode so a new, explicit static launch
      // cannot be mistaken for an old automatic HTML card receipt.
      db?.prepare('INSERT OR REPLACE INTO managed_preview_launches (conversation_id, task_root, config_json) VALUES (?, ?, ?)')
        .run(entry.key, entry.root, JSON.stringify({ ...config, spa: config.spa === true }));
      entry.lastLaunch = config;
      Object.assign(entry.status.preview, { state: 'running', url: url.href });
      return snapshot(entry);
    } catch (error) {
      const failure = controller.signal.aborted ? controller.signal.reason : error;
      const message = failure instanceof Error ? failure.message : String(failure);
      await stopOwned(entry);
      failPreview(entry, message);
      return snapshot(entry);
    }
  }
  async function startOwned(entry: Entry, raw: PreviewLaunchConfig) {
    if (closed) throw new Error('Daemon is shutting down');
    if (entry.abandoned) throw new Error('Task is being deleted');
    delete entry.heldPreviewFailure;
    await ensurePreviewConfigRegistered(entry);
    const config = normalizeLaunchConfig(raw), cwd = await developerToolsFile(entry.runtimeRoot ?? entry.root, config.cwd!);
    if (!(await stat(cwd)).isDirectory()) throw new Error('Preview cwd must be a directory');
    if (entry.child || entry.server) await stopOwned(entry);
    delete entry.status.preview.representativePage;
    if (isStaticLaunchConfig(config)) return startStaticOwned(entry, config, cwd);
    const executionRoot = entry.runtimeRoot ?? entry.root;
    const processFilesBefore = await snapshotTaskProcessFiles(executionRoot).catch(() => null);
    const port = await allocatePort(), origin = `http://127.0.0.1:${port}`;
    const url = new URL(config.path!, origin);
    if (url.origin !== origin) throw new Error('Preview path must stay on its allocated local origin');
    const controller = new AbortController();
    entry.config = config; entry.controller = controller;
    Object.assign(entry.status.preview, { state: 'starting', url: null, pid: null, error: null, output: '', canRestart: true,
      generation: entry.status.preview.generation + 1, ownership: 'managed', instanceId: randomUUID() });
    // Engineering tools receive normal OS/toolchain inputs, never daemon credentials.
    const env = withNodeRuntimeEnv(Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/^(?:OD_|VELA_|AMR_|CODEX_|CLAUDE_|OPENAI_|ANTHROPIC_)/i.test(name)
      && !/(?:TOKEN|SECRET|COOKIE|PASSWORD|API_KEY)/i.test(name))));
    const args = config.args.map(arg => arg.replaceAll('{port}', String(port)));
    // A packaged daemon runs on Electron-as-Node, whose bundled Node cannot
    // read `package.json` past the Windows MAX_PATH limit; run the toolchain
    // on the official Node build instead. `isVite` below still reads the
    // authored `config.command`.
    const command = resolveNodeCommand(config.command);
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
      failPreview(entry, message);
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
        failPreview(entry, message);
      }).catch(error => { entry.status.preview.error = String(error); });
    });
    const deadline = Date.now() + PREVIEW_START_TIMEOUT_MS;
    const readinessSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(PREVIEW_START_TIMEOUT_MS)]);
    try {
      const isVite = config.command === 'node' && config.args[0] === viteEntry;
      while (Date.now() < deadline) {
        controller.signal.throwIfAborted();
        let response: Response | undefined;
        try {
          const signal = isVite ? readinessSignal : AbortSignal.any([readinessSignal, AbortSignal.timeout(1500)]);
          response = await fetch(url, { redirect: 'manual', signal });
        } catch { controller.signal.throwIfAborted(); }
        if (response?.ok && isVite && response.headers.get('content-type')?.includes('text/html')) {
          await verifyViteEntryModules(response, readinessSignal);
        } else await response?.body?.cancel();
        // Redirects stay the browser's responsibility; 4xx/5xx do not mean ready.
        if (response && response.status >= 200 && response.status < 400) {
          controller.signal.throwIfAborted();
          db?.prepare('INSERT OR REPLACE INTO managed_preview_launches (conversation_id, task_root, config_json) VALUES (?, ?, ?)')
            .run(entry.key, entry.root, JSON.stringify(config));
          entry.lastLaunch = config;
          Object.assign(entry.status.preview, { state: 'running', url: url.href });
          return snapshot(entry);
        }
        await delay(250, undefined, { signal: controller.signal });
      }
      throw new Error(`Preview did not become HTTP-ready within ${PREVIEW_START_TIMEOUT_MS / 60_000} minutes`);
    } catch (error) {
      const failure = controller.signal.aborted ? controller.signal.reason
        : readinessSignal.aborted ? new Error(`Preview did not become HTTP-ready within ${PREVIEW_START_TIMEOUT_MS / 60_000} minutes`)
        : error;
      const message = failure instanceof Error ? failure.message : String(failure);
      await stopOwned(entry);
      failPreview(entry, message);
      return snapshot(entry);
    } finally {
      await registerProcessFiles(entry.root, executionRoot, processFilesBefore);
    }
  }
  return {
    /** A user asked for this action; hold failures until an agent Run picks it up. */
    expectAgentAttempt(key: string, root: string) {
      const entry = entryFor(key, root);
      const now = Date.now();
      entry.attempt = { awaitingUntil: now + AGENT_ATTEMPT_AWAIT_MS, startedAt: leaseStartedAt(entry, now) };
    },
    /** Bind the lease to the agent Run that is actively working on this conversation. */
    noteAgentAttempt(key: string, root: string, runId: string) {
      const entry = entryFor(key, root);
      const now = Date.now();
      entry.attempt = { runId, awaitingUntil: now + AGENT_ATTEMPT_AWAIT_MS, startedAt: leaseStartedAt(entry, now) };
    },
    /** The user took over: settle withheld failures immediately. */
    async clearAgentAttempt(key: string, root: string) {
      const entry = entryFor(key, root);
      delete entry.attempt;
      await settle(entry);
    },
    /** The compile error withheld from the panel while the agent is still working. */
    heldBuildFailure(key: string, root: string): { buildId: string; error: string } | undefined {
      const held = entryFor(key, root).heldBuildFailure;
      return held ? { ...held } : undefined;
    },
    expectRepresentativePage(key: string, root: string, runId: string) {
      const entry = entryFor(key, root);
      if (entry.representativeRun !== runId) delete entry.status.preview.representativePage;
      entry.representativeRun = runId;
    },
    async observeExpectedPage(key: string, root: string, runId: string, launched: DeveloperToolsStatus, retryUnverified = false) {
      const entry = entryFor(key, root);
      if (entry.representativeRun !== runId || !observePage) {
        delete launched.preview.representativePage;
        return launched;
      }
      const previous = entry.status.preview.representativePage;
      return serial(entry, async () => {
        const live = entry.status.preview;
        const matches = () => entry.representativeRun === runId && live.state === 'running' && !!live.url
          && live.url === launched.preview.url && live.instanceId === launched.preview.instanceId && live.generation === launched.preview.generation;
        if (matches() && live.url && (!live.representativePage || (retryUnverified && previous === live.representativePage && previous.state !== 'observed'))) {
          const result = await observePage(live.url);
          if (matches()) live.representativePage = { ...result, runId };
        }
        const status = snapshot(entry);
        if (!matches()) {
          delete status.preview.representativePage;
          Object.assign(status.preview, { state: 'stopped', url: null, canRestart: false });
        }
        return status;
      });
    },
    preparePreview(key: string, root: string, runtimeRoot?: string) {
      const entry = entryFor(key, root, runtimeRoot);
      return serial(entry, async () => {
        await settle(entry);
        let attemptedProjectConfig = false;
        const state = entry.status.preview.state;
        const live = Boolean(entry.child || entry.server);
        // The config on disk wins over the recorded launch so an agent that
        // repaired preview.config.json simply retries. A recorded launch that
        // failed to restart without a config on disk is reported, not retried
        // blind: the same deterministic failure would only burn the start
        // timeout again.
        if (!live && state !== 'running' && entry.status.preview.ownership !== 'external') {
          try {
            const projectConfig = await projectPreview(root, runtimeRoot, !entry.lastLaunch && !entry.runtimeRoot);
            const retry = state === 'stopped' || Boolean(entry.heldPreviewFailure) || projectConfig !== undefined;
            attemptedProjectConfig = projectConfig !== undefined;
            if (retry) {
              await ensurePreviewConfigRegistered(entry);
              const config = projectConfig ?? entry.lastLaunch;
              if (config) await startOwned(entry, config);
              else attemptedProjectConfig = false;
            }
          }
          catch (error) {
            failPreview(entry, error instanceof Error ? error.message : String(error));
          }
        }
        return { status: snapshot(entry), config: entry.config, attemptedProjectConfig };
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
    previewStatus(key: string, root: string) {
      return { ...entryFor(key, root).status.preview };
    },
    async registerPreviewFile(
      key: string,
      root: string,
      runtimeRoot: string | undefined,
      relativePath: string,
    ) {
      const normalized = normalizeTaskProcessFileCandidate(relativePath);
      if (!normalized) return;
      try {
        const file = await developerToolsFile(runtimeRoot ?? root, normalized);
        if (!(await readTaskProcessFileState(file))) return;
        const isPreviewConfig = path.posix.basename(normalized) === 'preview.config.json';
        if (!isPreviewConfig && !(await isGeneratedTaskProcessFile(file))) return;
        await registerTaskTempFiles(root, [normalized]);
        if (isPreviewConfig && normalized === 'preview.config.json') {
          entryFor(key, root, runtimeRoot).previewConfigRegistered = true;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          console.warn('[developer-tools] Could not register preview file:', relativePath, error);
        }
      }
    },
    async status(key: string, root: string, runtimeRoot?: string) {
      const entry = entryFor(key, root, runtimeRoot);
      await ensurePreviewConfigRegistered(entry);
      await settle(entry);
      const artifact = await readCompiledArtifactStatus(root, key, runtimeRoot, {
        holdBuilding: attemptActive(entry),
      });
      entry.status.build = artifact.build;
      entry.status.artifactPresent = artifact.artifactPresent;
      entry.status.artifactFile = artifact.artifactFile;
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
    async beginBuild(
      key: string,
      root: string,
      input?: { file: string; sourceFile: string; buildId?: string; runId?: string; volatile?: readonly string[] },
      sourceRoot?: string,
    ) {
      const entry = entryFor(key, root, sourceRoot);
      entry.status.build = await beginCompiledArtifact(root, key, input, sourceRoot);
      startedBuilds.delete(key);
      delete entry.heldBuildFailure;
      return snapshot(entry);
    },
    async setBuildOutput(key: string, root: string, buildId: string, file: string, sourceRoot?: string) {
      const entry = entryFor(key, root, sourceRoot);
      entry.status.build = await declareCompiledArtifactOutput(root, key, buildId, file, sourceRoot);
      return snapshot(entry);
    },
    async runLogged(
      key: string,
      root: string,
      input: { command: string; args: string[]; cwd: string; scope: TaskCommandLogScope; buildId?: string },
      runtimeRoot?: string,
    ): Promise<{ status: DeveloperToolsStatus; run: TaskCommandRunResult }> {
      if (closed) throw new Error('Daemon is shutting down');
      const command = input.command;
      const args = input.args;
      if (!command || command.includes('\0') || command.length > 32_768
        || !Array.isArray(args) || args.length > 128
        || args.some(arg => typeof arg !== 'string' || arg.includes('\0') || arg.length > 32_768)) {
        throw new Error('Expected a command and separate arguments');
      }
      if (buildProcesses.has(key)) throw new Error('Only one daemon-owned build command can run for this conversation');
      const buildId = input.buildId?.trim();
      if (buildId) {
        const currentBuild = await resolveCompiledArtifactStatus(root, key, runtimeRoot);
        if (currentBuild?.id !== buildId || currentBuild.status !== 'building') {
          throw new Error('No matching pending build; run prompt-build before compiling');
        }
        if (isViteDevServerInvocation(command, args)) {
          throw new Error('Vite without build starts the dev server; use run-logged -- <vite entry> build ...');
        }
      }
      let tracked: TrackedBuildProcess | undefined;
      let result: TaskCommandRunResult | undefined;
      const entry = entryFor(key, root, runtimeRoot);
      const executionRoot = runtimeRoot ?? input.scope.runtimeRoot ?? root;
      const processFilesBefore = await snapshotTaskProcessFiles(executionRoot).catch(() => null);
      try {
        result = await runTaskCommandWithLogs({
          command, args, cwd: input.cwd, scope: input.scope,
          onSpawn: child => {
            const attribution = { root, ...(runtimeRoot ? { runtimeRoot } : {}) };
            let commandProcess: TrackedCommandProcess;
            if (buildId) {
              const build: TrackedBuildProcess = { ...child, ...attribution, buildId, stopRequested: false };
              tracked = build;
              commandProcess = build;
            } else {
              commandProcess = { ...child, ...attribution };
            }
            const running = commandProcesses.get(key) ?? new Set<TrackedCommandProcess>();
            commandProcesses.set(key, running);
            running.add(commandProcess);
            void child.closed.then(() => {
              if (running.delete(commandProcess) && running.size === 0 && commandProcesses.get(key) === running) {
                commandProcesses.delete(key);
              }
            });
            if (!buildId) return;
            buildProcesses.set(key, tracked!);
            startedBuilds.set(key, buildId);
            if (entry.heldBuildFailure?.buildId === buildId) delete entry.heldBuildFailure;
          },
        });
      } finally {
        if (tracked && buildProcesses.get(key) === tracked) {
          buildProcesses.delete(key);
          // A failed command may be retried in this Run. Keep it as a fallback
          // until a retry starts or the agent reports a more specific error.
          if (!tracked.stopRequested && startedBuilds.get(key) === tracked.buildId && result?.exitCode !== 0) {
            startedBuilds.delete(key);
            const error = !result || result.launchError ? 'Build command could not run. Check the command logs.'
              : result.signal ? `Build command terminated by ${result.signal}.`
              : `Build command exited with code ${result.exitCode}. Check the command logs.`;
            entry.heldBuildFailure = { buildId: tracked.buildId, error };
            await settle(entry);
          }
        }
        await registerProcessFiles(root, executionRoot, processFilesBefore);
      }
      return { status: snapshot(entry), run: result };
    },
    attach(key: string, root: string, rawUrl: string) {
      const entry = entryFor(key, root);
      return serial(entry, async () => {
        const url = new URL(rawUrl);
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
          || !url.port || url.username || url.password) throw new Error('Expected a local HTTP preview URL with an explicit port');
        if (entry.child || entry.server) {
          if (entry.status.preview.url === url.href) return snapshot(entry);
          throw new Error('Stop the managed preview before attaching another service');
        }
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        if (response.status < 200 || response.status >= 400) throw new Error(`Preview is not HTTP-ready (${response.status})`);
        if (entry.status.preview.ownership === 'external' && entry.status.preview.state === 'running' && entry.status.preview.url === url.href) return snapshot(entry);
        delete entry.config;
        delete entry.lastLaunch;
        delete entry.status.preview.representativePage;
        db?.prepare('DELETE FROM managed_preview_launches WHERE conversation_id = ?').run(key);
        Object.assign(entry.status.preview, { state: 'running', url: url.href, pid: null, error: null, output: '',
          ownership: 'external', canRestart: false, generation: entry.status.preview.generation + 1, instanceId: randomUUID() });
        return snapshot(entry);
      });
    },
    start(key: string, root: string, config: PreviewLaunchConfig, runtimeRoot?: string) {
      const entry = entryFor(key, root, runtimeRoot);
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
    restart(key: string, root: string, instanceId?: string, runtimeRoot?: string) {
      const entry = entryFor(key, root, runtimeRoot);
      if (instanceId && instanceId !== entry.status.preview.instanceId) return Promise.reject(new Error('Preview instance changed; refresh before controlling it'));
      entry.controller?.abort(new Error('Preview restarted'));
      return serial(entry, async () => {
        if (instanceId && instanceId !== entry.status.preview.instanceId) throw new Error('Preview instance changed');
        if (!entry.config) throw new Error('No managed preview configuration; ask AI to start preview first');
        await stopOwned(entry); return startOwned(entry, entry.config);
      });
    },
    async completeBuild(
      key: string,
      root: string,
      file: string,
      buildId: string,
      sourceFile?: string,
      recipe?: BuildRecipe,
      sourceRoot?: string,
      runId?: string,
    ) {
      const entry = entryFor(key, root, sourceRoot);
      entry.status.build = await completeCompiledArtifact(root, key, buildId, file, sourceFile, recipe, sourceRoot, { runId });
      if (startedBuilds.get(key) === buildId) startedBuilds.delete(key);
      if (entry.heldBuildFailure?.buildId === buildId) delete entry.heldBuildFailure;
      return snapshot(entry);
    },
    async failBuild(key: string, root: string, buildId: string, error: string) {
      const entry = entryFor(key, root);
      if (startedBuilds.get(key) === buildId) startedBuilds.delete(key);
      // The agent is still working on this build: keep the panel in
      // "compiling" instead of offering a recompile for a known problem.
      if (attemptActive(entry)) {
        entry.heldBuildFailure = { buildId, error };
        return snapshot(entry);
      }
      entry.status.build = await failCompiledArtifact(root, key, buildId, error);
      return snapshot(entry);
    },
    /**
      * Release a Git runtime runner before the daemon recreates it. Managed
      * previews are stopped; a daemon-owned build cannot be stopped, so a
      * running build blocks recreation until its result is reported.
      */
    async releaseRuntimeRoot(runtimeRoot: string) {
      const matches = [...entries.values()].filter(entry => entry.runtimeRoot
        && (process.platform === 'win32'
          ? path.resolve(entry.runtimeRoot).toLowerCase() === path.resolve(runtimeRoot).toLowerCase()
          : path.resolve(entry.runtimeRoot) === path.resolve(runtimeRoot)))
      if (matches.some(entry => entry.status.build?.status === 'building')) {
        throw new Error('Cannot rebuild the Git runtime runner while a build is running; report the build result first');
      }
      await releaseRuntimeSync?.(runtimeRoot);
      for (const entry of matches) {
        if (entry.status.preview.ownership === 'external') continue;
        await serial(entry, async () => {
          if (entry.child || entry.server) await stopOwned(entry);
        });
      }
    },
    /** An explicit stop ends the current build even when its command has not started. */
    async abandonBuild(key: string, root: string, reason: string) {
      const entry = entryFor(key, root);
      delete entry.heldBuildFailure;
      entry.status.build = await abandonCompiledArtifact(root, key, reason);
      return snapshot(entry);
    },
    /**
     * A stopped conversation run may withdraw its unclaimed preparation or
     * retire an unstarted or failed build. Live commands and successful exits
     * awaiting registration remain protected.
     */
    async abandonBuildIfNotStarted(
      key: string,
      root: string,
      reason: string,
      owner: { runId?: string; allowUnowned?: boolean },
    ) {
      if (buildProcesses.has(key) || startedBuilds.has(key)) return snapshot(entryFor(key, root));
      const entry = entryFor(key, root);
      const failure = entry.heldBuildFailure;
      entry.status.build = await abandonCompiledArtifact(root, key, reason, { ...owner, failure });
      if (failure && entry.heldBuildFailure === failure
        && (entry.status.build?.id !== failure.buildId || entry.status.build.status !== 'building')) {
        delete entry.heldBuildFailure;
        if (db && owner.runId) failPendingBuildResult(db, key, owner.runId, failure.buildId, failure.error);
      }
      return snapshot(entry);
    },
    stopBuildProcess(key: string) {
      return stopBuildProcess(key);
    },
    /**
     * Force-stop everything this service still runs for a task that is about
     * to be deleted: managed previews, daemon-owned build commands, and any
     * other logged command. Unlike `releaseRuntimeRoot` it never refuses while
     * a build is running — a delete must be able to take a compiling task
     * down. It rejects only when a process survives SIGKILL, so the caller can
     * refuse to delete a task whose processes it cannot stop. A preview
     * attached to an external service is left alone: the daemon does not own
     * that process.
     */
    async stopForTask(input: { conversationIds: readonly string[]; root?: string; runtimeRoot?: string }) {
      const samePath = (left: string | undefined, right: string | undefined) => {
        if (!left || !right) return false;
        const resolvedLeft = path.resolve(left), resolvedRight = path.resolve(right);
        return process.platform === 'win32'
          ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
          : resolvedLeft === resolvedRight;
      };
      const ownsPath = (root: string | undefined, runtimeRoot: string | undefined) =>
        samePath(root, input.root) || samePath(runtimeRoot, input.runtimeRoot);
      const keys = new Set<string>(input.conversationIds);
      for (const entry of entries.values()) {
        if (ownsPath(entry.root, entry.runtimeRoot)) keys.add(entry.key);
      }
      for (const [key, running] of commandProcesses) {
        if ([...running].some(tracked => ownsPath(tracked.root, tracked.runtimeRoot))) keys.add(key);
      }
      const failures: string[] = [];
      for (const key of keys) {
        const entry = entries.get(key);
        if (entry) entry.abandoned = true;
        // An in-flight start would otherwise keep polling for HTTP readiness.
        entry?.controller?.abort(new Error('Task deleted'));
        const results = await Promise.allSettled([
          stopBuildProcess(key),
          stopLoggedCommands(key),
          entry ? serial(entry, async () => {
            if (entry.status.preview.ownership === 'external' || (!entry.child && !entry.server)) return;
            await stopOwned(entry);
          }) : Promise.resolve(),
        ]);
        const failed = results.flatMap(result => result.status === 'rejected'
          ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
          : []);
        if (failed.length) {
          if (entry) entry.abandoned = false;
          failures.push(...failed);
          continue;
        }
        entries.delete(key);
        startedBuilds.delete(key);
      }
      if (failures.length) throw new Error(`Task processes did not stop: ${[...new Set(failures)].join('; ')}`);
    },
    async shutdown() {
      closed = true;
      await Promise.allSettled([...buildProcesses.keys()].map(key => stopBuildProcess(key)));
      await Promise.allSettled([...commandProcesses.keys()].map(key => stopLoggedCommands(key)));
      for (const entry of entries.values()) entry.controller?.abort(new Error('Daemon stopped'));
      await Promise.allSettled([...entries.values()].map(entry => serial(entry, () => stopOwned(entry))));
      entries.clear();
    },
  };
}

export type DeveloperToolsService = ReturnType<typeof createDeveloperToolsService>;
