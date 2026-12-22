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
  /** Re-read every candidate instead of trusting unchanged size and mtime. */
  force?: boolean;
}

export interface GitRunnerWritebackResult {
  /** Repository-relative paths this run copied into the task directory. */
  written: string[];
  /** Candidates whose task copy already matched the runner. */
  unchanged: number;
  /** Candidates left alone because the task directory changed on its own. */
  conflicted: string[];
}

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
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<WritebackState>;
    if (parsed?.version !== STATE_VERSION) return files;
    // A different runner (branch switch or rebuild) has its own history, so
    // its records must never decide what this runner may write back.
    if (typeof parsed.runnerRoot !== 'string' || pathKey(parsed.runnerRoot) !== pathKey(runnerRoot)) {
      return files;
    }
    for (const [key, value] of Object.entries(parsed.files ?? {})) {
      if (isWritebackRecord(value)) files.set(key, value);
    }
  } catch {
    // A missing or unreadable state file simply means "no history yet".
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
  const current = await readFile(file, 'utf8').catch(() => null);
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
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: GIT_COMMAND_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      windowsHide: true,
    });
    return stdout.split('\0').filter(Boolean).map(entry => entry.split('\\').join('/'));
  } catch {
    // A runner without HEAD, or a Git failure, reports no candidates. Never
    // guess: writing back an unknown path is worse than skipping this round.
    return [];
  }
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
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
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
  for (const entry of await readdir(taskRoot, { withFileTypes: true }).catch(() => [])) {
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

async function collectCandidates(
  runnerRoot: string,
  taskRoot: string,
  tempFilePaths: ReadonlySet<string>,
): Promise<CandidatePath[]> {
  const [changed, untracked, compiled] = await Promise.all([
    gitPathList(['diff', '--name-only', '-z', '--no-renames', 'HEAD', '--'], runnerRoot),
    gitPathList(['ls-files', '-z', '--others', '--exclude-standard'], runnerRoot),
    collectTaskCompiledPaths(taskRoot),
  ]);
  const candidates = new Map<string, CandidatePath>();
  for (const relativePath of [...changed, ...untracked]) {
    if (!isSourceCandidate(relativePath)) continue;
    if (isTaskTempFilePath(relativePath, tempFilePaths as Set<string>)) continue;
    candidates.set(recordKey(relativePath), { relativePath, compiled: false });
  }
  // Compiled deliverables follow the task directory: only files the task
  // directory already holds are refreshed, never a whole runner build tree.
  for (const relativePath of compiled) {
    if (!isCompiledCandidate(relativePath)) continue;
    if (isTaskTempFilePath(relativePath, tempFilePaths as Set<string>)) continue;
    const key = recordKey(relativePath);
    if (!candidates.has(key)) {
      candidates.set(key, { relativePath, compiled: true });
    }
  }
  return [...candidates.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

type PathOutcome = 'written' | 'unchanged' | 'conflicted' | 'skipped';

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

async function reconcilePath(input: {
  runnerRoot: string;
  taskRoot: string;
  relativePath: string;
  compiled: boolean;
  previous: WritebackRecord | undefined;
  force: boolean;
}): Promise<{ outcome: PathOutcome; record?: WritebackRecord }> {
  const { runnerRoot, taskRoot, relativePath, compiled, previous, force } = input;
  const runnerFile = path.join(runnerRoot, ...relativePath.split('/'));
  const info = await lstat(runnerFile).catch(() => null);
  // A runner deletion never deletes task work; the path is simply not a
  // candidate this round.
  if (!info?.isFile() || info.isSymbolicLink()) return { outcome: 'skipped' };
  if (info.size > MAX_FILE_BYTES) return { outcome: 'skipped' };
  if (!force && previous && previous.size === info.size && previous.mtimeMs === info.mtimeMs) {
    return { outcome: 'unchanged', ...(previous ? { record: previous } : {}) };
  }
  const content = await readFile(runnerFile);
  const digest = gitContextFileRevision(content);
  if (previous && previous.digest === digest) {
    // Same bytes as the last handled change: nothing new to write, and a task
    // file the user deleted stays deleted.
    return { outcome: 'unchanged', record: previous };
  }
  let taskFile: string;
  try {
    taskFile = await resolveGitContextTaskFile(taskRoot, relativePath);
  } catch (error) {
    console.warn(
      `[git-runner-writeback] task path unavailable for ${relativePath}:`,
      error instanceof Error ? error.message : error,
    );
    return { outcome: 'skipped' };
  }
  const record: WritebackRecord = {
    digest,
    size: info.size,
    mtimeMs: info.mtimeMs,
    taskDigest: digest,
  };
  const existing = await readFile(taskFile).catch(() => null);
  if (existing === null) {
    await writeTaskFile(taskFile, content);
    protectRunnerFileFromTaskMirror(runnerRoot, relativePath, digest);
    return { outcome: 'written', record };
  }
  const taskDigest = gitContextFileRevision(existing);
  if (taskDigest === digest) return { outcome: 'unchanged', record };
  // Both sides moved since the last writeback. The task directory owns its
  // files, so the runner change is dropped and retried on the next round.
  if (!compiled && (!previous || previous.taskDigest !== taskDigest)) {
    return { outcome: 'conflicted' };
  }
  await writeTaskFile(taskFile, content);
  protectRunnerFileFromTaskMirror(runnerRoot, relativePath, digest);
  return { outcome: 'written', record };
}

/**
 * Copy runner changes the agent made into the task directory.
 *
 * The runner is where agents edit and build; the task directory is what gets
 * committed, previewed, and shared. This reconciliation only ever adds or
 * overwrites a path, never deletes, and it records what it handled so a task
 * file the user deleted is not resurrected until the runner really changes
 * again. A source path the task directory changed on its own keeps the task
 * bytes; a compiled deliverable follows the runner build instead.
 */
export async function reconcileGitRunnerWriteback(
  input: GitRunnerWritebackInput,
): Promise<GitRunnerWritebackResult> {
  assertSafeProjectId(input.projectId);
  const result: GitRunnerWritebackResult = { written: [], unchanged: 0, conflicted: [] };
  await withProjectGitRuntimeRunnerOperation(input.runnerRoot, async () => {
    const runnerRoot = await realpath(input.runnerRoot).catch(() => null);
    const taskRoot = await realpath(input.taskRoot).catch(() => null);
    if (!runnerRoot || !taskRoot) return;
    if (!(await stat(taskRoot).catch(() => null))?.isDirectory()) return;
    const stateFile = writebackStateFile(input.dataDir, input.projectId);
    const files = await readState(stateFile, runnerRoot);
    const tempFilePaths = await readTaskTempFilePaths(taskRoot);
    const candidates = await collectCandidates(runnerRoot, taskRoot, tempFilePaths);
    for (const { relativePath, compiled } of candidates) {
      const key = recordKey(relativePath);
      const outcome = await reconcilePath({
        runnerRoot,
        taskRoot,
        relativePath,
        compiled,
        previous: files.get(key),
        force: input.force === true,
      }).catch((error: unknown) => {
        console.warn(
          `[git-runner-writeback] ${relativePath} failed:`,
          error instanceof Error ? error.message : error,
        );
        return { outcome: 'skipped' as const };
      });
      if (outcome.outcome === 'written') {
        result.written.push(relativePath);
        if (outcome.record) files.set(key, outcome.record);
      } else if (outcome.outcome === 'unchanged') {
        result.unchanged += 1;
        if (outcome.record) files.set(key, outcome.record);
      } else if (outcome.outcome === 'conflicted') {
        result.conflicted.push(relativePath);
      }
    }
    await writeState(stateFile, runnerRoot, files);
  });
  return result;
}
