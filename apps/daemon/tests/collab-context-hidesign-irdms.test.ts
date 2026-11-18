import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express, Request, Response } from 'express';
import { registerCollabContextHideSignRoutes } from '../src/routes/collab-context-hidesign.js';

const hdw = vi.hoisted(() => ({
  fetchSharedSpaceInfo: vi.fn(),
  fetchHdwTeams: vi.fn(),
}));

vi.mock('../src/http/hdw.js', async (original) => ({
  ...await original<typeof import('../src/http/hdw.js')>(),
  fetchSharedSpaceInfo: hdw.fetchSharedSpaceInfo,
  fetchHdwTeams: hdw.fetchHdwTeams,
}));

function createRouter() {
  const handlers = new Map<string, (req: Request, res: Response) => Promise<void>>();
  const app = Object.fromEntries(
    ['get', 'post', 'put', 'delete', 'patch'].map((method) => [
      method,
      (url: string, ...callbacks: Array<(req: Request, res: Response) => Promise<void>>) => {
        handlers.set(`${method} ${url}`, callbacks.at(-1)!);
      },
    ]),
  ) as unknown as Express;
  return { app, async get(url: string, headers: Record<string, string> = {}) {
    const response = {
      statusCode: 200,
      body: null as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
    };
    const request = {
      headers,
      header(name: string) {
        const key = name.toLowerCase();
        return headers[key] ?? headers[name];
      },
    } as Request;
    await handlers.get(`get ${url}`)!(request, response as unknown as Response);
    return response;
  } };
}

beforeEach(() => {
  vi.clearAllMocks();
  hdw.fetchSharedSpaceInfo.mockResolvedValue({
    workspace_id: 'shared-space',
    workspace_name: 'Shared Space',
    workspace_member_id: 'shared-member',
    role: 'member',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HideSign workspace context IRDMS binding', () => {
  it('passes the HDW team IRDMS project reference through to workspace context', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'team-1',
        workspace_name: 'Team one',
        workspace_member_id: 'member-1',
        owner_username: 'alice',
        owner_displayname: 'Alice',
        role: 'owner',
        joined_at: '2026-01-01T00:00:00.000Z',
        created_at: '2026-01-01T00:00:00.000Z',
        irdms_project_id: 'IR-123',
        workspace_kind: 'irdms',
      },
    ]);
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app);

    const directory = await get('/api/workspace/directory');
    const directoryItems = (directory.body as { items?: Array<Record<string, unknown>> }).items ?? [];
    expect(directory.statusCode).toBe(200);
    expect(directoryItems).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: 'team-1',
        workspaceKind: 'irdms',
      }),
    ]));

    const response = await get('/api/workspace/context', { 'x-od-workspace-id': 'team-1' });

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      context: {
        workspaceId: 'team-1',
        irdmsProjectId: 'IR-123',
        workspaceKind: 'irdms',
      },
    });
  });

  it('returns null for shared-space and unbound team contexts', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'team-2',
        workspace_name: 'Team two',
        workspace_member_id: 'member-2',
        owner_username: 'alice',
        owner_displayname: 'Alice',
        role: 'owner',
        joined_at: '2026-01-01T00:00:00.000Z',
        created_at: '2026-01-01T00:00:00.000Z',
        workspace_kind: 'normal',
      },
    ]);
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app);

    const unbound = await get('/api/workspace/context', { 'x-od-workspace-id': 'team-2' });
    const shared = await get('/api/workspace/context', { 'x-od-workspace-id': 'shared-space' });

    expect(unbound.body).toMatchObject({
      context: {
        workspaceId: 'team-2',
        irdmsProjectId: null,
        workspaceKind: 'normal',
      },
    });
    expect(shared.body).toMatchObject({
      context: { workspaceId: 'shared-space', irdmsProjectId: null },
    });
  });
});
