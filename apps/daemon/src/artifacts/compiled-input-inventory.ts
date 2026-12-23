import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';
import { isTaskTempFilePath, readTaskTempFilePaths } from '../task-temp-files.js';

/**
 * Inputs above this size keep metadata-only fingerprints. Hashing a
 * multi-hundred-megabyte vendor blob would stall begin-build and every status
 * read, so oversized files stay metadata-authoritative, exactly like Git's
 * index treats a file it has not re-read.
 */
export const MAX_HASHED_INPUT_BYTES = 32 * 1024 * 1024;
export const MAX_VOLATILE_PATHS = 32;
export const MAX_VOLATILE_PATH_LENGTH = 1024;

export interface SourceInputFile {
  size: number;
  mtimeMs: number;
  /** SHA-256 of the file contents, or null when the file was not hashed. */
  hash: string | null;
}

export type SourceInputInventory = Map<string, SourceInputFile>;

export interface CapturedSourceInputs {
  buildId: string;
  /** Canonical root the inventory was captured from. */
  sourceRoot: string;
  volatile: string[];
  files: SourceInputInventory;
}

export interface SourceInputDiff {
  /** Files whose contents differ from the capture. */
  changed: string[];
  /** Files whose metadata moved while their contents stayed identical. */
  touched: string[];
  added: string[];
  removed: string[];
}

/**
 * Build receipts fingerprint file metadata (path, size, mtime) instead of file
 * contents. One stat-only walk costs the same for a small task and for a
 * multi-gigabyte repository, so receipts carry no inventory budget; an edit
 * that keeps both size and mtime stays as invisible here as it is to Git's index.
 */
export const statFingerprint = (name: string, info: { size: number; mtimeMs: number }) => `${name}\0${info.size}\0${info.mtimeMs}\0`;

/** Preview launch setup is runtime state, not evidence that a compiled deliverable changed. */
export const isIgnoredBuildSourceFile = (name: string) => path.basename(name) === 'preview.config.json';

/**
 * Accept only source-root-relative paths. Volatile paths are excluded from
 * every build input comparison, so an escaping or absolute path would silently
 * disable the whole staleness contract.
 */
export function normalizeVolatilePaths(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('volatile must be an array of source-root-relative paths');
  if (raw.length > MAX_VOLATILE_PATHS) throw new Error(`volatile accepts at most ${MAX_VOLATILE_PATHS} paths`);
  const normalized = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error('volatile paths must be strings');
    const value = entry.replaceAll('\\', '/');
    if (!value || value.length > MAX_VOLATILE_PATH_LENGTH || value.includes('\0')) {
      throw new Error('volatile paths must be non-empty and at most 1024 characters');
    }
    if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('/')) {
      throw new Error('volatile paths must be relative to the source root');
    }
    const segments = value.split('/').filter(Boolean);
    if (!segments.length || segments.some(segment => segment === '.' || segment === '..')) {
      throw new Error('volatile paths must stay inside the source root');
    }
    normalized.add(segments.join('/'));
  }
  return [...normalized];
}

export function isVolatilePath(relative: string, volatile: readonly string[]): boolean {
  return volatile.some(entry => relative === entry || relative.startsWith(`${entry}/`));
}

/** Content hash for a captured input, or null when the file is too large or unreadable. */
export async function hashInputFile(file: string, size: number): Promise<string | null> {
  if (size > MAX_HASHED_INPUT_BYTES) return null;
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  } catch {
    // A file that disappears or locks mid-walk degrades to metadata authority
    // instead of failing the whole build registration.
    return null;
  }
}

/**
 * Walk every build input of a source root. The traversal rules are the shared
 * build-source contract: dot entries other than `.env`, artifact receipts,
 * compiled output directories, coverage, ignored project directories, symlinks
 * and helper files never count as build inputs.
 */
export async function collectSourceInputs(
  root: string,
  options: {
    outputFile?: string;
    volatile?: readonly string[];
    baseline?: SourceInputInventory;
    /** Task root owning the helper-file manifest when `root` is a runtime runner. */
    manifestRoot?: string;
  } = {},
): Promise<SourceInputInventory> {
  const files: SourceInputInventory = new Map();
  const tempFilePaths = await readTaskTempFilePaths(options.manifestRoot ?? root);
  const volatile = options.volatile ?? [];
  async function walk(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.name.startsWith('.') && !item.name.startsWith('.env') || item.name.endsWith('.artifact.json')
        || name === options.outputFile || item.isSymbolicLink()
        || item.isDirectory() && (isIgnoredProjectDirName(item.name) || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)
          || item.name === 'coverage')) continue;
      if (isVolatilePath(name, volatile)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { await walk(full, name); continue; }
      if (!item.isFile() || isIgnoredBuildSourceFile(name) || isTaskTempFilePath(name, tempFilePaths)) continue;
      const info = await lstat(full);
      const baseline = options.baseline?.get(name);
      files.set(name, {
        size: info.size,
        mtimeMs: info.mtimeMs,
        hash: baseline && baseline.size === info.size && baseline.mtimeMs === info.mtimeMs
          ? baseline.hash
          : await hashInputFile(full, info.size),
      });
    }
  }
  await walk(root, '');
  return files;
}

/** The metadata-only digest receipts have always carried; stable for an unchanged tree. */
export function sourceInputStatDigest(files: SourceInputInventory): string {
  const hash = createHash('sha256');
  for (const [name, info] of files) hash.update(statFingerprint(name, info));
  return hash.digest('hex');
}

/**
 * Compare a fresh inventory against a capture. Metadata is checked first so an
 * unchanged tree costs one stat walk; a file whose stat moved is only a real
 * change when its contents differ. Timestamps alone never invalidate a build.
 */
export function diffSourceInputs(captured: SourceInputInventory, current: SourceInputInventory): SourceInputDiff {
  const diff: SourceInputDiff = { changed: [], touched: [], added: [], removed: [] };
  for (const [name, info] of current) {
    const before = captured.get(name);
    if (!before) { diff.added.push(name); continue; }
    if (before.size === info.size && before.mtimeMs === info.mtimeMs) continue;
    if (before.hash !== null && info.hash !== null && before.hash === info.hash) { diff.touched.push(name); continue; }
    diff.changed.push(name);
  }
  for (const name of captured.keys()) if (!current.has(name)) diff.removed.push(name);
  return diff;
}

export function serializeCapturedSourceInputs(captured: CapturedSourceInputs): string {
  return JSON.stringify({
    version: 1,
    buildId: captured.buildId,
    sourceRoot: captured.sourceRoot,
    volatile: captured.volatile,
    files: [...captured.files].map(([name, info]) => [name, info.size, info.mtimeMs, info.hash]),
  });
}

export function parseCapturedSourceInputs(text: string): CapturedSourceInputs | null {
  try {
    const value = JSON.parse(text) as {
      version?: unknown; buildId?: unknown; sourceRoot?: unknown; volatile?: unknown; files?: unknown;
    };
    if (!value || value.version !== 1 || typeof value.buildId !== 'string' || typeof value.sourceRoot !== 'string'
      || !Array.isArray(value.volatile) || !value.volatile.every(entry => typeof entry === 'string')
      || !Array.isArray(value.files)) return null;
    const files: SourceInputInventory = new Map();
    for (const entry of value.files) {
      if (!Array.isArray(entry) || entry.length !== 4 || typeof entry[0] !== 'string'
        || typeof entry[1] !== 'number' || typeof entry[2] !== 'number'
        || (entry[3] !== null && typeof entry[3] !== 'string')) return null;
      files.set(entry[0], { size: entry[1], mtimeMs: entry[2], hash: entry[3] });
    }
    return { buildId: value.buildId, sourceRoot: value.sourceRoot, volatile: value.volatile as string[], files };
  } catch {
    return null;
  }
}
