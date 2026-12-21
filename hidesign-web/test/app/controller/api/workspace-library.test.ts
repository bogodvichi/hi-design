import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { createWorkspaceLibraryService, initializeWorkspaceLibrary, type LibraryActor } from '../../../../app/utils/workspace-library.ts';
import { WORKSPACE_LIBRARY_MAX_BYTES, WORKSPACE_LIBRARY_REVISION_MAX_CHARS, formatWorkspaceLibraryRevisionTime } from '../../../../../packages/contracts/src/api/workspace-library.ts';
import { workspaceOverviewPreparedHtmlPath, type WorkspaceOverviewFileMove } from '../../../../../packages/contracts/src/api/workspace-overview.ts';

// A transactional database double: no network or shared development database is used.
function database() {
  const tables: Record<string, Record<string, unknown>[]> = { resources: [], blobs: [], workspace_blob_refs: [], 'team_projects as t': [], 'resource_refs as ref': [], resource_versions: [] };
  function query(table: string) {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let inserted: Record<string, unknown> | undefined;
    const matches = (row: Record<string, unknown>) => filters.every(filter => filter(row));
    const execute = () => {
      if (inserted) { tables[table].push({ ...inserted }); return [inserted]; }
      return tables[table].filter(matches);
    };
    const builder = {
      where(values: Record<string, unknown>) { filters.push(row => Object.entries(values).every(([key, value]) => row[key] === value)); return builder; },
      whereNull(key: string) { filters.push(row => row[key] == null); return builder; },
      whereIn(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return builder; },
      whereBetween(key: string, [min, max]: [number, number]) { filters.push(row => Number(row[key]) >= min && Number(row[key]) <= max); return builder; },
      join() { return builder; },
      orderBy() { return builder; },
      select() { return builder; },
      first: async () => execute()[0],
      insert(value: Record<string, unknown>) { inserted = value; return builder; },
      onConflict() { return builder; },
      ignore: async () => {
        if (!inserted) return;
        const exists = tables[table].some(row => inserted!.id ? row.id === inserted!.id : row.digest === inserted!.digest && row.workspace_id === inserted!.workspace_id);
        if (!exists) execute();
      },
      async update(value: Record<string, unknown>) { let changed = 0; for (const row of tables[table]) if (matches(row)) { Object.assign(row, value); changed++; } return changed; },
      async del() { const before = tables[table].length; tables[table] = tables[table].filter(row => !matches(row)); return before - tables[table].length; },
      then(resolve, reject) { return Promise.resolve().then(execute).then(resolve, reject); },
    };
    return builder;
  }
  const k = Object.assign(query, {
    raw: async () => {},
    async transaction(fn) {
      const before = structuredClone(tables);
      try { return await fn(k); } catch (error) { Object.assign(tables, before); throw error; }
    },
  });
  return { k: k as unknown as Knex, tables };
}
const alice: LibraryActor = { workspace_member_id: 'alice', username: 'alice', role: 'member', displayname: 'Alice' };
const bob: LibraryActor = { workspace_member_id: 'bob', username: 'bob', role: 'member' };
const guest: LibraryActor = { workspace_member_id: 'guest', username: 'guest', role: 'guest' };
function setup() {
  const { k, tables } = database();
  const bytes = new Map<string, Buffer>();
  const service = createWorkspaceLibraryService(k, {
    writeBlob: async (digest: string, data: Buffer) => { bytes.set(digest, data); },
    readBlob: async (digest: string) => { const file = bytes.get(digest); if (!file) throw new Error('missing'); return file; },
  });
  return { k, tables, service, bytes };
}

test('task file references resolve synced changes, follow renames, and never store a second copy', async () => {
  const { service, tables, bytes } = setup();
  const firstPath = 'screens/index.html';
  const nextPath = 'screens/renamed.html';
  const source = { taskId: 'task-1', path: firstPath };
  const original = '<h1>Original page</h1>';
  const edited = '<h1>Updated page</h1>';
  const prepared = `<style>h1{color:green}</style>${edited}`;
  function entry(path: string, data: string) {
    const buffer = Buffer.from(data);
    const digest = createHash('sha256').update(buffer).digest('hex');
    bytes.set(digest, buffer);
    return { path, digest, size: buffer.length };
  }
  function publish(version: number, time: string, entries: ReturnType<typeof entry>[], overviewFileMoves: WorkspaceOverviewFileMove[] = []) {
    const manifest = entry('', JSON.stringify({ entries, overviewFileMoves }));
    const record = { resource_id: 'task-resource', version, manifest_digest: manifest.digest, created_at: new Date(time) };
    tables.resource_versions.push(record);
    tables['resource_refs as ref'] = [{ ...record, 'ref.resource_id': record.resource_id, 'ref.ref': 'published' }];
  }
  tables['team_projects as t'].push({ 't.workspace_id': 'team', 't.project_id': 'task-1', 'r.kind': 'project', project_id: 'task-1', resource_id: 'task-resource' });
  publish(1, '2026-12-01T07:30:00Z', [entry(firstPath, original)]);
  const operation = { action: 'create', id: 'reference', parentId: null, name: 'index.html', kind: 'reference', taskFile: source } as const;
  const outside = await service.batch('other-team', alice, [operation]);
  assert.deepEqual(outside.results, [{ id: 'reference', ok: false, error: 'SOURCE_UNAVAILABLE' }]);
  const added = await service.batch('team', alice, [operation]);
  assert.deepEqual(added.results, [{ id: 'reference', ok: true }]);
  assert.equal(added.items[0].taskFile?.updatedAt, undefined);
  const stored = JSON.parse(String(tables.resources[0].metadata));
  assert.deepEqual(stored.taskFile, { ...source, resourceId: 'task-resource', version: 1 });
  assert.equal(stored.digest, undefined);
  assert.equal(tables.blobs.length, 0);
  assert.equal((await service.content('team', 'reference', guest, false)).bytes.toString(), original);
  await assert.rejects(service.content('team', 'reference', guest, true), { code: 'FORBIDDEN' });

  const move = { id: 'rename', from: firstPath, to: nextPath };
  publish(2, '2026-12-01T07:34:25Z', [entry(nextPath, original)], [move]);
  assert.equal((await service.list('team', alice))[0].taskFile?.updatedAt, undefined);
  publish(3, '2026-12-01T07:34:30Z', [entry(nextPath, edited), entry(workspaceOverviewPreparedHtmlPath(nextPath), prepared)], [move]);
  const [updated] = await service.list('team', alice, 'updated page');
  assert.deepEqual(updated.taskFile, { taskId: 'task-1', path: nextPath, updatedAt: Date.parse('2026-12-01T07:34:30Z') });
  assert.equal(updated.matchesQuery, true);
  assert.equal((await service.content('team', 'reference', alice, true)).bytes.toString(), prepared);
  assert.equal((await service.batch('team', alice, [operation])).results[0].ok, true);
  const duplicate = await service.batch('team', bob, [
    { ...operation, id: 'same-source', name: 'renamed.html', taskFile: { ...source, path: nextPath } },
  ]);
  assert.deepEqual(duplicate.results, [{ id: 'same-source', ok: false, error: 'DUPLICATE_SOURCE' }]);

  publish(4, '2026-12-01T07:35:00Z', [entry(nextPath, '<p>Different file</p>')], [move, { id: 'delete', from: nextPath, to: null }]);
  const [missing] = await service.list('team', alice);
  assert.equal(missing.taskFile?.unavailable, true);
  assert.equal(missing.permissions.reference, false);
  await assert.rejects(service.content('team', 'reference', alice, true), { code: 'SOURCE_UNAVAILABLE' });
});

test('same-name references get distinct names by source conversation and safe retry IDs', async () => {
  const { service, tables, bytes } = setup();
  function store(data: string) {
    const buffer = Buffer.from(data);
    const digest = createHash('sha256').update(buffer).digest('hex');
    bytes.set(digest, buffer);
    return { digest, size: buffer.length };
  }
  for (const [taskId, displayName] of [['task-a', '会话 A'], ['task-b', '会话 B']]) {
    const resourceId = `resource-${taskId}`;
    const entries = ['index.html', 'other/index.html'].map(path => ({ path, ...store(`<p>${taskId}/${path}</p>`) }));
    const manifest = store(JSON.stringify({ entries }));
    tables['team_projects as t'].push({ 't.workspace_id': 'team', 't.project_id': taskId, 'r.kind': 'project',
      project_id: taskId, resource_id: resourceId, display_name: displayName });
    tables['resource_refs as ref'].push({ 'ref.resource_id': resourceId, 'ref.ref': 'published',
      version: 1, manifest_digest: manifest.digest, created_at: new Date() });
  }
  const first = { action: 'create', id: 'ref-a', parentId: null, name: 'index.html', kind: 'reference',
    taskFile: { taskId: 'task-a', path: 'index.html' } } as const;
  const second = { ...first, id: 'ref-b', taskFile: { taskId: 'task-b', path: 'index.html' } };
  const third = { ...second, id: 'ref-b-other', taskFile: { ...second.taskFile, path: 'other/index.html' } };
  const result = await service.batch('team', alice, [first, second, third,
    { ...second, id: 'same-source' }, { action: 'create', id: 'folder', kind: 'folder', name: 'Review', parentId: null },
    { ...second, id: 'ref-b-in-folder', parentId: 'folder' },
  ]);
  assert.deepEqual(result.results.map(({ ok, error }) => ok ? true : error), [true, true, true, 'DUPLICATE_SOURCE', true, true]);
  assert.deepEqual(result.items.filter(item => item.taskFile).map(item => item.name),
    ['index.html', 'index（会话 B）.html', 'index（会话 B 2）.html', 'index.html']);
  assert.equal((await service.content('team', second.id, alice, true)).bytes.toString(), '<p>task-b/index.html</p>');
  assert.deepEqual((await service.batch('team', alice, [second])).results, [{ id: second.id, ok: true }]);
});

test('project creation initializes exactly one pinned change log with time, person and matter', async () => {
  const { k, service } = setup();
  const created = new Date('2026-11-23T00:00:00Z');
  await initializeWorkspaceLibrary(k, 'workspace', alice, created);
  await initializeWorkspaceLibrary(k, 'workspace', bob);
  const items = await service.list('workspace', guest);
  assert.equal(items.length, 1);
  assert.equal(items[0].pinned, true);
  const preview = await service.content('workspace', items[0].id, guest, false);
  assert.match(preview.bytes.toString(), /2026-11-23 08:00:00.*Alice.*创建项目/);
  for (const action of ['delete', 'rename', 'move'] as const) {
    const result = await service.batch('workspace', alice, [{ action, id: items[0].id, name: 'changed.md', parentId: null }]);
    assert.equal(result.results[0].error, 'FORBIDDEN');
  }
});

test('folders and original file bytes persist across service instances and cannot cross projects', async () => {
  const { service } = setup();
  const file = Buffer.from('项目结论\r\n');
  const result = await service.batch('one', alice, [
    { action: 'create', id: 'folder', kind: 'folder', name: 'Research', parentId: null },
    { action: 'create', id: 'file', kind: 'file', name: 'decision.md', parentId: 'folder', fileKey: 'upload' },
  ], new Map([['upload', { bytes: file, mime: 'text/markdown' }]]));
  assert.ok(result.results.every(result => result.ok));
  assert.deepEqual((await service.content('one', 'file', alice, true)).bytes, file);
  assert.equal((await service.list('one', alice, '项目结论')).find(item => item.id === 'file')?.matchesQuery, true);
  assert.deepEqual(await service.list('two', alice), []);
  await assert.rejects(service.content('two', 'file', alice, false), { code: 'NOT_FOUND' });
  const cross = await service.batch('two', alice, [{ action: 'create', id: 'outside', kind: 'file', name: 'x.md', parentId: 'folder', text: 'x' }]);
  assert.equal(cross.results[0].error, 'INVALID_PARENT');
});

test('task revisions require a live project in the destination workspace', async () => {
  const { service, tables } = setup();
  tables['team_projects as t'].push({ 't.workspace_id': 'team', 't.project_id': 'task', 'r.kind': 'project' });
  await assert.rejects(service.appendRevision('other', alice, 'private', 'task'), /FORBIDDEN/);
  await assert.rejects(service.appendRevision('team', alice, 'private', 'personal'), /FORBIDDEN/);
  assert.equal(tables.resources.length, 0);
  assert.ok((await service.appendRevision('team', alice, 'ok', 'task')).item.pinned);
});

test('manual revisions append authoritative time and author to the pinned log without overwriting history', async () => {
  const { k, service } = setup();
  await initializeWorkspaceLibrary(k, 'workspace', alice, new Date('2026-11-23T00:00:00Z'));
  const { item } = await service.appendRevision('workspace', bob, '确认导航 | 布局\n下一步评审');
  assert.equal(item.pinned, true);
  assert.equal(item.updatedBy, 'bob');
  assert.equal(item.ownerId, 'alice');
  const original = (await service.content('workspace', item.id, guest, false)).bytes.toString();
  assert.match(original, /2026-11-23 08:00:00.*Alice.*创建项目/);
  assert.match(original, /\| \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \| bob \| 确认导航 &#124; 布局<br>下一步评审 \|/);
  await service.appendRevision('workspace', alice, '第二次修改');
  const updated = (await service.content('workspace', item.id, guest, false)).bytes.toString();
  assert.ok(updated.startsWith(original));
  assert.match(updated, /Alice \| 第二次修改/);
  assert.equal((await service.list('workspace', bob)).length, 1);
  assert.equal((await service.list('workspace', bob, '第二次修改'))[0].matchesQuery, true);
  assert.deepEqual(await service.list('other', alice), []);
});

test('revision append rejects guests and blank content without writing, and initializes missing logs', async () => {
  const { service } = setup();
  await assert.rejects(service.appendRevision('workspace', guest, 'change'), { code: 'FORBIDDEN' });
  for (const content of ['', ' \n ', null, 123]) {
    await assert.rejects(service.appendRevision('workspace', alice, content), { code: 'INVALID_REQUEST' });
  }
  assert.deepEqual(await service.list('workspace', alice), []);
  const { item } = await service.appendRevision('workspace', alice, '<script>test</script>');
  const text = (await service.content('workspace', item.id, guest, false)).bytes.toString();
  assert.match(text, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.ok(!text.includes('创建项目'));
});

test('initializing a missing revision log never replaces a user file with the same name', async () => {
  const { service } = setup();
  await service.batch('workspace', alice, [{ action: 'create', id: 'original', kind: 'file', name: '修改记录.md', parentId: null, text: 'Existing user document' }]);
  await assert.rejects(service.appendRevision('workspace', bob, 'New change'), { code: 'DUPLICATE_NAME' });
  assert.equal((await service.list('workspace', alice)).length, 1);
  assert.equal((await service.content('workspace', 'original', alice, false)).bytes.toString(), 'Existing user document');
});

test('revision length is capped at 2000 characters and historical UTC rows display in Beijing time', async () => {
  const { k, service, tables } = setup();
  await initializeWorkspaceLibrary(k, 'workspace', alice);
  const row = tables.resources[0];
  const item = JSON.parse(String(row.metadata));
  item.text = '# 修改记录\n\n| 时间 | 人员 | 具体事项 |\n| --- | --- | --- |\n| 2026-11-23T12:05:30.000Z | Alice | 历史记录 |\n';
  row.metadata = JSON.stringify(item);
  assert.equal(formatWorkspaceLibraryRevisionTime('2026-11-23T12:05:30.000Z'), '2026-11-23 20:05:30');
  assert.equal(formatWorkspaceLibraryRevisionTime('2026-11-23T16:00:00.000Z'), '2026-11-24 00:00:00');
  assert.match((await service.content('workspace', item.id, guest, false)).bytes.toString(), /2026-11-23 20:05:30/);
  await assert.rejects(service.appendRevision('workspace', alice, '中'.repeat(WORKSPACE_LIBRARY_REVISION_MAX_CHARS + 1)), { code: 'SIZE_LIMIT' });
  await service.appendRevision('workspace', alice, '中'.repeat(WORKSPACE_LIBRARY_REVISION_MAX_CHARS));
  const preview = (await service.content('workspace', item.id, guest, false)).bytes.toString();
  assert.match(preview, /2026-11-23 20:05:30/);
  assert.ok(preview.includes('中'.repeat(WORKSPACE_LIBRARY_REVISION_MAX_CHARS)));
});

test('guests may preview but cannot download, reference or mutate materials', async () => {
  const { service } = setup();
  await service.batch('one', alice, [{ action: 'create', id: 'file', kind: 'file', name: 'brief.md', parentId: null, text: 'decision' }]);
  const item = (await service.list('one', guest))[0];
  assert.ok(Object.values(item.permissions).every(allowed => !allowed));
  assert.equal((await service.content('one', 'file', guest, false)).bytes.toString(), 'decision');
  await assert.rejects(service.content('one', 'file', guest, true), { code: 'FORBIDDEN' });
  await assert.rejects(service.batch('one', guest, [{ action: 'delete', id: 'file' }]), { code: 'FORBIDDEN' });
});

test('members can move another creator material, while rename/delete remain creator or manager operations', async () => {
  const { service } = setup();
  await service.batch('one', alice, [{ action: 'create', id: 'file', kind: 'file', name: 'brief.md', parentId: null, text: 'a' }, { action: 'create', id: 'folder', kind: 'folder', name: 'Notes', parentId: null }]);
  assert.ok((await service.batch('one', bob, [{ action: 'move', id: 'file', parentId: 'folder' }])).results[0].ok);
  for (const action of ['rename', 'delete'] as const) assert.equal((await service.batch('one', bob, [{ action, id: 'file', name: 'new.md' }])).results[0].error, 'FORBIDDEN');
  assert.ok((await service.batch('one', { ...bob, role: 'admin' }, [{ action: 'rename', id: 'file', name: 'new.md' }])).results[0].ok);
});

test('renaming a file without its suffix preserves the original format and preview bytes', async () => {
  const { service } = setup();
  await service.batch('one', alice, [{ action: 'create', id: 'file', kind: 'file', name: 'brief.md', parentId: null, text: 'Confirmed conclusion' }]);
  const result = await service.batch('one', alice, [{ action: 'rename', id: 'file', name: '更新说明' }]);
  assert.equal(result.items[0].name, '更新说明.md');
  assert.equal(result.items[0].kind, 'document');
  assert.equal((await service.content('one', 'file', alice, false)).bytes.toString(), 'Confirmed conclusion');
  const duplicate = await service.batch('one', alice, [{ action: 'create', id: 'other', kind: 'file', name: '现有说明.md', parentId: null, text: 'Existing' }, { action: 'rename', id: 'file', name: '现有说明' }]);
  assert.equal(duplicate.results[1].error, 'DUPLICATE_NAME');
  assert.equal(duplicate.items.find(item => item.id === 'file')?.name, '更新说明.md');
});

test('a failed sibling does not roll back successful operations and retries do not duplicate successful creates', async () => {
  const { service } = setup();
  const first = { action: 'create', id: 'first', kind: 'file', name: 'brief.md', parentId: null, text: 'a' } as const;
  const result = await service.batch('one', alice, [first, { ...first, id: 'duplicate', name: 'BRIEF.md' }, { ...first, id: 'last', name: 'last.md' }]);
  assert.deepEqual(result.results.map(result => result.ok), [true, false, true]);
  assert.equal(result.results[1].error, 'DUPLICATE_NAME');
  assert.ok((await service.batch('one', alice, [first])).results[0].ok);
  assert.equal((await service.list('one', alice)).length, 2);
});

test('upload count is unbounded and the combined byte limit is checked before any write', async () => {
  const { service } = setup();
  const operations = Array.from({ length: 25 }, (_, i) => ({ action: 'create', id: `file-${i}`, name: `${i}.txt`, kind: 'file', parentId: null, text: 'x' } as const));
  assert.equal((await service.batch('one', alice, operations)).results.filter(result => result.ok).length, 25);
  // Byte-count-only inputs: the limit must reject before accessing file contents or storage.
  const oversized = new Map([['a', { bytes: { length: WORKSPACE_LIBRARY_MAX_BYTES } as Buffer, mime: '' }], ['b', { bytes: Buffer.from('x'), mime: '' }]]);
  await assert.rejects(service.batch('two', alice, operations, oversized), { code: 'SIZE_LIMIT' });
  assert.deepEqual(await service.list('two', alice), []);
});

test('moving cannot create cycles and deletion removes descendants without a recoverable tombstone', async () => {
  const { service, tables } = setup();
  await service.batch('one', alice, [{ action: 'create', id: 'root', kind: 'folder', name: 'Root', parentId: null }, { action: 'create', id: 'child', kind: 'folder', name: 'Child', parentId: 'root' }, { action: 'create', id: 'file', kind: 'file', name: 'brief.md', text: 'a', parentId: 'child' }]);
  assert.equal((await service.batch('one', alice, [{ action: 'move', id: 'root', parentId: 'child' }])).results[0].error, 'INVALID_MOVE');
  assert.ok((await service.batch('one', alice, [{ action: 'delete', id: 'root' }])).results[0].ok);
  assert.deepEqual(tables.resources, []);
  await assert.rejects(service.content('one', 'file', alice, false), { code: 'NOT_FOUND' });
});

test('an owner cannot delete another creator child through a parent folder, but an administrator can', async () => {
  const { service } = setup();
  await service.batch('one', alice, [{ action: 'create', id: 'root', kind: 'folder', name: 'Root', parentId: null }]);
  await service.batch('one', bob, [{ action: 'create', id: 'child', kind: 'file', name: 'child.md', text: 'b', parentId: 'root' }]);
  assert.equal((await service.batch('one', alice, [{ action: 'delete', id: 'root' }])).results[0].error, 'FORBIDDEN');
  assert.equal((await service.list('one', alice)).length, 2);
  assert.ok((await service.batch('one', { ...alice, role: 'owner' }, [{ action: 'delete', id: 'root' }])).results[0].ok);
});
