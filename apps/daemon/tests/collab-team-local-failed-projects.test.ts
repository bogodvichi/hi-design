import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  closeDatabase,
  ensureWorkspaceProject,
  insertProject,
  openDatabase,
  updateProject,
  type SqliteDb,
} from '../src/db.js';
import {
  registerCollabContextHideSignRoutes,
} from '../src/routes/collab-context-hidesign.js';
import type { VelaTeamProjectCatalog } from '../src/collab/vela-cli-team-projects.js';

const hdw = vi.hoisted(() => ({
  fetchHdwTeams: vi.fn(),
  hdwGet: vi.fn(),
  readSsoConfigFile: vi.fn(),
}));

vi.mock('../src/http/hdw.js', async (original) => ({
  ...await original<typeof import('../src/http/hdw.js')>(),
  fetchHdwTeams: hdw.fetchHdwTeams,
  hdwGet: hdw.hdwGet,
}));

vi.mock('../src/http/hik_logins/hicoo.js', async (original) => ({
  ...await original<typeof import('../src/http/hik_logins/hicoo.js')>(),
  readSsoConfigFile: hdw.readSsoConfigFile,
}));

const WORKSPACE_ID = 'ws-local-failed';
const OWNER_MEMBER_ID = 'member-owner';

let tempDir: string | null = null;
let db: SqliteDb | null = null;
let server: http.Server | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  hdw.hdwGet.mockReset();
  hdw.readSsoConfigFile.mockReset();
  hdw.fetchHdwTeams.mockResolvedValue([
    {
      workspace_id: WORKSPACE_ID,
      workspace_name: 'Local failed workspace',
      workspace_member_id: OWNER_MEMBER_ID,
      role: 'owner',
      workspace_kind: 'normal',
    },
  ]);
});

it('marks a cloud task in a team folder until its local content is synced', async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'od-team-folder-readiness-'));
  db = openDatabase(tempDir, { dataDir: tempDir });
  hdw.readSsoConfigFile.mockReturnValue({ username: 'viewer' });
  hdw.hdwGet.mockResolvedValue({
    projects: [
      { project_id: 'cloud-task', folder_id: 'folder-1' },
      { project_id: 'cloud-task-without-metadata', folder_id: 'folder-1' },
    ],
  });
  const cloudTask = {
    projectId: 'cloud-task',
    ownerMemberId: OWNER_MEMBER_ID,
    sharedAt: '2026-12-04T00:00:00.000Z',
    updatedAt: 2_000,
    metadata: { kind: 'prototype' as const },
    coverDigest: 'cloud-cover',
  };
  const baseUrl = await startServer(createCatalog(async () => [
    cloudTask,
    {
      projectId: 'cloud-task-without-metadata',
      ownerMemberId: OWNER_MEMBER_ID,
      sharedAt: cloudTask.sharedAt,
    },
  ]));
  const readFolder = () => fetchTeamProjects(baseUrl, '?folder_id=folder-1');

  expect((await readFolder()).projects).toEqual([
    expect.objectContaining({
      projectId: 'cloud-task',
      folderId: 'folder-1',
      updatedAt: 2_000,
      coverDigest: 'cloud-cover',
      metadata: { kind: 'prototype', sharedProjectPlaceholderAt: expect.any(Number) },
    }),
    expect.objectContaining({
      projectId: 'cloud-task-without-metadata',
      metadata: { kind: 'other', sharedProjectPlaceholderAt: expect.any(Number) },
    }),
  ]);

  insertWorkspaceProject({ id: 'cloud-task', name: 'Shared task', visibility: 'team', syncState: 'synced' });
  updateProject(db, 'cloud-task', { metadata: { sharedProjectPlaceholderAt: 3_000 } });
  expect((await readFolder()).projects[0]?.metadata).toEqual({
    kind: 'prototype',
    sharedProjectPlaceholderAt: 3_000,
  });

  updateProject(db, 'cloud-task', { metadata: {} });
  expect((await readFolder()).projects[0]).toEqual(expect.objectContaining({
    projectId: 'cloud-task',
    updatedAt: 2_000,
    metadata: { kind: 'prototype' },
    coverDigest: 'cloud-cover',
  }));
});

afterEach(async () => {
  if (server) {
    const closing = server;
    server = null;
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
  if (db) {
    closeDatabase();
    db = null;
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
  vi.restoreAllMocks();
});

function createCatalog(list: VelaTeamProjectCatalog['list']): VelaTeamProjectCatalog {
  return {
    list,
    get: vi.fn(async () => null),
    upsert: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };
}

function insertWorkspaceProject(input: {
  id: string;
  name: string;
  ownerMemberId?: string;
  visibility?: 'personal' | 'team';
  syncState?: string;
  resourceState?: string;
  folderId?: string | null;
}): void {
  if (!db) throw new Error('test database is not open');
  insertProject(db, {
    id: input.id,
    name: input.name,
    skillId: 'skill',
    designSystemId: null,
    createdAt: 1_000,
    updatedAt: 2_000,
    metadata: { scenario: 'local failed project' },
  });
  ensureWorkspaceProject(db, {
    projectId: input.id,
    workspaceId: WORKSPACE_ID,
    visibility: input.visibility ?? 'personal',
    resourceState: input.resourceState ?? 'active',
    createdByWorkspaceMemberId: input.ownerMemberId ?? OWNER_MEMBER_ID,
    syncState: input.syncState ?? 'sync_failed',
    folderId: input.folderId ?? null,
    createdAt: 900,
    updatedAt: 2_000,
  });
}

async function startServer(catalog: VelaTeamProjectCatalog): Promise<string> {
  if (!tempDir) throw new Error('test data directory is not created');
  const app = express();
  registerCollabContextHideSignRoutes(app, {
    dataDir: tempDir,
    db,
    hdwTeamProjectCatalog: catalog,
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('server did not bind to a TCP port');
  }
  return `http://127.0.0.1:${address.port}`;
}

async function fetchTeamProjects(baseUrl: string, query = '?folder_id=root') {
  const response = await fetch(
    `${baseUrl}/api/workspace/projects/team${query}`,
    { headers: { 'x-od-workspace-id': WORKSPACE_ID } },
  );
  expect(response.status).toBe(200);
  return await response.json() as { projects: Array<Record<string, unknown>> };
}

describe('local failed workspace projects in the team catalog', () => {
  it("shows the current member's rolled-back personal sync failures in root", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'od-local-failed-'));
    db = openDatabase(tempDir, { dataDir: tempDir });
    insertWorkspaceProject({ id: 'p-failed', name: 'Failed root task' });
    insertWorkspaceProject({
      id: 'p-other-owner',
      name: 'Another member task',
      ownerMemberId: 'member-other',
    });
    insertWorkspaceProject({
      id: 'p-local-only',
      name: 'Local-only task',
      syncState: 'local_only',
    });
    insertWorkspaceProject({
      id: 'p-folder',
      name: 'Failed folder task',
      folderId: 'folder-1',
    });

    const baseUrl = await startServer(createCatalog(async () => []));
    const body = await fetchTeamProjects(baseUrl);

    expect(body.projects.map((project) => project.projectId)).toEqual(['p-failed']);
    expect(body.projects[0]).toMatchObject({
      ownerMemberId: OWNER_MEMBER_ID,
      name: 'Failed root task',
      sharedAt: '1970-01-01T00:00:00.900Z',
      createdAt: 1_000,
      updatedAt: 2_000,
      folderId: null,
    });
    expect(hdw.fetchHdwTeams).toHaveBeenCalledOnce();
  });

  it('keeps the remote catalog row when the same project is already published', async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'od-local-published-'));
    db = openDatabase(tempDir, { dataDir: tempDir });
    insertWorkspaceProject({ id: 'p-published', name: 'Published task' });

    const baseUrl = await startServer(createCatalog(async () => [
      {
        projectId: 'p-published',
        ownerMemberId: OWNER_MEMBER_ID,
        sharedAt: '2026-12-04T00:00:00.000Z',
        name: 'Remote catalog task',
      },
    ]));
    const body = await fetchTeamProjects(baseUrl);

    expect(body.projects).toHaveLength(1);
    expect(body.projects[0]).toMatchObject({
      projectId: 'p-published',
      name: 'Remote catalog task',
    });
  });
});
