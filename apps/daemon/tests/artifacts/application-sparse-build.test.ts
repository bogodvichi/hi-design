import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { prepareApplicationBuild } from '../../src/artifacts/application-build.js';

it('builds sparse Git imports in isolation without restoring deleted, hidden or unrelated files', async () => {
  const taskRoot = await mkdtemp(path.join(tmpdir(), 'od-sparse-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: taskRoot, encoding: 'utf8' });
    git('init', '-q');
    const app = path.join(taskRoot, 'demo');
    await mkdir(path.join(app, 'src'), { recursive: true });
    const hidden = ['page.css', 'Person.vue', 'data.js', 'unrelated.js', '.env'].map(file => 'demo/src/' + file);
    for (const file of [...hidden, 'demo/src/deleted.js']) await writeFile(path.join(taskRoot, file), file);
    await writeFile(path.join(app, 'src/Person.vue'), '<script setup>import "./data.js"</script>');
    git('add', '-f', '.');
    git('update-index', '--skip-worktree', ...hidden);
    for (const file of [...hidden, 'demo/src/deleted.js']) await rm(path.join(taskRoot, file));
    await writeFile(path.join(app, 'index.html'), '<script type="module" src="./src/main.js"></script>');
    await writeFile(path.join(app, 'src/main.js'), `import './page.css'; import('./Person.vue'); import './deleted.js'; import './.env'; // import './unrelated.js'`);
    const build = vi.fn(async ({ cwd, outDir }: { cwd: string; outDir: string }) => {
      expect(cwd).not.toBe(app);
      expect((await readdir(path.join(cwd, 'src'))).sort()).toEqual(['Person.vue', 'data.js', 'main.js', 'page.css']);
      await writeFile(path.join(outDir, 'index.html'), await readFile(path.join(cwd, 'src/page.css')));
    });
    const input = { taskRoot, appRoot: 'demo', entry: 'index.html', dependencies: [], build, sparseGit: true };
    const before = git('ls-files', '-t', '--stage');
    await expect(prepareApplicationBuild({ ...input, allowCompile: false })).rejects.toMatchObject({ code: 'PREVIEW_BUILD_REQUIRED' });
    const first = await prepareApplicationBuild(input);
    expect(first.html).toBe('demo/src/page.css');
    expect((await prepareApplicationBuild({ ...input, allowCompile: false })).root).toBe(first.root);
    expect(build).toHaveBeenCalledTimes(1);
    expect(git('ls-files', '-t', '--stage')).toBe(before);
    expect(await readdir(path.join(app, 'src'))).toEqual(['main.js']);
    expect(await readdir(path.join(app, '.od-preview'))).toEqual([path.basename(first.root)]);
    const oid = git('hash-object', '-w', 'demo/src/main.js').trim();
    git('update-index', '--cacheinfo', '100644,' + oid + ',demo/src/page.css');
    git('update-index', '--skip-worktree', 'demo/src/page.css');
    expect((await prepareApplicationBuild(input)).root).not.toBe(first.root);
    await writeFile(path.join(app, 'src/page.css'), 'local');
    expect((await prepareApplicationBuild(input)).html).toBe('local');
  } finally { await rm(taskRoot, { recursive: true, force: true }); }
}, 30_000);
