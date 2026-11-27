import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearStoredGitLabToken,
  ensureGitLabMergeRequest,
  exchangeGitLabPasswordForToken,
  getGitLabTokenStatus,
  getStoredGitLabToken,
  gitLabTokenFromEnvironment,
  parseGitCredentialOutput,
  parseGitLabRemote,
  resolveGitLabCredentialToken,
  resolveGitLabToken,
  setStoredGitLabToken,
  validateGitLabProjectAccess,
} from '../src/project-git-gitlab.js';

const temporaryRoots: string[] = [];
const gitLabEnvironmentKeys = [
  'GITLAB_OAUTH_TOKEN',
  'GITLAB_PRIVATE_TOKEN',
  'GITLAB_TOKEN',
  'GL_TOKEN',
] as const;
const originalEnvironment = new Map(
  gitLabEnvironmentKeys.map((key) => [key, process.env[key]] as const),
);

type TestGitLabFetch = (
  input: string | URL,
  init?: {
    body?: string;
    dispatcher?: unknown;
    headers?: Record<string, string>;
    method?: string;
    redirect?: 'error';
    signal?: AbortSignal;
  },
) => Promise<Response>;

function remote(url: string) {
  const parsed = parseGitLabRemote(url);
  if (!parsed) throw new Error(`failed to parse test remote: ${url}`);
  return parsed;
}

async function makeDataDir(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-gitlab-client-'));
  temporaryRoots.push(root);
  return root;
}

function clearGitLabEnvironment(): void {
  for (const key of gitLabEnvironmentKeys) delete process.env[key];
}

beforeEach(() => {
  clearGitLabEnvironment();
});

afterEach(async () => {
  for (const key of gitLabEnvironmentKeys) {
    const value = originalEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

describe('GitLab credential resolution', () => {
  it('parses credential-helper output without exposing it elsewhere', () => {
    expect(parseGitCredentialOutput('username=yebo\npassword=secret\n')).toEqual({
      username: 'yebo',
      password: 'secret',
    });
    expect(parseGitCredentialOutput('username=oauth2\npassword=oauth-secret\n')).toEqual({
      username: 'oauth2',
      password: 'oauth-secret',
    });
    expect(parseGitCredentialOutput('username=yebo\n')).toBeNull();
    expect(parseGitCredentialOutput('')).toBeNull();
  });

  it('exchanges a normal Git account password for a short-lived OAuth token', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn<TestGitLabFetch>(async (endpoint, init) => {
      expect(endpoint).toBe('https://gitlab.example.com/oauth/token');
      expect(init).toMatchObject({
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        method: 'POST',
        redirect: 'error',
      });
      expect(new URLSearchParams(init?.body).toString()).toBe(
        'grant_type=password&password=account-password&username=yebo',
      );
      return Response.json({
        access_token: 'short-lived-oauth-token',
        expires_in: 7_200,
        token_type: 'Bearer',
      });
    });

    await expect(exchangeGitLabPasswordForToken({
      credential: { password: 'account-password', username: 'yebo' },
      fetchImpl,
      remote: repositoryRemote,
    })).resolves.toEqual({
      scheme: 'bearer',
      value: 'short-lived-oauth-token',
    });
  });

  it('uses existing OAuth and PAT credentials without a password exchange', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn<TestGitLabFetch>(async () => {
      throw new Error('fetch should not run');
    });

    await expect(resolveGitLabCredentialToken({
      credential: { password: 'oauth-access-token', username: 'oauth2' },
      fetchImpl,
      remote: repositoryRemote,
    })).resolves.toEqual({
      scheme: 'bearer',
      value: 'oauth-access-token',
    });
    await expect(resolveGitLabCredentialToken({
      credential: { password: 'glpat-existing-token', username: 'yebo' },
      fetchImpl,
      remote: repositoryRemote,
    })).resolves.toEqual({
      scheme: 'private-token',
      value: 'glpat-existing-token',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects password exchange over a non-loopback HTTP origin', async () => {
    await expect(exchangeGitLabPasswordForToken({
      credential: { password: 'secret', username: 'yebo' },
      remote: remote('http://gitlab.example.com/team/design.git'),
    })).rejects.toMatchObject({ failure: 'auth' });
  });

  it('uses Git credentials after stored and environment credentials', async () => {
    const dataDir = await makeDataDir();
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const credentialResolver = vi.fn(async () => ({
      scheme: 'private-token' as const,
      value: 'credential-secret',
    }));

    await expect(getGitLabTokenStatus(
      dataDir,
      repositoryRemote,
      credentialResolver,
    )).resolves.toEqual({
      configured: true,
      source: 'git-credential',
    });
    await expect(resolveGitLabToken({
      dataDir,
      remote: repositoryRemote,
      resolveGitCredentialToken: credentialResolver,
    })).resolves.toEqual({
      source: 'git-credential',
      token: { scheme: 'private-token', value: 'credential-secret' },
    });

    process.env.GITLAB_PRIVATE_TOKEN = 'environment-secret';
    await expect(getGitLabTokenStatus(
      dataDir,
      repositoryRemote,
      credentialResolver,
    )).resolves.toEqual({
      configured: true,
      source: 'environment',
    });
    await expect(resolveGitLabToken({
      dataDir,
      remote: repositoryRemote,
      resolveGitCredentialToken: credentialResolver,
    })).resolves.toEqual({
      source: 'environment',
      token: { scheme: 'private-token', value: 'environment-secret' },
    });
  });
});

describe('GitLab token storage', () => {
  it('isolates tokens by host and resolves request, stored, then environment tokens', async () => {
    const dataDir = await makeDataDir();
    const firstRemote = remote('https://gitlab.example.com/team/design.git');
    const secondRemote = remote('https://gitlab.other.example.com/team/design.git');

    await setStoredGitLabToken(dataDir, firstRemote, {
      scheme: 'private-token',
      value: 'stored-first',
    });
    await setStoredGitLabToken(dataDir, secondRemote, {
      scheme: 'private-token',
      value: 'stored-second',
    });

    await expect(getStoredGitLabToken(dataDir, firstRemote)).resolves.toEqual({
      scheme: 'private-token',
      value: 'stored-first',
    });
    await expect(getStoredGitLabToken(dataDir, secondRemote)).resolves.toEqual({
      scheme: 'private-token',
      value: 'stored-second',
    });
    await expect(getStoredGitLabToken(
      dataDir,
      remote('https://gitlab.third.example.com/team/design.git'),
    )).resolves.toBeNull();

    process.env.GITLAB_PRIVATE_TOKEN = 'environment-token';
    await expect(resolveGitLabToken({ dataDir, remote: firstRemote })).resolves.toEqual({
      source: 'stored',
      token: { scheme: 'private-token', value: 'stored-first' },
    });
    await expect(resolveGitLabToken({
      dataDir,
      explicitToken: 'request-token',
      remote: firstRemote,
    })).resolves.toEqual({
      source: 'request',
      token: { scheme: 'private-token', value: 'request-token' },
    });
    await expect(resolveGitLabToken({
      dataDir,
      remote: remote('https://gitlab.environment.example.com/team/design.git'),
    })).resolves.toEqual({
      source: 'environment',
      token: { scheme: 'private-token', value: 'environment-token' },
    });

    process.env.GITLAB_OAUTH_TOKEN = 'environment-oauth-token';
    expect(gitLabTokenFromEnvironment()).toEqual({
      scheme: 'bearer',
      value: 'environment-oauth-token',
    });
  });

  it('reports token status without returning token plaintext and supports clearing', async () => {
    const dataDir = await makeDataDir();
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const secret = 'glpat-this-must-never-be-returned';

    await expect(getGitLabTokenStatus(dataDir, repositoryRemote)).resolves.toEqual({
      configured: false,
      source: null,
    });
    await setStoredGitLabToken(dataDir, repositoryRemote, {
      scheme: 'private-token',
      value: secret,
    });

    const status = await getGitLabTokenStatus(dataDir, repositoryRemote);
    expect(status).toEqual({ configured: true, source: 'stored' });
    expect(JSON.stringify(status)).not.toContain(secret);

    await clearStoredGitLabToken(dataDir, repositoryRemote);
    await expect(getGitLabTokenStatus(dataDir, repositoryRemote)).resolves.toEqual({
      configured: false,
      source: null,
    });
  });
});

describe('GitLab API client', () => {
  it('validates project access with the encoded project path and API token header', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn<TestGitLabFetch>(
      async () => new Response('{}', { status: 200 }),
    );

    await validateGitLabProjectAccess({
      fetchImpl,
      remote: repositoryRemote,
      token: { scheme: 'private-token', value: 'api-token' },
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetchImpl.mock.calls[0]!;
    expect(endpoint).toBe('https://gitlab.example.com/api/v4/projects/team%2Fdesign');
    expect(init).toMatchObject({
      headers: {
        Accept: 'application/json',
        'PRIVATE-TOKEN': 'api-token',
      },
      method: 'GET',
      redirect: 'error',
    });
  });

  it('returns an existing open merge request without creating another one', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn<TestGitLabFetch>(async () => Response.json([
      { web_url: 'https://gitlab.example.com/team/design/-/merge_requests/17' },
    ]));

    await expect(ensureGitLabMergeRequest({
      description: 'Update task outputs',
      fetchImpl,
      remote: repositoryRemote,
      sourceBranch: 'feature/hd_project',
      targetBranch: 'main',
      title: 'Update task outputs',
      token: { scheme: 'private-token', value: 'api-token' },
    })).resolves.toEqual({
      created: false,
      url: 'https://gitlab.example.com/team/design/-/merge_requests/17',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(endpoint));
    expect(url.searchParams.get('state')).toBe('opened');
    expect(url.searchParams.get('source_branch')).toBe('feature/hd_project');
    expect(url.searchParams.get('target_branch')).toBe('main');
    expect(init?.method).toBe('GET');
  });

  it('creates a merge request with form-encoded branch and description fields', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn(async (_endpoint: string | URL, init?: {
      body?: string;
      method?: string;
    }) => {
      if (init?.method === 'GET') return Response.json([]);
      return Response.json({
        web_url: 'https://gitlab.example.com/team/design/-/merge_requests/18',
      }, { status: 201 });
    });

    await expect(ensureGitLabMergeRequest({
      description: 'Ship the generated campaign page',
      fetchImpl,
      remote: repositoryRemote,
      sourceBranch: 'feature/hd_project',
      targetBranch: 'test-dev-1',
      title: 'Ship the generated campaign page',
      token: { scheme: 'private-token', value: 'api-token' },
    })).resolves.toEqual({
      created: true,
      url: 'https://gitlab.example.com/team/design/-/merge_requests/18',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, createInit] = fetchImpl.mock.calls[1]!;
    expect(createInit?.method).toBe('POST');
    const body = new URLSearchParams(createInit?.body);
    expect(body.get('source_branch')).toBe('feature/hd_project');
    expect(body.get('target_branch')).toBe('test-dev-1');
    expect(body.get('title')).toBe('Ship the generated campaign page');
    expect(body.get('description')).toBe('Ship the generated campaign page');
    expect(body.get('remove_source_branch')).toBe('false');
  });

  it('requeries after a merge-request creation race', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response('conflict', { status: 409 }))
      .mockResolvedValueOnce(Response.json([
        { web_url: 'https://gitlab.example.com/team/design/-/merge_requests/19' },
      ]));

    await expect(ensureGitLabMergeRequest({
      description: 'Update task outputs',
      fetchImpl,
      remote: repositoryRemote,
      sourceBranch: 'feature/hd_project',
      targetBranch: 'main',
      title: 'Update task outputs',
      token: { scheme: 'private-token', value: 'api-token' },
    })).resolves.toEqual({
      created: false,
      url: 'https://gitlab.example.com/team/design/-/merge_requests/19',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403])('maps HTTP %s to an authentication failure', async (status) => {
    await expect(validateGitLabProjectAccess({
      fetchImpl: async () => new Response('unauthorized', { status }),
      remote: remote('https://gitlab.example.com/team/design.git'),
      token: { scheme: 'private-token', value: 'rejected-token' },
    })).rejects.toMatchObject({ failure: 'auth' });
  });

  it('distinguishes TLS, network, and redirect failures', async () => {
    const repositoryRemote = remote('https://gitlab.example.com/team/design.git');
    const token = { scheme: 'private-token' as const, value: 'api-token' };
    const tlsError = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });

    await expect(validateGitLabProjectAccess({
      fetchImpl: async () => {
        throw tlsError;
      },
      remote: repositoryRemote,
      token,
    })).rejects.toMatchObject({ failure: 'tls' });

    await expect(validateGitLabProjectAccess({
      fetchImpl: async () => {
        throw new Error('connection refused');
      },
      remote: repositoryRemote,
      token,
    })).rejects.toMatchObject({ failure: 'network' });

    const redirectFetch = vi.fn(async (_endpoint: string | URL, init?: {
      redirect?: string;
    }) => {
      expect(init?.redirect).toBe('error');
      throw new TypeError('unexpected redirect');
    });
    await expect(validateGitLabProjectAccess({
      fetchImpl: redirectFetch,
      remote: repositoryRemote,
      token,
    })).rejects.toMatchObject({ failure: 'network' });
  });
});
