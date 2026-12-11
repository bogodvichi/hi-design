import {
  PROJECT_COVER_CHECK_MAX_TASK_IDS,
  type Project,
  type ProjectCoverCheckRequest,
  type ProjectCoverCheckResponse,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { updateRecentlyOpenedProjectCover } from './recently-opened-projects';

const COVER_CHECK_BATCH_SIZE = PROJECT_COVER_CHECK_MAX_TASK_IDS;

/** One repair probe per task per browser session, even across strip remounts. */
const checkedTaskIds = new Set<string>();
const checksInFlight = new Map<string, Promise<void>>();

export async function requestProjectCoverChecksIfNeeded(
  projects: ReadonlyArray<Pick<Project, 'id' | 'metadata'>>,
  workspaceContext: WorkspaceCollabContext | null,
  options?: { refreshVueClassification?: boolean },
): Promise<void> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const project of projects) {
    const id = project.id;
    if (!id || seen.has(id) || checkedTaskIds.has(id) || checksInFlight.has(id)) continue;
    if (project.metadata?.sharedProjectPlaceholderAt != null) continue;
    seen.add(id);
    candidates.push(id);
  }
  if (candidates.length === 0) return;

  for (let offset = 0; offset < candidates.length; offset += COVER_CHECK_BATCH_SIZE) {
    const taskIds = candidates.slice(offset, offset + COVER_CHECK_BATCH_SIZE);
    const request = (async () => {
      try {
        const response = await fetch('/api/projects/cover/check', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}),
          },
          body: JSON.stringify({
            taskIds,
            ...(options?.refreshVueClassification ? { refreshVueClassification: true } : {}),
          } satisfies ProjectCoverCheckRequest),
        });
        if (!response.ok) return;
        const payload = await response.json().catch(() => null) as
          | { data?: ProjectCoverCheckResponse }
          | null;
        if (!payload?.data || !Array.isArray(payload.data.changedTasks)) return;
        for (const id of taskIds) checkedTaskIds.add(id);
        for (const changedTask of payload.data.changedTasks) {
          if (!taskIds.includes(changedTask.taskId)) continue;
          updateRecentlyOpenedProjectCover(changedTask.taskId, changedTask.coverDigest);
        }
      } catch {
        // A transient failure can be retried the next time the view mounts.
      } finally {
        for (const id of taskIds) checksInFlight.delete(id);
      }
    })();
    for (const id of taskIds) checksInFlight.set(id, request);
    await request;
  }
}

/** Test-only: clear the session-level probe memory between cases. */
export function resetProjectCoverChecksForTests(): void {
  checkedTaskIds.clear();
  checksInFlight.clear();
}
