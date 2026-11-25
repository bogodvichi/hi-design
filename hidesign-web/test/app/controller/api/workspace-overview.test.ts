import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Knex } from 'knex';
import type { Application, Context } from 'egg';
import { followOverviewEntry, registerWorkspaceOverviewRoutes, validateOverviewTree } from '../../../../app/utils/workspace-overview.ts';

const require = createRequire(import.meta.url);
const blobs = require('../../../../app/utils/blob-store.js');

const file = (path: string, digest: string) => ({ path, digest, size: 1 });
const folder = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId, kind: 'folder' });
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

test('overview routes keep metadata, preserve dependencies, enforce revisions, and invalidate a source transferred to a different workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hidesign-overview-test-'));
  try {
    blobs.init(root);
    const digest = async (value: string) => {
      const bytes = Buffer.from(value);
      const key = createHash('sha256').update(bytes).digest('hex');
      await blobs.writeBlob(key, bytes);
      return key;
    };
    const html = await digest('<link href="style.css" rel="stylesheet"><p>Release page</p>');
    const css = await digest('p { color: red; }');
    const v1 = await digest(JSON.stringify({ entries: [file('pages/index.html', html), file('pages/style.css', css)] }));
    const edited = await digest('<link href="style.css" rel="stylesheet"><p>New version</p>');
    const v2 = await digest(JSON.stringify({
      entries: [file('pages/renamed.html', edited), file('pages/style.css', css)],
      overviewFileMoves: [{ id: 'renamed', from: 'pages/index.html', to: 'pages/renamed.html' }],
    }));
    const rows: Record<string, any[]> = {
      resources: [],
      'team_projects as t': [{ 't.workspace_id': 'workspace', 'r.kind': 'project', 'r.deleted_at': null,
        't.resource_id': 'resource', 't.project_id': 'task', resource_id: 'resource', project_id: 'task', display_name: 'Task' }],
      'resource_refs as ref': [{ 'ref.resource_id': 'resource', 'ref.ref': 'published', version: 1, manifest_digest: v1, created_at: new Date(1000) }],
      resource_versions: [{ resource_id: 'resource', version: 1, manifest_digest: v1, created_at: new Date(1000) }],
      folders: [],
    };
    function query(table: string) {
      let criteria: Array<(row: any) => boolean> = [];
      const match = (row: any) => criteria.every(filter => filter(row));
      const q = {
        where(key: string | Record<string, unknown>, value?: unknown) {
          const pairs = Object.entries(typeof key === 'string' ? { [key]: value } : key);
          criteria.push(row => pairs.every(([key, value]) => row[key] === value)); return q;
        },
        whereNull(key: string) { criteria.push(row => row[key] == null); return q; },
        whereBetween(key: string, [min, max]: [number, number]) { criteria.push(row => row[key] >= min && row[key] <= max); return q; },
        join() { return q; }, select() { return q; }, orderBy() { return q; },
        async first() { return rows[table].find(match); },
        async insert(value: object) { rows[table].push(value); },
        async update(value: object) { rows[table].filter(match).forEach(row => Object.assign(row, value)); },
        then(resolve: (value: any[]) => void) { return Promise.resolve(rows[table].filter(match)).then(resolve); },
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
    async function call(method: string, path = '', params = {}, body?: object) {
      const headers = new Map();
      const ctx = { params: { workspaceId: 'workspace', ...params }, request: { body }, status: 200, body: null as any,
        state: { libraryActor: { role: 'admin', canEdit: true, workspace_member_id: 'admin', username: 'admin' } },
        set(key: string, value: string) { headers.set(key, value); },
        logger: { warn(_message: string, error: unknown) { throw error; } } };
      await routes.get(`${method} ${prefix}${path}`)!(ctx as unknown as Context);
      return { ...ctx, headers };
    }
    const list = await call('GET', '/sources/:taskId', { taskId: 'task' });
    const selection = list.body.sources.find((entry: any) => entry.path === 'pages/index.html');
    const body = { revision: 0, requestId: randomUUID(), folderSequence: 1, items: [
      folder('folder', 'Folder 1'), { id: 'ref', kind: 'reference', name: 'Release', parentId: 'folder', sourceId: selection.id, linkedAt: 0 },
    ] };
    const saved = await call('PUT', '', {}, body);
    assert.equal(saved.body.revision, 1);
    assert.equal(saved.body.sources[0].updated, false);
    assert.equal(saved.body.sources[0].publishedVersion, 1);
    assert.equal((await call('PUT', '', {}, body)).body.revision, 1);
    assert.equal((await call('PUT', '', {}, { ...body, requestId: randomUUID() })).body.error, 'REVISION_CONFLICT');

    rows.resource_versions.push({ resource_id: 'resource', version: 2, manifest_digest: v2, created_at: new Date(2000) });
    Object.assign(rows['resource_refs as ref'][0], rows.resource_versions[1]);
    const changed = await call('GET');
    assert.equal(changed.body.items[1].name, 'Release');
    assert.equal(changed.body.sources[0].path, 'pages/renamed.html');
    assert.equal(changed.body.sources[0].updated, true);
    assert.equal(changed.body.sources[0].updatedAt, 2000);
    assert.equal(changed.body.sources[0].publishedVersion, 2);

    const content = await call('GET', '/references/:itemId/content/:asset(.*)', { itemId: 'ref', asset: 'pages/style.css' });
    assert.match(content.headers.get('Content-Security-Policy'), /^sandbox;/);
    const chunks: Buffer[] = [];
    for await (const chunk of content.body) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'p { color: red; }');

    rows['team_projects as t'][0]['t.workspace_id'] = 'different-workspace';
    const unavailable = await call('GET');
    assert.equal(unavailable.body.items[1].name, 'Release');
    assert.deepEqual(unavailable.body.sources, []);
    assert.equal((await call('GET', '/references/:itemId/content/:asset(.*)', { itemId: 'ref', asset: 'pages/renamed.html' })).status, 404);
  } finally { await rm(root, { recursive: true, force: true }); }
});
