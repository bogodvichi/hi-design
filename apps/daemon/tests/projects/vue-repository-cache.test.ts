import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { closeDatabase, insertProject, openDatabase } from '../../src/db.js';
import { inspectProjectVueArtifacts } from '../../src/projects/vue-artifact.js';
import {
  readVueRepositoryCache,
  vueRepositoryCachePath,
  writeVueRepositoryCache,
} from '../../src/projects/vue-repository-cache.js';

const roots: string[] = [];

afterEach(async () => {
  closeDatabase();
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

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
});
