import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathContains } from '@open-design/platform';
import {
  RUN_STOPPED_BUILD_ERROR,
  type BuildRecipe, type CompiledArtifactBuild, type DeveloperToolsStatus, type TaskBrowserResponse,
} from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';
import {
  ARTIFACT_OUTPUT_DIRECTORY_NAMES, COMPILED_ARTIFACT_INPUTS_FILE as INPUTS,
  COMPILED_ARTIFACT_RECEIPT_FILE as RECEIPT,
} from '../artifact-output-dirs.js';
import { isTaskTempFilePath, readTaskTempFilePaths } from '../task-temp-files.js';
import {
  collectSourceInputs, diffSourceInputs, hashInputFile, isIgnoredBuildSourceFile, isVolatilePath,
  MAX_HASHED_INPUT_BYTES, normalizeVolatilePaths, parseCapturedSourceInputs, serializeCapturedSourceInputs,
  sourceInputStatDigest, statFingerprint,
  type CapturedSourceInputs, type SourceInputDiff,
} from './compiled-input-inventory.js';
import { assertFileDeliveryHtml, assertOfflinePreviewableHtml } from './offline-preview.js';

const PLATFORM_COVER_FILE_NAMES = new Set(['.cover.png', '.cover.tmp.png']);
const BUILD_COMPLETION_TIMEOUT_MS = 60 * 60_000;
const execFileAsync = promisify(execFile);
const MAX_REPORTED_INPUT_PATHS = 20;
type SavedRecipe = {
  buildId: string;
  recipe: BuildRecipe;
  sourceFile: string;
  outputFile: string;
  configDigest: string;
  /** Runtime checkout that owns the recipe's cwd and config files, when it differs from the task root. */
  sourceRoot?: string;
};
type RunnerCheck = { runId: string; attempt: string; digest?: string };
type PreparedBuildSnapshot = {
  buildId: string;
  previousBuild?: CompiledArtifactBuild;
  previousRunnerCheck?: RunnerCheck;
  previousSourceRoot?: string;
};
type Receipt = {
  version: 1;
  builds: Record<string, CompiledArtifactBuild>;
  recipes?: Record<string, SavedRecipe>;
  /** Internal runner roots for build receipts; not exposed through API DTOs. */
  sourceRoots?: Record<string, string>;
  runnerChecks?: Record<string, RunnerCheck>;
  /** Internal rollback state for a prompt-build receipt that begin-build has not claimed yet. */
  preparedBuilds?: Record<string, PreparedBuildSnapshot>;
  /** Internal rollback state retained while a claimed build is running. */
  rollbackBuilds?: Record<string, PreparedBuildSnapshot>;
};
export class CompiledArtifactUnavailableError extends Error {
  readonly code = 'COMPILED_ARTIFACT_REQUIRED';
}
/** Changed paths reported through the API so an agent can fix the exact inputs. */
type CompiledArtifactInputsChangedDetails = {
  changed: string[];
  added: string[];
  removed: string[];
  total: number;
  truncated: boolean;
};
export class CompiledArtifactInputsChangedError extends Error {
  readonly code = 'COMPILED_ARTIFACT_INPUTS_CHANGED';
  readonly details: CompiledArtifactInputsChangedDetails;
  constructor(diff: SourceInputDiff) {
    const groups = [
      ['modified', diff.changed], ['added', diff.added], ['removed', diff.removed],
    ] as const;
    const total = diff.changed.length + diff.added.length + diff.removed.length;
    const truncated = total > MAX_REPORTED_INPUT_PATHS;
    let budget = MAX_REPORTED_INPUT_PATHS;
    const listed = groups.filter(([, paths]) => paths.length > 0).map(([label, paths]) => {
      const shown = paths.slice(0, Math.max(budget, 0));
      budget -= shown.length;
      const rest = paths.length - shown.length;
      return `${shown.length} ${label}: ${shown.join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`;
    });
    super(`Build inputs changed while compiling (${listed.join('; ')}); begin a new build after preparing source and configuration`);
    this.details = {
      changed: diff.changed.slice(0, MAX_REPORTED_INPUT_PATHS),
      added: diff.added.slice(0, MAX_REPORTED_INPUT_PATHS),
      removed: diff.removed.slice(0, MAX_REPORTED_INPUT_PATHS),
      total,
      truncated,
    };
  }
}
const locks = new Map<string, Promise<unknown>>();
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
async function records(root: string): Promise<Receipt> {
  try {
    const value = JSON.parse(await readFile(path.join(root, RECEIPT), 'utf8')) as Receipt;
    if (value.version !== 1 || !value.builds || typeof value.builds !== 'object') throw new Error('Invalid compiled-artifact receipt');
    value.builds = Object.assign(Object.create(null) as Record<string, CompiledArtifactBuild>, value.builds);
    value.recipes = Object.assign(Object.create(null) as Record<string, SavedRecipe>, value.recipes);
    if (value.preparedBuilds) {
      value.preparedBuilds = Object.assign(
        Object.create(null) as Record<string, PreparedBuildSnapshot>,
        value.preparedBuilds,
      );
    }
    if (value.rollbackBuilds) {
      value.rollbackBuilds = Object.assign(
        Object.create(null) as Record<string, PreparedBuildSnapshot>,
        value.rollbackBuilds,
      );
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, builds: Object.create(null) as Record<string, CompiledArtifactBuild> };
    throw error;
  }
}
async function mutate<T>(root: string, update: (receipt: Receipt) => Promise<T> | T): Promise<T> {
  const previous = locks.get(root) ?? Promise.resolve();
  const work = previous.catch(() => {}).then(async () => {
    const receipt = await records(root), result = await update(receipt);
    const temporary = path.join(root, `${RECEIPT}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(receipt, null, 2));
      await renameBuildPath(temporary, path.join(root, RECEIPT));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    return result;
  });
  locks.set(root, work);
  try { return await work; } finally { if (locks.get(root) === work) locks.delete(root); }
}
export async function compiledArtifactPath(root: string, relative: string) {
  if (!relative || path.isAbsolute(relative) || relative.includes('\0')) throw new Error('Expected a task-relative path');
  const canonicalRoot = await realpath(root), full = await realpath(path.resolve(root, relative));
  if (!pathContains(canonicalRoot, full)) throw new Error('Path must stay inside the task directory');
  return full;
}

/** The only directory holding compiled deliverables, directly under the task root. */
export const COMPILED_OUTPUT_DIRECTORY = 'preview-dist';
export const COMPILED_OUTPUT_FILE = `${COMPILED_OUTPUT_DIRECTORY}/index.html`;

/**
 * Compiled deliverables always live inside the task root's preview-dist
 * directory. Build tools that default to dist, build, or output have to be
 * redirected; those directories are ordinary task files, never deliverables.
 */
export function assertCompiledOutputFile(relative: string): string {
  const normalized = relative.replaceAll('\\', '/').split('/').filter(Boolean).join('/');
  const segments = normalized.split('/');
  if (segments[0] !== COMPILED_OUTPUT_DIRECTORY || segments.length < 2
    || segments.some(segment => segment === '.' || segment === '..')) {
    throw new Error(`Compiled output must be written inside ${COMPILED_OUTPUT_DIRECTORY}/ at the task root (for example ${COMPILED_OUTPUT_FILE})`);
  }
  return normalized;
}

export function isCompiledOutputFile(relative: string): boolean {
  try { assertCompiledOutputFile(relative); return true; } catch { return false; }
}

async function copyOutputTree(source: string, destination: string) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    // Symlinks may point outside the task directory and would break delivery
    // containment, so output trees only mirror real files and directories.
    if (entry.isSymbolicLink()) continue;
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyOutputTree(from, to);
    else if (entry.isFile()) await copyFile(from, to);
  }
}

/**
 * Mirror the runner's root preview-dist directory into the task directory.
 * The runner is the build authority, so its preview-dist replaces the task-side
 * copy; without a runner preview-dist nothing is synced and the task-side
 * deliverable is kept. Only preview-dist is a deliverable, so dist, build, and
 * output in the runner stay where they are.
 */
export async function syncCompiledArtifactOutputs(sourceRoot: string, root: string, expectedDigest?: string): Promise<string[]> {
  let canonicalSource: string, canonicalRoot: string;
  try {
    [canonicalSource, canonicalRoot] = [await realpath(sourceRoot), await realpath(root)];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (canonicalSource === canonicalRoot) return [];
  const source = path.join(canonicalSource, COMPILED_OUTPUT_DIRECTORY);
  if (!(await lstat(source).then(info => info.isDirectory(), () => false))) return [];
  const destination = path.join(canonicalRoot, COMPILED_OUTPUT_DIRECTORY);
  if (!pathContains(canonicalRoot, destination)) return [];
  // Keep staging out of project watchers and the task-to-runner source mirror.
  const transfers = path.join(canonicalRoot, '.tmp');
  await mkdir(transfers, { recursive: true });
  if (!(await lstat(transfers)).isDirectory()) throw new Error('Expected a real build transfer directory');
  const transfer = await mkdtemp(path.join(transfers, 'preview-dist-'));
  const staging = path.join(transfer, 'staged');
  const previous = path.join(transfer, 'previous');
  let keepPrevious = false;
  try {
    await copyOutputTree(source, staging);
    if (expectedDigest && await deliveryDigest(staging) !== expectedDigest) {
      throw new Error('Runner output changed after opening. Verify runner-file again');
    }
    const inPlace = await renameBuildPath(destination, previous).then(() => {
      keepPrevious = true;
      return false;
    }, error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      if (canCopyAfterRenameFailure(error)) return true;
      throw error;
    });
    if (inPlace) {
      // A reader can hold the published directory open. Snapshot its contents
      // before writing into the original directory, whose path stays in place.
      const previousDigest = await deliveryDigest(destination);
      await copyOutputTree(destination, previous);
      if (await deliveryDigest(previous) !== previousDigest) {
        throw new Error('The previous preview-dist changed while preparing its backup');
      }
      keepPrevious = true;
    }
    try {
      if (inPlace) {
        await replaceOutputContents(staging, destination);
        if (expectedDigest && await deliveryDigest(destination) !== expectedDigest) {
          throw new Error('The published preview-dist differs from the verified output');
        }
      } else {
        await publishOutputDirectory(staging, destination);
      }
    } catch (error) {
      if (keepPrevious) {
        try {
          if (inPlace) await replaceOutputContents(previous, destination);
          else await renameBuildPath(previous, destination);
        } catch (restoreError) {
          throw new AggregateError([error, restoreError], `Could not publish or restore preview-dist. Previous output retained at ${previous}`);
        }
        keepPrevious = false;
      }
      throw error;
    }
    keepPrevious = false;
  } finally {
    const cleanup = keepPrevious ? staging : transfer;
    await rm(cleanup, OUTPUT_CLEANUP_OPTIONS).catch(error => {
      console.warn('[compiled-artifact] Could not remove temporary build files:', error);
    });
  }
  return [COMPILED_OUTPUT_DIRECTORY];
}

const OUTPUT_CLEANUP_OPTIONS = { recursive: true, force: true, maxRetries: 4, retryDelay: 50 } as const;
const RETRYABLE_SYNC_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);

async function renameBuildPath(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 4 || !RETRYABLE_SYNC_ERRORS.has(code)) throw error;
      await delay(50 * attempt);
    }
  }
}

function canCopyAfterRenameFailure(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return process.platform === 'win32' && RETRYABLE_SYNC_ERRORS.has(code);
}

async function hashOutputFile(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function replaceOutputContents(source: string, destination: string) {
  if (!(await lstat(destination)).isDirectory()) throw new Error('Expected a real preview-dist directory');
  // This fallback runs on Windows, where names differing only by case can refer to the same entry.
  const existing = new Map((await readdir(destination, { withFileTypes: true }))
    .map(entry => [entry.name.toLowerCase(), entry]));
  const incoming = (await readdir(source, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of incoming) {
    if (!entry.isDirectory() && !entry.isFile()) throw new Error('Expected a regular compiled output entry');
    const key = entry.name.toLowerCase();
    let current = existing.get(key);
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (current && (current.name !== entry.name || current.isDirectory() !== entry.isDirectory() || current.isSymbolicLink())) {
      await rm(path.join(destination, current.name), OUTPUT_CLEANUP_OPTIONS);
      current = undefined;
    }
    if (entry.isDirectory()) {
      if (!current) await mkdir(to);
      await replaceOutputContents(from, to);
    } else if (!current || await hashOutputFile(from) !== await hashOutputFile(to)) {
      // During recovery, skip unchanged files that may still be held open.
      await copyFile(from, to);
    }
    existing.delete(key);
  }
  for (const entry of existing.values()) await rm(path.join(destination, entry.name), OUTPUT_CLEANUP_OPTIONS);
}

async function publishOutputDirectory(staging: string, destination: string) {
  try {
    await renameBuildPath(staging, destination);
    return;
  } catch (error) {
    if (!canCopyAfterRenameFailure(error)) throw error;
  }

  // Windows can deny a directory rename while its files are still readable.
  // Exclusive creation keeps a concurrently created destination out of cleanup.
  await mkdir(destination);
  try {
    await copyOutputTree(staging, destination);
  } catch (error) {
    await rm(destination, OUTPUT_CLEANUP_OPTIONS);
    throw error;
  }
}

function validRecipe(recipe: BuildRecipe) {
  const text = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= 4096 && !value.includes('\0');
  return recipe && text(recipe.cwd) && text(recipe.buildCommand) && text(recipe.verifyCommand)
    && (recipe.configFiles === undefined || Array.isArray(recipe.configFiles) && recipe.configFiles.length <= 32 && recipe.configFiles.every(text));
}

async function recipeConfigDigest(root: string, recipe: BuildRecipe, sourceRoot = root) {
  const canonicalRoot = await realpath(sourceRoot);
  const cwd = await compiledArtifactPath(canonicalRoot, recipe.cwd);
  if (!(await lstat(cwd)).isDirectory()) throw new Error('Build recipe cwd must be a directory');
  const tempFilePaths = await readTaskTempFilePaths(root);
  const hash = createHash('sha256');
  const files = new Set(['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', ...(recipe.configFiles ?? [])]);
  for (const name of [...files].sort()) {
    if (path.isAbsolute(name) || !pathContains(canonicalRoot, path.resolve(cwd, name))) throw new Error('Recipe config must stay inside the task directory');
    hash.update(name).update('\0');
    try {
      const target = await compiledArtifactPath(canonicalRoot, path.relative(canonicalRoot, path.resolve(cwd, name)));
      const relative = path.relative(canonicalRoot, target).split(path.sep).join('/');
      if (isTaskTempFilePath(relative, tempFilePaths)) {
        hash.update('ignored');
        continue;
      }
      if (!(await lstat(target)).isFile()) throw new Error('Build config must be a file');
      hash.update(digest(await readFile(target)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || recipe.configFiles?.includes(name)) throw error;
      hash.update('missing');
    }
  }
  return hash.digest('hex');
}

export async function previousBuildRecipe(root: string, conversationId: string, sourceRoot?: string) {
  const saved = (await records(root)).recipes?.[conversationId];
  if (!saved || !validRecipe(saved.recipe)) return undefined;
  let changed = true;
  try { changed = saved.configDigest !== await recipeConfigDigest(root, saved.recipe, saved.sourceRoot ?? sourceRoot); }
  catch { /* The working directory or a recorded config may have moved. */ }
  return { recipe: saved.recipe, sourceFile: saved.sourceFile, outputFile: saved.outputFile, changed };
}
async function sourceDigest(root: string, outputFile: string, manifestRoot = root): Promise<string> {
  return sourceInputStatDigest(await collectSourceInputs(root, { outputFile, manifestRoot }));
}

function pathKey(value: string) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Volatile paths are excluded from every input comparison, so they may only
 * name files the repository does not track. Without that gate a declared path
 * would hide real source edits from the staleness contract.
 */
async function assertVolatilePathsUntracked(sourceRoot: string, volatile: readonly string[]) {
  if (!volatile.length) return;
  let tracked: string;
  try {
    ({ stdout: tracked } = await execFileAsync('git', ['--literal-pathspecs', 'ls-files', '-z', '--', ...volatile], {
      cwd: sourceRoot, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    }));
  } catch {
    throw new Error('volatile paths require a Git source root; declare them only inside a linked Git branch checkout');
  }
  if (tracked.trim()) {
    throw new Error(`volatile paths must be untracked in the source repository: ${tracked.split('\0').filter(Boolean).slice(0, MAX_REPORTED_INPUT_PATHS).join(', ')}`);
  }
}

async function writeCapturedInputs(root: string, captured: CapturedSourceInputs) {
  const temporary = path.join(root, `${INPUTS}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, serializeCapturedSourceInputs(captured));
    await renameBuildPath(temporary, path.join(root, INPUTS));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * The newest captured inventory, or null when it belongs to another build or
 * another source root. Callers fall back to the legacy metadata comparison,
 * which is stricter: it also reacts to files that were only touched.
 */
async function readCapturedInputs(root: string, buildId: string, sourceRoot: string): Promise<CapturedSourceInputs | null> {
  try {
    const file = path.join(root, INPUTS);
    const info = await lstat(file);
    if (!info.isFile() || info.size > MAX_HASHED_INPUT_BYTES) return null;
    const captured = parseCapturedSourceInputs(await readFile(file, 'utf8'));
    if (!captured || captured.buildId !== buildId) return null;
    return pathKey(await realpath(sourceRoot)) === pathKey(captured.sourceRoot) ? captured : null;
  } catch {
    return null;
  }
}

function inputsDiffer(diff: SourceInputDiff) {
  return diff.changed.length > 0 || diff.added.length > 0 || diff.removed.length > 0;
}

/** Validate that an HTML artifact can be opened directly with file://. */
export function assertStandaloneHtml(buffer: Buffer) {
  assertFileDeliveryHtml(buffer.toString('utf8'));
}

export interface CompiledArtifactInventory {
  /** Task-relative representative output file inside preview-dist, or null without a compiled output. */
  outputFile: string | null;
  /** Latest modification time across the artifact output. */
  outputMtime: number | null;
  /** Latest source-file modification time. */
  sourceMtime: number | null;
}

function sourceIsNewer(
  sourceMtime: number | null,
  compiledAt: number,
): boolean {
  // Clock sampling granularity can leave a completed output behind its input by
  // a few ms; registered source digests catch real edits within this window.
  return sourceMtime === null || sourceMtime - compiledAt > 10;
}

async function latestSourceMtime(
  sourceRoot: string, excludeSourceFile?: string, manifestRoot = sourceRoot,
): Promise<number | null> {
  let latest = 0;
  const tempFilePaths = await readTaskTempFilePaths(manifestRoot);
  async function walk(dir: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (item.name.startsWith('.') && item.name !== '.env'
          || item.name === 'coverage' || isIgnoredProjectDirName(item.name)
          || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)) continue;
        await walk(full);
        continue;
      }
      if (!item.isFile() || item.name.startsWith('.') && !item.name.startsWith('.env')
        || item.name.endsWith('.artifact.json') || item.name === RECEIPT
        || isIgnoredBuildSourceFile(item.name)) continue;
      const relativeName = path.relative(sourceRoot, full).split(path.sep).join('/');
      if (isTaskTempFilePath(relativeName, tempFilePaths)) continue;
      if (relativeName !== excludeSourceFile) latest = Math.max(latest, (await lstat(full)).mtimeMs);
    }
  }
  try { await walk(sourceRoot); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return latest;
}

/**
 * Inspect the task root's preview-dist directory and source freshness. Other
 * build output names (dist, build, output) are ordinary task files: they are
 * neither deliverables nor source changes.
 */
export async function inspectCompiledArtifactInventory(
  root: string, sourceRoot: string = root, options?: { excludeSourceFile?: string | undefined },
): Promise<CompiledArtifactInventory> {
  type Candidate = { file: string; mtime: number; depth: number; index: boolean; html: boolean };
  const outputs: Candidate[] = [];
  let maxSourceMtime = 0;
  const tempFilePaths = await readTaskTempFilePaths(root);
  async function collectOutput(dir: string, prefix: string, depth: number) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || item.name === '.git') continue;
        await collectOutput(path.join(dir, item.name), name, depth + 1);
      } else if (item.isFile()) {
        const info = await lstat(path.join(dir, item.name));
        outputs.push({ file: name, mtime: info.mtimeMs, depth, index: item.name.toLowerCase() === 'index.html', html: /\.html?$/i.test(item.name) });
      }
    }
  }
  async function walk(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (item.name === '.file-versions') continue;
        if (!prefix && item.name === COMPILED_OUTPUT_DIRECTORY) await collectOutput(full, name, 1);
        else if (!ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name) && !isIgnoredProjectDirName(item.name)) await walk(full, name);
        continue;
      }
      if (!item.isFile() || item.name.startsWith('.') && !item.name.startsWith('.env')
        || PLATFORM_COVER_FILE_NAMES.has(item.name)
        || item.name.endsWith('.artifact.json') || item.name === RECEIPT
        || isIgnoredBuildSourceFile(item.name)) continue;
      if (isTaskTempFilePath(name, tempFilePaths)) continue;
      if (name !== options?.excludeSourceFile) maxSourceMtime = Math.max(maxSourceMtime, (await lstat(full)).mtimeMs);
    }
  }
  try { await walk(root, ''); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (sourceRoot !== root) maxSourceMtime = await latestSourceMtime(sourceRoot, undefined, root) ?? 0;
  const sourceMtime = maxSourceMtime;
  if (!outputs.length) return { outputFile: null, outputMtime: null, sourceMtime };
  const outputMtime = Math.max(...outputs.map(item => item.mtime));
  outputs.sort((a, b) => Number(b.html) - Number(a.html)
    || Number(b.index) - Number(a.index)
    || a.depth - b.depth || b.mtime - a.mtime || a.file.localeCompare(b.file));
  return { outputFile: outputs[0]!.file, outputMtime, sourceMtime };
}

type BuildEnvironment = NonNullable<CompiledArtifactBuild['environment']>;

function isEnvironmentSourcePath(relative: string) {
  const segments = relative.split('/');
  if (segments.some(name => ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(name) || isIgnoredProjectDirName(name))) return false;
  const name = segments.at(-1)!;
  return !PLATFORM_COVER_FILE_NAMES.has(name) && !(name.startsWith('.') && !name.startsWith('.env'))
    && !name.endsWith('.artifact.json') && name !== RECEIPT;
}

/**
 * Fingerprint the runner's dirty files by content. A compiler that rewrites a
 * file it already modified changes its mtime without changing the tree, and a
 * metadata digest would report that as a changed build environment.
 */
async function runnerDirtyDigest(
  root: string, volatile: readonly string[] = [], manifestRoot = root,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [
      '--literal-pathspecs', 'status', '--porcelain=v1', '-z',
      '--untracked-files=all', '--no-renames',
    ], { cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    const tempFilePaths = await readTaskTempFilePaths(manifestRoot);
    const hash = createHash('sha256');
    for (const record of stdout.split('\0')) {
      if (!record) continue;
      const relative = record.slice(3);
      if (!relative || !isEnvironmentSourcePath(relative) || isVolatilePath(relative, volatile)) continue;
      if (isTaskTempFilePath(relative, tempFilePaths)) continue;
      hash.update(record).update('\0');
      const file = path.resolve(root, ...relative.split('/'));
      const info = await lstat(file).catch(() => null);
      if (!info?.isFile()) continue;
      const contentHash = await hashInputFile(file, info.size);
      hash.update(contentHash === null ? statFingerprint(relative, info) : `${relative}\0${info.size}\0${contentHash}\0`);
    }
    return hash.digest('hex');
  } catch { return null; }
}

async function runnerEnvironment(
  sourceRoot: string, volatile: readonly string[] = [], taskRoot?: string,
): Promise<BuildEnvironment> {
  const root = await realpath(sourceRoot);
  const revision = await execFileAsync('git', ['--literal-pathspecs', 'rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: root, windowsHide: true, maxBuffer: 1024 * 1024,
  }).then(({ stdout }) => stdout.trim()).catch(() => null);
  return { kind: 'runner', revision, dirtyDigest: await runnerDirtyDigest(root, volatile, taskRoot ?? root) };
}

function sameBuildEnvironment(left?: BuildEnvironment, right?: BuildEnvironment) {
  if (!left || !right) return false;
  return left.kind === right.kind && left.revision === right.revision
    && (left.dirtyDigest ?? null) === (right.dirtyDigest ?? null);
}

async function outputTreeDigest(root: string): Promise<string | null> {
  const hash = createHash('sha256');
  let count = 0;
  async function collect(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || item.name === '.git') continue;
        await collect(path.join(dir, item.name), name);
      } else if (item.isFile()) {
        count += 1;
        hash.update(statFingerprint(name, await lstat(path.join(dir, item.name))));
      }
    }
  }
  try { await collect(path.join(root, COMPILED_OUTPUT_DIRECTORY), COMPILED_OUTPUT_DIRECTORY); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return count ? hash.digest('hex') : null;
}

export interface CompiledArtifactStatusRead {
  build: CompiledArtifactBuild | null;
  /** The preview-dist entry on disk right now, or the legacy registered file. Null when absent. */
  artifactFile: string | null;
  /** A compiled output exists in preview-dist right now, independent of the receipt. */
  artifactPresent: boolean;
}

/**
 * Resolve the conversation's compiled-artifact status from the receipt plus the
 * current filesystem. A preview-dist output means "compiled" and stays
 * shareable; source files newer than that output only mean that a recompilation
 * is available. Without a preview-dist output the receipt alone decides, and its
 * digests stay authoritative for delivery verification.
 */
export async function readCompiledArtifactStatus(
  root: string, conversationId: string, runtimeRoot?: string,
  options: { holdBuilding?: boolean } = {},
): Promise<CompiledArtifactStatusRead> {
  const receipt = await records(root);
  const build = receipt.builds[conversationId];
  const inventory = await inspectCompiledArtifactInventory(root, runtimeRoot ?? root, {
    excludeSourceFile: build?.outputFile,
  });
  // Legacy receipts may still point at a dist/build/output file. Keep them
  // usable until the next recompile, which registers preview-dist instead.
  const registeredPresent = Boolean(build && inventory.outputFile === null
    && await lstat(path.join(root, build.outputFile)).then(info => info.isFile(), () => false));
  const artifactFile = inventory.outputFile ?? (registeredPresent && build ? build.outputFile : null);
  const artifactPresent = artifactFile !== null;
  if (build?.status === 'failed' && build.error === RUN_STOPPED_BUILD_ERROR) {
    // Older receipts recorded an explicit stop as a compiler failure. Recover
    // them on the next status read: the on-disk artifact is the previous state,
    // while no artifact means the compile was restored to "uncompiled".
    const repaired = await mutate(root, receipt => {
      const current = receipt.builds[conversationId];
      if (!current || current.id !== build.id || current.status !== 'failed'
        || current.error !== RUN_STOPPED_BUILD_ERROR) return current ?? build;
      if (!artifactPresent) {
        delete receipt.builds[conversationId];
        return null;
      }
      const restored = { ...current, status: 'ready' as const, error: null };
      receipt.builds[conversationId] = restored;
      return restored;
    });
    if (repaired === null) return { build: null, artifactFile: null, artifactPresent: false };
    return {
      build: await readCompiledArtifact(root, conversationId, runtimeRoot, inventory),
      artifactFile,
      artifactPresent,
    };
  }
  if (build?.status === 'building') {
    // An agent still working on the compile keeps the receipt in progress past
    // the completion timeout; it settles when that attempt ends.
    if (options.holdBuilding || Date.now() - build.startedAt <= BUILD_COMPLETION_TIMEOUT_MS) {
      return { build, artifactFile, artifactPresent };
    }
    const failed = await failCompiledArtifact(
      root, conversationId, build.id, 'Build completion was not registered within 60 minutes',
    );
    return { build: failed, artifactFile, artifactPresent };
  }
  if (build) {
    return {
      build: await readCompiledArtifact(root, conversationId, runtimeRoot, inventory),
      artifactFile,
      artifactPresent,
    };
  }
  if (artifactFile === null || inventory.outputMtime === null) {
    return { build: null, artifactFile: null, artifactPresent: false };
  }
  const stale = inventory.sourceMtime === null || inventory.sourceMtime > inventory.outputMtime;
  return { artifactFile, artifactPresent: true, build: {
    id: `artifact:${artifactFile}`,
    status: stale ? 'stale' : 'ready',
    sourceFile: 'index.html',
    outputFile: artifactFile,
    sourceDigest: null,
    outputDigest: null,
    startedAt: inventory.outputMtime,
    completedAt: inventory.outputMtime,
    error: stale ? 'Source files changed since the last compilation' : null,
  } };
}

export async function resolveCompiledArtifactStatus(
  root: string, conversationId: string, runtimeRoot?: string,
): Promise<CompiledArtifactBuild | null> {
  return (await readCompiledArtifactStatus(root, conversationId, runtimeRoot)).build;
}

/**
 * True while this conversation has a compile in flight. Receipt-only on
 * purpose: a file watcher asks this on every debounced burst, so it must never
 * walk the tree or mutate the receipt. A receipt older than the completion
 * timeout is stale state, not a running compile.
 */
export async function isCompiledArtifactBuilding(root: string, conversationId: string): Promise<boolean> {
  const build = (await records(root)).builds[conversationId];
  return build?.status === 'building' && Date.now() - build.startedAt <= BUILD_COMPLETION_TIMEOUT_MS;
}

type CompiledArtifactBuildOwner = {
  runId?: string;
  allowUnowned?: boolean;
  /** When set, only this exact build may be withdrawn; any other id is left untouched. */
  buildId?: string;
  failure?: { buildId: string; error: string } | undefined;
};

function ownsCompiledArtifactBuild(build: CompiledArtifactBuild, owner: CompiledArtifactBuildOwner) {
  return build.runId ? build.runId === owner.runId : owner.allowUnowned === true;
}

function restorePreparedBuild(receipt: Receipt, conversationId: string, prepared: PreparedBuildSnapshot) {
  delete receipt.preparedBuilds?.[conversationId];
  delete receipt.sourceRoots?.[prepared.buildId];
  delete receipt.runnerChecks?.[prepared.buildId];
  if (!prepared.previousBuild) {
    delete receipt.builds[conversationId];
    return null;
  }
  receipt.builds[conversationId] = prepared.previousBuild;
  if (prepared.previousRunnerCheck) {
    (receipt.runnerChecks ??= Object.create(null))[prepared.previousBuild.id] = prepared.previousRunnerCheck;
  }
  if (prepared.previousSourceRoot) {
    (receipt.sourceRoots ??= Object.create(null))[prepared.previousBuild.id] = prepared.previousSourceRoot;
  }
  return prepared.previousBuild;
}

function discardPreparedBuild(receipt: Receipt, conversationId: string, buildId: string) {
  if (receipt.preparedBuilds?.[conversationId]?.buildId === buildId) {
    delete receipt.preparedBuilds[conversationId];
  }
}

function captureBuildRollback(receipt: Receipt, conversationId: string, previousBuild?: CompiledArtifactBuild) {
  if (!previousBuild) {
    (receipt.rollbackBuilds ??= Object.create(null))[conversationId] = { buildId: '' };
    return;
  }
  const previousRunnerCheck = receipt.runnerChecks?.[previousBuild.id];
  const rollback: PreparedBuildSnapshot = {
    buildId: previousBuild.id,
    previousBuild: { ...previousBuild },
    ...(previousRunnerCheck ? { previousRunnerCheck: { ...previousRunnerCheck } } : {}),
    ...(receipt.sourceRoots?.[previousBuild.id] ? { previousSourceRoot: receipt.sourceRoots[previousBuild.id] } : {}),
  };
  (receipt.rollbackBuilds ??= Object.create(null))[conversationId] = rollback;
}

function restoreBuildRollback(receipt: Receipt, conversationId: string): CompiledArtifactBuild | null {
  const rollback = receipt.rollbackBuilds?.[conversationId];
  if (!rollback) return receipt.builds[conversationId] ?? null;
  if (receipt.rollbackBuilds) delete receipt.rollbackBuilds[conversationId];
  delete receipt.sourceRoots?.[rollback.buildId];
  delete receipt.runnerChecks?.[rollback.buildId];
  if (!rollback.previousBuild) {
    delete receipt.builds[conversationId];
    return null;
  }
  receipt.builds[conversationId] = rollback.previousBuild;
  if (rollback.previousRunnerCheck) {
    (receipt.runnerChecks ??= Object.create(null))[rollback.previousBuild.id] = rollback.previousRunnerCheck;
  }
  if (rollback.previousSourceRoot) {
    (receipt.sourceRoots ??= Object.create(null))[rollback.previousBuild.id] = rollback.previousSourceRoot;
  }
  return rollback.previousBuild;
}

function discardBuildRollback(receipt: Receipt, conversationId: string) {
  if (receipt.rollbackBuilds) delete receipt.rollbackBuilds[conversationId];
}

/**
 * End an in-progress build because its conversation run stopped. A build Run
 * may instead withdraw a prompt-build preparation that begin-build never
 * claimed. Ownership is verified again inside the receipt mutation so a newer
 * Run cannot be retired between the initial read and the write.
 */
export async function abandonCompiledArtifact(
  root: string,
  conversationId: string,
  error: string,
  owner?: CompiledArtifactBuildOwner,
): Promise<CompiledArtifactBuild | null> {
  const initial = await records(root), build = initial.builds[conversationId];
  const prepared = owner?.allowUnowned === false ? undefined : initial.preparedBuilds?.[conversationId];
  const withdrawable = !!prepared && !build?.runId && prepared.buildId === build?.id;
  if (!build || build.status !== 'building' || (owner && !withdrawable && !ownsCompiledArtifactBuild(build, owner))) {
    return build ?? null;
  }
  if (owner?.buildId && build.id !== owner.buildId) return build;
  return mutate(root, receipt => {
    const current = receipt.builds[conversationId];
    const currentPrepared = owner?.allowUnowned === false ? undefined : receipt.preparedBuilds?.[conversationId];
    const currentWithdrawable = !!currentPrepared && !current?.runId && currentPrepared.buildId === current?.id;
    if (owner?.buildId && current?.id !== owner.buildId) return current ?? build;
    if (!current || current.status !== 'building'
      || (owner && !currentWithdrawable && !ownsCompiledArtifactBuild(current, owner))) {
      return current ?? build;
    }
    if (currentWithdrawable) return restorePreparedBuild(receipt, conversationId, currentPrepared!);
    if (owner?.failure?.buildId === current.id) {
      discardBuildRollback(receipt, conversationId);
      Object.assign(current, {
        status: 'failed',
        error: owner.failure.error.slice(0, 4096),
        completedAt: Date.now(),
      });
      return current;
    }
    if (!owner) discardPreparedBuild(receipt, conversationId, current.id);
    return restoreBuildRollback(receipt, conversationId);
  });
}

export async function beginCompiledArtifact(
  root: string,
  conversationId: string,
  input?: { file: string; sourceFile: string; buildId?: string; runId?: string; volatile?: readonly string[] },
  sourceRoot?: string,
) {
  const volatile = normalizeVolatilePaths(input?.volatile);
  let captureRoot: string | undefined;
  if (input) {
    const source = await compiledArtifactPath(sourceRoot ?? root, input.sourceFile);
    if (!(await lstat(source)).isFile()) throw new Error('Source entry must be a regular file');
    if (!/\.html?$/i.test(input.file)) throw new Error('Compiled output must be HTML');
    if (!input.file || path.isAbsolute(input.file) || !pathContains(path.resolve(root), path.resolve(root, input.file))) {
      throw new Error('Output must be a task-relative path');
    }
    if (sourceRoot && pathContains(path.resolve(sourceRoot), path.resolve(root, input.file))) {
      throw new Error('Compiled output must be copied into the task directory');
    }
    const file = path.relative(path.resolve(root), path.resolve(root, input.file)).split(path.sep).join('/');
    captureRoot = await realpath(sourceRoot ?? root);
    input = { ...input, sourceFile: path.relative(captureRoot, source).split(path.sep).join('/'),
      file: assertCompiledOutputFile(file) };
    if (isVolatilePath(input.sourceFile, volatile) || isVolatilePath(input.file, volatile)) {
      throw new Error('volatile paths must not cover the source entry or the compiled output');
    }
    await assertVolatilePathsUntracked(captureRoot, volatile);
  }
  const capturedInputs = input
    ? await collectSourceInputs(captureRoot!, { outputFile: input.file, volatile, manifestRoot: root })
    : null;
  const captured = capturedInputs ? sourceInputStatDigest(capturedInputs) : null;
  const runnerRoot = sourceRoot ? await realpath(sourceRoot) : undefined;
  const environment = runnerRoot ? await runnerEnvironment(runnerRoot, volatile, root) : undefined;
  return mutate(root, async receipt => {
    const prior = receipt.builds[conversationId];
    if (!input && prior?.status === 'building') return prior;
    if (input?.buildId && prior?.id !== input.buildId) throw new Error('Build attempt is no longer current');
    if (input?.buildId && prior) {
      const owner = receipt.runnerChecks?.[prior.id]?.runId;
      if ((owner && owner !== input.runId) || (input.runId && prior.status !== 'building')) {
        throw new Error('Build attempt is no longer current for this Run');
      }
    }
    const previousRunnerCheck = prior ? receipt.runnerChecks?.[prior.id] : undefined;
    // The deliverable location is fixed. A legacy receipt pointing at another
    // directory is superseded by preview-dist on the next build attempt.
    const build: CompiledArtifactBuild = { id: input?.buildId ?? randomUUID(), status: 'building', sourceFile: input?.sourceFile ?? prior?.sourceFile ?? 'index.html',
      outputFile: input?.file ?? COMPILED_OUTPUT_FILE,
      sourceDigest: captured, outputDigest: null,
      ...(input ? { inputCaptured: true } : {}),
      ...(input?.runId ? { runId: input.runId } : {}),
      ...(environment ? { environment } : {}),
      startedAt: Date.now(), completedAt: null, error: null };
    if (!input) {
      (receipt.preparedBuilds ??= Object.create(null))[conversationId] = {
        buildId: build.id,
        ...(prior ? { previousBuild: { ...prior } } : {}),
        ...(previousRunnerCheck ? { previousRunnerCheck: { ...previousRunnerCheck } } : {}),
        ...(prior && receipt.sourceRoots?.[prior.id]
          ? { previousSourceRoot: receipt.sourceRoots[prior.id] }
          : {}),
      };
    } else {
      const prepared = receipt.preparedBuilds?.[conversationId];
      if (prepared && prepared.buildId === prior?.id) {
        delete receipt.preparedBuilds?.[conversationId];
        if (prepared.previousBuild?.id !== build.id) {
          (receipt.rollbackBuilds ??= Object.create(null))[conversationId] = {
            ...prepared,
            ...(prepared.previousRunnerCheck
              ? { previousRunnerCheck: { ...prepared.previousRunnerCheck } }
              : {}),
          };
        }
      } else if (prior?.id !== build.id) {
        captureBuildRollback(receipt, conversationId, prior);
      }
    }
    if (runnerRoot) (receipt.sourceRoots ??= Object.create(null))[build.id] = runnerRoot;
    if (prior && receipt.runnerChecks?.[prior.id]) delete receipt.runnerChecks[prior.id];
    if (runnerRoot && input?.runId) {
      (receipt.runnerChecks ??= Object.create(null))[build.id] = { runId: input.runId, attempt: randomUUID() };
    }
    receipt.builds[conversationId] = build;
    if (capturedInputs && captureRoot) {
      await writeCapturedInputs(root, { buildId: build.id, sourceRoot: captureRoot, volatile, files: capturedInputs });
    }
    return build;
  });
}

/**
 * Record the output location chosen for an in-progress build so the client shows
 * the real target while the agent is still compiling. Only the receipt changes;
 * explicit input capture (begin-build --file) stays authoritative.
 */
export async function declareCompiledArtifactOutput(root: string, conversationId: string, buildId: string, file: string, sourceRoot?: string) {
  if (!file || !/\.html?$/i.test(file)) throw new Error('Compiled output must be HTML');
  if (path.isAbsolute(file) || file.includes('\0')
    || !pathContains(path.resolve(root), path.resolve(root, file))) {
    throw new Error('Output must be a task-relative path');
  }
  if (sourceRoot && pathContains(path.resolve(sourceRoot), path.resolve(root, file))) {
    throw new Error('Compiled output must be copied into the task directory');
  }
  const relative = assertCompiledOutputFile(path.relative(path.resolve(root), path.resolve(root, file)).split(path.sep).join('/'));
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    build.outputFile = relative;
    return build;
  });
}

// Fingerprint bytes, not timestamps: the staged copy has different filesystem metadata.
async function deliveryDigest(directory: string) {
  const hash = createHash('sha256');
  async function walk(dir: string) {
    if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a real preview-dist directory');
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name);
      const info = await lstat(file);
      if (info.isDirectory()) await walk(file);
      else if (info.isFile()) {
        hash.update(JSON.stringify([path.relative(directory, file), info.size]));
        for await (const chunk of createReadStream(file)) hash.update(chunk);
      } else throw new Error('Runner output must contain only regular files and directories');
    }
  }
  await walk(directory);
  return hash.digest('hex');
}

export async function checkRunnerOutput(
  root: string, conversationId: string, runner: string, runId: string, buildId: string, file: string,
  open: () => Promise<TaskBrowserResponse>,
) {
  const canonical = await realpath(runner);
  const attempt = randomUUID();
  function current(receipt: Receipt) {
    const build = receipt.builds[conversationId];
    const check = receipt.runnerChecks?.[buildId];
    if (!build?.inputCaptured || build.id !== buildId || build.status !== 'building'
      || Date.now() - build.startedAt > BUILD_COMPLETION_TIMEOUT_MS || build.outputFile !== file
      || receipt.sourceRoots?.[buildId] !== canonical || !check || check.runId !== runId) {
      throw new Error('Runner file must match the current Run and begin-build output');
    }
    return { build, check };
  }
  await mutate(root, receipt => {
    const { build, check } = current(receipt);
    check.attempt = attempt;
    delete check.digest;
    return build;
  });
  const fingerprint = await deliveryDigest(path.join(canonical, COMPILED_OUTPUT_DIRECTORY));
  const result = await open();
  if (result.state === 'open' && result.logs?.some(log => log.level === 'network' || log.level === 'error')) {
    throw new Error('Offline verification failed. Check browser logs for missing resources or script errors, fix the output and reopen runner-file.');
  }
  if (result.state === 'open') await mutate(root, receipt => {
    const { build, check } = current(receipt);
    if (check.attempt !== attempt) throw new Error('Build verification was superseded');
    check.digest = fingerprint;
    return build;
  });
  return result;
}

export async function completeCompiledArtifact(
  root: string,
  conversationId: string,
  buildId: string,
  file: string,
  sourceFile = 'index.html',
  recipe?: BuildRecipe,
  sourceRoot?: string,
  sync?: { runId?: string | undefined },
) {
  if (path.isAbsolute(file)) throw new Error('Expected a task-relative path');
  const pending = sourceRoot || sync?.runId ? await records(root) : undefined;
  const verification = pending?.runnerChecks?.[buildId];
  if (sync && sourceRoot && !verification) {
    const build = pending?.builds[conversationId];
    if (build?.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    await syncCompiledArtifactOutputs(sourceRoot, root);
  }
  if (verification && (!verification.digest || !sourceRoot || verification.runId !== sync?.runId)) {
    throw new Error('Open the current runner-file before completing this build');
  }
  const outputRoot = verification && sourceRoot ? sourceRoot : root;
  const target = await compiledArtifactPath(outputRoot, file), info = await lstat(target);
  const sourceTarget = await compiledArtifactPath(sourceRoot ?? root, sourceFile);
  if (target === sourceTarget) throw new Error('Compiled output must not overwrite the source entry');
  if (!verification && sourceRoot && pathContains(await realpath(sourceRoot), target)) {
    throw new Error('Compiled output must be copied into the task directory');
  }
  if (!/\.html?$/i.test(file) || !info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('Expected an HTML file of at most 64 MiB');
  const buffer = await readFile(target);
  assertStandaloneHtml(buffer);
  const relative = assertCompiledOutputFile(path.relative(await realpath(outputRoot), target).split(path.sep).join('/'));
  const sourceRelative = path.relative(await realpath(sourceRoot ?? root), sourceTarget).split(path.sep).join('/');
  let saved: SavedRecipe | undefined;
  if (recipe !== undefined) {
    if (!validRecipe(recipe)) throw new Error('Expected build recipe {cwd,buildCommand,verifyCommand,configFiles?}');
    const { cwd, buildCommand, verifyCommand, configFiles } = recipe;
    saved = { buildId, recipe: { cwd, buildCommand, verifyCommand, ...(configFiles ? { configFiles } : {}) },
      sourceFile: sourceRelative, outputFile: relative,
      ...(sourceRoot ? { sourceRoot } : {}),
      configDigest: await recipeConfigDigest(root, recipe, sourceRoot) };
  }
  const capturedInputs = await readCapturedInputs(root, buildId, sourceRoot ?? root);
  const tempFilePaths = await readTaskTempFilePaths(root);
  const capturedFiles = capturedInputs
    ? new Map([...capturedInputs.files].filter(([name]) => !isTaskTempFilePath(name, tempFilePaths)))
    : undefined;
  const currentInputs = await collectSourceInputs(sourceRoot ?? root, {
    outputFile: relative,
    manifestRoot: root,
    ...(capturedInputs && capturedFiles ? { volatile: capturedInputs.volatile, baseline: capturedFiles } : {}),
  });
  const input = sourceInputStatDigest(currentInputs);
  const runnerRoot = sourceRoot ? await realpath(sourceRoot) : undefined;
  const currentEnvironment = runnerRoot
    ? await runnerEnvironment(runnerRoot, capturedInputs?.volatile ?? [], root)
    : undefined;
  return mutate(root, async receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    if (!build.inputCaptured) throw new Error('Capture inputs with begin-build before compiling or verifying this artifact');
    if (build.outputFile !== relative || build.sourceFile !== sourceRelative) {
      throw new Error('Build inputs changed; begin a new build after preparing source and configuration');
    }
    if (capturedInputs && capturedFiles) {
      // Timestamps alone never fail a registration: a compiler that rewrites a
      // file with identical bytes leaves the captured inputs current.
      const diff = diffSourceInputs(capturedFiles, currentInputs);
      if (inputsDiffer(diff)) throw new CompiledArtifactInputsChangedError(diff);
    } else if (build.sourceDigest !== input) {
      throw new Error('Build inputs changed; begin a new build after preparing source and configuration');
    }
    if (build.environment?.kind === 'runner' && runnerRoot && currentEnvironment
      && !sameBuildEnvironment(build.environment, currentEnvironment)) {
      throw new Error('Build environment changed; begin a new build');
    }
    const live = receipt.runnerChecks?.[buildId];
    if (live && !verification) throw new Error('Run verification is required');
    if (verification) {
      if (!runnerRoot || receipt.sourceRoots?.[buildId] !== runnerRoot || live?.attempt !== verification.attempt
        || Date.now() - build.startedAt > BUILD_COMPLETION_TIMEOUT_MS) {
        throw new Error('Build verification was superseded');
      }
      if (live.digest !== verification.digest
        || !(await syncCompiledArtifactOutputs(runnerRoot, root, verification.digest)).length) {
        throw new Error('Runner output is missing');
      }
      if (receipt.runnerChecks) delete receipt.runnerChecks[buildId];
    }
    const treeDigest = await outputTreeDigest(root);
    Object.assign(build, { status: 'ready', sourceFile: sourceRelative, outputFile: relative,
      sourceDigest: input, outputDigest: digest(buffer), outputTreeDigest: treeDigest,
      completedAt: Date.now(), error: null });
    discardBuildRollback(receipt, conversationId);
    if (saved) (receipt.recipes ??= Object.create(null))[conversationId] = saved;
    if (runnerRoot) (receipt.sourceRoots ??= Object.create(null))[build.id] = runnerRoot;
    return build;
  });
}
export async function failCompiledArtifact(
  root: string, conversationId: string, buildId: string, error: string, options?: { restorePreparation?: boolean },
) {
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    const prepared = receipt.preparedBuilds?.[conversationId];
    if (options?.restorePreparation && prepared?.buildId === buildId && !build.runId) {
      return restorePreparedBuild(receipt, conversationId, prepared);
    }
    discardPreparedBuild(receipt, conversationId, buildId);
    discardBuildRollback(receipt, conversationId);
    Object.assign(build, { status: 'failed', error: error.slice(0, 4096), completedAt: Date.now() }); return build;
  });
}
export async function verifyCompiledArtifact(
  root: string,
  build: CompiledArtifactBuild,
  saved?: SavedRecipe | null,
  sourceRoot?: string,
  inventory?: Pick<CompiledArtifactInventory, 'sourceMtime'>,
): Promise<CompiledArtifactBuild> {
  if (build.status === 'building' && Date.now() - build.startedAt > BUILD_COMPLETION_TIMEOUT_MS) {
    return { ...build, status: 'failed', error: 'Build completion was not registered within 60 minutes' };
  }
  if (build.status !== 'ready') return build;
  const registeredSourceRoot = saved?.sourceRoot ?? (await records(root)).sourceRoots?.[build.id];
  const sourceTree = sourceRoot ?? registeredSourceRoot ?? root;
  const stale: CompiledArtifactBuild = { ...build, status: 'stale', error: 'Source files changed since the last compilation' };
  let comparedAgainstCapture = false;
  const captured = await readCapturedInputs(root, build.id, sourceTree);
  if (captured) {
    try {
      const tempFilePaths = await readTaskTempFilePaths(root);
      const capturedFiles = new Map(
        [...captured.files].filter(([name]) => !isTaskTempFilePath(name, tempFilePaths)),
      );
      const current = await collectSourceInputs(sourceTree, {
        outputFile: build.outputFile, volatile: captured.volatile, baseline: capturedFiles, manifestRoot: root,
      });
      // Only a content difference makes a registered build stale; a touched
      // file whose bytes are unchanged keeps the artifact current.
      if (inputsDiffer(diffSourceInputs(capturedFiles, current))) return stale;
      comparedAgainstCapture = true;
    } catch { /* Fall back to the legacy comparison when the captured tree cannot be walked. */ }
  }
  if (!comparedAgainstCapture) {
    const sourceMtime = inventory?.sourceMtime ?? await latestSourceMtime(sourceTree, build.outputFile, root);
    const compiledAt = build.completedAt ?? build.startedAt;
    if (sourceIsNewer(sourceMtime, compiledAt)) return stale;
    if (build.sourceDigest !== null) {
      try {
        if (await sourceDigest(sourceTree, build.outputFile, root) !== build.sourceDigest) return stale;
      } catch { /* Timestamp comparison remains authoritative when source inventory cannot be hashed. */ }
    }
  }
  try {
    await readFile(await compiledArtifactPath(root, build.outputFile));
  } catch {
    return { ...build, status: 'stale', error: 'Compiled artifact is missing; compile it before sharing or reviewing' };
  }
  return build;
}

export async function readRunBuildOutput(
  root: string,
  recorded: CompiledArtifactBuild,
  current: CompiledArtifactBuild | null,
): Promise<DeveloperToolsStatus['buildOutput']> {
  if (recorded.status !== 'ready' && recorded.status !== 'stale') return undefined;
  try {
    const file = await compiledArtifactPath(root, recorded.outputFile);
    if (!(await lstat(file)).isFile()) return 'missing';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    throw error;
  }

  if (current?.outputFile === recorded.outputFile) {
    if (current.status === 'ready' && current.outputDigest !== null && current.id !== recorded.id
      && (current.completedAt ?? 0) >= (recorded.completedAt ?? 0)) return 'updated';
    if (current.status === 'stale') return 'stale';
  }
  return recorded.status;
}

export async function readCompiledArtifact(
  root: string,
  conversationId: string,
  runtimeRoot?: string,
  inventory?: Pick<CompiledArtifactInventory, 'sourceMtime'>,
): Promise<CompiledArtifactBuild | null> {
  const receipt = await records(root);
  const build = receipt.builds[conversationId];
  if (!build) return null;
  const checked = await verifyCompiledArtifact(
    root, build, receipt.recipes?.[conversationId] ?? null, runtimeRoot, inventory,
  );
  if (checked.status === build.status) return checked;
  return mutate(root, receipt => {
    if (receipt.builds[conversationId]?.id !== build.id) throw new Error('Build changed during verification');
    receipt.builds[conversationId] = checked; return checked;
  });
}

/** Deliver a preview-dist output that has no conversation receipt. */
async function dynamicCompiledDelivery(root: string, requestedFile?: string, sourceRoot?: string) {
  const inventory = await inspectCompiledArtifactInventory(root, sourceRoot ?? root);
  // A compiled output stays deliverable after source edits; sharing does not
  // require it to be current, the share dialog only offers a recompilation.
  if (!inventory.outputFile || inventory.outputMtime === null) return null;
  // Only map a source entry to the artifact when it is the compiled output or an
  // uncompiled module entry; unrelated files keep their own delivery path.
  if (requestedFile && requestedFile !== inventory.outputFile) {
    if (!/\.html?$/i.test(requestedFile)) return null;
    const full = await compiledArtifactPath(root, requestedFile).catch(() => null);
    if (!full) return null;
    const html = load(await readFile(full, 'utf8'));
    if (!html('script[type="module"][src]').length) return null;
  }
  const buffer = await readFile(await compiledArtifactPath(root, inventory.outputFile));
  // Existing outputs can still be served for sharing and review over HTTP.
  try { assertOfflinePreviewableHtml(buffer.toString('utf8')); } catch { return null; }
  const stale = inventory.sourceMtime === null || inventory.sourceMtime > inventory.outputMtime;
  return {
    file: inventory.outputFile, buffer,
    build: {
      id: `artifact:${inventory.outputFile}`, status: stale ? 'stale' : 'ready', sourceFile: requestedFile ?? 'index.html',
      outputFile: inventory.outputFile, sourceDigest: null, outputDigest: digest(buffer),
      startedAt: inventory.outputMtime, completedAt: inventory.outputMtime, error: null,
    },
  };
}

/** Resolves the verified standalone delivery or checks that source files can be delivered directly. */
export async function resolveCompiledDelivery(
  root: string,
  requestedFile?: string,
  options?: { allowSourceWhenOutputMissing?: boolean },
) {
  let sourceEntry = requestedFile ?? 'index.html';
  const receipt = await records(root);
  const builds = Object.entries(receipt.builds)
    .filter(([, build]) => !requestedFile || build.sourceFile === requestedFile || build.outputFile === requestedFile)
    .sort(([, a], [, b]) => b.startedAt - a.startedAt);
  if (builds[0]) {
    const [conversationId] = builds[0];
    const build = await readCompiledArtifact(root, builds[0][0]);
    if (build?.status === 'ready') {
      const buffer = await readFile(await compiledArtifactPath(root, build.outputFile));
      return { file: build.outputFile, buffer, build };
    }
    if (!build) {
      const dynamicSourceRoot = receipt.sourceRoots?.[builds[0][1].id] ?? receipt.recipes?.[conversationId]?.sourceRoot;
      const dynamic = await dynamicCompiledDelivery(root, requestedFile, dynamicSourceRoot);
      if (dynamic) return dynamic;
      throw new CompiledArtifactUnavailableError('Compiled artifact is missing; compile it before sharing or reviewing');
    }
    const canUseSource = options?.allowSourceWhenOutputMissing && build.status === 'stale' && requestedFile !== build.outputFile
      && await compiledArtifactPath(root, build.outputFile).then(() => false, error => error.code === 'ENOENT');
    if (!canUseSource) {
      const dynamicSourceRoot = receipt.sourceRoots?.[build.id] ?? receipt.recipes?.[conversationId]?.sourceRoot;
      const dynamic = await dynamicCompiledDelivery(root, requestedFile, dynamicSourceRoot);
      if (dynamic) return dynamic;
      if (build.status === 'stale' && requestedFile === build.outputFile) {
        try {
          const buffer = await readFile(await compiledArtifactPath(root, build.outputFile));
          assertOfflinePreviewableHtml(buffer.toString('utf8'));
          return { file: build.outputFile, buffer, build: { ...build, status: 'ready', error: null } };
        } catch { /* A missing or invalid old output must not bypass stale checks. */ }
      }
      throw new CompiledArtifactUnavailableError(`Compiled artifact is ${build.status}; compile it before sharing or reviewing`);
    }
    sourceEntry = build.sourceFile;
  } else {
    const dynamic = await dynamicCompiledDelivery(root, requestedFile);
    if (dynamic) return dynamic;
  }
  // An uncompiled Vue/Vite entry must not be sent as if it were a standalone deliverable.
  if (/\.html?$/i.test(sourceEntry)) {
    const full = await compiledArtifactPath(root, sourceEntry).catch(() => null);
    if (full) {
      const html = load(await readFile(full, 'utf8'));
      if (html('script[type="module"][src]').length) {
        const canonicalRoot = await realpath(root);
        for (let dir = path.dirname(full); pathContains(canonicalRoot, dir); dir = path.dirname(dir)) {
          const pkg = await readFile(path.join(dir, 'package.json'), 'utf8').then(text => JSON.parse(text)).catch(() => null);
          if (pkg) {
            if (pkg.dependencies?.vue || pkg.devDependencies?.vue) throw new CompiledArtifactUnavailableError('Compile the Vue artifact before sharing or reviewing');
            break;
          }
          if (dir === canonicalRoot) break;
        }
      }
    }
  }
  return null;
}
