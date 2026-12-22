import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { repositoryObjectCachePath } from '../../src/git-cache-paths.js';
import {
  listGitObjectTree,
  readGitObjectBlob,
  resolveGitObjectContext,
} from '../../src/services/git-object-context.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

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
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-object-context-'));
  temporaryRoots.push(root);
  const repositoryUrl = path.join(root, 'repository');
  const dataDir = path.join(root, 'data');
  await mkdir(repositoryUrl, { recursive: true });
  await git(['init', '-b', 'main'], repositoryUrl);
  await git(['config', 'user.name', 'Test User'], repositoryUrl);
  await git(['config', 'user.email', 'test@example.com'], repositoryUrl);
  await writeFile(path.join(repositoryUrl, 'index.html'), '<h1>repository</h1>\n', 'utf8');
  await writeFile(path.join(repositoryUrl, 'assets', 'app.js'), 'export default 1;\n', 'utf8')
    .catch(async () => {
      await mkdir(path.join(repositoryUrl, 'assets'), { recursive: true });
      await writeFile(path.join(repositoryUrl, 'assets', 'app.js'), 'export default 1;\n', 'utf8');
    });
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

describe('git object context', () => {
  it('pins a committed tree and reads blobs without materializing a checkout', async () => {
    const fixture = await makeRepository();
    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    expect(context.revision).toBe(await git(['rev-parse', 'refs/heads/main'], fixture.cachePath));

    const tree = await listGitObjectTree(context);
    expect(tree.map(entry => entry.path)).toEqual(['assets/app.js', 'index.html']);
    expect(tree.find(entry => entry.path === 'index.html')).toMatchObject({ mode: '100644' });
    expect((await readGitObjectBlob(context, tree.find(entry => entry.path === 'index.html')!.oid))
      .toString('utf8')).toBe('<h1>repository</h1>\n');

    // A later ref move cannot change an already resolved read-only context.
    await writeFile(path.join(fixture.repositoryUrl, 'index.html'), '<h1>new</h1>\n', 'utf8');
    await git(['add', 'index.html'], fixture.repositoryUrl);
    await git(['commit', '-m', 'new page'], fixture.repositoryUrl);
    await git(['fetch', 'origin', '+refs/heads/main:refs/heads/main'], fixture.cachePath);
    expect((await listGitObjectTree(context)).map(entry => entry.path))
      .toEqual(['assets/app.js', 'index.html']);
    expect((await readGitObjectBlob(context, tree.find(entry => entry.path === 'index.html')!.oid))
      .toString('utf8')).toBe('<h1>repository</h1>\n');
  });

  it('never writes context refs while resolving a revision', async () => {
    const fixture = await makeRepository();
    await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    await expect(git(['rev-parse', '--verify', 'refs/od/context-base/main'], fixture.cachePath))
      .rejects.toThrow();
  });

  it('uses a newer tracking ref only when the local ref is its recorded base', async () => {
    const fixture = await makeRepository();
    const local = await git(['rev-parse', 'refs/heads/main'], fixture.cachePath);
    await writeFile(path.join(fixture.repositoryUrl, 'next.html'), '<h1>next</h1>\n', 'utf8');
    await git(['add', 'next.html'], fixture.repositoryUrl);
    await git(['commit', '-m', 'next page'], fixture.repositoryUrl);
    const tracking = await git(['rev-parse', 'HEAD'], fixture.repositoryUrl);
    await git(['fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main'], fixture.cachePath);

    await expect(resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    })).resolves.toMatchObject({ revision: local });

    await git(['update-ref', 'refs/od/context-base/main', local], fixture.cachePath);
    await expect(resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    })).resolves.toMatchObject({ revision: tracking });
  });

  it('skips symlink and gitlink entries', async () => {
    const fixture = await makeRepository();
    const repositoryRoot = fixture.repositoryUrl;
    const commit = await git(['rev-parse', 'HEAD'], repositoryRoot);
    const linkTarget = path.join(repositoryRoot, '.link-target');
    await writeFile(linkTarget, 'index.html', 'utf8');
    const linkOid = await git(['hash-object', '-w', linkTarget], repositoryRoot);
    await rm(linkTarget);
    await git(['update-index', '--add', '--cacheinfo', `120000,${linkOid},linked.html`], repositoryRoot);
    await git(['update-index', '--add', '--cacheinfo', `160000,${commit},modules/library`], repositoryRoot);
    await git(['commit', '-m', 'special entries'], repositoryRoot);
    await git(['fetch', 'origin', '+refs/heads/main:refs/heads/main'], fixture.cachePath);

    const context = await resolveGitObjectContext({
      dataDir: fixture.dataDir,
      repositoryUrl: fixture.repositoryUrl,
      branch: 'main',
    });
    expect((await listGitObjectTree(context)).map(entry => entry.path))
      .toEqual(['assets/app.js', 'index.html']);
  });
});
