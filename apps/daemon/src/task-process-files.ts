import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from './artifact-output-dirs.js';
import { isIgnoredProjectDirName } from './project-ignored-dirs.js';

export interface TaskProcessFileState {
  size: number;
  mtimeMs: number;
}

export type TaskProcessFileSnapshot = Map<string, TaskProcessFileState>;

const GENERATED_FILE_HEADER_BYTES = 8 * 1024;
const GENERATED_FILE_HEADER = /(?:\/\/|\/\*|#|<!--)[^\r\n]*(?:@generated\b|generated\s+by\b|auto(?:matically)?[- ]?generated\b|do not (?:edit|modify)\b)/i;

function isExcludedProcessDirectory(name: string): boolean {
  const normalized = name.toLowerCase();
  return name.startsWith('.')
    || isIgnoredProjectDirName(normalized)
    || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(normalized)
    || normalized === 'coverage';
}

function isExcludedProcessFile(name: string): boolean {
  return name.startsWith('.') || isIgnoredProjectDirName(name);
}

/** Normalize a candidate path and reject hidden, dependency, output, and escaping entries. */
export function normalizeTaskProcessFileCandidate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replaceAll('\\', '/');
  if (!normalized || normalized.includes('\0') || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  const segments = normalized.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null;
  const fileName = segments.at(-1)!;
  if (isExcludedProcessFile(fileName)) return null;
  if (segments.slice(0, -1).some(isExcludedProcessDirectory)) return null;
  return segments.join('/');
}

export async function readTaskProcessFileState(file: string): Promise<TaskProcessFileState | null> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    return { size: info.size, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

/** Read only the file header so generated-source detection stays O(1) per changed file. */
export async function isGeneratedTaskProcessFile(file: string): Promise<boolean> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) return false;
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.allocUnsafe(GENERATED_FILE_HEADER_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return GENERATED_FILE_HEADER.test(buffer.toString('utf8', 0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/**
 * List the regular files a preview or build process could create. Dependency
 * installs, VCS state, logs, credentials, and compiled outputs are excluded so
 * only ordinary helper files (configs, scripts, adapters) are ever candidates.
 */
export async function snapshotTaskProcessFiles(sourceRoot: string): Promise<TaskProcessFileSnapshot> {
  const files: TaskProcessFileSnapshot = new Map();
  async function walk(directory: string, prefix: string) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isExcludedProcessDirectory(entry.name)) continue;
        await walk(path.join(directory, entry.name), relative);
        continue;
      }
      if (!entry.isFile() || isExcludedProcessFile(entry.name)) continue;
      const info = await lstat(path.join(directory, entry.name)).catch(() => null);
      if (!info?.isFile() || info.isSymbolicLink()) continue;
      files.set(relative, { size: info.size, mtimeMs: info.mtimeMs });
    }
  }
  await walk(sourceRoot, '');
  return files;
}

/**
 * Files created since `before`, plus existing generated files rewritten by the
 * process. Ordinary existing source/config edits never enter the helper list.
 */
export async function newTaskProcessFiles(
  sourceRoot: string,
  before: ReadonlyMap<string, TaskProcessFileState>,
): Promise<string[]> {
  const after = await snapshotTaskProcessFiles(sourceRoot);
  const changed: string[] = [];
  for (const [relative, state] of after) {
    const previous = before.get(relative);
    if (path.posix.basename(relative) === 'preview.config.json') {
      changed.push(relative);
      continue;
    }
    if (!previous) {
      changed.push(relative);
      continue;
    }
    if (previous.size === state.size && previous.mtimeMs === state.mtimeMs) continue;
    if (await isGeneratedTaskProcessFile(path.join(sourceRoot, ...relative.split('/')))) {
      changed.push(relative);
    }
  }
  return changed.sort();
}
