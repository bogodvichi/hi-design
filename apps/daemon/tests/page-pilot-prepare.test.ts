import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { beginCompiledArtifact, failCompiledArtifact } from '../src/artifacts/compiled-artifact.js';
import { preparePagePilotDocument } from '../src/routes/project/page-pilot-prepare.js';
import { preparePagePilotVueWithVite } from '../src/routes/project/page-pilot-vite.js';

vi.mock('../src/routes/project/page-pilot-vite.js', () => ({
  preparePagePilotVueWithVite: vi.fn(async (_root: string, file: string) => ({
    html: '<main data-od-page-pilot="fixture">Charging locations</main>',
    entrySource: '<div id="application"></div><script type="module" src="./main.ts"></script>',
    entryFile: file,
    instrumentedHtml: true,
    components: [{ filePath: 'app/Locations.vue', source: '<main>Charging locations</main>', nodes: [{ id: 'fixture' }], globalStyles: [] }],
    stylesheets: [],
  })),
}));

async function withTask(files: Record<string, string>, run: (context: {
  root: string; read: (file: string) => Promise<string | null>; listFiles: () => Promise<string[]>; signal: AbortSignal;
}) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'od-page-pilot-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      const full = path.join(root, file);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, text);
    }
    await run({ root, signal: new AbortController().signal, listFiles: async () => Object.keys(files),
      read: async file => readFile(path.join(root, file), 'utf8').catch(() => null) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it('resolves the same Vue source from the preview and exported file after its build registration times out', async () => {
  const entry = 'app/index.html', output = 'delivery/demo.html';
  await withTask({
    [entry]: '<div id="application"></div><script type="module" src="./main.ts"></script>',
    [output]: '<div id="custom-mount"></div><script>run()</script>',
  }, async context => {
    const build = await beginCompiledArtifact(context.root, 'conversation', { file: output, sourceFile: entry });
    await failCompiledArtifact(context.root, 'conversation', build.id, 'Build completion was not registered');
    const file = await preparePagePilotDocument({ ...context, target: { kind: 'file', file: output } });
    const preview = await preparePagePilotDocument({ ...context, target: {
      kind: 'preview', conversationId: 'conversation', url: 'http://127.0.0.1:5144/charging-spaces',
    } });
    expect(file).toMatchObject({ kind: 'ready', document: { fileName: entry, requiresBuild: true, writableFiles: [entry, 'app/Locations.vue'],
      vue: { components: [{ nodes: [{ id: 'fixture' }] }] } } });
    expect(preview).toEqual({ kind: 'ready', document: { ...(file.kind === 'ready' && file.document), initialHash: '#/charging-spaces' } });
    expect(vi.mocked(preparePagePilotVueWithVite).mock.calls.every(([, source]) => source === entry)).toBe(true);
  });
});

it('prepares standalone HTML from both entrances', async () => {
  const source = '<main><button>Open</button></main>';
  await withTask({ 'index.html': source }, async context => {
    const file = await preparePagePilotDocument({ ...context, target: { kind: 'file', file: 'index.html' } });
    expect(file).toEqual({ kind: 'ready', document: {
      fileName: 'index.html', assetFile: 'index.html', source, writableFiles: ['index.html'], requiresBuild: false,
    } });
    expect(await preparePagePilotDocument({ ...context, target: {
      kind: 'preview', conversationId: 'conversation', url: 'http://localhost:5144/',
    } })).toEqual(file);
  });
});

it('opens a registered export backed by browser Vue and JavaScript templates', async () => {
  const entry = 'prototype/index.html', output = 'preview-dist/index.html';
  const main = 'prototype/src/app.js', component = 'prototype/src/Workbench.js';
  const template = 'export default { template: `<main><h1>Workbench</h1></main>` };';
  vi.mocked(preparePagePilotVueWithVite).mockResolvedValueOnce(null);
  await withTask({
    [entry]: '<div id="app"></div><script type="importmap">{"imports":{"vue":"./vendor/vue.js"}}</script>'
      + '<script type="module" src="./src/app.js"></script>',
    [main]: 'import Vue from "vue"; import Workbench from "./Workbench.js"; new Vue(Workbench).$mount("#app");',
    [component]: template,
    'prototype/vendor/vue.js': 'export default function BrowserVue() {}',
    [output]: '<div id="app"></div><script>mount()</script>',
  }, async context => {
    await beginCompiledArtifact(context.root, 'conversation', { file: output, sourceFile: entry });
    const result = await preparePagePilotDocument({ ...context, target: { kind: 'file', file: output } });
    expect(result).toMatchObject({ kind: 'ready', document: {
      fileName: entry, requiresBuild: true, writableFiles: [entry, component],
      vue: { components: [{ filePath: component, source: template }] },
    } });
    if (result.kind !== 'ready') return;
    const preview = result.document.vue!;
    expect(preview.components[0]!.nodes.find(node => node.tag === 'main')?.conditional).toBe(true);
    const heading = preview.components[0]!.nodes.find(node => node.tag === 'h1')!;
    expect(template.slice(heading.texts[0]!.range.startOffset, heading.texts[0]!.range.endOffset)).toBe('Workbench');
    expect(preview.html).toContain('BrowserVue');
    expect(preview.html).toContain(heading.id);
  });
});

it('returns an explicit unmapped result for a generated shell without editable source', async () => {
  vi.mocked(preparePagePilotVueWithVite).mockClear();
  await withTask({ 'generated.html': '<div id="different-root"></div><script>run("<button>Ghost</button>")</script>' }, async context => {
    expect(await preparePagePilotDocument({ ...context, target: { kind: 'file', file: 'generated.html' } })).toEqual({ kind: 'unmapped' });
    expect(preparePagePilotVueWithVite).not.toHaveBeenCalled();
  });
});
