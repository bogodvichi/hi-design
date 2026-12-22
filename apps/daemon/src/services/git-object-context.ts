import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';

import {
  resolveRepositoryObjectCachePath,
  sameRepositoryUrlForCache,
} from '../git-cache-paths.js';

const execFileAsync = promisify(execFile);
const GIT_OBJECT_TIMEOUT_MS = 120_000;
const GIT_OBJECT_MAX_BUFFER = 64 * 1024 * 1024;

/** A read-only snapshot of one branch in the shared object cache. */
export interface GitObjectContext {
  cachePath: string;
  /** Fully resolved commit OID. Every later tree/blob read is pinned to it. */
  revision: string;
}

/** A regular file in a committed tree. Symlinks and gitlinks are omitted. */
export interface GitObjectTreeEntry {
  path: string;
  mode: '100644' | '100755';
  oid: string;
  /** Size of the committed blob in bytes. */
  size: number;
}

async function runGitText(args: readonly string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      timeout: GIT_OBJECT_TIMEOUT_MS,
      maxBuffer: GIT_OBJECT_MAX_BUFFER,
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail = typeof stderr === 'string' ? stderr.trim() : '';
    throw new Error(detail || `git ${args[0] ?? ''} failed`);
  }
}

async function gitSucceeds(args: readonly string[], cwd: string): Promise<boolean> {
  try {
    await runGitText(args, cwd);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the branch without changing the cache. The local branch ref is the
 * authority unless it is the recorded base of a newer tracking ref, which is
 * how a native push can advance origin without another fetch.
 */
export async function resolveGitObjectContext(input: {
  dataDir: string;
  repositoryUrl: string;
  branch: string;
}): Promise<GitObjectContext> {
  const repositoryUrl = input.repositoryUrl.trim();
  const branch = input.branch.trim();
  if (!repositoryUrl || !branch) throw new Error('git object context requires a repository and branch');
  const cachePath = await resolveRepositoryObjectCachePath(input.dataDir, repositoryUrl);
  if (!(await stat(cachePath).catch(() => null))?.isDirectory()) {
    throw new Error('git object cache is not available');
  }
  if (!await gitSucceeds(['check-ref-format', '--branch', branch], cachePath)) {
    throw new Error(`invalid git branch: ${branch}`);
  }
  const configuredUrl = (await runGitText(['config', '--get', 'remote.origin.url'], cachePath)).trim();
  if (!sameRepositoryUrlForCache(configuredUrl, repositoryUrl)) {
    throw new Error('git object cache key collision; remove the conflicting cache directory');
  }

  const localRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/origin/${branch}`;
  const baseRef = `refs/od/context-base/${branch}`;
  const output = await runGitText(
    ['for-each-ref', '--format=%(refname) %(objectname)', '--', localRef, trackingRef, baseRef],
    cachePath,
  );
  const refs = new Map(output.trim().split(/\r?\n/u).flatMap((line) => {
    const separator = line.indexOf(' ');
    return separator > 0 ? [[line.slice(0, separator), line.slice(separator + 1)] as const] : [];
  }));
  const local = refs.get(localRef);
  if (!local) throw new Error(`selected git branch does not exist: ${branch}`);
  const tracking = refs.get(trackingRef);
  const base = refs.get(baseRef);
  const candidate = tracking && tracking !== local && base === local
    && await gitSucceeds(['merge-base', '--is-ancestor', local, tracking], cachePath)
    ? tracking
    : local;
  const revision = (await runGitText(['rev-parse', '--verify', `${candidate}^{commit}`], cachePath)).trim();
  return { cachePath, revision };
}

function parseGitObjectTree(output: string): GitObjectTreeEntry[] {
  const entries: GitObjectTreeEntry[] = [];
  for (const record of output.split('\0')) {
    if (!record) continue;
    const separator = record.indexOf('\t');
    if (separator < 0) continue;
    const [mode, type, oid, rawSize] = record.slice(0, separator).trim().split(/\s+/u);
    const size = Number(rawSize);
    const relativePath = record.slice(separator + 1);
    // Symlinks can point outside the repository and gitlinks identify another
    // repository. Neither is a readable repository page/resource.
    if (
      type !== 'blob'
      || (mode !== '100644' && mode !== '100755')
      || !oid
      || !relativePath
      || !Number.isSafeInteger(size)
      || size < 0
    ) continue;
    entries.push({ path: relativePath, mode, oid, size });
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

/** List regular committed files at the context's pinned revision. */
export async function listGitObjectTree(context: GitObjectContext): Promise<GitObjectTreeEntry[]> {
  const output = await runGitText(
    ['ls-tree', '-r', '-l', '-z', '--full-tree', context.revision],
    context.cachePath,
  );
  return parseGitObjectTree(output);
}

/**
 * Resolve one exact committed path without walking the complete tree.
 * Directory entries, symlinks, and gitlinks are never returned.
 */
export async function findGitObjectTreeEntry(
  context: GitObjectContext,
  relativePath: string,
): Promise<GitObjectTreeEntry | null> {
  const output = await runGitText(
    [
      '--literal-pathspecs',
      'ls-tree',
      '-r',
      '-l',
      '-z',
      '--full-tree',
      context.revision,
      '--',
      relativePath,
    ],
    context.cachePath,
  );
  return parseGitObjectTree(output).find(entry => entry.path === relativePath) ?? null;
}

/** Commit time in milliseconds, used as stable metadata for virtual pages. */
export async function readGitObjectCommitTimestamp(context: GitObjectContext): Promise<number> {
  const seconds = Number((await runGitText(
    ['show', '-s', '--format=%ct', context.revision],
    context.cachePath,
  )).trim());
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    throw new Error('git object context has an invalid commit timestamp');
  }
  return seconds * 1_000;
}

/** Read one immutable object, optionally stopping after a prefix. */
export async function readGitObjectBlob(
  context: GitObjectContext,
  oid: string,
  options: { maxBytes?: number; truncate?: boolean } = {},
): Promise<Buffer> {
  if (!/^[a-f0-9]{40,64}$/u.test(oid)) throw new Error('invalid git object id');
  const maxBytes = options.maxBytes ?? GIT_OBJECT_MAX_BUFFER;
  return await new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', ['cat-file', 'blob', oid], {
      cwd: context.cachePath,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    const stderr: Buffer[] = [];
    let received = 0;
    let settled = false;
    const finish = (result: Buffer | Error) => {
      if (settled) return;
      settled = true;
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      const remaining = maxBytes - received;
      if (remaining <= 0) {
        if (options.truncate) {
          child.kill();
          finish(Buffer.concat(chunks, received));
        } else {
          child.kill();
          finish(new Error('git object exceeds the read limit'));
        }
        return;
      }
      const accepted = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(accepted);
      received += accepted.length;
      if (accepted.length < chunk.length) {
        if (options.truncate) {
          child.kill();
          finish(Buffer.concat(chunks, received));
        } else {
          child.kill();
          finish(new Error('git object exceeds the read limit'));
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', error => finish(error));
    child.on('close', (code) => {
      if (settled) return;
      if (code === 0) finish(Buffer.concat(chunks, received));
      else finish(new Error(Buffer.concat(stderr).toString('utf8').trim() || 'git cat-file failed'));
    });
  });
}
