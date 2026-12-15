import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathContains } from '@open-design/platform';
import type { BuildRecipe, CompiledArtifactBuild } from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';

// Project-owned build receipt, alongside generated artifact metadata. Hidden from design-file lists.
const RECEIPT = '.od-compiled-artifacts.json';
const PLATFORM_COVER_FILE_NAMES = new Set(['.cover.png', '.cover.tmp.png']);
const INVENTORY_MAX_ENTRIES = 20_000;
const execFileAsync = promisify(execFile);
type SavedRecipe = {
  buildId: string;
  recipe: BuildRecipe;
  sourceFile: string;
  outputFile: string;
  configDigest: string;
  /** Runtime checkout that owns the recipe's cwd and config files, when it differs from the task root. */
  sourceRoot?: string;
};
type Receipt = {
  version: 1;
  builds: Record<string, CompiledArtifactBuild>;
  recipes?: Record<string, SavedRecipe>;
  /** Internal runner roots for build receipts; not exposed through API DTOs. */
  sourceRoots?: Record<string, string>;
};
export class CompiledArtifactUnavailableError extends Error {
  readonly code = 'COMPILED_ARTIFACT_REQUIRED';
}
const locks = new Map<string, Promise<unknown>>();
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
async function records(root: string): Promise<Receipt> {
  try {
    const value = JSON.parse(await readFile(path.join(root, RECEIPT), 'utf8')) as Receipt;
    if (value.version !== 1 || !value.builds || typeof value.builds !== 'object') throw new Error('Invalid compiled-artifact receipt');
    value.builds = Object.assign(Object.create(null) as Record<string, CompiledArtifactBuild>, value.builds);
    value.recipes = Object.assign(Object.create(null) as Record<string, SavedRecipe>, value.recipes);
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, builds: Object.create(null) as Record<string, CompiledArtifactBuild> };
    throw error;
  }
}
async function mutate(root: string, update: (receipt: Receipt) => Promise<CompiledArtifactBuild> | CompiledArtifactBuild) {
  const previous = locks.get(root) ?? Promise.resolve();
  const work = previous.catch(() => {}).then(async () => {
    const receipt = await records(root), result = await update(receipt);
    const temporary = path.join(root, `${RECEIPT}.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(receipt, null, 2));
    await rename(temporary, path.join(root, RECEIPT));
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

const FALLBACK_OUTPUT_DIRECTORY = 'preview-dist';
const FALLBACK_OUTPUT_FILE = `${FALLBACK_OUTPUT_DIRECTORY}/index.html`;

function usesFallbackOutputDirectory(relative: string) {
  return relative.replaceAll('\\', '/').split('/').slice(0, -1).includes(FALLBACK_OUTPUT_DIRECTORY);
}

const isFallbackOutputDirectory = (directory: string) => directory.split('/').includes(FALLBACK_OUTPUT_DIRECTORY);

type OutputDirectoryCandidate = { directory: string; entry: string | null; depth: number };

/** The entry page to use inside an existing output directory, by common build conventions. */
async function preferredOutputEntry(dir: string): Promise<string | null> {
  let first: string | null = null;
  for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!item.isFile() || !/\.html?$/i.test(item.name)) continue;
    if (/^index\.html?$/i.test(item.name)) return item.name;
    first ??= item.name;
  }
  return first;
}

async function collectOutputDirectories(
  base: string, candidates: Map<string, OutputDirectoryCandidate>,
): Promise<void> {
  let entries = 0;
  async function walk(dir: string, prefix: string, depth: number) {
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const item of items) {
      if (++entries > INVENTORY_MAX_ENTRIES || item.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (!item.isDirectory()) continue;
      // Whitelisted names take precedence over ignore rules (for example .output),
      // and a whitelisted directory is recorded whole instead of descended into.
      if (ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)) {
        if (!candidates.has(name)) {
          const entry = await preferredOutputEntry(path.join(dir, item.name)).catch(() => null);
          candidates.set(name, { directory: name, entry, depth });
        }
        continue;
      }
      if (item.name === 'node_modules' || item.name === '.git' || item.name === '.file-versions'
        || isIgnoredProjectDirName(item.name)) continue;
      await walk(path.join(dir, item.name), name, depth + 1);
    }
  }
  await walk(base, '', 0);
}

async function discoverOutputDirectoryCandidates(root: string, sourceRoot?: string): Promise<OutputDirectoryCandidate[]> {
  const candidates = new Map<string, OutputDirectoryCandidate>();
  for (const base of new Set([sourceRoot, root].filter((item): item is string => Boolean(item)))) {
    await collectOutputDirectories(base, candidates);
  }
  return [...candidates.values()].sort((a, b) =>
    Number(isFallbackOutputDirectory(a.directory)) - Number(isFallbackOutputDirectory(b.directory))
    || Number(b.entry !== null) - Number(a.entry !== null)
    || a.depth - b.depth || a.directory.localeCompare(b.directory));
}

/** Whitelisted build output directories at any depth, most preferred first. */
export async function discoverArtifactOutputDirectories(root: string, sourceRoot?: string): Promise<string[]> {
  return (await discoverOutputDirectoryCandidates(root, sourceRoot)).map(item => item.directory);
}

/** Preferred task-relative output file for a new build; preview-dist is only the fallback. */
export async function preferredCompiledOutputFile(root: string, sourceRoot?: string): Promise<string> {
  const best = (await discoverOutputDirectoryCandidates(root, sourceRoot))[0];
  return best ? `${best.directory}/${best.entry ?? 'index.html'}` : FALLBACK_OUTPUT_FILE;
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
 * Replace every whitelisted build output directory in the task directory with
 * the matching directory from the task-private runtime runner. The runner is
 * the build authority, so stale task-side files must not survive a completed
 * build and unrelated non-output task files are still untouched.
 */
export async function syncCompiledArtifactOutputs(sourceRoot: string, root: string): Promise<string[]> {
  let canonicalSource: string, canonicalRoot: string;
  try {
    [canonicalSource, canonicalRoot] = [await realpath(sourceRoot), await realpath(root)];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (canonicalSource === canonicalRoot) return [];
  const copied: string[] = [];
  async function removeTaskOutputDirectories(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(entry.name)) {
        const destination = path.resolve(canonicalRoot, ...relative.split('/'));
        if (pathContains(canonicalRoot, destination)) await rm(destination, { recursive: true, force: true });
        continue;
      }
      if (entry.name === 'node_modules' || entry.name === '.git' || isIgnoredProjectDirName(entry.name)) continue;
      await removeTaskOutputDirectories(path.join(dir, entry.name), relative);
    }
  }
  await removeTaskOutputDirectories(canonicalRoot, '');
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      // Whitelisted output directories are copied whole; do not descend to
      // avoid duplicating a nested whitelisted directory.
      if (ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(entry.name)) {
        const destination = path.resolve(canonicalRoot, ...relative.split('/'));
        if (!pathContains(canonicalRoot, destination)) continue;
        await rm(destination, { recursive: true, force: true });
        await copyOutputTree(path.join(dir, entry.name), destination);
        copied.push(relative);
        continue;
      }
      if (entry.name === 'node_modules' || entry.name === '.git' || isIgnoredProjectDirName(entry.name)) continue;
      await walk(path.join(dir, entry.name), relative);
    }
  }
  await walk(canonicalSource, '');
  return copied;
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
  const hash = createHash('sha256');
  const files = new Set(['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', ...(recipe.configFiles ?? [])]);
  for (const name of [...files].sort()) {
    if (path.isAbsolute(name) || !pathContains(canonicalRoot, path.resolve(cwd, name))) throw new Error('Recipe config must stay inside the task directory');
    hash.update(name).update('\0');
    try {
      const target = await compiledArtifactPath(canonicalRoot, path.relative(canonicalRoot, path.resolve(cwd, name)));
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
async function sourceDigest(root: string, outputFile: string): Promise<string> {
  const hash = createHash('sha256');
  let count = 0, total = 0;
  async function walk(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.name.startsWith('.') && !item.name.startsWith('.env') || item.name.endsWith('.artifact.json')
        || name === outputFile || item.isSymbolicLink()
        || item.isDirectory() && (isIgnoredProjectDirName(item.name) || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)
          || item.name === 'coverage')) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) await walk(full, name);
      else if (item.isFile()) {
        const info = await lstat(full);
        total += info.size;
        if (++count > 10_000 || total > 256 * 1024 * 1024) throw new Error('Source inventory exceeds build receipt budget');
        hash.update(name); hash.update('\0'); hash.update(await readFile(full)); hash.update('\0');
      }
    }
  }
  await walk(root, ''); return hash.digest('hex');
}

/** Validate that an HTML artifact can be opened directly with file://. */
function assertStandaloneHtml(buffer: Buffer) {
  const document = load(buffer.toString('utf8'));
  const fileRelativeReference = (value: string) => {
    const raw = value.trim();
    if (!raw || /^(?:data:|#|\?)/i.test(raw)) return true;
    if (raw.startsWith('//') || raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) return false;
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { return false; }
    return !decoded.startsWith('//') && !decoded.startsWith('/') && !decoded.startsWith('\\')
      && !/^[a-z][a-z0-9+.-]*:/i.test(decoded);
  };
  if (document('script[type="module"]').length
    || document('script[src],link[rel="stylesheet"][href]').toArray()
      .some(node => !fileRelativeReference(document(node).attr('src') ?? document(node).attr('href') ?? ''))) {
    throw new Error('Standalone HTML must use classic scripts and file-relative assets, without ES modules');
  }
  const externalAsset = document('img[src],source[src],video[src],video[poster],audio[src],track[src],iframe[src],embed[src],object[data]')
    .toArray().some(node => ['src', 'poster', 'data'].some(attribute => {
      const value = document(node).attr(attribute); return value !== undefined && !fileRelativeReference(value);
    }));
  const externalCss = document('style').toArray().some(node => {
    const css = document(node).text().replace(/\/\*[\s\S]*?\*\//g, '');
    const urlResource = Array.from(css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)).some(match => !fileRelativeReference(match[2] ?? ''));
    const importResource = Array.from(css.matchAll(/@import\s+(?:url\(\s*(['"]?)(.*?)\1\s*\)|(['"])(.*?)\3)/gi))
      .some(match => !fileRelativeReference(match[2] ?? match[4] ?? ''));
    return urlResource || importResource;
  });
  if (externalAsset || externalCss) throw new Error('Standalone HTML must use file-relative asset paths');
}

export interface CompiledArtifactInventory {
  /** Task-relative representative output file, or null without a whitelisted output. */
  outputFile: string | null;
  /** Latest modification time across the artifact output. */
  outputMtime: number | null;
  /** Latest source-file modification time, or null when the scan was truncated. */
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

async function latestSourceMtime(sourceRoot: string, excludeSourceFile?: string): Promise<number | null> {
  let entries = 0, truncated = false, latest = 0;
  async function walk(dir: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > INVENTORY_MAX_ENTRIES) { truncated = true; return; }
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
        || item.name.endsWith('.artifact.json') || item.name === RECEIPT) continue;
      if (item.name !== excludeSourceFile) latest = Math.max(latest, (await lstat(full)).mtimeMs);
    }
  }
  try { await walk(sourceRoot); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return truncated ? null : latest;
}

/**
 * Inspect whitelisted output directories and source freshness. Output directories
 * are identified by name at any depth; source freshness comes from the source root.
 */
export async function inspectCompiledArtifactInventory(
  root: string, sourceRoot: string = root, options?: { excludeSourceFile?: string | undefined },
): Promise<CompiledArtifactInventory> {
  type Candidate = { file: string; mtime: number; depth: number; index: boolean; html: boolean };
  const outputs: Candidate[] = [];
  let entries = 0, truncated = false, maxSourceMtime = 0;
  async function collectOutput(dir: string, prefix: string, depth: number) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > INVENTORY_MAX_ENTRIES) { truncated = true; return; }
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
  async function walk(dir: string, prefix: string, depth: number) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > INVENTORY_MAX_ENTRIES) { truncated = true; return; }
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (item.name === '.file-versions') continue;
        if (ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)) await collectOutput(full, name, depth + 1);
        else if (!isIgnoredProjectDirName(item.name)) await walk(full, name, depth + 1);
        continue;
      }
      if (!item.isFile() || item.name.startsWith('.') && !item.name.startsWith('.env')
        || PLATFORM_COVER_FILE_NAMES.has(item.name)
        || item.name.endsWith('.artifact.json') || item.name === RECEIPT) continue;
      if (name !== options?.excludeSourceFile) maxSourceMtime = Math.max(maxSourceMtime, (await lstat(full)).mtimeMs);
    }
  }
  try { await walk(root, '', 0); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (sourceRoot !== root) maxSourceMtime = await latestSourceMtime(sourceRoot) ?? 0;
  const sourceMtime = truncated ? null : maxSourceMtime;
  if (!outputs.length) return { outputFile: null, outputMtime: null, sourceMtime };
  const outputMtime = Math.max(...outputs.map(item => item.mtime));
  outputs.sort((a, b) => Number(b.index) - Number(a.index) || Number(b.html) - Number(a.html)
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

async function runnerDirtyDigest(root: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [
      '--literal-pathspecs', 'status', '--porcelain=v1', '-z',
      '--untracked-files=all', '--no-renames',
    ], { cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    const hash = createHash('sha256');
    for (const record of stdout.split('\0')) {
      if (!record) continue;
      const relative = record.slice(3);
      if (!relative || !isEnvironmentSourcePath(relative)) continue;
      hash.update(record).update('\0');
      const file = path.resolve(root, ...relative.split('/'));
      const info = await lstat(file).catch(() => null);
      if (info?.isFile()) hash.update(await readFile(file));
    }
    return hash.digest('hex');
  } catch { return null; }
}

async function runnerEnvironment(sourceRoot: string): Promise<BuildEnvironment> {
  const root = await realpath(sourceRoot);
  const revision = await execFileAsync('git', ['--literal-pathspecs', 'rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: root, windowsHide: true, maxBuffer: 1024 * 1024,
  }).then(({ stdout }) => stdout.trim()).catch(() => null);
  return { kind: 'runner', revision, dirtyDigest: await runnerDirtyDigest(root) };
}

function sameBuildEnvironment(left?: BuildEnvironment, right?: BuildEnvironment) {
  if (!left || !right) return false;
  return left.kind === right.kind && left.revision === right.revision
    && (left.dirtyDigest ?? null) === (right.dirtyDigest ?? null);
}

async function outputTreeDigest(root: string): Promise<string | null> {
  const hash = createHash('sha256');
  let count = 0, total = 0;
  async function collect(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || item.name === '.git') continue;
        await collect(path.join(dir, item.name), name);
      } else if (item.isFile()) {
        if (++count > INVENTORY_MAX_ENTRIES || (total += (await lstat(path.join(dir, item.name))).size)
          > 256 * 1024 * 1024) throw new Error('Artifact inventory exceeds build receipt budget');
        hash.update(name).update('\0').update(await readFile(path.join(dir, item.name))).update('\0');
      }
    }
  }
  async function walk(dir: string, prefix: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(item.name)) await collect(path.join(dir, item.name), name);
        else await walk(path.join(dir, item.name), name);
      }
    }
  }
  await walk(root, '');
  return count ? hash.digest('hex') : null;
}

export interface CompiledArtifactStatusRead {
  build: CompiledArtifactBuild | null;
  /** A whitelisted output exists on disk right now, independent of the receipt. */
  artifactPresent: boolean;
}

/**
 * Resolve the conversation's compiled-artifact status from the receipt plus the
 * current filesystem. A whitelisted output directory means "compiled" and stays
 * shareable; source files newer than that output only mean that a recompilation
 * is available. Without a whitelisted output the receipt alone decides, and its
 * digests stay authoritative for delivery verification.
 */
export async function readCompiledArtifactStatus(
  root: string, conversationId: string, runtimeRoot?: string,
): Promise<CompiledArtifactStatusRead> {
  const receipt = await records(root);
  const build = receipt.builds[conversationId];
  const inventory = await inspectCompiledArtifactInventory(root, runtimeRoot ?? root, {
    excludeSourceFile: build?.outputFile,
  });
  if (build?.status === 'building') {
    if (Date.now() - build.startedAt <= 15 * 60_000) {
      return { build, artifactPresent: inventory.outputFile !== null };
    }
    const failed = await failCompiledArtifact(
      root, conversationId, build.id, 'Build completion was not registered within 15 minutes',
    );
    return { build: failed, artifactPresent: inventory.outputFile !== null };
  }
  if (build) {
    return {
      build: await readCompiledArtifact(root, conversationId, runtimeRoot, inventory),
      artifactPresent: inventory.outputFile !== null,
    };
  }
  if (inventory.outputFile === null || inventory.outputMtime === null) {
    return { build: null, artifactPresent: false };
  }
  const stale = inventory.sourceMtime === null || inventory.sourceMtime > inventory.outputMtime;
  return { artifactPresent: true, build: {
    id: `artifact:${inventory.outputFile}`,
    status: stale ? 'stale' : 'ready',
    sourceFile: 'index.html',
    outputFile: inventory.outputFile,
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

/** End an in-progress build because its conversation run stopped. */
export async function abandonCompiledArtifact(root: string, conversationId: string, error: string): Promise<CompiledArtifactBuild | null> {
  const build = (await records(root)).builds[conversationId];
  if (!build || build.status !== 'building') return build ?? null;
  return mutate(root, receipt => {
    const current = receipt.builds[conversationId];
    if (!current || current.status !== 'building') return current ?? build;
    Object.assign(current, { status: 'failed', error: error.slice(0, 4096), completedAt: Date.now() });
    return current;
  });
}

export async function beginCompiledArtifact(
  root: string,
  conversationId: string,
  input?: { file: string; sourceFile: string; buildId?: string },
  sourceRoot?: string,
) {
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
    input = { ...input, sourceFile: path.relative(await realpath(sourceRoot ?? root), source).split(path.sep).join('/'),
      file: path.relative(path.resolve(root), path.resolve(root, input.file)).split(path.sep).join('/') };
  }
  const captured = input ? await sourceDigest(sourceRoot ?? root, input.file.replaceAll('\\', '/')) : null;
  const runnerRoot = sourceRoot ? await realpath(sourceRoot) : undefined;
  const environment = runnerRoot ? await runnerEnvironment(runnerRoot) : undefined;
  return mutate(root, async receipt => {
    const prior = receipt.builds[conversationId];
    if (!input && prior?.status === 'building') return prior;
    if (input?.buildId && prior?.id !== input.buildId) throw new Error('Build attempt is no longer current');
    // An explicit --file always wins. Otherwise a registered non-fallback output
    // is kept, while an earlier fallback output is superseded by a whitelisted
    // directory that the project actually has.
    const discovered = !input && (!prior || usesFallbackOutputDirectory(prior.outputFile))
      ? await preferredCompiledOutputFile(root, sourceRoot) : undefined;
    const build: CompiledArtifactBuild = { id: input?.buildId ?? randomUUID(), status: 'building', sourceFile: input?.sourceFile ?? prior?.sourceFile ?? 'index.html',
      outputFile: input?.file ?? discovered ?? prior?.outputFile ?? FALLBACK_OUTPUT_FILE, sourceDigest: captured, outputDigest: null,
      ...(input ? { inputCaptured: true } : {}),
      ...(environment ? { environment } : {}),
      startedAt: Date.now(), completedAt: null, error: null };
    if (runnerRoot) (receipt.sourceRoots ??= Object.create(null))[build.id] = runnerRoot;
    receipt.builds[conversationId] = build; return build;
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
  const relative = path.relative(path.resolve(root), path.resolve(root, file)).split(path.sep).join('/');
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    build.outputFile = relative;
    return build;
  });
}

export async function completeCompiledArtifact(
  root: string,
  conversationId: string,
  buildId: string,
  file: string,
  sourceFile = 'index.html',
  recipe?: BuildRecipe,
  sourceRoot?: string,
) {
  const target = await compiledArtifactPath(root, file), info = await lstat(target);
  const sourceTarget = await compiledArtifactPath(sourceRoot ?? root, sourceFile);
  if (target === sourceTarget) throw new Error('Compiled output must not overwrite the source entry');
  if (sourceRoot && pathContains(await realpath(sourceRoot), target)) {
    throw new Error('Compiled output must be copied into the task directory');
  }
  if (!/\.html?$/i.test(file) || !info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('Expected an HTML file of at most 64 MiB');
  const buffer = await readFile(target);
  assertStandaloneHtml(buffer);
  const relative = path.relative(await realpath(root), target).split(path.sep).join('/');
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
  const input = await sourceDigest(sourceRoot ?? root, relative);
  const runnerRoot = sourceRoot ? await realpath(sourceRoot) : undefined;
  const currentEnvironment = runnerRoot ? await runnerEnvironment(runnerRoot) : undefined;
  const treeDigest = await outputTreeDigest(root);
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    if (!build.inputCaptured) throw new Error('Capture inputs with begin-build before compiling or verifying this artifact');
    if (build.inputCaptured && (build.sourceDigest !== input || build.outputFile !== relative || build.sourceFile !== sourceRelative)) {
      throw new Error('Build inputs changed; begin a new build after preparing source and configuration');
    }
    if (build.environment?.kind === 'runner' && runnerRoot && currentEnvironment
      && !sameBuildEnvironment(build.environment, currentEnvironment)) {
      throw new Error('Build environment changed; begin a new build');
    }
    Object.assign(build, { status: 'ready', sourceFile: sourceRelative, outputFile: relative,
      sourceDigest: input, outputDigest: digest(buffer), outputTreeDigest: treeDigest,
      completedAt: Date.now(), error: null });
    if (saved) (receipt.recipes ??= Object.create(null))[conversationId] = saved;
    if (runnerRoot) (receipt.sourceRoots ??= Object.create(null))[build.id] = runnerRoot;
    return build;
  });
}
export async function failCompiledArtifact(root: string, conversationId: string, buildId: string, error: string) {
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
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
  if (build.status === 'building' && Date.now() - build.startedAt > 15 * 60_000) {
    return { ...build, status: 'failed', error: 'Build completion was not registered within 15 minutes' };
  }
  if (build.status !== 'ready') return build;
  const registeredSourceRoot = saved?.sourceRoot ?? (await records(root)).sourceRoots?.[build.id];
  const sourceMtime = inventory?.sourceMtime
    ?? await latestSourceMtime(sourceRoot ?? registeredSourceRoot ?? root, build.outputFile);
  const compiledAt = build.completedAt ?? build.startedAt;
  if (sourceIsNewer(sourceMtime, compiledAt)) {
    return { ...build, status: 'stale', error: 'Source files changed since the last compilation' };
  }
  if (build.sourceDigest !== null) {
    try {
      const currentSourceDigest = await sourceDigest(sourceRoot ?? registeredSourceRoot ?? root, build.outputFile);
      if (currentSourceDigest !== build.sourceDigest) {
        return { ...build, status: 'stale', error: 'Source files changed since the last compilation' };
      }
    } catch { /* Timestamp comparison remains authoritative when source inventory cannot be hashed. */ }
  }
  try {
    await readFile(await compiledArtifactPath(root, build.outputFile));
  } catch {
    return { ...build, status: 'stale', error: 'Compiled artifact is missing; compile it before sharing or reviewing' };
  }
  return build;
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

/** Deliver a whitelisted output that has no conversation receipt. */
async function dynamicCompiledDelivery(root: string, requestedFile?: string, sourceRoot?: string) {
  const inventory = await inspectCompiledArtifactInventory(root, sourceRoot ?? root);
  // A whitelisted output stays deliverable after source edits; sharing does not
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
  try { assertStandaloneHtml(buffer); } catch { return null; }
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
          assertStandaloneHtml(buffer);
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
