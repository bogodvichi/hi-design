import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  closeDatabase,
  getLatestConversationAgentId,
  insertConversation,
  insertProject,
  openDatabase,
  upsertMessage,
} from '../src/db.js';

describe('getLatestConversationAgentId', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'od-latest-conversation-agent-'));
  });

  afterEach(() => {
    closeDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function seed() {
    const db = openDatabase(tempDir, { dataDir: tempDir });
    const now = Date.now();
    insertProject(db, { id: 'proj-1', name: 'P', createdAt: now, updatedAt: now });
    insertConversation(db, {
      id: 'conv-1',
      projectId: 'proj-1',
      title: 'C1',
      createdAt: now,
      updatedAt: now,
    });
    insertConversation(db, {
      id: 'conv-2',
      projectId: 'proj-1',
      title: 'C2',
      createdAt: now,
      updatedAt: now,
    });
    return db;
  }

  it('returns the agent of the most recent turn that ran with one', () => {
    const db = seed();
    upsertMessage(db, 'conv-1', { id: 'm1', role: 'user', content: 'first' });
    upsertMessage(db, 'conv-1', { id: 'm2', role: 'assistant', content: '', agentId: 'codex' });
    upsertMessage(db, 'conv-1', { id: 'm3', role: 'user', content: 'second' });
    upsertMessage(db, 'conv-1', { id: 'm4', role: 'assistant', content: '', agentId: 'amr' });

    expect(getLatestConversationAgentId(db, 'conv-1')).toBe('amr');
  });

  it('ignores later messages that carry no agent', () => {
    const db = seed();
    upsertMessage(db, 'conv-1', { id: 'm1', role: 'assistant', content: '', agentId: 'codex' });
    upsertMessage(db, 'conv-1', { id: 'm2', role: 'user', content: 'follow up' });

    expect(getLatestConversationAgentId(db, 'conv-1')).toBe('codex');
  });

  it('does not leak another conversation or invent an agent', () => {
    const db = seed();
    upsertMessage(db, 'conv-1', { id: 'm1', role: 'assistant', content: '', agentId: 'codex' });

    expect(getLatestConversationAgentId(db, 'conv-2')).toBeNull();
    expect(getLatestConversationAgentId(db, 'missing')).toBeNull();
  });
});
