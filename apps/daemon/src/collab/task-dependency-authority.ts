import type { EnterpriseGitTaskDependencySource, StaticWebTaskDependencySource, WorkspaceDirectoryItem } from '@open-design/contracts';
import type { TaskDependencyAccess } from '../artifacts/task-dependencies.js';
import { teamResourceRequestScopeForWorkspaceId } from './team-resource-share.js';

/** Live workspace membership and resource publication are independent grants. */
export function createTaskDependencyAccess(input: {
  identity: TaskDependencyAccess['identity'];
  authorityId: () => string | null;
  readDirectory: () => Promise<{ ok: boolean; items: WorkspaceDirectoryItem[] }>;
  readResources: (workspaceId: string) => Promise<string>;
  authorizeEnterpriseGit?: (source: EnterpriseGitTaskDependencySource, signal?: AbortSignal) => Promise<boolean>;
  authorizeStaticWeb?: (source: StaticWebTaskDependencySource, signal?: AbortSignal) => Promise<boolean>;
}): TaskDependencyAccess {
  const authorizeFresh: TaskDependencyAccess['authorize'] = async (source, signal) => {
    if (source.provider === 'static-web') {
      if (!input.authorizeStaticWeb) throw new Error('Static resource authority unavailable');
      return input.authorizeStaticWeb(source, signal);
    }
    if (source.provider === 'enterprise-git') {
      if (!input.authorizeEnterpriseGit) throw new Error('Enterprise Git resource authority unavailable');
      return input.authorizeEnterpriseGit(source, signal);
    }
    if (source.provider !== 'vela' || !source.authorityId || source.authorityId !== input.authorityId()) return false;
    const directory = await input.readDirectory();
    if (!directory.ok) throw new Error('Workspace resource authority unavailable');
    const scope = teamResourceRequestScopeForWorkspaceId(directory.items, source.workspaceId);
    if (!scope || scope.principal.lifecycleState !== 'active') return false;
    const payload: unknown = JSON.parse(await input.readResources(source.workspaceId));
    if (!payload || typeof payload !== 'object' || !('resources' in payload) || !Array.isArray(payload.resources)) {
      throw new Error('Workspace resource listing unavailable');
    }
    return payload.resources.some((resource: unknown) => {
      if (!resource || typeof resource !== 'object') return false;
      const item = resource as Record<string, unknown>;
      const published = item.publishedVersion;
      return item.id === source.resourceId && item.kind === source.resourceKind && item.deletedAt == null
        && Boolean(published && typeof published === 'object' && 'id' in published && typeof published.id === 'string' && published.id);
    });
  };
  const inFlight = new Map<string, Promise<boolean>>();
  return {
    identity: input.identity,
    authorize(source, signal) {
      // Abortable calls own their cancellation. Share only concurrent checks,
      // so a later request still observes provider-side revocation.
      if (signal) return authorizeFresh(source, signal);
      const identity = input.identity();
      if (!identity) return authorizeFresh(source);
      const key = JSON.stringify([identity, source]);
      const existing = inFlight.get(key);
      if (existing) return existing;
      const request = authorizeFresh(source).finally(() => inFlight.delete(key));
      inFlight.set(key, request);
      return request;
    },
  };
}
