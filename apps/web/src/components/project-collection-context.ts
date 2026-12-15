import type { WorkspaceCollabContext } from '@open-design/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { currentWorkspaceAccountGeneration } from '../collab/useWorkspaceContext';
import { readSavedProjectNames, subscribeSavedProjectNames } from '../state/project-display-cache';
import type { Project } from '../types';
import type { ProjectTitleHint } from './EntryShell';

export function useProjectCollectionNames(projects: Project[], context: WorkspaceCollabContext | null): Project[] {
  const accountGeneration = currentWorkspaceAccountGeneration();
  const savedNames = useSyncExternalStore(
    subscribeSavedProjectNames,
    () => context ? readSavedProjectNames({ context, accountGeneration }) : null,
    () => null,
  );
  const workspaceId = context?.workspaceId;
  return useMemo(() => !savedNames ? projects : projects.map((project) => {
    if (project.workspaceId && project.workspaceId !== workspaceId) return project;
    const saved = savedNames.get(project.id);
    return saved && saved.name !== project.name && saved.updatedAt >= project.updatedAt
      ? { ...project, ...saved }
      : project;
  }), [projects, savedNames, workspaceId]);
}

/** Preserve the exact collection identity across a card-to-project route change.
 * The shell's ambient Workspace context may still describe the previously
 * visited collection while the new team/personal route is already visible. */
export function projectCollectionTitleHint(
  project: Project,
  workspaceContext: WorkspaceCollabContext,
): ProjectTitleHint {
  const ownerMemberId = project.createdByWorkspaceMemberId?.trim() || null;
  return {
    name: project.name,
    workspaceId: workspaceContext.workspaceId,
    workspaceMemberId: workspaceContext.workspaceMemberId,
    authoritative: Boolean(
      workspaceContext.workspaceType === 'team'
      && ownerMemberId
      && ownerMemberId !== workspaceContext.workspaceMemberId,
    ),
    workspaceContext,
  };
}
