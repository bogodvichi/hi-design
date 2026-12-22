import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { closeDatabase, insertProject, openDatabase } from '../../src/db.js';
import { gitContextRunnerPath } from '../../src/git-cache-paths.js';
import { prepareProjectGitWorktree } from '../../src/git-workspace.js';
import { inspectProjectVueArtifacts } from '../../src/projects/vue-artifact.js';
import {
  readVueRepositoryCache,
  vueRepositoryCachePath,
  writeVueRepositoryCache,
} from '../../src/projects/vue-repository-cache.js';

const roots: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  closeDatabase();
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function makeRepositoryRemote(
  root: string,
  packageJson: Record<string, unknown>,
): Promise<string> {
  const seedDir = path.join(root, 'seed');
  const remoteDir = path.join(root, 'remote.git');
  await mkdir(seedDir, { recursive: true });
  await git(['init', '-b', 'main'], seedDir);
  await git(['config', 'user.name', 'Test User'], seedDir);
  await git(['config', 'user.email', 'test@example.com'], seedDir);
  await writeFile(
    path.join(seedDir, 'package.json'),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    'utf8',
  );
  await git(['add', 'package.json'], seedDir);
  await git(['commit', '-m', 'add package'], seedDir);
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '--bare', '-b', 'main', remoteDir], root);
  await git(['remote', 'add', 'origin', remoteDir], seedDir);
  await git(['push', 'origin', 'main:refs/heads/main'], seedDir);
  return remoteDir;
}

function insertGitProject(
  root: string,
  projectId: string,
  repositoryUrl: string,
): ReturnType<typeof openDatabase> {
  const db = openDatabase(root, { dataDir: root });
  insertProject(db, {
    id: projectId,
    name: 'Vue object cache task',
    metadata: {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch: 'main',
        worktreeState: 'active',
      },
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return db;
}

it('reads a classification cached with the legacy full-length keys', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'od-vue-repo-cache-legacy-'));
  roots.push(root);
  const repositoryUrl = 'https://example.com/team/legacy.git';
  const branch = 'main';
  const repositoryKey = createHash('sha256')
    .update(repositoryUrl.replace(/\.git$/iu, ''))
    .digest('hex');
  const branchKey = createHash('sha256').update(branch).digest('hex');
  const legacyPath = path.join(
    root, 'git-context-cache', repositoryKey, `${branchKey}.vue-classification.json`,
  );
  await mkdir(path.dirname(legacyPath), { recursive: true });
  await writeFile(legacyPath, JSON.stringify({
    version: 1,
    repositoryUrl: repositoryUrl.replace(/\.git$/iu, ''),
    branch,
    framework: 'vue',
    status: 'confirmed',
    checkedAt: Date.now(),
  }));

  await expect(readVueRepositoryCache({ dataDir: root, repositoryUrl, branch }))
    .resolves.toMatchObject({ framework: 'vue', status: 'confirmed' });
  expect(vueRepositoryCachePath({ dataDir: root, repositoryUrl, branch }))
    .not.toBe(legacyPath);
});

describe('Vue repository classification cache', () => {
  it('reuses a complete repository classification without scanning', async () => {
    const root = path.join(tmpdir(), `od-vue-repo-cache-${Date.now()}`);
    await mkdir(root, {
      recursive: true,
    });
    roots.push(root);
    const db = openDatabase(root, { dataDir: root });
    const projectId = 'vue-repository-cache-task';
    const repositoryUrl = 'https://example.com/team/repo.git';
    const branch = 'main';
    const projectRoot = path.join(root, 'projects', projectId);
    await mkdir(projectRoot, { recursive: true });
    insertProject(db, {
      id: projectId,
      name: 'Vue repository cache task',
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl,
          branch,
          worktreeState: 'pending',
        },
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    await writeVueRepositoryCache(
      { dataDir: root, repositoryUrl, branch },
      { framework: 'vue', status: 'confirmed', scanComplete: true },
    );

    const inspected = await inspectProjectVueArtifacts({
      db,
      projectId,
      projectRoot,
      repositoryUrl,
      branch,
      dataDir: root,
      gitBacked: true,
    });

    expect(inspected.detection).toMatchObject({
      framework: 'vue',
      status: 'confirmed',
    });
    expect(inspected.project.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: {
        status: 'confirmed',
        source: 'repository-cache',
      },
    });
    expect(vueRepositoryCachePath({ dataDir: root, repositoryUrl, branch }))
      .toContain(path.join('git-context-cache'));
  });

  it('classifies Vue from the object cache without creating a runner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-object-cache-'));
    roots.push(root);
    const repositoryUrl = await makeRepositoryRemote(root, {
      dependencies: { vue: '^3.5.0' },
    });
    const projectId = 'vue-object-cache-task';
    const db = insertGitProject(root, projectId, repositoryUrl);
    const prepared = await prepareProjectGitWorktree({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: { repositoryUrl, branch: 'main' },
      },
      projectId,
      projectsRoot: path.join(root, 'projects'),
      dataDir: root,
    });
    if (!prepared) throw new Error('task worktree was not prepared');

    const inspected = await inspectProjectVueArtifacts({
      db,
      projectId,
      projectRoot: prepared.worktreeRoot,
      repositoryUrl,
      branch: 'main',
      dataDir: root,
      gitBacked: true,
      force: true,
    });

    expect(inspected.detection).toMatchObject({
      framework: 'vue',
      status: 'confirmed',
    });
    await expect(stat(path.join(prepared.worktreeRoot, 'package.json'))).rejects.toThrow();
    await expect(stat(gitContextRunnerPath(
      root,
      repositoryUrl,
      'main',
      projectId,
    ))).rejects.toThrow();
  });

  it('lets a task package.json override the repository package.json', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-object-overlay-'));
    roots.push(root);
    const repositoryUrl = await makeRepositoryRemote(root, {
      dependencies: { vue: '^3.5.0' },
    });
    const projectId = 'vue-object-overlay-task';
    const db = insertGitProject(root, projectId, repositoryUrl);
    const prepared = await prepareProjectGitWorktree({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: { repositoryUrl, branch: 'main' },
      },
      projectId,
      projectsRoot: path.join(root, 'projects'),
      dataDir: root,
    });
    if (!prepared) throw new Error('task worktree was not prepared');
    await writeFile(
      path.join(prepared.worktreeRoot, 'package.json'),
      `${JSON.stringify({ dependencies: { react: '^19.0.0' } }, null, 2)}\n`,
      'utf8',
    );

    const inspected = await inspectProjectVueArtifacts({
      db,
      projectId,
      projectRoot: prepared.worktreeRoot,
      repositoryUrl,
      branch: 'main',
      dataDir: root,
      gitBacked: true,
      force: true,
    });

    expect(inspected.detection).toMatchObject({
      framework: 'other',
      status: 'not-applicable',
      scanComplete: true,
    });
  });

  it('stays pending when a Git-backed task has no object cache', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-object-missing-'));
    roots.push(root);
    const repositoryUrl = 'https://example.com/team/missing.git';
    const projectId = 'vue-object-missing-task';
    const db = insertGitProject(root, projectId, repositoryUrl);
    const projectRoot = path.join(root, 'projects', projectId, '.worktree');
    await mkdir(projectRoot, { recursive: true });

    const inspected = await inspectProjectVueArtifacts({
      db,
      projectId,
      projectRoot,
      repositoryUrl,
      branch: 'main',
      dataDir: root,
      gitBacked: true,
      force: true,
    });

    expect(inspected.detection).toMatchObject({
      framework: null,
      status: 'pending',
      scanComplete: false,
    });
    expect(inspected.project.metadata).toMatchObject({
      vueArtifactCheck: { status: 'pending' },
    });
  });
});
