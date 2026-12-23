import express from 'express';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';
import { createSourceSyncService } from '../../src/services/source-sync/service.js';

it('saves a compiled edit and its version without queuing background or comment-triggered sync', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'manual-compiled-edit-'));
  const projectsDir = path.join(root, 'projects');
  const project = { id: 'task', name: 'Test', metadata: {} };
  const taskRoot = path.join(projectsDir, project.id);
  const name = 'preview-dist/index.html';
  await mkdir(path.dirname(path.join(taskRoot, name)), { recursive: true });
  await writeFile(path.join(taskRoot, name), '<p>Before</p>');
  const startHiddenRun = vi.fn(async () => {});
  const sourceSync = createSourceSyncService({
    gitContext: () => ({ taskRoot, runtimeRoot: path.join(root, 'runner') }),
    resolveVisibleConversationId: () => 'conversation',
    readTaskFile: async () => null,
    isBuildInFlight: async () => false,
    startHiddenRun,
    writeback: async () => {},
    scopeForRun: () => null,
  });
  const app = express();
  app.use(express.json());
  registerProjectFileRoutes(app, {
    db: {}, sourceSync, node: { fs }, projectFiles, documents: {}, artifacts: {},
    http: { sendApiError: (res: express.Response, status: number, code: string) => res.status(status).json({ code }) },
    paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root },
    projectStore: { getProject: () => project, getWorkspaceProjectByProjectId: () => null },
    uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } },
    authorizeProjectRequest: async () => true,
  } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/task/files`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, content: '<p>After</p>', versionSource: 'manual', overwrite: true }),
    });
    expect(await response.json()).toMatchObject({ version: { source: 'manual' } });
    expect(await readFile(path.join(taskRoot, name), 'utf8')).toBe('<p>After</p>');
    expect(sourceSync.status('task')).toMatchObject({ supported: true, state: 'idle', pendingEdits: 0 });
    expect((await sourceSync.flush('task')).flushed).toBe(false);
    expect(startHiddenRun).not.toHaveBeenCalled();
  } finally {
    sourceSync.forget('task');
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
