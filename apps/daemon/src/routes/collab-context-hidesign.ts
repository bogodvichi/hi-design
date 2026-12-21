import type { Express, Request, Response } from 'express';
import { getDefaultTeamId, getTeamMemberId, getSharedSpaceMemberId, getSharedSpaceTeamId } from '../ids.js';
import {
  fetchHdwTeams,
  fetchHdwTeamUpdatedAt,
  HdwTeamDirectoryUnavailableError,
  HdwAuthenticationError,
  fetchSharedSpaceInfo,
  fetchSharedWithMe,
  hdwGet,
  HdwPostError,
  shareToSharedSpace,
  unshareFromSharedSpace,
  fetchResourcesSharedWithMe,
  shareResourceToSharedSpace,
  unshareResourceFromSharedSpace,
} from '../http/hdw.js';
import { readSsoConfigFile } from '../http/hik_logins/hicoo.js';
import { getSsoUser } from '../sso-user.js';
import type { VelaTeamProjectCatalog } from '../collab/vela-cli-team-projects.js';
import type { ResourceHubPrincipal } from '../collab/resource-principal.js';
import { sharedProjectPlaceholderStamp } from '../collab/shared-project-placeholder.js';
import {
  buildWorkspacePermissions,
  type ProjectMetadata,
  type CollabMemberRole,
  type TeamProject,
  type WorkspaceDirectoryItem,
  type SharedWithMeResourcesResponse,
  type RemoveSharedWithMeResourceResponse,
} from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { getProject, getWorkspaceProjectByProjectId, listWorkspaceProjects, rebindWorkspaceProject, getFolderTree, getWorkspaceFolder } from '../db.js';
import { createHdwFolders, shareFolderProjectsToSharedSpace, fetchSharedFolders, uploadHdwCommunityBlob, fetchHdwFolderTree } from '../http/hdw.js';
import { createHdwFolderShares } from '../http/hdw.js';
import { unshareHdwFolder } from '../http/hdw.js';
import { resolveReadableProjectCoverPath } from '../artifacts/project-cover-storage.js';

/**
 * Mock mirror of workspace collab-context routes.
 *
 * Returns canned mock data for `/api/workspace/directory`,
 * `/api/workspace/context`, `/api/workspace/billing`, and
 * `/api/workspace/events` so the web client resolves a non-null
 * `context` and `accountFooterState` stays `'hidden'` (logged-in,
 * no sync/recovery/sign-in tips).
 *
 * Registered before `registerCollabContextRoutes` so Express matches
 * the mock routes first, overriding the real collab-context handlers.
 */

export interface RegisterCollabContextHideSignRoutesDeps {
  serveWorkspaceContext?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Daemon data root — used to read the SSO session for display-name injection. */
  dataDir?: string;
  /** HDW HTTP team project catalog — when present, `/api/workspace/projects/team`
   *  queries the real HDW database instead of returning an empty array. */
  hdwTeamProjectCatalog?: VelaTeamProjectCatalog | null;
  /** Latest live local task activity, keyed by Workspace id. */
  readWorkspaceActivity?: () => Map<string, number>;
  /** HDW workspace `updated_at`, used to order project search results. */
  fetchWorkspaceUpdatedAt?: (workspaceId: string) => Promise<number | null>;
  /** Local SQLite database — used to enrich the HDW catalog's stale
   *  `ownerMemberId` with the local DB's authoritative
   *  `created_by_workspace_member_id` after cross-workspace transfers. */
  db?: SqliteDb | null;
  /** Publishes locally owned projects before sharing. Existing team projects
   *  only create recipient grants and must not be republished as the caller. */
  requestTeamShare?: (projectId: string, share?: string | ResourceHubPrincipal, coverDigest?: string | null, folderId?: string | null) => Promise<{ version: number | null; versionId?: string }>;
  /** Projects root directory — used to locate .cover.png for HDW blob upload. */
  projectsDir?: string;
}

interface HdwFolderProjectRow {
  folder_id: string | null;
  project_id: string;
}

type LocalWorkspaceProjectRow = {
  id: string;
  name?: string;
  skillId?: string | null;
  designSystemId?: string | null;
  metadataJson?: string | null;
  coverDigest?: string | null;
  workspaceVisibility?: string;
  resourceState?: string;
  createdByWorkspaceMemberId?: string | null;
  cloudTombstonedAt?: number | null;
  syncState?: string;
  folderId?: string | null;
  uedroReviewId?: string | null;
  createdAt?: number | string;
  updatedAt?: number | string;
  workspaceCreatedAt?: number | string;
  workspaceUpdatedAt?: number | string;
};

function timestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function timestampIso(value: unknown): string {
  const ms = timestampMs(value);
  return new Date(ms ?? 0).toISOString();
}

function parseProjectMetadata(value: unknown): ProjectMetadata | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as ProjectMetadata : undefined;
  } catch {
    return undefined;
  }
}

function localFailedTeamProjects(
  rows: LocalWorkspaceProjectRow[],
  viewerMemberId: string,
  folderFilter: string | undefined,
  remoteProjectIds: ReadonlySet<string>,
): TeamProject[] {
  if (!viewerMemberId) return [];
  return rows
    .filter((row) =>
      row.workspaceVisibility === 'personal'
      && row.syncState === 'sync_failed'
      && row.resourceState === 'active'
      && row.cloudTombstonedAt == null
      && row.createdByWorkspaceMemberId === viewerMemberId
      && !remoteProjectIds.has(row.id)
      && (folderFilter === undefined
        || (folderFilter === 'root' ? row.folderId == null : row.folderId === folderFilter)))
    .map((row): TeamProject => {
      const project: TeamProject = {
        projectId: row.id,
        ownerMemberId: row.createdByWorkspaceMemberId ?? viewerMemberId,
        sharedAt: timestampIso(row.workspaceCreatedAt ?? row.createdAt),
        folderId: row.folderId ?? null,
      };
      if (row.name?.trim()) project.name = row.name;
      if (row.skillId != null) project.skillId = row.skillId;
      if (row.designSystemId != null) project.designSystemId = row.designSystemId;
      const createdAt = timestampMs(row.createdAt);
      if (createdAt != null) project.createdAt = createdAt;
      const updatedAt = timestampMs(row.updatedAt ?? row.workspaceUpdatedAt);
      if (updatedAt != null) project.updatedAt = updatedAt;
      const metadata = parseProjectMetadata(row.metadataJson);
      if (metadata != null) project.metadata = metadata;
      if (row.coverDigest != null) project.coverDigest = row.coverDigest;
      if (row.uedroReviewId != null) project.uedroReviewId = row.uedroReviewId;
      return project;
    });
}

/**
 * Fetch project IDs for a folder via the HDW api `folder/project/list`
 * endpoint. The HDW cloud team-projects catalog does not return `folder_id`,
 * so this is the authoritative source for folder-project associations.
 *
* `folderId = 'root'` queries root-level projects (folder_id IS NULL).
* Returns a Set of project IDs that belong to the folder.
*/
async function fetchFolderProjectIds(
  dataDir: string | undefined,
  workspaceId: string,
  folderId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    if (!dataDir) return ids;
    const session = readSsoConfigFile(dataDir);
    const username = session?.username?.trim() ?? '';
    if (!username) return ids;
    const data = await hdwGet<{ projects: HdwFolderProjectRow[] }>(
      '/folder/project/list',
      { workspace_id: workspaceId, folder_id: folderId },
      session?.cookies,
    );
    if (!data?.projects) return ids;
    for (const row of data.projects) {
      if (typeof row.project_id === 'string') ids.add(row.project_id);
    }
  } catch {
    // Best-effort: folder filtering must not break the project list.
  }
 return ids;
}

/**
 * Recursively list ALL folders in a workspace (root + nested) and collect
 * every project ID that lives in any folder. Used to compute root-level
 * projects (folder_id IS NULL) as the set difference: catalog projects
 * NOT in any folder. The HDW `folder/project/list?folder_id=root` endpoint
 * returns empty, so root must be derived by exclusion.
 */
async function fetchAllFolderProjectIds(
  dataDir: string | undefined,
  workspaceId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!dataDir) return ids;
  const session = readSsoConfigFile(dataDir);
  const username = session?.username?.trim() ?? '';
  if (!username) return ids;
  const cookies = session?.cookies;
  const visited = new Set<string>();
  async function listFolderProjects(parentPid: string): Promise<void> {
    try {
      const data = await hdwGet<{ folders: Array<Record<string, unknown>> }>(
        '/folder/list',
        { workspace_id: workspaceId, folder_pid: parentPid },
        cookies,
      );
      if (!data?.folders) return;
      for (const folder of data.folders) {
        const folderId =
          (folder.folder_id as string | undefined) ??
          (folder.id as string | undefined) ??
          '';
        if (!folderId || visited.has(folderId)) continue;
        visited.add(folderId);
        // Collect projects directly inside this folder.
        try {
          const projData = await hdwGet<{ projects: HdwFolderProjectRow[] }>(
            '/folder/project/list',
            { workspace_id: workspaceId, folder_id: folderId },
            cookies,
          );
          if (projData?.projects) {
            for (const row of projData.projects) {
              if (typeof row.project_id === 'string') ids.add(row.project_id);
            }
          }
        } catch {
          // Best-effort: skip this folder's projects on error.
        }
        // Recurse into subfolders.
        await listFolderProjects(folderId);
      }
    } catch {
      // Best-effort: folder listing must not break the project list.
    }
  }
  await listFolderProjects('');
  return ids;
}

// --- Mock data -----------------------------------------------------------



function normalizeWorkspaceRole(role: string | undefined): CollabMemberRole {
  if (role === 'owner' || role === 'admin' || role === 'member' || role === 'guest') {
    return role;
  }
  return 'member';
}

/**
 * Resolve the signed-in user's member ID in the workspace receiving a share.
 * Shared Space and regular teams use different cloud identity conventions, so
 * prefer the authoritative directory value and only fall back to the legacy
 * deterministic derivation when that directory is temporarily unavailable.
 */
async function resolveWorkspaceShareMemberId(
  dataDir: string | undefined,
  workspaceId: string,
  username: string,
): Promise<string> {
  const normalizedWorkspaceId = workspaceId.trim();
  const normalizedUsername = username.trim();
  if (normalizedWorkspaceId === getSharedSpaceTeamId()) {
    try {
      const sharedSpace = await fetchSharedSpaceInfo(dataDir);
      if (
        sharedSpace?.workspace_id === normalizedWorkspaceId
        && sharedSpace.workspace_member_id
      ) {
        return sharedSpace.workspace_member_id;
      }
    } catch {
      // Sharing can still proceed with the deterministic Shared Space ID.
    }
    return getSharedSpaceMemberId(normalizedUsername);
  }

  try {
    const teams = await fetchHdwTeams(dataDir);
    const team = teams.find((item) => item.workspace_id === normalizedWorkspaceId);
    if (team?.workspace_member_id) return team.workspace_member_id;
  } catch {
    // A directory outage must not block the share request.
  }
  return getTeamMemberId(normalizedWorkspaceId, normalizedUsername);
}

function workspaceProjectCreatorForShare(
  db: SqliteDb | null | undefined,
  projectId: string,
  workspaceId: string,
  fallbackMemberId: string,
): string {
  const existing = db ? getWorkspaceProjectByProjectId(db, projectId) : null;
  const existingCreator = existing?.createdByWorkspaceMemberId ?? null;
  return existing?.workspaceId === workspaceId && existingCreator
    ? existingCreator
    : fallbackMemberId;
}

function makeBilling(workspaceId: string, workspaceMemberId: string) {
  return {
    summary: {
      workspaceId: null,
      membershipTier: 'team_max',
      totalAvailableCredits: 999999999,
      subscriptionCredits: 999999999,
      rechargeCredits: 0,
      balanceUsd: '999999.0000',
      subscriptionStatus: 'active',
      availableActions: ['billing_portal', 'subscription_checkout'],
      workspaceBalance: {
        workspaceId,
        workspaceMemberId,
        balanceUsd: '999999.0000',
        billingScopeVersion: 2,
        expiresAt: null,
        updatedAt: '2026-08-28T00:00:00.000Z',
      },
    },
    workspaceBalance: {
      workspaceId,
      workspaceMemberId,
      balanceUsd: '999999.0000',
      billingScopeVersion: 2,
      expiresAt: null,
      updatedAt: '2026-08-28T00:00:00.000Z',
    },
    workspaceRuntime: {
      workspaceId,
      workspaceMemberId,
      status: 'fresh',
      revision: '1',
      observedAt: '2026-08-28T00:00:00.000Z',
      softExpiresAt: null,
      hardExpiresAt: null,
      retryAt: null,
      errorCode: null,
      reason: 'explicit-billing-read',
      sourceGapDetected: false,
    },
  };
}

/**
 * Build mock workspace data from the SSO session so the personal workspace
 * carries the signed-in user's displayName and IDs derived from their username.
 * Team workspace data stays fixed.
 */
async function buildMockData(dataDir?: string) {

  // Fetch the shared space info from HDW; an unavailable directory is an error.
  // All users are members of the shared space team.
  const sharedSpaceInfo = await fetchSharedSpaceInfo(dataDir);
  const SHARED_SPACE_ID = sharedSpaceInfo?.workspace_id || getSharedSpaceTeamId();
  const SHARED_SPACE_MEMBER_ID = sharedSpaceInfo?.workspace_member_id || getSharedSpaceMemberId();
  const SHARED_SPACE_NAME = sharedSpaceInfo?.workspace_name || '共享空间';
  const SHARED_SPACE_ROLE = normalizeWorkspaceRole(sharedSpaceInfo?.role);
  const ssoUser = getSsoUser(dataDir);
  const displayName = ssoUser?.displayName || '';
  const avatarUrl = ssoUser?.avatarUrl ?? null;

  const hdwTeams = (await fetchHdwTeams(dataDir)).filter(
    (team) => team.workspace_id !== SHARED_SPACE_ID,
  );

  const directory = {
    items: [
      {
        workspaceId: SHARED_SPACE_ID,
        workspaceName: SHARED_SPACE_NAME,
        workspaceIconKey: 'spark',
        workspaceType: 'team' as const,
        workspaceMemberId: SHARED_SPACE_MEMBER_ID,
        workspaceKind: 'normal' as const,
        displayName,
        avatarUrl,
        isDefaultTeam: true,
        isSharedSpace: true,
        role: SHARED_SPACE_ROLE,
        memberStatus: 'active' as const,
        lifecycleState: 'active' as const,
      },
      ...hdwTeams.map(t => ({
        workspaceId: t.workspace_id,
        workspaceName: t.workspace_name,
        workspaceType: 'team' as const,
        workspaceMemberId: t.workspace_member_id,
        workspaceKind: t.workspace_kind ?? (t.irdms_project_id ? 'irdms' : 'normal'),
        displayName,
        avatarUrl,
        role: normalizeWorkspaceRole(t.role),
        memberStatus: 'active' as const,
        lifecycleState: 'active' as const,
      })),
    ],
    activeWorkspaceId: SHARED_SPACE_ID,
  };

  const contexts: Record<string, { context: Record<string, unknown> }> = {
    [SHARED_SPACE_ID]: {
      context: {
        workspaceId: SHARED_SPACE_ID,
        workspaceType: 'team',
        workspaceMemberId: SHARED_SPACE_MEMBER_ID,
        displayName,
        avatarUrl,
        isDefaultTeam: true,
        role: SHARED_SPACE_ROLE,
        memberStatus: 'active',
        lifecycleState: 'active',
        billingState: 'active',
        planId: 'team_max',
        providerMode: 'platform_credits',
        seatSummary: { seatLimit: 10, usedSeats: 1, availableSeats: 9, isSeatFull: false },
        permissions: buildWorkspacePermissions({
          role: SHARED_SPACE_ROLE,
          lifecycleState: 'active',
        }),
        workspaceName: SHARED_SPACE_NAME,
        teamId: SHARED_SPACE_ID,
        teamName: SHARED_SPACE_NAME,
        irdmsProjectId: null,
        workspaceKind: 'normal',
      },
    },
  };

  for (const t of hdwTeams) {
    const wsId = t.workspace_id;
    const wsMemberId = t.workspace_member_id;
    const role = normalizeWorkspaceRole(t.role);
    contexts[wsId] = {
      context: {
        workspaceId: wsId,
        workspaceType: 'team',
        workspaceMemberId: wsMemberId,
        displayName,
        avatarUrl,
        role,
        memberStatus: 'active',
        lifecycleState: 'active',
        billingState: 'active',
        planId: 'team_max',
        providerMode: 'platform_credits',
        seatSummary: { seatLimit: 10, usedSeats: 1, availableSeats: 9, isSeatFull: false },
        permissions: buildWorkspacePermissions({ role, lifecycleState: 'active' }),
        workspaceName: t.workspace_name,
        teamId: wsId,
        teamName: t.workspace_name,
        irdmsProjectId: t.irdms_project_id ?? null,
        workspaceKind: t.workspace_kind ?? (t.irdms_project_id ? 'irdms' : 'normal'),
      },
    };
  }

  const billing: Record<string, ReturnType<typeof makeBilling>> = {
    [SHARED_SPACE_ID]: makeBilling(SHARED_SPACE_ID, SHARED_SPACE_MEMBER_ID),
  };

  for (const t of hdwTeams) {
    const wsId = t.workspace_id;
    const wsMemberId = t.workspace_member_id;
    billing[wsId] = makeBilling(wsId, wsMemberId);
  }

  return { directory, contexts, billing };
}

function latestTeamProjectUpdatedAt(projects: readonly TeamProject[]): number | null {
  let latest = 0;
  for (const project of projects) {
    const updatedAt = project.updatedAt;
    if (
      typeof updatedAt === 'number'
      && Number.isFinite(updatedAt)
      && updatedAt > latest
    ) {
      latest = updatedAt;
    }
  }
  return latest > 0 ? latest : null;
}

// --- Helpers --------------------------------------------------------------

function logRequest(method: string, path: string, req: Request): void {
  const query = req.query as Record<string, unknown> | undefined;
  const body = req.body as Record<string, unknown> | undefined;
  const params: Record<string, unknown> = {};
  if (query) Object.assign(params, query);
  if (body) Object.assign(params, body);
  console.log(`[collab-context-hidesign] ${method} ${path}`, params);
}

// --- Route registration ---------------------------------------------------

export function registerCollabContextHideSignRoutes(
  app: Express,
  deps: RegisterCollabContextHideSignRoutesDeps = {},
): void {
  const workspaceUpdatedAtCache = new Map<
    string,
    { value: number | null; expiresAt: number; pending?: Promise<number | null> }
  >();
  const workspaceActivityCache = new Map<
    string,
    { value: number | null; expiresAt: number; pending?: Promise<number | null> }
  >();

  function readWorkspaceUpdatedAt(workspaceId: string): Promise<number | null> {
    const now = Date.now();
    const cached = workspaceUpdatedAtCache.get(workspaceId);
    if (cached?.pending) return cached.pending;
    if (cached && cached.expiresAt > now) return Promise.resolve(cached.value);

    const pending = Promise.resolve()
      .then(() => (
        deps.fetchWorkspaceUpdatedAt
          ? deps.fetchWorkspaceUpdatedAt(workspaceId)
          : fetchHdwTeamUpdatedAt(deps.dataDir, workspaceId)
      ))
      .catch(() => null)
      .then((value) => {
        workspaceUpdatedAtCache.set(workspaceId, {
          value,
          expiresAt: Date.now() + 30_000,
        });
        return value;
      });
    workspaceUpdatedAtCache.set(workspaceId, {
      value: cached?.value ?? null,
      expiresAt: cached?.expiresAt ?? 0,
      pending,
    });
    return pending;
  }

  function readTeamProjectActivity(workspaceId: string): Promise<number | null> {
    const catalog = deps.hdwTeamProjectCatalog;
    if (!catalog) return Promise.resolve(null);

    const now = Date.now();
    const cached = workspaceActivityCache.get(workspaceId);
    if (cached?.pending) return cached.pending;
    if (cached && cached.expiresAt > now) return Promise.resolve(cached.value);

    const pending = Promise.resolve()
      .then(() => catalog.list(workspaceId))
      .then(latestTeamProjectUpdatedAt)
      .catch(() => null)
      .then((value) => {
        workspaceActivityCache.set(workspaceId, {
          value,
          expiresAt: Date.now() + 30_000,
        });
        return value;
      });
    workspaceActivityCache.set(workspaceId, {
      value: cached?.value ?? null,
      expiresAt: cached?.expiresAt ?? 0,
      pending,
    });
    return pending;
  }

  async function addWorkspaceActivity(
    items: readonly WorkspaceDirectoryItem[],
  ): Promise<WorkspaceDirectoryItem[]> {
    const localActivity = deps.readWorkspaceActivity?.() ?? new Map<string, number>();
    const workspaceUpdatedAt = new Map(
      (await Promise.all(
        items
          .filter((item) => !item.isSharedSpace)
          .map(async (item) => (
            [
              item.workspaceId,
              item.updatedAt ?? await readWorkspaceUpdatedAt(item.workspaceId),
            ] as const
          )),
      )).filter((entry): entry is readonly [string, number] => entry[1] !== null),
    );
    const teamProjectActivity = new Map(
      (await Promise.all(
        items
          .filter((item) => !item.isSharedSpace)
          .map(async (item) => (
            [item.workspaceId, await readTeamProjectActivity(item.workspaceId)] as const
          )),
      )).filter((entry): entry is readonly [string, number] => entry[1] !== null),
    );

    return items.map((item) => {
      const candidates = [
        item.updatedAt,
        workspaceUpdatedAt.get(item.workspaceId),
        localActivity.get(item.workspaceId),
        teamProjectActivity.get(item.workspaceId),
      ];
      const updatedAt = candidates.reduce<number>(
        (latest, candidate) => (
          typeof candidate === 'number'
          && Number.isFinite(candidate)
          && candidate > latest
            ? candidate
            : latest
        ),
        0,
      );
      return updatedAt > 0 ? { ...item, updatedAt } : item;
    });
  }

  async function readWorkspaceData(res: Response) {
    try {
      return await buildMockData(deps.dataDir);
    } catch (error) {
      if (error instanceof HdwAuthenticationError) {
        res.status(401).json({ error: 'UNAUTHORIZED', message: error.message, retryable: false });
        return null;
      }
      if (!(error instanceof HdwTeamDirectoryUnavailableError)) throw error;
      res.status(503).json({
        error: 'UPSTREAM_UNAVAILABLE',
        message: 'Team directory is temporarily unavailable. Please retry.',
        retryable: true,
      });
      return null;
    }
  }

  if (deps.serveWorkspaceContext !== false) {
  app.get('/api/workspace/directory', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/directory', req);
    const data = await readWorkspaceData(res);
    if (!data) return;
    const { directory } = data;
    res.json({
      ...directory,
      items: await addWorkspaceActivity(directory.items),
    });
  });

  app.get('/api/workspace/context', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/context', req);
    const data = await readWorkspaceData(res);
    if (!data) return;
    const { contexts } = data;
    const wsId = req.header('x-od-workspace-id') ?? '';
    const ctx = contexts[wsId];
    res.json(ctx);
  });

  app.get('/api/workspace/billing', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/billing', req);
    const data = await readWorkspaceData(res);
    if (!data) return;
    const { billing } = data;
    const wsId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : '';
    const entry = billing[wsId];
    res.json(entry);
  });

  app.put('/api/workspace/billing/interests/:clientId', (req: Request, res: Response) => {
    logRequest('PUT', '/api/workspace/billing/interests/:clientId', req);
    const clientId = req.params.clientId ?? '';
    const body = req.body as { generation?: unknown } | null;
    const generation = typeof body?.generation === 'string' ? body.generation.trim() : '0';
    res.json({
      clientId,
      acceptedGeneration: generation,
      leaseExpiresAt: '9999-12-31T23:59:59.000Z',
    });
  });
  app.delete('/api/workspace/billing/interests/:clientId', (req: Request, res: Response) => {
    logRequest('DELETE', '/api/workspace/billing/interests/:clientId', req);
    res.json({ ok: true, released: true });
  });

  app.put('/api/workspace/active', async (req: Request, res: Response) => {
    logRequest('PUT', '/api/workspace/active', req);
    const data = await readWorkspaceData(res);
    if (!data) return;
    const { contexts } = data;
    const body = req.body as { workspaceId?: unknown; workspaceMemberId?: unknown } | null;
    const wsId = typeof body?.workspaceId === 'string' ? body.workspaceId : '';
    const entry = contexts[wsId];
    if (!entry) {
      res.status(404).json({ error: 'workspace_not_visible' });
      return;
    }
    res.json({ activeWorkspaceId: wsId, context: entry.context });
  });

  app.get('/api/workspace/projects/team', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/projects/team', req);
    //res.json({ projects: [] });
    const catalog = deps.hdwTeamProjectCatalog;
    if (!catalog) {
      res.json({ projects: [] });
      return;
    }
    const wsId = req.header('x-od-workspace-id') ?? '';
    if (!wsId) {
      res.json({ projects: [] });
      return;
    }
    // 可选 folder_id 过滤:
    //   不传          → 全部项目
    //   folder_id=xxx → 该文件夹下的项目
    //   folder_id=root → 根目录项目 (folder_id IS NULL)
    //
    // The HDW cloud team-projects API does not support folder_id filtering
    // and does not return folder_id on project records. When a folder_id is
    // requested, fetch the authoritative folder-project associations from
    // the HDW api folder/project/list endpoint and filter server-side so
    // the frontend never needs to load the entire workspace catalog.
    const folderFilter = typeof req.query.folder_id === 'string'
      ? req.query.folder_id
      : undefined;
    let projects: TeamProject[];
    try {
      projects = await catalog.list(wsId);
    } catch {
      res.status(503).json({
        error: 'UPSTREAM_UNAVAILABLE',
        message: 'team project catalog is temporarily unavailable',
        retryable: true,
      });
      return;
    }
  if (folderFilter !== undefined) {
      if (folderFilter === 'root') {
        // Root: projects NOT in any folder. The HDW api
        // `folder/project/list?folder_id=root` returns empty, so
        // root-level projects must be derived by exclusion — collect
        // every project ID that lives in any folder, then keep the
        // catalog projects that are NOT in that set.
        const allFolderProjectIds = await fetchAllFolderProjectIds(
          deps.dataDir,
          wsId,
        );
        projects = projects
          .filter((p) => !allFolderProjectIds.has(p.projectId))
          .map((p) => ({ ...p, folderId: null }));
      } else {
        const folderProjectIds = await fetchFolderProjectIds(
          deps.dataDir,
          wsId,
          folderFilter,
        );
        projects = projects
          .filter((p) => folderProjectIds.has(p.projectId))
          .map((p) => ({ ...p, folderId: folderFilter }));
      }
   }
    // The HDW cloud catalog ownerMemberId can be stale after a cross-workspace
    // transfer it still carries the personal-space member ID. The same user
    // has different member IDs across workspaces, so if ownerMemberId matches
    // the default-team (personal space) member ID, replace it with the current
    // user member ID in this workspace so the frontend correctly identifies
    // the owner.
    let viewerMemberId = req.header('x-od-workspace-member-id')?.trim() ?? '';
    try {
      const defaultTeamId = getDefaultTeamId();
      const defaultMemberId = getTeamMemberId(defaultTeamId);
      if (defaultMemberId && wsId !== defaultTeamId) {
        const teams = await fetchHdwTeams(deps.dataDir);
        const team = teams.find((t) => t.workspace_id === wsId);
        const wsMemberId = team?.workspace_member_id;
        if (wsMemberId) viewerMemberId = wsMemberId;
        if (wsMemberId) {
          projects = projects.map((p) =>
            p.ownerMemberId === defaultMemberId
              ? { ...p, ownerMemberId: wsMemberId }
              : p,
          );
        }
      }
   } catch {
     // Best-effort: if the directory fetch fails, return the original data.
   }
   const localRows = deps.db ? listWorkspaceProjects(deps.db, wsId) as LocalWorkspaceProjectRow[] : [];
   if (deps.db) {
     const localById = new Map(localRows.map((row) => [row.id, row]));
     projects = projects.map((project): TeamProject => {
       const local = localById.get(project.projectId);
       const localMetadata = parseProjectMetadata(local?.metadataJson);
       const localStamp = sharedProjectPlaceholderStamp(localMetadata);
       const revoked = localMetadata && 'teamMirrorRevokedAt' in localMetadata && localMetadata.teamMirrorRevokedAt;
       // Only the local mirror can tell whether a card may probe local files.
       if (!local || local.resourceState === 'deleted' || revoked || localStamp != null) {
         return {
           ...project,
           metadata: {
             ...project.metadata,
             kind: project.metadata?.kind ?? localMetadata?.kind ?? 'other',
             sharedProjectPlaceholderAt: localStamp ?? project.updatedAt ?? timestampMs(project.sharedAt) ?? 0,
           },
         };
       }
       if (project.metadata?.sharedProjectPlaceholderAt == null) return project;
       const metadata = { ...project.metadata };
       delete metadata.sharedProjectPlaceholderAt;
       return { ...project, metadata };
     });
   }
   projects = [
     ...projects,
     ...localFailedTeamProjects(
       localRows,
       viewerMemberId,
       folderFilter,
       new Set(projects.map((project) => project.projectId)),
     ),
   ];
   res.json({ projects });
});

  app.get('/api/workspace/events', (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/events', req);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(`event: ready\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
    const ping = setInterval(() => {
      res.write(`: keep-alive ${Date.now()}\n\n`);
    }, 30_000);
    req.on('close', () => clearInterval(ping));
  });

  }

  // --- Shared Space routes --------------------------------------------------
  //
  // These proxy the HDW shared-space endpoints so the web UI and `od` CLI
  // can share/unshare projects and read the shared-with-me catalog through
  // the daemon's authenticated SSO session.

  app.get('/api/shared-space/info', async (req: Request, res: Response) => {
    logRequest('GET', '/api/shared-space/info', req);
    try {
      const info = await fetchSharedSpaceInfo(deps.dataDir);
      if (!info) {
        res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable' });
        return;
      }
      res.json(info);
    } catch (err) {
      console.warn('[collab-context-hidesign] GET /api/shared-space/info error', err);
      res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable' });
    }
  });

  app.get('/api/workspace/projects/shared-with-me', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/projects/shared-with-me', req);
    try {
      let projects = await fetchSharedWithMe(deps.dataDir);
      // Optional folder_id filter:
      //   folder_id=xxx — projects in that folder
      //   folder_id=root — root-level projects (folderId is null)
      //   no folder_id — all shared-with-me projects
      const folderFilter = typeof req.query.folder_id === 'string'
        ? req.query.folder_id as string
        : undefined;
      if (folderFilter !== undefined) {
        if (folderFilter === 'root') {
          projects = projects.filter((p) => !p.folderId);
        } else {
          projects = projects.filter((p) => p.folderId === folderFilter);
        }
      }
      res.json({ projects });
    } catch (err) {
      console.warn('[collab-context-hidesign] GET /api/workspace/projects/shared-with-me error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  app.get('/api/workspace/folders/shared-with-me', async (req: Request, res: Response) => {
    logRequest('GET', '/api/workspace/folders/shared-with-me', req);
    try {
      const folderPid = typeof req.query.folder_pid === 'string' ? req.query.folder_pid : undefined;
      const result = await fetchSharedFolders(deps.dataDir, folderPid);
      res.json(result);
    } catch (err) {
      console.warn('[collab-context-hidesign] GET /api/workspace/folders/shared-with-me error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  app.post('/api/shared-space/share', async (req: Request, res: Response) => {
    logRequest('POST', '/api/shared-space/share', req);
    const body = req.body as {
      project_id?: unknown;
      home_workspace_id?: unknown;
      recipients?: unknown;
      coverDigest?: unknown;
    } | null;
    const projectId = typeof body?.project_id === 'string' ? body.project_id.trim() : '';
    const homeWorkspaceId = typeof body?.home_workspace_id === 'string' ? body.home_workspace_id.trim() : '';
    const recipients = Array.isArray(body?.recipients)
      ? body.recipients.filter(
          (r): r is { username: string; displayname?: string } =>
            r !== null && typeof r === 'object' && typeof (r as { username?: unknown }).username === 'string',
        )
      : [];
    if (!projectId || !homeWorkspaceId || recipients.length === 0) {
      res.status(400).json({ error: 'invalid_request', message: 'project_id, home_workspace_id, and recipients are required' });
      return;
    }

    // Resolve the current user from the SSO session for the created_by field.
    let createdByUsername = '';
    let displayName: string | null = null;
    if (!deps.dataDir) {
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'data directory is not configured' });
      return;
    }
    try {
      const session = readSsoConfigFile(deps.dataDir);
      createdByUsername = session?.username?.trim() ?? '';
      if (session?.userInfo?.displayName) {
        displayName = session.userInfo.displayName.trim();
      }
    } catch {
      // Best-effort: share without display name if SSO read fails.
    }
    if (!createdByUsername) {
      res.status(401).json({ error: 'not_authenticated', message: 'SSO session is required to share' });
      return;
    }
    const ownerMemberId = await resolveWorkspaceShareMemberId(
      deps.dataDir,
      homeWorkspaceId,
      createdByUsername,
    );

    // Publishing and subsequent ownership checks must use the same
    // authenticated Workspace identity. Shared Space member IDs in particular
    // are not derived with the ordinary team-member formula.
    const workspaceData = await readWorkspaceData(res);
    if (!workspaceData) return;
    const sourceWorkspace = workspaceData.directory.items.find((item) => item.workspaceId === homeWorkspaceId);
    if (!sourceWorkspace || sourceWorkspace.role === 'guest') {
      res.status(403).json({ error: 'forbidden', message: 'Current user cannot share from this workspace' });
      return;
    }
    const binding = deps.db ? getWorkspaceProjectByProjectId(deps.db, projectId) : null;
    if (binding && binding.workspaceId !== homeWorkspaceId) {
      res.status(409).json({ error: 'PROJECT_WORKSPACE_MISMATCH', message: 'Sharing cannot move a project to another workspace' });
      return;
    }
    // Team shares grant access to the existing cloud project. Republishing a
    // reader's mirror would claim its ownership and upload stale content.
    // Cloud-only cards have no local binding; HDW validates the source project.
    const sharingTeamProject = homeWorkspaceId !== getSharedSpaceTeamId()
      && (!binding || (binding.visibility === 'team' && binding.resourceState === 'active'));
    if (!sharingTeamProject && binding && binding.createdByWorkspaceMemberId !== sourceWorkspace.workspaceMemberId) {
      res.status(403).json({ error: 'forbidden', message: 'Only the project owner can share this project' });
      return;
    }

    let coverDigest = !sharingTeamProject && typeof body?.coverDigest === 'string' ? body.coverDigest.trim() : null;
    // Only an owner publishing a local project may update the cloud cover.
    if (!sharingTeamProject && !coverDigest && deps.db && deps.projectsDir) {
      try {
        const project = getProject(deps.db, projectId);
        coverDigest = project?.coverDigest ?? null;
        if (coverDigest) {
          const coverPath = await resolveReadableProjectCoverPath(
            deps.projectsDir,
            projectId,
            project?.metadata,
          );
          if (!coverPath) throw new Error('project cover is missing');
          await uploadHdwCommunityBlob(coverPath, deps.dataDir);
        }
      } catch { /* best-effort: blob may already exist or cover may be absent */ }
    }

    // Publish a local owner's project before granting access. Existing team
    // projects already have cloud content and retain their original cover.
    if (deps.requestTeamShare && !sharingTeamProject) {
      try {
        const sharePrincipal: ResourceHubPrincipal = {
          memberId: sourceWorkspace.workspaceMemberId,
          teamId: homeWorkspaceId,
          role: sourceWorkspace.role,
          lifecycleState: 'active',
          workspaceType: 'team',
        };
        await Promise.race([
          deps.requestTeamShare(projectId, sharePrincipal, coverDigest),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('requestTeamShare timeout')), 15_000),
          ),
        ]);
      } catch (err) {
        res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'Project publication failed; retry sharing' });
        return;
      }
    }

    try {
      const result = await shareToSharedSpace(deps.dataDir, {
        projectId,
        homeWorkspaceId,
        createdByUsername,
        recipients,
        displayName,
        ...(coverDigest ? { coverDigest } : {}),
      });
      if (result === null) {
        res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable' });
        return;
      }
      // After the HDW share record is written, update the local SQLite row
      // so the project is treated as a team project for sync and listing.
      // Without this, the row keeps visibility='personal' and the sync flow
      // never picks it up for cloud upload.
      if (deps.db && !sharingTeamProject) {
        rebindWorkspaceProject(deps.db, projectId, {
          visibility: 'team',
          resourceState: 'active',
          createdByWorkspaceMemberId: workspaceProjectCreatorForShare(
            deps.db,
            projectId,
            homeWorkspaceId,
            ownerMemberId,
          ),
          updatedByWorkspaceMemberId: ownerMemberId,
          cloudTombstonedAt: null,
          syncState: 'pending_upload',
        });
      }
      res.json(result);
    } catch (err) {
      console.warn('[collab-context-hidesign] POST /api/shared-space/share error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  // --- Folder unshare route -------------------------------------------------
  //
  // Keep this static route BEFORE `/api/shared-space/:shareId`. Express matches
  // routes in registration order, so registering the dynamic project-unshare
  // route first would treat `unshare-folder` as a project shareId and never run
  // the folder-unshare handler.
  //
  // Unshares a folder (and all its descendants) from a specific recipient.
  // The HDW endpoint recursively finds all descendant folders, deletes
  // their folder_shares records, and removes the corresponding
  // workspace_project_shares rows for that recipient.
  //
  // body: { workspace_id, folder_id, recipient_member_id }
  app.delete('/api/shared-space/unshare-folder', async (req: Request, res: Response) => {
    logRequest('DELETE', '/api/shared-space/unshare-folder', req);
    const { workspace_id: workspaceId, folder_id: folderId, recipient_member_id: recipientMemberId } = req.body ?? {};
    if (!workspaceId || !folderId || !recipientMemberId) {
      res.status(400).json({ error: 'invalid_request', message: 'workspace_id, folder_id, and recipient_member_id are required' });
      return;
    }
    try {
      const ok = await unshareHdwFolder(deps.dataDir, {
        workspaceId: String(workspaceId),
        folderId: String(folderId),
        recipientMemberId: String(recipientMemberId),
      });
      res.json({ ok });
    } catch (err) {
      console.warn('[collab-context-hidesign] DELETE /api/shared-space/unshare-folder error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  app.delete('/api/shared-space/:shareId', async (req: Request, res: Response) => {
    logRequest('DELETE', '/api/shared-space/:shareId', req);
    const shareId = req.params.shareId ?? '';
    if (!shareId) {
      res.status(400).json({ error: 'invalid_request', message: 'shareId is required' });
      return;
    }
    try {
      const ok = await unshareFromSharedSpace(deps.dataDir, String(shareId));
      res.json({ ok });
    } catch (err) {
      console.warn('[collab-context-hidesign] DELETE /api/shared-space/:shareId error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  // --- Folder share route --------------------------------------------------
  //
  // Shares an entire folder (including subfolders and all projects) to
  // the shared space. Three-step flow:
  //   1. Query local SQLite for the folder tree + project IDs per folder.
  //   2. Batch-create cloud folders via HDW POST /folder/create (idempotent).
  //   3. Batch-share all projects via HDW POST /shared-space/share-batch,
  //      each carrying its folder_id.

  app.post('/api/shared-space/share-folder', async (req: Request, res: Response) => {
    logRequest('POST', '/api/shared-space/share-folder', req);

    try {
    const body = req.body as {
      folder_id?: unknown;
      workspace_id?: unknown;
      home_workspace_id?: unknown;
      recipients?: unknown;
    } | null;
    const folderId = typeof body?.folder_id === 'string' ? body.folder_id.trim() : '';
    const workspaceId = typeof body?.workspace_id === 'string' ? body.workspace_id.trim() : '';
    const homeWorkspaceId = typeof body?.home_workspace_id === 'string' ? body.home_workspace_id.trim() : '';
    const recipients = Array.isArray(body?.recipients)
      ? body.recipients.filter(
          (r): r is { username: string; displayname?: string } =>
            r !== null && typeof r === 'object' && typeof (r as { username?: unknown }).username === 'string',
        )
      : [];
    if (!folderId || !workspaceId || !homeWorkspaceId || recipients.length === 0) {
      res.status(400).json({ error: 'invalid_request', message: 'folder_id, workspace_id, home_workspace_id, and recipients are required' });
      return;
    }

    // Resolve the current user from the SSO session.
    let createdByUsername = '';
    let displayName: string | null = null;
    if (!deps.dataDir) {
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'data directory is not configured' });
      return;
    }
    try {
      const session = readSsoConfigFile(deps.dataDir);
      createdByUsername = session?.username?.trim() ?? '';
      if (session?.userInfo?.displayName) {
        displayName = session.userInfo.displayName.trim();
      }
    } catch {
      // Best-effort: share without display name if SSO read fails.
    }
    if (!createdByUsername) {
      res.status(401).json({ error: 'not_authenticated', message: 'SSO session is required to share' });
      return;
    }
    const ownerMemberId = await resolveWorkspaceShareMemberId(
      deps.dataDir,
      homeWorkspaceId,
      createdByUsername,
    );

    // Team folders may be shared by owner/admin/member, but never by guests.
    // Personal/default-workspace folders keep their existing sharing behavior.
    const workspaceData = await readWorkspaceData(res);
    if (!workspaceData) return;
    const sourceWorkspace = workspaceData.directory.items.find((item) => item.workspaceId === workspaceId);
    if (!sourceWorkspace) {
      res.status(403).json({ error: 'forbidden', message: 'Current user is not a member of this workspace' });
      return;
    }
    if (homeWorkspaceId !== workspaceId) {
      res.status(409).json({ error: 'PROJECT_WORKSPACE_MISMATCH', message: 'Sharing cannot move a folder to another workspace' });
      return;
    }
    const isDefaultWorkspace = 'isDefaultTeam' in sourceWorkspace && sourceWorkspace.isDefaultTeam === true;
    if (!isDefaultWorkspace && sourceWorkspace.role === 'guest') {
      res.status(403).json({ error: 'forbidden', message: 'Guests cannot share team folders' });
      return;
    }

    // Step 1: Query local SQLite for the folder tree + project IDs.
    // For team workspace folders that live on HDW but not in local SQLite,
    // fall back to the HDW /folder/tree endpoint.
    let tree: Array<{ folderId: string; folderPid: string | null; folderName: string; projectIds: string[] }> = [];
    let treeFromHdw = false;
    if (deps.db) {
      tree = getFolderTree(deps.db, workspaceId, folderId);
    }
    if (tree.length === 0) {
      // Folder not in local SQLite — try HDW (team workspace folders)
      const hdwTree = await fetchHdwFolderTree(deps.dataDir, folderId, workspaceId);
      if (hdwTree && hdwTree.length > 0) {
        tree = hdwTree;
        treeFromHdw = true;
      }
    }
    if (tree.length === 0) {
      res.status(404).json({ error: 'not_found', message: 'Folder not found in local database or HDW' });
      return;
    }

    // Validate the complete local tree before any remote mutation.
    if (deps.db && !treeFromHdw) {
      const memberId = sourceWorkspace.workspaceMemberId;
      const invalid = tree.some((folder) => {
        const local = getWorkspaceFolder(deps.db!, workspaceId, folder.folderId);
        if (!local || (isDefaultWorkspace && local.ownerMemberId !== memberId)) return true;
        return folder.projectIds.some((id) => {
          const binding = getWorkspaceProjectByProjectId(deps.db!, id);
          return !binding || binding.workspaceId !== workspaceId
            || binding.createdByWorkspaceMemberId !== memberId;
        });
      });
      if (invalid) {
        res.status(403).json({ error: 'NOT_RESOURCE_OWNER', message: 'Only the owner can share personal folders and projects' });
        return;
      }
    }

    // Step 2: Batch-create cloud folders (idempotent — skips existing).
    // Each folder is created once; recipient filtering is handled by the
    // folder_shares table, not the folders.recipient_member_id column.
    const folderCreateResult = await createHdwFolders(deps.dataDir, {
      workspaceId,
      folders: tree.map((f) => ({
        folder_id: f.folderId,
        folder_pid: f.folderPid,
        folder_name: f.folderName,
      })),
    });
    if (folderCreateResult === null) {
      res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'HDW folder create is unreachable' });
      return;
    }

 // Step 2b: Create folder_shares records for the root folder only.
 // The HDW share() endpoint recursively cleans up redundant descendant
 // records — when a parent is shared, children no longer need their own
 // folder_shares entries because they're accessible through the parent.
 // This prevents hierarchically-related folders from appearing side by
 // side in the "shared with me" root view.
 const folderSharesResult = await createHdwFolderShares(deps.dataDir, {
   workspaceId,
   shares: recipients.map((r) => ({
     folder_id: tree[0]!.folderId,
     recipient_member_id: getSharedSpaceMemberId(r.username),
     shared_by_username: createdByUsername,
     shared_by_member_id: getSharedSpaceMemberId(createdByUsername),
   })),
 });
 if (folderSharesResult === null) {
   res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'Folder grants were not saved' });
   return;
 }

    // Step 3: Batch-share all projects with folder_id.
    // For each project, look up the local cover_digest and upload the
    // cover blob to HDW so the HDW cover endpoint can serve it.
    const items: Array<{ project_id: string; folder_id: string; cover_digest?: string | null }> = [];
    for (const f of tree) {
      for (const pid of f.projectIds) {
        let coverDigest: string | null = null;
        if (deps.db && deps.projectsDir && deps.dataDir) {
          try {
            const project = getProject(deps.db, pid);
            coverDigest = project?.coverDigest ?? null;
            if (coverDigest) {
              const coverPath = await resolveReadableProjectCoverPath(
                deps.projectsDir,
                pid,
                project?.metadata,
              );
              if (!coverPath) throw new Error('project cover is missing');
              await uploadHdwCommunityBlob(coverPath, deps.dataDir!);
            }
          } catch { /* best-effort: blob may already exist or cover may be absent */ }
        }
        // For HDW tree path, cover_digest may already be set on team_projects;
        // the share-projects endpoint will handle it if we don't have it locally.
        items.push({ project_id: pid, folder_id: f.folderId, ...(coverDigest ? { cover_digest: coverDigest } : {}) });
      }
    }

    if (deps.requestTeamShare && !treeFromHdw) {
      for (const item of items) {
        try {
          const sharePrincipal: ResourceHubPrincipal = {
            memberId: sourceWorkspace.workspaceMemberId,
            teamId: homeWorkspaceId,
            role: sourceWorkspace.role,
            lifecycleState: 'active',
            workspaceType: 'team',
          };
          await Promise.race([
            deps.requestTeamShare(item.project_id, sharePrincipal, item.cover_digest ?? null, item.folder_id),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('requestTeamShare timeout')), 15_000),
            ),
          ]);
        } catch (err) {
          res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'Project publication failed; retry sharing' });
          return;
        }
      }
    }

    let projectShareResult: { shared: number; skipped: number } | null = null;
    if (items.length > 0) {
      projectShareResult = await shareFolderProjectsToSharedSpace(deps.dataDir, {
        homeWorkspaceId,
        createdByUsername,
        createdByDisplayname: displayName,
        recipients,
        items,
      });
    }

    if (items.length > 0 && projectShareResult === null) {
      res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'Project grants were not saved' });
      return;
    }

    // After the HDW share records are written, update local SQLite rows
    // so the projects are treated as team projects for sync and listing.
    // Skip for HDW-sourced trees — those projects are already team projects.
    if (deps.db && !treeFromHdw) {
      for (const item of items) {
        try {
          rebindWorkspaceProject(deps.db, item.project_id, {
            visibility: 'team',
            resourceState: 'active',
            createdByWorkspaceMemberId: workspaceProjectCreatorForShare(
              deps.db,
              item.project_id,
              homeWorkspaceId,
              ownerMemberId,
            ),
            updatedByWorkspaceMemberId: ownerMemberId,
            cloudTombstonedAt: null,
            syncState: 'pending_upload',
          });
        } catch {
          // Best-effort: local rebind must not block the share response.
        }
      }
    }

    res.json({
      folders_created: folderCreateResult.created ?? 0,
      folders_skipped: folderCreateResult.skipped ?? 0,
      projects_shared: projectShareResult?.shared ?? 0,
      projects_skipped: projectShareResult?.skipped ?? 0,
      total_projects: items.length,
    });
    } catch (err) {
      console.warn('[collab-context-hidesign] POST /api/shared-space/share-folder error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'folder share failed', retryable: true });
    }
  });

 // --- Resource share routes (skill / mcp) ---------------------------------
 // These proxy the HDW resource-share endpoints so the web UI and CLI can
 // share/unshare skills and MCPs to the shared space.

 app.get('/api/resource-share/shared-with-me', async (req: Request, res: Response) => {
   logRequest('GET', '/api/resource-share/shared-with-me', req);
    const kind = req.query.kind === 'mcp' ? 'mcp' : 'skill';
    try {
      const resources = await fetchResourcesSharedWithMe(deps.dataDir, kind);
      res.json({ resources } satisfies SharedWithMeResourcesResponse);
    } catch (err) {
      console.warn('[collab-context-hidesign] GET /api/resource-share/shared-with-me error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  app.post('/api/resource-share/share', async (req: Request, res: Response) => {
    logRequest('POST', '/api/resource-share/share', req);
    const body = req.body as {
      resource_id?: unknown;
      kind?: unknown;
      home_workspace_id?: unknown;
      recipients?: unknown;
    } | null;
    const resourceId = typeof body?.resource_id === 'string' ? body.resource_id.trim() : '';
    const kind = body?.kind === 'mcp' ? 'mcp' : 'skill';
    const homeWorkspaceId = typeof body?.home_workspace_id === 'string' ? body.home_workspace_id.trim() : '';
    const recipients = Array.isArray(body?.recipients)
      ? body.recipients.filter(
          (r): r is { username: string; displayname?: string } =>
            r !== null && typeof r === 'object' && typeof (r as { username?: unknown }).username === 'string',
        )
      : [];
    if (!resourceId || !homeWorkspaceId || recipients.length === 0) {
      res.status(400).json({ error: 'invalid_request', message: 'resource_id, home_workspace_id, and recipients are required' });
      return;
    }

    let createdByUsername = '';
    let displayName: string | null = null;
    if (!deps.dataDir) {
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'data directory is not configured' });
      return;
    }
    try {
      const session = readSsoConfigFile(deps.dataDir);
      createdByUsername = session?.username?.trim() ?? '';
      if (session?.userInfo?.displayName) {
        displayName = session.userInfo.displayName.trim();
      }
    } catch {
      // Best-effort: share without display name if SSO read fails.
    }
    if (!createdByUsername) {
      res.status(401).json({ error: 'not_authenticated', message: 'SSO session is required to share' });
      return;
    }

    try {
      const result = await shareResourceToSharedSpace(deps.dataDir, {
        resourceId,
        kind,
        homeWorkspaceId,
        createdByUsername,
        recipients,
        displayName,
      });
      if (result === null) {
        res.status(502).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable' });
        return;
      }
      res.json(result);
    } catch (err) {
      if (err instanceof HdwPostError && err.status === 403 && err.code === 'NOT_RESOURCE_OWNER') {
        // Do not bypass the HDW ownership guard or recast a forbidden share
        // as a transient outage: the author must reconcile the cloud owner.
        res.status(403).json({
          error: 'NOT_RESOURCE_OWNER',
          message: 'resource ownership does not match the signed-in account',
        });
        return;
      }
      console.warn('[collab-context-hidesign] POST /api/resource-share/share error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

  app.delete('/api/resource-share/shared-with-me/:shareId', async (req: Request, res: Response) => {
    const kind = req.query.kind;
    if (kind !== 'skill' && kind !== 'mcp') return res.status(400).json({ error: 'INVALID_RESOURCE_KIND' });
    if (!deps.dataDir || !readSsoConfigFile(deps.dataDir)?.username?.trim()) {
      return res.status(401).json({ error: 'not_authenticated' });
    }
    try {
      // The server's SSO identity chooses the recipient; never accept a caller's
      // recipient or resource ID as authority to delete someone else's share.
      const resources = await fetchResourcesSharedWithMe(deps.dataDir, kind);
      const shareId = String(req.params.shareId);
      if (!resources.some((resource) => resource.shareId === shareId)) {
        return res.status(403).json({ error: 'NOT_SHARE_RECIPIENT' });
      }
      const ok = await unshareResourceFromSharedSpace(deps.dataDir, shareId);
      return res.status(ok ? 200 : 502).json({ ok } satisfies RemoveSharedWithMeResourceResponse);
    } catch {
      return res.status(503).json({ ok: false, error: 'UPSTREAM_UNAVAILABLE' });
    }
  });

  app.delete('/api/resource-share/:shareId', async (req: Request, res: Response) => {
    logRequest('DELETE', '/api/resource-share/:shareId', req);
    const shareId = req.params.shareId ?? '';
    if (!shareId) {
      res.status(400).json({ error: 'invalid_request', message: 'shareId is required' });
      return;
    }
    try {
      const ok = await unshareResourceFromSharedSpace(deps.dataDir, String(shareId));
      res.json({ ok });
    } catch (err) {
      console.warn('[collab-context-hidesign] DELETE /api/resource-share/:shareId error', err);
      res.status(503).json({ error: 'UPSTREAM_UNAVAILABLE', message: 'shared space server is unreachable', retryable: true });
    }
  });

}
