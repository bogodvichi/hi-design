import express from 'express';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { DeveloperToolsResponse, TaskBrowserResponse } from '@open-design/contracts';
import { closeDatabase, insertConversation, insertProject, openDatabase } from '../../src/db.js';
import type { AuthorizedProjectToolRequest, AuthorizeProjectToolRequest } from '../../src/collab/project-request-authority.js';
import { developerToolsGitContext, ensureProjectGitRuntimeCheckout } from '../../src/git-workspace.js';
import { createToolRequestAuth } from '../../src/http/tool-request-auth.js';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { ToolTokenRegistry } from '../../src/tool-tokens.js';

// The gate under test depends on what the linked branch really contains, so
// only the Git context resolution is faked; capability detection stays real.
vi.mock('../../src/git-workspace.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/git-workspace.js')>(),
  developerToolsGitContext: vi.fn(() => null),
  ensureProjectGitRuntimeCheckout: vi.fn(async () => null),
}));

const offlineHtml = '<!doctype html><html><head><title>Orders</title></head><body><h1>offline orders</h1></body></html>';

interface OfflineCaptureHarness {
  root: string;
  runtime: string;
  token: string;
  otherToken: string;
  browser: ReturnType<typeof vi.fn>;
  captureOfflinePage: ReturnType<typeof vi.fn>;
  post: (body: unknown, token?: string) => Promise<Response>;
  stop: () => Promise<void>;
}

async function startHarness(options: { linked: boolean; service: boolean; preview?: boolean }): Promise<OfflineCaptureHarness> {
  const root = await mkdtemp(path.join(tmpdir(), 'offline-capture-'));
  const runtime = path.join(root, 'runtime');
  await mkdir(runtime, { recursive: true });
  if (options.service) {
    await writeFile(path.join(runtime, 'package.json'), JSON.stringify({
      dependencies: { express: '*' }, scripts: { start: 'node server.js' },
    }));
    await writeFile(path.join(runtime, 'server.js'), 'require("express");');
  }
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  vi.mocked(developerToolsGitContext).mockReturnValue(options.linked
    ? { directory: path.join(root, 'reference'), runtimeRoot: runtime, preparing: false } : null);
  vi.mocked(ensureProjectGitRuntimeCheckout).mockResolvedValue(options.linked ? runtime : null);

  const service = createDeveloperToolsService();
  let previewServer: Server | undefined;
  if (options.preview) {
    const preview = previewServer = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><body>preview</body></html>');
    });
    await new Promise<void>(resolve => preview.listen(0, '127.0.0.1', resolve));
    const previewAddress = preview.address();
    if (!previewAddress || typeof previewAddress === 'string') throw new Error('No preview port');
    await service.attach('conversation', root, `http://127.0.0.1:${previewAddress.port}/preview`);
  }

  const registry = new ToolTokenRegistry();
  const grant = registry.mint({ runId: 'run', projectId: 'task' });
  const browser = vi.fn(async (): Promise<TaskBrowserResponse> => ({ state: 'open' }));
  const captureOfflinePage = vi.fn(async (_url: string) => ({
    html: Buffer.from(offlineHtml, 'utf8'), inlined: 3, skipped: ['https://cdn.example.com/font.woff2'],
  }));
  const authorizeProjectToolRequest = vi.fn<AuthorizeProjectToolRequest>(async (): Promise<AuthorizedProjectToolRequest> => ({
    workspace: { workspaceId: 'current-space', workspaceMemberId: 'current-member' },
  }));
  const app = express(); app.use(express.json());
  registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root, RUNTIME_DATA_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage: async () => ({ state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok' }),
    capturePreviewPage: async () => null, captureOfflinePage,
    taskBrowser: { execute: browser },
    authorizeProjectToolRequest, auth: createToolRequestAuth(registry), isApiTokenAuthorization: () => false,
    findRunConversation: (runId: string) => ['run', 'other'].includes(runId) ? { projectId: 'task', conversationId: 'conversation' } : null,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  return {
    root, runtime, token: grant.token, captureOfflinePage, browser,
    otherToken: registry.mint({ runId: 'other', projectId: 'task' }).token,
    post: (body, token) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
    stop: async () => {
      registry.clear();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (previewServer) await new Promise<void>(resolve => previewServer!.close(() => resolve()));
      await service.shutdown();
      closeDatabase();
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

it('requires an active Run token before converting a preview page', async () => {
  const harness = await startHarness({ linked: true, service: true, preview: true });
  try {
    const response = await harness.post({ action: 'capture-offline-page', file: 'preview-dist/orders.html' });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { message: 'Offline capture requires an active Run token' } });
    expect(harness.captureOfflinePage).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('never converts a preview page for a task without a linked Git branch', async () => {
  const harness = await startHarness({ linked: false, service: true, preview: true });
  try {
    const response = await harness.post({ action: 'capture-offline-page', file: 'preview-dist/orders.html' }, harness.token);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: {
      message: 'Offline capture requires a linked Git branch that can start its own local service',
    } });
    expect(harness.captureOfflinePage).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('never converts a preview page for a branch that cannot start its own local service', async () => {
  const harness = await startHarness({ linked: true, service: false, preview: true });
  try {
    const response = await harness.post({ action: 'capture-offline-page', file: 'preview-dist/orders.html' }, harness.token);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: {
      message: 'Offline capture requires a linked Git branch that can start its own local service',
    } });
    expect(harness.captureOfflinePage).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('refuses to capture when the preview service cannot be started', async () => {
  const harness = await startHarness({ linked: true, service: true });
  try {
    const response = await harness.post({ action: 'capture-offline-page', file: 'preview-dist/orders.html' }, harness.token);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: expect.stringContaining('run prompt-preview, then retry capture-offline-page') } });
    expect(harness.captureOfflinePage).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('writes the converted page into the branch runtime preview-dist directory', async () => {
  const harness = await startHarness({ linked: true, service: true, preview: true });
  try {
    const response = await harness.post({ action: 'capture-offline-page', file: 'preview-dist/orders.html', path: '/orders' }, harness.token);
    expect(response.status).toBe(200);
    const body = await response.json() as DeveloperToolsResponse;
    expect(body.capture?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/orders$/);
    expect(harness.captureOfflinePage).toHaveBeenCalledExactlyOnceWith(body.capture?.url);
    expect(body.capture).toEqual({
      file: 'preview-dist/orders.html', url: body.capture?.url, bytes: Buffer.byteLength(offlineHtml),
      inlined: 3, skipped: ['https://cdn.example.com/font.woff2'],
    });
    expect(await readFile(path.join(harness.runtime, 'preview-dist', 'orders.html'), 'utf8')).toBe(offlineHtml);
    // Only build-complete mirrors the runner output into the task directory.
    expect(existsSync(path.join(harness.root, 'preview-dist'))).toBe(false);
  } finally { await harness.stop(); }
});

it('rejects output outside preview-dist, non-HTML files, and routes that leave the preview origin', async () => {
  const harness = await startHarness({ linked: true, service: true, preview: true });
  try {
    for (const body of [
      { action: 'capture-offline-page', file: 'dist/orders.html' },
      { action: 'capture-offline-page', file: 'preview-dist/orders.txt' },
      { action: 'capture-offline-page', file: 'preview-dist/orders.html', path: 'orders' },
      { action: 'capture-offline-page', file: 'preview-dist/orders.html', path: '//evil.example.com/orders' },
    ]) {
      const response = await harness.post(body, harness.token);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(harness.captureOfflinePage).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('requires opening the current Run output before completing a build', async () => {
  const { root, runtime, token, otherToken, browser, post, stop } = await startHarness({ linked: true, service: true });
  try {
    const file = 'preview-dist/orders.html';
    await mkdir(path.join(root, 'preview-dist'));
    await writeFile(path.join(root, file), offlineHtml);
    const pending = await (await post({ action: 'prompt-build' })).json() as DeveloperToolsResponse;
    const buildId = pending.status.build!.id;
    expect(pending.prompt).toContain('"kind":"runner-file"');
    const input = { buildId, file, sourceFile: 'server.js' };
    expect((await post({ action: 'begin-build', ...input }, token)).status).toBe(200);
    await mkdir(path.join(runtime, 'preview-dist'), { recursive: true });
    const updated = offlineHtml.replace('offline orders', 'new orders');
    await writeFile(path.join(runtime, file), updated);
    const open = (auth: string, entry = file) => post({ action: 'browser',
      command: { operation: 'open', target: { kind: 'runner-file', buildId, file: entry } } }, auth);
    const complete = () => post({ action: 'build-complete', ...input }, token);
    expect((await post({ action: 'begin-build', ...input }, otherToken)).status).toBe(400);
    expect((await open(otherToken)).status).toBe(400);
    expect(browser).not.toHaveBeenCalled();
    expect((await complete()).status).toBe(400);
    expect((await open(token, 'preview-dist/other.html')).status).toBe(400);
    expect((await open(token, 'preview-dist/../index.html')).status).toBe(400);
    browser.mockResolvedValueOnce({ state: 'open', logs: [{ level: 'network', text: 'net::ERR_FILE_NOT_FOUND' }] });
    const failed = await open(token);
    expect(failed.status).toBe(400);
    expect(await failed.text()).toContain('Offline verification failed');
    expect((await complete()).status).toBe(400);
    expect(await readFile(path.join(root, file), 'utf8')).toBe(offlineHtml);
    expect((await open(token)).status).toBe(200);
    expect(browser).toHaveBeenCalledWith('run', runtime, expect.anything(), undefined);
    await writeFile(path.join(runtime, 'preview-dist/app.js'), 'changed');
    expect((await complete()).status).toBe(400);
    expect(await readFile(path.join(root, file), 'utf8')).toBe(offlineHtml);
    expect((await open(token)).status).toBe(200);
    const response = await complete();
    expect(response.status, await response.text()).toBe(200);
    expect(await readFile(path.join(root, file), 'utf8')).toBe(updated);
    expect((await post({ action: 'begin-build', ...input }, token)).status).toBe(400);
  } finally { await stop(); }
});
