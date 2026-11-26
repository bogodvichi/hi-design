import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getProjectGitCommitMessageContext,
  getProjectGitMergeRequestReadiness,
  pushProjectGitTaskBranch,
} from '../../src/git-workspace.js';
import { registerProjectGitRoutes } from '../../src/routes/project/git.js';

vi.mock('../../src/git-workspace.js', () => ({
  getProjectGitCommitMessageContext: vi.fn(),
  fetchSelectedProjectGitBranch: vi.fn(),
  createProjectGitCommit: vi.fn(),
  createProjectGitMergeRequest: vi.fn(),
  getProjectGitMergeRequestReadiness: vi.fn(),
  pushProjectGitTaskBranch: vi.fn(),
  ProjectGitOperationError: class ProjectGitOperationError extends Error {
    constructor(message: string, readonly code: string) {
      super(message);
    }
  },
}));

const getCommitContext = vi.mocked(getProjectGitCommitMessageContext);
const getMergeRequestReadiness = vi.mocked(getProjectGitMergeRequestReadiness);
const pushTaskBranch = vi.mocked(pushProjectGitTaskBranch);

let server: http.Server | null = null;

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
      context: 'Status:\nM .hidesign/project-git/index.html',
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
});
