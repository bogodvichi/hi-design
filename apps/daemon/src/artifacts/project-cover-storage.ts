import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { PROJECT_GIT_WORKTREE_DIR_NAME, projectDir } from '../projects.js';

export const PROJECT_COVER_FILE_NAME = '.cover.png';
export const PROJECT_COVER_TEMP_FILE_NAME = '.cover.tmp.png';

/**
 * Cover placement only depends on the optional imported-folder root. Keeping
 * this structural boundary lets persisted metadata and route-local metadata
 * records share the same resolver without asserting a complete project shape.
 */
export type ProjectCoverMetadata = { baseDir?: unknown } | null | undefined;

function resolveAbsoluteProjectBaseDir(
  metadata: ProjectCoverMetadata,
): string | null {
  const baseDir = metadata?.baseDir;
  if (typeof baseDir !== 'string') return null;
  const normalized = path.normalize(baseDir);
  return path.isAbsolute(normalized) ? normalized : null;
}

/**
 * The task root owns daemon-generated task metadata. Git-backed task files
 * live below `.worktree`, but the cover always belongs to the outer root.
 */
export function resolveProjectTaskRoot(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): string {
  const baseDir = resolveAbsoluteProjectBaseDir(metadata);
  if (baseDir) return baseDir;
  return projectDir(projectsRoot, projectId);
}

export function resolveProjectCoverWritePath(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): string {
  return path.join(
    resolveProjectTaskRoot(projectsRoot, projectId, metadata),
    PROJECT_COVER_FILE_NAME,
  );
}

export function resolveProjectCoverTempPath(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): string {
  return path.join(
    resolveProjectTaskRoot(projectsRoot, projectId, metadata),
    PROJECT_COVER_TEMP_FILE_NAME,
  );
}

export function resolveLegacyProjectCoverPath(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): string {
  return path.join(
    resolveProjectTaskRoot(projectsRoot, projectId, metadata),
    PROJECT_GIT_WORKTREE_DIR_NAME,
    PROJECT_COVER_FILE_NAME,
  );
}

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/**
 * Resolve the cover that may be served. The outer cover is authoritative
 * whenever it exists, including when it is empty; only an absent outer cover
 * falls back to the legacy `.worktree/.cover.png` location.
 */
export async function resolveReadableProjectCoverPath(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): Promise<string | null> {
  const outerPath = resolveProjectCoverWritePath(projectsRoot, projectId, metadata);
  try {
    await stat(outerPath);
    return outerPath;
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  const legacyPath = resolveLegacyProjectCoverPath(projectsRoot, projectId, metadata);
  try {
    await stat(legacyPath);
    return legacyPath;
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

export interface ProjectCoverReadResult {
  path: string;
  buffer: Buffer;
}

/** Read the authoritative cover without ever falling back past an outer file. */
export async function readProjectCover(
  projectsRoot: string,
  projectId: string,
  metadata?: ProjectCoverMetadata,
): Promise<ProjectCoverReadResult | null> {
  const outerPath = resolveProjectCoverWritePath(projectsRoot, projectId, metadata);
  try {
    return { path: outerPath, buffer: await readFile(outerPath) };
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  const legacyPath = resolveLegacyProjectCoverPath(projectsRoot, projectId, metadata);
  try {
    return { path: legacyPath, buffer: await readFile(legacyPath) };
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}
