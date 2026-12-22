import path from 'node:path';
import type { DeveloperToolsStatus } from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';
import {
  fileSystemSourceTree,
  overlaySourceTree,
  sourceTreeEntryPath,
  type SourceTree,
  type SourceTreeEntry,
} from './source-tree.js';

type Capabilities = NonNullable<DeveloperToolsStatus['capabilities']>;
type Actions = Pick<Capabilities, 'preview' | 'build' | 'service'>;
const generated = new Set(['dist', 'build', 'out', 'output', 'coverage', 'preview-dist', 'vendor', 'target', 'storybook-static']);
const compiledOutputDirs = new Set(['.output', 'build', 'dist', 'output', 'preview-dist']);
const preferred = new Set(['source', 'apps', 'web', 'frontend', 'client', 'packages']);
const configFile = /^(?:vite|webpack|next|nuxt|svelte|astro)\.config\.[cm]?[jt]s$/;
const browserFrameworks = ['vue', 'react-dom', 'preact', 'svelte', 'solid-js', '@angular/core'];

type ConfirmedCapabilities = Pick<Capabilities, 'preview' | 'build' | 'service'>;

/**
 * Local-service evidence. A branch that can start its own HTTP service can be
 * compiled even without a build pipeline, so this detection is deliberately
 * strict: only an explicit start script or a server framework dependency
 * counts, never a preview config or a bundler dependency on its own.
 */
const serviceScriptName = /^(?:dev|start|serve|preview)(?::|$)/i;
const packageRunner = /^(?:npm|pnpm|yarn)$/;
const packageRunnerDirect = /^(?:npx|pnpx|yarnpkg)$/;
const serviceRuntimes = new Set(['node', 'nodemon', 'ts-node', 'tsx', 'deno', 'bun', 'pm2', 'ruby', 'rails', 'php', 'dotnet', 'java']);
const serviceBinaries = new Set([
  'serve', 'http-server', 'live-server', 'browser-sync', 'webpack-dev-server',
  'vite', 'next', 'nuxt', 'nuxi', 'astro', 'ng', 'react-scripts', 'vue-cli-service', 'parcel',
  'flask', 'uvicorn', 'gunicorn',
]);
const pythonRuntimes = new Set(['python', 'python3', 'py']);
const pythonModules = new Set(['http.server', 'flask', 'uvicorn', 'gunicorn']);
const serviceFrameworkDeps = [
  'express', 'koa', 'fastify', '@hapi/hapi', 'hapi', '@nestjs/core', 'polka', 'connect', 'restify',
  'hono', 'elysia', 'sails', '@adonisjs/core', '@feathersjs/feathers', 'micro',
  'serve', 'http-server', 'live-server', 'browser-sync',
];

/** Basename without quotes or a Windows executable extension, lowercased. */
function executableName(token: string): string {
  const base = token.replace(/^["']|["']$/g, '').split(/[\\/]/).pop() ?? '';
  return base.replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
}

function commandSegments(command: string): string[][] {
  return command.split(/\r?\n|&&|\|\||[;|]/).map(segment => segment.trim().split(/\s+/).filter(Boolean));
}

/** `npm run dev` / `pnpm dev` / `yarn serve` resolve to a script of the same manifest. */
function scriptReference(tokens: string[]): string | null {
  const first = tokens[0];
  if (!first || !packageRunner.test(executableName(first))) return null;
  const second = tokens[1];
  if (!second || second.startsWith('-') || /^(?:exec|dlx)$/i.test(second)) return null;
  const name = /^run$/i.test(second) ? tokens[2] : second;
  return name && !name.startsWith('-') ? name.replace(/^["']|["']$/g, '') : null;
}

/** Drop `npx` / `pnpm exec` prefixes so the real executable is inspected. */
function commandExecutables(tokens: string[]): string[] {
  const names: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const name = executableName(tokens[index]!);
    names.push(name);
    if (!packageRunnerDirect.test(name) && !packageRunner.test(name)) continue;
    const next = tokens[index + 1];
    if (next && (/^(?:exec|dlx)$/i.test(next) || !next.startsWith('-'))) index += 1;
  }
  return names;
}

function segmentStartsLocalService(tokens: string[]): boolean {
  const names = commandExecutables(tokens);
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    if (serviceRuntimes.has(name) || serviceBinaries.has(name)) return true;
    if (!pythonRuntimes.has(name)) continue;
    const rest = names.slice(index + 1);
    if (tokens[index + 1] === '-m' && pythonModules.has((names[index + 2] ?? '').toLowerCase())) return true;
    if (rest.includes('manage.py') && rest.includes('runserver')) return true;
  }
  return false;
}

function commandStartsLocalService(command: string, scripts: Map<string, string>, depth = 0): boolean {
  for (const tokens of commandSegments(command)) {
    if (!tokens.length) continue;
    if (segmentStartsLocalService(tokens)) return true;
    const reference = depth < 1 ? scriptReference(tokens) : null;
    const nested = reference ? scripts.get(reference) : undefined;
    if (nested && commandStartsLocalService(nested, scripts, depth + 1)) return true;
  }
  return false;
}

function hasLocalServiceEvidence(deps: Record<string, unknown>, scripts: Map<string, string>): boolean {
  if (serviceFrameworkDeps.some(name => deps[name])) return true;
  for (const [name, command] of scripts) {
    if (serviceScriptName.test(name) && commandStartsLocalService(command, scripts)) return true;
  }
  return false;
}

/** Positive capability discovery is sticky for the daemon process: repeated status reads must not rescan confirmed projects. */
const confirmedCapabilities = new Map<string, ConfirmedCapabilities>();

function comparableName(name: string, caseInsensitive: boolean): string {
  return caseInsensitive ? name.toLowerCase() : name;
}

function findEntry(
  entries: readonly SourceTreeEntry[],
  name: string,
  kind: SourceTreeEntry['kind'],
  caseInsensitive: boolean,
): SourceTreeEntry | undefined {
  const expected = comparableName(name, caseInsensitive);
  return entries.find(entry => entry.kind === kind
    && comparableName(entry.name, caseInsensitive) === expected);
}

function hasEntry(
  entries: readonly SourceTreeEntry[],
  name: string,
  kind: SourceTreeEntry['kind'],
  caseInsensitive: boolean,
): boolean {
  return findEntry(entries, name, kind, caseInsensitive) !== undefined;
}

function joinSourcePath(directory: string, name: string): string {
  return sourceTreeEntryPath(directory, name);
}

/** Read a prefix only. Manifests/configs belong to the project and are never imported or executed. */
async function readPrefix(tree: SourceTree, relativePath: string, bytes = 64 * 1024): Promise<string> {
  const buffer = await tree.read(relativePath, { maxBytes: bytes, truncate: true }).catch(() => null);
  return buffer?.toString('utf8').replace(/^\uFEFF/, '') ?? '';
}

function localModulePath(directory: string, value: string): string | null {
  const name = value.split(/[?#]/, 1)[0]!;
  if (!/\.[cm]?[jt]sx?$/i.test(name)) return null;
  const candidate = name.startsWith('/')
    ? `.${name}`
    : directory ? `${directory}/${name}` : name;
  const normalized = path.posix.normalize(candidate);
  if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized === '.' ? '' : normalized;
}

async function isLocalModule(tree: SourceTree, directory: string, value: unknown): Promise<boolean> {
  if (typeof value !== 'string' || /^(?:[a-z][\w+.-]*:|\/\/)|\\/i.test(value)) return false;
  const relativePath = localModulePath(directory, value);
  if (relativePath === null) return false;
  return (await tree.stat(relativePath).catch(() => null))?.kind === 'file';
}

async function browserModuleActions(
  tree: SourceTree,
  directory: string,
  files: readonly SourceTreeEntry[],
  caseInsensitive: boolean,
): Promise<Actions> {
  const index = findEntry(files, 'index.html', 'file', caseInsensitive);
  const html = index ? await readPrefix(tree, joinSourcePath(directory, index.name)) : '';
  if (!html) return { preview: false, build: false, service: false };
  // A checked-out artifact branch can be entirely static. It may be previewed
  // as a website, but an HTML file by itself does not prove a build pipeline.
  if (!/<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)) return { preview: true, build: false, service: false };
  const $ = load(html);
  const entries = $('script[type="module" i][src]').toArray().slice(0, 8);
  const localEntries = await Promise.all(entries.map(script => isLocalModule(tree, directory, $(script).attr('src'))));
  if (!localEntries.some(Boolean)) return { preview: false, build: false, service: false };
  // A checked-in browser runtime can support single-file compilation even
  // when package.json only runs a static server and has no npm dependencies.
  const importMap = $('script[type="importmap" i]').first().text();
  if (!importMap) return { preview: true, build: false, service: false };
  try {
    const imports = JSON.parse(importMap)?.imports;
    for (const name of browserFrameworks) {
      if (await isLocalModule(tree, directory, imports?.[name])) return { preview: true, build: true, service: false };
    }
  } catch { /* A malformed import map cannot identify the framework. */ }
  return { preview: true, build: false, service: false };
}

async function packageActions(
  tree: SourceTree,
  directory: string,
  files: readonly SourceTreeEntry[],
  dirs: readonly SourceTreeEntry[],
  caseInsensitive: boolean,
): Promise<Actions> {
  const packageFile = findEntry(files, 'package.json', 'file', caseInsensitive);
  let manifest;
  try {
    manifest = JSON.parse(packageFile
      ? await readPrefix(tree, joinSourcePath(directory, packageFile.name), 256 * 1024)
      : '');
  } catch {
    return { preview: false, build: false, service: false };
  }
  const deps = { ...manifest?.devDependencies, ...manifest?.dependencies };
  const scripts = Object.entries(manifest?.scripts ?? {}).filter((item): item is [string, string] => typeof item[1] === 'string');
  // Service evidence is independent of a browser entry: an express app that
  // renders templates has no index.html, yet it can start a local service.
  const service = hasLocalServiceEvidence(deps, new Map(scripts));
  const dev = scripts.some(([name]) => /^(dev|start|serve|preview)(:|$)/.test(name));
  const build = scripts.some(([name]) => /^(build|export|generate)(:|$)/.test(name));
  const offline = scripts.some(([name]) => /^(export(:html|:static)?|generate|build:(html|offline|static|singlefile))$/.test(name));
  // Workspace packages often inherit their CLI dependency from the repository root.
  const commands = scripts.map(([, command]) => command).join('\n');
  const usesCli = (pkg: string, executable: RegExp) => Boolean(deps[pkg] || executable.test(commands));
  const configs = files.map(entry => entry.name)
    .filter(name => configFile.test(comparableName(name, caseInsensitive)));
  const hasConfig = (name: string) => configs.some(file => comparableName(file, caseInsensitive)
    .startsWith(`${name}.`));
  const srcDirectory = findEntry(dirs, 'src', 'directory', caseInsensitive);
  const src = srcDirectory ? await tree.list(joinSourcePath(directory, srcDirectory.name)) : [];
  const srcFiles = src.filter(entry => entry.kind === 'file');
  const hasLayout = (name: string) => hasEntry(dirs, name, 'directory', caseInsensitive)
    || hasEntry(src, name, 'directory', caseInsensitive);
  const metaFramework = [
    { config: 'next', used: usesCli('next', /\bnext\s+(dev|build|start|export)\b/), layout: hasLayout('app') || hasLayout('pages'), staticMode: /\boutput\s*:\s*['"]export['"]/ },
    { config: 'nuxt', used: usesCli('nuxt', /\b(?:nuxt|nuxi)\s+(dev|build|generate)\b/), layout: hasLayout('app') || hasLayout('pages') || hasEntry(files, 'app.vue', 'file', caseInsensitive), staticMode: /\bssr\s*:\s*false/ },
    { config: 'svelte', used: deps['@sveltejs/kit'] || (hasConfig('svelte') && hasLayout('routes')), layout: hasLayout('routes'), staticMode: /['"]@sveltejs\/adapter-static['"]/ },
    { config: 'astro', used: usesCli('astro', /\bastro\s+(dev|build|preview)\b/), layout: hasLayout('pages'), staticMode: /\boutput\s*:\s*['"](?:server|hybrid)['"]/ },
  ].find(framework => framework.used && (framework.layout || hasConfig(framework.config)));
  if (metaFramework) {
    const file = configs.find(name => comparableName(name, caseInsensitive)
      .startsWith(`${metaFramework.config}.`));
    const content = file ? await readPrefix(tree, joinSourcePath(directory, file)) : '';
    const matches = metaFramework.staticMode.test(content);
    const generate = /\b(?:nuxi generate|nuxt generate|next export)\b/.test(commands);
    return { preview: true, build: offline || generate || (metaFramework.config === 'astro' ? !matches : matches), service };
  }
  if (hasEntry(files, 'angular.json', 'file', caseInsensitive)
    && (deps['@angular/core'] || usesCli('@angular/cli', /\bng\s+(serve|build)\b/))) {
    return { preview: true, build: true, service };
  }
  const framework = browserFrameworks.some(name => deps[name]);
  const builtIn = usesCli('vite', /(?:^|\s)vite(?:\s|$)/m) || hasConfig('vite') || usesCli('react-scripts', /\breact-scripts\s/)
    || usesCli('@vue/cli-service', /\bvue-cli-service\s/) || usesCli('parcel', /\bparcel\s/);
  const toolchain = builtIn || usesCli('webpack', /\bwebpack(?:-dev-server)?(?:\s|$)/m) || hasConfig('webpack');
  const publicDirectory = findEntry(dirs, 'public', 'directory', caseInsensitive);
  const publicEntries = publicDirectory
    ? await tree.list(joinSourcePath(directory, publicDirectory.name))
    : [];
  const browserEntry = hasEntry(files, 'index.html', 'file', caseInsensitive)
    || hasEntry(srcFiles, 'index.html', 'file', caseInsensitive)
    || (framework && srcFiles.some(entry => /^(?:main\.[jt]sx?|index\.[jt]sx|App\.(?:vue|svelte|[jt]sx))$/.test(entry.name)))
    || hasEntry(publicEntries, 'index.html', 'file', caseInsensitive);
  if (!browserEntry || !(framework || toolchain)) return { preview: false, build: false, service };
  // A framework identifies browser source. Tools with a built-in dev/build command also work without scripts.
  return { preview: dev || builtIn, build: build || builtIn, service };
}

/** Compiled output directories are preview evidence only, not build evidence. */
async function artifactPreviewActions(tree: SourceTree): Promise<Actions> {
  const entries = await tree.list('');
  for (const entry of entries) {
    if (entry.kind !== 'directory' || !compiledOutputDirs.has(entry.name.toLowerCase())) continue;
    if ((await tree.stat(joinSourcePath(entry.name, 'index.html')).catch(() => null))?.kind === 'file') {
      return { preview: true, build: false, service: false };
    }
  }
  return { preview: false, build: false, service: false };
}

async function inspectTree(tree: SourceTree, actions: Actions, options: {
  /** Only Git-backed scans may collect local-service evidence. */
  allowService?: boolean;
  caseInsensitive?: boolean;
  until?: (actions: Actions) => boolean;
} = {}) {
  const caseInsensitive = options.caseInsensitive === true;
  const settled = () => (options.until ?? ((current: Actions) => current.preview && current.build))(actions);
  const queue = [{ directory: '', depth: 0 }];
  for (let visited = 0; queue.length && visited < 64 && !settled(); visited++) {
    const current = queue.shift()!;
    const entries = await tree.list(current.directory);
    const files = entries.filter(entry => entry.kind === 'file');
    const dirs = entries.filter(entry => entry.kind === 'directory' && !entry.name.startsWith('.')
      && !isIgnoredProjectDirName(entry.name) && !generated.has(entry.name.toLowerCase()));
    if (current.depth === 0 && hasEntry(files, 'preview.config.json', 'file', caseInsensitive)) {
      actions.preview = true;
    }
    if (hasEntry(files, 'package.json', 'file', caseInsensitive)) {
      const found = await packageActions(tree, current.directory, files, dirs, caseInsensitive);
      actions.preview ||= found.preview;
      actions.build ||= found.build;
      if (options.allowService) actions.service ||= found.service;
    }
    if (!settled() && hasEntry(files, 'index.html', 'file', caseInsensitive)) {
      const found = await browserModuleActions(tree, current.directory, files, caseInsensitive);
      actions.preview ||= found.preview;
      actions.build ||= found.build;
    }
    if (current.depth < 3) {
      dirs.sort((left, right) => (
        Number(preferred.has(right.name.toLowerCase())) - Number(preferred.has(left.name.toLowerCase()))
        || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
      ));
      const children = dirs.slice(0, 64).map(child => ({
        directory: joinSourcePath(current.directory, child.name),
        depth: current.depth + 1,
      }));
      if (preferred.has(path.posix.basename(current.directory).toLowerCase())) queue.unshift(...children);
      else queue.push(...children);
    }
  }
}

async function scanTree(
  tree: SourceTree,
  actions: Actions,
  options: { allowService: boolean; caseInsensitive: boolean },
): Promise<void> {
  await inspectTree(tree, actions, options);
  actions.preview ||= (await artifactPreviewActions(tree)).preview;
}

function capabilityResult(
  cacheKey: string,
  options: { gitLinked: boolean; checkoutPending: boolean },
): { result: Capabilities; confirmed: ConfirmedCapabilities | undefined } {
  const confirmed = confirmedCapabilities.get(cacheKey);
  return {
    confirmed,
    result: {
      preview: confirmed?.preview ?? false,
      build: confirmed?.build ?? false,
      // Without a linked Git repository there is no branch runner to start, so
      // service compilation is never offered for an imported folder.
      service: options.gitLinked ? confirmed?.service ?? false : false,
      checkoutPending: options.checkoutPending,
    },
  };
}

function confirmCapabilities(cacheKey: string, result: Capabilities): void {
  if (!result.preview && !result.build && !result.service) return;
  confirmedCapabilities.set(cacheKey, {
    preview: result.preview,
    build: result.build,
    service: result.service,
  });
}

export interface FrontendCapabilityTrees {
  /** Task-owned files. They override every repository path they own. */
  taskTree: SourceTree;
  /** Optional committed repository view, normally backed by git objects. */
  repositoryTree?: SourceTree | null;
  /** Stable task/repository identity used by the in-memory confirmation cache. */
  sourceKey: string;
  /** Object revision used by `repositoryTree`; a change must rescan once. */
  revision?: string | null;
  gitLinked: boolean;
  checkoutPending?: boolean;
  caseInsensitive?: boolean;
}

/**
 * Detect capabilities from task-owned files overlaid on a repository tree.
 * This entry point has no runner path, so status reads cannot materialize or
 * inspect a task runner as a side effect.
 */
export async function frontendCapabilitiesFromTrees(input: FrontendCapabilityTrees): Promise<Capabilities> {
  const caseInsensitive = input.caseInsensitive ?? process.platform === 'win32';
  const tree = input.repositoryTree
    ? overlaySourceTree(input.taskTree, input.repositoryTree, { caseInsensitive })
    : input.taskTree;
  const cacheKey = [input.sourceKey, input.revision ?? ''].join('\0');
  const { result, confirmed } = capabilityResult(cacheKey, {
    gitLinked: input.gitLinked,
    checkoutPending: input.checkoutPending ?? false,
  });
  // A service-only result also has no more capability discovery to do; the
  // service compiler keeps its own fresh local-service gate before capture.
  if (!confirmed?.service && !(confirmed?.preview && confirmed?.build)) {
    await scanTree(tree, result, { allowService: input.gitLinked, caseInsensitive });
  }
  confirmCapabilities(cacheKey, result);
  return result;
}

/**
 * Filesystem compatibility entry point for explicit runner actions. Status
 * discovery must use `frontendCapabilitiesFromTrees` instead so it can stay
 * checkout-free.
 */
export async function frontendCapabilities(
  root: string,
  git: { directory: string; preparing: boolean } | null,
  runtimeRoot?: string,
): Promise<Capabilities> {
  const canonicalRoot = path.resolve(root);
  const canonicalRuntime = runtimeRoot ? path.resolve(runtimeRoot) : undefined;
  const canonicalGit = git ? path.resolve(git.directory) : undefined;
  // Keep the compatibility cache scoped to the scanned roots only. Linking or
  // unlinking Git changes what may be scanned, but it must not make a task
  // forget capabilities already confirmed for those same roots.
  const cacheKey = [canonicalRoot, canonicalRuntime].filter(Boolean).join('\0');
  const { result, confirmed } = capabilityResult(cacheKey, {
    gitLinked: git !== null,
    checkoutPending: git?.preparing ?? false,
  });
  const caseInsensitive = process.platform === 'win32';
  // A service-only result also has no more capability discovery to do; the
  // service compiler keeps its own fresh local-service gate before capture.
  if (!confirmed?.service && !(confirmed?.preview && confirmed?.build)) {
    await scanTree(fileSystemSourceTree(canonicalRoot), result, {
      allowService: false,
      caseInsensitive,
    });
    // Service evidence only counts for a linked Git branch. An imported folder
    // has no branch runner to start, whatever directory happens to be scanned.
    const allowService = git !== null;
    if (canonicalRuntime) {
      await scanTree(fileSystemSourceTree(canonicalRuntime), result, { allowService, caseInsensitive });
    } else if (canonicalGit && !(result.preview && result.build)) {
      await scanTree(fileSystemSourceTree(canonicalGit), result, { allowService, caseInsensitive });
    }
  }
  confirmCapabilities(cacheKey, result);
  return result;
}

/**
 * Fresh, uncached check that a Git runtime checkout can start a local service.
 * Capability status is sticky for UI convenience; this re-reads the tree so a
 * branch that lost its service entry can never authorize an offline capture.
 */
export async function localServiceCapability(root: string): Promise<boolean> {
  const actions = { preview: false, build: false, service: false };
  await inspectTree(fileSystemSourceTree(root), actions, {
    allowService: true,
    caseInsensitive: process.platform === 'win32',
    until: current => current.service,
  });
  return actions.service;
}
