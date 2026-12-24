import express from 'express';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { TaskBrowserError } from '../../src/browser/task-browser-error.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import type {
  AuthorizedProjectToolRequest,
  AuthorizeProjectRequest,
  AuthorizeProjectToolRequest,
} from '../../src/collab/project-request-authority.js';
import { createToolRequestAuth } from '../../src/http/tool-request-auth.js';
import { ToolTokenRegistry } from '../../src/tool-tokens.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, getProject, insertProject, insertConversation, openDatabase, upsertMessage, listMessages, updateProject } from '../../src/db.js';
import type { DeveloperToolsResponse } from '@open-design/contracts';
import sharp from 'sharp';
import { normalizeProjectCover } from '../../src/artifacts/project-cover.js';

async function variedPngBase64(phase: 0 | 1 | 2 = 0): Promise<string> {
  const raw = Buffer.alloc(8 * 8 * 3);
  for (let index = 0; index < 64; index++) {
    const dark = index < (phase + 1) * 8;
    const light = dark ? false : (index + phase) % 3 < 2;
    raw[index * 3] = light ? 255 : 0;
    raw[index * 3 + 1] = light ? 255 : 0;
    raw[index * 3 + 2] = light ? 255 : 0;
  }
  return (await sharp(raw, { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer()).toString('base64');
}

it.each(['existing cover', 'registered cover', 'task output', 'preview service', 'unusable preview', 'no primary source'])(
  'uses linked HTML only as a fallback for %s',
  async (source) => {
    const root = await mkdtemp(path.join(tmpdir(), 'linked-cover-priority-'));
    const db = openDatabase(root, { dataDir: path.join(root, '.database') });
    const now = Date.now();
    insertProject(db, { id: 'task', name: 'Task', createdAt: now, updatedAt: now });
    const metadata = { kind: 'prototype' as const, baseDir: root };
    const coverFile = path.join(root, '.cover.png');
    const previewUrl = 'http://127.0.0.1:9010/';
    const linkedUrl = 'http://127.0.0.1:7456/linked/index.html';
    const existingImage = await normalizeProjectCover(Buffer.from(await variedPngBase64(0), 'base64'));
    const serviceImage = await variedPngBase64(1);
    const linkedImage = await variedPngBase64(2);
    if (source === 'existing cover') await writeFile(coverFile, existingImage);
    if (source === 'registered cover') updateProject(db, 'task', { coverDigest: 'known-cover' });
    const previewRunning = source === 'preview service' || source === 'unusable preview';
    const previewStatus = vi.fn(() => previewRunning
      ? { state: 'running', url: previewUrl, instanceId: 'preview', generation: 1 }
      : { state: 'stopped' });
    const capturePreviewPage = vi.fn(async (url: string) =>
      url === linkedUrl ? linkedImage : source === 'preview service' ? serviceImage : null,
    );
    const tryTaskOutput = vi.fn().mockResolvedValue(source === 'task output');
    const close = vi.fn();
    const openLinkedPreview = vi.fn().mockResolvedValue({ url: linkedUrl, close });
    const syncPreviewCoverToHdw = vi.fn().mockResolvedValue(undefined);
    const routes = registerDeveloperToolsRoutes(express(), {
      db, paths: { PROJECTS_DIR: root }, projectStore: { getProject }, developerTools: { previewStatus },
      observePreviewPage: async () => ({ state: 'observed' }),
      capturePreviewPage, syncPreviewCoverToHdw,
    } as unknown as RegisterDeveloperToolsRoutesDeps);

    try {
      await routes.captureLinkedFileCoverFallback({
        projectId: 'task', conversationId: 'conversation', projectDir: root,
        metadata, tryTaskOutput, openLinkedPreview,
      });
      if (source === 'existing cover' || source === 'registered cover') {
        expect(tryTaskOutput).not.toHaveBeenCalled();
        expect(capturePreviewPage).not.toHaveBeenCalled();
        expect(openLinkedPreview).not.toHaveBeenCalled();
        if (source === 'existing cover') expect(await readFile(coverFile)).toEqual(existingImage);
      } else if (source === 'task output') {
        expect(capturePreviewPage).not.toHaveBeenCalled();
        expect(openLinkedPreview).not.toHaveBeenCalled();
      } else if (source === 'preview service') {
        expect(capturePreviewPage.mock.calls.map(([url]) => url)).toEqual([previewUrl]);
        expect(openLinkedPreview).not.toHaveBeenCalled();
        expect(await readFile(coverFile)).toEqual(await normalizeProjectCover(Buffer.from(serviceImage, 'base64')));
      } else {
        expect(capturePreviewPage.mock.calls.map(([url]) => url)).toEqual(
          source === 'unusable preview' ? [previewUrl, linkedUrl] : [linkedUrl],
        );
        expect(close).toHaveBeenCalledOnce();
        expect(syncPreviewCoverToHdw).not.toHaveBeenCalled();
        expect(await readFile(coverFile)).toEqual(await normalizeProjectCover(Buffer.from(linkedImage, 'base64')));
      }
    } finally {
      closeDatabase();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it('registers a user-started build on the originating Run and invalidates changed files', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'development-route-'));
  // Run result writes must not change the task's source inventory.
  const root = path.join(fixture, 'task');
  await mkdir(root);
  const db = openDatabase(root, { dataDir: path.join(fixture, '.database') }), now = Date.now();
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
  const origin = new URL(url).origin;
  const post = (body: unknown, browserOrigin?: string) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(browserOrigin ? { Origin: browserOrigin } : {}) },
    body: JSON.stringify(body),
  });
  const read = (response: Response) => response.json() as Promise<DeveloperToolsResponse>;
  const requestBuild = () => post({ action: 'prompt-build' }, origin).then(read);
  try {
    expect((await fetch(url).then(read)).status.capabilities).toEqual({ preview: false, build: false, service: false, checkoutPending: false });
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    expect((await post({ action: 'begin-build', file: 'preview-dist/review.html', sourceFile: 'source.html', runId: 'run' })).status).toBe(403);
    expect((await fetch(url).then(read)).status.build).toBeNull();
    const pending = await requestBuild();
    expect(pending.status.build?.status).toBe('building');
    expect(pending.prompt).toContain('本次输出位置固定为 preview-dist/index.html。');
    expect((await post({ action: 'set-build-output', buildId: 'different-build', file: 'preview-dist/review.html' })).status).toBe(400);
    const located = await post({ action: 'set-build-output', buildId: pending.status.build!.id, file: 'preview-dist/review.html' }).then(read);
    expect(located.status.build?.outputFile).toBe('preview-dist/review.html');
    const buildInput = { action: 'begin-build', file: 'preview-dist/review.html', sourceFile: 'source.html', runId: 'run' };
    expect((await post({ ...buildInput, buildId: 'different-build' })).status).toBe(400);
    const begin = await post({ ...buildInput, buildId: pending.status.build!.id });
    expect(begin.ok).toBe(true);
    const { status } = await read(begin);
    await mkdir(path.join(root, 'preview-dist'));
    await writeFile(path.join(root, 'preview-dist/review.html'), '<button onclick="this.textContent=1">0</button>');
    const recipe = { cwd: '.', buildCommand: 'pnpm export:html', verifyCommand: 'pnpm test:offline', configFiles: [] };
    const complete = await post({ action: 'build-complete', buildId: status.build!.id, file: 'preview-dist/review.html', sourceFile: 'source.html', runId: 'run', recipe });
    expect(complete.ok, await complete.text()).toBe(true);
    expect(listMessages(db, 'conversation')[0]!.developmentResults[0].build.outputFile).toBe('preview-dist/review.html');
    const reusedResponse = await post({ action: 'use-build', runId: 'reuse' });
    expect(reusedResponse.ok, await reusedResponse.clone().text()).toBe(true);
    const reused = await fetch(`${url}?runId=reuse`).then(read);
    expect(reused.status.build?.status).toBe('ready');
    expect((await fetch(url).then(read)).status.capabilities).toEqual({ preview: true, build: false, service: false, checkoutPending: false });
    const prompt = await requestBuild();
    expect(prompt.status.build?.status).toBe('building');
    expect(prompt.status.build?.id).not.toBe(status.build!.id);
    expect(prompt.prompt).toContain('重新编译');
    expect(prompt.prompt).toContain('preview-dist/review.html');
    expect(prompt.prompt).toContain(recipe.verifyCommand);
    expect(prompt.prompt).toContain('稀疏 Git');
    expect(prompt.prompt).not.toContain('use-build');
    expect((await post({ action: 'use-build', runId: 'foreign' })).status).toBe(400);
    await writeFile(path.join(root, 'source.html'), 'changed');
    expect((await fetch(`${url}?runId=run`).then(read)).status.build?.status).toBe('stale');
    expect((await post({ action: 'use-build', runId: 'reuse' })).status).toBe(400);
    const rebuild = await requestBuild();
    expect(rebuild.status.build?.id).toBe(prompt.status.build?.id);
    expect(rebuild.prompt).toContain(recipe.buildCommand);
    expect(rebuild.prompt).toContain(`begin-build --build-id ${rebuild.status.build!.id} --file 'preview-dist/review.html' --source-file 'source.html'`);
    expect(rebuild.prompt).not.toContain('依赖清单已变化');
    await post({ action: 'build-failed', buildId: rebuild.status.build!.id, error: 'export script missing' });
    await writeFile(path.join(root, 'package.json'), '{}');
    const repair = await requestBuild();
    expect(repair.prompt).toContain('export script missing');
    expect(repair.prompt).toContain('依赖清单已变化');
    expect(repair.prompt).toContain(recipe.verifyCommand);
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(fixture, { recursive: true, force: true });
  }
});

it('keeps prompt-build on preview-dist when the project already has dist or build directories', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-route-relocate-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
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
  const origin = new URL(url).origin;
  const requestBuild = () => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ action: 'prompt-build' }),
  }).then(response => response.json() as Promise<DeveloperToolsResponse>);
  try {
    await mkdir(path.join(root, 'apps/web/dist'), { recursive: true });
    await writeFile(path.join(root, 'apps/web/dist/index.html'), '<!doctype html><title>Ordinary</title>');
    const pending = await requestBuild();
    expect(pending.status.build?.status).toBe('building');
    expect(pending.status.build?.outputFile).toBe('preview-dist/index.html');
    expect(pending.prompt).toContain('本次输出位置固定为 preview-dist/index.html。');
    expect(pending.prompt).toContain(
      `begin-build --build-id ${JSON.stringify(pending.status.build!.id)} --file <实际输出HTML路径> --source-file <实际源码入口>`,
    );
    expect(pending.prompt).not.toContain('白名单');
    expect(pending.prompt).not.toContain('apps/web/dist/index.html');
    // Project-level build outputs never relocate the deliverable.
    const again = await requestBuild();
    expect(again.status.build?.id).toBe(pending.status.build!.id);
    expect(again.status.build?.outputFile).toBe('preview-dist/index.html');
    expect(await readFile(path.join(root, 'apps/web/dist/index.html'), 'utf8')).toContain('Ordinary');
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(root, { recursive: true, force: true });
  }
});

it('reports preview and build capabilities directly for a Vue project', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-vue-route-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  const app = express(); app.use(express.json()); const service = createDeveloperToolsService();
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: { framework: 'vue', vueArtifactCheck: { status: 'unresolved' } } }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  try {
    const { status } = await fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>);
    expect(status.capabilities).toEqual({ preview: true, build: true, service: false, checkoutPending: false });
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(root, { recursive: true, force: true });
  }
});

it('treats a dist output as an ordinary file, not a compiled artifact', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-output-route-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><html><body>compiled</body></html>');
  const app = express(); app.use(express.json()); const service = createDeveloperToolsService();
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: { framework: 'other' } }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  try {
    const { status } = await fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>);
    expect(status.artifactPresent).toBe(false);
    expect(status.build).toBeNull();
    expect(status.capabilities).toEqual({ preview: true, build: false, service: false, checkoutPending: false });
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase(); await rm(root, { recursive: true, force: true });
  }
});

it('captures a running preview cover only when the existing cover is unhealthy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-cover-route-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  const server = createServer((_req, res) => res.end('<html><body>preview</body></html>'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const previewUrl = `http://127.0.0.1:${address.port}/`;
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  await service.attach('conversation', root, previewUrl);
  const observePreviewPage = vi.fn(async () => ({
    state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok',
  }));
  const screenshot = await variedPngBase64();
  const capturePreviewPage = vi.fn(async () => screenshot);
  const projectMetadata = { kind: 'other' as const, baseDir: root };
  const syncPreviewCoverToHdw = vi.fn(async (_projectId: string, _cover: Buffer, _metadata: unknown) => {});
  const notifyPreviewCoverChanged = vi.fn();
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: projectMetadata }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage, capturePreviewPage,
    syncPreviewCoverToHdw, notifyPreviewCoverChanged,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const httpServer = createServer(app);
  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const httpAddress = httpServer.address(); if (!httpAddress || typeof httpAddress === 'string') throw new Error('No HTTP port');
  const url = `http://127.0.0.1:${httpAddress.port}/api/projects/task/conversations/conversation/developer-tools`;
  try {
    const post = (body: unknown) => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>)).status.preview).toMatchObject({
      state: 'running', ownership: 'external', url: previewUrl,
    });
    const coverFile = path.join(root, '.cover.png');
    await vi.waitFor(async () => {
      expect(await readFile(coverFile)).toBeDefined();
    }, { timeout: 1000, interval: 20 });
    expect(observePreviewPage).toHaveBeenCalledOnce();
    expect(capturePreviewPage).toHaveBeenCalledOnce();
    expect((await sharp(coverFile).metadata()).width).toBe(426);
    expect(syncPreviewCoverToHdw).toHaveBeenCalledExactlyOnceWith('task', expect.any(Buffer), projectMetadata);
    expect(notifyPreviewCoverChanged).toHaveBeenCalledExactlyOnceWith('task', expect.any(String));

    const healthyCover = await sharp(coverFile).toBuffer();
    expect((await post({ action: 'attach-preview', url: previewUrl })).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await readFile(coverFile)).toEqual(healthyCover);
    }, { timeout: 1000, interval: 20 });
    expect(observePreviewPage).toHaveBeenCalledTimes(2);
    expect(capturePreviewPage).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      expect(syncPreviewCoverToHdw).toHaveBeenCalledTimes(2);
    }, { timeout: 1000, interval: 20 });
    expect(syncPreviewCoverToHdw).toHaveBeenNthCalledWith(2, 'task', healthyCover, projectMetadata);
    await post({ action: 'stop' });
  } finally {
    await new Promise<void>(resolve => httpServer.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.shutdown();
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('reports a completed build so an already shared project republishes its artifacts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-build-notify-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  const onBuildCompleted = vi.fn();
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true, onBuildCompleted,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (body: unknown, browserOrigin?: string) => fetch(
    `${origin}/api/projects/task/conversations/conversation/developer-tools`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(browserOrigin ? { Origin: browserOrigin } : {}) },
      body: JSON.stringify(body),
    },
  );
  const read = (response: Response) => response.json() as Promise<DeveloperToolsResponse>;
  try {
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    await mkdir(path.join(root, 'preview-dist'));
    await writeFile(path.join(root, 'preview-dist/review.html'), '<button onclick="this.textContent=1">0</button>');
    const pending = await read(await post({ action: 'prompt-build' }, origin));
    const { status } = await read(await post({
      action: 'begin-build', buildId: pending.status.build!.id, file: 'preview-dist/review.html', sourceFile: 'source.html',
    }));
    expect(onBuildCompleted).not.toHaveBeenCalled();
    const complete = await post({ action: 'build-complete', buildId: status.build!.id, file: 'preview-dist/review.html', sourceFile: 'source.html' });
    expect(complete.ok, await complete.text()).toBe(true);
    expect(onBuildCompleted).toHaveBeenCalledOnce();
    expect(onBuildCompleted).toHaveBeenCalledWith('task', expect.objectContaining({
      status: 'ready',
      outputFile: 'preview-dist/review.html',
    }));
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not capture a cover when the task browser opens a preview', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-browser-cover-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  const previewServer = createServer((_req, res) => res.end('<html><body>preview</body></html>'));
  await new Promise<void>(resolve => previewServer.listen(0, '127.0.0.1', resolve));
  const previewAddress = previewServer.address(); if (!previewAddress || typeof previewAddress === 'string') throw new Error('No preview port');
  const previewUrl = `http://127.0.0.1:${previewAddress.port}/preview`;
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  await service.attach('conversation', root, previewUrl);
  const observePreviewPage = vi.fn(async () => ({
    state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok',
  }));
  const capturePreviewPage = vi.fn(async () => await variedPngBase64());
  const executeBrowser = vi.fn(async () => ({ state: 'open', value: 'Observed by the Agent' }));
  const registry = new ToolTokenRegistry();
  const authorizeProjectToolRequest = vi.fn<AuthorizeProjectToolRequest>(async (): Promise<AuthorizedProjectToolRequest> => ({
    workspace: { workspaceId: 'current-space', workspaceMemberId: 'current-member' },
  }));
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage, capturePreviewPage, taskBrowser: { execute: executeBrowser },
    authorizeProjectToolRequest, auth: createToolRequestAuth(registry), isApiTokenAuthorization: () => false,
    findRunConversation: (runId: string) => runId === 'run' ? { projectId: 'task', conversationId: 'conversation' } : null,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  const post = (token: string, body: unknown) => fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    const grant = registry.mint({ runId: 'run', projectId: 'task' });
    expect((await fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>)).status.preview).toMatchObject({
      state: 'running', url: previewUrl,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(observePreviewPage).toHaveBeenCalledOnce();
    expect(capturePreviewPage).toHaveBeenCalledOnce();

    const command = { operation: 'evaluate', expression: 'document.title' };
    const browser = await post(grant.token, { action: 'browser', command });
    expect(await browser.json()).toEqual({ state: 'open', value: 'Observed by the Agent' });
    expect(executeBrowser).toHaveBeenCalledExactlyOnceWith('run', root, command, previewUrl);
    expect(observePreviewPage).toHaveBeenCalledOnce();
    expect(capturePreviewPage).toHaveBeenCalledOnce();

    await post(grant.token, { action: 'stop' });
  } finally {
    await new Promise<void>(resolve => previewServer.close(() => resolve()));
    registry.clear();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.shutdown();
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('keeps historical preview cards usable and re-captures the cover on restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-cover-refresh-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  upsertMessage(db, 'conversation', { id: 'preview-answer', role: 'assistant', content: 'Preview is ready', runId: 'preview-run' });
  upsertMessage(db, 'conversation', { id: 'other-answer', role: 'assistant', content: 'No preview', runId: 'other-run' });
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  await writeFile(path.join(root, 'index.html'), '<html><body>preview</body></html>');
  const coverFile = path.join(root, '.cover.png');
  const screenshots = [
    await variedPngBase64(0), await variedPngBase64(1), await variedPngBase64(2),
  ];
  await writeFile(coverFile, await normalizeProjectCover(Buffer.from(screenshots[0]!, 'base64')));
  const coverChanges = new EventEmitter();
  const observePreviewPage = vi.fn(async () => ({
    state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok',
  }));
  let screenshotIndex = 1;
  const capturePreviewPage = vi.fn(async () => screenshots[screenshotIndex++]!);
  const projectMetadata = { kind: 'other' as const, baseDir: root };
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: projectMetadata }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage, capturePreviewPage,
    notifyPreviewCoverChanged: (_projectId: string, digest: string) => coverChanges.emit('cover', digest),
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  const post = (body: unknown) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const startedCover = once(coverChanges, 'cover');
    const start = await post({ action: 'start', runId: 'preview-run', config: { static: true, cwd: '.', path: '/' } });
    expect(start.status).toBe(200);
    const startStatus = await start.json() as DeveloperToolsResponse;
    expect(startStatus.status.preview).toMatchObject({ state: 'running', ownership: 'managed' });
    const [startedDigest] = await startedCover;
    expect(observePreviewPage).toHaveBeenCalledOnce();
    expect(capturePreviewPage).toHaveBeenCalledOnce();

    const restartedCover = once(coverChanges, 'cover');
    const restart = await post({ action: 'restart' });
    expect(restart.status).toBe(200);
    const restartStatus = await restart.json() as DeveloperToolsResponse;
    expect(restartStatus.status.preview).toMatchObject({ state: 'running', ownership: 'managed' });
    expect(restartStatus.status.preview.instanceId).not.toBe(startStatus.status.preview.instanceId);
    const readRun = async (runId: string) => {
      const res = await fetch(`${url}?runId=${runId}`);
      expect(res.ok).toBe(true);
      return (await res.json() as DeveloperToolsResponse).status.preview;
    };
    expect(await readRun('preview-run')).toMatchObject({
      state: 'running', url: restartStatus.status.preview.url, instanceId: restartStatus.status.preview.instanceId,
    });
    expect(await readRun('other-run')).toMatchObject({ state: 'stopped', url: null });
    expect(await restartedCover).not.toEqual([startedDigest]);
    expect(observePreviewPage).toHaveBeenCalledTimes(2);
    expect(capturePreviewPage).toHaveBeenCalledTimes(2);
    await post({ action: 'stop' });
    expect(await readRun('preview-run')).toMatchObject({ state: 'stopped', url: null });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.shutdown();
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('forces a fresh preview cover for explicit capture-cover requests', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-cover-explicit-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  await writeFile(path.join(root, 'index.html'), '<html><body>preview</body></html>');
  const coverFile = path.join(root, '.cover.png');
  const screenshots = [
    await variedPngBase64(0), await variedPngBase64(1), await variedPngBase64(2),
  ];
  await writeFile(coverFile, await normalizeProjectCover(Buffer.from(screenshots[0]!, 'base64')));
  const existingCover = await readFile(coverFile);
  const coverChanges = new EventEmitter();
  const observePreviewPage = vi.fn(async () => ({
    state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok',
  }));
  let screenshotIndex = 1;
  const capturePreviewPage = vi.fn(async () => screenshots[screenshotIndex++]!);
  const projectMetadata = { kind: 'other' as const, baseDir: root };
  const notifyPreviewCoverChanged = vi.fn((_projectId: string, digest: string) => coverChanges.emit('cover', digest));
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: projectMetadata }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage, capturePreviewPage, notifyPreviewCoverChanged,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  const post = (body: unknown) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const startedCoverChanged = once(coverChanges, 'cover');
    const start = await post({ action: 'start', config: { static: true, cwd: '.', path: '/' } });
    expect(start.status).toBe(200);
    await startedCoverChanged;
    const startedCover = await readFile(coverFile);
    expect(startedCover.equals(existingCover)).toBe(false);
    expect(observePreviewPage).toHaveBeenCalledOnce();
    expect(capturePreviewPage).toHaveBeenCalledOnce();

    const capture = await post({ action: 'capture-cover' });
    expect(capture.status).toBe(200);
    const captureStatus = await capture.json() as DeveloperToolsResponse;
    expect(captureStatus.status.preview).toMatchObject({ state: 'running', ownership: 'managed' });
    expect((await readFile(coverFile)).equals(startedCover)).toBe(false);
    expect(observePreviewPage).toHaveBeenCalledTimes(2);
    expect(capturePreviewPage).toHaveBeenCalledTimes(2);
    expect(notifyPreviewCoverChanged).toHaveBeenCalledTimes(2);
    await post({ action: 'stop' });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.shutdown();
    closeDatabase();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('starts the last successful managed launch after service recreation and task-directory migration', async () => {
  const oldRoot = await mkdtemp(path.join(tmpdir(), 'repeat-preview-old-'));
  const newRoot = await mkdtemp(path.join(tmpdir(), 'repeat-preview-new-'));
  const db = openDatabase(oldRoot, { dataDir: path.join(oldRoot, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  let service = createDeveloperToolsService(db);
  try {
    const config = { command: 'node', args: ['server.ts', '{port}'] };
    await writeFile(path.join(oldRoot, 'server.ts'), "import {createServer} from 'node:http';createServer((_req,res)=>res.end('ready')).listen(Number(process.argv[2]),'127.0.0.1');");
    await writeFile(path.join(newRoot, 'server.ts'), "import {createServer} from 'node:http';createServer((_req,res)=>res.end('ready')).listen(Number(process.argv[2]),'127.0.0.1');");
    expect((await service.start('conversation', oldRoot, config)).preview.state).toBe('running');
    await service.stop('conversation', oldRoot);
    expect((await service.start('conversation', oldRoot, { ...config, args: ['missing.ts', '{port}'] })).preview.state).toBe('failed');
    const failure = await service.preparePreview('conversation', oldRoot);
    expect(failure.status.preview.output).toContain('missing.ts');
    await service.shutdown();
    service = createDeveloperToolsService(db);
    expect((await service.status('conversation', newRoot)).preview.canRestart).toBe(true);
    const restored = await service.preparePreview('conversation', newRoot);
    expect(await fetch(restored.status.preview.url!).then(r => r.text())).toBe('ready');
    expect((await service.preparePreview('conversation', newRoot)).status.preview.pid).toBe(restored.status.preview.pid);
    expect((await service.status('other', newRoot)).preview.canRestart).toBe(false);
  } finally {
    await service.shutdown(); closeDatabase();
    await rm(oldRoot, { recursive: true, force: true });
    await rm(newRoot, { recursive: true, force: true });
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

it('authorizes a run-scoped tool token against the current workspace binding instead of stale headers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'development-tool-token-'));
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  upsertMessage(db, 'conversation', { id: 'a', role: 'assistant', content: 'Answer', runId: 'run' });
  const registry = new ToolTokenRegistry();
  const authorizeProjectRequest = vi.fn<AuthorizeProjectRequest>(async (_req, res) => { res.sendStatus(403); return false; });
  const authorizeProjectToolRequest = vi.fn<AuthorizeProjectToolRequest>(async (): Promise<AuthorizedProjectToolRequest> => ({
    workspace: { workspaceId: 'current-space', workspaceMemberId: 'current-member' },
  }));
  const app = express(); app.use(express.json());
  const service = createDeveloperToolsService();
  const executeBrowser = vi.fn(async () => ({ state: 'open', value: 'Observed by the Agent' }));
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string, init?: object) => res.status(code).json({ error: { code: kind, message, ...init } }) },
    developerTools: service, taskBrowser: { execute: executeBrowser }, authorizeProjectRequest, authorizeProjectToolRequest,
    auth: createToolRequestAuth(registry), isApiTokenAuthorization: () => false,
    findRunConversation: (runId: string) => runId === 'run' ? { projectId: 'task', conversationId: 'conversation' }
      : runId === 'other-conversation' ? { projectId: 'task', conversationId: 'elsewhere' } : null,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test port');
  const post = (token: string | null, body: unknown, origin?: string) => fetch(
    `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(origin ? { Origin: origin } : {}),
        'x-od-workspace-id': 'stale-space', 'x-od-workspace-member-id': 'stale-member', 'x-od-workspace-type': 'team',
      },
      body: JSON.stringify(body),
    },
  );
  try {
    const grant = registry.mint({ runId: 'run', projectId: 'task' });
    const response = await post(grant.token, { action: 'prompt-preview', runId: 'run' });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const { prompt } = JSON.parse(text) as { prompt: string };
    expect(prompt).toContain('--workspace "current-space"');
    expect(prompt).toContain('--workspace-member "current-member"');
    expect(prompt).not.toContain('stale-space');
    expect(prompt).not.toContain('--workspace-type');
    expect(authorizeProjectToolRequest).toHaveBeenCalledWith(expect.anything(), 'task', { mode: 'write', capability: 'writeFiles' });
    expect(authorizeProjectRequest).not.toHaveBeenCalled();

    const foreignProject = registry.mint({ runId: 'foreign-run', projectId: 'other' });
    expect((await post(foreignProject.token, { action: 'prompt-preview', runId: 'foreign-run' })).status).toBe(403);
    const foreignConversation = registry.mint({ runId: 'other-conversation', projectId: 'task' });
    expect((await post(foreignConversation.token, { action: 'prompt-preview', runId: 'other-conversation' })).status).toBe(403);
    expect(authorizeProjectToolRequest).toHaveBeenCalledOnce();

    expect((await post(grant.token, { action: 'begin-build', file: 'review.html', sourceFile: 'index.html' },
      `http://127.0.0.1:${address.port}`)).status).toBe(403);
    const attempted = await post(grant.token, { action: 'prompt-build', runId: 'run' },
      `http://127.0.0.1:${address.port}`);
    expect(attempted.status).toBe(200);
    const attempt = await attempted.json() as DeveloperToolsResponse & { prompt?: string };
    expect(attempt.status.build?.status).toBe('building');
    expect(attempt.prompt).toContain(`--build-id "${attempt.status.build!.id}"`);
    expect(attempt.prompt).toContain('--workspace "current-space"');

    expect((await post(null, { action: 'prompt-preview' })).status).toBe(403);
    expect(authorizeProjectRequest).toHaveBeenCalledOnce();
    expect(authorizeProjectRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'task', { mode: 'write', capability: 'writeFiles' });

    const command = { operation: 'evaluate', expression: 'document.title' };
    expect((await post(foreignConversation.token, { action: 'browser', command })).status).toBe(403);
    expect((await post(grant.token, { action: 'browser', runId: 'foreign', command })).status).toBe(403);
    expect((await post(grant.token, { action: 'browser', command: { operation: 'navigate', path: 'https://outside.example' } })).status).toBe(400);
    const browser = await post(grant.token, { action: 'browser', command });
    expect(await browser.json()).toEqual({ state: 'open', value: 'Observed by the Agent' });
    expect(executeBrowser).toHaveBeenCalledExactlyOnceWith('run', root, command, undefined);
    executeBrowser.mockRejectedValueOnce(new TaskBrowserError('PAGE_TIMEOUT', 'Timed out waiting for enabled element'));
    const wait = await post(grant.token, { action: 'browser', command: { operation: 'waitFor', selector: '#next' } });
    expect(wait.status).toBe(400);
    expect(await wait.json()).toEqual({ error: { code: 'DEVELOPER_TOOLS_FAILED', message: 'Timed out waiting for enabled element', details: { browserCode: 'PAGE_TIMEOUT' } } });
  } finally {
    registry.clear();
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});
