'use strict';

const assert = require('assert');
const TeamController = require('../../../../app/controller/api/team');

describe('test/app/controller/api/team.test.js', () => {
  function createIrdmsRefController(body, hasDuplicateName = false) {
    const inserted = [];
    const expectedOwnerUsername = typeof body.owner_username === 'string'
      ? body.owner_username.trim()
      : body.owner_username;
    const expectedWorkspaceName = typeof body.workspace_name === 'string'
      ? body.workspace_name.trim()
      : body.workspace_name;
    const trx = (table) => ({
      where(condition) {
        return {
          async first() {
            if (table === 'workspaces'
              && hasDuplicateName
              && condition.owner_username === expectedOwnerUsername
              && condition.workspace_name === expectedWorkspaceName) {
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

  it('rejects duplicate workspace names for the same owner regardless of kind', async () => {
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
      assert.strictEqual(controller.ctx.body.error, '同一用户下项目名称已存在');
    }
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
});
