import { describe, expect, it } from 'vitest';

import {
  configureGitIdentity,
  type GitConfigRunner,
} from '../../src/services/git-identity.js';
import type { BufferedCommandResult } from '../../src/services/login-shell.js';

function commandResult(
  overrides: Partial<BufferedCommandResult> = {},
): BufferedCommandResult {
  return {
    ok: true,
    code: 0,
    stdout: '',
    stderr: '',
    error: null,
    ...overrides,
  };
}

function createGitConfigRunner(initialConfig: Record<string, string>) {
  const config = { ...initialConfig };
  const calls: string[][] = [];
  const runGit: GitConfigRunner = async (args) => {
    calls.push([...args]);
    if (args[2] === '--get') {
      const key = args[3];
      if (!key) throw new Error('missing config key');
      const value = config[key];
      return value === undefined
        ? commandResult({ ok: false, code: 1, error: new Error('config not found') })
        : commandResult({ stdout: value });
    }

    const key = args[2];
    const value = args[3];
    if (!key || value === undefined) throw new Error('missing config write');
    config[key] = value;
    return commandResult();
  };

  return { calls, config, runGit };
}

describe('configureGitIdentity', () => {
  it('sets both global identity fields when they are missing', async () => {
    const fake = createGitConfigRunner({});

    await configureGitIdentity('alice', { runGit: fake.runGit });

    expect(fake.config).toEqual({
      'user.name': 'alice',
      'user.email': 'alice@hikvision.com.cn',
    });
    expect(fake.calls).toEqual([
      ['config', '--global', '--get', 'user.name'],
      ['config', '--global', 'user.name', 'alice'],
      ['config', '--global', '--get', 'user.email'],
      ['config', '--global', 'user.email', 'alice@hikvision.com.cn'],
    ]);
  });

  it('sets only the missing email when user.name already exists', async () => {
    const fake = createGitConfigRunner({
      'user.name': 'Existing Name',
    });

    await configureGitIdentity('alice', { runGit: fake.runGit });

    expect(fake.config).toEqual({
      'user.name': 'Existing Name',
      'user.email': 'alice@hikvision.com.cn',
    });
    expect(fake.calls).not.toContainEqual(
      ['config', '--global', 'user.name', 'alice'],
    );
  });

  it('sets only the missing name when user.email already exists', async () => {
    const fake = createGitConfigRunner({
      'user.email': 'existing@example.com',
    });

    await configureGitIdentity('alice', { runGit: fake.runGit });

    expect(fake.config).toEqual({
      'user.name': 'alice',
      'user.email': 'existing@example.com',
    });
    expect(fake.calls).not.toContainEqual(
      ['config', '--global', 'user.email', 'alice@hikvision.com.cn'],
    );
  });

  it('preserves both fields when they are already configured', async () => {
    const fake = createGitConfigRunner({
      'user.name': 'Existing Name',
      'user.email': 'existing@example.com',
    });

    await configureGitIdentity('alice', { runGit: fake.runGit });

    expect(fake.config).toEqual({
      'user.name': 'Existing Name',
      'user.email': 'existing@example.com',
    });
    expect(fake.calls).toEqual([
      ['config', '--global', '--get', 'user.name'],
      ['config', '--global', '--get', 'user.email'],
    ]);
  });

  it('fails when Git reports a read error other than an unset value', async () => {
    const calls: string[][] = [];
    const runGit: GitConfigRunner = async (args) => {
      calls.push([...args]);
      return commandResult({
        ok: false,
        code: 128,
        stderr: 'fatal: unable to read config file',
        error: new Error('git failed'),
      });
    };

    await expect(configureGitIdentity('alice', { runGit })).rejects.toThrow(
      'Unable to read global Git config user.name',
    );
    expect(calls).toEqual([
      ['config', '--global', '--get', 'user.name'],
    ]);
  });
});
