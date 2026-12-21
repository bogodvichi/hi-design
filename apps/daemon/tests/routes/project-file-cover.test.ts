import express from 'express';
import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { Project } from '@open-design/contracts';
import type { DesktopExportArtifactInput } from '@open-design/sidecar-proto';
import { normalizeProjectCover } from '../../src/artifacts/project-cover.js';
import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes, registerProjectUploadRoutes } from '../../src/routes/project/index.js';

async function coverPng(): Promise<Buffer> {
  const pixels = Buffer.alloc(8 * 8 * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    const pixel = offset / 3;
    const x = pixel % 8;
    const y = Math.floor(pixel / 8);
    pixels[offset] = 16 + y * 24;
    pixels[offset + 1] = 32 + x * 24;
    pixels[offset + 2] = (x + y) % 2 === 0 ? 48 : 224;
  }
  return normalizeProjectCover(await sharp(pixels, { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer());
}

describe('file project cover generation', () => {
  it('normalizes a manual cover upload and notifies the project list', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-manual-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'manual-cover-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    const rawCover = await sharp(Buffer.alloc(16 * 24 * 3, 128), {
      raw: { width: 16, height: 24, channels: 3 },
    }).png().toBuffer();
    const normalizedCover = await normalizeProjectCover(rawCover);
    const project = { id, name: 'Manual cover', metadata: {}, coverDigest: null as string | null };
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const notifyProjectCoverChanged = vi.fn();
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => ({ workspaceId: 'workspace-1' }),
        updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      notifyProjectCoverChanged,
      desktopArtifactExporter: vi.fn(),
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}/cover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: rawCover.toString('base64') }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const { data } = await response.json() as { data?: { coverDigest?: string } };
      const digest = data?.coverDigest;
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(await readFile(path.join(dir, '.cover.png'))).toEqual(normalizedCover);
      expect(updateProject).toHaveBeenCalledWith(expect.anything(), id, { coverDigest: digest });
      expect(notifyProjectCoverChanged).toHaveBeenCalledWith('workspace-1', id, digest);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a Git task cover in the outer root and reads a legacy worktree cover', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-git-manual-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'git-manual-cover-project';
    const outerRoot = path.join(projectsDir, id);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'index.html'), '<h1>Git page</h1>');
    const legacyCover = await coverPng();
    await writeFile(path.join(worktreeRoot, '.cover.png'), legacyCover);
    const rawCover = await sharp(Buffer.alloc(16 * 24 * 3, 128), {
      raw: { width: 16, height: 24, channels: 3 },
    }).png().toBuffer();
    const normalizedCover = await normalizeProjectCover(rawCover);
    const project = {
      id,
      name: 'Git manual cover',
      metadata: {
        kind: 'other',
        defaultGitBranch: {
          repositoryUrl: 'https://example.com/team/repository.git',
          branch: 'main',
          worktreeState: 'active',
        },
      },
      coverDigest: null as string | null,
    };
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      desktopArtifactExporter: vi.fn(),
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const base = `http://127.0.0.1:${address.port}/api/projects/${id}`;

      const legacyResponse = await fetch(`${base}/cover`);
      expect(legacyResponse.status, await legacyResponse.clone().text()).toBe(200);
      expect(Buffer.from(await legacyResponse.arrayBuffer())).toEqual(legacyCover);
      await expect(readFile(path.join(outerRoot, '.cover.png'))).rejects.toThrow();

      const response = await fetch(`${base}/cover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: rawCover.toString('base64') }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await readFile(path.join(outerRoot, '.cover.png'))).toEqual(normalizedCover);
      expect(await readFile(path.join(worktreeRoot, '.cover.png'))).toEqual(legacyCover);

      const outerResponse = await fetch(`${base}/cover`);
      expect(outerResponse.status, await outerResponse.clone().text()).toBe(200);
      expect(Buffer.from(await outerResponse.arrayBuffer())).toEqual(normalizedCover);

      const filesResponse = await fetch(`${base}/files`);
      expect(filesResponse.status, await filesResponse.clone().text()).toBe(200);
      const { files } = await filesResponse.json() as { files: Array<{ name: string }> };
      expect(files.map((file) => file.name)).toEqual(['index.html']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes an automatically generated Git task cover outside the worktree', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-git-generated-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'git-generated-cover-project';
    const outerRoot = path.join(projectsDir, id);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'index.html'), '<h1>Git page</h1>');
    const png = await coverPng();
    const project = {
      id,
      name: 'Git generated cover',
      metadata: {
        kind: 'other',
        defaultGitBranch: {
          repositoryUrl: 'https://example.com/team/repository.git',
          branch: 'main',
          worktreeState: 'active',
        },
      },
      coverDigest: null as string | null,
    };
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const exporter = vi.fn(async () => {
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}/cover/generate?file=index.html`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(project.coverDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(await readFile(path.join(outerRoot, '.cover.png'))).toEqual(png);
      await expect(readFile(path.join(worktreeRoot, '.cover.png'))).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['text', 'image', 'empty', 'existing', 'missing-file', 'denied'])('repairs a historical cover on read: %s', async (kind) => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-historical-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'historical-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    const source = kind === 'image' ? 'picture.png' : 'notes.txt';
    const content = Buffer.from('Historical content <script>');
    if (kind !== 'empty') await writeFile(path.join(dir, source), content);
    const png = await coverPng();
    const project = { id, name: 'Historical project', metadata: {}, coverDigest: ['existing', 'missing-file'].includes(kind) ? 'old-digest' : null as string | null };
    if (kind === 'existing') await writeFile(path.join(dir, '.cover.png'), png);
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      if (kind === 'image') {
        const url = input.html.match(/src="(http:[^"]+)"/)![1]!;
        expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(content);
      } else {
        expect(input.html).toContain('Historical content &lt;script&gt;');
      }
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const updateProject = vi.fn((_db, _id, patch) => Object.assign(project, patch));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: { getProject: () => project, getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => null, updateProject },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async (_req: unknown, res: express.Response) => {
        if (kind !== 'denied') return true;
        res.status(403).end();
        return false;
      },
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const url = `http://127.0.0.1:${address.port}/api/projects/${id}/cover`;
      const responses = await Promise.all([fetch(url), fetch(url)]);
      for (const response of responses) {
        expect(response.status).toBe(kind === 'denied' ? 403 : kind === 'empty' ? 404 : 200);
        if (response.ok) {
          expect(response.headers.get('content-type')).toBe('image/png');
          expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
        }
      }
      expect(exporter).toHaveBeenCalledTimes(['empty', 'existing', 'denied'].includes(kind) ? 0 : 1);
      if (!['empty', 'denied'].includes(kind)) {
        expect((await fetch(url)).status).toBe(200);
        expect(await readFile(path.join(dir, '.cover.png'))).toEqual(png);
      }
      if (kind !== 'empty') expect(await readFile(path.join(dir, source))).toEqual(content);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses the HTML file that was just edited as the cover, not the stored entry file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-edited-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'edited-cover-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<h1>OLD ENTRY CONTENT</h1>');
    await writeFile(path.join(dir, 'edited.html'), '<h1>ORIGINAL EDITED FILE</h1>');
    const png = await coverPng();
    const project: Pick<Project, 'id' | 'name' | 'metadata' | 'coverDigest'> = {
      id,
      name: 'Edited cover',
      metadata: { kind: 'other', entryFile: 'index.html' },
      coverDigest: null as string | null,
    };
    let renderedHtml = '';
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      renderedHtml = input.html;
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => null, updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      inspectProjectVueArtifacts: vi.fn(async ({ projectId }: { projectId: string }) => {
        expect(projectId).toBe(id);
        project.metadata = {
          kind: 'other',
          framework: 'other',
          vueArtifactCheck: { status: 'not-applicable', checkedAt: Date.now(), source: 'daemon' },
        };
        return {
          project,
          detection: { framework: 'other', status: 'not-applicable', scanComplete: true },
          inspected: true,
          wasComplete: true,
        };
      }),
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const base = `http://127.0.0.1:${address.port}/api/projects/${id}`;
      const response = await fetch(`${base}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'edited.html', content: '<h1>EDITED CONTENT</h1>', overwrite: true }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      await vi.waitFor(() => expect(exporter).toHaveBeenCalledOnce());
      expect(renderedHtml).toContain('EDITED CONTENT');
      expect(renderedHtml).not.toContain('OLD ENTRY CONTENT');
      await vi.waitFor(() => expect(project.coverDigest).toMatch(/^[a-f0-9]{64}$/));
      expect(await readFile(path.join(dir, '.cover.png'))).toEqual(png);

      // The explicit endpoint the web client calls after an edit must use the
      // same file instead of falling back to metadata.entryFile.
      renderedHtml = '';
      const explicit = await fetch(`${base}/cover/generate?file=edited.html`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
      });
      expect(explicit.status).toBe(200);
      expect(renderedHtml).toContain('EDITED CONTENT');
      expect(renderedHtml).not.toContain('OLD ENTRY CONTENT');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the HTML entry as the cover source when a non-HTML file is written', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-asset-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'asset-cover-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<h1>ENTRY CONTENT</h1>');
    const png = await coverPng();
    let renderedHtml = '';
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      expect(input.sourceUrl).toBe(`http://127.0.0.1:1234/api/projects/${id}/raw/index.html`);
      renderedHtml = input.html;
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const project = { id, name: 'Asset cover', metadata: { entryFile: 'index.html' }, coverDigest: null as string | null };
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => null,
        updateProject: (_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch),
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'logo.png', content: 'not-an-html', overwrite: true }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      await vi.waitFor(() => expect(exporter).toHaveBeenCalledOnce());
      await vi.waitFor(async () => {
        await expect(readFile(path.join(dir, '.cover.png'))).resolves.toBeDefined();
      });
      expect(renderedHtml).toContain('ENTRY CONTENT');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prefers the built Vue HTML for a confirmed Vue task', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'vue-cover-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<script type="module" src="/src/main.ts"></script>SOURCE ENTRY');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({
      dependencies: { vue: '^3.0.0' },
      devDependencies: { vite: '^6.0.0' },
    }));
    await mkdir(path.join(dir, 'dist'), { recursive: true });
    await writeFile(path.join(dir, 'dist', 'index.html'), '<script type="module" src="./assets/main.js"></script>BUILT ENTRY');
    const png = await coverPng();
    let renderedHtml = '';
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      expect(input.sourceUrl).toBe(`http://127.0.0.1:1234/api/projects/${id}/raw/dist/index.html`);
      renderedHtml = input.html;
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const project = {
      id,
      name: 'Vue cover',
      metadata: {
        framework: 'vue',
        vueArtifactCheck: { status: 'confirmed', checkedAt: 1, source: 'daemon' },
      },
      coverDigest: null as string | null,
    };
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } },
      node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}/cover/generate?file=index.html`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      await vi.waitFor(() => expect(project.coverDigest).toMatch(/^[a-f0-9]{64}$/));
      expect(renderedHtml).toContain('BUILT ENTRY');
      expect(renderedHtml).not.toContain('SOURCE ENTRY');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refreshes a stale Vue classification on the view-open cover check', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-stale-vue-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'stale-vue-cover-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<h1>PLAIN HTML OUTPUT</h1>');
    const png = await coverPng();
    const project: Pick<Project, 'id' | 'name' | 'metadata' | 'coverDigest'> = {
      id,
      name: 'Stale Vue cover',
      metadata: {
        kind: 'other',
        framework: 'vue',
        vueArtifactCheck: { status: 'confirmed', checkedAt: 1, source: 'daemon' },
      },
      coverDigest: null as string | null,
    };
    const updateProject = vi.fn((_db: unknown, _id: string, patch: Record<string, unknown>) => Object.assign(project, patch));
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      expect(input.sourceUrl).toBe(`http://127.0.0.1:1234/api/projects/${id}/raw/index.html`);
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } },
      node: { fs },
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      inspectProjectVueArtifacts: vi.fn(async () => {
        project.metadata = {
          kind: 'other',
          framework: 'other',
          vueArtifactCheck: { status: 'not-applicable', checkedAt: Date.now(), source: 'daemon' },
        };
        return {
          project,
          detection: { framework: 'other', status: 'not-applicable', scanComplete: true },
          inspected: true,
          wasComplete: true,
        };
      }),
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/cover/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskIds: [id], refreshVueClassification: true }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      await vi.waitFor(() => expect(project.coverDigest).toMatch(/^[a-f0-9]{64}$/));
      expect(project.metadata?.framework).toBe('other');
      expect(project.metadata?.vueArtifactCheck).toMatchObject({ status: 'not-applicable' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['explicit', 'automatic-entry', 'file-upload', 'batch-upload'])('renders and persists a DOCX cover: %s', async (scenario) => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-file-cover-'));
    const projectsDir = path.join(root, 'projects');
    const id = 'document-project';
    const dir = path.join(projectsDir, id);
    await mkdir(dir, { recursive: true });
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:p><w:r><w:t>Document cover content</w:t></w:r></w:p></w:document>');
    const document = await zip.generateAsync({ type: 'nodebuffer' });
    await writeFile(path.join(dir, 'guide.docx'), document);
    const png = await coverPng();
    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      expect(input.html).toContain('Document cover content');
      expect(input.viewportOnly).toBe(true);
      const output = path.join(root, 'rendered.png');
      await writeFile(output, png);
      return { ok: true, path: output };
    });
    const updateProject = vi.fn();
    const app = express();
    app.use(express.json());
    const deps = {
      db: {},
      http: { sendApiError: (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ code, message }) },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
      uploads: {
        upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() },
        handleProjectUpload: (req: express.Request, _res: express.Response, next: () => void) => {
          req.files = [{ path: path.join(dir, 'guide.docx'), filename: 'guide.docx', originalname: 'guide.docx' }] as Express.Multer.File[];
          next();
        },
      }, node: { fs },
      projectStore: {
        getProject: () => ({ id, name: 'Document project', metadata: {} }),
        getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => null, updateProject,
      },
      projectFiles, documents: {}, artifacts: {},
      authorizeProjectRequest: async () => true,
      desktopArtifactExporter: exporter,
      daemonUrlRef: { current: 'http://127.0.0.1:1234' },
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1];
    registerProjectFileRoutes(app, deps);
    registerProjectUploadRoutes(app, deps);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      const endpoint = scenario === 'file-upload' ? '/files' : scenario === 'batch-upload' ? '/upload'
        : `/cover/generate${scenario === 'explicit' ? '?file=guide.docx' : ''}`;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/projects/${id}${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'guide.docx', content: document.toString('base64'), encoding: 'base64', overwrite: true }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      if (!scenario.endsWith('upload')) {
        expect(await response.json()).toMatchObject({ code: 0, data: { coverDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
      }
      await vi.waitFor(
        () => expect(updateProject).toHaveBeenCalledWith(expect.anything(), id, expect.objectContaining({ coverDigest: expect.stringMatching(/^[a-f0-9]{64}$/) })),
        { timeout: 5000 },
      );
      expect(exporter).toHaveBeenCalledOnce();
      expect(await readFile(path.join(dir, '.cover.png'))).toEqual(png);
      expect(await readFile(path.join(dir, 'guide.docx'))).toEqual(document);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
