import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const TASK_TEMP_FILES_MANIFEST_NAME = '.temp.task.files.json';
export const PROJECT_GIT_WORKTREE_DIR_NAME = '.worktree';

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_MANIFEST_FILES = 512;

type TaskTempFilesManifest = {
  files?: unknown;
};

type TaskTempFilesManifestFile = {
  path?: unknown;
};

function isSafeTaskTempFilePath(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const normalized = raw.replace(/\\/g, '/');
  if (!normalized || normalized.includes('\0') || /^[A-Za-z]:/.test(normalized) || normalized.startsWith('/')) return false;
  const segments = normalized.split('/').filter(Boolean);
  if (!segments.length || segments.some(segment => segment === '.' || segment === '..')) return false;
  if (segments.some(segment => segment === '.file-versions' || segment === '.live-artifacts')) return false;
  if (segments.some(segment => segment.startsWith('.'))) return false;
  // Compiled deliverables are a separate display and staleness contract. A
  // helper-file manifest may never claim or hide them.
  if (normalized === 'preview-dist' || normalized.startsWith('preview-dist/')) return false;
  return true;
}

function parseTaskTempFilesManifest(raw: string): string[] {
  let manifest: TaskTempFilesManifest;
  try {
    manifest = JSON.parse(raw) as TaskTempFilesManifest;
  } catch {
    return [];
  }
  if (!manifest || !Array.isArray(manifest.files)) return [];
  const paths = new Set<string>();
  for (const entry of manifest.files.slice(0, MAX_MANIFEST_FILES)) {
    const candidate = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object'
        ? (entry as TaskTempFilesManifestFile).path
        : undefined);
    if (!isSafeTaskTempFilePath(candidate)) continue;
    paths.add(normalizeTaskTempFilePath(candidate));
    if (paths.size >= MAX_MANIFEST_FILES) break;
  }
  return [...paths];
}

export function normalizeTaskTempFilePath(relativePath: unknown): string {
  return String(relativePath ?? '').replace(/\\/g, '/');
}

/**
 * The task root that owns a Git-backed task's `.worktree`. Deliverables live
 * inside the worktree; platform state resolves beside it.
 */
export function outerTaskRoot(projectRoot: string): string {
  return path.basename(projectRoot).toLowerCase() === PROJECT_GIT_WORKTREE_DIR_NAME
    ? path.dirname(projectRoot)
    : projectRoot;
}

/** Git-backed tasks keep the manifest outside their nested worktree. */
export function taskTempFilesManifestPath(projectRoot: string): string {
  return path.join(outerTaskRoot(projectRoot), TASK_TEMP_FILES_MANIFEST_NAME);
}

export async function readTaskTempFilePaths(projectRoot: string): Promise<Set<string>> {
  const manifestPath = taskTempFilesManifestPath(projectRoot);
  try {
    const info = await stat(manifestPath);
    if (!info.isFile()) return new Set();
    const raw = await readFile(manifestPath, 'utf8');
    if (raw.length > MAX_MANIFEST_BYTES) return new Set();
    return new Set(parseTaskTempFilesManifest(raw));
  } catch {
    return new Set();
  }
}

export function isTaskTempFilePath(relativePath: string, tempFilePaths: Set<string>): boolean {
  return tempFilePaths.has(normalizeTaskTempFilePath(relativePath));
}
