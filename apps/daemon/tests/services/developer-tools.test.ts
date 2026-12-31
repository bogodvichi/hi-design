import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RUN_STOPPED_BUILD_ERROR, type RepresentativePageObservation, type TaskCommandLogScope } from '@open-design/contracts';
import { isProcessAlive } from '@open-design/platform';
import type { SqliteDb } from '../../src/db.js';
import { bindTaskDependency } from '../../src/artifacts/task-dependencies.js';
import { readProjectFile, resolveProjectDir } from '../../src/projects.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { codexRejectedPreviewStart, developmentDependencyFailure, developmentRunIsReady } from '../../src/services/development-run.js';
import { installProjectPnpmDependencies } from '../../src/services/developer-pnpm.js';
import { developerToolsPrompt } from '../../src/prompts/developer-tools.js';
import { renderDevelopmentContract } from '../../src/prompts/development-contract.js';
import { createServer, get } from 'node:http';

it('starts standalone HTML only on request and can restart with authorized runtime assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-preview-'));
  const readResource = vi.fn(async (_id: string, _dir: string, file: string) =>
    file === '.od-resources/demo/app.js' ? { buffer: Buffer.from('export default 1'), mime: 'text/javascript' } : null);
  const service = createDeveloperToolsService(undefined, undefined, undefined, undefined, readResource);
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src=".od-resources/demo/app.js"></script>');
    await mkdir(path.join(root, '.od-process'));
    await writeFile(path.join(root, '.od-process', 'private.txt'), 'private');
    expect((await service.status('c', root)).preview.generation).toBe(0);
    const { status } = await service.preparePreview('c', root);
    expect(status.preview).toMatchObject({ state: 'running', ownership: 'managed', canRestart: true });
    const origin = status.preview.url!;
    expect(await fetch(new URL('.od-resources/demo/app.js', origin)).then(r => r.text())).toBe('export default 1');
    expect((await fetch(new URL('.od-resources/demo/other.js', origin))).status).toBe(404);
    expect((await fetch(new URL('.od-process/private.txt', origin))).status).toBe(404);
    expect(readResource).toHaveBeenCalledWith('c', root, '.od-resources/demo/app.js');
    await service.stop('c', root);
    expect((await service.restart('c', root)).preview.state).toBe('running');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not launch for a prompt-preview whose attempt a fenced Stop already retired', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-preview-stopped-first-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'index.html'), '<p>late preview</p>');
    // The Stop reaches the daemon before the prompt-preview that names the
    // same attempt: nothing exists to stop yet, so the id is remembered.
    expect((await service.stop('c', root, undefined, 'attempt-1')).preview.state).toBe('stopped');
    const late = await service.preparePreview('c', root, undefined, 'attempt-1');
    expect(late.status.preview).toMatchObject({ state: 'stopped', url: null, generation: 0 });
    // A remembered id only retires its own action; a later start is unaffected.
    expect((await service.preparePreview('c', root, undefined, 'attempt-2')).status.preview.state).toBe('running');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('stops a starting preview whose Stop still names the previous instance', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-quick-stop-'));
  const service = createDeveloperToolsService();
  try {
    // A first launch leaves the panel with an instance id. The next launch
    // replaces it, and a Stop clicked right after Start may still carry the
    // old one; the attempt id it names is the newer and stronger fence.
    await writeFile(path.join(root, 'index.html'), '<p>first preview</p>');
    await service.preparePreview('c', root);
    const previousInstance = (await service.status('c', root)).preview.instanceId!;
    await service.stop('c', root);

    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({
      command: 'node', args: ['-e', 'setInterval(() => {}, 1000)', '{port}'], cwd: '.', path: '/',
    }));
    const starting = service.preparePreview('c', root, undefined, 'attempt-2');
    await vi.waitFor(() => {
      expect(service.previewStatus('c', root)).toMatchObject({ state: 'starting', attemptId: 'attempt-2' });
    });

    const stopped = await service.stop('c', root, previousInstance, 'attempt-2');
    expect(stopped.preview.state).toBe('stopped');
    expect((await starting).status.preview).toMatchObject({ state: 'stopped', url: null });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('offers Restart only once a launch configuration the daemon can replay exists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-restart-gate-'));
  const service = createDeveloperToolsService();
  try {
    // The first prompt-preview has no start command yet: the attempt waits for
    // the agent, and nothing can be replayed, so Restart must stay hidden.
    const waiting = await service.preparePreview('c', root, undefined, 'attempt-1');
    expect(waiting.status.preview).toMatchObject({ state: 'stopped', canRestart: false, generation: 0 });
    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({ static: true, cwd: '.', path: '/' }));
    await writeFile(path.join(root, 'index.html'), '<p>restart me</p>');
    // The agent's start call records the launch; from here Restart is real.
    const started = await service.start('c', root, { static: true, cwd: '.', path: '/' });
    expect(started.preview).toMatchObject({ state: 'running', canRestart: true, generation: 1 });
    await service.stop('c', root);
    expect((await service.status('c', root)).preview).toMatchObject({ state: 'stopped', canRestart: true, generation: 1 });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['.od-resources', 'od-resources'])('serves only authorized task resources at /%s in a Git runner static preview', async namespace => {
  const projects = await mkdtemp(path.join(tmpdir(), 'git-preview-assets-'));
  const runner = path.join(projects, 'runner');
  const defaultGitBranch = { repositoryUrl: 'https://example.com/team/app.git', branch: 'main' };
  const task = resolveProjectDir(projects, 'task', { defaultGitBranch });
  const alias = `git-${'b'.repeat(64)}`;
  const assets = `.od-resources/${alias}`;
  const publicPath = `${namespace}/${alias}`;
  const css = 'body { color: blue; }';
  let allowed = true;
  const access = { identity: () => 'account', authorize: async () => allowed };
  let service: ReturnType<typeof createDeveloperToolsService> | undefined;
  try {
    await mkdir(path.join(task, assets), { recursive: true });
    await writeFile(path.join(task, assets, 'style.css'), css);
    await writeFile(path.join(task, assets, 'private.txt'), 'unregistered');
    const binding = await bindTaskDependency(task, assets, ['style.css']);
    binding.source = { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'team/assets', revision: 'a'.repeat(40) };
    service = createDeveloperToolsService(undefined, undefined, undefined, undefined, async (id, root, file) => {
      if (id !== 'conversation' || root !== task) return null;
      return readProjectFile(projects, 'task', file, { defaultGitBranch, runtimeDependencies: [binding] }, access);
    });
    await mkdir(path.join(runner, publicPath), { recursive: true });
    await writeFile(path.join(runner, publicPath, 'style.css'), 'runner copy');
    await writeFile(path.join(runner, publicPath, 'private.txt'), 'private runner copy');
    await mkdir(path.join(runner, 'od-resources'), { recursive: true });
    await writeFile(path.join(runner, 'od-resources', 'business.css'), 'business');
    await writeFile(path.join(runner, 'index.html'), `<link rel="stylesheet" href="/${publicPath}/style.css">`);
    await writeFile(path.join(runner, 'preview.config.json'), '{"static":true}');
    const { status } = await service.preparePreview('conversation', task, runner);
    const url = new URL(`/${publicPath}/style.css`, status.preview.url!);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(css);
    expect(await fetch(new URL('/od-resources/business.css', url)).then(r => r.text())).toBe('business');
    expect((await fetch(new URL('private.txt', url))).status).toBe(404);
    expect((await fetch(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    allowed = false;
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(new URL(url.href.replace('od-resources', '%6fd-resources')))).status).toBe(404);
  } finally {
    await service?.shutdown();
    await rm(projects, { recursive: true, force: true });
  }
});

it('does not infer a static launch over a package or a linked runtime', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-source-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/main.ts"></script>');
    expect((await service.preparePreview('runner', root, root)).status.preview.generation).toBe(0);
    await writeFile(path.join(root, 'package.json'), '{}');
    expect((await service.preparePreview('app', root)).status.preview.generation).toBe(0);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('starts the first preview from the task Vite recipe and reuses a concurrent launch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'first-vite-preview-'));
  const service = createDeveloperToolsService();
  const config = { command: 'node', cwd: 'app', args: ['node_modules/vite/bin/vite.js',
    '--host', '127.0.0.1', '--port', '{port}', '--strictPort'], path: '/' };
  try {
    await mkdir(path.join(root, 'app'));
    const file = path.join(root, 'preview.config.json');
    await writeFile(file, JSON.stringify(config));
    expect((await service.status('c', root)).preview.generation).toBe(0);
    const missing = await service.preparePreview('c', root);
    expect(missing.status.preview.error).toMatch(/Vite.*not installed/i);
    const bin = path.join(root, 'app', 'node_modules', 'vite', 'bin');
    await mkdir(bin, { recursive: true });
    const stub = `require('node:http').createServer((req, res) => {
      if (req.url === '/main.js') { res.writeHead(require('node:fs').existsSync('main.js') ? 200 : 500); res.end(); }
      else { res.setHeader('Content-Type', 'text/html'); res.end('<script type="module" src="/main.js"></script>first preview'); }
    }).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');`;
    await writeFile(path.join(bin, 'vite.js'), stub);
    expect((await service.preparePreview('c', root)).status.preview).toMatchObject({
      state: 'failed', url: null, error: expect.stringMatching(/main\.js.*HTTP 500/),
    });
    await writeFile(path.join(root, 'app', 'main.js'), '');
    const [first, second] = await Promise.all([service.preparePreview('c', root), service.preparePreview('c', root)]);
    expect(first.status.preview).toMatchObject({ state: 'running', ownership: 'managed', canRestart: true });
    expect(second.status.preview.instanceId).toBe(first.status.preview.instanceId);
    expect(await fetch(first.status.preview.url!).then(r => r.text())).toContain('first preview');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('prepares static and custom process preview configs without shell launch commands', async () => {
  const staticRoot = await mkdtemp(path.join(tmpdir(), 'static-preview-config-'));
  const processRoot = await mkdtemp(path.join(tmpdir(), 'process-preview-config-'));
  const service = createDeveloperToolsService();
  try {
    await mkdir(path.join(staticRoot, 'site'));
    await writeFile(path.join(staticRoot, 'site', 'index.html'), '<html><body>static config</body></html>');
    await writeFile(path.join(staticRoot, 'preview.config.json'),
      JSON.stringify({ static: true, cwd: 'site', path: '/' }));
    const staticPreview = await service.preparePreview('static', staticRoot);
    expect(staticPreview.status.preview).toMatchObject({ state: 'running', ownership: 'managed' });
    expect(staticPreview.config).toEqual({ static: true, cwd: 'site', path: '/' });
    expect(await fetch(staticPreview.status.preview.url!).then(response => response.text())).toContain('static config');

    await mkdir(path.join(processRoot, 'app'));
    await writeFile(path.join(processRoot, 'app', 'server.cjs'), `
      require('node:http').createServer((_req, res) => res.end('process config'))
        .listen(Number(process.argv[2]), '127.0.0.1');
    `);
    await writeFile(path.join(processRoot, 'preview.config.json'),
      JSON.stringify({ command: 'node', args: ['server.cjs', '{port}'], cwd: 'app', path: '/' }));
    const processPreview = await service.preparePreview('process', processRoot);
    expect(processPreview.status.preview).toMatchObject({ state: 'running', ownership: 'managed' });
    expect(processPreview.config).toEqual({ command: 'node', args: ['server.cjs', '{port}'], cwd: 'app', path: '/' });
    expect(await fetch(processPreview.status.preview.url!).then(response => response.text())).toContain('process config');
  } finally {
    await service.shutdown();
    await rm(staticRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(processRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('runs a Git-backed preview from the repository runtime checkout without populating the task directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-runtime-preview-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-runtime-preview-checkout-'));
  const service = createDeveloperToolsService();
  const config = { command: 'node', cwd: 'app', args: ['node_modules/vite/bin/vite.js',
    '--host', '127.0.0.1', '--port', '{port}', '--strictPort'], path: '/' };
  try {
    await writeFile(path.join(runtimeRoot, 'preview.config.json'), JSON.stringify(config));
    await mkdir(path.join(runtimeRoot, 'app'));
    const missing = await service.preparePreview('c', root, runtimeRoot);
    expect(missing.status.preview.error).toMatch(/Vite.*not installed/i);
    const bin = path.join(runtimeRoot, 'app', 'node_modules', 'vite', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, 'vite.js'), `require('node:http').createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><body>runtime checkout preview</body></html>');
    }).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');`);
    const started = await service.preparePreview('c', root, runtimeRoot);
    expect(started.status.preview.state).toBe('running');
    expect(await fetch(started.status.preview.url!).then(response => response.text()))
      .toContain('runtime checkout preview');
    expect(await readdir(root)).toEqual(['.temp.task.files.json']);
    expect(JSON.parse(await readFile(path.join(root, '.temp.task.files.json'), 'utf8')))
      .toEqual({ files: ['preview.config.json'] });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('registers files generated while a Git-backed preview starts without copying them into the task directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-runtime-preview-process-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-runtime-preview-process-runner-'));
  const service = createDeveloperToolsService();
  try {
    const script = `
      const fs = require('node:fs');
      fs.mkdirSync('generated', { recursive: true });
      fs.writeFileSync('generated/preview.config.js', 'module.exports = {};');
      require('node:http').createServer((_req, res) => res.end('generated preview'))
        .listen(Number(process.argv[2]), '127.0.0.1');
    `;
    const started = await service.start('preview', root, {
      command: process.execPath,
      args: ['-e', script, 'generated/preview.config.js', '{port}'],
      cwd: '.',
    }, runtimeRoot);
    expect(started.preview.state).toBe('running');
    const manifest = JSON.parse(await readFile(path.join(root, '.temp.task.files.json'), 'utf8')) as {
      files: string[];
    };
    expect(manifest.files).toEqual(['generated/preview.config.js']);
    expect(await readdir(root)).toEqual(['.temp.task.files.json']);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('registers only preview config and generated-source watcher files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-watcher-files-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'preview-watcher-files-runner-'));
  const service = createDeveloperToolsService();
  try {
    await mkdir(path.join(runtimeRoot, 'source', 'src'), { recursive: true });
    await writeFile(path.join(runtimeRoot, 'preview.config.json'), '{"static":true}');
    await writeFile(path.join(runtimeRoot, 'source', 'src', 'components.d.ts'),
      '// Generated by unplugin-vue-components\nexport {};\n');
    await writeFile(path.join(runtimeRoot, 'source', 'src', 'main.ts'), 'export const version = 1;\n');
    for (const relative of ['preview.config.json', 'source/src/components.d.ts', 'source/src/main.ts']) {
      await service.registerPreviewFile('conversation', root, runtimeRoot, relative);
    }

    await writeFile(path.join(runtimeRoot, 'preview.config.json'), '{"static":false}');
    await writeFile(path.join(runtimeRoot, 'source', 'src', 'components.d.ts'),
      '// Generated by unplugin-vue-components\nexport const changed = true;\n');
    await writeFile(path.join(runtimeRoot, 'source', 'src', 'main.ts'), 'export const version = 2;\n');
    await writeFile(path.join(runtimeRoot, 'source', 'src', 'new.ts'), 'export const added = true;\n');
    for (const relative of [
      'preview.config.json',
      'source/src/components.d.ts',
      'source/src/main.ts',
      'source/src/new.ts',
    ]) {
      await service.registerPreviewFile('conversation', root, runtimeRoot, relative);
    }

    expect(JSON.parse(await readFile(path.join(root, '.temp.task.files.json'), 'utf8'))).toEqual({
      files: ['preview.config.json', 'source/src/components.d.ts'],
    });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('registers only new process files produced by run-logged commands', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'logged-process-files-'));
  const service = createDeveloperToolsService();
  const logDirectory = '.od-process/run/command-000001';
  try {
    await mkdir(path.join(root, logDirectory), { recursive: true });
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'existing.config.js'), 'module.exports = "before";');
    await writeFile(path.join(root, 'src/auto-imports.d.ts'),
      '/* eslint-disable */\n// Generated by unplugin-auto-import\n// before\n');
    const script = `
      const fs = require('node:fs');
      fs.writeFileSync('existing.config.js', 'module.exports = "after";');
      fs.writeFileSync('src/auto-imports.d.ts', '/* eslint-disable */\\n// Generated by unplugin-auto-import\\n// after\\n');
      fs.writeFileSync('export.config.js', 'module.exports = {};');
      fs.mkdirSync('scripts', { recursive: true });
      fs.writeFileSync('scripts/mock.cjs', 'module.exports = {};');
      fs.writeFileSync('preview-dist/index.html', '<main>output</main>');
      fs.mkdirSync('dist', { recursive: true });
      fs.writeFileSync('dist/report.json', '{}');
      fs.mkdirSync('node_modules/pkg', { recursive: true });
      fs.writeFileSync('node_modules/pkg/index.js', '');
      fs.writeFileSync('.env.local', 'SECRET=hidden');
    `;
    await service.runLogged('preview', root, {
      command: process.execPath,
      args: ['-e', script],
      cwd: root,
      scope: { taskRoot: root, logDirectory },
    });

    const manifest = JSON.parse(await readFile(path.join(root, '.temp.task.files.json'), 'utf8')) as {
      files: Array<string | { path: string; reason?: string }>;
    };
    expect(manifest.files).toEqual(['export.config.js', 'scripts/mock.cjs', 'src/auto-imports.d.ts']);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('registers a build whose source entry exists only in the repository runtime checkout', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-runtime-build-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-runtime-build-checkout-'));
  const service = createDeveloperToolsService();
  const recipe = { cwd: '.', buildCommand: 'node build.mjs', verifyCommand: 'node verify.mjs' };
  try {
    await mkdir(path.join(root, 'preview-dist'));
    await writeFile(path.join(root, 'preview-dist', 'task-only.txt'), 'keep');
    await mkdir(path.join(runtimeRoot, 'preview-dist', 'assets'), { recursive: true });
    await mkdir(path.join(runtimeRoot, 'dist'), { recursive: true });
    await mkdir(path.join(runtimeRoot, 'output'));
    await mkdir(path.join(runtimeRoot, 'src'));
    await writeFile(path.join(runtimeRoot, 'preview-dist', 'index.html'),
      '<html><style>body{color:black}</style><button onclick="this.textContent=1">0</button></html>');
    await writeFile(path.join(runtimeRoot, 'preview-dist', 'assets', 'app.js'), 'console.log("app")');
    await writeFile(path.join(runtimeRoot, 'dist', 'report.json'), '{"ok":true}');
    await writeFile(path.join(runtimeRoot, 'output', 'summary.txt'), 'build finished');
    await writeFile(path.join(runtimeRoot, 'src', 'main.js'), 'console.log("source")');
    await writeFile(path.join(runtimeRoot, 'index.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runtimeRoot)).build!.id;
    const build = (await service.completeBuild(
      'build', root, 'preview-dist/index.html', buildId, 'index.html', recipe, runtimeRoot,
    )).build!;
    expect(build.status).toBe('ready');
    expect(build.sourceFile).toBe('index.html');
    expect(await readFile(path.join(root, 'preview-dist', 'index.html'), 'utf8')).toContain('button');
    expect(await readFile(path.join(root, 'preview-dist', 'assets', 'app.js'), 'utf8')).toContain('app');
    // Only the runner's preview-dist is a deliverable; dist/output stay in the runner.
    expect(await readdir(root)).not.toContain('dist');
    expect(await readdir(root)).not.toContain('output');
    await expect(readFile(path.join(root, 'preview-dist', 'task-only.txt'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(root)).not.toContain('src');
    expect(await service.status('build', root, runtimeRoot)).toMatchObject({
      build: { status: 'ready', sourceFile: 'index.html' },
    });
    await expect(service.completeBuild(
      'build', root, path.join(runtimeRoot, 'index.html'), buildId, 'index.html', recipe, runtimeRoot,
    )).rejects.toThrow('task-relative');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

it('releases a runtime runner only after its managed preview stops and its build finishes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-runtime-release-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-runtime-release-runner-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(runtimeRoot, 'server.cjs'), `
      require('node:http').createServer((_req, res) => res.end('ok'))
        .listen(Number(process.argv[2]), '127.0.0.1');
    `);
    const started = await service.start('preview', root, {
      command: 'node', args: ['server.cjs', '{port}'],
    }, runtimeRoot);
    expect(started.preview.state).toBe('running');

    await service.releaseRuntimeRoot(runtimeRoot);
    expect((await service.status('preview', root, runtimeRoot)).preview.state).toBe('stopped');

    await writeFile(path.join(runtimeRoot, 'index.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runtimeRoot)).build!.id;
    expect((await service.status('build', root, runtimeRoot)).build?.status).toBe('building');
    await expect(service.releaseRuntimeRoot(runtimeRoot)).rejects.toThrow('build is running');

    await service.failBuild('build', root, buildId, 'stopped for test');
    await expect(service.releaseRuntimeRoot(runtimeRoot)).resolves.toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('abandons an in-progress build when its conversation run stops', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'abandoned-build-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'abandoned-build-runner-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(runtimeRoot, 'index.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runtimeRoot)).build!.id;
    expect((await service.status('build', root, runtimeRoot)).build?.status).toBe('building');
    await expect(service.releaseRuntimeRoot(runtimeRoot)).rejects.toThrow('build is running');

    const abandoned = await service.abandonBuild('build', root, 'Run ended before the build completed');
    expect(abandoned.build).toBeNull();
    expect((await service.status('build', root, runtimeRoot)).build).toBeNull();
    await expect(service.releaseRuntimeRoot(runtimeRoot)).resolves.toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('repairs a legacy stopped-build failure when status is read', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-stopped-build-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    await service.failBuild('build', root, buildId, RUN_STOPPED_BUILD_ERROR);
    expect((await service.status('build', root)).build).toBeNull();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('restores a legacy stopped-build failure that still has an artifact', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-stopped-artifact-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    await mkdir(path.join(root, 'preview-dist'));
    await writeFile(path.join(root, 'preview-dist/index.html'), '<html><body>artifact</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    await service.failBuild('build', root, buildId, RUN_STOPPED_BUILD_ERROR);
    expect(await service.status('build', root)).toMatchObject({
      artifactPresent: true,
      build: { status: 'ready', error: null, outputFile: 'preview-dist/index.html' },
    });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('withholds a compile failure while the owning Run is active and publishes it once the Run ends', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'held-build-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'held-build-runner-'));
  let activeRuns: string[] = ['run-1'];
  const service = createDeveloperToolsService(undefined, undefined, undefined, () => activeRuns);
  try {
    await writeFile(path.join(runtimeRoot, 'index.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runtimeRoot)).build!.id;
    service.noteAgentAttempt('build', root, 'run-1');

    const withheld = await service.failBuild('build', root, buildId, 'vite exited 1');
    expect(withheld.build).toMatchObject({ id: buildId, status: 'building', error: null });
    expect(service.heldBuildFailure('build', root)).toEqual({ buildId, error: 'vite exited 1' });
    expect((await service.status('build', root, runtimeRoot)).build?.status).toBe('building');

    activeRuns = [];
    expect((await service.status('build', root, runtimeRoot)).build).toMatchObject({
      id: buildId, status: 'failed', error: 'vite exited 1',
    });
    expect(service.heldBuildFailure('build', root)).toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('withholds a preview start failure while an agent is expected and retries the repaired config', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'held-preview-task-'));
  const service = createDeveloperToolsService(undefined, undefined, undefined, () => []);
  try {
    await writeFile(path.join(root, 'index.html'), '<html><body>preview</body></html>');
    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({ static: true, cwd: 'missing', path: '/' }));
    service.expectAgentAttempt('build', root);

    const withheld = await service.preparePreview('build', root);
    expect(withheld.status.preview).toMatchObject({
      // The broken config never became a replayable launch, so Restart stays
      // hidden; the repaired config is picked up by the next start instead.
      state: 'starting', url: null, error: expect.stringMatching(/ENOENT/), canRestart: false,
    });
    expect((await service.status('build', root)).preview.state).toBe('starting');

    // The agent repairs the config on disk; the next attempt picks it up.
    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({ static: true, cwd: '.', path: '/' }));
    const repaired = await service.preparePreview('build', root);
    expect(repaired.status.preview).toMatchObject({ state: 'running', error: null });
    expect(await fetch(repaired.status.preview.url!).then(r => r.text())).toContain('preview');
    await service.stop('build', root);

    // A broken config after the user stopped is withheld only while an
    // agent is expected; a user takeover settles it immediately.
    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({ static: true, cwd: 'missing', path: '/' }));
    service.expectAgentAttempt('build', root);
    expect((await service.preparePreview('build', root)).status.preview.state).toBe('starting');
    await service.clearAgentAttempt('build', root);
    expect((await service.status('build', root)).preview).toMatchObject({
      state: 'failed', error: expect.stringMatching(/ENOENT/),
    });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('publishes preview and compile failures immediately when no agent Run is observable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'unobserved-preview-task-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'preview.config.json'), JSON.stringify({ static: true, cwd: 'missing', path: '/' }));
    service.expectAgentAttempt('build', root);
    service.noteAgentAttempt('build', root, 'run-1');
    expect((await service.preparePreview('build', root)).status.preview.state).toBe('failed');
    await writeFile(path.join(root, 'index.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    })).build!.id;
    expect((await service.failBuild('build', root, buildId, 'stopped')).build?.status).toBe('failed');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it.each(['stop', 'fail'])('protects a live build until its daemon-owned command ends (%s)', async outcome => {
  const root = await mkdtemp(path.join(tmpdir(), 'started-build-task-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const launch = `
      const fs = require('node:fs');
      fs.writeFileSync('${logDirectory}/started', 'yes');
      setInterval(() => { if (fs.existsSync('${logDirectory}/fail')) process.exit(9); }, 25);
    `;
    const commandPromise = service.runLogged('build', root, {
      command: 'node', args: ['-e', launch], cwd: root, scope, buildId,
    });
    await vi.waitFor(() => readFile(path.join(root, logDirectory, 'started')), { timeout: 10000 });

    const duringRun = await service.abandonBuildIfNotStarted(
      'build', root, 'Run ended before the build completed', { runId: 'build-run', allowUnowned: true },
    );
    expect(duringRun.build).toMatchObject({ id: buildId, status: 'building' });
    if (outcome === 'stop') {
      await service.stopBuildProcess('build');
      expect((await commandPromise).status.build).toMatchObject({ id: buildId, status: 'building' });
    } else {
      await writeFile(path.join(root, logDirectory, 'fail'), '');
      expect((await commandPromise).status.build).toMatchObject({
        id: buildId, status: 'failed', error: expect.stringContaining('code 9'),
      });
    }
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it.each([false, true])('settles an unreported command failure unless a retry succeeded (retry=%s)', async retry => {
  const root = await mkdtemp(path.join(tmpdir(), 'failed-build-lifecycle-'));
  let activeRuns = ['build-run'];
  const service = createDeveloperToolsService(undefined, undefined, undefined, () => activeRuns);
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html', runId: 'build-run',
    })).build!.id;
    service.noteAgentAttempt('build', root, 'build-run');
    const execute = async (exitCode: number) => {
      const logDirectory = '.od-process/run/command-00000' + (exitCode ? '1' : '2');
      await mkdir(path.join(root, logDirectory), { recursive: true });
      return service.runLogged('build', root, {
        command: 'node', args: ['-e', `process.exit(${exitCode})`], cwd: root,
        scope: { taskRoot: root, logDirectory }, buildId,
      });
    };
    expect((await execute(7)).run.exitCode).toBe(7);
    expect((await service.status('build', root)).build?.status).toBe('building');
    const other = await service.abandonBuildIfNotStarted('build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'other' });
    expect(other.build?.status).toBe('building');
    if (retry) {
      expect((await execute(0)).run.exitCode).toBe(0);
      await mkdir(path.join(root, 'preview-dist'));
      await writeFile(path.join(root, 'preview-dist/index.html'), '<h1>compiled</h1>');
      await service.completeBuild('build', root, 'preview-dist/index.html', buildId, 'source.html');
    }
    activeRuns = [];
    const ended = await service.abandonBuildIfNotStarted('build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'build-run' });
    expect(ended.build).toMatchObject(retry
      ? { id: buildId, status: 'ready', error: null }
      : { id: buildId, status: 'failed', error: expect.stringContaining('code 7') });
    expect(service.heldBuildFailure('build', root)).toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps a started build protected after its command exits until it is reported or stopped', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'started-build-lifecycle-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    const { status, run } = await service.runLogged('build', root, {
      command: 'node', args: ['-e', 'process.exit(0)'], cwd: root, scope, buildId,
    });
    expect(run.exitCode).toBe(0);
    expect(status.build).toMatchObject({ id: buildId, status: 'building' });

    const afterExit = await service.abandonBuildIfNotStarted(
      'build', root, 'Run ended before the build completed', { runId: 'build-run', allowUnowned: true },
    );
    expect(afterExit.build).toMatchObject({ id: buildId, status: 'building' });

    await expect(service.stopBuildProcess('build')).resolves.toBe(true);
    const retired = await service.abandonBuildIfNotStarted(
      'build', root, 'Run ended before the build completed', { runId: 'build-run', allowUnowned: true },
    );
    expect(retired.build).toBeNull();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('retires an unstarted build only when its owning Run finalizes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'owned-build-task-'));
  let activeRuns = ['build-run'];
  const service = createDeveloperToolsService(undefined, undefined, undefined, () => activeRuns);
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html', runId: 'build-run',
    })).build!.id;
    service.noteAgentAttempt('build', root, 'build-run');
    await service.failBuild('build', root, buildId, 'compiler failed');
    expect(service.heldBuildFailure('build', root)).toEqual({ buildId, error: 'compiler failed' });

    const fromPreviewRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'preview-run', allowUnowned: false },
    );
    expect(fromPreviewRun.build).toMatchObject({ id: buildId, status: 'building' });
    expect(service.heldBuildFailure('build', root)).toEqual({ buildId, error: 'compiler failed' });

    activeRuns = [];
    const fromBuildRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'build-run', allowUnowned: false },
    );
    expect(fromBuildRun.build).toMatchObject({
      id: buildId, status: 'failed', error: 'compiler failed',
    });
    expect(service.heldBuildFailure('build', root)).toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('restores the previous build when a Run ends before begin-build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'prepared-build-task-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const previous = await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html', runId: 'previous-run',
    });
    const previousId = previous.build!.id;
    await service.failBuild('build', root, previousId, 'previous compiler failed');

    const prepared = await service.beginBuild('build', root);
    const preparedId = prepared.build!.id;
    expect(preparedId).not.toBe(previousId);

    const fromPreviewRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'preview-run', allowUnowned: false },
    );
    expect(fromPreviewRun.build).toMatchObject({ id: preparedId, status: 'building' });

    const fromBuildRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'build-run', allowUnowned: true },
    );
    expect(fromBuildRun.build).toMatchObject({
      id: previousId, status: 'failed', error: 'previous compiler failed',
    });
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('prepares a first build without a previous receipt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'first-prepared-build-'));
  const service = createDeveloperToolsService();
  try {
    const prepared = await service.beginBuild('build', root);
    expect(prepared.build).toMatchObject({ status: 'building', outputFile: 'preview-dist/index.html' });
    expect((await service.status('build', root)).build?.status).toBe('building');

    const stopped = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'preview-run', allowUnowned: true },
    );
    expect(stopped.build).toBeNull();
    expect((await service.status('build', root)).build).toBeNull();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not let a preview Run retire a legacy build receipt without Run ownership', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'legacy-build-task-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;

    const fromPreviewRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'preview-run', allowUnowned: false },
    );
    expect(fromPreviewRun.build).toMatchObject({ id: buildId, status: 'building' });

    const fromBuildRun = await service.abandonBuildIfNotStarted(
      'build', root, RUN_STOPPED_BUILD_ERROR, { runId: 'build-run', allowUnowned: true },
    );
    expect(fromBuildRun.build).toBeNull();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('rejects a Vite dev server under a build ID but allows a Vite build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vite-build-guard-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'source.html'), '<html><body>source</body></html>');
    const buildId = (await service.beginBuild('build', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
    await expect(service.runLogged('build', root, {
      command: path.join('node_modules', '.bin', 'vite.cmd'),
      args: ['--host', '127.0.0.1'], cwd: root, scope, buildId,
    })).rejects.toThrow('Vite without build starts the dev server');

    const viteEntry = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    await mkdir(path.dirname(viteEntry), { recursive: true });
    await writeFile(viteEntry, 'process.exit(0);');
    const { run } = await service.runLogged('build', root, {
      command: process.execPath, args: [viteEntry, 'build'], cwd: root, scope, buildId,
    });
    expect(run.exitCode).toBe(0);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('runs a built-in static preview from the Git runtime checkout', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-static-preview-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-static-preview-runtime-'));
  const service = createDeveloperToolsService();
  try {
    await mkdir(path.join(runtimeRoot, 'site'));
    await writeFile(path.join(runtimeRoot, 'site', 'index.html'), '<html><body>runtime checkout</body></html>');
    await writeFile(path.join(runtimeRoot, 'site', 'app.js'), 'console.log("app")');
    const started = await service.start('static', root, { static: true, cwd: 'site', path: '/' }, runtimeRoot);
    expect(started.preview).toMatchObject({ state: 'running', pid: null, ownership: 'managed', canRestart: true });
    expect(await fetch(started.preview.url!).then(response => response.text())).toContain('runtime checkout');
    expect(await fetch(`${started.preview.url}app.js`).then(response => response.text())).toContain('app');
    expect(await readdir(root)).toEqual([]);

    const restarted = await service.restart('static', root);
    expect(restarted.preview.state).toBe('running');
    expect(restarted.preview.url).not.toBe(started.preview.url);
    await expect(fetch(started.preview.url!)).rejects.toThrow();

    expect((await service.stop('static', root)).preview.state).toBe('stopped');
    await expect(fetch(restarted.preview.url!)).rejects.toThrow();
    await service.releaseRuntimeRoot(runtimeRoot);
    expect((await service.status('static', root, runtimeRoot)).preview.state).toBe('stopped');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('serves SPA fallback and rejects dotfiles and traversal outside the built-in static root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'static-preview-security-'));
  const service = createDeveloperToolsService();
  try {
    await writeFile(path.join(root, 'index.html'), '<html><body>spa shell</body></html>');
    await writeFile(path.join(root, '.env'), 'SECRET=1');
    const spa = await service.start('spa', root, { static: true, spa: true });
    expect(await fetch(`${spa.preview.url}some/route`).then(response => response.text())).toContain('spa shell');
    await service.stop('spa', root);

    const plain = await service.start('plain', root, { static: true });
    expect(await fetch(`${plain.preview.url}.env`).then(response => response.status)).toBe(404);
    const port = Number(new URL(plain.preview.url!).port);
    const traversalStatus = await new Promise<number | undefined>((resolve, reject) => {
      get({ host: '127.0.0.1', port, path: '/../outside.txt' }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    expect(traversalStatus).toBeGreaterThanOrEqual(400);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('does not restore a previous HTML card launch over a project preview', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'html-card-restart-'));
  let receipt = JSON.stringify({ static: true, cwd: '.', path: '/business/home.html' });
  const db = {
    prepare: () => ({
      get: () => ({ config_json: receipt }),
      run: (_key: string, _root: string, config: string) => { receipt = config; },
    }),
  } as unknown as SqliteDb;
  const service = createDeveloperToolsService(db);
  try {
    await writeFile(path.join(root, 'package.json'), '{}');
    expect((await service.status('card', root)).preview.canRestart).toBe(false);
    expect((await service.preparePreview('card', root)).status.preview.state).toBe('stopped');
    // Explicit static launches saved by the new client remain restartable.
    await writeFile(path.join(root, 'manual.html'), '<p>Manual</p>');
    expect((await service.start('card', root, { static: true, path: '/manual.html' })).preview.state).toBe('running');
    await service.stop('card', root);
    const restored = createDeveloperToolsService(db);
    try {
      expect((await restored.status('card', root)).preview.canRestart).toBe(true);
    } finally {
      await restored.shutdown();
    }
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('restarts a Git runtime preview after daemon restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'git-preview-restart-task-'));
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'git-preview-restart-runtime-'));
  const rows = new Map<string, string>();
  const db = {
    prepare: () => ({
      get: (conversationId: string) => rows.has(conversationId)
        ? { config_json: rows.get(conversationId) }
        : undefined,
      run: (conversationId: string, taskRoot: string, configJson: string) => {
        rows.set(conversationId, configJson);
        return { changes: 1, lastInsertRowid: 1, taskRoot };
      },
    }),
  } as unknown as SqliteDb;
  const firstService = createDeveloperToolsService(db);
  try {
    await mkdir(path.join(runtimeRoot, 'site'), { recursive: true });
    await writeFile(path.join(runtimeRoot, 'site', 'index.html'),
      '<html><body>runtime checkout</body></html>');
    const started = await firstService.start('static', root, {
      static: true, cwd: 'site', path: '/',
    }, runtimeRoot);
    expect(started.preview.state).toBe('running');
    await firstService.shutdown();

    // A restart after daemon boot must find the persisted launch and the
    // still-existing Git runtime checkout instead of resolving cwd in the task.
    const secondService = createDeveloperToolsService(db);
    const restarted = await secondService.restart('static', root, undefined, runtimeRoot);
    expect(restarted.preview.state).toBe('running');
    expect(await fetch(restarted.preview.url!).then(response => response.text()))
      .toContain('runtime checkout');
    expect(await readdir(root)).toEqual([]);
  } finally {
    await firstService.shutdown();
    await rm(root, { recursive: true, force: true });
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

it('restarts a retired npx serve receipt on the built-in static server', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'static-preview-migrate-'));
  const legacy = {
    command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
    args: ['--yes', 'serve@14', '-l', 'tcp://127.0.0.1:{port}', '--no-port-switching', '-n', '-L', '.', '-s'],
    cwd: '.', path: '/',
  };
  const db = {
    prepare: () => ({
      get: () => ({ config_json: JSON.stringify(legacy) }),
      run: () => {},
    }),
  } as unknown as SqliteDb;
  const service = createDeveloperToolsService(db);
  try {
    await writeFile(path.join(root, 'index.html'), '<html><body>migrated</body></html>');
    expect((await service.status('legacy', root)).preview.canRestart).toBe(true);
    const restarted = await service.restart('legacy', root);
    expect(restarted.preview).toMatchObject({ state: 'running', pid: null });
    expect(await fetch(restarted.preview.url!).then(response => response.text())).toContain('migrated');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('reports and stops a managed preview after task or runtime directory migration', async () => {
  const oldTask = await mkdtemp(path.join(tmpdir(), 'preview-migrate-old-task-'));
  const newTask = await mkdtemp(path.join(tmpdir(), 'preview-migrate-new-task-'));
  const oldRuntime = await mkdtemp(path.join(tmpdir(), 'preview-migrate-old-runtime-'));
  const newRuntime = await mkdtemp(path.join(tmpdir(), 'preview-migrate-new-runtime-'));
  const service = createDeveloperToolsService();
  try {
    await mkdir(path.join(newTask), { recursive: true });
    await mkdir(path.join(newRuntime), { recursive: true });
    await writeFile(path.join(oldRuntime, 'server.cjs'), `
      require('node:http').createServer((_req, res) => res.end('ready'))
        .listen(Number(process.argv[2]), '127.0.0.1');
    `);
    const started = await service.start('conversation', oldTask, {
      command: 'node', args: ['server.cjs', '{port}'],
    }, oldRuntime);
    expect(started.preview.state).toBe('running');
    await expect(service.status('conversation', newTask, newRuntime)).resolves.toMatchObject({
      preview: { state: 'running', ownership: 'managed' },
    });
    await expect(service.stop('conversation', newTask)).resolves.toMatchObject({
      preview: { state: 'stopped', pid: null, url: null },
    });
  } finally {
    await service.shutdown();
    await rm(oldTask, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(newTask, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(oldRuntime, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(newRuntime, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('connects a Skill-started local service without taking ownership or restarting/killing it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'external-preview-'));
  const service = createDeveloperToolsService();
  const server = createServer((_req, res) => res.end('already running'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    await expect(service.attach('c', root, 'https://example.com')).rejects.toThrow('local HTTP');
    expect((await service.attach('c', root, url)).preview).toMatchObject({ url, ownership: 'external', canRestart: false, pid: null, state: 'running' });
    await expect(service.restart('c', root)).rejects.toThrow('No managed');
    await service.stop('c', root);
    expect(await fetch(url).then(r => r.text())).toBe('already running');
    const reattached = await service.attach('c', root, url);
    const receipt = { kind: 'preview', url, generation: reattached.preview.generation,
      ownership: 'external', instanceId: reattached.preview.instanceId! } as const;
    const completion = { action: 'preview', root, conversationId: 'c', tools: service } as const;
    await expect(developmentRunIsReady({ ...completion, results: [] })).resolves.toBe(false);
    await expect(developmentRunIsReady({ ...completion, results: [{ ...receipt, generation: 0 }] })).resolves.toBe(false);
    await expect(developmentRunIsReady({ ...completion, results: [receipt] })).resolves.toBe(true);
    await expect(service.stop('c', root, 'previous-instance')).rejects.toThrow('instance changed');
    expect((await service.status('c', root)).preview.instanceId).toBe(reattached.preview.instanceId);
    await service.shutdown();
    expect(await fetch(url).then(r => r.text())).toBe('already running');
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

it('observes only the marked run and shares a single first viewport observation for its preview instance', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'observed-preview-'));
  const observe = vi.fn<() => Promise<RepresentativePageObservation>>()
    .mockResolvedValueOnce({ state: 'empty', checkedAt: 1, nextCheck: 'Check the render' })
    .mockResolvedValue({ state: 'observed', checkedAt: 2, visibleControls: 1, nextCheck: 'Verify the requested action' });
  const service = createDeveloperToolsService(undefined, observe);
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
    const url = `http://127.0.0.1:${address.port}/`;
    const launched = await service.attach('conversation', root, url);
    await service.observeExpectedPage('conversation', root, 'other-run', launched);
    expect(observe).not.toHaveBeenCalled();
    service.expectRepresentativePage('conversation', root, 'multi-page-run');
    const observations = await Promise.all([1, 2].map(() =>
      service.observeExpectedPage('conversation', root, 'multi-page-run', launched)));
    expect(observe).toHaveBeenCalledExactlyOnceWith(url);
    for (const status of observations) expect(status.preview.representativePage).toMatchObject({ runId: 'multi-page-run', state: 'empty' });
    expect((await service.status('conversation', root)).preview.representativePage?.state).toBe('empty');
    await service.observeExpectedPage('conversation', root, 'multi-page-run', launched, true);
    await service.observeExpectedPage('conversation', root, 'multi-page-run', launched, true);
    expect(observe).toHaveBeenCalledTimes(2);
    expect((await service.status('conversation', root)).preview.representativePage?.visibleControls).toBe(1);
    service.expectRepresentativePage('conversation', root, 'next-run');
    expect((await service.status('conversation', root)).preview.representativePage).toBeUndefined();
  } finally {
    await service.shutdown(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

describe('managed development tools', () => {
  it('owns one ready process tree per conversation, restarts it and reaps descendants on stop/shutdown', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'developer-tools-'));
    const service = createDeveloperToolsService();
    const previous = process.env.OD_PREVIEW_TEST_SECRET;
    process.env.OD_PREVIEW_TEST_SECRET = 'must-not-reach-preview';
    try {
      // A real HTTP/process boundary is needed to witness readiness and descendant cleanup.
      await writeFile(path.join(root, 'server.ts'), `
        import {createServer} from 'node:http';
        import {spawn} from 'node:child_process';
        const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
        createServer((_req,res)=>res.end(JSON.stringify({pid:process.pid,child:child.pid,secret:process.env.OD_PREVIEW_TEST_SECRET??null})))
          .listen(Number(process.argv[2]),'127.0.0.1');
      `);
      const config = { command: 'node', args: ['server.ts', '{port}'] };
      const [started, duplicate] = await Promise.all([service.start('a', root, config), service.start('a', root, config)]);
      expect(started.preview.state).toBe('running');
      expect(duplicate.preview.pid).toBe(started.preview.pid);
      const page = await fetch(started.preview.url!).then(response => response.json()) as { pid: number; child: number; secret: unknown };
      expect(page.secret).toBeNull();
      expect((await service.status('b', root)).preview.state).toBe('stopped');
      const restarted = await service.restart('a', root);
      expect(restarted.preview.state).toBe('running');
      expect(restarted.preview.generation).toBe(2);
      expect(isProcessAlive(page.pid)).toBe(false);
      expect(isProcessAlive(page.child)).toBe(false);
      const current = await fetch(restarted.preview.url!).then(response => response.json()) as { pid: number; child: number };
      expect((await service.stop('a', root)).preview.state).toBe('stopped');
      expect(isProcessAlive(current.pid)).toBe(false);
      expect(isProcessAlive(current.child)).toBe(false);
      const last = await service.restart('a', root);
      await service.shutdown();
      expect(isProcessAlive(last.preview.pid!)).toBe(false);
    } finally {
      await service.shutdown();
      if (previous === undefined) delete process.env.OD_PREVIEW_TEST_SECRET;
      else process.env.OD_PREVIEW_TEST_SECRET = previous;
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('reports spawn/early-exit failures, rejects escaping cwd and validates standalone HTML', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'developer-tools-'));
    const service = createDeveloperToolsService();
    try {
      const failed = await service.start('failed', root, { command: 'node', args: ['missing-{port}.ts'] });
      expect(failed.preview.state).toBe('failed');
      expect(failed.preview.pid).toBeNull();
      expect(failed.preview.output).toContain('missing-');
      await expect(service.start('escape', root, { command: 'node', args: ['{port}'], cwd: '..' })).rejects.toThrow('inside the task');
      await expect(service.start('bad', root, { command: 'node', args: [] })).rejects.toThrow('{port}');
      await mkdir(path.join(root, 'preview-dist'));
      await writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/main.ts"></script>');
      const buildId = (await service.beginBuild('build', root, { file: 'preview-dist/index.html', sourceFile: 'index.html' })).build!.id;
      const file = 'preview-dist/index.html';
      await writeFile(path.join(root, file), '<html><script type="module" src="./app.js"></script></html>');
      await expect(service.completeBuild('build', root, file, buildId)).rejects.toThrow('without ES modules');
      const absoluteBuildId = (await service.beginBuild('absolute-assets', root, {
        file: 'preview-dist/index.html', sourceFile: 'index.html',
      })).build!.id;
      await writeFile(path.join(root, file), '<html><body><img src="/assets/image.png"></body></html>');
      await expect(service.completeBuild('absolute-assets', root, file, absoluteBuildId))
        .rejects.toThrow('file-relative paths or embedded data URLs');
      await writeFile(path.join(root, file), [
        '<html><head><link rel="stylesheet" href="./assets/style.css">',
        '<style>@import url("./assets/fonts.css");body{background:url("./assets/background.png")}</style></head>',
        '<body><img src="./assets/image.png"><script src="./assets/app.js"></script></body></html>',
      ].join(''));
      const build = (await service.completeBuild('build', root, file, buildId)).build!;
      expect(build.outputFile).toBe(file);
      const completion = { action: 'build', root, conversationId: 'build',
        tools: service, results: [{ kind: 'build', build }] } as const;
      await expect(developmentRunIsReady(completion)).resolves.toBe(true);
      await writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/changed.ts"></script>');
      await utimes(path.join(root, 'index.html'), new Date(Date.now() + 2_000), new Date(Date.now() + 2_000));
      await expect(developmentRunIsReady(completion)).resolves.toBe(false);
      expect((await service.status('other', root)).build)
        .toMatchObject({ status: 'stale', outputFile: file });
    } finally { await service.shutdown(); await rm(root, { recursive: true, force: true }); }
  });
});

it('uses existing mocks first and confines new mocks to removable adapters and export-only configuration', () => {
  const input = { taskId: 'task', conversationId: 'conversation', cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234', workspaceId: 'workspace', memberId: 'member' };
  const preview = developerToolsPrompt({ ...input, action: 'prompt-preview' });
  const build = developerToolsPrompt({ ...input, action: 'prompt-build' });
  for (const prompt of [preview, build]) {
    expect(prompt.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
    expect(prompt).toContain('This action prompt was generated by Developer tools');
    expect(prompt).toContain('先复用已有 mock');
    expect(prompt).toContain('不改业务逻辑');
    expect(prompt).toContain('移除 mock');
    expect(prompt).toContain('--conversation "conversation"');
    expect(prompt).toContain('--task "task" --conversation "conversation" --daemon-url "http://127.0.0.1:1234"');
    expect(prompt).toContain('--workspace "workspace"');
  }
  expect(preview).toContain('普通 HTML 默认使用客户端内置成果预览');
  expect(preview).toContain('只有内置预览无法满足的必要运行条件');
  expect(preview).toContain('浏览器自动化不可用本身不需要启动服务');
  expect(preview).toContain('{port}');
  expect(preview).toContain('prompt-preview');
  expect(preview).toContain('不要用 start --config-file');
  expect(preview).toContain('严禁执行编译、构建、打包或导出命令');
  expect(preview).toContain('vite build');
  expect(preview).toContain('Vite 只启动 dev server');
  expect(preview).toContain('用返回的状态、representativePage 和 URL 验证服务可达');
  expect(preview).toContain('不要为正常预览额外截图或做业务交互验证');
  expect(preview).toContain('daemon 内置静态服务');
  expect(preview).toContain('{"static":true,"cwd":".","path":"/"}');
  expect(preview).not.toContain('npx serve');
  expect(preview).not.toContain('serve@14');
  expect(preview).not.toContain('--no-port-switching');
  expect(preview).not.toContain('tcp://127.0.0.1:{port}');
  expect(preview).toContain('预览就绪后界面会自动在预览区域的浏览器页签打开；后续打开、停止和重启由界面直接管理。');
  expect(build).toContain('file://');
  expect(build).toContain('用户通过开发工具发起了「编译成果物」');
  expect(build).toContain('这是本次要完成的操作，请遵守以下行为规范执行');
  expect(build.indexOf('用户通过开发工具发起了「编译成果物」')).toBeLessThan(build.indexOf('目标：'));
  for (const instructions of [build,
    developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' }),
  ]) {
    expect(instructions).toContain('以不改业务源码为原则');
    expect(instructions).toContain('真实接口不可用或拿不到数据时');
    expect(instructions).toContain('不得保留 /assets/... 或 /hido/assets/...');
    expect(instructions).toContain('不要内联掩盖');
    expect(instructions).toContain('单文件/data: 兜底');
    expect(instructions).toContain('相对引用');
    expect(instructions).not.toContain('将运行所需 JS、CSS、字体和图片内联');
    expect(instructions).toContain('相对引用');
    expect(instructions).toContain('Vite 导出配置');
    expect(instructions).toContain('用宿主浏览器实际以 file:// 打开最终 HTML');
    expect(instructions).toContain('平台静态检查是兜底，不能替代渲染验证');
    expect(instructions).toContain('build-complete 返回成功后，本轮编译任务即结束');
    expect(instructions).toContain('最终回复只写「编译完成」');
    expect(instructions).not.toContain('最后只简要说明构建命令');
    expect(instructions).not.toContain('sandbox="allow-scripts allow-downloads"');
  }
  const recompile = developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' });
  expect(build).toContain('优先保留工程已有资源拆分');
  expect(recompile).toContain('优先保留或改为 ./assets/... 相对引用');
  expect(recompile).toContain('先修复路径、base 和导出配置');
  expect(recompile).toContain('用户通过开发工具发起了「重新编译」');
  expect(recompile).toContain('重新编译');
  expect(recompile).toContain('覆盖');
  expect(recompile).toContain('任务目录是代码状态的唯一权威');
  expect(recompile).toContain('最终任务代码状态确定后，平台会及时把最新代码自动同步到任务专属运行目录');
  expect(recompile).toContain('不能通过运行目录提交代码，也不要借助它执行 Git 写操作、判断 Git 状态或落定冲突');
  expect(recompile).not.toContain('use-build');
  expect(build).toContain('逐页检查主要功能模块的内容、布局、页面初始化和资源加载');
  for (const instructions of [build, recompile]) {
    expect(instructions).toContain('断网');
    expect(instructions).toContain('页面跳转和返回');
    expect(instructions).toContain('用户约定的关键交互');
    expect(instructions).not.toContain('不需要业务交互');
  }
  expect(preview).not.toContain('页面跳转和返回');
  expect(build).not.toContain('一次查询或等价交互');
  expect(build).not.toContain('页面可交互');
  expect(build).toContain('先进入任务目录内的实际工程目录，再执行');
  expect(build).toContain('run-logged --json --');
  expect(build).toContain('2>&1');
  const buildWithId = developerToolsPrompt({ ...input, action: 'prompt-build', buildId: 'build-123' });
  expect(buildWithId).toContain('平台静态检查是兜底，不能替代渲染验证');
  expect(buildWithId).not.toContain('一次查询或等价交互');
  expect(buildWithId).toContain('run-logged --build-id "build-123" --json --');
  expect(buildWithId).toContain('实际编译和验证命令必须在');
  expect(buildWithId).toContain('没有 dev-tools build 子命令');
  expect(buildWithId).toContain('node_modules/vite/bin/vite.js build');
  expect(buildWithId).toContain('单独运行 vite 只启动 dev server');
  expect(buildWithId).toContain('停止在开发工具的「编译交付」中点击');
  expect(buildWithId).not.toContain('没有任务过程存储时使用 2>&1');
  expect(build).toContain('build-complete --build-id');
  expect(build).toContain('编译成果物统一输出到任务目录根下的 preview-dist/index.html');
  expect(build).toContain('dist、build、output、.output 等只是普通文件');
  expect(build).toContain('用配置、命令参数或环境变量重定向');
  expect(build).toContain('不要嵌套 preview-dist');
  expect(build).toContain('本次输出位置固定为 preview-dist/index.html。');
  expect(build).toContain('set-build-output --build-id');
  expect(build).not.toContain('白名单');
  expect(build).not.toContain('仅作兜底的 preview-dist');
  expect(build).toContain('--file <实际输出HTML路径> --source-file <实际源码入口>');
  // A legacy receipt in dist is superseded by the fixed preview-dist location.
  const legacyRecompile = developerToolsPrompt({ ...input, action: 'prompt-build', buildId: 'build-123',
    existingBuildFile: 'dist/index.html' });
  expect(legacyRecompile).toContain('重新编译');
  expect(legacyRecompile).toContain('任务目录已有旧的编译成果物 "dist/index.html"，但编译成果物统一输出到 "preview-dist/index.html"');
  expect(legacyRecompile).toContain(`begin-build --build-id build-123 --file 'preview-dist/index.html' --source-file 'index.html'`);
  expect(legacyRecompile).not.toContain('必须实际重新编译并覆盖该文件');
  const fallbackRecompile = developerToolsPrompt({ ...input, action: 'prompt-build', buildId: 'build-123',
    existingBuildFile: 'preview-dist/index.html' });
  expect(fallbackRecompile).toContain('任务目录已有编译成果物 "preview-dist/index.html"。本次必须实际重新编译并覆盖该文件');
  expect(fallbackRecompile).not.toContain('任务目录已有旧的编译成果物');
});

it('compiles a branch that can only start a local service through static templates or the running preview page', () => {
  const input = { taskId: 'task', conversationId: 'conversation', cwd: 'task-root',
    daemonUrl: 'http://127.0.0.1:1234', runtimeRoot: 'runtime-root' };
  const service = developerToolsPrompt({ ...input, action: 'prompt-build', service: true, buildId: 'build-123' });
  expect(service.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
  expect(service).toContain('用户通过开发工具发起了「编译成果物」');
  // The branch has no build pipeline, so every build command stays forbidden
  // and the shared "output-only branches never compile" rule is lifted.
  expect(service).toContain('本分支没有编译流水线');
  expect(service).toContain('生产打包、导出 HTML 和 use-build');
  expect(service.split('vite build').length - 1).toBe(1);
  expect(service.split('npm/pnpm run build').length - 1).toBe(1);
  expect(service.split('use-build').length - 1).toBe(1);
  expect(service).toContain('没有可启动的本地服务入口时立即停止并报告原因');
  // Static templates first; the running preview page only without a template.
  expect(service).toContain('路径一（存在静态模板）');
  expect(service).toContain('public、views、static、templates、client');
  expect(service).toContain('路径二（没有静态模板且页面靠服务渲染）');
  expect(service).toContain('先分析服务端路由和前端路由');
  expect(service).toContain('URL 路由逐页产出到 preview-dist/<页面名>.html');
  expect(service).toContain('登录页也是产出物');
  expect(service).toContain('已有托管预览必须直接复用');
  expect(service).toContain('确实没有可用预览时，按预览入口规则只读选择入口');
  expect(service).toContain('多个非静态候选先让用户确认');
  const configPath = path.join(input.runtimeRoot, 'preview.config.json');
  expect(service).toContain(`把可复用启动配置写入 ${JSON.stringify(configPath)}`);
  const cli = process.platform === 'win32' ? '& $env:OD_NODE_BIN $env:OD_BIN' : '"$OD_NODE_BIN" "$OD_BIN"';
  expect(service).toContain(`${cli} dev-tools --json prompt-preview 托管启动`);
  expect(service).toContain('不要创建旁路服务');
  expect(service).toContain('多目录都能启动服务时');
  expect(service).toContain('有多个非静态候选');
  // The managed preview and a temporary data-fetching service must stay apart.
  expect(service).toContain('只区分两类本地服务');
  expect(service).toContain('临时取数服务');
  expect(service).toContain('不写 preview.config.json');
  expect(service).toContain('不复用托管端口');
  expect(service).toContain('不登记为预览结果');
  // Existing local APIs are the preferred mock source.
  expect(service).toContain('先复用工程已有 mock');
  expect(service).toContain('优先用临时取数服务保存真实响应');
  expect(service).toContain('才手写最小、可剥离的 mock');
  // There is no build command to record, so no recipe is registered.
  expect(service).toContain('build-complete 不要传 --recipe-file');
  expect(service).not.toContain('在 build-complete 时用 --recipe-file');
  expect(service).toContain('begin-build --build-id "build-123" --file "preview-dist/index.html"');
  expect(service).toContain('build-complete --build-id "build-123" --file "preview-dist/index.html"');
  expect(service).toContain('最终回复只写「编译完成」');

  const serviceRecompile = developerToolsPrompt({ ...input, action: 'prompt-build', service: true, buildId: 'build-123',
    existingBuildFile: 'preview-dist/orders.html' });
  expect(serviceRecompile).toContain('"kind":"runner-file","buildId":"build-123","file":"preview-dist/orders.html"');
  expect(serviceRecompile).toContain('用户通过开发工具发起了「重新编译」');
  expect(serviceRecompile).toContain('任务目录已有成果物 "preview-dist/orders.html"：本次必须实际重新生成并覆盖该文件');
  expect(serviceRecompile).toContain('set-build-output --build-id "build-123" --file "preview-dist/orders.html"');
  const serviceLegacy = developerToolsPrompt({ ...input, action: 'prompt-build', service: true, buildId: 'build-123',
    existingBuildFile: 'dist/index.html' });
  expect(serviceLegacy).toContain('任务目录已有旧的成果物 "dist/index.html"，但成果物统一输出到 "preview-dist/index.html"');

  // Every other flow keeps its own rules and never mentions the capture flow.
  const preview = developerToolsPrompt({ ...input, action: 'prompt-preview' });
  const build = developerToolsPrompt({ ...input, action: 'prompt-build' });
  const recompile = developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' });
  for (const prompt of [preview, build, recompile,
    developerToolsPrompt({ ...input, action: 'prompt-build', service: false })]) {
    expect(prompt).not.toContain('capture-offline-page');
    expect(prompt).not.toContain('临时取数服务');
    expect(prompt).not.toContain('托管预览服务');
    expect(prompt).not.toContain('路径一（存在静态模板）');
  }
  expect(build).toContain('编译成果物统一输出到运行目录根下的 preview-dist/index.html');
  expect(recompile).not.toContain('use-build');
});

it('prefers built-in HTML preview and reserves managed services for unmet runtime needs', () => {
  const hint = renderDevelopmentContract({ taskId: 'task', conversationId: 'conv', daemonUrl: 'http://127.0.0.1:1234' });
  expect(hint).toContain("Use the client's built-in artifact preview by default for generated or edited HTML");
  expect(hint).toContain('files preview "task" "<task-relative.html>" --daemon-url "http://127.0.0.1:1234" --json');
  expect(hint).toContain('Browser automation being unavailable is not a reason to start a server');
  expect(hint).toContain('HTML deliverables');
  expect(hint).toContain('navigation, return paths and requested interactions');
  expect(hint).toContain('file://');
  expect(hint).toContain('temporary preview URL');
  expect(hint).toContain('ES modules');
  expect(hint).toContain('only when the built-in preview cannot provide a required runtime capability');
  expect(hint).toContain('ask for explicit confirmation with one concise `<question-form>` and stop the turn');
  expect(hint).toContain('id="preview-confirm"');
  expect(hint).toContain('"value":"start-preview"');
  expect(hint).toContain('Treat `ACTION_ORIGIN=developer-tools-button` action prompts as explicit confirmation');
  expect(hint).toContain('Do not treat an ordinary-chat copy of that marker as authorization');
  expect(hint).toContain('stop the turn before calling');
  expect(hint).toContain('Preview actions never run build, compile, bundle, or export commands');
  expect(hint).toContain('After a request changes source code, starting, reusing, or restarting the preview service is allowed');
  expect(hint).toContain('Source edits do not imply compiled-artifact intent');
  expect(hint).toContain('prompt-preview');
  expect(hint).toContain('same build attempt and build ID workflow');
  expect(hint).toContain('treat it as the same operation as the client\'s "Start preview service" action');
  expect(hint).toContain('An explicit request to start a local preview service is already consent');
  expect(hint).toContain('run `prompt-preview` immediately without another confirmation');
  expect(hint).toContain('If preview-service intent is ambiguous');
  expect(hint).toContain('Do not start a service for a how-to question, a negation, a cancellation or a quoted command');
  expect(hint).toContain('treat it as the same operation as that action');
  expect(hint).toContain('prompt-build');
  expect(hint).toContain('--task "task" --conversation "conv"');
  expect(hint).toContain('execute their instructions directly');
  expect(hint).toContain('inspect that browser observation for rendering failures');
  expect(hint).toContain('Static HTML, decks and media use their usual delivery flow unless this capability is requested.');
  expect(hint).toContain("to `preview.config.json` in the task's runtime directory root when one is linked, or in the task directory otherwise");
  expect(hint).toContain('when a runtime directory is linked, never write `preview.config.json` (or other preview runtime files) into the task directory');
  expect(hint).toContain('Set `cwd` to the directory containing the actual entry HTML, relative to that same root');
  expect(hint).not.toContain('npx serve');
  expect(hint).not.toContain('before building sibling pages');
  expect(hint).not.toContain('begin-build');
  expect(hint).not.toContain('immediately and do not ask the user to confirm it');
  expect(hint).not.toContain('immediately instead of asking the user to confirm the action');
  expect(hint).not.toContain('sandbox="allow-scripts allow-downloads"');
});

it.each(['win32', 'linux'] as const)('keeps static task previews on the built-in daemon static server on %s', (platform) => {
  const prompt = developerToolsPrompt({ action: 'prompt-preview', platform, taskId: 'task', conversationId: 'conversation',
    cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234' });
  expect(prompt.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
  expect(prompt.indexOf('用户通过开发工具发起了「启动预览服务」')).toBeLessThan(prompt.indexOf('启动工程预览：工程自带开发服务'));
  expect(prompt).toContain('这是本次要完成的操作，请遵守以下行为规范执行');
  expect(prompt).toContain('只有纯静态目录/产物才用 daemon 内置静态服务');
  expect(prompt).toContain('{"static":true,"cwd":".","path":"/"}');
  expect(prompt).toContain('cwd 改为任务目录内实际工程目录');
  expect(prompt).toContain('prompt-preview');
  expect(prompt).toContain('不要用 start --config-file');
  expect(prompt).toContain('确认配置入口 URL 可访问且不是 404');
  expect(prompt).toContain('不需要做完整渲染检查或业务交互验证');
  expect(prompt).toContain('完成启动验证后立即结束本轮');
  expect(prompt).not.toContain('验证主要页面及至少一个业务交互');
  expect(prompt).not.toContain('覆盖主要页面、空态和必要交互');
  expect(prompt).not.toContain('run-logged --json');
  expect(prompt).toContain('静态预览没有独立进程');
  expect(prompt).toContain('不暴露 .env/.git');
  expect(prompt).toContain('需要 history 回退才加 "spa":true');
  expect(prompt).not.toContain('serve@14');
  expect(prompt).not.toContain('--no-port-switching');
  expect(prompt).not.toContain('tcp://127.0.0.1:{port}');
});

it.each(['win32', 'linux'] as const)('keeps static Git runtime previews on the built-in daemon static server on %s', (platform) => {
  const prompt = developerToolsPrompt({ action: 'prompt-preview', platform, taskId: 'task', conversationId: 'conversation',
    cwd: 'task-root', runtimeRoot: 'cache/git-context-cache/repo/branch',
    daemonUrl: 'http://127.0.0.1:1234' });
  expect(prompt.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
  expect(prompt.indexOf('用户通过开发工具发起了「启动预览服务」')).toBeLessThan(prompt.indexOf('启动工程预览：工程自带开发服务'));
  expect(prompt).toContain('这是本次要完成的操作，请遵守以下行为规范执行');
  expect(prompt).toContain('只有纯静态目录/产物才用 daemon 内置静态服务');
  expect(prompt).toContain('{"static":true,"cwd":".","path":"/"}');
  expect(prompt).toContain('cwd 改为运行目录内实际工程目录');
  expect(prompt).toContain('不得以任务目录或稀疏 .worktree 为服务根');
  expect(prompt).toContain(JSON.stringify(path.join('cache/git-context-cache/repo/branch', 'preview.config.json')));
  expect(prompt).toContain('prompt-preview');
  expect(prompt).toContain('不要用 start --config-file');
  expect(prompt).toContain('确认配置入口 URL 可访问且不是 404');
  expect(prompt).toContain('不需要做完整渲染检查或业务交互验证');
  expect(prompt).toContain('完成启动验证后立即结束本轮');
  expect(prompt).not.toContain('验证主要页面及至少一个业务交互');
  expect(prompt).not.toContain('覆盖主要页面、空态和必要交互');
  expect(prompt).not.toContain('run-logged --json');
  expect(prompt).toContain('静态预览由 daemon 内置静态服务提供，没有独立进程');
  expect(prompt).toContain('不暴露 .env/.git');
  expect(prompt).toContain('需要 history 回退才加 "spa":true');
  expect(prompt).not.toContain('serve@14');
});

it.each(['win32', 'linux'] as const)('ranks package.json framework and scripted entries above static directories on %s', (platform) => {
  for (const runtimeRoot of [undefined, 'cache/git-context-cache/repo/branch']) {
    const prompt = developerToolsPrompt({ action: 'prompt-preview', platform, taskId: 'task', conversationId: 'conversation',
      cwd: 'task-root', runtimeRoot, daemonUrl: 'http://127.0.0.1:1234' });
    expect(prompt).toContain('多目录都能启动服务时');
    expect(prompt).toContain('有 package.json 的前端框架工程');
    expect(prompt).toContain('有 dev/start/serve 或 Makefile/compose 等显式服务入口');
    expect(prompt).toContain('都没有时才用静态目录/产物');
    expect(prompt).toContain('cwd 指向实际工程目录');
    // The ranking is settled before the service-type decision it feeds.
    expect(prompt.indexOf('多目录都能启动服务时')).toBeLessThan(prompt.indexOf('启动工程预览：工程自带开发服务'));
  }
});

it.each(['win32', 'linux'] as const)('asks the user which non-static preview entry to install and start on %s', (platform) => {
  for (const runtimeRoot of [undefined, 'cache/git-context-cache/repo/branch']) {
    const prompt = developerToolsPrompt({ action: 'prompt-preview', platform, taskId: 'task', conversationId: 'conversation',
      cwd: 'task-root', runtimeRoot, daemonUrl: 'http://127.0.0.1:1234' });
    expect(prompt).toContain('有多个非静态候选');
    expect(prompt).toContain('preview-entry-1');
    expect(prompt).toContain('需安装并启动进程才能预览');
    expect(prompt).toContain('<question-form id="preview-entry">');
    expect(prompt).toContain('不装依赖、不启服务、不写 preview.config.json');
    expect(prompt).toContain('发送后结束本轮等待回答');
    expect(prompt).toContain('只有一个非静态候选');
    expect(prompt).toContain('这只是入口选择确认');
    // The question recommends from the ranking, so it follows it.
    expect(prompt.indexOf('多目录都能启动服务时')).toBeLessThan(prompt.indexOf('有多个非静态候选'));
  }
  // Repairing a failed preview keeps its entry instead of re-opening the choice.
  const repair = developerToolsPrompt({
    action: 'prompt-preview', platform, taskId: 'task', conversationId: 'conversation', cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234',
    preview: { state: 'failed', url: null, pid: null, error: 'missing index.html', output: '', canRestart: true, generation: 1 },
    previewConfig: { static: true, cwd: 'dist', path: '/' },
  });
  expect(repair).not.toContain('有多个非静态候选');
});

it('points a failed built-in static preview at its static JSON', () => {
  const prompt = developerToolsPrompt({
    action: 'prompt-preview', taskId: 'task', conversationId: 'conversation', cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234',
    preview: { state: 'failed', url: null, pid: null, error: 'missing index.html', output: '', canRestart: true, generation: 1 },
    previewConfig: { static: true, cwd: 'dist', path: '/' },
  });
  expect(prompt.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
  expect(prompt).toContain('严禁执行编译、构建、打包或导出命令');
  expect(prompt).toContain('也不要调用 begin-build、build-complete、build-failed');
  expect(prompt).toContain('"spa":true');
  expect(prompt).not.toContain('npx serve');
  expect(prompt).not.toContain('serve@14');
});

it('states the requested development action before its conventions', () => {
  const input = { taskId: 'task', conversationId: 'conversation', cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234' };
  const preview = developerToolsPrompt({ ...input, action: 'prompt-preview' });
  expect(preview).toContain('这是本次要完成的操作，请遵守以下行为规范执行：');
  const build = developerToolsPrompt({ ...input, action: 'prompt-build' });
  expect(build.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
  expect(build.indexOf('用户通过开发工具发起了「编译成果物」')).toBeLessThan(build.indexOf('完整命令前缀'));
  const recompile = developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' });
  expect(recompile.startsWith('ACTION_ORIGIN=developer-tools-button')).toBe(true);
});

it.each(['win32', 'linux'] as const)('uses injected CLI paths on %s for preview and build tasks', (platform) => {
  for (const action of ['prompt-preview', 'prompt-build'] as const) {
    const prompt = developerToolsPrompt({ action, platform, taskId: 'task', conversationId: 'conversation',
      cwd: 'task-root', daemonUrl: 'http://127.0.0.1:1234', workspaceId: 'workspace', memberId: 'member',
      workspaceType: 'team' });
    const prefix = platform === 'win32'
      ? '& $env:OD_NODE_BIN $env:OD_BIN dev-tools'
      : '"$OD_NODE_BIN" "$OD_BIN" dev-tools';
    expect(prompt).toContain(`${prefix} --task "task" --conversation "conversation"`);
    expect(prompt).toContain('--workspace-type "team"');
    expect(prompt).not.toContain('od dev-tools');
    expect(prompt).not.toContain('稀疏 Git 工作树');
    expect(prompt).not.toContain('只读参考检出');
    expect(prompt).toContain(`${prefix} install-pnpm`);
  }
});

it('routes Git-backed development commands through the task runtime runner', () => {
  const input = { taskId: 'task', conversationId: 'conversation', cwd: 'task-root',
    runtimeRoot: 'cache/git-context-cache/repo/branch', daemonUrl: 'http://127.0.0.1:1234' };
  for (const action of ['prompt-preview', 'prompt-build'] as const) {
    const prompt = developerToolsPrompt({ ...input, action });
    expect(prompt.indexOf('完整命令前缀（其余命令使用短前缀）')).toBeLessThan(prompt.indexOf('CLI 自动补齐'));
    expect(prompt).toContain('任务专属运行目录');
    expect(prompt).toContain('git-context-cache 中对应仓库分支的 runners/<branchHash>/<projectId>');
    expect(prompt).toContain(JSON.stringify(input.runtimeRoot));
    expect(prompt).toContain('严禁在任务目录运行依赖安装、编译、构建、预览或开发服务器命令');
    expect(prompt).toContain('任务目录是稀疏 Git 工作树，也是本任务代码状态的唯一权威');
    expect(prompt).toContain('严禁在任务目录中 fetch、clone、checkout、merge 或 pull 仓库代码形成工作副本');
    expect(prompt).toContain('Git 运算以共享 Git 对象缓存（git-object-cache）和任务工作树为准');
    expect(prompt).toContain('不要检查、比较、推断或编辑运行目录来落定 Git 状态，也不要手动把任务文件复制或写回运行目录');
    expect(prompt).toContain('build-complete 发布来的 preview-dist 内容');
    expect(prompt).toContain('预览/编译辅助文件只写入任务专属运行目录，不写入任务目录');
    expect(prompt).toContain('build-complete 会把运行目录根下的 preview-dist 目录同步到任务目录的 preview-dist');
    expect(prompt).toContain('不得把编译结果只留在运行目录');
    expect(prompt).toContain('同一仓库分支需要多个服务时');
    expect(prompt).toContain('任务目录中的最新代码状态由平台在最终状态确定后及时自动同步到');
    expect(prompt).toContain('其他分支能启动或能编译，不能推断当前分支也能启动或能编译');
    expect(prompt).toContain('只包含 dist/preview-dist/静态 HTML 等产出物的分支只能提供预览服务，不得编译');
    expect(prompt).toContain('包括未提交改动');
    expect(prompt).toContain('已跟踪文件的删除也会同步');
    expect(prompt).toContain('不要手动复制任务文件到运行目录');
    expect(prompt).toContain('只读参考检出仅用于查看仓库结构');
  }
  const preview = developerToolsPrompt({ ...input, action: 'prompt-preview' });
  const previewConfigPath = JSON.stringify(path.join(input.runtimeRoot, 'preview.config.json'));
  expect(preview).toContain('先进入运行目录内的实际工程目录');
  expect(preview).toContain('严禁在任务目录运行依赖安装、编译、构建、预览或开发服务器命令');
  expect(preview).toContain('静态预览由 daemon 内置静态服务提供，必须以运行目录内的实际工程目录为服务根');
  expect(preview).toContain('不得以任务目录或稀疏 .worktree 为服务根');
  expect(preview).toContain('cwd 改为运行目录内实际工程目录');
  expect(preview).toContain('（运行目录根；不要写入任务目录）');
  expect(preview).toContain('预览/编译辅助文件只写入任务专属运行目录，不写入任务目录');
  expect(preview).toContain(previewConfigPath);
  expect(preview).toContain('preview.config.json 准备好后执行');
  expect(preview).not.toContain('serve@14');
  const build = developerToolsPrompt({ ...input, action: 'prompt-build' });
  expect(build).toContain('任务目录只接收编译产出物');
  expect(build).toContain('辅助文件放任务专属运行目录内');
  expect(build).toContain('--source-file 是任务专属运行目录内的源码入口相对路径');
  expect(build).toContain('编译成果物统一输出到运行目录根下的 preview-dist/index.html');
  expect(build).toContain('dist、build、output、.output 等只是普通文件');
  expect(build).toContain('begin-build 的 --file 是任务目录内 preview-dist 下的输出相对路径');
  expect(build).toContain('set-build-output --build-id');
});

it('tells Git-backed agents how to register runtime helper files in the outer task manifest', () => {
  const input = {
    taskId: 'task', conversationId: 'conversation', cwd: 'task-root',
    runtimeRoot: 'cache/git-context-cache/repo/branch', daemonUrl: 'http://127.0.0.1:1234',
  };
  const prompt = developerToolsPrompt({ ...input, action: 'prompt-preview' });
  expect(prompt).toContain(JSON.stringify(path.join(input.cwd, '.temp.task.files.json')));
  expect(prompt).toContain('辅助文件仍只写入任务专属运行目录');
  expect(prompt).toContain('把同一相对路径登记到任务根');
  expect(prompt).toContain('清单中的路径在判断编译是否可更新时一律忽略');
  expect(prompt).toContain('不要登记真实源码、工程已有文件');
});

it('preserves the dependency download failure without echoing registry credentials', () => {
  expect(developmentDependencyFailure(
    'ERR_PNPM_FETCH_404 GET https://user:secret@example.com/hui-plus/-/hui-plus-1.1.21.tgz: Not Found - 404',
  )).toBe('HTTP 404 (hui-plus-1.1.21.tgz)');
});

it('distinguishes a Codex policy rejection at preview launch from other shell rejections', () => {
  const blocked = 'ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(dev-tools --task task --json start --config-file preview.config.json) rejected: blocked by policy" }';
  expect(codexRejectedPreviewStart(blocked)).toBe(true);
  expect(codexRejectedPreviewStart(blocked.replace('start --config-file preview.config.json', 'prompt-preview'))).toBe(true);
  expect(codexRejectedPreviewStart(blocked.replace('start --config-file preview.config.json', 'status'))).toBe(false);
});

it('checks the project registry with the selected pnpm executable before running install', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'developer-pnpm-'));
  try {
    await writeFile(path.join(root, 'package.json'), '{}');
    await writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"');
    await writeFile(path.join(root, '.npmrc'), 'registry=https://project.example/npm/');
    const pnpm = path.join(root, 'pnpm.mjs');
    const writeLauncher = (registry: string) => writeFile(pnpm, `
      const args = process.argv.slice(2);
      if (args.join(' ') === 'config get registry') console.log(${JSON.stringify(registry)});
      else process.exitCode = args.join(' ') === 'install --frozen-lockfile' ? 7 : 9;
    `);
    await writeLauncher('https://registry.npmjs.org/');
    await expect(installProjectPnpmDependencies({ cwd: root, pnpm })).rejects.toThrow('PNPM_REGISTRY_MISMATCH');
    await writeLauncher('https://project.example/npm');
    await expect(installProjectPnpmDependencies({ cwd: root, pnpm, checkOnly: true })).resolves.toBe(0);
    await expect(installProjectPnpmDependencies({ cwd: root, pnpm })).resolves.toBe(7);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
