import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProjectPreviewUrlResponse } from '@open-design/contracts';
import express from 'express';
import { expect, it, vi } from 'vitest';
import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

it('shares the authorized published HTML and dependencies while rejecting local edits and a changed actor', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'od-published-preview-'));
  const dir = path.join(root, 'task');
  await mkdir(dir);
  const html = '<script type="module" src="./vue.js"></script>';
  const dependency = 'export const vue = "published";';
  await writeFile(path.join(dir, 'index.html'), html);
  await writeFile(path.join(dir, 'vue.js'), dependency);
  const task = { id: 'task', metadata: {} };
  const entry = (name: string, content: string) => ({ path: name, size: Buffer.byteLength(content), digest: createHash('sha256').update(content).digest('hex') });
  const context = { workspaceId: 'workspace', workspaceMemberId: 'member', workspaceType: 'team', role: 'member' };
  const scopes = new Map<string, { workspaceId: string; workspaceMemberId: string }>();
  let actor = 'account-1';
  const readFile = vi.fn(projectFiles.readProjectFile);
  const app = express();
  registerProjectFileRoutes(app, {
    db: {},
    http: { sendApiError: (res: express.Response, status: number, code: string) => res.status(status).json({ code }) },
    paths: { PROJECTS_DIR: root, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
    uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
    projectStore: { getProject: () => task, getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => context },
    authorizeProjectRequest: async () => true,
    verifyWorkspaceRequestAuthority: async () => ({ ok: true, context }),
    dependencyActorIdentity: () => actor,
    hdwCloudClient: {
      getTeamProject: async () => ({ resourceId: 'published-task' }),
      pullResource: async () => ({ version: 3, versionId: 'revision-3', manifest: { entries: [entry('index.html', html), entry('vue.js', dependency)] } }),
    },
    projectFiles: { ...projectFiles, readProjectFile: readFile }, documents: {}, artifacts: {},
    projectPreviewScopes: {
      mint: (_task: string, workspace: typeof context) => { const id = randomUUID(); scopes.set(id, workspace); return id; },
      revoke: (scope: string) => scopes.delete(scope),
      resolve: (_task: string, scope: string) => scopes.get(scope),
      validate: (_task: string, scope: string) => scopes.has(scope),
      expiresAt: (_task: string, scope: string) => scopes.has(scope) ? Date.now() + 60_000 : undefined,
    },
  } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const base = `http://127.0.0.1:${address.port}`;
    const prepare = `${base}/api/projects/task/preview-url?file=index.html&publishedVersion=3`;
    const first = await fetch(prepare);
    expect(first.status).toBe(200);
    const preview = await first.json() as ProjectPreviewUrlResponse;
    expect(preview.iframeSandbox).toBe('allow-scripts');
    expect(preview.publishedEntryRevision).toEqual({ mtime: expect.any(Number), size: Buffer.byteLength(html) });
    const second = await fetch(prepare).then(response => response.json()) as ProjectPreviewUrlResponse;
    expect(second.url).toBe(preview.url);
    expect(await (await fetch(base + preview.url)).text()).toContain(html);
    expect(await (await fetch(base + preview.url.replace('index.html', 'vue.js'))).text()).toBe(dependency);
    expect(readFile).toHaveBeenCalledTimes(2);

    await writeFile(path.join(dir, 'draft.js'), 'private draft');
    expect((await fetch(prepare)).status).toBe(409);
    expect((await fetch(base + preview.url.replace('index.html', 'draft.js'))).status).toBe(404);
    actor = 'account-2';
    expect((await fetch(base + preview.url)).status).toBe(403);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
