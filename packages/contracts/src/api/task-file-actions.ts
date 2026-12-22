export const TASK_SCRATCH_API_PATH = '/api/tools/task-process/scratch';
export const TASK_FILE_DELETE_REQUEST_API_PATH = '/api/tools/task-process/file-delete';

export type TaskScratchAction = { action: 'allocate' } | { action: 'release'; id: string };
/** `directory` is absolute: process storage lives in the task root, which is not the run's working directory for Git-backed tasks. */
export type TaskScratchResponse = { id: string; directory: string } | { released: true };

export interface TaskFileDeleteApproval {
  id: string;
  file: string;
  expiresAt: number;
}

export type TaskFileDeleteOutcome = 'deleted' | 'denied' | 'expired' | 'changed' | 'ended' | 'failed';
export interface TaskFileDeleteResult {
  outcome: TaskFileDeleteOutcome;
}

export interface TaskFileDeleteApprovalsResponse {
  requests: TaskFileDeleteApproval[];
}

export interface TaskFileDeleteDecision {
  id: string;
  decision: 'approve' | 'deny';
}

export function taskFileApprovalsApiPath(taskId: string, conversationId: string): string {
  return `/api/projects/${encodeURIComponent(taskId)}/conversations/${encodeURIComponent(conversationId)}/file-delete-approvals`;
}
