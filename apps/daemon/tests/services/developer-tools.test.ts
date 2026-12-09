import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RepresentativePageObservation } from '@open-design/contracts';
import { isProcessAlive } from '@open-design/platform';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { codexRejectedPreviewStart, developmentDependencyFailure, developmentRunIsReady } from '../../src/services/development-run.js';
import { installProjectPnpmDependencies } from '../../src/services/developer-pnpm.js';
import { developerToolsPrompt } from '../../src/prompts/developer-tools.js';
import { renderDevelopmentContract } from '../../src/prompts/development-contract.js';
import { createServer } from 'node:http';

it('starts the first preview from the task Vite recipe and reuses a concurrent launch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'first-vite-preview-'));
  const service = createDeveloperToolsService();
  const config = { command: 'node', cwd: 'app', args: ['node_modules/vite/bin/vite.js',
    '--host', '127.0.0.1', '--port', '{port}', '--strictPort'], path: '/' };
  try {
    await mkdir(path.join(root, 'app'));
    const file = path.join(root, 'preview.config.json');
    await writeFile(file, JSON.stringify({ ...config, command: 'other-runtime' }));
    expect((await service.preparePreview('c', root)).status.preview.state).toBe('stopped');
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
      await expect(service.completeBuild('build', root, file, buildId)).rejects.toThrow('inline');
      await writeFile(path.join(root, file), '<html><style>body{color:black}</style><button onclick="this.textContent=1">0</button></html>');
      const build = (await service.completeBuild('build', root, file, buildId)).build!;
      expect(build.outputFile).toBe(file);
      const completion = { action: 'build', root, conversationId: 'build',
        tools: service, results: [{ kind: 'build', build }] } as const;
      await expect(developmentRunIsReady(completion)).resolves.toBe(true);
      await writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/changed.ts"></script>');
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
    expect(prompt).toContain('优先复用工程已有');
    expect(prompt).toContain('不改造原有业务逻辑');
    expect(prompt).toContain('移除 mock');
    expect(prompt).toContain('--conversation "conversation"');
    expect(prompt).toContain('--workspace "workspace"');
  }
  expect(preview).toContain('{port}');
  expect(preview).toContain('start --config-file');
  expect(preview).toContain('用返回的状态和 URL 验证页面');
  expect(build).toContain('file://');
  for (const instructions of [build,
    developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' }),
  ]) {
    expect(instructions).toContain('sandbox="allow-scripts allow-downloads"');
  }
  const recompile = developerToolsPrompt({ ...input, action: 'prompt-build', existingBuildFile: 'preview-dist/index.html' });
  expect(recompile).toContain('重新编译');
  expect(recompile).toContain('覆盖');
  expect(recompile).toContain('物化');
  expect(recompile).not.toContain('use-build');
  expect(build).toContain('页面已初始化');
  expect(build).toContain('run-logged --json --');
  expect(build).toContain('2>&1');
  expect(build).toContain('build-complete --build-id');
});

it('loads managed preview and build instructions only for the requested action', () => {
  const hint = renderDevelopmentContract({ taskId: 'task', conversationId: 'conv', daemonUrl: 'http://127.0.0.1:1234' });
  expect(hint).toContain('prompt-preview');
  expect(hint).toContain('prompt-build');
  expect(hint).toContain('--task "task" --conversation "conv"');
  expect(hint).toContain('use them directly');
  expect(hint).toContain('inspect that browser observation for rendering failures');
  expect(hint).not.toContain('before building sibling pages');
  expect(hint).not.toContain('begin-build');
  expect(hint).not.toContain('sandbox="allow-scripts allow-downloads"');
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
    expect(prompt).toContain('稀疏');
    expect(prompt).toContain(`${prefix} install-pnpm`);
  }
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

it('abandons an in-progress build when its conversation run stops', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'abandoned-build-'));
  const service = createDeveloperToolsService();
  try {
    await service.beginBuild('c', root);
    expect((await service.status('c', root)).build?.status).toBe('building');
    const reason = 'Build stopped because the conversation was stopped';
    expect((await service.abandonBuild('c', root, reason)).build).toMatchObject({ status: 'failed', error: reason });
    expect((await service.status('c', root)).build?.status).toBe('failed');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
