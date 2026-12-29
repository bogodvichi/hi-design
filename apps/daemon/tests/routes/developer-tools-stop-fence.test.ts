import express from 'express';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, insertConversation, insertProject, openDatabase } from '../../src/db.js';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import type { DeveloperToolsResponse, DeveloperToolsStatus } from '@open-design/contracts';

function statusWith(preview: Partial<DeveloperToolsStatus['preview']>): DeveloperToolsStatus {
  return {
    preview: {
      state: 'starting', url: null, pid: null, error: null, output: '',
      canRestart: true, generation: 1, ...preview,
    },
    build: null,
  };
}

/** A status-double service: only the members the Stop routes touch. */
function createService(initial: DeveloperToolsStatus) {
  let current = initial;
  const stop = vi.fn(async () => {
    current = { ...current, preview: { ...current.preview, state: 'stopped', launchStarted: false } };
    delete current.preview.attemptId;
    return structuredClone(current);
  });
  return {
    stop,
    service: {
      previewStatus: vi.fn(() => ({ ...current.preview })),
      status: vi.fn(async () => structuredClone(current)),
      stop,
      clearAgentAttempt: vi.fn(async () => {}),
    } as unknown as RegisterDeveloperToolsRoutesDeps['developerTools'],
  };
}

async function createScenario() {
  const root = await mkdtemp(path.join(tmpdir(), 'developer-tools-stop-fence-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') });
  const now = Date.now();
  insertProject(db, { id: 'task', name: 'Task', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'Conversation', createdAt: now, updatedAt: now });
  return { db, root };
}

async function startServer(service: RegisterDeveloperToolsRoutesDeps['developerTools'], db: ReturnType<typeof openDatabase>, root: string) {
  const app = express();
  app.use(express.json());
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  return {
    server,
    post: async (body: unknown) => {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
      return await response.json() as Promise<DeveloperToolsResponse>;
    },
  };
}

it('stops the preview attempt a conversation Stop interrupted before launch', async () => {
  const { db, root } = await createScenario();
  const fake = createService(statusWith({ attemptId: 'attempt-1', launchStarted: false }));
  const { server, post } = await startServer(fake.service, db, root);
  try {
    const result = await post({ action: 'stop', attemptId: 'attempt-1', conversationStop: true });
    expect(fake.stop).toHaveBeenCalledExactlyOnceWith('conversation', root, undefined, 'attempt-1');
    expect(result.status.preview.state).toBe('stopped');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('leaves a preview that already crossed the launch boundary alone', async () => {
  const { db, root } = await createScenario();
  const fake = createService(statusWith({ attemptId: 'attempt-1', launchStarted: true }));
  const { server, post } = await startServer(fake.service, db, root);
  try {
    const result = await post({ action: 'stop', attemptId: 'attempt-1', conversationStop: true });
    expect(fake.stop).not.toHaveBeenCalled();
    expect(result.status.preview).toMatchObject({ state: 'starting', attemptId: 'attempt-1' });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('ignores a conversation Stop that names an attempt that was already replaced', async () => {
  const { db, root } = await createScenario();
  const fake = createService(statusWith({ attemptId: 'attempt-2', launchStarted: false }));
  const { server, post } = await startServer(fake.service, db, root);
  try {
    const result = await post({ action: 'stop', attemptId: 'attempt-1', conversationStop: true });
    expect(fake.stop).not.toHaveBeenCalled();
    expect(result.status.preview).toMatchObject({ state: 'starting', attemptId: 'attempt-2' });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps a running preview running on conversation Stop', async () => {
  const { db, root } = await createScenario();
  const fake = createService(statusWith({
    state: 'running', attemptId: 'attempt-1', launchStarted: true, url: 'http://127.0.0.1:4321', canRestart: true,
  }));
  const { server, post } = await startServer(fake.service, db, root);
  try {
    const result = await post({ action: 'stop', attemptId: 'attempt-1', conversationStop: true });
    expect(fake.stop).not.toHaveBeenCalled();
    expect(result.status.preview.state).toBe('running');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('stops the current attempt when a legacy conversation Stop names no attempt', async () => {
  const { db, root } = await createScenario();
  const fake = createService(statusWith({ attemptId: 'attempt-1', launchStarted: false }));
  const { server, post } = await startServer(fake.service, db, root);
  try {
    const result = await post({ action: 'stop', conversationStop: true });
    expect(fake.stop).toHaveBeenCalledExactlyOnceWith('conversation', root, undefined, undefined);
    expect(result.status.preview.state).toBe('stopped');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});
