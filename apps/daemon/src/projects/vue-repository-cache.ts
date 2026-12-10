import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { VueArtifactDetection } from './vue-artifact.js';
import {
  GIT_CONTEXT_CACHE_DIR_NAME,
  branchCacheKey,
  gitContextRepositoryDir,
  legacyBranchCacheKey,
  legacyRepositoryCacheKey,
  normalizedRepositoryUrlForCache,
} from '../git-cache-paths.js';

const CACHE_VERSION = 1;

export interface VueRepositoryCacheInput {
  dataDir: string;
  repositoryUrl: string;
  branch: string;
}

export function vueRepositoryCachePath(
  input: VueRepositoryCacheInput,
): string {
  return path.join(
    gitContextRepositoryDir(input.dataDir, input.repositoryUrl),
    `${branchCacheKey(input.branch)}.vue-classification.json`,
  );
}

function legacyVueRepositoryCachePath(input: VueRepositoryCacheInput): string {
  return path.join(
    input.dataDir,
    GIT_CONTEXT_CACHE_DIR_NAME,
    legacyRepositoryCacheKey(input.repositoryUrl),
    `${legacyBranchCacheKey(input.branch)}.vue-classification.json`,
  );
}

function cacheRecordFromDetection(
  input: VueRepositoryCacheInput,
  detection: VueArtifactDetection,
): Record<string, unknown> {
  return {
    version: CACHE_VERSION,
    repositoryUrl: normalizedRepositoryUrlForCache(input.repositoryUrl),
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
    source.repositoryUrl !== normalizedRepositoryUrlForCache(input.repositoryUrl)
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
  for (const cachePath of [vueRepositoryCachePath(input), legacyVueRepositoryCachePath(input)]) {
    try {
      const text = await readFile(cachePath, 'utf8');
      const detection = detectionFromCacheRecord(input, JSON.parse(text));
      if (detection) return detection;
    } catch {
      // Try the legacy layout before treating the classification as absent.
    }
  }
  return null;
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
