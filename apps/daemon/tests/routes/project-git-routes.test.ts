import http from 'node:http';
import { execFile } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectGitRunnerChange,
  ProjectGitRunnerRefreshResult,
} from '@open-design/contracts';

import {
  gitContextRunnerPath,
  repositoryObjectCachePath,
} from '../../src/git-cache-paths.js';
import {
  createProjectGitCommit,
  ensureProjectGitRuntimeCheckout,
  fetchSelectedProjectGitBranch,
  getProjectGitCommitMessageContext,
  isProjectGitRuntimeRunnerReady,
  ProjectGitOperationError,
  pushProjectGitBranch,
  removeProjectGitWorktree as removeProjectGitWorktreeMock,
} from '../../src/git-workspace.js';
import {
  GitRunnerWritebackError,
  reconcileGitRunnerWriteback,
} from '../../src/services/git-runner-writeback.js';
import { registerProjectGitRoutes } from '../../src/routes/project/git.js';

vi.mock('../../src/git-workspace.js', () => ({
  getProjectGitCommitMessageContext: vi.fn(),
  fetchSelectedProjectGitBranch: vi.fn(),
  isProjectGitRuntimeRunnerReady: vi.fn(async () => true),
  createProjectGitCommit: vi.fn(),
  pushProjectGitBranch: vi.fn(),
  removeProjectGitWorktree: vi.fn(),
  ensureProjectGitRuntimeCheckout: vi.fn(async () => undefined),
  projectWorktreePreparationState: vi.fn(() => false),
  projectWorktreePreparations: new Map(),
  ProjectGitOperationError: class ProjectGitOperationError extends Error {
    constructor(message: string, readonly code: string) {
      super(message);
    }
  },
}));

vi.mock('../../src/services/git-runner-writeback.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/git-runner-writeback.js')>();
  return {
    ...actual,
    // Route orchestration tests replace this seam; repository-page tests keep
    // the real implementation as the default.
    reconcileGitRunnerWriteback: vi.fn(actual.reconcileGitRunnerWriteback),
  };
});

const commitProject = vi.mocked(createProjectGitCommit);
const getCommitContext = vi.mocked(getProjectGitCommitMessageContext);
const createCommit = vi.mocked(createProjectGitCommit);
const getFetchSelected = vi.mocked(fetchSelectedProjectGitBranch);
const isRunnerReady = vi.mocked(isProjectGitRuntimeRunnerReady);
const pushLinkedBranch = vi.mocked(pushProjectGitBranch);
const removeProjectGitWorktree = vi.mocked(removeProjectGitWorktreeMock);
const reconcileRunnerWriteback = vi.mocked(reconcileGitRunnerWriteback);
const realReconcileRunnerWriteback = reconcileRunnerWriteback.getMockImplementation();
const execFileAsync = promisify(execFile);

let server: http.Server | null = null;
const temporaryRoots: string[] = [];

const EMPTY_RUNNER_CHANGE: ProjectGitRunnerChange = {
  updatedPaths: [],
  mergedPaths: [],
  conflictedPaths: [],
  removedPaths: [],
};

function completeWritebackResult() {
  return {
    written: [],
    unchanged: 0,
    conflicted: [],
    superseded: [],
    failed: [],
    skipped: [],
    complete: true,
  };
}

function incompleteWritebackResult() {
  return {
    written: [],
    unchanged: 0,
    conflicted: ['pages/index.html'],
    superseded: [],
    failed: [],
    skipped: [],
    complete: false,
  };
}

/** Mock the origin fetch without coupling it to this task's runner refresh. */
function mockManagedFetch(): void {
  getFetchSelected.mockImplementation(async (input) => ({
    projectId: input.projectId,
    branch: 'main',
    selectedBranch: 'main',
    upstreamCommit: 'abc123',
    fetchedAt: '2026-01-01T00:00:00.000Z',
  }));
}

function mockCompleteWriteback(): void {
  reconcileRunnerWriteback.mockResolvedValue(completeWritebackResult());
}

function sendTestApiError(
  res: express.Response,
  status: number,
  code: string,
  message: string,
  init?: { details?: unknown },
): express.Response {
  return res.status(status).json({
    error: {
      code,
      message,
      ...(init?.details === undefined ? {} : { details: init.details }),
    },
  });
}

function createTestApp(): express.Express {
  const app = express();
  app.use(express.json());
  registerProjectGitRoutes(app, {
    db: {},
    http: {
      sendApiError: sendTestApiError,
    },
    paths: {
      PROJECTS_DIR: '/tmp/unused-projects',
      RUNTIME_DATA_DIR: '/tmp/unused-data',
    },
    projectStore: {
      getProject: () => ({ id: 'project-git', metadata: { kind: 'prototype' } }),
      dbDeleteProject: vi.fn(),
      removeProjectDir: vi.fn(),
    },
    validation: {
      isSafeId: (id: string) => id === 'project-git',
    },
    authorizeProjectRequest: async () => true,
  } as never);
  return app;
}

async function listen(app: express.Express): Promise<string> {
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (server) {
    const current = server;
    server = null;
    await new Promise<void>((resolve) => current.close(() => resolve()));
  }
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })));
});

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

async function git(args: readonly string[], cwd: string): Promise<void> {
  await execFileAsync('git', [...args], { cwd, windowsHide: true });
}

function requestRawPath(
  base: string,
  requestPath: string,
): Promise<{ status: number; body: string }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: requestPath,
      method: 'GET',
    }, (response) => {
      response.setEncoding('utf8');
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

describe('project git routes', () => {
  beforeEach(() => {
    // Every test starts from the real writeback implementation. Route
    // orchestration specs opt into a deterministic result explicitly, while
    // repository-page specs continue to exercise the filesystem behavior.
    reconcileRunnerWriteback.mockReset();
    if (realReconcileRunnerWriteback) {
      reconcileRunnerWriteback.mockImplementation(realReconcileRunnerWriteback);
    }
    getFetchSelected.mockReset();
    createCommit.mockReset();
    pushLinkedBranch.mockReset();
    removeProjectGitWorktree.mockReset();
    vi.mocked(ensureProjectGitRuntimeCheckout).mockReset().mockResolvedValue(null);
    isRunnerReady.mockReset().mockResolvedValue(true);
    getCommitContext.mockResolvedValue({
      changedFiles: 1,
      context: 'Status:\nM index.html',
    });
  });

  it('keeps a failed pending home pull for retry', async () => {
    const dbDeleteProject = vi.fn();
    const removeProjectDir = vi.fn();
    getFetchSelected.mockRejectedValue(new Error('selected git branch does not exist: missing'));

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: (
          res: express.Response,
          status: number,
          code: string,
          message: string,
        ) => res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({
          id: 'project-git',
          metadata: {
            kind: 'prototype',
            defaultGitBranch: {
              repositoryUrl: 'https://example.com/team/repo.git',
              branch: 'missing',
              worktreeState: 'pending',
            },
          },
        }),
        dbDeleteProject,
        removeProjectDir,
      },
      validation: {
        isSafeId: (id: string) => id === 'project-git',
      },
      authorizeProjectRequest: async () => true,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server!.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/pull`,
      { method: 'POST' },
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'GIT_BRANCH_NOT_FOUND' },
    });
    // A failed first pull keeps the task and its prompt so the user can pick
    // another branch instead of losing the whole conversation.
    expect(dbDeleteProject).not.toHaveBeenCalled();
    expect(removeProjectDir).not.toHaveBeenCalled();
    expect(removeProjectGitWorktree).not.toHaveBeenCalled();
  });

  it('publishes a newly activated git worktree and survives team-sync failure', async () => {
    const updateProject = vi.fn();
    const syncProjectAfterWorktreeInit = vi.fn(async () => {
      throw new Error('team catalog unavailable');
    });
    let metadata = {
      kind: 'prototype' as const,
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'feature/review',
        worktreeState: 'pending' as const,
      },
    };
    const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
      state: 'refreshed' as const,
      runner: EMPTY_RUNNER_CHANGE,
    }));
    mockManagedFetch();
    mockCompleteWriteback();

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: { sendApiError: () => undefined },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata }),
        updateProject: (_db: unknown, projectId: string, patch: { metadata: typeof metadata }) => {
          metadata = patch.metadata;
          updateProject(_db, projectId, patch);
        },
      },
      validation: { isSafeId: (id: string) => id === 'project-git' },
      authorizeProjectRequest: async () => true,
      refreshProjectGitRuntimeRunner,
      syncProjectAfterWorktreeInit,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server!.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/pull`,
      { method: 'POST', headers: { 'x-od-workspace-id': 'team-workspace' } },
    );
    expect(response.status).toBe(200);
    expect(syncProjectAfterWorktreeInit).toHaveBeenCalledTimes(1);
    expect(syncProjectAfterWorktreeInit).toHaveBeenCalledWith(
      'project-git',
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-od-workspace-id': 'team-workspace',
        }),
      }),
    );
    expect(updateProject).toHaveBeenCalledWith({}, 'project-git', expect.objectContaining({
      metadata: expect.objectContaining({
        defaultGitBranch: expect.objectContaining({ worktreeState: 'active' }),
      }),
    }));
  });

  it('reports an activated worktree when the first runner refresh fails', async () => {
    let metadata = {
      kind: 'prototype' as const,
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'feature/review',
        worktreeState: 'pending' as const,
      },
    };
    const updateProject = vi.fn();
    const root = await temporaryRoot('od-first-runner-refresh-');
    const projectsRoot = path.join(root, 'projects');
    const dataRoot = path.join(root, 'data');
    await mkdir(gitContextRunnerPath(
      dataRoot,
      metadata.defaultGitBranch.repositoryUrl,
      metadata.defaultGitBranch.branch,
      'project-git',
    ), { recursive: true });
    const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
      state: 'failed' as const,
      error: 'runner refresh failed',
    }));
    mockManagedFetch();
    mockCompleteWriteback();

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: { sendApiError: sendTestApiError },
      paths: {
        PROJECTS_DIR: projectsRoot,
        RUNTIME_DATA_DIR: dataRoot,
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata }),
        updateProject: (_db: unknown, projectId: string, patch: { metadata: typeof metadata }) => {
          metadata = patch.metadata;
          updateProject(_db, projectId, patch);
        },
      },
      validation: { isSafeId: (id: string) => id === 'project-git' },
      authorizeProjectRequest: async () => true,
      refreshProjectGitRuntimeRunner,
      syncProjectGitRuntimeRunnerStrict: vi.fn(async () => undefined),
    } as never);

    const base = await listen(app);
    const response = await fetch(`${base}/api/projects/project-git/git/pull`, { method: 'POST' });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'GIT_RUNNER_REFRESH_FAILED',
        details: {
          runnerRefresh: {
            state: 'failed',
            error: 'runner refresh failed',
          },
          activation: {
            worktreeState: 'active',
            worktreeReady: true,
          },
        },
      },
    });
    expect(metadata.defaultGitBranch.worktreeState).toBe('active');
    expect(updateProject).toHaveBeenCalledTimes(1);
  });

  it('inspects Vue artifacts after first worktree activation', async () => {
    const calls: string[] = [];
    const inspectProjectVueAfterWorktreeInit = vi.fn(async () => {
      calls.push('inspect');
    });
    const notifyProjectMetadataChanged = vi.fn(() => {
      calls.push('metadata-event');
    });
    const syncProjectAfterWorktreeInit = vi.fn(async () => {
      calls.push('sync');
    });
    const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
      state: 'refreshed' as const,
      runner: EMPTY_RUNNER_CHANGE,
    }));
    mockManagedFetch();
    mockCompleteWriteback();
    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: { sendApiError: () => undefined },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({
          id: 'project-git',
          metadata: {
            kind: 'prototype',
            defaultGitBranch: {
              repositoryUrl: 'https://example.com/team/repo.git',
              branch: 'feature/review',
              worktreeState: 'pending',
            },
          },
        }),
        updateProject: vi.fn(),
      },
      validation: { isSafeId: (id: string) => id === 'project-git' },
      authorizeProjectRequest: async () => true,
      refreshProjectGitRuntimeRunner,
      inspectProjectVueAfterWorktreeInit,
      notifyProjectMetadataChanged,
      syncProjectAfterWorktreeInit,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server!.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/pull`,
      { method: 'POST' },
    );

    expect(response.status).toBe(200);
    expect(inspectProjectVueAfterWorktreeInit).toHaveBeenCalledTimes(1);
    expect(notifyProjectMetadataChanged).toHaveBeenCalledWith('project-git');
    expect(calls).toEqual(['inspect', 'metadata-event', 'sync']);
  });

  it('does not republish an already-active git worktree', async () => {
    const syncProjectAfterWorktreeInit = vi.fn();
    const inspectProjectVueAfterWorktreeInit = vi.fn();
    const metadata = {
      kind: 'prototype' as const,
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'feature/review',
        worktreeState: 'active' as const,
      },
    };
    const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
      state: 'refreshed' as const,
      runner: EMPTY_RUNNER_CHANGE,
    }));
    mockManagedFetch();
    mockCompleteWriteback();

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: { sendApiError: () => undefined },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata }),
      },
      validation: { isSafeId: (id: string) => id === 'project-git' },
      authorizeProjectRequest: async () => true,
      refreshProjectGitRuntimeRunner,
      inspectProjectVueAfterWorktreeInit,
      syncProjectAfterWorktreeInit,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server!.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/pull`,
      { method: 'POST' },
    );
    expect(response.status).toBe(200);
    expect(inspectProjectVueAfterWorktreeInit).not.toHaveBeenCalled();
    expect(syncProjectAfterWorktreeInit).not.toHaveBeenCalled();
  });

  it('returns runner conflict paths from the daemon-owned pull refresh', async () => {
    const metadata = {
      kind: 'prototype' as const,
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'main',
        worktreeState: 'active' as const,
      },
    };
    const runner = {
      updatedPaths: [],
      mergedPaths: ['page.html'],
      conflictedPaths: ['page.html'],
      removedPaths: [],
    };
    const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
      state: 'refreshed' as const,
      runner,
    }));
    mockManagedFetch();
    mockCompleteWriteback();
    const root = await temporaryRoot('od-runner-conflict-paths-');
    const projectsRoot = path.join(root, 'projects');
    const dataRoot = path.join(root, 'data');
    await mkdir(gitContextRunnerPath(
      dataRoot,
      metadata.defaultGitBranch.repositoryUrl,
      metadata.defaultGitBranch.branch,
      'project-git',
    ), { recursive: true });
    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: { sendApiError: sendTestApiError },
      paths: {
        PROJECTS_DIR: projectsRoot,
        RUNTIME_DATA_DIR: dataRoot,
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata }),
      },
      validation: { isSafeId: (id: string) => id === 'project-git' },
      authorizeProjectRequest: async () => true,
      refreshProjectGitRuntimeRunner,
      syncProjectGitRuntimeRunnerStrict: vi.fn(async () => undefined),
    } as never);

    const base = await listen(app);
    const response = await fetch(`${base}/api/projects/project-git/git/pull`, { method: 'POST' });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'GIT_RUNNER_CONFLICT',
        details: {
          runnerRefresh: {
            state: 'refreshed',
            runner: {
              mergedPaths: ['page.html'],
              conflictedPaths: ['page.html'],
            },
          },
        },
      },
    });
    expect(refreshProjectGitRuntimeRunner).toHaveBeenCalledWith({
      projectId: 'project-git',
      metadata,
    });
    expect(getFetchSelected).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-git',
      metadata,
      projectsRoot,
      dataDir: dataRoot,
    }));
    expect(getFetchSelected.mock.calls[0]?.[0]).not.toHaveProperty('refreshRuntimeRunner');
  });

  describe('runner origin reconciliation', () => {
    const taskId = 'project-git';
    const repositoryUrl = 'https://example.com/team/repo.git';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch: 'main',
        worktreeState: 'active',
      },
    } as const;
    const mutations = [
      { name: 'pull', path: '/git/pull' },
      { name: 'commit', path: '/git/commit', body: { message: 'Update task outputs' } },
      { name: 'push', path: '/git/push' },
    ] as const;

    async function createFixture(options: {
      generateCommitMessageDraft?: (input: string, signal: AbortSignal) => Promise<string>;
      createRunner?: boolean;
      rebuildRunner?: boolean;
    } = {}): Promise<{
      app: express.Express;
      dataRoot: string;
      projectsRoot: string;
      rebuildProjectGitRuntimeRunner: ReturnType<typeof vi.fn>;
      refreshProjectGitRuntimeRunner: ReturnType<typeof vi.fn>;
      root: string;
      runnerRoot: string;
      syncProjectGitRuntimeRunnerStrict: ReturnType<typeof vi.fn>;
      taskRoot: string;
    }> {
      const root = await temporaryRoot('od-runner-origin-routes-');
      const projectsRoot = path.join(root, 'projects');
      const dataRoot = path.join(root, 'data');
      const taskRoot = path.join(projectsRoot, taskId, '.worktree');
      const runnerRoot = gitContextRunnerPath(dataRoot, repositoryUrl, 'main', taskId);
      const { createRunner = true, rebuildRunner = false, ...routeOptions } = options;
      await mkdir(taskRoot, { recursive: true });
      if (createRunner) {
        await mkdir(runnerRoot, { recursive: true });
      }
      const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
        state: 'refreshed' as const,
        runner: EMPTY_RUNNER_CHANGE,
      }));
      const rebuildProjectGitRuntimeRunner = vi.fn(async () => runnerRoot);
      const syncProjectGitRuntimeRunnerStrict = vi.fn(async () => undefined);
      const app = express();
      app.use(express.json());
      registerProjectGitRoutes(app, {
        db: {},
        http: { sendApiError: sendTestApiError },
        paths: {
          PROJECTS_DIR: projectsRoot,
          RUNTIME_DATA_DIR: dataRoot,
        },
        projectStore: {
          getProject: () => ({ id: taskId, metadata }),
        },
        validation: { isSafeId: (id: string) => id === taskId },
        authorizeProjectRequest: async () => true,
        refreshProjectGitRuntimeRunner,
        ...(rebuildRunner ? { rebuildProjectGitRuntimeRunner } : {}),
        syncProjectGitRuntimeRunnerStrict,
        ...routeOptions,
      } as never);
      return {
        app,
        dataRoot,
        projectsRoot,
        rebuildProjectGitRuntimeRunner,
        refreshProjectGitRuntimeRunner,
        root,
        runnerRoot,
        syncProjectGitRuntimeRunnerStrict,
        taskRoot,
      };
    }

    async function requestMutation(
      base: string,
      mutation: (typeof mutations)[number],
    ): Promise<Response> {
      return await fetch(`${base}/api/projects/${taskId}${mutation.path}`, {
        method: 'POST',
        ...('body' in mutation
          ? {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(mutation.body),
          }
          : {}),
      });
    }

    function expectNoCommitOrPush(): void {
      expect(createCommit).not.toHaveBeenCalled();
      expect(pushLinkedBranch).not.toHaveBeenCalled();
    }

    it.each(mutations)(
      'stops $name when runner changes cannot completely reach the task directory',
      async (mutation) => {
        reconcileRunnerWriteback.mockRejectedValue(
          new GitRunnerWritebackError(incompleteWritebackResult()),
        );
        const { app, root } = await createFixture();
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        const body = await response.json() as {
          error: { code: string; details: unknown };
        };
        expect(body).toMatchObject({
          error: {
            code: 'GIT_RUNNER_WRITEBACK_INCOMPLETE',
            details: {
              runnerWriteback: incompleteWritebackResult(),
            },
          },
        });
        expect(body.error.details).not.toHaveProperty('runnerRefresh');
        expect(JSON.stringify(body)).not.toContain(root);
        expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(1);
        expect(reconcileRunnerWriteback).toHaveBeenCalledWith(expect.objectContaining({
          projectId: taskId,
          force: true,
          strict: true,
        }));
        expect(vi.mocked(ensureProjectGitRuntimeCheckout)).not.toHaveBeenCalled();
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it.each(mutations)(
      'stops $name when an existing task runner is invalid',
      async (mutation) => {
        isRunnerReady.mockResolvedValue(false);
        const { app } = await createFixture();
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'GIT_RUNNER_NOT_READY' },
        });
        expect(isRunnerReady).toHaveBeenCalledTimes(1);
        expect(vi.mocked(ensureProjectGitRuntimeCheckout)).not.toHaveBeenCalled();
        expect(reconcileRunnerWriteback).not.toHaveBeenCalled();
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it.each(mutations)(
      'rebuilds an invalid task runner before $name and continues',
      async (mutation) => {
        mockCompleteWriteback();
        mockManagedFetch();
        createCommit.mockResolvedValue({
          projectId: taskId,
          branch: 'main',
          selectedBranch: 'main',
          commit: 'abc123',
          changedFiles: 1,
        });
        pushLinkedBranch.mockResolvedValue({
          projectId: taskId,
          branch: 'main',
          selectedBranch: 'main',
          commit: 'abc123',
          pushed: true,
        });
        // The first probe rejects the damaged runner; the rebuilt runner at
        // the same path then passes validation and the mutation continues.
        isRunnerReady.mockResolvedValueOnce(false);
        const {
          app,
          rebuildProjectGitRuntimeRunner,
          runnerRoot,
          syncProjectGitRuntimeRunnerStrict,
          taskRoot,
        } = await createFixture({ rebuildRunner: true });
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(200);
        expect(rebuildProjectGitRuntimeRunner).toHaveBeenCalledTimes(1);
        expect(rebuildProjectGitRuntimeRunner).toHaveBeenCalledWith({
          projectId: taskId,
          metadata,
        });
        expect(isRunnerReady.mock.invocationCallOrder[0])
          .toBeLessThan(rebuildProjectGitRuntimeRunner.mock.invocationCallOrder[0]!);
        expect(rebuildProjectGitRuntimeRunner.mock.invocationCallOrder[0]!)
          .toBeLessThan(reconcileRunnerWriteback.mock.invocationCallOrder[0]!);
        expect(reconcileRunnerWriteback).toHaveBeenCalledWith(expect.objectContaining({
          projectId: taskId,
          force: true,
          strict: true,
        }));
        expect(syncProjectGitRuntimeRunnerStrict).toHaveBeenCalledWith(taskRoot, runnerRoot);
        expect(createCommit).toHaveBeenCalledTimes(mutation.name === 'commit' ? 1 : 0);
        expect(pushLinkedBranch).toHaveBeenCalledTimes(mutation.name === 'push' ? 1 : 0);
      },
    );

    it.each(mutations)(
      'stops $name when an invalid task runner cannot be rebuilt',
      async (mutation) => {
        isRunnerReady.mockResolvedValue(false);
        const { app, rebuildProjectGitRuntimeRunner } = await createFixture({
          rebuildRunner: true,
        });
        rebuildProjectGitRuntimeRunner.mockResolvedValue(null);
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'GIT_RUNNER_NOT_READY' },
        });
        expect(rebuildProjectGitRuntimeRunner).toHaveBeenCalledTimes(1);
        expect(reconcileRunnerWriteback).not.toHaveBeenCalled();
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it.each(mutations)(
      'stops $name when the task runner cannot refresh to origin',
      async (mutation) => {
        mockCompleteWriteback();
        mockManagedFetch();
        const { app, refreshProjectGitRuntimeRunner } = await createFixture();
        refreshProjectGitRuntimeRunner.mockResolvedValue({
          state: 'failed',
          error: 'runner refresh failed',
        });
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: {
            code: 'GIT_RUNNER_REFRESH_FAILED',
            details: {
              runnerRefresh: {
                state: 'failed',
                error: 'runner refresh failed',
              },
            },
          },
        });
        expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(1);
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expect(refreshProjectGitRuntimeRunner).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it.each(mutations)(
      'stops $name when refreshed runner changes cannot reach the task directory',
      async (mutation) => {
        reconcileRunnerWriteback
          .mockResolvedValueOnce(completeWritebackResult())
          .mockRejectedValueOnce(
            new GitRunnerWritebackError(incompleteWritebackResult()),
          );
        mockManagedFetch();
        const { app } = await createFixture();
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: {
            code: 'GIT_RUNNER_WRITEBACK_INCOMPLETE',
            details: {
              runnerRefresh: {
                state: 'refreshed',
                runner: EMPTY_RUNNER_CHANGE,
              },
              runnerWriteback: incompleteWritebackResult(),
            },
          },
        });
        expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(2);
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it.each(mutations)(
      'stops $name after writing back unresolved origin conflicts',
      async (mutation) => {
        mockCompleteWriteback();
        mockManagedFetch();
        const { app, refreshProjectGitRuntimeRunner } = await createFixture();
        refreshProjectGitRuntimeRunner.mockResolvedValue({
          state: 'refreshed',
          runner: {
            updatedPaths: [],
            mergedPaths: ['pages/index.html'],
            conflictedPaths: ['pages/index.html'],
            removedPaths: [],
          },
        });
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: {
            code: 'GIT_RUNNER_CONFLICT',
            details: {
              runnerRefresh: {
                state: 'refreshed',
                runner: {
                  mergedPaths: ['pages/index.html'],
                  conflictedPaths: ['pages/index.html'],
                },
              },
            },
          },
        });
        expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(2);
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expectNoCommitOrPush();
      },
    );

    it('fetches, then writes back before and after refreshing only this task runner on pull', async () => {
      const calls: string[] = [];
      reconcileRunnerWriteback.mockImplementation(async () => {
        calls.push('writeback');
        return completeWritebackResult();
      });
      const { app, dataRoot, projectsRoot, refreshProjectGitRuntimeRunner, taskRoot } =
        await createFixture();
      refreshProjectGitRuntimeRunner.mockImplementation(async (input: {
        projectId: string;
        metadata: unknown;
      }) => {
        calls.push(`refresh:${input.projectId}`);
        expect(input.metadata).toBe(metadata);
        return { state: 'refreshed' as const, runner: EMPTY_RUNNER_CHANGE };
      });
      getFetchSelected.mockImplementation(async (input) => {
        calls.push('fetch');
        return {
          projectId: input.projectId,
          branch: 'main',
          selectedBranch: 'main',
          upstreamCommit: 'abc123',
          fetchedAt: '2026-01-01T00:00:00.000Z',
        };
      });
      const base = await listen(app);

      const response = await requestMutation(base, mutations[0]);

      expect(response.status).toBe(200);
      expect(calls).toEqual([
        'fetch',
        'writeback',
        `refresh:${taskId}`,
        'writeback',
      ]);
      expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(2);
      for (const [input] of reconcileRunnerWriteback.mock.calls) {
        expect(input).toMatchObject({
          projectId: taskId,
          taskRoot,
          dataDir: dataRoot,
          force: true,
          strict: true,
        });
        expect(input.runnerRoot).toContain(dataRoot);
      }
      expect(refreshProjectGitRuntimeRunner).toHaveBeenCalledTimes(1);
      expect(refreshProjectGitRuntimeRunner).toHaveBeenCalledWith({
        projectId: taskId,
        metadata,
      });
      expect(getFetchSelected).toHaveBeenCalledWith(expect.objectContaining({
        projectId: taskId,
        metadata,
        projectsRoot,
        dataDir: dataRoot,
      }));
      expect(getFetchSelected.mock.calls[0]?.[0]).not.toHaveProperty('refreshRuntimeRunner');
      expectNoCommitOrPush();
    });

    it.each(mutations)(
      'completes $name without creating or synchronizing a runner',
      async (mutation) => {
        mockManagedFetch();
        createCommit.mockResolvedValue({
          projectId: taskId,
          branch: 'main',
          selectedBranch: 'main',
          commit: 'abc123',
          changedFiles: 1,
        });
        pushLinkedBranch.mockResolvedValue({
          projectId: taskId,
          branch: 'main',
          selectedBranch: 'main',
          commit: 'abc123',
          pushed: true,
        });
        const {
          app,
          refreshProjectGitRuntimeRunner,
          runnerRoot,
          syncProjectGitRuntimeRunnerStrict,
        } = await createFixture({ createRunner: false });
        const base = await listen(app);

        const response = await requestMutation(base, mutation);

        expect(response.status).toBe(200);
        await expect(lstat(runnerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(getFetchSelected).toHaveBeenCalledTimes(1);
        expect(isRunnerReady).not.toHaveBeenCalled();
        expect(vi.mocked(ensureProjectGitRuntimeCheckout)).not.toHaveBeenCalled();
        expect(reconcileRunnerWriteback).not.toHaveBeenCalled();
        expect(syncProjectGitRuntimeRunnerStrict).not.toHaveBeenCalled();
        expect(refreshProjectGitRuntimeRunner).not.toHaveBeenCalled();
        expect(createCommit).toHaveBeenCalledTimes(mutation.name === 'commit' ? 1 : 0);
        expect(pushLinkedBranch).toHaveBeenCalledTimes(mutation.name === 'push' ? 1 : 0);
      },
    );

    it('stops a commit-message draft before reading context when strict writeback fails', async () => {
      const generateCommitMessageDraft = vi.fn(async () => 'draft');
      reconcileRunnerWriteback.mockRejectedValue(
        new GitRunnerWritebackError(incompleteWritebackResult()),
      );
      const { app } = await createFixture({ generateCommitMessageDraft });
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git/commit-message-draft`,
        { method: 'POST' },
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_RUNNER_WRITEBACK_INCOMPLETE' },
      });
      expect(getCommitContext).not.toHaveBeenCalled();
      expect(generateCommitMessageDraft).not.toHaveBeenCalled();
      expect(getFetchSelected).not.toHaveBeenCalled();
      expectNoCommitOrPush();
    });
  });

  it('forwards workspace-wide commit and cache refresh options', async () => {
    createCommit.mockResolvedValue({
      projectId: 'project-git',
      branch: 'main',
      selectedBranch: 'main',
      commit: 'abc123',
      changedFiles: 2,
    });

    const base = await listen(createTestApp());
    const response = await fetch(
      `${base}/api/projects/project-git/git/commit`,
      {
        body: JSON.stringify({
          message: 'Update task outputs',
          all: true,
          refreshContext: true,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      commit: 'abc123',
      changedFiles: 2,
    });
    expect(createCommit).toHaveBeenCalledWith({
      projectId: 'project-git',
      metadata: { kind: 'prototype' },
      projectsRoot: '/tmp/unused-projects',
      message: 'Update task outputs',
      all: true,
      refreshContext: true,
      dataDir: '/tmp/unused-data',
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('maps unavailable AI model access to 503', async () => {
    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: (
          res: express.Response,
          status: number,
          code: string,
          message: string,
        ) => res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata: { kind: 'prototype' } }),
      },
      validation: {
        isSafeId: (id: string) => id === 'project-git',
      },
      authorizeProjectRequest: async () => true,
      generateCommitMessageDraft: async () => {
        throw new Error('MODEL_UNAVAILABLE');
      },
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/commit-message-draft`,
      { method: 'POST' },
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'MODEL_UNAVAILABLE' },
    });
  });

  it.each(['/mr-check', '/mr', '/mr-token/status', '/mr-token', '/mr-token/clear'])(
    'does not expose the retired task-branch route %s',
    async (endpoint) => {
      const base = await listen(createTestApp());
      const response = await fetch(`${base}/api/projects/project-git/git${endpoint}`, { method: 'POST' });
      expect(response.status).toBe(404);
    },
  );

  it('pushes the linked branch through the independent push endpoint', async () => {
    pushLinkedBranch.mockResolvedValue({
      projectId: 'project-git',
      branch: 'feature/review',
      selectedBranch: 'feature/review',
      commit: 'abc123',
      pushed: true,
    });

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string) =>
          res.status(status).json({ error: { code } }),
      },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata: { kind: 'prototype' } }),
      },
      validation: {
        isSafeId: (id: string) => id === 'project-git',
      },
      authorizeProjectRequest: async () => true,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/push`,
      { method: 'POST' },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      branch: 'feature/review',
      pushed: true,
    });
    expect(pushLinkedBranch).toHaveBeenCalledWith({
      projectId: 'project-git',
      metadata: { kind: 'prototype' },
      projectsRoot: '/tmp/unused-projects',
      dataDir: '/tmp/unused-data',
    });
  });

  it('does not collapse unknown Git failures into a 400', async () => {
    pushLinkedBranch.mockRejectedValue(new Error('unexpected transport failure'));

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: (
          res: express.Response,
          status: number,
          code: string,
          message: string,
        ) => res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: '/tmp/unused-projects',
        RUNTIME_DATA_DIR: '/tmp/unused-data',
      },
      projectStore: {
        getProject: () => ({ id: 'project-git', metadata: { kind: 'prototype' } }),
      },
      validation: {
        isSafeId: (id: string) => id === 'project-git',
      },
      authorizeProjectRequest: async () => true,
    } as never);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/push`,
      { method: 'POST' },
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'GIT_OPERATION_FAILED' },
    });
  });

  it('reports an out-of-date linked branch as a commit conflict', async () => {
    commitProject.mockRejectedValue(new ProjectGitOperationError('upstream advanced', 'GIT_COMMIT_CONFLICT'));
    const base = await listen(createTestApp());
    const response = await fetch(`${base}/api/projects/project-git/git/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Update task outputs' }),
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'GIT_COMMIT_CONFLICT' } });
  });

  it.each([
    ['GIT_PUSH_REJECTED', 409],
    ['GIT_PUSH_FAILED', 502],
  ] as const)('preserves linked-branch push error %s', async (code, status) => {
    pushLinkedBranch.mockRejectedValue(new ProjectGitOperationError('push failed', code));
    const base = await listen(createTestApp());
    const response = await fetch(`${base}/api/projects/project-git/git/push`, { method: 'POST' });
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });

  describe('git context page endpoints', () => {
    const taskId = 'project-git';
    const repositoryUrl = 'https://example.com/team/repo.git';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch: 'main',
        worktreeState: 'active',
      },
    } as const;

    async function createGitContextFixture(): Promise<{
      app: express.Express;
      authorize: ReturnType<typeof vi.fn>;
      dataRoot: string;
      projectsRoot: string;
      runnerRoot: string;
      taskRoot: string;
    }> {
      return await createGitContextFixtureWithHooks();
    }

    async function createGitContextFixtureWithHooks(options: {
      suspendProjectGitRuntimeMirror?: (runtimeRoot: string) => Promise<void>;
      resumeProjectGitRuntimeMirror?: (runtimeRoot: string) => Promise<void>;
      ensureProjectGitRuntimeMirror?: (taskRoot: string, runtimeRoot: string) => Promise<void>;
      releaseProjectGitRuntimeRoot?: (runtimeRoot: string) => Promise<void>;
      refreshProjectGitRuntimeRunner?: () => Promise<ProjectGitRunnerRefreshResult>;
      syncProjectGitRuntimeRunnerStrict?: (taskRoot: string, runtimeRoot: string) => Promise<void>;
    } = {}): Promise<{
      app: express.Express;
      authorize: ReturnType<typeof vi.fn>;
      dataRoot: string;
      projectsRoot: string;
      runnerRoot: string;
      taskRoot: string;
    }> {
      const root = await temporaryRoot('od-git-context-routes-');
      const projectsRoot = path.join(root, 'projects');
      const dataRoot = path.join(root, 'data');
      const runnerRoot = gitContextRunnerPath(dataRoot, repositoryUrl, 'main', taskId);
      const taskRoot = path.join(projectsRoot, taskId, '.worktree');
      await mkdir(runnerRoot, { recursive: true });
      await mkdir(taskRoot, { recursive: true });
      await git(['init', '-b', 'main'], runnerRoot);
      await git(['config', 'user.name', 'Test User'], runnerRoot);
      await git(['config', 'user.email', 'test@example.com'], runnerRoot);

      await mkdir(path.join(runnerRoot, 'pages'), { recursive: true });
      await mkdir(path.join(runnerRoot, 'assets'), { recursive: true });
      await mkdir(path.join(runnerRoot, 'dist', 'site'), { recursive: true });
      await mkdir(path.join(runnerRoot, '.od-skills'), { recursive: true });
      await writeFile(path.join(runnerRoot, '.gitignore'), 'pages/ignored.html\n', 'utf8');
      await writeFile(path.join(runnerRoot, 'pages', 'index.html'), '<h1>tracked</h1>\n', 'utf8');
      await writeFile(path.join(runnerRoot, 'pages', 'readme.txt'), 'not a page\n', 'utf8');
      await writeFile(path.join(runnerRoot, 'assets', 'style.css'), 'body { color: red; }\n', 'utf8');
      await writeFile(path.join(runnerRoot, 'dist', 'site', 'index.html'), '<h1>dist</h1>\n', 'utf8');
      await git(['add', '.gitignore', 'pages/index.html', 'pages/readme.txt', 'assets/style.css', 'dist/site/index.html'], runnerRoot);
      await git(['commit', '-m', 'initial'], runnerRoot);
      await writeFile(path.join(runnerRoot, 'pages', 'untracked.html'), '<h1>untracked</h1>\n', 'utf8');
      await writeFile(path.join(runnerRoot, 'pages', 'ignored.html'), '<h1>ignored</h1>\n', 'utf8');
      await writeFile(path.join(runnerRoot, '.od-skills', 'secret.html'), '<h1>private</h1>\n', 'utf8');

      const authorize = vi.fn(async () => true);
      const app = express();
      app.use(express.json());
      registerProjectGitRoutes(app, {
        db: {},
        http: {
          sendApiError: (
            res: express.Response,
            status: number,
            code: string,
            message: string,
          ) => res.status(status).json({ error: { code, message } }),
        },
        paths: {
          PROJECTS_DIR: projectsRoot,
          RUNTIME_DATA_DIR: dataRoot,
        },
        projectStore: {
          getProject: () => ({ id: taskId, metadata }),
        },
        validation: {
          isSafeId: (id: string) => id === taskId,
        },
        authorizeProjectRequest: authorize,
        syncProjectGitRuntimeRunnerStrict: async () => undefined,
        ...options,
      } as never);
      return { app, authorize, dataRoot, projectsRoot, runnerRoot, taskRoot };
    }

    async function createObjectContextFixture(options: {
      createCache?: boolean;
      createRunner?: boolean;
      sourcePages?: boolean;
    } = {}): Promise<{
      app: express.Express;
      cachePath: string;
      dataRoot: string;
      repositoryRoot: string;
      runnerRoot: string;
      taskRoot: string;
    }> {
      const root = await temporaryRoot('od-git-object-context-routes-');
      const repositoryRoot = path.join(root, 'repository');
      const projectsRoot = path.join(root, 'projects');
      const dataRoot = path.join(root, 'data');
      const taskRoot = path.join(projectsRoot, taskId, '.worktree');
      const runnerRoot = gitContextRunnerPath(dataRoot, repositoryRoot, 'main', taskId);
      const cachePath = repositoryObjectCachePath(dataRoot, repositoryRoot);
      await mkdir(repositoryRoot, { recursive: true });
      await mkdir(taskRoot, { recursive: true });
      await git(['init', '-b', 'main'], repositoryRoot);
      await git(['config', 'user.name', 'Test User'], repositoryRoot);
      await git(['config', 'user.email', 'test@example.com'], repositoryRoot);
      await mkdir(path.join(repositoryRoot, 'pages', 'nested'), { recursive: true });
      await mkdir(path.join(repositoryRoot, 'assets'), { recursive: true });
      await writeFile(
        path.join(repositoryRoot, 'pages', 'index.html'),
        '<link rel="stylesheet" href="../assets/style.css"><h1>object page</h1>\n',
        'utf8',
      );
      await writeFile(
        path.join(repositoryRoot, 'pages', 'nested', 'detail.html'),
        '<h1>nested object page</h1>\n',
        'utf8',
      );
      await writeFile(
        path.join(repositoryRoot, 'assets', 'style.css'),
        'body { color: blue; }\n',
        'utf8',
      );
      await mkdir(path.join(repositoryRoot, 'preview-dist'), { recursive: true });
      await mkdir(path.join(repositoryRoot, 'pages', 'preview-dist'), { recursive: true });
      await mkdir(path.join(repositoryRoot, 'pages', 'Preview-Dist'), { recursive: true });
      await writeFile(
        path.join(repositoryRoot, 'preview-dist', 'index.html'),
        '<h1>committed output</h1>\n',
        'utf8',
      );
      await writeFile(
        path.join(repositoryRoot, 'pages', 'preview-dist', 'nested.html'),
        '<h1>nested committed output</h1>\n',
        'utf8',
      );
      await writeFile(
        path.join(repositoryRoot, 'pages', 'Preview-Dist', 'case.html'),
        '<h1>case variant output</h1>\n',
        'utf8',
      );
      await writeFile(path.join(repositoryRoot, 'README.txt'), 'context\n', 'utf8');
      if (options.sourcePages) {
        await mkdir(path.join(repositoryRoot, 'src', 'pages'), { recursive: true });
        await mkdir(path.join(repositoryRoot, 'pages', 'source'), { recursive: true });
        await mkdir(path.join(repositoryRoot, 'docs', 'Sources'), { recursive: true });
        await writeFile(
          path.join(repositoryRoot, 'src', 'index.html'),
          '<h1>source entry</h1>\n',
          'utf8',
        );
        await writeFile(
          path.join(repositoryRoot, 'src', 'pages', 'detail.html'),
          '<h1>source detail</h1>\n',
          'utf8',
        );
        await writeFile(
          path.join(repositoryRoot, 'pages', 'source', 'detail.html'),
          '<h1>nested source page</h1>\n',
          'utf8',
        );
        await writeFile(
          path.join(repositoryRoot, 'docs', 'Sources', 'case.html'),
          '<h1>case source page</h1>\n',
          'utf8',
        );
        await writeFile(
          path.join(repositoryRoot, 'src', 'app.js'),
          'console.log(1);\n',
          'utf8',
        );
      }
      await git(['add', '.'], repositoryRoot);
      await git(['commit', '-m', 'initial'], repositoryRoot);

      if (options.createCache !== false) {
        await mkdir(path.dirname(cachePath), { recursive: true });
        await git(['clone', '--bare', repositoryRoot, cachePath], root);
      }
      if (options.createRunner) {
        await git(['clone', repositoryRoot, runnerRoot], root);
        await writeFile(
          path.join(runnerRoot, 'pages', 'untracked.html'),
          '<h1>runner untracked</h1>\n',
          'utf8',
        );
        await mkdir(path.join(runnerRoot, 'preview-dist'), { recursive: true });
        await writeFile(
          path.join(runnerRoot, 'preview-dist', 'index.html'),
          '<h1>runner output</h1>\n',
          'utf8',
        );
      }

      const objectMetadata = {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: repositoryRoot,
          branch: 'main',
          worktreeState: 'active',
        },
      } as const;
      const app = express();
      app.use(express.json());
      registerProjectGitRoutes(app, {
        db: {},
        http: { sendApiError: sendTestApiError },
        paths: {
          PROJECTS_DIR: projectsRoot,
          RUNTIME_DATA_DIR: dataRoot,
        },
        projectStore: {
          getProject: () => ({ id: taskId, metadata: objectMetadata }),
        },
        validation: { isSafeId: (id: string) => id === taskId },
        authorizeProjectRequest: async () => true,
        syncProjectGitRuntimeRunnerStrict: async () => undefined,
      } as never);
      return { app, cachePath, dataRoot, repositoryRoot, runnerRoot, taskRoot };
    }

    it('lists object-cache pages without creating a runner or task files', async () => {
      const { app, runnerRoot, taskRoot } = await createObjectContextFixture();
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        state: string;
        files: { relativePath: string; size: number }[];
        assetPaths: string[];
      };
      expect(body.state).toBe('ready');
      expect(body.files.map(file => file.relativePath)).toEqual([
        'pages/index.html',
        'pages/nested/detail.html',
      ]);
      expect(body.assetPaths).toHaveLength(4);
      expect([...body.assetPaths].sort()).toEqual([
        'README.txt',
        'assets/style.css',
        'pages/index.html',
        'pages/nested/detail.html',
      ].sort());
      await expect(lstat(runnerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(taskRoot)).toEqual([]);
    });

    it('never lists or serves committed preview-dist pages at any depth', async () => {
      const { app } = await createObjectContextFixture();
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
        assetPaths: string[];
      };
      expect(body.files.map(file => file.relativePath)).toEqual([
        'pages/index.html',
        'pages/nested/detail.html',
      ]);
      expect(body.assetPaths).not.toContain('preview-dist/index.html');
      expect(body.assetPaths).not.toContain('pages/preview-dist/nested.html');
      expect(body.assetPaths).not.toContain('pages/Preview-Dist/case.html');

      for (const relativePath of [
        'preview-dist/index.html',
        'pages/preview-dist/nested.html',
        'pages/Preview-Dist/case.html',
      ]) {
        const raw = await fetch(
          `${base}/api/projects/${taskId}/git-context/raw/${relativePath}`,
        );
        expect(raw.status, relativePath).toBe(404);
      }
    });

    it('shows repository pages inside src or source directories while only the repository has them', async () => {
      const { app, taskRoot } = await createObjectContextFixture({ sourcePages: true });
      // Daemon namespaces are never task source, even when they hold `src`.
      await mkdir(path.join(taskRoot, '.od-preview', 'src'), { recursive: true });
      await mkdir(path.join(taskRoot, '.od-skills', 'source'), { recursive: true });
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
        assetPaths: string[];
      };
      // Path names no longer hide repository pages; module detection is a
      // separate content result and ordinary source directories remain shown.
      expect(body.files.map(file => file.relativePath)).toEqual([
        'docs/Sources/case.html',
        'pages/index.html',
        'pages/nested/detail.html',
        'pages/source/detail.html',
        'src/index.html',
        'src/pages/detail.html',
      ]);
      // Hiding is a listing decision: linked resources and an already-open
      // page keep resolving, so nothing that renders today breaks.
      expect(body.assetPaths).toContain('src/index.html');
      expect(body.assetPaths).toContain('src/pages/detail.html');
      expect(body.assetPaths).toContain('pages/source/detail.html');
      expect(body.assetPaths).toContain('docs/Sources/case.html');
      expect(body.assetPaths).toContain('src/app.js');

      const raw = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/src/index.html`,
      );
      expect(raw.status).toBe(200);
    });

    it('shows repository src and source pages even when the task directory holds source', async () => {
      const { app, taskRoot } = await createObjectContextFixture({ sourcePages: true });
      await mkdir(path.join(taskRoot, 'source'), { recursive: true });
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
        assetPaths: string[];
      };
      // Source directories do not override the content-only preview rule.
      expect(body.files.map(file => file.relativePath)).toEqual([
        'docs/Sources/case.html',
        'pages/index.html',
        'pages/nested/detail.html',
        'pages/source/detail.html',
        'src/index.html',
        'src/pages/detail.html',
      ]);
      expect(body.files.map(file => file.relativePath))
        .toContain('src/index.html');
      expect(body.files.map(file => file.relativePath))
        .toContain('pages/source/detail.html');
      expect(body.files.map(file => file.relativePath))
        .toContain('src/pages/detail.html');
      // Compiled output stays a task artifact, never a repository page.
      expect(body.files.map(file => file.relativePath))
        .not.toContain('preview-dist/index.html');
      expect(body.assetPaths).toContain('src/app.js');
    });

    it('shows repository source pages when a nested task directory holds src', async () => {
      const { app, taskRoot } = await createObjectContextFixture({ sourcePages: true });
      await mkdir(path.join(taskRoot, 'app', 'src'), { recursive: true });
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
      };
      expect(body.files.map(file => file.relativePath)).toContain('src/index.html');
      expect(body.files.map(file => file.relativePath)).toContain('pages/source/detail.html');
      expect(body.files.map(file => file.relativePath)).toContain('src/pages/detail.html');
    });

    it('serves object-cache HTML and resources without materializing them', async () => {
      const { app, runnerRoot, taskRoot } = await createObjectContextFixture();
      const base = await listen(app);

      const page = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      expect(page.headers.get('x-od-git-context-revision')).toMatch(/^[a-f0-9]{64}$/u);
      await expect(page.text()).resolves.toContain('<h1>object page</h1>');

      const stylesheet = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/assets/style.css`,
      );
      expect(stylesheet.status).toBe(200);
      expect(stylesheet.headers.get('content-type')).toContain('text/css');
      await expect(stylesheet.text()).resolves.toBe('body { color: blue; }\n');

      await expect(lstat(runnerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(taskRoot)).toEqual([]);
    });

    it('materializes only the edited object-cache page', async () => {
      const { app, runnerRoot, taskRoot } = await createObjectContextFixture();
      const base = await listen(app);
      const raw = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );
      const revision = raw.headers.get('x-od-git-context-revision');
      const content = '<h1>edited without a runner</h1>\n';

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content, expectedRevision: revision }),
        },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        relativePath: 'pages/index.html',
        revision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      await expect(
        readFile(path.join(taskRoot, 'pages', 'nested', 'detail.html'), 'utf8'),
      ).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(lstat(runnerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rejects a stale object-cache edit before materializing it', async () => {
      const { app, taskRoot } = await createObjectContextFixture();
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            content: '<h1>stale</h1>\n',
            expectedRevision: '0'.repeat(64),
          }),
        },
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_CONTEXT_FILE_CHANGED' },
      });
      expect(await readdir(taskRoot)).toEqual([]);
    });

    it('never replaces a task-owned file with an object-cache edit', async () => {
      const { app, taskRoot } = await createObjectContextFixture();
      await mkdir(path.join(taskRoot, 'pages'), { recursive: true });
      await writeFile(
        path.join(taskRoot, 'pages', 'index.html'),
        '<h1>task-owned</h1>\n',
        'utf8',
      );
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            content: '<h1>repository overwrite</h1>\n',
            overwrite: true,
          }),
        },
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_CONTEXT_TASK_FILE_EXISTS' },
      });
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8'))
        .toBe('<h1>task-owned</h1>\n');
    });

    it('merges object and runner context without preview-dist repository pages', async () => {
      const { app } = await createObjectContextFixture({ createRunner: true });
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
        assetPaths: string[];
      };
      expect(body.files.map(file => file.relativePath)).toEqual([
        'pages/index.html',
        'pages/nested/detail.html',
        'pages/untracked.html',
      ]);
      expect(body.assetPaths).not.toContain('preview-dist/index.html');
    });

    it('reports unavailable when neither object context nor runner exists', async () => {
      const { app } = await createObjectContextFixture({ createCache: false });
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        state: 'unavailable',
        files: [],
        assetPaths: [],
      });
    });

    it('lists only runner HTML while preserving paths and hiding the runner root', async () => {
      const { app, authorize } = await createGitContextFixture();
      const base = await listen(app);
      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        state: string;
        files: { relativePath: string }[];
      };
      expect(body.state).toBe('ready');
      expect(body).not.toHaveProperty('root');
      expect(body.files.map(file => file.relativePath)).toEqual([
        'dist/site/index.html',
        'pages/index.html',
        'pages/untracked.html',
      ]);
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(authorize.mock.calls[0]?.[3]).toEqual({ mode: 'read' });
    });

    it('uses non-strict runner writeback while listing repository pages', async () => {
      const { app, dataRoot, runnerRoot, taskRoot } = await createGitContextFixture();
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(1);
      expect(reconcileRunnerWriteback).toHaveBeenCalledWith({
        runnerRoot,
        taskRoot,
        dataDir: dataRoot,
        projectId: taskId,
        force: false,
        strict: false,
      });
    });

    it('surfaces an unexpected repository-page writeback failure instead of swallowing it', async () => {
      reconcileRunnerWriteback.mockRejectedValueOnce(
        new Error('unexpected runner writeback failure'),
      );
      const { app } = await createGitContextFixture();
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_OPERATION_FAILED' },
      });
      expect(reconcileRunnerWriteback).toHaveBeenCalledTimes(1);
      expect(reconcileRunnerWriteback).toHaveBeenCalledWith(expect.objectContaining({
        projectId: taskId,
        strict: false,
      }));
    });

    it('keeps compiled runner resources without exposing any preview-dist path', async () => {
      const { app, runnerRoot } = await createGitContextFixture();
      await writeFile(
        path.join(runnerRoot, '.gitignore'),
        'pages/ignored.html\npreview-dist/\n',
        'utf8',
      );
      await mkdir(path.join(runnerRoot, 'preview-dist', 'assets'), { recursive: true });
      await mkdir(path.join(runnerRoot, 'preview-dist', 'node_modules'), { recursive: true });
      await writeFile(path.join(runnerRoot, 'preview-dist', 'index.html'), '<h1>compiled</h1>\n', 'utf8');
      await writeFile(
        path.join(runnerRoot, 'preview-dist', 'assets', 'app.js'),
        'console.log(1);\n',
        'utf8',
      );
      await writeFile(
        path.join(runnerRoot, 'preview-dist', 'node_modules', 'skip.html'),
        '<h1>dependency</h1>\n',
        'utf8',
      );
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      const body = await response.json() as {
        files: { relativePath: string }[];
        assetPaths: string[];
      };
      expect(body.files.map(file => file.relativePath)).toEqual([
        'dist/site/index.html',
        'pages/index.html',
        'pages/untracked.html',
      ]);
      expect(body.assetPaths).toContain('dist/site/index.html');
      expect(body.assetPaths).not.toContain('preview-dist/assets/app.js');
      expect(body.assetPaths).not.toContain('preview-dist/index.html');
      expect(body.assetPaths).not.toContain('preview-dist/node_modules/skip.html');

      for (const relativePath of [
        'preview-dist/index.html',
        'preview-dist/assets/app.js',
        'preview-dist/node_modules/skip.html',
      ]) {
        const raw = await fetch(
          `${base}/api/projects/${taskId}/git-context/raw/${relativePath}`,
        );
        expect(raw.status, relativePath).toBe(404);
      }
    });

    it('copies runner edits into the task directory while listing pages', async () => {
      const { app, runnerRoot, taskRoot } = await createGitContextFixture();
      await writeFile(
        path.join(runnerRoot, 'pages', 'index.html'),
        '<h1>edited by the agent</h1>\n',
        'utf8',
      );
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git-context/files`);

      expect(response.status).toBe(200);
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8'))
        .toBe('<h1>edited by the agent</h1>\n');
    });

    it('copies runner edits into the task directory before a commit', async () => {
      const refreshProjectGitRuntimeRunner = vi.fn(async () => ({
        state: 'refreshed' as const,
        runner: EMPTY_RUNNER_CHANGE,
      }));
      const { app, runnerRoot, taskRoot } = await createGitContextFixtureWithHooks({
        refreshProjectGitRuntimeRunner,
      });
      mockManagedFetch();
      createCommit.mockResolvedValue({
        projectId: taskId,
        branch: 'main',
        selectedBranch: 'main',
        commit: 'abc123',
        changedFiles: 1,
      });
      await writeFile(
        path.join(runnerRoot, 'pages', 'index.html'),
        '<h1>edited by the agent</h1>\n',
        'utf8',
      );
      const base = await listen(app);

      const response = await fetch(`${base}/api/projects/${taskId}/git/commit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Update task outputs' }),
      });

      expect(response.status).toBe(200);
      expect(createCommit).toHaveBeenCalledTimes(1);
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8'))
        .toBe('<h1>edited by the agent</h1>\n');
    });

    it('serves a legitimate relative runner asset', async () => {
      const { app, authorize } = await createGitContextFixture();
      const base = await listen(app);
      const response = await fetch(`${base}/api/projects/${taskId}/git-context/raw/assets/style.css`);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/css');
      await expect(response.text()).resolves.toBe('body { color: red; }\n');
      expect(authorize.mock.calls.at(-1)?.[3]).toEqual({
        mode: 'read',
        allowNavigationQuery: true,
      });
    });

    it('serves repository context files but hides ignored runner files', async () => {
      const { app } = await createGitContextFixture();
      const base = await listen(app);

      const untracked = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/untracked.html`,
      );
      expect(untracked.status).toBe(200);
      await expect(untracked.text()).resolves.toBe('<h1>untracked</h1>\n');

      const ignored = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/ignored.html`,
      );
      expect(ignored.status).toBe(404);
      await expect(ignored.json()).resolves.toMatchObject({
        error: { code: 'FILE_NOT_FOUND' },
      });
    });

    it('keeps a tracked file readable even when a later ignore rule matches it', async () => {
      const { app, runnerRoot } = await createGitContextFixture();
      await git(['add', '-f', '--', 'pages/ignored.html'], runnerRoot);
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/ignored.html`,
      );

      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toBe('<h1>ignored</h1>\n');
    });

    it('returns a stable revision and no-store validators for a runner page', async () => {
      const { app } = await createGitContextFixture();
      const base = await listen(app);
      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );

      expect(response.status).toBe(200);
      const revision = response.headers.get('x-od-git-context-revision');
      expect(revision).toMatch(/^[a-f0-9]{64}$/u);
      expect(response.headers.get('etag')).toBe(`"${revision}"`);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      await expect(response.text()).resolves.toBe('<h1>tracked</h1>\n');
    });

    it('rejects repository pages when an existing runner is invalid', async () => {
      isRunnerReady.mockResolvedValue(false);
      const { app } = await createGitContextFixture();
      const base = await listen(app);

      const list = await fetch(`${base}/api/projects/${taskId}/git-context/files`);
      expect(list.status).toBe(409);
      await expect(list.json()).resolves.toMatchObject({
        error: { code: 'GIT_RUNNER_NOT_READY' },
      });

      const raw = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );
      expect(raw.status).toBe(409);
      await expect(raw.json()).resolves.toMatchObject({
        error: { code: 'GIT_RUNNER_NOT_READY' },
      });

      const write = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '<h1>too early</h1>\n' }),
        },
      );
      expect(write.status).toBe(409);
      await expect(write.json()).resolves.toMatchObject({
        error: { code: 'GIT_RUNNER_NOT_READY' },
      });
      expect(vi.mocked(ensureProjectGitRuntimeCheckout)).not.toHaveBeenCalled();
    });

    it('rejects daemon-owned runner paths and encoded traversal before serving', async () => {
      const { app } = await createGitContextFixture();
      const base = await listen(app);
      const reservedPaths = [
        '.git/config',
        '.GIT/config',
        '.file-versions/page.html',
        '.OD-PROCESS/page.html',
        '.od-skills/page.html',
        '.OD-RESOURCES/page.html',
        'nested/.git/config',
      ];
      for (const relativePath of reservedPaths) {
        const response = await fetch(
          `${base}/api/projects/${taskId}/git-context/raw/${relativePath}`,
        );
        expect(response.status, relativePath).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'INVALID_REQUEST' },
        });
      }

      const traversal = await requestRawPath(
        base,
        `/api/projects/${taskId}/git-context/raw/%2E%2E/secret.html`,
      );
      expect(traversal.status).toBe(400);
      expect(JSON.parse(traversal.body)).toMatchObject({
        error: { code: 'INVALID_REQUEST' },
      });
    });

    it('writes an edited runner page and its same-path task copy', async () => {
      const { app, authorize, runnerRoot, taskRoot } = await createGitContextFixture();
      const base = await listen(app);
      const content = '<h1>edited in the runner</h1>\n';
      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content }),
        },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        relativePath: 'pages/index.html',
      });
      expect(await readFile(path.join(runnerRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      expect(authorize.mock.calls.at(-1)?.[3]).toEqual({
        mode: 'write',
        capability: 'writeFiles',
      });
    });

    it('allows an explicit overwrite based on the latest runner revision', { timeout: 60_000 }, async () => {
      const { app, runnerRoot, taskRoot } = await createGitContextFixture();
      const base = await listen(app);
      const raw = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );
      expect(raw.status).toBe(200);
      const revision = raw.headers.get('x-od-git-context-revision');
      expect(revision).toMatch(/^[a-f0-9]{64}$/u);
      const content = '<h1>overwritten from the latest revision</h1>\n';

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content, expectedRevision: revision, overwrite: true }),
        },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        relativePath: 'pages/index.html',
        revision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(await readFile(path.join(runnerRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
    });

    it('rejects an explicit overwrite when its expected revision is stale', async () => {
      const { app, runnerRoot, taskRoot } = await createGitContextFixture();
      const base = await listen(app);
      const raw = await fetch(
        `${base}/api/projects/${taskId}/git-context/raw/pages/index.html`,
      );
      expect(raw.status).toBe(200);
      const staleRevision = raw.headers.get('x-od-git-context-revision');
      expect(staleRevision).toMatch(/^[a-f0-9]{64}$/u);
      const latestContent = '<h1>runner changed after the editor read it</h1>\n';
      await writeFile(path.join(runnerRoot, 'pages', 'index.html'), latestContent, 'utf8');

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            content: '<h1>stale overwrite</h1>\n',
            expectedRevision: staleRevision,
            overwrite: true,
          }),
        },
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_CONTEXT_FILE_CHANGED' },
      });
      expect(await readFile(path.join(runnerRoot, 'pages', 'index.html'), 'utf8')).toBe(latestContent);
      await expect(
        readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8'),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rejects a task parent junction that redirects the mirror outside the task', async () => {
      const { app, taskRoot } = await createGitContextFixture();
      const outside = path.join(taskRoot, '..', 'outside-pages');
      await mkdir(outside, { recursive: true });
      await symlink(
        outside,
        path.join(taskRoot, 'pages'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '<h1>must not escape</h1>\n' }),
        },
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'GIT_CONTEXT_TASK_PATH_INVALID' },
      });
      await expect(readFile(path.join(outside, 'index.html'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    it('does not suspend mirroring when the matching resume hook is unavailable', async () => {
      const suspendProjectGitRuntimeMirror = vi.fn(async () => undefined);
      const { app } = await createGitContextFixtureWithHooks({
        suspendProjectGitRuntimeMirror,
      });
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '<h1>paired hooks only</h1>\n' }),
        },
      );

      expect(response.status).toBe(200);
      expect(suspendProjectGitRuntimeMirror).not.toHaveBeenCalled();
    });

    it('suspends and resumes mirroring around a paired page write', async () => {
      const suspendProjectGitRuntimeMirror = vi.fn(async () => undefined);
      const resumeProjectGitRuntimeMirror = vi.fn(async () => undefined);
      const { app, runnerRoot } = await createGitContextFixtureWithHooks({
        suspendProjectGitRuntimeMirror,
        resumeProjectGitRuntimeMirror,
      });
      const base = await listen(app);

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '<h1>paired hooks</h1>\n' }),
        },
      );

      expect(response.status).toBe(200);
      expect(suspendProjectGitRuntimeMirror).toHaveBeenCalledTimes(1);
      expect(suspendProjectGitRuntimeMirror).toHaveBeenCalledWith(runnerRoot);
      expect(resumeProjectGitRuntimeMirror).toHaveBeenCalledTimes(1);
      expect(resumeProjectGitRuntimeMirror).toHaveBeenCalledWith(runnerRoot);
    });

    it('keeps a completed page save when resuming the mirror fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const suspendProjectGitRuntimeMirror = vi.fn(async () => undefined);
      const resumeProjectGitRuntimeMirror = vi.fn(async () => {
        throw new Error('mirror resume failed');
      });
      const { app, runnerRoot, taskRoot } = await createGitContextFixtureWithHooks({
        suspendProjectGitRuntimeMirror,
        resumeProjectGitRuntimeMirror,
      });
      const base = await listen(app);
      const content = '<h1>saved before resume failure</h1>\n';

      const response = await fetch(
        `${base}/api/projects/${taskId}/git-context/files/pages/index.html`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readFile(path.join(runnerRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      expect(await readFile(path.join(taskRoot, 'pages', 'index.html'), 'utf8')).toBe(content);
      expect(resumeProjectGitRuntimeMirror).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('rejects reserved and Git-excluded page writes', async () => {
      const { app } = await createGitContextFixture();
      const base = await listen(app);
      const rejectedPaths = [
        '.GIT/config',
        '.od-skills/secret.html',
        'pages/.file-versions/page.html',
        'dist/site/index.html',
      ];
      for (const relativePath of rejectedPaths) {
        const response = await fetch(
          `${base}/api/projects/${taskId}/git-context/files/${relativePath}`,
          {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ content: '<h1>blocked</h1>\n' }),
          },
        );
        expect(response.status, relativePath).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'INVALID_REQUEST' },
        });
      }
    });
  });
});
