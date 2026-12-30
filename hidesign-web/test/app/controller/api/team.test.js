'use strict';

const assert = require('assert');
const TeamController = require('../../../../app/controller/api/team');

describe('test/app/controller/api/team.test.js', () => {
  function createIrdmsRefController(body, { associationConflict = false } = {}) {
    const inserted = [];
    const locks = [];
    const associationQueries = [];
    const trx = (table) => {
      const builder = {
        join(tableName, leftColumn, rightColumn) {
          if (table === 'workspace_members as m') {
            associationQueries.push({ tableName, leftColumn, rightColumn });
          }
          return builder;
        },
        where(condition, value) {
          associationQueries.push({ method: 'where', condition, value });
          return builder;
        },
        whereRaw(sql, bindings) {
          associationQueries.push({ sql, bindings });
          return builder;
        },
        whereNot() {
          return builder;
        },
        async first() {
          if (table === 'workspace_members as m') {
            return associationConflict ? { workspace_id: 'existing-workspace' } : null;
          }
          return null;
        },
        insert(row) {
          inserted.push({ table, row });
          return builder;
        },
        onConflict() {
          return builder;
        },
        ignore() {
          return builder;
        },
      };
      return builder;
    };
    trx.raw = async (sql, bindings) => {
      locks.push({ sql, bindings });
    };
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      request: { body },
      logger: { error: () => {} },
    };
    controller.getKnex = () => ({
      async transaction(callback) {
        return callback(trx);
      },
    });
    return { controller, inserted, locks, associationQueries };
  }

  it('only lets owner and admin reach the invite mutation', async () => {
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      request: {
        body: {
          workspace_id: 'workspace-1',
          operator_member_id: 'member-1',
          members: [{ username: 'invitee' }],
        },
      },
    };
    controller.getKnex = () => ({});

    let allowedRoles;
    controller._checkOperator = async (_memberId, _workspaceId, roles) => {
      allowedRoles = roles;
      return { error: 'stop after authorization check' };
    };

    await controller.invite();

    assert.deepStrictEqual(allowedRoles, ['owner', 'admin']);
    assert.strictEqual(controller.ctx.body.error, 'stop after authorization check');
  });

  it('stores the preferred IRDMS project reference when creating a team', async () => {
    const { controller, inserted } = createIrdmsRefController({
      workspace_name: 'IRDMS workspace',
      owner_username: 'alice',
      irdms_project_id: ' IRDMS-ID ',
      irdms_project_num: 123,
      description: '  IRDMS description  ',
    });

    await controller.add();

    const ref = inserted.find((call) => call.table === 'workspace_irdms_refs');
    const workspace = inserted.find((call) => call.table === 'workspaces');
    assert(ref);
    assert(workspace);
    assert.strictEqual(typeof ref.row.workspace_id, 'string');
    assert.strictEqual(ref.row.irdms_project_id, 'IRDMS-ID');
    assert.strictEqual(ref.row.description, 'IRDMS description');
    assert.strictEqual(workspace.row.description, null);
    assert(ref.row.created_at instanceof Date);
    assert(ref.row.updated_at instanceof Date);
    assert.strictEqual(controller.ctx.body.data.irdms_project_id, 'IRDMS-ID');
    assert.strictEqual(controller.ctx.body.data.workspace_kind, 'irdms');
  });

  it('falls back to an IRDMS project number and omits unbound refs', async () => {
    const { controller, inserted } = createIrdmsRefController({
      workspace_name: 'Unbound workspace',
      owner_username: 'alice',
      irdms_project_id: '   ',
      irdms_project_num: 123,
    });

    await controller.add();

    const ref = inserted.find((call) => call.table === 'workspace_irdms_refs');
    assert(ref);
    assert.strictEqual(ref.row.irdms_project_id, '123');
    assert.strictEqual(ref.row.description, null);
    assert.strictEqual(controller.ctx.body.data.irdms_project_id, '123');
    assert.strictEqual(controller.ctx.body.data.workspace_kind, 'irdms');
  });

  it('does not create an IRDMS reference for other projects', async () => {
    const { controller, inserted } = createIrdmsRefController({
      workspace_name: 'Other workspace',
      owner_username: 'alice',
      description: '  Other description  ',
    });

    await controller.add();

    assert(!inserted.some((call) => call.table === 'workspace_irdms_refs'));
    const workspace = inserted.find((call) => call.table === 'workspaces');
    assert(workspace);
    assert.strictEqual(workspace.row.description, 'Other description');
    assert.strictEqual(controller.ctx.body.data.irdms_project_id, null);
    assert.strictEqual(controller.ctx.body.data.workspace_kind, 'normal');
  });

  it('allows duplicate workspace names regardless of kind', async () => {
    const bodies = [
      {
        workspace_name: 'Duplicated name',
        owner_username: 'alice',
        irdms_project_id: 'IRDMS-ID',
      },
      {
        workspace_name: 'Duplicated name',
        owner_username: 'alice',
        description: 'Other description',
      },
    ];

    for (const body of bodies) {
      const { controller, inserted } = createIrdmsRefController(body);
      await controller.add();
      assert.strictEqual(controller.ctx.body.code, 0);
      assert(inserted.some((call) => (
        call.table === 'workspaces'
        && call.row.workspace_name === 'Duplicated name'
      )));
    }
  });

  it('rejects creating a second workspace for the same user and IRDMS project', async () => {
    const { controller, inserted, locks, associationQueries } = createIrdmsRefController({
      workspace_name: 'Duplicate IRDMS',
      owner_username: 'alice',
      irdms_project_id: 'IRDMS-ID',
    }, { associationConflict: true });

    await controller.add();

    assert.strictEqual(controller.ctx.body.code, -1);
    assert.strictEqual(controller.ctx.body.error, '该 IRDMS 项目已被您关联');
    assert.strictEqual(inserted.length, 0);
    assert.deepStrictEqual(locks, [{
      sql: 'SELECT pg_advisory_xact_lock(hashtext(?))',
      bindings: ['alice:IRDMS-ID'],
    }]);
    assert(associationQueries.some((query) => (
      query.tableName === 'workspace_irdms_refs as ir'
      && query.leftColumn === 'ir.workspace_id'
      && query.rightColumn === 'm.workspace_id'
    )));
    assert(associationQueries.some((query) => (
      query.method === 'where'
      && query.condition === 'ir.irdms_project_id'
      && query.value === 'IRDMS-ID'
    )));
  });

  it('returns the IRDMS project reference with team directory reads', async () => {
    const queryCalls = [];
    const builder = {};
    for (const method of ['join', 'leftJoin', 'select', 'where', 'whereRaw', 'whereNot', 'orderBy']) {
      builder[method] = (...args) => {
        queryCalls.push({ method, args });
        return builder;
      };
    }
    builder.map = () => [{
      workspace_id: 'workspace-1',
      irdms_project_id: 'IRDMS-ID',
    }];
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      query: { username: ' Alice ' },
      logger: { error: () => {} },
    };
    controller.getKnex = () => () => builder;

    await controller.myTeams();

    const hasIrdmsJoin = queryCalls.some((call) => call.method === 'leftJoin'
      && call.args[0] === 'workspace_irdms_refs as ir'
      && call.args[1] === 'ir.workspace_id'
      && call.args[2] === 'w.workspace_id');
    assert(hasIrdmsJoin);
    assert(queryCalls.find((call) => call.method === 'select').args.includes('ir.irdms_project_id'));
    assert.deepStrictEqual(
      queryCalls.find((call) => call.method === 'whereRaw'),
      { method: 'whereRaw', args: ['LOWER(m.username) = ?', ['alice']] },
    );
    assert(!queryCalls.some((call) => (
      call.method === 'where'
      && call.args[0] === 'm.username'
    )));
  });

  it('returns the bound IRDMS description with team details', async () => {
    const builderFor = (table) => ({
      where: () => ({
        first: async () => (table === 'workspaces' ? {
          workspace_id: 'workspace-1',
          workspace_name: 'IRDMS workspace',
          description: null,
        } : {
          irdms_project_id: 'IRDMS-ID',
          description: 'Bound IRDMS description',
        }),
      }),
    });
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      params: { workspace_id: 'workspace-1' },
      logger: { error: () => {} },
    };
    controller.getKnex = () => builderFor;

    await controller.detail();

    assert.strictEqual(controller.ctx.body.code, 0);
    assert.strictEqual(controller.ctx.body.data.description, 'Bound IRDMS description');
    assert.strictEqual(controller.ctx.body.data.irdms_project_id, 'IRDMS-ID');
  });

  describe('rename', () => {
    function createRenameController(body, irdmsRef = null) {
      let patch;
      const workspace = { workspace_id: 'workspace-1', owner_username: 'alice' };
      const builderFor = (table) => ({
        where(condition) {
          return {
            async first() {
              if (table === 'workspaces') return workspace;
              return table === 'workspace_irdms_refs' ? irdmsRef : null;
            },
            async update(row) {
              patch = row;
              return [{ workspace_id: condition.workspace_id }];
            },
          };
        },
      });
      const knex = (table) => builderFor(table);
      knex.transaction = async (callback) => callback(knex);
      const controller = Object.create(TeamController.prototype);
      controller.ctx = {
        request: { body },
        logger: { error: () => {} },
      };
      controller.getKnex = () => knex;
      controller._checkOperator = async () => ({ member: { role: 'owner' } });
      return { controller, patch: () => patch };
    }

    it('allows renaming a workspace to a duplicate name', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Duplicated workspace',
        operator_member_id: 'member-1',
        description: 'Updated description',
      });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(patch().workspace_name, 'Duplicated workspace');
    });

    it('trims a workspace name before checking and updating', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: '  Renamed workspace  ',
        operator_member_id: 'member-1',
      });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(patch().workspace_name, 'Renamed workspace');
    });

    it('updates the description and name of another project', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Renamed workspace',
        operator_member_id: 'member-1',
        description: '  Updated description  ',
      });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(patch().workspace_name, 'Renamed workspace');
      assert.strictEqual(patch().description, 'Updated description');
      assert(patch().updated_at instanceof Date);
    });

    it('clears the description of another project', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Renamed workspace',
        operator_member_id: 'member-1',
        description: '   ',
      });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(patch().description, null);
    });

    it('does not move an IRDMS description to workspaces', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Renamed IRDMS workspace',
        operator_member_id: 'member-1',
        description: 'Do not store here',
      }, { irdms_project_id: 'IRDMS-ID' });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(patch().workspace_name, 'Renamed IRDMS workspace');
      assert(!('description' in patch()));
    });

    it('preserves an omitted description for another project', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Renamed workspace',
        operator_member_id: 'member-1',
      });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert(!('description' in patch()));
    });
  });

  describe('IRDMS workspace mutations', () => {
    const existingMembers = [
      {
        workspace_member_id: 'owner-member',
        username: 'Alice',
        displayname: 'Alice Old',
        email: 'alice-old@example.com',
        role: 'owner',
      },
      {
        workspace_member_id: 'existing-member',
        username: 'Bob',
        displayname: 'Bob Old',
        email: 'bob-old@example.com',
        role: 'admin',
      },
    ];

    function createMutationController({
      method,
      body,
      workspace = {
        workspace_id: 'workspace-1',
        owner_username: 'alice',
        description: '原其他项目描述',
      },
      currentRef = { workspace_id: 'workspace-1' },
      associationConflict = false,
      members = existingMembers,
    }) {
      const calls = {
        workspaceUpdates: [],
        refUpdates: [],
        refInserts: [],
        refDeletes: [],
        memberUpdates: [],
        memberDeletes: [],
        memberInserts: [],
        atomicLocks: [],
        associationQueries: [],
      };

      const knex = (table) => {
        let whereCondition = {};
        const builder = {
          where(condition, value) {
            const nextCondition = typeof condition === 'string'
              ? { [condition]: value }
              : condition;
            whereCondition = { ...whereCondition, ...nextCondition };
            if (table === 'workspace_members as m') {
              calls.associationQueries.push({
                method: 'where',
                condition: nextCondition,
              });
            }
            return builder;
          },
          whereRaw(sql, bindings) {
            calls.associationQueries.push({ method: 'whereRaw', sql, bindings });
            return builder;
          },
          whereNot(column, value) {
            calls.associationQueries.push({ method: 'whereNot', column, value });
            return builder;
          },
          join(tableName, leftColumn, rightColumn) {
            calls.associationQueries.push({
              method: 'join',
              tableName,
              leftColumn,
              rightColumn,
            });
            return builder;
          },
          async first() {
            if (table === 'workspace_members as m') {
              return associationConflict ? { workspace_id: 'workspace-2' } : null;
            }
            if (table === 'workspaces') {
              return workspace;
            }
            if (table === 'workspace_irdms_refs') return currentRef;
            return null;
          },
          async select() {
            return table === 'workspace_members' ? members : [];
          },
          async update(row) {
            if (table === 'workspaces') calls.workspaceUpdates.push(row);
            if (table === 'workspace_irdms_refs') calls.refUpdates.push(row);
            if (table === 'workspace_members') calls.memberUpdates.push(row);
            return 1;
          },
          async del() {
            if (table === 'workspace_irdms_refs') calls.refDeletes.push(whereCondition);
            if (table === 'workspace_members') calls.memberDeletes.push(whereCondition);
            return currentRef ? 1 : 0;
          },
          async insert(rows) {
            const normalized = Array.isArray(rows) ? rows : [rows];
            if (table === 'workspace_irdms_refs') calls.refInserts.push(...normalized);
            if (table === 'workspace_members') calls.memberInserts.push(...normalized);
            return normalized.length;
          },
        };
        return builder;
      };
      knex.raw = async (sql, bindings) => {
        calls.atomicLocks.push({ sql, bindings });
      };
      knex.transaction = async (callback) => callback(knex);

      const controller = Object.create(TeamController.prototype);
      controller.ctx = {
        request: { body },
        state: { user: { username: 'Operator' } },
        logger: { error: () => {} },
      };
      controller.getKnex = () => knex;
      controller._checkOperator = async () => ({ member: { role: 'owner' } });

      return { controller, calls, run: () => controller[method]() };
    }

    function changeBody(overrides = {}) {
      return {
        workspace_id: 'workspace-1',
        workspace_name: '更换后的项目',
        operator_member_id: 'operator-1',
        irdms_project_id: 'IRDMS-2',
        description: '新项目描述',
        ...overrides,
      };
    }

    it('changes the IRDMS ref without inheriting an old description', async () => {
      const { run, calls, controller } = createMutationController({
        method: 'changeIrdms',
        body: changeBody({ description: '   ' }),
      });

      await run();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(calls.refUpdates.length, 1);
      assert.strictEqual(calls.refUpdates[0].irdms_project_id, 'IRDMS-2');
      assert.strictEqual(calls.refUpdates[0].description, null);
      assert.strictEqual(calls.workspaceUpdates.length, 1);
      assert.strictEqual(calls.workspaceUpdates[0].workspace_name, '更换后的项目');
      assert(!('description' in calls.workspaceUpdates[0]));
      assert.deepStrictEqual(calls.refDeletes, []);
      assert.deepStrictEqual(calls.refInserts, []);
    });

    it('rejects changing a workspace that is not bound to IRDMS', async () => {
      const { run, calls, controller } = createMutationController({
        method: 'changeIrdms',
        body: changeBody(),
        currentRef: null,
      });

      await run();

      assert.strictEqual(controller.ctx.body.code, -1);
      assert.strictEqual(controller.ctx.body.error, '该项目未关联 IRDMS 项目');
      assert.deepStrictEqual(calls.workspaceUpdates, []);
      assert.deepStrictEqual(calls.refUpdates, []);
      assert.deepStrictEqual(calls.memberInserts, []);
    });

    it('links a normal workspace with the IRDMS description or the original project description', async () => {
      const withIrdmsDescription = createMutationController({
        method: 'linkIrdms',
        body: changeBody({ description: '  IRDMS 描述  ' }),
        currentRef: null,
      });
      await withIrdmsDescription.run();

      assert.strictEqual(withIrdmsDescription.controller.ctx.body.code, 0);
      assert.strictEqual(withIrdmsDescription.calls.refInserts[0].description, 'IRDMS 描述');
      assert.strictEqual(withIrdmsDescription.calls.refInserts[0].irdms_project_id, 'IRDMS-2');
      assert(!('description' in withIrdmsDescription.calls.workspaceUpdates[0]));

      const withoutIrdmsDescription = createMutationController({
        method: 'linkIrdms',
        body: changeBody({ description: '' }),
        currentRef: null,
      });
      await withoutIrdmsDescription.run();

      assert.strictEqual(withoutIrdmsDescription.controller.ctx.body.code, 0);
      assert.strictEqual(withoutIrdmsDescription.calls.refInserts[0].description, '原其他项目描述');
      assert(!('description' in withoutIrdmsDescription.calls.workspaceUpdates[0]));
    });

    it('rejects linking a workspace that already has an IRDMS ref', async () => {
      const { run, calls, controller } = createMutationController({
        method: 'linkIrdms',
        body: changeBody(),
      });

      await run();

      assert.strictEqual(controller.ctx.body.code, -1);
      assert.strictEqual(controller.ctx.body.error, '该项目已关联 IRDMS 项目');
      assert.deepStrictEqual(calls.refInserts, []);
      assert.deepStrictEqual(calls.workspaceUpdates, []);
    });

    it('allows duplicate workspace names while binding IRDMS projects', async () => {
      for (const method of ['changeIrdms', 'linkIrdms']) {
        const { run, calls, controller } = createMutationController({
          method,
          body: changeBody(),
          currentRef: method === 'changeIrdms' ? { workspace_id: 'workspace-1' } : null,
        });

        await run();

        assert.strictEqual(controller.ctx.body.code, 0);
        assert.strictEqual(calls.workspaceUpdates[0].workspace_name, '更换后的项目');
      }
    });

    it('rejects IRDMS projects already associated by the operator', async () => {
      for (const method of ['changeIrdms', 'linkIrdms']) {
        const { run, calls, controller } = createMutationController({
          method,
          body: changeBody(),
          currentRef: method === 'changeIrdms' ? { workspace_id: 'workspace-1' } : null,
          associationConflict: true,
        });

        await run();

        assert.strictEqual(controller.ctx.body.code, -1);
        assert.strictEqual(controller.ctx.body.error, '该 IRDMS 项目已被您关联');
        assert.deepStrictEqual(calls.workspaceUpdates, []);
        assert.deepStrictEqual(calls.refUpdates, []);
        assert.deepStrictEqual(calls.refInserts, []);
        assert.deepStrictEqual(calls.memberInserts, []);
      }
    });

    it('locks and checks the operator association while excluding the current workspace', async () => {
      for (const method of ['changeIrdms', 'linkIrdms']) {
        const { run, calls, controller } = createMutationController({
          method,
          body: changeBody(),
          currentRef: method === 'changeIrdms' ? { workspace_id: 'workspace-1' } : null,
        });

        await run();

        assert.strictEqual(controller.ctx.body.code, 0);
        assert.deepStrictEqual(calls.atomicLocks, [{
          sql: 'SELECT pg_advisory_xact_lock(hashtext(?))',
          bindings: ['operator:IRDMS-2'],
        }]);
        assert(calls.associationQueries.some((query) => (
          query.method === 'whereRaw'
          && query.sql === 'LOWER(m.username) = ?'
          && query.bindings[0] === 'operator'
        )));
        assert(calls.associationQueries.some((query) => (
          query.method === 'where'
          && query.condition['ir.irdms_project_id'] === 'IRDMS-2'
        )));
        assert(calls.associationQueries.some((query) => (
          query.method === 'whereNot'
          && query.column === 'm.workspace_id'
          && query.value === 'workspace-1'
        )));
      }
    });

    for (const [label, members] of [
      ['omitted', undefined],
      ['empty', []],
    ]) {
      it(`preserves every existing member when members is ${label}`, async () => {
        const { run, calls, controller } = createMutationController({
          method: 'changeIrdms',
          body: changeBody(members === undefined ? {} : { members }),
        });

        await run();

        assert.strictEqual(controller.ctx.body.code, 0);
        assert.strictEqual(controller.ctx.body.data.member_count, existingMembers.length);
        assert.deepStrictEqual(calls.memberUpdates, []);
        assert.deepStrictEqual(calls.memberDeletes, []);
        assert.deepStrictEqual(calls.memberInserts, []);
      });
    }

    it('only inserts normalized usernames that are not already members', async () => {
      const { run, calls, controller } = createMutationController({
        method: 'changeIrdms',
        body: changeBody({
          members: [
            {
              username: ' bob ',
              displayname: 'Bob New',
              email: 'bob-new@example.com',
              role: 'owner',
            },
            {
              username: 'CHARLIE',
              displayname: 'Charlie',
              email: 'charlie@example.com',
              role: 'guest',
            },
            {
              username: 'charlie',
              displayname: 'Charlie Duplicate',
              email: 'charlie-duplicate@example.com',
              role: 'admin',
            },
            {
              username: '   ',
              displayname: 'Missing username',
            },
            {
              username: 'Dana',
              displayname: 'Dana',
              role: 'owner',
            },
          ],
        }),
      });

      await run();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.strictEqual(controller.ctx.body.data.member_count, existingMembers.length + 2);
      assert.deepStrictEqual(calls.memberUpdates, []);
      assert.deepStrictEqual(calls.memberDeletes, []);
      assert.strictEqual(calls.memberInserts.length, 2);
      assert.strictEqual(calls.memberInserts[0].username, 'charlie');
      assert.strictEqual(calls.memberInserts[0].displayname, 'Charlie');
      assert.strictEqual(calls.memberInserts[0].email, 'charlie@example.com');
      assert.strictEqual(calls.memberInserts[0].role, 'guest');
      assert.strictEqual(calls.memberInserts[1].username, 'dana');
      assert.strictEqual(calls.memberInserts[1].role, 'member');
    });

    it('unlinks only the IRDMS ref and keeps workspace description and members', async () => {
      const { run, calls, controller } = createMutationController({
        method: 'unlinkIrdms',
        body: {
          workspace_id: 'workspace-1',
          operator_member_id: 'operator-1',
        },
      });

      await run();

      assert.strictEqual(controller.ctx.body.code, 0);
      assert.deepStrictEqual(calls.refDeletes, [{ workspace_id: 'workspace-1' }]);
      assert.strictEqual(calls.workspaceUpdates.length, 1);
      assert(!('description' in calls.workspaceUpdates[0]));
      assert(!('workspace_name' in calls.workspaceUpdates[0]));
      assert.deepStrictEqual(calls.memberUpdates, []);
      assert.deepStrictEqual(calls.memberDeletes, []);
      assert.deepStrictEqual(calls.memberInserts, []);
    });

    it('rejects non-array members without starting a transaction', async () => {
      for (const method of ['changeIrdms', 'linkIrdms']) {
        const controller = Object.create(TeamController.prototype);
        controller.ctx = {
          request: {
            body: changeBody({
              members: { username: 'not-an-array' },
            }),
          },
          logger: { error: () => {} },
        };
        controller.getKnex = () => {
          throw new Error('should not query');
        };

        await controller[method]();

        assert.strictEqual(controller.ctx.body.code, -1);
        assert.strictEqual(controller.ctx.body.error, '参数 members 格式不正确');
      }
    });
  });
});
