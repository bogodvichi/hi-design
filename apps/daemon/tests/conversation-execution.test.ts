import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeDatabase,
  getConversation,
  insertConversation,
  insertProject,
  listConversations,
  openDatabase,
  updateConversation,
} from '../src/db.js';

let dir: string;
afterEach(() => {
  closeDatabase();
  if (dir) rmSync(dir, { recursive: true, force: true });
});
it('persists independent conversation selections across switching, title edits and reopening', () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'od-execution-'));
  let db = openDatabase(dir, { dataDir: dir });
  insertProject(db, { id: 'task', name: 'Task', createdAt: 1, updatedAt: 1 });
  for (const id of ['a', 'b'])
    insertConversation(db, { id, projectId: 'task', createdAt: 1 });
  updateConversation(db, 'a', {
    executionSelection: { kind: 'cli', agentId: 'codex', model: 'model-a' },
  });
  updateConversation(db, 'b', {
    executionSelection: { kind: 'api', connectionId: 'lanz', model: 'model-b' },
  });
  updateConversation(db, 'a', { title: 'Renamed' });
  closeDatabase();
  db = openDatabase(dir, { dataDir: dir });
  expect(getConversation(db, 'a')?.executionSelection).toEqual({
    kind: 'cli',
    agentId: 'codex',
    model: 'model-a',
  });
  expect(
    listConversations(db, 'task').find((c) => c.id === 'b')?.executionSelection,
  ).toEqual({ kind: 'api', connectionId: 'lanz', model: 'model-b' });
});
