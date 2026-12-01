import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathContains } from '@open-design/platform';
import type { PagePilotVuePreview } from '@open-design/contracts';
import { runApplicationBuildStep } from '../../artifacts/application-build.js';
import { compiledArtifactPath, findCompiledArtifactSource } from '../../artifacts/compiled-artifact.js';

export async function prepareCompiledPagePilotVue(taskDir: string, requestedFile: string, signal: AbortSignal): Promise<PagePilotVuePreview | null> {
  const taskRoot = await realpath(taskDir);
  const entryFile = await findCompiledArtifactSource(taskRoot, requestedFile);
  if (!entryFile || !/\.html?$/i.test(entryFile)) return null;
  const entry = await compiledArtifactPath(taskRoot, entryFile);
  const app = path.dirname(entry);
  let configFile: string | undefined;
  for (const ext of ['ts', 'js', 'mts', 'mjs']) {
    const candidate = path.join(app, 'vite.config.export.' + ext);
    const config = await realpath(candidate).catch(() => null);
    if (config && pathContains(app, config) && (await lstat(config)).isFile()) {
      configFile = config;
      break;
    }
  }
  if (!configFile) return null;

  const cache = path.join(taskRoot, '.od-preview');
  await mkdir(cache, { recursive: true });
  if (await realpath(cache) !== cache || !(await lstat(cache)).isDirectory()) throw new Error('Invalid page editor build directory');
  const workDir = await mkdtemp(path.join(cache, 'page-pilot-'));
  try {
    const destination = path.join(workDir, 'preview.json');
    const worker = fileURLToPath(new URL('./page-pilot-vite-worker.js', import.meta.url));
    await runApplicationBuildStep(process.execPath, [worker, taskRoot, entryFile, configFile, destination], app,
      AbortSignal.any([signal, AbortSignal.timeout(120_000)]));
    return JSON.parse(await readFile(destination, 'utf8')) as PagePilotVuePreview;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
