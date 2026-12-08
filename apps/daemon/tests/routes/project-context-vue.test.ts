import express from 'express';
import type http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TaskContextBinding, TaskContextResponse } from '@open-design/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

const source: TaskContextBinding['source'] = {
  provider: 'enterprise-git',
  origin: 'https://example.invalid',
  repository: 'team/runtime',
  revision: 'a'.repeat(40),
};

async function listen(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('project task-context Vue classification', () => {
  const servers: http.Server[] = [];
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('returns pending classification for Git-backed tasks without Git I/O', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-git-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'git-context-project';
    const project = {
      id,
      name: 'Git context project',
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: 'https://example.invalid/team/runtime.git',
          branch: 'main',
          worktreeState: 'active',
        },
      },
    };
    const prepare = vi.fn(async () => ({
      contextCheckoutPath: path.join(root, 'git-context'),
    }));
    const inspect = vi.fn(async () => ({
      project,
      detection: { framework: 'vue', status: 'confirmed', scanComplete: true },
      inspected: true,
      wasComplete: false,
    }));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: {},
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      operation: 'acquire',
      project: {
        framework: null,
        isVue: null,
        status: 'unresolved',
        message: 'Vue classification is pending Git workspace initialization',
      },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('returns cached classifications without Git I/O', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-cached-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'git-context-cached-project';
    const project = {
      id,
      name: 'Git context cached project',
      metadata: {
        kind: 'prototype',
        framework: 'other',
        defaultGitBranch: {
          repositoryUrl: 'https://example.invalid/team/runtime.git',
          branch: 'main',
          worktreeState: 'active',
        },
        vueArtifactCheck: {
          status: 'not-applicable',
          checkedAt: 1,
          source: 'daemon',
        },
      },
    };
    const prepare = vi.fn();
    const inspect = vi.fn();
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: {},
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      operation: 'acquire',
      project: {
        framework: 'other',
        isVue: false,
        status: 'not-applicable',
      },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('does not retry a failed team share from task context', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-retry-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'git-context-retry-project';
    const project = {
      id,
      name: 'Git context retry project',
      coverDigest: 'cover-digest',
      metadata: {
        kind: 'prototype',
        framework: 'vue',
        defaultGitBranch: {
          repositoryUrl: 'https://example.invalid/team/runtime.git',
          branch: 'main',
          worktreeState: 'active',
        },
        vueArtifactCheck: {
          status: 'confirmed',
          checkedAt: 1,
          source: 'daemon',
        },
      },
    };
    const prepare = vi.fn();
    const inspect = vi.fn();
    const requestTeamShare = vi.fn(async () => ({ version: 1 }));
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => ({
          id,
          workspaceId: 'team-1',
          visibility: 'team',
          syncState: 'sync_failed',
          createdByWorkspaceMemberId: 'member-1',
        }),
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: { requestTeamShare },
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      operation: 'acquire',
      project: { framework: 'vue', isVue: true },
    });
    expect(requestTeamShare).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('returns cached classifications for non-Git tasks without inspection', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-local-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'local-context-project';
    const project = {
      id,
      name: 'Local context project',
      metadata: {
        kind: 'prototype',
        framework: 'other',
        vueArtifactCheck: {
          status: 'not-applicable',
          checkedAt: 1,
          source: 'daemon',
        },
      },
    };
    const prepare = vi.fn();
    const inspect = vi.fn();
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: {},
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      operation: 'acquire',
      project: {
        framework: 'other',
        isVue: false,
        status: 'not-applicable',
      },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('does not inspect non-Git tasks without a cached classification', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-local-unclassified-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'local-context-unclassified-project';
    const project = {
      id,
      name: 'Local context unclassified project',
      metadata: { kind: 'prototype' },
    };
    const prepare = vi.fn();
    const inspect = vi.fn();
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: {},
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).not.toHaveProperty('project');
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('keeps context available without running Vue inspection', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-context-vue-error-'));
    roots.push(root);
    const projectsDir = path.join(root, 'projects');
    const id = 'git-context-error-project';
    const project = {
      id,
      name: 'Git context error project',
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: 'https://example.invalid/team/runtime.git',
          branch: 'main',
          worktreeState: 'active',
        },
      },
    };
    const prepare = vi.fn(async () => ({
      contextCheckoutPath: path.join(root, 'git-context-error'),
    }));
    const inspect = vi.fn(async () => {
      throw new Error('inspection storage failed');
    });
    const app = express();
    app.use(express.json());
    registerProjectFileRoutes(app, {
      db: {},
      http: {
        sendApiError: (res: express.Response, status: number, code: string, message: string) =>
          res.status(status).json({ error: { code, message } }),
      },
      paths: {
        PROJECTS_DIR: projectsDir,
        RUNTIME_DATA_DIR: root,
        DESIGN_SYSTEMS_DIR: '',
        USER_DESIGN_SYSTEMS_DIR: '',
      },
      uploads: {},
      node: {},
      projectStore: {
        getProject: () => project,
        getWorkspaceProject: () => null,
        getWorkspaceProjectByProjectId: () => null,
        updateProject: vi.fn(),
      },
      projectFiles: {
        ...projectFiles,
        useTaskContext: async (): Promise<TaskContextResponse> => ({
          operation: 'acquire',
          context: { id: 'context-binding', source },
        }),
      },
      documents: {},
      artifacts: {},
      projectPreviewScopes: {},
      collabSync: {},
      authorizeProjectRequest: async () => true,
      prepareProjectGitWorktree: prepare,
      inspectProjectVueArtifacts: inspect,
    } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
    const { server, url } = await listen(app);
    servers.push(server);

    const response = await fetch(`${url}/api/projects/${id}/context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'acquire', source }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      operation: 'acquire',
      context: { id: 'context-binding' },
      project: {
        framework: null,
        isVue: null,
        status: 'unresolved',
        message: 'Vue classification is pending Git workspace initialization',
      },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });
});
