import type http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { startServer } from '../../src/server.js';

describe('project folders display filtering', () => {
  let server: http.Server;
  let baseUrl: string;
  const tempDirs: string[] = [];

  beforeAll(async () => {
    const started = (await startServer({ port: 0, returnServer: true })) as {
      url: string;
      server: http.Server;
    };
    baseUrl = started.url;
    server = started.server;
  }, 30_000);

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    if (!server) return Promise.resolve();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('hides empty and .gitignore-only folder subtrees', async () => {
    const projectId = `proj-gitignore-folders-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Gitignore folder display',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for daemon route tests');
    const projectDir = path.join(dataDir, 'projects', projectId);
    await mkdir(path.join(projectDir, 'only-gitignore/deep'), { recursive: true });
    await mkdir(path.join(projectDir, 'empty/child'), { recursive: true });
    await mkdir(path.join(projectDir, 'gitignore-with-empty-child/child'), { recursive: true });
    await mkdir(path.join(projectDir, 'with-real'), { recursive: true });
    await mkdir(path.join(projectDir, 'real-tree/deep-only-gitignore'), { recursive: true });
    await writeFile(path.join(projectDir, 'only-gitignore/.gitignore'), 'dist\n');
    await writeFile(path.join(projectDir, 'only-gitignore/deep/.gitignore'), 'out\n');
    await writeFile(path.join(projectDir, 'gitignore-with-empty-child/.gitignore'), 'tmp\n');
    await writeFile(path.join(projectDir, 'with-real/.gitignore'), 'tmp\n');
    await writeFile(path.join(projectDir, 'with-real/readme.md'), '# Fixture\n');
    await writeFile(path.join(projectDir, 'real-tree/readme.md'), '# Fixture\n');
    await writeFile(path.join(projectDir, 'real-tree/deep-only-gitignore/.gitignore'), 'dist\n');

    const resp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { folders: Array<{ path: string }> };
    expect(body.folders.map((folder) => folder.path)).toEqual([
      'real-tree',
      'with-real',
    ]);
  });
});
