import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
  await writeFile(resolve(seedDir, 'README.md'), content, 'utf8');
  await git(['add', 'README.md'], seedDir);
  await git(['commit', '-m', `branch ${branch}`], seedDir);
  await git(['push', 'origin', `${branch}:refs/heads/${branch}`], seedDir);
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

    await mkdir(seedDir, { recursive: true });
    await git(['init', '-b', 'main'], seedDir);
    await git(['config', 'user.name', 'Test User'], seedDir);
    await git(['config', 'user.email', 'test@example.com'], seedDir);
    await writeFile(resolve(seedDir, 'README.md'), 'main\n', 'utf8');
    await git(['add', 'README.md'], seedDir);
    await git(['commit', '-m', 'initial'], seedDir);
    await mkdir(remoteDir, { recursive: true });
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

  it('creates a worktree for a branch selected before the first message', async () => {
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

    const projectDir = resolve(projectsRoot, id, '.hidesign', id);
    const branch = await execFileAsync(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: projectDir, windowsHide: true },
    );
    expect(branch.stdout.trim()).toBe(`hidesign/${id}`);
    expect((await execFileAsync(
      'git',
      ['rev-parse', '--git-dir'],
      { cwd: projectDir, windowsHide: true },
    )).stdout.trim()).toContain('git-cache');
  });

  it('materializes a branch selected after blank task creation', async () => {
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

    const projectDir = resolve(projectsRoot, id, '.hidesign', id);
    const branch = await execFileAsync(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: projectDir, windowsHide: true },
    );
    expect(branch.stdout.trim()).toBe(`hidesign/${id}`);
    const json = (await patchResponse.json()) as {
      project: { metadata?: { defaultGitBranch?: { branch?: string } } };
    };
    expect(json.project.metadata?.defaultGitBranch?.branch).toBe('feature/patched');
  });

  it('does not persist metadata when worktree preparation fails', async () => {
    const id = `git-worktree-invalid-${randomUUID()}`;
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Git worktree invalid',
        metadata: {
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl,
            branch: '..',
            gitRefId,
          },
        },
      }),
    });
    expect(response.status).toBe(400);
    const missing = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(id)}`);
    expect(missing.status).toBe(404);
  });
});
