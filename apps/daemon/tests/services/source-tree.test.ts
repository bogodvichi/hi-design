import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { repositoryObjectCachePath } from '../../src/git-cache-paths.js';
import { resolveGitObjectContext } from '../../src/services/git-object-context.js';
import {
  fileSystemSourceTree,
  gitObjectSourceTree,
  overlaySourceTree,
  type SourceTree,
} from '../../src/services/source-tree.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

function memorySourceTree(files: ReadonlyMap<string, string>): SourceTree {
  return {
    async list(directory = '') {
      const prefix = directory ? `${directory}/` : '';
      const names = new Map<string, 'file' | 'directory'>();
      for (const filePath of files.keys()) {
        if (!filePath.startsWith(prefix)) continue;
        const remainder = filePath.slice(prefix.length);
        const [name, ...rest] = remainder.split('/');
        if (!name) continue;
        names.set(name, rest.length > 0 ? 'directory' : 'file');
      }
      return [...names].map(([name, kind]) => ({ name, kind }));
    },
    async stat(relativePath: string) {
      const file = files.get(relativePath);
      if (file !== undefined) return { name: path.posix.basename(relativePath), kind: 'file' as const };
      const prefix = `${relativePath}/`;
      return [...files.keys()].some(filePath => filePath.startsWith(prefix))
        ? { name: path.posix.basename(relativePath), kind: 'directory' as const }
        : null;
    },
    async read(relativePath: string) {
      const file = files.get(relativePath);
      return file === undefined ? null : Buffer.from(file, 'utf8');
    },
  };
}

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function makeRepository(): Promise<{
  dataDir: string;
  repositoryUrl: string;
  cachePath: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-source-tree-'));
  temporaryRoots.push(root);
  const repositoryUrl = path.join(root, 'repository');
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(repositoryUrl, 'source'), { recursive: true });
  await git(['init', '-b', 'main'], repositoryUrl);
  await git(['config', 'user.name', 'Test User'], repositoryUrl);
  await git(['config', 'user.email', 'test@example.com'], repositoryUrl);
  await writeFile(path.join(repositoryUrl, 'source', 'package.json'), '{"repository":true}\n', 'utf8');
  await writeFile(path.join(repositoryUrl, 'source', 'index.html'), '<h1>repository</h1>\n', 'utf8');
  await git(['add', '.'], repositoryUrl);
  await git(['commit', '-m', 'initial'], repositoryUrl);

  const cachePath = repositoryObjectCachePath(dataDir, repositoryUrl);
  await mkdir(path.dirname(cachePath), { recursive: true });
  await git(['clone', '--bare', repositoryUrl, cachePath], root);
  return { dataDir, repositoryUrl, cachePath };
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })));
});

describe('source tree', () => {
  it('reads a committed object tree without materializing a checkout', async () => {
    const fixture = await makeRepository();
    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    const tree = await gitObjectSourceTree(context);

    expect(await tree.list('')).toEqual([{ name: 'source', kind: 'directory' }]);
    expect(await tree.list('source')).toEqual([
      { name: 'index.html', kind: 'file' },
      { name: 'package.json', kind: 'file' },
    ]);
    expect(await tree.stat('source/package.json')).toEqual({ name: 'package.json', kind: 'file' });
    expect((await tree.read('source/package.json'))?.toString('utf8')).toBe('{"repository":true}\n');
    expect(await tree.read('source/missing.html')).toBeNull();

    // Reading the object cache must not create the old context checkout or a
    // task runner as a side effect.
    expect((await readdir(fixture.dataDir)).sort()).toEqual(['git-object-cache']);
  });

  it('lets the task directory override the object tree', async () => {
    const fixture = await makeRepository();
    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    const taskRoot = path.join(path.dirname(fixture.repositoryUrl), 'task');
    await mkdir(path.join(taskRoot, 'source'), { recursive: true });
    await writeFile(path.join(taskRoot, 'source', 'package.json'), '{"task":true}\n', 'utf8');
    await writeFile(path.join(taskRoot, 'source', 'task-only.html'), '<h1>task</h1>\n', 'utf8');

    const tree = overlaySourceTree(fileSystemSourceTree(taskRoot), await gitObjectSourceTree(context));
    expect((await tree.list('source')).map(entry => entry.name)).toEqual([
      'index.html',
      'package.json',
      'task-only.html',
    ]);
    expect((await tree.read('source/package.json'))?.toString('utf8')).toBe('{"task":true}\n');
    expect((await tree.read('source/index.html'))?.toString('utf8')).toBe('<h1>repository</h1>\n');
  });

  it('treats equal paths as one path when the filesystem is case-insensitive', async () => {
    const fixture = await makeRepository();
    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    const taskRoot = path.join(path.dirname(fixture.repositoryUrl), 'task');
    await mkdir(path.join(taskRoot, 'SOURCE'), { recursive: true });
    await writeFile(path.join(taskRoot, 'SOURCE', 'PACKAGE.JSON'), '{"task":true}\n', 'utf8');

    const insensitive = overlaySourceTree(
      fileSystemSourceTree(taskRoot),
      await gitObjectSourceTree(context),
      { caseInsensitive: true },
    );
    expect(await insensitive.list('')).toEqual([{ name: 'SOURCE', kind: 'directory' }]);
    expect((await insensitive.list('source')).map(entry => entry.name)).toEqual([
      'PACKAGE.JSON',
      'index.html',
    ]);
    expect((await insensitive.read('source/package.json'))?.toString('utf8')).toBe('{"task":true}\n');

    const sensitive = overlaySourceTree(
      await gitObjectSourceTree(context),
      memorySourceTree(new Map([['SOURCE/PACKAGE.JSON', '{"task":true}\n']])),
      { caseInsensitive: false },
    );
    expect((await sensitive.list('')).map(entry => entry.name).sort()).toEqual(['SOURCE', 'source']);
    expect((await sensitive.read('source/package.json'))?.toString('utf8')).toBe('{"repository":true}\n');
  });

  it('does not fall back to the object tree for an unreadable task-owned path', async () => {
    const fixture = await makeRepository();
    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    const taskRoot = path.join(path.dirname(fixture.repositoryUrl), 'task');
    await mkdir(path.join(taskRoot, 'source'), { recursive: true });
    await writeFile(path.join(taskRoot, 'source', 'package.json'), '', 'utf8');

    const tree = overlaySourceTree(fileSystemSourceTree(taskRoot), await gitObjectSourceTree(context));
    expect((await tree.read('source/package.json'))?.length).toBe(0);
  });
});
