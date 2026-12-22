import express from 'express';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';

import type { DeveloperToolsResponse, ProjectMetadata } from '@open-design/contracts';
import {
  closeDatabase,
  getProject,
  insertConversation,
  insertProject,
  openDatabase,
} from '../../src/db.js';
import { repositoryObjectCachePath } from '../../src/git-cache-paths.js';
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
    frontendCapabilitiesFromTrees: (...args: Parameters<typeof actual.frontendCapabilitiesFromTrees>) => {
      scanCalls.count += 1;
      return actual.frontendCapabilitiesFromTrees(...args);
    },
  };
});

const execFileAsync = promisify(execFile);

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd, windowsHide: true });
  return stdout;
}

async function writeRepositoryFiles(
  repositoryRoot: string,
  files: Readonly<Record<string, string | null>>,
): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(repositoryRoot, ...name.split('/'));
    if (content === null) {
      await rm(target, { force: true });
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

interface CapabilityRoute {
  root: string;
  taskRoot: string;
  dataDir: string;
  db: ReturnType<typeof openDatabase>;
  read: () => Promise<DeveloperToolsResponse>;
  metadata: () => ProjectMetadata | undefined;
  repositoryUrl?: string;
  revision?: string;
  advanceRepository: (files: Readonly<Record<string, string | null>>) => Promise<string>;
  stop: () => Promise<void>;
}

async function startCapabilityRoute(
  metadata: Omit<ProjectMetadata, 'kind'>,
  options: {
    repositoryFiles?: Readonly<Record<string, string>>;
    /** Keep a linked record at the legacy shape so its missing revision is observable. */
    omitRecordRevision?: boolean;
  } = {},
): Promise<CapabilityRoute> {
  const root = await mkdtemp(path.join(tmpdir(), 'capability-metadata-'));
  const taskRoot = path.join(root, 'task');
  const dataDir = path.join(root, '.database');
  await mkdir(taskRoot, { recursive: true });
  const db = openDatabase(root, { dataDir });
  const now = Date.now();
  const projectMetadata: ProjectMetadata = { kind: 'prototype', ...metadata };
  const requestedSelection = projectMetadata.defaultGitBranch;
  let repositoryUrl: string | undefined;
  let revision: string | undefined;
  let repositoryRoot: string | undefined;
  let cachePath: string | undefined;
  if (requestedSelection) {
    repositoryRoot = path.join(root, 'repository');
    repositoryUrl = repositoryRoot;
    const branch = requestedSelection.branch;
    await mkdir(repositoryRoot, { recursive: true });
    await git(['init', '-b', branch], repositoryRoot);
    await git(['config', 'user.name', 'Test User'], repositoryRoot);
    await git(['config', 'user.email', 'test@example.com'], repositoryRoot);
    await writeRepositoryFiles(repositoryRoot, options.repositoryFiles ?? {});
    await git(['add', '--all'], repositoryRoot);
    await git(['commit', '--allow-empty', '-m', 'initial'], repositoryRoot);
    cachePath = repositoryObjectCachePath(dataDir, repositoryUrl);
    await mkdir(path.dirname(cachePath), { recursive: true });
    await git(['clone', '--bare', repositoryUrl, cachePath], root);
    revision = (await git(['rev-parse', `refs/heads/${branch}`], cachePath)).trim();
    projectMetadata.defaultGitBranch = { ...requestedSelection, repositoryUrl };
    if (projectMetadata.frontendCapabilities) {
      projectMetadata.frontendCapabilities = {
        ...projectMetadata.frontendCapabilities,
        repositoryUrl,
        ...(options.omitRecordRevision ? {} : { revision }),
      };
    }
  }
  insertProject(db, { id: 'task', name: 'T', createdAt: now, updatedAt: now, metadata: projectMetadata });
  insertConversation(db, { id: 'conversation', projectId: 'task', title: 'C', createdAt: now, updatedAt: now });

  const app = express();
  app.use(express.json());
  const service = createDeveloperToolsService();
  registerDeveloperToolsRoutes(app, {
    db,
    projectStore: { getProject },
    conversations: { getConversation: () => ({ id: 'conversation', projectId: 'task' }) },
    projectFiles: { resolveProjectDir: () => taskRoot },
    paths: { PROJECTS_DIR: taskRoot, RUNTIME_DATA_DIR: dataDir },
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
    taskRoot,
    dataDir,
    db,
    read: () => fetch(url).then(response => response.json() as Promise<DeveloperToolsResponse>),
    metadata: () => getProject(db, 'task')?.metadata,
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(revision ? { revision } : {}),
    advanceRepository: async (files) => {
      if (!repositoryRoot || !cachePath || !requestedSelection) throw new Error('route has no linked repository');
      await writeRepositoryFiles(repositoryRoot, files);
      await git(['add', '--all'], repositoryRoot);
      await git(['commit', '--allow-empty', '-m', 'advance'], repositoryRoot);
      await git([
        'fetch',
        'origin',
        `+refs/heads/${requestedSelection.branch}:refs/heads/${requestedSelection.branch}`,
      ], cachePath);
      revision = (await git(['rev-parse', `refs/heads/${requestedSelection.branch}`], cachePath)).trim();
      return revision;
    },
    stop: async () => {
      await service.shutdown();
      await new Promise<void>(resolve => server.close(() => resolve()));
      closeDatabase();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const requestedRepositoryUrl = 'https://example.invalid/repo.git';

it('answers from a recorded capability without scanning the tree again', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'main', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: true,
      service: true,
      repositoryUrl: requestedRepositoryUrl,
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
    expect(route.metadata()?.frontendCapabilities?.revision).toBe(route.revision);

    // A later entry keeps the same answer and still never detects.
    await writeFile(path.join(route.taskRoot, 'index.html'), '<!doctype html><title>static</title>');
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
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'main', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: false,
      build: false,
      service: true,
      repositoryUrl: requestedRepositoryUrl,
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
    await writeFile(path.join(route.taskRoot, 'index.html'), '<!doctype html><title>static</title>');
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
    await rm(path.join(route.taskRoot, 'index.html'));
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
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'feature', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: true,
      service: true,
      repositoryUrl: requestedRepositoryUrl,
      branch: 'main',
      detectedAt: 1,
    },
  });
  try {
    await writeFile(path.join(route.taskRoot, 'index.html'), '<!doctype html><title>static</title>');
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
      repositoryUrl: route.repositoryUrl,
      branch: 'feature',
      preview: true,
      build: false,
      service: false,
      revision: route.revision,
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

it('detects a linked branch from object cache without creating a runner', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'main', worktreeState: 'active' },
  }, {
    repositoryFiles: {
      'package.json': JSON.stringify({
        dependencies: { vue: '*', vite: '*' },
        scripts: { dev: 'vite', build: 'vite build' },
      }),
      'index.html': '<h1>repository</h1>',
    },
  });
  try {
    const { status } = await route.read();
    expect(status.capabilities).toEqual({
      preview: true,
      build: true,
      // `vite` is explicit local-service evidence; object-cache discovery can
      // prove it without materializing the task runner.
      service: true,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(1);
    expect(route.metadata()?.frontendCapabilities).toMatchObject({
      repositoryUrl: route.repositoryUrl,
      branch: 'main',
      revision: route.revision,
    });
    await expect(stat(path.join(route.dataDir, 'git-context-cache')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await route.stop();
  }
});

it('invalidates a legacy linked capability record without an object revision', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'main', worktreeState: 'active' },
    frontendCapabilities: {
      schemaVersion: 1,
      preview: true,
      build: true,
      service: false,
      repositoryUrl: requestedRepositoryUrl,
      branch: 'main',
      detectedAt: 1,
    },
  }, {
    omitRecordRevision: true,
    repositoryFiles: {
      'package.json': JSON.stringify({
        dependencies: { react: '*', 'react-dom': '*', vite: '*' },
        scripts: { dev: 'vite', build: 'vite build' },
      }),
      'index.html': '<h1>repository</h1>',
    },
  });
  try {
    const { status } = await route.read();
    expect(status.capabilities).toMatchObject({ preview: true, build: true });
    expect(scanCalls.count).toBe(1);
    expect(route.metadata()?.frontendCapabilities).toMatchObject({ revision: route.revision });
  } finally {
    await route.stop();
  }
});

it('rescans once when the object cache revision advances', async () => {
  scanCalls.count = 0;
  const route = await startCapabilityRoute({
    defaultGitBranch: { repositoryUrl: requestedRepositoryUrl, branch: 'main', worktreeState: 'active' },
  }, {
    repositoryFiles: {
      'package.json': JSON.stringify({
        dependencies: { vue: '*', vite: '*' },
        scripts: { dev: 'vite', build: 'vite build' },
      }),
      'index.html': '<h1>repository</h1>',
    },
  });
  try {
    expect((await route.read()).status.capabilities).toMatchObject({ preview: true, build: true });
    const previousRevision = route.revision;
    const nextRevision = await route.advanceRepository({
      'package.json': '{}',
      'index.html': null,
    });
    expect(nextRevision).not.toBe(previousRevision);

    expect((await route.read()).status.capabilities).toEqual({
      preview: false,
      build: false,
      service: false,
      checkoutPending: false,
    });
    expect(scanCalls.count).toBe(2);
  } finally {
    await route.stop();
  }
});
