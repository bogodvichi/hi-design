import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { migrationPlan, organizationFromVerifiedProfile, sanitizedMcp } = require('../../../../app/utils/community-resource-migration.js');
const { getSharedSpaceTeamId, getSharedSpaceMemberId } = require('../../../../app/utils/ids.js');

const source = { id: 'original', kind: 'skill', workspace_id: 'team', owner_member_id: 'team-bob', owner_username: 'bob', metadata: { title: 'Design' }, updated_at: '1', snapshot_ready: true };
const organization = { username: 'bob', department_id: 'platform', department_name: '技术平台部' };
function plan(role = 'admin', resources = [source], organizations = [organization]) {
  return migrationPlan({ username: 'alice', memberships: [{ username: 'alice', workspace_id: 'team', role }], resources, organizations });
}
test('manager migration preserves the creator instead of assigning the operator', () => {
  const result = plan();
  assert.equal(result.readyCount, 1);
  assert.equal(result.items[0].resourceId, source.id);
  assert.equal(result.items[0].ownerUsername, 'bob');
  assert.equal(result.items[0].targetOwnerMemberId, getSharedSpaceMemberId('bob'));
  assert.equal(result.items[0].targetWorkspaceId, getSharedSpaceTeamId());
  assert.deepEqual(result.items[0].department, { id: 'platform', name: '技术平台部' });
});
test('formal members can only migrate their own resources, guests and strangers cannot migrate', () => {
  assert.equal(plan('member').items.length, 0);
  assert.equal(plan('member', [{ ...source, owner_username: 'alice' }], [{ ...organization, username: 'alice' }]).readyCount, 1);
  assert.equal(plan('guest').items.length, 0);
  assert.equal(plan('admin', [{ ...source, workspace_id: 'another-team' }]).items.length, 0);
});
test('missing identities, organizations, pending uploads and incomplete Skill versions remain blocked', () => {
  for (const [resource, organizations, reason] of [
    [{ ...source, owner_username: null }, [organization], 'CREATOR_NOT_FOUND'],
    [source, [], 'CREATOR_ORGANIZATION_UNAVAILABLE'],
    [{ ...source, pending_upload: true }, [organization], 'UPLOAD_IN_PROGRESS'],
    [{ ...source, snapshot_ready: false }, [organization], 'SKILL_SNAPSHOT_INCOMPLETE'],
  ] as const) {
    const result = plan('admin', [resource] as any, organizations as any);
    assert.equal(result.readyCount, 0); assert.equal(result.items[0].reason, reason);
  }
});
test('detached publications, deleted sources and personal resources are never moved again', () => {
  for (const resource of [
    { ...source, metadata: { communitySourceResourceId: 'another-source' } },
    { ...source, metadata: { publicationSourceType: 'local_import' } },
    { ...source, deleted_at: 'yesterday' }, { ...source, workspace_id: getSharedSpaceTeamId() }, { ...source, kind: 'project' },
  ]) assert.equal(plan('admin', [resource] as any).items.length, 0);
});
test('the reviewed plan changes when ownership, department, availability or content changes', () => {
  const original = plan().planId;
  for (const resource of [{ ...source, updated_at: '2' }, { ...source, snapshot_ready: false }, { ...source, owner_member_id: 'changed' }]) {
    assert.notEqual(plan('admin', [resource]).planId, original);
  }
  assert.notEqual(plan('admin', [source], [{ ...organization, department_id: 'other' }]).planId, original);
  assert.equal(plan().planId, original);
});
test('department resolution uses only the verified profile and the second path segment', () => {
  assert.deepEqual(organizationFromVerifiedProfile({ department: '技术平台部', departmentCode: 'platform', departmentPath: '软件产品研发中心\\技术平台部\\构架开发部\\设计体系管理组' }), { id: 'platform', name: '技术平台部' });
  assert.equal(organizationFromVerifiedProfile(null), null);
  assert.equal(organizationFromVerifiedProfile({ departmentPath: '软件产品研发中心' }), null);
});
test('MCP migration strips connection credentials and field defaults from shared metadata', () => {
  assert.deepEqual(sanitizedMcp({ label: 'Cloud', transport: 'http', url: 'https://example.test', headers: { Authorization: 'secret' }, env: { TOKEN: 'secret' }, headerFields: [{ key: 'Authorization', secret: true, value: 'secret', defaultValue: 'secret' }] }), {
    label: 'Cloud', transport: 'http', url: 'https://example.test', headerFields: [{ key: 'Authorization', secret: true }],
  });
});

test('migration never assigns a resource to a colliding or non-writable personal identity', () => {
  for (const target of [
    { username: 'other', workspace_member_id: getSharedSpaceMemberId('bob'), role: 'member' },
    { username: 'bob', workspace_member_id: 'wrong-namespace', role: 'member' },
    { username: 'bob', workspace_member_id: getSharedSpaceMemberId('bob'), role: 'guest' },
  ]) {
    const result = migrationPlan({ username: 'alice', memberships: [{ username: 'alice', workspace_id: 'team', role: 'admin' }], resources: [source], organizations: [organization], targetMembers: [target] });
    assert.equal(result.items[0].reason, 'TARGET_OWNER_UNAVAILABLE');
    assert.equal(result.readyCount, 0);
  }
});
