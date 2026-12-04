import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { VueArtifactDetection } from './vue-artifact.js';

const CACHE_VERSION = 1;
const GIT_CONTEXT_CACHE_DIR_NAME = 'git-context-cache';

export interface VueRepositoryCacheInput {
  dataDir: string;
  repositoryUrl: string;
  branch: string;
}

function normalizedRepositoryUrl(repositoryUrl: string): string {
  return repositoryUrl.trim().replace(/\/+$/u, '').replace(/\.git$/iu, '');
}

export function vueRepositoryCachePath(
  input: VueRepositoryCacheInput,
): string {
  const repositoryKey = createHash('sha256')
    .update(normalizedRepositoryUrl(input.repositoryUrl))
    .digest('hex');
  const branchKey = createHash('sha256')
    .update(input.branch.trim())
    .digest('hex');
  return path.join(
    input.dataDir,
    GIT_CONTEXT_CACHE_DIR_NAME,
    repositoryKey,
    `${branchKey}.vue-classification.json`,
  );
}

function cacheRecordFromDetection(
  input: VueRepositoryCacheInput,
  detection: VueArtifactDetection,
): Record<string, unknown> {
  return {
    version: CACHE_VERSION,
    repositoryUrl: normalizedRepositoryUrl(input.repositoryUrl),
    branch: input.branch.trim(),
    framework: detection.framework,
    status: detection.status,
    checkedAt: Date.now(),
  };
}

function detectionFromCacheRecord(
  input: VueRepositoryCacheInput,
  record: unknown,
): VueArtifactDetection | null {
  if (typeof record !== 'object' || record === null) return null;
  const source = record as Record<string, unknown>;
  if (source.version !== CACHE_VERSION) return null;
  if (
    source.repositoryUrl !== normalizedRepositoryUrl(input.repositoryUrl)
    || source.branch !== input.branch.trim()
  ) return null;
  if (
    (source.framework !== 'vue' && source.framework !== 'other')
    || (source.status !== 'confirmed' && source.status !== 'not-applicable')
  ) return null;
  return {
    framework: source.framework,
    status: source.status,
    scanComplete: true,
  };
}

export async function readVueRepositoryCache(
  input: VueRepositoryCacheInput,
): Promise<VueArtifactDetection | null> {
  try {
    const text = await readFile(vueRepositoryCachePath(input), 'utf8');
    return detectionFromCacheRecord(input, JSON.parse(text));
  } catch {
    return null;
  }
}

export async function writeVueRepositoryCache(
  input: VueRepositoryCacheInput,
  detection: VueArtifactDetection,
): Promise<void> {
  if (
    !detection.framework
    || (detection.status !== 'confirmed' && detection.status !== 'not-applicable')
  ) return;

  const cachePath = vueRepositoryCachePath(input);
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(
    cachePath,
    `${JSON.stringify(cacheRecordFromDetection(input, detection))}\n`,
    'utf8',
  );
}
