import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openDatabase } from '../src/db.js';
import { prepareProjectGitWorktree } from '../src/git-workspace.js';
import { getProject, updateProject } from '../src/db.js';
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

function persistUserMessage(
  db: ReturnType<typeof openDatabase>,
  projectId: string,
): void {
  const conversationId = `conversation-${randomUUID()}`;
  const messageId = `message-${randomUUID()}`;
  const now = Date.now();
  db.prepare(
    `INSERT INTO conversations (id, project_id, title, session_mode, created_at, updated_at)
     VALUES (?, ?, 'Test conversation', 'design', ?, ?)`,
  ).run(conversationId, projectId, now, now);
  db.prepare(
    `INSERT INTO messages (id, conversation_id, role, content, position, created_at)
     VALUES (?, ?, 'user', 'Start the task', 0, ?)`,
  ).run(messageId, conversationId, now);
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

  it('marks a branch selected before the first message pending', async () => {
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
    expect(existsSync(resolve(projectsRoot, id, '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, id, 'index.html'))).toBe(false);
  });

  it('marks a branch selected after blank task creation pending', async () => {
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
    expect(patchResponse.status).toBe(200);

    const json = (await patchResponse.json()) as {
      project: {
        metadata?: {
          defaultGitBranch?: {
            branch?: string;
            worktreeState?: string;
          };
        };
      };
    };
    expect(json.project.metadata?.defaultGitBranch?.branch).toBe('feature/patched');
    expect(json.project.metadata?.defaultGitBranch?.worktreeState).toBe('pending');
    expect(existsSync(resolve(projectsRoot, id, '.git'))).toBe(false);
  });

  it('allows draft projects to change or clear a selected branch', async () => {
    const id = `git-worktree-draft-flexible-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree draft flexible',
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
    expect(patchResponse.status).toBe(200);
    const patched = (await patchResponse.json()) as {
      project: {
        metadata?: {
          defaultGitBranch?: {
            branch?: string;
            worktreeState?: string;
          };
        };
      };
    };
    expect(patched.project.metadata?.defaultGitBranch?.branch).toBe('feature/patched');
    expect(patched.project.metadata?.defaultGitBranch?.worktreeState).toBe('pending');

    const clearResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
        },
      }),
    });
    expect(clearResponse.status).toBe(200);
    const cleared = (await clearResponse.json()) as {
      project: {
        metadata?: {
          defaultGitBranch?: unknown;
        };
      };
    };
    expect(cleared.project.metadata?.defaultGitBranch).toBeUndefined();
  });

  it('locks the Git binding after the first user message', async () => {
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
      worktreeCreated: true,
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
    persistUserMessage(db, id);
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
      error: { message: 'defaultGitBranch is locked after the conversation has started' },
    });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.branch).toBe('feature/created');

    const clearResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: null }),
    });
    expect(clearResponse.status).toBe(400);
    expect((await clearResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'metadata cannot be cleared after the conversation has started' },
    });
    expect(getProject(db, id)?.metadata?.defaultGitBranch?.branch).toBe('feature/created');
  });

  it('rejects binding Git to an unbound project after the conversation starts', async () => {
    const id = `git-worktree-unbound-locked-${randomUUID()}`;
    createdProjects.push(id);
    const createResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: 'Unbound locked project' }),
    });
    expect(createResponse.status).toBe(200);

    const db = openDatabase(process.cwd(), { dataDir });
    persistUserMessage(db, id);

    const patchResponse = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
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
    expect(patchResponse.status).toBe(400);
    expect((await patchResponse.json()) as { error?: { message?: string } }).toMatchObject({
      error: { message: 'defaultGitBranch is locked after the conversation has started' },
    });
    expect(getProject(db, id)?.metadata?.defaultGitBranch).toBeUndefined();
  });

  it('copies a managed git task as a plain task without git state', async () => {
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
    writeFileSync(resolve(prepared.targetDir, 'index.html'), '<p>managed output</p>', 'utf8');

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
          defaultGitBranch?: unknown;
          sourceProjectId?: string;
        };
      };
      copiedFiles: string[];
    };
    const targetId = duplicate.project.id;
    createdProjects.push(targetId);
    expect(duplicate.project.id).toBe(targetId);
    expect(duplicate.project.metadata?.defaultGitBranch).toBeUndefined();
    expect(duplicate.project.metadata?.sourceProjectId).toBe(id);
    expect(duplicate.copiedFiles).toContain('index.html');

    expect(existsSync(resolve(projectsRoot, id, '.git'))).toBe(true);
    expect(existsSync(resolve(projectsRoot, id, 'index.html'))).toBe(true);
    expect(existsSync(resolve(projectsRoot, targetId, '.git'))).toBe(false);
    expect(existsSync(resolve(projectsRoot, targetId, 'index.html'))).toBe(true);
    expect(readFileSync(resolve(projectsRoot, targetId, 'index.html'), 'utf8'))
      .toBe('<p>managed output</p>');

    const remoteBranches = await execFileAsync(
      'git',
      ['branch', '--format', '%(refname:short)'],
      { cwd: repositoryUrl, windowsHide: true },
    );
    expect(remoteBranches.stdout).not.toContain(`feature/hd_${targetId}`);
  });
});
