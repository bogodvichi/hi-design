/**
 * Private identity of a source-sync run.
 *
 * The scope is attached to the run object the daemon itself created, so no
 * public `/api/chat` request can claim it. Everything a hidden run must not do
 * (memory extraction, artifact baselines, deliverable bookkeeping) reads this
 * instead of trusting the request body.
 */
export interface SourceSyncRunScope {
  projectId: string;
  /** Hidden conversation the run lives in. */
  conversationId: string;
  /** Conversation whose compile receipt the run updates. */
  visibleConversationId: string;
  jobId: string;
}

const byRun = new WeakMap<object, SourceSyncRunScope>();
const byRunId = new Map<string, SourceSyncRunScope>();

export function markSourceSyncRun(run: object, scope: SourceSyncRunScope): void {
  byRun.set(run, scope);
  const id = (run as { id?: unknown }).id;
  if (typeof id === 'string' && id) byRunId.set(id, scope);
}

export function getSourceSyncRunScope(
  run: { id?: unknown } | null | undefined,
): SourceSyncRunScope | null {
  if (!run || typeof run !== 'object') return null;
  const direct = byRun.get(run);
  if (direct) return direct;
  const id = (run as { id?: unknown }).id;
  return typeof id === 'string' && id ? byRunId.get(id) ?? null : null;
}

export function isSourceSyncRun(run: { id?: unknown } | null | undefined): boolean {
  return getSourceSyncRunScope(run) !== null;
}

export function releaseSourceSyncRun(run: { id?: unknown } | null | undefined): void {
  if (!run || typeof run !== 'object') return;
  byRun.delete(run);
  const id = (run as { id?: unknown }).id;
  if (typeof id === 'string' && id) byRunId.delete(id);
}
