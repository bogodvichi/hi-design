import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createProjectGitCommit,
  fetchSelectedProjectGitBranch,
  getProjectGitCommitMessageContext,
  ProjectGitOperationError,
  pushProjectGitBranch,
  removeProjectGitWorktree as removeProjectGitWorktreeMock,
} from '../../src/git-workspace.js';
import { registerProjectGitRoutes } from '../../src/routes/project/git.js';

vi.mock('../../src/git-workspace.js', () => ({
  getProjectGitCommitMessageContext: vi.fn(),
  fetchSelectedProjectGitBranch: vi.fn(),
  createProjectGitCommit: vi.fn(),
  pushProjectGitBranch: vi.fn(),
  removeProjectGitWorktree: vi.fn(),
  ProjectGitOperationError: class ProjectGitOperationError extends Error {
    constructor(message: string, readonly code: string) {
      super(message);
    }
  },
}));

const commitProject = vi.mocked(createProjectGitCommit);
const getCommitContext = vi.mocked(getProjectGitCommitMessageContext);
const createCommit = vi.mocked(createProjectGitCommit);
const getFetchSelected = vi.mocked(fetchSelectedProjectGitBranch);
const pushLinkedBranch = vi.mocked(pushProjectGitBranch);
const removeProjectGitWorktree = vi.mocked(removeProjectGitWorktreeMock);

let server: http.Server | null = null;

function createTestApp(): express.Express {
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
  if (!server) return;
  const current = server;
  server = null;
  await new Promise<void>((resolve) => current.close(() => resolve()));
});

describe('project git routes', () => {
  beforeEach(() => {
    getCommitContext.mockResolvedValue({
      changedFiles: 1,
      context: 'Status:\nM index.html',
    });
  });

  it('rolls back a failed pending home pull', async () => {
    const dbDeleteProject = vi.fn();
    const removeProjectDir = vi.fn();
    removeProjectGitWorktree.mockResolvedValue(true);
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
    expect(dbDeleteProject).toHaveBeenCalledWith({}, 'project-git');
    expect(removeProjectGitWorktree).toHaveBeenCalledWith({
      metadata: expect.objectContaining({
        defaultGitBranch: expect.objectContaining({ worktreeState: 'pending' }),
      }),
      projectId: 'project-git',
      projectsRoot: '/tmp/unused-projects',
      dataDir: '/tmp/unused-data',
    });
    expect(removeProjectDir).toHaveBeenCalledWith('/tmp/unused-projects', 'project-git');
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
    getFetchSelected.mockResolvedValue({
      projectId: 'project-git',
      repositoryUrl: metadata.defaultGitBranch.repositoryUrl,
      selectedBranch: metadata.defaultGitBranch.branch,
      commit: 'abc123',
    } as never);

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
    getFetchSelected.mockResolvedValue({
      projectId: 'project-git',
      branch: 'feature/review',
      selectedBranch: 'feature/review',
      upstreamCommit: 'abc123',
      fetchedAt: '2026-01-01T00:00:00.000Z',
    });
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
    getFetchSelected.mockResolvedValue({} as never);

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
});
