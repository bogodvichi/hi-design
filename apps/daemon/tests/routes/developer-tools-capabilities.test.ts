import express from 'express';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

import type { DeveloperToolsResponse, ProjectMetadata } from '@open-design/contracts';
import {
  closeDatabase,
  getProject,
  insertConversation,
  insertProject,
  openDatabase,
} from '../../src/db.js';
import { developerToolsGitContext } from '../../src/git-workspace.js';
import {
  registerDeveloperToolsRoutes,
  type RegisterDeveloperToolsRoutesDeps,
} from '../../src/routes/developer-tools.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';

// Capability detection has a sticky in-memory positive cache of its own, so a
// status read that merely returns the same flags proves nothing. Count the
// scans instead: the metadata record must be able to answer without one.
const scanCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../src/services/frontend-capabilities.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/services/frontend-capabilities.js')>();
  return {
    ...actual,
    frontendCapabilities: (...args: Parameters<typeof actual.frontendCapabilities>) => {
      scanCalls.count += 1;
      return actual.frontendCapabilities(...args);
    },
  };
});

interface CapabilityRoute {
  root: string;
  db: ReturnType<typeof openDatabase>;
  read: () => Promise<DeveloperToolsResponse>;
  metadata: () => ProjectMetadata | undefined;
  stop: () => Promise<void>;
}

async function startCapabilityRoute(metadata: Omit<ProjectMetadata, 'kind'>): Promise<CapabilityRoute> {
  const root = await mkdtemp(path.join(tmpdir(), 'capability-metadata-'));
  const dataDir = path.join(root, '.database');
  const db = openDatabase(root, { dataDir });
  const now = Date.now();
  const projectMetadata: ProjectMetadata = { kind: 'prototype', ...metadata };
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now, metadata: projectMetadata });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });
  // A linked branch resolves its runtime checkout through path math; give the
  // scan real (empty) directories so the result never depends on a checkout
  // that happens to be missing.
  const git = developerToolsGitContext({
    projectsRoot: root,
    dataDir,
    projectId: 'task',
    metadata: projectMetadata,
  });
  if (git) {
    await mkdir(git.directory, { recursive: true });
    await mkdir(git.runtimeRoot, { recursive: true });
  }

  const app = express();
  app.use(express.json());
  const service = createDeveloperToolsService();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => root },
    paths: { PROJECTS_DIR: root, RUNTIME_DATA_DIR: dataDir },
    http: {
      resolvedPortRef: { current: 1234 },
      sendApiError: (res: express.Response, code: number, kind: string, message: string) =>
        res.status(code).json({ error: { code: kind, message } }),
    },
    developerTools: service,
    authorizeProjectRequest: async () => true,
  } as unknown as RegisterDeveloperToolsRoutesDeps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/conversation/developer-tools`;
  return {
    root,
    db,
    read: () => fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>),
    metadata: () => getProject(db, 'task')?.metadata,
    stop: async () => {
      await service.shutdown();
      await new Promise<void>(resolve => server.close(() => resolve()));
      closeDatabase();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const repositoryUrl = 'https://example.invalid/repo.git';

it('answers from a recorded capability without scanning the tree again', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl, branch: 'main', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: true,
      service: true,
      repositoryUrl,
      branch: 'main',
      detectedAt: 1,
    },
  });
  try {
    // The task tree proves nothing on its own, so the recorded answer can only
    // come from metadata.
    const { status } = await route.read();
    expect(status.capabilities).toEqual({
      preview: true,
      build: true,
      service: true,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(0);
    // Reading a task must not rewrite the record it just trusted.
    expect(route.metadata()?.frontendCapabilities?.detectedAt).toBe(1);

    // A later entry keeps the same answer and still never detects.
    await writeFile(path.join(route.root, 'index.html'), '<!doctype html><title>static</title>');
    const again = await route.read();
    expect(again.status.capabilities).toEqual({
      preview: true,
      build: true,
      service: true,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(0);
  } finally {
    await route.stop();
  }
});

it('never offers a recorded service capability without a linked branch', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: false,
      service: true,
      detectedAt: 1,
    },
  });
  try {
    // The partial service record is not trusted, even without a linked branch.
    const { status } = await route.read();
    expect(status.capabilities).toEqual({
      preview: false,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
  } finally {
    await route.stop();
  }
});

it('trusts an incomplete service capability record without scanning again', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl, branch: 'main', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: false,
      build: false,
      service: true,
      repositoryUrl,
      branch: 'main',
      detectedAt: 1,
    },
  });
  try {
    const first = await route.read();
    expect(first.status.capabilities).toEqual({
      preview: true,
      build: true,
      service: true,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(0);
    expect(route.metadata()?.frontendCapabilities?.detectedAt).toBe(1);

    await route.read();
    expect(scanCalls.count).toBe(0);
    expect(route.metadata()?.frontendCapabilities?.detectedAt).toBe(1);
  } finally {
    await route.stop();
  }
});

it('keeps detecting a task that has no capability and records nothing', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({});
  try {
    const first = await route.read();
    expect(first.status.capabilities).toEqual({
      preview: false,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
    // A scan that confirmed nothing must stay unrecorded, otherwise the next
    // entry would trust a "no" that a later file could have changed.
    expect(route.metadata()?.frontendCapabilities).toBeUndefined();

    const second = await route.read();
    expect(second.status.capabilities).toEqual({
      preview: false,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(2);
    expect(route.metadata()?.frontendCapabilities).toBeUndefined();
  } finally {
    await route.stop();
  }
});

it('records a confirmed scan once and stops detecting afterwards', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({});
  try {
    await writeFile(path.join(route.root, 'index.html'), '<!doctype html><title>static</title>');
    const before = getProject(route.db, 'task')?.updatedAt;
    const first = await route.read();
    expect(first.status.capabilities).toEqual({
      preview: true,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
    expect(route.metadata()?.frontendCapabilities).toMatchObject({
      schemaVersion: 1,
      preview: true,
      build: false,
      service: false,
    });
    expect(typeof route.metadata()?.frontendCapabilities?.detectedAt).toBe('number');
    // A capability read is not a task edit: it must not reorder the task list.
    expect(getProject(route.db, 'task')?.updatedAt).toBe(before);

    // The tree no longer proves anything, and the task still answers from the
    // record instead of detecting again.
    await rm(path.join(route.root, 'index.html'));
    const second = await route.read();
    expect(second.status.capabilities).toEqual({
      preview: true,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
    expect(getProject(route.db, 'task')?.updatedAt).toBe(before);
  } finally {
    await route.stop();
  }
});

it('detects again after the selected branch changes', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl, branch: 'feature', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: true,
      service: true,
      repositoryUrl,
      branch: 'main',
      detectedAt: 1,
    },
  });
  try {
    await writeFile(path.join(route.root, 'index.html'), '<!doctype html><title>static</title>');
    const { status } = await route.read();
    // The record described another branch, so the answer comes from this tree.
    expect(status.capabilities).toEqual({
      preview: true,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
    expect(route.metadata()?.frontendCapabilities).toMatchObject({
      repositoryUrl,
      branch: 'feature',
      preview: true,
      build: false,
      service: false,
    });

    const again = await route.read();
    expect(again.status.capabilities).toEqual({
      preview: true,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
  } finally {
    await route.stop();
  }
});
