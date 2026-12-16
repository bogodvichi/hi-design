// Deleting a task must not orphan the processes it was running: a preview
// server, a compile, or a terminal keeps writing into a directory that is
// about to be removed. The delete routes therefore force-stop everything the
// daemon runs for the task BEFORE the project row and directory go away, and
// refuse the delete (409) when a process survives the force-stop — a refusal
// must leave the task completely intact.
//
// This exercises the real HTTP boundary: a bare Express app with the actual
// project route registrar, so the assertion is on observable behavior (order
// of stop vs. delete, status code, surviving row) rather than on source shape.

import express from 'express';
import type { Response } from 'express';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeDatabase,
  countWorkspaceProjectRefs,
  deleteConversation,
  deleteProject as dbDeleteProject,
  deleteWorkspaceProject,
  ensureWorkspaceProject,
  getConversation,
  getProject,
  getWorkspaceProject,
  getWorkspaceProjectByProjectId,
  insertConversation,
  insertProject,
  listConversations,
  listMessages,
  listWorkspaceProjects,
  openDatabase,
  rebindWorkspaceProject,
  updateConversation,
  updateProject,
  updateWorkspaceProject,
  upsertMessage,
} from '../src/db.js';
import { createChatRunService } from '../src/runtimes/runs.js';
import {
  registerProjectRoutes,
  type RegisterProjectRoutesDeps,
} from '../src/routes/project/index.js';

type Db = ReturnType<typeof openDatabase>;
type StopTaskProcessesInput = { projectId: string; metadata: unknown };

function makeRunService() {
  return createChatRunService({
    createSseResponse: () => ({ send: vi.fn(() => true), end: vi.fn(), cleanup: vi.fn() }),
    createSseErrorPayload: (code: string, message: string) => ({ error: { code, message } }),
    shutdownGraceMs: 10,
    ttlMs: 60_000,
  });
}

async function mountProjectApp(
  db: Db,
  runs: ReturnType<typeof createChatRunService>,
  tempDir: string,
  options: {
    stopTaskProcesses: (input: StopTaskProcessesInput) => Promise<void>;
    /** Records `stop:<id>` / `delete:<id>` so the ordering is observable. */
    order: string[];
  },
) {
  const app = express();
  app.use(express.json());
  const noop = vi.fn();
  registerProjectRoutes(app, {
    db,
    design: { runs },
    http: {
      sendApiError: (res: Response, status: number, code: string, message: string) =>
        res.status(status).json({ error: { code, message } }),
      createSseResponse: () => ({ send: vi.fn(() => true), end: vi.fn(), cleanup: vi.fn() }),
    },
    paths: {
      BRANDS_DIR: tempDir,
      DESIGN_SYSTEMS_DIR: tempDir,
      PROJECTS_DIR: tempDir,
      RUNTIME_DATA_DIR: tempDir,
      RUNTIME_DATA_DIR_CANONICAL: tempDir,
      SKILLS_DIR: tempDir,
      USER_DESIGN_SYSTEMS_DIR: tempDir,
    },
    projectStore: {
      insertProject,
      getProject,
      updateProject,
      dbDeleteProject: (database: Db, id: string) => {
        options.order.push(`delete:${id}`);
        return dbDeleteProject(database, id);
      },
      removeProjectDir: vi.fn(async () => {}),
      stageProjectDirsForDelete: vi.fn(async () => {}),
      validateLinkedDirs: vi.fn(() => ({ dirs: [], error: null })),
      // Real db-backed workspace-project lookups: the delete route's
      // workspace mutation gate dereferences these, and a bare project with
      // no workspace row must flow through the same legacy-allow path the
      // production server takes.
      ensureWorkspaceProject,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      listWorkspaceProjects,
      updateWorkspaceProject,
      rebindWorkspaceProject,
      deleteWorkspaceProject,
      countWorkspaceProjectRefs,
    },
    projectFiles: {
      ensureProject: noop,
      listFiles: noop,
      listTabs: vi.fn(() => ({ tabs: [] })),
      setTabs: noop,
      readProjectFile: noop,
      writeProjectFile: noop,
      resolveProjectDir: (_projectsRoot: string, projectId: string) => path.join(tempDir, projectId),
    },
    conversations: {
      insertConversation,
      getConversation,
      listConversations,
      updateConversation,
      deleteConversation,
      listMessages,
      upsertMessage,
    },
    templates: {
      getTemplate: noop,
      listTemplates: vi.fn(() => []),
      deleteTemplate: noop,
      insertTemplate: noop,
      findTemplateByNameAndProject: noop,
      updateTemplate: noop,
    },
    status: {
      listLatestProjectRunStatuses: vi.fn(() => []),
      listProjectsAwaitingInput: vi.fn(() => new Set()),
      normalizeProjectDisplayStatus: noop,
      composeProjectDisplayStatus: noop,
      listProjects: vi.fn(() => []),
    },
    events: {
      subscribeFileEvents: noop,
      activeProjectEventSinks: new Map(),
    },
    ids: { randomId: () => 'rid-' + Math.random().toString(36).slice(2) },
    telemetry: {},
    appConfig: {
      readAppConfig: async () => ({}),
      writeAppConfig: noop,
    },
    agents: { getAgentDef: () => null },
    validation: {
      validateProjectDesignSystemId: noop,
      validateProjectSkillId: noop,
    },
    stopTaskProcesses: async (input: StopTaskProcessesInput) => {
      options.order.push(`stop:${input.projectId}`);
      await options.stopTaskProcesses(input);
    },
  } as unknown as RegisterProjectRoutesDeps);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('DELETE project force-stops the task processes before deleting', () => {
  let tempDir: string;
  let db: Db;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'od-delete-stops-'));
    db = openDatabase(tempDir, { dataDir: tempDir });
    const now = Date.now();
    insertProject(db, { id: 'p1', name: 'Project 1', createdAt: now, updatedAt: now });
    insertProject(db, { id: 'p2', name: 'Project 2', createdAt: now, updatedAt: now });
  });

  afterEach(() => {
    closeDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('stops the task processes before the project row is deleted', async () => {
    const order: string[] = [];
    const calls: StopTaskProcessesInput[] = [];
    const metadata = getProject(db, 'p1')?.metadata;
    const app = await mountProjectApp(db, makeRunService(), tempDir, {
      order,
      stopTaskProcesses: async (input) => { calls.push(input); },
    });
    try {
      const res = await fetch(`${app.base}/api/projects/p1`, { method: 'DELETE' });
      expect(res.status).toBe(200);
    } finally {
      await app.close();
    }

    expect(calls).toEqual([{ projectId: 'p1', metadata }]);
    expect(order).toEqual(['stop:p1', 'delete:p1']);
    expect(getProject(db, 'p1')).toBeNull();
  });

  it('refuses to delete while a task process survives the force-stop', async () => {
    const order: string[] = [];
    const app = await mountProjectApp(db, makeRunService(), tempDir, {
      order,
      stopTaskProcesses: async () => {
        throw new Error('Task processes did not stop: preview and build commands: Preview processes did not stop');
      },
    });
    try {
      const res = await fetch(`${app.base}/api/projects/p1`, { method: 'DELETE' });
      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toEqual({
        error: {
          code: 'TASK_PROCESSES_STILL_RUNNING',
          message: expect.stringContaining('Preview processes did not stop'),
        },
      });
    } finally {
      await app.close();
    }

    // Nothing may be deleted: a survivor keeps writing into the task directory.
    expect(order).toEqual(['stop:p1']);
    expect(getProject(db, 'p1')).not.toBeNull();
    expect(getProject(db, 'p2')).not.toBeNull();
  });
});

describe('batch delete force-stops each task before deleting', () => {
  let tempDir: string;
  let db: Db;

  const workspaceHeaders = {
    'content-type': 'application/json',
    'x-od-workspace-id': 'ws-1',
    'x-od-workspace-member-id': 'member-1',
    'x-od-workspace-type': 'personal',
    // A lazily projected project row is unattributed, so a plain member may
    // not delete it; a workspace manager may.
    'x-od-workspace-role': 'admin',
  };

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'od-batch-delete-stops-'));
    db = openDatabase(tempDir, { dataDir: tempDir });
    const now = Date.now();
    insertProject(db, { id: 'p1', name: 'Project 1', createdAt: now, updatedAt: now });
    insertProject(db, { id: 'p2', name: 'Project 2', createdAt: now, updatedAt: now });
  });

  afterEach(() => {
    closeDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('stops the task processes before the rows are deleted', async () => {
    const order: string[] = [];
    const app = await mountProjectApp(db, makeRunService(), tempDir, {
      order,
      stopTaskProcesses: async () => {},
    });
    try {
      const res = await fetch(`${app.base}/api/workspaces/ws-1/projects/batch-delete`, {
        method: 'POST',
        headers: workspaceHeaders,
        body: JSON.stringify({ projectIds: ['p1', 'p2'] }),
      });
      expect(res.status).toBe(200);
    } finally {
      await app.close();
    }

    expect(order).toEqual(['stop:p1', 'stop:p2', 'delete:p1', 'delete:p2']);
    expect(getProject(db, 'p1')).toBeNull();
    expect(getProject(db, 'p2')).toBeNull();
  });

  it('refuses the whole batch while a task process survives the force-stop', async () => {
    const order: string[] = [];
    const app = await mountProjectApp(db, makeRunService(), tempDir, {
      order,
      stopTaskProcesses: async (input) => {
        if (input.projectId === 'p2') throw new Error('Task processes did not stop: terminals: terminal t1 (pid 4242)');
      },
    });
    try {
      const res = await fetch(`${app.base}/api/workspaces/ws-1/projects/batch-delete`, {
        method: 'POST',
        headers: workspaceHeaders,
        body: JSON.stringify({ projectIds: ['p1', 'p2'] }),
      });
      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toEqual({
        error: {
          code: 'TASK_PROCESSES_STILL_RUNNING',
          message: expect.stringContaining('terminal t1'),
        },
      });
    } finally {
      await app.close();
    }

    // A partially deleted batch would hide which task still has a live process.
    expect(order).toEqual(['stop:p1', 'stop:p2']);
    expect(getProject(db, 'p1')).not.toBeNull();
    expect(getProject(db, 'p2')).not.toBeNull();
  });
});
