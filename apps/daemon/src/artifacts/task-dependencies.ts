import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskDependencyBinding, TaskDependencyFile, TaskDependencySource } from '@open-design/contracts';
import { stageActiveSkill } from '../cwd-aliases.js';

const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const INVENTORY_CONCURRENCY = 4;
const INVENTORY_BATCH_BYTES = 8 * 1024 * 1024;
const MAX_RETAINED_SOURCE_BYTES = 16 * 1024 * 1024;
const DEPENDENCY_AUTHORITY_CONCURRENCY = 4;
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

export interface TaskDependencyAccess {
  /** Current login/credential revision, never a caller-supplied workspace header. */
  identity: () => string | null;
  authorize: (source: TaskDependencySource, signal?: AbortSignal) => Promise<boolean>;
}

/** Capture the operation's identity. Metadata-only reuse may authorize after local verification. */
export function beginTaskDependencyAccess(
  dependencies: readonly Pick<TaskDependencyBinding, 'source'>[] = [],
  access?: TaskDependencyAccess,
  signal?: AbortSignal,
): { recheck: () => Promise<void>; assertIdentity: () => void } {
  const sources = new Map<string, TaskDependencySource>();
  for (const dependency of dependencies) {
    if (dependency.source) sources.set(JSON.stringify(dependency.source), dependency.source);
  }
  if (!sources.size) return { recheck: async () => {}, assertIdentity: () => {} };
  const readIdentity = () => {
    try { return access?.identity(); }
    catch { throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Runtime resource identity could not be checked'); }
  };
  const identity = readIdentity();
  if (!access || !identity) throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Runtime resource authorization is unavailable');
  const assertIdentity = () => {
    if (readIdentity() !== identity) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The resource account changed during this operation');
  };
  const checkSource = async (source: TaskDependencySource) => {
    let allowed: boolean;
    try { allowed = signal ? await access.authorize(source, signal) : await access.authorize(source); }
    catch { throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Runtime resource authorization could not be checked'); }
    assertIdentity();
    if (!allowed) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Runtime resource access is no longer granted');
  };
  const distinctSources = [...sources.values()];
  const recheck = async () => {
    for (let offset = 0; offset < distinctSources.length; offset += DEPENDENCY_AUTHORITY_CONCURRENCY) {
      assertIdentity();
      const batch = distinctSources.slice(offset, offset + DEPENDENCY_AUTHORITY_CONCURRENCY);
      await Promise.all(batch.map(checkSource));
    }
    assertIdentity();
  };
  return { recheck, assertIdentity };
}

/** Authorize before byte access; retain the identity fence for completion checks. */
export async function checkTaskDependencyAccess(
  dependencies: readonly Pick<TaskDependencyBinding, 'source'>[] = [],
  access?: TaskDependencyAccess,
  signal?: AbortSignal,
): Promise<{ recheck: () => Promise<void>; assertIdentity: () => void }> {
  const authority = beginTaskDependencyAccess(dependencies, access, signal);
  await authority.recheck();
  return authority;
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
  if (!/^\.od-(?:skills|resources)\/[^/.][^/]*$/.test(root)) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'Choose one staged Skill or runtime resource directory');
  }
  return root;
}

async function assertRealDirectory(root: string): Promise<void> {
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Dependency directories must be real directories');
  }
}

interface SkillVerification {
  retainedBytes: number;
  files: Map<string, { bytes: Buffer; sha256: string }>;
}

/** Both directories can be edited outside the daemon. Reuse a source SHA only after comparing actual bytes. */
function hashSkillFile(file: string, bytes: Buffer, verification: SkillVerification | undefined, isSource: boolean): string {
  const source = verification?.files.get(file);
  if (source && bytes.equals(source.bytes)) return source.sha256;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (isSource && verification && bytes.length >= 64 * 1024 && verification.retainedBytes + bytes.length <= MAX_RETAINED_SOURCE_BYTES) {
    verification.files.set(file, { bytes, sha256 });
    verification.retainedBytes += bytes.length;
  }
  return sha256;
}

/** Hash regular staged files only. Hidden control files and links are never published. */
async function inventory(root: string, followSourceLinks = false, verification?: SkillVerification): Promise<TaskDependencyFile[]> {
  await assertRealDirectory(root);
  const concurrency = verification ? INVENTORY_CONCURRENCY : 1;
  const files: TaskDependencyFile[] = [];
  let total = 0;
  const ancestors = new Set<string>();
  async function walk(dir: string, prefix: string) {
    const canonical = await realpath(dir);
    if (ancestors.has(canonical)) throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Cyclic Skill links are not supported');
    ancestors.add(canonical);
    const names = (await readdir(dir)).filter(name => !name.startsWith('.'));
    for (let i = 0; i < names.length; i += concurrency) {
      const entries = await Promise.all(names.slice(i, i + concurrency).map(async name => {
        const relative = safePath(prefix ? `${prefix}/${name}` : name);
        const full = path.join(dir, name);
        const info = followSourceLinks ? await stat(full) : await lstat(full);
        return { relative, full, info };
      }));
      const regular: TaskDependencyFile[] = [];
      for (const { relative, info } of entries) {
        if (info.isSymbolicLink()) throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Dependency links are not supported');
        if (info.isDirectory()) continue;
        if (!info.isFile()) throw new TaskDependencyError('INVALID_DEPENDENCY_FILE', 'Dependency must contain regular files');
        total += info.size;
        if (files.length >= MAX_FILES || info.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) {
          throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Dependency exceeds snapshot limits');
        }
        const file = { path: relative, size: info.size, sha256: '' };
        files.push(file);
        regular.push(file);
      }
      // At most four reads or 8 MiB at once. A larger allowed file is read on its own.
      for (let cursor = 0; cursor < regular.length;) {
        const first = cursor++;
        let batchBytes = regular[first]!.size;
        while (cursor < regular.length && batchBytes + regular[cursor]!.size <= INVENTORY_BATCH_BYTES) {
          batchBytes += regular[cursor++]!.size;
        }
        await Promise.all(regular.slice(first, cursor).map(async file => {
          const bytes = await readFile(path.join(root, file.path));
          if (bytes.length !== file.size) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Dependency changed while binding');
          file.sha256 = hashSkillFile(file.path, bytes, verification, followSourceLinks);
        }));
      }
      for (const { relative, full, info } of entries) {
        if (info.isDirectory()) await walk(full, relative);
      }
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
  return inspectStagedSkill(cwd, root, sourceKey);
}

async function inspectStagedSkill(cwd: string, root: string, sourceKey?: string, verification?: SkillVerification): Promise<TaskDependencyBinding> {
  validateDependencyRoot(root);
  if (!root.startsWith('.od-skills/')) throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'A Skill root is required');
  await assertRealDirectory(path.join(cwd, '.od-skills'));
  const files = await inventory(path.join(cwd, root), false, verification);
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'The staged directory has no SKILL.md');
  }
  return { id: root.slice('.od-skills/'.length), root, files, digest: digestFiles(files), boundAt: new Date().toISOString(), ...(sourceKey ? { sourceKey } : {}) };
}

/** Register only the acquired resource's declared runtime files. Never infer purpose from extensions. */
export function validateRuntimeDependencyFiles(files: unknown): string[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES
    || files.some((file) => typeof file !== 'string') || new Set(files).size !== files.length) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_FILES', 'Runtime resources require a unique, non-empty file list');
  }
  const selectedFiles: string[] = files;
  for (const file of selectedFiles) {
    safePath(file);
    if (file.split('/').some((part) => part.startsWith('.'))) throw new TaskDependencyError('INVALID_DEPENDENCY_FILES', 'Hidden control files are not runtime resources');
  }
  return [...selectedFiles].sort((a, b) => a.localeCompare(b));
}

export async function bindTaskDependency(cwd: string, root: string, files?: readonly string[]): Promise<TaskDependencyBinding> {
  validateDependencyRoot(root);
  if (root.startsWith('.od-skills/')) {
    if (files !== undefined) throw new TaskDependencyError('INVALID_DEPENDENCY_FILES', 'Skill staging does not accept a runtime file selection');
    return bindStagedTaskDependency(cwd, root);
  }
  const selectedFiles = validateRuntimeDependencyFiles(files);
  await assertRealDirectory(path.join(cwd, '.od-resources'));
  const resourceDir = path.join(cwd, root);
  await assertRealDirectory(resourceDir);
  const manifest: TaskDependencyFile[] = new Array(selectedFiles.length);
  let total = 0;
  let cursor = 0;
  let failed = false;
  const workers = await Promise.allSettled(Array.from({ length: Math.min(4, selectedFiles.length) }, async () => {
    try {
      while (!failed && cursor < selectedFiles.length) {
        const index = cursor++;
        const file = selectedFiles[index]!;
        const parts = file.split('/');
        // Retain every ancestor check, including shared parents of concurrent files.
        for (let i = 1; i < parts.length; i++) await assertRealDirectory(path.join(resourceDir, ...parts.slice(0, i)));
        const full = path.join(resourceDir, file);
        const info = await lstat(full);
        if (!info.isFile() || info.isSymbolicLink()) throw new TaskDependencyError('INVALID_DEPENDENCY_FILE', 'Runtime resources must be regular files');
        total += info.size;
        if (info.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Dependency exceeds snapshot limits');
        const bytes = await readFile(full);
        if (bytes.length !== info.size) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Dependency changed while binding');
        manifest[index] = { path: file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      }
    } catch (error) { failed = true; throw error; }
  }));
  const failure = workers.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  return { id: `runtime:${root.slice('.od-resources/'.length)}`, kind: 'runtime', root, files: manifest, digest: digestFiles(manifest), boundAt: new Date().toISOString() };
}

export async function listStagedTaskRoots(cwd: string): Promise<string[]> {
  const result: string[] = [];
  for (const namespace of ['.od-skills', '.od-resources']) {
    const root = path.join(cwd, namespace);
    try {
      await assertRealDirectory(root);
      const entries = await readdir(root, { withFileTypes: true });
      result.push(...entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
        .map((entry) => `${namespace}/${entry.name}`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return result.sort();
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

function isRuntimeResourcePath(name: string): boolean {
  const normalized = name.replaceAll('\\', '/');
  return normalized === '.od-resources' || normalized.startsWith('.od-resources/');
}

export function assertDependencyReadable(name: string, dependencies?: readonly TaskDependencyBinding[]): void {
  if (isRuntimeResourcePath(name) && !dependencyForPath(name, dependencies)) {
    throw new TaskDependencyError('DEPENDENCY_NOT_BOUND', 'Runtime resources are not available until their task binding is committed');
  }
}

export function assertDependencyWritable(name: string, dependencies?: readonly TaskDependencyBinding[]): void {
  if (name.replaceAll('\\', '/').split('/').includes('.od-preview')) {
    throw new TaskDependencyError('DEPENDENCY_READ_ONLY', 'Application build snapshots are managed by the platform');
  }
  if (isRuntimeResourcePath(name)) throw new TaskDependencyError('DEPENDENCY_READ_ONLY', 'Runtime staging is managed by the platform');
  if (dependencyForPath(name, dependencies) || dependencies?.some((binding) => binding.root.startsWith(`${name.replaceAll('\\', '/')}/`))) {
    throw new TaskDependencyError('DEPENDENCY_READ_ONLY', 'Bound resources are read-only; edit business files or bind a new version');
  }
}

export function verifyDependencyBytes(name: string, bytes: Buffer, dependencies?: readonly TaskDependencyBinding[]): void {
  assertDependencyReadable(name, dependencies);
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
  // On the first staging the recursive copy dominates. Avoid retaining source buffers across that copy.
  const verification: SkillVerification | undefined = input.dependencies.some(binding => binding.sourceKey === input.folderName)
    ? { retainedBytes: 0, files: new Map() } : undefined;
  const sourceFiles = await inventory(await realpath(input.sourceDir), true, verification);
  const inspect = (root: string, cwd = input.cwd) => inspectStagedSkill(cwd, root, input.folderName, verification);
  const digest = digestFiles(sourceFiles);
  const stage = async (cwd: string, root: string) => {
    const result = await stageActiveSkill(cwd, root.slice('.od-skills/'.length), input.sourceDir);
    if (!result.staged) throw new TaskDependencyError('DEPENDENCY_STAGE_FAILED', result.reason ?? 'Cannot stage Skill');
    const binding = await inspect(root, cwd);
    if (binding.digest !== digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Skill changed during staging');
    return binding;
  };
  const prior = input.dependencies.find((binding) => binding.sourceKey === input.folderName && binding.digest === digest);
  if (prior) {
    try {
      const actual = await inspect(prior.root);
      if (actual.digest !== prior.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Pinned Skill bytes were modified');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const destination = path.join(input.cwd, prior.root);
      // An ENOENT inside an existing snapshot can be a concurrent change to its contents.
      const existing = await lstat(destination).catch((statError: NodeJS.ErrnoException) => {
        if (statError.code !== 'ENOENT') throw statError;
      });
      if (existing) throw error;

      const aliasRoot = path.join(input.cwd, '.od-skills');
      await mkdir(aliasRoot, { recursive: true });
      await assertRealDirectory(aliasRoot);
      const stagingCwd = await mkdtemp(path.join(aliasRoot, '.restore-'));
      try {
        await stage(stagingCwd, prior.root);
        await rename(path.join(stagingCwd, prior.root), destination);
      } finally {
        await rm(stagingCwd, { recursive: true, force: true });
      }
    }
    return prior;
  }
  const originalRoot = `.od-skills/${input.folderName}`;
  let segment = input.folderName;
  if (input.dependencies.some(binding => binding.root === originalRoot && binding.digest !== digest)) {
    // An older binding owns this alias, even when its task copy was removed.
    segment = `${input.folderName}-${digest.slice(0, 12)}`;
  } else {
    try {
      const staged = await inspect(originalRoot);
      if (staged.digest === digest) return staged;
      segment = `${input.folderName}-${digest.slice(0, 12)}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (segment !== input.folderName) {
    try {
      const staged = await inspect(`.od-skills/${segment}`);
      if (staged.digest !== digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Versioned Skill bytes were modified');
      return staged;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return stage(input.cwd, `.od-skills/${segment}`);
}

/** Task duplication keeps resource paths and locks, separate from business files. */
export async function copyTaskDependencies(sourceCwd: string, targetCwd: string, dependencies: readonly TaskDependencyBinding[] = [], access?: TaskDependencyAccess,
  recover?: (binding: TaskDependencyBinding) => Promise<void>): Promise<void> {
  const authority = await checkTaskDependencyAccess(dependencies, access);
  for (const binding of dependencies) {
    const actual = await inspectDeliveryDependency(sourceCwd, binding, recover);
    if (actual.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cannot duplicate a modified resource snapshot');
    for (const file of binding.files) {
      const name = `${binding.root}/${safePath(file.path)}`;
      const bytes = await readFile(path.join(sourceCwd, name));
      verifyDependencyBytes(name, bytes, [binding]);
      authority.assertIdentity();
      const target = path.join(targetCwd, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx', mode: (await stat(path.join(sourceCwd, name))).mode & 0o777 });
    }
  }
  await authority.recheck();
}

export async function collectDependencyArchiveEntries(
  cwd: string,
  sourceEntries: Array<{ fullPath: string }>,
  dependencies: readonly TaskDependencyBinding[] = [],
  access?: TaskDependencyAccess,
  recover?: (binding: TaskDependencyBinding) => Promise<void>,
) {
  const authority = await checkTaskDependencyAccess(dependencies, access);
  if (dependencies.length === 0) return { entries: [], authority };
  const referenced = new Set<string>();
  const skillDependencies = dependencies.filter((binding) => binding.kind !== 'runtime');
  for (const entry of skillDependencies.length ? sourceEntries : []) {
    if (!/\.(?:html?|css|[cm]?js|[jt]sx?|json)$/i.test(entry.fullPath)) continue;
    if ((await lstat(entry.fullPath)).size > MAX_FILE_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Cannot inspect resource references in an oversized source file');
    const text = await readFile(entry.fullPath, 'utf8');
    for (const binding of skillDependencies) {
      if (text.includes(`${binding.root}/`)) referenced.add(binding.id);
    }
  }
  const entries: Array<{ relPath: string; fullPath: string; size: number; mtime: Date }> = [];
  for (const binding of dependencies) {
    // A declared runtime set covers computed URLs too; source text is not its closure.
    if (binding.kind !== 'runtime' && !referenced.has(binding.id)) continue;
    validateDependencyRoot(binding.root);
    const actual = await inspectDeliveryDependency(cwd, binding, recover);
    if (actual.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cannot export a modified resource snapshot');
    for (const file of binding.files) {
      const relPath = `${binding.root}/${safePath(file.path)}`;
      entries.push({ relPath, fullPath: path.join(cwd, relPath), size: file.size, mtime: new Date(binding.boundAt) });
    }
  }
  await authority.recheck();
  return { entries, authority };
}

async function inspectDeliveryDependency(cwd: string, binding: TaskDependencyBinding,
  recover?: (binding: TaskDependencyBinding) => Promise<void>): Promise<TaskDependencyBinding> {
  const inspect = () => bindTaskDependency(cwd, binding.root,
    binding.kind === 'runtime' ? binding.files.map(file => file.path) : undefined);
  try { return await inspect(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !recover
      || binding.kind !== 'runtime' || !binding.source) throw error;
    await recover(binding);
    return await inspect();
  }
}
