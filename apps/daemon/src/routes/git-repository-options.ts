import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Express, RequestHandler } from 'express';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';

import {
  createSharedGitRepository,
  deleteSharedGitRepository,
  findSharedGitRepository,
  getSharedGitRepository,
  getProject,
  listSharedGitRepositories,
  updateSharedGitRepository,
  type SqliteDb,
} from '../db.js';
import { fetchSharedSpaceInfo } from '../http/hdw.js';
import { readSsoConfigFile, readSsoUsername } from '../http/hik_logins/hicoo.js';
import { getSharedSpaceMemberId, getSharedSpaceTeamId } from '../ids.js';
import { hasGitWorktreeMetadata } from '../projects.js';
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

interface ValidationError {
  status: 400;
  body: {
    ok: false;
    error: string;
    message: string;
  };
}

function requireRepositoryDraft(
  body: Record<string, unknown> | undefined,
): ValidationError | null {
  const repositoryUrl = typeof body?.repositoryUrl === 'string' ? body.repositoryUrl.trim() : '';
  const branch = typeof body?.branch === 'string' ? body.branch.trim() : '';
  if (!isSupportedGitRemoteUrl(repositoryUrl)) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'UNSUPPORTED_GIT_URL',
        message: 'Only HTTP(S), SSH, and Git remote URLs are supported.',
      },
    };
  }
  if (!isValidBranchName(branch)) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'INVALID_GIT_BRANCH',
        message: 'Enter a valid Git branch name.',
      },
    };
  }
  return null;
}

async function requireValidGitBranch(branch: string): Promise<ValidationError | null> {
  try {
    await execFileAsync('git', ['check-ref-format', '--branch', branch], {
      timeout: 10_000,
      windowsHide: true,
    });
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: unknown };
    if (err?.code === 'ENOENT') {
      return {
        status: 400,
        body: {
          ok: false,
          error: 'GIT_NOT_FOUND',
          message: 'Git is not installed or is not available in PATH.',
        },
      };
    }
    return {
      status: 400,
      body: {
        ok: false,
        error: 'INVALID_GIT_BRANCH',
        message: 'Enter a valid Git branch name.',
      },
    };
  }
  return null;
}

function unauthorized(message: string) {
  return {
    ok: false,
    error: 'SSO_SESSION_REQUIRED',
    message,
  };
}

function notFound(message: string) {
  return {
    ok: false,
    error: 'GIT_REPOSITORY_NOT_FOUND',
    message,
  };
}

const MANAGED_TASK_BRANCH_PATTERN = /^feature\/hd_/;

export interface EnsurePulledProjectGitRepositoryOptionDeps {
  db: SqliteDb;
  paths: Pick<PathDeps, 'RUNTIME_DATA_DIR'>;
  projectId: string;
}

function duplicate() {
  return {
    ok: false,
    error: 'GIT_REPOSITORY_ALREADY_EXISTS',
    message: 'This repository and branch is already in your shared-space list.',
  };
}

export function registerSharedGitRepositoryRoutes(
  app: Express,
  deps: RegisterSharedGitRepositoryRoutesDeps,
): void {
  const { requireLocalDaemonRequest } = deps.http;

  app.get('/api/git/repository-options', requireLocalDaemonRequest, async (_req, res) => {
    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json(unauthorized('Sign in before loading shared-space Git repositories.'));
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
    const draftError = requireRepositoryDraft(body);
    if (draftError) return res.status(draftError.status).json(draftError.body);

    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json(unauthorized('Sign in before creating a shared-space Git repository.'));
    }

    const repositoryUrl = typeof body?.repositoryUrl === 'string' ? body.repositoryUrl.trim() : '';
    const branch = typeof body?.branch === 'string' ? body.branch.trim() : '';
    const repositoryUrlKey = normalizeGitRepositoryUrl(repositoryUrl);
    const existing = findSharedGitRepository(
      deps.db,
      identity.workspaceId,
      identity.workspaceMemberId,
      repositoryUrlKey,
      branch,
    );
    if (existing) {
      return res.status(409).json(duplicate());
    }

    const branchError = await requireValidGitBranch(branch);
    if (branchError) return res.status(branchError.status).json(branchError.body);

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
        return res.status(409).json(duplicate());
      }
      throw error;
    }
  });

  app.put('/api/git/repository-options', requireLocalDaemonRequest, async (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_GIT_REPOSITORY_ID',
        message: 'A repository id is required.',
      });
    }

    const draftError = requireRepositoryDraft(body);
    if (draftError) return res.status(draftError.status).json(draftError.body);

    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json(unauthorized('Sign in before updating a shared-space Git repository.'));
    }

    const source = getSharedGitRepository(
      deps.db,
      identity.workspaceId,
      identity.workspaceMemberId,
      id,
    );
    if (!source) {
      return res.status(404).json(notFound('The shared-space Git repository was not found.'));
    }

    const repositoryUrl = typeof body?.repositoryUrl === 'string' ? body.repositoryUrl.trim() : '';
    const branch = typeof body?.branch === 'string' ? body.branch.trim() : '';
    const repositoryUrlKey = normalizeGitRepositoryUrl(repositoryUrl);
    const existing = findSharedGitRepository(
      deps.db,
      identity.workspaceId,
      identity.workspaceMemberId,
      repositoryUrlKey,
      branch,
    );
    if (existing && existing.id !== id) {
      return res.status(409).json(duplicate());
    }

    const branchError = await requireValidGitBranch(branch);
    if (branchError) return res.status(branchError.status).json(branchError.body);

    const repository = deps.db.transaction(() => updateSharedGitRepository(deps.db, {
      workspaceId: identity.workspaceId,
      workspaceMemberId: identity.workspaceMemberId,
      id,
      repositoryUrl,
      repositoryUrlKey,
      branch,
    }))();
    if (!repository) {
      return res.status(404).json(notFound('The shared-space Git repository was not found.'));
    }
    return res.json({ ok: true, repository });
  });

  app.delete('/api/git/repository-options', requireLocalDaemonRequest, async (req, res) => {
    const id = String(req.query.id ?? '').trim();
    if (!id) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_GIT_REPOSITORY_ID',
        message: 'A repository id is required.',
      });
    }

    const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
    if (!identity) {
      return res.status(401).json(unauthorized('Sign in before deleting a shared-space Git repository.'));
    }

    const deleted = deleteSharedGitRepository(
      deps.db,
      identity.workspaceId,
      identity.workspaceMemberId,
      id,
    );
    if (!deleted) {
      return res.status(404).json(notFound('The shared-space Git repository was not found.'));
    }
    return res.json({ ok: true, deleted: true });
  });
}

/**
 * A cloud pull can rebuild a Git task on a fresh daemon whose local
 * repository-option list has not been configured yet. Restore the selected
 * branch into that local list so the picker can resolve the task's binding.
 */
export async function ensurePulledProjectGitRepositoryOption(
  deps: EnsurePulledProjectGitRepositoryOptionDeps,
): Promise<void> {
  const project = getProject(deps.db, deps.projectId);
  const selection = project?.metadata?.defaultGitBranch;
  // Pull settlement can rebuild `.git` for a still-pending selection, so the
  // picker option must also be restored for pending bindings.
  if (!project || !hasGitWorktreeMetadata(project.metadata)) return;
  const repositoryUrl = selection?.repositoryUrl?.trim() ?? '';
  const branch = selection?.branch?.trim() ?? '';
  if (!isSupportedGitRemoteUrl(repositoryUrl)
    || !isValidBranchName(branch)
    || MANAGED_TASK_BRANCH_PATTERN.test(branch)) {
    return;
  }

  const identity = await resolveSharedSpaceIdentity(deps.paths.RUNTIME_DATA_DIR);
  if (!identity) return;

  const repositoryUrlKey = normalizeGitRepositoryUrl(repositoryUrl);
  const existing = findSharedGitRepository(
    deps.db,
    identity.workspaceId,
    identity.workspaceMemberId,
    repositoryUrlKey,
    branch,
  );
  if (existing) return;
  try {
    deps.db.transaction(() => createSharedGitRepository(deps.db, {
      workspaceId: identity.workspaceId,
      workspaceMemberId: identity.workspaceMemberId,
      repositoryUrl,
      repositoryUrlKey,
      branch,
    }))();
  } catch (error) {
    const message = String((error as Error)?.message ?? '');
    if (!message.includes('UNIQUE constraint failed')) throw error;
  }
}
