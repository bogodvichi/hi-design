import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { listFiles, listProjectFolders } from '../src/projects.js';
import { readTaskTempFilePaths } from '../src/task-temp-files.js';

const tempRoots: string[] = [];

async function makeProjectsRoot() {
  const root = await mkdtemp(path.join(tmpdir(), 'od-project-files-'));
  tempRoots.push(root);
  return path.join(root, 'projects');
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('listFiles', () => {
  it('lists business files normally while keeping staged Skill resources hidden', async () => {
    const projectsRoot = await makeProjectsRoot();
    const dir = path.join(projectsRoot, 'task-files');
    await mkdir(path.join(dir, '.od-skills/demo'), { recursive: true });
    await writeFile(path.join(dir, '.od-skills/demo/SKILL.md'), '# Skill');
    await writeFile(path.join(dir, '.od-skills/demo/runtime.js'), 'export {};');
    await writeFile(path.join(dir, 'package.json'), '{"scripts":{"build":"vite build"}}');
    await writeFile(path.join(dir, 'index.html'), '<script type="module" src="main.js"></script>');
    await writeFile(path.join(dir, 'main.js'), 'export {};');
    const files = await listFiles(projectsRoot, 'task-files');
    expect(files.map((file) => file.name).sort()).toEqual(['index.html', 'main.js', 'package.json']);
  });

  it('includes the absolute local path for each visible project file', async () => {
    const projectsRoot = await makeProjectsRoot();
    const projectId = 'project-1';
    const projectDir = path.join(projectsRoot, projectId);
    const filePath = path.join(projectDir, 'alpha.html');
    await mkdir(projectDir, { recursive: true });
    await writeFile(filePath, '<!doctype html>');

    const files = await listFiles(projectsRoot, projectId);

    expect(files).toEqual([
      expect.objectContaining({
        name: 'alpha.html',
        path: 'alpha.html',
        localPath: filePath,
      }),
    ]);
  });

  it('hides helper files declared outside a nested worktree while keeping preview-dist visible', async () => {
    const projectsRoot = await makeProjectsRoot();
    const projectId = 'git-task';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(path.join(worktreeRoot, 'preview-dist'), { recursive: true });
    await mkdir(path.join(worktreeRoot, 'only-temp'), { recursive: true });
    await mkdir(path.join(worktreeRoot, 'mixed'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'preview-dist/index.html'), '<html></html>');
    await writeFile(path.join(worktreeRoot, 'preview.config.json'), '{"static":true}');
    await writeFile(path.join(worktreeRoot, 'only-temp', 'helper.json'), '{}');
    await writeFile(path.join(worktreeRoot, 'mixed', 'helper.json'), '{}');
    await writeFile(path.join(worktreeRoot, 'mixed', 'page.html'), '<html></html>');
    await writeFile(path.join(outerRoot, '.temp.task.files.json'), JSON.stringify({
      files: [
        'preview.config.json',
        'only-temp\\helper.json',
        'mixed\\helper.json',
        'preview-dist/index.html',
      ],
    }));

    const metadata = {
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/repo.git',
        branch: 'main',
        worktreeState: 'active',
      },
    };
    const files = await listFiles(projectsRoot, projectId, { metadata });
    expect(files.map((file) => file.name).sort()).toEqual(['mixed/page.html', 'preview-dist/index.html']);

    const folders = await listProjectFolders(projectsRoot, projectId, {
      metadata,
      hideDisplaylessFolders: true,
    });
    expect(folders.map((folder) => folder.name).sort()).toEqual(['mixed', 'preview-dist']);
  });

  it('rejects unsafe and preview-dist entries while normalizing helper paths', async () => {
    const projectsRoot = await makeProjectsRoot();
    const projectId = 'manifest-task';
    const projectRoot = path.join(projectsRoot, projectId);
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'helper.json'), '{}');
    await writeFile(path.join(projectRoot, 'page.html'), '<html></html>');
    await writeFile(path.join(projectRoot, '.temp.task.files.json'), JSON.stringify({
      files: [
        'helper.json',
        'helper\\helper.json',
        { path: 'preview-dist/index.html' },
        '../outside.json',
        '/absolute.json',
        '.temp.task.files.json',
        42,
      ],
    }));

    const paths = await readTaskTempFilePaths(projectRoot);
    expect([...paths].sort()).toEqual(['helper.json', 'helper/helper.json']);
    const files = await listFiles(projectsRoot, projectId);
    expect(files.map((file) => file.name).sort()).toEqual(['page.html']);
  });
});
