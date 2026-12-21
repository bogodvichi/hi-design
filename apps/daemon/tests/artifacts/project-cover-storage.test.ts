import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  PROJECT_COVER_FILE_NAME,
  readProjectCover,
  resolveLegacyProjectCoverPath,
  resolveProjectCoverTempPath,
  resolveProjectCoverWritePath,
  resolveReadableProjectCoverPath,
} from '../../src/artifacts/project-cover-storage.js';
import { listFiles } from '../../src/projects.js';

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-project-cover-storage-'));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('project cover storage', () => {
  it('prefers the outer task cover when a legacy worktree cover also exists', async () => {
    const root = await makeRoot();
    const projectsRoot = path.join(root, 'projects');
    const projectId = 'task';
    const outerCover = resolveProjectCoverWritePath(projectsRoot, projectId);
    const legacyCover = resolveLegacyProjectCoverPath(projectsRoot, projectId);
    await mkdir(path.dirname(legacyCover), { recursive: true });
    await writeFile(outerCover, 'outer');
    await writeFile(legacyCover, 'legacy');

    await expect(readProjectCover(projectsRoot, projectId)).resolves.toEqual({
      path: outerCover,
      buffer: Buffer.from('outer'),
    });
    await expect(resolveReadableProjectCoverPath(projectsRoot, projectId))
      .resolves.toBe(outerCover);
  });

  it('falls back to a legacy worktree cover only when the outer cover is absent', async () => {
    const root = await makeRoot();
    const projectsRoot = path.join(root, 'projects');
    const projectId = 'task';
    const legacyCover = resolveLegacyProjectCoverPath(projectsRoot, projectId);
    await mkdir(path.dirname(legacyCover), { recursive: true });
    await writeFile(legacyCover, 'legacy');

    await expect(readProjectCover(projectsRoot, projectId)).resolves.toEqual({
      path: legacyCover,
      buffer: Buffer.from('legacy'),
    });
    await expect(resolveReadableProjectCoverPath(projectsRoot, projectId))
      .resolves.toBe(legacyCover);
  });

  it('does not fall back past an empty outer cover', async () => {
    const root = await makeRoot();
    const projectsRoot = path.join(root, 'projects');
    const projectId = 'task';
    const outerCover = resolveProjectCoverWritePath(projectsRoot, projectId);
    const legacyCover = resolveLegacyProjectCoverPath(projectsRoot, projectId);
    await mkdir(path.dirname(legacyCover), { recursive: true });
    await writeFile(outerCover, Buffer.alloc(0));
    await writeFile(legacyCover, 'legacy');

    await expect(readProjectCover(projectsRoot, projectId)).resolves.toEqual({
      path: outerCover,
      buffer: Buffer.alloc(0),
    });
    await expect(resolveReadableProjectCoverPath(projectsRoot, projectId))
      .resolves.toBe(outerCover);
  });

  it('uses an absolute imported task root for cover reads and writes', async () => {
    const root = await makeRoot();
    const projectsRoot = path.join(root, 'projects');
    const importedRoot = path.join(root, 'imported-task');
    const metadata = { baseDir: importedRoot };
    await mkdir(importedRoot, { recursive: true });
    await writeFile(path.join(importedRoot, PROJECT_COVER_FILE_NAME), 'imported');

    expect(resolveProjectCoverWritePath(projectsRoot, 'task', metadata))
      .toBe(path.join(importedRoot, PROJECT_COVER_FILE_NAME));
    expect(resolveProjectCoverTempPath(projectsRoot, 'task', metadata))
      .toBe(path.join(importedRoot, '.cover.tmp.png'));
    await expect(readProjectCover(projectsRoot, 'task', metadata)).resolves.toEqual({
      path: path.join(importedRoot, PROJECT_COVER_FILE_NAME),
      buffer: Buffer.from('imported'),
    });
  });

  it('keeps outer and legacy cover files out of the task file list', async () => {
    const root = await makeRoot();
    const projectsRoot = path.join(root, 'projects');
    const projectId = 'task';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    const metadata = {
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repository.git',
        branch: 'main',
        worktreeState: 'active',
      },
    };
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(outerRoot, PROJECT_COVER_FILE_NAME), 'outer');
    await writeFile(path.join(worktreeRoot, PROJECT_COVER_FILE_NAME), 'legacy');
    await writeFile(path.join(worktreeRoot, 'index.html'), '<h1>page</h1>');

    const files = await listFiles(projectsRoot, projectId, { metadata });

    expect(files.map((file) => file.name)).toEqual(['index.html']);
  });
});
