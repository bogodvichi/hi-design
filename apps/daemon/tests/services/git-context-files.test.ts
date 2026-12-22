import { createHash } from 'node:crypto';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  GitContextTaskPathError,
  gitContextFileRevision,
  resolveGitContextTaskFile,
  writeGitContextFilePair,
  writeGitContextTaskFile,
  type GitContextFileOperations,
} from '../../src/services/git-context-files.js';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-context-files-'));
  temporaryRoots.push(root);
  return root;
}

async function createPairFixture(): Promise<{
  runnerFile: string;
  taskFile: string;
  runnerDirectory: string;
  taskDirectory: string;
}> {
  const root = await temporaryRoot();
  const runnerDirectory = path.join(root, 'runner', 'pages');
  const taskDirectory = path.join(root, 'task', 'pages');
  await mkdir(runnerDirectory, { recursive: true });
  await mkdir(taskDirectory, { recursive: true });
  const runnerFile = path.join(runnerDirectory, 'index.html');
  const taskFile = path.join(taskDirectory, 'index.html');
  await writeFile(runnerFile, '<h1>old runner</h1>\n', 'utf8');
  await writeFile(taskFile, '<h1>old task</h1>\n', 'utf8');
  return { runnerFile, taskFile, runnerDirectory, taskDirectory };
}

function fileOperations(overrides: Partial<GitContextFileOperations> = {}): GitContextFileOperations {
  return {
    readFile: file => readFile(file),
    writeFile: (file, content) => writeFile(file, content),
    rename: (from, to) => rename(from, to),
    link: (from, to) => link(from, to),
    remove: file => rm(file, { force: true }),
    ...overrides,
  };
}

async function expectNoTemporaryFiles(directory: string): Promise<void> {
  const entries = await readdir(directory);
  expect(entries.filter(entry => entry.includes('.od-git-context-'))).toEqual([]);
}

describe('git context task paths', () => {
  it('creates verified task parents and resolves a regular task file', async () => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    await mkdir(taskRoot);

    const target = await resolveGitContextTaskFile(taskRoot, 'nested/pages/index.html');

    expect(target).toBe(path.join(
      await realpath(path.join(taskRoot, 'nested', 'pages')),
      'index.html',
    ));
    await expect(readFile(target, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a parent junction that redirects outside the task root', async () => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    const outside = path.join(root, 'outside');
    await mkdir(taskRoot);
    await mkdir(outside);
    await symlink(
      outside,
      path.join(taskRoot, 'pages'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    await expect(
      resolveGitContextTaskFile(taskRoot, 'pages/index.html'),
    ).rejects.toBeInstanceOf(GitContextTaskPathError);
  });

  // Windows requires a separate privilege for file symlinks. Directory
  // junctions above exercise the same containment boundary without it.
  it.skipIf(process.platform === 'win32')('rejects an existing task file symlink', async () => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    const outside = path.join(root, 'outside');
    await mkdir(path.join(taskRoot, 'pages'), { recursive: true });
    await mkdir(outside);
    const outsideFile = path.join(outside, 'index.html');
    await writeFile(outsideFile, '<h1>outside</h1>\n', 'utf8');
    await symlink(outsideFile, path.join(taskRoot, 'pages', 'index.html'));

    await expect(
      resolveGitContextTaskFile(taskRoot, 'pages/index.html'),
    ).rejects.toMatchObject({
      code: 'GIT_CONTEXT_TASK_PATH_INVALID',
      message: 'task file cannot be a symbolic link',
    });
  });

  it.each([
    '../index.html',
    'pages\\index.html',
    'C:/pages/index.html',
    'pages/../index.html',
  ])('rejects an unsafe relative task path %s', async (relativePath) => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    await mkdir(taskRoot);

    await expect(resolveGitContextTaskFile(taskRoot, relativePath)).rejects.toMatchObject({
      code: 'GIT_CONTEXT_TASK_PATH_INVALID',
    });
  });
});

describe('git context file revisions', () => {
  it('returns the SHA-256 revision of the exact bytes', () => {
    const content = Buffer.from('<h1>revision</h1>\n', 'utf8');

    expect(gitContextFileRevision(content)).toBe(
      createHash('sha256').update(content).digest('hex'),
    );
  });
});

describe('git context task-only writes', () => {
  it('materializes one task file without a runner copy', async () => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    await mkdir(path.join(taskRoot, 'pages'), { recursive: true });
    const taskFile = path.join(taskRoot, 'pages', 'index.html');
    const content = Buffer.from('<h1>edited without a runner</h1>\n', 'utf8');

    const result = await writeGitContextTaskFile({ taskFile, content });

    expect(result).toMatchObject({
      taskFile,
      revision: gitContextFileRevision(content),
      size: content.byteLength,
    });
    expect(await readFile(taskFile, 'utf8')).toBe(content.toString('utf8'));
    await expectNoTemporaryFiles(path.dirname(taskFile));
  });

  it('atomically refuses to replace an existing task file', async () => {
    const root = await temporaryRoot();
    const taskRoot = path.join(root, 'task');
    await mkdir(taskRoot);
    const taskFile = path.join(taskRoot, 'index.html');
    await writeFile(taskFile, '<h1>task-owned</h1>\n', 'utf8');

    await expect(writeGitContextTaskFile({
      taskFile,
      content: Buffer.from('<h1>repository overwrite</h1>\n', 'utf8'),
      mustNotExist: true,
    })).rejects.toMatchObject({ code: 'EEXIST' });

    expect(await readFile(taskFile, 'utf8')).toBe('<h1>task-owned</h1>\n');
    await expectNoTemporaryFiles(taskRoot);
  });
});

describe('git context paired writes', () => {
  it('atomically stores the same bytes in runner and task files', async () => {
    const fixture = await createPairFixture();
    const content = Buffer.from('<h1>edited</h1>\n', 'utf8');

    const result = await writeGitContextFilePair({ ...fixture, content });

    expect(result).toMatchObject({
      runnerFile: fixture.runnerFile,
      taskFile: fixture.taskFile,
      revision: gitContextFileRevision(content),
      size: content.byteLength,
    });
    expect(await readFile(fixture.runnerFile, 'utf8')).toBe(content.toString('utf8'));
    expect(await readFile(fixture.taskFile, 'utf8')).toBe(content.toString('utf8'));
    await expectNoTemporaryFiles(fixture.runnerDirectory);
    await expectNoTemporaryFiles(fixture.taskDirectory);
  });

  it('restores the runner when replacing the task file fails', async () => {
    const fixture = await createPairFixture();
    const content = Buffer.from('<h1>must roll back</h1>\n', 'utf8');
    const operations = fileOperations({
      rename: async (from, to) => {
        if (to === fixture.taskFile) throw new Error('task rename failed');
        await rename(from, to);
      },
    });

    await expect(writeGitContextFilePair({
      ...fixture,
      content,
      operations,
    })).rejects.toThrow('task rename failed');

    expect(await readFile(fixture.runnerFile, 'utf8')).toBe('<h1>old runner</h1>\n');
    expect(await readFile(fixture.taskFile, 'utf8')).toBe('<h1>old task</h1>\n');
    await expectNoTemporaryFiles(fixture.runnerDirectory);
    await expectNoTemporaryFiles(fixture.taskDirectory);
  });

  it('uses the direct restore fallback when atomic rollback also fails', async () => {
    const fixture = await createPairFixture();
    const content = Buffer.from('<h1>must still roll back</h1>\n', 'utf8');
    let runnerRenames = 0;
    const operations = fileOperations({
      rename: async (from, to) => {
        if (to === fixture.taskFile) throw new Error('task rename failed');
        if (to === fixture.runnerFile) {
          runnerRenames += 1;
          if (runnerRenames === 2) throw new Error('runner rollback failed');
        }
        await rename(from, to);
      },
    });

    await expect(writeGitContextFilePair({
      ...fixture,
      content,
      operations,
    })).rejects.toBeInstanceOf(AggregateError);

    expect(await readFile(fixture.runnerFile, 'utf8')).toBe('<h1>old runner</h1>\n');
    expect(await readFile(fixture.taskFile, 'utf8')).toBe('<h1>old task</h1>\n');
    await expectNoTemporaryFiles(fixture.runnerDirectory);
    await expectNoTemporaryFiles(fixture.taskDirectory);
  });
});
