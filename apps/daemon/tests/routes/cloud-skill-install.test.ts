import type { SkillsResponse, TeamSkillCatalogResponse } from '@open-design/contracts';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startServer, type StartServerResult } from '../../src/server.js';
import { ensureWorkspaceResource, openDatabase } from '../../src/db.js';
import { teamResourceMaterializationDir } from '../../src/collab/team-resource-materialization.js';
import { HdwCloudError } from '../../src/integrations/hdw-cloud.js';
import type { TeamResourceRequestScope } from '../../src/collab/team-resource-share.js';
import type { WorkspaceTeamResourceRefreshInput, WorkspaceTeamResourceRefreshResult } from '../../src/collab/workspace-resources-reconciler.js';

const remote = vi.hoisted(() => ({
  getResource: vi.fn(), pullResource: vi.fn(), downloadBlob: vi.fn(), listResources: vi.fn(), publishResource: vi.fn(),
  uploadBlob: vi.fn(), removeResource: vi.fn(),
  checkResource: vi.fn(),
  getMaasSkill: vi.fn(), downloadMaasSkill: vi.fn(), listMaasSkills: vi.fn(),
  request: vi.fn(), queryCommunityStats: vi.fn(),
  refreshTeam: undefined as undefined | ((input: WorkspaceTeamResourceRefreshInput<TeamResourceRequestScope>) => Promise<WorkspaceTeamResourceRefreshResult>),
}));
vi.mock('../../src/collab/workspace-resources-reconciler.js', async (original) => {
  const actual = await original<typeof import('../../src/collab/workspace-resources-reconciler.js')>();
  return { ...actual, createWorkspaceTeamResourceEventCoordinator: (deps: Parameters<typeof actual.createWorkspaceTeamResourceEventCoordinator<TeamResourceRequestScope>>[0]) => {
    const coordinator = actual.createWorkspaceTeamResourceEventCoordinator(deps);
    remote.refreshTeam = (input) => coordinator.refresh(input);
    return coordinator;
  } };
});
vi.mock('../../src/http/hdw.js', async (original) => ({
  ...await original<typeof import('../../src/http/hdw.js')>(),
  fetchHdwTeams: async () => [{ workspace_id: 'test-team', workspace_member_id: 'owner', role: 'owner' }],
  fetchSharedSpaceInfo: async () => ({ workspace_id: 'test-personal', workspace_member_id: 'owner' }),
  fetchHdwMarketplaceManifestText: async () => '',
}));
vi.mock('../../src/integrations/maas-skillhub.js', async (original) => ({
  ...await original<typeof import('../../src/integrations/maas-skillhub.js')>(),
  createMaasSkillhubClient: () => ({ getSkill: remote.getMaasSkill, downloadSkillInto: remote.downloadMaasSkill, listSkills: remote.listMaasSkills }),
}));
vi.mock('../../src/integrations/hdw-cloud.js', async (original) => ({
  ...await original<typeof import('../../src/integrations/hdw-cloud.js')>(),
  createHdwCloudClientFromEnv: () => ({ ...remote, getTeamProject: async () => null }),
}));

let runtime: StartServerResult;
let skillId: string;
let root: string;
const headers = {
  'x-od-workspace-id': 'test-personal', 'x-od-workspace-member-id': 'owner', 'x-od-workspace-type': 'team',
};

beforeEach(async () => {
  vi.stubEnv('OD_DISABLE_AUTO_IMPORT', '1');
  vi.clearAllMocks();
  skillId = `skill-test-team-${crypto.randomUUID()}`;
  root = path.join(process.env.OD_DATA_DIR!, 'skills');
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', ownerMemberId: 'owner',
    metadata: { localId: skillId }, version: 1, versionId: 'same-version' });
  remote.pullResource.mockResolvedValue({ version: 1, versionId: 'same-version', missingBlobs: [],
    manifest: { entries: [{ path: 'SKILL.md', digest: 'remote-digest' }] } });
  remote.downloadBlob.mockResolvedValue(Buffer.from('---\nname: Remote Skill\n---\nRemote contents'));
  remote.listResources.mockResolvedValue([]);
  runtime = await startServer({ port: 0, returnServer: true }) as StartServerResult;
});

afterEach(async () => {
  await runtime?.shutdown();
  if (runtime?.server.listening) await new Promise<void>(resolve => runtime.server.close(() => resolve()));
  vi.unstubAllEnvs();
});

async function install() {
  return fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/install`, { method: 'POST', headers });
}

it('keeps the original department on withdrawn Skill cards without restoring visibility', async () => {
  remote.request.mockResolvedValueOnce({ payload: { code: 0, data: { resources: [
    { id: 'withdrawn', scope: null, publicationStatus: 'unpublished', metadata: { communityUnpublishedScope: 'department:platform' } },
    { id: 'historical', scope: 'department:former', publicationDepartment: { id: 'former', name: '原部门' } },
  ] } } });
  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud?scope=community&owner_member_id=owner&include_unpublished=true`, {
    headers: { ...headers, 'x-od-workspace-id': 'test-personal' },
  });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ skills: [
    { resourceId: 'withdrawn', scope: null, publicationStatus: 'unpublished', publicationDepartment: { id: 'platform' } },
    { resourceId: 'historical', publicationDepartment: { id: 'former', name: '原部门' } },
  ] });
});

it('lists HiDesign Skills before MaaS Skills in the default community order', async () => {
  const requestHeaders = { ...headers, 'x-od-workspace-id': 'test-personal' };
  remote.listMaasSkills.mockResolvedValueOnce({ workspaceId: 'maas-workspace', skills: [
    { id: 'maas-skill', skillName: 'MaaS Skill' },
  ] });
  remote.queryCommunityStats.mockResolvedValueOnce([]);
  remote.request.mockResolvedValueOnce({ payload: { code: 0, data: { resources: [
    { id: 'hidesign-skill', ownerMemberId: 'publisher', metadata: { title: 'HiDesign Skill' } },
  ] } } });

  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud?scope=community&source=all`, { headers: requestHeaders });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ skills: [
    { resourceId: 'hidesign-skill', provider: 'hdw' },
    { resourceId: 'maas-skill', provider: 'maas-skillhub' },
  ] });
});

it.each([
  ['test-personal', 'public'],
  ['test-team', 'public'],
  ['test-personal', 'department:test-department'],
  ['test-team', 'department:test-department'],
])('keeps a community Skill added in %s with scope %s after team reconciliation', async (workspaceId, resourceScope) => {
  headers['x-od-workspace-id'] = workspaceId;
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', ownerMemberId: 'publisher',
    scope: resourceScope, metadata: { localId: 'hui-design-demo' },
    version: 1, versionId: 'same-version' });
  remote.downloadBlob.mockResolvedValue(Buffer.from('---\nname: hui-design-demo\n---\nCommunity contents'));
  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/install?source=hdw&home_workspace_id=publisher-workspace`, {
    method: 'POST', headers,
  });
  expect(response.status).toBe(200);
  const installed = async () => {
    const response = await fetch(`${runtime.url}/api/skills`, { headers });
    expect(response.status).toBe(200);
    const body = await response.json() as { skills: Array<{ id: string; cloudResourceId?: string }> };
    return body.skills.find((skill) => skill.id === 'hui-design-demo');
  };
  expect(await installed()).toMatchObject({ cloudResourceId: skillId });
  const refresh = await remote.refreshTeam!({ workspaceId, resourceKind: 'skill', reason: 'poll',
    scope: { principal: { teamId: workspaceId, memberId: 'owner', role: 'owner', lifecycleState: 'active', workspaceType: 'team' }, canShare: true } });
  expect(refresh.failedKinds).toEqual([]);
  expect(await installed()).toMatchObject({ cloudResourceId: skillId });
  remote.listResources.mockResolvedValue([{ id: 'same-named-team-skill', kind: 'skill',
    ownerMemberId: 'teammate', metadata: { localId: 'hui-design-demo' }, version: 1, versionId: 'team-version' }]);
  expect((await remote.refreshTeam!({ workspaceId, resourceKind: 'skill', reason: 'poll',
    scope: { principal: { teamId: workspaceId, memberId: 'owner', role: 'owner', lifecycleState: 'active', workspaceType: 'team' }, canShare: true } })).failedKinds).toEqual([]);
  expect(await installed()).toMatchObject({ cloudResourceId: skillId });
  expect((await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/uninstall`, { method: 'DELETE', headers })).status).toBe(200);
  expect(await installed()).toBeUndefined();
});

it('keeps an explicitly added source when it leaves the former team catalog', async () => {
  headers['x-od-workspace-id'] = 'test-team';
  expect((await install()).status).toBe(200);
  const refresh = await remote.refreshTeam!({ workspaceId: 'test-team', resourceKind: 'skill', reason: 'poll',
    scope: { principal: { teamId: 'test-team', memberId: 'owner', role: 'owner', lifecycleState: 'active', workspaceType: 'team' }, canShare: true } });
  expect(refresh.failedKinds).toEqual([]);
  const response = await fetch(`${runtime.url}/api/skills`, { headers });
  const body = await response.json() as { skills: Array<{ id: string }> };
  expect(body.skills.some((skill) => skill.id === skillId)).toBe(true);
});

it.each(['test-personal', 'test-team'])('downloads the remote Skill in %s even when the owner has a local source', async (workspaceId) => {
  headers['x-od-workspace-id'] = workspaceId;
  const localDir = path.join(root, skillId);
  await mkdir(localDir, { recursive: true });
  await writeFile(path.join(localDir, 'SKILL.md'), 'Local author contents');
  ensureWorkspaceResource(openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! }), 'skill', workspaceId, skillId, {
    visibility: 'personal', resourceState: 'active', createdByWorkspaceMemberId: 'owner',
  });
  const response = await install();
  expect(response.status).toBe(200);
  expect(remote.pullResource).toHaveBeenCalledWith(workspaceId, skillId, 'published');
  expect(remote.downloadBlob).toHaveBeenCalledWith(workspaceId, 'remote-digest');
  const target = teamResourceMaterializationDir(root, workspaceId, skillId, skillId);
  expect(await readFile(path.join(target, 'SKILL.md'), 'utf8')).toContain('Remote contents');
  expect(await readFile(path.join(localDir, 'SKILL.md'), 'utf8')).toBe('Local author contents');
});

it.each(['test-personal', 'test-team'])('reads the remote Skill in %s on repeated adds and preserves the installed copy if the remote read fails', async (workspaceId) => {
  headers['x-od-workspace-id'] = workspaceId;
  expect((await install()).status).toBe(200);
  remote.pullResource.mockRejectedValue(new Error('remote snapshot unavailable'));
  const response = await install();
  expect(response.status).toBe(500);
  expect(remote.pullResource).toHaveBeenCalledTimes(2);
  const target = teamResourceMaterializationDir(root, workspaceId, skillId, skillId);
  expect(existsSync(target)).toBe(true);
  expect(await readFile(path.join(target, 'SKILL.md'), 'utf8')).toContain('Remote contents');
});

it('lists team cloud resources without adding them, and reports explicit install/uninstall accurately', async () => {
  headers['x-od-workspace-id'] = 'test-team';
  const localId = `review-${crypto.randomUUID()}`;
  const cloud = { id: skillId, kind: 'skill', ownerMemberId: 'teammate',
    metadata: { localId, title: 'Shared review' }, version: 1, versionId: 'same-version' };
  remote.listResources.mockResolvedValue([cloud]);
  remote.getResource.mockResolvedValue(cloud);
  remote.downloadBlob.mockResolvedValue(Buffer.from(`---\nname: ${localId}\n---\nRemote contents`));
  const catalog = async () => {
    const response = await fetch(`${runtime.url}/api/workspace/skills/team`, { headers });
    expect(response.status).toBe(200);
    return await response.json() as TeamSkillCatalogResponse;
  };
  const target = teamResourceMaterializationDir(root, 'test-team', localId, localId);
  const refresh = () => remote.refreshTeam!({ workspaceId: 'test-team', resourceKind: 'skill', reason: 'poll',
    scope: { principal: { teamId: 'test-team', memberId: 'owner', role: 'owner', lifecycleState: 'active', workspaceType: 'team' }, canShare: true } });
  expect((await refresh()).failedKinds).toEqual([]);
  expect((await catalog()).resources).toMatchObject([{ resourceId: skillId,
    installation: { status: 'not_installed', versionId: null } }]);
  expect(remote.pullResource).not.toHaveBeenCalled();
  expect(existsSync(target)).toBe(false);
  expect((await install()).status).toBe(200);
  expect((await catalog()).resources).toMatchObject([{ resourceId: skillId,
    installation: { status: 'installed', versionId: 'same-version' } }]);
  remote.listResources.mockResolvedValue([{ ...cloud, version: 2, versionId: 'new-version' }]);
  expect((await refresh()).failedKinds).toEqual([]);
  expect((await catalog()).resources).toMatchObject([{ versionId: 'new-version',
    installation: { status: 'installed', versionId: 'same-version' } }]);
  expect((await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/uninstall`,
    { method: 'DELETE', headers })).status).toBe(200);
  expect((await refresh()).failedKinds).toEqual([]);
  expect((await catalog()).resources).toMatchObject([{ resourceId: skillId,
    installation: { status: 'not_installed', versionId: null } }]);
  expect(remote.pullResource).toHaveBeenCalledTimes(1);
  expect(existsSync(target)).toBe(false);
});

it('includes Skills with opaque cloud IDs and excludes community publication copies', async () => {
  headers['x-od-workspace-id'] = 'test-team';
  remote.listResources.mockResolvedValue([
    { id: 'opaque-cloud-id', kind: 'skill', ownerMemberId: 'teammate', metadata: { localId: 'review', title: 'Review' } },
    { id: 'publication-copy', kind: 'skill', metadata: { communitySourceResourceId: 'opaque-cloud-id', title: 'Published' } },
  ]);
  const response = await fetch(`${runtime.url}/api/workspace/skills/team`, { headers });
  expect(response.status).toBe(200);
  const body = await response.json() as TeamSkillCatalogResponse;
  expect(body.resources).toHaveLength(1);
  expect(body.resources[0]).toMatchObject({ resourceId: 'opaque-cloud-id', localId: 'review', title: 'Review' });
  expect(remote.pullResource).not.toHaveBeenCalled();
});


it('updates the exact installation, preserves it on failure, and reports the pulled version', async () => {
  headers['x-od-workspace-id'] = 'test-team';
  const update = () => fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/install?update=1`, { method: 'POST', headers });
  expect((await update()).status).toBe(404);
  expect(remote.pullResource).not.toHaveBeenCalled();
  expect((await install()).status).toBe(200);
  const target = teamResourceMaterializationDir(root, 'test-team', skillId, skillId);
  const manifestPath = path.join(target, 'SKILL.md');
  remote.pullResource.mockResolvedValue({ version: 2, versionId: 'pulled-version', missingBlobs: [],
    manifest: { entries: [{ path: 'SKILL.md', digest: 'new-digest' }] } });
  remote.downloadBlob.mockRejectedValueOnce(new Error('blob unavailable'));
  expect((await update()).status).toBe(500);
  expect(await readFile(manifestPath, 'utf8')).toContain('Remote contents');
  remote.downloadBlob.mockResolvedValue(Buffer.from('# Updated instructions'));
  const response = await update();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ installed: true, localId: skillId, versionId: 'pulled-version' });
  expect(await readFile(manifestPath, 'utf8')).toBe('# Updated instructions');
  const { skills } = await (await fetch(`${runtime.url}/api/skills`, { headers })).json() as SkillsResponse;
  expect(skills.find((skill) => skill.id === skillId)).toMatchObject({
    cloudResourceId: skillId, installedCloudVersionId: 'pulled-version',
  });
});

it('keeps personal name checks separate from the community upload precheck', async () => {
  const requestHeaders = { ...headers, 'x-od-workspace-id': 'test-personal' };
  const url = `${runtime.url}/api/workspace/skills/cloud/check?title=hui-design-demo`;
  remote.checkResource.mockResolvedValueOnce({ exists: false }).mockResolvedValueOnce({ exists: true, conflict: 'community' });
  const personal = await fetch(url, { headers: requestHeaders });
  const community = await fetch(url + '&scope=community', { headers: requestHeaders });
  expect([personal.status, community.status]).toEqual([200, 200]);
  expect(await personal.json()).toEqual({ exists: false });
  expect(await community.json()).toEqual({ exists: true, conflict: 'community' });
  expect(remote.checkResource.mock.calls).toEqual([
    ['test-personal', 'skill', 'hui-design-demo', false],
    ['test-personal', 'skill', 'hui-design-demo', true],
  ]);
});

it('isolates new same-name uploads while keeping one resource ID across upload phases', async () => {
  const workspaceId = 'test-personal';
  const requestHeaders = { ...headers, 'x-od-workspace-id': workspaceId };
  const upload = () => {
    const form = new FormData();
    form.append('files', new Blob(['---\nname: hui-design-demo\n---\n# New instructions']), 'SKILL.md');
    return fetch(`${runtime.url}/api/workspace/skills/cloud/upload`, { method: 'POST', headers: requestHeaders, body: form });
  };
  remote.publishResource
    .mockImplementationOnce(async (_workspace, _resource, request) => ({
      version: 1, versionId: 'pending', missingBlobs: [request.manifest.entries[0].digest],
    }))
    .mockResolvedValueOnce({ version: 1, versionId: 'first', missingBlobs: [] })
    .mockRejectedValueOnce(new HdwCloudError(409, 'RESOURCE_NAME_CONFLICT'));
  remote.uploadBlob.mockResolvedValue(undefined);
  remote.removeResource.mockResolvedValue(undefined);

  const first = await upload();
  expect(first.status).toBe(200);
  const { resourceId } = await first.json() as { resourceId: string };
  expect(resourceId).not.toBe('skill-test-personal-hui-design-demo');
  expect(remote.publishResource.mock.calls.map(call => call[1])).toEqual([resourceId, resourceId]);
  expect(remote.uploadBlob).toHaveBeenCalledOnce();

  const duplicate = await upload();
  expect(duplicate.status).toBe(409);
  await expect(duplicate.json()).resolves.toMatchObject({ error: 'RESOURCE_NAME_CONFLICT' });
  const attemptedId = remote.publishResource.mock.calls[2]?.[1];
  expect(attemptedId).not.toBe(resourceId);
  expect(remote.removeResource).toHaveBeenCalledExactlyOnceWith(workspaceId, attemptedId);
});

it.each([null, 'public'] as const)('replaces a Skill package with scope %s under the same resource ID', async (scope) => {
  headers['x-od-workspace-id'] = 'test-team';
  const metadata = { localId: 'original-id', title: 'Original Skill', category: 'data_analysis', logoKey: 'research',
    ...(scope ? { publicationSourceType: 'local_import', publishedAt: '2026-01-01' } : {}) };
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', ownerMemberId: 'owner', scope, metadata });
  remote.publishResource.mockResolvedValue({ version: 2, versionId: 'new-version', missingBlobs: [] });
  const form = new FormData();
  form.append('files', new Blob(['---\nname: replacement\n---\n# New Instructions']), 'SKILL.md');
  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud/upload?resource_id=${skillId}`, {
    method: 'POST', headers, body: form,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ resourceId: skillId, localId: 'original-id', version: 2 });
  expect(remote.publishResource).toHaveBeenCalledOnce();
  expect(remote.publishResource).toHaveBeenCalledWith('test-team', skillId, expect.objectContaining({
    kind: 'skill', ownerMemberId: 'owner', metadata, updateOnly: true,
    manifest: { entries: [expect.objectContaining({ path: 'SKILL.md' })] },
    ...(scope ? { scope } : {}),
  }));
});

it.each([
  ['another-owner', {}, 403],
  ['owner', { publicationSourceType: 'reference', communitySourceResourceId: 'source' }, 409],
] as const)('rejects a package replacement that cannot be edited directly (%s)', async (ownerMemberId, metadata, status) => {
  headers['x-od-workspace-id'] = 'test-team';
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', scope: 'public', ownerMemberId, metadata });
  const form = new FormData();
  form.append('files', new Blob(['# New Instructions']), 'SKILL.md');
  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud/upload?resource_id=${skillId}`, {
    method: 'POST', headers, body: form,
  });
  expect(response.status).toBe(status);
  expect(remote.publishResource).not.toHaveBeenCalled();
});

it('updates a MaaS package in place after validating the entire replacement', async () => {
  headers['x-od-workspace-id'] = 'test-team';
  const remoteId = crypto.randomUUID();
  const localId = `maas-review-${remoteId}`;
  const request = (update = false) => fetch(
    `${runtime.url}/api/workspace/skills/cloud/${remoteId}/install?source=maas-skillhub${update ? '&update=1' : ''}`,
    { method: 'POST', headers },
  );
  let version = 'v1';
  remote.getMaasSkill.mockImplementation(async () => {
    return { workspaceId: 'maas', skill: { id: remoteId, skillName: localId, skillVersion: version } };
  });
  remote.downloadMaasSkill.mockImplementation(async (_workspace, _id, folder) => {
    await writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${localId}\n---\n# Instructions ${version}`);
    if (version === 'v1') await writeFile(path.join(folder, 'old.md'), 'Removed in v2');
  });
  expect((await request()).status).toBe(200);
  const installedPath = path.join(root, `maas-skill-${remoteId}`);
  version = 'v2';
  remote.downloadMaasSkill.mockRejectedValueOnce(new Error('archive unavailable'));
  expect((await request(true)).status).toBe(502);
  expect(await readFile(path.join(installedPath, 'SKILL.md'), 'utf8')).toContain('Instructions v1');
  const updated = await request(true);
  expect(updated.status).toBe(200);
  expect(await updated.json()).toEqual({ installed: true, localId, versionId: 'v2' });
  expect(await readFile(path.join(installedPath, 'SKILL.md'), 'utf8')).toContain('Instructions v2');
  expect(existsSync(path.join(installedPath, 'old.md'))).toBe(false);
  const { skills } = await (await fetch(`${runtime.url}/api/skills`, { headers })).json() as SkillsResponse;
  expect(skills.find((skill) => skill.id === localId)).toMatchObject({
    cloudResourceId: `maas-skillhub:${remoteId}`, installedCloudVersionId: 'v2',
  });
});
