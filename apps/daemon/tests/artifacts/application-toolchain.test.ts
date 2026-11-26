import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureApplicationPackageManager } from '../../src/artifacts/application-toolchain.js';

const roots: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it.each(['npm', 'pnpm'] as const)('rejects modified %s distributions before extraction or execution', async kind => {
  const root = await mkdtemp(path.join(tmpdir(), 'od-toolchain-')); roots.push(root);
  const cache = path.join(root, '.od-preview', 'toolchains');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('modified distribution')));
  await expect(ensureApplicationPackageManager(kind, cache, new AbortController().signal)).rejects.toMatchObject({ code: 'PREVIEW_BUILD_UNSAFE' });
  expect(await readdir(cache)).toEqual([]);
});

it('does no download or filesystem preparation for a cancelled request', async () => {
  const controller = new AbortController(); controller.abort();
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(ensureApplicationPackageManager('npm', 'unused-cache', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
});
