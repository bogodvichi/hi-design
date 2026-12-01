import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { instrumentPagePilotVue } from '../src/routes/project/page-pilot-vue.js';
import { preparePagePilotVueWithVite } from '../src/routes/project/page-pilot-vite.js';

it('maps PascalCase HUI controls to their original Vue tags and text offsets', () => {
  const source = '<template><main><HButton type="primary">Add</HButton><HInput placeholder="Search" /></main></template>';
  const result = instrumentPagePilotVue('source/src/Station.vue', source)!;
  const [main, button, input] = result.component.nodes;
  expect(result.component.nodes.map(node => node.tag)).toEqual(['main', 'h-button', 'h-input']);
  expect(button?.parentId).toBe(main?.id);
  expect(input?.parentId).toBe(main?.id);
  const text = button!.texts[0]!;
  expect(source.slice(text.range.startOffset, text.range.endOffset)).toBe('Add');
  expect(result.instrumented).toContain(`<HButton data-od-page-pilot="${button!.id}" type="primary">`);
  expect(result.instrumented).toContain(`<HInput data-od-page-pilot="${input!.id}" placeholder="Search" />`);
});

it('launches the Vue build worker when the daemon runs from TypeScript source', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'od-page-pilot-worker-'));
  try {
    const app = path.join(root, 'source');
    const vite = path.join(app, 'node_modules', 'vite');
    await mkdir(vite, { recursive: true });
    await Promise.all([
      writeFile(path.join(app, 'index.html'), '<div id="app"></div>'),
      writeFile(path.join(app, 'App.vue'), '<template><main>Editable preview</main></template>'),
      writeFile(path.join(app, 'vite.config.export.ts'), 'export default {};'),
      writeFile(path.join(vite, 'package.json'), JSON.stringify({ type: 'module', main: './index.js' })),
      writeFile(path.join(vite, 'index.js'), `
        import { readFile } from 'node:fs/promises';
        import { resolve } from 'node:path';
        export async function build({ plugins }) {
          const component = resolve('App.vue');
          const source = await readFile(component, 'utf8');
          const result = plugins[0].transform(source, component);
          return { output: [{ type: 'asset', fileName: 'index.html', source: result.code }] };
        }
      `),
    ]);
    const preview = await preparePagePilotVueWithVite(root, 'source/index.html', new AbortController().signal);
    expect(preview?.html).toContain('data-od-page-pilot');
    expect(preview?.components[0]).toMatchObject({ filePath: 'source/App.vue', nodes: [{ tag: 'main' }] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
