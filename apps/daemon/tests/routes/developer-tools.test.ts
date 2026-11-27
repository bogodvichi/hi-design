import express from 'express';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import type { AuthorizeProjectRequest } from '../../src/collab/project-request-authority.js';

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
