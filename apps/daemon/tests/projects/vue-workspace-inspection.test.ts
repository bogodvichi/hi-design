import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { closeDatabase, insertProject, openDatabase, updateProject } from '../../src/db.js';
import { repositoryObjectCachePath } from '../../src/git-cache-paths.js';
import { inspectProjectVueAfterConversation } from '../../src/projects/vue-workspace-inspection.js';

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  closeDatabase();
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
  })));
});

async function git(args: readonly string[], cwd: string): Promise<void> {
  await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
}

async function makeRepository(dataDir: string, vue = true): Promise<string> {
  const remoteDir = path.join(dataDir, 'remote');
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '-b', 'main'], remoteDir);
  await git(['config', 'user.name', 'Test User'], remoteDir);
  await git(['config', 'user.email', 'test@example.com'], remoteDir);
  await writeFile(path.join(remoteDir, 'package.json'), JSON.stringify({
    private: true,
    ...(vue ? { dependencies: { vue: '^3.4.0' } } : {}),
    devDependencies: {
      vite: '^5.0.0',
    },
  }), 'utf8');
  if (vue) {
    await writeFile(path.join(remoteDir, 'vite.config.ts'), 'export default {};\n', 'utf8');
    await git(['add', 'package.json', 'vite.config.ts'], remoteDir);
  } else {
    await git(['add', 'package.json'], remoteDir);
  }
  await git(['commit', '-m', 'initial'], remoteDir);
  // Inspection reads an already fetched object cache and never clones the branch.
  const cachePath = repositoryObjectCachePath(dataDir, remoteDir);
  await mkdir(path.dirname(cachePath), { recursive: true });
  await git(['clone', '--bare', remoteDir, cachePath], dataDir);
  return remoteDir;
}

async function makeProjectFixture(kind: 'vue' | 'other') {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'od-vue-shared-context-'));
  roots.push(dataDir);
  const repositoryUrl = kind === 'vue'
    ? await makeRepository(dataDir, true)
    : await makeRepository(dataDir, false);
  const db = openDatabase(dataDir, { dataDir });
  const projectId = `vue-shared-context-${kind}`;
  const projectsRoot = path.join(dataDir, 'projects');
  const projectRoot = path.join(projectsRoot, projectId);
  await mkdir(projectRoot, { recursive: true });
  insertProject(db, {
    id: projectId,
    name: `Vue shared context ${kind}`,
    metadata: {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch: 'main',
        worktreeState: 'pending',
      },
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return {
    db,
    dataDir,
    projectRoot,
    projectsRoot,
    projectId,
    repositoryUrl,
  };
}

async function makeLocalProjectFixture(kind: 'vue' | 'other') {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'od-vue-local-inspection-'));
  roots.push(dataDir);
  const db = openDatabase(dataDir, { dataDir });
  const projectId = `vue-local-${kind}`;
  const projectsRoot = path.join(dataDir, 'projects');
  const projectRoot = path.join(projectsRoot, projectId);
  await mkdir(projectRoot, { recursive: true });
  insertProject(db, {
    id: projectId,
    name: `Vue local ${kind}`,
    metadata: { kind: 'prototype' },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return {
    db,
    dataDir,
    projectRoot,
    projectsRoot,
    projectId,
  };
}

async function writeVueProject(root: string): Promise<void> {
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    private: true,
    dependencies: { vue: '^3.4.0' },
  }), 'utf8');
  await writeFile(path.join(root, 'vite.config.ts'), 'export default {};\n', 'utf8');
}

describe('inspectProjectVueAfterConversation', () => {
  it('rechecks a legacy Vue classification that may have come from staged dependencies', async () => {
    const fixture = await makeLocalProjectFixture('other');
    await mkdir(path.join(fixture.projectRoot, '.od-resources', 'demo'), { recursive: true });
    await writeVueProject(path.join(fixture.projectRoot, '.od-resources', 'demo'));
    updateProject(fixture.db, fixture.projectId, { metadata: {
      kind: 'prototype', framework: 'vue', vueArtifactCheck: { status: 'confirmed', source: 'daemon' },
      runtimeDependencies: [{ root: '.od-resources/demo', id: 'demo', digest: 'a'.repeat(64), files: [], boundAt: new Date().toISOString() }],
    } });
    const result = await inspectProjectVueAfterConversation(fixture);
    expect(result?.detection.framework).toBe('other');
  });

  it('classifies a pending Git-backed project without attaching task Git', async () => {
    const fixture = await makeProjectFixture('vue');
    const inspected = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });

    expect(inspected?.detection).toMatchObject({
      framework: 'vue',
      status: 'confirmed',
    });
    expect(inspected?.project.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: {
        status: 'confirmed',
      },
    });
    await expect(stat(path.join(fixture.dataDir, 'git-object-cache'))).resolves.toBeTruthy();
    await expect(stat(path.join(fixture.dataDir, 'git-context-cache'))).resolves.toBeTruthy();
    await expect(stat(path.join(fixture.projectRoot, '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 120_000);

  it('classifies a repository without Vue evidence as not applicable', async () => {
    const fixture = await makeProjectFixture('other');
    const inspected = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });

    expect(inspected?.detection).toMatchObject({
      framework: 'other',
      status: 'not-applicable',
    });
    await expect(stat(path.join(fixture.projectRoot, '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 120_000);

  it('skips a project whose Vue classification is already complete', async () => {
    const fixture = await makeProjectFixture('vue');
    await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });
    const skipped = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });

    expect(skipped).toBeNull();
  }, 120_000);

  it('classifies a non-Git task directory directly', async () => {
    const fixture = await makeLocalProjectFixture('vue');
    await writeVueProject(fixture.projectRoot);
    const inspected = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });

    expect(inspected?.detection).toMatchObject({
      framework: 'vue',
      status: 'confirmed',
    });
    expect(inspected?.project.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: {
        status: 'confirmed',
      },
    });
    await expect(stat(path.join(fixture.projectRoot, '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('classifies an empty non-Git task directory as not applicable', async () => {
    const fixture = await makeLocalProjectFixture('other');
    const inspected = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });

    expect(inspected?.detection).toMatchObject({
      framework: 'other',
      status: 'not-applicable',
    });
  });

  it('re-inspects a non-Git task after a Vue skeleton is generated', async () => {
    const fixture = await makeLocalProjectFixture('other');
    const first = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });
    expect(first?.detection).toMatchObject({
      framework: 'other',
      status: 'not-applicable',
    });

    await writeVueProject(fixture.projectRoot);
    const second = await inspectProjectVueAfterConversation({
      db: fixture.db,
      projectId: fixture.projectId,
      dataDir: fixture.dataDir,
      projectsRoot: fixture.projectsRoot,
      projectRoot: fixture.projectRoot,
    });
    expect(second?.detection).toMatchObject({
      framework: 'vue',
      status: 'confirmed',
    });
  });
});
