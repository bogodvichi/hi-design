import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { toHttpsGitRemoteUrl } from './services/git-remote-url.js';

export const GIT_OBJECT_CACHE_DIR_NAME = 'git-object-cache';
export const GIT_CONTEXT_CACHE_DIR_NAME = 'git-context-cache';
export const GIT_RUNNER_WRITEBACK_DIR_NAME = 'git-runner-writeback';
export const GIT_CONTEXT_RUNNERS_DIR_NAME = 'runners';

// 80 bits of SHA-256 in 16 lowercase base32 characters. The alphabet is safe
// on case-insensitive filesystems and avoids lookalike characters.
const SHORT_KEY_BYTES = 10;
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function shortKey(value: string): string {
  return base32Lower(createHash('sha256').update(value).digest().subarray(0, SHORT_KEY_BYTES));
}

export function normalizedRepositoryUrlForCache(repositoryUrl: string): string {
  return repositoryUrl.trim().replace(/\/+$/u, '').replace(/\.git$/iu, '');
}

export function sameRepositoryUrlForCache(left: string, right: string): boolean {
  if (normalizedRepositoryUrlForCache(left) === normalizedRepositoryUrlForCache(right)) {
    return true;
  }
  // An HTTPS fallback can leave `origin` on the HTTPS form of a configured
  // SSH address, so that cache must still match the configured address. The
  // cache key itself stays on the configured address: moving it would orphan
  // existing caches and the task worktrees that record their absolute path.
  return normalizedRepositoryUrlForCache(toHttpsGitRemoteUrl(left))
    === normalizedRepositoryUrlForCache(toHttpsGitRemoteUrl(right));
}

export function repositoryCacheKey(repositoryUrl: string): string {
  return shortKey(normalizedRepositoryUrlForCache(repositoryUrl));
}

export function branchCacheKey(branch: string): string {
  return shortKey(branch.trim());
}

export function gitContextRepositoryDir(dataDir: string, repositoryUrl: string): string {
  return path.join(dataDir, GIT_CONTEXT_CACHE_DIR_NAME, repositoryCacheKey(repositoryUrl));
}

export function gitContextRunnersDir(dataDir: string, repositoryUrl: string, branch: string): string {
  return path.join(
    gitContextRepositoryDir(dataDir, repositoryUrl),
    GIT_CONTEXT_RUNNERS_DIR_NAME,
    branchCacheKey(branch),
  );
}

/**
 * Git platform roots that are daemon-owned, but receive task runtime writes
 * through managed runner and writeback flows.
 */
export function gitPlatformDataRoots(dataDir: string): string[] {
  return [
    GIT_CONTEXT_CACHE_DIR_NAME,
    GIT_OBJECT_CACHE_DIR_NAME,
    GIT_RUNNER_WRITEBACK_DIR_NAME,
  ].map(dirName => path.join(dataDir, dirName));
}

function assertRunnerProjectId(projectId: string): void {
  if (typeof projectId !== 'string' || projectId.length === 0 || projectId.length > 128
    || /^\.+$/u.test(projectId) || !/^[A-Za-z0-9._-]+$/u.test(projectId)) {
    throw new Error('invalid project id for git runtime runner');
  }
}

/**
 * Writable per-task runner used only to execute repository code (install,
 * build, preview). Repository reads use the shared object cache plus the
 * sparse task worktree, so a runner is not required for context.
 */
export function gitContextRunnerPath(
  dataDir: string,
  repositoryUrl: string,
  branch: string,
  projectId: string,
): string {
  assertRunnerProjectId(projectId);
  return path.join(gitContextRunnersDir(dataDir, repositoryUrl, branch), projectId);
}

export function repositoryObjectCachePath(dataDir: string, repositoryUrl: string): string {
  return path.join(dataDir, GIT_OBJECT_CACHE_DIR_NAME, `${repositoryCacheKey(repositoryUrl)}.git`);
}

/** Full-length keys used before short cache keys; kept for read-only fallback. */
export function legacyRepositoryCacheKey(repositoryUrl: string): string {
  return createHash('sha256').update(normalizedRepositoryUrlForCache(repositoryUrl)).digest('hex');
}

export function legacyBranchCacheKey(branch: string): string {
  return createHash('sha256').update(branch.trim()).digest('hex');
}

export function legacyRepositoryObjectCachePath(dataDir: string, repositoryUrl: string): string {
  return path.join(
    dataDir,
    GIT_OBJECT_CACHE_DIR_NAME,
    `${legacyRepositoryCacheKey(repositoryUrl)}.git`,
  );
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * New object caches use short keys. An existing full-length cache stays in
 * place because task worktrees record its absolute path; moving it would
 * invalidate them. The long path is internal and never used as a runtime root.
 */
export async function resolveRepositoryObjectCachePath(
  dataDir: string,
  repositoryUrl: string,
): Promise<string> {
  const shortPath = repositoryObjectCachePath(dataDir, repositoryUrl);
  if (await isDirectory(shortPath)) return shortPath;
  const legacyPath = legacyRepositoryObjectCachePath(dataDir, repositoryUrl);
  return await isDirectory(legacyPath) ? legacyPath : shortPath;
}
