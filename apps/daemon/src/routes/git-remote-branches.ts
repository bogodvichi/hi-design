import { execFile, type ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitRemoteBranchesError, GitRemoteBranchesErrorCode, GitRemoteBranchesResponse, ProjectGitConnectionResponse } from '@open-design/contracts';
import type { Express, RequestHandler } from 'express';

import { projectGitRemoteUrlAttempts } from '../services/git-remote-url.js';

const execFileAsync = promisify(execFile);

export function isSupportedGitRemoteUrl(value: string): boolean {
  const input = value.trim();
  if (!input || input.length > 2048) return false;
  return /^(?:https?|ssh|git):\/\/\S+$/i.test(input)
    || /^[\w.-]+@\S+:\S+$/.test(input);
}

export function parseGitLsRemoteBranches(stdout: string): string[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = /^[0-9a-f]+\s+refs\/heads\/(.+)$/i.exec(line.trim());
    const branch = match?.[1];
    if (!branch) return [];
    return [branch];
  });
}

const errorMessages: Record<GitRemoteBranchesErrorCode, string> = {
  UNSUPPORTED_GIT_URL: 'Only HTTP(S), SSH, and Git remote URLs are supported.',
  GIT_NOT_FOUND: 'Git is not installed or is not available in PATH.',
  GIT_HTTP_CREDENTIALS_REQUIRED: 'Git could not obtain HTTPS credentials for the repository.',
  GIT_HTTP_AUTH_FAILED: 'The Git server rejected the HTTPS credentials.',
  GIT_SSH_AUTH_FAILED: 'The Git server rejected SSH authentication.',
  GIT_REPOSITORY_UNAVAILABLE: 'The repository was not found or is inaccessible.',
  GIT_TLS_FAILED: 'Git could not verify the server TLS certificate.',
  GIT_SSH_HOST_KEY_FAILED: 'Git could not verify the server SSH host key.',
  GIT_REMOTE_CONNECTION_FAILED: 'Git could not connect to the repository server.',
  GIT_REMOTE_TIMEOUT: 'The Git branch query timed out.',
  GIT_COMMAND_FAILED: 'Git could not list remote branches.',
};

function branchError(error: GitRemoteBranchesErrorCode): GitRemoteBranchesError {
  return { ok: false, error, message: errorMessages[error] };
}

function classifyGitError(error: ExecFileException & { stderr?: string }): GitRemoteBranchesErrorCode {
  if (error.code === 'ENOENT') return 'GIT_NOT_FOUND';

  const stderr = error.stderr ?? '';
  if ((error.killed && error.signal === 'SIGTERM') || /timed out|timeout was reached/i.test(stderr)) {
    return 'GIT_REMOTE_TIMEOUT';
  }
  if (/could not read (?:user ?name|password)/i.test(stderr)) return 'GIT_HTTP_CREDENTIALS_REQUIRED';
  if (/HTTP Basic: Access denied|Authentication failed|requested URL returned error: 401/i.test(stderr)) {
    return 'GIT_HTTP_AUTH_FAILED';
  }
  if (/permission denied \((?:publickey|password|keyboard-interactive)|too many authentication failures/i.test(stderr)) {
    return 'GIT_SSH_AUTH_FAILED';
  }
  if (/repository (?:not found|.*does not exist)|project .*could not be found|requested URL returned error: (?:403|404)/i.test(stderr)) {
    return 'GIT_REPOSITORY_UNAVAILABLE';
  }
  if (/SSL certificate problem|certificate verification failed|certificate verify failed|unable to get local issuer certificate/i.test(stderr)) {
    return 'GIT_TLS_FAILED';
  }
  if (/host key verification failed|remote host identification has changed/i.test(stderr)) {
    return 'GIT_SSH_HOST_KEY_FAILED';
  }
  if (/could not resolve (?:host|hostname|proxy)|failed to connect|connection refused|no route to host|network is unreachable|connection reset/i.test(stderr)) {
    return 'GIT_REMOTE_CONNECTION_FAILED';
  }
  return 'GIT_COMMAND_FAILED';
}

async function listRemoteHeads(
  remoteUrl: string,
  signal: AbortSignal,
  credentialPrompt: boolean,
  branch?: string,
): Promise<string[]> {
  const { stdout } = await execFileAsync(
    'git',
    ['ls-remote', '--heads', '--', remoteUrl, ...(branch ? [`refs/heads/${branch}`] : [])],
    {
      env: {
        ...process.env,
        LC_ALL: 'C',
        // Git itself has no TTY here; GCM can still show its desktop prompt when opted in.
        GIT_ASKPASS: '',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: credentialPrompt ? 'auto' : 'never',
        SSH_ASKPASS_REQUIRE: 'never',
      },
      signal,
      timeout: branch ? 15_000 : 120_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  return parseGitLsRemoteBranches(stdout);
}

async function queryRemoteBranches(
  url: string,
  signal: AbortSignal,
  credentialPrompt: boolean,
  branch?: string,
): Promise<GitRemoteBranchesResponse | GitRemoteBranchesError> {
  let code: GitRemoteBranchesErrorCode = 'GIT_COMMAND_FAILED';
  for (const remoteUrl of projectGitRemoteUrlAttempts(url)) {
    try {
      const branches = await listRemoteHeads(remoteUrl, signal, credentialPrompt, branch);
      return { ok: true, url, branches };
    } catch (error) {
      if (signal.aborted) break;
      // Keep the HTTPS failure in either order so the UI can request credentials.
      if (remoteUrl === url.trim() || /^https:\/\//i.test(remoteUrl)) {
        code = classifyGitError(error as ExecFileException & { stderr?: string });
      }
      if (code === 'GIT_NOT_FOUND') break;
    }
  }
  return branchError(code);
}

export async function checkProjectGitConnection(
  url: string,
  branch: string,
  signal: AbortSignal,
): Promise<ProjectGitConnectionResponse> {
  if (!isSupportedGitRemoteUrl(url) || !branch) return { status: 'unavailable' };
  const result = await queryRemoteBranches(url, signal, false, branch);
  if (result.ok) return { status: result.branches.includes(branch) ? 'connected' : 'unavailable' };
  switch (result.error) {
    case 'GIT_HTTP_CREDENTIALS_REQUIRED':
    case 'GIT_HTTP_AUTH_FAILED':
    case 'GIT_SSH_AUTH_FAILED':
      return { status: 'authentication' };
    case 'GIT_REMOTE_CONNECTION_FAILED':
    case 'GIT_REMOTE_TIMEOUT':
      return { status: 'network' };
    default:
      return { status: 'unavailable' };
  }
}

export function registerGitRemoteBranchRoutes(
  app: Express,
  deps: { http: { requireLocalDaemonRequest: RequestHandler } },
): void {
  const { requireLocalDaemonRequest } = deps.http;

  app.get('/api/git/remote-branches', requireLocalDaemonRequest, async (req, res) => {
    const url = String(req.query.url ?? '').trim();
    if (!isSupportedGitRemoteUrl(url)) {
      return res.status(400).json(branchError('UNSUPPORTED_GIT_URL'));
    }
    const credentialPrompt = req.query.credentialPrompt === '1';

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const result = await queryRemoteBranches(url, controller.signal, credentialPrompt);
    if (controller.signal.aborted) return;
    if (result.ok) return res.json(result);
    const code = result.error;
    const status = code === 'GIT_NOT_FOUND' ? 400 : code === 'GIT_REMOTE_TIMEOUT' ? 504 : 502;
    return res.status(status).json(result);
  });
}
