import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { frontendCapabilities } from '../../src/services/frontend-capabilities.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'frontend-capabilities-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function file(name: string, content = '') {
  const full = path.join(root, name);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
}

it('offers offline compilation only while the selected branch has an explicit script and a source entry', async () => {
  const manifest = (scripts: Record<string, string>) => JSON.stringify({ scripts, dependencies: { express: '*' } });
  const branch = { directory: path.join(root, 'selected'), preparing: false };
  await file('selected/public/index.html', '<h1>Collection</h1>');
  await file('selected/package.json', manifest({ start: 'node server.js', build: 'node scripts/export.js' }));
  expect((await frontendCapabilities(root, branch)).build).toBe(false);

  await file('selected/package.json', manifest({ start: 'node server.js', 'build:offline': 'node scripts/export.js' }));
  expect((await frontendCapabilities(root, branch)).build).toBe(true);
  expect((await frontendCapabilities(root, { directory: path.join(root, 'other'), preparing: false })).build).toBe(false);

  await file('selected/package.json', manifest({ 'build:offline': '  ' }));
  expect((await frontendCapabilities(root, branch)).build).toBe(false);
});

it.each([
  ['Vue with Vite', 'vue vite', 'index.html', true, true],
  ['React with CRA', 'react-dom react-scripts', 'src/index.tsx', true, true],
  ['Angular CLI', '@angular/core @angular/cli', 'angular.json', true, true],
  ['Svelte', 'vite svelte', 'src/App.svelte', true, true],
  ['Preact', 'vite preact', 'src/main.tsx', true, true],
  ['Solid', 'vite solid-js', 'src/main.tsx', true, true],
  ['Astro', 'astro', 'src/pages/index.astro', true, true],
  ['Next server', 'next react-dom', 'app/page.tsx', true, false],
  ['Nuxt server', 'nuxt vue', 'app.vue', true, false],
  ['SvelteKit server', '@sveltejs/kit vite svelte', 'src/routes/+page.svelte', true, false],
  ['Node CLI using Vite in tests', 'vite', 'src/main.ts', false, false],
  ['React utility library', 'react-dom', 'src/index.ts', false, false],
  ['backend', 'express', 'src/main.ts', false, false],
] as const)('detects %s in a nested workspace', async (_name, packages, entry, preview, build) => {
  const dependencies = Object.fromEntries(packages.split(' ').map(name => [name, '*']));
  await file('source/apps/client/package.json', JSON.stringify({ dependencies, scripts: { dev: 'custom dev', build: 'custom build' } }));
  await file('source/apps/client/' + entry);
  expect(await frontendCapabilities(root, null)).toEqual({ preview, build, checkoutPending: false });
});

it('detects explicit static export and a changed framework configuration without launching the project', async () => {
  await file('source/package.json', JSON.stringify({ dependencies: { next: '*' } }));
  await file('source/next.config.mjs', 'export default { output: "export" }');
  expect((await frontendCapabilities(root, null)).build).toBe(true);
  await file('source/next.config.mjs', 'throw new Error("must never execute")');
  expect(await frontendCapabilities(root, null)).toMatchObject({ preview: true, build: true });
});

it('keeps confirmed frontend capabilities across later checks', async () => {
  await file('source/apps/client/package.json', JSON.stringify({
    dependencies: { vue: '*', vite: '*' },
    scripts: { dev: 'custom dev', build: 'custom build' },
  }));
  await file('source/apps/client/index.html');
  expect(await frontendCapabilities(root, null)).toEqual({ preview: true, build: true, checkoutPending: false });

  await rm(path.join(root, 'source'), { recursive: true });
  expect(await frontendCapabilities(root, null)).toEqual({ preview: true, build: true, checkoutPending: false });
});

it.each([
  ['Nuxt', { nuxt: '*' }, { build: 'nuxi generate' }, 'nuxt.config.ts', '', true],
  ['SvelteKit', { '@sveltejs/kit': '*' }, {}, 'svelte.config.js', 'import adapter from "@sveltejs/adapter-static"', true],
  ['Astro server', { astro: '*' }, { build: 'astro build' }, 'astro.config.mjs', 'export default { output: "server" }', false],
  ['workspace Vite script', {}, { dev: 'vite' }, 'index.html', '', true],
] as const)('uses the export mode or workspace CLI of %s', async (_name, dependencies, scripts, entry, content, build) => {
  await file('package.json', JSON.stringify({ dependencies, scripts }));
  await file(entry, content);
  expect(await frontendCapabilities(root, null)).toMatchObject({ preview: true, build });
});

it('offers preview only for native module HTML with a local external script', async () => {
  await file('index.html', '<script type="module" src="https://example.invalid/app.js"></script>');
  expect((await frontendCapabilities(root, null)).preview).toBe(false);
  await file('package.json', '{}');
  await file('index.html', '<script src="./app.js" type="module"></script>');
  await file('app.js');
  expect(await frontendCapabilities(root, null)).toMatchObject({ preview: true, build: false });
});

it('offers compilation for a vendored Vue project even when preview was detected first', async () => {
  await file('preview.config.json', '{}');
  await file('prototype/package.json', JSON.stringify({ scripts: { start: 'node server.mjs' } }));
  await file('prototype/index.html', [
    '<script type="importmap">{"imports":{"vue":"./vendor/vue.esm.browser.js"}}</script>',
    '<script type="module" src="./src/app.js"></script>',
  ].join(''));
  await file('prototype/src/app.js', 'import { createApp } from "vue";');
  expect(await frontendCapabilities(root, null)).toMatchObject({ preview: true, build: false });
  await file('prototype/vendor/vue.esm.browser.js', 'export function createApp() {}');
  expect(await frontendCapabilities(root, null)).toMatchObject({ preview: true, build: true });
});

it('treats standalone HTML and generated output as preview-only evidence', async () => {
  await file('task/index.html', '<h1>Design</h1>');
  await file('task/guide.md');
  for (const dir of ['dist', 'node_modules', '.git', 'preview-dist']) await file('task/' + dir + '/preview.config.json');
  await file('task/dist/index.html', '<script type="module" src="./app.js"></script>');
  const task = path.join(root, 'task');
  expect(await frontendCapabilities(task, null)).toMatchObject({ preview: true, build: false });
  await file('reference/source/package.json', JSON.stringify({ dependencies: { 'react-dom': '*' }, scripts: { build: 'company-export' } }));
  await file('reference/source/src/main.tsx');
  expect(await frontendCapabilities(task, { directory: path.join(root, 'reference'), preparing: true }))
    .toEqual({ preview: true, build: true, checkoutPending: true });
  await file('task/preview.config.json', '{}');
  expect(await frontendCapabilities(task, null)).toMatchObject({ preview: true, build: true });
});

it('reports an artifact-only branch as previewable but not buildable', async () => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'frontend-capabilities-artifact-'));
  try {
    await file('preview-dist/index.html', '<html><body>Compiled output</body></html>');
    await writeFile(path.join(runtime, 'output', 'index.html'), '<html><body>Compiled output</body></html>')
      .catch(async () => {
        await mkdir(path.join(runtime, 'output'), { recursive: true });
        await writeFile(path.join(runtime, 'output', 'index.html'), '<html><body>Compiled output</body></html>');
      });
    expect(await frontendCapabilities(root, {
      directory: path.join(runtime, 'missing-reference'),
      preparing: false,
    }, runtime)).toEqual({ preview: true, build: false, checkoutPending: false });
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
});

it('discovers build capability from the selected branch runtime', async () => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'frontend-capabilities-runtime-'));
  try {
    await mkdir(path.join(runtime, 'src'), { recursive: true });
    await writeFile(path.join(runtime, 'package.json'), JSON.stringify({
      dependencies: { react: '*', 'react-dom': '*', vite: '*' },
      scripts: { dev: 'vite', build: 'vite build' },
    }));
    await writeFile(path.join(runtime, 'src', 'main.tsx'), 'export default () => null;');
    expect(await frontendCapabilities(root, {
      directory: path.join(runtime, 'missing-reference'),
      preparing: false,
    }, runtime)).toEqual({ preview: true, build: true, checkoutPending: false });
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
});
