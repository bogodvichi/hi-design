import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  registerTaskTempFiles,
  taskTempFilesManifestPath,
} from '../src/task-temp-files.js';

const execFileAsync = promisify(execFile);

it('merges concurrent registrations into the outer task manifest and preserves reasons', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-temp-files-'));
  const worktree = path.join(root, '.worktree');
  try {
    await mkdir(worktree);
    await Promise.all([
      registerTaskTempFiles(worktree, [{ path: 'configs\\preview.json', reason: 'generated config' }]),
      registerTaskTempFiles(worktree, ['configs/preview.json', 'scripts/start.cjs']),
      ...Array.from({ length: 12 }, (_, index) => (
        registerTaskTempFiles(worktree, [`generated/file-${index}.js`])
      )),
    ]);

    const manifest = JSON.parse(await readFile(taskTempFilesManifestPath(worktree), 'utf8')) as {
      files: Array<string | { path: string; reason?: string }>;
    };
    const entries = new Map(manifest.files.map(entry => (
      typeof entry === 'string'
        ? [entry, undefined]
        : [entry.path, entry.reason]
    )));
    expect(entries.get('configs/preview.json')).toBe('generated config');
    expect(entries.has('scripts/start.cjs')).toBe(true);
    expect([...Array.from({ length: 12 }, (_, index) => `generated/file-${index}.js`)]
      .every(file => entries.has(file))).toBe(true);
    expect(entries.size).toBe(14);
    await expect(stat(path.join(worktree, '.temp.task.files.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects unsafe manifest paths and does not create an empty manifest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-temp-files-safe-'));
  try {
    await registerTaskTempFiles(root, [
      '../escape.js', '/absolute.js', 'C:\\absolute.js', '.env.local',
      '.temp.task.files.json', 'preview-dist/index.html', 'safe\\generated.js',
    ]);
    expect(JSON.parse(await readFile(taskTempFilesManifestPath(root), 'utf8'))).toEqual({
      files: ['safe/generated.js'],
    });

    const emptyRoot = await mkdtemp(path.join(tmpdir(), 'task-temp-files-empty-'));
    try {
      await registerTaskTempFiles(emptyRoot, ['../escape.js', '.temp.task.files.json', 'preview-dist/index.html']);
      await expect(stat(taskTempFilesManifestPath(emptyRoot))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('records files even when they are tracked in a Git repository', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-temp-files-git-'));
  try {
    await execFileAsync('git', ['init', '--initial-branch=main', root]);
    await writeFile(path.join(root, 'tracked.js'), 'export const tracked = true;');
    await execFileAsync('git', ['-C', root, 'add', 'tracked.js']);

    await registerTaskTempFiles(root, ['tracked.js', 'generated.js']);

    expect(JSON.parse(await readFile(taskTempFilesManifestPath(root), 'utf8'))).toEqual({
      files: ['generated.js', 'tracked.js'],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
