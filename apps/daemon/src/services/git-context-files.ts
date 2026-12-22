import { createHash, randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

/** A task-side path that cannot safely hold the requested relative file. */
export class GitContextTaskPathError extends Error {
  readonly code = 'GIT_CONTEXT_TASK_PATH_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'GitContextTaskPathError';
  }
}

export interface GitContextFileOperations {
  readFile(file: string): Promise<Buffer>;
  writeFile(file: string, content: Buffer): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  remove(file: string): Promise<void>;
}

const defaultOperations: GitContextFileOperations = {
  readFile: file => readFile(file),
  writeFile: (file, content) => writeFile(file, content),
  rename: (from, to) => rename(from, to),
  link: (from, to) => link(from, to),
  remove: file => rm(file, { force: true }),
};

function normalizeForComparison(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

export function gitContextPathContains(parent: string, child: string): boolean {
  const parentKey = normalizeForComparison(path.resolve(parent));
  const childKey = normalizeForComparison(path.resolve(child));
  return childKey === parentKey
    || childKey.startsWith(parentKey.endsWith(path.sep) ? parentKey : `${parentKey}${path.sep}`);
}

function assertContained(root: string, candidate: string): void {
  if (!gitContextPathContains(root, candidate)) {
    throw new GitContextTaskPathError('task file path escapes the task directory');
  }
}

async function assertRealDirectory(root: string, candidate: string): Promise<string> {
  const info = await lstat(candidate).catch(() => null);
  if (info) {
    if (info.isSymbolicLink()) {
      throw new GitContextTaskPathError('task file parent cannot be a symbolic link');
    }
    if (!info.isDirectory()) {
      throw new GitContextTaskPathError('task file parent is not a directory');
    }
  } else {
    await mkdir(candidate);
    const created = await lstat(candidate).catch(() => null);
    if (!created?.isDirectory() || created.isSymbolicLink()) {
      throw new GitContextTaskPathError('task file parent could not be created safely');
    }
  }
  const resolved = await realpath(candidate).catch(() => null);
  if (!resolved) throw new GitContextTaskPathError('task file parent could not be resolved');
  assertContained(root, resolved);
  return resolved;
}

/**
 * Resolve a repository-relative task copy without allowing a symlink,
 * junction, or non-directory parent to redirect the write outside the task
 * root. Existing files must be regular files; a missing target is returned as
 * the path its verified parent will contain.
 */
export async function resolveGitContextTaskFile(
  taskRoot: string,
  relativePath: string,
): Promise<string> {
  const root = await realpath(taskRoot).catch(() => null);
  if (!root || !(await stat(root).catch(() => null))?.isDirectory()) {
    throw new GitContextTaskPathError('task directory is unavailable');
  }
  const segments = relativePath.split('/').filter(Boolean);
  if (
    segments.length === 0
    || segments.some(segment => (
      segment === '.'
      || segment === '..'
      || segment.includes('\0')
      || segment.includes('\\')
      || segment.includes(':')
    ))
  ) {
    throw new GitContextTaskPathError('task file path is invalid');
  }

  let parent = root;
  for (const segment of segments.slice(0, -1)) {
    parent = await assertRealDirectory(root, path.join(parent, segment));
  }
  const target = path.join(parent, segments.at(-1)!);
  const existing = await lstat(target).catch(() => null);
  if (existing) {
    if (existing.isSymbolicLink()) {
      throw new GitContextTaskPathError('task file cannot be a symbolic link');
    }
    if (!existing.isFile()) {
      throw new GitContextTaskPathError('task file path is not a regular file');
    }
    const resolved = await realpath(target).catch(() => null);
    if (!resolved) throw new GitContextTaskPathError('task file could not be resolved');
    assertContained(root, resolved);
    return resolved;
  }
  return target;
}

export function gitContextFileRevision(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function temporaryPath(file: string): string {
  return path.join(
    path.dirname(file),
    `.${path.basename(file)}.od-git-context-${randomUUID()}.tmp`,
  );
}

export interface GitContextFilePairWriteResult {
  runnerFile: string;
  taskFile: string;
  revision: string;
  size: number;
  mtime: number;
}

export interface GitContextTaskFileWriteResult {
  taskFile: string;
  revision: string;
  size: number;
  mtime: number;
}

/**
 * Atomically materialize one repository page into the task directory.
 *
 * This is the no-runner path: object-cache bytes stay read-only until the
 * user edits a page, and only that edited path becomes task-owned work.
 */
export async function writeGitContextTaskFile(input: {
  taskFile: string;
  content: Buffer;
  /** Atomically refuse to replace a task file created by another writer. */
  mustNotExist?: boolean;
  operations?: GitContextFileOperations;
}): Promise<GitContextTaskFileWriteResult> {
  const operations = input.operations ?? defaultOperations;
  const taskTemporary = temporaryPath(input.taskFile);
  try {
    await operations.writeFile(taskTemporary, input.content);
    // A hard link publishes the complete temporary file under the final name
    // and fails atomically with EEXIST when another surface won the race.
    if (input.mustNotExist) await operations.link(taskTemporary, input.taskFile);
    else await operations.rename(taskTemporary, input.taskFile);
  } finally {
    await operations.remove(taskTemporary).catch(() => undefined);
  }
  const info = await stat(input.taskFile);
  return {
    taskFile: input.taskFile,
    revision: gitContextFileRevision(input.content),
    size: info.size,
    mtime: Math.round(info.mtimeMs),
  };
}

/**
 * Atomically update the runner file and its same-path task copy.
 *
 * Both temporary files are fully written before either destination changes.
 * The runner is committed first so an active preview sees the new bytes; the
 * task copy is the durable task-owned file. If the task rename then fails,
 * the previous runner bytes are restored with another atomic rename so
 * neither side can observe a partial or mismatched save.
 */
export async function writeGitContextFilePair(input: {
  runnerFile: string;
  taskFile: string;
  content: Buffer;
  operations?: GitContextFileOperations;
}): Promise<GitContextFilePairWriteResult> {
  const operations = input.operations ?? defaultOperations;
  const previousRunner = await operations.readFile(input.runnerFile);
  const runnerTemporary = temporaryPath(input.runnerFile);
  const taskTemporary = temporaryPath(input.taskFile);
  const rollbackTemporary = temporaryPath(input.runnerFile);
  const temporaryFiles = [runnerTemporary, taskTemporary, rollbackTemporary];
  try {
    await operations.writeFile(runnerTemporary, input.content);
    await operations.writeFile(taskTemporary, input.content);
    await operations.rename(runnerTemporary, input.runnerFile);
    try {
      await operations.rename(taskTemporary, input.taskFile);
    } catch (taskError) {
      // The task destination did not change. Restore the runner before
      // surfacing the failure so both sides retain their pre-save bytes.
      try {
        await operations.writeFile(rollbackTemporary, previousRunner);
        await operations.rename(rollbackTemporary, input.runnerFile);
      } catch (rollbackError) {
        // Last-resort direct restore. This is still inside the runner lock and
        // is preferable to leaving a successfully renamed runner behind.
        await operations.writeFile(input.runnerFile, previousRunner).catch(() => undefined);
        throw new AggregateError(
          [taskError, rollbackError],
          'git context task write failed and the runner could not be restored',
        );
      }
      throw taskError;
    }
  } finally {
    await Promise.all(temporaryFiles.map(file => operations.remove(file).catch(() => undefined)));
  }
  const info = await stat(input.runnerFile);
  return {
    runnerFile: input.runnerFile,
    taskFile: input.taskFile,
    revision: gitContextFileRevision(input.content),
    size: info.size,
    mtime: Math.round(info.mtimeMs),
  };
}
