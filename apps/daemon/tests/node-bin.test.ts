import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isStandaloneNodeBin,
  resolveNodeCommand,
  resolveOpenDesignNodeBin,
  withNodeRuntimeEnv,
} from '../src/node-bin.js';

const win = process.platform === 'win32';
const join = (...parts: string[]) => (win ? path.win32.join(...parts) : path.posix.join(...parts));
const bundledName = win ? 'node.exe' : 'node';

describe('resolveOpenDesignNodeBin', () => {
  it('prefers an explicit OD_NODE_BIN over everything else', () => {
    expect(resolveOpenDesignNodeBin({
      env: { OD_NODE_BIN: '  /opt/hi-design/bin/node  ' },
      execPath: '/usr/bin/electron',
      platform: 'linux',
      resourceRoot: '/resources/hi-design-team',
      exists: () => true,
    })).toBe('/opt/hi-design/bin/node');
  });

  it('uses the Node build shipped next to the app resources', () => {
    const resourceRoot = win ? 'C:\\app\\resources\\hi-design-team' : '/app/resources/hi-design-team';
    const bundled = join(resourceRoot, 'bin', bundledName);
    expect(resolveOpenDesignNodeBin({
      env: {}, execPath: '/usr/bin/electron', platform: win ? 'win32' : 'linux', resourceRoot,
      exists: candidate => candidate === bundled,
    })).toBe(bundled);
  });

  it('falls back to the daemon executable when nothing is bundled', () => {
    expect(resolveOpenDesignNodeBin({
      env: {}, execPath: '/usr/bin/electron', platform: 'linux',
      resourceRoot: '/resources/hi-design-team', exists: () => false,
    })).toBe('/usr/bin/electron');
  });
});

describe('isStandaloneNodeBin', () => {
  const execPath = win ? 'C:\\app\\Hi Design Team.exe' : '/app/hi-design-team';
  const other = win ? 'C:\\app\\resources\\hi-design-team\\bin\\node.exe' : '/app/resources/hi-design-team/bin/node';

  it('rejects the daemon executable, missing files and relative paths', () => {
    expect(isStandaloneNodeBin(execPath, { execPath, platform: process.platform, exists: () => true })).toBe(false);
    expect(isStandaloneNodeBin(other, { execPath, platform: process.platform, exists: () => false })).toBe(false);
    expect(isStandaloneNodeBin('node', { execPath, platform: process.platform, exists: () => true })).toBe(false);
  });

  it('accepts a separate absolute runtime', () => {
    expect(isStandaloneNodeBin(other, { execPath, platform: process.platform, exists: () => true })).toBe(true);
  });
});

describe('withNodeRuntimeEnv', () => {
  const nodeBin = win ? 'C:\\app\\resources\\hi-design-team\\bin\\node.exe' : '/app/resources/hi-design-team/bin/node';
  const execPath = win ? 'C:\\app\\Hi Design Team.exe' : '/app/hi-design-team';
  const options = { nodeBin, execPath, platform: (win ? 'win32' : 'linux') as NodeJS.Platform, exists: () => true };

  it('drops every ELECTRON_RUN_AS_NODE spelling and puts the runtime first on PATH', () => {
    const other = win ? 'C:\\Windows\\System32' : '/usr/local/bin';
    const env = withNodeRuntimeEnv({
      ELECTRON_RUN_AS_NODE: '1',
      electron_run_as_node: '1',
      Path: other,
    }, options);
    expect(Object.keys(env).filter(key => /^electron_run_as_node$/i.test(key))).toEqual([]);
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')!;
    const parts = env[pathKey]!.split(path.delimiter);
    expect(parts[0]).toBe(path.dirname(nodeBin));
    expect(parts).toContain(other);
  });

  it('does not duplicate a PATH entry for the same runtime directory', () => {
    const dir = path.dirname(nodeBin);
    const env = withNodeRuntimeEnv({ PATH: dir }, options);
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')!;
    expect(env[pathKey]!.split(path.delimiter)).toEqual([dir]);
  });

  it('repairs a PATHEXT that cannot resolve an .exe on Windows', () => {
    if (!win) return;
    const env = withNodeRuntimeEnv({ PATHEXT: '.COM;.BAT' }, options);
    expect(env.PATHEXT).toMatch(/\.EXE/i);
  });

  it('leaves an Electron-as-Node child environment untouched', () => {
    const env = withNodeRuntimeEnv(
      { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin' },
      { ...options, nodeBin: execPath },
    );
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(env.PATH).toBe('/usr/bin');
  });
});

describe('resolveNodeCommand', () => {
  const nodeBin = win ? 'C:\\app\\resources\\hi-design-team\\bin\\node.exe' : '/app/resources/hi-design-team/bin/node';
  const execPath = win ? 'C:\\App\\Hi Design Team.exe' : '/app/hi-design-team';
  const options = { nodeBin, execPath, platform: (win ? 'win32' : 'linux') as NodeJS.Platform };

  it('maps bare node and the daemon executable onto the resolved runtime', () => {
    expect(resolveNodeCommand('node', options)).toBe(nodeBin);
    expect(resolveNodeCommand(execPath, options)).toBe(nodeBin);
    // Windows environment keys and paths are case-insensitive.
    if (win) expect(resolveNodeCommand(execPath.toUpperCase(), options)).toBe(nodeBin);
  });

  it('leaves other commands alone', () => {
    expect(resolveNodeCommand('pnpm', options)).toBe('pnpm');
    expect(resolveNodeCommand(win ? 'C:\\tools\\python.exe' : '/usr/bin/python3', options))
      .toBe(win ? 'C:\\tools\\python.exe' : '/usr/bin/python3');
  });
});
