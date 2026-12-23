import express, { type Response } from 'express';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, insertConversation, insertProject, openDatabase, upsertMessage } from '../../src/db.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { RUN_STOPPED_BUILD_ERROR } from '@open-design/contracts';
import type { DeveloperToolsResponse, TaskCommandLogScope } from '@open-design/contracts';

function createApp() {
  const app = express();
  app.use(express.json());
  return app;
}

async function startServer(app: express.Express) {
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  return {
    server,
    url: `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`,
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

async function createScenario() {
  const root = await mkdtemp(path.join(tmpdir(), 'stop-build-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') });
  const now = Date.now();
  insertProject(db, { id: 'task', name: 'Task', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'Conversation', createdAt: now, updatedAt: now });
  await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
  await writeFile(path.join(root, 'review.html'), '<html><body>ready</body></html>');
  return { db, root };
}

it('stops the compile Run only when the latest user action is a build prompt', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: {
      resolvedPortRef: { current: 1234 },
      sendApiError: (response: Response, status: number, code: string, message: string) => {
        response.status(status).json({ error: { code, message } });
      },
    },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const prompt = await post({ action: 'prompt-build' });
    expect(prompt.status.build?.status).toBe('building');
    upsertMessage(db, 'conversation', {
      id: 'user-build', role: 'user', content: prompt.prompt ?? '', developmentAction: 'build',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const result = await post({ action: 'stop-build' });
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run' }, 'user_stop');
    expect(result.status.build).toMatchObject({ status: 'failed', error: RUN_STOPPED_BUILD_ERROR });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not stop the current Run for an unrelated active conversation', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    await post({ action: 'prompt-build' });
    upsertMessage(db, 'conversation', {
      id: 'user-question', role: 'user', content: '继续回答另一个问题',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const result = await post({ action: 'stop-build' });
    expect(cancel).not.toHaveBeenCalled();
    expect(result.status.build?.status).toBe('building');
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('stops a daemon-owned build command without stopping the preview or Run', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    await upsertMessage(db, 'conversation', {
      id: 'user-question', role: 'user', content: '继续回答另一个问题',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    await writeFile(path.join(root, 'index.html'), '<html><body>preview</body></html>');
    await service.start('conversation', root, { static: true, cwd: '.', path: '/' });
    const buildId = (await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const commandPromise = service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], cwd: root, scope, buildId,
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    const result = await post({ action: 'stop-build' });
    await commandPromise;
    expect(cancel).not.toHaveBeenCalled();
    expect(result.status.build).toMatchObject({ status: 'failed', error: RUN_STOPPED_BUILD_ERROR });
    expect((await service.status('conversation', root)).preview.state).toBe('running');
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('does not stop an unrelated Run when stopping an exited build command', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    await upsertMessage(db, 'conversation', {
      id: 'user-question', role: 'user', content: '继续回答另一个问题',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const prompt = await post({ action: 'prompt-build' });
    const buildId = prompt.status.build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const { run } = await service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'process.exit(0)'], cwd: root, scope, buildId,
    });
    expect(run.exitCode).toBe(0);

    const result = await post({ action: 'stop-build' });
    expect(cancel).not.toHaveBeenCalled();
    expect(result.status.build).toMatchObject({
      id: buildId, status: 'failed', error: RUN_STOPPED_BUILD_ERROR,
    });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('cancels the active compile Run when stopping a daemon-owned build command', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const prompt = await post({ action: 'prompt-build' });
    upsertMessage(db, 'conversation', {
      id: 'user-build', role: 'user', content: prompt.prompt ?? '', developmentAction: 'build',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const buildId = (await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const commandPromise = service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], cwd: root, scope, buildId,
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    const result = await post({ action: 'stop-build' });
    await commandPromise;
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run' }, 'user_stop');
    expect(result.status.build).toMatchObject({ status: 'failed', error: RUN_STOPPED_BUILD_ERROR });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('cancels only the Run bound to the build receipt, even after the user has moved on', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run-build' }, { id: 'run-chat' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const prompt = await post({ action: 'prompt-build' });
    const begun = await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
      buildId: prompt.status.build!.id, runId: 'run-build',
    });
    expect(begun.build).toMatchObject({ id: prompt.status.build!.id, runId: 'run-build', status: 'building' });
    // The latest user turn is no longer a compile request; the receipt still names its Run.
    upsertMessage(db, 'conversation', {
      id: 'user-question', role: 'user', content: '继续回答另一个问题',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const result = await post({ action: 'stop-build' });
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run-build' }, 'user_stop');
    expect(result.status.build).toMatchObject({ id: prompt.status.build!.id, status: 'failed', error: RUN_STOPPED_BUILD_ERROR });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('treats a build whose Run already ended as stale and leaves other active Runs alone', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const app = createApp();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 } },
    developerTools: service,
    authorizeProjectRequest: async () => true,
    design: { runs: { list: () => [{ id: 'run-chat' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const prompt = await post({ action: 'prompt-build' });
    await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
      buildId: prompt.status.build!.id, runId: 'run-build',
    });
    // The owning Run finished without reporting; an unrelated turn is now active.
    upsertMessage(db, 'conversation', {
      id: 'user-question', role: 'user', content: '继续回答另一个问题',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const result = await post({ action: 'stop-build' });
    expect(cancel).not.toHaveBeenCalled();
    expect(result.status.build).toMatchObject({ status: 'failed', error: RUN_STOPPED_BUILD_ERROR });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
