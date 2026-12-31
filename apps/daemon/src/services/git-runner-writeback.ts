import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { isIgnoredProjectDirName, isProjectGitExcludedPath } from '../project-ignored-dirs.js';
import { isTaskTempFilePath, readTaskTempFilePaths } from '../task-temp-files.js';
import { GIT_RUNNER_WRITEBACK_DIR_NAME } from '../git-cache-paths.js';
import { gitContextFileRevision, resolveGitContextTaskFile } from './git-context-files.js';
import { withProjectGitRuntimeRunnerOperation } from './project-git-runtime-operation.js';

const execFileAsync = promisify(execFile);

const GIT_COMMAND_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const STATE_VERSION = 1;

/**
 * Runner entries the daemon owns. They are runtime state, never task output,
 * so they can never become a task-directory file.
 */
const RESERVED_SEGMENTS = new Set([
  '.git',
  '.file-versions',
  '.od-process',
  '.od-skills',
  '.od-resources',
  '.od',
  '.live-artifacts',
  '.od-preview',
  '.open-design',
  'node_modules',
]);

/**
 * Runner-root files the daemon itself owns. Preview configuration belongs to
 * the runner and must never appear in the task directory.
 */
const RUNNER_OWNED_ROOT_FILES = new Set([
  'preview.config.json',
  '.od-compiled-artifacts.json',
]);

/** Temporary files the daemon writes next to a destination before renaming. */
const DAEMON_TEMP_FILE_PATTERN = /^\..*\.(?:od-git-context|od-runner-writeback)-[0-9a-f-]+\.tmp$/iu;

interface WritebackRecord {
  /** SHA-256 of the runner bytes this record describes. */
  digest: string;
  size: number;
  mtimeMs: number;
  /** SHA-256 of the task copy right after this record was taken. */
  taskDigest: string;
}

interface WritebackState {
  version: number;
  runnerRoot: string;
  files: Record<string, WritebackRecord>;
}

export interface GitRunnerWritebackInput {
  /** Task-owned execution checkout whose changed files may need task copies. */
  runnerRoot: string;
  /** Task worktree that holds modified files and compiled deliverables. */
  taskRoot: string;
  /** Resolved daemon data root; writeback state lives under it. */
  dataDir: string;
  projectId: string;
  /** Retained for callers that request a full pass; every run re-reads bytes. */
  force?: boolean;
  /**
   * Throw when every source candidate could not be reconciled. Defaults to
   * true so Git operations cannot silently continue with divergent copies.
   */
  strict?: boolean;
}

export interface GitRunnerWritebackResult {
  /** Repository-relative paths this run copied into the task directory. */
  written: string[];
  /** Candidates whose task copy already matched the runner. */
  unchanged: number;
  /**
   * Paths whose task copy changed while the runner copy was being settled.
   * Nothing was written; the next run re-reads both copies. A path that keeps
   * appearing here means something is editing the task copy during every Git
   * command, which is worth reporting rather than silently overriding.
   */
  conflicted: string[];
  /**
   * Paths whose task copy already differs from the runner and is the version
   * to keep. The task directory is the Git authority and the runner only
   * receives content (the task -> runner mirror, or a managed remote
   * refresh), so a runner copy that differs from a task copy the task has
   * since changed, or that has no writeback history, carries no work the
   * task directory is missing. These do not block a Git mutation.
   */
  superseded: string[];
  /** Candidates or root operations that failed and need another attempt. */
  failed: string[];
  /**
   * Source candidates the runner can no longer provide as regular files. A
   * sparse task worktree and the task -> runner mirror routinely remove such
   * paths, so this is diagnostic and does not block a Git mutation.
   */
  skipped: string[];
  /** True when no candidate can lose task-bound work. */
  complete: boolean;
}

/** A strict writeback failed; the complete result remains available. */
export class GitRunnerWritebackError extends Error {
  readonly result: GitRunnerWritebackResult;

  constructor(result: GitRunnerWritebackResult) {
    const details = [
      result.failed.length > 0 ? `failed=${result.failed.join(',')}` : null,
      result.conflicted.length > 0 ? `conflicted=${result.conflicted.join(',')}` : null,
    ].filter((entry): entry is string => entry !== null);
    super(`Git runner writeback is incomplete${details.length > 0 ? ` (${details.join('; ')})` : ''}`);
    this.name = 'GitRunnerWritebackError';
    this.result = result;
  }
}

const GIT_STATUS_FAILURE = '<git-status>';
const RUNNER_ROOT_FAILURE = '<runner-root>';
const TASK_ROOT_FAILURE = '<task-root>';
const TASK_SCAN_FAILURE = '<task-scan>';
const STATE_FAILURE = '<state>';
const RUNNER_OPERATION_FAILURE = '<runner-operation>';

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function recordKey(relativePath: string): string {
  return process.platform === 'win32' ? relativePath.toLowerCase() : relativePath;
}

function assertSafeProjectId(projectId: string): void {
  if (
    typeof projectId !== 'string'
    || projectId.length === 0
    || projectId.length > 128
    || /^\.+$/u.test(projectId)
    || !/^[A-Za-z0-9._-]+$/u.test(projectId)
  ) {
    throw new Error('invalid project id for git runner writeback');
  }
}

function writebackStateFile(dataDir: string, projectId: string): string {
  return path.join(dataDir, GIT_RUNNER_WRITEBACK_DIR_NAME, `${projectId}.json`);
}

function isWritebackRecord(value: unknown): value is WritebackRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.digest === 'string'
    && typeof record.size === 'number'
    && typeof record.mtimeMs === 'number'
    && typeof record.taskDigest === 'string';
}

async function readState(
  file: string,
  runnerRoot: string,
): Promise<Map<string, WritebackRecord>> {
  const files = new Map<string, WritebackRecord>();
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (isMissingPathError(error)) return files;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`writeback state is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('writeback state is invalid');
  const state = parsed as Partial<WritebackState>;
  if (state.version !== STATE_VERSION) throw new Error('writeback state version is unsupported');
  // A different runner (branch switch or rebuild) has its own history, so
  // its records must never decide what this runner may write back.
  if (typeof state.runnerRoot !== 'string' || pathKey(state.runnerRoot) !== pathKey(runnerRoot)) {
    return files;
  }
  if (!state.files || typeof state.files !== 'object' || Array.isArray(state.files)) {
    throw new Error('writeback state files are invalid');
  }
  for (const [key, value] of Object.entries(state.files)) {
    if (!isWritebackRecord(value)) throw new Error(`writeback state record is invalid for ${key}`);
    files.set(key, value);
  }
  return files;
}

async function writeState(
  file: string,
  runnerRoot: string,
  files: Map<string, WritebackRecord>,
): Promise<void> {
  const state: WritebackState = {
    version: STATE_VERSION,
    runnerRoot,
    files: Object.fromEntries([...files.entries()].sort(([left], [right]) => left.localeCompare(right))),
  };
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  let current: string | null = null;
  try {
    current = await readFile(file, 'utf8');
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
  }
  if (current === serialized) return;
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, serialized, 'utf8');
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Forget every writeback record for a task. A runner materialized anew at the
 * same path is a clean checkout: records taken from the previous runner
 * describe other bytes, and replaying them would let repository content
 * overwrite task output that has not changed since the last writeback.
 */
export async function clearGitRunnerWritebackState(
  dataDir: string,
  projectId: string,
): Promise<void> {
  assertSafeProjectId(projectId);
  await rm(writebackStateFile(dataDir, projectId), {
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

async function gitPathList(args: readonly string[], cwd: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
  });
  return stdout.split('\0').filter(Boolean).map(entry => entry.split('\\').join('/'));
}

function isMissingPathError(error: unknown): boolean {
  return Boolean(error)
    && typeof error === 'object'
    && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function hasUnsafeSegment(segments: readonly string[]): boolean {
  return segments.some(segment => (
    segment === '.'
    || segment === '..'
    || segment.includes('\0')
    || segment.includes('\\')
    || segment.includes(':')
  ));
}

/** Repository source paths a runner change may write back. */
function isSourceCandidate(relativePath: string): boolean {
  const segments = relativePath.split('/').filter(Boolean);
  if (segments.length === 0 || hasUnsafeSegment(segments)) return false;
  if (segments.some(segment => RESERVED_SEGMENTS.has(segment.toLowerCase()))) return false;
  if (segments.some(segment => isIgnoredProjectDirName(segment))) return false;
  // Build outputs, file versions, and daemon namespaces are never source
  // changes. Compiled deliverables never travel this way at all: they reach
  // the task directory only when a registered build mirrors them.
  if (isProjectGitExcludedPath(relativePath)) return false;
  if (segments.length === 1 && RUNNER_OWNED_ROOT_FILES.has(segments[0]!)) return false;
  if (DAEMON_TEMP_FILE_PATTERN.test(path.posix.basename(relativePath))) return false;
  return true;
}

const LEGACY_PREVIEW_LINK = '.preview-resource-reference';

// Only the old preview workaround linked directly to this task's resource
// directory. Never follow the link to delete its target or remove a tracked path.
async function removeLegacyPreviewLink(runnerRoot: string, taskRoot: string): Promise<boolean> {
  const link = path.join(runnerRoot, LEGACY_PREVIEW_LINK);
  const resources = path.join(taskRoot, '.od-resources');
  const before = await lstat(link);
  if (!before.isSymbolicLink() || !(await lstat(resources)).isDirectory()) return false;
  const target = await readlink(link);
  if (path.basename(target) !== '.od-resources'
    || pathKey(await realpath(link)) !== pathKey(resources)) return false;
  const tracked = await gitPathList(['ls-files', '--cached', '--with-tree=HEAD', '-z', '--', LEGACY_PREVIEW_LINK], runnerRoot);
  if (tracked.length) return false;
  const current = await lstat(link);
  if (!current.isSymbolicLink() || current.dev !== before.dev || current.ino !== before.ino) return false;
  await unlink(link);
  return true;
}

async function collectGitSourcePaths(runnerRoot: string, repairTaskRoot?: string): Promise<string[]> {
  const [changed, untracked] = await Promise.all([
    gitPathList(['diff', '--name-only', '-z', '--no-renames', 'HEAD', '--'], runnerRoot),
    gitPathList(['ls-files', '-z', '--others', '--exclude-standard'], runnerRoot),
  ]);
  if (repairTaskRoot && untracked.includes(LEGACY_PREVIEW_LINK) && !changed.includes(LEGACY_PREVIEW_LINK)
    && await removeLegacyPreviewLink(runnerRoot, repairTaskRoot).catch(() => false)) {
    // Recheck Git once under the runner lock. All other paths keep the usual gates.
    return collectGitSourcePaths(runnerRoot);
  }
  return [...changed, ...untracked];
}

async function collectCandidates(
  sourcePaths: readonly string[],
  previousPaths: readonly string[],
  tempFilePaths: ReadonlySet<string>,
): Promise<string[]> {
  const candidates = new Map<string, string>();
  // Previous records stay candidates even after Git stops reporting them.
  // That is how a runner revert to HEAD is written back instead of leaving an
  // older agent edit behind in the task directory.
  for (const relativePath of [...sourcePaths, ...previousPaths]) {
    if (!isSourceCandidate(relativePath)) continue;
    if (isTaskTempFilePath(relativePath, tempFilePaths as Set<string>)) continue;
    candidates.set(recordKey(relativePath), relativePath);
  }
  return [...candidates.values()].sort((left, right) => left.localeCompare(right));
}

type PathOutcome =
  | 'written'
  | 'unchanged'
  | 'conflicted'
  | 'superseded'
  | 'skipped'
  | 'failed';

interface RegularFileState {
  content: Buffer;
  digest: string;
  size: number;
  mtimeMs: number;
}

type RunnerFileState =
  | { kind: 'file'; value: RegularFileState }
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'too-large' };

type TaskFileState =
  | { kind: 'file'; value: RegularFileState }
  | { kind: 'missing' };

async function readRegularFile(file: string): Promise<RegularFileState> {
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('path is not a regular file');
  if (info.size > MAX_FILE_BYTES) throw new Error('file exceeds the writeback size limit');
  const content = await readFile(file);
  return {
    content,
    digest: gitContextFileRevision(content),
    size: info.size,
    mtimeMs: info.mtimeMs,
  };
}

async function readRunnerFile(file: string): Promise<RunnerFileState> {
  const info = await lstat(file).catch((error: unknown) => {
    if (isMissingPathError(error)) return null;
    throw error;
  });
  if (!info) return { kind: 'missing' };
  if (info.isSymbolicLink() || !info.isFile()) return { kind: 'invalid' };
  if (info.size > MAX_FILE_BYTES) return { kind: 'too-large' };
  return { kind: 'file', value: await readRegularFile(file) };
}

async function readTaskFile(file: string): Promise<TaskFileState> {
  const info = await lstat(file).catch((error: unknown) => {
    if (isMissingPathError(error)) return null;
    throw error;
  });
  if (!info) return { kind: 'missing' };
  return { kind: 'file', value: await readRegularFile(file) };
}

/** Write bytes next to the destination first so a reader never sees a partial copy. */
async function writeTaskFile(file: string, content: Buffer): Promise<void> {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.od-runner-writeback-${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, content);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

function taskStateMatches(expected: TaskFileState, current: TaskFileState): boolean {
  if (expected.kind === 'missing') return current.kind === 'missing';
  return current.kind === 'file' && current.value.digest === expected.value.digest;
}

/**
 * Re-read both copies after the decision (and after a write) so a successful
 * result proves the bytes currently match instead of trusting an earlier read.
 */
async function verifyMatchingCopies(
  runnerFile: string,
  taskFile: string,
  digest: string,
): Promise<RegularFileState | null> {
  const runner = await readRunnerFile(runnerFile);
  if (runner.kind !== 'file' || runner.value.digest !== digest) return null;
  const task = await readTaskFile(taskFile);
  if (task.kind !== 'file' || task.value.digest !== digest) return null;
  return runner.value;
}

/** One candidate's outcome plus the bookkeeping the caller records for it. */
type PathDecision = { outcome: PathOutcome; record?: WritebackRecord };

async function reconcilePath(input: {
  runnerRoot: string;
  taskRoot: string;
  relativePath: string;
  previous: WritebackRecord | undefined;
}): Promise<PathDecision> {
  const { runnerRoot, taskRoot, relativePath, previous } = input;
  const runnerFile = path.join(runnerRoot, ...relativePath.split('/'));
  const runner = await readRunnerFile(runnerFile);
  // The runner is an execution checkout, not the Git authority. A path it no
  // longer provides (sparse checkout, mirror cleanup, a rebuild) carries no
  // task-bound work: the task copy stays as it is, and the task -> runner
  // mirror restores the runtime copy.
  if (runner.kind !== 'file') {
    return { outcome: 'skipped' };
  }
  const runnerValue = runner.value;
  const digest = runnerValue.digest;
  let taskFile: string;
  try {
    taskFile = await resolveGitContextTaskFile(taskRoot, relativePath);
  } catch (error) {
    console.warn(
      `[git-runner-writeback] task path unavailable for ${relativePath}:`,
      error instanceof Error ? error.message : error,
    );
    return { outcome: 'failed' };
  }
  const task = await readTaskFile(taskFile);
  if (task.kind === 'file' && task.value.digest === digest) {
    const verified = await verifyMatchingCopies(runnerFile, taskFile, digest);
    if (!verified) return { outcome: 'failed' };
    return {
      outcome: 'unchanged',
      record: {
        digest,
        size: verified.size,
        mtimeMs: verified.mtimeMs,
        taskDigest: digest,
      },
    };
  }
  const runnerUnchanged = previous?.digest === digest;
  const taskMovedOn = task.kind === 'file'
    ? previous?.taskDigest !== task.value.digest
    : previous !== undefined;
  // The runner copy is exactly what the last writeback already delivered, so
  // it has nothing new to add. A task edit or deletion made since then is the
  // task directory moving on, not a two-sided conflict.
  if (runnerUnchanged && taskMovedOn) {
    return { outcome: 'superseded' };
  }
  // The task directory is the authority for every path it owns, and the
  // runner only receives content: the task -> runner mirror, or a managed
  // remote refresh that merges the incoming version into the task directory
  // itself. A runner copy that differs from a task copy with no writeback
  // history (a runner still at an older commit, a fresh checkout) or that the
  // task changed since the last writeback carries no work the task directory
  // is missing. Keep the task bytes; the mirror brings the runner back in step.
  if (
    task.kind === 'file'
    && (!previous || previous.taskDigest !== task.value.digest)
  ) {
    return { outcome: 'superseded' };
  }

  // Close the read/decision/write window as far as the filesystem allows. A
  // source task edit that lands now becomes a conflict instead of being
  // silently replaced, and a runner edit is retried on the next round.
  const latestRunner = await readRunnerFile(runnerFile);
  if (latestRunner.kind !== 'file' || latestRunner.value.digest !== digest) {
    return { outcome: 'failed' };
  }
  const latestTask = await readTaskFile(taskFile);
  if (!taskStateMatches(task, latestTask)) return { outcome: 'conflicted' };
  await writeTaskFile(taskFile, runnerValue.content);
  const verified = await verifyMatchingCopies(runnerFile, taskFile, digest);
  if (!verified) return { outcome: 'failed' };
  return {
    outcome: 'written',
    record: {
      digest,
      size: verified.size,
      mtimeMs: verified.mtimeMs,
      taskDigest: digest,
    },
  };
}

function addPath(paths: string[], relativePath: string): void {
  if (!paths.includes(relativePath)) paths.push(relativePath);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function finishResult(result: GitRunnerWritebackResult): GitRunnerWritebackResult {
  // Only an outcome that can lose task-bound work blocks a Git mutation. A
  // runner path that disappeared, or a task copy that already differs from
  // the runner and is the version to keep, ends with the task directory
  // holding the final bytes. They are reported for diagnostics instead of
  // gating the operation. Only a task edit that lands inside the read/write
  // window is reported as a conflict and still gates; the next run re-reads
  // both copies.
  result.complete = result.failed.length === 0
    && result.conflicted.length === 0;
  return result;
}

/**
 * Copy runner source changes the agent made into the task directory.
 *
 * The runner is where agents edit and build; the task directory is what gets
 * committed, previewed, and shared. This reconciliation only ever adds or
 * overwrites a path, never deletes. It records what it handled so a task file
 * the user deleted is not resurrected until the runner really changes again.
 * The task directory is the authority for every path it owns: the runner is
 * a passive copy that receives content from the task -> runner mirror or from
 * a managed remote refresh, and that refresh merges incoming versions into
 * the task directory itself. So a runner copy that differs from a task copy
 * which has no writeback history, or which the task changed since the last
 * writeback, carries no work the task directory is missing and keeps the task
 * bytes. The mirror then brings the runner back in step.
 *
 * Compiled deliverables never travel this way. A runner build tree, including
 * `preview-dist`, reaches the task directory only when a registered build
 * mirrors it, so a build output is never reconciled behind the user's back.
 *
 * Only outcomes that can lose task-bound work make the result incomplete: a
 * write or verification failure, or a task edit that landed while the runner
 * copy was being read and written. A runner path that is no longer available
 * or a task copy that is the version to keep is reported but does not block.
 * Strict callers (the default) receive a `GitRunnerWritebackError`; read-only
 * callers may pass `strict: false` and inspect the result themselves.
 */
export async function reconcileGitRunnerWriteback(
  input: GitRunnerWritebackInput,
): Promise<GitRunnerWritebackResult> {
  assertSafeProjectId(input.projectId);
  const result: GitRunnerWritebackResult = {
    written: [],
    unchanged: 0,
    conflicted: [],
    superseded: [],
    failed: [],
    skipped: [],
    complete: false,
  };
  try {
    await withProjectGitRuntimeRunnerOperation(input.runnerRoot, async () => {
      const runnerRoot = await realpath(input.runnerRoot).catch(() => null);
      if (!runnerRoot || !(await stat(runnerRoot).catch(() => null))?.isDirectory()) {
        addPath(result.failed, RUNNER_ROOT_FAILURE);
        return;
      }
      const taskRoot = await realpath(input.taskRoot).catch(() => null);
      if (!taskRoot || !(await stat(taskRoot).catch(() => null))?.isDirectory()) {
        addPath(result.failed, TASK_ROOT_FAILURE);
        return;
      }
      const stateFile = writebackStateFile(input.dataDir, input.projectId);
      let files: Map<string, WritebackRecord>;
      try {
        files = await readState(stateFile, runnerRoot);
      } catch (error) {
        console.warn('[git-runner-writeback] state could not be read:', describeError(error));
        addPath(result.failed, STATE_FAILURE);
        return;
      }

      let sourcePaths: string[];
      try {
        const repair = input.strict !== false && !files.has(recordKey(LEGACY_PREVIEW_LINK));
        sourcePaths = await collectGitSourcePaths(runnerRoot, repair ? taskRoot : undefined);
      } catch (error) {
        console.warn('[git-runner-writeback] Git status failed:', describeError(error));
        addPath(result.failed, GIT_STATUS_FAILURE);
        return;
      }
      let tempFilePaths: Set<string>;
      try {
        tempFilePaths = await readTaskTempFilePaths(taskRoot);
      } catch (error) {
        console.warn('[git-runner-writeback] task scan failed:', describeError(error));
        addPath(result.failed, TASK_SCAN_FAILURE);
        return;
      }
      const candidates = await collectCandidates(
        sourcePaths,
        [...files.keys()],
        tempFilePaths,
      );
      for (const relativePath of candidates) {
        const key = recordKey(relativePath);
        const outcome = await reconcilePath({
          runnerRoot,
          taskRoot,
          relativePath,
          previous: files.get(key),
        }).catch(async (error: unknown): Promise<PathDecision> => {
          console.warn(
            `[git-runner-writeback] ${relativePath} failed:`,
            describeError(error),
          );
          return { outcome: 'failed' };
        });
        if (outcome.record) files.set(key, outcome.record);
        if (outcome.outcome === 'written') {
          addPath(result.written, relativePath);
        } else if (outcome.outcome === 'unchanged') {
          result.unchanged += 1;
        } else if (outcome.outcome === 'conflicted') {
          addPath(result.conflicted, relativePath);
        } else if (outcome.outcome === 'superseded') {
          addPath(result.superseded, relativePath);
          // The task copy moved past the recorded writeback, so the record no
          // longer describes a baseline the runner can continue from.
          files.delete(key);
        } else if (outcome.outcome === 'skipped') {
          addPath(result.skipped, relativePath);
          // Without runner bytes there is no writeback history to preserve.
          files.delete(key);
        } else if (outcome.outcome === 'failed') {
          addPath(result.failed, relativePath);
        }
      }
      try {
        await writeState(stateFile, runnerRoot, files);
      } catch (error) {
        console.warn('[git-runner-writeback] state could not be written:', describeError(error));
        addPath(result.failed, STATE_FAILURE);
      }
    });
  } catch (error) {
    console.warn('[git-runner-writeback] runner operation failed:', describeError(error));
    addPath(result.failed, RUNNER_OPERATION_FAILURE);
  }
  finishResult(result);
  if (input.strict !== false && !result.complete) throw new GitRunnerWritebackError(result);
  return result;
}
