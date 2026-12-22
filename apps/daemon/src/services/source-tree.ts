import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathContains } from '@open-design/platform';

import {
  listGitObjectTree,
  readGitObjectBlob,
  type GitObjectContext,
  type GitObjectTreeEntry,
} from './git-object-context.js';

const DEFAULT_READ_LIMIT_BYTES = 64 * 1024 * 1024;

export type SourceTreeEntryKind = 'file' | 'directory' | 'other';

export interface SourceTreeEntry {
  name: string;
  kind: SourceTreeEntryKind;
}

export interface SourceTreeReadOptions {
  maxBytes?: number;
  /** Return a prefix instead of failing when the file exceeds `maxBytes`. */
  truncate?: boolean;
}

/**
 * A read-only, checkout-free view of a source tree. Paths are repository
 * relative and always use `/`; the empty path addresses the root.
 */
export interface SourceTree {
  list(directory?: string): Promise<SourceTreeEntry[]>;
  stat(relativePath: string): Promise<SourceTreeEntry | null>;
  read(relativePath: string, options?: SourceTreeReadOptions): Promise<Buffer | null>;
}

function normalizeSourcePath(relativePath: string): string {
  if (relativePath.includes('\0')) throw new Error('invalid source path');
  const portable = relativePath.replace(/\\/gu, '/');
  if (portable.startsWith('/') || /^[A-Za-z]:/u.test(portable)) {
    throw new Error('source path must be relative');
  }
  const normalized = path.posix.normalize(portable);
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error('source path must stay inside the tree');
  }
  return normalized === '.' ? '' : normalized;
}

function sortEntries(entries: SourceTreeEntry[]): SourceTreeEntry[] {
  // Code-unit ordering keeps scans deterministic across host locales. In
  // particular, `localeCompare` may place lowercase names before uppercase
  // names on Windows even though the paths are otherwise equal.
  return entries.sort((left, right) => (
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0
  ));
}

function entryKind(entry: { isFile(): boolean; isDirectory(): boolean }): SourceTreeEntryKind {
  if (entry.isFile()) return 'file';
  if (entry.isDirectory()) return 'directory';
  return 'other';
}

/** Filesystem-backed source tree with the same containment rules as a checkout. */
export function fileSystemSourceTree(root: string): SourceTree {
  const resolvedRoot = path.resolve(root);
  const absolute = (relativePath: string): string => (
    relativePath ? path.join(resolvedRoot, ...relativePath.split('/')) : resolvedRoot
  );
  return {
    async list(directory = ''): Promise<SourceTreeEntry[]> {
      const entries = await readdir(absolute(normalizeSourcePath(directory)), { withFileTypes: true })
        .catch(() => []);
      return sortEntries(entries.map(entry => ({ name: entry.name, kind: entryKind(entry) })));
    },
    async stat(relativePath: string): Promise<SourceTreeEntry | null> {
      const normalized = normalizeSourcePath(relativePath);
      const info = await lstat(absolute(normalized)).catch(() => null);
      return info ? { name: path.posix.basename(normalized), kind: entryKind(info) } : null;
    },
    async read(relativePath: string, options: SourceTreeReadOptions = {}): Promise<Buffer | null> {
      const normalized = normalizeSourcePath(relativePath);
      const target = absolute(normalized);
      const [canonicalRoot, canonicalTarget] = await Promise.all([
        realpath(resolvedRoot).catch(() => null),
        realpath(target).catch(() => null),
      ]);
      if (!canonicalRoot || !canonicalTarget || !pathContains(canonicalRoot, canonicalTarget)) return null;
      const info = await stat(canonicalTarget).catch(() => null);
      if (!info?.isFile()) return null;
      const maxBytes = options.maxBytes ?? DEFAULT_READ_LIMIT_BYTES;
      if (!options.truncate && info.size > maxBytes) {
        throw new Error('source file exceeds the read limit');
      }
      const length = Math.min(info.size, maxBytes);
      const buffer = Buffer.alloc(length);
      const handle = await open(canonicalTarget, 'r').catch(() => null);
      if (!handle) return null;
      try {
        let offset = 0;
        while (offset < length) {
          const { bytesRead } = await handle.read(buffer, offset, length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        return offset === length ? buffer : buffer.subarray(0, offset);
      } finally {
        await handle.close();
      }
    },
  };
}

/** Committed Git objects exposed as a tree without creating a worktree. */
export async function gitObjectSourceTree(context: GitObjectContext): Promise<SourceTree> {
  const entries = await listGitObjectTree(context);
  const files = new Map(entries.map(entry => [entry.path, entry] as const));
  const directories = new Set<string>();
  for (const entry of entries) {
    const segments = entry.path.split('/');
    for (let index = 1; index < segments.length; index++) {
      directories.add(segments.slice(0, index).join('/'));
    }
  }

  const statEntry = (relativePath: string): SourceTreeEntry | null => {
    const normalized = normalizeSourcePath(relativePath);
    if (!normalized) return { name: '', kind: 'directory' };
    const file = files.get(normalized);
    if (file) return { name: path.posix.basename(normalized), kind: 'file' };
    return directories.has(normalized)
      ? { name: path.posix.basename(normalized), kind: 'directory' }
      : null;
  };

  return {
    async list(directory = ''): Promise<SourceTreeEntry[]> {
      const normalized = normalizeSourcePath(directory);
      if (statEntry(normalized)?.kind !== 'directory') return [];
      const prefix = normalized ? `${normalized}/` : '';
      const children = new Map<string, SourceTreeEntry>();
      for (const entry of entries) {
        if (!entry.path.startsWith(prefix)) continue;
        const remainder = entry.path.slice(prefix.length);
        if (!remainder) continue;
        const name = remainder.split('/', 1)[0]!;
        const childPath = `${prefix}${name}`;
        const child = statEntry(childPath);
        if (child) children.set(name, child);
      }
      return sortEntries([...children.values()]);
    },
    async stat(relativePath: string): Promise<SourceTreeEntry | null> {
      return statEntry(relativePath);
    },
    async read(relativePath: string, options: SourceTreeReadOptions = {}): Promise<Buffer | null> {
      const entry = files.get(normalizeSourcePath(relativePath));
      return entry ? await readGitObjectBlob(context, entry.oid, options) : null;
    },
  };
}

interface ResolvedSourcePath {
  path: string;
  entry: SourceTreeEntry;
}

function pathKey(relativePath: string, caseInsensitive: boolean): string {
  return caseInsensitive ? relativePath.toLowerCase() : relativePath;
}

async function resolveSourcePath(
  tree: SourceTree,
  relativePath: string,
  caseInsensitive: boolean,
): Promise<ResolvedSourcePath | null> {
  const normalized = normalizeSourcePath(relativePath);
  if (!normalized) return { path: '', entry: { name: '', kind: 'directory' } };
  if (!caseInsensitive) {
    const entry = await tree.stat(normalized);
    return entry ? { path: normalized, entry } : null;
  }
  let resolved = '';
  for (const segment of normalized.split('/')) {
    const entries = await tree.list(resolved);
    const match = entries.find(entry => entry.name.toLowerCase() === segment.toLowerCase());
    if (!match) return null;
    resolved = resolved ? `${resolved}/${match.name}` : match.name;
  }
  const entry = await tree.stat(resolved);
  return entry ? { path: resolved, entry } : null;
}

/**
 * Overlay a task-owned tree over a repository tree. The task tree wins for
 * every path it owns; two directories merge so a task that changed one file
 * does not hide the unchanged siblings that only exist in the repository.
 */
export function overlaySourceTree(
  primary: SourceTree,
  secondary: SourceTree,
  options: { caseInsensitive?: boolean } = {},
): SourceTree {
  const caseInsensitive = options.caseInsensitive === true;
  return {
    async list(directory = ''): Promise<SourceTreeEntry[]> {
      const normalized = normalizeSourcePath(directory);
      const [primaryPath, secondaryPath] = await Promise.all([
        resolveSourcePath(primary, normalized, caseInsensitive),
        resolveSourcePath(secondary, normalized, caseInsensitive),
      ]);
      const primaryEntries = primaryPath?.entry.kind === 'directory'
        ? await primary.list(primaryPath.path)
        : [];
      const secondaryEntries = secondaryPath?.entry.kind === 'directory'
        ? await secondary.list(secondaryPath.path)
        : [];
      const merged = new Map<string, SourceTreeEntry>();
      for (const entry of secondaryEntries) merged.set(pathKey(entry.name, caseInsensitive), entry);
      for (const entry of primaryEntries) merged.set(pathKey(entry.name, caseInsensitive), entry);
      return sortEntries([...merged.values()]);
    },
    async stat(relativePath: string): Promise<SourceTreeEntry | null> {
      const normalized = normalizeSourcePath(relativePath);
      const primaryPath = await resolveSourcePath(primary, normalized, caseInsensitive);
      if (primaryPath) return primaryPath.entry;
      return (await resolveSourcePath(secondary, normalized, caseInsensitive))?.entry ?? null;
    },
    async read(relativePath: string, options: SourceTreeReadOptions = {}): Promise<Buffer | null> {
      const normalized = normalizeSourcePath(relativePath);
      // Ownership is decided before reading: an empty, unreadable, or otherwise
      // task-owned path must never fall through to the repository copy.
      const primaryPath = await resolveSourcePath(primary, normalized, caseInsensitive);
      if (primaryPath) return await primary.read(primaryPath.path, options);
      const secondaryPath = await resolveSourcePath(secondary, normalized, caseInsensitive);
      return secondaryPath ? await secondary.read(secondaryPath.path, options) : null;
    },
  };
}

export function sourceTreeEntryPath(directory: string, name: string): string {
  const normalized = normalizeSourcePath(directory);
  return normalized ? `${normalized}/${name}` : name;
}

export function sourceTreeParent(relativePath: string): string {
  const normalized = normalizeSourcePath(relativePath);
  const separator = normalized.lastIndexOf('/');
  return separator < 0 ? '' : normalized.slice(0, separator);
}

export function sourceTreeBasename(relativePath: string): string {
  const normalized = normalizeSourcePath(relativePath);
  return path.posix.basename(normalized);
}

export function isSourceTreeFile(entry: SourceTreeEntry | null): entry is SourceTreeEntry & { kind: 'file' } {
  return entry?.kind === 'file';
}

export type GitObjectSourceEntry = GitObjectTreeEntry;
