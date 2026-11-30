import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Express, RequestHandler } from 'express';

const execFileAsync = promisify(execFile);

const MANAGED_TASK_BRANCH_PATTERN = /^feature\/hd_/;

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
    if (!branch || MANAGED_TASK_BRANCH_PATTERN.test(branch)) return [];
    return [branch];
  });
}

export function registerGitRemoteBranchRoutes(
  app: Express,
  deps: { http: { requireLocalDaemonRequest: RequestHandler } },
): void {
  const { requireLocalDaemonRequest } = deps.http;

  app.get('/api/git/remote-branches', requireLocalDaemonRequest, async (req, res) => {
    const url = String(req.query.url ?? '').trim();
    if (!isSupportedGitRemoteUrl(url)) {
      return res.status(400).json({
        ok: false,
        error: 'UNSUPPORTED_GIT_URL',
        message: 'Only HTTP(S), SSH, and Git remote URLs are supported.',
      });
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['ls-remote', '--heads', '--', url],
        {
          signal: controller.signal,
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return res.json({
        ok: true,
        url,
        branches: parseGitLsRemoteBranches(stdout),
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { name?: string; stderr?: unknown };
      if (err?.name === 'AbortError') return undefined;
      if (err?.code === 'ENOENT') {
        return res.status(400).json({
          ok: false,
          error: 'GIT_NOT_FOUND',
          message: 'Git is not installed or is not available in PATH.',
        });
      }

      const message = typeof err?.stderr === 'string' && err.stderr.trim()
        ? err.stderr.trim()
        : err?.message ?? 'git ls-remote failed.';
      return res.status(502).json({
        ok: false,
        error: 'GIT_COMMAND_FAILED',
        message,
      });
    }
  });
}
