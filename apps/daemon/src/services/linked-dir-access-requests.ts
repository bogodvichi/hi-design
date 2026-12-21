import { randomUUID } from 'node:crypto';
import type {
  LinkedDirAccessDecision,
  LinkedDirAccessRequest,
  LinkedDirAccessRequestSource,
  LinkedDirAccessRequestStatus,
} from '@open-design/contracts';
import type { SqliteDb } from '../db.js';

// Write access to an outside folder is granted only when the user presses the
// confirmation button in the web chat. An agent (or a person at the `od`
// CLI) can therefore only *ask*: it creates a pending request here, and the
// grant is written when the user resolves it.
//
// Pending requests live in memory. User decisions are also recorded in the
// database so the chat can show them after a reload or daemon restart.

const PENDING_TTL_MS = 10 * 60 * 1000;
/** How long a terminal request stays readable so a waiting CLI can read its outcome. */
const RESOLVED_RETENTION_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 200;
export const MAX_LINKED_DIR_ACCESS_REASON_LENGTH = 500;

const requests = new Map<string, LinkedDirAccessRequest>();

function prune(now: number): void {
  for (const [requestId, request] of requests) {
    if (request.status === 'pending') {
      if (now >= request.expiresAt) {
        requests.set(requestId, { ...request, status: 'expired', resolvedAt: now });
      }
      continue;
    }
    if (now - (request.resolvedAt ?? request.requestedAt) >= RESOLVED_RETENTION_MS) {
      requests.delete(requestId);
    }
  }
  if (requests.size <= MAX_REQUESTS) return;
  const oldestFirst = [...requests.values()].sort((a, b) => a.requestedAt - b.requestedAt);
  for (const request of oldestFirst.slice(0, requests.size - MAX_REQUESTS)) {
    requests.delete(request.requestId);
  }
}

export function normalizeLinkedDirAccessReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_LINKED_DIR_ACCESS_REASON_LENGTH
    ? trimmed.slice(0, MAX_LINKED_DIR_ACCESS_REASON_LENGTH)
    : trimmed;
}

export function createLinkedDirAccessRequest(input: {
  projectId: string;
  dir: string;
  canonicalDir: string;
  reason: string | null;
  source: LinkedDirAccessRequestSource;
  conversationId?: string;
  assistantMessageId?: string;
  now?: number;
}): { request: LinkedDirAccessRequest; created: boolean } {
  const now = input.now ?? Date.now();
  prune(now);
  // A repeated request joins the pending question in the same conversation.
  const existing = [...requests.values()].find(
    (request) => request.status === 'pending'
      && request.projectId === input.projectId
      && request.conversationId === input.conversationId
      && request.canonicalDir === input.canonicalDir,
  );
  if (existing) return { request: existing, created: false };
  const request: LinkedDirAccessRequest = {
    requestId: randomUUID(),
    projectId: input.projectId,
    dir: input.dir,
    canonicalDir: input.canonicalDir,
    reason: input.reason,
    source: input.source,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.assistantMessageId ? { assistantMessageId: input.assistantMessageId } : {}),
    status: 'pending',
    requestedAt: now,
    expiresAt: now + PENDING_TTL_MS,
  };
  requests.set(request.requestId, request);
  return { request, created: true };
}

export function listPendingLinkedDirAccessRequests(
  projectId: string,
  now = Date.now(),
): LinkedDirAccessRequest[] {
  prune(now);
  return [...requests.values()].filter(
    (request) => request.projectId === projectId && request.status === 'pending',
  );
}

export function getLinkedDirAccessRequest(
  projectId: string,
  requestId: string,
  now = Date.now(),
): LinkedDirAccessRequest | null {
  prune(now);
  const request = requests.get(requestId);
  return request && request.projectId === projectId ? request : null;
}

/** Moves a pending request to a terminal status. Returns `null` when it is gone or already terminal. */
export function resolveLinkedDirAccessRequest(
  projectId: string,
  requestId: string,
  status: Exclude<LinkedDirAccessRequestStatus, 'pending'>,
  now = Date.now(),
): LinkedDirAccessRequest | null {
  prune(now);
  const request = requests.get(requestId);
  if (!request || request.projectId !== projectId || request.status !== 'pending') return null;
  const resolved: LinkedDirAccessRequest = { ...request, status, resolvedAt: now };
  requests.set(requestId, resolved);
  return resolved;
}

export function recordLinkedDirAccessDecision(db: SqliteDb, decision: LinkedDirAccessDecision): void {
  db.prepare(`
    INSERT INTO linked_dir_access_decisions
      (request_id, project_id, conversation_id, resolved_at, decision_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    decision.requestId,
    decision.projectId,
    decision.conversationId ?? null,
    decision.resolvedAt,
    JSON.stringify(decision),
  );
}

export function listLinkedDirAccessDecisions(db: SqliteDb, projectId: string): LinkedDirAccessDecision[] {
  const rows = db.prepare(`
    SELECT decision_json FROM linked_dir_access_decisions
    WHERE project_id = ? ORDER BY resolved_at, request_id
  `).all(projectId) as { decision_json: string }[];
  return rows.map(row => JSON.parse(row.decision_json) as LinkedDirAccessDecision);
}

export function getLinkedDirAccessDecision(
  db: SqliteDb,
  projectId: string,
  requestId: string,
): LinkedDirAccessDecision | null {
  const row = db.prepare(`
    SELECT decision_json FROM linked_dir_access_decisions WHERE request_id = ? AND project_id = ?
  `).get(requestId, projectId) as { decision_json: string } | undefined;
  return row ? JSON.parse(row.decision_json) as LinkedDirAccessDecision : null;
}

export function resetLinkedDirAccessRequestsForTests(): void {
  requests.clear();
}
