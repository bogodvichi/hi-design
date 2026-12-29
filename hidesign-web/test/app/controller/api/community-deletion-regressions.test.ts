// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';

const nodeRequire = createRequire(import.meta.url);

type Row = Record<string, any>;
type Predicate = (row: Row) => boolean;
type DbEvent = { type: 'commit' | 'rollback' | 'removeBlob'; digest?: string };

let archiveReads = 0;
const removedBlobs: string[] = [];
let onRemoveBlob: ((digest: string) => void) | null = null;
// OA session state for the archive owner check; null means "no verified session".
let oaSessionCookie: string | null = null;
let oaVerifiedUsername: string | null = null;

const communityModule = { exports: {} };
runInNewContext(
  readFileSync(new URL('../../../../app/controller/api/community.js', import.meta.url), 'utf8'),
  {
    module: communityModule,
    Buffer,
    console,
    require(id: string) {
      if (id === 'egg') return { Controller: class {} };
      if (id === '../../utils/knex.js') return { createKnex() { throw new Error('Live database forbidden'); } };
      if (id === '../../utils/blob-store.js') {
        return {
          async exists() { return true; },
          async writeBlob() {},
          async readBlob() {
            archiveReads += 1;
            return Buffer.from('archive');
          },
          async removeBlob(digest: string) {
            removedBlobs.push(digest);
            if (onRemoveBlob) onRemoveBlob(digest);
            return true;
          },
        };
      }
      if (id === '../../utils/ids.js') return { generateShortId() { return 'generated-id'; } };
      if (id === './himind_sso') {
        return {
          normalizeUsername: (value: string) => value,
          oaSessionCookieFromRequest: () => oaSessionCookie,
          validateOASession: async (cookie: string | null, requestedUsername: string) => {
            if (!cookie || !oaVerifiedUsername || oaVerifiedUsername !== requestedUsername) {
              throw new Error('OA session identity does not match requested username');
            }
            return { username: oaVerifiedUsername };
          },
        };
      }
      if (id === 'node:crypto') return nodeRequire(id);
      throw new Error('Unexpected community module: ' + id);
    },
  },
  { filename: 'community.js' },
);

let manifestReads = 0;
const resourceModule = { exports: {} };
runInNewContext(
  readFileSync(new URL('../../../../app/controller/api/resource.js', import.meta.url), 'utf8'),
  {
    module: resourceModule,
    Buffer,
    console,
    require(id: string) {
      if (id === 'egg') return { Controller: class {} };
      if (id === '../../utils/knex.js') return { createKnex() { throw new Error('Live database forbidden'); } };
      if (id === '../../utils/blob-store.js') {
        return {
          async exists() { return true; },
          async readBlob() {
            manifestReads += 1;
            return Buffer.from(JSON.stringify({ entries: [] }));
          },
        };
      }
      if (id === 'node:crypto' || id === 'node:path') return nodeRequire(id);
      throw new Error('Unexpected resource module: ' + id);
    },
  },
  { filename: 'resource.js' },
);

const CommunityController = communityModule.exports;
const ResourceController = resourceModule.exports;
const blobStoreUtil = nodeRequire('../../../../app/utils/blob-store.js');

function hexDigest(seed: number): string {
  return seed.toString(16).padStart(64, '0');
}

function valueFor(row: Row, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(row, key)) return row[key];
  const withoutTable = key.replace(/^resource_name_registry\./, '');
  if (Object.prototype.hasOwnProperty.call(row, withoutTable)) return row[withoutTable];
  const separator = key.lastIndexOf('.');
  if (separator >= 0) {
    const shortKey = key.slice(separator + 1);
    if (Object.prototype.hasOwnProperty.call(row, shortKey)) return row[shortKey];
  }
  return undefined;
}

function compareValues(left: unknown, right: unknown): number {
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  const isDate = (value: unknown) => Object.prototype.toString.call(value) === '[object Date]';
  const normalizedLeft = isDate(left) ? new Date(left as any).getTime() : left;
  const normalizedRight = isDate(right) ? new Date(right as any).getTime() : right;
  if (typeof normalizedLeft === 'number' && typeof normalizedRight === 'number') {
    return normalizedLeft - normalizedRight;
  }
  return String(normalizedLeft).localeCompare(String(normalizedRight));
}

function tableQuery(rows: Row[]) {
  const conditions: Predicate[] = [];
  const orderings: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
  let joinResources = false;
  let requireLiveResource = false;
  const matching = () => {
    const result = rows.filter((row) => {
      if (joinResources && requireLiveResource && row['r.deleted_at'] != null) return false;
      return conditions.every((condition) => condition(row));
    });
    if (orderings.length > 0) {
      result.sort((left, right) => {
        for (const ordering of orderings) {
          const comparison = compareValues(valueFor(left, ordering.field), valueFor(right, ordering.field));
          if (comparison !== 0) return ordering.direction === 'desc' ? -comparison : comparison;
        }
        return 0;
      });
    }
    return result;
  };
  const query = {
    join() {
      joinResources = true;
      return query;
    },
    leftJoin() {
      joinResources = true;
      return query;
    },
    where(first: unknown, second?: unknown) {
      if (first && typeof first === 'object') {
        for (const [key, value] of Object.entries(first as Row)) {
          conditions.push((row) => valueFor(row, key) === value);
        }
      } else {
        conditions.push((row) => valueFor(row, String(first)) === second);
      }
      return query;
    },
    whereIn(field: string, values: unknown[]) {
      conditions.push((row) => values.includes(valueFor(row, field)));
      return query;
    },
    whereNull(field: string) {
      if (field === 'r.deleted_at') requireLiveResource = true;
      else conditions.push((row) => valueFor(row, field) == null);
      return query;
    },
    whereRaw(predicate: Predicate | string, values: unknown[] = []) {
      if (typeof predicate === 'function') {
        conditions.push(predicate);
      } else if (predicate === 'cp.tags @> ARRAY[?]') {
        conditions.push((row) => Array.isArray(row.tags) && row.tags.includes(values[0]));
      } else {
        throw new Error('Unsupported whereRaw in table mock: ' + predicate);
      }
      return query;
    },
    orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
      orderings.push({ field, direction });
      return query;
    },
    select() {
      return query;
    },
    async first() {
      return matching()[0];
    },
    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
      return Promise.resolve(matching()).then(resolve, reject);
    },
  };
  return query;
}

function joinedCommunityRow(
  name: string,
  status: string,
  deletedAt: Date | null,
  publisher = 'alice',
): Row {
  return {
    id: `${name}-id`,
    name,
    status,
    deleted_at: deletedAt,
    title: name,
    publisher_username: publisher,
    archive_digest: 'a'.repeat(64),
    'cp.id': `${name}-id`,
    'cp.name': name,
    'cp.status': status,
    'cp.deleted_at': deletedAt,
    'cp.publisher_username': publisher,
    'cpv.version': '1.0.0',
    'cpv.yanked': false,
  };
}

function makeCommunityDb(rows: Row[], statsRows: Row[] = []) {
  return (table: string) => {
    if (table === 'community_resource_stats') return tableQuery(statsRows);
    return tableQuery(rows);
  };
}

function cloneRow(row: Row): Row {
  const copy: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (Object.prototype.toString.call(value) === '[object Date]') copy[key] = new Date(value);
    else if (Array.isArray(value)) copy[key] = [...value];
    else copy[key] = value;
  }
  return copy;
}

function cloneState(state: Record<string, Row[]>): Record<string, Row[]> {
  return Object.fromEntries(
    Object.entries(state).map(([table, rows]) => [table, rows.map(cloneRow)]),
  );
}

function replaceState(target: Record<string, Row[]>, next: Record<string, Row[]>) {
  for (const key of Object.keys(target)) delete target[key];
  for (const [key, rows] of Object.entries(next)) target[key] = rows;
}

function rawPredicate(sql: string, values: unknown[]): Predicate {
  if (sql === 'name = ? AND deleted_at IS NULL') {
    return (row) => row.name === values[0] && row.deleted_at == null;
  }
  if (sql === '? = ANY(missing_digests)') {
    return (row) => Array.isArray(row.missing_digests) && row.missing_digests.includes(values[0]);
  }
  throw new Error('Unsupported whereRaw in state mock: ' + sql);
}

function makeStateDb(initial: Record<string, Row[]> = {}) {
  const state: Record<string, Row[]> = Object.fromEntries(
    Object.entries(initial).map(([table, rows]) => [table, rows.map(cloneRow)]),
  );
  const events: DbEvent[] = [];

  function createExecutor(getState: () => Record<string, Row[]>) {
    const db: any = (tableName: string) => {
      const baseName = tableName.split(/\s+as\s+/i)[0];
      const rows = getState()[baseName] ||= [];
      let groups: Predicate[][] = [[]];
      const orderings: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
      let operation: { type: 'insert'; rows: Row[] } | { type: 'update'; values: Row } | { type: 'del' } | null = null;

      const addPredicate = (predicate: Predicate, union = false) => {
        if (union) groups.push([predicate]);
        else groups[groups.length - 1].push(predicate);
      };
      const addFieldPredicate = (field: string, value: unknown, union = false) => {
        addPredicate((row) => valueFor(row, field) === value, union);
      };
      const addObjectPredicates = (values: Row, union = false) => {
        const entries = Object.entries(values);
        entries.forEach(([field, value], index) => {
          addFieldPredicate(field, value, union && index === 0);
        });
      };
      const matching = () => {
        const result = rows.filter((row) => (
          groups.some((group) => group.every((predicate) => predicate(row)))
        ));
        if (orderings.length > 0) {
          result.sort((left, right) => {
            for (const ordering of orderings) {
              const comparison = compareValues(valueFor(left, ordering.field), valueFor(right, ordering.field));
              if (comparison !== 0) return ordering.direction === 'desc' ? -comparison : comparison;
            }
            return 0;
          });
        }
        return result;
      };
      const execute = () => {
        const matched = matching();
        if (!operation) return matched;
        if (operation.type === 'insert') {
          rows.push(...operation.rows.map(cloneRow));
          return operation.rows;
        }
        if (operation.type === 'update') {
          for (const row of matched) Object.assign(row, operation.values);
          return matched.length;
        }
        const removing = new Set(matched);
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (removing.has(rows[index])) rows.splice(index, 1);
        }
        return matched.length;
      };

      const query: any = {
        where(field: unknown, value?: unknown) {
          if (field && typeof field === 'object') addObjectPredicates(field as Row);
          else addFieldPredicate(String(field), value);
          return query;
        },
        orWhere(field: unknown, value?: unknown) {
          if (field && typeof field === 'object') addObjectPredicates(field as Row, true);
          else addFieldPredicate(String(field), value, true);
          return query;
        },
        whereNull(field: string) {
          addPredicate((row) => valueFor(row, field) == null);
          return query;
        },
        whereNotNull(field: string) {
          addPredicate((row) => valueFor(row, field) != null);
          return query;
        },
        whereRaw(sql: string, values: unknown[] = []) {
          addPredicate(rawPredicate(sql, values));
          return query;
        },
        orWhereRaw(sql: string, values: unknown[] = []) {
          addPredicate(rawPredicate(sql, values), true);
          return query;
        },
        whereIn(field: string, values: unknown[]) {
          addPredicate((row) => values.includes(valueFor(row, field)));
          return query;
        },
        orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
          orderings.push({ field, direction });
          return query;
        },
        forUpdate() {
          return query;
        },
        select() {
          return query;
        },
        insert(values: Row | Row[]) {
          operation = { type: 'insert', rows: Array.isArray(values) ? values : [values] };
          return query;
        },
        update(values: Row) {
          operation = { type: 'update', values: { ...values } };
          return query;
        },
        del() {
          operation = { type: 'del' };
          return query;
        },
        async first() {
          const result = execute();
          return Array.isArray(result) ? result[0] : undefined;
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          try {
            return Promise.resolve(execute()).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return query;
    };

    db.transaction = async (callback: (trx: any) => unknown) => {
      const target = getState();
      const working = cloneState(target);
      const trx = createExecutor(() => working);
      try {
        const result = await callback(trx);
        replaceState(target, working);
        events.push({ type: 'commit' });
        return result;
      } catch (error) {
        events.push({ type: 'rollback' });
        throw error;
      }
    };
    return db;
  }

  const db = createExecutor(() => state);
  return { db, state, events };
}

function controllerFor(db: any, options: {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
} = {}) {
  const ctrl: any = new CommunityController();
  const responseHeaders: Record<string, string> = {};
  ctrl.app = { config: { community: { publicApiBase: 'https://community.test' } } };
  ctrl.ctx = {
    params: options.params || {},
    query: options.query || {},
    request: { body: options.body || {} },
    origin: 'https://community.test',
    set(field: string, value: string) { responseHeaders[field] = value; },
    headers: responseHeaders,
    logger: {
      error(_message: string, error: unknown) { throw error; },
      warn() {},
    },
  };
  ctrl.getKnex = () => db;
  return ctrl;
}

function makeResourceDb(resource: Row) {
  const resourceId = String(resource.id);
  const tables: Record<string, Row[]> = {
    resource_name_registry_state: [{ id: 'global', ready: true }],
    resource_name_registry: [{
      resource_id: resourceId,
      kind: 'mcp',
      normalized_name: 'memory',
      'r.deleted_at': resource.deleted_at,
      resource,
    }],
    'resource_refs as rr': [{
      'rr.resource_id': resourceId,
      'rr.ref': 'published',
      'rv.id': 'version-id',
      'rv.version': 1,
      'rv.manifest_digest': 'b'.repeat(64),
      'r.id': resourceId,
      'r.deleted_at': resource.deleted_at,
      version: 1,
      version_id: 'version-id',
      manifest_digest: 'b'.repeat(64),
    }],
    resource_version_blobs: [],
  };
  return (table: string) => tableQuery(tables[table] ?? []);
}

async function callResource(
  operation: 'check' | 'head' | 'materialize',
  resource: Row,
) {
  const ctrl: any = new ResourceController();
  const db = makeResourceDb(resource);
  ctrl.ctx = {
    params: { workspaceId: 'personal', resourceId: String(resource.id), ref: 'published' },
    query: { kind: 'mcp', name: 'memory' },
    request: { body: { ref: 'published' } },
    state: { user: { username: 'alice' } },
    logger: {
      error(_message: string, error: unknown) { throw error; },
      warn() {},
    },
  };
  ctrl.getKnex = () => db;
  await ctrl[operation]();
  return ctrl.ctx;
}

test('marketplace hides unpublished and soft-deleted records publicly but includes all owner states', async () => {
  const deletedAt = new Date('2026-01-02T03:04:05.000Z');
  const rows = [
    joinedCommunityRow('published-plugin', 'published', null),
    joinedCommunityRow('unlisted-plugin', 'unlisted', null),
    joinedCommunityRow('yanked-plugin', 'yanked', null),
    joinedCommunityRow('deleted-plugin', 'published', deletedAt),
    joinedCommunityRow('foreign-plugin', 'unlisted', null, 'bob'),
  ];
  const db = makeCommunityDb(rows);

  const publicCtrl = controllerFor(db);
  await publicCtrl.marketplace();
  assert.equal(publicCtrl.ctx.body.code, 0);
  assert.deepEqual(
    publicCtrl.ctx.body.data.plugins.map((plugin: Row) => plugin.name),
    ['published-plugin'],
  );
  assert.equal(publicCtrl.ctx.body.data.plugins[0].status, 'published');
  assert.equal(publicCtrl.ctx.body.data.plugins[0].deletedAt, null);

  for (const query of [
    { username: 'alice' },
    { publisher_username: 'alice' },
  ]) {
    const ownerCtrl = controllerFor(db, { query });
    await ownerCtrl.marketplace();
    assert.equal(ownerCtrl.ctx.body.code, 0);
    const entries = ownerCtrl.ctx.body.data.plugins as Row[];
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    assert.deepEqual(
      entries.map((entry) => entry.name).sort(),
      ['deleted-plugin', 'published-plugin', 'unlisted-plugin', 'yanked-plugin'],
    );
    assert.equal(byName.get('unlisted-plugin')?.status, 'unlisted');
    assert.equal(byName.get('yanked-plugin')?.status, 'yanked');
    assert.equal(byName.get('deleted-plugin')?.status, 'published');
    assert.equal(byName.get('deleted-plugin')?.deletedAt, deletedAt.toISOString());
    for (const name of ['published-plugin', 'unlisted-plugin', 'yanked-plugin']) {
      assert.equal(byName.get(name)?.deletedAt, null);
    }
  }
});

test('community detail and archive expose only active published publications', async () => {
  const rows = [
    joinedCommunityRow('unlisted-plugin', 'unlisted', null),
    joinedCommunityRow('yanked-plugin', 'yanked', null),
    joinedCommunityRow('deleted-plugin', 'published', new Date('2026-01-01T00:00:00Z')),
    joinedCommunityRow('published-plugin', 'published', null),
  ];
  const db = makeCommunityDb(rows);

  for (const name of ['unlisted-plugin', 'yanked-plugin', 'deleted-plugin']) {
    const detail = controllerFor(db, { params: { name } });
    await detail.detail();
    assert.equal(detail.ctx.body.code, -1);
    assert.equal(detail.ctx.body.error, 'Plugin not found');
  }
  const publishedDetail = controllerFor(db, { params: { name: 'published-plugin' } });
  await publishedDetail.detail();
  assert.equal(publishedDetail.ctx.body.code, 0);
  assert.equal(publishedDetail.ctx.body.data.name, 'published-plugin');
  assert.equal(publishedDetail.ctx.body.data.status, 'published');
  assert.equal(publishedDetail.ctx.body.data.deletedAt, null);

  archiveReads = 0;
  for (const name of ['unlisted-plugin', 'yanked-plugin', 'deleted-plugin']) {
    const archive = controllerFor(db, { params: { name, version: '1.0.0' } });
    await archive.downloadArchive();
    assert.equal(archive.ctx.status, 404);
    assert.equal(archive.ctx.body.error, 'not_found');
  }
  assert.equal(archiveReads, 0);

  const publishedArchive = controllerFor(db, {
    params: { name: 'published-plugin', version: '1.0.0' },
  });
  await publishedArchive.downloadArchive();
  assert.equal(publishedArchive.ctx.status, undefined);
  assert.equal(publishedArchive.ctx.headers['content-type'], 'application/octet-stream');
  assert.equal(archiveReads, 1);
});

test('archive download of a soft-deleted publication is limited to its publisher', async () => {
  const rows = [
    joinedCommunityRow('deleted-plugin', 'published', new Date('2026-01-01T00:00:00Z'), 'alice'),
    joinedCommunityRow('unlisted-plugin', 'unlisted', new Date('2026-01-01T00:00:00Z'), 'alice'),
    joinedCommunityRow('yanked-plugin', 'published', new Date('2026-01-01T00:00:00Z'), 'alice'),
  ];
  rows[2]!['cpv.yanked'] = true;
  const db = makeCommunityDb(rows);
  const archiveFor = (name: string) => controllerFor(db, { params: { name, version: '1.0.0' } });

  try {
    archiveReads = 0;
    // Without a session the withdrawn archive stays private, as before.
    oaSessionCookie = null;
    oaVerifiedUsername = null;
    const anonymous = archiveFor('deleted-plugin');
    await anonymous.downloadArchive();
    assert.equal(anonymous.ctx.status, 404);
    assert.equal(anonymous.ctx.body.error, 'not_found');

    // Another signed-in user is still refused.
    oaSessionCookie = 'oa=session';
    oaVerifiedUsername = 'bob';
    const otherUser = archiveFor('deleted-plugin');
    await otherUser.downloadArchive();
    assert.equal(otherUser.ctx.status, 404);
    assert.equal(otherUser.ctx.body.error, 'not_found');
    assert.equal(archiveReads, 0);

    // The publisher can keep previewing the withdrawn version.
    oaVerifiedUsername = 'alice';
    const owner = archiveFor('deleted-plugin');
    await owner.downloadArchive();
    assert.equal(owner.ctx.status, undefined);
    assert.equal(owner.ctx.headers['content-type'], 'application/octet-stream');
    assert.equal(archiveReads, 1);

    // Owner access does not widen unlisted or yanked versions.
    for (const name of ['unlisted-plugin', 'yanked-plugin']) {
      const refused = archiveFor(name);
      await refused.downloadArchive();
      assert.equal(refused.ctx.status, 404);
      assert.equal(refused.ctx.body.error, 'not_found');
    }
    assert.equal(archiveReads, 1);
  } finally {
    oaSessionCookie = null;
    oaVerifiedUsername = null;
  }
});

test('soft-deleted MCP registry claims no longer reserve the name', async () => {
  const deleted = await callResource('check', {
    id: 'deleted-mcp',
    deleted_at: new Date('2026-01-01T00:00:00Z'),
  });
  assert.equal(deleted.body.exists, false);

  const active = await callResource('check', {
    id: 'active-mcp',
    deleted_at: null,
  });
  assert.equal(active.body.exists, true);
});

test('resource head and materialize return 404 after the resource is soft-deleted', async () => {
  const deletedResource = {
    id: 'deleted-mcp',
    deleted_at: new Date('2026-01-01T00:00:00Z'),
  };
  manifestReads = 0;
  const deletedHead = await callResource('head', deletedResource);
  assert.equal(deletedHead.status, 404);
  assert.equal(deletedHead.body.error, 'not_found');
  const deletedMaterialize = await callResource('materialize', deletedResource);
  assert.equal(deletedMaterialize.status, 404);
  assert.equal(deletedMaterialize.body.error, 'not_found');
  assert.equal(manifestReads, 0);

  const activeResource = { id: 'active-mcp', deleted_at: null };
  const activeHead = await callResource('head', activeResource);
  assert.equal(activeHead.status, undefined);
  assert.equal(activeHead.body.version, 1);
  assert.equal(activeHead.body.versionId, 'version-id');
  const activeMaterialize = await callResource('materialize', activeResource);
  assert.equal(activeMaterialize.status, undefined);
  assert.equal(activeMaterialize.body.version, 1);
  assert.equal(JSON.stringify(activeMaterialize.body.manifest), '{"entries":[]}');
  assert.equal(manifestReads, 1);
});

test('soft delete sets deleted_at, returns ISO deletedAt, is idempotent, and rejects non-owners', async () => {
  const { db, state, events } = makeStateDb({
    community_plugins: [{
      id: 'plugin-1',
      name: 'delete-plugin',
      status: 'published',
      deleted_at: null,
      publisher_username: 'alice',
      cover_digest: null,
      updated_at: new Date('2026-01-01T00:00:00Z'),
    }],
  });
  removedBlobs.length = 0;

  const foreignDelete = controllerFor(db, {
    params: { name: 'delete-plugin' },
    query: { username: 'bob' },
  });
  await foreignDelete.remove();
  assert.equal(foreignDelete.ctx.body.code, -1);
  assert.equal(foreignDelete.ctx.body.error, 'Plugin not found');
  assert.equal(state.community_plugins[0].deleted_at, null);

  const firstDelete = controllerFor(db, {
    params: { name: 'delete-plugin' },
    query: { publisherUsername: 'alice' },
  });
  await firstDelete.remove();
  assert.equal(firstDelete.ctx.body.code, 0);
  assert.equal(firstDelete.ctx.body.data.deleted, true);
  const deletedAt = state.community_plugins[0].deleted_at;
  assert.ok(Number.isFinite(new Date(deletedAt).getTime()));
  assert.equal(firstDelete.ctx.body.data.deletedAt, new Date(deletedAt).toISOString());
  assert.equal(state.community_plugins.length, 1);
  assert.equal(state.community_plugins[0].status, 'published');

  const repeatedDelete = controllerFor(db, {
    params: { name: 'delete-plugin' },
    query: { username: 'alice' },
  });
  await repeatedDelete.remove();
  assert.equal(repeatedDelete.ctx.body.code, 0);
  assert.equal(repeatedDelete.ctx.body.data.alreadyDeleted, true);
  assert.equal(repeatedDelete.ctx.body.data.deletedAt, new Date(deletedAt).toISOString());

  const foreignRepeat = controllerFor(db, {
    params: { name: 'delete-plugin' },
    query: { publisherUsername: 'bob' },
  });
  await foreignRepeat.remove();
  assert.equal(foreignRepeat.ctx.body.code, -1);
  assert.equal(foreignRepeat.ctx.body.error, 'Plugin not found');
  assert.deepEqual(events, []);
  assert.deepEqual(removedBlobs, []);
});

test('permanent delete removes owned rows and statistics, retains referenced blobs, and removes disk files after commit', async () => {
  const digests = Array.from({ length: 13 }, (_, index) => hexDigest(index + 1));
  const [
    pluginCover,
    externalManifest,
    externalArchive,
    profileAvatar,
    pendingManifest,
    pendingMissing,
    resourceManifest,
    resourceBlob,
    shareHtml,
    workspaceBlob,
    teamCover,
    unreferencedArchive,
    unreferencedManifest,
  ] = digests;
  const { db, state, events } = makeStateDb({
    community_plugins: [
      {
        id: 'owned-plugin',
        name: 'shared-plugin',
        publisher_username: 'alice',
        status: 'published',
        deleted_at: null,
        cover_digest: pluginCover,
        current_version_id: 'v1',
      },
      {
        id: 'other-plugin',
        name: 'other-plugin',
        publisher_username: 'bob',
        status: 'published',
        deleted_at: null,
        cover_digest: pluginCover,
        current_version_id: 'external-v1',
      },
    ],
    community_plugin_versions: [
      { id: 'v1', plugin_id: 'owned-plugin', version: '1', archive_digest: digests[1], manifest_digest: digests[2] },
      { id: 'v2', plugin_id: 'owned-plugin', version: '2', archive_digest: digests[3], manifest_digest: digests[4] },
      { id: 'v3', plugin_id: 'owned-plugin', version: '3', archive_digest: digests[5], manifest_digest: digests[6] },
      { id: 'v4', plugin_id: 'owned-plugin', version: '4', archive_digest: digests[7], manifest_digest: digests[8] },
      { id: 'v5', plugin_id: 'owned-plugin', version: '5', archive_digest: digests[9], manifest_digest: digests[10] },
      { id: 'v6', plugin_id: 'owned-plugin', version: '6', archive_digest: unreferencedArchive, manifest_digest: unreferencedManifest },
      { id: 'external-v1', plugin_id: 'other-plugin', version: '1', archive_digest: externalArchive, manifest_digest: externalManifest },
    ],
    community_publisher_profiles: [{ username: 'bob', avatar_digest: profileAvatar }],
    pending_version_uploads: [
      { id: 'pending-1', manifest_digest: pendingManifest, missing_digests: [] },
      { id: 'pending-2', manifest_digest: pluginCover, missing_digests: [pendingMissing] },
    ],
    resource_versions: [{ id: 'rv-1', manifest_digest: resourceManifest }],
    resource_version_blobs: [{ version_id: 'rv-1', digest: resourceBlob }],
    share_links: [{ id: 'share-1', html_digest: shareHtml }],
    workspace_blob_refs: [{ workspace_id: 'ws-1', digest: workspaceBlob }],
    team_projects: [{ id: 'team-1', cover_digest: teamCover }],
    community_resource_stats: [
      { resource_type: 'project', resource_id: 'shared-plugin', preview_count: 4 },
      { resource_type: 'skill', resource_id: 'shared-plugin', preview_count: 2 },
    ],
    community_resource_actor_stats: [
      { resource_type: 'project', resource_id: 'shared-plugin', actor_key: 'alice' },
      { resource_type: 'project', resource_id: 'other-plugin', actor_key: 'bob' },
    ],
    blobs: digests.map((digest) => ({ digest, size: 1, storage_path: `blob/${digest}` })),
  });

  removedBlobs.length = 0;
  onRemoveBlob = (digest) => events.push({ type: 'removeBlob', digest });
  try {
    const ctrl = controllerFor(db, {
      params: { name: 'shared-plugin' },
      query: { publisherUsername: 'alice', permanent: 'true' },
    });
    await ctrl.remove();
    assert.equal(ctrl.ctx.body.code, 0);
    assert.equal(ctrl.ctx.body.data.deleted, true);
  } finally {
    onRemoveBlob = null;
  }

  assert.deepEqual(state.community_plugins.map((row) => row.id), ['other-plugin']);
  assert.deepEqual(
    state.community_plugin_versions.map((row) => row.id),
    ['external-v1'],
  );
  assert.equal(
    state.community_resource_stats.some((row) => (
      row.resource_type === 'project' && row.resource_id === 'shared-plugin'
    )),
    false,
  );
  assert.equal(
    state.community_resource_stats.some((row) => (
      row.resource_type === 'skill' && row.resource_id === 'shared-plugin'
    )),
    true,
  );
  assert.equal(
    state.community_resource_actor_stats.some((row) => (
      row.resource_type === 'project' && row.resource_id === 'shared-plugin'
    )),
    false,
  );
  assert.equal(state.community_resource_actor_stats.length, 1);

  const remainingBlobs = new Set(state.blobs.map((row) => row.digest));
  for (const digest of digests.slice(0, 11)) {
    assert.equal(remainingBlobs.has(digest), true, `referenced blob ${digest} must remain`);
  }
  assert.equal(remainingBlobs.has(unreferencedArchive), false);
  assert.equal(remainingBlobs.has(unreferencedManifest), false);
  assert.deepEqual([...removedBlobs].sort(), [unreferencedArchive, unreferencedManifest].sort());

  const commitIndex = events.findIndex((event) => event.type === 'commit');
  assert.ok(commitIndex >= 0, 'transaction must commit');
  const removeEvents = events.filter((event) => event.type === 'removeBlob');
  assert.equal(removeEvents.length, 2);
  for (const event of removeEvents) {
    assert.ok(events.indexOf(event) > commitIndex, 'blob removal must run after commit');
  }
});

test('permanent delete reports success when post-commit blob cleanup fails', async () => {
  const digests = Array.from({ length: 3 }, (_, index) => hexDigest(index + 201));
  const [coverDigest, firstArchiveDigest, secondArchiveDigest] = digests;
  const { db, state } = makeStateDb({
    community_plugins: [{
      id: 'cleanup-plugin',
      name: 'cleanup-plugin',
      publisher_username: 'alice',
      status: 'published',
      deleted_at: null,
      cover_digest: coverDigest,
      current_version_id: 'v1',
    }],
    community_plugin_versions: [
      {
        id: 'v1',
        plugin_id: 'cleanup-plugin',
        version: '1.0.0',
        archive_digest: firstArchiveDigest,
      },
      {
        id: 'v2',
        plugin_id: 'cleanup-plugin',
        version: '2.0.0',
        archive_digest: secondArchiveDigest,
      },
    ],
    blobs: digests.map((digest) => ({ digest, size: 1 })),
  });
  const ctrl = controllerFor(db, {
    params: { name: 'cleanup-plugin' },
    query: { publisherUsername: 'alice', permanent: 'true' },
  });
  const loggedErrors: unknown[][] = [];
  ctrl.ctx.logger.error = (...args: unknown[]) => loggedErrors.push(args);
  removedBlobs.length = 0;
  onRemoveBlob = (digest) => {
    if (digest === firstArchiveDigest) throw new Error('disk unavailable');
  };
  try {
    await ctrl.remove();
  } finally {
    onRemoveBlob = null;
  }

  assert.equal(ctrl.ctx.body.code, 0);
  assert.equal(ctrl.ctx.body.data.deleted, true);
  assert.equal(state.community_plugins.length, 0);
  assert.equal(state.community_plugin_versions.length, 0);
  assert.equal(state.blobs.length, 0);
  assert.deepEqual([...removedBlobs].sort(), [...digests].sort());
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0][1], firstArchiveDigest);
  assert.equal(String(loggedErrors[0][2]), 'Error: disk unavailable');
});

test('permanent delete is idempotent only when no same-name foreign record exists', async () => {
  removedBlobs.length = 0;
  const foreign = makeStateDb({
    community_plugins: [{
      id: 'foreign-tombstone',
      name: 'claimed-name',
      publisher_username: 'bob',
      status: 'published',
      deleted_at: new Date('2026-01-01T00:00:00Z'),
      cover_digest: null,
    }],
  });
  const denied = controllerFor(foreign.db, {
    params: { name: 'claimed-name' },
    query: { publisherUsername: 'alice', permanent: 'true' },
  });
  await denied.remove();
  assert.equal(denied.ctx.body.code, -1);
  assert.equal(denied.ctx.body.error, 'Plugin not found');
  assert.equal(foreign.state.community_plugins.length, 1);
  assert.deepEqual(foreign.events, []);

  const ownerDelete = controllerFor(foreign.db, {
    params: { name: 'claimed-name' },
    query: { publisherUsername: 'bob', permanent: 'true' },
  });
  await ownerDelete.remove();
  assert.equal(ownerDelete.ctx.body.code, 0);
  assert.equal(foreign.state.community_plugins.length, 0);

  const repeated = controllerFor(foreign.db, {
    params: { name: 'claimed-name' },
    query: { publisherUsername: 'bob', permanent: '1' },
  });
  await repeated.remove();
  assert.equal(repeated.ctx.body.code, 0);
  assert.equal(repeated.ctx.body.data.alreadyDeleted, true);

  const empty = makeStateDb();
  const missing = controllerFor(empty.db, {
    params: { name: 'never-existed' },
    query: { publisherUsername: 'alice', permanent: '1' },
  });
  await missing.remove();
  assert.equal(missing.ctx.body.code, 0);
  assert.equal(missing.ctx.body.data.alreadyDeleted, true);
});

test('publishing restores the same plugin id and only the owner can add or reuse versions', async () => {
  const firstDigest = hexDigest(101);
  const secondDigest = hexDigest(102);
  const thirdDigest = hexDigest(103);
  const { db, state } = makeStateDb({
    community_plugins: [{
      id: 'plugin-original',
      name: 'restore-plugin',
      status: 'yanked',
      deleted_at: new Date('2026-01-01T00:00:00Z'),
      publisher_username: 'alice',
      current_version_id: 'version-1',
      updated_at: new Date('2026-01-01T00:00:00Z'),
    }],
    community_plugin_versions: [{
      id: 'version-1',
      plugin_id: 'plugin-original',
      version: '1.0.0',
      archive_digest: firstDigest,
    }],
    blobs: [
      { digest: firstDigest, size: 10 },
      { digest: secondDigest, size: 20 },
      { digest: thirdDigest, size: 30 },
    ],
  });

  const foreignRecovery = controllerFor(db, {
    body: {
      name: 'restore-plugin',
      version: '2.0.0',
      archiveDigest: secondDigest,
      publisherUsername: 'bob',
    },
  });
  await foreignRecovery.publish();
  assert.equal(foreignRecovery.ctx.body.code, -1);
  assert.equal(foreignRecovery.ctx.body.error, 'Only the original publisher can publish new versions');
  assert.equal(state.community_plugins.length, 1);
  assert.equal(state.community_plugin_versions.length, 1);
  assert.ok(Number.isFinite(new Date(state.community_plugins[0].deleted_at).getTime()));

  const nextVersion = controllerFor(db, {
    body: {
      name: 'restore-plugin',
      version: '2.0.0',
      archiveDigest: secondDigest,
      publisherUsername: 'alice',
    },
  });
  await nextVersion.publish();
  assert.equal(nextVersion.ctx.body.code, 0);
  assert.equal(nextVersion.ctx.body.data.pluginId, 'plugin-original');
  assert.equal(state.community_plugins.length, 1);
  assert.equal(state.community_plugins[0].status, 'published');
  assert.equal(state.community_plugins[0].deleted_at, null);
  assert.equal(state.community_plugin_versions.length, 2);
  const secondVersionId = nextVersion.ctx.body.data.versionId;
  assert.equal(state.community_plugins[0].current_version_id, secondVersionId);

  const foreignActiveVersion = controllerFor(db, {
    body: {
      name: 'restore-plugin',
      version: '3.0.0',
      archiveDigest: thirdDigest,
      publisherUsername: 'bob',
    },
  });
  await foreignActiveVersion.publish();
  assert.equal(foreignActiveVersion.ctx.body.code, -1);
  assert.equal(foreignActiveVersion.ctx.body.error, 'Only the original publisher can publish new versions');
  assert.equal(state.community_plugin_versions.length, 2);

  state.community_plugins[0].deleted_at = new Date('2026-02-01T00:00:00Z');
  const duplicateVersion = controllerFor(db, {
    body: {
      name: 'restore-plugin',
      version: '1.0.0',
      archiveDigest: firstDigest,
      publisherUsername: 'alice',
    },
  });
  await duplicateVersion.publish();
  assert.equal(duplicateVersion.ctx.body.code, 0);
  assert.equal(duplicateVersion.ctx.body.data.pluginId, 'plugin-original');
  assert.equal(duplicateVersion.ctx.body.data.versionId, 'version-1');
  assert.equal(state.community_plugins[0].deleted_at, null);
  assert.equal(state.community_plugins[0].status, 'published');
  assert.equal(state.community_plugins[0].current_version_id, secondVersionId);
  assert.equal(state.community_plugin_versions.length, 2);

  state.community_plugins[0].deleted_at = new Date('2026-03-01T00:00:00Z');
  const conflictingDigest = controllerFor(db, {
    body: {
      name: 'restore-plugin',
      version: '1.0.0',
      archiveDigest: secondDigest,
      publisherUsername: 'alice',
    },
  });
  await conflictingDigest.publish();
  assert.equal(conflictingDigest.ctx.body.code, -1);
  assert.equal(conflictingDigest.ctx.body.error, 'Version 1.0.0 already exists');
  assert.ok(Number.isFinite(new Date(state.community_plugins[0].deleted_at).getTime()));
  assert.equal(state.community_plugin_versions.length, 2);
});

test('blob-store removeBlob rejects unsafe digests and treats a missing valid blob as removed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'hdw-blob-delete-'));
  const blobDir = path.join(root, 'blobs');
  const outside = path.join(root, 'outside.txt');
  await mkdir(blobDir);
  await writeFile(outside, 'keep');
  blobStoreUtil.init(blobDir);
  try {
    const bytes = Buffer.from('valid blob');
    const validDigest = createHash('sha256').update(bytes).digest('hex');
    await blobStoreUtil.writeBlob(validDigest, bytes);

    assert.equal(await blobStoreUtil.removeBlob('../outside.txt'), false);
    assert.equal(await blobStoreUtil.removeBlob('a'.repeat(63)), false);
    assert.equal(await readFile(outside, 'utf8'), 'keep');

    assert.equal(await blobStoreUtil.removeBlob(validDigest), true);
    assert.equal(await blobStoreUtil.exists(validDigest), false);
    assert.equal(await blobStoreUtil.removeBlob(validDigest), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
