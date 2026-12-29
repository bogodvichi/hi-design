import { once } from 'node:events';
import express from 'express';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  checkProjectGitConnection,
  isSupportedGitRemoteUrl,
  parseGitLsRemoteBranches,
  registerGitRemoteBranchRoutes,
} from '../../src/routes/git-remote-branches.js';

describe('git remote branch route helpers', () => {
  it('parses only remote heads from git ls-remote output', () => {
    const stdout = [
      'abc123\trefs/heads/main',
      'def456\trefs/tags/v1.0.0',
      'abc789\trefs/heads/feature/search',
      'bcd123\trefs/heads/feature/hd_task-123',
      'bcd456\trefs/heads/feature/hdfoo',
      '',
    ].join('\n');

    expect(parseGitLsRemoteBranches(stdout)).toEqual([
      'main',
      'feature/search',
      // Legacy `feature/hd_<projectId>` task branches are no longer hidden:
      // managed tasks now run as independent HEAD worktrees of the linked
      // branch, so every remote head stays selectable.
      'feature/hd_task-123',
      'feature/hdfoo',
    ]);
  });

  it('accepts supported remote URL forms only', () => {
    expect(isSupportedGitRemoteUrl('https://gitlab.example.com/team/server.git')).toBe(true);
    expect(isSupportedGitRemoteUrl('git@gitlab.example.com:team/server.git')).toBe(true);
    expect(isSupportedGitRemoteUrl('file:///tmp/server.git')).toBe(false);
    expect(isSupportedGitRemoteUrl('')).toBe(false);
  });
});

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile }));

describe('project Git connection', () => {
  it.each([
    ['fatal: Could not resolve host: example.com', 'network'],
    ['fatal: Authentication failed for repository', 'authentication'],
    ['fatal: The requested URL returned error: 403', 'unavailable'],
    ['fatal: unable to access repository: Failed to connect', 'network'],
    ['remote: The project you were looking for could not be found', 'unavailable'],
    ['fatal: Authentication failed', 'authentication'],
  ])('reports %s without leaking the remote error', async (stderr, status) => {
    execFile.mockReset().mockImplementationOnce((_file, _args, _options, callback) => {
      callback(Object.assign(new Error(stderr), { stderr }));
    });
    await expect(checkProjectGitConnection('https://example.com/repo.git', 'main', new AbortController().signal))
      .resolves.toEqual({ status });
  });

  it.each([['main', 'connected'], ['deleted', 'unavailable']])('checks the exact branch %s', async (branch, status) => {
    execFile.mockReset().mockImplementation((_file, _args, _options, callback) => {
      callback(null, { stdout: 'abc123\trefs/heads/main\n' });
    });
    await expect(checkProjectGitConnection('https://example.com/team/repo.git', branch, new AbortController().signal))
      .resolves.toEqual({ status });
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    'https://example.com:8443/team/repo.git',
    'https://user@example.com/team/repo.git',
    'https://example.com/team/repo.git?ref=dev',
  ])('does not guess an SSH endpoint for %s', async (url) => {
    execFile.mockReset().mockImplementation((_file, _args, _options, callback) => {
      callback(Object.assign(new Error(), { stderr: 'fatal: Authentication failed' }));
    });
    await expect(checkProjectGitConnection(url, 'main', new AbortController().signal))
      .resolves.toEqual({ status: 'authentication' });
    expect(execFile).toHaveBeenCalledTimes(1);
  });
});

describe('git remote branch request failures', () => {
  it.each([
    ['fatal: could not read Username: terminal prompts disabled', {}, 'GIT_HTTP_CREDENTIALS_REQUIRED', 502],
    ['remote: HTTP Basic: Access denied', {}, 'GIT_HTTP_AUTH_FAILED', 502],
    ['git@example.com: Permission denied (publickey).', {}, 'GIT_SSH_AUTH_FAILED', 502],
    ['remote: Repository not found.', {}, 'GIT_REPOSITORY_UNAVAILABLE', 502],
    ['fatal: unable to access remote: SSL certificate problem', {}, 'GIT_TLS_FAILED', 502],
    ['Host key verification failed.', {}, 'GIT_SSH_HOST_KEY_FAILED', 502],
    ['fatal: unable to access remote: Could not resolve host', {}, 'GIT_REMOTE_CONNECTION_FAILED', 502],
    ['', { killed: true, signal: 'SIGTERM' }, 'GIT_REMOTE_TIMEOUT', 504],
    ['', { code: 'ENOENT' }, 'GIT_NOT_FOUND', 400],
    ['unexpected failure', {}, 'GIT_COMMAND_FAILED', 502],
  ] as const)('classifies Git failure %j (%j) as %s', async (stderr, details, code, status) => {
    const rawDetail = 'raw git output must not reach the client';
    execFile.mockReset().mockImplementationOnce((_file, _args, _options, callback) => {
      callback(Object.assign(new Error(rawDetail), details, { stderr: [stderr, rawDetail].join('\n') }));
    }).mockImplementationOnce((_file, _args, _options, callback) => {
      callback(Object.assign(new Error(), { stderr: 'Permission denied (publickey).' }));
    });

    const app = express();
    registerGitRemoteBranchRoutes(app, { http: { requireLocalDaemonRequest: (_req, _res, next) => next() } });
    const server = app.listen(0, '127.0.0.1');
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP address');
    const repo = 'https://example.com/team/repo.git';
    const response = await fetch(`http://127.0.0.1:${address.port}/api/git/remote-branches?url=${encodeURIComponent(repo)}`);

    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, error: code, message: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain(rawDetail);
    expect(execFile).toHaveBeenCalledWith('git', ['ls-remote', '--heads', '--', repo], expect.objectContaining({
      env: expect.objectContaining({
        GIT_ASKPASS: '',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      }),
    }), expect.any(Function));
  });

  it('allows Git Credential Manager to prompt when the request opts in', async () => {
    execFile.mockReset().mockImplementationOnce((_file, _args, _options, callback) => {
      callback(null, { stdout: 'abc123\trefs/heads/main\n' });
    });

    const app = express();
    registerGitRemoteBranchRoutes(app, { http: { requireLocalDaemonRequest: (_req, _res, next) => next() } });
    const server = app.listen(0, '127.0.0.1');
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP address');
    const repo = 'https://example.com/team/repo.git';
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/git/remote-branches?url=${encodeURIComponent(repo)}&credentialPrompt=1`,
    );

    expect(response.ok).toBe(true);
    await expect(response.json()).resolves.toMatchObject({ ok: true, branches: ['main'] });
    expect(execFile).toHaveBeenCalledWith('git', ['ls-remote', '--heads', '--', repo], expect.objectContaining({
      env: expect.objectContaining({
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'auto',
      }),
    }), expect.any(Function));
  });
});

describe('git remote branch transport fallback', () => {
  async function startBranchServer(): Promise<string> {
    const app = express();
    registerGitRemoteBranchRoutes(app, { http: { requireLocalDaemonRequest: (_req, _res, next) => next() } });
    const server = app.listen(0, '127.0.0.1');
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP address');
    return `http://127.0.0.1:${address.port}/api/git/remote-branches`;
  }

  it('lists branches over SSH when HTTPS lacks credentials and keeps the configured URL', async () => {
    const repo = 'https://iris.hikvision.com.cn/huidesign/platform/private-hik-designs-skills.git';
    const ssh = 'git@iris.hikvision.com.cn:huidesign/platform/private-hik-designs-skills.git';
    execFile.mockReset()
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(Object.assign(new Error(), { stderr: 'fatal: could not read Username: terminal prompts disabled' }));
      })
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(null, { stdout: 'abc123\trefs/heads/main\n' });
      });

    const response = await fetch(`${await startBranchServer()}?url=${encodeURIComponent(repo)}`);

    expect(await response.json()).toEqual({ ok: true, url: repo, branches: ['main'] });
    expect(execFile.mock.calls.map(([, args]) => args[3])).toEqual([repo, ssh]);
  });

  it('lists branches on the configured SSH address first', async () => {
    execFile.mockReset().mockImplementationOnce((_file, _args, _options, callback) => {
      callback(null, { stdout: 'abc123\trefs/heads/main\n' });
    });

    const repo = 'git@iris.hikvision.com.cn:yebo/hi-design.git';
    const response = await fetch(`${await startBranchServer()}?url=${encodeURIComponent(repo)}`);

    expect(response.ok).toBe(true);
    await expect(response.json()).resolves.toMatchObject({ ok: true, url: repo, branches: ['main'] });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledWith(
      'git',
      ['ls-remote', '--heads', '--', repo],
      expect.anything(),
      expect.any(Function),
    );
  });

  it('retries over HTTPS when SSH cannot list branches', async () => {
    execFile.mockReset()
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(Object.assign(new Error('ssh failed'), {
          stderr: 'git@iris.hikvision.com.cn: Permission denied (publickey).',
        }));
      })
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(null, { stdout: 'abc123\trefs/heads/main\n' });
      });

    const repo = 'git@iris.hikvision.com.cn:yebo/hi-design.git';
    const response = await fetch(`${await startBranchServer()}?url=${encodeURIComponent(repo)}`);

    expect(response.ok).toBe(true);
    // The response keeps the configured address; only the query used HTTPS.
    await expect(response.json()).resolves.toMatchObject({ ok: true, url: repo, branches: ['main'] });
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      'git',
      ['ls-remote', '--heads', '--', 'https://iris.hikvision.com.cn/yebo/hi-design.git'],
      expect.anything(),
      expect.any(Function),
    );
  });

  it('reports the HTTPS failure when neither address lists branches', async () => {
    execFile.mockReset()
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(Object.assign(new Error('ssh failed'), {
          stderr: 'git@iris.hikvision.com.cn: Permission denied (publickey).',
        }));
      })
      .mockImplementationOnce((_file, _args, _options, callback) => {
        callback(Object.assign(new Error('https failed'), {
          stderr: 'remote: HTTP Basic: Access denied',
        }));
      });

    const repo = 'git@iris.hikvision.com.cn:yebo/hi-design.git';
    const response = await fetch(`${await startBranchServer()}?url=${encodeURIComponent(repo)}`);

    expect(response.status).toBe(502);
    // Keep HTTPS credential recovery available when both transports fail.
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: 'GIT_HTTP_AUTH_FAILED' });
    expect(execFile).toHaveBeenCalledTimes(2);
  });
});
