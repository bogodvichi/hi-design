/**
 * Source sync keeps a linked Git branch's repository source in step with the
 * compiled deliverable a user edits by hand in the HTML viewer.
 *
 * A manual edit of `preview-dist/*.html` is a statement of intent, not a
 * deliverable: the change has to reach the runner source and be recompiled,
 * otherwise the next compile silently drops it. The daemon therefore records
 * every such save, folds a burst of saves into one net change, and hands that
 * net change to an agent that edits source. Compiling stays the user's call:
 * source sync never starts a build on its own.
 */

/** Conversation id prefix of the hidden sessions source sync runs in. */
export const SOURCE_SYNC_CONVERSATION_PREFIX = 'source-sync:';

export function sourceSyncConversationId(taskId: string): string {
  return `${SOURCE_SYNC_CONVERSATION_PREFIX}${taskId}`;
}

export function isSourceSyncConversationId(conversationId: string): boolean {
  return conversationId.startsWith(SOURCE_SYNC_CONVERSATION_PREFIX);
}

/**
 * `idle` — nothing to sync.
 * `pending` — manual edits are waiting for the quiet window to close.
 * `running` — a hidden agent run is editing source.
 * `failed` — the last attempt failed; the net change is still pending.
 */
export type SourceSyncState = 'idle' | 'pending' | 'running' | 'failed';

export interface SourceSyncStatus {
  /** False for tasks without a linked Git branch: manual edits need no sync. */
  supported: boolean;
  state: SourceSyncState;
  /** Canonical task-relative compiled output that carries the pending change. */
  file: string | null;
  /** Compiled outputs whose net change has not been acknowledged by a build. */
  pendingEdits: number;
  /**
   * True once source carries a change this deliverable does not. Source sync
   * never compiles: it only reports that a compile would now apply the change.
   */
  awaitingCompile: boolean;
  lastError: string | null;
  lastCompletedAt: number | null;
}

export interface SourceSyncStatusResponse {
  status: SourceSyncStatus;
}

export interface SourceSyncFlushResponse {
  status: SourceSyncStatus;
  /**
   * True when the pending net change was handed to the caller. False while a
   * hidden run owns the change, so a visible session never edits source
   * concurrently with it.
   */
  flushed: boolean;
  /** Prompt fragment that instructs the caller's session to sync source. */
  directive: string;
  /** Bounded description of the net change to append to the prompt. */
  diff: string;
  file: string | null;
}

export type SourceSyncRetryResponse = SourceSyncStatusResponse;

/**
 * A flushed change belongs to the caller's session. A caller that could not
 * send it has to hand it back, otherwise the next compile silently drops the
 * edit nobody took.
 */
export type SourceSyncReleaseResponse = SourceSyncStatusResponse;

export function sourceSyncApiPath(taskId: string): string {
  return `/api/projects/${encodeURIComponent(taskId)}/source-sync`;
}

export function sourceSyncFlushApiPath(taskId: string): string {
  return `${sourceSyncApiPath(taskId)}/flush`;
}

export function sourceSyncRetryApiPath(taskId: string): string {
  return `${sourceSyncApiPath(taskId)}/retry`;
}

export function sourceSyncReleaseApiPath(taskId: string): string {
  return `${sourceSyncApiPath(taskId)}/release`;
}
