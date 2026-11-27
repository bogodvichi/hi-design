import type { DevelopmentResult } from '@open-design/contracts';
import type { SqliteDb } from '../db.js';

/** Results are written only by verified development endpoints, never message PUT snapshots. */
export function developmentResultMessage(db: SqliteDb, conversationId: string, runId: string) {
  const row = db.prepare(`SELECT id, development_results_json AS results FROM messages
    WHERE conversation_id = ? AND run_id = ? AND role = 'assistant'`).get(conversationId, runId) as
    { id: string; results: string | null } | undefined;
  if (!row) throw new Error('Run has no assistant message in this conversation');
  return { id: row.id, results: row.results ? JSON.parse(row.results) as DevelopmentResult[] : [] };
}

export function recordDevelopmentResult(db: SqliteDb, conversationId: string, runId: string, result: DevelopmentResult) {
  const message = developmentResultMessage(db, conversationId, runId);
  const results = [...message.results.filter(item => item.kind !== result.kind), result];
  db.prepare('UPDATE messages SET development_results_json = ? WHERE id = ?').run(JSON.stringify(results), message.id);
}
