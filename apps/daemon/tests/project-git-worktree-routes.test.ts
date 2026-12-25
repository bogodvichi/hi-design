import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openDatabase } from '../src/db.js';
import { prepareProjectGitWorktree } from '../src/git-workspace.js';
import { ensureWorkspaceProject, getProject, insertProject, updateProject } from '../src/db.js';
import { startServer } from '../src/server.js';

const execFileAsync = promisify(execFile);

async function git(args: readonly string[], cwd: string): Promise<void> {
  await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
}

async function commitBranch(
  seedDir: string,
  branch: string,
  content: string,
): Promise<void> {
  await git(['checkout', '-B', branch, 'main'], seedDir);
  writeFileSync(resolve(seedDir, 'README.md'), content, 'utf8');
  await git(['add', 'README.md'], seedDir);
  await git(['commit', '-m', `branch ${branch}`], seedDir);
  await git(['push', 'origin', `${branch}:refs/heads/${branch}`], seedDir);
}

// Creation warms the managed worktree off the response path, so a test that
// asserts the activated shape has to wait for that background write instead of
// assuming it already landed.
async function waitForActiveWorktree(id: string, dataDir: string): Promise<void> {
  const db = openDatabase(process.cwd(), { dataDir });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (getProject(db, id)?.metadata?.defaultGitBranch?.worktreeState === 'active') return;
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for worktree activation of ${id}`);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
}

/**
 * Read one named SSE frame. Keepalives keep the stream chatty, so a plain read
 * would eventually return; the deadline only guards a stream that never emits
 * the frame at all.
 */
async function readSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  event: string,
  timeoutMs = 60_000,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (buffer.includes(`event: ${event}\n`)) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${event}`);
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, rejectPromise) => {
        const timer = setTimeout(
          () => rejectPromise(new Error(`timed out waiting for ${event}`)),
          Math.max(1, deadline - Date.now()),
        );
        timer.unref?.();
      }),
    ]);
    if (chunk.done) throw new Error(`stream ended before ${event}`);
    buffer += decoder.decode(chunk.value, { stream: true });
  }
}

/**
 * A task whose repository/branch selection was never activated: it owes its
 * managed worktree and its task root holds no branch file at all.
 */
async function createUnsyncedGitSource(baseUrl: string, name: string, ids: {
  sourceId: string;
  repositoryUrl: string;
  gitRefId: string;
  dataDir: string;
}): Promise<string> {
  const createResponse = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ids.sourceId, name }),
  });
  expect(createResponse.status).toBe(200);
  const db = openDatabase(process.cwd(), { dataDir: ids.dataDir });
  updateProject(db, ids.sourceId, {
    metadata: {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: ids.repositoryUrl,
        branch: 'feature/created',
        gitRefId: ids.gitRefId,
        worktreeState: 'pending',
      },
    },
  });
  return ids.sourceId;
}

async function duplicateUnsyncedSource(baseUrl: string, sourceId: string, name: string): Promise<{
  targetId: string;
  copiedFiles: string[];
  worktreeState?: string | undefined;
}> {
  const duplicateResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(sourceId)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  expect(duplicateResponse.status).toBe(200);
  const duplicate = await duplicateResponse.json() as {
    project: { id: string; metadata?: { defaultGitBranch?: { worktreeState?: string } } };
    copiedFiles: string[];
  };
  return {
    targetId: duplicate.project.id,
    copiedFiles: duplicate.copiedFiles,
    worktreeState: duplicate.project.metadata?.defaultGitBranch?.worktreeState,
  };
}

describe('project routes materialize selected git branches', () => {
  let server: import('node:http').Server;
  let baseUrl: string;
  let dataDir: string;
  let projectsRoot: string;
  let repositoryUrl: string;
  const gitRefId = 'e356d5ed-1c14-4bc6-a755-30e090d96ea5';
  const createdProjects: string[] = [];

  beforeAll(async () => {
    dataDir = resolve(process.env.OD_DATA_DIR!);
    projectsRoot = resolve(dataDir, 'projects');
    const seedDir = resolve(dataDir, `git-remote-seed-${randomUUID()}`);
    const remoteDir = resolve(dataDir, `git-remote-${randomUUID()}.git`);
    repositoryUrl = remoteDir;

    mkdirSync(seedDir, { recursive: true });
    await git(['init', '-b', 'main'], seedDir);
    await git(['config', 'user.name', 'Test User'], seedDir);
    await git(['config', 'user.email', 'test@example.com'], seedDir);
    writeFileSync(resolve(seedDir, 'README.md'), 'main\n', 'utf8');
    await git(['add', 'README.md'], seedDir);
    await git(['commit', '-m', 'initial'], seedDir);
    mkdirSync(remoteDir, { recursive: true });
    await git(['init', '--bare', '-b', 'main', remoteDir], dataDir);
    await git(['remote', 'add', 'origin', remoteDir], seedDir);
    await git(['push', 'origin', 'main:refs/heads/main'], seedDir);
    await commitBranch(seedDir, 'feature/created', 'created\n');
    await commitBranch(seedDir, 'feature/patched', 'patched\n');

    const started = (await startServer({ port: 0, returnServer: true })) as {
      url: string;
      server: import('node:http').Server;
    };
    baseUrl = started.url;
    server = started.server;
  }, 120_000);

  afterAll(async () => {
    for (const id of createdProjects.splice(0)) {
      await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  });

  it('duplicates a new empty task without adding a Git binding', async () => {
    const id = randomUUID();
    createdProjects.push(id);
    const create = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: 'New task' }),
    });
    expect(create.status).toBe(200);
    const { targetId, copiedFiles } = await duplicateUnsyncedSource(baseUrl, id, 'New task copy');
    createdProjects.push(targetId);
    expect(copiedFiles).toEqual([]);
    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, targetId)?.metadata?.defaultGitBranch).toBeUndefined();
  });

  it.each(['.worktree', '.'])('previews and duplicates shared files in %s without retrying inaccessible Git on reads', async (location) => {
    let requests = 0;
    const remote = createServer((_req, res) => {
      requests++;
      res.writeHead(404).end('repository not found');
    });
    remote.listen(0, '127.0.0.1');
    await once(remote, 'listening');
    try {
      const address = remote.address();
      if (!address || typeof address === 'string') throw new Error('missing Git fixture port');
      const id = randomUUID();
      const db = openDatabase(process.cwd(), { dataDir });
      const metadata = { defaultGitBranch: {
        repositoryUrl: `http://127.0.0.1:${address.port}/missing.git`, branch: 'main',
      } };
      insertProject(db, { id, name: 'Shared preview', metadata, createdAt: 1, updatedAt: 1 });
      ensureWorkspaceProject(db, { projectId: id, workspaceId: 'team', visibility: 'team', syncState: 'synced' });
      const dir = resolve(projectsRoot, id, location);
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, 'index.html'), '<h1>Published</h1>');
      const url = `${baseUrl}/api/projects/${id}`;
      const headers = { 'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'viewer' };
      const check = await fetch(`${url}/git/check`, { method: 'POST', headers });
      expect(check.status).toBe(200);
      expect(await check.json()).toEqual({ status: 'unavailable' });
      expect(requests).toBeGreaterThan(0);
      const afterCheck = requests;
      for (let i = 0; i < 5; i++) {
        expect((await fetch(url, { headers })).status).toBe(200);
        expect(await (await fetch(`${url}/files`, { headers })).json())
          .toMatchObject({ files: [{ name: 'index.html' }] });
        expect(await (await fetch(`${url}/raw/index.html`, { headers })).text()).toContain('Published');
      }
      expect(requests).toBe(afterCheck);
      const duplicate = await fetch(`${url}/duplicate`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ visibility: 'personal' }),
      });
      const body = await duplicate.json() as { project: { id: string }; copiedFiles: string[] };
      expect(duplicate.status, JSON.stringify(body)).toBe(200);
      expect(body.copiedFiles).toContain('index.html');
      expect(requests).toBe(afterCheck);
      const copy = `${baseUrl}/api/projects/${body.project.id}`;
      expect(await (await fetch(`${copy}/git/check`, { method: 'POST', headers })).json())
        .toEqual({ status: 'unavailable' });
      const afterCopyCheck = requests;
      for (let i = 0; i < 3; i++) {
        expect((await fetch(copy, { headers })).status).toBe(200);
        expect(await (await fetch(`${copy}/files`, { headers })).json()).toMatchObject({ files: [{ name: 'index.html' }] });
        expect(await (await fetch(`${copy}/raw/index.html`, { headers })).text()).toContain('Published');
      }
      expect(requests).toBe(afterCopyCheck);
    } finally {
      remote.close();
    }
  });

  it('initializes the selected branch worktree right after creation', async () => {
    const id = `git-worktree-create-${randomUUID()}`;
    createdProjects.push(id);
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree create',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(response.status).toBe(200);

    const json = (await response.json()) as {
      project: {
        metadata?: {
          defaultGitBranch?: {
            repositoryUrl?: string;
            branch?: string;
            worktreeState?: string;
          };
        };
      };
    };
    expect(json.project.metadata?.defaultGitBranch).toEqual({
      repositoryUrl,
      branch: 'feature/created',
      gitRefId,
      worktreeState: 'pending',
    });
    // The create response still carries the deferred selection: activation runs
    // off the response path so a slow or failing clone never fails creation.
    await waitForActiveWorktree(id, dataDir);
    expect(existsSync(resolve(projectsRoot, id, '.worktree', '.git'))).toBe(true);
    expect(existsSync(resolve(projectsRoot, id, '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, id, 'index.html'))).toBe(false);
  });

  it('keeps a newly created task when the eager worktree clone fails', async () => {
    const id = `git-worktree-create-unreachable-${randomUUID()}`;
    createdProjects.push(id);
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree unreachable',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl: resolve(dataDir, `missing-remote-${randomUUID()}.git`),
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      project: { metadata?: { defaultGitBranch?: { worktreeState?: string } } };
    };
    expect(json.project.metadata?.defaultGitBranch?.worktreeState).toBe('pending');
    // The task survives the failed clone and stays deferred so the first run or
    // the Git panel pull retries the same activation.
    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.worktreeState).toBe('pending');
  });

  it('rejects binding Git to a blank project after creation', async () => {
    const id = `git-worktree-patch-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: 'Git worktree patch' }),
    });
    expect(createResponse.status).toBe(200);

    const patchResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/patched',
            gitRefId,
          },
        },
      }),
    });
    expect(patchResponse.status).toBe(400);
    expect((await patchResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'defaultGitBranch is locked once the project has been created' },
    });

    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, id)?.metadata?.defaultGitBranch).toBeUndefined();
    expect(existsSync(resolve(projectsRoot, id, '.git'))).toBe(false);
  });

  it('locks a selected branch as soon as the project is created', async () => {
    const id = `git-worktree-locked-on-create-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree locked on create',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(createResponse.status).toBe(200);
    await waitForActiveWorktree(id, dataDir);

    const patchResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/patched',
            gitRefId,
          },
        },
      }),
    });
    expect(patchResponse.status).toBe(400);
    expect((await patchResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'defaultGitBranch is locked once the project has been created' },
    });

    // Omitting the branch from an unrelated metadata patch must preserve the
    // binding instead of silently detaching it.
    const keepResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: { kind: 'prototype' },
      }),
    });
    expect(keepResponse.status).toBe(200);
    const kept = (await keepResponse.json()) as {
      project: {
        metadata?: {
          defaultGitBranch?: { branch?: string; worktreeState?: string };
        };
      };
    };
    expect(kept.project.metadata?.defaultGitBranch).toMatchObject({
      branch: 'feature/created',
      worktreeState: 'active',
    });

    const clearResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: null }),
    });
    expect(clearResponse.status).toBe(400);
    expect((await clearResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'metadata cannot be cleared while a Git branch is bound' },
    });
  });

  it('allows a locked branch to refresh its ref but not change', async () => {
    const id = `git-worktree-locked-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree locked',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(createResponse.status).toBe(200);
    await waitForActiveWorktree(id, dataDir);

    const prepared = await prepareProjectGitWorktree({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl,
          branch: 'feature/created',
          gitRefId,
          worktreeState: 'active',
        },
      } as never,
      projectId: id,
      projectsRoot,
      dataDir,
    });
    expect(prepared).toMatchObject({
      selectedBranch: 'feature/created',
    });
    const activeMetadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch: 'feature/created',
        gitRefId,
        worktreeState: 'active',
      },
    };
    const db = openDatabase(process.cwd(), { dataDir });
    updateProject(db, id, { metadata: activeMetadata });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.worktreeState).toBe('active');

    const refreshRefResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId: 'updated-git-ref',
          },
        },
      }),
    });
    expect(refreshRefResponse.status).toBe(200);
    expect(getProject(db, id)?.metadata?.defaultGitBranch).toMatchObject({
      branch: 'feature/created',
      gitRefId: 'updated-git-ref',
      worktreeState: 'switching',
    });

    const patchResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/patched',
            gitRefId,
          },
        },
      }),
    });
    expect(patchResponse.status).toBe(400);
    expect((await patchResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'defaultGitBranch is locked once the project has been created' },
    });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.branch).toBe('feature/created');

    const clearResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: null }),
    });
    expect(clearResponse.status).toBe(400);
    expect((await clearResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'metadata cannot be cleared while a Git branch is bound' },
    });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.branch).toBe('feature/created');
  });

  it('leaves an unbound project unlinked through unrelated metadata patches', async () => {
    const id = `git-worktree-unbound-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: 'Unbound project' }),
    });
    expect(createResponse.status).toBe(200);

    const patchResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: { kind: 'prototype' } }),
    });
    expect(patchResponse.status).toBe(200);

    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, id)?.metadata?.defaultGitBranch).toBeUndefined();
  });

  it('copies a managed git task with branch metadata and only prioritized artifacts', async () => {
    const id = `git-worktree-copy-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: 'Git worktree copy source' }),
    });
    expect(createResponse.status).toBe(200);

    const activeMetadata = {
      kind: 'prototype',
      framework: 'vue',
      vueArtifactCheck: {
        status: 'confirmed',
        checkedAt: Date.now(),
        source: 'daemon',
      },
      defaultGitBranch: {
        repositoryUrl,
        branch: 'feature/created',
        gitRefId,
        worktreeState: 'active',
      },
    };
    const db = openDatabase(process.cwd(), { dataDir });
    updateProject(db, id, { metadata: activeMetadata });
    const prepared = await prepareProjectGitWorktree({
      metadata: activeMetadata as never,
      projectId: id,
      projectsRoot,
      dataDir,
    });
    if (!prepared) throw new Error('expected managed worktree preparation to succeed');
    mkdirSync(resolve(prepared.targetDir, 'preview-dist', 'assets'), { recursive: true });
    mkdirSync(resolve(prepared.targetDir, 'dist'), { recursive: true });
    mkdirSync(resolve(prepared.targetDir, 'build'), { recursive: true });
    mkdirSync(resolve(prepared.targetDir, 'src'), { recursive: true });
    writeFileSync(
      resolve(prepared.targetDir, 'preview-dist', 'index.html'),
      '<p>managed output</p>',
      'utf8',
    );
    writeFileSync(
      resolve(prepared.targetDir, 'preview-dist', 'assets', 'app.css'),
      'body { color: inherit; }',
      'utf8',
    );
    writeFileSync(resolve(prepared.targetDir, 'dist', 'index.js'), 'dist', 'utf8');
    writeFileSync(resolve(prepared.targetDir, 'build', 'bundle.js'), 'build', 'utf8');
    writeFileSync(resolve(prepared.targetDir, 'src', 'App.vue'), 'source', 'utf8');

    const duplicateResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Plain duplicate' }),
    });
    expect(duplicateResponse.status).toBe(200);
    const duplicate = await duplicateResponse.json() as {
      project: {
        id: string;
        metadata?: {
          defaultGitBranch?: {
            repositoryUrl?: string;
            branch?: string;
            gitRefId?: string;
            worktreeState?: string;
          };
          sourceProjectId?: string;
          sourceProjectName?: string;
          framework?: string;
          vueArtifactCheck?: { status?: string };
        };
      };
      copiedFiles: string[];
    };
    const targetId = duplicate.project.id;
    createdProjects.push(targetId);
    expect(duplicate.project.id).toBe(targetId);
    // The copy answers with the managed shape already in place and no
    // repository of its own: `.worktree` owns every copied file, and cloning
    // the branch is left to the first task entry or run.
    expect(duplicate.project.metadata?.defaultGitBranch).toEqual({
      repositoryUrl,
      branch: 'feature/created',
      gitRefId,
      worktreeState: 'unmaterialized',
    });
    expect(duplicate.project.metadata?.sourceProjectId).toBe(id);
    expect(duplicate.project.metadata?.sourceProjectName).toBe('Git worktree copy source');
    expect(duplicate.project.metadata?.framework).toBe('vue');
    expect(duplicate.project.metadata?.vueArtifactCheck?.status).toBe('confirmed');
    expect([...duplicate.copiedFiles].sort()).toEqual([
      'preview-dist/assets/app.css',
      'preview-dist/index.html',
    ]);

    expect(existsSync(resolve(prepared.worktreeRoot, '.git'))).toBe(true);
    expect(existsSync(resolve(prepared.worktreeRoot, 'preview-dist', 'index.html'))).toBe(true);
    expect(existsSync(resolve(prepared.worktreeRoot, 'src', 'App.vue'))).toBe(true);
    const targetWorktreeRoot = resolve(projectsRoot, targetId, '.worktree');
    // Copying runs no Git at all: the copy owns no repository yet.
    expect(existsSync(resolve(targetWorktreeRoot, '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, '.git'))).toBe(false);
    // Nothing is left beside `.worktree`: the task root keeps only daemon
    // state, so the file list resolves inside the worktree.
    expect(existsSync(resolve(projectsRoot, targetId, 'preview-dist', 'index.html'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'dist', 'index.js'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'build', 'bundle.js'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'src', 'App.vue'))).toBe(false);
    expect(existsSync(resolve(targetWorktreeRoot, 'preview-dist', 'index.html'))).toBe(true);
    expect(existsSync(resolve(targetWorktreeRoot, 'preview-dist', 'assets', 'app.css'))).toBe(true);
    expect(readFileSync(resolve(targetWorktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>managed output</p>');

    const remoteBranches = await execFileAsync(
      'git',
      ['branch', '--format', '%(refname:short)'],
      { cwd: repositoryUrl, windowsHide: true },
    );
    expect(remoteBranches.stdout).not.toContain(`feature/hd_${targetId}`);

    // Entering the copy materializes its own worktree around the copied
    // files; the source keeps the repository and the files it already owned.
    const enterResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(targetId)}/files`);
    expect(enterResponse.status).toBe(200);
    await waitForActiveWorktree(targetId, dataDir);
    const enteredDb = openDatabase(process.cwd(), { dataDir });
    expect(getProject(enteredDb, targetId)?.metadata?.defaultGitBranch?.worktreeState)
      .toBe('active');
    expect(existsSync(resolve(targetWorktreeRoot, '.git'))).toBe(true);
    expect(readFileSync(resolve(targetWorktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>managed output</p>');
    expect(existsSync(resolve(targetWorktreeRoot, 'preview-dist', 'assets', 'app.css'))).toBe(true);
    expect(existsSync(resolve(projectsRoot, targetId, 'preview-dist'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'dist'))).toBe(false);
    expect(getProject(enteredDb, id)?.metadata?.defaultGitBranch?.worktreeState).toBe('active');
    expect(existsSync(resolve(prepared.worktreeRoot, '.git'))).toBe(true);
    expect(readFileSync(resolve(prepared.worktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>managed output</p>');
  });

  it('copies a source that never synced without materializing either task', async () => {
    const sourceId = `git-worktree-unsynced-source-${randomUUID()}`;
    createdProjects.push(sourceId);
    await createUnsyncedGitSource(baseUrl, 'Unsynced copy source', {
      sourceId,
      repositoryUrl,
      gitRefId,
      dataDir,
    });

    const { targetId, copiedFiles, worktreeState } = await duplicateUnsyncedSource(
      baseUrl,
      sourceId,
      'Copy of an unsynced task',
    );
    createdProjects.push(targetId);
    // Nothing was synced, so the copy owns the managed shape and no
    // repository: materializing belongs to the first entry of each task.
    expect(copiedFiles).toEqual([]);
    expect(worktreeState).toBe('unmaterialized');
    expect(existsSync(resolve(projectsRoot, targetId, '.worktree', '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, '.git'))).toBe(false);

    // The source was never entered, and copying must not sync it either.
    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, sourceId)?.metadata?.defaultGitBranch?.worktreeState).toBe('pending');
    expect(existsSync(resolve(projectsRoot, sourceId, '.worktree', '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, sourceId, '.git'))).toBe(false);
  });

  it('copies a stranded active source into the managed shape without repairing it', async () => {
    const id = `git-worktree-stranded-copy-source-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Stranded copy source',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(createResponse.status).toBe(200);
    await waitForActiveWorktree(id, dataDir);

    // An interrupted sync strands the task files beside an empty `.worktree`.
    rmSync(resolve(projectsRoot, id, '.worktree'), { recursive: true, force: true });
    mkdirSync(resolve(projectsRoot, id, '.worktree'), { recursive: true });
    mkdirSync(resolve(projectsRoot, id, 'preview-dist'), { recursive: true });
    writeFileSync(
      resolve(projectsRoot, id, 'preview-dist', 'index.html'),
      '<p>stranded</p>',
      'utf8',
    );
    writeFileSync(
      resolve(projectsRoot, id, 'package.json'),
      '{"name":"stranded"}\n',
      'utf8',
    );

    const { targetId, copiedFiles, worktreeState } = await duplicateUnsyncedSource(
      baseUrl,
      id,
      'Copy of a stranded task',
    );
    createdProjects.push(targetId);
    expect(worktreeState).toBe('unmaterialized');
    expect([...copiedFiles].sort()).toEqual(['package.json', 'preview-dist/index.html']);

    const targetWorktreeRoot = resolve(projectsRoot, targetId, '.worktree');
    expect(existsSync(resolve(targetWorktreeRoot, '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, '.git'))).toBe(false);
    expect(readFileSync(resolve(targetWorktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>stranded</p>');
    expect(readFileSync(resolve(targetWorktreeRoot, 'package.json'), 'utf8'))
      .toBe('{"name":"stranded"}\n');
    expect(existsSync(resolve(projectsRoot, targetId, 'preview-dist'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'package.json'))).toBe(false);

    // Copying never repairs its source: the stranded task keeps its own broken
    // shape and its active selection until the source itself is entered.
    const db = openDatabase(process.cwd(), { dataDir });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.worktreeState).toBe('active');
    expect(existsSync(resolve(projectsRoot, id, '.worktree', '.git'))).toBe(false);
    expect(readFileSync(resolve(projectsRoot, id, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>stranded</p>');
  });

  it('repairs a stranded active task when it is entered through its file inventory', async () => {
    const id = `git-worktree-stranded-events-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Stranded active task',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: 'feature/created',
            gitRefId,
          },
        },
      }),
    });
    expect(createResponse.status).toBe(200);
    await waitForActiveWorktree(id, dataDir);

    // An interrupted sync leaves the shape task entry has to repair: `.worktree`
    // lost its `.git` and task output landed beside it.
    rmSync(resolve(projectsRoot, id, '.worktree', '.git'), { recursive: true, force: true });
    mkdirSync(resolve(projectsRoot, id, 'preview-dist'), { recursive: true });
    writeFileSync(
      resolve(projectsRoot, id, 'preview-dist', 'index.html'),
      '<p>stranded</p>',
      'utf8',
    );

    const controller = new AbortController();
    const stream = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}/events`, {
      signal: controller.signal,
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    try {
      await readSseEvent(reader, 'ready');
      // The workspace enters a task through its file inventory.
      const filesResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}/files`);
      expect(filesResponse.status).toBe(200);
      // The tree moved into `.worktree`, a dot-directory the outer watcher
      // ignores, so the open view needs an explicit signal to re-read it.
      await readSseEvent(reader, 'file-changed');
      const deadline = Date.now() + 60_000;
      while (
        !existsSync(resolve(projectsRoot, id, '.worktree', '.git'))
        || existsSync(resolve(projectsRoot, id, 'preview-dist'))
      ) {
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting for the repair of ${id}`);
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
      }
      // The repair moves the stranded output in; it never deletes it.
      expect(readFileSync(resolve(projectsRoot, id, '.worktree', 'preview-dist', 'index.html'), 'utf8'))
        .toBe('<p>stranded</p>');
    } finally {
      await reader.cancel().catch(() => {});
      controller.abort();
    }
  });
});
