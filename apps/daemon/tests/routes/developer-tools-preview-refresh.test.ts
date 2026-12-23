import express from 'express';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DEVELOPMENT_PREVIEW_REFRESH_EVENT } from '@open-design/contracts';
import { closeDatabase, insertConversation, insertProject, openDatabase } from '../../src/db.js';
import type { AuthorizedProjectToolRequest, AuthorizeProjectToolRequest } from '../../src/collab/project-request-authority.js';
import { developerToolsGitContext, ensureProjectGitRuntimeCheckout } from '../../src/git-workspace.js';
import { createToolRequestAuth } from '../../src/http/tool-request-auth.js';
import { registerDeveloperToolsRoutes, type RegisterDeveloperToolsRoutesDeps } from '../../src/routes/developer-tools.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { ToolTokenRegistry } from '../../src/tool-tokens.js';

// Only the Git context resolution is faked: the file watcher, the preview
// status and the route gate stay real, so the fallback cannot pass by accident.
vi.mock('../../src/git-workspace.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/git-workspace.js')>(),
  developerToolsGitContext: vi.fn(() => null),
  ensureProjectGitRuntimeCheckout: vi.fn(async () => null),
}));

interface RefreshHarness {
  root: string;
  runtime: string;
  previewUrl: string;
  notifyPreviewRefresh: ReturnType<typeof vi.fn>;
  ensure: ReturnType<typeof vi.fn>;
  get: () => Promise<Response>;
  post: (body: unknown) => Promise<Response>;
  stop: () => Promise<void>;
}

const settle = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function startHarness(options: { linked: boolean }): Promise<RefreshHarness> {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-refresh-'));
  const runtime = path.join(root, 'runtime');
  await mkdir(runtime, { recursive: true });
  const db = openDatabase(root, { dataDir: path.join(root, '.database') }), now = Date.now();
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  vi.mocked(developerToolsGitContext).mockReturnValue(options.linked
    ? { directory: path.join(root, 'reference'), runtimeRoot: runtime, preparing: false } : null);
  vi.mocked(ensureProjectGitRuntimeCheckout).mockResolvedValue(options.linked ? runtime : null);

  const service = createDeveloperToolsService();
  const preview = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html><body>preview</body></html>');
  });
  await new Promise<void>(resolve => preview.listen(0, '127.0.0.1', resolve));
  const previewAddress = preview.address();
  if (!previewAddress || typeof previewAddress === 'string') throw new Error('No preview port');
  const previewUrl = `http://127.0.0.1:${previewAddress.port}/preview`;
  await service.attach('conversation', root, previewUrl);

  const registry = new ToolTokenRegistry();
  const notifyPreviewRefresh = vi.fn();
  const ensure = vi.fn(async () => {});
  const authorizeProjectToolRequest = vi.fn<AuthorizeProjectToolRequest>(async (): Promise<AuthorizedProjectToolRequest> => ({
    workspace: { workspaceId: 'current-space', workspaceMemberId: 'current-member' },
  }));
  const app = express(); app.use(express.json());
  const routes = registerDeveloperToolsRoutes(app, {
    db, projectStore: { getProject: () => ({ id: 'task', metadata: {} }) },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root }, paths: { PROJECTS_DIR: root, RUNTIME_DATA_DIR: root },
    http: { resolvedPortRef: { current: 1234 }, sendApiError: (res: express.Response, code: number, kind: string, message: string) => res.status(code).json({ error: { code: kind, message } }) },
    developerTools: service, authorizeProjectRequest: async () => true,
    observePreviewPage: async () => ({ state: 'observed' as const, checkedAt: 1, visibleTextChars: 12, nextCheck: 'ok' }),
    capturePreviewPage: async () => null,
    captureOfflinePage: async () => ({ html: Buffer.from(''), inlined: 0, skipped: [] }),
    taskBrowser: { execute: async () => ({ state: 'unavailable' as const, message: 'No browser' }) },
    authorizeProjectToolRequest, auth: createToolRequestAuth(registry), isApiTokenAuthorization: () => false,
    findRunConversation: (runId: string) => runId === 'run' ? { projectId: 'task', conversationId: 'conversation' } : null,
    gitRuntimeSync: { ensure, release: vi.fn(), shutdown: vi.fn() },
    notifyPreviewRefresh,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  return {
    root, runtime, previewUrl, notifyPreviewRefresh, ensure,
    get: () => fetch(url),
    post: (body) => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
    stop: async () => {
      await routes.closePreviewWatchers(['conversation']);
      registry.clear();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      preview.closeAllConnections();
      await new Promise<void>(resolve => preview.close(() => resolve()));
      await service.shutdown();
      closeDatabase();
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

it('signals a refresh when files behind a running linked-branch preview change', async () => {
  const harness = await startHarness({ linked: true });
  try {
    expect((await harness.get()).status).toBe(200);
    // The session editor's task directory is mirrored into the runtime checkout.
    expect(harness.ensure).toHaveBeenCalledWith(harness.root, harness.runtime);
    await settle(500); // let the watcher finish its initial scan
    await writeFile(path.join(harness.runtime, 'index.html'), '<html>changed</html>');
    await vi.waitFor(() => expect(harness.notifyPreviewRefresh).toHaveBeenCalled(), { timeout: 8000, interval: 50 });
    expect(harness.notifyPreviewRefresh).toHaveBeenCalledWith('task', {
      type: DEVELOPMENT_PREVIEW_REFRESH_EVENT,
      projectId: 'task',
      conversationId: 'conversation',
      url: harness.previewUrl,
      at: expect.any(Number),
    });
  } finally { await harness.stop(); }
});

it('never signals a refresh for a task without a linked Git branch', async () => {
  const harness = await startHarness({ linked: false });
  try {
    expect((await harness.get()).status).toBe(200);
    expect(harness.ensure).not.toHaveBeenCalled();
    await settle(500);
    await writeFile(path.join(harness.root, 'index.html'), '<html>changed</html>');
    await settle(2500);
    expect(harness.notifyPreviewRefresh).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('never signals a refresh once the preview service is stopped', async () => {
  const harness = await startHarness({ linked: true });
  try {
    expect((await harness.get()).status).toBe(200);
    await settle(500);
    expect((await harness.post({ action: 'stop' })).status).toBe(200);
    await writeFile(path.join(harness.runtime, 'index.html'), '<html>changed</html>');
    await settle(2500);
    expect(harness.notifyPreviewRefresh).not.toHaveBeenCalled();
  } finally { await harness.stop(); }
});

it('registers generated preview files without swallowing new source files', async () => {
  const harness = await startHarness({ linked: true });
  try {
    await mkdir(path.join(harness.runtime, 'source', 'src'), { recursive: true });
    expect((await harness.get()).status).toBe(200);
    await settle(500); // let the watcher finish its initial scan
    await writeFile(path.join(harness.runtime, 'preview.config.json'), '{"static":true}');
    await writeFile(path.join(harness.runtime, 'source', 'src', 'components.d.ts'),
      '// Generated by unplugin-vue-components\nexport {};\n');
    await writeFile(path.join(harness.runtime, 'source', 'src', 'main.ts'), 'export const value = 1;\n');
    await vi.waitFor(() => expect(harness.notifyPreviewRefresh).toHaveBeenCalled(), { timeout: 8000, interval: 50 });
    expect(JSON.parse(await readFile(path.join(harness.root, '.temp.task.files.json'), 'utf8'))).toEqual({
      files: ['preview.config.json', 'source/src/components.d.ts'],
    });
  } finally { await harness.stop(); }
});

it('ignores compiled outputs and still signals the next source change', async () => {
  const harness = await startHarness({ linked: true });
  try {
    // Created before the first status read: a new ordinary directory is a real
    // source change, so it must not land inside the observed window.
    await mkdir(path.join(harness.runtime, 'nested'), { recursive: true });
    expect((await harness.get()).status).toBe(200);
    await settle(500); // let the watcher finish its initial scan
    for (const output of ['preview-dist/index.html', 'dist/app.js', 'build/out.js', 'output/index.html', 'nested/dist/app.js']) {
      const file = path.join(harness.runtime, ...output.split('/'));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '<html>compiled</html>');
    }
    // The real watcher plus the 750ms debounce: a signal here would need more
    // than this budget, and a compiled output must never produce one.
    await settle(2500);
    expect(harness.notifyPreviewRefresh).not.toHaveBeenCalled();
    // The watcher is still alive, so the next source edit does signal.
    await writeFile(path.join(harness.runtime, 'index.html'), '<html>changed</html>');
    await vi.waitFor(() => expect(harness.notifyPreviewRefresh).toHaveBeenCalled(), { timeout: 8000, interval: 50 });
  } finally { await harness.stop(); }
});

it('never signals a refresh while a compile is in flight', async () => {
  const harness = await startHarness({ linked: true });
  try {
    // Prepared before the first status read, so the watcher never sees it.
    await writeFile(path.join(harness.runtime, 'index.html'), '<html>source</html>');
    expect((await harness.get()).status).toBe(200);
    await settle(500);
    // The real compile lifecycle: prompt-build opens the receipt, begin-build
    // captures the inputs, and the receipt stays `building` in between.
    const prompted = await harness.post({ action: 'prompt-build' });
    expect(prompted.status).toBe(200);
    const buildId = ((await prompted.json()) as { status: { build?: { id: string } } }).status.build?.id;
    expect(buildId).toBeTruthy();
    expect((await harness.post({
      action: 'begin-build', buildId, file: 'preview-dist/index.html', sourceFile: 'index.html',
    })).status).toBe(200);
    await writeFile(path.join(harness.runtime, 'styles.css'), 'body{}');
    await settle(2500); // debounce window of a real compile receipt
    expect(harness.notifyPreviewRefresh).not.toHaveBeenCalled();
    expect((await harness.post({ action: 'build-failed', buildId, error: 'stopped' })).status).toBe(200);
    await writeFile(path.join(harness.runtime, 'styles.css'), 'body{color:red}');
    await vi.waitFor(() => expect(harness.notifyPreviewRefresh).toHaveBeenCalled(), { timeout: 8000, interval: 50 });
  } finally { await harness.stop(); }
});
