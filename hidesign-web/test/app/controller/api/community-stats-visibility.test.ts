// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const controllerModule = { exports: {} };
runInNewContext(
  readFileSync(new URL('../../../../app/controller/api/community_stats.js', import.meta.url), 'utf8'),
  {
    module: controllerModule,
    console,
    require(id: string) {
      if (id === 'egg') return { Controller: class {} };
      if (id === '../../utils/knex.js') return { createKnex() { throw new Error('Live database forbidden'); } };
      throw new Error('Unexpected stats module: ' + id);
    },
  },
  { filename: 'community_stats.js' },
);

const StatsController = controllerModule.exports;

type Row = Record<string, any>;
type State = Record<string, Row[]>;

function likeMatches(value: unknown, pattern: string): boolean {
  if (typeof value !== 'string') return false;
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/%/g, '.*').replace(/_/g, '.')}$`).test(value);
}

function makeDb(initial: State) {
  const state: State = Object.fromEntries(
    Object.entries(initial).map(([table, rows]) => [table, rows.map(row => ({ ...row }))]),
  );
  state.community_resource_stats ||= [];
  state.community_resource_actor_stats ||= [];

  function table(name: string) {
    const conditions = [];
    let inserted: Row | null = null;
    let update: Row | null = null;
    let ignoreConflict = false;

    const matching = () => (state[name] || []).filter(row => conditions.every(condition => condition(row)));
    const applyUpdate = (row: Row, changes: Row) => {
      for (const [key, value] of Object.entries(changes)) {
        row[key] = value && typeof value === 'object' && '__increment' in value
          ? Number(row[key] || 0) + 1
          : value;
      }
    };

    const query = {
      where(field: unknown, value?: unknown) {
        if (field && typeof field === 'object') {
          for (const [key, expected] of Object.entries(field)) {
            conditions.push(row => row[key] === expected);
          }
        } else {
          conditions.push(row => row[String(field)] === value);
        }
        return query;
      },
      whereIn(field: string | string[], values: unknown[]) {
        if (Array.isArray(field)) {
          conditions.push(row => values.some(value => field.every((key, index) => row[key] === value[index])));
        } else {
          conditions.push(row => values.includes(row[field]));
        }
        return query;
      },
      whereNull(field: string) {
        conditions.push(row => row[field] == null);
        return query;
      },
      whereNotNull(field: string) {
        conditions.push(row => row[field] != null);
        return query;
      },
      forUpdate() {
        return query;
      },
      whereRaw(sql: string, values: unknown[]) {
        if (sql.includes('scope = ? OR scope LIKE ?')) {
          const [literal, pattern] = values;
          conditions.push(row => row.scope === literal || likeMatches(row.scope, String(pattern)));
        } else {
          throw new Error('Unsupported whereRaw in mock: ' + sql);
        }
        return query;
      },
      select() { return query; },
      insert(row: Row) {
        inserted = { ...row };
        return query;
      },
      onConflict() { return query; },
      ignore() {
        ignoreConflict = true;
        return query;
      },
      update(changes: Row) {
        update = { ...changes };
        return query;
      },
      async first() { return matching()[0]; },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        try {
          if (inserted) {
            const conflict = name === 'community_resource_stats'
              ? state[name].some(row => row.resource_type === inserted.resource_type && row.resource_id === inserted.resource_id)
              : name === 'community_resource_actor_stats'
                ? state[name].some(row => row.resource_type === inserted.resource_type
                  && row.resource_id === inserted.resource_id && row.actor_key === inserted.actor_key)
                : false;
            const value = conflict && ignoreConflict ? inserted : null;
            if (!conflict) state[name].push(inserted);
            return Promise.resolve(value).then(resolve, reject);
          }
          if (update) {
            const rows = matching();
            for (const row of rows) applyUpdate(row, update);
            return Promise.resolve(rows.length).then(resolve, reject);
          }
          return Promise.resolve(matching()).then(resolve, reject);
        } catch (error) {
          return Promise.reject(error).then(resolve, reject);
        }
      },
    };
    return query;
  }

  function db(name: string) {
    return table(name);
  }
  db.transaction = async (callback: (trx: typeof db) => unknown) => callback(db);
  db.raw = (_sql: string, values: string[]) => ({ __increment: values[0] });
  return { db, state };
}

function makeController(db: any, body: Row) {
  const ctrl = new StatsController();
  ctrl.app = { config: { db: {} } };
  ctrl._knex = db;
  ctrl.ctx = {
    request: { body },
    logger: { error(_message: string, error: unknown) { throw error; } },
  };
  return ctrl;
}

function visibleState(): State {
  return {
    community_plugins: [
      { name: 'project-live', status: 'published', deleted_at: null },
      { name: 'project-unlisted', status: 'unlisted', deleted_at: null },
      { name: 'project-yanked', status: 'yanked', deleted_at: null },
      { name: 'project-deleted', status: 'published', deleted_at: new Date('2026-01-01') },
    ],
    resources: [
      { id: 'mcp-public', kind: 'mcp', scope: 'public', deleted_at: null },
      { id: 'mcp-department', kind: 'mcp', scope: 'department:platform', deleted_at: null },
      { id: 'mcp-private', kind: 'mcp', scope: null, deleted_at: null },
      { id: 'mcp-unpublished', kind: 'mcp', scope: 'community-unpublished', deleted_at: null },
      { id: 'mcp-deleted', kind: 'mcp', scope: 'public', deleted_at: new Date('2026-01-01') },
      { id: 'mcp-empty-department', kind: 'mcp', scope: 'department:', deleted_at: null },
      { id: 'shared-id', kind: 'mcp', scope: 'public', deleted_at: null },
      { id: 'skill-department', kind: 'skill', scope: 'department:experience-design', deleted_at: null },
      { id: 'tool-public', kind: 'tool', scope: 'public', deleted_at: null },
    ],
    community_resource_stats: [
      { resource_type: 'project', resource_id: 'project-live', preview_count: 4, preview_user_count: 2, action_count: 3, action_user_count: 2 },
      { resource_type: 'project', resource_id: 'project-deleted', preview_count: 99, preview_user_count: 99, action_count: 99, action_user_count: 99 },
      { resource_type: 'mcp', resource_id: 'mcp-public', preview_count: 5, preview_user_count: 3, action_count: 2, action_user_count: 1 },
      { resource_type: 'mcp', resource_id: 'mcp-deleted', preview_count: 77, preview_user_count: 77, action_count: 77, action_user_count: 77 },
      { resource_type: 'tool', resource_id: 'shared-id', preview_count: 88, preview_user_count: 88, action_count: 88, action_user_count: 88 },
      { resource_type: 'skill', resource_id: 'maas-skillhub:remote-1', preview_count: 6, preview_user_count: 4, action_count: 1, action_user_count: 1 },
    ],
    community_resource_actor_stats: [],
  };
}

test('stats reject deleted or non-public projects and resources', async () => {
  const { db, state } = makeDb(visibleState());
  const cases = [
    ['project', 'project-deleted'],
    ['project', 'project-unlisted'],
    ['project', 'project-yanked'],
    ['mcp', 'mcp-private'],
    ['mcp', 'mcp-unpublished'],
    ['mcp', 'mcp-deleted'],
    ['mcp', 'mcp-empty-department'],
    ['tool', 'shared-id'],
  ];

  for (const [resourceType, resourceId] of cases) {
    const ctrl = makeController(db, {
      resourceType, resourceId, metric: 'preview', actorKey: 'user:test',
    });
    await ctrl.record();
    assert.equal(ctrl.ctx.status, 404, `${resourceType}:${resourceId}`);
    assert.deepEqual(JSON.parse(JSON.stringify(ctrl.ctx.body)), { error: 'community_resource_not_found' });
  }
  assert.equal(state.community_resource_stats.length, 6);
  assert.equal(state.community_resource_actor_stats.length, 0);
});

test('stats accept visible projects, public or department resources, and MaaS Skillhub IDs', async () => {
  const { db } = makeDb(visibleState());
  const cases = [
    ['project', 'project-live'],
    ['mcp', 'mcp-public'],
    ['mcp', 'mcp-department'],
    ['skill', 'skill-department'],
    ['tool', 'tool-public'],
    ['skill', 'maas-skillhub:remote-2'],
  ];

  for (const [resourceType, resourceId] of cases) {
    const ctrl = makeController(db, {
      resourceType, resourceId, metric: 'preview', actorKey: `user:${resourceId}`,
    });
    await ctrl.record();
    assert.equal(ctrl.ctx.status, undefined, `${resourceType}:${resourceId}`);
    assert.equal(ctrl.ctx.body.counted, true);
  }

  const emptyMaas = makeController(db, {
    resourceType: 'skill', resourceId: 'maas-skillhub:', metric: 'preview', actorKey: 'user:empty-maas',
  });
  await emptyMaas.record();
  assert.equal(emptyMaas.ctx.status, 404);
});

test('stats query returns stored values only for visible resources and full zeroes otherwise', async () => {
  const { db } = makeDb(visibleState());
  const ctrl = makeController(db, {
    resources: [
      { resourceType: 'project', resourceId: 'project-live' },
      { resourceType: 'project', resourceId: 'project-deleted' },
      { resourceType: 'mcp', resourceId: 'mcp-public' },
      { resourceType: 'mcp', resourceId: 'mcp-deleted' },
      { resourceType: 'tool', resourceId: 'shared-id' },
      { resourceType: 'skill', resourceId: 'maas-skillhub:remote-1' },
      { resourceType: 'skill', resourceId: 'maas-skillhub:' },
    ],
  });

  await ctrl.query();
  assert.equal(ctrl.ctx.status, undefined);
  const stats = JSON.parse(JSON.stringify(ctrl.ctx.body.stats));
  assert.deepEqual(stats[0], {
    resourceType: 'project', resourceId: 'project-live',
    previewCount: 4, previewUserCount: 2, actionCount: 3, actionUserCount: 2,
  });
  for (const index of [1, 3, 4, 6]) {
    assert.deepEqual(stats[index], {
      resourceType: stats[index].resourceType,
      resourceId: stats[index].resourceId,
      previewCount: 0,
      previewUserCount: 0,
      actionCount: 0,
      actionUserCount: 0,
    });
  }
  assert.equal(stats[2].previewCount, 5);
  assert.equal(stats[5].actionCount, 1);
});
