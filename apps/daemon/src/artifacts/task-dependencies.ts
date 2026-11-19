import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskDependencyBinding, TaskDependencyFile } from '@open-design/contracts';
import { stageActiveSkill } from '../cwd-aliases.js';

const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const taskLocks = new Map<string, Promise<void>>();

export async function withTaskDependencyLock<T>(cwd: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(cwd);
  const previous = taskLocks.get(key);
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  taskLocks.set(key, current);
  await previous;
  try { return await work(); }
  finally { release(); if (taskLocks.get(key) === current) taskLocks.delete(key); }
}

export class TaskDependencyError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'TaskDependencyError';
  }
}

function safePath(value: string): string {
  if (!value || value.includes('\\') || value.includes('\0') || value.startsWith('/')
    || /^[A-Za-z]:/.test(value) || value.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_PATH', 'Invalid dependency path');
  }
  return value;
}

export function validateDependencyRoot(root: string): string {
  safePath(root);
  if (!/^\.od-skills\/[^/.][^/]*$/.test(root)) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'Choose one staged Skill directory');
  }
  return root;
}

async function assertRealDirectory(root: string): Promise<void> {
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Dependency directories must be real directories');
  }
}

/** Hash regular staged files only. Hidden control files and links are never published. */
async function inventory(root: string, followSourceLinks = false): Promise<TaskDependencyFile[]> {
  await assertRealDirectory(root);
  const files: TaskDependencyFile[] = [];
  let total = 0;
  const ancestors = new Set<string>();
  async function walk(dir: string, prefix: string) {
    const canonical = await realpath(dir);
    if (ancestors.has(canonical)) throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Cyclic Skill links are not supported');
    ancestors.add(canonical);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      safePath(relative);
      const full = path.join(dir, entry.name);
      const info = followSourceLinks ? await stat(full) : await lstat(full);
      if (info.isSymbolicLink()) throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Dependency links are not supported');
      if (info.isDirectory()) { await walk(full, relative); continue; }
      if (!info.isFile()) throw new TaskDependencyError('INVALID_DEPENDENCY_FILE', 'Dependency must contain regular files');
      total += info.size;
      if (files.length >= MAX_FILES || info.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) {
        throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Dependency exceeds snapshot limits');
      }
      const bytes = await readFile(full);
      if (bytes.length !== info.size) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Dependency changed while binding');
      files.push({ path: relative, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    ancestors.delete(canonical);
  }
  await walk(root, '');
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function digestFiles(files: TaskDependencyFile[]): string {
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

export async function bindStagedTaskDependency(cwd: string, root: string, sourceKey?: string): Promise<TaskDependencyBinding> {
  validateDependencyRoot(root);
  await assertRealDirectory(path.join(cwd, '.od-skills'));
  const files = await inventory(path.join(cwd, root));
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'The staged directory has no SKILL.md');
  }
  return { id: root.slice('.od-skills/'.length), root, files, digest: digestFiles(files), boundAt: new Date().toISOString(), ...(sourceKey ? { sourceKey } : {}) };
}

export async function listStagedTaskRoots(cwd: string): Promise<string[]> {
  const root = path.join(cwd, '.od-skills');
  try {
    await assertRealDirectory(root);
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
      .map((entry) => `.od-skills/${entry.name}`).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function dependencyForPath(name: string, dependencies: readonly TaskDependencyBinding[] = []): TaskDependencyBinding | undefined {
  if (dependencies.length === 0) return undefined;
  const normalized = name.replaceAll('\\', '/');
  safePath(normalized);
  return dependencies.find((binding) => {
    validateDependencyRoot(binding.root);
    return normalized === binding.root || normalized.startsWith(`${binding.root}/`);
  });
}

export function assertDependencyWritable(name: string, dependencies?: readonly TaskDependencyBinding[]): void {
  if (dependencyForPath(name, dependencies) || dependencies?.some((binding) => binding.root.startsWith(`${name.replaceAll('\\', '/')}/`))) {
    throw new TaskDependencyError('DEPENDENCY_READ_ONLY', 'Bound resources are read-only; edit business files or bind a new version');
  }
}

export function verifyDependencyBytes(name: string, bytes: Buffer, dependencies?: readonly TaskDependencyBinding[]): void {
  const binding = dependencyForPath(name, dependencies);
  if (!binding) return;
  const file = binding.files.find((item) => `${binding.root}/${item.path}` === name);
  if (!file || !HASH.test(file.sha256) || digestFiles(binding.files) !== binding.digest
    || bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Pinned dependency is missing, unregistered, or modified');
  }
}

/** Reuse unchanged staged bytes; source upgrades receive another alias, leaving old bindings intact. */
export async function stageTaskSkillDependency(input: {
  cwd: string;
  sourceDir: string;
  folderName: string;
  dependencies: readonly TaskDependencyBinding[];
}): Promise<TaskDependencyBinding> {
  const sourceFiles = await inventory(await realpath(input.sourceDir), true);
  const digest = digestFiles(sourceFiles);
  const prior = input.dependencies.find((binding) => binding.sourceKey === input.folderName && binding.digest === digest);
  if (prior) {
    const actual = await bindStagedTaskDependency(input.cwd, prior.root, input.folderName);
    if (actual.digest !== prior.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Pinned Skill bytes were modified');
    return prior;
  }
  const originalRoot = `.od-skills/${input.folderName}`;
  let segment = input.folderName;
  try {
    const staged = await bindStagedTaskDependency(input.cwd, originalRoot, input.folderName);
    if (staged.digest === digest) return staged;
    segment = `${input.folderName}-${digest.slice(0, 12)}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (segment !== input.folderName) {
    try {
      const staged = await bindStagedTaskDependency(input.cwd, `.od-skills/${segment}`, input.folderName);
      if (staged.digest !== digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Versioned Skill bytes were modified');
      return staged;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const result = await stageActiveSkill(input.cwd, segment, input.sourceDir);
  if (!result.staged) throw new TaskDependencyError('DEPENDENCY_STAGE_FAILED', result.reason ?? 'Cannot stage Skill');
  const binding = await bindStagedTaskDependency(input.cwd, `.od-skills/${segment}`, input.folderName);
  if (binding.digest !== digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Skill changed during staging');
  return binding;
}

/** Task duplication keeps resource paths and locks, separate from business files. */
export async function copyTaskDependencies(sourceCwd: string, targetCwd: string, dependencies: readonly TaskDependencyBinding[] = []): Promise<void> {
  for (const binding of dependencies) {
    const actual = await bindStagedTaskDependency(sourceCwd, binding.root, binding.sourceKey);
    if (actual.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cannot duplicate a modified resource snapshot');
    for (const file of binding.files) {
      const name = `${binding.root}/${safePath(file.path)}`;
      const bytes = await readFile(path.join(sourceCwd, name));
      verifyDependencyBytes(name, bytes, [binding]);
      const target = path.join(targetCwd, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx', mode: (await stat(path.join(sourceCwd, name))).mode & 0o777 });
    }
  }
}

export async function collectDependencyArchiveEntries(
  cwd: string,
  sourceEntries: Array<{ fullPath: string }>,
  dependencies: readonly TaskDependencyBinding[] = [],
): Promise<Array<{ relPath: string; fullPath: string; size: number; mtime: Date }>> {
  if (dependencies.length === 0) return [];
  const referenced = new Set<string>();
  for (const entry of sourceEntries) {
    if (!/\.(?:html?|css|[cm]?js|[jt]sx?|json)$/i.test(entry.fullPath)) continue;
    if ((await lstat(entry.fullPath)).size > MAX_FILE_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Cannot inspect resource references in an oversized source file');
    const text = await readFile(entry.fullPath, 'utf8');
    for (const binding of dependencies) {
      if (text.includes(`${binding.root}/`)) referenced.add(binding.id);
    }
  }
  const entries: Array<{ relPath: string; fullPath: string; size: number; mtime: Date }> = [];
  for (const binding of dependencies) {
    if (!referenced.has(binding.id)) continue;
    validateDependencyRoot(binding.root);
    await assertRealDirectory(path.join(cwd, '.od-skills'));
    const actual = await bindStagedTaskDependency(cwd, binding.root, binding.sourceKey);
    if (actual.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cannot export a modified resource snapshot');
    for (const file of binding.files) {
      const relPath = `${binding.root}/${safePath(file.path)}`;
      entries.push({ relPath, fullPath: path.join(cwd, relPath), size: file.size, mtime: new Date(binding.boundAt) });
    }
  }
  return entries;
}
