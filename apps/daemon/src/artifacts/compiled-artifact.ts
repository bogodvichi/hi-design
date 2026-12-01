import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathContains } from '@open-design/platform';
import type { BuildRecipe, CompiledArtifactBuild } from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';

// Project-owned build receipt, alongside generated artifact metadata. Hidden from design-file lists.
const RECEIPT = '.od-compiled-artifacts.json';
type SavedRecipe = { buildId: string; recipe: BuildRecipe; sourceFile: string; outputFile: string; configDigest: string };
type Receipt = { version: 1; builds: Record<string, CompiledArtifactBuild>; recipes?: Record<string, SavedRecipe> };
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

function validRecipe(recipe: BuildRecipe) {
  const text = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= 4096 && !value.includes('\0');
  return recipe && text(recipe.cwd) && text(recipe.buildCommand) && text(recipe.verifyCommand)
    && (recipe.configFiles === undefined || Array.isArray(recipe.configFiles) && recipe.configFiles.length <= 32 && recipe.configFiles.every(text));
}

async function recipeConfigDigest(root: string, recipe: BuildRecipe) {
  const canonicalRoot = await realpath(root);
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

export async function previousBuildRecipe(root: string, conversationId: string) {
  const saved = (await records(root)).recipes?.[conversationId];
  if (!saved || !validRecipe(saved.recipe)) return undefined;
  let changed = true;
  try { changed = saved.configDigest !== await recipeConfigDigest(root, saved.recipe); }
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
        || item.isDirectory() && (isIgnoredProjectDirName(item.name) || ['dist', 'preview-dist', 'build', 'coverage'].includes(item.name))) continue;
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
export async function beginCompiledArtifact(root: string, conversationId: string, input?: { file: string; sourceFile: string; buildId?: string }) {
  if (input) {
    const source = await compiledArtifactPath(root, input.sourceFile);
    if (!(await lstat(source)).isFile()) throw new Error('Source entry must be a regular file');
    if (!/\.html?$/i.test(input.file)) throw new Error('Compiled output must be HTML');
    if (!input.file || path.isAbsolute(input.file) || !pathContains(path.resolve(root), path.resolve(root, input.file))) {
      throw new Error('Output must be a task-relative path');
    }
    input = { ...input, sourceFile: path.relative(await realpath(root), source).split(path.sep).join('/'),
      file: path.relative(path.resolve(root), path.resolve(root, input.file)).split(path.sep).join('/') };
  }
  const captured = input ? await sourceDigest(root, input.file.replaceAll('\\', '/')) : null;
  return mutate(root, receipt => {
    const prior = receipt.builds[conversationId];
    if (input?.buildId && (prior?.id !== input.buildId || prior.status !== 'building')) throw new Error('Build attempt is no longer current');
    const build: CompiledArtifactBuild = { id: input?.buildId ?? randomUUID(), status: 'building', sourceFile: input?.sourceFile ?? prior?.sourceFile ?? 'index.html',
      outputFile: input?.file ?? prior?.outputFile ?? 'preview-dist/index.html', sourceDigest: captured, outputDigest: null,
      ...(input ? { inputCaptured: true } : {}),
      startedAt: Date.now(), completedAt: null, error: null };
    receipt.builds[conversationId] = build; return build;
  });
}
export async function completeCompiledArtifact(root: string, conversationId: string, buildId: string, file: string, sourceFile = 'index.html', recipe?: BuildRecipe) {
  const target = await compiledArtifactPath(root, file), info = await lstat(target);
  const sourceTarget = await compiledArtifactPath(root, sourceFile);
  if (target === sourceTarget) throw new Error('Compiled output must not overwrite the source entry');
  if (!/\.html?$/i.test(file) || !info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('Expected an HTML file of at most 64 MiB');
  const buffer = await readFile(target), document = load(buffer.toString('utf8'));
  if (document('script[src],script[type="module"],link[rel="stylesheet"][href]').length) {
    throw new Error('Standalone HTML must inline scripts and styles, without ES modules');
  }
  const inlineResource = (value: string) => !value.trim() || /^(?:data:|#)/i.test(value.trim());
  const externalAsset = document('img[src],source[src],video[src],video[poster],audio[src],track[src],iframe[src],embed[src],object[data]')
    .toArray().some(node => ['src', 'poster', 'data'].some(attribute => {
      const value = document(node).attr(attribute); return value !== undefined && !inlineResource(value);
    }));
  const externalCss = document('style').toArray().some(node => {
    const css = document(node).text().replace(/\/\*[\s\S]*?\*\//g, '');
    return /@import\b/i.test(css) || Array.from(css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)).some(match => !inlineResource(match[2] ?? ''));
  });
  if (externalAsset || externalCss) throw new Error('Standalone HTML must inline required media and CSS resources');
  const relative = path.relative(await realpath(root), target).split(path.sep).join('/');
  const sourceRelative = path.relative(await realpath(root), sourceTarget).split(path.sep).join('/');
  let saved: SavedRecipe | undefined;
  if (recipe !== undefined) {
    if (!validRecipe(recipe)) throw new Error('Expected build recipe {cwd,buildCommand,verifyCommand,configFiles?}');
    const { cwd, buildCommand, verifyCommand, configFiles } = recipe;
    saved = { buildId, recipe: { cwd, buildCommand, verifyCommand, ...(configFiles ? { configFiles } : {}) },
      sourceFile: sourceRelative, outputFile: relative, configDigest: await recipeConfigDigest(root, recipe) };
  }
  const input = await sourceDigest(root, relative);
  return mutate(root, receipt => {
    const build = receipt.builds[conversationId];
    if (!build || build.id !== buildId || build.status !== 'building') throw new Error('Build attempt is no longer current');
    if (!build.inputCaptured) throw new Error('Capture inputs with begin-build before compiling or verifying this artifact');
    if (build.inputCaptured && (build.sourceDigest !== input || build.outputFile !== relative || build.sourceFile !== sourceRelative)) {
      throw new Error('Build inputs changed; begin a new build after preparing source and configuration');
    }
    Object.assign(build, { status: 'ready', sourceFile: sourceRelative, outputFile: relative,
      sourceDigest: input, outputDigest: digest(buffer), completedAt: Date.now(), error: null });
    if (saved) (receipt.recipes ??= Object.create(null))[conversationId] = saved;
    else if (receipt.recipes) delete receipt.recipes[conversationId];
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
export async function verifyCompiledArtifact(root: string, build: CompiledArtifactBuild, saved?: SavedRecipe | null): Promise<CompiledArtifactBuild> {
  if (build.status === 'building' && Date.now() - build.startedAt > 15 * 60_000) {
    return { ...build, status: 'failed', error: 'Build completion was not registered within 15 minutes' };
  }
  if (build.status !== 'ready') return build;
  try {
    const file = await compiledArtifactPath(root, build.outputFile);
    if (digest(await readFile(file)) === build.outputDigest && await sourceDigest(root, build.outputFile) === build.sourceDigest) {
      const config = saved === undefined
        ? Object.values((await records(root)).recipes ?? {}).find(record => record.buildId === build.id)
        : saved;
      if (!config || config.buildId !== build.id || await recipeConfigDigest(root, config.recipe) === config.configDigest) return build;
    }
  } catch { /* Missing/changed files invalidate the registered version. */ }
  return { ...build, status: 'stale', error: 'Source or compiled HTML changed; compile the artifact again' };
}
export async function readCompiledArtifact(root: string, conversationId: string): Promise<CompiledArtifactBuild | null> {
  const receipt = await records(root);
  const build = receipt.builds[conversationId];
  if (!build) return null;
  const checked = await verifyCompiledArtifact(root, build, receipt.recipes?.[conversationId] ?? null);
  if (checked.status === build.status) return checked;
  return mutate(root, receipt => {
    if (receipt.builds[conversationId]?.id !== build.id) throw new Error('Build changed during verification');
    receipt.builds[conversationId] = checked; return checked;
  });
}

/** The source mapping stays useful for editing after a save makes a delivery stale. */
export async function findPagePilotBuild(root: string, target: { file: string } | { conversationId: string }) {
  const { builds } = await records(root);
  const hasSource = (build: CompiledArtifactBuild | undefined): build is CompiledArtifactBuild =>
    !!build && !!(build.outputDigest || build.inputCaptured) && build.sourceFile !== build.outputFile;
  if ('conversationId' in target) {
    const build = builds[target.conversationId];
    return hasSource(build) ? build : undefined;
  }
  const { file } = target;
  return Object.values(builds)
    .filter(build => hasSource(build) && (build.outputFile === file || build.sourceFile === file))
    .sort((a, b) => Number(b.outputFile === file) - Number(a.outputFile === file)
      || Number(Boolean(b.outputDigest)) - Number(Boolean(a.outputDigest)) || b.startedAt - a.startedAt)[0];
}

export async function findCompiledArtifactSource(root: string, file: string): Promise<string | undefined> {
  return (await findPagePilotBuild(root, { file }))?.sourceFile;
}

/** Resolves the verified standalone delivery or checks that source files can be delivered directly. */
export async function resolveCompiledDelivery(
  root: string,
  requestedFile?: string,
  options?: { allowSourceWhenOutputMissing?: boolean },
) {
  let sourceEntry = requestedFile ?? 'index.html';
  const builds = Object.entries((await records(root)).builds)
    .filter(([, build]) => !requestedFile || build.sourceFile === requestedFile || build.outputFile === requestedFile)
    .sort(([, a], [, b]) => b.startedAt - a.startedAt);
  if (builds[0]) {
    const build = await readCompiledArtifact(root, builds[0][0]);
    if (build?.status === 'ready') {
      const buffer = await readFile(await compiledArtifactPath(root, build.outputFile));
      if (digest(buffer) !== build.outputDigest) throw new CompiledArtifactUnavailableError('Compiled artifact changed during delivery');
      return { file: build.outputFile, buffer, build };
    }
    const canUseSource = options?.allowSourceWhenOutputMissing && build?.status === 'stale' && requestedFile !== build.outputFile
      && await compiledArtifactPath(root, build.outputFile).then(() => false, error => error.code === 'ENOENT');
    if (!canUseSource || !build) {
      throw new CompiledArtifactUnavailableError(`Compiled artifact is ${build?.status ?? 'missing'}; compile it before sharing or reviewing`);
    }
    sourceEntry = build.sourceFile;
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
