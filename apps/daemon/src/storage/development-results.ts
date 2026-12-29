import type { DevelopmentResult } from '@open-design/contracts';
import type { SqliteDb } from '../db.js';

/** Results are written only by verified development endpoints, never message PUT snapshots. */
function findDevelopmentResultMessage(db: SqliteDb, conversationId: string, runId: string) {
  const row = db.prepare(`SELECT id, development_results_json AS results FROM messages
    WHERE conversation_id = ? AND run_id = ? AND role = 'assistant'`).get(conversationId, runId) as
    { id: string; results: string | null } | undefined;
  if (!row) return null;
  return { id: row.id, results: row.results ? JSON.parse(row.results) as DevelopmentResult[] : [] };
}

export function developmentResultMessage(db: SqliteDb, conversationId: string, runId: string) {
  const message = findDevelopmentResultMessage(db, conversationId, runId);
  if (!message) throw new Error('Run has no assistant message in this conversation');
  return message;
}

function writeResults(db: SqliteDb, id: string, results: DevelopmentResult[]) {
  db.prepare('UPDATE messages SET development_results_json = ? WHERE id = ?').run(JSON.stringify(results), id);
}

/** Preserve the failure on its own card even after the next build replaces the receipt. */
export function failPendingBuildResult(
  db: SqliteDb, conversationId: string, runId: string, buildId: string, error: string,
) {
  const message = findDevelopmentResultMessage(db, conversationId, runId);
  const result = message?.results.find(item => item.kind === 'build');
  if (!message || result?.build.id !== buildId || result.build.status !== 'building') return;
  Object.assign(result.build, { status: 'failed', error: error.slice(0, 4096), completedAt: Date.now() });
  writeResults(db, message.id, message.results);
}

export function recordDevelopmentResult(db: SqliteDb, conversationId: string, runId: string, result: DevelopmentResult) {
  const message = developmentResultMessage(db, conversationId, runId);
  const results = [...message.results.filter(item => item.kind !== result.kind), result];
  writeResults(db, message.id, results);
}
