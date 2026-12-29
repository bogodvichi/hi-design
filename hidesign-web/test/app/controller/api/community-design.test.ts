import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const Community = require('../../../../app/controller/api/community.js');

test('background notes can fill only one pending version, once, without changing its original prompt', async () => {
  const database = new DatabaseSync(':memory:');
  const knex = require('knex')({ client: 'pg' });
  const token = 'a'.repeat(64);
  try {
    database.exec('CREATE TABLE community_plugin_versions (id text, design_notes text, design_write_hash text)');
    database.prepare('INSERT INTO community_plugin_versions VALUES (?, NULL, ?)').run('one', createHash('sha256').update(token).digest('hex'));
    const controller = Object.create(Community.prototype);
    controller.getKnex = () => (table: string) => {
      const builder = knex(table);
      builder.then = (resolve: (n: number) => void) => {
        const { sql, bindings } = builder.toSQL();
        resolve(database.prepare(sql).run(...bindings).changes as number);
      };
      return builder;
    };
    async function write(versionId: string, key: string, designNotes: string) {
      controller.ctx = { logger: console, request: { body: { versionId, token: key, designNotes } } };
      await controller.completeDesignNotes();
      return controller.ctx.body.data?.updated;
    }
    assert.equal(await write('two', token, 'wrong version'), false);
    assert.equal(await write('one', 'b'.repeat(64), 'wrong key'), false);
    assert.equal(await write('one', token, 'Grid'), true);
    assert.equal(await write('one', token, 'Repeat'), false);
    const row = database.prepare('SELECT * FROM community_plugin_versions').get();
    const entry = controller._toMarketplaceEntry({ ...row, name: 'Demo', prompt: 'original' });
    assert.equal(entry.designNotes, 'Grid');
    assert.equal(entry.prompt, 'original');
  } finally {
    database.close();
    await knex.destroy();
  }
});
