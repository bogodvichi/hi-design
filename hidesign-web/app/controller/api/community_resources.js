'use strict';
// CommonJS compatibility controller for the existing Egg 2 server.
const Controller = require('egg').Controller;
const { createKnex } = require('../../utils/knex');
const { getSharedSpaceMemberId } = require('../../utils/ids');
const migration = require('../../utils/community-resource-migration');

function skillDepartmentId(row) {
  const scope = !row.scope || row.scope === 'community-unpublished'
    ? row.metadata.communityUnpublishedScope : row.scope;
  return typeof scope === 'string' && scope.startsWith('department:') ? scope.slice('department:'.length) : null;
}

class CommunityResourcesController extends Controller {
  getKnex() { return this.database ||= createKnex(this.app.config.db); }

  async plan() { return this.run(async k => migration.planMigration(k, this.ctx.state.user.username, this.ctx.state.oaUserInfo)); }
  async migrate() { return this.run(async k => migration.applyMigration(k, this.ctx.state.user.username, this.ctx.request.body?.planId, this.ctx.state.oaUserInfo)); }

  async run(action) {
    try { this.ctx.body = { code: 0, data: await action(this.getKnex()) }; }
    catch (error) {
      this.ctx.status = error.code === '42P01' ? 503 : error.status || 500;
      this.ctx.body = { code: -1, error: error.code === '42P01' ? 'COMMUNITY_MIGRATION_NOT_READY' : error.status ? error.message : 'COMMUNITY_RESOURCE_OPERATION_FAILED' };
      this.ctx.logger.error('[community-resources] %s', error.code || error.message);
    }
  }

  async list() {
    return this.run(async k => {
      const { ctx } = this;
      const { username } = ctx.state.user;
      const { kind, range = 'all', mine, include_unpublished: includeUnpublished } = ctx.query;
      const showUnpublished = mine === 'true' && includeUnpublished === 'true';
      if (!['skill', 'mcp', 'tool'].includes(kind) || !['all', 'department'].includes(range)) {
        throw Object.assign(new Error('INVALID_COMMUNITY_FILTER'), { status: 400 });
      }
      await migration.saveVerifiedOrganization(k, username, ctx.state.oaUserInfo);
      const profile = await k('community_user_organizations').where({ username }).first();
      if (range === 'department' && !profile) throw Object.assign(new Error('ORGANIZATION_UNAVAILABLE'), { status: 503 });
      let query = k('resources as r').leftJoin('workspace_members as owner', function () {
        this.on('owner.workspace_id', 'r.workspace_id').andOn('owner.workspace_member_id', 'r.owner_member_id');
      }).leftJoin('community_resource_migrations as m', 'm.resource_id', 'r.id')
        .leftJoin('resource_refs as rr', function () { this.on('rr.resource_id', 'r.id').andOn('rr.ref', '=', k.raw('?', ['published'])); })
        .leftJoin('resource_versions as rv', 'rv.id', 'rr.version_id')
        .where('r.kind', kind).whereNull('r.deleted_at')
        .where(function () {
          if (mine === 'true' && range === 'all') this.where('r.scope', 'public').orWhere('r.scope', 'like', 'department:_%');
          else {
            if (range === 'all') this.where('r.scope', 'public');
            if (profile) this.orWhere('r.scope', `department:${profile.department_id}`);
          }
          if (showUnpublished) {
            this.orWhere(function () {
              this.where(function () { this.whereNull('r.scope').orWhere('r.scope', 'community-unpublished'); });
              if (range === 'department') this.whereRaw("r.metadata ->> 'communityUnpublishedScope' = ?", [`department:${profile.department_id}`]);
              else this.whereRaw("r.metadata ->> 'communityUnpublishedScope' IS NOT NULL");
            });
          }
        });
      if (mine === 'true') query = query.where('owner.username', username);
      const rows = await query.select('r.*', 'owner.username as owner_username', 'owner.displayname as owner_displayname', 'm.source_workspace_id',
        'm.department_id', 'm.department_name', 'rv.version', 'rv.id as version_id').orderBy('r.updated_at', 'desc');
      // My publications can include departments the publisher has since left.
      const missing = new Set();
      for (const row of rows) {
        row.metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata || {};
        if (kind !== 'skill') continue;
        const id = skillDepartmentId(row);
        if (!id) continue;
        const name = id === profile?.department_id ? profile.department_name
          : id === row.department_id ? row.department_name : undefined;
        row.publicationDepartment = { id, name };
        if (!name) missing.add(id);
      }
      if (missing.size) {
        const departments = await k('community_user_organizations').whereIn('department_id', [...missing])
          .distinctOn('department_id').select('department_id', 'department_name')
          .orderBy('department_id').orderBy('verified_at', 'desc');
        const names = new Map(departments.map(item => [item.department_id, item.department_name]));
        for (const { publicationDepartment } of rows) {
          if (publicationDepartment && !publicationDepartment.name) publicationDepartment.name = names.get(publicationDepartment.id);
        }
      }
      const stats = rows.length ? await k('community_resource_stats').where({ resource_type: kind }).whereIn('resource_id', rows.map(row => row.id)) : [];
      const members = rows.length ? await k('workspace_members').where({ username }).whereIn('workspace_id', rows.map(row => row.workspace_id)) : [];
      return { resources: rows.map(row => ({
        id: row.id, kind: row.kind, ownerMemberId: row.owner_member_id, ownerDisplayName: row.owner_displayname,
        metadata: row.metadata,
        publicationDepartment: row.publicationDepartment,
        version: row.version || null, versionId: row.version_id || null,
        scope: row.scope, createdAt: row.created_at, updatedAt: row.updated_at,
        ...(showUnpublished ? {
          publicationStatus: !row.scope || row.scope === 'community-unpublished' ? 'unpublished' : 'published',
        } : {}),
        homeWorkspaceId: row.workspace_id,
        homeWorkspaceMemberId: members.find(member => member.workspace_id === row.workspace_id)?.workspace_member_id || getSharedSpaceMemberId(username),
        homeWorkspaceType: 'team', canManage: row.owner_username === username,
        previousHomeWorkspaceId: row.source_workspace_id || undefined,
        stats: (() => { const stat = stats.find(item => item.resource_id === row.id); return stat && {
          actionUserCount: Number(stat.action_user_count || 0), actionCount: Number(stat.action_count || 0),
        }; })(),
      })) };
    });
  }
}
module.exports = CommunityResourcesController;
