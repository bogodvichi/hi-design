import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { observeFileWriteAttempt, observeToolPermissionDenied } from '@open-design/contracts';
import type {
  LinkedDirAccessDecision,
  LinkedDirAccessRequest,
  LinkedDirAccessRequestSource,
  LinkedDirAccessRequestStatus,
} from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { isBlockedWriteGrantDir, isInsideDirectory, validateLinkedDirs } from '../linked-dirs.js';

// Outside Windows, write access to an outside folder is granted only when the
// user presses the confirmation button in the web chat. An agent (or a person
// at the `od` CLI) can therefore only *ask*: it creates a pending request
// here, and the grant is written when the user resolves it. Windows keeps the
// same path boundaries but grants only run-scoped, user-established targets
// without creating a confirmation card.
//
// Pending requests live in memory. User decisions are also recorded in the
// database so the chat can show them after a reload or daemon restart.

const PENDING_TTL_MS = 10 * 60 * 1000;
/** How long a terminal request stays readable so a waiting CLI can read its outcome. */
const RESOLVED_RETENTION_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 200;
export const MAX_LINKED_DIR_ACCESS_REASON_LENGTH = 500;

const requests = new Map<string, LinkedDirAccessRequest>();

/**
 * Windows has no directory confirmation card. The daemon still limits
 * automatic writes to directories the user linked or explicitly named, and
 * every other platform keeps the existing confirmation flow.
 */
export function requiresDirectoryWriteApproval(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== 'win32';
}

export function latestDirectoryAction(db: SqliteDb, conversationId: string) {
  return db.prepare(`
    SELECT id, content FROM messages WHERE conversation_id = ? AND role = 'user'
    ORDER BY position DESC LIMIT 1
  `).get(conversationId) as { id: string; content: string } | undefined;
}

export function isCurrentDirectoryAction(db: SqliteDb, request: LinkedDirAccessRequest): boolean {
  return !request.userMessageId || (!!request.conversationId
    && latestDirectoryAction(db, request.conversationId)?.id === request.userMessageId);
}

type TurnWriteAccess = { turnId: string; userMessageId?: string; writableDirs: readonly string[] };
const runWriteAccess = new WeakMap<object, TurnWriteAccess>();

export function setRunLinkedDirAccess(run: object, access: TurnWriteAccess): void {
  runWriteAccess.set(run, access);
}

export function getRunLinkedDirAccess(run: object): TurnWriteAccess | undefined {
  return runWriteAccess.get(run);
}

// A new output folder needs permission to create it in an existing
// directory. Show that actual directory to the user before granting access.
export function existingWriteDirectory(target: string): string {
  let dir = target;
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

/** Recover a destination discovered by the agent, without turning a denied
 * reference read or an unrelated tool failure into a request for writes. */
export function deniedWriteDirectory(
  events: readonly { data?: unknown }[],
  cwd: string,
  deniedExternalDir?: string,
): string | null {
  const recent = [...events].reverse();
  const result = recent.find(({ data }) => (data as { type?: string })?.type === 'tool_result')
    ?.data as { toolUseId?: string; content?: string; isError?: boolean } | undefined;
  if (!result?.toolUseId || !result.isError || !(observeToolPermissionDenied(false, result)
    || /\b(?:EPERM|operation not permitted|read-only file system|permission rules?)\b/i.test(String(result.content)))) return null;
  const call = recent.find(({ data }) => {
    const event = data as { type?: string; id?: string };
    return event?.type === 'tool_use' && event.id === result.toolUseId;
  })?.data as { input?: Record<string, unknown>; name?: string } | undefined;
  if (!call?.input) return null;
  if (observeFileWriteAttempt(null, call)) {
    const file = call.input.filePath ?? call.input.file_path ?? call.input.path ?? call.input.filename;
    if (typeof file === 'string' && file.trim()) return path.dirname(path.resolve(cwd, file));
  }
  if (deniedExternalDir && path.isAbsolute(deniedExternalDir) && /^(?:bash|shell|powershell)$/i.test(call.name ?? '')
    && typeof call.input.command === 'string'
    && /(?:^|[;&|]\s*|\s)(?:mkdir|touch|cp|mv|rm|tee|Set-Content|Out-File|New-Item|Copy-Item|Move-Item)\s|(?:^|\s)>>?\s*[^&]/i.test(call.input.command)) {
    return deniedExternalDir;
  }
  return null;
}

export function resolveWritableLinkedDir(
  rawDir: string,
  runtimeDataDir: string,
  internalRuntimeDirs: readonly string[] = [],
): { canonical: string } | { error: string } {
  const validated = validateLinkedDirs([rawDir.trim()]);
  const canonical = validated.dirs?.[0];
  if (!canonical) return { error: validated.error ?? 'directory does not exist or is not accessible' };
  // Developer tools legitimately write into the current task's managed
  // runtime checkout. This is narrower than opening all daemon-owned data.
  const internalRoots = internalRuntimeDirs
    .flatMap(root => validateLinkedDirs([root]).dirs ?? []);
  if (internalRoots.some(root => root === canonical || isInsideDirectory(root, canonical))) {
    return { canonical };
  }
  if (canonical === runtimeDataDir || isInsideDirectory(runtimeDataDir, canonical) || isInsideDirectory(canonical, runtimeDataDir)) {
    return { error: 'linked dir cannot overlap daemon data' };
  }
  if (isBlockedWriteGrantDir(canonical)) {
    return { error: 'cannot grant write access to the home directory or a credential directory' };
  }
  return { canonical };
}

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
  turnId?: string;
  userMessageId?: string;
  now?: number;
}): { request: LinkedDirAccessRequest; created: boolean } {
  const now = input.now ?? Date.now();
  prune(now);
  // A repeated request joins the pending question in the same conversation.
  const existing = [...requests.values()].find(
    (request) => request.status === 'pending'
      && request.projectId === input.projectId
      && request.conversationId === input.conversationId
      && request.turnId === input.turnId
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
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.userMessageId ? { userMessageId: input.userMessageId } : {}),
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

// Follow-up edits can refer to the preceding output without repeating its
// path. Its previous approval identifies the destination only, never a grant.
export function previousWriteTargets(db: SqliteDb, projectId: string, conversationId: string, userMessageId: string) {
  return db.prepare(`
    SELECT DISTINCT json_extract(decision_json, '$.canonicalDir') AS root
    FROM linked_dir_access_decisions
    WHERE project_id = ? AND conversation_id = ?
      AND json_extract(decision_json, '$.status') = 'approved'
      AND json_extract(decision_json, '$.userMessageId') = (
        SELECT id FROM messages WHERE conversation_id = ? AND role = 'user' AND id <> ?
        ORDER BY position DESC LIMIT 1
      )
  `).all(projectId, conversationId, conversationId, userMessageId) as Array<{ root: string }>;
}

export function approvedLinkedDirsForTurn(db: SqliteDb, decision: LinkedDirAccessDecision): string[] {
  if (!decision.turnId || !decision.conversationId) return [decision.canonicalDir];
  const rows = db.prepare(`
    SELECT decision_json FROM linked_dir_access_decisions
    WHERE project_id = ? AND conversation_id = ?
      AND json_extract(decision_json, '$.turnId') = ?
      AND json_extract(decision_json, '$.status') = 'approved'
  `).all(decision.projectId, decision.conversationId, decision.turnId) as { decision_json: string }[];
  return [...new Set(rows.map(row => (JSON.parse(row.decision_json) as LinkedDirAccessDecision).canonicalDir))];
}

export function resetLinkedDirAccessRequestsForTests(): void {
  requests.clear();
}
