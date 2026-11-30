import express from 'express';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import type { AuthorizeProjectRequest } from '../../src/collab/project-request-authority.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, insertProject, insertConversation, openDatabase, upsertMessage, listMessages } from '../../src/db.js';
import type { DeveloperToolsResponse } from '@open-design/contracts';

it('registers and reuses a Skill-produced HTML on the originating Run and invalidates changed files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-route-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  upsertMessage(db, 'conversation', { id: 'a', role: 'assistant', content: 'Normal answer', runId: 'run' });
  upsertMessage(db, 'conversation', { id: 'b', role: 'assistant', content: 'Reuse answer', runId: 'reuse' });
  const app = express(); app.use(express.json()); const service = createDeveloperToolsService();
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  const post = (body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = (response: Response) => response.json() as Promise<DeveloperToolsResponse>;
  try {
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'review.html'), '<button onclick="this.textContent=1">0</button>');
    const begin = await post({ action: 'begin-build', file: 'review.html', sourceFile: 'source.html', runId: 'run' });
    expect(begin.ok).toBe(true);
    const { status } = await read(begin);
    const complete = await post({ action: 'build-complete', buildId: status.build!.id, file: 'review.html', sourceFile: 'source.html', runId: 'run' });
    expect(complete.ok).toBe(true);
    expect(listMessages(db, 'conversation')[0]!.developmentResults[0].build.outputFile).toBe('review.html');
    expect((await post({ action: 'use-build', runId: 'reuse' })).ok).toBe(true);
    const reused = await fetch(`${url}?runId=reuse`).then(read);
    expect(reused.status.build?.status).toBe('ready');
    const prompt = await post({ action: 'prompt-build' }).then(read);
    expect(prompt.status.build?.id).toBe(status.build!.id);
    expect(prompt.prompt).toContain('use-build');
    expect((await post({ action: 'use-build', runId: 'foreign' })).status).toBe(400);
    await writeFile(path.join(root, 'source.html'), 'changed');
    expect((await fetch(`${url}?runId=run`).then(read)).status.build?.status).toBe('stale');
    expect((await post({ action: 'use-build', runId: 'reuse' })).status).toBe(400);
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(root, { recursive: true, force: true });
  }
});

it('checks task/conversation ownership and write authority before invoking development tools', async () => {
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  const authorize = vi.fn<AuthorizeProjectRequest>(async () => true);
  registerDeveloperToolsRoutes(app, {
    db: {}, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: (_db: unknown, id: string) => ({ id, projectId: id === 'foreign' ? 'elsewhere' : 'task' }) },
    projectFiles: { resolveProjectDir: () => 'task-root' }, paths: { PROJECTS_DIR: 'managed-tasks' },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: authorize,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations`;
  try {
    expect((await fetch(`${url}/foreign/developer-tools`)).status).toBe(404);
    const result = await fetch(`${url}/valid/developer-tools`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'prompt-preview' }) });
    expect(result.status).toBe(200);
    expect((await result.json() as { prompt: string }).prompt).toContain('--task "task"');
    expect(authorize).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'task', { mode: 'write', capability: 'writeFiles' });
    const start = vi.spyOn(service, 'start');
    authorize.mockImplementationOnce(async (_req, res) => { res.sendStatus(403); return false; });
    expect((await fetch(`${url}/valid/developer-tools`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start', config: {} }) })).status).toBe(403);
    expect(start).not.toHaveBeenCalled();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await service.shutdown(); }
});
