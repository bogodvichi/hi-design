import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';
import { isIgnoredProjectDirName, isProjectGitExcludedPath } from '../project-ignored-dirs.js';
import { isTaskTempFilePath, readTaskTempFilePaths } from '../task-temp-files.js';
import { gitContextFileRevision, resolveGitContextTaskFile } from './git-context-files.js';
import { withProjectGitRuntimeRunnerOperation } from './project-git-runtime-operation.js';

const execFileAsync = promisify(execFile);

const GIT_COMMAND_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_COMPILED_CANDIDATES = 5_000;
const MIRROR_PROTECTION_TTL_MS = 5 * 60_000;
const STATE_DIRECTORY_NAME = 'git-runner-writeback';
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
  /** Task-owned runner: both the runtime environment and the context source. */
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
  /** Candidates left alone because the task directory changed on its own. */
  conflicted: string[];
  /** Candidates or root operations that failed and need another attempt. */
  failed: string[];
  /** Source candidates the runner can no longer provide as regular files. */
  skipped: string[];
  /** True only when every source candidate is known to match on both sides. */
  complete: boolean;
}

/** A strict writeback failed; the complete result remains available. */
export class GitRunnerWritebackError extends Error {
  readonly result: GitRunnerWritebackResult;

  constructor(result: GitRunnerWritebackResult) {
    const details = [
      result.failed.length > 0 ? `failed=${result.failed.join(',')}` : null,
      result.conflicted.length > 0 ? `conflicted=${result.conflicted.join(',')}` : null,
      result.skipped.length > 0 ? `skipped=${result.skipped.join(',')}` : null,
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

/** Runner digests the task -> runner mirror must not overwrite, with expiry. */
const protectedRunnerDigests = new Map<string, { digest: string; expiresAt: number }>();

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function recordKey(relativePath: string): string {
  return process.platform === 'win32' ? relativePath.toLowerCase() : relativePath;
}

function protectionKey(runnerRoot: string, relativePath: string): string {
  return `${pathKey(runnerRoot)}\0${recordKey(relativePath)}`;
}

/**
 * Remember the runner bytes a writeback just copied so the task -> runner
 * mirror cannot push older task bytes over a runner the agent edited again.
 */
export function protectRunnerFileFromTaskMirror(
  runnerRoot: string,
  relativePath: string,
  digest: string,
): void {
  protectedRunnerDigests.set(protectionKey(runnerRoot, relativePath), {
    digest,
    expiresAt: Date.now() + MIRROR_PROTECTION_TTL_MS,
  });
}

/**
 * The digest the last writeback copied for this path, or null when the path is
 * unprotected or the protection expired.
 */
export function writebackProtectedRunnerDigest(
  runnerRoot: string,
  relativePath: string,
): string | null {
  const key = protectionKey(runnerRoot, relativePath);
  const entry = protectedRunnerDigests.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    protectedRunnerDigests.delete(key);
    return null;
  }
  return entry.digest;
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
  return path.join(dataDir, STATE_DIRECTORY_NAME, `${projectId}.json`);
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
  // changes; compiled deliverables are reconciled through the task directory.
  if (isProjectGitExcludedPath(relativePath)) return false;
  if (segments.length === 1 && RUNNER_OWNED_ROOT_FILES.has(segments[0]!)) return false;
  if (DAEMON_TEMP_FILE_PATTERN.test(path.posix.basename(relativePath))) return false;
  return true;
}

/** Compiled deliverable paths the task directory already owns. */
function isCompiledCandidate(relativePath: string): boolean {
  const segments = relativePath.split('/').filter(Boolean);
  if (segments.length < 2 || hasUnsafeSegment(segments)) return false;
  if (segments.some(segment => RESERVED_SEGMENTS.has(segment.toLowerCase()))) return false;
  if (DAEMON_TEMP_FILE_PATTERN.test(path.posix.basename(relativePath))) return false;
  return true;
}

async function collectTaskCompiledPaths(taskRoot: string): Promise<string[]> {
  const collected: string[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissingPathError(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (collected.length >= MAX_COMPILED_CANDIDATES) return;
      if (entry.isSymbolicLink()) continue;
      const relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (RESERVED_SEGMENTS.has(entry.name.toLowerCase())) continue;
        await walk(path.join(directory, entry.name), relative);
      } else if (entry.isFile()) {
        collected.push(relative);
      }
    }
  };
  const entries = await readdir(taskRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (collected.length >= MAX_COMPILED_CANDIDATES) break;
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(entry.name.toLowerCase())) continue;
    await walk(path.join(taskRoot, entry.name), entry.name);
  }
  return collected;
}

interface CandidatePath {
  relativePath: string;
  /**
   * Compiled deliverables follow the runner build the way a completed build
   * replaces the task-side output tree; a task-side edit never wins over it.
   */
  compiled: boolean;
}

async function collectGitSourcePaths(runnerRoot: string): Promise<string[]> {
  const [changed, untracked] = await Promise.all([
    gitPathList(['diff', '--name-only', '-z', '--no-renames', 'HEAD', '--'], runnerRoot),
    gitPathList(['ls-files', '-z', '--others', '--exclude-standard'], runnerRoot),
  ]);
  return [...changed, ...untracked];
}

async function collectCandidates(
  sourcePaths: readonly string[],
  compiledPaths: readonly string[],
  previousPaths: readonly string[],
  tempFilePaths: ReadonlySet<string>,
): Promise<CandidatePath[]> {
  const candidates = new Map<string, CandidatePath>();
  // Previous records stay candidates even after Git stops reporting them.
  // That is how a runner revert to HEAD is written back instead of leaving an
  // older agent edit behind in the task directory.
  for (const relativePath of [...sourcePaths, ...previousPaths]) {
    if (!isSourceCandidate(relativePath)) continue;
    if (isTaskTempFilePath(relativePath, tempFilePaths as Set<string>)) continue;
    candidates.set(recordKey(relativePath), { relativePath, compiled: false });
  }
  // Compiled deliverables follow the task directory: only files the task
  // directory already holds are refreshed, never a whole runner build tree.
  for (const relativePath of compiledPaths) {
    if (!isCompiledCandidate(relativePath)) continue;
    if (isTaskTempFilePath(relativePath, tempFilePaths as Set<string>)) continue;
    const key = recordKey(relativePath);
    if (!candidates.has(key)) {
      candidates.set(key, { relativePath, compiled: true });
    }
  }
  return [...candidates.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

type PathOutcome = 'written' | 'unchanged' | 'conflicted' | 'skipped' | 'failed' | 'ignored';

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

async function writeTaskFile(taskFile: string, content: Buffer): Promise<void> {
  const temporary = path.join(
    path.dirname(taskFile),
    `.${path.basename(taskFile)}.od-runner-writeback-${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, content);
    await rename(temporary, taskFile);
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

async function reconcilePath(input: {
  runnerRoot: string;
  taskRoot: string;
  relativePath: string;
  compiled: boolean;
  previous: WritebackRecord | undefined;
}): Promise<{ outcome: PathOutcome; record?: WritebackRecord }> {
  const { runnerRoot, taskRoot, relativePath, compiled, previous } = input;
  const runnerFile = path.join(runnerRoot, ...relativePath.split('/'));
  const runner = await readRunnerFile(runnerFile);
  // A runner deletion never deletes task work. Source deletions stay
  // unresolved and therefore gate strict callers; a compiled output the
  // current build no longer emits is simply left alone.
  if (runner.kind !== 'file') {
    return { outcome: compiled ? 'ignored' : 'skipped' };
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
  if (!compiled) {
    const runnerUnchanged = previous?.digest === digest;
    // A task deletion or edit is intentional until the runner changes again.
    // Without history, an existing different task file is never overwritten.
    if (
      (task.kind === 'missing' && runnerUnchanged)
      || (task.kind === 'file' && (!previous || previous.taskDigest !== task.value.digest))
    ) {
      return { outcome: 'conflicted' };
    }
  }

  // Close the read/decision/write window as far as the filesystem allows. A
  // source task edit that lands now becomes a conflict instead of being
  // silently replaced, and a runner edit is retried on the next round.
  const latestRunner = await readRunnerFile(runnerFile);
  if (latestRunner.kind !== 'file' || latestRunner.value.digest !== digest) {
    return { outcome: 'failed' };
  }
  if (!compiled) {
    const latestTask = await readTaskFile(taskFile);
    if (!taskStateMatches(task, latestTask)) return { outcome: 'conflicted' };
  }
  await writeTaskFile(taskFile, runnerValue.content);
  const verified = await verifyMatchingCopies(runnerFile, taskFile, digest);
  if (!verified) return { outcome: 'failed' };
  protectRunnerFileFromTaskMirror(runnerRoot, relativePath, digest);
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
  result.complete = result.failed.length === 0
    && result.conflicted.length === 0
    && result.skipped.length === 0;
  return result;
}

/**
 * Copy runner changes the agent made into the task directory.
 *
 * The runner is where agents edit and build; the task directory is what gets
 * committed, previewed, and shared. This reconciliation only ever adds or
 * overwrites a path, never deletes. It records what it handled so a task file
 * the user deleted is not resurrected until the runner really changes again.
 * A source path the task directory changed on its own keeps the task bytes; a
 * compiled deliverable follows the runner build instead.
 *
 * Every unresolved source path makes the result incomplete. Strict callers
 * (the default) receive a `GitRunnerWritebackError`; read-only callers may
 * pass `strict: false` and inspect the result themselves.
 */
export async function reconcileGitRunnerWriteback(
  input: GitRunnerWritebackInput,
): Promise<GitRunnerWritebackResult> {
  assertSafeProjectId(input.projectId);
  const result: GitRunnerWritebackResult = {
    written: [],
    unchanged: 0,
    conflicted: [],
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
        sourcePaths = await collectGitSourcePaths(runnerRoot);
      } catch (error) {
        console.warn('[git-runner-writeback] Git status failed:', describeError(error));
        addPath(result.failed, GIT_STATUS_FAILURE);
        return;
      }
      let compiledPaths: string[];
      let tempFilePaths: Set<string>;
      try {
        compiledPaths = await collectTaskCompiledPaths(taskRoot);
        tempFilePaths = await readTaskTempFilePaths(taskRoot);
      } catch (error) {
        console.warn('[git-runner-writeback] task scan failed:', describeError(error));
        addPath(result.failed, TASK_SCAN_FAILURE);
        return;
      }
      const candidates = await collectCandidates(
        sourcePaths,
        compiledPaths,
        [...files.keys()],
        tempFilePaths,
      );
      for (const { relativePath, compiled } of candidates) {
        const key = recordKey(relativePath);
        const outcome = await reconcilePath({
          runnerRoot,
          taskRoot,
          relativePath,
          compiled,
          previous: files.get(key),
        }).catch((error: unknown) => {
          console.warn(
            `[git-runner-writeback] ${relativePath} failed:`,
            describeError(error),
          );
          return { outcome: 'failed' as const };
        });
        if (outcome.outcome === 'written') {
          addPath(result.written, relativePath);
          if (outcome.record) files.set(key, outcome.record);
        } else if (outcome.outcome === 'unchanged') {
          result.unchanged += 1;
          if (outcome.record) files.set(key, outcome.record);
        } else if (outcome.outcome === 'conflicted') {
          addPath(result.conflicted, relativePath);
        } else if (outcome.outcome === 'skipped') {
          addPath(result.skipped, relativePath);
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
