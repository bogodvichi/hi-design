import type { CloudResourceWorkspaceContext, CommunityResourceKind, WorkspaceCollabContext, WorkspaceDirectoryItem } from '@open-design/contracts';
import type { HdwCloudClient, HdwResourceRecord } from '../integrations/hdw-cloud.js';
import { isCommunityPublicationScope } from '@open-design/contracts';
import { isCommunityPublicationCopy } from './community-resource-copy.js';

export function skillPublicationDepartment(resource: HdwResourceRecord & CloudResourceWorkspaceContext) {
  // Older catalogs only include the scope, stored in metadata after withdrawal.
  const scope = resource.publicationStatus === 'unpublished' ? resource.metadata?.communityUnpublishedScope : resource.scope;
  if (!isCommunityPublicationScope(scope) || scope === 'public') return undefined;
  const id = scope.slice('department:'.length);
  return resource.publicationDepartment?.id === id ? resource.publicationDepartment : { id };
}

export async function listCloudResourceRecords(input: {
  kind: CommunityResourceKind;
  client: Pick<HdwCloudClient, 'listResources'> & Partial<Pick<HdwCloudClient, 'request'>>;
  workspace: Pick<WorkspaceCollabContext, 'workspaceId' | 'workspaceMemberId' | 'workspaceType'>;
  ownerMemberId?: string;
  scope?: string;
  range?: 'all' | 'department';
  includeUnpublished?: boolean;
  readDirectory: () => Promise<{ ok: boolean; items: WorkspaceDirectoryItem[] }>;
}): Promise<Array<HdwResourceRecord & CloudResourceWorkspaceContext>> {
  if (input.scope === 'community') {
    if (!input.client.request) throw new Error('community catalog unavailable');
    const params = new URLSearchParams({ kind: input.kind, range: input.range ?? 'all' });
    if (input.ownerMemberId) {
      params.set('mine', 'true');
      if (input.includeUnpublished) params.set('include_unpublished', 'true');
    }
    const { payload } = await input.client.request<{ code: number; error?: string; data?: { resources: Array<HdwResourceRecord & CloudResourceWorkspaceContext> } }>(
      'GET', '/api/community/resources?' + params,
    );
    if (payload.code !== 0 || !payload.data) throw new Error(payload.error || 'community catalog unavailable');
    return payload.data.resources;
  }
  const mine = input.ownerMemberId === input.workspace.workspaceMemberId;
  let workspaces = [input.workspace];
  if ((input.scope === 'public' && (!input.ownerMemberId || mine)) || (mine && !input.scope)) {
    const directory = await input.readDirectory();
    if (!directory.ok) throw new Error('workspace directory unavailable for community resource listing');
    workspaces = [...new Map([
      input.workspace,
      ...directory.items.filter((item) => item.memberStatus === 'active' && item.lifecycleState !== 'deleted'),
    ].map((item) => [item.workspaceId, item])).values()];
  }
  const groups = await Promise.all(workspaces.map(async (workspace) => {
    const ownerMemberId = mine ? workspace.workspaceMemberId : input.ownerMemberId;
    const resources = await input.client.listResources(workspace.workspaceId, input.kind, ownerMemberId, input.scope);
    return resources.map((resource) => ({
      ...resource,
      homeWorkspaceId: workspace.workspaceId,
      homeWorkspaceMemberId: workspace.workspaceMemberId,
      homeWorkspaceType: workspace.workspaceType,
      canManage: resource.ownerMemberId === workspace.workspaceMemberId,
    }));
  }));
  const resources = groups.flat();
  let publicationResources = resources;
  if (mine && !input.scope && input.client.request) {
    const { payload } = await input.client.request<{ code: number; data?: { resources: Array<HdwResourceRecord & CloudResourceWorkspaceContext> } }>(
      'GET', `/api/community/resources?kind=${input.kind}&range=all&mine=true`,
    );
    if (payload.code !== 0 || !payload.data) throw new Error('community catalog unavailable');
    publicationResources = [...resources, ...payload.data.resources];
  }
  const publications = new Map(publicationResources.filter((resource) => isCommunityPublicationScope(resource.scope)).map((resource) => [
    JSON.stringify([
      resource.metadata?.communitySourceWorkspaceId ?? resource.homeWorkspaceId,
      resource.metadata?.communitySourceResourceId ?? resource.id,
    ]), resource.id,
  ]));
  // Owned sources remain selectable independently of installation. Published
  // copies supply status, but never become a second publishable source.
  return resources.filter((resource) => input.scope === 'public' || !isCommunityPublicationCopy(resource.metadata)).map((resource) => {
    const communityPublicationResourceId = mine && !input.scope
      ? publications.get(JSON.stringify([resource.homeWorkspaceId, resource.id])) : undefined;
    return { ...resource, ...(communityPublicationResourceId ? { communityPublicationResourceId } : {}) };
  });
}
