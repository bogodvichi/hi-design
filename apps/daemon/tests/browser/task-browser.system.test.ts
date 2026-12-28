import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { TaskBrowserCommand } from '@open-design/contracts';
import { findBrowserExecutables } from '../../src/browser-sessions.js';
import { openPrivateBrowser } from '../../src/browser/private-browser.js';
import { createTaskBrowserService, parseTaskBrowserCommand } from '../../src/browser/task-browser.js';

const page = `<!doctype html><title>Browser fixture</title>
<input id="search" value="old value" disabled><button id="hint">Hint</button><output id="result"></output>
<script>
  const field = document.querySelector('#search');
  const result = document.querySelector('#result');
  const evidence = [];
  field.addEventListener('input', event => evidence.push(['input', event.isTrusted, field.value]));
  field.addEventListener('keydown', event => { if (event.key === 'Enter') result.textContent = field.value + ':' + event.isTrusted; });
  const hint = document.querySelector('#hint');
  hint.addEventListener('pointerenter', event => evidence.push(['hover', event.isTrusted]));
  hint.addEventListener('click', event => evidence.push(['click', event.isTrusted]));
</script>`;

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1')('drives all three preview modes in an installed Chromium browser', async () => {
  const root = await mkdtemp(join(tmpdir(), 'task-browser-system-'));
  const profiles = join(root, 'profiles');
  const service = createTaskBrowserService(profiles);
  const server = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/second' }).end(); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(page);
  });
  try {
    await writeFile(join(root, 'index.html'), page);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    const base = `http://127.0.0.1:${address.port}`;
    const targets = [{ kind: 'preview' }, { kind: 'file', file: 'index.html' }, { kind: 'iframe', file: 'index.html' }] as const;
    for (const target of targets) {
      const run = target.kind;
      const execute = (command: TaskBrowserCommand) => service.execute(run, root, command, base);
      const opened = await execute({ operation: 'open', target });
      expect(opened.state, opened.message).toBe('open');
      if (target.kind === 'preview') {
        expect((await execute({ operation: 'navigate', path: '/redirect' })).url).toBe(`${base}/second`);
        expect((await execute({ operation: 'navigate', path: '/second#section' })).url).toBe(`${base}/second#section`);
      } else if (target.kind === 'iframe') {
        expect((await execute({ operation: 'evaluate', expression: 'self.origin' })).value).toBe('null');
      } else {
        expect(opened.url).toMatch(/^file:/);
      }

      expect(await execute({ operation: 'waitFor', selector: '#search', state: 'attached' })).toMatchObject({ value: true });
      await expect(execute({ operation: 'waitFor', selector: '#search', state: 'enabled', timeoutMs: 150 })).rejects.toMatchObject({ code: 'PAGE_TIMEOUT' });
      await execute({ operation: 'evaluate', expression: 'requestAnimationFrame(() => { field.disabled = false; }); null' });
      expect(await execute({ operation: 'waitFor', selector: '#search', state: 'enabled' })).toMatchObject({ value: true });
      await execute({ operation: 'fill', selector: '#search', value: '设备' });
      await execute({ operation: 'press', key: 'Enter' });
      await execute({ operation: 'fill', selector: '#search', value: '' });
      await execute({ operation: 'hover', selector: '#hint' });
      await execute({ operation: 'click', selector: '#hint' });
      expect((await execute({ operation: 'evaluate', expression: '[result.value, evidence]' })).value).toEqual([
        '设备:true', [['input', true, '设备'], ['input', true, ''], ['hover', true], ['click', true]],
      ]);
      const screenshot = await execute({ operation: 'screenshot', region: { x: 4, y: 6, width: 120, height: 80 } });
      const png = Buffer.from(screenshot.screenshot ?? '', 'base64');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([120, 80]);
      const defaultCapture = Buffer.from((await execute({ operation: 'screenshot' })).screenshot ?? '', 'base64');
      expect([defaultCapture.readUInt32BE(16), defaultCapture.readUInt32BE(20)]).toEqual([1280, 800]);
      await service.closeRun(run);
      expect(await readdir(profiles)).toEqual([]);
      expect((await execute({ operation: 'logs' })).code).toBe('BROWSER_NOT_OPEN');
    }
  } finally {
    await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1' && process.platform === 'win32')('falls back after a default Windows browser fails and respects an explicit pin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'task-browser-default-'));
  const programs = join(root, 'broken-install');
  const broken = join(programs, 'Google', 'Chrome', 'Application');
  const profiles = join(root, 'profiles');
  const signal = AbortSignal.timeout(20_000);
  try {
    vi.stubEnv('OD_BROWSER_EXECUTABLE_PATH', undefined);
    const [installed] = findBrowserExecutables();
    expect(installed).toBeTruthy();
    await mkdir(broken, { recursive: true });
    const pinned = join(broken, 'chrome.exe');
    await writeFile(pinned, 'This fixture cannot start as an executable.');
    vi.stubEnv('OD_BROWSER_EXECUTABLE_PATH', pinned);
    await expect(openPrivateBrowser(profiles, 9, signal)).rejects.toMatchObject({ code: 'BROWSER_START_FAILED' });
    vi.stubEnv('OD_BROWSER_EXECUTABLE_PATH', join(broken, 'missing.exe'));
    await expect(openPrivateBrowser(profiles, 9, signal)).rejects.toMatchObject({ code: 'BROWSER_MISSING' });

    vi.stubEnv('OD_BROWSER_EXECUTABLE_PATH', undefined);
    const originalPrograms = process.env.PROGRAMFILES;
    vi.stubEnv('PROGRAMFILES', programs);
    // Keep the actual installation discoverable if it lived under the replaced root.
    if ([...findBrowserExecutables()].length === 1) vi.stubEnv('PROGRAMFILES(X86)', originalPrograms);
    expect([...findBrowserExecutables()][0]).toBe(pinned);
    const browser = await openPrivateBrowser(profiles, 9, signal);
    try { expect(await browser.command('Page.getFrameTree')).toBeDefined(); }
    finally { await browser.close(); }
    expect(await readdir(profiles)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1')('opens runner HTML with local assets but blocks scripts outside preview-dist', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runner-browser-'));
  const service = createTaskBrowserService(join(root, 'profiles'));
  try {
    const file = 'preview-dist/index.html';
    await mkdir(join(root, 'preview-dist'));
    await writeFile(join(root, file), '<script src="./app.js"></script><script src="../outside.js"></script>');
    await writeFile(join(root, 'preview-dist/app.js'), 'window.loaded = true');
    await writeFile(join(root, 'outside.js'), 'window.escaped = true');
    const target = { kind: 'runner-file', file, buildId: 'current' } as const;
    const result = await service.execute('run', root, parseTaskBrowserCommand({ operation: 'open', target }));
    expect(result.url).toMatch(/^file:/);
    expect(result.logs).toContainEqual(expect.objectContaining({ level: 'network' }));
    await service.execute('run', root, { operation: 'waitFor', selector: 'body', state: 'attached' });
    expect((await service.execute('run', root, { operation: 'evaluate', expression: '[!!window.loaded, !!window.escaped]' })).value)
      .toEqual([true, false]);
    await writeFile(join(root, file), '<button onclick="this.textContent=42">Go</button><script src="./app.js"></script>');
    const fixed = await service.execute('run', root, { operation: 'open', target });
    expect(fixed.state).toBe('open');
    expect(fixed.logs ?? []).toEqual([]);
    await service.execute('run', root, { operation: 'click', selector: 'button' });
    expect((await service.execute('run', root, { operation: 'evaluate', expression: 'document.body.innerText' })).value).toBe('42');
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);
