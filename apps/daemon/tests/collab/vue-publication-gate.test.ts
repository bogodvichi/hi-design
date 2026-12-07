import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { ensureProjectVueClassificationBeforePublication } from '../../src/collab/vue-publication-gate.js';
import { closeDatabase, getProject, insertProject, openDatabase } from '../../src/db.js';

const roots: string[] = [];

afterEach(async () => {
  closeDatabase();
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

const confirmedMetadata = {
  framework: 'vue' as const,
  vueArtifactCheck: {
    status: 'confirmed' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

const notApplicableMetadata = {
  framework: 'other' as const,
  vueArtifactCheck: {
    status: 'not-applicable' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

async function createTask(
  projectId: string,
  metadata: Record<string, unknown>,
): Promise<{ db: ReturnType<typeof openDatabase>; projectsRoot: string }> {
  const root = path.join(tmpdir(), `od-vue-publication-gate-${Date.now()}-${projectId}`);
  roots.push(root);
  const db = openDatabase(root, { dataDir: root });
  const projectsRoot = path.join(root, 'projects');
  await mkdir(path.join(projectsRoot, projectId), { recursive: true });
  insertProject(db, {
    id: projectId,
    name: `Vue publication gate ${projectId}`,
    metadata: { kind: 'prototype', ...metadata },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return { db, projectsRoot };
}

describe('ensureProjectVueClassificationBeforePublication', () => {
  it('does not rescan a project that is already confirmed as Vue', async () => {
    const projectId = 'confirmed-vue';
    const { db, projectsRoot } = await createTask(projectId, confirmedMetadata);

    const result = await ensureProjectVueClassificationBeforePublication({
      db,
      projectId,
      projectsRoot,
      dataDir: path.dirname(projectsRoot),
    });

    expect(result.confirmed).toBe(true);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: { status: 'confirmed', checkedAt: 1 },
    });
  });

  it('reclassifies a not-applicable project after a Vue skeleton appears', async () => {
    const projectId = 'late-vue-skeleton';
    const { db, projectsRoot } = await createTask(projectId, notApplicableMetadata);
    const projectRoot = path.join(projectsRoot, projectId);
    await writeFile(path.join(projectRoot, 'vite.config.ts'), 'export default {}');
    await mkdir(path.join(projectRoot, 'src'), { recursive: true });
    await writeFile(path.join(projectRoot, 'src', 'App.vue'), '<template />');

    const result = await ensureProjectVueClassificationBeforePublication({
      db,
      projectId,
      projectsRoot,
      dataDir: path.dirname(projectsRoot),
    });

    expect(result.confirmed).toBe(true);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: { status: 'confirmed', source: 'daemon' },
    });
  });

  it('classifies an unclassified task directory before publication', async () => {
    const projectId = 'unclassified-vue';
    const { db, projectsRoot } = await createTask(projectId, {});
    await writeFile(
      path.join(projectsRoot, projectId, 'package.json'),
      JSON.stringify({ dependencies: { vue: '^3.0.0' } }),
    );

    const result = await ensureProjectVueClassificationBeforePublication({
      db,
      projectId,
      projectsRoot,
      dataDir: path.dirname(projectsRoot),
    });

    expect(result.confirmed).toBe(true);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: { status: 'confirmed' },
    });
  });

  it('keeps a non-Vue task directory on the unclassified publication path', async () => {
    const projectId = 'plain-task';
    const { db, projectsRoot } = await createTask(projectId, {});
    await writeFile(
      path.join(projectsRoot, projectId, 'index.html'),
      '<h1>Static site</h1>',
    );

    const result = await ensureProjectVueClassificationBeforePublication({
      db,
      projectId,
      projectsRoot,
      dataDir: path.dirname(projectsRoot),
    });

    expect(result.confirmed).toBe(false);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      framework: 'other',
      vueArtifactCheck: { status: 'not-applicable' },
    });
  });

  it('blocks publication when the task tree cannot be scanned completely', async () => {
    const projectId = 'unscannable-task';
    const { db, projectsRoot } = await createTask(projectId, notApplicableMetadata);
    const projectRoot = path.join(projectsRoot, projectId);
    const outside = await mkdtemp(path.join(tmpdir(), 'od-vue-publication-gate-outside-'));
    roots.push(outside);
    await symlink(
      outside,
      path.join(projectRoot, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    await expect(
      ensureProjectVueClassificationBeforePublication({
        db,
        projectId,
        projectsRoot,
        dataDir: path.dirname(projectsRoot),
      }),
    ).rejects.toThrow(/classification is incomplete/);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      vueArtifactCheck: { status: 'unresolved' },
    });
  });

  it('publishes a Vue task that also contains an uninspected symbolic link', async () => {
    const projectId = 'vue-task-with-link';
    const { db, projectsRoot } = await createTask(projectId, {});
    const projectRoot = path.join(projectsRoot, projectId);
    const outside = await mkdtemp(path.join(tmpdir(), 'od-vue-publication-gate-outside-'));
    roots.push(outside);
    await writeFile(path.join(projectRoot, 'vite.config.ts'), 'export default {}');
    await symlink(
      outside,
      path.join(projectRoot, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const result = await ensureProjectVueClassificationBeforePublication({
      db,
      projectId,
      projectsRoot,
      dataDir: path.dirname(projectsRoot),
    });

    expect(result.confirmed).toBe(true);
    expect(getProject(db, projectId)?.metadata).toMatchObject({
      framework: 'vue',
      vueArtifactCheck: { status: 'confirmed' },
    });
  });
});
