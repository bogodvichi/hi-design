import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express, Request, Response } from 'express';
import type { VelaTeamProjectCatalog } from '../src/collab/vela-cli-team-projects.js';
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

type TeamProjectFixture = {
  projectId: string;
  ownerMemberId: string;
  sharedAt: string;
  updatedAt?: number;
};

function createCatalog(
  list: (workspaceId: string) => Promise<TeamProjectFixture[]>,
): VelaTeamProjectCatalog {
  return {
    list: vi.fn(list),
    get: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
  } as unknown as VelaTeamProjectCatalog;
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

  it('marks Shared Space as non-searchable and drops its duplicate HDW team row', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'shared-space',
        workspace_name: 'Shared Space duplicate',
        workspace_member_id: 'duplicate-member',
        role: 'member',
        workspace_kind: 'normal',
      },
      {
        workspace_id: 'team-3',
        workspace_name: 'Team three',
        workspace_member_id: 'member-3',
        role: 'member',
        workspace_kind: 'normal',
      },
    ]);
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app);

    const directory = await get('/api/workspace/directory');
    const items = (directory.body as {
      items?: Array<Record<string, unknown>>;
    }).items ?? [];

    expect(items.filter((item) => item.workspaceId === 'shared-space')).toEqual([
      expect.objectContaining({
        workspaceId: 'shared-space',
        isSharedSpace: true,
      }),
    ]);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ workspaceId: 'team-3' }),
    ]));
  });

  it('adds the latest team project activity to non-shared directory rows', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'shared-space',
        workspace_name: 'Shared Space duplicate',
        workspace_member_id: 'duplicate-member',
        role: 'member',
        workspace_kind: 'normal',
      },
      {
        workspace_id: 'team-activity-1',
        workspace_name: 'Team activity one',
        workspace_member_id: 'member-activity-1',
        role: 'member',
        workspace_kind: 'normal',
      },
      {
        workspace_id: 'team-activity-2',
        workspace_name: 'Team activity two',
        workspace_member_id: 'member-activity-2',
        role: 'member',
        workspace_kind: 'irdms',
      },
    ]);
    const list = vi.fn(async (workspaceId: string): Promise<TeamProjectFixture[]> => (
      workspaceId === 'team-activity-1'
        ? [
            { projectId: 'p-1', ownerMemberId: 'member-1', sharedAt: '2026-01-01', updatedAt: 5_000 },
            { projectId: 'p-2', ownerMemberId: 'member-1', sharedAt: '2026-01-01', updatedAt: 8_000 },
          ]
        : [
            { projectId: 'p-3', ownerMemberId: 'member-2', sharedAt: '2026-01-01', updatedAt: 7_000 },
          ]
    ));
    const readWorkspaceActivity = vi.fn(() => new Map([
      ['team-activity-1', 9_000],
      ['team-activity-2', 6_000],
    ]));
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app, {
      hdwTeamProjectCatalog: createCatalog(list),
      readWorkspaceActivity,
    });

    const directory = await get('/api/workspace/directory');
    const items = (directory.body as {
      items?: Array<Record<string, unknown>>;
    }).items ?? [];

    expect(directory.statusCode).toBe(200);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: 'team-activity-1',
        updatedAt: 9_000,
      }),
      expect.objectContaining({
        workspaceId: 'team-activity-2',
        updatedAt: 7_000,
      }),
    ]));
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledWith('team-activity-1');
    expect(list).toHaveBeenCalledWith('team-activity-2');
    expect(list).not.toHaveBeenCalledWith('shared-space');
    expect(readWorkspaceActivity).toHaveBeenCalledOnce();
  });

  it('reads workspace updated_at from HDW for directory activity', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'team-workspace-time',
        workspace_name: 'Workspace time',
        workspace_member_id: 'member-workspace-time',
        role: 'member',
        workspace_kind: 'normal',
      },
      {
        workspace_id: 'team-detail-unavailable',
        workspace_name: 'Detail unavailable',
        workspace_member_id: 'member-detail-unavailable',
        role: 'member',
        workspace_kind: 'normal',
      },
    ]);
    const fetchWorkspaceUpdatedAt = vi.fn(async (workspaceId: string) => {
      if (workspaceId === 'team-workspace-time') return 12_000;
      throw new Error('workspace detail unavailable');
    });
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app, {
      fetchWorkspaceUpdatedAt,
      readWorkspaceActivity: () => new Map([['team-detail-unavailable', 4_000]]),
    });

    const directory = await get('/api/workspace/directory');
    const items = (directory.body as {
      items?: Array<Record<string, unknown>>;
    }).items ?? [];

    expect(directory.statusCode).toBe(200);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: 'team-workspace-time',
        updatedAt: 12_000,
      }),
      expect.objectContaining({
        workspaceId: 'team-detail-unavailable',
        updatedAt: 4_000,
      }),
    ]));
    expect(fetchWorkspaceUpdatedAt).toHaveBeenCalledTimes(2);
    expect(fetchWorkspaceUpdatedAt).not.toHaveBeenCalledWith('shared-space');
  });

  it('keeps the directory available when team project activity lookup fails', async () => {
    hdw.fetchHdwTeams.mockResolvedValue([
      {
        workspace_id: 'team-failing-activity',
        workspace_name: 'Failing activity',
        workspace_member_id: 'member-failing',
        role: 'member',
        workspace_kind: 'normal',
      },
      {
        workspace_id: 'team-empty-activity',
        workspace_name: 'Empty activity',
        workspace_member_id: 'member-empty',
        role: 'member',
        workspace_kind: 'normal',
      },
    ]);
    const list = vi.fn(async (workspaceId: string): Promise<TeamProjectFixture[]> => {
      if (workspaceId === 'team-failing-activity') {
        throw new Error('catalog unavailable');
      }
      return [];
    });
    const { app, get } = createRouter();
    registerCollabContextHideSignRoutes(app, {
      hdwTeamProjectCatalog: createCatalog(list),
      readWorkspaceActivity: () => new Map([['team-failing-activity', 3_000]]),
    });

    const directory = await get('/api/workspace/directory');
    const items = (directory.body as {
      items?: Array<Record<string, unknown>>;
    }).items ?? [];
    const failing = items.find((item) => item.workspaceId === 'team-failing-activity');
    const empty = items.find((item) => item.workspaceId === 'team-empty-activity');

    expect(directory.statusCode).toBe(200);
    expect(failing).toMatchObject({ updatedAt: 3_000 });
    expect(empty).not.toHaveProperty('updatedAt');
  });
});
