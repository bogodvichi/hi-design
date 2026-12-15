import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@open-design/contracts';
import type { DesktopExportArtifactInput } from '@open-design/sidecar-proto';
import sharp from 'sharp';

import { normalizeProjectCover } from '../../src/artifacts/project-cover.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

async function usableCover(): Promise<Buffer> {
  const pixels = Buffer.alloc(8 * 8 * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    const pixel = offset / 3;
    const x = pixel % 8;
    const y = Math.floor(pixel / 8);
    pixels[offset] = 24 + y * 24;
    pixels[offset + 1] = 64 + x * 24;
    pixels[offset + 2] = (x + y) % 2 === 0 ? 48 : 208;
  }
  return normalizeProjectCover(await sharp(pixels, {
    raw: { width: 8, height: 8, channels: 3 },
  }).png().toBuffer());
}

async function blankCover(): Promise<Buffer> {
  return normalizeProjectCover(await sharp(Buffer.alloc(16 * 24 * 3, 240), {
    raw: { width: 16, height: 24, channels: 3 },
  }).png().toBuffer());
}

describe('project cover batch check', () => {
  let root: string;
  let projectsDir: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined!;
    projectsDir = undefined!;
  });

  it('schedules missing, broken, single-color, and misclassified covers', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'od-cover-check-'));
    projectsDir = path.join(root, 'projects');
    const missing = 'project-missing';
    const blank = 'project-blank';
    const broken = 'project-broken';
    const good = 'project-good';
    const placeholder = 'project-placeholder';
    for (const id of [missing, blank, broken, good]) {
      const dir = path.join(projectsDir, id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'index.html'), `<h1>${id}</h1>`);
    }
    await writeFile(path.join(projectsDir, good, '.cover.png'), await usableCover());
    await writeFile(path.join(projectsDir, blank, '.cover.png'), await blankCover());
    await writeFile(path.join(projectsDir, broken, '.cover.png'), Buffer.from('not-a-png'));

    const exporter = vi.fn(async (input: DesktopExportArtifactInput) => {
      expect(input.html).toContain('project-');
      const output = path.join(root, `rendered-${exporter.mock.calls.length}.png`);
      await writeFile(output, await usableCover());
      return { ok: true, path: output };
    });
    const projects = new Map<string, Pick<Project, 'id' | 'name' | 'metadata' | 'coverDigest'>>([
      [missing, { id: missing, name: missing, metadata: { kind: 'other' }, coverDigest: null }],
      [blank, { id: blank, name: blank, metadata: { kind: 'other' }, coverDigest: 'old' }],
      [broken, { id: broken, name: broken, metadata: { kind: 'other' }, coverDigest: 'broken' }],
      [good, { id: good, name: good, metadata: { kind: 'other' }, coverDigest: 'good' }],
      [placeholder, {
        id: placeholder,
        name: placeholder,
        metadata: { kind: 'other', sharedProjectPlaceholderAt: Date.now() },
        coverDigest: null,
      }],
    ]);
    const inspectProjectVueArtifacts = vi.fn(async ({ projectId }: { projectId: string }) => {
      const project = projects.get(projectId)!;
      project.metadata = {
        ...project.metadata,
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
    });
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
      projectStore: {
        getProject: (_db: unknown, id: string) => projects.get(id),
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        readProjectFile: async (_root: unknown, id: string) => ({
          buffer: Buffer.from(`<h1>${id}</h1>`),
        }),
        ensureProject: async (_root: unknown, id: string) => path.join(projectsDir, id),
        listFiles: async () => [{ name: 'index.html' }],
      },
      authorizeProjectRequest: async () => true,
      inspectProjectVueArtifacts,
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
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          taskIds: [missing, blank, broken, good, placeholder],
          refreshVueClassification: true,
        }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual({
        code: 0,
        data: {
          changedTasks: [
            { taskId: missing, coverDigest: expect.any(String) },
            { taskId: blank, coverDigest: expect.any(String) },
            { taskId: broken, coverDigest: expect.any(String) },
            { taskId: good, coverDigest: expect.any(String) },
          ],
        },
      });
      await vi.waitFor(() => expect(exporter).toHaveBeenCalledTimes(4));
      expect(inspectProjectVueArtifacts).toHaveBeenCalledTimes(4);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
