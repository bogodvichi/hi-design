import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import type { Knex } from 'knex';
import type { Application, Context } from 'egg';
import { previewCommentSourceRevision } from '../../../../packages/contracts/src/api/comments.ts';
import { overviewFontImports, splitOverviewFonts } from '../../../../app/utils/workspace-overview-share.ts';
import { followOverviewEntry, registerWorkspaceOverviewRoutes, resolveWorkspaceOverviewReview, validateOverviewTree } from '../../../../app/utils/workspace-overview.ts';

const require = createRequire(import.meta.url);
const blobs = require('../../../../app/utils/blob-store.js');
const CommunityController = require('../../../../app/controller/api/community.js');
const ShareLinkController = require('../../../../app/controller/api/share_link.js');
const Koa = require('koa');
const sharp = require('sharp');

const file = (path: string, digest: string) => ({ path, digest, size: 1 });
const folder = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId, kind: 'folder' });
test('a ready sandbox can focus before image load, only once and only for the current page', async () => {
  const template = await readFile(new URL('../../../../app/data/preview_template.html', import.meta.url), 'utf8');
  const setup = template.slice(template.indexOf('function previewReady()'), template.indexOf('if (!sharedPreview) iframeContainer.appendChild'));
  const listener = template.slice(template.indexOf('if (pendingPreviewReady &&'), template.indexOf('if (event.source !== sharedFrame.contentWindow'));
  const iframe = { srcdoc: '', contentWindow: {}, setAttribute() {}, addEventListener: (_: string, callback: () => void) => { loaded = callback; } };
  let loaded!: () => void;
  const calls: string[] = [];
  const context = {
    iframe, sharedPreview: iframe, currentIframe: iframe, loadId: 2, previewLoadId: 2,
    observedDocument: '', commentStateObserver: null, servedRevision: 'signed', sourceRevision: 'test', deferredFonts: new Set(['https://fonts.bunny.net/css']),
    sharedPreviewLoaded: false, hideLoading: () => calls.push('visible'), postSharedCommentState: () => calls.push('state'),
    continueSharedFocus: () => calls.push('focus'),
  };
  runInNewContext(setup, context);
  const receive = runInNewContext('(event, message) => {' + listener + '}', context);
  const events = new Map<string, () => void>();
  const listen = (name: string, handler: () => void) => events.set(name, handler);
  const sandbox = {
    parent: { parent: { postMessage(message: object) {
      const current = { origin: 'null', source: iframe.contentWindow };
      receive({ ...current, source: {} }, message);
      receive(current, { ...message, id: 1 });
      assert.deepEqual(calls, []);
      receive(current, message);
    } } },
    document: { addEventListener: listen }, window: { addEventListener: listen },
  };
  for (const match of iframe.srcdoc.matchAll(/<script>(.*?)<\/script>/gs)) runInNewContext(match[1]!, sandbox);
  events.get('DOMContentLoaded')!();
  assert.deepEqual(calls, ['visible', 'state', 'focus']);
  loaded();
  assert.equal(calls.length, 3);
  const toShared = runInNewContext('(' + template.slice(template.indexOf('function sharedComment('), template.indexOf('function canReviewHere(')) + ')',
    Object.assign(context, { normalizePath: String, commentTargetType: String, commentDisplayName: String,
      commentAvatarUrl: String, taskPinNumbers: new Map() }));
  const position = { artifactAnchor: { sourceRevision: 'signed' } };
  assert.equal(toShared({ position }).position.artifactAnchor.sourceRevision, 'test');
  assert.equal(position.artifactAnchor.sourceRevision, 'signed');
  position.artifactAnchor.sourceRevision = 'older';
  assert.equal(toShared({ position }).position.artifactAnchor.sourceRevision, 'older');
});

test('defers standalone font faces and unconditional font imports without deferring icon layout', async () => {
  const face = '@font-face { font-family: DemoIcons; src: url("https://example.org/icons.woff2"); }';
  const content = new Map([['icons.css', face], ['mixed.css', face + '.icon::before { content: "x" }']]);
  const html = [...content.keys()].map(path => `<link rel="stylesheet" href="${path}?asset_key=test">`).join('')
    + '<link rel="stylesheet" href="https://fonts.bunny.net/css?family=Demo">'
    + '<link rel="stylesheet" href="https://unknown.example/icons.css">';
  const fonts = await overviewFontImports(html, 'index.html', async path => content.get(path));
  assert.deepEqual(fonts, { 'icons.css?asset_key=test': [], 'https://fonts.bunny.net/css?family=Demo': [] });
  const normal = '@import "https://unknown.example/icons.css"; .icon { width: 12px }';
  const split = splitOverviewFonts('@import "https://fonts.googleapis.com/css2?family=Icon"; @import url(https://fonts.bunny.net/css?family=Text); ' + normal);
  assert.equal(split.fonts.length, 2);
  assert.equal(split.css.trim(), normal);
});
test('validates tree structure and refuses cycles, missing parents, and duplicate sibling names', () => {
  assert.deepEqual(validateOverviewTree([folder('parent', 'Root'), folder('one', 'Child', 'parent')]).map(node => node.id), ['parent', 'one']);
  assert.throws(() => validateOverviewTree([folder('one', 'Folder', 'two'), folder('two', 'Folder', 'one')]), /INVALID_PARENT/);
  assert.throws(() => validateOverviewTree([folder('one', 'Folder', 'missing')]), /INVALID_PARENT/);
  assert.throws(() => validateOverviewTree([folder('one', 'Folder'), folder('two', 'folder')]), /DUPLICATE_NAME/);
});

test('follows a move and concurrent edit using the published move log, avoids ambiguous inference, and never reconnects an explicit deletion', () => {
  const before = [file('old.html', 'digest')];
  const after = [file('folder/new.html', 'updated'), file('old.html', 'replacement')];
  const moved = followOverviewEntry(before, after, 'old.html', [{ id: 'move', from: 'old.html', to: 'folder/new.html' }]);
  assert.equal(moved?.path, 'folder/new.html');
  assert.equal(moved?.digest, 'updated');
  assert.equal(followOverviewEntry(before, after, 'old.html', [{ id: 'delete', from: 'old.html', to: null }]), undefined);
  assert.equal(followOverviewEntry(before, [file('new.html', 'digest'), file('copy.html', 'digest')], 'old.html'), undefined);
  assert.equal(followOverviewEntry(before, [file('new.html', 'digest')], 'old.html')?.path, 'new.html');
});

test('overview and its public link resolve the latest directory and references, and revoke public access', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hidesign-overview-test-'));
  try {
    blobs.init(root);
    const digest = async (value: string | Buffer) => {
      const bytes = Buffer.from(value);
      const key = createHash('sha256').update(bytes).digest('hex');
      await blobs.writeBlob(key, bytes);
      return key;
    };
    const originalHtml = '<link href="style.css" rel="stylesheet"><script src="https://runtime.example.test/home.js"></script><script type="module" src="../app.js"></script><script src="./assets/gallery.js"></script><p>Release page</p>';
    const html = await digest(originalHtml);
    const staticHtml = await digest('<p>Static preview</p><template><script>ignored()</script></template><script type="application/json">{}</script>');
    const fontUrl = 'https://fonts.googleapis.com/css2?family=DM+Sans&display=swap';
    const baseCss = '@import "https://styles.example/layout.css";\n@import "https://fonts.googleapis.com/css2?family=Other" print;\np { color: red; }';
    const originalCss = `@import url("${fontUrl}");\n${baseCss}`;
    const css = await digest(originalCss);
    const app = await digest(`import { title } from './art.js'; import './scripts/hui-data.js';
      const __vite__mapDeps = (i, m = __vite__mapDeps, d = (m.f || (m.f = ["./art.js", "./scripts/hui-data.js", "./pages/style.css"]))) => i.map(i => d[i]);
      document.body.textContent = title;`);
    const artSource = "export const title = 'Module loaded';";
    const art = await digest(artSource);
    const imagePath = 'pages/hui-media/icon.svg';
    const imageSource = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';
    const image = await digest(imageSource);
    const gallery = await digest([
      "const help = { image: './assets/help/receipt.svg', label: './assets/help/private.svg' };",
      "function file(name) { return './assets/help/' + name; }",
      'const card = `<img src="./assets/code.svg?size=2#code">`;',
      'const preview = name => `<img src="${file(name)}">`;',
      "[card, preview('receipt.svg'), preview('private.svg')];",
    ].join('\n'));
    const builtHtml = await digest('<link rel="stylesheet" href="/assets/main.css"><script type="module" src="/assets/main.js"></script><div id="app"></div>');
    const builtJsSource = 'document.querySelector("#app").textContent = localStorage.getItem("value") ?? new Function("return 42")();';
    const builtJs = await digest(builtJsSource);
    const builtCss = await digest('#app { color: rgb(12, 34, 56); }');
    const builtDirectories = ['dist', 'preview-dist', 'dist-', '-dist', 'nested/custom'];
    const prototypeDirectories = ['prototype', 'nested/source'];
    const prototypeHtml = await digest(`<div id="app"></div>
      <script type="importmap">{"imports":{"vue":"./vendor/vue.esm.browser.js","external":"https://example.test/vue.js"},"scopes":{"./src/app.js":{"vue":"./vendor/vue.esm.browser.js"}}}</script>
      <script type="module" src="./src/app.js"></script>`);
    const prototypeJs = await digest("import { template } from 'vue'; document.querySelector('#app').textContent = new Function(template)();");
    const vue = await digest('export const template = "return 42";');
    const huiData = await digest(`import{title}from"../art.js";export const assets = [
      {"src":"hui-media/icon.svg"}, {src:'hui-media/missing.svg'}, {src:'https://example.test/icon.svg'},
      {label:'hui-media/icon.svg'},
    ];`);
    const v1 = await digest(JSON.stringify({ entries: [
      file('pages/index.html', html), file('pages/static.html', staticHtml), file('pages/style.css', css), file('private.txt', css),
      file('app.js', app), file('art.js', art), file('scripts/hui-data.js', huiData), file(imagePath, image),
      file('pages/assets/gallery.js', gallery), file('pages/assets/code.svg', image),
      file('pages/assets/help/receipt.svg', image), file('pages/assets/help/private.svg', image),
      ...builtDirectories.flatMap(dir => [
        file(`${dir}/index.html`, builtHtml), file(`${dir}/assets/main.js`, builtJs), file(`${dir}/assets/main.css`, builtCss),
      ]),
      ...prototypeDirectories.flatMap(dir => [
        file(`${dir}/index.html`, prototypeHtml), file(`${dir}/src/app.js`, prototypeJs), file(`${dir}/vendor/vue.esm.browser.js`, vue),
      ]),
    ] }));
    const edited = await digest('<link href="style.css" rel="stylesheet"><p>New version</p>');
    const prepared = await digest('<script type="module" src="data:text/javascript,export{}"></script><p>New version prepared</p>');
    const v2 = await digest(JSON.stringify({
      entries: [file('pages/renamed.html', edited), file('pages/style.css', css),
        file('.open-design/share-previews/pages/renamed.html', prepared)],
      overviewFileMoves: [{ id: 'renamed', from: 'pages/index.html', to: 'pages/renamed.html' }],
    }));
    const notes = await digest('Notes from another task');
    const notesManifest = await digest(JSON.stringify({ entries: [file('notes.txt', notes)] }));
    const cover = await sharp({ create: { width: 240, height: 160, channels: 3, background: '#008060' } }).png().toBuffer();
    const coverDigest = await digest(cover);
    const share = { id: randomUUID(), token: 'public-link', workspace_id: 'workspace', project_id: null };
    const rows: Record<string, any[]> = {
      resources: [],
      share_links: [share, { token: 'task-link', project_id: 'task', workspace_id: 'workspace' }],
      workspaces: [{ workspace_id: 'workspace', workspace_name: '<Workspace>' }],
      'team_projects as t': [
        { 't.workspace_id': 'workspace', 'r.kind': 'project', 'r.deleted_at': null,
          't.resource_id': 'notes', 't.project_id': 'notes-task', 't.updated_at': new Date(1000),
          resource_id: 'notes', project_id: 'notes-task', folder_id: 'older' },
        { 't.workspace_id': 'workspace', 'r.kind': 'project', 'r.deleted_at': null,
          't.resource_id': 'resource', 't.project_id': 'task', 't.updated_at': new Date(2000),
          resource_id: 'resource', project_id: 'task', display_name: 'Task', folder_id: 'newer', owner_member_id: 'admin', cover_digest: coverDigest },
      ],
      'resource_refs as ref': [
        { 'ref.resource_id': 'resource', 'ref.ref': 'published', version: 1, manifest_digest: v1, created_at: new Date(1000) },
        { 'ref.resource_id': 'notes', 'ref.ref': 'published', version: 1, manifest_digest: notesManifest, created_at: new Date(1000) },
      ],
      resource_versions: [{ resource_id: 'resource', version: 1, manifest_digest: v1, created_at: new Date(1000) }],
      folders: [
        { workspace_id: 'workspace', folder_id: 'newer', folder_name: 'Newer folder', created_at: new Date(2000) },
        { workspace_id: 'workspace', folder_id: 'older', folder_name: 'Older folder', created_at: new Date(1000) },
      ],
    };
    function query(table: string) {
      const criteria: Array<(row: any) => boolean> = [];
      const match = (row: any) => criteria.every(filter => filter(row));
      let order: { key: string; direction: 'asc' | 'desc' } | undefined;
      const q = {
        where(key: string | Record<string, unknown>, value?: unknown) {
          const pairs = Object.entries(typeof key === 'string' ? { [key]: value } : key);
          criteria.push(row => pairs.every(([key, value]) => row[key] === value)); return q;
        },
        whereNull(key: string) { criteria.push(row => row[key] == null); return q; },
        whereBetween(key: string, [min, max]: [number, number]) { criteria.push(row => row[key] >= min && row[key] <= max); return q; },
        join() { return q; }, select() { return q; },
        orderBy(key: string, direction: 'asc' | 'desc' = 'asc') { order = { key, direction }; return q; },
        async first() { return rows[table].find(match); },
        async insert(value: object) { rows[table].push(value); },
        async update(value: object) { rows[table].filter(match).forEach(row => Object.assign(row, value)); },
        async del() {
          const removed = rows[table].filter(match).length;
          rows[table] = rows[table].filter(row => !match(row));
          return removed;
        },
        then(resolve: (value: any[]) => void) {
          const result = rows[table].filter(match);
          if (order) {
            const { key, direction } = order;
            result.sort((a, b) => (Number(a[key]) - Number(b[key])) * (direction === 'asc' ? 1 : -1));
          }
          return Promise.resolve(result).then(resolve);
        },
      };
      return q;
    }
    const db = Object.assign(query, { raw: async () => {}, transaction: async (fn: (db: unknown) => unknown) => fn(db) });
    const routes = new Map<string, (ctx: Context) => Promise<void>>();
    const router = {
      get(path: string, _middleware: unknown, handler: (ctx: Context) => Promise<void>) { routes.set(`GET ${path}`, handler); },
      put(path: string, _middleware: unknown, handler: (ctx: Context) => Promise<void>) { routes.set(`PUT ${path}`, handler); },
    };
    registerWorkspaceOverviewRoutes({ router } as unknown as Application, () => async (_ctx, next) => next(), () => db as unknown as Knex);
    const prefix = '/hdw/api/workspaces/:workspaceId/overview';
    async function call(method: string, path = '', params = {}, body?: object, query = {}) {
      const headers = new Map();
      const ctx = { params: { workspaceId: 'workspace', ...params }, query, request: { body }, status: 200, body: null as any,
        state: { libraryActor: { role: 'admin', canEdit: true, workspace_member_id: 'admin', username: 'admin' } },
        set(key: string, value: string) { headers.set(key, value); },
        logger: { warn(_message: string, error: unknown) { throw error; } } };
      await routes.get(`${method} ${prefix}${path}`)!(ctx as unknown as Context);
      return { ...ctx, headers };
    }
    const koa = new Koa();
    async function shareRequest(action: 'view' | 'overviewFile' | 'revoke', params = {}, query = {}, ifNoneMatch?: string) {
      const req = new IncomingMessage(new Socket());
      req.method = action === 'revoke' ? 'DELETE' : 'GET';
      req.url = '/hdw/share/public-link';
      if (ifNoneMatch) req.headers['if-none-match'] = ifNoneMatch;
      const ctx = koa.createContext(req, new ServerResponse(req));
      ctx.params = { token: share.token, ...params };
      ctx.query = query;
      ctx.logger = { warn(_message: string, error: unknown) { throw error; } };
      const instance = Object.create(ShareLinkController.prototype);
      instance.ctx = ctx;
      instance.app = { baseDir: fileURLToPath(new URL('../../../../', import.meta.url)) };
      instance.getKnex = () => db;
      await instance[action]();
      return { status: ctx.status, body: ctx.body, type: ctx.type, headers: ctx.response };
    }
    assert.deepEqual((await call('GET', '/review-binding')).body, { uedroReviewId: null });
    const firstBinding = { uedroReviewId: 'review-older', submittedAt: 1000 };
    assert.equal((await call('PUT', '/review-binding', {}, firstBinding)).status, 204);
    assert.equal((await call('GET')).body.revision, 0);
    const catalog = await call('GET', '/sources');
    assert.deepEqual(catalog.body.nodes.map(({ id, parentId, coverDigest }: { id: string; parentId: string | null; coverDigest?: string | null }) => [id, parentId, coverDigest]), [
      ['folder:older', null, undefined], ['folder:newer', null, undefined],
      ['task', 'folder:newer', coverDigest], ['notes-task', 'folder:older', null],
    ]);
    const download = Object.create(CommunityController.prototype);
    const coverHeaders = new Map<string, string>();
    download.ctx = { params: { digest: catalog.body.nodes.find((node: { id: string }) => node.id === 'task').coverDigest }, query: { variant: 'thumbnail' },
      set(key: string, value: string) { coverHeaders.set(key, value); },
      logger: { error(_message: string, error: unknown) { throw error; } } };
    await download.downloadCover();
    assert.equal(coverHeaders.get('content-type'), 'image/webp');
    const thumbnail = await sharp(download.ctx.body).metadata();
    assert.deepEqual([thumbnail.format, thumbnail.width, thumbnail.height], ['webp', 120, 80]);
    assert.ok(download.ctx.body.length < cover.length);
    delete download.ctx.query.variant;
    await download.downloadCover();
    assert.equal(coverHeaders.get('content-type'), 'image/png');
    assert.deepEqual(download.ctx.body, cover);
    const list = await call('GET', '/sources/:taskId', { taskId: 'task' });
    const selection = list.body.sources.find((entry: any) => entry.path === 'pages/index.html');
    const htmlReferences = [...builtDirectories, ...prototypeDirectories].map((dir, index) => ({
      id: `build-ref-${index}`, kind: 'reference', name: `Page ${index}`, parentId: null,
      sourceId: list.body.sources.find((entry: any) => entry.path === `${dir}/index.html`).id, linkedAt: 0,
    }));
    const staticReference = { id: 'static-ref', kind: 'reference', name: 'Static page', parentId: null,
      sourceId: list.body.sources.find((entry: any) => entry.path === 'pages/static.html').id, linkedAt: 0 };
    const notesList = await call('GET', '/sources/:taskId', { taskId: 'notes-task' });
    const body = { revision: 0, requestId: randomUUID(), folderSequence: 1, items: [
      folder('folder', 'Folder 1'), { id: 'ref', kind: 'reference', name: 'Release', parentId: 'folder', sourceId: selection.id, linkedAt: 0 },
      { id: 'notes-ref', kind: 'reference', name: 'Notes', parentId: null, sourceId: notesList.body.sources[0].id, linkedAt: 0 },
      ...htmlReferences, staticReference,
    ] };
    const saved = await call('PUT', '', {}, body);
    assert.equal(saved.body.revision, 1);
    assert.equal(saved.body.sources[0].updated, false);
    assert.equal(saved.body.sources[0].publishedVersion, 1);
    assert.equal((await call('PUT', '', {}, body)).body.revision, 1);
    assert.equal((await call('PUT', '', {}, { ...body, requestId: randomUUID() })).body.error, 'REVISION_CONFLICT');
    assert.deepEqual((await call('GET', '/review-binding')).body, { uedroReviewId: 'review-older' });
    assert.equal((await call('PUT', '/review-binding', {}, { uedroReviewId: 'review-new', submittedAt: 2000 })).status, 204);
    assert.equal((await call('PUT', '/review-binding', {}, firstBinding)).status, 204);
    assert.deepEqual((await call('GET', '/review-binding')).body, { uedroReviewId: 'review-new' });
    assert.deepEqual((await call('GET', '/review-binding', { workspaceId: 'another-workspace' })).body, { uedroReviewId: null });
    assert.equal((await call('GET')).body.revision, 1);

    const shared = await shareRequest('view');
    assert.match(shared.body, /\\u003cWorkspace\\u003e/);
    assert.match(shared.body, /id="sidebarList"/);
    assert.match(shared.body, /id="commentPopup"/);
    assert.match(shared.body, /var LIVE_REVIEW = true/);
    assert.match(shared.body, /Folder 1/);
    assert.match(shared.body, /references\/ref\/content\/pages\/index\.html/);
    assert.match(shared.body, /references\/notes-ref\/content\/notes\.txt/);
    assert.match(shared.body, /references\/build-ref-0\/content\/dist\/index\.html/);
    assert.equal(shared.headers.get('Cache-Control'), 'no-store');
    const sharedNotes = await shareRequest('overviewFile', { itemId: 'notes-ref', asset: 'notes.txt' });
    assert.equal(sharedNotes.body, 'Notes from another task');
    const preview = await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/index.html' });
    assert.equal(preview.headers.get('Cache-Control'), 'no-store');
    assert.match(preview.body, /Release page/);
    assert.doesNotMatch(preview.body, /overview-review-measure|__odScheduleCommentTargets/);
    assert.match(preview.body, /https:\/\/runtime\.example\.test\/home\.js/);
    assert.match(preview.headers.get('Content-Security-Policy'), /^sandbox allow-scripts;.*script-src [^;]*https:/);
    const staticPreview = await shareRequest('overviewFile', { itemId: 'static-ref', asset: 'pages/static.html' });
    assert.match(staticPreview.body, /Static preview/);
    assert.doesNotMatch(staticPreview.body, /data-od-sandbox-shim/);
    assert.doesNotMatch(staticPreview.headers.get('Content-Security-Policy'), /'unsafe-eval'/);
    for (const [index, dir] of builtDirectories.entries()) {
      const itemId = htmlReferences[index]!.id;
      const builtPreview = await shareRequest('overviewFile', { itemId, asset: `${dir}/index.html` });
      assert.match(builtPreview.headers.get('Content-Security-Policy'), /^sandbox allow-scripts;.*script-src [^;]*'unsafe-eval'/, dir);
      assert.doesNotMatch(builtPreview.body, /data-od-sandbox-shim|__odScheduleCommentTargets/);
      for (const [filename, tag, expected] of [
        ['main.js', 'src', builtJsSource], ['main.css', 'href', '#app { color: rgb(12, 34, 56); }'],
      ] as const) {
        const asset = `${dir}/assets/${filename}`;
        const ref = new RegExp(`${tag}="([^"]+/${filename}[^"]*)"`).exec(builtPreview.body)?.[1];
        assert.ok(ref, `the share URL must resolve ${asset}`);
        const target = new URL(ref, `https://example.test/content/${dir}/index.html`);
        assert.equal(target.pathname, `/content/${asset}`);
        const asset_key = target.searchParams.get('asset_key');
        assert.ok(asset_key, `${asset} needs its own authorization`);
        assert.equal((await shareRequest('overviewFile', { itemId, asset }, { asset_key })).body, expected);
      }
    }
    for (const [index, dir] of prototypeDirectories.entries()) {
      const itemId = htmlReferences[builtDirectories.length + index]!.id;
      const prototypePreview = await shareRequest('overviewFile', { itemId, asset: `${dir}/index.html` });
      const importMap = /<script type="importmap">([^<]+)<\/script>/.exec(prototypePreview.body);
      assert.ok(importMap);
      const { imports, scopes } = JSON.parse(importMap[1]!);
      const asset = `${dir}/vendor/vue.esm.browser.js`;
      const url = new URL(imports.vue, `https://example.test/content/${dir}/index.html`);
      assert.equal(url.pathname, `/content/${asset}`);
      const asset_key = url.searchParams.get('asset_key');
      assert.ok(asset_key, 'the Vue module URL in the import map must be signed');
      assert.match(prototypePreview.headers.get('Content-Security-Policy'), /^sandbox allow-scripts;.*script-src [^;]*'unsafe-eval'/);
      assert.equal(imports.external, 'https://example.test/vue.js');
      const [scope, scopedImports] = Object.entries<Record<string, string>>(scopes)[0]!;
      const scopeUrl = new URL(scope, `https://example.test/content/${dir}/index.html`);
      assert.equal(scopeUrl.pathname, `/content/${dir}/src/app.js`);
      assert.ok(scopeUrl.searchParams.get('asset_key'));
      assert.equal(scopedImports.vue, imports.vue);
      assert.equal((await shareRequest('overviewFile', { itemId, asset })).status, 404);
      assert.equal((await shareRequest('overviewFile', { itemId, asset }, { asset_key })).body, 'export const template = "return 42";');
    }
    const reviewDb = db as unknown as Knex;
    assert.deepEqual(await resolveWorkspaceOverviewReview(reviewDb, share, 'ref'),
      { projectId: 'task', filePath: 'pages/index.html', ownerMemberId: 'admin' });
    await assert.rejects(resolveWorkspaceOverviewReview(reviewDb, share, 'notes-ref'), /NOT_FOUND/);
    await assert.rejects(resolveWorkspaceOverviewReview(reviewDb, share, 'missing'), /NOT_FOUND/);
    const assetKey = /asset_key=([\w-]+)"/.exec(preview.body)![1];
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/style.css' })).status, 404);
    const sheet = { itemId: 'ref', asset: 'pages/style.css' };
    const stylesheet = await shareRequest('overviewFile', sheet, { asset_key: assetKey });
    assert.equal(stylesheet.body, originalCss);
    assert.equal(stylesheet.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
    const cssTag = stylesheet.headers.get('ETag');
    assert.ok(cssTag);
    const unchanged = await shareRequest('overviewFile', sheet, { asset_key: assetKey }, cssTag);
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.body, null);
    assert.equal(unchanged.headers.get('ETag'), cssTag);
    assert.equal(unchanged.headers.get('Cache-Control'), stylesheet.headers.get('Cache-Control'));
    assert.equal(unchanged.headers.get('Access-Control-Allow-Origin'), '*');
    const invalid = await shareRequest('overviewFile', sheet, { asset_key: 'invalid' }, cssTag);
    assert.equal(invalid.status, 404);
    assert.equal(invalid.headers.get('Cache-Control'), 'no-store');
    assert.equal(invalid.headers.get('ETag'), '');
    const interactive = await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/index.html' }, { preview_fonts: 'defer' }, '*');
    assert.equal(interactive.status, 200);
    assert.equal(interactive.type, 'application/json');
    assert.equal(interactive.headers.get('Cache-Control'), 'no-store');
    assert.equal(interactive.body.html, preview.body);
    assert.notEqual(interactive.body.html, originalHtml);
    assert.equal(interactive.body.sourceRevision, previewCommentSourceRevision(originalHtml));
    assert.deepEqual(interactive.body.fonts, { [`../pages/style.css?asset_key=${assetKey}`]: [fontUrl] });
    assert.equal((await shareRequest('overviewFile', sheet, { preview_fonts: 'defer' })).status, 404);
    const layout = await shareRequest('overviewFile', sheet, { asset_key: assetKey, preview_fonts: 'defer' }, cssTag);
    assert.equal(layout.status, 200);
    assert.notEqual(layout.headers.get('ETag'), cssTag);
    assert.equal(layout.type, 'text/css');
    assert.equal(layout.body.trim(), baseCss);
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: 'private.txt' }, { asset_key: assetKey })).status, 404);
    const appKey = /src="\.\.\/app\.js\?asset_key=([\w-]+)"/.exec(preview.body)?.[1];
    assert.ok(appKey);
    const script = { itemId: 'ref', asset: 'app.js' };
    const sharedApp = await shareRequest('overviewFile', script, { asset_key: appKey });
    const jsTag = sharedApp.headers.get('ETag');
    assert.ok(jsTag);
    assert.equal(sharedApp.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
    assert.equal((await shareRequest('overviewFile', script, { asset_key: appKey }, jsTag)).status, 304);
    const artImport = /from '\.\/art\.js\?asset_key=([\w-]+)'/;
    assert.match(sharedApp.body, artImport);
    const artKey = artImport.exec(sharedApp.body)![1];
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: 'art.js' })).status, 404);
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: 'art.js' }, { asset_key: artKey })).body, artSource);
    const dataKey = /\.\/scripts\/hui-data\.js\?asset_key=([\w-]+)/.exec(sharedApp.body)?.[1];
    assert.ok(dataKey);
    assert.match(sharedApp.body, new RegExp(`"\\./art\\.js\\?asset_key=${artKey}"`));
    assert.match(sharedApp.body, new RegExp(`"\\./scripts/hui-data\\.js\\?asset_key=${dataKey}"`));
    const preload = /"([^"]*style\.css[^"]*)"/.exec(sharedApp.body);
    assert.ok(preload);
    const styleUrl = new URL(preload[1]!, 'https://example.test/content/app.js');
    assert.equal(styleUrl.pathname, '/content/pages/style.css');
    assert.equal(styleUrl.searchParams.get('asset_key'), assetKey);
    assert.ok(styleUrl.href.endsWith('.css'), 'Vite must load the signed URL as a stylesheet');
    const sharedData = await shareRequest('overviewFile', { itemId: 'ref', asset: 'scripts/hui-data.js' }, { asset_key: dataKey });
    assert.ok(sharedData.body.includes(`from"../art.js?asset_key=${artKey}"`), 'minified imports must authorize the same module');
    const pageUrl = 'https://example.test/content/pages/index.html';
    const iconUrl = new URL(/"src":"([^"]+)"/.exec(sharedData.body)![1]!, pageUrl);
    assert.equal(iconUrl.pathname, '/content/pages/hui-media/icon.svg');
    const imageKey = iconUrl.searchParams.get('asset_key');
    assert.ok(imageKey, 'the image URL assigned by the data module must authorize the published image');
    assert.match(sharedData.body, /src:'hui-media\/missing\.svg'/);
    assert.match(sharedData.body, /src:'https:\/\/example\.test\/icon\.svg'/);
    assert.match(sharedData.body, /label:'hui-media\/icon\.svg'/);
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: imagePath })).status, 404);
    const sharedImage = await shareRequest('overviewFile', { itemId: 'ref', asset: imagePath }, { asset_key: imageKey });
    assert.equal(sharedImage.status, 200);
    assert.equal(sharedImage.headers.get('Cache-Control'), 'no-store');
    assert.equal(sharedImage.type, 'image/svg+xml');
    const imageChunks: Buffer[] = [];
    for await (const chunk of sharedImage.body) imageChunks.push(chunk);
    assert.equal(Buffer.concat(imageChunks).toString(), imageSource);

    const galleryKey = /gallery\.js\?asset_key=([\w-]+)/.exec(preview.body)?.[1];
    assert.ok(galleryKey);
    const galleryScript = await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/assets/gallery.js' }, { asset_key: galleryKey });
    assert.equal(galleryScript.status, 200);
    const [codeUrl, receiptUrl, privateUrl] = runInNewContext(galleryScript.body, {}).map((tag: string) =>
      new URL(/src="([^"]+)"/.exec(tag)![1]!, pageUrl));
    assert.equal(codeUrl.pathname, '/content/pages/assets/code.svg');
    assert.equal(codeUrl.searchParams.get('size'), '2');
    assert.equal(codeUrl.hash, '#code');
    assert.equal(receiptUrl.pathname, '/content/pages/assets/help/receipt.svg');
    assert.equal(privateUrl.href, 'https://example.test/content/pages/assets/help/private.svg');
    for (const url of [codeUrl, receiptUrl]) {
      const target = { itemId: 'ref', asset: url.pathname.slice('/content/'.length) };
      assert.equal((await shareRequest('overviewFile', target)).status, 404);
      const authorized = await shareRequest('overviewFile', target, Object.fromEntries(url.searchParams));
      assert.equal(authorized.status, 200, target.asset);
      const chunks: Buffer[] = [];
      for await (const chunk of authorized.body) chunks.push(chunk);
      assert.equal(Buffer.concat(chunks).toString(), imageSource);
    }

    rows.resource_versions.push({ resource_id: 'resource', version: 2, manifest_digest: v2, created_at: new Date(2000) });
    Object.assign(rows['resource_refs as ref'][0], rows.resource_versions[1]);
    const changed = await call('GET');
    assert.equal(changed.body.items[1].name, 'Release');
    assert.equal(changed.body.sources[0].path, 'pages/renamed.html');
    assert.equal(changed.body.sources[0].updated, true);
    assert.equal(changed.body.sources[0].updatedAt, 2000);
    assert.equal(changed.body.sources[0].publishedVersion, 2);
    const refreshed = await call('PUT', '', {}, { ...body, revision: 1, requestId: randomUUID(),
      items: changed.body.items.filter((item: any) => item.id !== staticReference.id && !htmlReferences.some(reference => reference.id === item.id))
        .map((item: any) => item.id === 'folder' ? { ...item, name: 'Renamed folder' } : item),
    });
    assert.equal(refreshed.body.revision, 2);
    const sharedAgain = await shareRequest('view');
    assert.match(sharedAgain.body, /Renamed folder/);
    assert.match(sharedAgain.body, /"updated":true/);
    assert.match(sharedAgain.body, /references\/ref\/content\/pages\/renamed\.html/);
    const newPreview = await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/renamed.html' });
    assert.match(newPreview.body, /New version prepared/);
    assert.match(newPreview.headers.get('Content-Security-Policy'), /script-src [^;]*data:/);
    assert.equal((await shareRequest('overviewFile', { itemId: 'ref', asset: '.open-design/share-previews/pages/renamed.html' })).status, 404);
    assert.equal((await shareRequest('overviewFile', sheet, { asset_key: assetKey }, cssTag)).status, 404);

    const content = await call('GET', '/references/:itemId/content/:asset(.*)', { itemId: 'ref', asset: 'pages/style.css' });
    assert.match(content.headers.get('Content-Security-Policy'), /^sandbox;/);
    const chunks: Buffer[] = [];
    for await (const chunk of content.body) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), originalCss);

    const interaction = await call('GET', '/review-archive', {}, undefined, { reviewType: '1' });
    assert.equal(interaction.headers.get('x-od-review-type'), '1');
    assert.equal(interaction.headers.get('x-od-review-filename'), 'overview-interaction.zip');
    assert.ok(Buffer.isBuffer(interaction.body));
    assert.equal((await call('GET', '/review-archive', {}, undefined, { reviewType: '4' })).status, 422);
    assert.equal((await call('GET', '/review-archive', {}, undefined, { reviewType: '1', referenceId: 'ref' })).status, 400);

    // The stylesheet changes, while the same JS source now imports newly signed dependencies.
    const updatedCss = 'p { color: blue; }';
    const v3 = await digest(JSON.stringify({ entries: [
      file('pages/renamed.html', html), file('pages/style.css', await digest(updatedCss)),
      file('app.js', app), file('art.js', art), file('scripts/hui-data.js', huiData),
    ] }));
    const published = { resource_id: 'resource', version: 3, manifest_digest: v3, created_at: new Date(3000) };
    rows.resource_versions.push(published);
    Object.assign(rows['resource_refs as ref'][0], published);
    const latest = await shareRequest('overviewFile', { itemId: 'ref', asset: 'pages/renamed.html' });
    const latestCssKey = /style\.css\?asset_key=([\w-]+)/.exec(latest.body)![1];
    const latestAppKey = /app\.js\?asset_key=([\w-]+)/.exec(latest.body)![1];
    const updated = await shareRequest('overviewFile', sheet, { asset_key: latestCssKey }, cssTag);
    assert.equal(updated.status, 200);
    assert.equal(updated.body, updatedCss);
    assert.notEqual(updated.headers.get('ETag'), cssTag);
    const rewritten = await shareRequest('overviewFile', script, { asset_key: latestAppKey }, jsTag);
    assert.equal(rewritten.status, 200);
    assert.notEqual(rewritten.headers.get('ETag'), jsTag);
    assert.notEqual(artImport.exec(rewritten.body)![1], artKey);

    const revalidate = () => shareRequest('overviewFile', script, { asset_key: latestAppKey }, rewritten.headers.get('ETag'));
    const task = rows['team_projects as t'].find(row => row.project_id === 'task')!;
    task['t.workspace_id'] = 'different-workspace';
    assert.equal((await revalidate()).status, 404);
    const unavailable = await call('GET');
    assert.equal(unavailable.body.items[1].name, 'Release');
    assert.deepEqual(unavailable.body.sources.map((source: any) => source.path), ['notes.txt']);
    assert.equal((await call('GET', '/references/:itemId/content/:asset(.*)', { itemId: 'ref', asset: 'pages/renamed.html' })).status, 404);
    assert.match((await shareRequest('view')).body, /"name":"Release"[^\n]+?"unavailable":"源文件不可用"/);
    await assert.rejects(resolveWorkspaceOverviewReview(reviewDb, share, 'ref'), /NOT_FOUND/);
    task['t.workspace_id'] = 'workspace';
    assert.equal((await revalidate()).status, 304);
    assert.equal((await shareRequest('revoke', {}, { target_type: 'workspace_overview', workspace_id: 'workspace' })).body.data.deleted, true);
    assert.equal((await revalidate()).status, 404);
    assert.equal((await shareRequest('view')).status, 404);
    assert.equal((await shareRequest('overviewFile', { itemId: 'notes-ref', asset: 'notes.txt' })).status, 404);
    assert.equal(rows.share_links[0].token, 'task-link');
  } finally { await rm(root, { recursive: true, force: true }); }
});
