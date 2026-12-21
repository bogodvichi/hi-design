import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { createBrowserOpenInvocation, openBrowser, openLocalFileInDefaultBrowser } from '../src/browser/index.js';

describe('browser open helper', () => {
  it('opens URLs on Windows through cmd.exe instead of spawning the shell builtin directly', () => {
    const invocation = createBrowserOpenInvocation('win32', 'http://127.0.0.1:7456/');

    expect(invocation.command).toMatch(/cmd(?:\.exe)?$/i);
    expect(invocation.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(invocation.args[3]).toContain('start "" "http://127.0.0.1:7456/"');
    expect(invocation.options).toMatchObject({ windowsVerbatimArguments: true });
  });

  it('escapes cmd.exe metacharacters before opening Windows URLs', () => {
    const invocation = createBrowserOpenInvocation('win32', 'https://example.test/a b?q=%USERPROFILE%&name="A"');

    expect(invocation.args[3]).toMatch(/^"start "" /);
    expect(invocation.args[3]).toContain('"^%"USERPROFILE"^%"');
    expect(invocation.args[3]).toContain('name=""A""');
  });

  it('handles opener spawn errors without crashing the daemon', () => {
    const child = new EventEmitter() as ChildProcess;
    child.unref = vi.fn() as ChildProcess['unref'];
    const spawn = vi.fn(() => child);
    const warn = vi.fn();

    openBrowser('http://127.0.0.1:7456/', {
      platform: 'linux',
      spawn,
      warn,
    });

    expect(() => child.emit('error', new Error('spawn xdg-open ENOENT'))).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed to open browser'));
  });

  it('passes a local asset URL to the default web browser explicitly on macOS', async () => {
    const run = vi.fn<(command: string, args: string[]) => Promise<string>>()
      .mockResolvedValueOnce('/Applications/Google Chrome.app\n')
      .mockResolvedValueOnce('');
    const url = pathToFileURL('/tmp/交付 文件/theme #1.css', { windows: false });

    await expect(openLocalFileInDefaultBrowser(url, { platform: 'darwin', run })).resolves.toBe(true);
    expect(run).toHaveBeenNthCalledWith(1, '/usr/bin/osascript', [
      '-l', 'JavaScript', '-e', expect.stringContaining('URLForApplicationToOpenURL'),
    ]);
    expect(run).toHaveBeenNthCalledWith(2, '/usr/bin/open', ['-a', '/Applications/Google Chrome.app', url.href]);
    expect(url.href).toContain('theme%20%231.css');
  });

  it('reports an unavailable explicit browser launch without using file associations', async () => {
    const url = new URL('file:///tmp/asset.js');
    const run = vi.fn<(command: string, args: string[]) => Promise<string>>()
      .mockResolvedValueOnce('/Applications/Google Chrome.app\n')
      .mockRejectedValueOnce(new Error('Launch failed'));

    await expect(openLocalFileInDefaultBrowser(url, { platform: 'darwin', run })).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
    await expect(openLocalFileInDefaultBrowser(url, { platform: 'win32', run })).resolves.toBe(false);
    await expect(openLocalFileInDefaultBrowser(new URL('file://share/asset.js'), { platform: 'darwin', run })).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
