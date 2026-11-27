import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  createProjectGitMergeRequest,
  parseGitLabMergeRequestPushUrl,
  prepareProjectGitWorktree,
  PROJECT_GIT_TASK_BRANCH_PREFIX,
} from '../src/git-workspace.js';
import { parseGitLabRemote } from '../src/project-git-gitlab.js';
import { writeProjectFile } from '../src/projects.js';

const execFileAsync = promisify(execFile);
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
const gitConfigurationEnvironmentKeys = [
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
] as const;
const originalGitConfigurationEnvironment = new Map(
  gitConfigurationEnvironmentKeys.map((key) => [key, process.env[key]] as const),
);

afterEach(async () => {
  for (const key of gitLabEnvironmentKeys) {
    const value = originalEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of gitConfigurationEnvironmentKeys) {
    const value = originalGitConfigurationEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function makeRepository(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.name', 'Test User'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await writeFile(path.join(dir, 'README.md'), 'main\n', 'utf8');
  await git(['add', 'README.md'], dir);
  await git(['commit', '-m', 'initial'], dir);
}

async function makeRemote(root: string): Promise<{
  remoteDir: string;
  seedDir: string;
}> {
  const seedDir = path.join(root, 'seed');
  const remoteDir = path.join(root, 'remote.git');
  await makeRepository(seedDir);
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '--bare', '-b', 'main', remoteDir], root);
  await git(['remote', 'add', 'origin', remoteDir], seedDir);
  await git(['push', 'origin', 'main:refs/heads/main'], seedDir);
  return { remoteDir, seedDir };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/gu, "'\\''")}'`;
}

async function installPushOptionHook(input: {
  logPath: string;
  mergeRequestUrl: string;
  remoteDir: string;
}): Promise<void> {
  await git(
    ['--git-dir', input.remoteDir, 'config', 'receive.advertisePushOptions', 'true'],
    input.remoteDir,
  );
  const hooksDir = path.join(input.remoteDir, 'hooks');
  const hookPath = path.join(hooksDir, 'pre-receive');
  const logPath = input.logPath.replace(/\\/gu, '/');
  await mkdir(hooksDir, { recursive: true });
  await writeFile(
    hookPath,
    `#!/bin/sh
cat >/dev/null
{
  printf 'count=%s\\n' "$GIT_PUSH_OPTION_COUNT"
  i=0
  while [ "$i" -lt "$GIT_PUSH_OPTION_COUNT" ]; do
    eval "option=\\$GIT_PUSH_OPTION_$i"
    printf 'option=%s\\n' "$option"
    i=$((i + 1))
  done
} > ${shellQuote(logPath)}
printf '%s\\n' ${shellQuote(input.mergeRequestUrl)} >&2
`,
    { encoding: 'utf8', mode: 0o755 },
  );
  await chmod(hookPath, 0o755);
}

async function prepareManagedGitFixture(
  projectId: string,
  repositoryUrlOverride?: string,
): Promise<{
  dataDir: string;
  metadata: ProjectMetadata;
  projectsRoot: string;
  remoteDir: string;
  repositoryUrl: string;
  taskBranch: string;
  worktreeRoot: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-mr-security-'));
  temporaryRoots.push(root);
  const dataDir = path.join(root, 'data');
  const projectsRoot = path.join(dataDir, 'projects');
  const { remoteDir } = await makeRemote(dataDir);
  const selectedBranch = 'main';
  const repositoryUrl = repositoryUrlOverride
    ?? 'https://gitlab.example.com/team/repo.git';
  const localMetadata = {
    kind: 'prototype',
    defaultGitBranch: {
      branch: selectedBranch,
      repositoryUrl: remoteDir,
    },
  } as unknown as ProjectMetadata;

  await prepareProjectGitWorktree({
    dataDir,
    metadata: localMetadata,
    projectId,
    projectsRoot,
  });
  const worktreeRoot = path.join(projectsRoot, projectId);
  const mappedRemote = pathToFileURL(remoteDir).toString();
  await git(['remote', 'set-url', 'origin', repositoryUrl], worktreeRoot);
  await git(
    ['config', `url.${mappedRemote}.insteadOf`, repositoryUrl],
    worktreeRoot,
  );
  await git(['config', '--worktree', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
  await git(['config', 'user.name', 'Test User'], worktreeRoot);
  await git(['config', 'user.email', 'test@example.com'], worktreeRoot);
  await writeProjectFile(
    projectsRoot,
    projectId,
    'index.html',
    '<!doctype html><p>task output</p>',
    {},
    localMetadata,
  );
  await git(
    ['add', '--sparse', '--all', '--', '.'],
    worktreeRoot,
  );
  await git(['commit', '-m', 'Add task outputs'], worktreeRoot);

  return {
    dataDir,
    metadata: {
      kind: 'prototype',
      defaultGitBranch: {
        branch: selectedBranch,
        repositoryUrl,
        worktreeState: 'active',
      },
    } as unknown as ProjectMetadata,
    projectsRoot,
    remoteDir,
    repositoryUrl,
    taskBranch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
    worktreeRoot,
  };
}

async function isolateGitCredentials(root: string): Promise<void> {
  const emptyConfig = path.join(root, 'empty-gitconfig');
  await writeFile(emptyConfig, '', 'utf8');
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
}

describe('project Git merge-request safety', () => {
  it('requires an API token only when an up-to-date push cannot create the MR', async () => {
    const projectId = 'project-git-security';
    const fixture = await prepareManagedGitFixture(projectId);
    await isolateGitCredentials(fixture.dataDir);
    const logPath = path.join(fixture.dataDir, 'remote-push-options.log');
    await installPushOptionHook({
      logPath,
      mergeRequestUrl: 'https://gitlab.example.com/team/repo/-/merge_requests/41',
      remoteDir: fixture.remoteDir,
    });
    for (const key of gitLabEnvironmentKeys) delete process.env[key];
    await git(
      ['push', 'origin', `HEAD:refs/heads/${fixture.taskBranch}`],
      fixture.worktreeRoot,
    );
    await rm(logPath, { force: true });
    const headBefore = await git(['rev-parse', 'HEAD'], fixture.worktreeRoot);
    const treeBefore = await git(['write-tree'], fixture.worktreeRoot);

    await expect(createProjectGitMergeRequest({
      dataDir: fixture.dataDir,
      description: 'Update task outputs',
      metadata: fixture.metadata,
      projectId,
      projectsRoot: fixture.projectsRoot,
    })).rejects.toMatchObject({ code: 'GIT_MR_TOKEN_REQUIRED' });

    await expect(readFile(logPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(git(
      ['--git-dir', fixture.remoteDir, 'rev-parse', '--verify', `refs/heads/${fixture.taskBranch}`],
      fixture.remoteDir,
    )).resolves.toBe(headBefore);
    await expect(git(['rev-parse', 'HEAD'], fixture.worktreeRoot)).resolves.toBe(headBefore);
    await expect(git(['write-tree'], fixture.worktreeRoot)).resolves.toBe(treeBefore);
  }, 120_000);

  it('creates a merge request from push options without an API token', async () => {
    const projectId = 'project-git-push-options';
    const fixture = await prepareManagedGitFixture(projectId);
    await isolateGitCredentials(fixture.dataDir);
    const logPath = path.join(fixture.dataDir, 'remote-push-options.log');
    const mergeRequestUrl =
      'https://gitlab.example.com/team/repo/-/merge_requests/42';
    await installPushOptionHook({
      logPath,
      mergeRequestUrl,
      remoteDir: fixture.remoteDir,
    });
    for (const key of gitLabEnvironmentKeys) delete process.env[key];

    await expect(createProjectGitMergeRequest({
      dataDir: fixture.dataDir,
      description: 'Update task outputs\n\nDescribe the merge request.',
      metadata: fixture.metadata,
      projectId,
      projectsRoot: fixture.projectsRoot,
    })).resolves.toMatchObject({
      branch: fixture.taskBranch,
      mergeRequestCreated: true,
      mergeRequestUrl,
      pushed: true,
      selectedBranch: 'main',
    });

    const hookOutput = await readFile(logPath, 'utf8');
    expect(hookOutput).toContain('count=4\n');
    expect(hookOutput).toContain('option=merge_request.create\n');
    expect(hookOutput).toContain('option=merge_request.target=main\n');
    expect(hookOutput).toContain('option=merge_request.title=Update task outputs\n');
    expect(hookOutput).toContain(
      'option=merge_request.description=Update task outputs  Describe the merge request.\n',
    );
    await expect(git(
      ['--git-dir', fixture.remoteDir, 'rev-parse', '--verify', `refs/heads/${fixture.taskBranch}`],
      fixture.remoteDir,
    )).resolves.toMatch(/^[0-9a-f]{40,64}$/u);
  }, 120_000);

  it('exchanges normal Git credentials for OAuth and creates the MR through the API', async () => {
    const requests: Array<{
      authorization: string | undefined;
      body: string;
      method: string | undefined;
      url: string | undefined;
    }> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        requests.push({
          authorization: request.headers.authorization,
          body,
          method: request.method,
          url: request.url,
        });

        if (request.method === 'POST' && request.url === '/oauth/token') {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({
            access_token: 'test-oauth-access-token',
            token_type: 'Bearer',
          }));
          return;
        }

        if (
          request.method === 'GET'
          && request.url?.startsWith(
            '/api/v4/projects/team%2Frepo/merge_requests?',
          )
        ) {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end('[]');
          return;
        }

        if (
          request.method === 'POST'
          && request.url === '/api/v4/projects/team%2Frepo/merge_requests'
        ) {
          response.writeHead(201, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({
            web_url: `${repositoryUrl.replace(/\.git$/u, '')}/-/merge_requests/43`,
          }));
          return;
        }

        response.writeHead(404);
        response.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('test GitLab server did not bind to a TCP port');
    }
    const repositoryUrl = `http://127.0.0.1:${address.port}/team/repo.git`;

    try {
      const projectId = 'project-git-credential-oauth';
      const fixture = await prepareManagedGitFixture(projectId, repositoryUrl);
      await git(
        ['--git-dir', fixture.remoteDir, 'config', 'receive.advertisePushOptions', 'true'],
        fixture.remoteDir,
      );
      await isolateGitCredentials(fixture.dataDir);
      await git([
        'config',
        'credential.helper',
        "!f() { printf 'username=yebo\\n'; printf 'password=account-password\\n'; }; f",
      ], fixture.worktreeRoot);
      for (const key of gitLabEnvironmentKeys) delete process.env[key];
      await git(
        ['push', 'origin', `HEAD:refs/heads/${fixture.taskBranch}`],
        fixture.worktreeRoot,
      );

      await expect(createProjectGitMergeRequest({
        dataDir: fixture.dataDir,
        description: 'Publish task outputs',
        metadata: fixture.metadata,
        projectId,
        projectsRoot: fixture.projectsRoot,
      })).resolves.toMatchObject({
        branch: fixture.taskBranch,
        mergeRequestCreated: true,
        mergeRequestUrl: `${repositoryUrl.replace(/\.git$/u, '')}/-/merge_requests/43`,
        pushed: true,
        selectedBranch: 'main',
      });

      expect(requests).toHaveLength(3);
      const [oauthRequest, lookupRequest, createRequest] = requests;
      expect(oauthRequest).toMatchObject({
        method: 'POST',
        url: '/oauth/token',
      });
      expect(new URLSearchParams(oauthRequest?.body).toString()).toBe(
        'grant_type=password&password=account-password&username=yebo',
      );
      expect(lookupRequest).toMatchObject({
        authorization: 'Bearer test-oauth-access-token',
        method: 'GET',
      });
      expect(lookupRequest?.url).toContain(
        '/api/v4/projects/team%2Frepo/merge_requests?',
      );
      expect(createRequest).toMatchObject({
        authorization: 'Bearer test-oauth-access-token',
        method: 'POST',
        url: '/api/v4/projects/team%2Frepo/merge_requests',
      });
      expect(new URLSearchParams(createRequest?.body).get('source_branch'))
        .toBe(fixture.taskBranch);

      await expect(readFile(
        path.join(fixture.dataDir, 'gitlab-tokens.json'),
        'utf8',
      )).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 120_000);
});

describe('parseGitLabMergeRequestPushUrl', () => {
  const remote = parseGitLabRemote('https://gitlab.example.com/team/repo.git')!;

  it('returns a merge request URL from the configured GitLab host', () => {
    expect(parseGitLabMergeRequestPushUrl(
      'remote: View merge request for feature/hd_project:\n'
        + 'remote:   https://gitlab.example.com/team/repo/-/merge_requests/42\n',
      remote,
    )).toBe('https://gitlab.example.com/team/repo/-/merge_requests/42');
  });

  it('ignores merge request URLs from another host', () => {
    expect(parseGitLabMergeRequestPushUrl(
      'remote: https://gitlab.other.example.com/team/repo/-/merge_requests/42\n',
      remote,
    )).toBeNull();
  });

  it('ignores ordinary push output', () => {
    expect(parseGitLabMergeRequestPushUrl(
      'To https://gitlab.example.com/team/repo.git\n'
        + ' * [new branch] feature/hd_project -> feature/hd_project\n',
      remote,
    )).toBeNull();
  });
});
