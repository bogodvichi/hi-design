'use strict';

const assert = require('assert');
const TeamController = require('../../../../app/controller/api/team');

describe('test/app/controller/api/team.test.js', () => {
  function createIrdmsRefController(body, hasDuplicateName = false) {
    const inserted = [];
    const expectedWorkspaceName = typeof body.workspace_name === 'string'
      ? body.workspace_name.trim()
      : body.workspace_name;
    const trx = (table) => ({
      where(condition) {
        return {
          async first() {
            if (table === 'workspaces'
              && hasDuplicateName
              && condition.workspace_name === expectedWorkspaceName
              && condition.owner_username === body.owner_username) {
              return { workspace_id: 'existing-workspace' };
            }
            return null;
          },
        };
      },
      async insert(row) {
        inserted.push({ table, row });
      },
    });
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
    return { controller, inserted };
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

  it('rejects duplicate workspace names regardless of kind', async () => {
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
      const { controller, inserted } = createIrdmsRefController(body, true);
      await controller.add();
      assert.strictEqual(inserted.length, 0);
      assert.strictEqual(controller.ctx.body.error, '项目名称已存在');
    }
  });

  it('checks workspace name availability for live validation', async () => {
    const builderFor = (rows) => () => ({
      where: (condition) => ({
        first: async () => {
          assert.strictEqual(condition.owner_username, 'alice');
          return rows.length > 0 ? rows[0] : null;
        },
      }),
    });
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      query: { workspace_name: '  Available workspace  ' },
      state: { user: { username: 'alice' } },
      logger: { error: () => {} },
    };
    controller.getKnex = () => builderFor([]);

    await controller.checkName();

    assert.strictEqual(controller.ctx.body.code, 0);
    assert.strictEqual(controller.ctx.body.data.available, true);

    controller.ctx = {
      query: { workspace_name: 'Existing workspace' },
      state: { user: { username: 'alice' } },
      logger: { error: () => {} },
    };
    controller.getKnex = () => builderFor([{ workspace_id: 'workspace-1' }]);

    await controller.checkName();

    assert.strictEqual(controller.ctx.body.code, 0);
    assert.strictEqual(controller.ctx.body.data.available, false);
  });

  it('requires a workspace name for availability checks', async () => {
    const controller = Object.create(TeamController.prototype);
    controller.ctx = {
      query: { workspace_name: '   ' },
      logger: { error: () => {} },
    };
    controller.getKnex = () => {
      throw new Error('should not query an empty workspace name');
    };

    await controller.checkName();

    assert.strictEqual(controller.ctx.body.code, -1);
    assert.strictEqual(controller.ctx.body.error, '缺少必要参数 workspace_name');
  });

  it('returns the IRDMS project reference with team directory reads', async () => {
    const queryCalls = [];
    const builder = {};
    for (const method of ['join', 'leftJoin', 'select', 'where', 'whereNot', 'orderBy']) {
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
      query: { username: 'alice' },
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
    function createRenameController(body, irdmsRef = null, duplicateWorkspace = null) {
      let patch;
      const workspace = { workspace_id: 'workspace-1', owner_username: 'alice' };
      const builderFor = (table) => ({
        where(condition) {
          return {
            whereNot() {
              return {
                async first() {
                  return condition.owner_username === workspace.owner_username
                    ? duplicateWorkspace
                    : null;
                },
              };
            },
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

    it('rejects a duplicate name and skips the update', async () => {
      const { controller, patch } = createRenameController({
        workspace_id: 'workspace-1',
        workspace_name: 'Duplicated workspace',
        operator_member_id: 'member-1',
        description: 'Updated description',
      }, null, { workspace_id: 'workspace-2' });

      await controller.rename();

      assert.strictEqual(controller.ctx.body.code, -1);
      assert.strictEqual(controller.ctx.body.error, '项目名称已存在');
      assert(!patch());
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
});
