// Route-level coverage for POST /api/projects/:id/open-in (#3871).
//
// The helper-level tests in host-tools-routes.test.ts pin launchHostTool's
// contract, but not the route's translation of a refused launch into an HTTP
// response — if the route regressed back to swallowing `!launch.ok` (or mapped
// it to `200 { ok: true }`), those tests would stay green. Here the spawn is
// mocked at the node:child_process boundary so the full route path runs, and
// the assertions lock the observable behavior: HTTP status + error code/body.

import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerHostToolsRoutes } from '../src/routes/host-tools.js';
import type { RegisterHostToolsRoutesDeps } from '../src/routes/host-tools.js';
import type { AuthorizeProjectRequestOptions } from '../src/collab/project-request-authority.js';

const spawnState = vi.hoisted(() => ({ fail: false, error: 'spawn cursor ENOENT' }));
const openState = vi.hoisted(() => ({
  file: undefined as string | undefined,
  fail: false,
  allowWrite: true,
}));

// Deterministic spawn: emits `error` or `spawn` on the next tick depending on
// spawnState, so both launch outcomes are reachable on any CI platform.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: vi.fn((
      _command: string,
      args: string[],
      options: { env?: NodeJS.ProcessEnv },
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      openState.file = options.env?.OD_LOCAL_SPREADSHEET_PATH ?? args[0];
      setImmediate(() => callback(openState.fail ? new Error('no spreadsheet application') : null, '', ''));
    }),
    spawn: vi.fn(() => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = () => {};
      setImmediate(() => {
        if (spawnState.fail) child.emit('error', new Error(spawnState.error));
        else child.emit('spawn');
      });
      return child;
    }),
  };
});

// Make the $PATH probe succeed everywhere so resolveHostToolLaunchPlan
// reports the editor as available and the route reaches the launch step.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, access: async () => undefined };
});

// Absolute baseDir short-circuits projectHostOpenDir, so resolveProjectDir is
// never consulted and no real project layout is needed.
const PROJECT_DIR = path.join(tmpdir(), 'od-3871-project');

let server: http.Server;
let baseUrl: string;
let workbookDir: string;
let workbookPath: string;

beforeAll(async () => {
  workbookDir = await mkdtemp(path.join(tmpdir(), 'od-native-workbook-'));
  workbookPath = path.join(workbookDir, 'report & notes.xlsx');
  await writeFile(workbookPath, 'local workbook fixture');
  const app = express();
  app.use(express.json());
  registerHostToolsRoutes(app, {
    db: {},
    http: {
      isLocalSameOrigin: () => true,
      resolvedPortRef: { current: 0 },
      // Mirrors the compat shape of server.ts sendApiError: status + { error: { code, message } }.
      sendApiError: (res: Response, status: number, code: string, message: string) =>
        res.status(status).json({ error: { code, message } }),
    },
    paths: { PROJECTS_DIR: tmpdir() },
    projectStore: {
      getProject: (_db: unknown, id: string) =>
        id === 'p1' ? { id, metadata: { baseDir: PROJECT_DIR } } : null,
    },
    authorizeProjectRequest: async (_req: unknown, res: Response, _id: string, authority: AuthorizeProjectRequestOptions) => {
      if (authority.mode === 'read' || openState.allowWrite) return true;
      res.status(403).json({ error: { code: 'FORBIDDEN' } });
      return false;
    },
    projectFiles: {
      resolveProjectDir: () => PROJECT_DIR,
      resolveProjectFilePath: async () => ({ name: path.basename(workbookPath), filePath: workbookPath }),
    },
  } as unknown as RegisterHostToolsRoutesDeps);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(workbookDir, { recursive: true, force: true });
});

function postOpenSpreadsheet(file: string, origin?: string) {
  return fetch(`${baseUrl}/api/projects/p1/open-local-spreadsheet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: JSON.stringify({ file }),
  });
}

describe('opening a local workbook', () => {
  it('passes the resolved workbook as data to the system opener and reports failures', async () => {
    expect((await postOpenSpreadsheet('report & notes.xlsx')).status).toBe(200);
    expect(openState.file).toBe(workbookPath);
    openState.fail = true;
    try {
      const response = await postOpenSpreadsheet('report & notes.xlsx');
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'SPREADSHEET_OPEN_FAILED' } });
    } finally {
      openState.fail = false;
    }
  });

  it('keeps unrelated, nonlocal and read-only files out of the system opener', async () => {
    openState.file = undefined;
    expect((await postOpenSpreadsheet('script.command')).status).toBe(400);
    expect((await postOpenSpreadsheet('report.xlsx', 'https://outside.example')).status).toBe(403);
    expect((await postOpenSpreadsheet('.od-resources/report.xlsx')).status).toBe(403);
    openState.allowWrite = false;
    try {
      expect((await postOpenSpreadsheet('report.xlsx')).status).toBe(403);
      expect(openState.file).toBeUndefined();
    } finally {
      openState.allowWrite = true;
    }
  });
});

function postOpenIn(projectId: string) {
  return fetch(`${baseUrl}/api/projects/${projectId}/open-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ editorId: 'cursor' }),
  });
}

describe('POST /api/projects/:id/open-in launch reporting (#3871)', () => {
  it('returns 500 EDITOR_LAUNCH_FAILED when the OS refuses the launch', async () => {
    spawnState.fail = true;

    const resp = await postOpenIn('p1');

    expect(resp.status).toBe(500);
    const body = (await resp.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('EDITOR_LAUNCH_FAILED');
    expect(body.error.message).toContain('Failed to launch Cursor');
    expect(body.error.message).toContain('spawn cursor ENOENT');
  });

  it('returns 200 ok:true once the OS confirms the launch', async () => {
    spawnState.fail = false;

    const resp = await postOpenIn('p1');

    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({ ok: true, editorId: 'cursor', path: PROJECT_DIR });
  });
});
