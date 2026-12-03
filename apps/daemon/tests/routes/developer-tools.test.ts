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
    expect((await fetch(url).then(read)).status.capabilities).toEqual({ preview: false, build: false, checkoutPending: false });
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'review.html'), '<button onclick="this.textContent=1">0</button>');
    const begin = await post({ action: 'begin-build', file: 'review.html', sourceFile: 'source.html', runId: 'run' });
    expect(begin.ok).toBe(true);
    const { status } = await read(begin);
    const recipe = { cwd: '.', buildCommand: 'pnpm export:html', verifyCommand: 'pnpm test:offline', configFiles: [] };
    const complete = await post({ action: 'build-complete', buildId: status.build!.id, file: 'review.html', sourceFile: 'source.html', runId: 'run', recipe });
    expect(complete.ok, await complete.text()).toBe(true);
    expect(listMessages(db, 'conversation')[0]!.developmentResults[0].build.outputFile).toBe('review.html');
    expect((await post({ action: 'use-build', runId: 'reuse' })).ok).toBe(true);
    const reused = await fetch(`${url}?runId=reuse`).then(read);
    expect(reused.status.build?.status).toBe('ready');
    expect((await fetch(url).then(read)).status.capabilities?.build).toBe(true);
    const prompt = await post({ action: 'prompt-build' }).then(read);
    expect(prompt.status.build?.id).toBe(status.build!.id);
    expect(prompt.prompt).toContain('use-build');
    expect(prompt.prompt).toContain(recipe.verifyCommand);
    expect(prompt.prompt).not.toContain('稀疏 Git');
    expect((await post({ action: 'use-build', runId: 'foreign' })).status).toBe(400);
    await writeFile(path.join(root, 'source.html'), 'changed');
    expect((await fetch(`${url}?runId=run`).then(read)).status.build?.status).toBe('stale');
    expect((await post({ action: 'use-build', runId: 'reuse' })).status).toBe(400);
    const rebuild = await post({ action: 'prompt-build' }).then(read);
    expect(rebuild.prompt).toContain(recipe.buildCommand);
    expect(rebuild.prompt).toContain(`begin-build --build-id ${rebuild.status.build!.id} --file 'review.html' --source-file 'source.html'`);
    expect(rebuild.prompt).not.toContain('依赖清单已变化');
    await post({ action: 'build-failed', buildId: rebuild.status.build!.id, error: 'export script missing' });
    await writeFile(path.join(root, 'package.json'), '{}');
    const repair = await post({ action: 'prompt-build' }).then(read);
    expect(repair.prompt).toContain('export script missing');
    expect(repair.prompt).toContain('依赖清单已变化');
    expect(repair.prompt).toContain(recipe.verifyCommand);
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(root, { recursive: true, force: true });
  }
});

it('starts the last successful managed launch after service recreation and retains it through a failed launch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'repeat-preview-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  let service = createDeveloperToolsService(db);
  try {
    const config = { command: 'node', args: ['server.ts', '{port}'] };
    await writeFile(path.join(root, 'server.ts'), "import {createServer} from 'node:http';createServer((_req,res)=>res.end('ready')).listen(Number(process.argv[2]),'127.0.0.1');");
    expect((await service.start('conversation', root, config)).preview.state).toBe('running');
    await service.stop('conversation', root);
    expect((await service.start('conversation', root, { ...config, args: ['missing.ts', '{port}'] })).preview.state).toBe('failed');
    const failure = await service.preparePreview('conversation', root);
    expect(failure.status.preview.output).toContain('missing.ts');
    await service.shutdown();
    service = createDeveloperToolsService(db);
    expect((await service.status('conversation', root)).preview.canRestart).toBe(true);
    const restored = await service.preparePreview('conversation', root);
    expect(await fetch(restored.status.preview.url!).then(r => r.text())).toBe('ready');
    expect((await service.preparePreview('conversation', root)).status.preview.pid).toBe(restored.status.preview.pid);
    expect((await service.status('other', root)).preview.canRestart).toBe(false);
  } finally {
    await service.shutdown(); closeDatabase(); await rm(root, { recursive: true, force: true });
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
    const prepare = (body: unknown) => fetch(`http://127.0.0.1:${address.port}/api/projects/task/page-pilot/prepare`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await prepare({ kind: 'preview', conversationId: 'foreign', url: 'http://127.0.0.1:5144/' })).status).toBe(404);
    expect((await prepare({ kind: 'file', file: '../other/index.html' })).status).toBe(400);
    expect((await prepare({ kind: 'preview', conversationId: 'valid', url: 'http://127.0.0.1:5144/' })).status).toBe(400);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await service.shutdown(); }
});
