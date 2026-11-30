import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isProcessAlive } from '@open-design/platform';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { developerToolsPrompt } from '../../src/prompts/developer-tools.js';
import { createServer } from 'node:http';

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
    await expect(service.stop('c', root, 'previous-instance')).rejects.toThrow('instance changed');
    expect((await service.status('c', root)).preview.instanceId).toBe(reattached.preview.instanceId);
    await service.shutdown();
    expect(await fetch(url).then(r => r.text())).toBe('already running');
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
      expect((await service.completeBuild('build', root, file, buildId)).build?.outputFile).toBe(file);
      expect((await service.status('other', root)).build).toBeNull();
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
  expect(build).toContain('file://');
  expect(build).toContain('build-complete --build-id');
});
