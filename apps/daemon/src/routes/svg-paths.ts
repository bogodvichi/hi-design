import { Worker } from 'node:worker_threads';
import { SVG_MASK_API, SVG_PATH_API, type SvgPathRequest, type SvgPathResponse } from '@open-design/contracts';
import { svgMask } from '../services/svg-masks.js';
import type { Express } from 'express';

let running = 0;

export async function runSvgPaths(input: SvgPathRequest, signal?: AbortSignal): Promise<SvgPathResponse> {
  if (!input || !Array.isArray(input.shapes) || !input.shapes.length) return { error: 'invalid' };
  const count = input.shapes.length;
  switch (input.operation) {
    case 'convert': break;
    case 'unite': case 'subtract': case 'intersect': case 'exclude': case 'compound':
      if (count < 2) return { error: 'invalid' };
      break;
    case 'divide':
      if (count !== 2) return { error: 'invalid' };
      break;
    case 'outline': case 'offset': case 'simplify': case 'split':
      if (count !== 1) return { error: 'invalid' };
      break;
    default: return { error: 'invalid' };
  }
  if (running >= 4 || input.shapes.length > 64 || JSON.stringify(input.shapes).length > 256_000) return { error: 'complex' };
  if (signal?.aborted) return { error: 'failed' };
  // Standalone desktop bundles put daemon code in an entry or a split chunk.
  const moduleUrl = new URL(import.meta.url);
  const workerPath = moduleUrl.pathname.endsWith('.mjs')
    ? (new URL('.', moduleUrl).pathname.endsWith('/chunks/') ? '../svg-path-worker.cjs' : './svg-path-worker.cjs')
    : moduleUrl.pathname.endsWith('.ts') ? '../services/svg-path-worker.ts' : '../services/svg-path-worker.js';
  const url = new URL(workerPath, moduleUrl);
  const { operation, shapes, distance, tolerance, stroke } = input;
  if (stroke && JSON.stringify(stroke).length > 8192) return { error: 'complex' };
  const worker = new Worker(url, { workerData: { operation, shapes, distance, tolerance, stroke },
    execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } });
  running++;
  let finish!: (value: SvgPathResponse) => void;
  const job = new Promise<SvgPathResponse>(resolve => { finish = resolve; });
  const stop = () => finish({ error: 'failed' });
  const timer = setTimeout(() => finish({ error: 'complex' }), 5000);
  signal?.addEventListener('abort', stop);
  worker.once('message', finish).once('error', stop).once('exit', stop);
  try {
    return await job;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    await worker.terminate();
    running--;
  }
}

export function registerSvgPathRoutes(app: Express) {
  app.post(SVG_MASK_API, (req, res) => {
    try {
      const result = svgMask(req.body);
      res.status('error' in result ? 422 : 200).json(result);
    } catch {
      res.status(422).json({ error: 'invalid' });
    }
  });
  app.post(SVG_PATH_API, async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const result = await runSvgPaths(req.body, controller.signal);
    if (!res.destroyed) res.status('error' in result ? 422 : 200).json(result);
  });
}
