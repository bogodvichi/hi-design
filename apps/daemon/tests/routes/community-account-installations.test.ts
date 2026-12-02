import path from 'node:path';
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startServer, type StartServerResult } from '../../src/server.js';
import { closeDatabase, openDatabase } from '../../src/db.js';
import { createSkillServerServices } from '../../src/skills/server-services.js';
import { accountResourceScope, accountOwnsLegacyResource } from '../../src/services/account-resources.js';
import { readMcpConfig, buildClaudeMcpJson } from '../../src/mcp-config.js';
import { resolveExternalMcpServersForRun } from '../../src/run-tool-bundle.js';
import * as skillModule from '../../src/skills.js';
import type { TeamResourceRequestScope } from '../../src/collab/team-resource-share.js';
import type { WorkspaceTeamResourceRefreshInput, WorkspaceTeamResourceRefreshResult } from '../../src/collab/workspace-resources-reconciler.js';

const remote = vi.hoisted(() => ({
  user: 'alice', getResource: vi.fn(), pullResource: vi.fn(), downloadBlob: vi.fn(), listResources: vi.fn(),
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
  fetchHdwTeams: async () => [{ workspace_id: 'test-team', workspace_member_id: `${remote.user}-team`, role: 'owner' }],
  fetchSharedSpaceInfo: async () => ({ workspace_id: 'test-personal', workspace_member_id: remote.user }),
  fetchHdwMarketplaceManifestText: async () => '',
}));
vi.mock('../../src/integrations/hdw-cloud.js', async (original) => ({
  ...await original<typeof import('../../src/integrations/hdw-cloud.js')>(),
  createHdwCloudClientFromEnv: () => ({ ...remote, getTeamProject: async () => null }),
}));

vi.mock('../../src/http/hik_logins/hicoo.js', async (original) => ({
  ...await original<typeof import('../../src/http/hik_logins/hicoo.js')>(),
  hicooLogin: async (username: string) => {
    remote.user = username;
    return { ok: true, username, cookies: [{ name: 'synthetic', value: 'test-only', domain: 'example.invalid' }], userInfo: { displayName: username } };
  },
  hicooLogout: async () => {},
  hicooValidate: async () => ({ ok: true, isValid: true, username: remote.user }),
}));
vi.mock('../../src/integrations/uplus-profile.js', async (original) => ({
  ...await original<typeof import('../../src/integrations/uplus-profile.js')>(),
  fetchUplusAvatarOnLogin: async () => ({ ok: false, reason: 'request_error' }),
}));
vi.mock('../../src/services/git-identity.js', () => ({
  configureGitIdentity: async () => {},
}));

let runtime: StartServerResult;
let skillId: string;
let root: string;

beforeEach(async () => {
  vi.stubEnv('OD_DISABLE_AUTO_IMPORT', '1');
  vi.clearAllMocks();
  remote.user = 'alice';
  skillId = `skill-test-team-${crypto.randomUUID()}`;
  root = path.join(process.env.OD_DATA_DIR!, 'skills');
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', ownerMemberId: 'owner',
    metadata: { localId: skillId }, version: 1, versionId: 'same-version' });
  remote.pullResource.mockResolvedValue({ version: 1, versionId: 'same-version', missingBlobs: [],
    manifest: { entries: [{ path: 'SKILL.md', digest: 'remote-digest' }] } });
  remote.downloadBlob.mockResolvedValue(Buffer.from(`---\nname: ${skillId}\n---\nRemote contents`));
  remote.listResources.mockResolvedValue([]);
  runtime = await startServer({ port: 0, returnServer: true }) as StartServerResult;
});

afterEach(async () => {
  await runtime?.shutdown();
  if (runtime?.server.listening) await new Promise<void>(resolve => runtime.server.close(() => resolve()));
  closeDatabase();
  rmSync(process.env.OD_DATA_DIR!, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function scopedHeaders(user = remote.user, workspace = 'test-personal') {
  return { 'x-od-workspace-id': workspace, 'x-od-workspace-member-id': workspace === 'test-team' ? `${user}-team` : user, 'x-od-workspace-type': 'team' };
}
async function login(user: string) {
  const r = await fetch(`${runtime.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: 'synthetic-test-password' }) });
  expect(r.status).toBe(200);
}
async function logout() {
  expect((await fetch(`${runtime.url}/api/auth/logout`, { method: 'POST' })).status).toBe(200);
}
async function installSkill(workspace = 'test-personal') {
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'skill', ownerMemberId: 'publisher', scope: 'department:platform', metadata: { localId: skillId }, version: 1, versionId: 'same-version' });
  expect((await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/install?home_workspace_id=publisher-home`, { method: 'POST', headers: scopedHeaders(remote.user, workspace) })).status).toBe(200);
  expect((await skills(workspace)).some(x => x.id === skillId)).toBe(true);
}
async function skills(workspace = 'test-personal') {
  const r = await fetch(`${runtime.url}/api/skills`, { headers: scopedHeaders(remote.user, workspace) });
  expect(r.status).toBe(200);
  return (await r.json() as { skills: Array<{ id: string }> }).skills;
}
async function installMcp(workspace = 'test-personal') {
  remote.getResource.mockResolvedValue({ id: skillId, kind: 'mcp', ownerMemberId: 'publisher', scope: 'department:platform', metadata: { id: 'review', label: 'Audit MCP', transport: 'http', url: 'https://example.invalid/mcp', authMode: 'none' } });
  const r = await fetch(`${runtime.url}/api/workspace/mcp/cloud/${skillId}/install?home_workspace_id=publisher-home`, { method: 'POST', headers: scopedHeaders(remote.user, workspace) });
  expect(r.status).toBe(200);
  return (await r.json() as { serverId: string }).serverId;
}
async function servers() {
  const r = await fetch(`${runtime.url}/api/mcp/servers`, { headers: scopedHeaders() });
  expect(r.status).toBe(200);
  return (await r.json() as { servers: Array<{ id: string; ownerMemberId?: string; workspaceId?: string; enabled?: boolean; headers?: unknown }> }).servers;
}
async function restart() {
  await runtime.shutdown();
  if (runtime.server.listening) await new Promise<void>(resolve => runtime.server.close(() => resolve()));
  runtime = await startServer({ port: 0, returnServer: true }) as StartServerResult;
}

it('keeps the same account community Skill after logout and login', async () => {
  await login('alice'); await installSkill(); await logout(); await login('alice');
  expect((await skills()).some(x => x.id === skillId)).toBe(true);
});
it('keeps the same account community Skill after daemon restart and team refresh', async () => {
  await login('alice'); await installSkill();
  await restart();
  await remote.refreshTeam!({ workspaceId: 'test-personal', resourceKind: 'skill', reason: 'poll', scope: { principal: { teamId: 'test-personal', memberId: 'alice', role: 'owner', lifecycleState: 'active', workspaceType: 'team' }, canShare: true } });
  expect((await skills()).some(x => x.id === skillId)).toBe(true);
});
it('isolates another account community Skill in the common shared space', async () => {
  await login('alice'); await installSkill(); await logout(); await login('bob');
  expect((await skills()).some(x => x.id === skillId)).toBe(false);
});
it('does not let another account uninstall the first account community Skill', async () => {
  await login('alice'); await installSkill(); await logout(); await login('bob');
  await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/uninstall`, { method: 'DELETE', headers: scopedHeaders() });
  await logout(); await login('alice');
  expect((await skills()).some(x => x.id === skillId)).toBe(true);
});
it('keeps the same account community MCP after logout and login', async () => {
  await login('alice'); const id = await installMcp(); await logout(); await login('alice');
  expect((await servers()).find(x => x.id === id)).toMatchObject({ ownerMemberId: 'alice' });
});
it('keeps the same account community MCP after daemon restart', async () => {
  await login('alice'); const id = await installMcp(); await restart();
  expect((await servers()).find(x => x.id === id)).toMatchObject({ ownerMemberId: 'alice' });
});
it('keeps both users MCP records independent when they connect and disconnect the same resource', async () => {
  await login('alice'); const aliceId = await installMcp(); await logout(); await login('bob');
  const bobId = await installMcp(); expect(bobId).not.toBe(aliceId);
  expect((await fetch(`${runtime.url}/api/workspace/mcp/cloud/${skillId}/uninstall?home_workspace_id=publisher-home`, { method: 'DELETE', headers: scopedHeaders() })).status).toBe(200);
  await logout(); await login('alice');
  expect((await servers()).some(x => x.id === aliceId)).toBe(true);
});
it('does not return the previous account MCP configuration to a replacement account', async () => {
  await login('alice'); const id = await installMcp(); await logout(); await login('bob');
  expect((await servers()).some(x => x.id === id)).toBe(false);
});

it('uses the same acquired Skill in a team project and resolves its runtime body', async () => {
  await login('alice'); await installSkill();
  const response = await fetch(`${runtime.url}/api/skills/${skillId}`, { headers: scopedHeaders('alice', 'test-team') });
  expect(response.status).toBe(200);
  expect((await response.json() as { body: string }).body).toContain('Remote contents');
  const services = createSkillServerServices({ getDb: () => openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! }),
    account: { scope: () => accountResourceScope(process.env.OD_DATA_DIR!), ownsLegacy: (workspace, member) => accountOwnsLegacyResource(process.env.OD_DATA_DIR!, workspace, member) },
    roots: { SKILL_ROOTS: [root], DESIGN_TEMPLATE_ROOTS: [], ALL_SKILL_LIKE_ROOTS: [root] }, skills: {
      listSkills: async (roots, options) => (await skillModule.listSkills(roots, options)).map((entry) => ({ ...entry })),
      findSkillById: (entries, id) => entries.find((entry) => entry.id === id),
    } });
  expect((await services.listAllSkillLikeEntries({ workspaceId: 'test-team', workspaceMemberId: 'alice-team' })).find((entry) => entry.id === skillId)?.body).toContain('Remote contents');
});
it('lets two accounts acquire the same Skill and disconnect independently', async () => {
  await login('alice'); await installSkill(); await logout(); await login('bob'); await installSkill();
  await fetch(`${runtime.url}/api/workspace/skills/cloud/${skillId}/uninstall`, { method: 'DELETE', headers: scopedHeaders() });
  expect((await skills()).some(x => x.id === skillId)).toBe(false);
  await logout(); await login('alice'); expect((await skills()).some(x => x.id === skillId)).toBe(true);
});
it('reuses an account MCP connection when the current project team changes', async () => {
  await login('alice'); const id = await installMcp();
  expect(await installMcp('test-team')).toBe(id);
  expect(await servers()).toHaveLength(1);
});
it('does not put another account MCP into agent configuration', async () => {
  await login('alice'); const id = await installMcp(); await logout(); await login('bob');
  const persisted = await readMcpConfig(process.env.OD_DATA_DIR!);
  const selected = resolveExternalMcpServersForRun({ persistedServers: persisted.servers, runScopedServers: [], sandboxMode: false });
  expect(buildClaudeMcpJson(selected.enabledServers)).toBeNull();
  expect(persisted.servers.some(x => x.id === id)).toBe(false);
});
it('preserves the other account configuration on PUT and rejects OAuth mutation by its ID', async () => {
  await login('alice'); const id = await installMcp(); await logout(); await login('bob');
  expect((await fetch(`${runtime.url}/api/mcp/servers`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ servers: [] }) })).status).toBe(200);
  expect((await fetch(`${runtime.url}/api/mcp/oauth/disconnect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverId: id }) })).status).toBe(404);
  await logout(); await login('alice'); expect((await servers()).some(x => x.id === id)).toBe(true);
});

it('keeps a deliberately disconnected OAuth MCP out of selectable enabled connections', async () => {
  await login('alice'); const id = await installMcp();
  const response = await fetch(`${runtime.url}/api/mcp/oauth/disconnect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverId: id }) });
  expect(response.status).toBe(200);
  expect((await servers()).find((server) => server.id === id)?.enabled).toBe(false);
  await logout(); await login('alice');
  expect((await servers()).filter((server) => server.enabled).some((server) => server.id === id)).toBe(false);
});

it('keeps two acquired community resources with the same manifest name independently selectable', async () => {
  await login('alice'); await installSkill();
  const secondResourceId = `${skillId}-other-publisher`;
  remote.getResource.mockResolvedValue({ id: secondResourceId, kind: 'skill', ownerMemberId: 'other-publisher', scope: 'public', metadata: { localId: skillId }, version: 1, versionId: 'other-version' });
  const response = await fetch(`${runtime.url}/api/workspace/skills/cloud/${secondResourceId}/install?home_workspace_id=other-home`, { method: 'POST', headers: scopedHeaders() });
  expect(response.status).toBe(200);
  const second = await response.json() as { localId: string };
  expect(second.localId).not.toBe(skillId);
  const ids = (await skills()).map((entry) => entry.id);
  expect(ids).toContain(skillId);
  expect(ids).toContain(second.localId);
});
