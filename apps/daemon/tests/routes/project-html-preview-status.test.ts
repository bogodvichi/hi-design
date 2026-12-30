import express from 'express';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

const SINGLE_PAGE = '<!doctype html><html><body><h1>Single page</h1></body></html>';
const MULTI_PAGE_SHELL = `<!doctype html><html><body>
  <header><nav>
    <a href="#home" data-page="home">Home</a>
    <a href="#settings" data-page="settings">Settings</a>
  </nav></header>
  <main>
    <section id="page-home" class="page">Home</section>
    <section id="page-settings" class="page hidden">Settings</section>
  </main>
  <script>
    function showPage(id) {
      document.querySelectorAll('.page').forEach(p => p.classList.add('hidden'));
      document.getElementById('page-' + id).classList.remove('hidden');
    }
  </script></body></html>`;
const MOUNT_SHELL = `<!doctype html><html><head>
  <script defer src="./assets/app.js"></script></head>
  <body><div id="app"></div></body></html>`;
const MULTI_PAGE_BUNDLE = `
  const pages = {
    home: '<section id="page-home" class="page active"><h1>Home</h1></section>',
    stations: '<section id="page-stations" class="page"><h1>Stations</h1></section>',
    settings: '<section id="page-settings" class="page"><h1>Settings</h1></section>'
  };
  function showPage(id) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById('page-' + id).classList.add('active');
  }
  document.getElementById('app').innerHTML =
    '<nav class="topnav">' + Object.keys(pages).map(id =>
      '<a data-page="' + id + '">' + id + '</a>').join('') + '</nav>' + Object.values(pages).join('');
`;
const SINGLE_VIEW_BUNDLE = `
  document.getElementById('app').innerHTML = '<h1>Stations</h1><ul id="station-list"></ul>';
  fetch('./stations.json').then(r => r.json()).then(rows => {
    const list = document.getElementById('station-list');
    rows.forEach(row => { const li = document.createElement('li'); li.textContent = row.name; list.appendChild(li); });
  });
`;

describe('project html-preview-status multi-view detection', () => {
  let root: string | undefined;
  let projectsDir: string;
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      const current = server;
      server = null;
      await new Promise<void>((resolve) => current.close(() => resolve()));
    }
    // The route flushes its status cache in the background; let Windows
    // release that file handle before the directory is removed.
    if (root) {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
    root = undefined;
  });

  async function startApp(
    detect?: (
      source: { html: string; scripts: readonly string[] },
      options?: { signal?: AbortSignal },
    ) => Promise<boolean>,
  ): Promise<string> {
    root = await mkdtemp(path.join(tmpdir(), 'od-html-preview-status-'));
    projectsDir = path.join(root, 'projects');
    const projectId = 'project-shell';
    const projectDir = path.join(projectsDir, projectId);
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, 'shell.html'), MULTI_PAGE_SHELL);
    await writeFile(path.join(projectDir, 'plain.html'), SINGLE_PAGE);
    await writeFile(path.join(projectDir, 'other.html'), SINGLE_PAGE);

    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } },
      node: { fs },
      documents: {},
      artifacts: {},
      collabSync: {},
      projectStore: {
        getProject: () => ({ id: projectId, name: 'Shell', metadata: { kind: 'other' } }),
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
      },
      projectFiles: {
        resolveProjectFilePath: async (_root: unknown, id: string, name: string) => {
          const filePath = path.join(projectsDir, id, name);
          const info = await fs.promises.stat(filePath);
          return { filePath, size: info.size, mtime: info.mtimeMs };
        },
      },
      authorizeProjectRequest: async () => true,
      ...(detect ? { detectMultiViewHtmlWithCli: detect } : {}),
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  async function status(baseUrl: string, query: string): Promise<Record<string, unknown>> {
    const response = await fetch(
      `${baseUrl}/api/projects/project-shell/files/html-preview-status?${query}`,
    );
    expect(response.status).toBe(200);
    return await response.json() as Record<string, unknown>;
  }

  it('reports a static hit and never spends a CLI call on it', async () => {
    const detect = vi.fn(async () => false);
    const baseUrl = await startApp(detect);
    expect(await status(baseUrl, 'files=shell.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'shell.html': true },
    });
    expect(detect).not.toHaveBeenCalled();
  });

  it('asks the CLI only for a single page the static rules left unresolved', async () => {
    const detect = vi.fn(async (source: { html: string }) => source.html.includes('Single page'));
    const baseUrl = await startApp(detect);
    expect(await status(baseUrl, 'files=plain.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'plain.html': true },
    });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(detect.mock.calls[0]?.[0].html).toContain('Single page');
  });

  it('judges a build-output mount shell through the bundle it references', async () => {
    const detect = vi.fn(async (_source: { html: string; scripts: readonly string[] }) => false);
    const baseUrl = await startApp(detect);
    const projectDir = path.join(projectsDir, 'project-shell');
    await mkdir(path.join(projectDir, 'dist'), { recursive: true });
    await mkdir(path.join(projectDir, 'dist', 'assets'), { recursive: true });
    await writeFile(path.join(projectDir, 'dist', 'index.html'), MOUNT_SHELL);
    await writeFile(path.join(projectDir, 'dist', 'assets', 'app.js'), MULTI_PAGE_BUNDLE);

    // The views live in the bundle, and the static rules still see them.
    expect(await status(baseUrl, 'files=dist/index.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'dist/index.html': true },
    });
    expect(detect).not.toHaveBeenCalled();

    // Without switching evidence the agent receives the page and its script.
    await writeFile(path.join(projectDir, 'dist', 'assets', 'app.js'), SINGLE_VIEW_BUNDLE);
    expect(await status(baseUrl, 'files=dist/index.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'dist/index.html': false },
    });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(detect.mock.calls[0]?.[0]).toEqual({
      html: MOUNT_SHELL,
      scripts: [SINGLE_VIEW_BUNDLE],
    });
  });

  it('re-reads the current page on every review start instead of reusing the previous answer', async () => {
    const detect = vi.fn(async (source: { html: string }) => source.html.includes('Single page'));
    const baseUrl = await startApp(detect);
    const file = path.join(projectsDir, 'project-shell', 'plain.html');
    // Equal size and mtime would otherwise satisfy the status cache.
    const stamp = new Date(1_700_000_000_000);
    const padded = (html: string) => html + ' '.repeat(1024 - html.length);
    await writeFile(file, padded(SINGLE_PAGE));
    fs.utimesSync(file, stamp, stamp);

    expect(await status(baseUrl, 'files=plain.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'plain.html': true },
    });
    expect(detect).toHaveBeenCalledTimes(1);

    await writeFile(file, padded(MULTI_PAGE_SHELL));
    fs.utimesSync(file, stamp, stamp);

    // The new page is a static hit, so the CLI is not consulted again.
    expect(await status(baseUrl, 'files=plain.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'plain.html': true },
    });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(await status(baseUrl, 'files=plain.html')).toMatchObject({
      multiViewHtml: { 'plain.html': true },
    });
  });

  it('keeps the CLI out of ordinary status polling and batch requests', async () => {
    const detect = vi.fn(async () => true);
    const baseUrl = await startApp(detect);
    expect(await status(baseUrl, 'files=plain.html')).toMatchObject({
      multiViewHtml: { 'plain.html': false },
    });
    expect(await status(baseUrl, 'files=plain.html,other.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'plain.html': false, 'other.html': false },
    });
    expect(detect).not.toHaveBeenCalled();
  });

  it('fails open when the CLI is unavailable or fails', async () => {
    const withoutCli = await startApp();
    expect(await status(withoutCli, 'files=plain.html&multiViewCli=1')).toMatchObject({
      multiViewHtml: { 'plain.html': false },
    });

    const failing = vi.fn(async () => { throw new Error('agent offline'); });
    const baseUrl = await startApp(failing);
    expect(await status(baseUrl, 'files=plain.html&multiViewCli=1')).toMatchObject({
      status: { 'plain.html': true },
      multiViewHtml: { 'plain.html': false },
    });
    expect(failing).toHaveBeenCalledTimes(1);
  });
});
