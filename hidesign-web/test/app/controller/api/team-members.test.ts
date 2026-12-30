import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const TeamController = require('../../../../app/controller/api/team.js');

test('the first roster read includes cached avatars by account and keeps members without a photo', async () => {
  const db = new DatabaseSync(':memory:');
  const knex = require('knex')({ client: 'pg' });
  const digest = 'a'.repeat(64);
  try {
    db.exec(`
      CREATE TABLE workspaces (workspace_id, workspace_name, owner_username);
      CREATE TABLE workspace_members (workspace_id, workspace_member_id, username, displayname, email, role, created_at);
      CREATE TABLE community_publisher_profiles (username, avatar_digest);
      INSERT INTO workspaces VALUES ('team', 'Design', 'lee');
      INSERT INTO workspace_members VALUES
        ('team', 'new', 'Lin', '林晨', 'lin@example.org', 'member', 2),
        ('team', 'owner', 'lee', '林晨', 'lee@example.org', 'owner', 1),
        ('other', 'outside', 'lin', '林晨', 'lin@example.org', 'member', 3);
    `);
    db.prepare('INSERT INTO community_publisher_profiles VALUES (?, ?)').run('lin', digest);
    const controller = Object.create(TeamController.prototype);
    controller.ctx = { params: { workspace_id: 'team' }, logger: console };
    // Run the controller's Knex SELECTs against isolated rows.
    controller.getKnex = () => Object.assign((table: string) => {
      const query = knex(table);
      query.then = (resolve: (rows: unknown) => void) => {
        const { sql, bindings, method } = query.toSQL();
        const rows = db.prepare(sql).all(...bindings);
        resolve(method === 'first' ? rows[0] : rows);
      };
      return query;
    }, { raw: knex.raw.bind(knex) });

    await controller.members();

    assert.equal(controller.ctx.body.code, 0);
    const members = controller.ctx.body.data.members;
    assert.deepEqual(members.map((m: { workspace_member_id: string }) => m.workspace_member_id), ['owner', 'new']);
    assert.equal(members[1].avatar_url, '/api/hdw/api/community/avatar/' + digest);
    assert.equal(members[0].avatar_url, null);
  } finally {
    db.close();
    await knex.destroy();
  }
});
