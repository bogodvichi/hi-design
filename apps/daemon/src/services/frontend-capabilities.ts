import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathContains } from '@open-design/platform';
import type { DeveloperToolsStatus } from '@open-design/contracts';
import { load } from 'cheerio';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';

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

async function directoryEntries(directory: string) {
  return readdir(directory, { withFileTypes: true }).catch(() => []);
}

/** Read a prefix only. Manifests/configs belong to the project and are never imported or executed. */
async function readPrefix(root: string, file: string, bytes = 64 * 1024) {
  const canonical = await realpath(file).catch(() => null);
  if (!canonical || !pathContains(root, canonical)) return '';
  const handle = await open(canonical, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '');
  } catch {
    return '';
  } finally {
    await handle.close();
  }
}

async function isLocalModule(root: string, directory: string, value: unknown): Promise<boolean> {
  if (typeof value !== 'string' || /^(?:[a-z][\w+.-]*:|\/\/)|\\/i.test(value)) return false;
  const name = value.split(/[?#]/, 1)[0]!;
  if (!/\.[cm]?[jt]sx?$/i.test(name)) return false;
  const target = name.startsWith('/') ? path.resolve(root, `.${name}`) : path.resolve(directory, name);
  const canonical = await realpath(target).catch(() => null);
  return Boolean(canonical && pathContains(root, canonical) && (await stat(canonical).catch(() => null))?.isFile());
}

async function browserModuleActions(root: string, directory: string): Promise<Actions> {
  const html = await readPrefix(root, path.join(directory, 'index.html'));
  if (!html) return { preview: false, build: false, service: false };
  // A checked-out artifact branch can be entirely static. It may be previewed
  // as a website, but an HTML file by itself does not prove a build pipeline.
  if (!/<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)) return { preview: true, build: false, service: false };
  const $ = load(html);
  const entries = $('script[type="module" i][src]').toArray().slice(0, 8);
  const localEntries = await Promise.all(entries.map(script => isLocalModule(root, directory, $(script).attr('src'))));
  if (!localEntries.some(Boolean)) return { preview: false, build: false, service: false };
  // A checked-in browser runtime can support single-file compilation even
  // when package.json only runs a static server and has no npm dependencies.
  const importMap = $('script[type="importmap" i]').first().text();
  if (!importMap) return { preview: true, build: false, service: false };
  try {
    const imports = JSON.parse(importMap)?.imports;
    for (const name of browserFrameworks) {
      if (await isLocalModule(root, directory, imports?.[name])) return { preview: true, build: true, service: false };
    }
  } catch { /* A malformed import map cannot identify the framework. */ }
  return { preview: true, build: false, service: false };
}

async function packageActions(root: string, directory: string, files: Set<string>, dirs: Set<string>): Promise<Actions> {
  let manifest;
  try { manifest = JSON.parse(await readPrefix(root, path.join(directory, 'package.json'), 256 * 1024)); }
  catch { return { preview: false, build: false, service: false }; }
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
  const configs = [...files].filter(file => configFile.test(file));
  const hasConfig = (name: string) => configs.some(file => file.startsWith(name + '.'));
  const src = dirs.has('src') ? await directoryEntries(path.join(directory, 'src')) : [];
  const srcFiles = src.filter(entry => entry.isFile()).map(entry => entry.name);
  const hasLayout = (name: string) => dirs.has(name) || src.some(entry => entry.isDirectory() && entry.name === name);
  const metaFramework = [
    { config: 'next', used: usesCli('next', /\bnext\s+(dev|build|start|export)\b/), layout: hasLayout('app') || hasLayout('pages'), staticMode: /\boutput\s*:\s*['"]export['"]/ },
    { config: 'nuxt', used: usesCli('nuxt', /\b(?:nuxt|nuxi)\s+(dev|build|generate)\b/), layout: hasLayout('app') || hasLayout('pages') || files.has('app.vue'), staticMode: /\bssr\s*:\s*false/ },
    { config: 'svelte', used: deps['@sveltejs/kit'] || (hasConfig('svelte') && hasLayout('routes')), layout: hasLayout('routes'), staticMode: /['"]@sveltejs\/adapter-static['"]/ },
    { config: 'astro', used: usesCli('astro', /\bastro\s+(dev|build|preview)\b/), layout: hasLayout('pages'), staticMode: /\boutput\s*:\s*['"](?:server|hybrid)['"]/ },
  ].find(framework => framework.used && (framework.layout || hasConfig(framework.config)));
  if (metaFramework) {
    const file = configs.find(name => name.startsWith(metaFramework.config + '.'));
    const content = file ? await readPrefix(root, path.join(directory, file)) : '';
    const matches = metaFramework.staticMode.test(content);
    const generate = /\b(?:nuxi generate|nuxt generate|next export)\b/.test(commands);
    return { preview: true, build: offline || generate || (metaFramework.config === 'astro' ? !matches : matches), service };
  }
  if (files.has('angular.json') && (deps['@angular/core'] || usesCli('@angular/cli', /\bng\s+(serve|build)\b/))) return { preview: true, build: true, service };
  const framework = browserFrameworks.some(name => deps[name]);
  const builtIn = usesCli('vite', /(?:^|\s)vite(?:\s|$)/m) || hasConfig('vite') || usesCli('react-scripts', /\breact-scripts\s/)
    || usesCli('@vue/cli-service', /\bvue-cli-service\s/) || usesCli('parcel', /\bparcel\s/);
  const toolchain = builtIn || usesCli('webpack', /\bwebpack(?:-dev-server)?(?:\s|$)/m) || hasConfig('webpack');
  const browserEntry = files.has('index.html') || srcFiles.includes('index.html')
    || (framework && srcFiles.some(name => /^(?:main\.[jt]sx?|index\.[jt]sx|App\.(?:vue|svelte|[jt]sx))$/.test(name)))
    || (dirs.has('public') && (await directoryEntries(path.join(directory, 'public'))).some(entry => entry.isFile() && entry.name === 'index.html'));
  if (!browserEntry || !(framework || toolchain)) return { preview: false, build: false, service };
  // A framework identifies browser source. Tools with a built-in dev/build command also work without scripts.
  return { preview: dev || builtIn, build: build || builtIn, service };
}

/** Compiled output directories are preview evidence only, not build evidence. */
async function artifactPreviewActions(root: string): Promise<Actions> {
  const entries = await directoryEntries(root);
  for (const entry of entries) {
    if (!entry.isDirectory() || !compiledOutputDirs.has(entry.name.toLowerCase())) continue;
    if ((await stat(path.join(root, entry.name, 'index.html')).catch(() => null))?.isFile()) {
      return { preview: true, build: false, service: false };
    }
  }
  return { preview: false, build: false, service: false };
}

async function inspectTree(directory: string, actions: Actions, options: {
  /** Only Git-backed scans may collect local-service evidence. */
  allowService?: boolean;
  until?: (actions: Actions) => boolean;
} = {}) {
  const root = await realpath(directory).catch(() => null);
  if (!root) return;
  const settled = () => (options.until ?? ((current: Actions) => current.preview && current.build))(actions);
  const queue = [{ directory: root, depth: 0 }];
  for (let visited = 0; queue.length && visited < 64 && !settled(); visited++) {
    const current = queue.shift()!;
    const entries = await directoryEntries(current.directory);
    const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
    const dirs = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')
      && !isIgnoredProjectDirName(entry.name) && !generated.has(entry.name.toLowerCase())).map(entry => entry.name);
    if (current.depth === 0 && files.has('preview.config.json')) actions.preview = true;
    if (files.has('package.json')) {
      const found = await packageActions(root, current.directory, files, new Set(dirs));
      actions.preview ||= found.preview;
      actions.build ||= found.build;
      if (options.allowService) actions.service ||= found.service;
    }
    if (!settled() && files.has('index.html')) {
      const found = await browserModuleActions(root, current.directory);
      actions.preview ||= found.preview;
      actions.build ||= found.build;
    }
    if (current.depth < 3) {
      dirs.sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a)) || a.localeCompare(b));
      const children = dirs.slice(0, 64).map(child => ({ directory: path.join(current.directory, child), depth: current.depth + 1 }));
      if (preferred.has(path.basename(current.directory))) queue.unshift(...children);
      else queue.push(...children);
    }
  }
}

export async function frontendCapabilities(
  root: string,
  git: { directory: string; preparing: boolean } | null,
  runtimeRoot?: string,
): Promise<Capabilities> {
  const canonicalRoot = path.resolve(root);
  const canonicalRuntime = runtimeRoot ? path.resolve(runtimeRoot) : undefined;
  const cacheKey = [canonicalRoot, canonicalRuntime].filter(Boolean).join('\0');
  const confirmed = confirmedCapabilities.get(cacheKey);
  const result = {
    preview: confirmed?.preview ?? false,
    build: confirmed?.build ?? false,
    // Without a linked Git repository there is no branch checkout to start, so
    // service compilation is never offered for an imported folder.
    service: git ? confirmed?.service ?? false : false,
    checkoutPending: git?.preparing ?? false,
  };
  // A service-only result also has no more capability discovery to do; the
  // service compiler keeps its own fresh local-service gate before capture.
  if (!confirmed?.service && !(confirmed?.preview && confirmed?.build)) {
    await inspectTree(canonicalRoot, result);
    result.preview ||= (await artifactPreviewActions(canonicalRoot)).preview;
    // Service evidence only counts for a linked Git branch. An imported folder
    // has no branch checkout to start, whatever directory happens to be scanned.
    const allowService = git !== null;
    const runtime = canonicalRuntime && (await stat(canonicalRuntime).catch(() => null))?.isDirectory()
      ? canonicalRuntime
      : null;
    if (runtime) {
      await inspectTree(runtime, result, { allowService });
      result.preview ||= (await artifactPreviewActions(runtime)).preview;
    } else if (git && !(result.preview && result.build)) {
      await inspectTree(git.directory, result, { allowService });
      result.preview ||= (await artifactPreviewActions(git.directory)).preview;
    }
  }
  if (result.preview || result.build || result.service) {
    confirmedCapabilities.set(cacheKey, { preview: result.preview, build: result.build, service: result.service });
  }
  return result;
}

/**
 * Fresh, uncached check that a Git runtime checkout can start a local service.
 * Capability status is sticky for UI convenience; this re-reads the tree so a
 * branch that lost its service entry can never authorize an offline capture.
 */
export async function localServiceCapability(root: string): Promise<boolean> {
  const actions = { preview: false, build: false, service: false };
  await inspectTree(root, actions, { allowService: true, until: current => current.service });
  return actions.service;
}
