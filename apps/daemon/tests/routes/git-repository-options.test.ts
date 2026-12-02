import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import express from 'express';
import type { Server } from 'node:http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('../../src/http/hdw.js', () => ({
  fetchSharedSpaceInfo: vi.fn(async () => null),
}));

import {
  closeDatabase,
  openDatabase,
} from '../../src/db.js';
import { getSharedSpaceTeamId } from '../../src/ids.js';
import {
  registerSharedGitRepositoryRoutes,
} from '../../src/routes/git-repository-options.js';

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

async function startRepositoryFixture({ signedIn }: { signedIn: boolean }): Promise<string> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'od-shared-git-'));
  let server: Server | undefined;
  onTestFinished(async () => {
    const listeningServer = server;
    try {
      if (listeningServer?.listening) {
        await new Promise<void>((resolve, reject) => {
          listeningServer.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      }
    } finally {
      closeDatabase();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  if (signedIn) {
    writeFileSync(
      path.join(dataDir, 'config.sso.json'),
      JSON.stringify({ username: 'test-user' }),
      'utf8',
    );
  }

  // openDatabase owns one connection per process, so each test must finish
  // using its server before another database is opened.
  const db = openDatabase(dataDir, { dataDir });
  server = makeApp(dataDir, db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected a TCP address');
  return `http://127.0.0.1:${address.port}`;
}

describe('shared git repository routes', () => {
  const workspaceId = getSharedSpaceTeamId();

  it('requires shared-space identity before loading or creating options', async () => {
    const baseUrl = await startRepositoryFixture({ signedIn: false });
    const loaded = await fetch(`${baseUrl}/api/git/repository-options`);
    expect(loaded.status).toBe(401);
    expect(await loaded.json()).toMatchObject({ ok: false, error: 'SSO_SESSION_REQUIRED' });

    const created = await fetch(`${baseUrl}/api/git/repository-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'feature/one',
      }),
    });
    expect(created.status).toBe(401);
    expect(await created.json()).toMatchObject({ ok: false, error: 'SSO_SESSION_REQUIRED' });
  });

  it('rejects unsupported URLs and invalid branch names', async () => {
    const baseUrl = await startRepositoryFixture({ signedIn: true });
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
    const baseUrl = await startRepositoryFixture({ signedIn: true });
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
