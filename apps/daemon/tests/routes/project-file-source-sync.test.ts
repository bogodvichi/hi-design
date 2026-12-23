import express from 'express';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

describe('project file source sync', () => {
  it('keeps manual preview-dist html edits local instead of queueing a source sync', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-preview-dist-edit-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'preview-dist-edit-project';
    const dir = path.join(projectsDir, id);
    await mkdir(path.join(dir, 'preview-dist'), { recursive: true });
    await writeFile(path.join(dir, 'preview-dist', 'index.html'), '<!doctype html><h1>Before</h1>');

    const project = { id, name: 'Preview dist edit', metadata: {}, coverDigest: null };
    const recordEdit = vi.fn();
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) => (
          res.status(status).json({ code, message })
        ),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } },
      node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles,
      documents: {},
      artifacts: {},
      authorizeProjectRequest: async () => true,
      notifyProjectCoverChanged: vi.fn(),
      desktopArtifactExporter: vi.fn(),
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
      sourceSync: { supported: () => true, recordEdit },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const content = '<!doctype html><h1>After</h1>';
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'preview-dist/index.html', content, source: 'manual' }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await readFile(path.join(dir, 'preview-dist', 'index.html'), 'utf8')).toBe(content);
      expect(recordEdit).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
