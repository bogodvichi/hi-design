import type { WorkspaceCollabContext } from '@open-design/contracts';

import { getStoredUsername } from '../auth/auth';
import { workspaceIdentityCacheKey } from '../collab/workspace-identity';
import type { Project } from '../types';

export type ProjectDisplayView = 'all' | 'recent' | 'drafts' | 'team';

export interface ProjectDisplaySnapshotScope {
  accountGeneration: number;
  context: WorkspaceCollabContext | null;
  view: ProjectDisplayView | undefined;
}

export interface ProjectDisplaySnapshot {
  projects: Project[];
  dirty: boolean;
}

interface StoredProjectDisplaySnapshot extends ProjectDisplaySnapshot {
  accountGeneration: number;
  workspaceIdentity: string;
  view: ProjectDisplayView | undefined;
}

export const MAX_PROJECT_DISPLAY_SNAPSHOTS = 24;

const snapshots = new Map<string, StoredProjectDisplaySnapshot>();
type SavedProjectName = Pick<Project, 'name' | 'updatedAt'>;
interface ProjectNameScope {
  accountGeneration: number;
  context: WorkspaceCollabContext;
}
const savedProjectNames = new Map<string, ReadonlyMap<string, SavedProjectName> | null>();
const savedProjectNameListeners = new Set<() => void>();

export function projectDisplaySnapshotKey(scope: ProjectDisplaySnapshotScope): string {
  return [
    'project-display',
    scope.accountGeneration,
    workspaceIdentityCacheKey(scope.context),
    scope.context ? scope.view ?? 'recent' : 'local',
  ].join(':');
}

function savedProjectNameKeys({ accountGeneration, context }: ProjectNameScope) {
  // Task and directory responses can describe the same member with different
  // roles or permissions. Collections apply these names only to their own rows.
  const username = getStoredUsername();
  const principal = [username, context.workspaceId, context.workspaceMemberId];
  return {
    cacheKey: JSON.stringify([accountGeneration, ...principal]),
    storageKey: username ? `open-design:saved-project-names:${JSON.stringify(principal)}` : null,
  };
}

function restoreSavedProjectNames(storageKey: string): ReadonlyMap<string, SavedProjectName> | null {
  try {
    const entries: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    if (!Array.isArray(entries)) return null;

    const names = new Map<string, SavedProjectName>();
    for (const entry of entries) {
      if (!Array.isArray(entry)) continue;
      const [id, saved] = entry;
      if (typeof id === 'string' && typeof saved?.name === 'string' && Number.isFinite(saved.updatedAt)) {
        names.set(id, { name: saved.name, updatedAt: saved.updatedAt });
      }
    }
    return names;
  } catch {
    return null;
  }
}

function savedProjectNamesForKeys({ cacheKey, storageKey }: ReturnType<typeof savedProjectNameKeys>) {
  const cached = savedProjectNames.get(cacheKey);
  if (cached !== undefined) return cached;
  const restored = storageKey ? restoreSavedProjectNames(storageKey) : null;
  savedProjectNames.set(cacheKey, restored);
  return restored;
}

export function readSavedProjectNames(scope: ProjectNameScope): ReadonlyMap<string, SavedProjectName> | null {
  return savedProjectNamesForKeys(savedProjectNameKeys(scope));
}

export function subscribeSavedProjectNames(listener: () => void): () => void {
  savedProjectNameListeners.add(listener);
  return () => { savedProjectNameListeners.delete(listener); };
}

/** Collections can keep a mounted list after a task name has been saved. */
export function publishSavedProjectName(scope: ProjectNameScope, project: Project): void {
  if (typeof project.name !== 'string' || !project.name.trim() || !Number.isFinite(project.updatedAt) ||
    (project.workspaceId && project.workspaceId !== scope.context.workspaceId)) return;

  const keys = savedProjectNameKeys(scope);
  const names = savedProjectNamesForKeys(keys);
  const previous = names?.get(project.id);
  if (previous && previous.updatedAt > project.updatedAt) return;

  const updated = new Map(names).set(project.id, {
    name: project.name,
    updatedAt: project.updatedAt,
  });
  savedProjectNames.set(keys.cacheKey, updated);
  if (keys.storageKey) {
    try {
      sessionStorage.setItem(keys.storageKey, JSON.stringify([...updated]));
    } catch {
      // The mounted collection can still use the confirmed name in memory.
    }
  }
  for (const listener of savedProjectNameListeners) listener();
}

export function readProjectDisplaySnapshot(key: string): ProjectDisplaySnapshot | null {
  const snapshot = snapshots.get(key);
  if (!snapshot) return null;
  // Map insertion order is the LRU order. Touch exact-key hits without ever
  // allowing one account/workspace/member key to answer another.
  snapshots.delete(key);
  snapshots.set(key, snapshot);
  return {
    projects: snapshot.projects,
    dirty: snapshot.dirty,
  };
}

export function writeProjectDisplaySnapshot(
  scope: ProjectDisplaySnapshotScope,
  projects: Project[],
): void {
  const key = projectDisplaySnapshotKey(scope);
  const snapshot: StoredProjectDisplaySnapshot = {
    accountGeneration: scope.accountGeneration,
    workspaceIdentity: workspaceIdentityCacheKey(scope.context),
    view: scope.view,
    projects,
    dirty: false,
  };
  snapshots.delete(key);
  snapshots.set(key, snapshot);
  while (snapshots.size > MAX_PROJECT_DISPLAY_SNAPSHOTS) {
    const oldest = snapshots.keys().next().value as string | undefined;
    if (!oldest) break;
    snapshots.delete(oldest);
  }
}

/**
 * A successful local mutation or a workspace push makes every projection for
 * that exact principal stale. Keep its last-good display value for SWR, but do
 * not touch another account/workspace/member identity.
 */
export function markProjectDisplaySnapshotsDirty(input: {
  context: WorkspaceCollabContext;
  accountGeneration?: number;
}): void {
  const workspaceIdentity = workspaceIdentityCacheKey(input.context);
  for (const snapshot of snapshots.values()) {
    if (snapshot.workspaceIdentity !== workspaceIdentity) continue;
    if (
      input.accountGeneration !== undefined
      && snapshot.accountGeneration !== input.accountGeneration
    ) {
      continue;
    }
    snapshot.dirty = true;
  }
}

export function patchProjectDisplaySnapshots(input: {
  context: WorkspaceCollabContext;
  accountGeneration?: number;
  patch: (projects: Project[], view: ProjectDisplayView | undefined) => Project[];
}): void {
  const workspaceIdentity = workspaceIdentityCacheKey(input.context);
  for (const snapshot of snapshots.values()) {
    if (snapshot.workspaceIdentity !== workspaceIdentity) continue;
    if (
      input.accountGeneration !== undefined
      && snapshot.accountGeneration !== input.accountGeneration
    ) {
      continue;
    }
    snapshot.projects = input.patch(snapshot.projects, snapshot.view);
    snapshot.dirty = true;
  }
}

export function removeProjectFromDisplaySnapshots(input: {
  context: WorkspaceCollabContext;
  projectId: string;
  accountGeneration?: number;
}): void {
  patchProjectDisplaySnapshots({
    context: input.context,
    accountGeneration: input.accountGeneration,
    patch: (projects) => projects.filter((project) => project.id !== input.projectId),
  });
}

export function resetProjectDisplaySnapshots(): void {
  snapshots.clear();
  savedProjectNames.clear();
  for (const listener of savedProjectNameListeners) listener();
}

export function projectDisplaySnapshotCount(): number {
  return snapshots.size;
}
