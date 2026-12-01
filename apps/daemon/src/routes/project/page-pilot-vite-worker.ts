import { lstatSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pathContains } from '@open-design/platform';
import type { PagePilotVuePreview } from '@open-design/contracts';
import { instrumentPagePilotVue } from './page-pilot-vue.js';

const [taskRoot, entryFile, configFile, destination] = process.argv.slice(2);
if (!taskRoot || !entryFile || !configFile || !destination) throw new Error('Missing page editor build inputs');
const app = path.dirname(configFile);
const require = createRequire(configFile);
const vite = await import(pathToFileURL(require.resolve('vite')).href) as {
  build(config: object): Promise<Output | Output[]>;
};
type Output = { output: { type: string; fileName: string; source?: string | Uint8Array }[] };
const components = new Map<string, PagePilotVuePreview['components'][number]>();
let sourceBytes = 0;

const result = await vite.build({
  root: app,
  configFile,
  logLevel: 'silent',
  plugins: [{
    name: 'od-page-pilot',
    enforce: 'pre',
    transform(source: string, id: string) {
      if (!path.isAbsolute(id) || !/\.vue$/i.test(id) || !pathContains(app, id)) return;
      const relative = path.relative(taskRoot, id).split(path.sep).join('/');
      if (relative.split('/').some(part => part.startsWith('.') || part === 'node_modules')) return;
      if (!pathContains(app, realpathSync(id)) || !lstatSync(id).isFile()) return;
      const item = instrumentPagePilotVue(relative, source);
      if (!item?.component.nodes.length) return;
      sourceBytes += Buffer.byteLength(source);
      if (components.size >= 400 || sourceBytes > 12_000_000) throw new Error('Page editor source exceeds its file budget');
      components.set(relative, item.component);
      return { code: item.instrumented, map: null };
    },
  }],
  build: {
    write: false,
    emptyOutDir: false,
    watch: null,
    rollupOptions: { input: path.join(taskRoot, entryFile) },
  },
});

const output = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output);
const html = output.find(item => item.type === 'asset' && item.fileName === path.basename(entryFile))?.source;
if (!components.size || typeof html !== 'string' || !html.includes('data-od-page-pilot')
  || output.some(item => item.type === 'chunk' || /\.css$/i.test(item.fileName))) {
  throw new Error('The export config must produce an instrumented standalone HTML page');
}
const entrySource = await readFile(path.join(taskRoot, entryFile), 'utf8');
const preview: PagePilotVuePreview = { html, entryFile, entrySource, instrumentedHtml: true, components: [...components.values()], stylesheets: [] };
const payload = JSON.stringify(preview);
if (Buffer.byteLength(payload) > 24_000_000) throw new Error('Page editor preview exceeds its output budget');
await writeFile(destination, payload, { flag: 'wx' });
