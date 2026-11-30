import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceDirectoryItem } from '@open-design/contracts';
import type { HdwResourceRecord } from '../../src/integrations/hdw-cloud.js';
import { listCloudResourceRecords } from '../../src/collab/cloud-resource-catalog.js';

const workspace = { workspaceId: 'personal', workspaceMemberId: 'personal-member', workspaceType: 'team' as const };
const directory: WorkspaceDirectoryItem[] = [
  { ...workspace, workspaceName: 'Personal', role: 'owner', memberStatus: 'active', lifecycleState: 'active', isDefaultTeam: true },
  { workspaceId: 'team-a', workspaceMemberId: 'team-member', workspaceType: 'team', workspaceName: 'Team', role: 'owner', memberStatus: 'active', lifecycleState: 'active' },
  { workspaceId: 'removed', workspaceMemberId: 'removed-member', workspaceType: 'team', workspaceName: 'Removed', role: 'member', memberStatus: 'removed', lifecycleState: 'active' },
];

function fixture() {
  const listResources = vi.fn(async (workspaceId: string, _kind?: string, owner?: string, scope?: string): Promise<HdwResourceRecord[]> => {
    const ownerMemberId = workspaceId === 'team-a' ? 'team-member' : 'personal-member';
    if (owner && owner !== ownerMemberId) return [];
    return [{ id: `skill-${workspaceId}`, kind: 'skill', ownerMemberId, metadata: { title: workspaceId === 'team-a' ? 'ued-requirement-analysis' : 'design-review' },
      version: 1, versionId: 'v1', createdAt: '', updatedAt: '', scope } as HdwResourceRecord];
  });
  return { listResources, input: { kind: 'skill' as const, client: { listResources }, workspace,
    readDirectory: async () => ({ ok: true, items: directory }) } };
}

describe('cloud Skill catalog workspace aggregation', () => {
  it('includes published team Skills in the community while querying public resources only', async () => {
    const f = fixture();
    const resources = await listCloudResourceRecords({ ...f.input, scope: 'public' });
    expect(resources.map((r) => r.id)).toEqual(['skill-personal', 'skill-team-a']);
    expect(f.listResources).toHaveBeenCalledWith('team-a', 'skill', undefined, 'public');
    expect(f.listResources).not.toHaveBeenCalledWith('removed', expect.anything(), expect.anything(), expect.anything());
    expect(resources[1]).toMatchObject({ homeWorkspaceId: 'team-a', homeWorkspaceMemberId: 'team-member', canManage: true });
  });

  it('uses the account member identity in each source workspace for My publishes', async () => {
    const f = fixture();
    const resources = await listCloudResourceRecords({ ...f.input, scope: 'public', ownerMemberId: 'personal-member' });
    expect(resources.map((r) => r.id)).toEqual(['skill-personal', 'skill-team-a']);
    expect(f.listResources).toHaveBeenCalledWith('team-a', 'skill', 'team-member', 'public');
  });

  it('aggregates only the current creator owned sources across legacy workspaces', async () => {
    const f = fixture();
    const readDirectory = vi.fn(f.input.readDirectory);
    expect(await listCloudResourceRecords({ ...f.input, readDirectory, ownerMemberId: 'personal-member' })).toHaveLength(2);
    expect(readDirectory).toHaveBeenCalledOnce();
    expect(f.listResources).toHaveBeenCalledWith('team-a', 'skill', 'team-member', undefined);
    expect(f.listResources).toHaveBeenCalledTimes(2);
  });

  it.each(['skill', 'mcp'] as const)('marks active %s publications without exposing copies as publishable sources', async (kind) => {
    const source = (id: string, scope: string | null = null) => ({ id, kind, scope, ownerMemberId: 'personal-member', metadata: {}, version: null, versionId: null, createdAt: '', updatedAt: '' });
    const client = { listResources: vi.fn(async (workspaceId: string) => workspaceId === 'personal' ? [
      source('published-source'), source('unpublished-source'), source('legacy-direct', 'public'),
      { ...source('published-copy', 'public'), metadata: { communitySourceResourceId: 'published-source', communitySourceWorkspaceId: 'personal' } },
      { ...source('cancelled-copy'), metadata: { communitySourceResourceId: 'unpublished-source', communitySourceWorkspaceId: 'personal' } },
    ] : []) };
    const resources = await listCloudResourceRecords({ ...fixture().input, kind, client, ownerMemberId: 'personal-member' });
    expect(resources.map((resource) => resource.id)).toEqual(['published-source', 'unpublished-source', 'legacy-direct']);
    expect(resources[0]?.communityPublicationResourceId).toBe('published-copy');
    expect(resources[1]?.communityPublicationResourceId).toBeUndefined();
    expect(resources[2]?.communityPublicationResourceId).toBe('legacy-direct');
  });

  it('does not reinterpret another member filter as the current account', async () => {
    const f = fixture();
    await listCloudResourceRecords({ ...f.input, scope: 'public', ownerMemberId: 'someone-else' });
    expect(f.listResources).toHaveBeenCalledOnce();
    expect(f.listResources).toHaveBeenCalledWith('personal', 'skill', 'someone-else', 'public');
  });

  it('does not present a partial community catalog when account authority is unavailable', async () => {
    const f = fixture();
    await expect(listCloudResourceRecords({ ...f.input, scope: 'public', readDirectory: async () => ({ ok: false, items: [] }) })).rejects.toThrow();
  });
});

describe('account-authorized department catalog', () => {
  it('lets HDW resolve the logged-in department and mine filter instead of accepting a client organization ID', async () => {
    const f = fixture();
    const request = vi.fn(async () => ({ payload: { code: 0, data: { resources: [{ id: 'moved', homeWorkspaceId: 'personal', canManage: true }] } } }));
    const result = await listCloudResourceRecords({ ...f.input, client: { ...f.input.client, request: request as any }, scope: 'community', range: 'department', ownerMemberId: 'personal-member' });
    expect(request).toHaveBeenCalledWith('GET', '/api/community/resources?kind=skill&range=department&mine=true');
    expect(f.listResources).not.toHaveBeenCalled();
    expect(result[0]).toMatchObject({ id: 'moved', canManage: true });
  });
  it('does not substitute a public catalog when the department service is unavailable', async () => {
    const f = fixture();
    const request = vi.fn(async () => ({ payload: { code: -1, error: 'ORGANIZATION_UNAVAILABLE' } }));
    await expect(listCloudResourceRecords({ ...f.input, client: { ...f.input.client, request: request as any }, scope: 'community', range: 'department' })).rejects.toThrow('ORGANIZATION_UNAVAILABLE');
    expect(f.listResources).not.toHaveBeenCalled();
  });
  it('requests unpublished records only for the signed-in owner catalog', async () => {
    const f = fixture();
    const request = vi.fn(async () => ({ payload: { code: 0, data: { resources: [] } } }));
    const input = { ...f.input, client: { ...f.input.client, request: request as any }, scope: 'community', includeUnpublished: true };
    await listCloudResourceRecords(input);
    await listCloudResourceRecords({ ...input, ownerMemberId: 'personal-member' });
    expect(request).toHaveBeenNthCalledWith(1, 'GET', '/api/community/resources?kind=skill&range=all');
    expect(request).toHaveBeenNthCalledWith(2, 'GET', '/api/community/resources?kind=skill&range=all&mine=true&include_unpublished=true');
  });
});
