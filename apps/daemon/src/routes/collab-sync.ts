import type { Express, Request, Response } from 'express';
import { CompiledArtifactUnavailableError, resolveCompiledDelivery } from '../artifacts/compiled-artifact.js';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PUBLIC_FILE_MANUAL_REVOKE_REQUIRED,
  workspaceContextHasWorkspaceIdentity,
  type PublicFileManualRevokeRequiredResponse,
  type PublicProjectFilePublication,
  type ProjectContentTransferState,
  type ProjectMetadata,
  type ProjectSyncIntentEvent,
  type TeamProject,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import type {
  ProjectContentTransferToken,
} from '../collab/project-content-transfer-state.js';
import type {
  VerifiedWorkspaceRequestContextResult,
} from '../collab/request-workspace-context.js';
import type { CollabRuntime } from '../collab/runtime.js';
import {
  contextToResourceHubPrincipal,
  type ResourceHubPrincipal,
} from '../collab/resource-principal.js';
import {
  isAuthorizedProactivePullInvocation,
  isBoundProactivePullInvocation,
  isFreshProactivePullAuthorizationWitness,
  type AuthorizedProactivePullInvocation,
  type ProactivePullAuthorizationWitness,
} from '../collab/proactive-content-pull.js';
import {
  isAuthorizedTeamProjectPullReceiptExpired,
  isAuthorizedTeamProjectPullUnavailable,
  stageAuthorizedTeamProjectPull,
  validateAuthorizedTeamProjectPullReceipt,
  type AuthorizedTeamProjectPullReceipt,
  type StageAuthorizedTeamProjectPullInput,
  type StagedAuthorizedTeamProjectPull,
} from '../collab/authorized-team-project-pull.js';
import {
  promoteAuthorizedTeamProjectStage,
  type PromoteAuthorizedTeamProjectStageInput,
} from '../collab/team-mirror-promotion.js';
import { hasProjectContent } from '../collab/project-content-probe.js';
import { isUnmaterializedSharedPlaceholder } from '../collab/shared-project-placeholder.js';
import {
  isRetractedHubResourceError,
  parseVelaResourceSnapshot,
  runVelaResourceCommand,
} from '../collab/vela-cli-resource-adapter.js';
import {
  createInMemoryPublicFilePublicationStore,
  type PublicFilePublicationScope,
  type PublicFilePublicationStore,
} from '../collab/public-file-publication-store.js';
import { readVelaControlApiContext } from '../integrations/vela.js';
import { isShareableTaskHtmlFile } from '../projects.js';
import { readProjectManifest } from '../project-locations.js';
import { hasGitWorktreeMetadata } from '../projects.js';
import {
  copyVueArtifactMetadata,
  isVueArtifactCheckComplete,
} from '../projects/vue-artifact.js';
import { validateTaskRuntimeArchiveDeclaration } from '../artifacts/task-dependency-archive.js';
import { redactSecrets } from '../redact.js';
import { getDefaultTeamId, getTeamMemberId } from '../ids.js';

/** The fields register-on-pull reads out of a pulled project's manifest. */
export interface PulledProjectManifest {
  name?: string;
  skillId?: string | null;
  designSystemId?: string | null;
  createdAt?: number;
  updatedAt?: number;
  runtime?: unknown;
}

export interface RegisterPulledProjectInput {
  id: string;
  /** Only populated from a freshly authorized cloud catalog, never request input. */
  resourceHubResourceId?: string;
  name: string;
  skillId: string | null;
  designSystemId: string | null;
  metadata?: ProjectMetadata;
  createdAt: number;
  updatedAt: number;
  coverDigest?: string | null;
}

export interface TeamMirrorPullScope {
  workspaceId: string;
  resourceTeamId: string;
  viewerMemberId: string;
  ownerMemberId: string;
}

export interface PulledProjectStore {
  get?: (projectId: string) => { name?: string | null; metadata?: unknown } | null;
  has(projectId: string): boolean;
  register(input: RegisterPulledProjectInput): void;
  update?: (input: RegisterPulledProjectInput) => void;
  /**
   * Atomically materialize the project row and its active team binding, then
   * return only after a strict readback proves the mirror is mutation-gated.
   */
  materializeTeamMirror?: (
    input: RegisterPulledProjectInput,
    scope: TeamMirrorPullScope,
  ) => { localRecordChanged: boolean };
  /** Atomically create a stamped, creator-less Team-bound first-open row. */
  materializeTeamPlaceholder?: (
    input: RegisterPulledProjectInput,
    scope: TeamMirrorPullScope,
  ) => { localRecordChanged: boolean };
  materializeAuthorizedTeamMirror?: (
    input: RegisterPulledProjectInput,
    scope: TeamMirrorPullScope,
    receipt: AuthorizedTeamProjectPullReceipt,
  ) => { localRecordChanged: boolean };
}

type CollabSyncPullTimingStatus =
  | 'pulled'
  | 'revoked'
  | 'register_failed'
  | 'threw'
  | 'staged'
  | 'capability-unavailable'
  | 'failed';

export interface RegisterCollabSyncRoutesDeps {
  /** Test seam for the bounded read-only status authority wait. */
  statusRemoteTimeoutMs?: number;
  collab: Pick<
    CollabRuntime,
    | 'scheduler'
    | 'publishedVersion'
    | 'publishedHead'
    | 'projectSyncState'
    | 'projectOwnerMemberId'
    | 'requestTeamShare'
    | 'requestTeamUnshare'
    | 'pullLatest'
  >;
  resolveSharedProjectOwner?: (
    projectId: string,
    scope?: { workspaceId: string; workspaceMemberId: string },
  ) => Promise<string | null>;
  /**
   * Read-only owner lookup for GET /collab/status. This may use a short-lived
   * explicit-scope display cache because request authority is verified first.
   * Pull, publish, presence, and mutation paths deliberately keep using the
   * fresh `resolveSharedProjectOwner` dependency above.
   */
  resolveSharedProjectOwnerForStatus?: (
    projectId: string,
    scope?: { workspaceId: string; workspaceMemberId: string },
  ) => Promise<string | null>;
  /**
    * Read the durable `workspace_projects` binding for a project whose first
    * Team publish failed. The daemon rolls that binding back to personal, so
    * neither the in-memory sync map nor the hub catalog knows it; status still
    * needs to answer `sync_failed` for the recorded creator so the web can show
    * the manual retry notice. Returns null when no such binding exists.
    */
  readFailedTeamProjectBinding?: (
    projectId: string,
  ) => {
    workspaceId: string;
    visibility: string;
    syncState: string;
    createdByWorkspaceMemberId: string | null;
  } | null;
  /** Preserve an existing folder assignment when retrying a failed Team publish. */
  readProjectFolderId?: (
    projectId: string,
    workspaceId: string,
  ) => string | null;
  resolveSharedProject?: (
    projectId: string,
    scope?: TeamMirrorPullScope | null,
  ) => Promise<TeamProject | null>;
  /**
   * Authorize the request's explicit Workspace selector against the signed-in
   * account's authoritative membership directory, then return the directory-
   * derived context. Client-supplied role/permission headers are never
   * authority. Null is a fail-closed denial.
   */
  verifyWorkspaceRequest?: (
    req: Request,
    projectId?: string,
  ) => Promise<
    | VerifiedWorkspaceRequestContextResult
    | WorkspaceCollabContext
    | null
  >;
  /**
   * Bounded successful authority lease for the read-only status surface.
   * Mutations and content materialization must continue to use
   * `verifyWorkspaceRequest`.
   */
  verifyWorkspaceReadRequest?: (
    req: Request,
    projectId?: string,
  ) => Promise<
    | VerifiedWorkspaceRequestContextResult
    | WorkspaceCollabContext
    | null
  >;
  /**
   * Revalidate one already-captured Team pull scope against the authoritative
   * membership directory. This must address `scope.workspaceId` +
   * `scope.viewerMemberId` directly; it must not compare against the daemon's
   * mutable active Workspace.
   */
  verifyWorkspaceScope?: (scope: TeamMirrorPullScope) => Promise<boolean>;
  /** Set/clear the non-destructive "team mirror revoked" flag on a local
   *  project so read routes stop serving a project that has left the team. */
  markTeamProjectRevoked?: (projectId: string, revoked: boolean) => void;
  /** Read the same durable quarantine marker for status/direct-read denial. */
  isTeamProjectRevoked?: (projectId: string) => boolean;
  /**
   * Set/clear the `sharedProjectPlaceholderAt` stamp on a local project's
   * metadata (see collab/shared-project-placeholder.ts). Set when
   * `ensureSharedProjectPlaceholder` registers a placeholder record; cleared
   * exactly once a pull has materialized real hub content locally. While the
   * stamp is set, the publish paths refuse to treat the local copy as content
   * authority (the recvqzaDvUU6B3 fresh-install wipe guard).
   */
  markSharedProjectPlaceholder?: (projectId: string, placeholder: boolean) => void;
  /**
   * Delete a local project record that is still an unmaterialized
   * shared-project placeholder (and its empty content directory). Called by
   * the retracted-share heal below ONLY for a record the placeholder stamp
   * proves contentless — implementations must re-check
   * `isUnmaterializedSharedPlaceholder` before deleting so a concurrent pull
   * that just materialized real content can never be destroyed.
   */
  retireUnmaterializedSharedPlaceholder?: (projectId: string) => void;
  /** Drop the daemon's cached team-project catalog listing so a heal that
   *  removed a catalog row is visible on the next list read, not one
   *  stale-while-revalidate TTL later. */
  invalidateTeamProjectCatalog?: () => void;
  resolveOwnerDisplayName?: (
    memberId: string,
    context: WorkspaceCollabContext,
  ) => Promise<{ displayName: string; role: 'owner' | 'admin' | 'member' } | null>;
  projectStore?: PulledProjectStore;
  resolveProjectDir?: (projectId: string) => string | Promise<string>;
  /** Durable publication metadata used to restore public links after restart. */
  publicFilePublicationStore?: PublicFilePublicationStore;
  resolvePullDir?: (
    projectId: string,
    metadata?: Record<string, unknown> | null,
  ) => string | Promise<string>;
  /** Let a verified owner reconcile a writable copy without delaying status. */
  reconcileOwnerContent?: (projectId: string, principal: ResourceHubPrincipal) => void;
  /** Read the durable local materialization cursor for this exact team mirror. */
  readMaterializedVersion?: (
    projectId: string,
    scope: TeamMirrorPullScope,
  ) => number | null;
  /** Read the daemon-local inbound content-transfer lifecycle snapshot. */
  readContentTransferState?: (
    projectId: string,
    scope: TeamMirrorPullScope,
  ) => ProjectContentTransferState | null;
  /** Begin one exact-scope transfer generation after authorization resolves. */
  beginContentTransfer?: (
    projectId: string,
    scope: TeamMirrorPullScope,
    version?: number,
  ) => ProjectContentTransferToken;
  /** Only the matching exact-scope generation token may complete a transfer. */
  finishContentTransfer?: (
    projectId: string,
    scope: TeamMirrorPullScope,
    token: ProjectContentTransferToken,
    version?: number,
  ) => void;
  /** Persist the actual version after either HTTP or proactive pull lands. */
  writeMaterializedVersion?: (
    projectId: string,
    scope: TeamMirrorPullScope,
    version: number,
  ) => void | Promise<void>;
  /**
   * Tell the proactive coordinator that the fallback HTTP/legacy lane
   * durably landed this exact scope + version. This runs only after the
   * cursor commit, so consumers may settle a queued same-head retry without
   * trusting an in-memory claim that is ahead of disk.
   */
  onLegacyPullMaterialized?: (
    projectId: string,
    scope: TeamMirrorPullScope,
    version: number,
  ) => void | Promise<void>;
  readManifest?: (projectDir: string) => Promise<PulledProjectManifest | null>;
  authorizedTeamProjectPull?: {
    journalDir: string;
    getActiveWorkspaceSnapshot?: () => {
      workspaceId: string | null;
      generation: number;
    };
    stage?: (
      input: StageAuthorizedTeamProjectPullInput,
    ) => Promise<StagedAuthorizedTeamProjectPull>;
    promote?: (
      input: PromoteAuthorizedTeamProjectStageInput<{
        localRecordChanged: boolean;
      }>,
    ) => Promise<{ localRecordChanged: boolean }>;
  };
  onTeamShareStateChanged?: (input: {
    projectId: string;
    principal?: ResourceHubPrincipal | null;
    visibility: 'personal' | 'team';
    ownerMemberId?: string | null;
    updatedByMemberId?: string | null;
  }) => void;
  /**
   * Notify any live `/api/projects/:id/events` SSE subscribers that this
   * project's files changed on disk. Called after a successful
   * `POST /collab/pull` materializes new content.
   *
   * This is NOT redundant with the project's chokidar watcher: the `vela
   * resource pull` transport materializes a pulled project by replacing its
   * ENTIRE directory (a fresh inode every pull, confirmed via `stat` across
   * repeated pulls against a live resource-hub project) rather than updating
   * files in place. A chokidar watch established before that swap keeps
   * watching the OLD (now-orphaned) directory handle and silently stops
   * firing — so the member's own currently-open FileViewer tab never saw
   * `file-changed`, even though `/collab/status` and the file's bytes on disk
   * were both already correct (recvq6CIesNvWZ). Firing this explicit signal
   * right after the pull we know just landed sidesteps the swap entirely
   * instead of depending on chokidar surviving it.
   */
  notifyFilesChanged?: (projectId: string) => void;
  /**
   * Notify any live `/api/projects/:id/events` SSE subscribers that this
   * project's LOCAL record (name / skill / design-system) changed as part of
   * a pull. `registerPulledProject` is what replaces the "共享项目"
   * placeholder record with the real project name — but that write is
   * DB-only, and the only other post-pull signal (`notifyFilesChanged`)
   * refreshes the file list, never the project record. Without this signal a
   * member web that seeded its `projects` state from the placeholder keeps
   * rendering "共享项目" in the sidebar/tab until a full page reload
   * (recvqhwv6RPU1j). Wired to the existing `project-metadata-changed` thin
   * event; fired only when the pull actually registered or updated the local
   * record, so steady-state content pulls emit nothing.
   */
  notifyProjectMetadataChanged?: (projectId: string) => void;
  /** Opt-in, secret-free timing observer. It must not affect pull behavior. */
  onPullTiming?: (event: {
    phase:
      | 'route-started'
      | 'initial-authorization-reused'
      | 'authorized-stage-started'
      | 'authorized-stage-done'
      | 'authorized-receipt-validated'
      | 'authorized-scope-revalidated'
      | 'promotion-started'
      | 'promotion-done'
      | 'version-persisted'
      | 'transport-invoke'
      | 'transport-done'
      | 'registration-prepared'
      | 'catalog-revalidated'
      | 'scope-revalidated'
      | 'mirror-materialized'
      | 'version-write-started'
      | 'persisted'
      | 'route-completed';
    projectId: string;
    version?: number;
    receivedAtMs?: number;
    atMs: number;
    status?: CollabSyncPullTimingStatus;
  }) => void;

  /**
   * Share-based access resolution for recipients who are NOT members of the
   * project's home workspace. When the regular workspace-context verification
   * fails (the caller is in the Shared Space, not the home team), this
   * function checks the `workspace_project_shares` table via the HDW backend
   * for a share record targeting this project + recipient. If found, it
   * returns the share metadata needed to construct a pull scope.
   *
   * The HDW cloud client uses a shared bearer token, so the actual content
   * pull (`pullResource`) does not check per-user team membership — only this
   * daemon-level gate does. This allows non-team-members to pull shared
   * projects without being added to the home workspace.
   */
  resolveShareAccess?: (
    projectId: string,
    req: Request,
  ) => Promise<{
    workspaceId: string;
    resourceTeamId: string;
    viewerMemberId: string;
   ownerMemberId: string;
 } | null>;
  /**
   * Check whether a pull scope was authorized through a share record (rather
   * than through regular workspace membership). When this returns true the
   * scope's `viewerMemberId` is a Shared Space member ID that will NOT appear
   * in the home workspace's directory, so `verifyWorkspaceScope` would reject
   * it. This callback lets `capturedScopeIsStillAuthorized` bypass the
   * directory check for share-verified scopes.
   */
  isShareAuthorizedScope?: (scope: TeamMirrorPullScope, projectId: string) => Promise<boolean>;
}

/** Result of one shared-project content pull — the same flow whether it was
 *  reached over `POST /api/projects/:id/collab/pull` or daemon-internally
 *  through {@link CollabSyncRoutesHandle.pullSharedProject}. */
export type CollabSyncPullOutcome =
  | { status: 'pulled'; version: number | null }
  | { status: 'revoked' }
  | { status: 'register_failed' };

/** Daemon-internal surface `registerCollabSyncRoutes` hands back so non-HTTP
 *  callers (the hub push channel's proactive content pull, server.ts) can run
 *  the same pull flow the POST route runs. */
export interface CollabSyncRoutesHandle {
  /**
   * Materialize the latest published content for a shared project, exactly as
   * `POST /api/projects/:id/collab/pull` would: revocation gate, owner-routed
   * hub pull, register-on-pull, and the `file-changed` /
   * `project-metadata-changed` signals. The viewer principal is derived from
   * the daemon's own workspace context (there is no request to read headers
   * from). Concurrent pulls for the same project+scope — including a member
   * web's racing POST — coalesce onto one in-flight materialization.
   */
  pullSharedProject(
    projectId: string,
    scope: TeamMirrorPullScope,
    authorizationWitness?: ProactivePullAuthorizationWitness,
    expectedVersion?: number,
    authorizedStageInvocation?: AuthorizedProactivePullInvocation,
  ): Promise<CollabSyncPullOutcome>;

  /**
   * Resolve when any in-flight content pull for the project has settled, so
   * readers can render only fully transferred trees. Resolves immediately
   * when no pull is running.
   */
  waitForProjectContentTransfer(projectId: string): Promise<void>;
}

const SYNC_INTENT_EVENTS: ReadonlySet<ProjectSyncIntentEvent> = new Set([
  'project_visibility_changed',
  'project_team_share_requested',
  'project_team_unshare_requested',
]);
const PULLED_PROJECT_PLACEHOLDER_NAME = '共享任务';
const PUBLIC_FILE_RESOURCE_KIND = 'project';
const PUBLIC_FILE_REF = 'published';

const MAX_ERROR_LOG_FIELD_LENGTH = 2_048;

function redactedErrorLogText(value: unknown): string {
  const text = value instanceof Error
    ? value.message || value.name
    : String(value);
  return redactSecrets(text).slice(0, MAX_ERROR_LOG_FIELD_LENGTH);
}

function errorLogFields(error: unknown): {
  errorName: string;
  errorMessage: string;
  errorCause?: string;
} {
  const errorName = redactSecrets(
    error instanceof Error ? error.name : typeof error,
  ).slice(0, MAX_ERROR_LOG_FIELD_LENGTH);
  const errorMessage = redactedErrorLogText(error);
  const cause =
    error && typeof error === 'object' && 'cause' in error
      ? (error as { cause?: unknown }).cause
      : undefined;
  return {
    errorName,
    errorMessage,
    ...(cause == null
      ? {}
      : { errorCause: redactedErrorLogText(cause) }),
  };
}

function cleanPulledProjectName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed === 'index.html') return null;
  return trimmed;
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function inferNameFromSkillManifest(projectDir: string): Promise<string | null> {
  const skillsDir = path.join(projectDir, '.od-skills');
  let entries: string[];
  try {
    entries = await readdir(skillsDir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const manifest = await readJsonObject(path.join(skillsDir, entry, 'open-design.json'));
    const title = cleanPulledProjectName(manifest?.title);
    if (title) return title;
    const name = cleanPulledProjectName(manifest?.name);
    if (name) return name;
  }
  return null;
}

async function inferNameFromHtmlTitle(projectDir: string): Promise<string | null> {
  try {
    const html = await readFile(path.join(projectDir, 'index.html'), 'utf8');
    const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return cleanPulledProjectName(match?.[1]?.replace(/<[^>]*>/g, ''));
  } catch {
    return null;
  }
}

async function resolvePulledProjectName(
  projectDir: string,
  manifest: PulledProjectManifest | null,
): Promise<string> {
  return cleanPulledProjectName(manifest?.name)
    ?? await inferNameFromSkillManifest(projectDir)
    ?? await inferNameFromHtmlTitle(projectDir)
    ?? PULLED_PROJECT_PLACEHOLDER_NAME;
}

const STATUS_ENRICHMENT_CACHE_LIMIT = 256;

function readLruEntry<K, V>(cache: Map<K, V>, key: K): V | undefined {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key)!;
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function writeLruEntry<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > STATUS_ENRICHMENT_CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done) return;
    cache.delete(oldest.value);
  }
}

function normalizePublicFilePath(raw: string): string | null {
  if (raw.includes('\\')) return null;
  let decoded: string;
  try {
    decoded = raw
      .split('/')
      .map((part) => decodeURIComponent(part))
      .join('/');
  } catch {
    return null;
  }
  if (decoded.includes('\\')) return null;
  const normalized = decoded.replace(/^\/+/, '').replace(/\/+/g, '/');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    return null;
  }
  return normalized;
}

async function resolvePublicSourceFile(projectDir: string, filePath: string): Promise<string> {
  const [projectRoot, candidate] = await Promise.all([
    realpath(projectDir),
    realpath(path.join(projectDir, filePath)),
  ]);
  const relative = path.relative(projectRoot, candidate);
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    return candidate;
  }
  const error = new Error('public file path escapes project root') as NodeJS.ErrnoException;
  error.code = 'EACCES';
  throw error;
}

function publicFileResourceIdFor(
  projectId: string,
  filePath: string,
  principal: ResourceHubPrincipal,
): string {
  const scoped = Buffer.from(
    JSON.stringify([principal.teamId, principal.memberId, projectId, filePath]),
    'utf8',
  ).toString('base64url');
  return `project-file-${scoped}`;
}

function publicFilePublicationScope(
  projectId: string,
  filePath: string,
  principal: ResourceHubPrincipal,
): PublicFilePublicationScope {
  return {
    resourceTeamId: principal.teamId,
    ownerMemberId: principal.memberId,
    projectId,
    filePath,
  };
}

function encodePublicFileUrlPath(filePath: string): string {
  return filePath.split('/').map((part) => encodeURIComponent(part)).join('/');
}

/**
 * The 409 body for a public-file request that has no team workspace behind it.
 *
 * Public links are snapshots in the workspace resource hub, which only a team
 * workspace can address (`workspaceContextHasTeamIdentity`). A personal or
 * signed-out session — and a team session whose context read momentarily fails —
 * lands here. Ship a sentence alongside the code so every surface that is not
 * the web UI (the `od` CLI, embedding agents) states the reason instead of
 * echoing `WORKSPACE_IDENTITY_REQUIRED` at a human. The web UI localizes the
 * code itself; see `publicFilePublishFailureKey` in apps/web.
 */
function workspaceIdentityRequiredBody() {
  return {
    error: 'WORKSPACE_IDENTITY_REQUIRED',
    message:
      'Publishing a public link needs a signed-in workspace. Sign in to HiDesign Cloud, ' +
      'or use Deploy to publish this file without one.',
  };
}

/**
 * Resource-hub principal for the PUBLIC SINGLE-FILE publish routes.
 *
 * These routes deliberately do NOT use `contextToResourceHubPrincipal`, which
 * requires `workspaceContextHasTeamIdentity` and is still exactly right for team
 * project sharing (a shared project needs teammates to share WITH).
 *
 * A public file link needs no such thing. The hub addresses purely by workspace
 * id, and B stopped refusing a personal workspace on its control-key auth path:
 * `authenticateSession` now mints a principal whose `teamId` IS the workspace id
 * — "a partition of one" — and `resolveAccess` only ever compares that id with
 * the resource's own. So the real requirement here is A workspace, not a TEAM
 * workspace: an id to publish under and a member id to own the resource with.
 *
 * A signed-out session still has neither, and is still refused — this widens the
 * gate, it does not remove it. The web UI must gate its entry point on the SAME
 * rule (`canPublishPublicFile` in apps/web/src/collab/public-file-publish.ts);
 * a button that renders where this returns 409 is the bug this pair exists to
 * prevent.
 */
function publicFilePrincipal(context: WorkspaceCollabContext | null): ResourceHubPrincipal | null {
  if (!workspaceContextHasWorkspaceIdentity(context) || !context) return null;
  // The predicate above already proved both ids are present; this is the type
  // narrowing TS needs, not a second copy of the rule.
  const { workspaceId, workspaceMemberId } = context;
  if (!workspaceId || !workspaceMemberId) return null;
  return {
    memberId: workspaceMemberId,
    // Personal workspaces carry no `teamId`; the workspace id is the scope.
    teamId: context.teamId ?? workspaceId,
    role: context.role,
    lifecycleState: context.lifecycleState,
    workspaceType: context.workspaceType,
  };
}

function publicResourceHubBaseUrl(): string | null {
  return readVelaControlApiContext()?.apiUrl?.trim() || process.env.OD_RESOURCE_HUB_URL?.trim() || null;
}

function publicSnapshotFileUrl(baseUrl: string, slug: string, filePath: string): string {
  const relative = `/api/v1/public/snapshots/${encodeURIComponent(slug)}/files/${encodePublicFileUrlPath(filePath)}`;
  return new URL(relative, baseUrl).toString();
}

async function resolveSharedProjectForPublicFile(
  resolveSharedProject: RegisterCollabSyncRoutesDeps['resolveSharedProject'],
  projectId: string,
  context: WorkspaceCollabContext,
  principal: ResourceHubPrincipal,
): Promise<{ ok: true; project: TeamProject | null } | { ok: false }> {
  try {
    return {
      ok: true,
      project: await resolveSharedProject?.(projectId, {
        workspaceId: context.workspaceId,
        resourceTeamId: principal.teamId,
        viewerMemberId: principal.memberId,
        // This is an ownership lookup, not a pull authorization witness. The
        // catalog result below supplies the authoritative owner.
        ownerMemberId: '',
      }) ?? null,
    };
  } catch (error) {
    console.warn('[od] failed to resolve public file project ownership:', error);
    return { ok: false };
  }
}

type RouteWorkspaceVerification =
  | { ok: true; context: WorkspaceCollabContext | null }
  | Exclude<VerifiedWorkspaceRequestContextResult, { ok: true }>;

function normalizeWorkspaceVerification(
  value:
    | VerifiedWorkspaceRequestContextResult
    | WorkspaceCollabContext
    | null,
): RouteWorkspaceVerification {
  if (value && 'ok' in value) return value;
  if (value) return { ok: true, context: value };
  // Legacy injected test adapters used null as a route-specific denial.
  // Production supplies the structured verifier result above.
  return { ok: true, context: null };
}

function sendWorkspaceVerificationFailure(
  res: Response,
  verification: Exclude<RouteWorkspaceVerification, { ok: true }>,
) {
  return res.status(verification.status).json({
    error: verification.code,
    message: verification.message,
    ...(verification.retryable ? { retryable: true } : {}),
    ...(typeof verification.retryAfterMs === 'number'
      ? { retryAfterMs: verification.retryAfterMs }
      : {}),
  });
}

/**
 * Pull cannot infer the transfer root from disk: an unmaterialized member
 * copy has no trustworthy task tree yet. Vue classification is optional; an
 * incomplete local check falls back to authoritative cloud metadata.
 */
async function resolvePullTransferMetadata(
  projectId: string,
  localMetadata: unknown,
  remoteMetadata: unknown,
  resolveRemoteMetadata?: () => Promise<unknown>,
): Promise<Record<string, unknown> | null> {
  const canonicalize = (metadata: unknown): Record<string, unknown> | null => {
    return isVueArtifactCheckComplete(metadata)
      ? copyVueArtifactMetadata(metadata)
      : {};
  };
  if (isVueArtifactCheckComplete(localMetadata)) {
    return canonicalize(localMetadata);
  }

  const remote = await (
    resolveRemoteMetadata?.() ?? Promise.resolve(remoteMetadata)
  );
  return canonicalize(remote);
}

function samePullTransferMetadata(
  first: Record<string, unknown> | null,
  second: Record<string, unknown> | null,
): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function registerCollabSyncRoutes(
  app: Express,
  deps: RegisterCollabSyncRoutesDeps,
): CollabSyncRoutesHandle {
  const {
    scheduler,
    publishedVersion,
    publishedHead,
    projectSyncState,
    projectOwnerMemberId,
    requestTeamShare,
    requestTeamUnshare,
    pullLatest,
  } = deps.collab;
  const {
    projectStore,
    resolveProjectDir,
    resolvePullDir,
    resolveSharedProjectOwner,
    resolveSharedProjectOwnerForStatus,
    resolveSharedProject,
    markTeamProjectRevoked,
    isTeamProjectRevoked,
    markSharedProjectPlaceholder,
    retireUnmaterializedSharedPlaceholder,
    invalidateTeamProjectCatalog,
    resolveOwnerDisplayName,
   notifyFilesChanged,
   notifyProjectMetadataChanged,
 } = deps;
const resolveShareAccess = deps.resolveShareAccess;
const isShareAuthorizedScope = deps.isShareAuthorizedScope;
const readManifest = deps.readManifest ?? readProjectManifest;
  const publicFilePublicationStore =
    deps.publicFilePublicationStore
    ?? createInMemoryPublicFilePublicationStore();
  const ownerEnrichmentCache = new Map<
    string,
    {
      entry: { displayName: string; role: 'owner' | 'admin' | 'member' } | null;
      resolvedAt: number;
    }
  >();
  const ownerEnrichmentInFlight = new Map<string, Promise<void>>();
  const headEnrichmentCache = new Map<
    string,
    { head: number | null; scope: TeamMirrorPullScope | null }
  >();
  const headEnrichmentInFlight = new Map<string, Promise<void>>();
  const OWNER_ENRICHMENT_TTL_MS = 30_000;
  const STATUS_REMOTE_TIMEOUT_MS = deps.statusRemoteTimeoutMs ?? 1_500;

  function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`collab status dependency timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  async function withStatusTimeout<T>(
    promise: Promise<T>,
    fallback: T,
  ): Promise<T> {
    try {
      return await withTimeout(promise, STATUS_REMOTE_TIMEOUT_MS);
    } catch {
      return fallback;
    }
  }

  const reportPullTiming = (
    event: Parameters<NonNullable<RegisterCollabSyncRoutesDeps['onPullTiming']>>[0],
  ): void => {
    try {
      deps.onPullTiming?.(event);
    } catch {
      // Diagnostics are observational and must never affect pull behavior.
    }
  };

  async function verifyWorkspaceContextForRequest(
    req: Request,
    projectId?: string,
    verifier = deps.verifyWorkspaceRequest,
    timeoutMs?: number,
  ): Promise<RouteWorkspaceVerification> {
    if (!verifier) {
      return { ok: true, context: null };
    }
    try {
      const verification = verifier(req, projectId);
      return normalizeWorkspaceVerification(
        await (timeoutMs
          ? withTimeout(verification, timeoutMs)
          : verification),
      );
    } catch {
      return {
        ok: false,
        status: 503,
        code: 'WORKSPACE_AUTHORITY_UNAVAILABLE',
        message: 'workspace membership authority is temporarily unavailable',
        retryable: true,
      };
    }
  }

  function verifiedWorkspaceContextForRequest(
    req: Request,
    projectId?: string,
  ): Promise<RouteWorkspaceVerification> {
    return verifyWorkspaceContextForRequest(
      req,
      projectId,
      deps.verifyWorkspaceRequest,
    );
  }

  function verifiedWorkspaceReadContextForRequest(
    req: Request,
    projectId?: string,
  ): Promise<RouteWorkspaceVerification> {
    return verifyWorkspaceContextForRequest(
      req,
      projectId,
      deps.verifyWorkspaceReadRequest ?? deps.verifyWorkspaceRequest,
      STATUS_REMOTE_TIMEOUT_MS,
    );
  }

  async function statusIdentityForRequest(projectId: string, req: {
    get(name: string): string | undefined;
    headers: { authorization?: string | string[] | undefined };
  }): Promise<{
    verification: RouteWorkspaceVerification;
    context: WorkspaceCollabContext | null;
    principal: ResourceHubPrincipal | null;
    workspaceId: string | null;
  }> {
    const verification = await verifiedWorkspaceReadContextForRequest(
      req as Request,
      projectId,
    );
    const context = verification.ok ? verification.context : null;
    return {
      verification,
      context,
      principal: contextToResourceHubPrincipal(context),
      workspaceId: context?.workspaceId?.trim() || null,
    };
  }

  async function pullAccessForRequest(
    projectId: string,
    req: {
      get(name: string): string | undefined;
      headers: { authorization?: string | string[] | undefined };
    },
    knownOwnerMemberId?: string | null,
    capturedIdentity?: {
      principal: ResourceHubPrincipal | null;
      workspaceId: string | null;
    },
  ): Promise<{
    verification: RouteWorkspaceVerification;
    principal: ResourceHubPrincipal | null;
    scope: TeamMirrorPullScope | null;
  }> {
    const verification = capturedIdentity
      ? { ok: true as const, context: null }
      : await verifiedWorkspaceContextForRequest(req as Request, projectId);
    const context = verification.ok ? verification.context : null;
    const viewerPrincipal =
      capturedIdentity?.principal ??
      contextToResourceHubPrincipal(context);
    const workspaceId = capturedIdentity
      ? capturedIdentity.workspaceId
      : context?.workspaceId;
    const viewerMemberId = viewerPrincipal?.memberId ?? null;
    let ownerMemberId = knownOwnerMemberId ?? null;
    if (knownOwnerMemberId === undefined) {
      try {
        ownerMemberId =
          workspaceId && viewerMemberId
            ? (await resolveSharedProjectOwner?.(projectId, {
                workspaceId,
                workspaceMemberId: viewerMemberId,
              }))
                ?? projectOwnerMemberId(projectId, viewerPrincipal)
                ?? null
            : null;
      } catch {
        ownerMemberId = null;
      }
    }
    // Cross-workspace owner override: the hub catalog and local owners maps
    // can carry the personal-space (default team) member ID after a
    // cross-workspace transfer, but the same user has different member IDs
    // across workspaces. When the resolved owner matches the default-team
    // member ID AND the caller workspace context gives them a different
    // member ID, substitute the caller workspace member ID. This keeps
    // pull/bootstrap (writeMaterializedVersion) and status
    // (readMaterializedVersion) using the same scope key without it the
    // status route own override creates a key mismatch that leaves
    // materializedVersion null and the UI stuck on pulling indefinitely.
    const defaultMemberId = getTeamMemberId(getDefaultTeamId());
    if (
      ownerMemberId
      && defaultMemberId
      && ownerMemberId === defaultMemberId
      && viewerPrincipal?.memberId
      && viewerPrincipal.memberId !== defaultMemberId
    ) {
      ownerMemberId = viewerPrincipal.memberId;
    }
    const resourceTeamId = capturedIdentity
      ? viewerPrincipal?.teamId
      : context?.workspaceType === 'team'
        && context.memberStatus === 'active'
        && context.lifecycleState === 'active'
        && context.workspaceId === workspaceId
        && context.workspaceMemberId === viewerPrincipal?.memberId
          ? context.teamId ?? context.workspaceId
          : null;
    const scope =
      ownerMemberId &&
      viewerPrincipal &&
      workspaceId &&
      resourceTeamId &&
      (capturedIdentity != null || context?.workspaceType === 'team')
        ? {
            workspaceId,
            resourceTeamId,
            viewerMemberId: viewerPrincipal.memberId,
            ownerMemberId,
          }
        : null;
    const principal = ownerMemberId && viewerPrincipal?.teamId
      ? {
          ...viewerPrincipal,
          ...(scope ? { teamId: scope.resourceTeamId } : {}),
          memberId: ownerMemberId,
          role: ownerMemberId === viewerPrincipal.memberId ? viewerPrincipal.role : 'member' as const,
        }
      : viewerPrincipal;
    return { verification, principal, scope };
  }

  async function canShareProjectsForRequest(
    req: Request,
    verifiedContext?: WorkspaceCollabContext | null,
  ): Promise<boolean> {
    const verification =
      verifiedContext === undefined
        ? await verifiedWorkspaceContextForRequest(req)
        : { ok: true as const, context: verifiedContext };
    const context = verification.ok ? verification.context : null;
    return context?.permissions.canShareProjects === true;
  }

  async function verifiedPublishPrincipalForRequest(
    req: Request,
    projectId: string,
  ): Promise<
    | { ok: true; principal: ResourceHubPrincipal }
    | {
        ok: false;
        status: 400 | 401 | 403 | 503;
        error: string;
        message?: string;
        retryable?: true;
      }
  > {
    const verification = await verifiedWorkspaceContextForRequest(req, projectId);
    if (!verification.ok) {
      return {
        ok: false,
        status: verification.status,
        error: verification.code,
        message: verification.message,
        ...(verification.retryable ? { retryable: true } : {}),
      };
    }
    const context = verification.context;
    const principal = contextToResourceHubPrincipal(context);
    if (
      !context
      || !principal
      || context.memberStatus !== 'active'
      || context.lifecycleState !== 'active'
      || !context.permissions.canWriteSyncedFiles
    ) {
      return {
        ok: false,
        status: 403,
        error: 'WORKSPACE_PROJECT_PUBLISH_DENIED',
      };
    }
    let ownerMemberId: string | null;
    try {
      ownerMemberId =
        await resolveSharedProjectOwner?.(projectId, {
          workspaceId: context.workspaceId,
          workspaceMemberId: context.workspaceMemberId,
        })
        ?? projectOwnerMemberId(projectId, principal);
    } catch {
      return {
        ok: false,
        status: 503,
        error: 'WORKSPACE_PROJECT_OWNERSHIP_UNAVAILABLE',
      };
    }
    if (ownerMemberId !== principal.memberId) {
      return {
        ok: false,
        status: 403,
        error: 'WORKSPACE_PROJECT_PUBLISH_DENIED',
      };
    }
    return { ok: true, principal };
  }

 async function capturedScopeIsStillAuthorized(scope: TeamMirrorPullScope, projectId: string): Promise<boolean> {
   try {
     // Share-verified scopes use a Shared Space member ID that won't appear
     // in the home workspace's directory. If the share record still exists,
     // bypass the directory check — the HDW cloud client uses a shared token
     // and does not check per-user team membership.
     if (isShareAuthorizedScope && await isShareAuthorizedScope(scope, projectId)) {
       return true;
     }
     return await deps.verifyWorkspaceScope?.(scope) ?? false;
   } catch {
     return false;
   }
 }

  interface PreparedPulledProjectRegistration {
    existing: { name?: string | null; metadata?: unknown } | null;
    fallbackName: string;
    manifest: PulledProjectManifest | null;
    runtime: ReturnType<typeof validateTaskRuntimeArchiveDeclaration> | null;
    now: number;
    projectId: string;
  }

  async function preparePulledProjectRegistration(
    projectId: string,
    scope: TeamMirrorPullScope | null,
    projectDirOverride?: string,
    transferMetadata?: Record<string, unknown> | null,
  ): Promise<PreparedPulledProjectRegistration | null> {
    if (!projectStore || !resolvePullDir) {
      if (scope) throw new Error('team mirror project store unavailable');
      return null;
    }
    const existing = projectStore.get?.(projectId);
    if (!scope) {
      if (!existing && projectStore.has(projectId)) return null;
      if (existing && ![PULLED_PROJECT_PLACEHOLDER_NAME, '共享项目'].includes(cleanPulledProjectName(existing.name) ?? '')) return null;
    }
    const projectDir = projectDirOverride
      ?? await resolvePullDir(projectId, transferMetadata);
    let manifest: PulledProjectManifest | null = null;
    try {
      manifest = await readManifest(projectDir);
    } catch {
      manifest = null;
    }
    const previousMetadata = existing?.metadata as ProjectMetadata | undefined;
    if (projectDirOverride && previousMetadata?.applicationPreviewVersion === 1 && manifest?.runtime === undefined) {
      throw new Error('The incoming application version omitted its runtime declaration');
    }
    return {
      existing: existing ?? null,
      fallbackName: await resolvePulledProjectName(projectDir, manifest),
      manifest,
      runtime: manifest?.runtime === undefined ? null : validateTaskRuntimeArchiveDeclaration(manifest.runtime),
      now: Date.now(),
      projectId,
    };
  }

  function pulledGitBranchSelection(
    metadata?: ProjectMetadata | null,
  ): { repositoryUrl: string; branch: string } | null {
    const selection = metadata?.defaultGitBranch;
    const repositoryUrl = selection?.repositoryUrl?.trim() ?? '';
    const branch = selection?.branch?.trim() ?? '';
    return repositoryUrl && branch ? { repositoryUrl, branch } : null;
  }

  function preservePulledProjectGitBranch(
    previousMetadata: ProjectMetadata | undefined,
    pulledMetadata: ProjectMetadata,
  ): ProjectMetadata {
    const previousSelection = pulledGitBranchSelection(previousMetadata);
    if (!previousSelection) return pulledMetadata;
    // The bound linked branch is immutable after Git workspace activation. A
    // catalog payload can lag that local binding, especially after a fresh
    // daemon has no matching repository option yet.
    return { ...pulledMetadata, defaultGitBranch: previousSelection };
  }

  function preserveGitBranchOnly(
    metadata: ProjectMetadata | undefined,
  ): ProjectMetadata | undefined {
    const selection = pulledGitBranchSelection(metadata);
    if (!selection) return undefined;
    return { defaultGitBranch: selection } as ProjectMetadata;
  }

  /**
   * Register/refresh the local project record for a just-pulled shared
   * project. This function is deliberately synchronous: a scoped caller does
   * its final authoritative catalog read and workspace-identity check
   * immediately before entering the SQLite transaction, with no ambient
   * metadata await able to reopen a workspace/unshare race in between.
   */
  function registerPreparedPulledProject(
    prepared: PreparedPulledProjectRegistration | null,
    scope: TeamMirrorPullScope | null,
    teamProject: TeamProject | null,
    receipt?: AuthorizedTeamProjectPullReceipt,
  ): boolean {
    if (!prepared || !projectStore) return false;
    const { existing, fallbackName, manifest, runtime, now, projectId } = prepared;
    const previousMetadata = existing?.metadata as ProjectMetadata | undefined;
    const metadata = runtime ? {
      ...teamProject?.metadata,
      kind: teamProject?.metadata?.kind ?? 'prototype',
      runtimeDependencies: runtime.dependencies,
      ...(runtime.applicationPreviewVersion === 1 ? { applicationPreviewVersion: 1 as const } : {}),
    } : teamProject?.metadata;
    const preservedMetadata = metadata
      ? preservePulledProjectGitBranch(previousMetadata, metadata)
      : preserveGitBranchOnly(previousMetadata);
   const input = {
     id: projectId,
     ...(teamProject?.resourceId ? { resourceHubResourceId: teamProject.resourceId } : {}),
     name: cleanPulledProjectName(teamProject?.name) ?? fallbackName,
     skillId: teamProject?.skillId ?? manifest?.skillId ?? null,
     designSystemId: teamProject?.designSystemId ?? manifest?.designSystemId ?? null,
     ...(preservedMetadata ? { metadata: preservedMetadata } : {}),
     createdAt: typeof teamProject?.createdAt === 'number'
       ? teamProject.createdAt
       : typeof manifest?.createdAt === 'number'
         ? manifest.createdAt
         : now,
     updatedAt: typeof teamProject?.updatedAt === 'number'
       ? teamProject.updatedAt
       : typeof manifest?.updatedAt === 'number'
         ? manifest.updatedAt
         : now,
     ...(teamProject?.coverDigest != null ? { coverDigest: teamProject.coverDigest } : {}),
   };
    if (scope) {
      if (receipt) {
        if (!projectStore.materializeAuthorizedTeamMirror) {
          throw new Error('authorized team mirror materializer unavailable');
        }
        return projectStore.materializeAuthorizedTeamMirror(
          input,
          scope,
          receipt,
        ).localRecordChanged;
      }
      if (!projectStore.materializeTeamMirror) {
        throw new Error('team mirror materializer unavailable');
      }
      return projectStore.materializeTeamMirror(input, scope).localRecordChanged;
    }
    if (existing) {
      if (!projectStore.update) return false;
      projectStore.update(input);
      return true;
    }
    projectStore.register(input);
    return true;
  }

  /**
   * Register a minimal placeholder project record the moment a member opens a
   * shared project they don't have locally yet — synchronously, with no hub
   * round-trip. Without it `getProject` fails for the multi-second window before
   * the resource pull materializes the project, and every project route
   * (conversations, events SSE, tabs, files) 404s. The web answers those 404s
   * with retry storms + EventSource reconnects — the request flood that made a
   * shared project take tens of seconds to open. The post-pull
   * `registerPulledProject` overwrites the placeholder name with the real one;
   * this is a no-op once the project is known locally.
   */
  function ensureSharedProjectPlaceholder(projectId: string): void {
    if (!projectStore || projectStore.has(projectId)) return;
    const now = Date.now();
    projectStore.register({
      id: projectId,
      name: PULLED_PROJECT_PLACEHOLDER_NAME,
      skillId: null,
      designSystemId: null,
      createdAt: now,
      updatedAt: now,
    });
    // Stamp the record as an unmaterialized placeholder so no publish path
    // ever treats its (empty) content directory as content authority until a
    // pull lands real hub content (the recvqzaDvUU6B3 fresh-install wipe
    // guard — see collab/shared-project-placeholder.ts).
    markSharedProjectPlaceholder?.(projectId, true);
  }

  function ensureTeamBoundSharedProjectPlaceholder(
    projectId: string,
    scope: TeamMirrorPullScope,
  ): boolean {
    if (!projectStore?.materializeTeamPlaceholder) {
      throw new Error('team placeholder materializer unavailable');
    }
    const existing = projectStore.get?.(projectId) ?? null;
    if (projectStore.has(projectId) && !isUnmaterializedSharedPlaceholder(existing)) {
      return false;
    }
    const now = Date.now();
    projectStore.materializeTeamPlaceholder({
      id: projectId,
      name: PULLED_PROJECT_PLACEHOLDER_NAME,
      skillId: null,
      designSystemId: null,
      createdAt: now,
      updatedAt: now,
    }, scope);
    return true;
  }

  /**
   * Reopen heal: a local row can survive an interrupted or manually deleted
   * content pull. Treat a contentless managed mirror as unmaterialized again
   * so opening it starts the same foreground pull as a fresh placeholder.
   */
  async function ensureReopenableSharedProjectPlaceholder(
    projectId: string,
    scope: TeamMirrorPullScope | null,
  ): Promise<void> {
    if (!projectStore?.get || !projectStore.has(projectId)) return;
    const project = projectStore.get(projectId);
    if (!project) return;
    const hasGitMetadata = hasGitWorktreeMetadata(project.metadata);
    let materializedVersion: number | null = null;
    if (scope && deps.readMaterializedVersion) {
      try {
        materializedVersion = deps.readMaterializedVersion(projectId, scope);
      } catch (error) {
        console.warn('[od] failed to read materialization before reopen heal:', {
          projectId,
          ...errorLogFields(error),
        });
        return;
      }
    }
    if (isUnmaterializedSharedPlaceholder(project)) {
      // A local Git-backed project that was never pulled has Git metadata but
      // no durable materialization cursor. Older daemons stamped exactly that
      // shape as a placeholder, which made a brand-new team project try to pull
      // its own empty directory. Repair that stale stamp; a real lost mirror
      // retains its receipt/legacy cursor and still heals below.
      if (hasGitMetadata && materializedVersion == null) {
        markSharedProjectPlaceholder?.(projectId, false);
      }
      return;
    }
    // This heal exists for managed Git workspace mirrors whose local content
    // disappeared. Git metadata alone only proves the user selected a repo; a
    // durable materialization cursor is the positive evidence that this local
    // row previously represented pulled team content.
    if (!hasGitMetadata || materializedVersion == null) return;
    if (!resolveProjectDir) return;

    let hasContent: boolean;
    try {
      hasContent = await hasProjectContent(await resolveProjectDir(projectId));
    } catch (error) {
      // Unknown local state must fail closed: do not invent a placeholder or
      // trigger a pull that could overwrite a directory we cannot inspect.
      console.warn('[od] failed to inspect project content before reopen pull:', {
        projectId,
        ...errorLogFields(error),
      });
      return;
    }
    if (hasContent) return;

    markSharedProjectPlaceholder?.(projectId, true);
  }

  /**
   * Invariant: opening a shared project whose only local record is an
   * unmaterialized placeholder starts that project's content pull on the very
   * request that discovered it — for EVERY viewer, owner or member.
   *
   * Neither side of the product had another way to start it on first open. The
   * web's auto-pull is gated on `publishedVersion` advancing past its cursor,
   * and a fresh daemon's first status response cannot carry a published head:
   * `collab.publishedVersion()` reads an in-process map that has never been
   * written, and the real hub head is fetched fire-and-forget into
   * `headEnrichmentCache` for a LATER poll to consume. So a brand-new member
   * who opened a shared project on a fresh install got a placeholder, an empty
   * file list, and no pull at all — materialization arrived only whenever a
   * proactive lane (hub push / reconnect catch-up / the recovery floor) next
   * fired, which is why the content appeared to show up "only on the second
   * open".
   *
   * Fire-and-forget by design: the pull replaces the whole project tree and
   * must never hold the status response open. Callers surface progress through
   * `awaitingFirstMaterialization` + `contentTransferState` instead.
   */
  function materializePlaceholderOnOpen(
    projectId: string,
    req: Parameters<typeof pullAccessForRequest>[1],
    viewer: {
      ownerMemberId: string | null;
      callerIsOwner: boolean;
    },
  ): void {
    if (!viewer.ownerMemberId) return;
    void (async () => {
      // Status may have been authorized by the bounded read lease. Pulling and
      // materializing bytes is a mutation, so deliberately omit the captured
      // status identity and force `pullAccessForRequest` through fresh
      // `verifyWorkspaceRequest` authority.
      const { principal: resourcePrincipal, scope } = await pullAccessForRequest(
        projectId,
        req,
        viewer.ownerMemberId,
      );
      if (!scope) return;
      try {
        await pullSharedProjectCoalesced(projectId, resourcePrincipal, scope);
      } catch (error) {
        // Retracted-share heal (飞书 recvqA6qhV7St1): the catalog names this
        // caller as the project's owner, yet the published pull answered
        // `resource_not_found` — the hub's tombstone gate. A live share can
        // never produce that pair; it is the hub-authoritative signature of a
        // HALF-LANDED retraction: an unshare's `resource remove` landed but
        // its `team-projects remove` did not, leaving a dangling catalog row.
        // On a fresh data root there is no `cloudTombstonedAt` left to
        // suppress it, so the retracted project revives as a ghost team card
        // for every member (reproduced live on the feature-test hub,
        // 2026-07-27). Finish the retraction from the hub's own state instead
        // of trusting local memory: complete the catalog removal (unpublish is
        // idempotent against the tombstone), retire the contentless
        // placeholder this open registered, and drop the cached listing.
        //
        // Owner-only: retracting a share is the sharer's action. A member who
        // hits the same tombstone has merely lost access and must not unshare
        // anyone's project on their behalf.
        if (!viewer.callerIsOwner) throw error;
        if (!isRetractedHubResourceError(error)) throw error;
        if (
          !projectStore?.get ||
          !isUnmaterializedSharedPlaceholder(projectStore.get(projectId))
        ) return;
        await requestTeamUnshare(projectId, resourcePrincipal ?? undefined);
        retireUnmaterializedSharedPlaceholder?.(projectId);
        invalidateTeamProjectCatalog?.();
      }
    })().catch(() => undefined);
  }

  app.post('/api/projects/:id/collab/changed', async (req, res) => {
    const projectId = req.params.id;
    const authorization = await verifiedPublishPrincipalForRequest(req, projectId);
    if (!authorization.ok) {
      return res.status(authorization.status).json({
        error: authorization.error,
        ...(authorization.message ? { message: authorization.message } : {}),
        ...(authorization.retryable ? { retryable: true } : {}),
      });
    }
    scheduler.notifyChanged(projectId, 'change', authorization.principal);
    return res.json({ ok: true });
  });

  app.post('/api/projects/:id/collab/publish', async (req, res) => {
    const projectId = req.params.id;
    const authorization = await verifiedPublishPrincipalForRequest(req, projectId);
    if (!authorization.ok) {
      return res.status(authorization.status).json({
        error: authorization.error,
        ...(authorization.message ? { message: authorization.message } : {}),
        ...(authorization.retryable ? { retryable: true } : {}),
      });
    }
    scheduler.notifyChanged(projectId, 'run', authorization.principal);
    scheduler.runBoundary(projectId, authorization.principal);
    return res.json({ ok: true });
  });

  app.post(/^\/api\/projects\/([^/]+)\/files\/(.+)\/publish-public$/u, async (req, res) => {
    const params = req.params as unknown as { 0?: string; 1?: string };
    const projectId = String(params[0] ?? '');
    const filePath = normalizePublicFilePath(String(params[1] ?? ''));
    if (!projectId || !filePath) {
      return res.status(400).json({ error: 'invalid_file_path' });
    }
    const verification = await verifiedWorkspaceContextForRequest(req, projectId);
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    const verifiedContext = verification.context;
    const principal = publicFilePrincipal(verifiedContext);
    if (!verifiedContext || !principal) {
      return res.status(409).json(workspaceIdentityRequiredBody());
    }
    if (!await canShareProjectsForRequest(req, verifiedContext)) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_SHARE_DENIED' });
    }
    const sharedProjectResult = await resolveSharedProjectForPublicFile(
      resolveSharedProject,
      projectId,
      verifiedContext,
      principal,
    );
    if (!sharedProjectResult.ok) {
      return res.status(503).json({ error: 'WORKSPACE_PROJECT_OWNERSHIP_UNAVAILABLE' });
    }
    const sharedProject = sharedProjectResult.project;
    if (sharedProject?.ownerMemberId && sharedProject.ownerMemberId !== principal.memberId) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_PUBLISH_DENIED' });
    }
    const baseUrl = publicResourceHubBaseUrl();
    if (!baseUrl) {
      return res.status(502).json({ error: 'PUBLIC_FILE_URL_UNAVAILABLE' });
    }
    if (!resolveProjectDir) {
      return res.status(500).json({ error: 'PROJECT_DIR_UNAVAILABLE' });
    }

    const projectDir = await resolveProjectDir(projectId);
    let data: Buffer;
    try {
      const sourceFile = await resolvePublicSourceFile(projectDir, filePath);
      const compiled = await resolveCompiledDelivery(projectDir, filePath);
      if (!(await isShareableTaskHtmlFile(projectDir, filePath, compiled))) {
        return res.status(400).json({ error: 'HTML_NOT_SHAREABLE' });
      }
      data = compiled?.buffer ?? await readFile(sourceFile);
    } catch (error) {
      if (error instanceof CompiledArtifactUnavailableError) return res.status(409).json({ error: { code: error.code, message: error.message } });
      const code = (error as NodeJS.ErrnoException)?.code;
      return res.status(code === 'ENOENT' ? 404 : 400).json({
        error: code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'FILE_UNAVAILABLE',
      });
    }

    const resourceId = publicFileResourceIdFor(projectId, filePath, principal);
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'od-public-file-'));
    try {
      const targetFile = path.join(tempDir, filePath);
      await mkdir(path.dirname(targetFile), { recursive: true });
      await writeFile(targetFile, data);
      const metadata = {
        source: 'open-design',
        projectId,
        fileName: filePath,
      };
      await runVelaResourceCommand([
        'push',
        PUBLIC_FILE_RESOURCE_KIND,
        resourceId,
        tempDir,
        '--ref',
        PUBLIC_FILE_REF,
        '--metadata-json',
        JSON.stringify(metadata),
        '--json',
      ], principal.teamId);
      const snapshot = parseVelaResourceSnapshot(await runVelaResourceCommand([
        'snapshot',
        resourceId,
        '--ref',
        PUBLIC_FILE_REF,
        '--name',
        path.basename(filePath),
        '--json',
      ], principal.teamId));
      if (!snapshot) {
        return res.status(502).json({ error: 'PUBLIC_SNAPSHOT_UNAVAILABLE' });
      }
      const publication: PublicProjectFilePublication = {
        url: publicSnapshotFileUrl(baseUrl, snapshot.slug, filePath),
        slug: snapshot.slug,
        fileName: filePath,
      };
      try {
        publicFilePublicationStore.set(
          publicFilePublicationScope(projectId, filePath, principal),
          publication,
        );
      } catch (persistenceError) {
        try {
          await runVelaResourceCommand([
            'snapshot-redact',
            resourceId,
            snapshot.slug,
            '--json',
          ], principal.teamId);
        } catch (redactionError) {
          console.warn(
            '[od] failed to persist public project file publication; snapshot compensation also failed:',
            { persistenceError, redactionError },
          );
          const recoveryResponse = {
            error: {
              code: PUBLIC_FILE_MANUAL_REVOKE_REQUIRED,
              message:
                `The public link remains active at ${publication.url}. `
                + 'Run od project revoke-public-link with this project, file path, and URL.',
              data: {
                projectId,
                ...publication,
              },
            },
          } satisfies PublicFileManualRevokeRequiredResponse;
          return res.status(502).json(recoveryResponse);
        }
        throw persistenceError;
      }
      return res.json(publication);
    } catch (error) {
      console.warn('[od] failed to publish public project file:', error);
      return res.status(502).json({ error: 'PUBLIC_FILE_PUBLISH_UNAVAILABLE' });
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  app.delete(/^\/api\/projects\/([^/]+)\/files\/(.+)\/publish-public$/u, async (req, res) => {
    const params = req.params as unknown as { 0?: string; 1?: string };
    const projectId = String(params[0] ?? '');
    const filePath = normalizePublicFilePath(String(params[1] ?? ''));
    const slug = typeof (req.body as { slug?: unknown } | undefined)?.slug === 'string'
      ? (req.body as { slug: string }).slug.trim()
      : '';
    if (!projectId || !filePath || !slug) {
      return res.status(400).json({ error: 'invalid_public_file' });
    }
    const verification = await verifiedWorkspaceContextForRequest(req, projectId);
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    const verifiedContext = verification.context;
    const principal = publicFilePrincipal(verifiedContext);
    if (!verifiedContext || !principal) {
      return res.status(409).json(workspaceIdentityRequiredBody());
    }
    if (!await canShareProjectsForRequest(req, verifiedContext)) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_SHARE_DENIED' });
    }
    const sharedProjectResult = await resolveSharedProjectForPublicFile(
      resolveSharedProject,
      projectId,
      verifiedContext,
      principal,
    );
    if (!sharedProjectResult.ok) {
      return res.status(503).json({ error: 'WORKSPACE_PROJECT_OWNERSHIP_UNAVAILABLE' });
    }
    const sharedProject = sharedProjectResult.project;
    if (sharedProject?.ownerMemberId && sharedProject.ownerMemberId !== principal.memberId) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_PUBLISH_DENIED' });
    }
    const resourceId = publicFileResourceIdFor(projectId, filePath, principal);
    try {
      await runVelaResourceCommand([
        'snapshot-redact',
        resourceId,
        slug,
        '--json',
      ], principal.teamId);
      publicFilePublicationStore.delete(
        publicFilePublicationScope(projectId, filePath, principal),
      );
      return res.json({ ok: true, slug, fileName: filePath });
    } catch (error) {
      console.warn('[od] failed to unpublish public project file:', error);
      return res.status(502).json({ error: 'PUBLIC_FILE_UNPUBLISH_UNAVAILABLE' });
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/files\/(.+)\/publish-public$/u, async (req, res) => {
    const params = req.params as unknown as { 0?: string; 1?: string };
    const projectId = String(params[0] ?? '');
    const filePath = normalizePublicFilePath(String(params[1] ?? ''));
    if (!projectId || !filePath) {
      return res.status(400).json({ error: 'invalid_file_path' });
    }
    const verification = await verifiedWorkspaceContextForRequest(req, projectId);
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    const verifiedContext = verification.context;
    const principal = publicFilePrincipal(verifiedContext);
    if (!verifiedContext || !principal) {
      return res.status(409).json(workspaceIdentityRequiredBody());
    }
    if (!await canShareProjectsForRequest(req, verifiedContext)) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_SHARE_DENIED' });
    }
    const sharedProjectResult = await resolveSharedProjectForPublicFile(
      resolveSharedProject,
      projectId,
      verifiedContext,
      principal,
    );
    if (!sharedProjectResult.ok) {
      return res.status(503).json({ error: 'WORKSPACE_PROJECT_OWNERSHIP_UNAVAILABLE' });
    }
    const sharedProject = sharedProjectResult.project;
    if (sharedProject?.ownerMemberId && sharedProject.ownerMemberId !== principal.memberId) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_PUBLISH_DENIED' });
    }
    return res.json({
      publication: publicFilePublicationStore.get(
        publicFilePublicationScope(projectId, filePath, principal),
      ),
    });
  });

  app.post('/api/projects/:id/collab/sync-intent', async (req, res) => {
    const event = (req.body as { event?: unknown } | undefined)?.event;
    if (typeof event !== 'string' || !SYNC_INTENT_EVENTS.has(event as ProjectSyncIntentEvent)) {
      return res.status(400).json({ error: 'invalid sync intent event' });
    }
    const projectId = req.params.id;
    const verification = await verifiedWorkspaceContextForRequest(req, projectId);
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    const context = verification.context;
    const principal = contextToResourceHubPrincipal(context);

    if (event === 'project_team_share_requested') {
      if (!principal || !(await canShareProjectsForRequest(req, context))) {
        return res.status(403).json({ error: 'WORKSPACE_PROJECT_SHARE_DENIED' });
      }
      const sharerMemberId = principal.memberId;
      const existingOwnerMemberId = await resolveSharedProjectOwner?.(projectId, {
        workspaceId: context!.workspaceId,
        workspaceMemberId: context!.workspaceMemberId,
      }) ?? null;
      if (
        existingOwnerMemberId &&
        existingOwnerMemberId !== sharerMemberId
      ) {
        return res.json({
          ok: true,
          syncState: 'synced',
          publishedVersion: publishedVersion(projectId, principal),
        });
      }
      let nextPublishedVersion: number | null;
      try {
        // Only forward a folder that is actually recorded. Passing null here
        // would be serialized as an explicit clear on the team catalog and
        // could wipe an existing folder assignment (or cover digest).
        const folderId = deps.readProjectFolderId?.(projectId, context!.workspaceId) ?? undefined;
        ({ version: nextPublishedVersion } = await requestTeamShare(
          projectId,
          principal ?? sharerMemberId,
          undefined,
          folderId,
        ));
      } catch (error) {
        console.warn('[od] failed to publish team-shared project bytes:', error);
        return res.status(502).json({ error: 'TEAM_PROJECT_PUBLISH_UNAVAILABLE' });
      }
      if (nextPublishedVersion == null) {
        return res.status(502).json({ error: 'TEAM_PROJECT_PUBLISH_UNAVAILABLE' });
      }
      deps.onTeamShareStateChanged?.({
        projectId,
        principal,
        visibility: 'team',
        ownerMemberId: sharerMemberId ?? null,
        updatedByMemberId: sharerMemberId ?? null,
      });
      return res.json({
        ok: true,
        syncState: projectSyncState(projectId, principal),
        publishedVersion: nextPublishedVersion,
      });
    }

    if (event === 'project_team_unshare_requested') {
      if (!principal || !(await canShareProjectsForRequest(req, context))) {
        return res.status(403).json({ error: 'WORKSPACE_PROJECT_SHARE_DENIED' });
      }
      const callerMemberId = principal.memberId;
      const remoteOwnerMemberId = await resolveSharedProjectOwner?.(projectId, {
        workspaceId: context!.workspaceId,
        workspaceMemberId: context!.workspaceMemberId,
      }) ?? null;
      const ownerMemberId =
        remoteOwnerMemberId ?? projectOwnerMemberId(projectId, principal);
      if (ownerMemberId && ownerMemberId !== callerMemberId) {
        return res.status(403).json({ error: 'WORKSPACE_PROJECT_UNSHARE_DENIED' });
      }
      await requestTeamUnshare(projectId, principal);
      deps.onTeamShareStateChanged?.({
        projectId,
        principal,
        visibility: 'personal',
        ownerMemberId,
        updatedByMemberId: callerMemberId ?? null,
      });
    }

    res.json({ ok: true, syncState: projectSyncState(projectId, principal) });
  });

  /**
   * The one shared-project content pull flow, shared verbatim between
   * `POST /api/projects/:id/collab/pull` and the daemon-internal handle
   * (`CollabSyncRoutesHandle.pullSharedProject`, driven by the hub push
   * channel's proactive pull). Extracted so the two entry points cannot
   * drift: revocation gate → hub pull → register-on-pull → post-pull
   * signals, in that order.
   */
  async function pullSharedProjectOnce(
    projectId: string,
    principal: ResourceHubPrincipal | null,
    scope: TeamMirrorPullScope | null,
    authorizationWitness?: ProactivePullAuthorizationWitness,
    expectedVersion?: number,
    authorizedStageInvocation?: AuthorizedProactivePullInvocation,
  ): Promise<CollabSyncPullOutcome> {
    const profileReceivedAtMs =
      authorizedStageInvocation?.profileReceivedAtMs;
    type AuthorizedPullTimingPhase =
      | 'authorized-stage-started'
      | 'authorized-stage-done'
      | 'authorized-receipt-validated'
      | 'authorized-scope-revalidated'
      | 'promotion-started'
      | 'promotion-done'
      | 'version-persisted';
    const reportAuthorizedPullTiming = (
      phase: AuthorizedPullTimingPhase,
      status?: Extract<
        CollabSyncPullTimingStatus,
        'pulled' | 'staged' | 'capability-unavailable' | 'failed'
      >,
      version = expectedVersion,
    ): void => {
      reportPullTiming({
        phase,
        projectId,
        ...(version != null ? { version } : {}),
        ...(profileReceivedAtMs != null
          ? { receivedAtMs: profileReceivedAtMs }
          : {}),
        atMs: Date.now(),
        ...(status ? { status } : {}),
      });
    };
    reportPullTiming({
      phase: 'route-started',
      projectId,
      ...(expectedVersion != null ? { version: expectedVersion } : {}),
      ...(profileReceivedAtMs != null
        ? { receivedAtMs: profileReceivedAtMs }
        : {}),
      atMs: Date.now(),
    });
    let terminalStatus: 'pulled' | 'revoked' | 'register_failed' | 'threw' =
      'threw';
    let terminalVersion: number | undefined;
    const complete = (
      outcome: CollabSyncPullOutcome,
    ): CollabSyncPullOutcome => {
      terminalStatus = outcome.status;
      if (outcome.status === 'pulled' && outcome.version != null) {
        terminalVersion = outcome.version;
      }
      return outcome;
    };
    try {
    let authoritativeSharedProject: TeamProject | null = null;
    let authorizedCapabilityFallbackVersion: number | null = null;
    const authorizedPull = deps.authorizedTeamProjectPull;
    const hasStageInvocation = authorizedStageInvocation !== undefined;
    const hasAuthorizedStageBrand = Boolean(
      scope &&
      isBoundProactivePullInvocation(
        authorizedStageInvocation,
        {
          projectId,
          workspaceId: scope.workspaceId,
          resourceTeamId: scope.resourceTeamId,
          viewerMemberId: scope.viewerMemberId,
          ownerMemberId: scope.ownerMemberId,
        },
        expectedVersion,
      ),
    );
    if (hasStageInvocation && !hasAuthorizedStageBrand) {
      return complete({ status: 'register_failed' });
    }
    if (
      hasAuthorizedStageBrand &&
      (
        !authorizedStageInvocation ||
        authorizedStageInvocation.signal.aborted ||
        !authorizedStageInvocation.isStillExpected() ||
        !authorizedPull ||
        !resolvePullDir
      )
    ) {
      return complete({ status: 'register_failed' });
    }
    let authorizedPullMetadata: Record<string, unknown> | null = null;
    if (hasAuthorizedStageBrand && scope) {
      authorizedPullMetadata = await resolvePullTransferMetadata(
        projectId,
        projectStore?.get?.(projectId)?.metadata,
        null,
        async () => {
          if (!resolveSharedProject) return null;
          const sharedProject = await resolveSharedProject(projectId, scope);
          authoritativeSharedProject = sharedProject ?? authoritativeSharedProject;
          return sharedProject?.metadata ?? null;
        },
      );
      if (!authorizedPullMetadata) {
        console.warn('[od] team pull rejected: Vue artifact metadata unavailable:', {
          projectId,
        });
        return complete({ status: 'register_failed' });
      }
    }
    // Authorized staging replaces the task root. Every project transfer is a
    // whole-project transfer now, so staging is safe for all project types.
    const useAuthorizedStage = hasAuthorizedStageBrand;
    if (
      useAuthorizedStage &&
      scope &&
      authorizedPull &&
      resolvePullDir &&
      authorizedStageInvocation &&
      expectedVersion != null
    ) {
      const authorizedInvocationIsStillValid = async (): Promise<boolean> => {
        if (
          !deps.verifyWorkspaceScope ||
          !isAuthorizedProactivePullInvocation(
            authorizedStageInvocation,
            {
              projectId,
              workspaceId: scope.workspaceId,
              resourceTeamId: scope.resourceTeamId,
              viewerMemberId: scope.viewerMemberId,
              ownerMemberId: scope.ownerMemberId,
            },
            expectedVersion,
          )
        ) {
          return false;
        }
        try {
          const scopeStillAuthorized = await deps.verifyWorkspaceScope(scope);
          return (
            scopeStillAuthorized &&
            isAuthorizedProactivePullInvocation(
              authorizedStageInvocation,
              {
                projectId,
                workspaceId: scope.workspaceId,
                resourceTeamId: scope.resourceTeamId,
                viewerMemberId: scope.viewerMemberId,
                ownerMemberId: scope.ownerMemberId,
              },
              expectedVersion,
            )
          );
        } catch {
          return false;
        }
      };
      const shouldRetryStaleReceipt = async (
        error: unknown,
        attempt: number,
      ): Promise<boolean> => {
        if (
          attempt !== 0 ||
          !isAuthorizedTeamProjectPullReceiptExpired(error) ||
          authorizedStageInvocation.signal.aborted
        ) {
          return false;
        }
        return authorizedInvocationIsStillValid();
      };
      for (
        let authorizedAttempt = 0;
        authorizedAttempt < 2;
        authorizedAttempt += 1
      ) {
        if (!(await authorizedInvocationIsStillValid())) {
          return complete({ status: 'register_failed' });
        }
        let staged: StagedAuthorizedTeamProjectPull | null = null;
        reportAuthorizedPullTiming('authorized-stage-started');
        try {
          staged = await (authorizedPull.stage ?? stageAuthorizedTeamProjectPull)({
            projectId,
            liveDir: await resolvePullDir(projectId, authorizedPullMetadata),
            scope,
            expectedVersion,
            signal: authorizedStageInvocation.signal,
          });
          reportAuthorizedPullTiming('authorized-stage-done', 'staged');
        } catch (error) {
          const capabilityUnavailable =
            isAuthorizedTeamProjectPullUnavailable(error);
          reportAuthorizedPullTiming(
            'authorized-stage-done',
            capabilityUnavailable ? 'capability-unavailable' : 'failed',
          );
          if (!capabilityUnavailable) {
            if (await shouldRetryStaleReceipt(error, authorizedAttempt)) {
              continue;
            }
            console.warn('[od] authorized proactive team pull failed closed:', {
              projectId,
              version: expectedVersion,
              ...errorLogFields(error),
            });
            return complete({ status: 'register_failed' });
          }
          // Old CLIs can materialize successfully while returning no version.
          // The event version is only a proven lower bound after the legacy
          // pull and every post-pull authorization/registration gate succeeds;
          // it is never persisted as an authorized receipt.
          authorizedCapabilityFallbackVersion = expectedVersion;
        }
        if (staged) {
          let localRecordChanged = false;
          let promotionStarted = false;
          let retryAuthorizedStage = false;
          let cleanupSucceeded = true;
          try {
            validateAuthorizedTeamProjectPullReceipt(staged.receipt, {
              projectId,
              scope,
              expectedVersion,
            });
            reportAuthorizedPullTiming('authorized-receipt-validated');
            const prepared = await preparePulledProjectRegistration(
              projectId,
              scope,
              staged.stageDir,
            );
            if (!(await authorizedInvocationIsStillValid())) {
              throw new Error(
                'authorized team project scope changed before promotion',
              );
            }
            reportAuthorizedPullTiming('authorized-scope-revalidated');
            reportAuthorizedPullTiming('promotion-started');
            promotionStarted = true;
            const promotionProject = projectStore?.get?.(projectId);
            const result = await (
              authorizedPull.promote ?? promoteAuthorizedTeamProjectStage
            )({
              receipt: staged.receipt,
              liveDir: await resolvePullDir(projectId, authorizedPullMetadata),
              stageDir: staged.stageDir,
              expectedStageIdentity: staged.identity,
              journalDir: authorizedPull.journalDir,
              // A Git-backed task root is watched while it is live. Merging the
              // staged tree keeps that directory (and its handles) in place.
              promotionMode: hasGitWorktreeMetadata(promotionProject?.metadata)
                ? 'overlay'
                : 'replace',
              isScopeStillAuthorized:
                authorizedStageInvocation.isStillExpected,
              isExpectedVersion:
                authorizedStageInvocation.isStillExpected,
              validateReceipt: () =>
                validateAuthorizedTeamProjectPullReceipt(staged!.receipt, {
                  projectId,
                  scope,
                  expectedVersion,
                }),
              commit: () => {
                const committed = {
                  localRecordChanged: registerPreparedPulledProject(
                    prepared,
                    scope,
                    null,
                    staged!.receipt,
                  ),
                };
                reportAuthorizedPullTiming(
                  'version-persisted',
                  undefined,
                  staged!.receipt.version,
                );
                return committed;
              },
              onPostCommitCleanupError: (error) => {
                console.warn(
                  '[od] authorized team project committed; deferred promotion cleanup:',
                  {
                    projectId,
                    version: expectedVersion,
                    ...errorLogFields(error),
                  },
                );
              },
            });
            reportAuthorizedPullTiming('promotion-done', 'pulled');
            localRecordChanged = result.localRecordChanged;
          } catch (error) {
            if (promotionStarted) {
              reportAuthorizedPullTiming('promotion-done', 'failed');
            }
            const versionStillExpected =
              authorizedStageInvocation.isStillExpected();
            const reason = !versionStillExpected
              ? 'version-superseded'
              : 'promotion-failed';
            retryAuthorizedStage = await shouldRetryStaleReceipt(
              error,
              authorizedAttempt,
            );
            if (!retryAuthorizedStage) {
              console.warn('[od] failed to promote authorized team project', {
                projectId,
                version: expectedVersion,
                reason,
                ...errorLogFields(error),
              });
              return complete({ status: 'register_failed' });
            }
          } finally {
            try {
              await staged.cleanup();
            } catch (error) {
              cleanupSucceeded = false;
              console.warn('[od] failed to clean authorized team project stage:', {
                projectId,
                version: expectedVersion,
                ...errorLogFields(error),
              });
            }
          }
          if (retryAuthorizedStage) {
            if (!cleanupSucceeded) {
              return complete({ status: 'register_failed' });
            }
            continue;
          }
          notifyFilesChanged?.(projectId);
          if (localRecordChanged) notifyProjectMetadataChanged?.(projectId);
          markTeamProjectRevoked?.(projectId, false);
          // Real hub content is on disk and registered — the local record is no
          // longer an unmaterialized placeholder, so publishing may resume.
          markSharedProjectPlaceholder?.(projectId, false);
          return complete({
            status: 'pulled',
            version: staged.receipt.version,
          });
        }
        break;
      }
    }
    const reuseInitialAuthorization = Boolean(
      scope &&
      isFreshProactivePullAuthorizationWitness(authorizationWitness, {
        projectId,
        workspaceId: scope.workspaceId,
        resourceTeamId: scope.resourceTeamId,
        viewerMemberId: scope.viewerMemberId,
        ownerMemberId: scope.ownerMemberId,
      }, expectedVersion),
    );
    if (reuseInitialAuthorization) {
      reportPullTiming({
        phase: 'initial-authorization-reused',
        projectId,
        version: authorizationWitness!.version,
        atMs: Date.now(),
      });
    } else {
      // The initial active-scope check and authoritative catalog lookup are
      // independent, read-only safety gates. A fresh, branded proactive
      // witness already ran both immediately before this internal call; HTTP
      // callers have no path to provide one and always execute these gates.
      const initialSharedProjectRead = resolveSharedProject
        ? Promise.resolve()
            .then(() => resolveSharedProject(projectId, scope))
            .then(
              (project) => ({ ok: true as const, project }),
              () => ({ ok: false as const }),
            )
        : null;
      if (scope && !(await capturedScopeIsStillAuthorized(scope, projectId))) {
        return complete({ status: 'register_failed' });
      }
      // Revocation gate: a project may only be pulled while it is still shared
      // to the caller's team. Transient uncertainty fails closed for scoped
      // pulls; the post-transport gate below always repeats this uncached.
      if (initialSharedProjectRead) {
        let stillShared = true;
        const initialSharedProject = await initialSharedProjectRead;
        if (initialSharedProject.ok) {
         authoritativeSharedProject = initialSharedProject.project;
         // Cross-team shares: catalog ownerMemberId (team-specific)
         // differs from scope.ownerMemberId (shared space).
         // If the share record still exists, skip owner comparison.
         const shareAuthorized = !!(scope && isShareAuthorizedScope &&
           await isShareAuthorizedScope(scope, projectId));
         stillShared = authoritativeSharedProject != null &&
           (!scope || shareAuthorized ||
             authoritativeSharedProject.ownerMemberId === scope.ownerMemberId);
        } else {
          if (scope) return complete({ status: 'register_failed' });
          stillShared = true;
        }
        if (scope && !(await capturedScopeIsStillAuthorized(scope, projectId))) {
          return complete({ status: 'register_failed' });
        }
        if (!stillShared) {
          // The project has left the team: mark the stale local mirror revoked
          // so its files stop being served (files remain on disk).
          markTeamProjectRevoked?.(projectId, true);
          return complete({ status: 'revoked' });
        }
      } else if (scope) {
        return complete({ status: 'register_failed' });
      }
    }
    reportPullTiming({
      phase: 'transport-invoke',
      projectId,
      atMs: Date.now(),
    });
    const pullTransferMetadata = await resolvePullTransferMetadata(
      projectId,
      projectStore?.get?.(projectId)?.metadata,
      authoritativeSharedProject?.metadata,
    );
    if (!pullTransferMetadata) {
      console.warn('[od] team pull rejected: transfer metadata unavailable:', {
        projectId,
      });
      return complete({ status: 'register_failed' });
    }
    let result: Awaited<ReturnType<typeof pullLatest>>;
    try {
      result = await pullLatest(projectId, principal, pullTransferMetadata);
    } catch (error) {
      reportPullTiming({
        phase: 'transport-done',
        projectId,
        atMs: Date.now(),
        status: 'threw',
      });
      throw error;
    }
    reportPullTiming({
      phase: 'transport-done',
      projectId,
      ...(result.version != null
        ? { version: result.version }
        : authorizedCapabilityFallbackVersion != null
          ? { version: authorizedCapabilityFallbackVersion }
          : {}),
      atMs: Date.now(),
    });
    const materializedVersion =
      result.version ?? authorizedCapabilityFallbackVersion;
    if (materializedVersion !== null) {
      let prepared: PreparedPulledProjectRegistration | null = null;
      try {
        prepared = await preparePulledProjectRegistration(
          projectId,
          scope,
          undefined,
          pullTransferMetadata,
        );
      } catch (error) {
        console.warn('[od] failed to prepare pulled team project:', error);
        return complete({ status: 'register_failed' });
      }
      reportPullTiming({
        phase: 'registration-prepared',
        projectId,
        version: materializedVersion,
        atMs: Date.now(),
      });

      // The initial catalog result only authorized starting the transfer. The
      // owner may unshare while bytes are in flight, so scoped materialization
      // requires a second uncached authoritative read after every other async
      // metadata operation has completed.
      if (scope) {
        try {
          authoritativeSharedProject = await resolveSharedProject!(projectId, scope);
        } catch {
          return complete({ status: 'register_failed' });
        }
        if (!authoritativeSharedProject) {
          markTeamProjectRevoked?.(projectId, true);
          return complete({ status: 'revoked' });
        }
        // Cross-team shares: catalog ownerMemberId (team-specific)
        // differs from scope.ownerMemberId (shared space).
        // If the share record still exists, skip owner comparison.
        const shareAuthorizedPostTransport = !!(isShareAuthorizedScope &&
          await isShareAuthorizedScope(scope, projectId));
        if (!shareAuthorizedPostTransport &&
          authoritativeSharedProject.ownerMemberId !== scope.ownerMemberId) {
          return complete({ status: 'register_failed' });
        }
        reportPullTiming({
          phase: 'catalog-revalidated',
          projectId,
          version: materializedVersion,
          atMs: Date.now(),
        });
        // Keep this check adjacent to the synchronous SQLite transaction.
        // Nothing below may await before materializeTeamMirror revalidates the
        // binding and commits it.
        if (!(await capturedScopeIsStillAuthorized(scope, projectId))) {
          return complete({ status: 'register_failed' });
        }
        reportPullTiming({
          phase: 'scope-revalidated',
          projectId,
          version: materializedVersion,
          atMs: Date.now(),
        });
      } else if (resolveSharedProject) {
        try {
          authoritativeSharedProject = await resolveSharedProject(projectId, null);
        } catch {
          authoritativeSharedProject = null;
        }
      }
      const postTransportTransferMetadata = await resolvePullTransferMetadata(
        projectId,
        projectStore?.get?.(projectId)?.metadata,
        authoritativeSharedProject?.metadata,
      );
      if (
        !postTransportTransferMetadata
        || !samePullTransferMetadata(pullTransferMetadata, postTransportTransferMetadata)
      ) {
        console.warn('[od] team pull rejected: transfer metadata changed during transfer:', {
          projectId,
        });
        return complete({ status: 'register_failed' });
      }

      let localRecordChanged = false;
      try {
        localRecordChanged = registerPreparedPulledProject(
          prepared,
          scope,
          authoritativeSharedProject,
        );
      } catch (error) {
        console.warn('[od] failed to register pulled team project:', error);
        return complete({ status: 'register_failed' });
      }
      reportPullTiming({
        phase: 'mirror-materialized',
        projectId,
        version: materializedVersion,
        atMs: Date.now(),
      });
      // Persist the exact version before notifying readers. A file-change
      // subscriber may immediately re-check /collab/status; it must never
      // observe the new bytes paired with the previous durable cursor.
      if (scope && deps.writeMaterializedVersion) {
        try {
          reportPullTiming({
            phase: 'version-write-started',
            projectId,
            version: materializedVersion,
            atMs: Date.now(),
          });
          await deps.writeMaterializedVersion(
            projectId,
            scope,
            materializedVersion,
          );
          reportPullTiming({
            phase: 'persisted',
            projectId,
            version: materializedVersion,
            atMs: Date.now(),
          });
          try {
            await deps.onLegacyPullMaterialized?.(
              projectId,
              scope,
              materializedVersion,
            );
          } catch (error) {
            // The bytes, mirror binding, and durable cursor are already
            // committed. Coordinator notification is recoverable from that
            // cursor on its next retry and must never turn success into 502.
            console.warn(
              '[od] failed to notify proactive coordinator of legacy team pull:',
              {
                projectId,
                version: materializedVersion,
                ...errorLogFields(error),
              },
            );
          }
        } catch (error) {
          console.warn('[od] failed to persist pulled team project version:', error);
          return complete({ status: 'register_failed' });
        }
      }
      // The pull already materialized new bytes on disk at this point —
      // notify now rather than relying on the project's chokidar watcher,
      // which the pull's directory-replace can silently orphan (see
      // `notifyFilesChanged`'s doc comment). A currently-open FileViewer tab
      // for this project refreshes on the same `file-changed` path a real
      // local edit would take.
      notifyFilesChanged?.(projectId);
      if (localRecordChanged) {
        // The register above swapped the "共享项目" placeholder record for
        // the real name (or first-registered the record): push the existing
        // `project-metadata-changed` thin signal so the open project view
        // re-reads the record and the sidebar/tab title follows without a
        // manual reload (recvqhwv6RPU1j).
        notifyProjectMetadataChanged?.(projectId);
      }
      // Real hub content is on disk and registered — the local record is no
      // longer an unmaterialized placeholder, so publishing may resume.
      markSharedProjectPlaceholder?.(projectId, false);
    }
    // A successful pull means the project is shared again (or still is): clear
    // any prior revocation so its files are served normally.
    markTeamProjectRevoked?.(projectId, false);
    return complete({ status: 'pulled', version: materializedVersion });
    } finally {
      reportPullTiming({
        phase: 'route-completed',
        projectId,
        ...(terminalVersion != null ? { version: terminalVersion } : {}),
        ...(profileReceivedAtMs != null
          ? { receivedAtMs: profileReceivedAtMs }
          : {}),
        atMs: Date.now(),
        status: terminalStatus,
      });
    }
  }

  // In-flight pulls keyed by project + resource-hub scope. A hub-event
  // proactive pull and a member web's poll-triggered POST that race each
  // other coalesce onto ONE materialization (the `vela resource pull`
  // transport replaces the whole project directory, so a duplicate pull is a
  // full-tree transfer, not a cheap no-op). The scope key includes the
  // principal's team + member ids because the same project can be shared
  // under more than one scope (see `scopedProjectKey` in collab/runtime.ts) —
  // only identically-routed pulls may share a result.
  const pullsInFlight = new Map<string, Promise<CollabSyncPullOutcome>>();
  const projectPullTails = new Map<string, Promise<void>>();

  function pullSharedProjectCoalesced(
    projectId: string,
    principal: ResourceHubPrincipal | null,
    scope: TeamMirrorPullScope | null,
    authorizationWitness?: ProactivePullAuthorizationWitness,
    expectedVersion?: number,
    authorizedStageInvocation?: AuthorizedProactivePullInvocation,
  ): Promise<CollabSyncPullOutcome> {
    const mutationKey = JSON.stringify([
      projectId,
      principal?.teamId ?? null,
      principal?.memberId ?? null,
      scope?.workspaceId ?? null,
      scope?.resourceTeamId ?? null,
      scope?.viewerMemberId ?? null,
      scope?.ownerMemberId ?? null,
    ]);
    const hasInvalidAuthorizedInvocation =
      authorizedStageInvocation !== undefined &&
      !isAuthorizedProactivePullInvocation(
        authorizedStageInvocation,
        {
          projectId,
          workspaceId: scope?.workspaceId ?? '',
          resourceTeamId: scope?.resourceTeamId ?? '',
          viewerMemberId: scope?.viewerMemberId ?? '',
          ownerMemberId: scope?.ownerMemberId ?? '',
        },
        expectedVersion,
      );
    // Valid legacy and authorized callers share one exact-scope mutation key:
    // both replace the same live project tree. Invalid/stale authorized
    // invocations stay isolated so they can only fail closed, never borrow a
    // successful legacy result.
    const key = hasInvalidAuthorizedInvocation
      ? JSON.stringify([mutationKey, 'invalid-stage'])
      : mutationKey;
    const existing = pullsInFlight.get(key);
    if (existing) {
      if (!authorizedStageInvocation) return existing;
      return existing.then((outcome) =>
        isAuthorizedProactivePullInvocation(
          authorizedStageInvocation,
          {
            projectId,
            workspaceId: scope?.workspaceId ?? '',
            resourceTeamId: scope?.resourceTeamId ?? '',
            viewerMemberId: scope?.viewerMemberId ?? '',
            ownerMemberId: scope?.ownerMemberId ?? '',
          },
          expectedVersion,
        )
          ? outcome
          : { status: 'register_failed' },
      );
    }
    const transferToken = scope
      ? deps.beginContentTransfer?.(projectId, scope, expectedVersion)
      : undefined;
    const previous = projectPullTails.get(projectId) ?? Promise.resolve();
    let run!: Promise<CollabSyncPullOutcome>;
    run = (async () => {
      let outcome: CollabSyncPullOutcome | null = null;
      try {
        await previous.catch(() => undefined);
        outcome = await pullSharedProjectOnce(
          projectId,
          principal,
          scope,
          authorizationWitness,
          expectedVersion,
          authorizedStageInvocation,
        );
        return outcome;
      } finally {
        if (scope && transferToken) {
          deps.finishContentTransfer?.(
            projectId,
            scope,
            transferToken,
            outcome?.status === 'pulled'
              ? outcome.version ?? expectedVersion
              : expectedVersion,
          );
        }
        if (pullsInFlight.get(key) === run) {
          pullsInFlight.delete(key);
        }
      }
    })();
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    projectPullTails.set(projectId, tail);
    void tail.finally(() => {
      if (projectPullTails.get(projectId) === tail) {
        projectPullTails.delete(projectId);
      }
    });
    pullsInFlight.set(key, run);
    return run;
  }

 app.post('/api/projects/:id/collab/pull', async (req, res) => {
   const projectId = req.params.id;
   const { verification, principal, scope } =
     await pullAccessForRequest(projectId, req);
    // Share-based fallback: the caller may be a Shared Space member who
    // received a share but is NOT a member of the project's home workspace.
    // The HDW cloud client uses a shared bearer token, so the actual content
    // pull does not check per-user team membership — only this daemon-level
    // gate does. Verify the share record and construct the scope from it.
    // This fallback covers both cases: verification failed (not a team member)
    // and verification passed but no principal/scope was resolved.
    if (!verification.ok || !principal || !scope) {
     if (!resolveShareAccess) {
        if (!verification.ok) {
          return sendWorkspaceVerificationFailure(res, verification);
        }
       return res.status(403).json({ error: 'WORKSPACE_PROJECT_PULL_DENIED' });
     }
     let shareScope: NonNullable<typeof scope> | null = null;
     try {
       shareScope = await resolveShareAccess(projectId, req);
     } catch {
       shareScope = null;
     }
     if (!shareScope) {
       return res.status(403).json({ error: 'WORKSPACE_PROJECT_PULL_DENIED' });
     }
     const sharePrincipal: ResourceHubPrincipal = {
       memberId: shareScope.ownerMemberId,
       teamId: shareScope.resourceTeamId,
       role: 'member',
       lifecycleState: 'active',
       workspaceType: 'team',
     };
     const outcome = await pullSharedProjectCoalesced(projectId, sharePrincipal, shareScope);
     if (outcome.status === 'revoked') {
       return res.status(403).json({ error: 'WORKSPACE_PROJECT_PULL_DENIED' });
     }
     if (outcome.status === 'register_failed') {
       return res.status(502).json({ error: 'TEAM_PROJECT_PULL_REGISTER_UNAVAILABLE' });
     }
     return res.json({ ok: true, version: outcome.version });
   }
   const outcome = await pullSharedProjectCoalesced(projectId, principal, scope);
    if (outcome.status === 'revoked') {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_PULL_DENIED' });
    }
    if (outcome.status === 'register_failed') {
      return res.status(502).json({ error: 'TEAM_PROJECT_PULL_REGISTER_UNAVAILABLE' });
    }
    res.json({ ok: true, version: outcome.version });
  });

  app.put('/api/projects/:id/collab/bootstrap', async (req, res) => {
    const projectId = req.params.id;
    // This endpoint materializes local authority state, so it deliberately uses
    // the fresh mutation verifier and uncached owner lookup, never status's
    // bounded read lease. PUT is idempotent and lets the sidecar safely replay
    // one request on a reset reused socket.
    const { verification, principal, scope } =
      await pullAccessForRequest(projectId, req);
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    if (!principal || !scope) {
      return res.status(404).json({ error: 'TEAM_PROJECT_NOT_FOUND' });
    }
    let awaitingFirstMaterialization: boolean;
    try {
      await ensureReopenableSharedProjectPlaceholder(projectId, scope);
      awaitingFirstMaterialization = ensureTeamBoundSharedProjectPlaceholder(
        projectId,
        scope,
      );
    } catch {
      return res.status(503).json({ error: 'TEAM_PROJECT_BOOTSTRAP_UNAVAILABLE' });
    }
    if (awaitingFirstMaterialization) {
      materializePlaceholderOnOpen(projectId, req, {
        ownerMemberId: scope.ownerMemberId,
        callerIsOwner: scope.ownerMemberId === scope.viewerMemberId,
      });
    }
    return res
      .status(awaitingFirstMaterialization ? 202 : 200)
      .json({ ok: true, awaitingFirstMaterialization });
  });

  app.get('/api/projects/:id/collab/status', async (req, res) => {
    const projectId = req.params.id;
    if (isTeamProjectRevoked?.(projectId)) {
      return res.status(404).json({ error: 'PROJECT_NOT_FOUND' });
    }
    const {
      verification,
      context,
      principal,
      workspaceId: resolvedWorkspaceId,
    } = await statusIdentityForRequest(projectId, req);
    if (!verification.ok || !context || !resolvedWorkspaceId) {
      // Resource recipients need no membership in the owner's workspace.
      // Revalidate their grant for this read; mutation routes keep requiring
      // ordinary workspace writer authority.
      const shareScope = resolveShareAccess
        ? await withStatusTimeout(resolveShareAccess(projectId, req), null)
        : null;
      if (shareScope?.viewerMemberId && shareScope.ownerMemberId && shareScope.resourceTeamId) {
        const ownerPrincipal: ResourceHubPrincipal = {
          teamId: shareScope.resourceTeamId,
          memberId: shareScope.ownerMemberId,
          role: 'member',
          lifecycleState: 'active',
          workspaceType: 'team',
        };
        const head = await withStatusTimeout(
          publishedHead(projectId, ownerPrincipal),
          publishedVersion(projectId, ownerPrincipal),
        );
        return res.json({
          publishedVersion: head,
          materializedVersion: deps.readMaterializedVersion?.(projectId, shareScope) ?? null,
          contentTransferState: deps.readContentTransferState?.(projectId, shareScope) ?? null,
          awaitingFirstMaterialization: Boolean(
            projectStore?.get && isUnmaterializedSharedPlaceholder(projectStore.get(projectId)),
          ),
          syncState: 'synced',
          ownerMemberId: shareScope.ownerMemberId,
        });
      }
    }
    if (!verification.ok) {
      return sendWorkspaceVerificationFailure(res, verification);
    }
    if (!context || !resolvedWorkspaceId) {
      return res.status(403).json({ error: 'WORKSPACE_PROJECT_STATUS_DENIED' });
    }
    let syncState = projectSyncState(projectId, principal);
    let ownerMemberId = projectOwnerMemberId(projectId, principal);
    let ownerDisplayName: string | undefined;
    let ownerRole: 'owner' | 'admin' | 'member' | undefined;
    // Resolve ownership first through the CACHED hub owner lookup. This decides
    // whether the project is shared at all — and a project that is local-only AND
    // unowned on the hub is a genuine personal project with no hub-published head.
    // Answering its version from local state lets us skip the uncached ~2s
    // publishedHead round-trip that otherwise ran on every status poll. That hub
    // call was the reason a member's OWN project flashed the "shared read-only"
    // notice for seconds after opening: the front end fails closed until
    // /collab/status confirms ownership, so a slow status made the flash long.
    const statusOwnerResolver =
      resolveSharedProjectOwnerForStatus ?? resolveSharedProjectOwner;
    if (ownerMemberId == null && statusOwnerResolver) {
      try {
        const hubOwner =
          resolvedWorkspaceId && principal?.memberId
            ? await withStatusTimeout(
                statusOwnerResolver(projectId, {
                  workspaceId: resolvedWorkspaceId,
                  workspaceMemberId: principal.memberId,
                }),
                null,
              )
            : null;
        if (hubOwner != null) {
          if (syncState === 'local_only') syncState = 'synced';
          ownerMemberId = hubOwner;
        }
      } catch {
        // Hub unavailable: fall back to the local state.
      }
    }
    // A first Team share that failed was rolled back to personal on disk with
    // sync_state='sync_failed'. It has no hub record, so every resolver above
    // answers local-only/unowned. Fail open to the recorded creator only: they
    // are the one member who may retry, and status must not flip the project to
    // the read-only "shared by someone else" presentation on open.
    if (
      syncState === 'local_only'
      && ownerMemberId == null
      && principal?.memberId
      && resolvedWorkspaceId
      && deps.readFailedTeamProjectBinding
    ) {
      const failedBinding = deps.readFailedTeamProjectBinding(projectId);
      if (
        failedBinding
        && failedBinding.workspaceId === resolvedWorkspaceId
        && failedBinding.visibility === 'personal'
        && failedBinding.syncState === 'sync_failed'
        && failedBinding.createdByWorkspaceMemberId === principal.memberId
      ) {
        syncState = 'sync_failed';
        ownerMemberId = principal.memberId;
      }
    }
    // Cross-workspace owner override: the HDW cloud catalog (and the local
    // owners/scopedOwners maps populated from it) can still carry the
    // personal-space (default team) member ID after a cross-workspace
    // transfer. The same user has different member IDs across workspaces,
    // so when the resolved owner matches the default-team member ID AND the
    // caller's workspace context gives them a different member ID, substitute
    // the caller's workspace member ID. This keeps /collab/status's
    // ownerMemberId aligned with the project workspace scope so the
    // frontend's isOwner check resolves correctly.
    const defaultMemberId = getTeamMemberId(getDefaultTeamId());
    if (
      ownerMemberId
      && defaultMemberId
      && ownerMemberId === defaultMemberId
      && principal?.memberId
      && principal.memberId !== defaultMemberId
    ) {
      ownerMemberId = principal.memberId;
    }
    // The caller owns the project when the resolved owner id matches their own
    // member id. Keep their editable surface available from local status.
    // Their writable copy reconciles separately from the member pull loop.
    const callerIsOwner =
      ownerMemberId != null && principal?.memberId != null && ownerMemberId === principal.memberId;
    const statusTransferScope =
      resolvedWorkspaceId
      && principal
      && ownerMemberId
        ? {
            workspaceId: resolvedWorkspaceId,
            resourceTeamId: principal.teamId,
            viewerMemberId: principal.memberId,
            ownerMemberId,
          }
        : null;
    // Anyone opening a shared project absent from this daemon's local DB needs
    // the placeholder so the project's other routes stop 404ing while the pull
    // runs (see ensureSharedProjectPlaceholder). This covers BOTH a member
    // viewing someone else's shared project AND an owner opening their OWN shared
    // project that was created/shared on another machine (or attributed to them
    // by a smoke test) and never materialized here. The placeholder opens the
    // conversation, event and tab routes while the initial pull runs. ensureSharedProjectPlaceholder no-ops once the project
    // is known locally, so an owner's normal local project is untouched. The web
    // polls /collab/status on open, so this fires before the conversations/events
    // retry storm builds up.
    if (ownerMemberId) {
      await withStatusTimeout(
        ensureReopenableSharedProjectPlaceholder(projectId, statusTransferScope),
        undefined,
      );
      ensureSharedProjectPlaceholder(projectId);
    }
    // Whether this daemon's only local record for the project is still an
    // unmaterialized placeholder. Purely local and synchronous — it needs no
    // hub round-trip, which is exactly why it is the signal the client can act
    // on from the FIRST status response (see `awaitingFirstMaterialization` on
    // CollabSyncStatusResponse).
    const awaitingFirstMaterialization = Boolean(
      projectStore?.get && isUnmaterializedSharedPlaceholder(projectStore.get(projectId)),
    );
    if (awaitingFirstMaterialization) {
      materializePlaceholderOnOpen(projectId, req, {
        ownerMemberId,
        callerIsOwner,
      });
    }
    if (!awaitingFirstMaterialization && callerIsOwner && principal && syncState === 'synced') {
      deps.reconcileOwnerContent?.(projectId, principal);
    }
    // A verified local mirror binding is enough to return shared identity and
    // unlock presence immediately. The owner-name directory and published-head
    // calls are remote enrichment: neither may hold this status response open.
    // Cache them by the exact viewer/team/owner/project tuple so a later poll can
    // consume the result without leaking it across workspace scopes. Unknown local
    // ownership still fails closed above; this path never guesses an owner. The
    // web's default status poll is 5s, so settled enrichment becomes visible on
    // the next poll (<=5s); this local-first fix does not add another SSE contract.
    const needsHubHead = (syncState !== 'local_only' || ownerMemberId != null) && !callerIsOwner;
    const enrichmentKey = JSON.stringify([
      resolvedWorkspaceId ?? '',
      principal?.teamId ?? '',
      principal?.memberId ?? '',
      ownerMemberId ?? '',
      projectId,
    ]);
    const cachedOwnerName = readLruEntry(ownerEnrichmentCache, enrichmentKey);
    const ownerNameEntry = cachedOwnerName?.entry ?? null;
    if (ownerNameEntry) {
      ownerDisplayName = ownerNameEntry.displayName;
      ownerRole = ownerNameEntry.role;
    }
    if (
      ownerMemberId &&
      resolvedWorkspaceId &&
      context &&
      principal &&
      !callerIsOwner &&
      resolveOwnerDisplayName &&
      (!cachedOwnerName || Date.now() - cachedOwnerName.resolvedAt >= OWNER_ENRICHMENT_TTL_MS) &&
      !ownerEnrichmentInFlight.has(enrichmentKey)
    ) {
      const refreshOwner = resolveOwnerDisplayName(ownerMemberId, context)
        .then((entry) => {
          writeLruEntry(ownerEnrichmentCache, enrichmentKey, {
            entry,
            resolvedAt: Date.now(),
          });
        })
        .catch(() => undefined)
        .finally(() => {
          if (ownerEnrichmentInFlight.get(enrichmentKey) === refreshOwner) {
            ownerEnrichmentInFlight.delete(enrichmentKey);
          }
        });
      ownerEnrichmentInFlight.set(enrichmentKey, refreshOwner);
    }

    let headResult =
      readLruEntry(headEnrichmentCache, enrichmentKey) ??
      { head: publishedVersion(projectId, principal), scope: null };
    if (needsHubHead && !headEnrichmentInFlight.has(enrichmentKey)) {
      const expectedWorkspaceId = resolvedWorkspaceId;
      const expectedPrincipal = principal;
      const expectedOwnerMemberId = ownerMemberId;
      const refreshHead = (async () => {
        const { principal: resourcePrincipal, scope } =
          await pullAccessForRequest(
            projectId,
            req,
            expectedOwnerMemberId,
            {
              principal: expectedPrincipal,
              workspaceId: expectedWorkspaceId,
            },
          );
        if (
          !scope ||
          !expectedPrincipal ||
          scope.workspaceId !== expectedWorkspaceId ||
          scope.resourceTeamId !== expectedPrincipal.teamId ||
          scope.viewerMemberId !== expectedPrincipal.memberId ||
          scope.ownerMemberId !== expectedOwnerMemberId
        ) {
          return;
        }
        const head = await publishedHead(projectId, resourcePrincipal);
        writeLruEntry(headEnrichmentCache, enrichmentKey, { head, scope });
      })()
        .catch(() => undefined)
        .finally(() => {
          if (headEnrichmentInFlight.get(enrichmentKey) === refreshHead) {
            headEnrichmentInFlight.delete(enrichmentKey);
          }
        });
      headEnrichmentInFlight.set(enrichmentKey, refreshHead);
    }
    const transferScope = statusTransferScope;
    const materializedScope = callerIsOwner ? transferScope : headResult.scope;
    let materializedVersion: number | null = null;
    if (materializedScope && deps.readMaterializedVersion) {
      try {
        materializedVersion =
          deps.readMaterializedVersion(projectId, materializedScope) ?? null;
      } catch {
        materializedVersion = null;
      }
    }
    res.json({
      publishedVersion: headResult.head,
      materializedVersion,
      contentTransferState:
        transferScope
          ? deps.readContentTransferState?.(projectId, transferScope) ?? null
          : null,
      awaitingFirstMaterialization,
      syncState,
      ownerMemberId,
      ...(ownerDisplayName ? { ownerDisplayName } : {}),
      ...(ownerRole ? { ownerRole } : {}),
    });
  });

  return {
    async pullSharedProject(
      projectId: string,
      scope: TeamMirrorPullScope,
      authorizationWitness?: ProactivePullAuthorizationWitness,
      expectedVersion?: number,
      authorizedStageInvocation?: AuthorizedProactivePullInvocation,
    ): Promise<CollabSyncPullOutcome> {
      const principal: ResourceHubPrincipal = {
        teamId: scope.resourceTeamId,
        memberId: scope.ownerMemberId,
        role: 'member',
        lifecycleState: 'active',
        workspaceType: 'team',
      };
      return pullSharedProjectCoalesced(
        projectId,
        principal,
        scope,
        authorizationWitness,
        expectedVersion,
        authorizedStageInvocation,
      );
    },
    async waitForProjectContentTransfer(projectId: string): Promise<void> {
      await projectPullTails.get(projectId);
    },
  };
}
