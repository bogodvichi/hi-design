// Linked-directory write-access approvals — thin project-scoped SSE signals.
//
// These are SIGNALS, not payloads, and they follow the same rule as
// `sse/collab.ts`: the event says only "a request appeared / was resolved"
// plus the ids needed to scope a re-fetch. The web re-reads
// `GET /api/projects/:id/linked-dir-access-requests` on receipt, so a missed
// event during a disconnect is closed by the reconnect snapshot.
//
// They ride the existing `/api/projects/:id/events` stream.

/** A write-access request for a linked directory is waiting for the user. */
export const LINKED_DIR_ACCESS_REQUEST_EVENT = 'linked-dir-access-request' as const;

/** A pending request reached a terminal state (approved / denied / expired / failed). */
export const LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT =
  'linked-dir-access-request-resolved' as const;

/** The SSE `event:` names for linked-directory write-access approvals. */
export const LINKED_DIR_ACCESS_EVENTS = [
  LINKED_DIR_ACCESS_REQUEST_EVENT,
  LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
] as const;

export type LinkedDirAccessEventName = (typeof LINKED_DIR_ACCESS_EVENTS)[number];

export interface LinkedDirAccessRequestSsePayload {
  type: typeof LINKED_DIR_ACCESS_REQUEST_EVENT;
  projectId: string;
  requestId: string;
  /** Emit time (epoch ms); advisory only. */
  at?: number;
}

export interface LinkedDirAccessRequestResolvedSsePayload {
  type: typeof LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT;
  projectId: string;
  requestId: string;
  approved: boolean;
  at?: number;
}

export type LinkedDirAccessSsePayload =
  | LinkedDirAccessRequestSsePayload
  | LinkedDirAccessRequestResolvedSsePayload;
