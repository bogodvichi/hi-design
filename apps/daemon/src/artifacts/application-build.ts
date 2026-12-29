import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { collectProcessTreePids, createCommandInvocation, createPackageManagerInvocation, listProcessSnapshots, stopProcesses } from '@open-design/platform';
import type { TaskDependencyBinding } from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';
import { resolveNodeCommand, withNodeRuntimeEnv } from '../node-bin.js';
import { TaskDependencyError } from './task-dependencies.js';
import { ensureApplicationPackageManager } from './application-toolchain.js';
import { sparseApplicationInputs } from './application-sparse-inputs.js';

export const APPLICATION_BUILD_RECEIPT = 'od-build.json';
interface BuildFile { path: string; size: number; sha256: string }
interface Receipt { schema: 'open-design.application-build.v1'; input: string; files: BuildFile[] }
interface BuildResult { root: string; entry: string; html: string; requiresDocumentUrl: true }
interface BuildInput {
  taskRoot: string;
  appRoot: string;
  entry: string;
  dependencies: readonly TaskDependencyBinding[];
  signal?: AbortSignal;
  allowCompile?: boolean;
  /** Only the preview route for a managed Git worktree opts into sparse input recovery. */
  sparseGit?: boolean;
  /** Compiler seam; production uses the task's own Vite and platform toolchain. */
  build?: (input: { cwd: string; outDir: string; signal: AbortSignal }) => Promise<void>;
}
interface Work { taskRoot: string; controller: AbortController; readers: number; promise: Promise<string>; settled: boolean }
const pending = new Map<string, Work>();
const queues = new Map<string, Promise<unknown>>();
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const changed = () => new TaskDependencyError('PREVIEW_SOURCE_CHANGED', 'Application source changed during preparation; retry the current version');

export async function shutdownApplicationBuilds(projectsRoot: string): Promise<void> {
  const root = await realpath(projectsRoot).catch(() => path.resolve(projectsRoot));
  const owned = [...pending.values()].filter(work => work.taskRoot.startsWith(root + path.sep));
  for (const work of owned) work.controller.abort(new DOMException('Daemon stopped', 'AbortError'));
  await Promise.allSettled(owned.map(work => work.promise));
}

/**
 * Force-stop the in-flight application builds of one task root — or of any
 * directory inside it, so a Git runtime runner is covered as well. The build
 * step kills its process tree on abort and only settles after the child has
 * exited, so awaiting here guarantees nothing is still compiling.
 */
export async function abortApplicationBuilds(taskRoot: string): Promise<void> {
  const root = await realpath(taskRoot).catch(() => path.resolve(taskRoot));
  const fold = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const owned = [...pending.values()].filter(work => {
    const task = fold(work.taskRoot);
    return task === fold(root) || task.startsWith(fold(root) + path.sep);
  });
  for (const work of owned) work.controller.abort(new DOMException('Task deleted', 'AbortError'));
  await Promise.allSettled(owned.map(work => work.promise));
}

function sourceBytes(name: string, content: Buffer): Buffer {
  if (!/\.html?$/i.test(name)) return content;
  const html = load(content.toString('utf8'));
  html('script#od-manual-edit-runtime-overrides,style[data-od-manual-edit-runtime-overrides],script#od-manual-edit-runtime-apply').remove();
  return Buffer.from(html.html());
}

function safeRelative(name: string): void {
  if (!name || path.posix.isAbsolute(name) || name.includes('\\') || name.includes('\0')
    || name.split('/').some(part => !part || part === '..' || part === '.')) throw new Error('Invalid application path');
}

/** Inventory only the recognized application's inputs, never Skill knowledge or installed packages. */
async function inventory(root: string, source: boolean): Promise<BuildFile[]> {
  const files: BuildFile[] = [];
  let bytes = 0;
  async function walk(dir: string, prefix: string) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (source && (entry.name.startsWith('.') && !/^\.env(?:\.|$)/.test(entry.name)
        || entry.name.endsWith('.artifact.json')
        || (entry.isDirectory() || entry.isSymbolicLink())
          && (isIgnoredProjectDirName(entry.name) || (!prefix && entry.name === 'dist')))) continue;
      if (!source && entry.name === APPLICATION_BUILD_RECEIPT && !prefix) continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name), info = await lstat(full);
      if (info.isSymbolicLink()) throw new TaskDependencyError('PREVIEW_BUILD_UNSAFE', 'Application inputs and outputs must not contain links');
      if (info.isDirectory()) { await walk(full, name); continue; }
      if (!info.isFile()) throw new Error('Application inputs must be regular files');
      bytes += info.size;
      if (files.length >= 10_000 || bytes > 256 * 1024 * 1024) throw new Error('Application preparation exceeds its file budget');
      let content: Buffer = await readFile(full);
      if (source) content = sourceBytes(name, content);
      files.push({ path: name, size: content.length, sha256: digest(content) });
    }
  }
  await walk(root, '');
  return files;
}

/** Freeze deliverable source at the exact compiled version before transfer starts. */
export async function captureApplicationBuildSources(input: Pick<BuildInput, 'taskRoot' | 'appRoot' | 'dependencies'>,
  root: string): Promise<Map<string, Buffer>> {
  const app = path.join(input.taskRoot, input.appRoot), files = await inventory(app, true);
  const version = digest(JSON.stringify([files, input.dependencies.map(binding => [binding.root, binding.digest])]));
  if (path.posix.basename(root) !== version) throw changed();
  const captured = new Map<string, Buffer>();
  for (const file of files) {
    const bytes = await readFile(path.join(app, file.path)), normalized = sourceBytes(file.path, bytes);
    if (normalized.length !== file.size || digest(normalized) !== file.sha256) throw changed();
    if (!file.path.split('/').some(part => part.startsWith('.'))) captured.set(path.posix.join(input.appRoot, file.path), bytes);
  }
  return captured;
}

async function buildInputs(input: BuildInput, task: string, app: string, signal?: AbortSignal) {
  const files = await inventory(app, true);
  const extra = input.sparseGit
    ? await sparseApplicationInputs(task, app, input.entry, files, signal)
    : new Map<string, Buffer>();
  const sources = [...files];
  for (const [name, bytes] of extra) sources.push({ path: name, size: bytes.length, sha256: digest(bytes) });
  const version = digest(JSON.stringify([sources, input.dependencies.map(binding => [binding.root, binding.digest])]));
  return { version, files, extra };
}

async function copyBuildInputs(app: string, cwd: string, inputs: Awaited<ReturnType<typeof buildInputs>>, signal: AbortSignal) {
  for (const file of inputs.files) {
    signal.throwIfAborted();
    const source = path.join(app, file.path), target = path.join(cwd, file.path);
    if (await realpath(source) !== source) throw changed();
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
  }
  for (const [name, bytes] of inputs.extra) {
    const target = path.join(cwd, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx' });
  }
}

async function validOutput(dir: string, input: string, entry: string): Promise<boolean> {
  try {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) return false;
    const receipt: Receipt = JSON.parse(await readFile(path.join(dir, APPLICATION_BUILD_RECEIPT), 'utf8'));
    if (!receipt || receipt.schema !== 'open-design.application-build.v1' || receipt.input !== input || !Array.isArray(receipt.files)
      || !receipt.files.some(file => file?.path === entry)) return false;
    return JSON.stringify(receipt.files) === JSON.stringify(await inventory(dir, false));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return false;
    throw error;
  }
}

/** A Shell can change task files, so every served build file retains its byte witness. */
export async function verifyApplicationBuildBytes(taskRoot: string, name: string, bytes: Buffer): Promise<void> {
  const match = /^(.*?)(?:^|\/)\.od-preview\/([a-f0-9]{64})\/(.+)$/.exec(name);
  if (!match) {
    if (name.split('/').includes('.od-preview')) throw new TaskDependencyError('PREVIEW_BUILD_UNSAFE', 'Incomplete application snapshots are not readable');
    return;
  }
  const relativeRoot = path.posix.join(match[1] || '.', '.od-preview', match[2]!);
  const receipt: Receipt = JSON.parse(await readFile(path.join(taskRoot, relativeRoot, APPLICATION_BUILD_RECEIPT), 'utf8'));
  const file = receipt.files.find(file => file.path === match[3]);
  if (receipt.schema !== 'open-design.application-build.v1' || receipt.input !== match[2]
    || !file || bytes.length !== file.size || digest(bytes) !== file.sha256) {
    throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Application build bytes no longer match this version');
  }
}

export async function runApplicationBuildStep(command: string, args: string[], cwd: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // Build tools never inherit the daemon's API credentials or runtime authority.
  const env = withNodeRuntimeEnv(Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:OD_|VELA_|AMR_|CODEX_|CLAUDE_|OPENAI_|ANTHROPIC_)/i.test(key)
    && !/(?:TOKEN|SECRET|COOKIE|PASSWORD|API_KEY)/i.test(key))));
  // `createCommandInvocation` / `createPackageManagerInvocation` may hand back a
  // `cmd.exe /d /s /c "<line>"` shim for `.cmd`/`.bat` package managers. That
  // shape only survives spawn with verbatim arguments.
  const cmdShim = process.platform === 'win32' && /^(?:cmd|command)\.exe$/i.test(path.basename(command));
  await new Promise<void>((resolve, reject) => {
    // A packaged daemon runs on Electron-as-Node, whose bundled Node cannot
    // read `package.json` past the Windows MAX_PATH limit; the build toolchain
    // must run on the official Node build instead.
    const child = spawn(resolveNodeCommand(command), args, {
      cwd, env, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32',
      ...(cmdShim ? { windowsVerbatimArguments: true } : {}),
    });
    let diagnostic = '';
    let stopping = Promise.resolve();
    child.stderr?.on('data', bytes => { diagnostic = (diagnostic + String(bytes)).slice(-4096); });
    const stop = () => {
      if (child.pid && process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }
      else if (child.pid) {
        stopping = listProcessSnapshots().then(processes => stopProcesses(collectProcessTreePids(processes, [child.pid])))
          .then(() => {}).catch(() => { child.kill('SIGKILL'); });
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', error => { signal.removeEventListener('abort', stop); reject(error); });
    child.once('exit', async code => {
      await stopping;
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new TaskDependencyError('PREVIEW_BUILD_FAILED', `Application preparation failed (${code}): ${diagnostic}`));
    });
    if (signal.aborted) stop();
  });
}

async function compile({ cwd, outDir, signal, toolchainRoot, sourceRoot }: { cwd: string; outDir: string; signal: AbortSignal; toolchainRoot: string; sourceRoot: string }): Promise<void> {
  const installing = path.join(cwd, '.od-preview', 'install-pending');
  const resolveVite = async () => {
    const manifest = path.join(cwd, 'node_modules/vite/package.json');
    const pkg = JSON.parse(await readFile(manifest, 'utf8'));
    return path.resolve(path.dirname(manifest), typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.vite);
  };
  let vite: string;
  try {
    if (await lstat(installing).then(() => true, () => false)) throw Object.assign(new Error('Interrupted dependency preparation'), { code: 'ENOENT' });
    vite = await resolveVite();
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const lock = await lstat(path.join(cwd, 'pnpm-lock.yaml')).then(() => true, () => false);
    const npmLock = !lock && await lstat(path.join(cwd, 'package-lock.json')).then(() => true, () => false);
    const installArgs = npmLock ? ['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--workspaces=false']
      : ['install', '--prod=false', '--ignore-workspace', '--ignore-scripts', lock ? '--frozen-lockfile' : '--no-frozen-lockfile'];
    const invocation = npmLock ? createCommandInvocation({ command: 'npm', args: installArgs })
      : createPackageManagerInvocation(installArgs);
    await writeFile(installing, 'pending');
    try { await runApplicationBuildStep(invocation.command, invocation.args, cwd, signal); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const kind = npmLock ? 'npm' : 'pnpm';
      const manager = await ensureApplicationPackageManager(kind, toolchainRoot, signal);
      await runApplicationBuildStep(process.execPath, [manager, ...installArgs], cwd, signal);
    }
    await rm(installing, { force: true });
    vite = await resolveVite();
  }
  await runApplicationBuildStep(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--base', './'], sourceRoot, signal);
}

function waitFor(work: Work, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  work.readers++;
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true; signal?.removeEventListener('abort', abort);
      if (--work.readers === 0 && !work.settled) work.controller.abort(new DOMException('Preparation cancelled', 'AbortError'));
    };
    const abort = () => { release(); reject(signal!.reason); };
    signal?.addEventListener('abort', abort, { once: true });
    work.promise.then(value => { release(); resolve(value); }, error => { release(); reject(error); });
    if (signal?.aborted) abort();
  });
}

/** Immutable output per input version, shared only while callers still need preparation. */
export async function prepareApplicationBuild(input: BuildInput): Promise<BuildResult> {
  if (input.appRoot !== '.') safeRelative(input.appRoot);
  safeRelative(input.entry);
  const task = await realpath(input.taskRoot), app = await realpath(path.join(task, input.appRoot));
  if (app !== task && !app.startsWith(task + path.sep)) throw new Error('Application root escapes its task');
  const cache = path.join(app, '.od-preview');
  await mkdir(cache, { recursive: true });
  if ((await lstat(cache)).isSymbolicLink()) throw new Error('Application cache must be a real task directory');
  for (let attempt = 0; attempt < 3; attempt++) {
    input.signal?.throwIfAborted();
    const inputs = await buildInputs(input, task, app, input.signal);
    const { version } = inputs, target = path.join(cache, version);
    const key = `${app}\0${version}\0${input.allowCompile === false ? 'reader' : 'writer'}`;
    let work = pending.get(key);
    if (!work || work.controller.signal.aborted) {
      const controller = new AbortController();
      const previous = queues.get(app);
      work = { taskRoot: task, controller, readers: 0, settled: false, promise: Promise.resolve('') };
      const current = work;
      current.promise = (async () => {
        await previous?.catch(() => {});
        controller.signal.throwIfAborted();
        if (await validOutput(target, version, input.entry)) return target;
        const staging = await mkdtemp(path.join(cache, 'pending-'));
        const timeout = setTimeout(() => controller.abort(new DOMException('Application preparation timed out', 'TimeoutError')), 120_000);
        timeout.unref();
        try {
          const portable = path.join(app, 'dist');
          if (await validOutput(portable, version, input.entry)) {
            await cp(portable, staging, { recursive: true, dereference: false });
          } else {
            if (input.allowCompile === false) throw new TaskDependencyError('PREVIEW_BUILD_REQUIRED', 'This application needs a new build from its author');
            // A nested source tree inherits the app's installed packages without linking
            // node_modules or exposing the Git files in the task or published output.
            const cwd = inputs.extra.size ? await mkdtemp(path.join(cache, 'source-')) : app;
            try {
              const options = { cwd, outDir: staging, signal: controller.signal };
              if (cwd !== app) await copyBuildInputs(app, cwd, inputs, controller.signal);
              if (input.build) await input.build(options);
              else await compile({ ...options, cwd: app, sourceRoot: cwd, toolchainRoot: path.join(task, '.od-preview', 'toolchains') });
            } finally {
              if (cwd !== app) await rm(cwd, { recursive: true, force: true });
            }
          }
          controller.signal.throwIfAborted();
          if ((await buildInputs(input, task, app, controller.signal)).version !== version) throw changed();
          const files = await inventory(staging, false);
          if (!files.some(file => file.path === input.entry)) throw new TaskDependencyError('PREVIEW_BUILD_REQUIRED', 'The build did not produce this application page');
          await writeFile(path.join(staging, APPLICATION_BUILD_RECEIPT), JSON.stringify({ schema: 'open-design.application-build.v1', input: version, files } satisfies Receipt));
          await rm(target, { recursive: true, force: true });
          await rename(staging, target);
          return target;
        } finally { clearTimeout(timeout); await rm(staging, { recursive: true, force: true }); }
      })();
      queues.set(app, current.promise); pending.set(key, current);
      void current.promise.finally(() => {
        current.settled = true;
        if (pending.get(key) === current) pending.delete(key);
        if (queues.get(app) === current.promise) queues.delete(app);
      }).catch(() => {});
    }
    let output: string;
    try { output = await waitFor(work, input.signal); }
    catch (error) { if ((error as TaskDependencyError).code === 'PREVIEW_SOURCE_CHANGED') continue; throw error; }
    input.signal?.throwIfAborted();
    if ((await buildInputs(input, task, app, input.signal)).version !== version) continue;
    const root = path.relative(task, output).split(path.sep).join('/');
    return { root, entry: path.posix.join(root, input.entry), html: await readFile(path.join(output, input.entry), 'utf8'), requiresDocumentUrl: true };
  }
  throw changed();
}
