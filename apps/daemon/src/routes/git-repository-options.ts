import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Express, RequestHandler } from 'express';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';

import {
  createSharedGitRepository,
  findSharedGitRepository,
  listSharedGitRepositories,
  type SqliteDb,
} from '../db.js';
import { fetchSharedSpaceInfo } from '../http/hdw.js';
import { readSsoConfigFile, readSsoUsername } from '../http/hik_logins/hicoo.js';
import { getSharedSpaceMemberId, getSharedSpaceTeamId } from '../ids.js';
import type { PathDeps } from '../server-context.js';
import { isSupportedGitRemoteUrl } from './git-remote-branches.js';

const execFileAsync = promisify(execFile);

export interface SharedSpaceIdentity {
  workspaceId: string;
  workspaceMemberId: string;
}

export interface RegisterSharedGitRepositoryRoutesDeps {
  db: SqliteDb;
  paths: Pick<PathDeps, 'RUNTIME_DATA_DIR'>;
  http: { requireLocalDaemonRequest: RequestHandler };
}

async function resolveSharedSpaceIdentity(dataDir: string): Promise<SharedSpaceIdentity | null> {
  let username = readSsoUsername(dataDir);
  if (!username) username = readSsoConfigFile(dataDir)?.username?.trim() ?? '';
  if (!username) return null;

  let sharedSpace = null;
  try {
    sharedSpace = await fetchSharedSpaceInfo(dataDir);
  } catch {
    // The deterministic Shared Space identity is the documented fallback.
  }

  return {
    workspaceId: sharedSpace?.workspace_id?.trim() || getSharedSpaceTeamId(),
    workspaceMemberId: sharedSpace?.workspace_member_id?.trim()
      || getSharedSpaceMemberId(username),
  };
}

function isValidBranchName(value: string): boolean {
  return value.length > 0
    && value.length <= 250
    && value !== '@'
    && !value.startsWith('.')
    && !value.endsWith('/')
    && !value.endsWith('.')
    && !value.includes('..')
    && !value.includes('//')
    && !value.includes(' ')
    && !/[~^:?*[\]\\@{]/.test(value)
    && !/(?:^|\/)(?:HEAD)$/.test(value);
}

export function registerSharedGitRepositoryRoutes(
  app: Express,
  deps: RegisterSharedGitRepositoryRoutesDeps,
): void {
  const { requireLocalDaemonRequest } = deps.http;

  app.get('/api/git/repository-options', requireLocalDaemonRequest, async (_req, res) => {
    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json({
        ok: false,
        error: 'SSO_SESSION_REQUIRED',
        message: 'Sign in before loading shared-space Git repositories.',
      });
    }
    return res.json({
      ok: true,
      options: listSharedGitRepositories(
        deps.db,
        identity.workspaceId,
        identity.workspaceMemberId,
      ),
    });
  });

  app.post('/api/git/repository-options', requireLocalDaemonRequest, async (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    const repositoryUrl = typeof body?.repositoryUrl === 'string' ? body.repositoryUrl.trim() : '';
    const branch = typeof body?.branch === 'string' ? body.branch.trim() : '';
    if (!isSupportedGitRemoteUrl(repositoryUrl)) {
      return res.status(400).json({
        ok: false,
        error: 'UNSUPPORTED_GIT_URL',
        message: 'Only HTTP(S), SSH, and Git remote URLs are supported.',
      });
    }
    if (!isValidBranchName(branch)) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_GIT_BRANCH',
        message: 'Enter a valid Git branch name.',
      });
    }

    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json({
        ok: false,
        error: 'SSO_SESSION_REQUIRED',
        message: 'Sign in before creating a shared-space Git repository.',
      });
    }

    const repositoryUrlKey = normalizeGitRepositoryUrl(repositoryUrl);
    const existing = findSharedGitRepository(
      deps.db,
      identity.workspaceId,
      identity.workspaceMemberId,
      repositoryUrlKey,
      branch,
    );
    if (existing) {
      return res.status(409).json({
        ok: false,
        error: 'GIT_REPOSITORY_ALREADY_EXISTS',
        message: 'This repository and branch is already in your shared-space list.',
      });
    }

    try {
      await execFileAsync('git', ['check-ref-format', '--branch', branch], {
        timeout: 10_000,
        windowsHide: true,
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { stderr?: unknown };
      if (err?.code === 'ENOENT') {
        return res.status(400).json({
          ok: false,
          error: 'GIT_NOT_FOUND',
          message: 'Git is not installed or is not available in PATH.',
        });
      }
      return res.status(400).json({
        ok: false,
        error: 'INVALID_GIT_BRANCH',
        message: 'Enter a valid Git branch name.',
      });
    }

    try {
      const repository = deps.db.transaction(() => createSharedGitRepository(deps.db, {
        workspaceId: identity.workspaceId,
        workspaceMemberId: identity.workspaceMemberId,
        repositoryUrl,
        repositoryUrlKey,
        branch,
      }))();
      return res.status(201).json({ ok: true, repository });
    } catch (error) {
      const message = String((error as Error)?.message ?? '');
      if (message.includes('UNIQUE constraint failed')) {
        return res.status(409).json({
          ok: false,
          error: 'GIT_REPOSITORY_ALREADY_EXISTS',
          message: 'This repository and branch is already in your shared-space list.',
        });
      }
      throw error;
    }
  });
}
