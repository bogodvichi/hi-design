import express, { type Response } from 'express';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, insertConversation, insertProject, openDatabase, upsertMessage } from '../../src/db.js';
import { recordDevelopmentResult } from '../../src/storage/development-results.js';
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

it.each([
  { started: true, pollFirst: false },
  { started: false, pollFirst: false },
  { started: false, pollFirst: true },
])('settles the Run card separately from later builds ($started, poll first=$pollFirst)', async ({ started, pollFirst }) => {
  const { db, root } = await createScenario();
  const runId = 'run-build';
  let activeRuns = [runId];
  const service = createDeveloperToolsService(db, undefined, undefined, () => activeRuns);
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
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post, url } = await startServer(app);
  const readCard = async (id = runId) => {
    const response = await fetch(`${url}?runId=${id}`);
    expect(response.ok).toBe(true);
    return (await response.json() as DeveloperToolsResponse).status.build;
  };
  try {
    upsertMessage(db, 'conversation', { id: 'answer', role: 'assistant', content: '', runId });
    const buildId = (await post({ action: 'prompt-build' })).status.build!.id;
    service.noteAgentAttempt('conversation', root, runId);
    if (started) await post({ action: 'begin-build', runId, buildId, file: 'preview-dist/index.html', sourceFile: 'source.html' });
    const error = started ? 'compiler failed' : 'checkout failed';
    const pending = await post({ action: 'build-failed', runId, buildId, error });
    expect(await readCard()).toMatchObject({ id: buildId, status: 'building', error: null });
    // Simulate a legacy message that never received the final state.
    upsertMessage(db, 'conversation', { id: 'old', role: 'assistant', content: '', runId: 'legacy', runStatus: 'failed' });
    recordDevelopmentResult(db, 'conversation', 'legacy', { kind: 'build', build: pending.status.build! });
    activeRuns = [];
    if (pollFirst) await service.status('conversation', root);
    await service.abandonBuildIfNotStarted('conversation', root, RUN_STOPPED_BUILD_ERROR, { runId, allowUnowned: true });
    const panel = (await service.status('conversation', root)).build;
    if (started) expect(panel).toMatchObject({ id: buildId, status: 'failed', error });
    else expect(panel).toBeNull();
    expect(await readCard()).toMatchObject({ id: buildId, status: 'failed', error });
    expect(await readCard('legacy')).toMatchObject({ id: buildId, status: 'failed', error: started ? error : RUN_STOPPED_BUILD_ERROR });
    const next = await post({ action: 'prompt-build' });
    expect(next.status.build!.id).not.toBe(buildId);
    expect(await readCard()).toMatchObject({ id: buildId, status: 'failed', error });
    expect(await readCard('legacy')).toMatchObject({ id: buildId, status: 'failed' });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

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
    const previous = await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    });
    const previousId = previous.build!.id;
    await service.failBuild('conversation', root, previousId, 'previous compiler failed');

    const prompt = await post({ action: 'prompt-build' });
    expect(prompt.status.build?.status).toBe('building');
    upsertMessage(db, 'conversation', {
      id: 'user-build', role: 'user', content: prompt.prompt ?? '', developmentAction: 'build',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const result = await post({ action: 'stop-build' });
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run' }, 'user_stop');
    expect(result.status.build).toMatchObject({
      id: previousId, status: 'failed', error: 'previous compiler failed',
    });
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
    expect(result.status.build).toBeNull();
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('cancels an in-flight build Run on unload even before a receipt is active', async () => {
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
    const previous = await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    });
    const previousId = previous.build!.id;
    await service.failBuild('conversation', root, previousId, 'previous compiler failed');
    upsertMessage(db, 'conversation', {
      id: 'user-build', role: 'user', content: 'AI:prompt-build', developmentAction: 'build',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    await post({ action: 'stop-build', unload: true });
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run' }, 'user_stop');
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
    expect(result.status.build).toBeNull();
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
    expect(result.status.build).toBeNull();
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
    expect(result.status.build).toBeNull();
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
    expect(result.status.build).toBeNull();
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
    expect(result.status.build).toBeNull();
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('restores an unstarted build when a conversation stop cancels the handoff', async () => {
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
    design: { runs: { list: () => [{ id: 'run-build' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    await post({ action: 'prompt-build' });
    const result = await post({ action: 'stop-build', conversationStop: true });
    expect(cancel).not.toHaveBeenCalled();
    expect(result.status.build).toBeNull();
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('stops a started build when the conversation stops', async () => {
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
    design: { runs: { list: () => [{ id: 'run-build' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const previous = await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    });
    const previousId = previous.build!.id;
    await service.failBuild('conversation', root, previousId, 'previous compiler failed');

    const prompt = await post({ action: 'prompt-build' });
    const buildId = prompt.status.build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const commandPromise = service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], cwd: root, scope, buildId,
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    const conversationStop = await post({ action: 'stop-build', conversationStop: true });
    await commandPromise;
    expect(cancel).not.toHaveBeenCalled();
    expect(conversationStop.status.build).toMatchObject({
      id: previousId, status: 'failed', error: 'previous compiler failed',
    });
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('leaves the current build alone when a conversation Stop names a replaced build', async () => {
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
    design: { runs: { list: () => [{ id: 'run-build' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    const prompt = await post({ action: 'prompt-build' });
    const buildId = prompt.status.build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const commandPromise = service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], cwd: root, scope, buildId,
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    const stale = await post({ action: 'stop-build', buildId: 'replaced-build', conversationStop: true });
    expect(cancel).not.toHaveBeenCalled();
    expect(stale.status.build).toMatchObject({ id: buildId, status: 'building' });

    // The named build is not this one, so the command survived the Stop.
    await post({ action: 'stop-build' });
    await commandPromise;
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('retires a compile whose explicit Stop landed while its prompt was still preparing', async () => {
  const { db, root } = await createScenario();
  const service = createDeveloperToolsService();
  const cancel = vi.fn(async () => ({}));
  const beginBuild = service.beginBuild.bind(service);
  let releaseBegin!: () => void;
  const beginGate = new Promise<void>(resolve => { releaseBegin = resolve; });
  let beginCalled = false;
  vi.spyOn(service, 'beginBuild').mockImplementation(async (...args) => {
    beginCalled = true;
    await beginGate;
    return beginBuild(...args);
  });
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
    design: { runs: { list: () => [{ id: 'run-build' }], cancel } },
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const { server, post } = await startServer(app);
  try {
    upsertMessage(db, 'conversation', {
      id: 'user-build', role: 'user', content: 'AI:prompt-build', developmentAction: 'build',
      startedAt: Date.now(), endedAt: Date.now(),
    });
    const preparing = post({ action: 'prompt-build' });
    await vi.waitFor(() => expect(beginCalled).toBe(true));

    // The user presses Stop while the daemon is still preparing the compile
    // prompt, before its receipt exists.
    const stopped = await post({ action: 'stop-build' });
    expect(stopped.status.build).toBeNull();
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: 'run-build' }, 'user_stop');

    // The receipt is created after the Stop, so it belongs to a compile the
    // user already ended and must not be handed to the agent.
    releaseBegin();
    const late = await preparing;
    expect(late.prompt).toBeUndefined();
    expect(late.status.build).toBeNull();
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('stops the current compile when an explicit Stop carries a stale build id', async () => {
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
    const buildId = prompt.status.build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const commandPromise = service.runLogged('conversation', root, {
      command: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], cwd: root, scope, buildId,
    });
    await new Promise(resolve => setTimeout(resolve, 100));

    // The panel polled before this receipt existed, so its Stop names the
    // previous build. An explicit Stop still means "stop what is compiling".
    const result = await post({ action: 'stop-build', buildId: 'stale-build' });
    await commandPromise;
    expect(result.status.build).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
