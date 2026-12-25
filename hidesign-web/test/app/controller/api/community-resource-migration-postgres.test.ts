import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const root = new URL('../../../../', import.meta.url);
// Opt-in embedded PostgreSQL. Never load the application's database config.
// HDW_TEST_PGLITE_MODULE points to an independently installed PGlite module.
const pgliteModule = process.env.HDW_TEST_PGLITE_MODULE;
test('isolated PostgreSQL migration, publication lifecycle and Skill name policy', { skip: !pgliteModule }, async () => {
  const { PGlite } = require(pgliteModule!);
  const db = new PGlite();
  const k = require('../../../../node_modules/knex')({ client: 'pg' });
  const connection = { query(query: any, callback: any) {
    // PGlite is single-connection; advisory locking needs server PostgreSQL acceptance.
    const result = query.text.includes('pg_advisory_xact_lock') ? Promise.resolve({ rows: [], affectedRows: 0 })
      : db.query(query.text, query.values);
    result.then((value: any) => callback(null, { ...value, rowCount: value.affectedRows ?? value.rows.length,
      command: query.text.trim().split(/\s/)[0].toUpperCase() }), callback);
  } };
  k.client.acquireConnection = async () => connection;
  k.client.releaseConnection = async () => {};
  const blobs = require('../../../../app/utils/blob-store.js');
  const migration = require('../../../../app/utils/community-resource-migration.js');
  const ids = require('../../../../app/utils/ids.js');
  const { createHash } = require('node:crypto');
  const dir = await mkdtemp(join(tmpdir(), 'hdw-migration-'));
  blobs.init(dir);
  try {
    await db.exec(`CREATE TABLE workspaces(workspace_id text PRIMARY KEY);
      CREATE TABLE workspace_members(workspace_id text REFERENCES workspaces, workspace_member_id text, username text, displayname text, email text, role text, PRIMARY KEY(workspace_id, workspace_member_id));
      CREATE TABLE workspace_resource_shares(resource_id text, home_workspace_id text, recipient_member_id text);`);
    await db.exec(readFileSync(new URL('scripts/001_resource_hub.sql', root), 'utf8'));
    await db.exec('ALTER TABLE resources ADD COLUMN scope text');
    await db.exec(readFileSync(new URL('scripts/013_community_resource_stats.sql', root), 'utf8'));
    await db.exec(readFileSync(new URL('scripts/022_community_resource_migration.sql', root), 'utf8'));
    await db.exec(readFileSync(new URL('scripts/022_community_resource_migration.sql', root), 'utf8'));
    const personal = ids.getSharedSpaceTeamId();
    await k('workspaces').insert([{ workspace_id: 'team' }, { workspace_id: personal }]);
    await k('workspace_members').insert([
      { workspace_id: 'team', workspace_member_id: 'team-alice', username: 'alice', role: 'admin' },
      { workspace_id: 'team', workspace_member_id: 'team-bob', username: 'bob', displayname: 'Bob', role: 'member' },
    ]);
    await k('community_user_organizations').insert({ username: 'bob', department_id: 'platform', department_name: '技术平台部' });
    await k('resources').insert([
      { id: 'skill', kind: 'skill', workspace_id: 'team', owner_member_id: 'team-bob', metadata: JSON.stringify({ title: 'Design Skill' }) },
      { id: 'mcp', kind: 'mcp', workspace_id: 'team', owner_member_id: 'team-bob', metadata: JSON.stringify({ label: 'Cloud', transport: 'http', url: 'https://example.test', headers: { Authorization: 'secret' } }) },
      { id: 'unresolved', kind: 'mcp', workspace_id: 'team', owner_member_id: 'unknown', metadata: '{}' },
    ]);
    const content = Buffer.from('# Fixture Skill');
    const contentDigest = createHash('sha256').update(content).digest('hex');
    const manifest = Buffer.from(JSON.stringify({ entries: [{ path: 'SKILL.md', digest: contentDigest, size: content.length }] }));
    const manifestDigest = createHash('sha256').update(manifest).digest('hex');
    for (const [digest, data] of [[contentDigest, content], [manifestDigest, manifest]]) {
      await blobs.writeBlob(digest, data);
      await k('blobs').insert({ digest, size: data.length, storage_path: 'fixture' });
      await k('workspace_blob_refs').insert({ workspace_id: 'team', digest });
    }
    await k('resource_versions').insert({ id: 'v1', resource_id: 'skill', version: 1, manifest_digest: manifestDigest });
    await k('resource_version_blobs').insert({ version_id: 'v1', digest: contentDigest });
    await k('resource_refs').insert({ resource_id: 'skill', ref: 'published', version_id: 'v1' });
    await k('workspace_resource_shares').insert({ resource_id: 'skill', home_workspace_id: 'team', recipient_member_id: 'recipient' });
    let plan = await migration.planMigration(k, 'alice');
    assert.equal(plan.readyCount, 2); assert.equal(plan.blockedCount, 1);
    await k('resources').where({ id: 'mcp' }).update({ metadata: '{"label":"Changed"}' });
    await assert.rejects(migration.applyMigration(k, 'alice', plan.planId), { message: 'MIGRATION_PLAN_CHANGED' });
    assert.equal((await k('resources').where({ workspace_id: personal })).length, 0);
    plan = await migration.planMigration(k, 'alice');
    await db.exec(`CREATE FUNCTION fail_migration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$;
      CREATE TRIGGER fail_migration BEFORE INSERT ON community_resource_migrations FOR EACH ROW WHEN (NEW.resource_id = 'skill') EXECUTE FUNCTION fail_migration();`);
    await assert.rejects(migration.applyMigration(k, 'alice', plan.planId), /fixture rollback/);
    assert.equal((await k('resources').where({ workspace_id: 'team' })).length, 3);
    assert.equal((await k('workspace_members').where({ workspace_id: personal })).length, 0);
    assert.equal((await k('workspace_blob_refs').where({ workspace_id: personal })).length, 0);
    assert.equal((await k('community_resource_migrations')).length, 0);
    assert.equal((await k('workspace_resource_shares').first()).home_workspace_id, 'team');
    await db.exec('DROP TRIGGER fail_migration ON community_resource_migrations');
    const result = await migration.applyMigration(k, 'alice', plan.planId);
    assert.equal(result.migratedCount, 2);
    const moved = await k('resources').where({ workspace_id: personal });
    assert.deepEqual(moved.map((row: any) => row.id).sort(), ['mcp', 'skill']);
    assert.ok(moved.every((row: any) => row.owner_member_id === ids.getSharedSpaceMemberId('bob') && row.scope === 'department:platform'));
    assert.equal((await k('resource_versions').first()).id, 'v1');
    assert.equal((await k('resource_refs').first()).version_id, 'v1');
    assert.deepEqual(await blobs.readBlob(contentDigest), content);
    assert.equal((await k('workspace_blob_refs').where({ workspace_id: personal })).length, 2);
    assert.equal((await k('workspace_resource_shares').first()).home_workspace_id, personal);
    assert.equal((await migration.applyMigration(k, 'alice', plan.planId)).alreadyApplied, true);
    assert.equal((await k('community_resource_migrations')).length, 2);
    assert.equal((await migration.planMigration(k, 'alice')).readyCount, 0);

    const controllerModule = { exports: {} as any };
    runInNewContext(readFileSync(new URL('app/controller/api/community_resources.js', root), 'utf8'), { module: controllerModule, require(id: string) {
      if (id === 'egg') return { Controller: class {} };
      if (id === '../../utils/knex') return { createKnex() { throw new Error('Live database forbidden'); } };
      if (id === '../../utils/ids') return ids;
      if (id === '../../utils/community-resource-migration') return migration;
      throw new Error(id);
    } });
    async function catalog(username: string, department: string, mine?: string, kind = 'skill', include_unpublished?: string, range = 'department') {
      const controller = new controllerModule.exports();
      controller.getKnex = () => k;
      controller.ctx = { state: { user: { username }, oaUserInfo: { department, departmentCode: department } }, query: { kind, range, mine, include_unpublished }, logger: { error() {} } };
      await controller.list();
      return controller.ctx.body;
    }
    assert.equal((await catalog('colleague', 'platform')).data.resources[0].id, 'skill');
    assert.equal((await catalog('outsider', 'other')).data.resources.length, 0);
    assert.equal((await catalog('alice', 'platform', 'true')).data.resources.length, 0);
    const owned = (await catalog('bob', 'platform', 'true')).data.resources;
    assert.equal(owned[0].versionId, 'v1'); assert.equal(owned[0].canManage, true);
    assert.equal(owned[0].previousHomeWorkspaceId, 'team');
    const historical = (await catalog('bob', 'other', 'true', 'skill', 'true', 'all')).data.resources[0];
    assert.equal(historical.publicationDepartment.id, 'platform');
    assert.equal(historical.publicationDepartment.name, '技术平台部');

    const ResourceController = require('../../../../app/controller/api/resource.js');
    async function setPublication(username: string, department: string, kind: string, resourceId: string, publicationStatus: string) {
      const controller = Object.create(ResourceController.prototype);
      controller.ctx = {
        params: { workspaceId: personal, resourceId }, request: { body: { kind, publicationStatus } },
        state: { user: { username }, communityPublicationDepartment: department },
        logger: { error(_label: string, error: Error) { throw error; } },
      };
      controller.getKnex = () => k;
      await controller.setCommunityPublication();
      return controller.ctx;
    }
    await k('resources').insert({
      id: 'tool', kind: 'tool', workspace_id: personal, owner_member_id: ids.getSharedSpaceMemberId('bob'),
      scope: 'department:platform', metadata: JSON.stringify({ label: 'Tool', url: 'https://example.test' }),
    });
    for (const kind of ['skill', 'mcp', 'tool']) {
      const original = await k('resources').where({ id: kind }).first();
      assert.equal((await setPublication('alice', 'platform', kind, kind, 'unpublished')).status, 403);
      assert.equal((await setPublication('bob', 'platform', kind, kind, 'unpublished')).body.publicationStatus, 'unpublished');
      assert.equal((await catalog('colleague', 'platform', undefined, kind, 'true')).data.resources.length, 0);
      assert.equal((await catalog('bob', 'platform', 'true', kind)).data.resources.length, 0);
      assert.equal((await catalog('alice', 'platform', 'true', kind, 'true')).data.resources.length, 0);
      const withdrawn = (await catalog('bob', 'platform', 'true', kind, 'true')).data.resources;
      assert.equal(withdrawn[0].id, kind);
      assert.equal(withdrawn[0].publicationStatus, 'unpublished');
      if (kind === 'skill') assert.equal(withdrawn[0].publicationDepartment.id, 'platform');
      assert.equal((await setPublication('bob', 'other', kind, kind, 'published')).status, 403);
      assert.equal((await setPublication('bob', 'platform', kind, kind, 'published')).body.publicationStatus, 'published');
      assert.equal((await setPublication('bob', 'platform', kind, kind, 'published')).body.publicationStatus, 'published');
      assert.equal((await catalog('colleague', 'platform', undefined, kind)).data.resources[0].id, kind);
      const restored = await k('resources').where({ id: kind }).first();
      assert.equal(restored.scope, original.scope);
      assert.deepEqual(restored.metadata, original.metadata);
    }
    assert.equal((await k('resource_refs').where({ resource_id: 'skill' }).first()).version_id, 'v1');

    await db.exec(readFileSync(new URL('scripts/020_resource_name_registry.sql', root), 'utf8'));
    await k('resource_name_registry_state').where({ id: 'global' }).update({ ready: true });
    const alice = ids.getSharedSpaceMemberId('alice');
    const bob = ids.getSharedSpaceMemberId('bob');
    await k('workspace_members').insert({
      workspace_id: personal, workspace_member_id: alice, username: 'alice', role: 'member',
    }).onConflict().ignore();
    const title = 'hui-design-demo';
    async function skillRequest(operation: 'check' | 'publish', username: string, resourceId: string, body = {}, query = {}) {
      const controller = Object.create(ResourceController.prototype);
      controller.ctx = {
        params: { workspaceId: personal, resourceId }, request: { body }, query,
        state: { user: { username } }, logger: { error(_label: string, error: Error) { throw error; } },
      };
      controller.getKnex = () => k;
      await controller[operation]();
      return controller.ctx;
    }
    const publish = (username: string, member: string, id: string, scope?: string, metadata = {}) =>
      skillRequest('publish', username, id, {
        kind: 'skill', ownerMemberId: member, scope, manifest: { entries: [] }, metadata: { title, ...metadata },
      });
    const check = (scope?: string) => skillRequest('check', 'alice', '', {}, { kind: 'skill', name: ' HUI-DESIGN-DEMO ', scope });
    const localImport = { publicationSourceType: 'local_import' };
    assert.equal((await publish('bob', bob, 'bob-published', 'department:platform', localImport)).body.version, 1);
    const previous = (await catalog('bob', 'other', 'true', 'skill', 'true', 'all')).data.resources;
    const imported = previous.find((row: { id: string }) => row.id === 'bob-published');
    assert.equal(imported.publicationDepartment.id, 'platform');
    assert.equal(imported.publicationDepartment.name, 'platform');
    assert.equal((await check()).body.exists, false);
    assert.equal((await check('community')).body.conflict, 'community');
    assert.equal((await publish('alice', alice, 'alice-direct-before', 'public', localImport)).body.error, 'SKILL_COMMUNITY_NAME_CONFLICT');

    assert.equal((await publish('alice', alice, 'alice-source')).body.version, 1);
    assert.equal((await check('community')).body.conflict, 'personal');
    assert.equal((await publish('alice', alice, 'alice-direct-both', 'public', localImport)).body.error, 'RESOURCE_NAME_CONFLICT');
    const reference = { publicationSourceType: 'reference', communitySourceResourceId: 'alice-source' };
    assert.equal((await publish('alice', alice, 'alice-published', 'public', reference)).body.error, 'SKILL_COMMUNITY_NAME_CONFLICT');

    assert.equal((await setPublication('bob', 'platform', 'skill', 'bob-published', 'unpublished')).body.publicationStatus, 'unpublished');
    assert.equal((await publish('alice', alice, 'alice-published', 'public', reference)).body.version, 1);
    assert.equal((await setPublication('bob', 'platform', 'skill', 'bob-published', 'published')).body.error, 'SKILL_COMMUNITY_NAME_CONFLICT');
    assert.equal((await k('resources').where({ id: 'bob-published' }).first()).scope, 'community-unpublished');
    assert.equal((await setPublication('alice', 'platform', 'skill', 'alice-published', 'unpublished')).body.publicationStatus, 'unpublished');
    assert.equal((await setPublication('bob', 'platform', 'skill', 'bob-published', 'published')).body.publicationStatus, 'published');
  } finally { await k.destroy(); await db.close(); await rm(dir, { recursive: true, force: true }); }
});
