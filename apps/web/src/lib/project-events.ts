// Internal event used to keep mounted composer surfaces in sync when a
// legacy project record is deleted outside the view that mounted them.
export const PROJECT_DELETED_EVENT = 'open-design:project-deleted';

export interface ProjectDeletedEventDetail {
  projectId: string;
}

export function notifyProjectDeleted(projectId: string): void {
  window.dispatchEvent(new CustomEvent<ProjectDeletedEventDetail>(
    PROJECT_DELETED_EVENT,
    { detail: { projectId } },
  ));
}

// Workspace deletion is distinct from legacy project deletion: Home targets,
// working directories, and Git branches are selected by workspaceId.
export const WORKSPACE_DELETED_EVENT = 'open-design:workspace-deleted';

export interface WorkspaceDeletedEventDetail {
  workspaceId: string;
}

export function notifyWorkspaceDeleted(workspaceId: string): void {
  window.dispatchEvent(new CustomEvent<WorkspaceDeletedEventDetail>(
    WORKSPACE_DELETED_EVENT,
    { detail: { workspaceId } },
  ));
}
