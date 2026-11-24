import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/http/hdw.js', () => ({
  fetchSharedSpaceInfo: vi.fn(async () => null),
}));

import { closeDatabase, openDatabase } from '../../src/db.js';
import { getSharedSpaceMemberId, getSharedSpaceTeamId } from '../../src/ids.js';
import { registerSharedGitRepositoryRoutes } from '../../src/routes/git-repository-options.js';

const temporaryDirs: string[] = [];

function makeDataDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'od-shared-git-'));
  temporaryDirs.push(dir);
  return dir;
}

function makeApp(dataDir: string, db: ReturnType<typeof openDatabase>) {
  const app = express();
  app.use(express.json());
  registerSharedGitRepositoryRoutes(app, {
    db,
    paths: { RUNTIME_DATA_DIR: dataDir },
    http: {
      requireLocalDaemonRequest: (_req, _res, next) => next(),
    },
  });
  return app;
}

async function listen(app: express.Express): Promise<{
  baseUrl: string;
  server: Server;
}> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected a TCP address');
  return { baseUrl: `http://127.0.0.1:${address.port}`, server };
}

describe('shared git repository routes', () => {
  const workspaceId = getSharedSpaceTeamId();
  const workspaceMemberId = getSharedSpaceMemberId('test-user');
  let baseUrl: string;
  let server: Server;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = makeDataDir();
    writeFileSync(
      path.join(dataDir, 'config.sso.json'),
      JSON.stringify({ username: 'test-user' }),
      'utf8',
    );
    const db = openDatabase(dataDir, { dataDir });
    const started = await listen(makeApp(dataDir, db));
    baseUrl = started.baseUrl;
    server = started.server;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    closeDatabase();
    for (const dir of temporaryDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires shared-space identity before loading or creating options', async () => {
    const unauthorizedDataDir = makeDataDir();
    const unauthorizedDb = openDatabase(unauthorizedDataDir, {
      dataDir: unauthorizedDataDir,
    });
    const unauthorized = await listen(makeApp(unauthorizedDataDir, unauthorizedDb));

    try {
      const loaded = await fetch(`${unauthorized.baseUrl}/api/git/repository-options`);
      expect(loaded.status).toBe(401);
      expect(await loaded.json()).toMatchObject({ ok: false, error: 'SSO_SESSION_REQUIRED' });

      const created = await fetch(`${unauthorized.baseUrl}/api/git/repository-options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repositoryUrl: 'https://gitlab.example.com/team/server.git',
          branch: 'feature/one',
        }),
      });
      expect(created.status).toBe(401);
      expect(await created.json()).toMatchObject({ ok: false, error: 'SSO_SESSION_REQUIRED' });
    } finally {
      await new Promise<void>((resolve) => {
        unauthorized.server.close(() => resolve());
      });
    }
  });

  it('rejects unsupported URLs and invalid branch names', async () => {
    const invalidUrl = await fetch(`${baseUrl}/api/git/repository-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repositoryUrl: 'not-a-git-url', branch: 'feature/one' }),
    });
    expect(invalidUrl.status).toBe(400);
    expect(await invalidUrl.json()).toMatchObject({ error: 'UNSUPPORTED_GIT_URL' });

    const invalidBranch = await fetch(`${baseUrl}/api/git/repository-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'feature one',
      }),
    });
    expect(invalidBranch.status).toBe(400);
    expect(await invalidBranch.json()).toMatchObject({ error: 'INVALID_GIT_BRANCH' });
  });

  it('creates a shared option and deduplicates by normalized repository URL', async () => {
    const created = await fetch(`${baseUrl}/api/git/repository-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'feature/one',
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as {
      ok?: boolean;
      repository?: { workspaceId?: string; repositoryUrl?: string; branch?: string };
    };
    expect(createdBody).toMatchObject({
      ok: true,
      repository: {
        workspaceId,
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'feature/one',
      },
    });

    const duplicate = await fetch(`${baseUrl}/api/git/repository-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repositoryUrl: 'https://gitlab.example.com/team/server',
        branch: 'feature/one',
      }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: 'GIT_REPOSITORY_ALREADY_EXISTS' });

    const loaded = await fetch(`${baseUrl}/api/git/repository-options`);
    expect(loaded.status).toBe(200);
    const loadedBody = await loaded.json() as {
      ok?: boolean;
      options?: Array<{ workspaceId?: string; branch?: string }>;
    };
    expect(loadedBody.ok).toBe(true);
    expect(loadedBody.options).toHaveLength(1);
    expect(loadedBody.options?.[0]).toMatchObject({ workspaceId, branch: 'feature/one' });
  });
});
