import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Stats } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import chokidar, { type FSWatcher } from 'chokidar';

import { ARTIFACT_OUTPUT_DIRECTORY_NAMES, isCompiledArtifactReceiptFile } from './artifact-output-dirs.js';
import { isIgnoredProjectDirName } from './project-ignored-dirs.js';

const execFileAsync = promisify(execFile);
const SYNC_DEBOUNCE_MS = 60;
const SYNC_READY_TIMEOUT_MS = 5_000;
const SYNC_IGNORED_DIRECTORY_NAMES = new Set([
  '.git',
  '.file-versions',
  '.od-process',
  '.od',
  '.live-artifacts',
  '.od-preview',
  '.od-skills',
  '.od-resources',
  '.open-design',
  'node_modules',
  ...ARTIFACT_OUTPUT_DIRECTORY_NAMES,
]);

type PendingKind = 'file' | 'directory';

type SyncEntry = {
  taskRoot: string;
  runtimeRoot: string;
  watcher: FSWatcher | null;
  copied: Set<string>;
  pending: Map<string, PendingKind>;
  timer: NodeJS.Timeout | null;
  queue: Promise<unknown>;
  /** Mirroring is paused while the daemon rewrites runner content. */
  suspended: boolean;
};

export interface GitRuntimeSync {
  /** Start mirroring a task directory into an existing runtime runner. */
  ensure(taskRoot: string, runtimeRoot: string): Promise<void>;
  /** Mirror the whole task directory into the runner right now. */
  syncNow(taskRoot: string, runtimeRoot: string): Promise<void>;
  /**
   * Mirror the whole task directory into the runner right now and surface
   * every failure. Git mutations use this seam as a correctness gate; the
   * best-effort watcher path must never be allowed to hide a missed copy.
   */
  syncNowStrict(taskRoot: string, runtimeRoot: string): Promise<void>;
  /**
   * Mirror one task-directory path into the runner right now. A direct task
   * edit must reach the runner without waiting for the watcher, and without
   * paying for a whole-tree traversal on every save.
   */
  syncPath(taskRoot: string, runtimeRoot: string, relativePath: string): Promise<void>;
  /** Stop mirroring while the daemon rewrites runner content. */
  suspend(runtimeRoot: string): Promise<void>;
  /** Resume mirroring after the rewrite and catch up on missed changes. */
  resume(runtimeRoot: string): Promise<void>;
  /** Stop mirroring before a runner is removed or rebuilt. */
  release(runtimeRoot: string): Promise<void>;
  shutdown(): Promise<void>;
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isIgnoredSegment(segment: string): boolean {
  const normalized = segment.toLowerCase();
  return SYNC_IGNORED_DIRECTORY_NAMES.has(normalized)
    || isIgnoredProjectDirName(normalized)
    || isCompiledArtifactReceiptFile(normalized);
}

function relativePath(root: string, target: string): string | null {
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join('/');
}

function isIgnoredRelativePath(relative: string): boolean {
  return relative.split('/').some(isIgnoredSegment);
}

function containsPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Copy one task-directory file into the runner.
 *
 * The task directory is the authority for every path it owns: the runner copy
 * is overwritten even when the agent wrote newer bytes there after the last
 * writeback. Only a managed remote refresh merges instead of overwriting, and
 * that merge runs in `updateProjectGitRuntimeRunnerToCommit`.
 */
async function copySyncFile(entry: SyncEntry, relative: string): Promise<void> {
  const source = path.resolve(entry.taskRoot, ...relative.split('/'));
  const target = path.resolve(entry.runtimeRoot, ...relative.split('/'));
  if (!containsPath(entry.taskRoot, source) || !containsPath(entry.runtimeRoot, target)) return;
  const info = await lstat(source).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) return;
  if (await runnerAlreadyHoldsBytes(source, info.size, target)) {
    entry.copied.add(relative);
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
  entry.copied.add(relative);
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Whether the runner already holds exactly these bytes.
 *
 * Rewriting an identical destination would only re-stamp the runner file with
 * the task file's modification time (a Windows copy preserves it), which
 * erases the branch checkout's own timestamp — the signal that tells an
 * unmodified task copy apart from a real task change.
 */
async function runnerAlreadyHoldsBytes(
  source: string,
  sourceSize: number,
  target: string,
): Promise<boolean> {
  const targetInfo = await lstat(target).catch(() => null);
  if (!targetInfo?.isFile() || targetInfo.isSymbolicLink()) return false;
  if (targetInfo.size !== sourceSize) return false;
  const [sourceDigest, targetDigest] = await Promise.all([
    fileDigest(source),
    fileDigest(target),
  ]);
  return sourceDigest === targetDigest;
}

async function removeSyncFile(entry: SyncEntry, relative: string): Promise<void> {
  const target = path.resolve(entry.runtimeRoot, ...relative.split('/'));
  if (!containsPath(entry.runtimeRoot, target)) return;
  await rm(target, { force: true });
  entry.copied.delete(relative);
}

async function copyTaskTree(entry: SyncEntry, directory: string, prefix: string): Promise<void> {
  const items = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const item of items) {
    if (item.isSymbolicLink() || isIgnoredSegment(item.name)) continue;
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) await copyTaskTree(entry, path.join(directory, item.name), relative);
    else if (item.isFile()) await copySyncFile(entry, relative);
  }
}

async function gitOutput(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--literal-pathspecs', ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

function outputPaths(output: string): string[] {
  return output.split('\0').filter(Boolean).map(value => value.split(path.sep).join('/'));
}

async function trackedFilesUnder(taskRoot: string, relative: string): Promise<string[]> {
  try {
    return outputPaths(await gitOutput(['ls-files', '-z', '--', relative], taskRoot));
  } catch {
    return [];
  }
}

async function isTrackedFile(taskRoot: string, relative: string): Promise<boolean> {
  try {
    await gitOutput(['ls-files', '--error-unmatch', '--', relative], taskRoot);
    return true;
  } catch {
    return false;
  }
}

async function deletedTrackedFiles(taskRoot: string): Promise<string[]> {
  try {
    return outputPaths(await gitOutput(
      ['diff', '--name-only', '-z', '--diff-filter=D', 'HEAD', '--'],
      taskRoot,
    ));
  } catch {
    return [];
  }
}

async function mirrorMissing(entry: SyncEntry, relative: string, kind: PendingKind): Promise<void> {
  if (kind === 'directory') {
    const prefix = `${relative}/`;
    for (const copied of [...entry.copied]) {
      if (copied.startsWith(prefix)) await removeSyncFile(entry, copied);
    }
    for (const tracked of await trackedFilesUnder(entry.taskRoot, relative)) {
      await removeSyncFile(entry, tracked);
    }
    return;
  }
  if (entry.copied.has(relative)) {
    await removeSyncFile(entry, relative);
    return;
  }
  if (await isTrackedFile(entry.taskRoot, relative)) await removeSyncFile(entry, relative);
}

/**
 * Mirrors the sparse task worktree into a task-private runtime runner. The
 * daemon owns this direction so agents never copy files by hand; build outputs
 * flow the opposite way when build-complete mirrors the runner's preview-dist.
 *
 * The task directory is the authority for every path it owns, so a runner copy
 * is overwritten even when the agent wrote newer bytes there. Only a managed
 * remote refresh merges the incoming version with the task copy instead of
 * overwriting it, and that merge writes its result back into the task
 * directory.
 */
export function createGitRuntimeSync(): GitRuntimeSync {
  const entries = new Map<string, SyncEntry>();
  const ensuring = new Map<string, Promise<void>>();

  const fullSync = (entry: SyncEntry, strict = false): Promise<void> => {
    const operation = entry.queue.then(async () => {
      await copyTaskTree(entry, entry.taskRoot, '');
      // A suspended mirror misses watcher deletions. Reconcile every file it
      // previously copied so an untracked task file that disappeared while
      // suspended cannot survive in the runner.
      for (const relative of [...entry.copied]) {
        const source = path.resolve(entry.taskRoot, ...relative.split('/'));
        const info = await lstat(source).catch(() => null);
        if (!info?.isFile() || info.isSymbolicLink()) {
          await removeSyncFile(entry, relative);
        }
      }
      for (const relative of await deletedTrackedFiles(entry.taskRoot)) {
        if (!isIgnoredRelativePath(relative)) await removeSyncFile(entry, relative);
      }
    });
    if (strict) {
      // Keep the shared queue usable after a strict failure while still
      // rejecting this caller. A later best-effort sync must not inherit the
      // rejected promise and stop processing forever.
      const strictOperation = operation.catch((error) => {
        console.warn('[git-runtime-sync] strict task sync failed:', error instanceof Error ? error.message : error);
        throw error;
      });
      entry.queue = strictOperation.catch(() => undefined);
      return strictOperation;
    }
    const bestEffortOperation = operation.catch((error) => {
      console.warn('[git-runtime-sync] full task sync failed:', error instanceof Error ? error.message : error);
    });
    entry.queue = bestEffortOperation;
    return bestEffortOperation;
  };

  const waitForWatcher = (entry: SyncEntry): Promise<void> => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, SYNC_READY_TIMEOUT_MS);
    entry.watcher?.once('ready', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  const entriesForRuntimeRoot = (runtimeRoot: string): [string, SyncEntry][] => {
    const target = pathKey(runtimeRoot);
    return [...entries.entries()].filter(([, entry]) => pathKey(entry.runtimeRoot) === target);
  };

  const flush = (entry: SyncEntry): void => {
    entry.timer = null;
    const paths = [...entry.pending.entries()].sort(([left], [right]) => left.localeCompare(right));
    entry.pending.clear();
    entry.queue = entry.queue.then(async () => {
      for (const [relative, kind] of paths) {
        if (isIgnoredRelativePath(relative)) continue;
        const source = path.resolve(entry.taskRoot, ...relative.split('/'));
        const info = await lstat(source).catch(() => null);
        if (info?.isDirectory()) await copyTaskTree(entry, source, relative);
        else if (info?.isFile()) await copySyncFile(entry, relative);
        else await mirrorMissing(entry, relative, kind);
      }
    }).catch(error => {
      console.warn('[git-runtime-sync] task sync failed:', error instanceof Error ? error.message : error);
    });
  };

  const schedule = (entry: SyncEntry, absolute: string, kind: PendingKind): void => {
    const relative = relativePath(entry.taskRoot, absolute);
    if (!relative || isIgnoredRelativePath(relative)) return;
    entry.pending.set(relative, kind);
    if (entry.timer) return;
    entry.timer = setTimeout(() => flush(entry), SYNC_DEBOUNCE_MS);
    entry.timer.unref?.();
  };

  const attach = (entry: SyncEntry): FSWatcher => {
    const watcher = chokidar.watch(entry.taskRoot, {
      ignoreInitial: true,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
      persistent: true,
      ignored: (absolute: string, stats?: Stats) => {
        const relative = relativePath(entry.taskRoot, absolute);
        if (relative === null) return false;
        if (isIgnoredRelativePath(relative)) return true;
        return stats?.isSymbolicLink() === true;
      },
    });
    watcher.on('add', absolute => schedule(entry, absolute, 'file'));
    watcher.on('change', absolute => schedule(entry, absolute, 'file'));
    watcher.on('unlink', absolute => schedule(entry, absolute, 'file'));
    watcher.on('addDir', absolute => schedule(entry, absolute, 'directory'));
    watcher.on('unlinkDir', absolute => schedule(entry, absolute, 'directory'));
    watcher.on('error', error => {
      console.warn('[git-runtime-sync] watcher error:', error instanceof Error ? error.message : error);
    });
    return watcher;
  };

  const release = async (runtimeRoot: string): Promise<void> => {
    for (const [key, entry] of entriesForRuntimeRoot(runtimeRoot)) {
      entries.delete(key);
      if (entry.timer) clearTimeout(entry.timer);
      await entry.queue.catch(() => undefined);
      await entry.watcher?.close().catch(() => undefined);
    }
  };

  const syncNowWithMode = async (
    taskRootInput: string,
    runtimeRootInput: string,
    strict: boolean,
  ): Promise<void> => {
    const taskRoot = await realpath(taskRootInput).catch(() => null);
    const runtimeRoot = await realpath(runtimeRootInput).catch(() => null);
    if (!taskRoot || !runtimeRoot) {
      if (strict) {
        throw new Error('task directory or Git runtime runner is unavailable');
      }
      return;
    }
    const existing = entries.get(`${pathKey(taskRoot)}\0${pathKey(runtimeRoot)}`);
    if (existing) {
      await fullSync(existing, strict);
      return;
    }
    // No watcher yet: a one-shot copy still guarantees the runner sees every
    // task edit before the daemon rewrites runner content.
    await fullSync({
      taskRoot,
      runtimeRoot,
      watcher: null,
      copied: new Set<string>(),
      pending: new Map<string, PendingKind>(),
      timer: null,
      queue: Promise.resolve(),
      suspended: false,
    }, strict);
  };

  const syncNow = async (taskRoot: string, runtimeRoot: string): Promise<void> => {
    await syncNowWithMode(taskRoot, runtimeRoot, false);
  };

  const syncPath = async (
    taskRootInput: string,
    runtimeRootInput: string,
    relativePath: string,
  ): Promise<void> => {
    const taskRoot = await realpath(taskRootInput).catch(() => null);
    const runtimeRoot = await realpath(runtimeRootInput).catch(() => null);
    if (!taskRoot || !runtimeRoot) return;
    const segments = relativePath.split(/[\\/]/u).filter(segment => segment && segment !== '.');
    if (segments.length === 0 || segments.some(segment => segment === '..')) return;
    const relative = segments.join('/');
    if (isIgnoredRelativePath(relative)) return;
    const existing = entries.get(`${pathKey(taskRoot)}\0${pathKey(runtimeRoot)}`);
    // A suspended mirror is rewriting runner content right now. Its resume
    // runs a full sync, so this path is caught up there instead of racing it.
    if (existing?.suspended) return;
    const entry: SyncEntry = existing ?? {
      taskRoot,
      runtimeRoot,
      watcher: null,
      copied: new Set<string>(),
      pending: new Map<string, PendingKind>(),
      timer: null,
      queue: Promise.resolve(),
      suspended: false,
    };
    const operation = entry.queue.then(async () => {
      const source = path.resolve(entry.taskRoot, ...segments);
      const info = await lstat(source).catch(() => null);
      if (info?.isDirectory()) await copyTaskTree(entry, source, relative);
      else if (info?.isFile() && !info.isSymbolicLink()) await copySyncFile(entry, relative);
      // A save never deletes. A path that disappeared is left to the watcher
      // and the next full sync, which own deletion propagation.
    });
    const bestEffort = operation.catch((error) => {
      console.warn('[git-runtime-sync] task path sync failed:', error instanceof Error ? error.message : error);
    });
    if (existing) entry.queue = bestEffort;
    await bestEffort;
  };

  const syncNowStrict = async (taskRoot: string, runtimeRoot: string): Promise<void> => {
    await syncNowWithMode(taskRoot, runtimeRoot, true);
  };

  const suspend = async (runtimeRoot: string): Promise<void> => {
    for (const [, entry] of entriesForRuntimeRoot(runtimeRoot)) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.pending.clear();
      entry.suspended = true;
      await entry.queue.catch(() => undefined);
      await entry.watcher?.close().catch(() => undefined);
      entry.watcher = null;
    }
  };

  const resume = async (runtimeRoot: string): Promise<void> => {
    for (const [, entry] of entriesForRuntimeRoot(runtimeRoot)) {
      if (!entry.suspended) continue;
      // Observe the task directory before catching up. Starting the watcher
      // after the full sync leaves a window where a newly created task file
      // is absent from both the traversal snapshot and the watcher.
      const watcher = attach(entry);
      entry.watcher = watcher;
      await waitForWatcher(entry);
      if (entry.watcher !== watcher) continue;
      entry.suspended = false;
      await fullSync(entry);
    }
  };

  const ensure = async (taskRootInput: string, runtimeRootInput: string): Promise<void> => {
    const taskRoot = await realpath(taskRootInput).catch(() => null);
    const runtimeRoot = await realpath(runtimeRootInput).catch(() => null);
    if (!taskRoot || !runtimeRoot) return;
    const key = `${pathKey(taskRoot)}\0${pathKey(runtimeRoot)}`;
    const existing = entries.get(key);
    if (existing) {
      if (await lstat(runtimeRoot).catch(() => null)) {
        // A previous save or refresh may have been interrupted after
        // suspending the watcher. Re-ensuring must restore mirroring instead
        // of treating the surviving runner directory as already healthy.
        if (existing.suspended) await resume(runtimeRoot);
        return;
      }
      await release(runtimeRoot);
    }
    const pending = ensuring.get(key);
    if (pending) return pending;
    const operation = (async () => {
      const entry: SyncEntry = {
        taskRoot,
        runtimeRoot,
        watcher: null,
        copied: new Set<string>(),
        pending: new Map<string, PendingKind>(),
        timer: null,
        queue: Promise.resolve(),
        suspended: false,
      };
      // Observe the task directory before the initial traversal. Attaching
      // afterwards leaves a window where a file created after the traversal
      // read its parent directory is absent from both the snapshot and the
      // watcher (which ignores files found by its initial scan).
      const watcher = attach(entry);
      entry.watcher = watcher;
      await waitForWatcher(entry);
      await fullSync(entry);
      entries.set(key, entry);
    })();
    ensuring.set(key, operation);
    try {
      await operation;
    } finally {
      ensuring.delete(key);
    }
  };

  const shutdown = async (): Promise<void> => {
    const all = [...entries.values()];
    entries.clear();
    for (const entry of all) {
      if (entry.timer) clearTimeout(entry.timer);
      await entry.queue.catch(() => undefined);
      await entry.watcher?.close().catch(() => undefined);
    }
  };

  return { ensure, syncNow, syncNowStrict, syncPath, suspend, resume, release, shutdown };
}
