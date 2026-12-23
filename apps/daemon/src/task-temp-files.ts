import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const TASK_TEMP_FILES_MANIFEST_NAME = '.temp.task.files.json';
export const PROJECT_GIT_WORKTREE_DIR_NAME = '.worktree';

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_MANIFEST_FILES = 512;
const MAX_REASON_LENGTH = 1024;
const RENAME_RETRYABLE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const manifestLocks = new Map<string, Promise<unknown>>();

export type TaskTempFileRegistration = string | { path: string; reason?: string };

export interface TaskTempFileEntry {
  path: string;
  reason?: string;
}

type TaskTempFilesManifest = {
  files?: unknown;
};

type TaskTempFilesManifestFile = {
  path?: unknown;
  reason?: unknown;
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

function cleanTaskTempFileReason(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_REASON_LENGTH);
}

function parseTaskTempFileEntries(raw: string): TaskTempFileEntry[] {
  let manifest: TaskTempFilesManifest;
  try {
    manifest = JSON.parse(raw) as TaskTempFilesManifest;
  } catch {
    return [];
  }
  if (!manifest || !Array.isArray(manifest.files)) return [];
  const entries: TaskTempFileEntry[] = [];
  const indexByPath = new Map<string, number>();
  for (const entry of manifest.files) {
    const candidate = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object'
        ? (entry as TaskTempFilesManifestFile).path
        : undefined);
    if (!isSafeTaskTempFilePath(candidate)) continue;
    const normalized = normalizeTaskTempFilePath(candidate);
    const reason = typeof entry === 'string'
      ? undefined
      : cleanTaskTempFileReason((entry as TaskTempFilesManifestFile).reason);
    const existingIndex = indexByPath.get(normalized);
    if (existingIndex !== undefined) {
      const existing = entries[existingIndex]!;
      if (!existing.reason && reason) existing.reason = reason;
      continue;
    }
    indexByPath.set(normalized, entries.length);
    entries.push(reason ? { path: normalized, reason } : { path: normalized });
    if (entries.length >= MAX_MANIFEST_FILES) break;
  }
  return entries;
}

function mergeTaskTempFileEntries(
  existing: readonly TaskTempFileEntry[],
  incoming: readonly TaskTempFileEntry[],
): TaskTempFileEntry[] {
  const merged = new Map<string, TaskTempFileEntry>();
  const add = (entry: TaskTempFileEntry) => {
    const current = merged.get(entry.path);
    if (!current) {
      merged.set(entry.path, entry.reason ? { ...entry } : { path: entry.path });
      return;
    }
    if (entry.reason) current.reason = entry.reason;
  };
  for (const entry of existing) add(entry);
  for (const entry of incoming) add(entry);
  return [...merged.values()]
    .sort((left, right) => left.path.localeCompare(right.path))
    .slice(0, MAX_MANIFEST_FILES);
}

function serializeTaskTempFilesManifest(entries: readonly TaskTempFileEntry[]): string {
  const files = entries.map(entry => entry.reason
    ? { path: entry.path, reason: entry.reason }
    : entry.path);
  while (files.length && Buffer.byteLength(JSON.stringify({ files }), 'utf8') > MAX_MANIFEST_BYTES) {
    files.pop();
  }
  return JSON.stringify({ files });
}

async function withManifestLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = manifestLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  manifestLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (manifestLocks.get(key) === next) manifestLocks.delete(key);
  }
}

async function writeTaskTempFilesManifest(manifestPath: string, contents: string): Promise<void> {
  const temporary = path.join(path.dirname(manifestPath), `.od-rename-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents);
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temporary, manifestPath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (attempt >= 4 || !RENAME_RETRYABLE_CODES.has(code)) throw error;
        await delay(50 * attempt);
      }
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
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

export async function readTaskTempFileEntries(projectRoot: string): Promise<TaskTempFileEntry[]> {
  const manifestPath = taskTempFilesManifestPath(projectRoot);
  try {
    const info = await stat(manifestPath);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return [];
    const raw = await readFile(manifestPath, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > MAX_MANIFEST_BYTES) return [];
    return parseTaskTempFileEntries(raw);
  } catch {
    return [];
  }
}

export async function readTaskTempFilePaths(projectRoot: string): Promise<Set<string>> {
  const entries = await readTaskTempFileEntries(projectRoot);
  return new Set(entries.map(entry => entry.path));
}

/**
 * Register helper files produced by preview or build processes. Registered
 * paths are excluded from compiled-artifact source comparisons.
 */
export async function registerTaskTempFiles(
  projectRoot: string,
  entries: readonly TaskTempFileRegistration[],
): Promise<void> {
  const incoming: TaskTempFileEntry[] = [];
  for (const entry of entries) {
    const candidate = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object' ? entry.path : undefined);
    if (!isSafeTaskTempFilePath(candidate)) continue;
    const reason = typeof entry === 'string' ? undefined : cleanTaskTempFileReason(entry.reason);
    const normalized = normalizeTaskTempFilePath(candidate);
    incoming.push(reason ? { path: normalized, reason } : { path: normalized });
  }
  if (!incoming.length) return;

  const manifestPath = taskTempFilesManifestPath(projectRoot);
  await withManifestLock(manifestPath, async () => {
    const existing = await readTaskTempFileEntries(projectRoot);
    const merged = mergeTaskTempFileEntries(existing, incoming);
    if (!merged.length) return;
    const serialized = serializeTaskTempFilesManifest(merged);
    const current = await readFile(manifestPath, 'utf8').catch(() => null);
    if (current === serialized) return;
    await writeTaskTempFilesManifest(manifestPath, serialized);
  });
}

export function isTaskTempFilePath(relativePath: string, tempFilePaths: ReadonlySet<string>): boolean {
  return tempFilePaths.has(normalizeTaskTempFilePath(relativePath));
}
