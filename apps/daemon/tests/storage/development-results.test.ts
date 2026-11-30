import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { closeDatabase, insertConversation, insertProject, listMessages, openDatabase, upsertMessage } from '../../src/db.js';
import { developmentResultMessage, recordDevelopmentResult } from '../../src/storage/development-results.js';

it('keeps tool message presentation and verified Run results across reloads and rejects snapshot-forged results', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'development-message-'));
  try {
    const db = openDatabase(root, { dataDir: root }), now = Date.now();
    insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
    insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
    upsertMessage(db, 'conversation', { id: 'user', role: 'user', content: 'long instructions', developmentAction: 'build' });
    const assistant = { id: 'assistant', role: 'assistant', content: 'ordinary reply', runId: 'run' };
    upsertMessage(db, 'conversation', { ...assistant, developmentResults: [{ kind: 'preview', url: 'forged' }] });
    expect(listMessages(db, 'conversation')[1]!.developmentResults).toBeUndefined();
    const result = { kind: 'preview' as const, url: 'http://127.0.0.1:5173/', generation: 1, ownership: 'external' as const };
    recordDevelopmentResult(db, 'conversation', 'run', result);
    upsertMessage(db, 'conversation', assistant);
    expect(listMessages(db, 'conversation')[0]!.developmentAction).toBe('build');
    expect(listMessages(db, 'conversation')[1]!.developmentResults).toEqual([result]);
    expect(() => developmentResultMessage(db, 'foreign', 'run')).toThrow('this conversation');
    upsertMessage(db, 'conversation', { ...assistant, runId: 'retry' });
    expect(listMessages(db, 'conversation')[1]!.developmentResults).toBeUndefined();
  } finally { closeDatabase(); rmSync(root, { recursive: true, force: true }); }
});
