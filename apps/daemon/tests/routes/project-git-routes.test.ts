import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearProjectGitLabToken,
  createProjectGitCommit,
  createProjectGitMergeRequest,
  fetchSelectedProjectGitBranch,
  getProjectGitCommitMessageContext,
  getProjectGitLabTokenStatus,
  getProjectGitMergeRequestReadiness,
  ProjectGitOperationError,
  pushProjectGitTaskBranch,
  removeProjectGitWorktree as removeProjectGitWorktreeMock,
  setProjectGitLabToken,
} from '../../src/git-workspace.js';
import { registerProjectGitRoutes } from '../../src/routes/project/git.js';

vi.mock('../../src/git-workspace.js', () => ({
  getProjectGitCommitMessageContext: vi.fn(),
  fetchSelectedProjectGitBranch: vi.fn(),
  createProjectGitCommit: vi.fn(),
  createProjectGitMergeRequest: vi.fn(),
  clearProjectGitLabToken: vi.fn(),
  getProjectGitLabTokenStatus: vi.fn(),
  setProjectGitLabToken: vi.fn(),
  getProjectGitMergeRequestReadiness: vi.fn(),
  pushProjectGitTaskBranch: vi.fn(),
  removeProjectGitWorktree: vi.fn(),
  ProjectGitOperationError: class ProjectGitOperationError extends Error {
    constructor(message: string, readonly code: string) {
      super(message);
    }
  },
}));

const getCommitContext = vi.mocked(getProjectGitCommitMessageContext);
const createCommit = vi.mocked(createProjectGitCommit);
const clearToken = vi.mocked(clearProjectGitLabToken);
const createMergeRequest = vi.mocked(createProjectGitMergeRequest);
const getTokenStatus = vi.mocked(getProjectGitLabTokenStatus);
const getMergeRequestReadiness = vi.mocked(getProjectGitMergeRequestReadiness);
const getFetchSelected = vi.mocked(fetchSelectedProjectGitBranch);
const pushTaskBranch = vi.mocked(pushProjectGitTaskBranch);
const removeProjectGitWorktree = vi.mocked(removeProjectGitWorktreeMock);
const setToken = vi.mocked(setProjectGitLabToken);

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
        branch: 'feature/hd_project-git',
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

  it('does not republish an already-active git worktree', async () => {
    const syncProjectAfterWorktreeInit = vi.fn();
    const metadata = {
      kind: 'prototype' as const,
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'feature/hd_project-git',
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

  it('exposes the MR readiness check', async () => {
    const readiness = {
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
      selectedBranch: 'main',
      targetCommit: 'abc123',
      state: 'already-merged',
      hasUncommittedChanges: false,
      committedMessage: null,
      aheadCommitCount: 0,
    } as const;
    getMergeRequestReadiness.mockResolvedValue(readiness);

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: () => undefined,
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
      `http://127.0.0.1:${address.port}/api/projects/project-git/git/mr-check`,
      { method: 'POST' },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(readiness);
    expect(getMergeRequestReadiness).toHaveBeenCalledWith({
      projectId: 'project-git',
      metadata: { kind: 'prototype' },
      projectsRoot: '/tmp/unused-projects',
      fetchRemote: true,
    });
  });

  it('pushes the task branch through the independent push endpoint', async () => {
    pushTaskBranch.mockResolvedValue({
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
      selectedBranch: 'main',
      commit: 'abc123',
      pushed: true,
    });

    const app = express();
    app.use(express.json());
    registerProjectGitRoutes(app, {
      db: {},
      http: {
        sendApiError: () => undefined,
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
      branch: 'feature/hd_project-git',
      pushed: true,
    });
    expect(pushTaskBranch).toHaveBeenCalledWith({
      projectId: 'project-git',
      metadata: { kind: 'prototype' },
      projectsRoot: '/tmp/unused-projects',
    });
  });

  it('does not collapse unknown Git failures into a 400', async () => {
    pushTaskBranch.mockRejectedValue(new Error('unexpected transport failure'));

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

  it('manages GitLab tokens without returning token plaintext', async () => {
    const secret = 'glpat-route-test-secret';
    getTokenStatus.mockResolvedValue({ configured: true, source: 'stored' });
    setToken.mockResolvedValue({ configured: true, source: 'stored' });
    clearToken.mockResolvedValue({ configured: false, source: null });

    const base = await listen(createTestApp());
    const statusResponse = await fetch(
      `${base}/api/projects/project-git/git/mr-token/status`,
      { method: 'POST' },
    );
    expect(statusResponse.status).toBe(200);
    const status = await statusResponse.json();
    expect(status).toEqual({ configured: true, source: 'stored' });
    expect(JSON.stringify(status)).not.toContain(secret);

    const saveResponse = await fetch(
      `${base}/api/projects/project-git/git/mr-token`,
      {
        body: JSON.stringify({ token: secret }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      },
    );
    expect(saveResponse.status).toBe(200);
    expect(setToken).toHaveBeenCalledWith(expect.objectContaining({
      dataDir: '/tmp/unused-data',
      projectId: 'project-git',
      token: secret,
    }));

    const clearResponse = await fetch(
      `${base}/api/projects/project-git/git/mr-token/clear`,
      { method: 'POST' },
    );
    expect(clearResponse.status).toBe(200);
    await expect(clearResponse.json()).resolves.toEqual({
      configured: false,
      source: null,
    });
  });

  it.each([
    ['missing API token', new ProjectGitOperationError('missing', 'GIT_MR_TOKEN_REQUIRED'), 409, 'GIT_MR_TOKEN_REQUIRED'],
    ['uncommitted outputs', new Error('task output changes must be committed before creating a merge request'), 409, 'GIT_COMMIT_REQUIRED'],
    ['already merged outputs', new Error('task branch has no merge request changes'), 409, 'GIT_NOTHING_TO_MERGE'],
  ])('maps %s to a client-actionable conflict', async (_name, error, status, code) => {
    createMergeRequest.mockRejectedValue(error);

    const base = await listen(createTestApp());
    const response = await fetch(
      `${base}/api/projects/project-git/git/mr`,
      {
        body: JSON.stringify({ description: 'Update task outputs', token: 'api-token' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      },
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });

  it.each([
    ['rejected API token', new ProjectGitOperationError('rejected', 'GIT_MR_AUTH_FAILED'), 401, 'GIT_MR_AUTH_FAILED'],
    ['untrusted TLS', new ProjectGitOperationError('tls', 'GIT_MR_TLS_UNTRUSTED'), 502, 'GIT_MR_TLS_UNTRUSTED'],
    ['failed push', new ProjectGitOperationError('push', 'GIT_PUSH_FAILED'), 502, 'GIT_PUSH_FAILED'],
    ['failed MR creation', new ProjectGitOperationError('MR', 'GIT_MR_CREATE_FAILED'), 502, 'GIT_MR_CREATE_FAILED'],
  ])('maps %s without hiding the upstream failure', async (_name, error, status, code) => {
    createMergeRequest.mockRejectedValue(error);

    const base = await listen(createTestApp());
    const response = await fetch(
      `${base}/api/projects/project-git/git/mr`,
      {
        body: JSON.stringify({ description: 'Update task outputs', token: 'api-token' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      },
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });
});
