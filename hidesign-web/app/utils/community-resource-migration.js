'use strict';
// CommonJS compatibility: Egg 2 loads this server without a TypeScript loader.
const { createHash } = require('node:crypto');
const { getSharedSpaceTeamId, getSharedSpaceMemberId } = require('./ids');
const blobStore = require('./blob-store');

function organizationFromVerifiedProfile(info) {
  if (!info || typeof info !== 'object') return null;
  const path = typeof info.departmentPath === 'string' ? info.departmentPath
    : typeof info.departmentDetail === 'string' ? info.departmentDetail : '';
  const parts = path.split(/[\\/]/).map(value => value.trim()).filter(Boolean);
  const name = parts[1] || (typeof info.department === 'string' ? info.department.trim() : '');
  if (!name) return null;
  const code = info.department === name && typeof info.departmentCode === 'string' ? info.departmentCode.trim() : '';
  return { id: code || parts.slice(0, 2).join('/') || name, name };
}

function metadataOf(resource) {
  try { const value = typeof resource.metadata === 'string' ? JSON.parse(resource.metadata) : resource.metadata; return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}

function migrationPlan({ resources, memberships, organizations, targetMembers = [], username, targetWorkspaceId = getSharedSpaceTeamId() }) {
  const items = [];
  for (const resource of [...resources].sort((a, b) => a.id.localeCompare(b.id))) {
    const member = memberships.find(row => row.workspace_id === resource.workspace_id && row.username === username);
    if (!member || !['owner', 'admin', 'member'].includes(member.role)) continue;
    if (!['owner', 'admin'].includes(member.role) && resource.owner_username !== username) continue;
    const metadata = metadataOf(resource);
    if (!['skill', 'mcp'].includes(resource.kind) || resource.workspace_id === targetWorkspaceId
      || resource.deleted_at || metadata.communitySourceResourceId || metadata.publicationSourceType === 'local_import') continue;
    const owner = resource.owner_username;
    const organization = organizations.find(row => row.username === owner);
    const targetMemberId = owner ? getSharedSpaceMemberId(owner) : null;
    const targetMember = targetMembers.find(row => row.workspace_member_id === targetMemberId || row.username === owner);
    const targetConflict = targetMember && (targetMember.username !== owner || targetMember.workspace_member_id !== targetMemberId || !['owner', 'admin', 'member'].includes(targetMember.role));
    const reason = !owner ? 'CREATOR_NOT_FOUND' : !organization ? 'CREATOR_ORGANIZATION_UNAVAILABLE'
      : targetConflict ? 'TARGET_OWNER_UNAVAILABLE' : resource.pending_upload ? 'UPLOAD_IN_PROGRESS' : resource.kind === 'skill' && !resource.snapshot_ready ? 'SKILL_SNAPSHOT_INCOMPLETE' : null;
    items.push({
      resourceId: resource.id, kind: resource.kind,
      title: metadata.title || metadata.label || metadata.name || metadata.localId || resource.id,
      sourceWorkspaceId: resource.workspace_id, sourceOwnerMemberId: resource.owner_member_id,
      ownerUsername: owner || null, targetWorkspaceId,
      targetOwnerMemberId: owner ? getSharedSpaceMemberId(owner) : null,
      department: organization ? { id: organization.department_id, name: organization.department_name } : null,
      updatedAt: resource.updated_at instanceof Date ? resource.updated_at.toISOString() : String(resource.updated_at), status: reason ? 'blocked' : 'ready', reason,
    });
  }
  const planId = createHash('sha256').update(JSON.stringify({ username, items })).digest('hex');
  return { planId, items, readyCount: items.filter(item => item.status === 'ready').length, blockedCount: items.filter(item => item.status === 'blocked').length };
}

async function saveVerifiedOrganization(k, username, info) {
  const organization = organizationFromVerifiedProfile(info);
  if (organization) await k('community_user_organizations').insert({
    username, department_id: organization.id, department_name: organization.name,
  }).onConflict('username').merge({ department_id: organization.id, department_name: organization.name, verified_at: k.fn.now() });
  return organization;
}

async function loadSnapshot(k, username, lock = false) {
  const memberships = await k('workspace_members').where({ username }).whereNot('workspace_id', getSharedSpaceTeamId());
  const workspaceIds = memberships.filter(row => ['owner', 'admin', 'member'].includes(row.role)).map(row => row.workspace_id);
  if (!workspaceIds.length) return { resources: [], memberships, organizations: [], username };
  let query = k('resources as r').leftJoin('workspace_members as creator', function () {
    this.on('creator.workspace_id', 'r.workspace_id').andOn('creator.workspace_member_id', 'r.owner_member_id');
  }).whereIn('r.workspace_id', workspaceIds).whereIn('r.kind', ['skill', 'mcp']).whereNull('r.deleted_at')
    .select('r.*', 'creator.username as owner_username');
  if (lock) query = query.forUpdate('r');
  const resources = await query;
  const organizations = resources.length ? await k('community_user_organizations')
    .whereIn('username', resources.map(row => row.owner_username).filter(Boolean)) : [];
  for (const resource of resources) {
    resource.pending_upload = Boolean(await k('pending_version_uploads').where({ resource_id: resource.id }).first());
    const published = resource.kind === 'skill' && await k('resource_refs').where({ resource_id: resource.id, ref: 'published' }).first();
    resource.snapshot_ready = resource.kind !== 'skill' || Boolean(published);
    if (resource.kind === 'skill' && resource.snapshot_ready) {
      const versions = await k('resource_versions').where({ resource_id: resource.id });
      if (!versions.some(version => version.id === published.version_id)) { resource.snapshot_ready = false; continue; }
      const referenced = await k('resource_version_blobs').whereIn('version_id', versions.map(row => row.id));
      for (const version of versions) {
        try {
          const manifest = JSON.parse((await blobStore.readBlob(version.manifest_digest)).toString('utf8'));
          const linked = new Set(referenced.filter(row => row.version_id === version.id).map(row => row.digest));
          if (!Array.isArray(manifest.entries) || !manifest.entries.length || manifest.entries.some(entry => !linked.has(entry.digest))) resource.snapshot_ready = false;
        } catch { resource.snapshot_ready = false; }
      }
      for (const digest of new Set([...versions.map(row => row.manifest_digest), ...referenced.map(row => row.digest)])) {
        if (!await blobStore.exists(digest)) { resource.snapshot_ready = false; break; }
      }
    }
  }
  const owners = resources.map(row => row.owner_username).filter(Boolean);
  const targetMembers = owners.length ? await k('workspace_members').where({ workspace_id: getSharedSpaceTeamId() })
    .where(function () { this.whereIn('username', owners).orWhereIn('workspace_member_id', owners.map(getSharedSpaceMemberId)); }) : [];
  return { resources, memberships, organizations, targetMembers, username };
}

function sanitizedMcp(metadata) {
  const clean = {};
  for (const key of ['id', 'templateId', 'label', 'description', 'transport', 'category', 'authMode', 'homepage', 'example', 'command', 'args', 'url', 'logoKey', 'publisherName']) {
    if (metadata[key] !== undefined) clean[key] = metadata[key];
  }
  for (const key of ['envFields', 'headerFields']) if (Array.isArray(metadata[key])) {
    clean[key] = metadata[key].map(field => Object.fromEntries(['key', 'label', 'required', 'secret'].filter(name => field[name] !== undefined).map(name => [name, field[name]])));
  }
  return clean;
}

async function planMigration(k, username, verifiedProfile) {
  await saveVerifiedOrganization(k, username, verifiedProfile);
  return migrationPlan(await loadSnapshot(k, username));
}

async function applyMigration(k, username, planId, verifiedProfile) {
  if (typeof planId !== 'string' || !/^[a-f0-9]{64}$/.test(planId)) throw Object.assign(new Error('INVALID_MIGRATION_PLAN'), { status: 400 });
  await saveVerifiedOrganization(k, username, verifiedProfile);
  return k.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['community-resource-migration']);
    const applied = await trx('community_resource_migrations').where({ plan_id: planId, operator_username: username });
    if (applied.length) return { migratedCount: applied.length, alreadyApplied: true };
    const snapshot = await loadSnapshot(trx, username, true);
    const plan = migrationPlan(snapshot);
    if (plan.planId !== planId) throw Object.assign(new Error('MIGRATION_PLAN_CHANGED'), { status: 409 });
    const ready = plan.items.filter(item => item.status === 'ready');
    for (const item of ready) {
      const creator = await trx('workspace_members').where({ workspace_id: item.sourceWorkspaceId, workspace_member_id: item.sourceOwnerMemberId }).first();
      await trx('workspace_members').insert({
        workspace_id: item.targetWorkspaceId, workspace_member_id: item.targetOwnerMemberId,
        username: item.ownerUsername, displayname: creator.displayname,
        email: creator.email, role: 'member',
      }).onConflict(['workspace_id', 'workspace_member_id']).ignore();
      const versions = await trx('resource_versions').where({ resource_id: item.resourceId });
      const blobs = await trx('resource_version_blobs').whereIn('version_id', versions.map(row => row.id));
      const digests = [...new Set([...versions.map(row => row.manifest_digest), ...blobs.map(row => row.digest)])];
      if (digests.length) await trx('workspace_blob_refs').insert(digests.map(digest => ({ workspace_id: item.targetWorkspaceId, digest }))).onConflict().ignore();
      const source = snapshot.resources.find(row => row.id === item.resourceId);
      await trx('resources').where({ id: item.resourceId, workspace_id: item.sourceWorkspaceId }).update({
        workspace_id: item.targetWorkspaceId, owner_member_id: item.targetOwnerMemberId,
        scope: `department:${item.department.id}`,
        ...(item.kind === 'mcp' ? { metadata: JSON.stringify(sanitizedMcp(metadataOf(source))) } : {}),
      });
      await trx('workspace_resource_shares').where({ resource_id: item.resourceId, home_workspace_id: item.sourceWorkspaceId }).update({ home_workspace_id: item.targetWorkspaceId });
      await trx('community_resource_migrations').insert({
        resource_id: item.resourceId, source_workspace_id: item.sourceWorkspaceId,
        source_owner_member_id: item.sourceOwnerMemberId, target_workspace_id: item.targetWorkspaceId,
        target_owner_member_id: item.targetOwnerMemberId, owner_username: item.ownerUsername,
        department_id: item.department.id, department_name: item.department.name,
        plan_id: planId, operator_username: username,
      });
    }
    return { migratedCount: ready.length, blockedCount: plan.blockedCount, alreadyApplied: false };
  });
}

module.exports = { organizationFromVerifiedProfile, migrationPlan, planMigration, applyMigration, saveVerifiedOrganization, sanitizedMcp };
