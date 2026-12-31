import { bindTemplateConversation } from '../../services/community-template-context.js';
import {
  PROJECT_COVER_CHECK_MAX_TASK_IDS,
  validOverviewPath,
  type GetUedroReviewResponse,
  type ProjectCoverCheckRequest,
  type ProjectCoverCheckResponse,
  type ProjectCoverCheckTask,
  type ProjectPreviewUrlResponse,
  type SetUedroReviewResponse,
  type WorkspaceOverviewFileMove,
} from '@open-design/contracts';
import { HdwCloudError } from '../../integrations/hdw-cloud.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { load } from 'cheerio';
import { buildNativeScrollbarsScript } from '@open-design/components/overlay-scrollbars-runtime';
import type { Express, Request, Response } from 'express';
import { applyProjectFileTextEdits, automaticStrategyTaskProfileForProjectMetadata, DEVELOPMENT_PREVIEW_TAB_ID, projectFileTextPatchSchema, type ChatSessionMode, type LocalCatalogScope, type PluginManifest, type PreviewComment, type ProjectDesignTokenSuggestionProp, type ProjectDesignTokenSuggestionQuery, type ProjectFile, type ProjectFileTextPreviewResponse, type ProjectFileVersion, type ProjectFileVersionPromptSource, type ProjectFileVersionSource, type ProjectFileVersionWarning, type ProjectMetadata, type ProjectSyncState, type ProjectTabsState, type RestoreProjectAutomaticScenarioRequest, type RestoreProjectAutomaticScenarioResponse, type SetProjectLinkedDirAccessResponse, type TaskContextProject, type WorkspaceCollabContext } from '@open-design/contracts';
import {
  PREVIEW_OBSERVABILITY_BRIDGE_MARKER,
  buildPreviewBaseHrefBridge,
  buildPreviewObservabilityBridge,
} from '@open-design/contracts/runtime/preview-observability';
import {
  createPoweredPreviewScanner,
  buildPreviewFocusGuard,
  buildPreviewRedirectGuard,
  buildPreviewSandboxShim,
  PREVIEW_NESTED_PRELOAD_MAX_HTML_BYTES,
  PREVIEW_URL_GUARD_MAX_HTML_BYTES,
  previewHtmlHasLoadTimeLocationNavigation,
  previewHtmlKeepsLegacyTransport,
  previewHtmlNeedsDocumentUrl,
  previewHtmlWritesSrcdoc,
} from '@open-design/contracts/runtime/preview-guards';
import { readMeta as readBrandMeta } from '../../brands/store.js';
import { createProjectArtifactFile } from '../../artifacts/create.js';
import { resolveBuiltPreviewHtml, resolveBuiltPreviewDocument } from '../../artifacts/built-preview.js';
import { prepareApplicationBuild } from '../../artifacts/application-build.js';
import type { ApplicationPreviews } from '../../artifacts/application-preview.js';
import { captureHtmlThumbnails, thumbnailBatchSize } from '../../browser/html-thumbnails.js';
import { createHtmlThumbnailCache } from '../../artifacts/html-thumbnail-cache.js';
import { gitPreviewResourcePath } from '../../artifacts/preview-resource-path.js';
import { findBufferedPreviewRuntimeFile, findPreviewModulePreloadDependencies, readPinnedPreviewRuntimeFile } from '../../artifacts/preview-module-dependencies.js';
import { assertDependencyWritable, bindTaskDependency, checkTaskDependencyAccess, copyTaskDependencies, dependencyForPath, TaskDependencyError, type beginTaskDependencyAccess } from '../../artifacts/task-dependencies.js';
import {
  copyPreparedApplicationBuilds,
  hasGitWorktreeMetadata,
  mimeFor,
  resolveProjectFilePath,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
} from '../../projects.js';
import {
  classifyHtmlPreviewPath,
  firstMissingHtmlAsset,
  HtmlPreviewStatusCache,
  resolveHtmlMultiView,
} from '../../artifacts/html-preview-status.js';
import { gitContextRunnerPath } from '../../git-cache-paths.js';
import { isInsideDirectory } from '../../linked-dirs.js';
import { isTaskProcessPath } from '../../runtimes/task-process-context.js';
import {
  LINKED_DIR_ACCESS_REQUEST_EVENT,
  LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
  type CreateLinkedDirAccessRequestResponse,
  type LinkedDirAccessDecision,
  type LinkedDirAccessRequestResponse,
  type LinkedDirAccessRequestsResponse,
  type LinkedDirAccessSsePayload,
  type ResolveLinkedDirAccessRequestResponse,
} from '@open-design/contracts';
import {
  createLinkedDirAccessRequest,
  getLinkedDirAccessDecision,
  getLinkedDirAccessRequest,
  getRunLinkedDirAccess,
  isCurrentDirectoryAction,
  listLinkedDirAccessDecisions,
  listPendingLinkedDirAccessRequests,
  normalizeLinkedDirAccessReason,
  recordLinkedDirAccessDecision,
  requiresDirectoryWriteApproval,
  resolveLinkedDirAccessRequest,
  resolveWritableLinkedDir as resolveLinkedDirWriteTarget,
} from '../../services/linked-dir-access-requests.js';
import { isLikelyBlankCover, normalizeProjectCover, renderProjectCover, selectProjectCoverEntry } from '../../artifacts/project-cover.js';
import { createProjectCoverQueue } from '../../artifacts/project-cover-queue.js';
import {
  type ProjectCoverMetadata,
  readProjectCover,
  resolveProjectCoverTempPath,
  resolveProjectCoverWritePath,
  resolveReadableProjectCoverPath,
} from '../../artifacts/project-cover-storage.js';
import { ArtifactPublicationBlockedError } from '../../artifacts/publication-guard.js';
import { ArtifactRegressionError } from '../../artifacts/stub-guard.js';
import {
  ensureCurrentProjectFileVersion,
  isProjectFileVersionPath,
  listProjectFileVersions,
  markProjectFileVersionStoreDeleted,
  readProjectFileVersion,
  renameProjectFileVersionStore,
  withProjectFileVersionLock,
} from '../../project-file-versions.js';
import { buildProjectDesignTokenSuggestions } from '../../project-design-token-suggestions.js';
import {
  FIRST_PARTY_ATOMS,
  buildConnectorProbe,
  getInstalledPlugin,
  listInstalledPlugins,
  automaticScenarioTaskProfile,
  createAutomaticProjectStrategyBinding,
  createProjectExampleBinding,
  digestExampleSkillManifest,
  InvalidProjectExampleBindingError,
  readVerifiedProjectScenarioBinding,
  readVerifiedProjectStrategyBinding,
  resolvePluginSnapshot,
  restoreProjectSnapshotLink,
  type ResolveSnapshotError,
  type ResolveSnapshotOk,
} from '../../plugins/index.js';
import { connectorService } from '../../connectors/service.js';
import type { ProjectPreviewWorkspace, PublishedProjectPreview, RouteDeps } from '../../server-context.js';
import { listSkills } from '../../skills.js';
import { isSafeId } from '../../projects.js';
import { recoverManagedProjects } from '../../services/managed-project-recovery.js';
import { isCompiledOutputFile } from '../../artifacts/compiled-artifact.js';
import { withCompiledOutputLock } from '../../services/source-sync/compiled-output-lock.js';
import type { SourceSyncRouteHost } from '../../services/source-sync/host.js';
import {
  completeVueArtifactDetectionFromMetadata,
  copyVueArtifactMetadata,
  inspectProjectVueArtifacts,
  isVueArtifactCheckComplete,
  isConfirmedVueProjectMetadata,
  withoutVueArtifactMetadata,
  type VueArtifactDetection,
} from '../../projects/vue-artifact.js';
import {
  getDefaultTeamId,
  getSharedSpaceMemberId,
  getSharedSpaceTeamId,
  getTeamMemberId,
} from '../../ids.js';
import { isUnmaterializedSharedPlaceholder } from '../../collab/shared-project-placeholder.js';
import {
  ensureTeamProjectCommentConversations,
  getFirstProjectConversation,
  SYNC_KEEPS_UPDATED_AT,
  setProjectFolder,
  accumulateUsedSkillIds,
} from '../../db.js';
import {
  BUILT_IN_PROJECT_LOCATION_ID,
  ProjectLocationUnavailableError,
  allProjectLocations,
  createLocationProjectDir,
  ensureProjectLocation,
  scanProjectLocation,
  writeProjectManifest,
} from '../../project-locations.js';
import { parseOrchestratorWorkspace } from '../../workspace-contract.js';
import {
  prepareProjectGitWorktree,
  removeProjectGitRuntimeRunner,
  removeProjectGitWorktree,
} from '../../git-workspace.js';
import { checkProjectGitConnection, isSupportedGitRemoteUrl } from '../git-remote-branches.js';
import { registerProjectConversationRoutes } from './conversations.js';
import { registerProjectDependencyRoutes, sendDependencyAccessFailure } from './dependencies.js';
import { PROJECT_CONTEXT_TOOL_ENDPOINT, PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT } from '../../tool-tokens.js';
import type { createToolRequestAuth } from '../../http/tool-request-auth.js';
import { workspaceProjectGroupCountProperties } from './analytics.js';
import type { ProjectCommentWorkspaceContextResolution } from './comments.js';
import {
  projectResourceIdFor,
  velaProjectSyncStateToProject,
  type VelaTeamProjectCatalogClient,
  type VelaTeamProjectRecord,
} from '../../integrations/vela-team-projects.js';
import type { ResourceHubPrincipal } from '../../collab/resource-principal.js';
import {
  refuseTeamShareScope,
  type TeamShareScopeRefusal,
  type WorkspaceTypeRegistry,
} from '../../collab/team-share-scope.js';
import {
  headerValue,
  isWorkspaceResourceLocked as isWorkspaceLocked,
  workspaceResourceAccess,
  workspaceResourceContext as workspaceProjectContext,
  workspaceResourceContextFromRequest as workspaceProjectContextFromRequest,
  workspaceResourceContextFromVerified,
  type VerifyWorkspaceRequestAuthority,
  type WorkspaceResourceAccessInput,
  type WorkspaceResourceContext,
  type WorkspaceResourceMutationCapability,
} from '../../collab/workspace-resource-mutation.js';
import {
  resolveLocalProjectWorkspaceScope,
} from '../../collab/project-workspace-scope.js';
import {
  createAuthorizeProjectRequest,
  enforceLocalProjectDataPlaneRequest,
  type AuthorizeProjectRequest,
} from '../../collab/project-request-authority.js';
import {
  bindCreatedProjectToWorkspace,
  createCreatedProjectWorkspaceResolver,
  CreatedProjectWorkspaceResolutionError,
  localProjectWorkspaceAttribution,
  type CreatedProjectWorkspaceResolver,
} from '../../collab/created-project-workspace.js';
import { localPluginRegistryScope } from '../../plugins/local-source.js';
import {
  workspaceContextFromDirectoryItem,
  type WorkspaceDirectoryFetchResult,
} from '../../collab/vela-workspace-context.js';
import { getSsoUser } from '../../sso-user.js';
import { cancelRunsOwnedBy } from './cancel-owned-runs.js';
import type { LintArtifactRequest, LintArtifactResponse } from '@open-design/contracts';
import type { DesignSystemSummary, UserDesignSystemInput } from '../../design-systems/index.js';

export function rewriteOutsideExecutableHtmlRanges(
  html: string,
  rewriteChunk: (chunk: string) => string,
): string {
  const $ = load(html, { sourceCodeLocationInfo: true }, false);
  const scriptRanges = $('script')
    .toArray()
    .flatMap((node) => {
      const location = node.sourceCodeLocation;
      if (!location?.startTag) return [];
      const startTag = html.slice(location.startTag.startOffset, location.startTag.endOffset);
      const isSelfClosingForeignScript = node.namespace !== 'http://www.w3.org/1999/xhtml'
        && startTag.endsWith('/>');
      return [{
        start: location.startTag.endOffset,
        end: location.endTag?.startOffset
          ?? (isSelfClosingForeignScript ? location.startTag.endOffset : html.length),
      }];
    });
  const executableAttributeRanges = $('*')
    .toArray()
    .flatMap((node) => {
      const sourceLocation = node.sourceCodeLocation;
      if (!sourceLocation || !('attrs' in sourceLocation)) return [];
      const attributes = sourceLocation.attrs as Record<string, {
        startOffset: number;
        endOffset: number;
      }> | undefined;
      const element = node as Extract<typeof node, { attribs: Record<string, string> }>;
      // parse5 stores namespaced values by local name and keeps their source prefix separately.
      const valuesBySourceName = new Map(Object.entries(element.attribs).map(([localName, value]) => {
        const prefix = element['x-attribsPrefix']?.[localName];
        return [(prefix ? `${prefix}:${localName}` : localName).toLowerCase(), value] as const;
      }));
      return Object.entries(attributes ?? {}).flatMap(([name, location]) => {
        const normalizedName = name.toLowerCase();
        const value = valuesBySourceName.get(normalizedName) ?? '';
        const normalizedSchemeValue = value.replace(/[\t\n\r]/g, '');
        if (
          normalizedName.startsWith('on')
          || normalizedName === 'srcdoc'
          || /^\s*(?:javascript|vbscript|data):/i.test(normalizedSchemeValue)
        ) {
          return [{ start: location.startOffset, end: location.endOffset }];
        }
        return [];
      });
    });
  const protectedRanges = [...scriptRanges, ...executableAttributeRanges]
    .sort((left, right) => left.start - right.start)
    .reduce<Array<{ start: number; end: number }>>((ranges, range) => {
      const previous = ranges.at(-1);
      if (!previous || range.start > previous.end) {
        ranges.push({ ...range });
      } else {
        previous.end = Math.max(previous.end, range.end);
      }
      return ranges;
    }, []);

  let markerPrefix: string | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate = `__OD_PROTECTED_HTML_RANGE_${randomUUID()}_`;
    if (!html.includes(candidate)) {
      markerPrefix = candidate;
      break;
    }
  }
  if (!markerPrefix) throw new Error('Unable to allocate protected HTML marker');

  const protectedValues: Array<{ marker: string; value: string }> = [];
  let maskedHtml = '';
  let cursor = 0;
  for (const [index, range] of protectedRanges.entries()) {
    const marker = `${markerPrefix}${index}__`;
    maskedHtml += html.slice(cursor, range.start);
    maskedHtml += marker;
    protectedValues.push({ marker, value: html.slice(range.start, range.end) });
    cursor = range.end;
  }
  maskedHtml += html.slice(cursor);

  let rewrittenHtml = rewriteChunk(maskedHtml);
  for (const { marker, value } of protectedValues) {
    rewrittenHtml = rewrittenHtml.split(marker).join(value);
  }
  return rewrittenHtml;
}

/** Paths from a `?files=a,b` or repeated `?files=` query, de-duplicated and bounded. */
function requestedHtmlPreviewPaths(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return [...new Set(values.map(value => String(value).trim()).filter(Boolean))].slice(0, 200);
}

function parseLocalCatalogScope(value: unknown, field: string): LocalCatalogScope | null {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object') {
    throw new Error(`${field} must contain workspaceId and workspaceMemberId`);
  }
  const record = value as Record<string, unknown>;
  const workspaceId = typeof record.workspaceId === 'string'
    ? record.workspaceId.trim()
    : '';
  const workspaceMemberId = typeof record.workspaceMemberId === 'string'
    ? record.workspaceMemberId.trim()
    : '';
  if (!workspaceId || !workspaceMemberId) {
    throw new Error(`${field} must contain workspaceId and workspaceMemberId`);
  }
  return { workspaceId, workspaceMemberId };
}

function sameLocalCatalogScopes(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export interface RegisterProjectRoutesDeps extends RouteDeps<'db' | 'design' | 'http' | 'paths' | 'projectStore' | 'projectFiles' | 'conversations' | 'templates' | 'status' | 'events' | 'ids' | 'telemetry' | 'appConfig' | 'agents' | 'validation' | 'collabSync' | 'auth'> {
  /** Drops a deleted task's pending source-sync state. */
  sourceSync?: SourceSyncRouteHost;
  onLocalCommentsChanged?: (projectId: string) => void;
  /**
   * Push the `project-metadata-changed` thin signal after a background
   * metadata write this route owns, so an open view re-fetches the record
   * instead of keeping the value the response carried.
   */
  notifyProjectMetadataChanged?: (projectId: string) => void;
  pluginScope?: {
    loadRegistry: (options: {
      workspaceId?: string | null;
      workspaceMemberId?: string | null;
    }) => Promise<Parameters<typeof resolvePluginSnapshot>[0]['registry']>;
    getPlugin: (
      id: string,
      options: { workspaceId: string | null; workspaceMemberId: string | null },
    ) => Promise<unknown | null>;
    getLocalPluginBySource?: (
      id: string,
      source: string,
    ) => Promise<Parameters<typeof resolvePluginSnapshot>[0]['plugin'] | null>;
  };
  teamProjectCatalog?: VelaTeamProjectCatalogClient;
  /** Bounded authoritative verifier for idempotent Workspace project reads. */
  verifyWorkspaceReadAuthority?: VerifyWorkspaceRequestAuthority;
  /** Authoritative verifier for every Workspace-bound project mutation. */
  verifyWorkspaceRequestAuthority?: VerifyWorkspaceRequestAuthority;
  /**
   * Cached-only authority verifier for deleting a personal, local-only
   * project. It must never start network I/O; all other mutations continue
   * through `verifyWorkspaceRequestAuthority`.
   */
  verifyPersonalProjectDeleteLeaseAuthority?: VerifyWorkspaceRequestAuthority;
  /** Shared local binding gate for all project data-plane routes. */
  authorizeProjectRequest?: AuthorizeProjectRequest;
  /** Startup-hydrated O(1) quarantine lookup for stale Team mirrors. */
  isProjectRevoked?: (projectId: string) => boolean;
  /** Durable first-open placeholder stamp lookup. */
  isProjectUnmaterializedPlaceholder?: (projectId: string) => boolean;
  /** Stop previews and runtime mirroring before a task's Git runner is deleted. */
  releaseGitRuntimeRoot?: (runtimeRoot: string) => Promise<void>;
  /** Start mirroring task-directory changes into a usable runner. */
  ensureGitRuntimeMirror?: (taskRoot: string, runtimeRoot: string) => Promise<void>;
  /**
   * Force-stop every process this daemon runs for a task before it is deleted:
   * managed previews, daemon-owned compile/logged commands, in-flight
   * application builds, and the task's terminals. It rejects only when a
   * process survives SIGTERM-then-SIGKILL, and a rejection must block the
   * delete — otherwise the survivor keeps writing into a removed directory.
   */
  stopTaskProcesses?: (input: {
    projectId: string;
    metadata: ProjectMetadata | null | undefined;
  }) => Promise<void>;
  /** Membership directory used by Workspace account and cloud boundaries. */
  fetchWorkspaceDirectory?: () => Promise<WorkspaceDirectoryFetchResult>;
  /** Current settings-backed AMR environment for synthesized project contexts. */
  configuredEnv?: () => Record<string, string>;
  /** @deprecated Creation is local; retained for compatible route composition. */
  fetchProjectCreationWorkspaceDirectory?: () => Promise<WorkspaceDirectoryFetchResult>;
  /**
   * Persist a design system and its Workspace ownership envelope from the
   * request's complete local attribution. Production injects the shared
   * design-system creation service; the optional shape preserves isolated
   * route harnesses and headerless/local compatibility.
   */
  /**
   * Collab-cloud comment seams, threaded to the nested preview-comment routes.
   * `resolveAuthorMemberId` stamps the server-authoritative author AND identifies
   * the caller for permission gating; `resolveProjectOwnerMemberId` resolves the
   * shared project's owner so the owner may delete / drive status on any comment.
   * `onCommentCreated`/`onCommentUpdated`/`onCommentDeleted` push the comment's
   * lifecycle (create/edit, status change, tombstone) to the cross-daemon relay.
   * All optional and no-op off-team / when the collab cloud is unconfigured.
   */
  resolveAuthorMemberId?: (authorization: string | undefined) => Promise<string | undefined>;
  resolveWorkspaceContext?: (
    req: Request,
    projectId: string,
  ) => Promise<ProjectCommentWorkspaceContextResolution>;
  resolveReadWorkspaceContext?: (
    req: Request,
    projectId: string,
  ) => Promise<ProjectCommentWorkspaceContextResolution>;
  resolveFreshWorkspaceContext?: (
    req: Request,
    projectId: string,
  ) => Promise<ProjectCommentWorkspaceContextResolution>;
  resolveProjectOwnerMemberId?: (
    projectId: string,
    context?: WorkspaceCollabContext | null,
  ) => Promise<string | null>;
  isSharedProject?: (
    projectId: string,
    context?: WorkspaceCollabContext | null,
  ) => Promise<boolean>;
  /** Broadcast a thin team-list refresh after a team project cover lands. */
  notifyTeamProjectCoverChanged?: (workspaceId: string, projectId: string) => void;
  /** Broadcast the exact digest to mounted cover subscribers, for personal and team projects. */
  notifyProjectCoverChanged?: (workspaceId: string, projectId: string, coverDigest: string) => void;
  /** Gate cover capture behind in-flight content pulls and version mirrors. */
  waitForProjectContentSync?: (projectId: string) => Promise<boolean>;
  onCommentCreated?: (
    comment: PreviewComment,
    context: WorkspaceCollabContext | null,
  ) => boolean | void;
  onCommentUpdated?: (
    comment: PreviewComment,
    context: WorkspaceCollabContext | null,
    mode?: 'recovery',
  ) => boolean | void;
  onCommentDeleted?: (
    comment: PreviewComment,
    context: WorkspaceCollabContext | null,
  ) => boolean | void;
  onCommentsRead?: (
    projectId: string,
    context: WorkspaceCollabContext | null,
    resolveFreshWorkspaceContext: () => Promise<ProjectCommentWorkspaceContextResolution>,
  ) => Promise<void> | void;
  /**
   * What the daemon has learned about each workspace's type, used to refuse a
   * team share aimed at a personal workspace even when the caller's headers say
   * otherwise. See `collab/team-share-scope.ts`.
   */
 workspaceTypes?: Pick<WorkspaceTypeRegistry, 'isKnownPersonal' | 'learn' | 'typeOf'>;
 /** Desktop renderer for screenshots (PDF/PNG). Null when not in desktop env. */
 desktopArtifactExporter?: ((input: any) => Promise<{ ok: boolean; path?: string }>) | null;
 /** Ref to the daemon's own URL, for building baseHref in screenshot rendering. */
 daemonUrlRef?: { current: string };
 /** HDW cloud client for team project metadata reads and cover_digest updates. Null when not configured. */
 hdwCloudClient?: {
   removeTeamProject?(workspaceId: string, projectId: string, deleteResource?: boolean): Promise<void>;
   getTeamProject?(workspaceId: string, projectId: string): Promise<{
     id?: string;
     workspaceId?: string;
     projectId?: string;
     resourceId?: string;
     folderId?: string | null;
     folder_id?: string | null;
     displayName?: string;
     ownerDisplayName?: string | null;
     ownerMemberId?: string;
     coverDigest?: string | null;
     syncState?: string;
     lastSyncedVersionId?: string;
     uedroReviewId?: string | null;
     uedro_review_id?: string | null;
     createdAt?: string;
     updatedAt?: string;
     access?: {
       canView?: boolean;
       canComment?: boolean;
       canEdit?: boolean;
       frozen?: boolean;
     };
   } | null>;
   listTeamProjects?(workspaceId: string, folderId?: string | null): Promise<Array<{
     projectId: string;
     coverDigest?: string | null;
     syncState?: string;
   }>>;
   upsertTeamProject?(workspaceId: string, projectId: string, input: Record<string, unknown>): Promise<unknown>;
  } | null;
}

// `WorkspaceProjectContext`/`WorkspaceProjectMutationCapability`/
// `WorkspaceProjectAccessInput` and the header-reading helpers used to be
// defined here, hard-coded to "project". They now live in
// `collab/workspace-resource-mutation.ts` as the resource-agnostic
// `WorkspaceResource*` shapes (imported above and aliased back to these
// project-flavored names) so plugin/skill/design-system callers share the
// exact same header-parsing and mutation-gate logic instead of forking it.
type WorkspaceProjectContext = WorkspaceResourceContext;
type WorkspaceProjectMutationCapability = WorkspaceResourceMutationCapability;
type WorkspaceProjectAccessInput = WorkspaceResourceAccessInput;

/**
 * Shared dependencies for project cover screenshot generation.
 * Used by both registerProjectRoutes and registerProjectFileRoutes via
 * createProjectCoverHelpers so the logic lives in one place.
 */
interface ProjectCoverDeps {
  revokePreviewScope?: (scope: string) => void;
  checkTaskDependencyAccess?: (metadata?: ProjectMetadata | null) => ReturnType<typeof checkTaskDependencyAccess>;
  db: any;
  projectsDir: string;
  runtimeDataDir: string;
  desktopArtifactExporter: ((input: any) => Promise<{ ok: boolean; path?: string }>) | null;
  daemonUrlRef: { current: string } | null;
  hdwCloudClient: {
    listTeamProjects?(workspaceId: string, folderId?: string | null): Promise<Array<{
      projectId: string;
      coverDigest?: string | null;
      syncState?: string;
    }>>;
    upsertTeamProject?(workspaceId: string, projectId: string, input: Record<string, unknown>): Promise<unknown>;
  } | null;
  getWorkspaceProjectByProjectId: (db: unknown, projectId: string) => WorkspaceProjectAccessInput | null | undefined;
  updateProject: (db: any, id: string, patch: Record<string, unknown>) => void;
  ensureProject: (projectsRoot: string, projectId: string, metadata?: unknown) => Promise<string>;
  readProjectFile: (projectsRoot: string, projectId: string, fileName: string, metadata?: unknown) => Promise<{ buffer: Buffer }>;
  listFiles: typeof import('../../projects.js').listFiles;
  waitForProjectContentSync?: (projectId: string) => Promise<boolean>;
  notifyTeamProjectCoverChanged?: (workspaceId: string, projectId: string) => void;
  notifyProjectCoverChanged?: (workspaceId: string, projectId: string, coverDigest: string) => void;
}

/**
 * Create the set of cover-generation helpers bound to a specific set of
 * runtime dependencies.  All helpers are best-effort: a failure leaves the
 * project without a cover, never without a saved file or a completed run.
 */
function createProjectCoverHelpers(deps: ProjectCoverDeps) {
  const queueCover = createProjectCoverQueue();
  const {
    db,
    projectsDir,
    runtimeDataDir,
    desktopArtifactExporter,
    daemonUrlRef,
    hdwCloudClient,
    getWorkspaceProjectByProjectId,
    updateProject,
    ensureProject,
    readProjectFile,
    listFiles,
    waitForProjectContentSync,
    notifyTeamProjectCoverChanged,
    notifyProjectCoverChanged,
  } = deps;

  async function syncCoverToHdw(
    projectId: string,
    coverBuffer: Buffer,
    metadata?: ProjectMetadata | null,
  ) {
   const wp = getWorkspaceProjectByProjectId(db, projectId);
   if (!wp || wp.visibility !== 'team' || !wp.resourceHubResourceId) return;
    if (!wp.workspaceId) return;
    try {
      const { uploadHdwCommunityBlob } = await import('../../http/hdw.js');
      const { promises: fsp } = await import('node:fs');
      const tmpPath = resolveProjectCoverTempPath(projectsDir, projectId, metadata);
      await fsp.mkdir(path.dirname(tmpPath), { recursive: true });
      await fsp.writeFile(tmpPath, coverBuffer);
      const blob = await uploadHdwCommunityBlob(tmpPath, runtimeDataDir);
      try {
        if (blob && hdwCloudClient?.upsertTeamProject) {
          await hdwCloudClient.upsertTeamProject(
            wp.workspaceId,
            projectId,
            {
              resourceId: wp.resourceHubResourceId,
              coverDigest: blob.digest,
              ownerMemberId: wp.createdByWorkspaceMemberId || undefined,
            },
          );
        }
      } finally {
        await fsp.unlink(tmpPath).catch(() => {});
      }
    } catch { /* best-effort: local cover is still set */ }
  }

  async function generateProjectCover(
    projectId: string,
    fileName: string,
    content: Buffer,
    projectMeta: { name?: string; metadata?: Record<string, unknown> | null } | null,
  ) {
    const exporter = desktopArtifactExporter;
    if (typeof exporter !== 'function' || !daemonUrlRef) return;
    const metadata = projectMeta?.metadata as ProjectMetadata | null | undefined;
    const isHtml = /\.html?$/i.test(fileName);
    let contentForRender = content;
    if (isHtml) {
      try {
        // A buildable entry renders its existing compiled HTML instead of the
        // source entry, whose module tags intentionally do not execute without
        // a bundler. Missing or unreadable builds fall back to the source.
        contentForRender = Buffer.from(await resolveBuiltPreviewHtml(
          fileName,
          content.toString('utf8'),
          async (name) => {
            const resource = await readProjectFile(projectsDir, projectId, name, metadata ?? null);
            return resource.buffer.toString('utf8');
          },
        ));
      } catch (error) {
        console.warn(`[project-cover] built Vue preview unavailable for ${fileName}: ${(error as Error).message}`);
      }
    }
    const revision = `${fileName}:\0${createHash('sha256').update(contentForRender).digest('hex')}`;
    return queueCover(projectId, revision, async (isLatest) => {
      let coverSourceName = fileName;
      try {
        const authority = await (deps.checkTaskDependencyAccess
          ? deps.checkTaskDependencyAccess(metadata)
          : checkTaskDependencyAccess(metadata?.runtimeDependencies));
        if (waitForProjectContentSync && !(await waitForProjectContentSync(projectId))) return null;
        let contentBuffer = content;
        try {
          const fresh = await readProjectFile(projectsDir, projectId, fileName, projectMeta?.metadata ?? undefined);
          contentBuffer = fresh.buffer;
        } catch { /* render the caller's bytes when the re-read fails */ }
        let html = /\.html?$/i.test(fileName) ? contentBuffer.toString('utf8') : null;
        if (html !== null) {
          try {
            html = await resolveBuiltPreviewHtml(fileName, html, async (name) => {
              const resource = await readProjectFile(projectsDir, projectId, name, projectMeta?.metadata ?? undefined);
              return resource.buffer.toString('utf8');
            });
            contentBuffer = Buffer.from(html);
          } catch { /* fall back to the raw source when the build lookup fails */ }
        }
        if (html !== null && !fileName.split('/').includes('dist')) {
          try {
            const built = await resolveBuiltPreviewDocument(fileName, html, async (name) => {
              const resource = await readProjectFile(projectsDir, projectId, name, projectMeta?.metadata ?? undefined);
              return resource.buffer.toString('utf8');
            });
            if (built?.html) coverSourceName = built.entry;
          } catch { /* the raw source URL stays the fallback */ }
        }
        const { buildDesktopArtifactExportInput } = await import('../../pdf-export.js');
        const exportInput = await buildDesktopArtifactExportInput({
          daemonUrl: daemonUrlRef.current,
          fileName,
          format: 'image',
          imageFormat: 'png',
          width: 1200,
          height: 800,
          sourceHtml: html ?? '',
          projectId,
          projectsRoot: projectsDir,
          metadata: projectMeta?.metadata ?? null,
          title: projectMeta?.name || fileName,
        });
        const coverBuffer = await renderProjectCover({
          file: { name: fileName, buffer: contentBuffer },
          title: projectMeta?.name || fileName,
          ...(exportInput.baseHref ? { baseHref: exportInput.baseHref } : {}),
          exporter,
          ...(isHtml
            ? { sourceUrl: projectRawFileUrl(daemonUrlRef.current, projectId, coverSourceName) }
            : {}),
        });
        if (!coverBuffer) return null;
        await authority.recheck();
        if (!isLatest()) return null;
        const { promises: fsp } = await import('node:fs');
        const digest = createHash('sha256').update(coverBuffer).digest('hex');
        await ensureProject(projectsDir, projectId, projectMeta?.metadata);
        if (!isLatest()) return null;
        const coverFile = resolveProjectCoverWritePath(
          projectsDir,
          projectId,
          metadata,
        );
        await fsp.mkdir(path.dirname(coverFile), { recursive: true });
        await fsp.writeFile(coverFile, coverBuffer);
        updateProject(db, projectId, { coverDigest: digest });
        await syncCoverToHdw(projectId, coverBuffer, metadata);
        const wp = getWorkspaceProjectByProjectId(db, projectId);
        if (wp?.workspaceId) {
          notifyProjectCoverChanged?.(wp.workspaceId, projectId, digest);
        }
        if (wp?.visibility === 'team' && wp.workspaceId) {
          notifyTeamProjectCoverChanged?.(wp.workspaceId, projectId);
        }
        return digest;
      } finally { /* no renderer-owned scope to dispose */ }
    });
  }

  function projectRawFileUrl(daemonUrl: string, projectId: string, fileName: string) {
    const normalized = fileName.replace(/^\/+/, '');
    const dir = path.posix.dirname(normalized);
    const dirSuffix = dir === '.' ? '' : `${dir.split('/').filter(Boolean).map((segment) => encodeURIComponent(segment)).join('/')}/`;
    return `${daemonUrl.replace(/\/+$/, '')}/api/projects/${encodeURIComponent(projectId)}/raw/${dirSuffix}${encodeURIComponent(path.posix.basename(normalized))}`;
  }

  function triggerCoverForProjectEntry(
    projectId: string,
    projectMeta: { name?: string; metadata?: Record<string, unknown> | null } | null,
    editedFileName?: string | null,
  ) {
    void (async () => {
      try {
        // A saved HTML file is the project's new cover source. Selecting the
        // entry file here would keep rendering an older HTML in projects with
        // several pages (metadata.entryFile still points at the first one),
        // so prefer the file that was actually just written.
        if (editedFileName && /\.html?$/i.test(editedFileName)
          && typeof desktopArtifactExporter === 'function' && daemonUrlRef) {
          try {
            const edited = await readProjectFile(
              projectsDir,
              projectId,
              editedFileName,
              projectMeta?.metadata ?? null,
            );
            const digest = await generateProjectCover(
              projectId,
              editedFileName,
              edited.buffer,
              projectMeta,
            );
            if (digest) return;
          } catch { /* fall back to the entry file below */ }
        }
        const entryFile = selectProjectCoverEntry(
          await listFiles(projectsDir, projectId, { metadata: projectMeta?.metadata }),
          typeof projectMeta?.metadata?.entryFile === 'string' ? projectMeta.metadata.entryFile : null,
        );
        if (!entryFile) return;
        const file = await readProjectFile(projectsDir, projectId, entryFile, projectMeta?.metadata ?? null);
        await generateProjectCover(projectId, entryFile, file.buffer, projectMeta);
      } catch { /* best-effort: no cover */ }
    })();
  }

  return { syncCoverToHdw, generateProjectCover, triggerCoverForProjectEntry };
}


/**
 * Can a team share be RECORDED in the workspace this request is acting in?
 *
 * A team share must live in a team workspace — see `collab/team-share-scope.ts`
 * for why a `visibility: 'team'` row pinned to a personal workspace is a
 * permanently-broken address rather than a scope. Two independent witnesses can
 * refuse it, and either alone is enough: the caller's own `x-od-workspace-type`
 * claim (a client that says "personal" and asks for a team share has stated the
 * contradiction itself), and the workspace directory the daemon has already read
 * (which catches a caller whose headers are simply wrong). With neither, the
 * request is allowed — this guard fires on positive evidence only, so it can
 * never block a legitimate share in a workspace it has not learned about.
 */
function teamShareRefusalFor(
  ctx: WorkspaceProjectContext,
  workspaceTypes?: Pick<WorkspaceTypeRegistry, 'isKnownPersonal'> | null,
): TeamShareScopeRefusal | null {
  return refuseTeamShareScope(ctx.workspaceId, {
    assertedType: ctx.workspaceTypeAsserted,
    ...(workspaceTypes ? { registry: workspaceTypes } : {}),
  });
}

/** Personal homes include the default one-person team used by the cloud. */
function isPersonalProjectWorkspace(ctx: WorkspaceProjectContext): boolean {
  return ctx.workspaceType === 'personal' || ctx.isDefaultTeam === true;
}

function projectAccess(
  wp: WorkspaceProjectAccessInput,
  ctx: WorkspaceProjectContext,
  workspaceTypes?: Pick<WorkspaceTypeRegistry, 'isKnownPersonal'> | null,
) {
  // frozen/selfCreated/privileged/canMutate/canShareLocal/disabledReason are
  // the resource-agnostic part, computed once in
  // collab/workspace-resource-mutation.ts so a fix there lands for plugin and
  // skill too. Only the fields below (canMoveToTeam/canMoveToPersonal/
  // canOpen/canExport/canSendTo) are project-specific UX affordances.
  const {
    frozen,
    selfCreated,
    canMutate: privilegedOrCreatorCanMutate,
    canShareLocal,
    disabledReason: baseDisabledReason,
  } = workspaceResourceAccess(wp, ctx);
  // Team creators exclusively own content edits; managers govern deletion.
  // Non-guest teammates may copy into a new independently owned project.
  const canMutate =
    privilegedOrCreatorCanMutate
    && (wp.visibility !== 'team' || selfCreated);
  const canDuplicate =
    wp.visibility === 'team'
      ? !frozen && ctx.memberStatus === 'active' && ctx.role !== 'guest'
      : canMutate;
  const canDeleteTeamProject = wp.visibility === 'team' && !frozen
    && ctx.workspaceType === 'team' && ctx.memberStatus === 'active'
    && (ctx.role === 'owner' || ctx.role === 'admin');
 const disabledReason =
   baseDisabledReason === 'permission_denied' && canDuplicate
     ? undefined
     : baseDisabledReason ?? (!canMutate && !canDuplicate ? 'permission_denied' : undefined);
 return {
   canOpen: !frozen && ctx.memberStatus === 'active',
   canRename: canMutate,
    canDelete: canMutate || canDeleteTeamProject,
   canDuplicate,
   // Never offer a share the workspace cannot host: the affordance is the
   // entry point that produced the impossible rows in the first place.
   canMoveToTeam:
     (isPersonalProjectWorkspace(ctx) && canMutate && selfCreated && ctx.canShareProjects) || (
     canShareLocal &&
     ctx.canShareProjects &&
     wp.visibility === 'personal' &&
     (isPersonalProjectWorkspace(ctx) || teamShareRefusalFor(ctx, workspaceTypes) === null)),
    canMoveToPersonal: canMutate && selfCreated && wp.visibility === 'team' && ctx.role !== 'guest',
    canExport: canMutate,
    canSendTo: !frozen && ctx.memberStatus === 'active' && ctx.role !== 'guest',
    canRestoreVersion: canMutate,
    ...(disabledReason ? { disabledReason } : {}),
  };
}

/**
 * The non-rejecting counterpart of `createEnforceWorkspaceProjectMutation`,
 * for a read route that would otherwise write as a local side effect.
 */
export function createWorkspaceProjectWriteAuthorityCheck(
  _verifyWorkspaceRequestAuthority?: VerifyWorkspaceRequestAuthority,
  isProjectUnmaterializedPlaceholder?: (projectId: string) => boolean,
) {
  return async function requestCanWriteWorkspaceProject(
    req: any,
    getWorkspaceProject: (db: unknown, workspaceId: string, projectId: string) => WorkspaceProjectAccessInput | null | undefined,
    getWorkspaceProjectByProjectId: (db: unknown, projectId: string) => WorkspaceProjectAccessInput | null | undefined,
    db: unknown,
    projectId: string,
  ): Promise<boolean> {
    const allowed = await enforceLocalProjectDataPlaneRequest({
      req,
      projectId,
      options: { mode: 'write', capability: 'writeFiles' },
      db,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
    });
    return allowed && !isProjectUnmaterializedPlaceholder?.(projectId);
  };
}

export function createEnforceWorkspaceProjectMutation(
  _verifyWorkspaceRequestAuthority?: VerifyWorkspaceRequestAuthority,
  _verifyPersonalProjectDeleteLeaseAuthority?: VerifyWorkspaceRequestAuthority,
  authorizeProjectRequest?: AuthorizeProjectRequest,
) {
  return async function enforceWorkspaceProjectMutation(
    req: any,
    res: Response,
    sendApiError: (
      res: Response,
      status: number,
      code: string,
      message: string,
      details?: Record<string, unknown>,
    ) => unknown,
    getWorkspaceProject: (db: unknown, workspaceId: string, projectId: string) => WorkspaceProjectAccessInput | null | undefined,
    getWorkspaceProjectByProjectId: (db: unknown, projectId: string) => WorkspaceProjectAccessInput | null | undefined,
    db: unknown,
    projectId: string,
    capability: WorkspaceProjectMutationCapability,
  ): Promise<boolean> {
    // Production routes must converge on the central project authority gate.
    // In particular, that gate carries the durable placeholder-stamp check;
    // relying only on the placeholder's creator-null binding would make one
    // accidental reconciliation promotion sufficient to reopen content writes.
    // Keep the local-data-plane fallback solely for focused legacy fixtures
    // that do not provide the production authorizer.
    if (authorizeProjectRequest) {
      return authorizeProjectRequest(req, res, projectId, {
        mode: 'write',
        capability,
      });
    }
    return enforceLocalProjectDataPlaneRequest({
      req,
      projectId,
      options: { mode: 'write', capability },
      db,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      onDenied: (status, code, message, details) => details === undefined
        ? sendApiError(res, status, code, message)
        : sendApiError(res, status, code, message, details),
    });
  };
}

function projectDetailResolvedDir(
  projectsRoot: string,
  project: any,
  resolveProjectDir: (
    projectsRoot: string,
    projectId: string,
    metadata?: unknown,
    opts?: { allowUnavailableSandboxImportedProject?: boolean },
  ) => string,
): string {
  const baseDir = typeof project?.metadata?.baseDir === 'string'
    ? path.normalize(project.metadata.baseDir)
    : null;
  if (baseDir && path.isAbsolute(baseDir)) return baseDir;
  return resolveProjectDir(projectsRoot, project.id, project.metadata, {
    allowUnavailableSandboxImportedProject: true,
  });
}

/**
 * Materialize a *managed* project's folder before it is referenced as
 * read-only context for another run.
 *
 * Invariant: after this resolves for a managed project, `PROJECTS_DIR/<id>`
 * exists on disk. A brand-new project has a DB row but no on-disk directory
 * until its first file write, so without this a reference resolves to a path
 * that fails both the composer's existence probe and the daemon's
 * all-or-nothing linkedDirs validation. External / imported roots (an absolute
 * `metadata.baseDir`) are the user's own folders and are never created here.
 * Materialization failures are required failures: callers must surface them
 * instead of continuing with a resolvedDir that may not exist.
 */
export async function ensureReferencedProjectDir(
  projectsRoot: string,
  project: { id: string; metadata?: unknown },
  ensureProject: (projectsRoot: string, projectId: string, metadata?: unknown) => Promise<string>,
): Promise<void> {
  const metadata = (project?.metadata ?? null) as { baseDir?: unknown } | null;
  const baseDir = typeof metadata?.baseDir === 'string'
    ? path.normalize(metadata.baseDir)
    : null;
  const managedRoot = !(baseDir && path.isAbsolute(baseDir));
  if (!managedRoot) return;
  await ensureProject(projectsRoot, project.id, project.metadata);
}

const URL_PREVIEW_SCROLL_BRIDGE = `<script data-od-url-scroll-bridge>
(function(){
  if (window.__odUrlScrollBridge) return;
  window.__odUrlScrollBridge = true;
  var pending = false;
  var contentSizePending = false;
  var lastContentSizeRequest = null;
  var contentSizeDocumentEpoch = '';
  try {
    contentSizeDocumentEpoch = new URLSearchParams(window.location.search).get('odPreviewEpoch') || '';
  } catch (_) {}
  function scrollElement(){
    return document.querySelector('.design-canvas') || document.scrollingElement || document.documentElement;
  }
  function num(value){
    var next = Number(value || 0);
    return Number.isFinite(next) ? next : 0;
  }
  function measureContentSize(){
    var root = document.documentElement;
    var body = document.body || root;
    if (!root) return null;
    var scrollValues = [
      root.scrollWidth,
      body && body.scrollWidth
    ];
    var clientValues = [
      root.clientWidth,
      body && body.clientWidth
    ];
    var scrollWidth = 0;
    var clientWidth = 0;
    for (var i = 0; i < scrollValues.length; i += 1) {
      var nextScroll = num(scrollValues[i]);
      if (nextScroll > scrollWidth) scrollWidth = nextScroll;
    }
    for (var j = 0; j < clientValues.length; j += 1) {
      var nextClient = num(clientValues[j]);
      if (nextClient > clientWidth) clientWidth = nextClient;
    }
    return {
      scrollWidth: scrollWidth > 0 ? Math.ceil(scrollWidth) : null,
      clientWidth: clientWidth > 0 ? Math.ceil(clientWidth) : null
    };
  }
  function postContentSize(){
    if (!lastContentSizeRequest) return;
    var size = measureContentSize();
    window.parent.postMessage({
      type: 'od:preview-content-size',
      measurementId: lastContentSizeRequest.measurementId,
      generation: lastContentSizeRequest.generation,
      documentEpoch: contentSizeDocumentEpoch,
      scrollWidth: size && size.scrollWidth,
      clientWidth: size && size.clientWidth
    }, '*');
  }
  function scheduleContentSize(){
    if (contentSizePending) return;
    contentSizePending = true;
    window.requestAnimationFrame(function(){
      contentSizePending = false;
      postContentSize();
    });
  }
  function post(){
    var el = scrollElement();
    if (!el) return;
    var frame = document.scrollingElement || document.documentElement;
    window.parent.postMessage({
      type: 'od:preview-scroll',
      canvasLeft: Math.round(el.scrollLeft || 0),
      canvasTop: Math.round(el.scrollTop || 0),
      frameLeft: Math.round(frame.scrollLeft || 0),
      frameTop: Math.round(frame.scrollTop || 0)
    }, '*');
  }
  function schedule(){
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(function(){
      pending = false;
      post();
    });
  }
  function scrollTo(el, left, top){
    if (!el) return;
    if (typeof el.scrollTo === 'function') el.scrollTo(num(left), num(top));
    else {
      el.scrollLeft = num(left);
      el.scrollTop = num(top);
    }
  }
  function scrollBy(el, left, top){
    if (!el) return;
    var dx = num(left);
    var dy = num(top);
    if (!dx && !dy) return;
    if (typeof el.scrollBy === 'function') el.scrollBy({ left: dx, top: dy, behavior: 'auto' });
    else {
      el.scrollLeft = (el.scrollLeft || 0) + dx;
      el.scrollTop = (el.scrollTop || 0) + dy;
    }
  }
  function requestRestore(){
    window.parent.postMessage({ type: 'od:preview-scroll-request' }, '*');
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (!data || !data.type) return;
    if (data.type === 'od:preview-scroll-restore') {
      scrollTo(document.scrollingElement || document.documentElement, data.frameLeft, data.frameTop);
      scrollTo(scrollElement(), data.canvasLeft, data.canvasTop);
      setTimeout(post, 0);
      return;
    }
    if (data.type === 'od:preview-scroll-by') {
      scrollBy(scrollElement(), data.left, data.top);
      schedule();
      scheduleContentSize();
      return;
    }
    if (data.type === 'od:preview-content-size-request') {
      if (typeof data.measurementId !== 'string' || typeof data.generation !== 'string') return;
      lastContentSizeRequest = {
        measurementId: data.measurementId,
        generation: data.generation
      };
      scheduleContentSize();
    }
  });
  window.addEventListener('scroll', schedule, true);
  document.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', function(){
    schedule();
    scheduleContentSize();
  });
  if (typeof ResizeObserver !== 'undefined') {
    try {
      var observer = new ResizeObserver(scheduleContentSize);
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
    } catch (_) {}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function(){
      requestRestore();
      schedule();
      scheduleContentSize();
    });
  } else {
    setTimeout(function(){
      requestRestore();
      schedule();
      scheduleContentSize();
    }, 0);
  }
  setTimeout(scheduleContentSize, 80);
  setTimeout(scheduleContentSize, 260);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleContentSize).catch(function(){});
  }
})();
</script>`;

function sameOrchestratorWorkspace(a: unknown, b: unknown): boolean {
  const parsedA = parseOrchestratorWorkspace(a);
  const parsedB = parseOrchestratorWorkspace(b);
  if (!parsedA.ok || !parsedB.ok) return false;
  return JSON.stringify(parsedA.value) === JSON.stringify(parsedB.value);
}

const URL_PREVIEW_RUNTIME_CAPTURE_SOURCE = `
  // The host switches a plain URL preview to a bridge-enabled srcDoc when
  // Manual Edit opens. Capture only mutable UI state so the second document
  // can show the same app page without copying or evaluating artifact code.
  function runtimeStateAttributeAllowed(name){
    return name === 'class' ||
      name === 'style' ||
      name === 'hidden' ||
      name === 'open' ||
      name.indexOf('aria-') === 0 ||
      (name.indexOf('data-') === 0 && name.indexOf('data-od-') !== 0);
  }
  function runtimeStateAttributes(el){
    var attrs = Object.create(null);
    if (!el || !el.attributes) return attrs;
    for (var i = 0; i < el.attributes.length; i++) {
      var attr = el.attributes[i];
      if (!attr || !runtimeStateAttributeAllowed(attr.name)) continue;
      attrs[attr.name] = String(attr.value || '');
    }
    return attrs;
  }
  function runtimeStatePath(el){
    var path = [];
    var node = el;
    while (node && node !== document.body) {
      var parent = node.parentElement;
      if (!parent) return null;
      var index = Array.prototype.indexOf.call(parent.children, node);
      if (index < 0) return null;
      path.unshift(index);
      node = parent;
    }
    return node === document.body ? path : null;
  }
  function captureRuntimeState(){
    var entries = [];
    var roots = [];
    var rootHtmlLength = 0;
    var runtimeRoots = document.body
      ? document.body.querySelectorAll('#app, #root, [data-reactroot]')
      : [];
    for (var rootIndex = 0; rootIndex < runtimeRoots.length && roots.length < 64; rootIndex++) {
      var root = runtimeRoots[rootIndex];
      var rootTag = String(root.tagName || '').toLowerCase();
      var rootPath = runtimeStatePath(root);
      if (!rootPath) continue;
      var rootHtml = String(root.innerHTML || '');
      if (rootHtmlLength + rootHtml.length > 2097152) break;
      var rootEntry = {
        path: rootPath,
        tag: rootTag,
        html: rootHtml
      };
      if (root.id) rootEntry.id = String(root.id);
      var rootOdId = root.getAttribute && root.getAttribute('data-od-id');
      if (rootOdId) rootEntry.odId = String(rootOdId);
      roots.push(rootEntry);
      rootHtmlLength += rootHtml.length;
    }
    var nodes = document.body ? document.body.querySelectorAll('*') : [];
    var count = Math.min(nodes.length, 3500);
    for (var i = 0; i < count; i++) {
      var el = nodes[i];
      var path = runtimeStatePath(el);
      if (!path) continue;
      var entry = {
        path: path,
        tag: String(el.tagName || '').toLowerCase(),
        attrs: runtimeStateAttributes(el)
      };
      if (el.id) entry.id = String(el.id);
      var odId = el.getAttribute && el.getAttribute('data-od-id');
      if (odId) entry.odId = String(odId);
      var tag = entry.tag;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        entry.value = String(el.value == null ? '' : el.value);
      }
      if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
        entry.checked = !!el.checked;
      }
      if (tag === 'select') entry.selectedIndex = Number(el.selectedIndex);
      if (el.scrollLeft) entry.scrollLeft = Number(el.scrollLeft);
      if (el.scrollTop) entry.scrollTop = Number(el.scrollTop);
      entries.push(entry);
    }
    return {
      version: 1,
      hash: String(window.location.hash || ''),
      roots: roots,
      htmlAttrs: runtimeStateAttributes(document.documentElement),
      bodyAttrs: runtimeStateAttributes(document.body),
      entries: entries
    };
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (ev.source !== window.parent || !data?.type) return;
    if (data.type === 'od:preview-runtime-state-capture' && data.id) {
      window.parent.postMessage({
        type: 'od:preview-runtime-state-captured',
        id: String(data.id),
        state: captureRuntimeState()
      }, '*');
      return;
    }
  });
`;

const URL_PREVIEW_SELECTION_BRIDGE = `<script data-od-url-selection-bridge>
(function(){
  if (window.__odUrlSelectionBridge) return;
  window.__odUrlSelectionBridge = true;
  var commentEnabled = false;
  var mode = 'picker';
  var hoveredId = null;
  var drawing = false;
  var stroke = [];
  var strokeFrame = null;
  var postTargetsPending = false;
  var postTargetsTimer = null;
  var activeCommentElementId = null;
  var activeCommentSelector = null;
  var activeTargetPending = false;
  ${URL_PREVIEW_RUNTIME_CAPTURE_SOURCE}
  function postReady(){
    window.parent.postMessage({ type: 'od:url-selection-bridge-ready', href: window.location.href }, '*');
  }
  function esc(value){
    try { return window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/"/g, '\\\\"'); }
    catch (_) { return String(value); }
  }
  function ensureStyle(){
    if (document.querySelector('style[data-od-url-selection-style]')) return;
    var style = document.createElement('style');
    style.setAttribute('data-od-url-selection-style', '');
    style.textContent =
      'html[data-od-comment-mode] body * { cursor: crosshair !important; }' +
      'html[data-od-comment-mode][data-od-comment-mode-kind="pod"] body * { cursor: cell !important; }' +
      'html[data-od-comment-mode] body iframe,html[data-od-comment-mode] body object,html[data-od-comment-mode] body embed { pointer-events: none !important; }';
    (document.head || document.documentElement).appendChild(style);
  }
  function active(){ return commentEnabled; }
  function annotatedSelectorFor(el){
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    if (!id) return null;
    return el.hasAttribute('data-od-id') ? '[data-od-id="' + esc(id) + '"]' : '[data-screen-label="' + esc(id) + '"]';
  }
  function domSelectorFor(el){
    if (!el || !el.tagName || el === document.documentElement || el === document.body) return null;
    var parts = [];
    var node = el;
    while (node && node !== document.documentElement && node !== document.body) {
      var tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (!tag || /^(script|style|template|meta|link|title|noscript)$/.test(tag)) return null;
      var parent = node.parentElement;
      if (!parent) return null;
      var index = 1;
      var sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName && sibling.tagName.toLowerCase() === tag) index++;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + index + ')');
      node = parent;
    }
    return parts.length ? 'body > ' + parts.join(' > ') : null;
  }
  function visibleTarget(el){
    if (!el || !el.getBoundingClientRect) return false;
    if (el === document.documentElement || el === document.body) return false;
    if (/^(script|style|template|meta|link|title|noscript)$/.test(el.tagName ? el.tagName.toLowerCase() : '')) return false;
    try {
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') return false;
    } catch (_) { return false; }
    return true;
  }
  function meaningfulDomFallbackTarget(el){
    if (!visibleTarget(el)) return false;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (/^(a|button|input|textarea|select|label|img|video|canvas|h1|h2|h3|h4|h5|h6|p|li|td|th)$/.test(tag)) return true;
    if (el.getAttribute && (el.getAttribute('role') || el.getAttribute('aria-label') || el.getAttribute('title'))) return true;
    if (tag === 'svg') return !!(el.getAttribute && (el.getAttribute('role') || el.getAttribute('aria-label') || el.getAttribute('title')));
    var text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!text) return false;
    if (/^(span|strong|em|b|i|small|code|mark)$/.test(tag)) return true;
    var meaningfulChildren = 0;
    for (var child = el.firstElementChild; child; child = child.nextElementSibling) {
      var childTag = child.tagName ? child.tagName.toLowerCase() : '';
      if (/^(script|style|template|meta|link|title|noscript)$/.test(childTag)) continue;
      if ((child.textContent || '').replace(/\\s+/g, ' ').trim() || /^(img|video|canvas|svg|input|textarea|select)$/.test(childTag)) {
        meaningfulChildren++;
        if (meaningfulChildren > 1) return false;
      }
    }
    return true;
  }
  function generatedRootAnnotation(el, id){
    return id === 'path-0' && el && el.parentElement === document.body && el.id === 'root';
  }
  function styleSnapshot(el){
    try {
      var cs = window.getComputedStyle(el);
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        paddingTop: cs.paddingTop,
        paddingRight: cs.paddingRight,
        paddingBottom: cs.paddingBottom,
        paddingLeft: cs.paddingLeft,
        borderRadius: cs.borderTopLeftRadius,
        textAlign: cs.textAlign,
        fontFamily: cs.fontFamily
      };
    } catch (_) { return null; }
  }
  function targetFrom(el, allowDomFallback, clickedEl, clickPoint){
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    if (allowDomFallback && id && generatedRootAnnotation(el, id)) return null;
    var selector = annotatedSelectorFor(el);
    if (!id && allowDomFallback && meaningfulDomFallbackTarget(el)) {
      selector = domSelectorFor(el);
      if (selector) id = 'dom:' + selector;
    }
    if (!id || !selector) return null;
    var rect = el.getBoundingClientRect();
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    var html = '';
    try {
      var match = (el.outerHTML || '').replace(/\\s+/g, ' ').match(/^<[^>]+>/);
      html = match ? match[0] : '';
    } catch (_) {}
    var payload = {
      type: 'od:comment-target',
      elementId: id,
      selector: selector,
      label: tag + cls,
      text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      position: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      htmlHint: html.slice(0, 180),
      style: styleSnapshot(el)
    };
    if (clickPoint) {
      payload.hoverPoint = { x: Math.round(clickPoint.x), y: Math.round(clickPoint.y) };
    }
    if (clickedEl && clickedEl !== el) {
      var clickedTag = clickedEl.tagName ? clickedEl.tagName.toLowerCase() : 'element';
      var clickedCls = typeof clickedEl.className === 'string' && clickedEl.className.trim() ? '.' + clickedEl.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
      payload.clickedDescendant = {
        label: clickedTag + clickedCls,
        text: (clickedEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
      };
    }
    return payload;
  }
  function allTargets(){
    var includeDomFallback = commentEnabled && mode === 'picker';
    var nodes = includeDomFallback ? document.querySelectorAll('body *') : document.querySelectorAll('[data-od-id], [data-screen-label]');
    var items = [];
    var seen = Object.create(null);
    for (var i = 0; i < nodes.length; i++) {
      var item = targetFrom(nodes[i], includeDomFallback);
      if (item && !seen[item.elementId]) {
        seen[item.elementId] = true;
        items.push(item);
      }
    }
    return items;
  }
  function postTargets(){
    if (!active()) return;
    window.parent.postMessage({ type: 'od:comment-targets', targets: allTargets() }, '*');
  }
  function schedulePostTargets(){
    if (!active() || postTargetsPending) return;
    postTargetsPending = true;
    if (postTargetsTimer) window.clearTimeout(postTargetsTimer);
    postTargetsTimer = window.setTimeout(function(){
      window.requestAnimationFrame(function(){
        postTargetsPending = false;
        postTargetsTimer = null;
        postTargets();
      });
    }, 120);
  }
  function findCommentTargetByIdentity(elementId, selector){
    var el = null;
    if (selector) {
      try { el = document.querySelector(String(selector)); } catch (_) { el = null; }
    }
    if (!el && elementId) {
      try {
        var id = String(elementId).replace(/"/g, '\\\\"');
        el = document.querySelector('[data-od-id="' + id + '"], [data-screen-label="' + id + '"]');
      } catch (_) { el = null; }
    }
    return el;
  }
  function postActiveCommentTarget(){
    if (!active() || !activeCommentElementId) return;
    var el = findCommentTargetByIdentity(activeCommentElementId, activeCommentSelector);
    if (!el) return;
    var payload = targetFrom(el, commentEnabled && mode === 'picker');
    if (payload) window.parent.postMessage(Object.assign({}, payload, { type: 'od:comment-active-target-update' }), '*');
  }
  function schedulePostActiveCommentTarget(){
    if (!active() || !activeCommentElementId || activeTargetPending) return;
    activeTargetPending = true;
    window.requestAnimationFrame(function(){
      activeTargetPending = false;
      postActiveCommentTarget();
    });
  }
  function eventCandidateElements(event){
    var items = [];
    function push(node){
      if (!node || node.nodeType !== 1) return;
      if (items.indexOf(node) >= 0) return;
      items.push(node);
    }
    try {
      if (event && typeof event.composedPath === 'function') {
        var path = event.composedPath();
        for (var i = 0; i < path.length; i++) push(path[i]);
      }
    } catch (_) {}
    push(event && event.target);
    try {
      if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number' && document.elementsFromPoint) {
        var stack = document.elementsFromPoint(event.clientX, event.clientY);
        for (var s = 0; s < stack.length; s++) push(stack[s]);
      } else if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number' && document.elementFromPoint) {
        push(document.elementFromPoint(event.clientX, event.clientY));
      }
    } catch (_) {}
    return items;
  }
  function closestTarget(event){
    if (event.target && event.target.closest && event.target.closest('.od-scrollbar-layer')) return null;
    var candidates = eventCandidateElements(event);
    var allowDomFallback = commentEnabled && mode === 'picker';
    var annotatedFallback = null;
    for (var i = 0; i < candidates.length; i++) {
      var clicked = candidates[i];
      var el = clicked;
      while (el && el !== document.documentElement) {
        if (allowDomFallback && meaningfulDomFallbackTarget(el)) return { target: el, clicked: clicked };
        if (el.getAttribute && (el.hasAttribute('data-od-id') || el.hasAttribute('data-screen-label'))) {
          var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
          if (allowDomFallback && generatedRootAnnotation(el, id)) {
            el = el.parentElement;
            continue;
          }
          if (allowDomFallback && !annotatedFallback) annotatedFallback = { target: el, clicked: clicked };
          if (allowDomFallback) break;
          return { target: el, clicked: clicked };
        }
        el = el.parentElement;
      }
    }
    return annotatedFallback;
  }
  function relativePoint(ev){ return { x: Math.round(ev.clientX), y: Math.round(ev.clientY) }; }
  function postStroke(type){ window.parent.postMessage({ type: type, points: stroke.slice() }, '*'); }
  function schedulePostStroke(){
    if (strokeFrame !== null) return;
    strokeFrame = requestAnimationFrame(function(){
      strokeFrame = null;
      postStroke('od:pod-stroke');
    });
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (!data || !data.type) return;
    if (data.type === 'od:url-selection-bridge-probe') {
      postReady();
      return;
    }
    if (data.type === 'od:comment-mode') {
      commentEnabled = !!data.enabled;
      mode = data.mode === 'pod' ? 'pod' : 'picker';
      document.documentElement.toggleAttribute('data-od-comment-mode', commentEnabled);
      document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
      if (commentEnabled) setTimeout(postTargets, 0);
      else {
        hoveredId = null;
        activeCommentElementId = null;
        activeCommentSelector = null;
      }
      if (!commentEnabled || mode !== 'pod') {
        drawing = false;
        stroke = [];
        try { window.parent.postMessage({ type: 'od:pod-clear' }, '*'); } catch (_) {}
      }
      return;
    }
    if (data.type === 'od:comment-active-target') {
      activeCommentElementId = data.elementId ? String(data.elementId) : null;
      activeCommentSelector = data.selector ? String(data.selector) : null;
      schedulePostActiveCommentTarget();
    }
  });
  document.addEventListener('mouseover', function(ev){
    if (!commentEnabled || mode !== 'picker') return;
    var result = closestTarget(ev);
    if (!result) return;
    var payload = targetFrom(result.target, true);
    if (!payload || payload.elementId === hoveredId) return;
    hoveredId = payload.elementId;
    window.parent.postMessage(Object.assign({}, payload, { type: 'od:comment-hover' }), '*');
  }, true);
  document.addEventListener('mouseout', function(ev){
    if (!commentEnabled || mode !== 'picker') return;
    var result = closestTarget(ev);
    if (!result) return;
    var next = ev.relatedTarget;
    while (next && next !== document.documentElement) {
      if (next === result.target) return;
      next = next.parentElement;
    }
    hoveredId = null;
    window.parent.postMessage({ type: 'od:comment-leave' }, '*');
  }, true);
  document.addEventListener('click', function(ev){
    if (!commentEnabled || mode !== 'picker') return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    var result = closestTarget(ev);
    if (result) {
      ev.preventDefault();
      ev.stopPropagation();
      var payload = targetFrom(result.target, true, result.clicked, { x: ev.clientX, y: ev.clientY });
      if (payload) {
        activeCommentElementId = payload.elementId || activeCommentElementId;
        activeCommentSelector = payload.selector || activeCommentSelector;
        window.parent.postMessage(payload, '*');
      }
      return;
    }
    var t = ev.target;
    var walk = t && t.nodeType === 1 ? t : null;
    while (walk && walk !== document.documentElement) {
      var tag = walk.tagName;
      if (tag === 'A' || tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'LABEL') return;
      if (walk.isContentEditable) return;
      walk = walk.parentElement;
    }
    ev.preventDefault();
    ev.stopPropagation();
    var pinX = Math.round(ev.clientX);
    var pinY = Math.round(ev.clientY);
    var pinId = 'pin-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    window.parent.postMessage({
      type: 'od:comment-target',
      elementId: pinId,
      selector: '[data-od-pin="' + pinId + '"]',
      label: 'pin',
      text: '',
      position: { x: pinX - 12, y: pinY - 12, width: 24, height: 24 },
      hoverPoint: { x: pinX, y: pinY },
      htmlHint: '',
      style: null,
      freePin: true
    }, '*');
  }, true);
  document.addEventListener('pointerdown', function(ev){
    if (!commentEnabled || mode !== 'pod' || ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    drawing = true;
    stroke = [relativePoint(ev)];
    ev.preventDefault();
    ev.stopPropagation();
    postStroke('od:pod-stroke');
  }, true);
  document.addEventListener('pointermove', function(ev){
    if (!drawing || mode !== 'pod') return;
    var point = relativePoint(ev);
    var last = stroke[stroke.length - 1];
    if (last && Math.hypot(last.x - point.x, last.y - point.y) < 4) return;
    stroke.push(point);
    ev.preventDefault();
    ev.stopPropagation();
    schedulePostStroke();
  }, true);
  function finishStroke(ev){
    if (!drawing || mode !== 'pod') return;
    drawing = false;
    if (strokeFrame !== null) { cancelAnimationFrame(strokeFrame); strokeFrame = null; }
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    postStroke('od:pod-select');
  }
  document.addEventListener('pointerup', finishStroke, true);
  document.addEventListener('pointercancel', finishStroke, true);
  window.addEventListener('resize', schedulePostTargets);
  document.addEventListener('scroll', function(){
    schedulePostActiveCommentTarget();
    schedulePostTargets();
  }, true);
  var mo = new MutationObserver(schedulePostTargets);
  mo.observe(document.documentElement, { subtree: true, childList: true });
  ensureStyle();
  postReady();
})();
</script>`;

const URL_PREVIEW_SNAPSHOT_BRIDGE = `<script data-od-url-snapshot-bridge>
(function(){
  if (window.__odUrlSnapshotBridge) return;
  window.__odUrlSnapshotBridge = true;
  var SNAPSHOT_STYLE_PROPS = [
    'display','position','box-sizing','width','height','min-width','max-width','min-height','max-height',
    'margin','margin-top','margin-right','margin-bottom','margin-left',
    'padding','padding-top','padding-right','padding-bottom','padding-left',
    'border','border-top','border-right','border-bottom','border-left','border-radius',
    'font','font-family','font-size','font-weight','font-style','line-height','letter-spacing',
    'color','background-color','opacity','transform','transform-origin','overflow','overflow-x','overflow-y',
    'white-space','text-align','vertical-align','object-fit','object-position',
    'flex','flex-direction','flex-wrap','flex-grow','flex-shrink','flex-basis',
    'grid','grid-template-columns','grid-template-rows','grid-column','grid-row',
    'gap','row-gap','column-gap','align-items','align-content','align-self',
    'justify-items','justify-content','justify-self','inset','top','right','bottom','left',
    'z-index','box-shadow','text-shadow'
  ];
  function copyComputedStyle(source, target){
    if (!source || !target || source.nodeType !== 1 || target.nodeType !== 1) return;
    var computed = window.getComputedStyle(source);
    var style = target.getAttribute('style') || '';
    for (var i = 0; i < SNAPSHOT_STYLE_PROPS.length; i++){
      var prop = SNAPSHOT_STYLE_PROPS[i];
      var value = computed.getPropertyValue(prop);
      if (value) style += prop + ':' + value + ';';
    }
    target.setAttribute('style', style);
  }
  function syncElementState(source, target){
    var tag = source.tagName ? source.tagName.toLowerCase() : '';
    if (tag === 'img' && source.currentSrc) target.setAttribute('src', source.currentSrc);
    if (tag === 'input' || tag === 'textarea') target.setAttribute('value', source.value || '');
    if (tag === 'canvas') {
      try {
        var img = document.createElement('img');
        img.setAttribute('src', source.toDataURL('image/png'));
        img.setAttribute('style', target.getAttribute('style') || '');
        target.parentNode && target.parentNode.replaceChild(img, target);
      } catch (_) {}
    }
  }
  function inlineSnapshotStyles(originalRoot, cloneRoot){
    copyComputedStyle(originalRoot, cloneRoot);
    syncElementState(originalRoot, cloneRoot);
    var originals = originalRoot.querySelectorAll('*');
    var clones = cloneRoot.querySelectorAll('*');
    var count = Math.min(originals.length, clones.length, 3500);
    for (var i = 0; i < count; i++){
      copyComputedStyle(originals[i], clones[i]);
      syncElementState(originals[i], clones[i]);
    }
    var scripts = cloneRoot.querySelectorAll('script');
    for (var s = scripts.length - 1; s >= 0; s--) scripts[s].remove();
    var links = cloneRoot.querySelectorAll('link[rel~="stylesheet"], link[rel~="preload"], link[rel~="preconnect"]');
    for (var l = links.length - 1; l >= 0; l--) links[l].remove();
    var styles = cloneRoot.querySelectorAll('style');
    for (var st = 0; st < styles.length; st++) {
      styles[st].textContent = (styles[st].textContent || '')
        .replace(/@import[^;]+;/gi, '')
        .replace(/@font-face\\s*\\{[^}]*\\}/gi, '');
    }
  }
  function pruneHiddenSnapshotNodes(originalRoot, cloneRoot){
    var originals = originalRoot.querySelectorAll('*');
    var clones = cloneRoot.querySelectorAll('*');
    var count = Math.min(originals.length, clones.length);
    var removals = [];
    for (var i = 0; i < count; i++){
      var original = originals[i];
      var clone = clones[i];
      if (!original || !clone || !clone.parentNode) continue;
      var computed = window.getComputedStyle(original);
      if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) removals.push(clone);
    }
    for (var r = removals.length - 1; r >= 0; r--) {
      if (removals[r].parentNode) removals[r].parentNode.removeChild(removals[r]);
    }
  }
  function waitForImages(){
    var imgs = Array.prototype.slice.call(document.images || []);
    return Promise.all(imgs.map(function(img){
      if (img.complete) return Promise.resolve();
      return new Promise(function(resolve){
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      });
    }));
  }
  function scrollOffset(){
    var doc = document.documentElement;
    var body = document.body;
    return {
      x: Math.max(window.scrollX || 0, doc ? doc.scrollLeft || 0 : 0, body ? body.scrollLeft || 0 : 0),
      y: Math.max(window.scrollY || 0, doc ? doc.scrollTop || 0 : 0, body ? body.scrollTop || 0 : 0)
    };
  }
  function escapeAttribute(value){
    return String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }
  function snapshotBackgroundColor(){
    try {
      var probe = window.getComputedStyle(document.body || document.documentElement);
      var bg = probe && probe.backgroundColor || '';
      if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return '#ffffff';
      return bg;
    } catch (_) { return '#ffffff'; }
  }
  function canvasLooksBlank(ctx, cw, ch){
    try {
      var data = ctx.getImageData(0, 0, cw, ch).data;
      var step = Math.max(4, Math.floor((cw * ch) / 4096)) * 4;
      var first = null, samples = 0;
      for (var i = 0; i + 3 < data.length; i += step){
        samples++;
        if (!first){ first = [data[i], data[i+1], data[i+2], data[i+3]]; continue; }
        if (Math.abs(data[i]-first[0]) > 6 || Math.abs(data[i+1]-first[1]) > 6 ||
            Math.abs(data[i+2]-first[2]) > 6 || Math.abs(data[i+3]-first[3]) > 6) return false;
      }
      return samples > 8;
    } catch (_) { return false; }
  }
  function renderSnapshot(id){
    var w = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1);
    var h = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1);
    var dpr = window.devicePixelRatio || 1;
    var bgColor = snapshotBackgroundColor();
    var docW = Math.max(w, document.documentElement.scrollWidth || 0, document.body ? document.body.scrollWidth : 0);
    var docH = Math.max(h, document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
    var clone = document.documentElement.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    inlineSnapshotStyles(document.documentElement, clone);
    pruneHiddenSnapshotNodes(document.documentElement, clone);
    var scroll = scrollOffset();
    var cloneBody = clone.querySelector('body');
    var rootStyle = clone.getAttribute('style') || '';
    var bodyStyle = cloneBody ? cloneBody.getAttribute('style') || '' : '';
    var bodyContent = cloneBody ? cloneBody.innerHTML : clone.innerHTML;
    var wrapperStyle = rootStyle + bodyStyle +
      'margin:0;position:relative;left:' + (-scroll.x) + 'px;top:' + (-scroll.y) + 'px;' +
      'width:' + docW + 'px;height:' + docH + 'px;overflow:visible;';
    var html = '<div xmlns="http://www.w3.org/1999/xhtml" style="' + escapeAttribute(wrapperStyle) + '">' + bodyContent + '</div>';
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<foreignObject x="0" y="0" width="' + docW + '" height="' + docH + '">' + html + '</foreignObject></svg>';
    var img = new Image();
    img.onload = function(){
      try {
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
        var ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no 2d context');
        ctx.scale(dpr, dpr);
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        if (canvasLooksBlank(ctx, canvas.width, canvas.height)) {
          window.parent.postMessage({ type: 'od:snapshot:result', id: id, error: 'empty-render' }, '*');
          return;
        }
        window.parent.postMessage({ type: 'od:snapshot:result', id: id, dataUrl: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height }, '*');
      } catch (err) {
        window.parent.postMessage({ type: 'od:snapshot:result', id: id, error: String(err && err.message || err) }, '*');
      }
    };
    img.onerror = function(){
      window.parent.postMessage({ type: 'od:snapshot:result', id: id, error: 'snapshot image failed' }, '*');
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (!data || data.type !== 'od:snapshot' || !data.id) return;
    waitForImages().then(function(){ renderSnapshot(String(data.id)); });
  });
})();
</script>`;

function previewBridgeTokens(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(previewBridgeTokens);
  if (typeof value !== 'string') return [];
  return value.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
}

function wantsUrlPreviewScrollBridge(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'scroll' || token === '1' || token === 'true');
}

function wantsUrlPreviewScrollbars(value: unknown): boolean {
  return previewBridgeTokens(value).includes('scrollbars');
}

function wantsUrlPreviewSelectionBridge(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'selection' || token === 'comment' || token === 'comments' || token === 'annotation');
}

function wantsUrlPreviewSnapshotBridge(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'snapshot' || token === 'image' || token === 'capture');
}

function wantsUrlPreviewObservabilityBridge(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'observability' || token === 'errors' || token === 'diagnostics');
}

function wantsUrlPreviewSandboxGuard(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'sandbox' || token === 'storage');
}

function wantsUrlPreviewFocusGuard(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'focus');
}

function wantsUrlPreviewRedirectGuard(value: unknown): boolean {
  return previewBridgeTokens(value).some((token) => token === 'redirect');
}

function applyUrlPreviewBridgesToHtml(
  transformed: string | Buffer,
  mime: string,
  requestedBridge: unknown,
  base?: { href: string; expiresAt: number },
): string | Buffer {
  if (!/^text\/html(?:;|$)/i.test(mime)) return transformed;
  const hasBridges = wantsUrlPreviewScrollBridge(requestedBridge)
    || wantsUrlPreviewScrollbars(requestedBridge)
    || wantsUrlPreviewSelectionBridge(requestedBridge)
    || wantsUrlPreviewSnapshotBridge(requestedBridge)
    || wantsUrlPreviewObservabilityBridge(requestedBridge)
    || wantsUrlPreviewSandboxGuard(requestedBridge)
    || wantsUrlPreviewFocusGuard(requestedBridge)
    || wantsUrlPreviewRedirectGuard(requestedBridge);
  if (!hasBridges && !base) return transformed;

  let html = Buffer.isBuffer(transformed) ? transformed.toString('utf8') : transformed;
  // Sanitize the <title> so Cmd+P -> "Save as PDF" produces a Teams-safe
  // filename. URL-load iframes cannot rely on the host rewriting the document
  // title after load, and powered previews are intentionally cross-origin.
  if (hasBridges) html = daemonSanitizeTitleInDoc(html);
  // Locate real tags once. Splice the original string so inline bundles containing
  // HTML literals (e.g. ECharts' "</body>") and authored markup stay intact.
  const $ = load(html, { sourceCodeLocationInfo: true });
  const root = $.root().children('html');
  // Template contents live in a separate document fragment and are inert.
  const scripts = $('html script');
  let head = '';
  let body = '';
  if (base && !$('html base').length) {
    head += `<base href="${base.href}" data-od-project-preview-base>` + buildPreviewBaseHrefBridge(base);
  }
  // Guards must run in this order before authored scripts.
  if (wantsUrlPreviewSandboxGuard(requestedBridge) && !scripts.is('[data-od-sandbox-shim]')) {
    head += buildPreviewSandboxShim();
  }
  if (wantsUrlPreviewRedirectGuard(requestedBridge) && !scripts.is('[data-od-preview-redirect-guard]')) {
    head += buildPreviewRedirectGuard({
      blockLoadTimeScriptRedirect: previewHtmlHasLoadTimeLocationNavigation(html),
    });
  }
  if (wantsUrlPreviewObservabilityBridge(requestedBridge) && !scripts.is(`[${PREVIEW_OBSERVABILITY_BRIDGE_MARKER}]`)) {
    head += buildPreviewObservabilityBridge();
  }
  if (wantsUrlPreviewFocusGuard(requestedBridge) && !scripts.is('[data-od-preview-focus-guard]')) {
    head += buildPreviewFocusGuard();
  }
  if (wantsUrlPreviewScrollbars(requestedBridge) && !scripts.is('[data-od-preview-scrollbars]')) {
    head += `<script data-od-preview-scrollbars>${buildNativeScrollbarsScript()}</script>`;
  }
  if (wantsUrlPreviewScrollBridge(requestedBridge) && !scripts.is('[data-od-url-scroll-bridge]')) {
    body += URL_PREVIEW_SCROLL_BRIDGE;
  }
  if (wantsUrlPreviewSelectionBridge(requestedBridge) && !scripts.is('[data-od-url-selection-bridge]')) {
    body += URL_PREVIEW_SELECTION_BRIDGE;
  }
  if (wantsUrlPreviewSnapshotBridge(requestedBridge) && !scripts.is('[data-od-url-snapshot-bridge]')) {
    body += URL_PREVIEW_SNAPSHOT_BRIDGE;
  }

  // Insert from right to left so both offsets still refer to the parsed source.
  const htmlTag = root[0]?.sourceCodeLocation;
  if (body) {
    const offset = root.children('body')[0]?.sourceCodeLocation?.endTag?.startOffset
      ?? htmlTag?.endTag?.startOffset ?? html.length;
    html = html.slice(0, offset) + body + html.slice(offset);
  }
  if (head) {
    const headTag = root.children('head')[0]?.sourceCodeLocation?.startTag;
    const doctype = $.root().contents().toArray().find(node => node.type === 'directive' && node.name === '!doctype');
    const offset = headTag?.endOffset ?? htmlTag?.startTag?.endOffset ?? doctype?.sourceCodeLocation?.endOffset ?? 0;
    if (!headTag && htmlTag?.startTag) head = `<head>${head}</head>`;
    html = html.slice(0, offset) + head + html.slice(offset);
  }
  return html;
}

// ---------------------------------------------------------------------------
// Teams-safe title sanitization for the URL-load preview path (issue #3918).
//
// When a user prints an HTML preview via Cmd+P → "Save as PDF", Chromium uses
// the iframe's document <title> as the default filename. The URL-load iframe
// uses sandbox="allow-scripts allow-downloads" (no allow-same-origin), so the
// host page cannot access contentDocument to rewrite the title after load.
// Instead we rewrite it here, in the daemon response, before the browser
// parses the document. The web srcDoc path has its own sanitizeTitleInDoc in
// apps/web/src/runtime/srcdoc.ts — keep the two in sync when the logic changes.
// ---------------------------------------------------------------------------

/** Named non-ASCII entities common in business/design document titles. */
const DAEMON_NAMED_ENTITY_MAP: Record<string, string> = {
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  eth: 'ð', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü',
  yacute: 'ý', thorn: 'þ', yuml: 'ÿ',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å',
  AElig: 'Æ', Ccedil: 'Ç',
  Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
  Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï',
  ETH: 'Ð', Ntilde: 'Ñ',
  Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø',
  Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü',
  Yacute: 'Ý', THORN: 'Þ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', hellip: '…', trade: '™', reg: '®',
  copy: '©', deg: '°', euro: '€', pound: '£', yen: '¥',
};

function daemonSafeFromCodePoint(cp: number): string {
  if (cp < 0 || cp > 0x10ffff) return '�';
  return String.fromCodePoint(cp);
}

function daemonDecodeHtmlEntitiesForTitle(encoded: string): string {
  return encoded
    .replace(/&([A-Za-z]+);/g, (match: string, name: string) => DAEMON_NAMED_ENTITY_MAP[name] ?? match)
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_: string, n: string) => daemonSafeFromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_: string, h: string) => daemonSafeFromCodePoint(parseInt(h, 16)));
}

function daemonSanitizePreviewTitle(text: string): string {
  // Trim first so that leading whitespace cannot hide a ~$ prefix from the
  // anchor-based check below (e.g. "  ~$Invoice" would otherwise survive).
  let result = text.trim();
  // Remove every leading ~$ prefix. A single replace(/^~\$/, '') is not
  // enough when the prefix is doubled ("~$~$Doc"). Loop until stable, then
  // re-trim in case a space followed the prefix ("~$ Invoice" → " Invoice").
  let prev: string;
  do {
    prev = result;
    result = result.replace(/^~\$/, '').trim();
  } while (result !== prev);
  // Replace each disallowed character (or run of them) with a single hyphen.
  // Character class: : # % & * { } \ < > ? / + | "
  // eslint-disable-next-line no-useless-escape
  result = result.replace(/[:#%&*{}\\<>?/+|"]+/g, '-');
  // Final trim to remove any spaces exposed by the substitution.
  return result.trim();
}

/**
 * Find the offset of the first real `<title>` tag in html[0..searchLimit)
 * that is not inside an HTML comment or a `<script>`/`<style>` block.
 * Returns -1 if no real title is found.
 */
function daemonFindRealTitleOffset(html: string, searchLimit: number): number {
  let i = 0;
  const limit = Math.min(html.length, searchLimit);
  while (i < limit) {
    if (html.charCodeAt(i) === 60 /* < */ && html.slice(i, i + 4) === '<!--') {
      const end = html.indexOf('-->', i + 4);
      if (end < 0) return -1;
      i = end + 3;
      continue;
    }
    if (html.charCodeAt(i) === 60 /* < */) {
      const tagMatch = /^<(script|style)\b/i.exec(html.slice(i, i + 20));
      if (tagMatch) {
        const closingTag = `</${tagMatch[1]}`;
        const end = html.toLowerCase().indexOf(closingTag.toLowerCase(), i + tagMatch[0].length);
        if (end < 0) return -1;
        const closeEnd = html.indexOf('>', end);
        i = closeEnd >= 0 ? closeEnd + 1 : end + closingTag.length;
        continue;
      }
    }
    if (html.charCodeAt(i) === 60 /* < */) {
      if (/^<title[\s>]/i.test(html.slice(i, i + 8))) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Rewrite the `<title>` in html so the resulting PDF filename is Teams-safe.
 * Only the real `<head>` title is changed; `<title>` inside comments or script
 * blocks is left untouched. Mirrors sanitizeTitleInDoc in srcdoc.ts.
 *
 * Exported for unit testing; not part of the public API surface.
 */
export function daemonSanitizeTitleInDoc(html: string): string {
  const lower = html.toLowerCase();
  const bodyStart = lower.indexOf('<body');
  const headEnd = lower.lastIndexOf('</head>', bodyStart >= 0 ? bodyStart - 1 : lower.length - 1);
  const searchLimit = headEnd >= 0
    ? headEnd + 7
    : bodyStart >= 0
      ? bodyStart
      : html.length;

  const titleStart = daemonFindRealTitleOffset(html, searchLimit);
  if (titleStart < 0) return html;

  const openTagEnd = html.indexOf('>', titleStart);
  if (openTagEnd < 0) return html;

  const closingTagStart = html.toLowerCase().indexOf('</title>', openTagEnd + 1);
  if (closingTagStart < 0) return html;

  const closingTagEnd = html.indexOf('>', closingTagStart);
  if (closingTagEnd < 0) return html;

  const openTag = html.slice(titleStart, openTagEnd + 1);
  const rawContent = html.slice(openTagEnd + 1, closingTagStart);
  const closeTag = html.slice(closingTagStart, closingTagEnd + 1);

  const decoded = daemonDecodeHtmlEntitiesForTitle(rawContent);
  const safe = daemonSanitizePreviewTitle(decoded);

  return html.slice(0, titleStart) + openTag + safe + closeTag + html.slice(closingTagEnd + 1);
}

function normalizeChatSessionMode(value: unknown): ChatSessionMode {
  return value === 'chat' || value === 'plan' ? value : 'design';
}

function isDesignSystemLikeProject(project: any): boolean {
  const metadata = project?.metadata;
  if (!metadata || typeof metadata !== 'object') return false;
  return (
    metadata.kind === 'brand' ||
    metadata.importedFrom === 'design-system' ||
    metadata.importedFrom === 'brand-extraction' ||
    (typeof metadata.brandDesignSystemId === 'string' && metadata.brandDesignSystemId.trim().length > 0)
  );
}

function normalizeProjectDuplicateName(value: unknown, sourceProject: any): string {
  const explicit = typeof value === 'string' ? value.trim() : '';
  if (explicit) return explicit.slice(0, 160);
  const sourceName = typeof sourceProject?.name === 'string' && sourceProject.name.trim()
    ? sourceProject.name.trim()
    : 'Untitled';
  return `${sourceName} Copy`.slice(0, 160);
}

function normalizePendingPrompt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isSameProjectGitBranchSelection(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return String(left.repositoryUrl ?? '').trim()
    === String(right.repositoryUrl ?? '').trim()
    && String(left.branch ?? '').trim() === String(right.branch ?? '').trim()
    && String(left.gitRefId ?? '') === String(right.gitRefId ?? '');
}

function isSameProjectGitBranchBinding(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return String(left.repositoryUrl ?? '').trim()
    === String(right.repositoryUrl ?? '').trim()
    && String(left.branch ?? '').trim() === String(right.branch ?? '').trim();
}

function normalizeProjectMetadataGitWorktreeState(
  metadata: Record<string, unknown>,
  existingMetadata: ProjectMetadata | null | undefined,
): Record<string, unknown> {
  const branch = metadata.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return metadata;
  const currentBranch = branch as Record<string, unknown>;

  const existingBranch = existingMetadata?.defaultGitBranch;
  const existingWorktreeState = existingBranch?.worktreeState
    ?? (existingBranch ? 'active' : 'pending');
  // A task that never materialized its repository still owes a first clone,
  // whichever ref is selected now, so refreshing its ref must not turn it
  // into a branch switch.
  const stillUnmaterialized = existingWorktreeState === 'pending'
    || existingWorktreeState === 'unmaterialized';
  const worktreeState = isSameProjectGitBranchSelection(currentBranch, existingBranch)
    ? existingWorktreeState
    : (stillUnmaterialized ? existingWorktreeState : 'switching');
  return {
    ...metadata,
    defaultGitBranch: { ...currentBranch, worktreeState },
  };
}

// The Git binding is decided when the project is created: a project without a
// branch stays unlinked, and a project with a branch can only refresh its ref.
// There is no draft window, because PATCH is reachable from the CLI, other
// tabs, and direct HTTP, not just the composer that hides the picker.
function lockProjectMetadataDefaultGitBranch(
  metadata: Record<string, unknown>,
  existingMetadata: ProjectMetadata | null | undefined,
): boolean {
  const existingBranch = existingMetadata?.defaultGitBranch;
  if (!existingBranch) {
    return !('defaultGitBranch' in metadata && metadata.defaultGitBranch != null);
  }

  if (!('defaultGitBranch' in metadata)) {
    // updateProject replaces metadata wholesale. Preserve the locked branch so
    // unrelated metadata patches cannot silently detach the managed worktree.
    metadata.defaultGitBranch = existingBranch;
    return true;
  }
  if (metadata.defaultGitBranch == null) return false;
  if (
    typeof metadata.defaultGitBranch === 'object'
    && isSameProjectGitBranchBinding(metadata.defaultGitBranch, existingBranch)
  ) {
    const incomingBranch = metadata.defaultGitBranch as Record<string, unknown>;
    metadata.defaultGitBranch = {
      ...incomingBranch,
      repositoryUrl: existingBranch.repositoryUrl,
      branch: existingBranch.branch,
      ...(typeof incomingBranch.gitRefId === 'string' && incomingBranch.gitRefId.trim()
        ? { gitRefId: incomingBranch.gitRefId.trim() }
        : { gitRefId: existingBranch.gitRefId }),
    };
    return true;
  }
  return false;
}

function markNewProjectGitWorktreePending(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const branch = metadata?.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return metadata;
  const currentBranch = branch as Record<string, unknown>;
  return {
    ...metadata,
    defaultGitBranch: { ...currentBranch, worktreeState: 'pending' },
  };
}

function markProjectGitWorktreeUnmaterialized(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const branch = metadata?.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return metadata;
  const currentBranch = branch as Record<string, unknown>;
  return {
    ...metadata,
    defaultGitBranch: { ...currentBranch, worktreeState: 'unmaterialized' },
  };
}

// The detail and inventory routes share a daemon. Coalesce concurrent reads
// and leave a failed selection paused until its remote check succeeds.
const gitWarmups = new WeakMap<object, Map<string, { binding: string; failed: boolean }>>();

/**
 * Every writable Git task must own the managed directory shape: `.worktree`
 * holds `.git` and the task files, and the outer task root holds only daemon
 * state. A copied task inherits the source's repository/branch binding and
 * owns a worktree that already holds its files but not its repository, and an
 * interrupted sync can strand files beside `.worktree`. Entering such a task
 * therefore settles its worktree exactly like a freshly created one: off the
 * response path, through the shared per-project queue, and idempotent — a task
 * whose shape is already correct is left untouched, and a failed clone leaves
 * the task unmaterialized for a reconnect (or the first run) to retry.
 */
function warmProjectGitWorktree(
  ctx: Pick<RegisterProjectRoutesDeps, 'projectFiles' | 'db'>,
  projectId: string,
  metadata: unknown,
  canWriteFiles?: () => Promise<boolean>,
  remoteConnected = false,
): void {
  const activateProjectGitWorktree = ctx.projectFiles?.activateProjectGitWorktree;
  if (typeof activateProjectGitWorktree !== 'function') return;
  // Imported user folders own their own Git state and must never be warmed
  // into a daemon-managed worktree.
  if (!hasGitWorktreeMetadata(metadata as ProjectMetadata | null | undefined)) return;
  const selection = (metadata as ProjectMetadata).defaultGitBranch!;
  // Copies already contain their local preview. For remote repositories only
  // the successful connection check should start the first checkout.
  const remoteCopy = selection.worktreeState === 'unmaterialized'
    && isSupportedGitRemoteUrl(selection.repositoryUrl);
  if (remoteCopy && !remoteConnected) return;
  const binding = JSON.stringify([selection.repositoryUrl, selection.branch, selection.worktreeState]);
  let warmups = gitWarmups.get(ctx.db);
  if (!warmups) {
    warmups = new Map();
    gitWarmups.set(ctx.db, warmups);
  }
  void (async () => {
    const attempt = { binding, failed: false };
    try {
      // A read-only mirror holds published files without .git. Rebuilding it
      // would remove the preview on every read if the remote is inaccessible.
      if (canWriteFiles && !await canWriteFiles()) return;
      const previous = warmups.get(projectId);
      const sameSelection = previous?.binding === binding;
      if (sameSelection && !(remoteConnected && previous.failed)) return;
      if (!sameSelection && remoteConnected && !remoteCopy) return;
      warmups.set(projectId, attempt);
      await activateProjectGitWorktree(projectId, metadata as ProjectMetadata);
      if (warmups.get(projectId) === attempt) warmups.delete(projectId);
    } catch (error) {
      attempt.failed = true;
      console.warn(
        `[project-git-worktree] activation on task entry failed for ${projectId}:`,
        error,
      );
    }
  })();
}

/**
 * A copy reads its source through the managed shape, never through the
 * source's own settled state: `.worktree` answers when it holds task content,
 * and the task root answers for files an interrupted sync stranded beside it.
 * The view is read-only — a copy never materializes or repairs its source.
 */
function sourceMetadataForCopyRead(sourceProject: any): any {
  const metadata = sourceProject?.metadata;
  if (!hasGitWorktreeMetadata(metadata)) return metadata;
  return {
    ...metadata,
    defaultGitBranch: { ...metadata.defaultGitBranch, worktreeState: 'unmaterialized' },
  };
}

function cloneProjectMetadataForDuplicate(sourceProject: any): Record<string, unknown> {
  const sourceMetadata: Record<string, unknown> =
    sourceProject?.metadata && typeof sourceProject.metadata === 'object'
      ? { ...sourceProject.metadata }
      : {};
  delete sourceMetadata.baseDir;
  delete sourceMetadata.projectLocationId;
  delete sourceMetadata.fromTrustedPicker;
  if (
    sourceMetadata.importedFrom === 'folder'
    || sourceMetadata.importedFrom === 'project-location'
  ) {
    delete sourceMetadata.importedFrom;
  }
  delete sourceMetadata.orchestratorWorkspace;
  delete sourceMetadata.sharedProjectPlaceholderAt;
  // A managed Git task owns its partial clone and detached task worktree. A
  // copy keeps the selected repository/branch and the managed directory
  // shape, but it must not attach the source `.git`: the copied task stays
  // unmaterialized until its first entry or run clones its own worktree.
  return markProjectGitWorktreeUnmaterialized({
    ...sourceMetadata,
    sourceProjectId: sourceProject.id,
    sourceProjectName: sourceProject.name,
  });
}

function shouldDuplicateVueGitArtifactsOnly(metadata: unknown): boolean {
  const branch = (metadata as ProjectMetadata | null | undefined)?.defaultGitBranch;
  return Boolean(
    branch?.repositoryUrl?.trim()
    && branch?.branch?.trim()
    && isConfirmedVueProjectMetadata(metadata),
  );
}

const VUE_ARTIFACT_DUPLICATE_PRIORITY = [
  'preview-dist',
  'dist',
  'output',
  '.output',
  'build',
] as const;

function vueArtifactFilePathPriority(name: string): number | null {
  let priority: number | null = null;
  for (const segment of String(name).replaceAll('\\', '/').split('/')) {
    const index = VUE_ARTIFACT_DUPLICATE_PRIORITY.indexOf(
      segment.toLowerCase() as typeof VUE_ARTIFACT_DUPLICATE_PRIORITY[number],
    );
    if (index >= 0 && (priority === null || index < priority)) {
      priority = index;
    }
  }
  return priority;
}

function selectProjectFilesForDuplicate(
  sourceFiles: Array<{ name: unknown }>,
  sourceMetadata: unknown,
): Array<{ name: unknown }> {
  if (!shouldDuplicateVueGitArtifactsOnly(sourceMetadata)) return sourceFiles;

  const selectedFiles = sourceFiles.flatMap((file) => {
    if (typeof file.name !== 'string') return [];
    const priority = vueArtifactFilePathPriority(file.name);
    return priority === null ? [] : [{ file, priority }];
  });
  const selectedPriority = Math.min(
    ...selectedFiles.map(({ priority }) => priority),
  );
  return selectedFiles
    .filter(({ priority }) => priority === selectedPriority)
    .map(({ file }) => file);
}

/** Keep a copied task's workspace, but not the source task's live preview tab. */
export function withoutDevelopmentPreviewTab(state: ProjectTabsState): ProjectTabsState {
  const next: ProjectTabsState = {
    tabs: state.tabs.filter((tabId) => tabId !== DEVELOPMENT_PREVIEW_TAB_ID),
    active: state.active === DEVELOPMENT_PREVIEW_TAB_ID ? null : state.active,
  };
  if (state.browserTabs?.length) {
    const browserTabs = state.browserTabs.filter((tab) => tab.id !== DEVELOPMENT_PREVIEW_TAB_ID);
    if (browserTabs.length > 0) next.browserTabs = browserTabs;
  }
  return next;
}

function hasDevelopmentPreviewTab(state: ProjectTabsState): boolean {
  return state.tabs.includes(DEVELOPMENT_PREVIEW_TAB_ID)
    || state.browserTabs?.some((tab) => tab.id === DEVELOPMENT_PREVIEW_TAB_ID) === true;
}

function developmentPreviewBrowserTab(
  state: ProjectTabsState,
): NonNullable<ProjectTabsState['browserTabs']>[number] | null {
  return state.browserTabs?.find((tab) => tab.id === DEVELOPMENT_PREVIEW_TAB_ID) ?? null;
}

function preserveNewerDevelopmentPreview(
  incoming: ProjectTabsState,
  current: ProjectTabsState,
): ProjectTabsState {
  const previewTab = developmentPreviewBrowserTab(current);
  if (!previewTab && !current.tabs.includes(DEVELOPMENT_PREVIEW_TAB_ID)) return incoming;
  const next: ProjectTabsState = { ...incoming };
  if (current.tabs.includes(DEVELOPMENT_PREVIEW_TAB_ID)
    && !next.tabs.includes(DEVELOPMENT_PREVIEW_TAB_ID)) {
    next.tabs = [...next.tabs, DEVELOPMENT_PREVIEW_TAB_ID];
  }
  if (previewTab) {
    const browserTabs = (next.browserTabs ?? []).filter(
      (tab) => tab.id !== DEVELOPMENT_PREVIEW_TAB_ID,
    );
    next.browserTabs = [...browserTabs, previewTab];
  }
  if (current.developmentPreviewOpenedAt !== undefined) {
    next.developmentPreviewOpenedAt = current.developmentPreviewOpenedAt;
  }
  return next;
}

export function registerProjectRoutes(app: Express, ctx: RegisterProjectRoutesDeps) {
  const { db, design } = ctx;
  const projectTelemetry = ctx.telemetry;
  const { sendApiError, createSseResponse } = ctx.http;
  const { DESIGN_SYSTEMS_DIR, PROJECTS_DIR, SKILLS_DIR, BRANDS_DIR, USER_DESIGN_SYSTEMS_DIR, RUNTIME_DATA_DIR } = ctx.paths;
 const { readAppConfig, writeAppConfig } = ctx.appConfig;
 const { desktopArtifactExporter, daemonUrlRef, hdwCloudClient } = ctx;
 const {
   insertProject,
    validateLinkedDirs,
    getProject,
    updateProject,
    dbDeleteProject,
    removeProjectDir,
    stageProjectDirsForDelete,
    ensureWorkspaceProject,
    getWorkspaceProject,
    getWorkspaceProjectByProjectId,
    listWorkspaceProjects,
    updateWorkspaceProject,
    rebindWorkspaceProject,
    deleteWorkspaceProject,
    countWorkspaceProjectRefs,
  } = ctx.projectStore;
  const { writeProjectFile, readProjectFile, ensureProject, listFiles, listTabs, setTabs, resolveProjectDir } = ctx.projectFiles;
  // Copying a task keeps its resource paths. The daemon-injected copy also
  // restores a missing snapshot against the source task, which it can only
  // identify by id: a managed Git task resolves to `<task root>/.worktree`.
  const copySourceTaskDependencies = async (
    sourceProject: NonNullable<ReturnType<typeof getProject>>,
    targetDir: string,
  ) => {
    const sourceDir = resolveProjectDir(
      PROJECTS_DIR,
      sourceProject.id,
      sourceMetadataForCopyRead(sourceProject),
    );
    const dependencies = sourceProject.metadata?.runtimeDependencies;
    if (ctx.projectFiles.copyTaskDependencies) {
      await ctx.projectFiles.copyTaskDependencies(sourceProject.id, sourceDir, targetDir, dependencies);
      return;
    }
    await copyTaskDependencies(sourceDir, targetDir, dependencies);
  };
  const { insertConversation } = ctx.conversations;
  const { getTemplate, listTemplates, deleteTemplate, insertTemplate, findTemplateByNameAndProject, updateTemplate } = ctx.templates;
  const { listLatestProjectRunStatuses, listProjectsAwaitingInput, normalizeProjectDisplayStatus, composeProjectDisplayStatus, listProjects, listUnboundProjects } = ctx.status;
  const { subscribeFileEvents, activeProjectEventSinks } = ctx.events;
  const { randomId } = ctx.ids;
  const { validateProjectDesignSystemId, validateProjectSkillId } = ctx.validation;
 const { collabSync, teamProjectCatalog, workspaceTypes } = ctx;
  // The task worktree is part of the delete response; its runner may contain
  // installed dependencies and is removed without blocking the HTTP response.
  const removeGitRuntimeRunnerInBackground = (
    projectId: string,
    metadata: ProjectMetadata | null | undefined,
  ) => {
    void removeProjectGitRuntimeRunner({
      metadata,
      projectId,
      projectsRoot: PROJECTS_DIR,
      dataDir: RUNTIME_DATA_DIR,
      releaseRuntimeRoot: ctx.releaseGitRuntimeRoot,
    }).catch(() => {});
  };
  // Nothing may outlive a deleted task directory: a surviving preview, build,
  // or terminal keeps writing into a path that is about to disappear. The
  // stopper force-kills what it owns and rejects when something survives, and
  // this helper turns that rejection into a refusal that leaves the task
  // intact instead of deleting it out from under a live process.
  const stopTaskProcessesOrRespond = async (
    res: Response,
    projectId: string,
    metadata: ProjectMetadata | null | undefined,
  ): Promise<boolean> => {
    if (!ctx.stopTaskProcesses) return true;
    try {
      await ctx.stopTaskProcesses({ projectId, metadata });
      return true;
    } catch (error) {
      sendApiError(
        res,
        409,
        'TASK_PROCESSES_STILL_RUNNING',
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  };
 const coverHelpers = createProjectCoverHelpers({
   revokePreviewScope: ctx.projectFiles.revokePreviewScope,
   checkTaskDependencyAccess: ctx.projectFiles.checkTaskDependencyAccess,
   db,
   projectsDir: PROJECTS_DIR,
   runtimeDataDir: RUNTIME_DATA_DIR,
   desktopArtifactExporter: desktopArtifactExporter ?? null,
   daemonUrlRef: daemonUrlRef ?? null,
   hdwCloudClient: hdwCloudClient ?? null,
   getWorkspaceProjectByProjectId,
   updateProject,
   ensureProject,
   readProjectFile,
   listFiles,
   ...(ctx.waitForProjectContentSync
     ? { waitForProjectContentSync: ctx.waitForProjectContentSync }
     : {}),
   ...(ctx.notifyTeamProjectCoverChanged
     ? { notifyTeamProjectCoverChanged: ctx.notifyTeamProjectCoverChanged }
     : {}),
   ...(ctx.notifyProjectCoverChanged
     ? { notifyProjectCoverChanged: ctx.notifyProjectCoverChanged }
     : {}),
 });

  async function copySourceCover(
    source: NonNullable<ReturnType<typeof getProject>>,
    targetProjectId: string,
    targetMetadata: ProjectCoverMetadata,
    sharedCoverDigest?: string | null,
  ): Promise<{ digest: string | null; availableOnHdw: boolean }> {
    const binding = getWorkspaceProjectByProjectId(db, source.id);
    // Copy access has already been verified. A catalog lookup for the card
    // thumbnail must not roll back files that were copied locally.
    const catalogDigest = sharedCoverDigest !== undefined
      ? sharedCoverDigest
      : binding?.visibility === 'team'
        ? (await hdwCloudClient?.getTeamProject?.(binding.workspaceId, source.id).catch(() => null))?.coverDigest
        : null;
    let cover = (await readProjectCover(PROJECTS_DIR, source.id, source.metadata))?.buffer ?? null;
    let digest = cover ? createHash('sha256').update(cover).digest('hex') : null;

    // A team card can display a different cover than this device's local PNG.
    if (catalogDigest && catalogDigest !== digest) {
      if (!daemonUrlRef) throw new Error('Source task cover is temporarily unavailable');
      const response = await fetch(
        new URL(`/api/hdw/api/community/cover/${encodeURIComponent(catalogDigest)}`, daemonUrlRef.current),
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!response.ok) throw new Error('Source task cover is temporarily unavailable');
      cover = Buffer.from(await response.arrayBuffer());
      digest = createHash('sha256').update(cover).digest('hex');
      if (digest !== catalogDigest) throw new Error('Source task cover digest does not match');
    }

    if (cover) {
      const targetCoverPath = resolveProjectCoverWritePath(
        PROJECTS_DIR,
        targetProjectId,
        targetMetadata,
      );
      await mkdir(path.dirname(targetCoverPath), { recursive: true });
      await writeFile(targetCoverPath, cover);
    }
    return { digest, availableOnHdw: Boolean(catalogDigest) };
  }

 const learnAssertedWorkspaceType = (context: WorkspaceResourceContext | null) => {
    if (!context?.workspaceTypeAsserted) return;
    workspaceTypes?.learn({
      workspaceId: context.workspaceId,
      workspaceType: context.workspaceTypeAsserted,
    });
  };
  const verifyWorkspaceProjectReadAuthority =
    ctx.verifyWorkspaceReadAuthority ?? ctx.verifyWorkspaceRequestAuthority;
  const authorizeProjectRequest =
    ctx.authorizeProjectRequest ??
    createAuthorizeProjectRequest({
      db,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      isProjectRevoked: (_db, projectId) =>
        ctx.isProjectRevoked?.(projectId) ?? false,
      isProjectUnmaterializedPlaceholder: (_db, projectId) =>
        ctx.isProjectUnmaterializedPlaceholder?.(projectId) ?? false,
      ...(ctx.verifyWorkspaceRequestAuthority
        ? { verifyWorkspaceRequestAuthority: ctx.verifyWorkspaceRequestAuthority }
        : {}),
      sendApiError,
    });
 const enforceWorkspaceProjectMutation = createEnforceWorkspaceProjectMutation(
   ctx.verifyWorkspaceRequestAuthority,
   ctx.verifyPersonalProjectDeleteLeaseAuthority,
   authorizeProjectRequest,
 );
 // Share-aware read authorization: if a share record exists for this project
 // + the current user, skip workspace-membership authorization. This lets
 // non-team-members open shared projects read-only.
 async function authorizeProjectReadWithShare(
   req: any,
   res: Response,
   projectId: string,
   options?: { allowNavigationQuery?: boolean },
 ): Promise<boolean> {
   try {
     const shareAuthorized = Boolean(
       await ctx.collabSync?.resolveShareAccess?.(projectId, req) ?? false,
     );
     if (shareAuthorized) return true;
   } catch {
     // Share lookup failed. A Shared-space mirror still fails closed below;
     // ordinary workspace projects may continue through regular authorization.
   }
   const binding = getWorkspaceProjectByProjectId(db, projectId);
   const sharedSpaceMirrorRequiresGrant = binding?.workspaceId === getSharedSpaceTeamId()
     && binding.visibility === 'team'
     && binding.createdByWorkspaceMemberId !== getSharedSpaceMemberId();
   if (sharedSpaceMirrorRequiresGrant) {
     sendApiError(
       res,
       403,
       'WORKSPACE_PROJECT_SHARE_REQUIRED',
       'shared project access is no longer granted',
     );
     return false;
   }
   return authorizeProjectRequest(req, res, projectId, {
     mode: 'read',
     ...(options?.allowNavigationQuery ? { allowNavigationQuery: true } : {}),
   });
 }
 async function verifiedWorkspaceProjectContext(
    req: any,
  ): Promise<WorkspaceProjectContext | null> {
    if (!ctx.verifyWorkspaceRequestAuthority) return null;
    const verified = await ctx.verifyWorkspaceRequestAuthority(req);
    return verified.ok ? workspaceResourceContextFromVerified(verified.context) : null;
  }
  // Duplicate/import paths use the same optional local attribution as ordinary
  // project creation. Cloud authority is checked only when a later operation
  // actually shares, syncs, or publishes the project.
  const resolveCreatedProjectHomeWithLocalAttribution = createCreatedProjectWorkspaceResolver({
    ...(ctx.fetchProjectCreationWorkspaceDirectory
      ? { fetchWorkspaceDirectory: ctx.fetchProjectCreationWorkspaceDirectory }
      : {}),
    ...(ctx.configuredEnv ? { configuredEnv: ctx.configuredEnv } : {}),
  });
  const resolveCreatedProjectHome: CreatedProjectWorkspaceResolver = async (req) => {
    const home = await resolveCreatedProjectHomeWithLocalAttribution(req);
    learnAssertedWorkspaceType(home);
    return home;
  };
  function sendMissingWorkspaceContext(res: Response) {
    return sendApiError(res, 401, 'WORKSPACE_CONTEXT_REQUIRED', 'workspace context is required');
  }
  async function authoritativeWorkspaceProjectContext(
    req: any,
    res: Response,
    expectedWorkspaceId: string,
    verifyAuthority = ctx.verifyWorkspaceRequestAuthority,
  ): Promise<WorkspaceProjectContext | null> {
    if (!verifyAuthority) {
      const legacy = workspaceProjectContext(req, expectedWorkspaceId);
      if (!legacy) sendMissingWorkspaceContext(res);
      return legacy;
    }
    const verified = await verifyAuthority(req);
    if (!verified.ok) {
      // A retryable authority outage must stay retryable on the wire: clients
      // need both the flag and the daemon's outage-circuit window to decide
      // whether waiting out the failure can still succeed.
      sendApiError(res, verified.status, verified.code, verified.message, {
        ...(verified.retryable ? { retryable: true } : {}),
        ...(typeof verified.retryAfterMs === 'number'
          ? { retryAfterMs: verified.retryAfterMs }
          : {}),
      });
      return null;
    }
    if (verified.context.workspaceId !== expectedWorkspaceId) {
      sendApiError(
        res,
        403,
        'WORKSPACE_ACCESS_DENIED',
        'the requested workspace does not match the route workspace',
      );
      return null;
    }
    return workspaceResourceContextFromVerified(verified.context);
  }
  /**
   * Refuse — loudly — to record a team share in a workspace that cannot host
   * one. Loudly is the point: the impossible rows this prevents are invisible
   * locally and only surface as `403 missing_principal` on every later collab
   * call, which is how one shipped and survived in a dogfood user's daemon.
   */
  function sendTeamShareScopeRefused(
    res: Response,
    ctx: WorkspaceProjectContext,
    reason: TeamShareScopeRefusal,
  ) {
    console.warn(
      `[od] refused a team share into workspace ${ctx.workspaceId} (${reason}): ` +
        'a team share requires a team workspace; a personal workspace has no team plane.',
    );
    return sendApiError(
      res,
      409,
      'WORKSPACE_TEAM_SHARE_REQUIRES_TEAM_WORKSPACE',
      'a project can only be shared to a team from a team workspace',
    );
  }
  function pendingSyncIntent(projectId: string, workspaceId: string, visibility: 'personal' | 'team') {
    return {
      event: visibility === 'team' ? 'project_team_share_requested' : 'project_team_unshare_requested',
      projectId,
      workspaceId,
    };
  }
  class TeamProjectCatalogListError extends Error {
    constructor(readonly cause: unknown) {
      super('team project catalog list failed');
      this.name = 'TeamProjectCatalogListError';
    }
  }
  class TeamProjectSyncError extends Error {
    constructor(readonly cause: unknown) {
      super(String(cause));
      this.name = 'TeamProjectSyncError';
    }
  }
  function sendTeamProjectSyncError(res: Response, { cause }: TeamProjectSyncError) {
    if (cause instanceof HdwCloudError && cause.status === 403) {
      if (cause.code === 'project_author_target_access_denied') {
        return sendApiError(
          res,
          403,
          'PROJECT_AUTHOR_TARGET_ACCESS_DENIED',
          'The original author must have write access to the destination project',
        );
      }
      return sendApiError(res, 403, 'WORKSPACE_ACCESS_DENIED', 'project transfer was denied by the cloud service');
    }
    // Keep the stable client-facing code, but attach the upstream
    // classification so a 503 can be diagnosed from the response alone
    // instead of the generic "temporarily unavailable" message.
    const upstream = cause instanceof HdwCloudError
      ? { status: cause.status, code: cause.code }
      : undefined;
    return sendApiError(
      res,
      503,
      'UPSTREAM_UNAVAILABLE',
      'team project synchronization is temporarily unavailable; retry the operation',
      { retryable: true, ...(upstream ? { details: { upstream } } : {}) },
    );
  }
  function normalizeWorkspaceProjectRow(row: any, ctx: WorkspaceProjectContext) {
    let metadata: unknown;
    try {
      metadata = row.metadataJson ? JSON.parse(row.metadataJson) : undefined;
    } catch {
      metadata = undefined;
    }
    // A move/rename/share-visibility change touches only the workspace_projects
    // row, not the project's own content (projects.updated_at) — but it is real,
    // recent activity on this project from the user's point of view. Report the
    // later of the two so the "最近更新" label matches the sort order above
    // (ORDER BY MAX(p.updated_at, wp.updated_at)), instead of a card that jumps
    // to the top of the list while still showing a stale "18 hours ago".
    const lastActivityAt = Math.max(row.updatedAt, row.workspaceUpdatedAt ?? 0);
    const project = {
      id: row.id,
      name: row.name,
      skillId: row.skillId,
      designSystemId: row.designSystemId,
      pendingPrompt: row.pendingPrompt ?? undefined,
      metadata,
      appliedPluginSnapshotId: row.appliedPluginSnapshotId ?? undefined,
      customInstructions: row.customInstructions ?? undefined,
      createdAt: row.createdAt,
      updatedAt: lastActivityAt,
      // Carried on the nested project too, so a client that unwraps the summary
      // into a plain Project keeps the binding instead of dropping it.
      workspaceId: row.workspaceId ?? null,
      createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
      coverDigest: row.coverDigest ?? null,
      uedroReviewId: row.uedroReviewId ?? null,
    };
    const resourceState = isWorkspaceLocked(ctx) && row.workspaceVisibility === 'team'
      ? 'frozen'
      : row.resourceState;
   const wp = {
     visibility: row.workspaceVisibility,
     resourceState,
     createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
   };
   return {
     id: project.id,
     name: project.name,
     workspaceId: row.workspaceId,
     visibility: row.workspaceVisibility,
     resourceState,
     createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
     updatedByWorkspaceMemberId: row.updatedByWorkspaceMemberId ?? null,
     resourceHubResourceId: row.resourceHubResourceId ?? null,
     cloudTombstonedAt: row.cloudTombstonedAt ?? null,
     currentUserAccess: projectAccess(wp, ctx, workspaceTypes),
     syncState: row.syncState ?? 'local_only',
     ...(row.syncState === 'pending_upload'
       ? { pendingSyncIntent: pendingSyncIntent(project.id, row.workspaceId, row.workspaceVisibility) }
       : {}),
     createdAt: row.createdAt,
     updatedAt: lastActivityAt,
     metadata,
     project,
     coverDigest: row.coverDigest ?? null,
     uedroReviewId: row.uedroReviewId ?? null,
   };
 }
  function workspaceProjectPrincipal(ctx: WorkspaceProjectContext): ResourceHubPrincipal {
    return {
      memberId: ctx.workspaceMemberId,
      teamId: ctx.workspaceId,
      role: ctx.role,
      lifecycleState: ctx.lifecycleState,
    };
  }

  function workspaceProjectSelfMemberIds(workspaceCtx: WorkspaceProjectContext): Set<string> {
    const username = getSsoUser(ctx.paths.RUNTIME_DATA_DIR)?.username ?? '';
    return new Set([
      workspaceCtx.workspaceMemberId,
      getTeamMemberId(getDefaultTeamId(), username),
      getSharedSpaceMemberId(username),
      getTeamMemberId(workspaceCtx.workspaceId, username),
    ].filter((memberId) => memberId.trim()));
  }

  function reconcileCreatorForRemoteAccess(input: {
    existingCreator: string | null | undefined;
    isOwner: boolean;
    ctx: WorkspaceProjectContext;
    selfMemberIds: Set<string>;
  }): string | null {
    if (input.isOwner) return input.ctx.workspaceMemberId;
    const existingCreator = input.existingCreator?.trim() || null;
    if (!existingCreator) return null;
    return input.selfMemberIds.has(existingCreator) ? null : existingCreator;
  }

  function msFromIso(value: string): number {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }
 function accessForRemoteTeamProject(remote: VelaTeamProjectRecord, ctx: WorkspaceProjectContext) {
   return accessForRemoteTeamProjectWithOwner(remote, ctx, remote.ownerMemberId);
 }
 /**
  * Same as accessForRemoteTeamProject but accepts an explicit ownerMemberId,
  * so catalogEnrichedLocalTeamProjectSummary can pass the remote catalog's
  * ownerMemberId. Ownership is determined by matching the current user's
  * workspace member ID OR the user's default-team (personal space) member ID,
  * since a cross-workspace transfer leaves the remote catalog's ownerMemberId
  * stale (still carrying the personal-space member ID).
  */
 function accessForRemoteTeamProjectWithOwner(
   remote: VelaTeamProjectRecord,
   ctx: WorkspaceProjectContext,
   ownerMemberId: string,
 ) {
   const frozen = remote.access.frozen || isWorkspaceLocked(ctx);
   const canView = remote.access.canView && !frozen && ctx.memberStatus === 'active';
  // The remote catalog's ownerMemberId can be stale after a cross-workspace
  // transfer — it still carries the personal-space member ID. The same user
  // has different member IDs across workspaces, so check if ownerMemberId
  // matches EITHER the current workspace's member ID OR the user's
  // default-team (personal space) member ID. If either matches, this member
  // is the project's owner. Do NOT require remote.access.canEdit — the HDW
  // catalog's canEdit can also be stale; ownership is authoritative.
  const defaultMemberId = getTeamMemberId(getDefaultTeamId());
  const isOwner = ownerMemberId === ctx.workspaceMemberId
    || (defaultMemberId != null && ownerMemberId === defaultMemberId);
   // Content edits, export and review stay creator-only; the team owner/admin
   // may delete a teammate's project without taking its content ownership.
   const canMutate = canView && isOwner;
   const canDelete = canView && (isOwner || ctx.role === 'owner' || ctx.role === 'admin');
   const canDuplicate = canView && ctx.role !== 'guest';
 const disabledReason = frozen
     ? isWorkspaceLocked(ctx)
       ? 'workspace_locked'
       : 'resource_frozen'
     : canView
       ? undefined
       : 'permission_denied';
   return {
     canOpen: canView,
     canRename: canMutate,
      canDelete,
     canDuplicate,
      canMoveToTeam: false,
      canMoveToPersonal: canMutate && ctx.role !== 'guest',
      canExport: canMutate,
      canSendTo: canView && ctx.role !== 'guest',
     canRestoreVersion: canMutate,
     ...(disabledReason ? { disabledReason } : {}),
   };
 }
  function remoteTeamProjectSummary(
    remote: VelaTeamProjectRecord,
    ctx: WorkspaceProjectContext,
  ) {
    const createdAt = msFromIso(remote.createdAt);
    const updatedAt = msFromIso(remote.updatedAt);
    const syncState: ProjectSyncState = velaProjectSyncStateToProject(remote.syncState);
  const resourceState = remote.access.frozen || isWorkspaceLocked(ctx) ? 'frozen' : 'active';
  const name = remote.displayName?.trim() || remote.projectId;
  // Same cross-workspace override as catalogEnrichedLocalTeamProjectSummary:
  // if the remote ownerMemberId still carries the personal-space (default
  // team) member ID, substitute the current workspace's member ID so the
  // frontend's ownedBySelf check (createdByWorkspaceMemberId === selfMemberId)
  // resolves correctly after a transfer.
  const defaultMemberId = getTeamMemberId(getDefaultTeamId());
  const effectiveOwnerId =
    defaultMemberId && remote.ownerMemberId === defaultMemberId
      ? ctx.workspaceMemberId
      : remote.ownerMemberId;
  // A catalog-only summary has no local project directory yet. Reuse the
  // existing placeholder metadata contract so clients do not issue local
  // file/cover reads that can only 404 before the first explicit pull. The
  // materialized local row replaces this projection (and clears the stamp)
  // once real hub content lands.
  const metadata = { sharedProjectPlaceholderAt: updatedAt };
  const project = {
    id: remote.projectId,
    name,
    workspaceId: ctx.workspaceId,
    skillId: null,
    designSystemId: null,
    metadata,
    createdAt,
    updatedAt,
  };
  return {
    // Summary identity is the resource-hub id so two catalog entries that
    // share the same projectId stay distinct in the list (unique React key /
    // owner-scoped lookup by resource id). The web opens the card via the
    // nested `project.id` below, so the real projectId is preserved there.
    id: remote.resourceId,
    name,
    workspaceId: ctx.workspaceId,
    visibility: 'team',
    resourceState,
    createdByWorkspaceMemberId: effectiveOwnerId,
    updatedByWorkspaceMemberId: effectiveOwnerId,
    resourceHubResourceId: remote.resourceId,
    cloudTombstonedAt: null,
   currentUserAccess: accessForRemoteTeamProject(remote, ctx),
   syncState,
  createdAt,
  updatedAt,
  metadata,
    project,
    ...(remote.coverDigest ? { coverDigest: remote.coverDigest } : {}),
    uedroReviewId: remote.uedroReviewId ?? null,
  };
}
  /**
   * Catalog identities this member has just moved back to "personal".
   *
   * A move to personal deletes the hub catalog row inside the same request,
   * but the team catalog is read through a stale-while-revalidate cache, so
   * the very next list can still carry the row that was just removed. The
   * move also nulls `resourceHubResourceId`, which is the key
   * `listRemoteTeamProjectSummaries` dedupes on — so without this gate the
   * stale row is re-materialised as a `visibility: 'team'` card and the
   * project silently reappears as shared.
   *
   * `cloudTombstonedAt` is the local truth for "this member unshared it", and
   * a re-share clears it (see `workspaceProjectMovePatch`). Scoping by owner
   * keeps a teammate's own share of the same project id visible.
   */
  function locallyTombstonedTeamProjects(localRows: any[], ctx: WorkspaceProjectContext) {
    const projectIds = new Set<string>();
    const resourceIds = new Set<string>();
    for (const row of localRows) {
      if (row.workspaceVisibility !== 'personal' || row.cloudTombstonedAt == null) continue;
      projectIds.add(row.id);
      resourceIds.add(projectResourceIdFor(row.id, workspaceProjectPrincipal(ctx)));
    }
    return { projectIds, resourceIds };
  }
  function remoteTeamProjectWasUnsharedLocally(
    remote: VelaTeamProjectRecord,
    tombstoned: { projectIds: Set<string>; resourceIds: Set<string> },
    ctx: WorkspaceProjectContext,
  ): boolean {
    if (tombstoned.resourceIds.has(remote.resourceId)) return true;
    // The resource id derivation depends on the principal that shared the
    // project; fall back to owner-scoped project identity so an unshare
    // performed under a different principal still suppresses its own row.
    return remote.ownerMemberId === ctx.workspaceMemberId && tombstoned.projectIds.has(remote.projectId);
  }
  /**
   * Reconcile a project's local `workspace_projects` row against what B's team
   * catalog says about THIS member's access to it, in both directions.
   *
   * `listRemoteTeamProjectSummaries` passes an already-loaded local row for an
   * exact resource/project match; unmatched catalog rows keep the historical
   * project-id lookup used to repair stale bindings. This keeps the list path
   * at one catalog call without adding one SQLite lookup per visible project.
   * Exact matches may safely repair binding state, but a foreign mirror must
   * remain creator-unattributed in SQLite; the remote owner is display/
   * authorization evidence, not evidence that this daemon created the
   * project. `accessForRemoteTeamProject` derives the DISPLAYED capabilities
   * from `remote.access.canEdit`; without matching ENFORCED state, the two
   * directions disagree:
   *   - `canEdit: true` but the local row is missing/mismatched: the listing
   *     would show a normal-looking, "editable" project whose every save 403s,
   *     because `enforceWorkspaceProjectMutation` never finds a matching row.
   *   - `canEdit: false` but a stale local row happens to already sit under
   *     THIS workspace with THIS member recorded as its creator (a rarer, but
   *     real, coincidence — e.g. a locally-created draft that was never
   *     shared, then this project id got reused by an unrelated team share):
   *     the local row would grant a save the remote side has already revoked.
   * Only a visibly stale exact binding or the existing narrow access-repair
   * case is written. A correct mirror remains untouched.
   */
  function reconcileLocalRowWithRemoteTeamAccess(
    remote: VelaTeamProjectRecord,
    ctx: WorkspaceProjectContext,
    loadedExactRow?: any,
  ): void {
    const existing = loadedExactRow ?? getWorkspaceProjectByProjectId(db, remote.projectId);
    const existingVisibility = existing?.visibility ?? existing?.workspaceVisibility;
    // Ownership match required, same reasoning as accessForRemoteTeamProject
    // above: never rebind a row to make a reader look like this project's
    // creator just because B's generic canEdit happens to read true for them.
    // The same user has different member IDs across workspaces. Recognize the
    // active ID, the default-team ID, the Shared Space ID, and the legacy
    // deterministic workspace ID so a stale cloud owner cannot make the
    // reconciler erase a local row that this user owns.
    const selfMemberIds = workspaceProjectSelfMemberIds(ctx);
    const isOwner = selfMemberIds.has(remote.ownerMemberId);
    const persistedCreatorMemberId = reconcileCreatorForRemoteAccess({
      existingCreator: existing?.createdByWorkspaceMemberId,
      isOwner,
      ctx,
      selfMemberIds,
    });
    const canEdit = remote.access.canEdit && remote.access.canView && !remote.access.frozen && isOwner;
    const expectedResourceState = remote.access.frozen ? 'frozen' : 'active';
    const expectedSyncState = velaProjectSyncStateToProject(remote.syncState);
    if (canEdit) {
      const alreadyCorrect = existing
        && existing.workspaceId === ctx.workspaceId
        && existingVisibility === 'team'
        && existing.createdByWorkspaceMemberId === persistedCreatorMemberId
        && existing.resourceHubResourceId === remote.resourceId
        && existing.resourceState === expectedResourceState
        && existing.syncState === expectedSyncState;
      if (alreadyCorrect) return;
      rebindWorkspaceProject(db, remote.projectId, {
        workspaceId: ctx.workspaceId,
        visibility: 'team',
        resourceState: expectedResourceState,
        createdByWorkspaceMemberId: persistedCreatorMemberId,
        updatedByWorkspaceMemberId: ctx.workspaceMemberId,
        resourceHubResourceId: remote.resourceId,
        cloudTombstonedAt: null,
        syncState: expectedSyncState,
        // This runs INSIDE the list read, against B's catalog — nobody changed
        // the project, so it must not restamp `lastActivityAt` below (which is
        // `MAX(p.updated_at, wp.updated_at)`). See SYNC_KEEPS_UPDATED_AT.
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      });
      return;
    }
    // canEdit: false. An exact resource-id match is authoritative enough to
    // repair a materialized mirror whose placeholder binding has no creator:
    // it is the same hub share, not an unrelated local project with a colliding
    // project id. Otherwise only tighten a row that currently claims THIS
    // workspace + THIS member as a team-writable binding for THIS project.
    const exactRemoteBinding = existing
      && existing.workspaceId === ctx.workspaceId
      && existingVisibility === 'team'
      && existing.resourceHubResourceId === remote.resourceId;
    if (
      exactRemoteBinding
      && existing.createdByWorkspaceMemberId === persistedCreatorMemberId
      && existing.resourceState === expectedResourceState
      && existing.syncState === expectedSyncState
    ) {
      return;
    }
    const wronglyPermissive = existing
      && existing.workspaceId === ctx.workspaceId
      && existingVisibility === 'team'
      && selfMemberIds.has(existing.createdByWorkspaceMemberId);
    if (!exactRemoteBinding && !wronglyPermissive) return;
    rebindWorkspaceProject(db, remote.projectId, {
      workspaceId: ctx.workspaceId,
      visibility: 'team',
      resourceState: expectedResourceState,
      createdByWorkspaceMemberId: persistedCreatorMemberId,
      updatedByWorkspaceMemberId: ctx.workspaceMemberId,
      resourceHubResourceId: remote.resourceId,
      syncState: expectedSyncState,
      // Same reason as the canEdit branch above: reconciliation, not activity.
      updatedAt: SYNC_KEEPS_UPDATED_AT,
    });
  }

  type CatalogMoveBindingReconciliation =
    | 'unchanged'
    | 'reconciled'
    | 'reference-authorized'
    | 'denied'
    | 'unavailable';

  /**
   * Repair a stale local project home before a mutation from a team-catalog
   * card. Copy and delete must observe the same home as folder moves.
   *
   * A completed cross-workspace transfer can be visible in HDW before this
   * daemon's single `workspace_projects` row is rebound. The card therefore
   * appears under the destination team, while `/move` still searches that
   * team's local rows and returns PROJECT_NOT_FOUND. Trust the exact team +
   * project + creator catalog witness to repair the local home first. This is
   * deliberately creator-only: workspace owner/admin authority must not turn
   * a different member's stale binding into a cross-workspace move grant.
   */
  async function reconcileCatalogProjectBinding(
    projectId: string,
    ctx: WorkspaceProjectContext,
    operation: 'owner' | 'copy' | 'organize' | 'reference' = 'owner',
  ): Promise<CatalogMoveBindingReconciliation> {
    const existing = getWorkspaceProjectByProjectId(db, projectId);
    const existingVisibility = existing?.visibility ?? existing?.workspaceVisibility;
    if (
      !existing
      || (
        existing.workspaceId === ctx.workspaceId
        // A default-team catalog entry may be a recipient share of a Personal
        // project. Its read-only access must not replace the author's home.
        && (existingVisibility === 'team' || (existingVisibility === 'personal' && ctx.isDefaultTeam === true))
      )
    ) {
      return 'unchanged';
    }
    // A local unshare tombstone is newer local intent than a potentially stale
    // SWR catalog row. Never resurrect that row through the move endpoint.
    if (existing.cloudTombstonedAt != null) return 'denied';
    if (!teamProjectCatalog) return 'unchanged';

    let remote: VelaTeamProjectRecord | undefined;
    let catalogUnavailable = false;
    try {
      const remoteProjects = await teamProjectCatalog.list(workspaceProjectPrincipal(ctx));
      remote = remoteProjects.find(
        (item) =>
          item.workspaceId === ctx.workspaceId
          && item.projectId === projectId
          && item.access.canView,
      );
    } catch {
      catalogUnavailable = true;
    }
    // A development/runtime may explicitly select the Vela catalog while the
    // binary is temporarily unavailable. The HDW single-project endpoint is
    // the same authoritative catalog and is already authenticated by the SSO
    // session, so use it as a narrow fallback instead of turning a known team
    // project into a false 404/503. Do not fall back after an authoritative
    // successful list that simply does not contain this project.
    if (!remote && catalogUnavailable && hdwCloudClient?.getTeamProject) {
      try {
        const record = await hdwCloudClient.getTeamProject(ctx.workspaceId, projectId);
        if (record?.ownerMemberId) {
          const now = new Date().toISOString();
          const syncState = record.syncState === 'syncing'
            || record.syncState === 'failed'
            || record.syncState === 'pending_upload'
            || record.syncState === 'synced'
            ? record.syncState
            : 'synced';
          remote = {
            id: record.id ?? `catalog-${ctx.workspaceId}-${projectId}`,
            workspaceId: record.workspaceId ?? ctx.workspaceId,
            projectId: record.projectId ?? projectId,
            resourceId: record.resourceId
              ?? projectResourceIdFor(projectId, workspaceProjectPrincipal(ctx)),
            ownerMemberId: record.ownerMemberId,
            displayName: record.displayName ?? null,
            syncState,
            lastSyncedVersionId: record.lastSyncedVersionId ?? '',
            coverDigest: null,
            uedroReviewId:
              record.uedroReviewId ?? record.uedro_review_id ?? null,
            createdAt: record.createdAt ?? now,
            originProjectUpdatedAt: null,
            updatedAt: record.updatedAt ?? now,
            access: {
              canView: record.access?.canView ?? true,
              canComment: record.access?.canComment ?? true,
              canEdit: record.access?.canEdit ?? true,
              frozen: record.access?.frozen ?? false,
            },
          };
        }
      } catch {
        return 'unavailable';
      }
    }
    if (!remote && catalogUnavailable) return 'unavailable';
    if (!remote) return 'unchanged';

    const catalogCreator = workspaceProjectSelfMemberIds(ctx).has(remote.ownerMemberId)
      ? ctx.workspaceMemberId : remote.ownerMemberId;
    if (operation === 'organize' || operation === 'copy' || operation === 'reference') {
      // Catalog read authority permits copying; team managers may organize
      // another creator's project while preserving its source ownership.
      // A reference needs only its verified creator's read authority.
      const managesTeam = !isPersonalProjectWorkspace(ctx) && (ctx.role === 'owner' || ctx.role === 'admin');
      const canCopyTeam = operation === 'copy' && !isPersonalProjectWorkspace(ctx);
      if (!(catalogCreator === ctx.workspaceMemberId || (operation === 'organize' && managesTeam) || canCopyTeam)
        || remote.access.frozen || isWorkspaceLocked(ctx)
        || ctx.role === 'guest' || ctx.memberStatus !== 'active') return 'denied';
      // A reference must not transfer the local task's home or grant writes.
      if (operation === 'reference') return 'reference-authorized';
      rebindWorkspaceProject(db, projectId, {
        workspaceId: ctx.workspaceId,
        visibility: 'team',
        resourceState: 'active',
        createdByWorkspaceMemberId: catalogCreator,
        updatedByWorkspaceMemberId: ctx.workspaceMemberId,
        resourceHubResourceId: remote.resourceId,
        syncState: velaProjectSyncStateToProject(remote.syncState),
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      });
    } else {
      reconcileLocalRowWithRemoteTeamAccess(remote, ctx);
    }
    const reconciled = getWorkspaceProjectByProjectId(db, projectId);
    const reconciledVisibility = reconciled?.visibility ?? reconciled?.workspaceVisibility;
    if (
      reconciled?.workspaceId === ctx.workspaceId
      && reconciledVisibility === 'team'
      && reconciled.createdByWorkspaceMemberId === catalogCreator
      && reconciled.resourceHubResourceId === remote.resourceId
    ) {
      return 'reconciled';
    }
    return 'denied';
  }

  /**
   * Give a project with NO local `workspace_projects` row a chance to learn it
   * is actually a team resource before `/move` defaults it to personal.
   *
   * `ensureWorkspaceProjection(project, ctx, 'personal')` (below, in the move
   * route) unconditionally binds a brand-new row as `visibility: 'personal'`.
   * That default is harmless for a "move to team" request — canMoveToTeam
   * requires exactly that starting visibility — but it is fatal for a "move to
   * personal" request: the code has just invented the very state
   * (`visibility: 'personal'`) that makes canMoveToPersonal impossible, then
   * rejects the request for contradicting the state it invented one line
   * earlier (PROJECT_DELETE_FORBIDDEN, recvqfNnRETNtM / recvqgejeqK2OJ).
   *
   * A project reaches `/move` with no local row for reasons that have nothing
   * to do with whether it is genuinely a team resource: the brand/design-system
   * extraction pipeline (`brands/index.ts`) inserts its backing project without
   * ever calling `ensureWorkspaceProject` or registering it with the hub's own
   * team-project catalog, and a project shared to this team from a different
   * device/session never gets a row written into THIS daemon's own sqlite
   * until something reconciles it. The web client's own "shared" badge and its
   * "move out of team" affordance (`createSharedProjectPredicate`,
   * `RecentProjectsStrip.tsx`) already read this exact catalog
   * (`GET /api/workspace/projects/team` → `createTeamProjectsLister` →
   * `velaCliTeamProjectCatalog`, the same instance threaded into this route as
   * `teamProjectCatalog`) — so whenever that affordance is visible at all, the
   * hub already knows this project is team-visible, whether or not this
   * exact daemon's local sqlite has caught up.
   *
   * Reconciliation is itself authority-sensitive. Only the member recorded
   * as the remote project's creator may bind and unshare it. Workspace
   * owner/admin governance never substitutes for project ownership, even for
   * a historical row that this daemon has not seen before.
   *
   * A catalog outage is distinct from an authoritative "not shared" answer:
   * callers receive a retryable 503 instead of guessing Personal and losing
   * the only evidence that authorizes a later unshare.
   */
  type UnboundProjectMoveReconciliation =
    | 'none'
    | 'creator'
    | 'denied'
    | 'unavailable';

  async function reconcileUnboundProjectBeforeMove(
    projectId: string,
    ctx: WorkspaceProjectContext,
  ): Promise<UnboundProjectMoveReconciliation> {
    if (!teamProjectCatalog) return 'none';
    let remoteProjects: VelaTeamProjectRecord[];
    try {
      remoteProjects = await teamProjectCatalog.list(workspaceProjectPrincipal(ctx));
    } catch {
      return 'unavailable';
    }
    const remote = remoteProjects.find(
      (item) =>
        item.workspaceId === ctx.workspaceId
        && item.projectId === projectId
        && item.access.canView,
    );
   if (!remote) return 'none';
    // Same cross-workspace override: the remote ownerMemberId can still
    // carry the personal-space member ID after a transfer.
    const defaultMemberId = getTeamMemberId(getDefaultTeamId());
    const effectiveOwnerId =
      defaultMemberId && remote.ownerMemberId === defaultMemberId
        ? ctx.workspaceMemberId
        : remote.ownerMemberId;
    const creator = effectiveOwnerId === ctx.workspaceMemberId;
    // remote.access.canEdit is still required for everyone except the
    // project's own owner: the HDW catalog reports canEdit: false on every
    // record it returns, so requiring it from the creator would block them
    // from recovering their own unbound project.
    if (!creator || remote.access.frozen || (!creator && !remote.access.canEdit)) return 'denied';
   ensureWorkspaceProject(db, {
     projectId,
     workspaceId: ctx.workspaceId,
     visibility: 'team',
     resourceState: remote.access.frozen ? 'frozen' : 'active',
      createdByWorkspaceMemberId: effectiveOwnerId ?? null,
      updatedByWorkspaceMemberId: effectiveOwnerId,
     resourceHubResourceId: remote.resourceId,
     cloudTombstonedAt: null,
      syncState: 'synced',
    });
    return 'creator';
  }

  type CatalogOnlyOwnerMaterialization =
    | 'missing'
    | 'denied'
    | 'materialized'
    | 'unavailable';

  /**
   * A catalog entry may be visible before this daemon has either the project
   * row or its files. Exact-owner mutations that require local state first
   * pull that content: unshare must preserve a Personal copy, while rename
   * must update the real project row before refreshing Vela metadata. The pull
   * path performs its own fresh exact-scope authority/catalog checks and
   * commits content + rows atomically.
   */
  async function materializeCatalogOnlyOwnerProject(
    projectId: string,
    ctx: WorkspaceProjectContext,
    operation: 'owner' | 'organize' = 'owner',
  ): Promise<CatalogOnlyOwnerMaterialization> {
    if (!teamProjectCatalog) return 'missing';
    let remoteProjects: VelaTeamProjectRecord[];
    try {
      remoteProjects = await teamProjectCatalog.list(workspaceProjectPrincipal(ctx));
    } catch {
      return 'unavailable';
    }
    const remote = remoteProjects.find(
      (item) =>
        item.workspaceId === ctx.workspaceId
        && item.projectId === projectId
        && item.access.canView,
    );
    if (!remote) return 'missing';
    const defaultMemberId = getTeamMemberId(getDefaultTeamId());
    const effectiveRemoteOwnerId =
      defaultMemberId && remote.ownerMemberId === defaultMemberId
        ? ctx.workspaceMemberId
        : remote.ownerMemberId;
    const managesTeamFolders = operation === 'organize' && !isPersonalProjectWorkspace(ctx)
      && (ctx.role === 'owner' || ctx.role === 'admin');
    const isRemoteOwner = effectiveRemoteOwnerId === ctx.workspaceMemberId;
    // remote.access.canEdit is still required for everyone except the
    // project's own owner: the HDW catalog reports canEdit: false on every
    // record it returns, including the caller's own projects, so requiring it
    // from the owner would deny the exact person
    // accessForRemoteTeamProjectWithOwner already grants rename/delete.
    if (
      !effectiveRemoteOwnerId
      || (effectiveRemoteOwnerId !== ctx.workspaceMemberId && !managesTeamFolders)
      || remote.access.frozen
      || (operation !== 'organize' && !remote.access.canEdit && !isRemoteOwner)
      || (operation === 'organize' && (ctx.role === 'guest' || ctx.memberStatus !== 'active' || isWorkspaceLocked(ctx)))
    ) {
      return 'denied';
    }
    if (!collabSync.materializeTeamProject) return 'unavailable';
    try {
      await collabSync.materializeTeamProject(
        projectId,
        workspaceProjectPrincipal(ctx),
        effectiveRemoteOwnerId,
      );
    } catch {
      return 'unavailable';
    }
    const project = getProject(db, projectId);
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    if (
      !project
      || isUnmaterializedSharedPlaceholder(project)
      || !binding
      || binding.workspaceId !== ctx.workspaceId
      || binding.visibility !== 'team'
      || (binding.createdByWorkspaceMemberId !== effectiveRemoteOwnerId
        && !(managesTeamFolders && binding.createdByWorkspaceMemberId === null))
      || binding.resourceHubResourceId !== remote.resourceId
    ) {
      return 'unavailable';
    }
    return 'materialized';
  }

  /**
   * Materialize a team-shared project for any active team member before a
   * copy-to-personal operation. Unlike materializeCatalogOnlyOwnerProject,
   * this does NOT gate on ownership -- any active team member may copy a
   * team project to their personal space. The pull resolves the owner from
   * the hub catalog and uses the owners member ID as the scope key so the
   * materialized version is consistent with the status route's read path.
   */
  async function materializeTeamProjectForCopy(
    projectId: string,
    ctx: WorkspaceProjectContext,
  ): Promise<CatalogOnlyOwnerMaterialization> {
    const existing = getProject(db, projectId);
    if (existing && !isUnmaterializedSharedPlaceholder(existing)) {
      return 'materialized';
    }
    if (!teamProjectCatalog) return 'missing';
    let remoteProjects: VelaTeamProjectRecord[];
    try {
      remoteProjects = await teamProjectCatalog.list(workspaceProjectPrincipal(ctx));
    } catch {
      return 'unavailable';
    }
    const remote = remoteProjects.find(
      (item) =>
        item.workspaceId === ctx.workspaceId
        && item.projectId === projectId
        && item.access.canView,
    );
    if (!remote) return 'missing';
    if (remote.access.frozen || ctx.memberStatus !== 'active' || ctx.role === 'guest' || isWorkspaceLocked(ctx)) {
      return 'denied';
    }
    if (!collabSync.materializeTeamProject) return 'unavailable';
    const defaultMemberId = getTeamMemberId(getDefaultTeamId());
    const effectiveRemoteOwnerId =
      defaultMemberId && remote.ownerMemberId === defaultMemberId
        ? ctx.workspaceMemberId
        : remote.ownerMemberId;
    try {
      await collabSync.materializeTeamProject(
        projectId,
        workspaceProjectPrincipal(ctx),
        effectiveRemoteOwnerId,
      );
    } catch {
      return 'unavailable';
    }
    const materialized = getProject(db, projectId);
    if (!materialized || isUnmaterializedSharedPlaceholder(materialized)) {
      return 'unavailable';
    }
    return 'materialized';
  }

  /** Catalog cards may precede local content or an externally transferred home.
   * Reuse the verified catalog/pull path before evaluating local mutations. */
  async function prepareTeamCatalogProject(
    projectId: string,
    context: WorkspaceProjectContext,
    operation: 'owner' | 'copy' | 'organize' = 'owner',
  ): Promise<CatalogOnlyOwnerMaterialization> {
    const project = getProject(db, projectId);
    if (!project || isUnmaterializedSharedPlaceholder(project)) {
      return operation === 'copy'
        ? materializeTeamProjectForCopy(projectId, context)
        : materializeCatalogOnlyOwnerProject(projectId, context, operation);
    }
    const reconciliation = await reconcileCatalogProjectBinding(projectId, context, operation);
    return reconciliation === 'denied' || reconciliation === 'unavailable'
      ? reconciliation : 'materialized';
  }

 function catalogEnrichedLocalTeamProjectSummary(
   summary: any,
   remote: VelaTeamProjectRecord,
   ctx: WorkspaceProjectContext,
 ) {
  const localProjectName = summary?.project?.name;
  // The HDW cloud catalog's ownerMemberId is the authoritative owner
  // identity. After a cross-workspace transfer it can still carry the
  // personal-space (default team) member ID. The same user has different
  // member IDs across workspaces, so if the remote ownerMemberId matches
  // the default-team member ID, substitute the current workspace's member
  // ID. This is the value the frontend compares against selfMemberId to
  // determine ownedBySelf / canMutate — a stale local DB value must not
  // shadow the corrected remote identity.
  const defaultMemberId = getTeamMemberId(getDefaultTeamId());
  const effectiveRemoteOwnerId =
    defaultMemberId && remote.ownerMemberId === defaultMemberId
      ? ctx.workspaceMemberId
      : remote.ownerMemberId;
  // Prefer the corrected remote owner ID; fall back to the local DB only
  // when the remote catalog has no owner at all.
  const localOwnerMemberId =
    effectiveRemoteOwnerId
    ?? summary?.createdByWorkspaceMemberId
    ?? summary?.updatedByWorkspaceMemberId
    ?? remote.ownerMemberId;
  const localOwnerName =
    (localOwnerMemberId === ctx.workspaceMemberId
      || localOwnerMemberId === getTeamMemberId(getDefaultTeamId()))
    && typeof localProjectName === 'string'
      ? localProjectName.trim()
      : '';
  const name = localOwnerName || remote.displayName?.trim();
  const frozen = remote.access.frozen || isWorkspaceLocked(ctx);
  // Compute remote access using the REMOTE catalog's ownerMemberId. The
  // access function checks if this matches the current workspace member ID
  // OR the default-team (personal space) member ID, so a stale remote value
  // after a cross-workspace transfer still resolves correctly.
  const remoteAccess = accessForRemoteTeamProjectWithOwner(remote, ctx, remote.ownerMemberId);
  const localAccess = summary?.currentUserAccess ?? {};
  return {
    ...summary,
    ...(name ? { name } : {}),
    createdByWorkspaceMemberId: localOwnerMemberId,
    updatedByWorkspaceMemberId: localOwnerMemberId,
    resourceState: frozen ? 'frozen' : 'active',
    // The HDW catalog's coverDigest is authoritative for team projects —
    // it reflects the shared cover captured on the hub. Prefer it over
    // any stale local SQLite value so the frontend renders the HDW cover
    // URL directly without needing a separate cover-digests lookup.
    ...(remote.coverDigest ? { coverDigest: remote.coverDigest } : {}),
    currentUserAccess: {
      ...localAccess,
      ...remoteAccess,
      // The remote catalog canEdit can be stale after a cross-workspace
      // transfer, so do NOT let remoteAccess override localAccess for
      // mutation flags. Take the union: if the local DB says the current
      // member is the owner (canRename: true), that stands even if the
      // remote catalog has not caught up (canEdit: false).
      canRename: localAccess.canRename || remoteAccess.canRename,
      canDelete: localAccess.canDelete || remoteAccess.canDelete,
      canDuplicate: localAccess.canDuplicate || remoteAccess.canDuplicate,
      canRestoreVersion: localAccess.canRestoreVersion || remoteAccess.canRestoreVersion,
      // Preserve local move affordances that depend on the local row's
      // visibility, which the remote record does not carry.
      canMoveToTeam: localAccess.canMoveToTeam ?? remoteAccess.canMoveToTeam ?? false,
      canMoveToPersonal: localAccess.canMoveToPersonal ?? remoteAccess.canMoveToPersonal ?? false,
    },
    syncState: velaProjectSyncStateToProject(remote.syncState),
    ...(remote.uedroReviewId ? { uedroReviewId: remote.uedroReviewId } : {}),
    project: {
      ...summary.project,
      ...(name ? { name } : {}),
    },
  };
}
  async function listRemoteTeamProjectSummaries(localRows: any[], ctx: WorkspaceProjectContext) {
    if (!teamProjectCatalog) {
      return {
        matchedByResourceId: new Map<string, VelaTeamProjectRecord>(),
        remoteSummaries: [],
      };
    }
    const localResourceIds = new Set(localRows.map((row) => row.resourceHubResourceId).filter(Boolean));
    const localRowByExactRemoteIdentity = new Map(
      localRows
        .filter((row) => row.resourceHubResourceId)
        .map((row) => [`${row.resourceHubResourceId}\0${row.id}`, row] as const),
    );
    const tombstoned = locallyTombstonedTeamProjects(localRows, ctx);
    let remoteProjects: VelaTeamProjectRecord[];
    try {
      remoteProjects = await teamProjectCatalog.list(workspaceProjectPrincipal(ctx));
    } catch (error) {
      throw new TeamProjectCatalogListError(error);
    }
    const seenResourceIds = new Set<string>();
   const visibleProjects = remoteProjects
     .filter((project) => project.workspaceId === ctx.workspaceId)
     .filter((project) => project.access.canView)
     .filter((project) => !remoteTeamProjectWasUnsharedLocally(project, tombstoned, ctx));
  for (const project of visibleProjects) {
      try {
        const exactRow = localRowByExactRemoteIdentity.get(`${project.resourceId}\0${project.projectId}`);
        reconcileLocalRowWithRemoteTeamAccess(project, ctx, exactRow);
      } catch (error) {
        // Best-effort: a reconciliation failure must not break the list itself
        // (the client still gets a correct-enough READ from accessForRemoteTeamProject
        // below; only the next SAVE would still need a retry).
        console.error('[team-projects] failed to reconcile local row with remote access', error);
      }
    }
    const matchedByResourceId = new Map(
      visibleProjects
        .filter((project) => localRowByExactRemoteIdentity.has(`${project.resourceId}\0${project.projectId}`))
        .map((project) => [project.resourceId, project] as const),
    );
    const remoteSummaries = visibleProjects
      .filter((project) => !localResourceIds.has(project.resourceId))
      .filter((project) => {
        if (seenResourceIds.has(project.resourceId)) return false;
        seenResourceIds.add(project.resourceId);
        return true;
      })
      .map((project) => remoteTeamProjectSummary(project, ctx));
    return { matchedByResourceId, remoteSummaries };
  }
  /**
   * Bind a project to this workspace, or hand back the binding it already has.
   *
   * The lookup is by PROJECT, not by `(workspace, project)`. A project belongs
   * to exactly one workspace (collab/workspace-project-home.ts), so "no row in
   * the workspace I am currently looking at" does not mean "unbound" — reading
   * it that way is what made an older build write one ownerless row per
   * workspace visited and put the same 草稿 list in front of every workspace.
   */
 function ensureWorkspaceProjection(project: any, ctx: WorkspaceProjectContext, visibility = 'personal') {
   const existing = getWorkspaceProjectByProjectId(db, project.id);
   return existing ?? ensureWorkspaceProject(db, {
     projectId: project.id,
     workspaceId: ctx.workspaceId,
     visibility,
     resourceState: 'active',
     createdByWorkspaceMemberId: null,
     updatedByWorkspaceMemberId: null,
     syncState: 'local_only',
     resourceHubResourceId: null,
     cloudTombstonedAt: null,
     createdAt: project.createdAt,
     updatedAt: project.updatedAt,
   });
 }

  /**
   * Bind a freshly duplicated / design-system-copied project into the SAME
   * workspace the request that made it is acting in.
   *
   * `POST /api/projects` binds the project it creates immediately (see
   * `workspaceIdForCreate` below), but duplicate and design-system-copy used
   * to skip that step entirely — the new project row landed with NO
   * `workspace_projects` row at all. It stayed an unbound orphan until
   * whichever workspace's project list happened to be read next, and only a
   * PERSONAL workspace read ever adopts an orphan
   * (`bindUnboundProjectsToPersonalWorkspace` only runs for
   * `ctx.workspaceType === 'personal'`). So a duplicate made from inside a
   * team workspace silently re-homed into the caller's personal workspace
   * the next time it was read, instead of staying in the team it was
   * actually duplicated from (recvqbjbudBS9r).
   *
   * Called only after `enforceWorkspaceProjectMutation` already allowed the
   * duplicate/copy, which is proof `ctx` names an active, write-capable
   * member of the workspace that owns the SOURCE project — exactly the right
   * home for the copy too.
   *
   * A request with no identity remains a true legacy/unbound copy. Modern web
   * callers lock and send the source project's persisted exact scope.
   */
  function bindDuplicateIntoRequestWorkspace(
    ctx: WorkspaceResourceContext | null,
    targetProjectId: string,
    now: number,
    options: {
      visibility?: 'personal' | 'team';
      syncState?: 'local_only' | 'pending_upload' | 'synced' | 'sync_failed';
      folderId?: string | null;
    } = {},
  ) {
    if (ctx === null) return;
    learnAssertedWorkspaceType(ctx);
    ensureWorkspaceProject(db, {
      projectId: targetProjectId,
      workspaceId: ctx.workspaceId,
      visibility: options.visibility ?? 'personal',
      resourceState: 'active',
      createdByWorkspaceMemberId: ctx.workspaceMemberId,
      updatedByWorkspaceMemberId: ctx.workspaceMemberId,
      syncState: options.syncState ?? 'local_only',
      resourceHubResourceId: null,
      cloudTombstonedAt: null,
      createdAt: now,
      updatedAt: now,
      ...(options.folderId !== undefined ? { folderId: options.folderId } : {}),
    });
  }
  /**
   * Claim a project this daemon has never bound to ANY workspace into the
   * CURRENT mutating request's workspace, right before
   * `enforceWorkspaceProjectMutation` evaluates it.
   *
   * The Workspace mutation gate denies any
   * mutation the moment the two-key lookup comes back empty
   * (`workspaceResourceMutationAllowed`'s `if (!row) return false;`) — right
   * for a project genuinely bound to a DIFFERENT workspace than the one the
   * caller claims, but wrong for a project this daemon has never bound
   * anywhere at all. That exact state is reachable one call up this same
   * route: `bindDuplicateIntoRequestWorkspace` above skips binding the COPY
   * whenever the duplicating request carried no workspace headers
   * (`ctx === null` — a legitimate legacy/pre-context caller, per its own doc
   * comment), leaving the copy permanently unbound. The FIRST later mutation
   * that DOES carry real headers — e.g. duplicating that same copy again once
   * the client's `workspaceContext` has resolved — then 403s as "workspace
   * project mutation is not allowed" even though nothing has ever claimed the
   * project (recvqbhor3pai2, "复制的项目再次复制").
   *
   * Keyed on "does ANY `workspace_projects` row exist for this project id at
   * all" (`getWorkspaceProjectByProjectId`), not on the current
   * `ctx.workspaceId` — a project already bound elsewhere (including a
   * remote team project a prior list read already reconciled, which always
   * attributes the REAL hub owner, never the reader) is left exactly where it
   * is; this only ever claims a true orphan, matching `ensureWorkspaceProject`'s
   * own idempotency contract.
   *
   * Attributes an owner, deliberately NOT the `null` an ordinary lazy-read
   * projection uses (`ensureWorkspaceProjection`). A passive list read must not
   * silently hand out ownership just because it happened to run first; an
   * explicit mutation request naming this exact project is the "yes, this is
   * mine" signal a read never had.
   *
   * A complete explicit pair may claim a true local orphan. Partial/headerless
   * requests write nothing, and a project already bound anywhere is never
   * re-homed. The daemon's loopback request boundary protects this local
   * attribution; remote membership is enforced only at share/sync/publish.
   */
  function reconcileUnboundProjectBeforeMutation(
    req: any,
    projectId: string,
    home: WorkspaceResourceContext | null,
  ) {
    const asserted = workspaceProjectContextFromRequest(req);
    if (asserted === null || asserted === 'missing') return;
    if (getWorkspaceProjectByProjectId(db, projectId)) return;
    if (!home) return;
    // The resolver and parser must agree on the exact local attribution pair.
    if (
      home.workspaceId !== asserted.workspaceId
      || home.workspaceMemberId !== asserted.workspaceMemberId
    ) {
      return;
    }
    const now = Date.now();
    ensureWorkspaceProject(db, {
      projectId,
      workspaceId: home.workspaceId,
      visibility: 'personal',
      resourceState: 'active',
      createdByWorkspaceMemberId: home.workspaceMemberId,
      updatedByWorkspaceMemberId: home.workspaceMemberId,
      syncState: 'local_only',
      resourceHubResourceId: null,
      cloudTombstonedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  function workspaceProjectRowVisibleForLocations(
    row: any,
    locations: Array<{ id: string; path: string; builtIn?: boolean }>,
  ): boolean {
    let metadata: unknown;
    try {
      metadata = row.metadataJson ? JSON.parse(row.metadataJson) : undefined;
    } catch {
      metadata = undefined;
    }
    return projectVisibleForLocations({ metadata }, locations);
  }

  function workspaceProjectRowBelongsToCurrentWorkspace(row: any, ctx: WorkspaceProjectContext): boolean {
    // A revoked pulled mirror stays bound to its exact Team identity as a
    // non-destructive tombstone. It must not appear in any project list while
    // its stale local bytes are quarantined.
    if (row.resourceState === 'deleted') return false;
    if (ctx.workspaceType !== 'team') return true;
    // Legacy rows created before workspace isolation may have been projected into
    // a team workspace as personal projects with no owner. They actually belong
    // to the user's personal workspace, so suppress them in team views without
    // deleting any local data. Real team-workspace drafts carry an owner member.
    return !(row.workspaceVisibility === 'personal' && row.createdByWorkspaceMemberId == null);
  }

  function workspaceProjectRowsForIds(
    projectIds: string[],
    ctx: WorkspaceProjectContext,
    locations: Array<{ id: string; path: string; builtIn?: boolean }>,
  ) {
    for (const id of projectIds) {
      const project = getProject(db, id);
      if (ctx.workspaceType === 'personal' && project && projectVisibleForLocations(project, locations)) {
        ensureWorkspaceProjection(project, ctx, 'personal');
      }
    }
    return listWorkspaceProjects(db, ctx.workspaceId)
              .filter((row: any) => workspaceProjectRowBelongsToCurrentWorkspace(row, ctx))
              .filter((row: any) => workspaceProjectRowVisibleForLocations(row, locations));
  }

 function workspaceProjectCreatedByCurrentMember(project: any, ctx: WorkspaceProjectContext): boolean {
   if (project.createdByWorkspaceMemberId === ctx.workspaceMemberId) return true;
   return (
     (ctx.workspaceType === 'personal' || ctx.isDefaultTeam === true) &&
     project.visibility === 'personal' &&
     project.createdByWorkspaceMemberId == null
   );
 }

  /**
   * Bind projects that belong to NO workspace to this personal workspace.
   *
   * The rule is adoption of orphans, not a back-fill of everything. A project
   * that already has a binding is left exactly where it is; only a project with
   * no row anywhere is claimed. Those are the pre-workspace ("legacy") projects
   * — created before workspaces existed, or left unbound by the repair in
   * collab/workspace-project-home.ts — and losing them across the upgrade would
   * be data loss, which the red-line test in tests/routes/workspace-projects.ts
   * guards.
   *
   * The target is the user's PERSONAL workspace, per product: it always exists,
   * so there is always somewhere to put an orphan, and it is the honest home for
   * a project that predates any team. Team workspaces are excluded on purpose —
   * adopting a user's private pre-workspace drafts into a team would expose them
   * to people who never had them.
   *
   * Which personal workspace, when the user has several? The one they opened
   * first after upgrading. There is no better evidence available: the projects
   * carry no workspace of their own, and a workspace is only knowable as
   * personal from the request that names it. Doing this on a read rather than in
   * the migration is what buys that knowledge.
   */
  function bindUnboundProjectsToPersonalWorkspace(
    ctx: WorkspaceProjectContext,
    locations: Array<{ id: string; path: string; builtIn?: boolean }>,
  ) {
    if (ctx.workspaceType !== 'personal') return;
    for (const project of listProjects(db).filter((item: any) => projectVisibleForLocations(item, locations))) {
      if (getWorkspaceProjectByProjectId(db, project.id)) continue;
      ensureWorkspaceProjection(project, ctx, 'personal');
    }
  }
  async function loadPluginRegistryView(options: {
    workspaceId?: string | null;
    workspaceMemberId?: string | null;
  } = {}) {
    if (ctx.pluginScope) return ctx.pluginScope.loadRegistry(options);
    const [skills, designSystems] = await Promise.all([
      listSkills(
        SKILLS_DIR,
        options.workspaceId !== undefined
          ? {
              db,
              workspaceId: options.workspaceId,
              workspaceMemberId: options.workspaceMemberId ?? null,
            }
          : undefined,
      ),
      Promise.resolve([]),
    ]);
    return {
      skills: skills.map((s) => ({ id: s.id, title: s.name, description: s.description })),
      designSystems: [],
      craft: [],
      atoms: FIRST_PARTY_ATOMS.map((a) => ({ id: a.id, label: a.label })),
      scenarios: collectBundledScenarios(),
    };
  }

  function collectBundledScenarios() {
    type ScenarioEntry = {
      id: string;
      taskKind: 'new-generation' | 'figma-migration' | 'code-migration' | 'tune-collab';
      pipeline: NonNullable<NonNullable<PluginManifest['od']>['pipeline']>;
    };
    const byTaskKind = new Map<ScenarioEntry['taskKind'], ScenarioEntry>();
    try {
      const all = listInstalledPlugins(db);
      for (const row of all) {
        if (row.sourceKind !== 'bundled') continue;
        const od = row.manifest.od;
        if (!od || od.kind !== 'scenario') continue;
        if (!od.pipeline || !Array.isArray(od.pipeline.stages) || od.pipeline.stages.length === 0) continue;
        const taskKind = (od.taskKind ?? 'new-generation') as ScenarioEntry['taskKind'];
        if (
          taskKind !== 'new-generation' &&
          taskKind !== 'figma-migration' &&
          taskKind !== 'code-migration' &&
          taskKind !== 'tune-collab'
        ) {
          continue;
        }
        const entry: ScenarioEntry = { id: row.id, taskKind, pipeline: od.pipeline };
        const existing = byTaskKind.get(taskKind);
        if (!existing || entry.id === `od-${taskKind}`) {
          byTaskKind.set(taskKind, entry);
        }
      }
    } catch {
      return [];
    }
    return Array.from(byTaskKind.values());
  }

  async function configuredProjectLocations() {
    const config = await readAppConfig(ctx.paths.RUNTIME_DATA_DIR);
    const all = allProjectLocations(PROJECTS_DIR, config.projectLocations);
    const valid = all[0] ? [all[0]] : [];
    for (const location of all.slice(1)) {
      const validated = validateLinkedDirs([location.path]);
      if (validated.error) continue;
      const canonical = validated.dirs[0];
      if (!canonical) continue;
      if (locationOverlapsDaemonData(canonical)) continue;
      valid.push({ ...location, path: canonical });
    }
    return valid;
  }

  function locationOverlapsDaemonData(locationPath: string): boolean {
    const runtimeDir = ctx.paths.RUNTIME_DATA_DIR_CANONICAL || ctx.paths.RUNTIME_DATA_DIR;
    const projectsDir = path.join(runtimeDir, 'projects');
    const relativeToRuntime = pathRelative(runtimeDir, locationPath);
    const runtimeInsideLocation = pathRelative(locationPath, runtimeDir);
    const relativeToProjects = pathRelative(projectsDir, locationPath);
    const projectsInsideLocation = pathRelative(locationPath, projectsDir);
    return isInsideOrSame(relativeToRuntime) || isInsideOrSame(runtimeInsideLocation)
      || isInsideOrSame(relativeToProjects) || isInsideOrSame(projectsInsideLocation);
  }

  function pathRelative(from: string, to: string): string {
    return path.relative(from, to);
  }

  function isInsideOrSame(relative: string): boolean {
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  }

  function projectBelongsToLocation(project: any, location: { id: string; path: string }): boolean {
    const metadata = project?.metadata;
    if (typeof metadata?.baseDir !== 'string') return metadata?.projectLocationId === location.id;
    const relative = path.relative(location.path, metadata.baseDir);
    return isInsideOrSame(relative) && relative !== '';
  }

  function isProjectLocationProject(project: any): boolean {
    const metadata = project?.metadata;
    return metadata?.importedFrom === 'project-location'
      || typeof metadata?.projectLocationId === 'string';
  }

  function projectVisibleForLocations(
    project: any,
    locations: Array<{ id: string; path: string; builtIn?: boolean }>,
  ): boolean {
    if (!isProjectLocationProject(project)) return true;
    return locations.some((location) => !location.builtIn && projectBelongsToLocation(project, location));
  }

  async function resolveCreateProjectLocationId(explicitProjectLocationId: unknown): Promise<string> {
    if (typeof explicitProjectLocationId === 'string' && explicitProjectLocationId.trim()) {
      return explicitProjectLocationId.trim();
    }
    const config = await readAppConfig(ctx.paths.RUNTIME_DATA_DIR);
    const configuredDefault = typeof config.defaultProjectLocationId === 'string'
      ? config.defaultProjectLocationId.trim()
      : '';
    if (!configuredDefault || configuredDefault === BUILT_IN_PROJECT_LOCATION_ID) {
      return BUILT_IN_PROJECT_LOCATION_ID;
    }
    const locations = await configuredProjectLocations();
    return locations.some((location) => !location.builtIn && location.id === configuredDefault)
      ? configuredDefault
      : BUILT_IN_PROJECT_LOCATION_ID;
  }

  function unregisterProjectsForRemovedLocations(
    previousLocations: Array<{ id: string; path: string; builtIn?: boolean }>,
    nextLocations: Array<{ id?: string; path: string }>,
  ): string[] {
    const nextIds = new Set(nextLocations.map((location) => location.id).filter(Boolean));
    const nextPaths = new Set(nextLocations.map((location) => location.path));
    const removed = previousLocations.filter(
      (location) => !location.builtIn && !nextIds.has(location.id) && !nextPaths.has(location.path),
    );
    if (removed.length === 0) return [];
    return listProjects(db)
      .filter((project: any) => removed.some((location) => projectBelongsToLocation(project, location)))
      .map((project: any) => project.id);
  }

  app.get('/api/project-locations', async (_req, res) => {
    try {
      const locations = await configuredProjectLocations();
      /** @type {import('@open-design/contracts').ProjectLocationsResponse} */
      const body = { locations };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', String(err));
    }
  });

  app.put('/api/project-locations', async (req, res) => {
    try {
      const requested = Array.isArray(req.body?.locations) ? req.body.locations : null;
      if (!requested) return sendApiError(res, 400, 'BAD_REQUEST', 'locations must be an array');
      const previousLocations = await configuredProjectLocations();
      const prepared = [];
      for (const loc of requested) {
        if (!loc || typeof loc !== 'object' || typeof loc.path !== 'string') continue;
        const canonicalPath = await ensureProjectLocation(loc.path);
        const validated = validateLinkedDirs([canonicalPath]);
        if (validated.error) return sendApiError(res, 400, 'BAD_REQUEST', validated.error);
        if (locationOverlapsDaemonData(canonicalPath)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'project location cannot overlap daemon data');
        }
        prepared.push({
          id: typeof loc.id === 'string' ? loc.id : undefined,
          name: typeof loc.name === 'string' ? loc.name : undefined,
          path: canonicalPath,
        });
      }
      const config = await writeAppConfig(ctx.paths.RUNTIME_DATA_DIR, { projectLocations: prepared });
      const locations = allProjectLocations(PROJECTS_DIR, config.projectLocations);
      const removedProjectIds = unregisterProjectsForRemovedLocations(previousLocations, config.projectLocations ?? []);
      /** @type {import('@open-design/contracts').ProjectLocationsResponse} */
      const body = { locations, removedProjectIds };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.post('/api/project-locations/scan', async (req, res) => {
    try {
      // Resolve once before scanning or inserting anything. An explicitly
      // scoped request whose membership is removed/unavailable must not leave
      // partially imported unbound projects behind.
      const createHome = await resolveCreatedProjectHome(req);
      const locations = (await configuredProjectLocations()).filter((loc: any) => !loc.builtIn);
      const imported = [];
      const existing: string[] = [];
      const skipped: Array<{ path: string; reason: string }> = [];
      let scanned = 0;
      const now = Date.now();
      for (const location of locations) {
        let found;
        try {
          found = await scanProjectLocation(location);
        } catch (err: any) {
          skipped.push({ path: location.path, reason: String(err?.message ?? err) });
          continue;
        }
        scanned += found.length;
        for (const entry of found) {
          const { manifest } = entry;
          if (getProject(db, manifest.id)) {
            existing.push(manifest.id);
            continue;
          }
          try {
            const project = insertProject(db, {
              id: manifest.id,
              name: manifest.name,
              skillId: manifest.skillId ?? null,
              designSystemId: null,
              pendingPrompt: null,
              metadata: {
                kind: 'prototype',
                baseDir: entry.dir,
                importedFrom: 'project-location',
                projectLocationId: location.id,
              },
              customInstructions: null,
              createdAt: manifest.createdAt,
              updatedAt: manifest.updatedAt,
            });
            insertConversation(db, {
              id: randomId(),
              projectId: manifest.id,
              title: null,
              createdAt: now,
              updatedAt: now,
            });
            // A project this scan adopts off disk is as much a created project
            // as one typed into the composer, and needs the same home
            // workspace. Without this the imported project is an orphan the
            // moment it appears: account-scoped local runs remain possible,
            // but Workspace mutations and Workspace-pinned billing would have
            // no durable home.
            bindCreatedProjectToWorkspace(
              (input) => ensureWorkspaceProject(db, input),
              createHome,
              manifest.id,
              now,
            );
            if (project) imported.push(project);
          } catch (err: any) {
            skipped.push({ path: entry.dir, reason: String(err?.message ?? err) });
          }
        }
      }
      /** @type {import('@open-design/contracts').ScanProjectLocationsResponse} */
      const body = { scanned, imported, existing, skipped };
      res.json(body);
    } catch (err: any) {
      if (err instanceof CreatedProjectWorkspaceResolutionError) {
        return sendApiError(
          res,
          err.status,
          err.code,
          err.message,
          err.retryable ? { retryable: true } : {},
        );
      }
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.get('/api/projects', async (_req, res) => {
    try {
      const locations = await configuredProjectLocations();
      const latestRunStatuses = listLatestProjectRunStatuses(db);
      const awaitingInputProjects = listProjectsAwaitingInput(db);
      const activeRunStatuses = new Map();
      for (const run of design.runs.list()) {
        if (!run.projectId) continue;
        const runStatus = projectStatusFromRun(run);
        if (design.runs.isTerminal(run.status)) {
          const existing = latestRunStatuses.get(run.projectId);
          if (!existing || run.updatedAt > (existing.updatedAt ?? 0)) {
            latestRunStatuses.set(run.projectId, runStatus);
          }
        } else {
          const existing = activeRunStatuses.get(run.projectId);
          if (!existing || run.updatedAt > (existing.updatedAt ?? 0)) {
            activeRunStatuses.set(run.projectId, runStatus);
          }
        }
      }
      // This is the NO-SCOPE catalog: no `x-od-workspace-*` headers are read
      // here at all, so every unbound (never-claimed) project must be visible
      // (pre-workspace-isolation compatibility) while every project some
      // workspace HAS claimed must not leak to a caller with no identity to
      // check it against — a signed-out client, a removed member, or a plain
      // `curl` (spec 04 §10: "no scope" must not mean "trust everything").
      // `listUnboundProjects` is the join that enforces this; a workspace-
      // scoped caller uses `GET /api/workspaces/:id/projects` instead, which
      // has its own ctx-gated membership check. Every row here is, by
      // construction, unbound — so `workspaceId` is always `null`; no binding
      // lookup needed (a `listWorkspaceProjectBindings` scan here would only
      // ever resolve to misses).
      /** @type {import('@open-design/contracts').ProjectsResponse} */
      const body = {
        projects: listUnboundProjects(db)
          .filter((project: any) => projectVisibleForLocations(project, locations))
          .map((project: any) => ({
            ...project,
            workspaceId: null,
            status: brandAwareProjectStatus(
              project,
              composeProjectDisplayStatus(
                activeRunStatuses.get(project.id) ??
                  latestRunStatuses.get(project.id) ?? { value: 'not_started' },
                awaitingInputProjects,
                project.id,
              ),
            ),
          })),
      };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', String(err));
    }
  });

  app.get('/api/workspaces/:workspaceId/projects', async (req, res) => {
    try {
      const authoritativeCtx = await authoritativeWorkspaceProjectContext(
        req,
        res,
        req.params.workspaceId,
        verifyWorkspaceProjectReadAuthority,
      );
      if (!authoritativeCtx) return;
      const assertedCtx = workspaceProjectContextFromRequest(req);
      const ctx = assertedCtx && assertedCtx !== 'missing'
        ? {
            ...authoritativeCtx,
            // Request capability flags are UI ceilings only: they may hide an
            // action, but never elevate directory-backed authority.
            canShareProjects:
              authoritativeCtx.canShareProjects && assertedCtx.canShareProjects,
            canWriteSyncedFiles:
              authoritativeCtx.canWriteSyncedFiles && assertedCtx.canWriteSyncedFiles,
          }
        : authoritativeCtx;
      if (ctx.memberStatus === 'removed') {
        /** @type {import('@open-design/contracts').WorkspaceProjectsResponse} */
        const body = { projects: [] };
        return res.json(body);
      }
      const locations = await configuredProjectLocations();
      const view = typeof req.query.view === 'string' ? req.query.view : 'all';
      if (view !== 'all' && view !== 'recent' && view !== 'drafts' && view !== 'team') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'view must be all, recent, drafts, or team');
      }
      if (ctx.workspaceType === 'personal' || ctx.isDefaultTeam === true) {
        await recoverManagedProjects(db, PROJECTS_DIR, ctx);
      }
      bindUnboundProjectsToPersonalWorkspace(ctx, locations);
      const owner = typeof req.query.owner === 'string' ? req.query.owner : 'all';
      const visibility = typeof req.query.visibility === 'string' ? req.query.visibility : 'all';
      const rows = listWorkspaceProjects(db, ctx.workspaceId)
        .filter((row: any) => workspaceProjectRowBelongsToCurrentWorkspace(row, ctx))
        .filter((row: any) => workspaceProjectRowVisibleForLocations(row, locations));
      const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const queryCanIncludeTeam =
        view !== 'drafts' &&
        visibility !== 'personal' &&
        (view === 'team' || view === 'recent' || visibility === 'team' || (view === 'all' && visibility === 'all'));
      // Only a team workspace has a remote team-project catalog. A personal
      // workspace must never merge the caller's team projects into its list —
      // the Vela CLI team-projects lister is scoped to the active team, not the
      // queried workspace, so without this guard team projects leak into (and
      // duplicate within) a personal workspace's project list.
      const needsRemoteTeamProjects = queryCanIncludeTeam && ctx.workspaceType === 'team';
      const remoteMerge = needsRemoteTeamProjects
        ? await listRemoteTeamProjectSummaries(rows, ctx)
        : null;
      const mergedProjects = [
        ...rows.map((row: any) => {
          const summary = normalizeWorkspaceProjectRow(row, ctx);
          const remote = row.workspaceVisibility === 'team' && row.resourceHubResourceId
            ? remoteMerge?.matchedByResourceId.get(row.resourceHubResourceId)
            : null;
          return remote && remote.projectId === row.id
            ? catalogEnrichedLocalTeamProjectSummary(summary, remote, ctx)
            : summary;
        }),
        ...(remoteMerge?.remoteSummaries ?? []),
      ];
      const projects = mergedProjects
        .filter((project: any) => {
          const createdByCurrentMember = workspaceProjectCreatedByCurrentMember(project, ctx);
          // Personal projects are private to their recorded creator, even when
          // two accounts have used the same local data root or are members of
          // the same Team Workspace. Apply this before every view/owner filter
          // so `recent`, `all`, and `owner=others` cannot become privacy
          // bypasses. Team projects remain visible to active Workspace members.
          if (project.visibility === 'personal' && !createdByCurrentMember) return false;
          if (view === 'drafts') {
            if (project.visibility !== 'personal' || !createdByCurrentMember) return false;
          }
          // A first Team share that failed was rolled back to personal with
          // sync_state='sync_failed'. Keep it in the Team view so its creator
          // can still open it and retry; it stays private to that creator.
          const failedTeamPublishOwnedByCurrentMember =
            project.visibility === 'personal'
            && project.syncState === 'sync_failed'
            && createdByCurrentMember;
          if (
            view === 'team'
            && project.visibility !== 'team'
            && !failedTeamPublishOwnedByCurrentMember
          ) return false;
          if ((visibility === 'personal' || visibility === 'team') && project.visibility !== visibility) return false;
          if (owner === 'mine' && !createdByCurrentMember) return false;
          if (owner === 'others' && createdByCurrentMember) return false;
          if (search && typeof project.name === 'string' && !project.name.toLowerCase().includes(search)) return false;
          return true;
        });
      const groupCountProperties = workspaceProjectGroupCountProperties({
        view,
        owner,
        visibility,
        projectCount: projects.length,
      });
      if (groupCountProperties) {
        void projectTelemetry.identifyWorkspaceGroup?.(
          req,
          ctx.workspaceId,
          groupCountProperties,
        );
      }
      /** @type {import('@open-design/contracts').WorkspaceProjectsResponse} */
      const body = { projects };
      res.json(body);
    } catch (err: any) {
      if (err?.name === 'TeamProjectCatalogListError') {
        return sendApiError(res, 502, 'TEAM_PROJECT_CATALOG_UNAVAILABLE', err.message);
      }
      sendApiError(res, 500, 'INTERNAL_ERROR', String(err));
    }
  });

  function validVisibility(value: unknown): value is 'personal' | 'team' {
    return value === 'personal' || value === 'team';
  }
  function parseProjectIds(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length === 0) return null;
    const ids = [];
    for (const id of value) {
      if (typeof id !== 'string' || !id.trim() || !isSafeId(id)) return null;
      ids.push(id);
    }
    return ids;
  }

  function workspaceMoveRetryAllowed(
    summary: any,
    ctx: WorkspaceProjectContext,
    targetVisibility: 'personal' | 'team',
  ): boolean {
    // A failed publish has already crossed the local visibility boundary, so
    // `canMoveToTeam` is deliberately false. Let only the exact member still
    // recorded as this share's owner retry the SAME Team target. This repairs
    // a transient hub failure without re-homing the resource through a later
    // active/default Workspace or letting a Workspace admin take over someone
    // else's single-writer project.
    return targetVisibility === 'team'
      && summary?.visibility === 'team'
      && summary?.syncState === 'sync_failed'
      && summary?.createdByWorkspaceMemberId === ctx.workspaceMemberId
      && summary?.currentUserAccess?.canRename === true
      && ctx.canShareProjects
      && ctx.memberStatus === 'active'
      && ctx.lifecycleState === 'active';
  }

  function workspaceMoveAllowed(
    summary: any,
    targetVisibility: 'personal' | 'team',
    ctx: WorkspaceProjectContext,
    targetWorkspaceId?: string | null,
  ): boolean {
    if (workspaceMoveRetryAllowed(summary, ctx, targetVisibility)) return true;
    const isCrossWorkspace = !!targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId;
    // Team managers may transfer team projects; Personal destinations still
    // require the creator. Destination membership is checked before transfer.
    if (isCrossWorkspace) {
      if (targetVisibility === 'personal') return summary.currentUserAccess.canMoveToPersonal;
      const selfCreated = summary.createdByWorkspaceMemberId != null
        && summary.createdByWorkspaceMemberId === ctx.workspaceMemberId;
      const managesTeamProject = summary.visibility === 'team' && !isPersonalProjectWorkspace(ctx)
        && (ctx.role === 'owner' || ctx.role === 'admin');
      return targetVisibility === 'team'
        && ((summary.currentUserAccess.canRename && selfCreated) || managesTeamProject)
        && summary.resourceState === 'active' && ctx.canShareProjects
        && ctx.memberStatus === 'active' && ctx.lifecycleState === 'active';
    }
    if (targetVisibility === 'team') return summary.currentUserAccess.canMoveToTeam;
    return summary.currentUserAccess.canMoveToPersonal;
  }

  function workspaceFolderMoveAllowed(
    summary: any,
    ctx: WorkspaceProjectContext,
  ): boolean {
    return summary.currentUserAccess.canRename
      || (
        summary.visibility === 'team'
        && (ctx.role === 'owner' || ctx.role === 'admin')
        && ctx.memberStatus === 'active'
      );
  }

type WorkspaceProjectTransferMeta = { targetOwnerMemberId?: string; resourceId?: string; folderId?: string | null };
async function requestTeamVisibility(projectIds: string[], ctx: WorkspaceProjectContext, visibility: 'personal' | 'team', targetWorkspaceId?: string | null, targetMemberId?: string | null, coverDigest?: string | null, targetFolderId?: string | null) {
  let transferMeta: WorkspaceProjectTransferMeta | undefined;
  const folderArgs: [] | [string | null] = targetFolderId === undefined ? [] : [targetFolderId];
  for (const projectId of projectIds) {
    // Fall back to the local projects.cover_digest when the caller did not
    // supply one explicitly. This keeps the team_projects.cover_digest on
    // HDW in sync with the locally captured cover screenshot without
    // requiring every web/CLI caller to thread the digest through.
    const effectiveCoverDigest = coverDigest ?? getProject(db, projectId)?.coverDigest ?? null;
    // Ensure the cover blob actually exists on HDW before syncing the digest.
    // generateProjectCover only uploads blobs for projects that are already
    // team-visible; a cover captured while the project was personal has a
    // local .cover.png but no blob on HDW, so the team_projects.cover_digest
    // would point at a missing resource.
    if (visibility === 'team' && effectiveCoverDigest) {
      try {
        const coverProject = getProject(db, projectId);
        const coverPath = await resolveReadableProjectCoverPath(
          PROJECTS_DIR,
          projectId,
          coverProject?.metadata,
        );
        if (!coverPath) throw new Error('project cover is missing');
        const { uploadHdwCommunityBlob } = await import('../../http/hdw.js');
        await uploadHdwCommunityBlob(coverPath, RUNTIME_DATA_DIR);
      } catch { /* best-effort: blob may already exist or cover may be absent */ }
    }
    if (visibility === 'team' || (targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId)) {
       // Cross-workspace moves require an atomic server transfer. Only an
       // explicitly unpublished source may be published before retrying it.
      if (targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId) {
        if (!collabSync.requestTeamTransfer) {
          throw new Error('cross-workspace transfer is not supported by the current resource transport');
        }
        // Use the TARGET workspace's member ID, not the source (shared
        // space) member ID. The same user has different member IDs
        // across workspaces; the team_projects row on HDW must carry
        // the target team's member ID as owner.
        const principal = {
          ...workspaceProjectPrincipal(ctx),
          teamId: targetWorkspaceId,
          ...(targetMemberId ? { memberId: targetMemberId } : {}),
        };
         let result;
         try {
           result = await collabSync.requestTeamTransfer(projectId, ctx.workspaceId, targetWorkspaceId, principal, effectiveCoverDigest, ...folderArgs);
         } catch (error) {
           if (visibility !== 'team'
             || !(error instanceof HdwCloudError) || error.code !== 'source_not_published') throw error;
           // A freshly duplicated project is bound as a personal project even
           // inside a team workspace, so it has no hub resource yet. Publish
           // it under the verified source identity, then retry the atomic
           // transfer. An already team-visible source must not be republished:
           // that could create a mirror owned by the operator instead of the
           // original author, so only a personal/unbound source qualifies.
           // Timeouts/permission failures must never enter this branch.
           const sourceVisibility = getWorkspaceProject(db, ctx.workspaceId, projectId)?.visibility;
           if (sourceVisibility === 'team' && !isPersonalProjectWorkspace(ctx)) throw error;
           await collabSync.requestTeamShare(projectId, workspaceProjectPrincipal(ctx), effectiveCoverDigest);
           result = await collabSync.requestTeamTransfer(projectId, ctx.workspaceId, targetWorkspaceId, principal, effectiveCoverDigest, ...folderArgs);
         }
         if (result) transferMeta = result;
         continue;
       }
       const principal = targetWorkspaceId
         ? { ...workspaceProjectPrincipal(ctx), teamId: targetWorkspaceId }
         : workspaceProjectPrincipal(ctx);
       await collabSync.requestTeamShare(projectId, principal, effectiveCoverDigest);
      } else {
        await collabSync.requestTeamUnshare(projectId, workspaceProjectPrincipal(ctx));
      }
    }
    // The catalog this daemon serves is now stale by construction — drop it so
    // the refetch the client fires on this response reads the new list instead
    // of the one from before the move. Best-effort: the move itself already
    // succeeded, and a cold cache is a slow list, not a failed share.
    try {
      collabSync.invalidateTeamProjectCatalog?.();
    } catch {
      // ignore
    }
  return transferMeta;
  }
  function ownerForTeamShare(summary: any, ctx: WorkspaceProjectContext, visibility: 'personal' | 'team') {
    if (visibility !== 'team') return summary?.createdByWorkspaceMemberId ?? null;
    return summary?.createdByWorkspaceMemberId ?? ctx.workspaceMemberId;
  }
 function workspaceProjectMovePatch(
   id: string,
   summary: any,
   ctx: WorkspaceProjectContext,
   visibility: 'personal' | 'team',
   targetWorkspaceId?: string | null,
   targetMemberId?: string | null,
   transferMeta?: WorkspaceProjectTransferMeta,
 ) {
   const effectiveWorkspaceId = targetWorkspaceId || ctx.workspaceId;
  const effectiveMemberId = targetMemberId ?? ctx.workspaceMemberId;
  const targetOwnerMemberId = transferMeta?.targetOwnerMemberId ?? effectiveMemberId;
  const isCrossWorkspace = targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId;
  const effectivePrincipal = targetWorkspaceId
    ? { ...workspaceProjectPrincipal(ctx), teamId: targetWorkspaceId, memberId: targetOwnerMemberId }
    : workspaceProjectPrincipal(ctx);
let createdByWorkspaceMemberId = isCrossWorkspace || visibility === 'personal'
  ? targetOwnerMemberId
  : ownerForTeamShare(summary, ctx, visibility);
let updatedByWorkspaceMemberId = effectiveMemberId;
 // The cloud resolves the original author in the destination workspace;
 // the operator remains updatedBy and must not replace that author.
 if (!isCrossWorkspace && summary?.visibility === 'personal' && visibility === 'team') {
   createdByWorkspaceMemberId = updatedByWorkspaceMemberId;
 }
 if (!createdByWorkspaceMemberId) {
   createdByWorkspaceMemberId = updatedByWorkspaceMemberId ?? null;
 }
 if (!updatedByWorkspaceMemberId) {
   updatedByWorkspaceMemberId = createdByWorkspaceMemberId ?? null;
 }
 return {
   visibility,
   workspaceId: effectiveWorkspaceId,
   createdByWorkspaceMemberId,
   updatedByWorkspaceMemberId,
    resourceHubResourceId: visibility === 'team' || isCrossWorkspace ? transferMeta?.resourceId ?? projectResourceIdFor(id, effectivePrincipal) : null,
    cloudTombstonedAt: visibility === 'team' || isCrossWorkspace ? null : Date.now(),
    syncState: visibility === 'team' ? 'pending_upload' : isCrossWorkspace ? 'synced' : 'local_only',
  };
 }function restoreWorkspaceProjectRow(row: any) {
   rebindWorkspaceProject(db, row.id, {
     visibility: row.workspaceVisibility,
     resourceState: row.resourceState,
     createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
     updatedByWorkspaceMemberId: row.updatedByWorkspaceMemberId ?? null,
     resourceHubResourceId: row.resourceHubResourceId ?? null,
     cloudTombstonedAt: row.cloudTombstonedAt ?? null,
     syncState: row.syncState ?? 'local_only',
     version: row.workspaceVersion ?? 1,
     updatedAt: row.workspaceUpdatedAt ?? Date.now(),
     workspaceId: row.workspaceId,
   });
   setProjectFolder(db, row.workspaceId, row.id, row.folderId ?? null);
 }

 async function reverseWorkspaceProjectTransfer(
   row: any,
   ctx: WorkspaceProjectContext,
   destinationWorkspaceId: string,
   coverDigest?: string | null,
 ) {
   if (!collabSync.requestTeamTransfer) return;
   const targetPrincipal = {
     ...workspaceProjectPrincipal(ctx),
     ...(row.createdByWorkspaceMemberId ? { memberId: row.createdByWorkspaceMemberId } : {}),
   };
   await collabSync.requestTeamTransfer(
     row.id,
     destinationWorkspaceId,
     ctx.workspaceId,
     targetPrincipal,
     coverDigest ?? row.coverDigest ?? null,
     row.folderId ?? null,
   );
 }

 async function rollbackWorkspaceProjectTransfers(
   rows: any[],
   ctx: WorkspaceProjectContext,
   destinationWorkspaceId: string,
   coverDigest?: string | null,
    failedRows: any[] = rows,
 ) {
   let rollbackError: unknown;
   for (const row of rows) {
     try {
       await reverseWorkspaceProjectTransfer(row, ctx, destinationWorkspaceId, coverDigest);
     } catch (error) {
       rollbackError ??= error;
     }
   }
   db.transaction((items: any[]) => {
     for (const item of items) restoreWorkspaceProjectRow(item);
   })(rows.filter(Boolean));
  db.transaction((items: any[]) => {
    for (const item of items) {
      restoreWorkspaceProjectRow(item);
      // A cross-workspace publication failure leaves the source binding in
      // place and marks it for retry. It must not fake a destination binding
      // that the remote catalog never confirmed.
      updateWorkspaceProject(db, item.workspaceId, item.id, {
        createdByWorkspaceMemberId: item.createdByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
        updatedByWorkspaceMemberId: item.updatedByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
        syncState: 'sync_failed',
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      });
    }
  })(failedRows.filter(Boolean));
   if (rollbackError !== undefined) throw new TeamProjectSyncError(rollbackError);
 }

  /**
   * Resolve the target workspace's ID and the current user's member ID
   * in that workspace, from the workspace directory. When no target ID
   * is given, resolves the personal (default, one-person-team) workspace.
   * Used for cross-workspace moves: the same user has different member
   * IDs across workspaces, so the local binding row must carry the
   * target workspace's identity, not the source workspace's.
   */
  async function resolveTargetWorkspaceIdentity(targetWorkspaceId?: string | null): Promise<{
    workspaceId: string;
    workspaceMemberId: string;
    context: WorkspaceProjectContext;
  } | null> {
    if (!ctx.fetchWorkspaceDirectory) return null;
    try {
      const directory = await ctx.fetchWorkspaceDirectory();
      if (!directory.ok) return null;
      const target = targetWorkspaceId
        ? directory.items.find(
            (item) =>
              item.workspaceId === targetWorkspaceId
              && item.memberStatus === 'active'
              && item.lifecycleState === 'active'
              && item.role !== 'guest',
          )
        : directory.items.find(
            (item) =>
              item.isDefaultTeam === true
              && item.memberStatus === 'active'
              && item.lifecycleState === 'active'
              && item.role !== 'guest',
          );
      if (!target) return null;
      return {
        workspaceId: target.workspaceId,
        workspaceMemberId: target.workspaceMemberId,
        context: workspaceResourceContextFromVerified(
          workspaceContextFromDirectoryItem(target, ctx.configuredEnv?.() ?? {}),
        ),
      };
    } catch {
      return null;
    }
  }

 /**
  * True when a team-share request was refused because the hub catalog
  * already registers this project under a DIFFERENT member's ownership
   * (vela's `team_project_owner_conflict`, re-thrown through the CLI
   * transport). The literal is the hub API's stable error token, so matching
   * it keeps this mapping independent of how the CLI frames its stderr text.
   * The conflict is permanent until the registered owner unshares the
   * project, so it must not collapse into the generic BAD_REQUEST bucket the
   * web renders as "try again later".
   */
  function isTeamProjectOwnerConflictError(error: unknown): boolean {
    return /team_project_owner_conflict/i.test(String(error));
  }

  // A cross-workspace move updates the remote catalog and the local binding in
  // separate awaits. Serialize moves for the same project so two quick drops
  // cannot complete those halves in opposite orders and leave the project
  // invisible in both source and destination lists.
  const projectMoveTails = new Map<string, Promise<void>>();
  async function acquireProjectMoveLock(projectId: string): Promise<() => void> {
    const previous = projectMoveTails.get(projectId) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    projectMoveTails.set(projectId, tail);
    await previous.catch(() => undefined);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseGate();
      if (projectMoveTails.get(projectId) === tail) {
        projectMoveTails.delete(projectId);
      }
    };
  }

  app.post('/api/workspaces/:workspaceId/projects/:projectId/move', async (req, res) => {
    const releaseProjectMoveLock = await acquireProjectMoveLock(req.params.projectId);
    try {
      const ctx = await authoritativeWorkspaceProjectContext(req, res, req.params.workspaceId);
      if (!ctx) return;
      const visibility = req.body?.visibility;
      if (!validVisibility(visibility)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'visibility must be personal or team');
      }
     // Optional cross-workspace transfer: when targetWorkspaceId is present,
     // the project moves to the target workspace's team space instead of
     // the current workspace's. The caller must be a member of the target.
     const targetWorkspaceId = typeof req.body?.targetWorkspaceId === 'string'
       ? req.body.targetWorkspaceId.trim()
       : null;
     const effectiveWorkspaceId = targetWorkspaceId || ctx.workspaceId;
     // Optional folder target within the (effective) team workspace. When
     // present the project is assigned to this folder after the visibility
     // move; null means the workspace root. Only meaningful for 'team'.
     const targetFolderId = typeof req.body?.targetFolderId === 'string'
       ? req.body.targetFolderId.trim() || null
       : null;
     const hasExplicitTargetFolder = req.body?.targetFolderId === null
       || typeof req.body?.targetFolderId === 'string';
     const coverDigest = typeof req.body?.coverDigest === 'string'
       ? req.body.coverDigest.trim() || null
       : null;
      let project = getProject(db, req.params.projectId);
      if (ctx.workspaceType === 'team') {
        // Team managers prepare transfers with organization authority;
        // Personal destinations continue to require the exact creator.
        const folderMove = (visibility === 'team' || isPersonalProjectWorkspace(ctx))
          && (!targetWorkspaceId || targetWorkspaceId === ctx.workspaceId) && hasExplicitTargetFolder;
        const managerTransfer = visibility === 'team' && targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId
          && !isPersonalProjectWorkspace(ctx) && (ctx.role === 'owner' || ctx.role === 'admin');
        const preparation = await prepareTeamCatalogProject(req.params.projectId, ctx, folderMove || managerTransfer ? 'organize' : 'owner');
        if (preparation === 'denied') {
          return sendApiError(res, 403, 'PROJECT_DELETE_FORBIDDEN', 'project move forbidden');
        }
        if (preparation === 'unavailable') {
          return sendApiError(
            res,
            503,
            'UPSTREAM_UNAVAILABLE',
            'team project content is temporarily unavailable',
            { retryable: true },
          );
        }
        project = getProject(db, req.params.projectId);
      }
      const locations = await configuredProjectLocations();
     if (!project || !projectVisibleForLocations(project, locations)) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
     if (visibility === 'team') {
       // Cross-workspace team moves target a different (team) workspace,
       // so the current workspace's team-share scope refusal doesn't apply.
       const refusal = targetWorkspaceId && targetWorkspaceId !== ctx.workspaceId
         ? null
         : teamShareRefusalFor(ctx, workspaceTypes);
       if (refusal) return sendTeamShareScopeRefused(res, ctx, refusal);
     }
      // A "move to personal" request on a project this daemon has never
      // locally bound must not be judged against a 'personal' default this
      // same request is about to invent — see
      // `reconcileUnboundProjectBeforeMove`'s doc comment. Scoped to the
      // 'personal' direction only: 'team' already matches the fresh default
      // and must keep behaving exactly as before.
      let orphanRecovery: UnboundProjectMoveReconciliation = 'none';
      if (visibility === 'personal' && ctx.workspaceType === 'team' && !getWorkspaceProjectByProjectId(db, project.id)) {
        orphanRecovery = await reconcileUnboundProjectBeforeMove(project.id, ctx);
        if (orphanRecovery === 'denied') {
          return sendApiError(res, 403, 'PROJECT_DELETE_FORBIDDEN', 'project move forbidden');
        }
        if (orphanRecovery === 'unavailable') {
          return sendApiError(
            res,
            503,
            'UPSTREAM_UNAVAILABLE',
            'team project catalog is temporarily unavailable',
            { retryable: true },
          );
        }
        if (orphanRecovery === 'none') {
          return sendApiError(res, 403, 'PROJECT_DELETE_FORBIDDEN', 'project ownership could not be verified');
        }
      }
     // Capture whether a binding existed BEFORE ensureWorkspaceProjection,
     // which may create one for an orphan project. Without this, the
     // folder-only shortcut would fire for a freshly defaulted orphan,
     // bypassing the move-allowed gate that should reject it.
   const hadExistingBinding = Boolean(getWorkspaceProjectByProjectId(db, project.id));
   const wp = ensureWorkspaceProjection(project, ctx, 'personal');
   const row = listWorkspaceProjects(db, ctx.workspaceId).find((item: any) => item.id === project.id);
   if (!row || !wp) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
   // Backfill the creator member ID when it is null. In the shared space
   // (default team) a project may have been bound by a passive list read
   // before the create handler's explicit bind ran, leaving the owner
   // null. The current user is the only one who can create personal
   // projects in this workspace, so attributing the binding to them is
   // correct and lets the selfCreated check in workspaceMoveAllowed pass.
   if (!row.createdByWorkspaceMemberId && ctx.workspaceMemberId && isPersonalProjectWorkspace(ctx)) {
     db.prepare(
       `UPDATE workspace_projects
           SET created_by_workspace_member_id = ?,
               updated_by_workspace_member_id = COALESCE(updated_by_workspace_member_id, ?)
         WHERE project_id = ?`,
     ).run(ctx.workspaceMemberId, ctx.workspaceMemberId, project.id);
     row.createdByWorkspaceMemberId = ctx.workspaceMemberId;
     if (!row.updatedByWorkspaceMemberId) row.updatedByWorkspaceMemberId = ctx.workspaceMemberId;
   }
  const summary = normalizeWorkspaceProjectRow(row, ctx);
   // Same-visibility moves (same workspace) use folder authority for the
   // permission gate since canMoveToPersonal/canMoveToTeam are false when
   // already in that visibility. Team owner/admin members may organize other
   // members' projects, but ordinary non-creators may not.
   const canMoveWithinCurrentWorkspace = workspaceFolderMoveAllowed(summary, ctx);
  // Retrying a failed Team publish re-runs the share, so it must never take
  // the folder-only shortcut even though visibility and workspace are unchanged.
  const isFailedTeamPublishRetry =
    summary.visibility === 'team' && summary.syncState === 'sync_failed';
   const isFolderOnlyMoveRequest =
     hadExistingBinding
     && canMoveWithinCurrentWorkspace
    && !isFailedTeamPublishRetry
     && (!targetWorkspaceId || targetWorkspaceId === ctx.workspaceId)
     && (summary.visibility === visibility || (visibility === 'personal' && isPersonalProjectWorkspace(ctx)));
   if (!isFolderOnlyMoveRequest && !workspaceMoveAllowed(summary, visibility, ctx, targetWorkspaceId)) {
     return sendApiError(res, 403, 'PROJECT_DELETE_FORBIDDEN', 'project move forbidden');
   }
     // Cross-workspace transfer: call the server transfer first to resolve
     // the target workspace's member ID, then patch local SQLite with the
     // correct member ID. Same-workspace moves keep the optimistic order
     // (patch first, then sync) so a sync failure rolls back cleanly.
     //
     // When removing from team (visibility='personal') while in a team
     // workspace, the project must move back to the user's personal
      // workspace. The frontend may or may not send targetWorkspaceId for
      // personal moves (it sends the selected node's workspaceId, which
      // for the default-team node is the personal workspace's own id).
      // When the project is still a team project, resolve the personal
      // workspace from the directory and treat this as a cross-workspace
      // rebind — the personal space is a different workspace from the
      // current team, even though both have workspaceType 'team'.
      let targetMemberId: string | null = null;
      let resolvedTargetWorkspaceId = targetWorkspaceId;
      let resolvedTargetContext: WorkspaceProjectContext | null = null;
      if (
        visibility === 'personal'
        && summary.visibility === 'team'
        && (!targetWorkspaceId || targetWorkspaceId === ctx.workspaceId)
      ) {
        const personal = await resolveTargetWorkspaceIdentity();
        if (!personal) throw new Error('TARGET_WORKSPACE_ACCESS_DENIED');
       if (personal) {
         resolvedTargetWorkspaceId = personal.workspaceId;
         targetMemberId = personal.workspaceMemberId;
         resolvedTargetContext = personal.context;
       }
     }
     // A folder assignment is the whole operation only when the request
     // explicitly selected a folder (including null for the workspace root).
     // A same-visibility move without a folder target still reconciles the
     // remote Team share instead of silently skipping it.
     const isFolderOnlyMove =
      !isFailedTeamPublishRetry
      && hasExplicitTargetFolder
      && (!resolvedTargetWorkspaceId || resolvedTargetWorkspaceId === ctx.workspaceId)
      // A team project that was never uploaded has no HDW team_projects row,
      // so a folder-only write would fail remotely. Fall through to the full
      // publish path, which creates the row before the folder is assigned.
      && (summary.visibility !== 'team'
        || (summary.syncState !== 'local_only' && summary.syncState !== 'pending_upload'))
       && (summary.visibility === visibility || (visibility === 'personal' && isPersonalProjectWorkspace(ctx)));
     let transferMeta: WorkspaceProjectTransferMeta | undefined;
     if (resolvedTargetWorkspaceId && resolvedTargetWorkspaceId !== ctx.workspaceId) {
       try {
         // Resolve the target member ID from the workspace directory
         // FIRST. The same user has different member IDs across
         // workspaces, so the directory is the authoritative local
         // source for the target workspace's member ID. The server
         // transfer's targetOwnerMemberId is only used as a fallback
         // when the directory is unavailable or doesn't contain the
         // target workspace.
        if (!targetMemberId) {
          const targetIdentity = await resolveTargetWorkspaceIdentity(resolvedTargetWorkspaceId);
          if (targetIdentity) {
            targetMemberId = targetIdentity.workspaceMemberId;
            resolvedTargetContext = targetIdentity.context;
          }
        }
        if (!targetMemberId || !resolvedTargetContext
          || (visibility === 'personal' ? !isPersonalProjectWorkspace(resolvedTargetContext)
            : resolvedTargetContext.workspaceType !== 'team' || resolvedTargetContext.isDefaultTeam)) {
          return sendApiError(res, 403, 'WORKSPACE_ACCESS_DENIED', 'target must match the requested project visibility');
        }
        transferMeta = await requestTeamVisibility([project.id], ctx, visibility, resolvedTargetWorkspaceId, targetMemberId, coverDigest,
          visibility === 'team' && hasExplicitTargetFolder ? targetFolderId : undefined);
       } catch (error) {
        await rollbackWorkspaceProjectTransfers([], ctx, resolvedTargetWorkspaceId, coverDigest, [row]);
        throw new TeamProjectSyncError(error);
      }
       const movePatch = workspaceProjectMovePatch(project.id, summary, ctx, visibility, resolvedTargetWorkspaceId, targetMemberId, transferMeta);
       rebindWorkspaceProject(db, project.id, movePatch);
     } else {
       const movePatch = workspaceProjectMovePatch(project.id, summary, ctx, visibility, resolvedTargetWorkspaceId);
       if (!isFolderOnlyMove) {
         updateWorkspaceProject(db, effectiveWorkspaceId, project.id, movePatch);
       }
       if (!isFolderOnlyMove) {
         try {
           await requestTeamVisibility([project.id], ctx, visibility, resolvedTargetWorkspaceId, null, coverDigest);
         } catch (error) {
           // Roll the binding back, but remember that this project's Team
           // publish failed. The creator still sees it in the Team view and can
           // retry; see the sync_failed list filter and collab status fallback.
            // A project created from a Team space is bound without a creator
            // (see ensureWorkspaceProjection), so stamp the member who just
            // attempted the publish. Otherwise the Team view drops the ownerless
            // personal row and the status fallback cannot recognise the retry owner.
           restoreWorkspaceProjectRow(row);
           updateWorkspaceProject(db, row.workspaceId, row.id, {
             createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
             updatedByWorkspaceMemberId: row.updatedByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
             syncState: 'sync_failed',
             updatedAt: SYNC_KEEPS_UPDATED_AT,
           });
           throw new TeamProjectSyncError(error);
         }
       }
     }
    // Use the resolved target workspace ID for folder assignment and
    // response row lookup when the project moved cross-workspace.
    const responseWorkspaceId = resolvedTargetWorkspaceId ?? effectiveWorkspaceId;
    if (visibility === 'team') {
      const ensureCommentAnchor = db.transaction(() => {
        ensureTeamProjectCommentConversations(db, project.id);
      });
      ensureCommentAnchor();
    }
    // Push a team folder assignment to HDW before committing it locally. A
    // failed remote write must not be reported as a successful move while the
    // two catalogs point at different folders.
    // Personal destinations use local folders, including after a transfer.
    if (
      visibility === 'team'
      && !isPersonalProjectWorkspace(resolvedTargetContext ?? ctx)
      && hasExplicitTargetFolder
    ) {
      try {
        const operatorMemberId = resolvedTargetWorkspaceId && resolvedTargetWorkspaceId !== ctx.workspaceId
          ? (targetMemberId ?? ctx.workspaceMemberId)
          : ctx.workspaceMemberId;
        if (transferMeta?.folderId !== targetFolderId) await collabSync.moveProjectFolder?.(
          responseWorkspaceId,
          project.id,
          targetFolderId,
          operatorMemberId,
        );
      } catch (error) {
        if (responseWorkspaceId !== ctx.workspaceId && resolvedTargetContext) {
          await rollbackWorkspaceProjectTransfers([row], ctx, responseWorkspaceId, coverDigest, [row]);
        }
        throw new TeamProjectSyncError(error);
      }
      try {
        collabSync.invalidateTeamProjectCatalog?.();
      } catch {
        // Cache invalidation is best-effort; the authoritative move succeeded.
      }
    }
    // Commit the local folder only after the authoritative remote folder write
    // succeeds. Personal moves have no remote team catalog to update.
    if (hasExplicitTargetFolder) {
      setProjectFolder(db, responseWorkspaceId, project.id, targetFolderId);
    } else if (visibility === 'personal') {
      setProjectFolder(db, responseWorkspaceId, project.id, null);
    }
    // Auto-share project to folder recipients when the target folder (or an
    // ancestor) is shared. The HDW /folder/share-projects endpoint walks
    // the folder_shares ancestor chain server-side, so we only need to
    // supply the folder id and project id. Best-effort: sharing failures
    // must never block the folder move itself.
    if (targetFolderId) {
      try {
        const dataDir = RUNTIME_DATA_DIR;
        const { readSsoConfigFile } = await import('../../http/hik_logins/hicoo.js');
        const session = readSsoConfigFile(dataDir);
        const username = session?.username?.trim() ?? '';
        if (username) {
          const { uploadHdwCommunityBlob, shareProjectsIntoSharedFolder } = await import('../../http/hdw.js');
          const coverDigests = [];
          const proj = getProject(db, project.id);
          const cd = proj?.coverDigest ?? null;
          if (cd) {
            try {
              const coverPath = await resolveReadableProjectCoverPath(
                PROJECTS_DIR,
                project.id,
                proj?.metadata,
              );
              if (!coverPath) throw new Error('project cover is missing');
              await uploadHdwCommunityBlob(coverPath, dataDir);
              coverDigests.push({ project_id: project.id, cover_digest: cd });
            } catch { /* best-effort cover upload */ }
          }
          const shareResult = await shareProjectsIntoSharedFolder(dataDir, {
            workspaceId: responseWorkspaceId,
            folderId: targetFolderId,
            projectIds: [project.id],
            createdByUsername: username,
            ...(session?.userInfo?.displayName ? { createdByDisplayname: session.userInfo.displayName } : {}),
            ...(coverDigests.length > 0 ? { coverDigests } : {}),
          });
          if (shareResult && collabSync.requestTeamShare) {
            const principal = workspaceProjectPrincipal(resolvedTargetContext ?? ctx);
            try { await collabSync.requestTeamShare(project.id, principal, cd, targetFolderId); } catch { /* best-effort */ }
          }
        }
      } catch { /* best-effort: sharing must not block the move */ }
    }

    const updatedRow = listWorkspaceProjects(db, responseWorkspaceId).find((item: any) => item.id === project.id);
    // A cross-workspace move must describe the result through the TARGET
    // membership. Using the source context here makes a successful personal →
    // Team move look non-owned (`canMoveToPersonal: false`) because the same
    // user has a different member ID in each workspace. The web keeps this
    // response as a short-lived ownership witness, so that false permission
    // strands the card until a later catalog refresh.
    const responseContext = responseWorkspaceId !== ctx.workspaceId
      ? (resolvedTargetContext ?? ctx)
      : ctx;
    res.json({ project: normalizeWorkspaceProjectRow(updatedRow, responseContext) });
    } catch (err: any) {
      if (isTeamProjectOwnerConflictError(err)) {
        return sendApiError(res, 409, 'TEAM_PROJECT_OWNER_CONFLICT', String(err));
      }
      if (err instanceof TeamProjectSyncError) {
        return sendTeamProjectSyncError(res, err);
      }
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    } finally {
      releaseProjectMoveLock();
    }
  });

  app.post('/api/workspaces/:workspaceId/projects/batch-move', async (req, res) => {
    try {
      const ctx = await authoritativeWorkspaceProjectContext(req, res, req.params.workspaceId);
      if (!ctx) return;
      const visibility = req.body?.visibility;
      const projectIds = parseProjectIds(req.body?.projectIds);
      const batchTargetWorkspaceId = typeof req.body?.targetWorkspaceId === 'string'
        ? req.body.targetWorkspaceId.trim()
        : undefined;
      const batchTargetFolderId = typeof req.body?.targetFolderId === 'string'
        ? req.body.targetFolderId.trim() || null
        : req.body?.targetFolderId === null ? null : undefined;
      const batchCoverDigest = typeof req.body?.coverDigest === 'string'
        ? req.body.coverDigest.trim() || null
        : null;
      if (!validVisibility(visibility) || !projectIds) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'projectIds and visibility are required');
      }
     if (visibility === 'team') {
       const refusal = batchTargetWorkspaceId && batchTargetWorkspaceId !== ctx.workspaceId
         ? null
         : teamShareRefusalFor(ctx, workspaceTypes);
       if (refusal) return sendTeamShareScopeRefused(res, ctx, refusal);
     }
      const locations = await configuredProjectLocations();
      if (ctx.workspaceType === 'team' && (
        (batchTargetFolderId !== undefined && (!batchTargetWorkspaceId || batchTargetWorkspaceId === ctx.workspaceId)
          && (visibility === 'team' || isPersonalProjectWorkspace(ctx)))
        || (visibility === 'team' && batchTargetWorkspaceId && batchTargetWorkspaceId !== ctx.workspaceId
          && !isPersonalProjectWorkspace(ctx) && (ctx.role === 'owner' || ctx.role === 'admin'))
      )) {
        for (const id of projectIds) {
          const preparation = await prepareTeamCatalogProject(id, ctx, 'organize');
          if (preparation === 'denied') return sendApiError(res, 403, 'PROJECT_BATCH_CONTAINS_FORBIDDEN_ITEMS', 'batch contains forbidden projects');
          if (preparation === 'unavailable') return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'team project content is temporarily unavailable', { retryable: true });
        }
      }
      const rows = workspaceProjectRowsForIds(projectIds, ctx, locations);
      const summaries = projectIds.map((id: string) => {
        const row = rows.find((item: any) => item.id === id);
        return row ? normalizeWorkspaceProjectRow(row, ctx) : null;
      });
    if (summaries.some((item: any) => !item)) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    // Folder-only batch moves (same workspace, same visibility) don't
    // change visibility — just reassign (or clear) folders.
    // Apply the same scoped folder-organization authority as the single move.
    const batchIsFolderOnlyRequest =
      (!batchTargetWorkspaceId || batchTargetWorkspaceId === ctx.workspaceId)
      && (summaries.every((item: any) => item?.visibility === visibility) || (visibility === 'personal' && isPersonalProjectWorkspace(ctx)));
    const forbidden = batchIsFolderOnlyRequest
      ? summaries.filter((item: any) => !workspaceFolderMoveAllowed(item, ctx))
      : summaries.filter((item: any) => !workspaceMoveAllowed(item, visibility, ctx, batchTargetWorkspaceId));
    if (forbidden.length > 0) {
      return sendApiError(res, 403, 'PROJECT_BATCH_CONTAINS_FORBIDDEN_ITEMS', 'batch contains forbidden projects');
    }
     // Resolve the personal (one-person-team) workspace identity for batch
     // personal moves from a team workspace. The same user has different
     // member IDs across workspaces, so both owner fields must carry the
     // default team's member ID — not the team workspace's.
     let batchTargetMemberId: string | null = null;
     let batchResolvedTargetWorkspaceId = batchTargetWorkspaceId ?? null;
     let batchResolvedTargetContext: WorkspaceProjectContext | null = null;
     if (
        visibility === 'personal'
        && summaries.some((item: any) => item?.visibility === 'team')
        && (!batchTargetWorkspaceId || batchTargetWorkspaceId === ctx.workspaceId)
      ) {
        const personal = await resolveTargetWorkspaceIdentity();
        if (!personal) throw new Error('TARGET_WORKSPACE_ACCESS_DENIED');
        if (personal) {
         batchResolvedTargetWorkspaceId = personal.workspaceId;
         batchTargetMemberId = personal.workspaceMemberId;
         batchResolvedTargetContext = personal.context;
       }
     }
     // For cross-workspace team moves with an explicit target workspace,
     // resolve the target member ID from the directory. The same user
     // has different member IDs across workspaces, so the local rows
     // must carry the target workspace's member ID.
     if (
       batchResolvedTargetWorkspaceId
       && batchResolvedTargetWorkspaceId !== ctx.workspaceId
       && !batchTargetMemberId
     ) {
       const targetIdentity = await resolveTargetWorkspaceIdentity(batchResolvedTargetWorkspaceId);
       if (targetIdentity) {
         batchTargetMemberId = targetIdentity.workspaceMemberId;
         batchResolvedTargetContext = targetIdentity.context;
       }
     }
     const batchIsCrossWorkspace = !!batchResolvedTargetWorkspaceId
       && batchResolvedTargetWorkspaceId !== ctx.workspaceId;
     // Folder-only batch move: same workspace AND same visibility for all
     // projects — just reassign folders, skip the server sync.
     const batchIsFolderOnly = !batchIsCrossWorkspace
       && (summaries.every((item: any) => item?.visibility === visibility) || (visibility === 'personal' && isPersonalProjectWorkspace(ctx)));
     const previousRows = projectIds.map((id: string) => rows.find((item: any) => item.id === id));
     const transferMetas = new Map<string, WorkspaceProjectTransferMeta>();
     const transferredRows: any[] = [];
     const moveMany = db.transaction((ids: string[]) => {
       for (const id of ids) {
         if (batchIsFolderOnly) continue;
         const summary = summaries.find((item: any) => item?.id === id);
         const movePatch = workspaceProjectMovePatch(
           id, summary, ctx, visibility,
           batchResolvedTargetWorkspaceId, batchTargetMemberId,
           transferMetas.get(id),
         );
         if (batchIsCrossWorkspace) {
           rebindWorkspaceProject(db, id, movePatch);
         } else {
           updateWorkspaceProject(db, ctx.workspaceId, id, movePatch);
         }
       }
     });
     if (batchIsCrossWorkspace) {
       if (!batchTargetMemberId || !batchResolvedTargetContext
         || (visibility === 'personal' ? !isPersonalProjectWorkspace(batchResolvedTargetContext)
           : batchResolvedTargetContext.workspaceType !== 'team' || batchResolvedTargetContext.isDefaultTeam)) {
         return sendApiError(res, 403, 'WORKSPACE_ACCESS_DENIED', 'target must match the requested project visibility');
       }
       for (const id of projectIds) {
         try {
           const transferMeta = await requestTeamVisibility([id], ctx, visibility, batchResolvedTargetWorkspaceId, batchTargetMemberId, batchCoverDigest,
             visibility === 'team' ? batchTargetFolderId : undefined);
           if (transferMeta) transferMetas.set(id, transferMeta);
         } catch (error) {
          await rollbackWorkspaceProjectTransfers(
            transferredRows,
            ctx,
            batchResolvedTargetWorkspaceId!,
            batchCoverDigest,
            [...transferredRows, previousRows.find((item: any) => item.id === id)],
          );
          throw new TeamProjectSyncError(error);
        }
        // Keep every confirmed transfer bound to its real destination, even
        // when a later item in this batch fails.
        try {
          moveMany([id]);
          transferredRows.push(previousRows.find((item: any) => item.id === id));
        } catch (error) {
           await rollbackWorkspaceProjectTransfers(
             transferredRows,
             ctx,
             batchResolvedTargetWorkspaceId!,
             batchCoverDigest,
             [...transferredRows, previousRows.find((item: any) => item.id === id)],
           );
           throw new TeamProjectSyncError(error);
         }
       }
     } else {
       moveMany(projectIds);
       if (!batchIsFolderOnly) {
         try {
           await requestTeamVisibility(projectIds, ctx, visibility, batchResolvedTargetWorkspaceId, batchTargetMemberId, batchCoverDigest);
         } catch (error) {
           const failedRows = previousRows.filter(Boolean);
           db.transaction((items: any[]) => {
             for (const item of items) {
               restoreWorkspaceProjectRow(item);
               // Keep the failed publish visible to its creator so a later
               // batch or single retry can recover it without recreating work.
               updateWorkspaceProject(db, item.workspaceId, item.id, {
                 createdByWorkspaceMemberId: item.createdByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
                 updatedByWorkspaceMemberId: item.updatedByWorkspaceMemberId ?? ctx.workspaceMemberId ?? null,
                 syncState: 'sync_failed',
                 updatedAt: SYNC_KEEPS_UPDATED_AT,
               });
             }
           })(failedRows);
           throw new TeamProjectSyncError(error);
         }
       }
     }
     if (visibility === 'team') {
       const ensureCommentAnchors = db.transaction((ids: string[]) => {
         for (const id of ids) ensureTeamProjectCommentConversations(db, id);
       });
       ensureCommentAnchors(projectIds);
     }
     // Assign all batch-moved projects to the selected folder (or clear
     // for the workspace root) when targetFolderId is provided.
     const batchResponseWorkspaceId = batchResolvedTargetWorkspaceId || batchTargetWorkspaceId || ctx.workspaceId;
     if (batchTargetFolderId !== undefined) {
       for (const id of projectIds) {
         setProjectFolder(db, batchResponseWorkspaceId, id, batchTargetFolderId);
       }
     } else if (visibility === 'personal') {
       for (const id of projectIds) {
         setProjectFolder(db, batchResponseWorkspaceId, id, null);
       }
     }
      // A rejected folder assignment rolls the whole batch back to its
      // original workspace, visibility, and folder.
     if (
       visibility === 'team'
       && !isPersonalProjectWorkspace(batchResolvedTargetContext ?? ctx)
       && batchTargetFolderId !== undefined
     ) {
       let folderSyncError: unknown;
       for (const id of projectIds) {
         try {
           if (transferMetas.get(id)?.folderId === batchTargetFolderId) continue;
           const batchOperatorMemberId = batchIsCrossWorkspace
             ? (batchTargetMemberId ?? ctx.workspaceMemberId)
             : ctx.workspaceMemberId;
           await collabSync.moveProjectFolder?.(
             batchResponseWorkspaceId,
             id,
             batchTargetFolderId,
             batchOperatorMemberId,
           );
         } catch (error) {
           folderSyncError = error;
         }
       }
       try { collabSync.invalidateTeamProjectCatalog?.(); } catch { /* cache only */ }
       if (folderSyncError) {
         if (batchIsCrossWorkspace) {
          await rollbackWorkspaceProjectTransfers(previousRows, ctx, batchResolvedTargetWorkspaceId!, batchCoverDigest, previousRows);
         } else {
           db.transaction((items: any[]) => { for (const item of items) restoreWorkspaceProjectRow(item); })(previousRows.filter(Boolean));
         }
         throw new TeamProjectSyncError(folderSyncError);
       }
     }
      // Auto-share all batch-moved projects to folder recipients when the
      // target folder (or an ancestor) is shared. Best-effort: sharing
      // failures must never block the batch folder move.
      if (batchTargetFolderId) {
        try {
          const dataDir = RUNTIME_DATA_DIR;
          const { readSsoConfigFile } = await import('../../http/hik_logins/hicoo.js');
          const session = readSsoConfigFile(dataDir);
          const username = session?.username?.trim() ?? '';
          if (username) {
            const { uploadHdwCommunityBlob, shareProjectsIntoSharedFolder } = await import('../../http/hdw.js');
            const coverDigests = [];
            for (const id of projectIds) {
              const proj = getProject(db, id);
              const cd = proj?.coverDigest ?? null;
              if (cd) {
                try {
                  const coverPath = await resolveReadableProjectCoverPath(
                    PROJECTS_DIR,
                    id,
                    proj?.metadata,
                  );
                  if (!coverPath) throw new Error('project cover is missing');
                  await uploadHdwCommunityBlob(coverPath, dataDir);
                  coverDigests.push({ project_id: id, cover_digest: cd });
                } catch { /* best-effort cover upload */ }
              }
            }
            const shareResult = await shareProjectsIntoSharedFolder(dataDir, {
              workspaceId: batchResponseWorkspaceId,
              folderId: batchTargetFolderId,
              projectIds: projectIds,
              createdByUsername: username,
              ...(session?.userInfo?.displayName ? { createdByDisplayname: session.userInfo.displayName } : {}),
              ...(coverDigests.length > 0 ? { coverDigests } : {}),
            });
            if (shareResult && collabSync.requestTeamShare) {
              const principal = workspaceProjectPrincipal(batchResolvedTargetContext ?? ctx);
              for (const id of projectIds) {
                const proj = getProject(db, id);
                const cd = proj?.coverDigest ?? null;
                try { await collabSync.requestTeamShare(id, principal, cd, batchTargetFolderId); } catch { /* best-effort */ }
              }
            }
          }
        } catch { /* best-effort: sharing must not block the batch move */ }
      }

      const updatedRows = listWorkspaceProjects(db, batchResponseWorkspaceId);
      const batchResponseContext = batchResponseWorkspaceId !== ctx.workspaceId
        ? (batchResolvedTargetContext ?? ctx)
        : ctx;
      const projects = projectIds.map((id: string) => normalizeWorkspaceProjectRow(
        updatedRows.find((row: any) => row.id === id),
        batchResponseContext,
      ));
      res.json({ ok: true, projects });
    } catch (err: any) {
      if (isTeamProjectOwnerConflictError(err)) {
        return sendApiError(res, 409, 'TEAM_PROJECT_OWNER_CONFLICT', String(err));
      }
      if (err instanceof TeamProjectSyncError) {
        return sendTeamProjectSyncError(res, err);
      }
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.post('/api/workspaces/:workspaceId/projects/batch-delete', async (req, res) => {
    try {
      const ctx = await authoritativeWorkspaceProjectContext(req, res, req.params.workspaceId);
      if (!ctx) return;
      const projectIds = parseProjectIds(req.body?.projectIds);
      if (!projectIds) return sendApiError(res, 400, 'BAD_REQUEST', 'projectIds are required');
      const locations = await configuredProjectLocations();
      const rows = workspaceProjectRowsForIds(projectIds, ctx, locations);
      const summaries = projectIds.map((id: string) => {
        const row = rows.find((item: any) => item.id === id);
        return row ? normalizeWorkspaceProjectRow(row, ctx) : null;
      });
      if (summaries.some((item: any) => !item)) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      const shared = summaries.filter((item: any) => item.visibility === 'team');
      if (shared.length > 0) {
        return sendApiError(res, 403, 'PROJECT_UNSHARE_UNSUPPORTED', 'deleting shared team projects is not supported yet');
      }
      const forbidden = summaries.filter((item: any) => !item.currentUserAccess.canDelete);
      if (forbidden.length > 0) {
        return sendApiError(res, 403, 'PROJECT_BATCH_CONTAINS_FORBIDDEN_ITEMS', 'batch contains forbidden projects');
      }
      const finalProjectIds = projectIds.filter((id: string) => countWorkspaceProjectRefs(db, id) <= 1);
      // Same ordering rule as the single delete: every process this daemon
      // runs for a task must be gone before its row and directory are removed,
      // and a survivor refuses the whole batch rather than deleting part of it.
      for (const id of finalProjectIds) {
        if (!await stopTaskProcessesOrRespond(res, id, getProject(db, id)?.metadata)) return;
      }
      const deleteMany = db.transaction((ids: string[], finalIds: string[]) => {
        for (const id of ids) deleteWorkspaceProject(db, ctx.workspaceId, id);
        for (const id of finalIds) {
          if (countWorkspaceProjectRefs(db, id) === 0) dbDeleteProject(db, id);
        }
      });
      const stagedDelete = finalProjectIds.length > 0
        ? await stageProjectDirsForDelete(PROJECTS_DIR, finalProjectIds, randomId())
        : null;
      try {
        deleteMany(projectIds, finalProjectIds);
      } catch (error) {
        await stagedDelete?.rollback();
        throw error;
      }
      await stagedDelete?.commit();
      res.json({ ok: true, deletedProjectIds: projectIds });
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  function projectStatusFromRun(run: any) {
    const normalized = normalizeProjectDisplayStatus(run.status);
    // A just-finished in-memory run overrides the DB-derived status for its
    // project (it is newer), so it must carry the same incomplete signal the
    // persisted projection derives — otherwise the pill flashes "Completed" for
    // the ~30 min the run stays in memory before the DB-derived `incomplete`
    // takes over (#1247 / #1060). run.endedWithUnfinishedWork is set at finish().
    const value =
      normalized === 'succeeded' && run.endedWithUnfinishedWork ? 'incomplete' : normalized;
    return {
      value,
      updatedAt: run.updatedAt,
      runId: run.id,
    };
  }

  // Brand-extraction projects are driven by a brand lifecycle (extracting →
  // needs_input → ready / failed), not only by a chat run. When the run-derived
  // status would be `not_started` — e.g. the programmatic-first finalize ran
  // without a recorded chat run, or the daemon restarted and the in-memory run
  // aged out — fall back to the brand's own status so Home / Designs never show
  // a live brand extraction as "Not started". Run-derived status is kept
  // whenever it is meaningful (queued/running/succeeded/failed/awaiting_input).
  function brandAwareProjectStatus(project: any, status: { value: string; updatedAt?: number; runId?: string }) {
    if (status.value !== 'not_started') return status;
    const metadata = project?.metadata;
    if (metadata?.kind !== 'brand') return status;
    const brandId = typeof metadata.brandId === 'string' ? metadata.brandId : null;
    if (!brandId) return status;
    const brandMeta = readBrandMeta(BRANDS_DIR, brandId);
    if (!brandMeta) return status;
    const mapped =
      brandMeta.status === 'ready'
        ? 'succeeded'
        : brandMeta.status === 'failed'
          ? 'failed'
          : brandMeta.status === 'needs_input'
            ? 'awaiting_input'
            : 'running'; // 'extracting'
    return { ...status, value: mapped, updatedAt: status.updatedAt ?? brandMeta.updatedAt };
  }

  app.post('/api/projects', async (req, res) => {
    try {
      // Ordinary project creation is local. Capture any complete identity that
      // the Web already has for local attribution, but do not turn Workspace
      // directory availability into a Send dependency. Remote share/sync/move
      // routes retain their authoritative checks.
      const createWorkspace = {
        context: localProjectWorkspaceAttribution(req),
      };
      learnAssertedWorkspaceType(createWorkspace.context);
     const { id, name, projectLocationId, skillId, designSystemId, pendingPrompt, metadata, customInstructions, skipDiscoveryBrief } =
       req.body || {};
     const folderId =
       typeof req.body?.folderId === 'string' && req.body.folderId.trim().length > 0
         ? req.body.folderId.trim()
         : undefined;
      if (typeof id !== 'string' || !isSafeId(id)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }
      if (typeof name !== 'string' || !name.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'name required');
      }
      // baseDir is privileged: it lets a project root directly inside the
      // user's filesystem. The /api/import/folder endpoint is the only
      // path that's allowed to set it, because that's where realpath() +
      // RUNTIME_DATA_DIR reentry checks live. Block client-supplied
      // metadata.baseDir on this generic create endpoint so an attacker
      // can't smuggle e.g. /etc through here. Same rule for
      // originalBaseDir / importedFrom='folder' — only the import path
      // owns those state fields.
      if (metadata && typeof metadata === 'object') {
        if ('contextSources' in metadata) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'contextSources is daemon-owned');
        }
        if ('runtimeDependencies' in metadata) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'runtimeDependencies is daemon-owned');
        }
        if ('applicationPreviewVersion' in metadata) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'applicationPreviewVersion is daemon-owned');
        }
        if ('frontendCapabilities' in metadata) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'frontendCapabilities is daemon-owned');
        }
        if ('baseDir' in metadata) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'baseDir can only be set via POST /api/import/folder',
          );
        }
        if ('fromTrustedPicker' in metadata) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'fromTrustedPicker can only be set via POST /api/import/folder',
          );
        }
        if ('orchestratorWorkspace' in metadata) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'orchestratorWorkspace can only be set via POST /api/import/folder or POST /api/projects/:id/working-dir',
          );
        }
        // Write access to a linked directory is authority, not preference:
        // only the desktop-verified linked-dir-access route may hand it out.
        if ('linkedWritableDirs' in metadata) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'linkedWritableDirs can only be set via POST /api/projects/:id/linked-dir-access',
          );
        }
        // Reject invalid linked working directories up front (consistent with
        // PATCH /api/projects/:id) instead of silently dropping them. The
        // caller promises the agent `--add-dir` access to this folder; if the
        // path is deleted/inaccessible/a system dir, fail loudly so the client
        // can surface it rather than creating a project + auto-running a turn
        // whose linked-dir access never materialises.
        if (Array.isArray(metadata.linkedDirs)) {
          const validated = validateLinkedDirs(metadata.linkedDirs);
          if (validated.error) {
            return sendApiError(res, 400, 'INVALID_LINKED_DIR', validated.error);
          }
        }
      }
      if (customInstructions !== undefined
          && typeof customInstructions !== 'string'
          && customInstructions !== null) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'customInstructions must be a string or null');
      }
      if (typeof customInstructions === 'string' && customInstructions.length > 5000) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'customInstructions exceeds 5 000 character limit');
      }
      if (skipDiscoveryBrief !== undefined && typeof skipDiscoveryBrief !== 'boolean') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'skipDiscoveryBrief must be a boolean');
      }
      const creationWorkspaceScope = {
        workspaceId: createWorkspace.context?.workspaceId ?? null,
        workspaceMemberId: createWorkspace.context?.workspaceMemberId ?? null,
      };
      let skillCatalogScope: LocalCatalogScope | null;
      let designSystemCatalogScope: LocalCatalogScope | null;
      try {
        skillCatalogScope = parseLocalCatalogScope(
          req.body?.skillCatalogScope,
          'skillCatalogScope',
        );
        designSystemCatalogScope = parseLocalCatalogScope(
          req.body?.designSystemCatalogScope,
          'designSystemCatalogScope',
        );
      } catch (error) {
        return sendApiError(res, 400, 'BAD_REQUEST', String(error));
      }
      // A staged local resource can outlive the shell's current identity
      // snapshot while a Workspace switch is loading. Use the partition that
      // produced that exact selection for local lookup only. It does not bind
      // this local project to that Workspace or prove current membership.
      const normalizedDesignSystemId = null;
      const skillValidation = await validateProjectSkillId(
        skillId,
        skillCatalogScope ?? creationWorkspaceScope,
      );
      if (!skillValidation.ok) {
        return sendApiError(res, 400, skillValidation.code, skillValidation.message);
      }
      const normalizedSkillId = skillValidation.id;
      const requestedPluginId =
        typeof req.body?.pluginId === 'string' && req.body.pluginId.trim().length > 0
          ? req.body.pluginId.trim()
          : null;
      const requestedPluginSource =
        typeof req.body?.pluginSource === 'string' && req.body.pluginSource.trim().length > 0
          ? req.body.pluginSource.trim()
          : null;
      // Local identity resolution only. Do not compare this historical source
      // with the project's current Workspace or perform a membership request:
      // Home already reconciles staged selections against its current local
      // catalogue, and this project is local until a later share/sync/move.
      const selectedLocalPlugin = requestedPluginId && requestedPluginSource
        ? await ctx.pluginScope?.getLocalPluginBySource?.(
            requestedPluginId,
            requestedPluginSource,
          ) ?? null
        : null;
      if (requestedPluginId) {
        // Once a source is supplied, never substitute a same-id Personal or
        // other catalogue record. A missing local source is a missing plugin,
        // not a Workspace authorization verdict.
        const visiblePlugin = requestedPluginSource
          ? selectedLocalPlugin
          : ctx.pluginScope
            ? await ctx.pluginScope.getPlugin(requestedPluginId, creationWorkspaceScope)
            : getInstalledPlugin(db, requestedPluginId);
        if (!visiblePlugin) {
          return sendApiError(res, 404, 'PLUGIN_NOT_FOUND', 'plugin not found');
        }
      }
      const cid = randomId();
      const template = (metadata as ProjectMetadata | null)?.communityTemplate;
      const boundTemplate = template ? await bindTemplateConversation(RUNTIME_DATA_DIR, template, cid) : null;
      if (template != null && !boundTemplate) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid or unavailable template snapshot');
      }
      const selectedLocationId = await resolveCreateProjectLocationId(projectLocationId);
      let externalProjectDir: string | null = null;
      if (selectedLocationId !== BUILT_IN_PROJECT_LOCATION_ID) {
        const location = (await configuredProjectLocations()).find((loc: any) => loc.id === selectedLocationId);
        if (!location || location.builtIn) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'unknown project location');
        }
        if (getProject(db, id)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'project id already exists');
        }
        try {
          externalProjectDir = await createLocationProjectDir(location, id);
        } catch (err) {
          // A missing/unwritable task location is recoverable input, not a
          // daemon fault: return a stable code so the Web can keep the
          // composer draft and offer another location instead of a raw
          // filesystem error.
          if (err instanceof ProjectLocationUnavailableError) {
            return sendApiError(res, 400, err.code, err.message);
          }
          throw err;
        }
      }
      // Website Clone projects that already carry the target URL explicitly
      // skip the project-opening discovery brief: the URL *is* the brief —
      // the user asked for a reproduction, not a requirements interview, and
      // an unanswered question form just stalls the run (the agent then
      // "answers" it with conservative defaults). An explicit client-provided
      // skipDiscoveryBrief still wins in both directions.
      const webCloneUrlSkipsDiscovery =
        skipDiscoveryBrief === undefined
        && metadata && typeof metadata === 'object'
        && (metadata as { intent?: unknown }).intent === 'web-clone'
        && typeof pendingPrompt === 'string'
        && /https?:\/\/\S+/i.test(pendingPrompt);
      const localCatalogScopes = {
        ...(normalizedSkillId && skillCatalogScope ? { skill: skillCatalogScope } : {}),
        ...(normalizedDesignSystemId && designSystemCatalogScope
          ? { designSystem: designSystemCatalogScope }
          : {}),
      };
      const hasLocalCatalogScopes = Object.keys(localCatalogScopes).length > 0;
      // This metadata is daemon-owned. A caller may supply provenance through
      // the typed top-level fields, but cannot smuggle a different partition
      // inside the otherwise extensible project metadata object.
      const clientMetadata = metadata && typeof metadata === 'object'
        ? withoutVueArtifactMetadata(Object.fromEntries(
            Object.entries(metadata).filter(([key]) => (
              key !== 'localCatalogScopes'
              && key !== 'scenarioBinding'
              && key !== 'strategyBinding'
              && key !== 'exampleBinding'
              && key !== 'communityTemplate'
            )),
          ))
        : null;
      const baseProjectMetadata =
        clientMetadata
          ? {
              ...clientMetadata,
              ...(boundTemplate ? { communityTemplate: boundTemplate } : {}),
              ...(hasLocalCatalogScopes ? { localCatalogScopes } : {}),
              ...(skipDiscoveryBrief === true || webCloneUrlSkipsDiscovery
                ? { skipDiscoveryBrief: true }
                : {}),
              ...(externalProjectDir
                ? {
                    baseDir: externalProjectDir,
                    importedFrom: 'project-location',
                    projectLocationId: selectedLocationId,
                  }
                : {}),
              ...(Array.isArray(clientMetadata.linkedDirs)
                ? (() => {
                    const v = validateLinkedDirs(clientMetadata.linkedDirs);
                    return v.error ? {} : { linkedDirs: v.dirs };
                  })()
                : {}),
            }
          : skipDiscoveryBrief === true
            ? {
                skipDiscoveryBrief: true,
                ...(hasLocalCatalogScopes ? { localCatalogScopes } : {}),
                ...(externalProjectDir
                  ? {
                      baseDir: externalProjectDir,
                      importedFrom: 'project-location',
                      projectLocationId: selectedLocationId,
                    }
                  : {}),
              }
            : externalProjectDir
              ? {
                  kind: 'prototype',
                  baseDir: externalProjectDir,
                  importedFrom: 'project-location',
                  projectLocationId: selectedLocationId,
                }
              : hasLocalCatalogScopes
                ? {
                    localCatalogScopes,
                  }
                : null;
      const now = Date.now();
      const initialSessionMode = normalizeChatSessionMode(
        req.body?.conversationMode ?? req.body?.sessionMode,
      );
      const requestedAutomaticStrategyTaskProfile =
        req.body?.automaticStrategyTaskProfile === 'prototype'
        || req.body?.automaticStrategyTaskProfile === 'ppt'
        || req.body?.automaticStrategyTaskProfile === 'marketing'
        || req.body?.automaticStrategyTaskProfile === 'hyperframes'
          ? req.body.automaticStrategyTaskProfile
          : null;
      if (
        req.body?.automaticStrategyTaskProfile !== undefined
        && !requestedAutomaticStrategyTaskProfile
      ) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          'automaticStrategyTaskProfile is invalid',
        );
      }
      const explicitPlugin =
        typeof req.body?.pluginId === 'string' && req.body.pluginId.trim().length > 0
          ? true
          : typeof req.body?.appliedPluginSnapshotId === 'string'
            && req.body.appliedPluginSnapshotId.trim().length > 0;
      // An official example card picked under a task type. It is a reference,
      // not a strategy: the project keeps its automatic OD Next route and the
      // example's SKILL.md travels as a user-selected Skill at run start. It
      // therefore deliberately does NOT participate in `explicitPlugin` — the
      // whole point is to stop pinning an executable plugin.
      //
      // Fail-closed like `automaticStrategyTaskProfile` above: a present but
      // unusable reference is a 400, never a silent drop, because a dropped
      // reference produces a run that looks correct and quietly lost the
      // example the user picked.
      const rawExampleReference = req.body?.exampleReference;
      let exampleBinding: ProjectMetadata['exampleBinding'] | null = null;
      if (rawExampleReference !== undefined) {
        const exampleReference =
          rawExampleReference && typeof rawExampleReference === 'object'
          && !Array.isArray(rawExampleReference)
            ? rawExampleReference as Record<string, unknown>
            : null;
        const examplePluginId = typeof exampleReference?.pluginId === 'string'
          ? exampleReference.pluginId.trim()
          : '';
        const exampleSource = typeof exampleReference?.source === 'string'
          ? exampleReference.source.trim()
          : '';
        if (!examplePluginId || !exampleSource) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'exampleReference is invalid');
        }
        // Contradictory claims. `pluginId`/`appliedPluginSnapshotId` say "run
        // this plugin as the strategy"; `exampleReference` says "keep the
        // automatic route and carry this example as reference material". A
        // request asserting both has no single correct reading, and guessing
        // one would silently decide the route for the user.
        if (explicitPlugin) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'exampleReference cannot be combined with pluginId or appliedPluginSnapshotId',
          );
        }
        // Re-resolve server-side through the same local lookup
        // `/api/plugins/:id/apply-local` uses, then read the example's bytes
        // from the record's own path. The request body contributes an identity
        // claim only; it never contributes content.
        const resolvedExample = await ctx.pluginScope?.getLocalPluginBySource?.(
          examplePluginId,
          exampleSource,
        ) ?? null;
        const resolvedExampleRecord = resolvedExample as
          { id?: unknown; source?: unknown; fsPath?: unknown } | null;
        if (
          !resolvedExampleRecord
          || resolvedExampleRecord.id !== examplePluginId
          || resolvedExampleRecord.source !== exampleSource
          || typeof resolvedExampleRecord.fsPath !== 'string'
          || !resolvedExampleRecord.fsPath
        ) {
          return sendApiError(res, 404, 'PLUGIN_NOT_FOUND', 'example plugin not found');
        }
        try {
          exampleBinding = createProjectExampleBinding({
            pluginId: examplePluginId,
            pluginSource: exampleSource,
            manifestSourceDigest: await digestExampleSkillManifest(
              resolvedExampleRecord.fsPath,
            ),
            boundAt: now,
          });
        } catch (error) {
          if (error instanceof InvalidProjectExampleBindingError) {
            return sendApiError(res, 400, 'BAD_REQUEST', error.message);
          }
          throw error;
        }
      }
      const automaticStrategyBinding = requestedAutomaticStrategyTaskProfile
        && initialSessionMode === 'design'
        && !explicitPlugin
          ? createAutomaticProjectStrategyBinding({
              metadata: baseProjectMetadata as ProjectMetadata | null,
              taskProfile: requestedAutomaticStrategyTaskProfile,
              boundAt: now,
            })
          : null;
      if (requestedAutomaticStrategyTaskProfile && !automaticStrategyBinding) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          'automaticStrategyTaskProfile does not match this automatic Design route',
        );
      }
      let projectMetadata: (ProjectMetadata & Record<string, unknown>) | null = (automaticStrategyBinding || exampleBinding
        ? {
            ...(baseProjectMetadata ?? {}),
            ...(automaticStrategyBinding
              ? { strategyBinding: automaticStrategyBinding }
              : {}),
            ...(exampleBinding ? { exampleBinding } : {}),
          }
       : baseProjectMetadata) as (ProjectMetadata & Record<string, unknown>) | null;
      if (!externalProjectDir && (projectMetadata?.kind ?? 'prototype') === 'prototype') {
        projectMetadata = { ...projectMetadata, kind: 'prototype', applicationPreviewVersion: 1 };
      }
      const pendingProjectMetadata = markNewProjectGitWorktreePending(
        projectMetadata as Record<string, unknown>,
      );
      const resolveBody =
        explicitPlugin ? (req.body as Record<string, unknown>) : null;
      let project;
      const pluginResolutionState: {
        snapshot: ResolveSnapshotOk | null;
        failure: ResolveSnapshotError | null;
      } = { snapshot: null, failure: null };
      try {
        if (externalProjectDir) {
          await writeProjectManifest(externalProjectDir, {
            schemaVersion: 1,
            id,
            name: name.trim(),
            createdAt: now,
            updatedAt: now,
            skillId: normalizedSkillId,
            designSystemId: normalizedDesignSystemId,
          });
        }
        const registry = resolveBody
          ? await loadPluginRegistryView(
              selectedLocalPlugin
                ? localPluginRegistryScope(selectedLocalPlugin)
                : creationWorkspaceScope,
            )
          : null;
        let pluginForSnapshot = selectedLocalPlugin;
        if (requestedPluginId && requestedPluginSource) {
          // All preparation above is asynchronous. Re-resolve the exact local
          // source immediately before the synchronous SQLite transaction so a
          // reconciliation tombstone cannot leave a project/conversation or
          // snapshot behind. This is local catalogue freshness only: do not
          // turn it into a remote membership or current-Workspace gate.
          pluginForSnapshot = await ctx.pluginScope?.getLocalPluginBySource?.(
            requestedPluginId,
            requestedPluginSource,
          ) ?? null;
          if (!pluginForSnapshot) {
            if (externalProjectDir) {
              await rm(externalProjectDir, { recursive: true, force: true }).catch(() => {});
            }
            return sendApiError(res, 404, 'PLUGIN_NOT_FOUND', 'plugin not found');
          }
        }
        project = db.transaction(() => {
          let createdProject = insertProject(db, {
            id,
            name: name.trim(),
            skillId: normalizedSkillId,
            designSystemId: normalizedDesignSystemId,
            pendingPrompt: pendingPrompt || null,
            metadata: pendingProjectMetadata,
            customInstructions:
              typeof customInstructions === 'string'
                ? customInstructions
                : null,
            createdAt: now,
            updatedAt: now,
         });
         // Project, seed conversation, and workspace membership form one
         // ownership record. A binding failure must leave none of them behind.
         insertConversation(db, {
           id: cid,
           projectId: id,
           title: null,
           sessionMode: initialSessionMode,
           createdAt: now,
           updatedAt: now,
         });
         bindCreatedProjectToWorkspace(
           (input) => ensureWorkspaceProject(db, input),
           createWorkspace.context,
           id,
           now,
           folderId,
         );
         if (resolveBody && registry) {
           const resolved = resolvePluginSnapshot({
              db,
              body: resolveBody,
              projectId: id,
              conversationId: cid,
              registry,
              activeProjectDesignSystem: undefined,
             connectorProbe: buildConnectorProbe(connectorService),
             ...(pluginForSnapshot ? { plugin: pluginForSnapshot } : {}),
           });
           if (resolved && !resolved.ok) {
              pluginResolutionState.failure = resolved;
              throw new Error('explicit plugin resolution failed');
           } else {
              pluginResolutionState.snapshot = resolved;
              if (resolved) createdProject = getProject(db, id) ?? createdProject;
            }
          }
          return createdProject;
        })();
      } catch (err) {
        // External directories cannot participate in SQLite's transaction.
        // Treat their creation as a recoverable side effect and compensate on
        // any manifest or database transaction failure.
        if (externalProjectDir) {
          await rm(externalProjectDir, { recursive: true, force: true }).catch(() => {});
        }
        if (pluginResolutionState.failure) {
          return res
            .status(pluginResolutionState.failure.status)
            .json(pluginResolutionState.failure.body);
        }
        throw err;
      }
      // For "from template" projects, seed the chosen template's snapshot
      // HTML into the new project folder so the agent can Read/edit files
      // on disk (the system prompt also embeds them, but a real on-disk
      // copy lets the agent treat them as the project's working state).
      if (
        metadata &&
        typeof metadata === 'object' &&
        metadata.kind === 'template' &&
        typeof metadata.templateId === 'string'
      ) {
        const tpl = getTemplate(db, metadata.templateId);
        if (tpl && Array.isArray(tpl.files) && tpl.files.length > 0) {
          await ensureProject(PROJECTS_DIR, id, projectMetadata);
          for (const f of tpl.files) {
            if (
              !f ||
              typeof f.name !== 'string' ||
              typeof f.content !== 'string'
            ) {
              continue;
            }
            try {
              await writeProjectFile(
                PROJECTS_DIR,
                id,
                f.name,
                Buffer.from(f.content, 'utf8'),
                {},
                projectMetadata,
              );
            } catch {
              // Skip individual file failures — the template snapshot is
              // best-effort; the agent still has the embedded copy.
           }
         }
       }
     }
     // A Git-linked task owns its repository in `<task root>/.worktree`, so the
     // first conversation should not be the thing that pays for the clone.
     // Warm the worktree as soon as the task row exists. It stays off the
     // response path on purpose: creation is already durable, a failed clone
     // leaves the selection `pending`, and the first run (or the Git panel
     // pull) retries the same activation through the shared per-project queue.
    warmProjectGitWorktree(ctx, id, pendingProjectMetadata);
     // After seeding template HTML, generate a cover screenshot so the
     // new project's list card shows a preview image immediately.
     coverHelpers.triggerCoverForProjectEntry(id, { name: name.trim(), metadata: projectMetadata });
     // Auto-share project to folder recipients when the target folder (or an
     // ancestor) is shared. The HDW /folder/share-projects endpoint walks
     // the folder_shares ancestor chain server-side, so we only need to
     // supply the folder id and project id. Best-effort: sharing failures
     // must never block project creation.
     if (folderId) {
       // The project, its conversation and the workspace binding are already
       // durable. Sharing talks to remote HDW services and can be slow or
       // unavailable, so run it off the response path: creation returns as
       // soon as the local record exists, and a share failure is logged
       // instead of failing an already-successful create.
       void (async () => {
         try {
           const dataDir = RUNTIME_DATA_DIR;
           const { readSsoConfigFile } = await import('../../http/hik_logins/hicoo.js');
           const session = readSsoConfigFile(dataDir);
           const username = session?.username?.trim() ?? '';
           if (username) {
             const { uploadHdwCommunityBlob, shareProjectsIntoSharedFolder } = await import('../../http/hdw.js');
             const coverDigests = [];
             const proj = getProject(db, id);
             const cd = proj?.coverDigest ?? null;
             if (cd) {
               try {
                 const coverPath = await resolveReadableProjectCoverPath(
                   PROJECTS_DIR,
                   id,
                   proj?.metadata,
                 );
                 if (!coverPath) throw new Error('project cover is missing');
                 await uploadHdwCommunityBlob(coverPath, dataDir);
                 coverDigests.push({ project_id: id, cover_digest: cd });
               } catch { /* best-effort cover upload */ }
             }
             const wsId = createWorkspace.context?.workspaceId ?? '';
             if (wsId) {
               const shareResult = await shareProjectsIntoSharedFolder(dataDir, {
                 workspaceId: wsId,
                 folderId,
                 projectIds: [id],
                 createdByUsername: username,
                 ...(session?.userInfo?.displayName ? { createdByDisplayname: session.userInfo.displayName } : {}),
                 ...(coverDigests.length > 0 ? { coverDigests } : {}),
               });
               if (shareResult && collabSync.requestTeamShare) {
                 const principal = createWorkspace.context ? workspaceProjectPrincipal(createWorkspace.context as any) : null;
                 try { await collabSync.requestTeamShare(id, principal ?? undefined, cd, folderId); } catch { /* best-effort */ }
               }
             }
           }
        } catch (err) {
          console.warn(`[od] folder share after project create failed for ${id}:`, err);
        }
       })();
     }
     /** @type {import('@open-design/contracts').CreateProjectResponse} */
     const createdProject = pluginResolutionState.snapshot
        ? getProject(db, id) ?? project
        : project;
      const body = {
        // The binding above is part of the same transaction as the project and
        // seed conversation. Return that authority immediately so the Web can
        // scope its very first conversation/file reads without waiting for a
        // later list/detail round trip. Headerless legacy creates remain
        // explicitly unbound and therefore keep the original payload shape.
        project: createWorkspace.context
          ? { ...createdProject, workspaceId: createWorkspace.context.workspaceId }
          : createdProject,
        conversationId: cid,
        ...(pluginResolutionState.snapshot
          ? { appliedPluginSnapshotId: pluginResolutionState.snapshot.snapshotId }
          : {}),
      };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.post('/api/projects/:id/scenario/restore-automatic', async (req, res) => {
    const project = getProject(db, req.params.id);
    if (!project) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
    }
    if (!await enforceWorkspaceProjectMutation(
      req,
      res,
      sendApiError,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      db,
      project.id,
      'rename',
    )) return;

    const request = req.body as Partial<RestoreProjectAutomaticScenarioRequest> | null;
    if (!request || !Object.prototype.hasOwnProperty.call(request, 'expectedCurrentSnapshotId')) {
      return sendApiError(
        res,
        400,
        'BAD_REQUEST',
        'expectedCurrentSnapshotId is required',
      );
    }
    if (
      request.expectedCurrentSnapshotId !== null
      && typeof request.expectedCurrentSnapshotId !== 'string'
    ) {
      return sendApiError(
        res,
        400,
        'BAD_REQUEST',
        'expectedCurrentSnapshotId must be a string or null',
      );
    }
    const currentSnapshotId = project.appliedPluginSnapshotId ?? null;
    if (request.expectedCurrentSnapshotId !== currentSnapshotId) {
      return sendApiError(
        res,
        409,
        'PROJECT_SCENARIO_CONFLICT',
        'project scenario changed; refresh before restoring the automatic scenario',
      );
    }

    const automaticStrategyTaskProfile = automaticStrategyTaskProfileForProjectMetadata(
      project.metadata,
    );
    if (automaticStrategyTaskProfile) {
      const currentStrategyBinding = readVerifiedProjectStrategyBinding(project.metadata);
      const strategyBinding = createAutomaticProjectStrategyBinding({
        metadata: project.metadata,
        taskProfile: automaticStrategyTaskProfile,
      });
      if (!strategyBinding) {
        return sendApiError(
          res,
          409,
          'DEFAULT_SCENARIO_UNAVAILABLE',
          'no automatic strategy route is available for this project',
        );
      }
      if (
        currentSnapshotId === null
        && currentStrategyBinding?.taskProfile === automaticStrategyTaskProfile
        && !project.metadata?.scenarioBinding
      ) {
        const body: RestoreProjectAutomaticScenarioResponse = {
          project,
          strategyBinding: currentStrategyBinding,
          changed: false,
        };
        return res.json(body);
      }

      const restored = db.transaction(() => {
        if (currentSnapshotId) {
          restoreProjectSnapshotLink(db, project.id, currentSnapshotId, null);
        }
        const metadata: ProjectMetadata = {
          ...(project.metadata ?? { kind: 'prototype' }),
          strategyBinding,
        };
        delete metadata.scenarioBinding;
        return updateProject(db, project.id, { metadata });
      })();
      if (!restored) {
        return sendApiError(
          res,
          409,
          'DEFAULT_SCENARIO_RESTORE_FAILED',
          'automatic strategy restoration failed',
        );
      }
      const body: RestoreProjectAutomaticScenarioResponse = {
        project: restored,
        strategyBinding,
        changed: true,
      };
      return res.json(body);
    }

    const defaultPluginId: string | null = null;
    if (!defaultPluginId) {
      return sendApiError(
        res,
        409,
        'DEFAULT_SCENARIO_UNAVAILABLE',
        'no installed automatic scenario is available for this project',
      );
    }
    const taskProfile = automaticScenarioTaskProfile({
      metadata: project.metadata,
      pluginId: defaultPluginId,
    });
    const currentBinding = readVerifiedProjectScenarioBinding(db, {
      projectId: project.id,
      appliedPluginSnapshotId: currentSnapshotId,
      metadata: project.metadata,
    });
    if (
      currentBinding?.provenance === 'automatic_default'
      && currentBinding.snapshotId === currentSnapshotId
      && currentBinding.pluginId === defaultPluginId
      && (currentBinding.taskProfile ?? null) === taskProfile
    ) {
      const body: RestoreProjectAutomaticScenarioResponse = {
        project,
        scenarioBinding: currentBinding,
        changed: false,
      };
      return res.json(body);
    }

    const workspaceProject = getWorkspaceProjectByProjectId(db, project.id);
    const registry = await ctx.pluginScope?.loadRegistry({
      workspaceId: workspaceProject?.workspaceId == null
        ? null
        : String(workspaceProject.workspaceId),
      workspaceMemberId: typeof workspaceProject?.createdByWorkspaceMemberId === 'string'
        ? workspaceProject.createdByWorkspaceMemberId
        : null,
    });
    if (!registry) {
      return sendApiError(res, 503, 'PLUGIN_REGISTRY_UNAVAILABLE', 'plugin registry unavailable');
    }
    const conversationId = getFirstProjectConversation(db, project.id)?.id ?? null;
    const restore = db.transaction(():
      | { ok: true; resolved: ResolveSnapshotOk; project: NonNullable<ReturnType<typeof getProject>> }
      | { ok: false; failure: ResolveSnapshotError | null } => {
      const resolved = resolvePluginSnapshot({
        db,
        body: { pluginId: defaultPluginId },
        projectId: project.id,
        conversationId,
        registry,
        connectorProbe: buildConnectorProbe(connectorService),
        projectBinding: {
          provenance: 'automatic_default',
          taskProfile,
        },
      });
      if (!resolved || !resolved.ok) {
        return { ok: false, failure: resolved && !resolved.ok ? resolved : null };
      }
      const updated = getProject(db, project.id);
      if (!updated?.metadata?.scenarioBinding) {
        throw new Error('automatic scenario binding was not persisted');
      }
      return { ok: true, resolved, project: updated };
    });
    try {
      const outcome = restore();
      if (!outcome.ok) {
        if (outcome.failure) {
          return res.status(outcome.failure.status).json(outcome.failure.body);
        }
        return sendApiError(
          res,
          409,
          'DEFAULT_SCENARIO_RESTORE_FAILED',
          'automatic scenario restoration failed',
        );
      }
      const body: RestoreProjectAutomaticScenarioResponse = {
        project: outcome.project,
        scenarioBinding: outcome.project.metadata!.scenarioBinding!,
        changed: outcome.resolved.snapshotId !== currentSnapshotId,
      };
      return res.json(body);
    } catch (error) {
      console.warn('[projects] automatic scenario restore failed', error);
      return sendApiError(
        res,
        409,
        'DEFAULT_SCENARIO_RESTORE_FAILED',
        'automatic scenario restoration failed; the existing project pin was preserved',
      );
    }
  });

  app.post('/api/projects/:id/duplicate', async (req, res) => {
    let sourceProject = getProject(db, req.params.id);
    try {
      const createHome = await resolveCreatedProjectHome(req);
      const sourceBinding = getWorkspaceProjectByProjectId(db, req.params.id);
      // Team catalog rows can reach the UI before this daemon has pulled the
      // source files. Copy is a read-plus-create operation, so any active
      // non-guest team member may first materialize the source and then create
      // the duplicate in the request workspace. Without this, another
      // creator's unopened project failed with PROJECT_MATERIALIZATION_PENDING
      // even though its card correctly advertised Copy.
      if (
        createHome?.workspaceType === 'team'
        && (
          !sourceProject
          || isUnmaterializedSharedPlaceholder(sourceProject)
          || (sourceBinding && sourceBinding.workspaceId !== createHome.workspaceId)
        )
      ) {
        const sourceCtx = await authoritativeWorkspaceProjectContext(
          req,
          res,
          createHome.workspaceId,
        );
        if (!sourceCtx) return;
        const materialization = await prepareTeamCatalogProject(req.params.id, sourceCtx, 'copy');
        if (materialization === 'denied') {
          return sendApiError(
            res,
            403,
            'WORKSPACE_PROJECT_PERMISSION_DENIED',
            'project copy forbidden',
          );
        }
        if (materialization === 'unavailable') {
          return sendApiError(
            res,
            503,
            'UPSTREAM_UNAVAILABLE',
            'team project content is temporarily unavailable',
            { retryable: true },
          );
        }
        sourceProject = getProject(db, req.params.id);
      }
      const locations = await configuredProjectLocations();
      if (!sourceProject || !projectVisibleForLocations(sourceProject, locations)) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      // recvqbhor3pai2: a project this daemon has never bound anywhere (e.g.
      // a copy left unbound by an earlier headerless duplicate — see
      // `bindDuplicateIntoRequestWorkspace`'s doc comment) must not be
      // permanently un-duplicatable the moment a real, authenticated request
      // finally comes in for it. Claim it into the caller's own workspace
      // first, exactly like this same route already does for the COPY it is
      // about to create.
      reconcileUnboundProjectBeforeMutation(req, sourceProject.id, createHome);
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        sourceProject.id,
        'duplicateProject',
      )) return;
      if (isDesignSystemLikeProject(sourceProject)) {
        return sendApiError(
          res,
          400,
          'PROJECT_ALREADY_DESIGN_SYSTEM',
          'project is already a design-system workspace',
        );
      }
      const requestedVisibility = req.body?.visibility;
      if (
        requestedVisibility !== undefined
        && requestedVisibility !== 'personal'
        && requestedVisibility !== 'team'
      ) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid duplicate visibility');
      }
      const targetFolderId = req.body?.targetFolderId;
      if (
        targetFolderId !== undefined
        && targetFolderId !== null
        && typeof targetFolderId !== 'string'
      ) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid duplicate target folder');
      }
      let teamPublishContext: WorkspaceProjectContext | null = null;
      if (requestedVisibility === 'team') {
        if (!createHome || createHome.workspaceType !== 'team') {
          return sendApiError(
            res,
            403,
            'WORKSPACE_PROJECT_SHARE_DENIED',
            'project copy into the Team space is not allowed',
          );
        }
        teamPublishContext = await verifiedWorkspaceProjectContext(req);
        if (
          !teamPublishContext
          || teamPublishContext.workspaceId !== createHome.workspaceId
          || teamPublishContext.workspaceType !== 'team'
          || !teamPublishContext.canShareProjects
        ) {
          return sendApiError(
            res,
            403,
            'WORKSPACE_PROJECT_SHARE_DENIED',
            'project copy into the Team space is not allowed',
          );
        }
      }

      const targetProjectId = randomId();
      const targetName = normalizeProjectDuplicateName(req.body?.name, sourceProject);
      const metadata = cloneProjectMetadataForDuplicate(sourceProject);
      // The source is read through the managed shape, so a source that never
      // synced still contributes every file it owns.
      const sourceReadMetadata = sourceMetadataForCopyRead(sourceProject);
      let insertedProject = false;
      try {
        const targetDir = await ensureProject(PROJECTS_DIR, targetProjectId, metadata);
        await copySourceTaskDependencies(sourceProject, targetDir);
        const sourceFiles = await listFiles(PROJECTS_DIR, sourceProject.id, {
          metadata: sourceReadMetadata,
        });
        const selectedSourceFiles = selectProjectFilesForDuplicate(
          sourceFiles,
          sourceProject.metadata,
        );
        const copiedFiles: string[] = [];
        for (const file of selectedSourceFiles) {
          if (!file?.name || typeof file.name !== 'string') continue;
          const sourceFile = await readProjectFile(
            PROJECTS_DIR,
            sourceProject.id,
            file.name,
            sourceReadMetadata,
          );
          await writeProjectFile(
            PROJECTS_DIR,
            targetProjectId,
            sourceFile.name,
            sourceFile.buffer,
            {
              overwrite: true,
              ...(sourceFile.artifactManifest ? { artifactManifest: sourceFile.artifactManifest } : {}),
            },
            metadata,
          );
          copiedFiles.push(sourceFile.name);
        }
        if (!shouldDuplicateVueGitArtifactsOnly(sourceProject.metadata)) {
          await copyPreparedApplicationBuilds(resolveProjectDir(PROJECTS_DIR, sourceProject.id, sourceReadMetadata),
            resolveProjectDir(PROJECTS_DIR, targetProjectId, metadata), sourceFiles, sourceProject.metadata,
            await enforceLocalProjectDataPlaneRequest({ req, projectId: sourceProject.id,
              options: { mode: 'write', capability: 'writeFiles' }, db,
              getWorkspaceProject, getWorkspaceProjectByProjectId }));
        }

        const { digest: coverDigest, availableOnHdw } = await copySourceCover(
          sourceProject,
          targetProjectId,
          metadata,
        );
        const now = Date.now();
        const project = insertProject(db, {
          id: targetProjectId,
          name: targetName,
          skillId: sourceProject.skillId ?? null,
          designSystemId: sourceProject.designSystemId ?? null,
          pendingPrompt: null,
          metadata,
          customInstructions: sourceProject.customInstructions ?? null,
          coverDigest,
          createdAt: now,
          updatedAt: now,
        });
        insertedProject = true;
        // Every copied file was written straight into `.worktree`, so the copy
        // owns the managed directory shape already. It owes its repository to
        // the first task entry or run, which clones it around these files.
        const copiedProject = getProject(db, targetProjectId) ?? project;
        bindDuplicateIntoRequestWorkspace(createHome, targetProjectId, now, {
          visibility: requestedVisibility === 'team' ? 'team' : 'personal',
          syncState: requestedVisibility === 'team' ? 'pending_upload' : 'local_only',
          ...(targetFolderId !== undefined ? { folderId: targetFolderId } : {}),
        });
        const conversationId = randomId();
        insertConversation(db, {
          id: conversationId,
          projectId: targetProjectId,
          title: null,
          sessionMode: 'design',
          createdAt: now,
          updatedAt: now,
        });
        try {
          const tabs = listTabs(db, sourceProject.id);
          setTabs(db, targetProjectId, withoutDevelopmentPreviewTab(tabs));
        } catch {
          // Open-tabs state is convenience metadata; file duplication succeeds
          // without it.
        }
        if (requestedVisibility === 'team' && teamPublishContext) {
          try {
            if (coverDigest && !availableOnHdw && hdwCloudClient) {
              const { uploadHdwCommunityBlob } = await import('../../http/hdw.js');
              const uploaded = await uploadHdwCommunityBlob(
                resolveProjectCoverWritePath(PROJECTS_DIR, targetProjectId, metadata),
                RUNTIME_DATA_DIR,
              );
              if (!uploaded) throw new Error('Copied task cover could not be published');
            }
            const published = await collabSync.requestTeamShare(
              targetProjectId,
              workspaceProjectPrincipal(teamPublishContext),
              coverDigest,
              targetFolderId ?? null,
            );
            if (published.version == null) {
              throw new Error('Team publish returned no version');
            }
            bindDuplicateIntoRequestWorkspace(createHome, targetProjectId, now, {
              visibility: 'team',
              syncState: 'synced',
              ...(targetFolderId !== undefined ? { folderId: targetFolderId } : {}),
            });
          } catch (error) {
            console.warn('[projects] failed to publish duplicated Team project; keeping local copy', error);
            bindDuplicateIntoRequestWorkspace(createHome, targetProjectId, now, {
              visibility: 'personal',
              syncState: 'sync_failed',
              ...(targetFolderId !== undefined ? { folderId: targetFolderId } : {}),
            });
          }
        }
        if (targetFolderId !== undefined && createHome) {
          setProjectFolder(db, createHome.workspaceId, targetProjectId, targetFolderId);
        }
        const finalBinding = createHome
          ? getWorkspaceProject(db, createHome.workspaceId, targetProjectId)
          : null;
       /** @type {import('@open-design/contracts').DuplicateProjectResponse} */
       const body = {
         project: createHome
            ? {
                ...copiedProject,
                workspaceId: createHome.workspaceId,
                ...(finalBinding?.visibility
                  ? { workspaceVisibility: finalBinding.visibility }
                  : {}),
              }
            : copiedProject,
          conversationId,
          copiedFiles,
        };
        res.json(body);
      } catch (err) {
        if (insertedProject) dbDeleteProject(db, targetProjectId);
        await removeProjectDir(PROJECTS_DIR, targetProjectId).catch(() => {});
        throw err;
      }
    } catch (err: any) {
      if (err instanceof CreatedProjectWorkspaceResolutionError) {
        return sendApiError(
          res,
          err.status,
          err.code,
          err.message,
          err.retryable ? { retryable: true } : {},
        );
      }
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      sendApiError(
        res,
        400,
        err instanceof TaskDependencyError ? err.code : 'BAD_REQUEST',
        err instanceof TaskDependencyError ? err.message : String(err),
      );
    }
  });
  // Copy a team-shared project into the caller's personal workspace. Unlike
  // /duplicate, this route does NOT require the caller to be the project
  // creator — any active member of the source team workspace may copy a
  // team project to their own personal space. The source project stays in
  // the team workspace untouched; only a new personal copy is created.
  app.post('/api/workspaces/:workspaceId/projects/:projectId/copy-to-personal', async (req, res) => {
    let sourceProject = getProject(db, req.params.projectId);
    try {
      // A Shared-with-me recipient is not a member of the owner's workspace.
      // Resolve the recipient's share record before materialization so copying
      // can work directly from the collection, even before the project has ever
      // been opened/pulled on this device.
      let sharedRecipientAccess: {
        workspaceId: string;
        resourceTeamId: string;
        viewerMemberId: string;
        ownerMemberId: string;
        coverDigest?: string | null;
      } | null = null;
      try {
        sharedRecipientAccess =
          await collabSync.resolveShareAccess?.(req.params.projectId, req) ?? null;
      } catch {
        // Fall through to ordinary workspace-member authorization.
      }

      // If the source team project has never been pulled locally (no local
      // record, or only an unmaterialized shared placeholder), materialize it
      // using either the verified share record or the ordinary team context.
      if (!sourceProject || isUnmaterializedSharedPlaceholder(sourceProject)) {
        if (sharedRecipientAccess) {
          if (!collabSync.materializeTeamProject) {
            return sendApiError(
              res,
              503,
              'UPSTREAM_UNAVAILABLE',
              'team project content is temporarily unavailable',
              { retryable: true },
            );
          }
          try {
            await collabSync.materializeTeamProject(
              req.params.projectId,
              {
                teamId: sharedRecipientAccess.resourceTeamId,
                memberId: sharedRecipientAccess.ownerMemberId,
                role: 'member',
                lifecycleState: 'active',
              },
            );
          } catch {
            return sendApiError(
              res,
              503,
              'UPSTREAM_UNAVAILABLE',
              'team project content is temporarily unavailable',
              { retryable: true },
            );
          }
          sourceProject = getProject(db, req.params.projectId);
          if (!sourceProject || isUnmaterializedSharedPlaceholder(sourceProject)) {
            return sendApiError(
              res,
              503,
              'UPSTREAM_UNAVAILABLE',
              'team project content is temporarily unavailable',
              { retryable: true },
            );
          }
        } else {
          const sourceCtx = await authoritativeWorkspaceProjectContext(
            req,
            res,
            req.params.workspaceId,
          );
          if (!sourceCtx) return;
          const materialization = await materializeTeamProjectForCopy(
            req.params.projectId,
            sourceCtx,
          );
          if (materialization === 'denied') {
            return sendApiError(res, 403, 'WORKSPACE_PROJECT_PERMISSION_DENIED', 'project copy forbidden');
          }
          if (materialization === 'unavailable') {
            return sendApiError(
              res,
              503,
              'UPSTREAM_UNAVAILABLE',
              'team project content is temporarily unavailable',
              { retryable: true },
            );
          }
          // materialization === 'missing' falls through to the 404 below.
          sourceProject = getProject(db, req.params.projectId);
        }
      }
      const locations = await configuredProjectLocations();
      if (!sourceProject || !projectVisibleForLocations(sourceProject, locations)) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      // Copy only needs source READ authority. A verified Shared-with-me record
      // is already sufficient; ordinary team members use the existing read
      // authorization path. The source project's record is never mutated here;
      // copying never materializes or repairs the source's worktree.
      if (!sharedRecipientAccess && !await authorizeProjectReadWithShare(req, res, sourceProject.id)) return;
      if (isDesignSystemLikeProject(sourceProject)) {
        return sendApiError(
          res,
          400,
          'PROJECT_ALREADY_DESIGN_SYSTEM',
          'project is already a design-system workspace',
        );
      }
      // Resolve the caller's personal (default-team) workspace from the
      // directory. The personal workspace is a different workspace from the
      // source team, with a different member ID.
      const personalIdentity = await resolveTargetWorkspaceIdentity();
      if (!personalIdentity) {
        return sendApiError(
          res,
          403,
          'WORKSPACE_ACCESS_DENIED',
          'could not resolve a personal workspace for the current user',
        );
      }
      const targetFolderId: string | null =
        typeof req.body?.targetFolderId === 'string' && req.body.targetFolderId.trim()
          ? req.body.targetFolderId.trim()
          : null;

      const targetProjectId = randomId();
      const targetName = normalizeProjectDuplicateName(req.body?.name, sourceProject);
      const metadata = cloneProjectMetadataForDuplicate(sourceProject);
      // The source is read through the managed shape, so a source that never
      // synced still contributes every file it owns.
      const sourceReadMetadata = sourceMetadataForCopyRead(sourceProject);
      let insertedProject = false;
      try {
        const targetDir = await ensureProject(PROJECTS_DIR, targetProjectId, metadata);
        await copySourceTaskDependencies(sourceProject, targetDir);
        const sourceFiles = await listFiles(PROJECTS_DIR, sourceProject.id, {
          metadata: sourceReadMetadata,
        });
        const selectedSourceFiles = selectProjectFilesForDuplicate(
          sourceFiles,
          sourceProject.metadata,
        );
        const copiedFiles: string[] = [];
        for (const file of selectedSourceFiles) {
          if (!file?.name || typeof file.name !== 'string') continue;
          const sourceFile = await readProjectFile(
            PROJECTS_DIR,
            sourceProject.id,
            file.name,
            sourceReadMetadata,
          );
          await writeProjectFile(
            PROJECTS_DIR,
            targetProjectId,
            sourceFile.name,
            sourceFile.buffer,
            {
              overwrite: true,
              ...(sourceFile.artifactManifest ? { artifactManifest: sourceFile.artifactManifest } : {}),
            },
            metadata,
          );
          copiedFiles.push(sourceFile.name);
        }
        if (!shouldDuplicateVueGitArtifactsOnly(sourceProject.metadata)) {
          await copyPreparedApplicationBuilds(resolveProjectDir(PROJECTS_DIR, sourceProject.id, sourceReadMetadata),
            resolveProjectDir(PROJECTS_DIR, targetProjectId, metadata), sourceFiles, sourceProject.metadata,
            await enforceLocalProjectDataPlaneRequest({ req, projectId: sourceProject.id,
              options: { mode: 'write', capability: 'writeFiles' }, db,
              getWorkspaceProject, getWorkspaceProjectByProjectId }));
        }

        const { digest: coverDigest } = await copySourceCover(
          sourceProject,
          targetProjectId,
          metadata,
          sharedRecipientAccess?.coverDigest,
        );
        const now = Date.now();
        const project = insertProject(db, {
          id: targetProjectId,
          name: targetName,
          skillId: sourceProject.skillId ?? null,
          designSystemId: sourceProject.designSystemId ?? null,
          pendingPrompt: null,
          metadata,
          customInstructions: sourceProject.customInstructions ?? null,
          coverDigest,
          createdAt: now,
          updatedAt: now,
        });
        insertedProject = true;
        // Every copied file was written straight into `.worktree`, so the copy
        // owns the managed directory shape already. It owes its repository to
        // the first task entry or run, which clones it around these files.
        const copiedProject = getProject(db, targetProjectId) ?? project;
        // Bind the copy into the caller's personal workspace, not the
        // source team workspace. The personal workspace member ID is the
        // caller's own identity in that workspace.
        ensureWorkspaceProject(db, {
          projectId: targetProjectId,
          workspaceId: personalIdentity.workspaceId,
          visibility: 'personal',
          resourceState: 'active',
          createdByWorkspaceMemberId: personalIdentity.workspaceMemberId,
          updatedByWorkspaceMemberId: personalIdentity.workspaceMemberId,
          syncState: 'local_only',
          resourceHubResourceId: null,
          cloudTombstonedAt: null,
          createdAt: now,
          updatedAt: now,
          ...(targetFolderId ? { folderId: targetFolderId } : {}),
        });
        const conversationId = randomId();
        insertConversation(db, {
          id: conversationId,
          projectId: targetProjectId,
          title: null,
          sessionMode: 'design',
          createdAt: now,
          updatedAt: now,
        });
        try {
          const tabs = listTabs(db, sourceProject.id);
          setTabs(db, targetProjectId, withoutDevelopmentPreviewTab(tabs));
        } catch {
          // Open-tabs state is convenience metadata; file duplication succeeds
          // without it.
        }
       // Auto-share project to folder recipients when the target folder (or
      // ancestor) is shared. Best-effort: sharing failures must never
      // block the copy-to-personal operation.
       if (targetFolderId) {
        try {
         const dataDir = RUNTIME_DATA_DIR;
         const { readSsoConfigFile } = await import('../../http/hik_logins/hicoo.js');
         const session = readSsoConfigFile(dataDir);
         const username = session?.username?.trim() ?? '';
         if (username) {
           const { uploadHdwCommunityBlob, shareProjectsIntoSharedFolder } = await import('../../http/hdw.js');
           const coverDigests = [];
           const proj = getProject(db, targetProjectId);
           const cd = proj?.coverDigest ?? null;
           if (cd) {
             try {
            const coverPath = await resolveReadableProjectCoverPath(
              PROJECTS_DIR,
              targetProjectId,
              proj?.metadata,
            );
            if (!coverPath) throw new Error('project cover is missing');
            await uploadHdwCommunityBlob(coverPath, dataDir);
            coverDigests.push({ project_id: targetProjectId, cover_digest: cd });
           } catch { /* best-effort cover upload */ }
         }
         const shareResult = await shareProjectsIntoSharedFolder(dataDir, {
           workspaceId: personalIdentity.workspaceId,
           folderId: targetFolderId,
           projectIds: [targetProjectId],
           createdByUsername: username,
           ...(session?.userInfo?.displayName ? { createdByDisplayname: session.userInfo.displayName } : {}),
           ...(coverDigests.length > 0 ? { coverDigests } : {}),
         });
         if (shareResult && collabSync.requestTeamShare) {	
           try { await collabSync.requestTeamShare(targetProjectId, undefined, cd, targetFolderId); } catch { /* best-effort */ }
         }
        }
       } catch { /* best-effort: sharing must not block the copy */ }
      }

       /** @type {import('@open-design/contracts').DuplicateProjectResponse} */
        const body = {
          project: { ...copiedProject, workspaceId: personalIdentity.workspaceId },
          conversationId,
          copiedFiles,
        };
        res.json(body);
      } catch (err) {
        if (insertedProject) dbDeleteProject(db, targetProjectId);
        await removeProjectDir(PROJECTS_DIR, targetProjectId).catch(() => {});
        throw err;
      }
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      sendApiError(
        res,
        400,
        err instanceof TaskDependencyError ? err.code : 'BAD_REQUEST',
        err instanceof TaskDependencyError ? err.message : String(err),
      );
    }
  });

  app.post('/api/projects/:id/git/check', async (req, res) => {
    const project = getProject(db, req.params.id);
    if (!project || !projectVisibleForLocations(project, await configuredProjectLocations())) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    }
    if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
    const selection = project.metadata?.defaultGitBranch;
    if (!selection) return sendApiError(res, 400, 'GIT_WORKSPACE_NOT_ACTIVE', 'No Git branch selected');
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const result = await checkProjectGitConnection(
      selection.repositoryUrl.trim(), selection.branch.trim(), controller.signal,
    );
    if (result.status === 'connected' && !controller.signal.aborted) {
      warmProjectGitWorktree(ctx, project.id, project.metadata, () =>
        authorizeProjectRequest(req, res, project.id, { mode: 'write', capability: 'writeFiles', silent: true }), true);
    }
    if (!controller.signal.aborted) res.json(result);
  });

  app.get('/api/projects/:id', async (req, res) => {
    const project = getProject(db, req.params.id);
    const locations = await configuredProjectLocations();
    if (!project || !projectVisibleForLocations(project, locations))
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    const ensureDir = req.query.ensureDir === '1' || req.query.ensureDir === 'true';
    const claimed = workspaceProjectContextFromRequest(req);
    const existingBinding = getWorkspaceProjectByProjectId(db, project.id);
    let referenceAuthorized = false;
    if (
      ensureDir
      && claimed && claimed !== 'missing'
      && existingBinding?.workspaceId
      && existingBinding.workspaceId !== claimed.workspaceId
      && ctx.verifyWorkspaceRequestAuthority
      && !ctx.isProjectRevoked?.(project.id)
    ) {
      // The reference picker reads the cloud catalog, which can already name
      // a transferred task's new home while this daemon still holds the old
      // binding. Validate this reference against the verified catalog owner.
      const verified = await authoritativeWorkspaceProjectContext(req, res, claimed.workspaceId);
      if (!verified) return;
      if (verified.workspaceType === 'team') {
        const reconciliation = await reconcileCatalogProjectBinding(project.id, verified, 'reference');
        referenceAuthorized = reconciliation === 'reference-authorized';
        if (reconciliation === 'unavailable') {
          return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'task reference authority is temporarily unavailable');
        }
        if (reconciliation === 'denied') {
          return sendApiError(res, 403, 'WORKSPACE_PROJECT_PERMISSION_DENIED', 'workspace project read is not allowed');
        }
      }
    }
    if (!referenceAuthorized && !await authorizeProjectReadWithShare(req, res, project.id)) return;
    // Entering a task settles the managed worktree it still owes — a copy that
    // was never synced, or one whose files were stranded beside `.worktree` —
    // instead of waiting for the first run.
    warmProjectGitWorktree(ctx, project.id, project.metadata, () =>
      authorizeProjectRequest(req, res, project.id, { mode: 'write', capability: 'writeFiles', silent: true }));
    // When a caller is about to *reference* this project (add it as read-only
    // context for another run), materialize its managed folder first so the
    // reference resolves to a real directory. See ensureReferencedProjectDir.
    if (ensureDir) {
      try {
        await ensureReferencedProjectDir(PROJECTS_DIR, project, ensureProject);
      } catch (err: any) {
        return sendApiError(
          res,
          500,
          'PROJECT_DIR_MATERIALIZATION_FAILED',
          String(err?.message || err),
        );
      }
    }
    const resolvedDir = projectDetailResolvedDir(PROJECTS_DIR, project, resolveProjectDir);
    const binding = getWorkspaceProjectByProjectId(db, project.id);
    let folderId =
      typeof binding?.folderId === 'string' && binding.folderId.trim()
        ? binding.folderId.trim()
        : null;

    // The HDW team-project row is authoritative for a team's business-folder
    // assignment. Older local workspace bindings can predate folder support
    // (or miss a later cloud move), leaving folder_id null/stale and causing
    // the web header to fall back to the team name. Reconcile it on detail
    // reads so direct/deep links also render the real parent folder without
    // depending on the workspace catalog having been opened first.
   const bindingWorkspaceId =
     typeof binding?.workspaceId === 'string' ? binding.workspaceId.trim() : '';
   let remoteOwnerDisplayName: string | null = null;
   let remoteOwnerMemberId: string | null = null;
   if (
     bindingWorkspaceId
     && binding?.visibility === 'team'
     && hdwCloudClient?.getTeamProject
    ) {
      try {
        const remoteProject = await hdwCloudClient.getTeamProject(
          bindingWorkspaceId,
          project.id,
        );
        const hasRemoteFolder = remoteProject != null && (
          Object.prototype.hasOwnProperty.call(remoteProject, 'folderId')
          || Object.prototype.hasOwnProperty.call(remoteProject, 'folder_id')
        );
        const home = hasRemoteFolder
          ? await resolveTargetWorkspaceIdentity(bindingWorkspaceId) : null;
        // A published Personal project keeps its local organization independent
        // of the folder shown to cloud recipients.
        if (hasRemoteFolder && remoteProject && !(home && isPersonalProjectWorkspace(home.context))) {
          const remoteFolderValue = remoteProject.folderId ?? remoteProject.folder_id ?? null;
          const remoteFolderId =
            typeof remoteFolderValue === 'string' && remoteFolderValue.trim()
              ? remoteFolderValue.trim()
              : null;
          if (remoteFolderId !== folderId) {
            setProjectFolder(db, bindingWorkspaceId, project.id, remoteFolderId);
          }
         folderId = remoteFolderId;
       }
       if (remoteProject) {
         if (typeof remoteProject.ownerDisplayName === 'string' && remoteProject.ownerDisplayName.trim()) {
           remoteOwnerDisplayName = remoteProject.ownerDisplayName.trim();
         }
         if (typeof remoteProject.ownerMemberId === 'string' && remoteProject.ownerMemberId.trim()) {
           remoteOwnerMemberId = remoteProject.ownerMemberId.trim();
         }
       }
     } catch {
       // Project detail must remain available during a transient HDW outage;
        // the last locally known assignment is the safe fallback.
      }
    }
    /** @type {import('@open-design/contracts').ProjectResponse} */
   const body = {
     project: {
       ...project,
       workspaceId:
         typeof binding?.workspaceId === 'string' && binding.workspaceId.trim()
           ? binding.workspaceId.trim()
           : null,
       uedroReviewId: binding?.uedroReviewId ?? null,
       ...(remoteOwnerDisplayName ? { ownerDisplayName: remoteOwnerDisplayName } : {}),
       ...(remoteOwnerMemberId ? { createdByWorkspaceMemberId: remoteOwnerMemberId } : {}),
     },
     resolvedDir,
     folderId,
   };
    res.json(body);
  });

  app.get('/api/projects/:id/workspace-scope', async (req, res) => {
    const project = getProject(db, req.params.id);
    const locations = await configuredProjectLocations();
    if (!project || !projectVisibleForLocations(project, locations)) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    }
    const binding = getWorkspaceProjectByProjectId(db, project.id);
    const shareAccess = await collabSync.resolveShareAccess?.(project.id, req).catch(() => null) ?? null;
    if (!shareAccess && !await authorizeProjectReadWithShare(req, res, project.id)) return;
    const claimed = workspaceProjectContextFromRequest(req);
    const assertedType = headerValue(req, 'x-od-workspace-type');
    const requestWorkspaceType = assertedType === 'team' || assertedType === 'personal'
      ? assertedType
      : null;
    if (!shareAccess && binding?.workspaceId && requestWorkspaceType) {
      workspaceTypes?.learn({
        workspaceId: binding.workspaceId,
        workspaceType: requestWorkspaceType,
      });
    }
    // When the project's binding workspace differs from the request's
    // workspace, the request's member ID belongs to the wrong workspace.
    // The same user has different member IDs across workspaces, so resolve
    // the current user's member ID in the project's workspace from the
    // directory. This ensures the scope carries the correct identity for
    // subsequent permission checks (e.g. write access). A verified share uses
    // the recipient identity instead of a home-workspace membership.
    let scopeMemberId: string | null =
      claimed && claimed !== 'missing' ? claimed.workspaceMemberId : null;
    if (
      !shareAccess
      && binding?.workspaceId
      && claimed
      && claimed !== 'missing'
      && binding.workspaceId !== claimed.workspaceId
    ) {
      const projectWorkspaceIdentity = await resolveTargetWorkspaceIdentity(binding.workspaceId);
      if (projectWorkspaceIdentity) {
        scopeMemberId = projectWorkspaceIdentity.workspaceMemberId;
      } else {
        scopeMemberId = null;
      }
    }
    const scope = resolveLocalProjectWorkspaceScope({
      projectId: project.id,
      binding,
      shareAccess,
      requestWorkspaceMemberId: scopeMemberId,
      requestWorkspaceType,
      knownWorkspaceType: workspaceTypes?.typeOf(binding?.workspaceId) ?? null,
      ...(ctx.configuredEnv ? { configuredEnv: ctx.configuredEnv() } : {}),
    });
    const ssoDisplayName = getSsoUser(ctx.paths.RUNTIME_DATA_DIR)?.displayName;
    if (ssoDisplayName && scope.context) {
      scope.context.displayName = ssoDisplayName;
    }
    /** @type {import('@open-design/contracts').ProjectWorkspaceScopeResponse} */
    const body = { scope };
    res.json(body);
  });

  // ---- Uedro review binding (local SQLite + HDW team catalog) ----

  app.get('/api/projects/:id/uedro-review', async (req, res) => {
    const project = getProject(db, req.params.id);
    const locations = await configuredProjectLocations();
    if (!project || !projectVisibleForLocations(project, locations)) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    }
    if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
    const workspaceId = getWorkspaceProjectByProjectId(db, project.id)?.workspaceId;
    if (!workspaceId || !hdwCloudClient?.getTeamProject) {
      return sendApiError(res, 503, 'SERVICE_UNAVAILABLE', '云端任务服务不可用，请重试');
    }
    try {
      const remote = await hdwCloudClient.getTeamProject(workspaceId, project.id);
      if (!remote?.resourceId) return sendApiError(res, 409, 'PROJECT_NOT_SYNCED', '请将当前任务同步到云端后再发起评审');
      res.set('Cache-Control', 'no-store');
      const body: GetUedroReviewResponse = { projectId: project.id, uedroReviewId: remote.uedroReviewId ?? remote.uedro_review_id ?? null };
      return res.json(body);
    } catch {
      return sendApiError(res, 502, 'BAD_GATEWAY', '读取任务评审关联失败，请重试');
    }
  });

  app.put('/api/projects/:id/uedro-review', async (req, res) => {
    const project = getProject(db, req.params.id);
    const locations = await configuredProjectLocations();
    if (!project || !projectVisibleForLocations(project, locations)) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    }
    if (!await enforceWorkspaceProjectMutation(
      req,
      res,
      sendApiError,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      db,
      project.id,
      'rename',
    )) return;
    const value = (req.body || {}).uedroReviewId;
    if (value !== null && typeof value !== 'string') {
      return sendApiError(
        res,
        400,
        'BAD_REQUEST',
        'uedroReviewId must be a string or null',
      );
    }
    const workspaceId = getWorkspaceProjectByProjectId(db, project.id)?.workspaceId;
    if (!workspaceId || !hdwCloudClient?.getTeamProject || !hdwCloudClient.upsertTeamProject) {
      return sendApiError(res, 503, 'SERVICE_UNAVAILABLE', '云端任务服务不可用，请重试');
    }
    try {
      const remote = await hdwCloudClient.getTeamProject(workspaceId, project.id);
      if (!remote?.resourceId) return sendApiError(res, 409, 'PROJECT_NOT_SYNCED', '请将当前任务同步到云端后再发起评审');
      const saved = await hdwCloudClient.upsertTeamProject(workspaceId, project.id, { resourceId: remote.resourceId, uedroReviewId: value }) as
        { uedroReviewId?: string | null; uedro_review_id?: string | null } | null;
      const savedValue = saved?.uedroReviewId !== undefined ? saved.uedroReviewId : saved?.uedro_review_id;
      if (savedValue !== value) return sendApiError(res, 502, 'BAD_GATEWAY', '云端未确认任务评审关联，请重试');
      const body: SetUedroReviewResponse = { projectId: project.id, uedroReviewId: value, remoteSaved: true };
      return res.json(body);
    } catch {
      return sendApiError(res, 502, 'BAD_GATEWAY', '保存任务评审关联失败，请重试');
    }
  });

  app.patch('/api/projects/:id', async (req, res) => {
    try {
      const patch = req.body || {};
      let patchProject = getProject(db, req.params.id);
      if (
        !patchProject
        && typeof patch.name === 'string'
        && patch.name.trim().length > 0
      ) {
        // A Team owner can open this project from Vela's catalog on a second
        // device before the local daemon has pulled either its SQLite row or
        // its files. The catalog summary correctly advertises `canRename`, so
        // materialize that exact Team project before applying the rename.
        //
        // Never infer scope from active/default Workspace state: only a
        // complete request assertion that passes the fresh authority verifier
        // may select the catalog principal. The materializer then rechecks the
        // exact Workspace, project, resource id, and recorded project owner.
        const asserted = workspaceProjectContextFromRequest(req);
        if (asserted && asserted !== 'missing') {
          const renameCtx = await authoritativeWorkspaceProjectContext(
            req,
            res,
            asserted.workspaceId,
          );
          if (!renameCtx) return;
          const materialization = await materializeCatalogOnlyOwnerProject(
            req.params.id,
            renameCtx,
          );
          if (materialization === 'denied') {
            return sendApiError(
              res,
              403,
              'WORKSPACE_PROJECT_PERMISSION_DENIED',
              'project rename forbidden',
            );
          }
          if (materialization === 'unavailable') {
            return sendApiError(
              res,
              503,
              'UPSTREAM_UNAVAILABLE',
              'team project content is temporarily unavailable',
              { retryable: true },
            );
          }
          if (materialization === 'materialized') {
            patchProject = getProject(db, req.params.id);
          }
        }
      }
      if (!patchProject) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        patchProject.id,
        'rename',
      )) return;
      const selectedSkillCatalogScope = parseLocalCatalogScope(
        patch.skillCatalogScope,
        'skillCatalogScope',
      );
      if (selectedSkillCatalogScope && !Object.prototype.hasOwnProperty.call(patch, 'skillId')) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'skillCatalogScope requires skillId');
      }
      delete patch.skillCatalogScope;
      // baseDir / folder-import state is privileged: it's set only by the
      // import endpoint and otherwise immutable. Two failure modes to
      // guard against here:
      //   1. Explicit attempt to change baseDir → reject with 400.
      //   2. A regular metadata patch that *omits* baseDir (e.g. a UI
      //      that only edits linkedDirs sends `{ metadata: { kind, linkedDirs } }`).
      //      updateProject() replaces metadata wholesale, so without
      //      preservation the existing baseDir gets wiped and the project
      //      detaches from the user's folder — subsequent reads/writes
      //      silently fall back to .od/projects/<id>.
      // For case 2 we re-stamp the immutable fields from the existing
      // project record onto the incoming patch so the user can keep
      // patching other metadata without ever losing their import root.
      if (patch.metadata === null) {
        const existing = getProject(db, req.params.id);
        const preservedVueMetadata = copyVueArtifactMetadata(existing?.metadata);
        const lockedBranch = existing?.metadata?.defaultGitBranch;
        if (lockedBranch) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'metadata cannot be cleared while a Git branch is bound',
          );
        }
        if (existing?.metadata?.runtimeDependencies?.length) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'metadata cannot be cleared while runtime dependencies are pinned');
        }
        if (existing?.metadata?.strategyBinding) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'metadata cannot be cleared while strategyBinding is daemon-owned',
          );
        }
        if (existing?.metadata?.exampleBinding) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'metadata cannot be cleared while exampleBinding is daemon-owned',
          );
        }
        if (existing?.metadata?.frontendCapabilities) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'metadata cannot be cleared while frontendCapabilities is daemon-owned',
          );
        }
        if (existing?.metadata?.baseDir) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'metadata cannot be cleared for imported projects',
          );
        }
        if (existing?.metadata?.applicationPreviewVersion === 1) {
          patch.metadata = {
            kind: existing.metadata.kind,
            applicationPreviewVersion: 1,
            ...preservedVueMetadata,
          };
        } else if (Object.keys(preservedVueMetadata).length > 0) {
          patch.metadata = preservedVueMetadata;
        }
      }
      if (patch.metadata && typeof patch.metadata === 'object') {
        const existing = getProject(db, req.params.id);
        const existingMeta = existing?.metadata;
        const preservedVueMetadata = copyVueArtifactMetadata(existingMeta);
        for (const key of [
          'framework',
          'vueArtifactCheck',
          'vueArtifactDir',
          'vueArtifactDirCheck',
        ] as const) {
          if (
            Object.prototype.hasOwnProperty.call(patch.metadata, key)
            && JSON.stringify(patch.metadata[key])
              !== JSON.stringify(existingMeta?.[key])
          ) {
            return sendApiError(
              res,
              400,
              'BAD_REQUEST',
              `${key} is daemon-owned`,
            );
          }
        }
        if ('contextSources' in patch.metadata
          && JSON.stringify(patch.metadata.contextSources) !== JSON.stringify(existingMeta?.contextSources)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'contextSources is daemon-owned');
        }
        if ('applicationPreviewVersion' in patch.metadata
          && patch.metadata.applicationPreviewVersion !== existingMeta?.applicationPreviewVersion) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'applicationPreviewVersion is daemon-owned');
        }
        if ('runtimeDependencies' in patch.metadata
          && JSON.stringify(patch.metadata.runtimeDependencies) !== JSON.stringify(existingMeta?.runtimeDependencies)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'runtimeDependencies is daemon-owned');
        }
        if ('frontendCapabilities' in patch.metadata
          && JSON.stringify(patch.metadata.frontendCapabilities)
            !== JSON.stringify(existingMeta?.frontendCapabilities)) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'frontendCapabilities is daemon-owned',
          );
        }
        if (
          'localCatalogScopes' in patch.metadata
          && !sameLocalCatalogScopes(
            patch.metadata.localCatalogScopes,
            existingMeta?.localCatalogScopes,
          )
        ) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'localCatalogScopes can only be set during project creation',
          );
        }
        if (
          'scenarioBinding' in patch.metadata
          && JSON.stringify(patch.metadata.scenarioBinding)
            !== JSON.stringify(existingMeta?.scenarioBinding)
        ) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'scenarioBinding is daemon-owned',
          );
        }
        if (
          'strategyBinding' in patch.metadata
          && JSON.stringify(patch.metadata.strategyBinding)
            !== JSON.stringify(existingMeta?.strategyBinding)
        ) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'strategyBinding is daemon-owned',
          );
        }
        if (
          'exampleBinding' in patch.metadata
          && JSON.stringify(patch.metadata.exampleBinding)
            !== JSON.stringify(existingMeta?.exampleBinding)
        ) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'exampleBinding is daemon-owned',
          );
        }
        if ('fromTrustedPicker' in patch.metadata
            && patch.metadata.fromTrustedPicker !== existingMeta?.fromTrustedPicker) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'fromTrustedPicker can only be set via POST /api/import/folder',
          );
        }
        patch.metadata = {
          ...patch.metadata,
          ...preservedVueMetadata,
        };
        if ('orchestratorWorkspace' in patch.metadata) {
          const parsedOrchestratorWorkspace = parseOrchestratorWorkspace(
            patch.metadata.orchestratorWorkspace,
          );
          if (!parsedOrchestratorWorkspace.ok) {
            return sendApiError(
              res,
              400,
              'BAD_REQUEST',
              parsedOrchestratorWorkspace.message,
            );
          }
        }
        if (existingMeta?.baseDir) {
          if ('orchestratorWorkspace' in patch.metadata) {
            if (
              existingMeta.orchestratorWorkspace == null ||
              !sameOrchestratorWorkspace(
                patch.metadata.orchestratorWorkspace,
                existingMeta.orchestratorWorkspace,
              )
            ) {
              return sendApiError(
                res, 400, 'BAD_REQUEST',
                'orchestratorWorkspace is immutable after import; use the working-dir route to change it',
              );
            }
          }
          if ('baseDir' in patch.metadata && patch.metadata.baseDir !== existingMeta.baseDir) {
            return sendApiError(
              res, 400, 'BAD_REQUEST',
              'baseDir is immutable after import; use a new import to change it',
            );
          }
          patch.metadata = {
            ...patch.metadata,
            ...(existingMeta?.localCatalogScopes
              ? { localCatalogScopes: existingMeta.localCatalogScopes }
              : {}),
            baseDir: existingMeta.baseDir,
            ...(existingMeta.importedFrom === 'folder'
              ? { importedFrom: 'folder' }
              : {}),
            ...(existingMeta.importedFrom === 'project-location'
              ? { importedFrom: 'project-location' }
              : {}),
            ...(typeof existingMeta.projectLocationId === 'string'
              ? { projectLocationId: existingMeta.projectLocationId }
              : {}),
            ...(existingMeta.fromTrustedPicker === true
              ? { fromTrustedPicker: true as const }
              : {}),
            ...(existingMeta.orchestratorWorkspace
              ? { orchestratorWorkspace: existingMeta.orchestratorWorkspace }
              : {}),
          };
        } else if ('baseDir' in patch.metadata) {
          // Non-imported project trying to acquire a baseDir → reject (only
          // /api/import/folder can set it).
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'baseDir can only be set via POST /api/import/folder',
          );
        } else if ('orchestratorWorkspace' in patch.metadata) {
          return sendApiError(
            res, 400, 'BAD_REQUEST',
            'orchestratorWorkspace can only be set via POST /api/import/folder or POST /api/projects/:id/working-dir',
          );
        } else if (existingMeta?.localCatalogScopes) {
          patch.metadata = {
            ...patch.metadata,
            localCatalogScopes: existingMeta.localCatalogScopes,
          };
        }
        if (existingMeta?.scenarioBinding) {
          patch.metadata = {
            ...patch.metadata,
            scenarioBinding: existingMeta.scenarioBinding,
          };
        }
        if (existingMeta?.runtimeDependencies) {
          patch.metadata = { ...patch.metadata, runtimeDependencies: existingMeta.runtimeDependencies };
        }
        if (existingMeta?.contextSources) {
          patch.metadata = { ...patch.metadata, contextSources: existingMeta.contextSources };
        }
        if (existingMeta?.applicationPreviewVersion === 1) {
          patch.metadata = { ...patch.metadata, applicationPreviewVersion: 1 };
        }
        if (existingMeta?.strategyBinding) {
          patch.metadata = {
            ...patch.metadata,
            strategyBinding: existingMeta.strategyBinding,
          };
        }
        // `updateProject` replaces metadata wholesale, so a patch that simply
        // omits the daemon-owned example binding would erase the user's
        // example without ever naming it.
        if (existingMeta?.exampleBinding) {
          patch.metadata = {
            ...patch.metadata,
            exampleBinding: existingMeta.exampleBinding,
          };
        }
        // Same for the confirmed frontend capability record: losing it would
        // make the next task entry rescan a repository/branch whose answer
        // was already proven. Only the daemon's own detection writes it.
        if (existingMeta?.frontendCapabilities) {
          patch.metadata = {
            ...patch.metadata,
            frontendCapabilities: existingMeta.frontendCapabilities,
          };
        }
      }
      if (patch.metadata?.linkedDirs) {
        const existing = getProject(db, req.params.id);
        const validated = validateLinkedDirs(patch.metadata.linkedDirs);
        if (validated.error) {
          return sendApiError(res, 400, 'INVALID_LINKED_DIR', validated.error);
        }
        patch.metadata.linkedDirs =
          existing?.metadata?.fromTrustedPicker === true
            ? patch.metadata.linkedDirs
            : validated.dirs;
      }
      if (patch.metadata && typeof patch.metadata === 'object') {
        const existing = getProject(db, req.params.id);
        const existingMeta = existing?.metadata;
        // `linkedWritableDirs` is daemon-owned: it is the record of what the
        // user authorized the agent to write. A client that re-spreads the
        // whole metadata object keeps the current grants; any other value is
        // an attempt to widen or narrow that authority through a generic
        // patch, which this route never accepts.
        const normalizeGrants = (value: unknown) => JSON.stringify(
          (Array.isArray(value) ? value : [])
            .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
            .filter((dir, index, all) => all.indexOf(dir) === index)
            .sort(),
        );
        if (
          'linkedWritableDirs' in patch.metadata
          && normalizeGrants(patch.metadata.linkedWritableDirs)
            !== normalizeGrants(existingMeta?.linkedWritableDirs)
        ) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'linkedWritableDirs can only be changed via POST /api/projects/:id/linked-dir-access',
          );
        }
        // `updateProject` replaces metadata wholesale, so a patch that simply
        // omits the grants must not erase them. The whitelist is per directory
        // and outlives the link: re-linking a directory the user already
        // authorized must never ask again. Authority stays bounded at run
        // time, where only the grants whose directory is currently linked
        // reach the agent (see `linkedWritableDirs` in server.ts). Revoking is
        // the one way to leave the whitelist, via POST
        // /api/projects/:id/linked-dir-access with `writable: false`.
        const storedGrants = Array.isArray(existingMeta?.linkedWritableDirs)
          ? existingMeta.linkedWritableDirs.filter(
              (dir: unknown): dir is string => typeof dir === 'string' && dir.length > 0,
            )
          : [];
        const keptGrants = storedGrants.filter(
          (dir: string, index: number) => storedGrants.indexOf(dir) === index,
        );
        if (keptGrants.length > 0) {
          patch.metadata.linkedWritableDirs = keptGrants;
        } else {
          delete patch.metadata.linkedWritableDirs;
        }
      }
      if (patch.customInstructions !== undefined
          && typeof patch.customInstructions !== 'string'
          && patch.customInstructions !== null) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'customInstructions must be a string or null');
      }
      if (typeof patch.customInstructions === 'string' && patch.customInstructions.length > 5000) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'customInstructions exceeds 5 000 character limit');
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'designSystemId')) {
        const projectBinding = getWorkspaceProjectByProjectId(db, req.params.id);
        const designSystemValidation = await validateProjectDesignSystemId(
          patch.designSystemId,
          {
            workspaceId: projectBinding?.workspaceId ?? null,
            workspaceMemberId: projectBinding?.createdByWorkspaceMemberId ?? null,
          },
        );
        if (!designSystemValidation.ok) {
          return sendApiError(
            res,
            400,
            designSystemValidation.code,
            designSystemValidation.message,
          );
        }
        patch.designSystemId = designSystemValidation.id;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'skillId')) {
        const projectBinding = getWorkspaceProjectByProjectId(db, req.params.id);
        const skillValidation = await validateProjectSkillId(
          patch.skillId,
          selectedSkillCatalogScope ?? (patch.skillId === patchProject.skillId
            ? patchProject.metadata?.localCatalogScopes?.skill
            : null) ?? {
            workspaceId: projectBinding?.workspaceId ?? null,
            workspaceMemberId: projectBinding?.createdByWorkspaceMemberId ?? null,
          },
        );
        if (!skillValidation.ok) {
          return sendApiError(res, 400, skillValidation.code, skillValidation.message);
        }
        patch.skillId = skillValidation.id;
      }
      if (
        (Object.prototype.hasOwnProperty.call(patch, 'skillId')
          && patch.skillId !== patchProject.skillId)
        || (Object.prototype.hasOwnProperty.call(patch, 'designSystemId')
          && patch.designSystemId !== patchProject.designSystemId)
      ) {
        const currentMetadata = patch.metadata && typeof patch.metadata === 'object'
          ? patch.metadata
          : patchProject.metadata;
        const currentScopes = currentMetadata?.localCatalogScopes;
        if (currentScopes) {
          const nextScopes = { ...currentScopes };
          if (
            Object.prototype.hasOwnProperty.call(patch, 'skillId')
            && patch.skillId !== patchProject.skillId
          ) delete nextScopes.skill;
          if (
            Object.prototype.hasOwnProperty.call(patch, 'designSystemId')
            && patch.designSystemId !== patchProject.designSystemId
          ) delete nextScopes.designSystem;
          const { localCatalogScopes: _localCatalogScopes, ...metadataWithoutScopes } =
            currentMetadata;
          patch.metadata = Object.keys(nextScopes).length > 0
            ? { ...metadataWithoutScopes, localCatalogScopes: nextScopes }
            : metadataWithoutScopes;
        }
      }
      if (typeof patch.skillId === 'string' && patch.skillId && selectedSkillCatalogScope) {
        // Lookup provenance follows the selected local Skill, independently of
        // the project's home. Runs already resolve this saved partition.
        const metadata = patch.metadata ?? patchProject.metadata ?? {};
        patch.metadata = {
          ...metadata,
          localCatalogScopes: {
            ...metadata.localCatalogScopes,
            skill: selectedSkillCatalogScope,
          },
        };
      }
      // Accumulate the newly selected skillId into metadata.usedSkillIds
      // so the project remembers every skill ever used across conversations.
      if (
        Object.prototype.hasOwnProperty.call(patch, 'skillId')
        && typeof patch.skillId === 'string'
        && patch.skillId
        && patch.skillId !== patchProject.skillId
      ) {
        const metaForAccum = patch.metadata && typeof patch.metadata === 'object'
          ? patch.metadata
          : patchProject.metadata ?? {};
        patch.metadata = accumulateUsedSkillIds(metaForAccum, [patch.skillId]);
      }
      if (patch.metadata && typeof patch.metadata === 'object') {
        patch.metadata = normalizeProjectMetadataGitWorktreeState(
          patch.metadata,
          patchProject?.metadata,
        );
        if (!lockProjectMetadataDefaultGitBranch(
          patch.metadata,
          patchProject?.metadata,
        )) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'defaultGitBranch is locked once the project has been created',
          );
        }
      }
      const project = updateProject(db, req.params.id, patch);
      if (!project)
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      if (typeof patch.name === 'string' && patch.name.trim().length > 0) {
        // Write the rename through to the team catalog. Metadata-only changes
        // never trigger a content publish, so without this a rename only
        // reached teammates after the NEXT file edit — or never.
        ctx.collabSync.refreshTeamProjectMetadata(req.params.id);
      }
      /** @type {import('@open-design/contracts').ProjectResponse} */
      const body = { project };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // ---- Linked-directory write access -------------------------------------
  //
  // Linked directories are read-only reference code by default. Write access
  // is the user's explicit decision outside Windows, and the decision is made
  // by pressing the confirmation button in the web chat. An agent (or a person
  // at the `od` CLI) can therefore only ASK: `POST
  // .../linked-dir-access-requests` parks a request, the chat shows it, and
  // the grant below is spent when the user answers. A run token can neither
  // spend the grant nor answer its own request, so the agent has to ask a
  // human. Windows keeps the same path boundaries without a confirmation
  // card: linked and explicitly named destinations are granted for one run
  // only, and agent-discovered destinations are refused.

  function linkedDirStringList(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter(
          (dir: unknown): dir is string => typeof dir === 'string' && dir.length > 0,
        )
      : [];
  }

  /** Canonical path a grant may be recorded against, or why the directory is refused. */
  function resolveWritableLinkedDir(rawDir: string): { canonical: string } | { error: string } {
    return resolveLinkedDirWriteTarget(rawDir, ctx.paths.RUNTIME_DATA_DIR_CANONICAL || ctx.paths.RUNTIME_DATA_DIR);
  }

  /** Links the directory (if it was not linked yet) and adds it to the write whitelist. */
  function grantLinkedDirWrite(projectId: string, canonical: string) {
    const existing = getProject(db, projectId);
    if (!existing) return null;
    const existingMeta = existing.metadata ?? {};
    const metadata = {
      ...existingMeta,
      linkedDirs: [...new Set([...linkedDirStringList(existingMeta.linkedDirs), canonical])],
      linkedWritableDirs: [
        ...new Set([...linkedDirStringList(existingMeta.linkedWritableDirs), canonical]),
      ],
    };
    return updateProject(db, projectId, { metadata });
  }

  /** Thin signal to every open `/api/projects/:id/events` stream; the web re-reads on receipt. */
  function emitLinkedDirAccessEvent(projectId: string, payload: LinkedDirAccessSsePayload) {
    const sinks = activeProjectEventSinks.get(projectId) as
      | Set<(payload: LinkedDirAccessSsePayload) => void>
      | undefined;
    if (!sinks || sinks.size === 0) return;
    for (const sink of Array.from(sinks)) {
      try {
        sink(payload);
      } catch {
        sinks.delete(sink);
      }
    }
    if (sinks.size === 0) activeProjectEventSinks.delete(projectId);
  }

  /** True when the caller is an agent run rather than the user's browser. */
  function hasRunToolToken(req: Request): boolean {
    if (/^Bearer\s+odtt_/i.test(req.get('authorization')?.trim() ?? '')) return true;
    return ctx.auth?.optionalToolGrantFromRequest?.(req) != null;
  }

  /**
   * Who is asking. An agent run token bypasses the workspace read gate for
   * its own project (a run cannot present workspace headers); everything else
   * is treated as the user at a CLI and goes through the normal gate.
   */
  async function authorizeLinkedDirAccessRequester(
    req: Request,
    res: Response,
    projectId: string,
  ): Promise<{
    source: 'agent' | 'cli'; conversationId?: string; assistantMessageId?: string;
    turnId?: string; userMessageId?: string; writableDirs?: readonly string[];
  } | null> {
    const grant = ctx.auth?.optionalToolGrantFromRequest?.(req);
    if (grant) {
      if (ctx.auth?.requestProjectOverride?.(projectId, grant.projectId)) {
        sendApiError(res, 403, 'FORBIDDEN', 'the run token is scoped to another project');
        return null;
      }
      const run = design.runs.get(grant.runId);
      if (run?.projectId === projectId && typeof run.conversationId === 'string' && run.conversationId) {
        return {
          source: 'agent',
          conversationId: run.conversationId,
          ...getRunLinkedDirAccess(run),
          ...(typeof run.assistantMessageId === 'string' && run.assistantMessageId
            ? { assistantMessageId: run.assistantMessageId }
            : {}),
        };
      }
      return { source: 'agent' };
    }
    if (await authorizeProjectReadWithShare(req, res, projectId)) return { source: 'cli' };
    return null;
  }

  // Grant or revoke the agent's write access to one linked directory.
  app.post('/api/projects/:id/linked-dir-access', async (req, res) => {
    try {
      const projectId = req.params.id;
      const existing = getProject(db, projectId);
      if (!existing) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      const rawDir = req.body?.dir;
      const writable = req.body?.writable;
      if (typeof rawDir !== 'string' || !rawDir.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'dir required');
      }
      if (typeof writable !== 'boolean') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'writable must be a boolean');
      }
      // An agent may never authorize itself. This runs before the workspace
      // gate because a run token cannot present workspace headers.
      if (writable && hasRunToolToken(req)) {
        return sendApiError(
          res,
          403,
          'TOOL_OPERATION_DENIED',
          'A run token cannot grant write access to a linked directory; ask the user to confirm it in the chat',
        );
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        existing.id,
        'writeFiles',
      )) return;
      const existingMeta = existing.metadata ?? {};
      const currentLinked = linkedDirStringList(existingMeta.linkedDirs);
      const currentWritable = linkedDirStringList(existingMeta.linkedWritableDirs);
      const trimmed = rawDir.trim();

      if (!writable) {
        // A revoked directory may already be gone; match the stored canonical
        // path when it still resolves and fall back to the literal path.
        const validated = validateLinkedDirs([trimmed]);
        const canonical = validated.error ? null : (validated.dirs?.[0] ?? null);
        const kept = currentWritable.filter(
          (dir: string) => dir !== trimmed && dir !== canonical,
        );
        const metadata: Record<string, unknown> = {
          ...existingMeta,
          linkedDirs: currentLinked,
        };
        if (kept.length > 0) metadata.linkedWritableDirs = kept;
        else delete metadata.linkedWritableDirs;
        const project = updateProject(db, projectId, { metadata });
        if (!project) {
          return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
        }
        const body: SetProjectLinkedDirAccessResponse = { project };
        return res.json(body);
      }

      const resolved = resolveWritableLinkedDir(trimmed);
      if ('error' in resolved) {
        return sendApiError(res, 400, 'INVALID_LINKED_DIR', resolved.error);
      }
      const project = grantLinkedDirWrite(projectId, resolved.canonical);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      const body: SetProjectLinkedDirAccessResponse = { project };
      return res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // Ask for write access to one linked directory. Nothing is granted here:
  // the request waits until the user presses the confirmation button, which
  // reaches the resolve route below.
  app.post('/api/projects/:id/linked-dir-access-requests', async (req, res) => {
    try {
      const projectId = req.params.id;
      const existing = getProject(db, projectId);
      if (!existing) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      const requester = await authorizeLinkedDirAccessRequester(req, res, projectId);
      if (!requester) return;
      const rawDir = req.body?.dir;
      if (typeof rawDir !== 'string' || !rawDir.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'dir required');
      }
      const reason = normalizeLinkedDirAccessReason(req.body?.reason);
      const resolved = resolveWritableLinkedDir(rawDir);
      if ('error' in resolved) {
        return sendApiError(res, 400, 'INVALID_LINKED_DIR', resolved.error);
      }
      const writableDirs = requester.source === 'agent'
        ? requester.writableDirs ?? []
        : linkedDirStringList(existing.metadata?.linkedWritableDirs);
      if (writableDirs.some(dir => dir === resolved.canonical || isInsideDirectory(dir, resolved.canonical))) {
        const body: CreateLinkedDirAccessRequestResponse = { request: null, alreadyGranted: true };
        return res.json(body);
      }
      if (!requiresDirectoryWriteApproval()) {
        if (requester.source === 'cli') {
          // The user explicitly named this directory at the CLI/browser
          // boundary. Windows needs no follow-up card, and the automatic
          // authority stays run-scoped instead of being persisted.
          const body: CreateLinkedDirAccessRequestResponse = { request: null, alreadyGranted: true };
          return res.json(body);
        }
        return sendApiError(
          res,
          403,
          'TOOL_OPERATION_DENIED',
          'Windows does not prompt for directory access. The agent may write only to directories linked to the task or explicitly named by the user for this action.',
        );
      }
      const { request, created } = createLinkedDirAccessRequest({
        projectId,
        dir: rawDir.trim(),
        canonicalDir: resolved.canonical,
        reason,
        ...requester,
      });
      if (created) {
        emitLinkedDirAccessEvent(projectId, {
          type: LINKED_DIR_ACCESS_REQUEST_EVENT,
          projectId,
          requestId: request.requestId,
          at: Date.now(),
        });
      }
      const body: CreateLinkedDirAccessRequestResponse = { request, alreadyGranted: false };
      return res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.get('/api/projects/:id/linked-dir-access-requests', async (req, res) => {
    try {
      const projectId = req.params.id;
      if (!getProject(db, projectId)) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      const requester = await authorizeLinkedDirAccessRequester(req, res, projectId);
      if (!requester) return;
      res.setHeader('Cache-Control', 'no-store');
      const body: LinkedDirAccessRequestsResponse = {
        requests: listPendingLinkedDirAccessRequests(projectId).filter(request => isCurrentDirectoryAction(db, request)),
        ...(requester.source === 'cli' ? { decisions: listLinkedDirAccessDecisions(db, projectId) } : {}),
      };
      return res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.get('/api/projects/:id/linked-dir-access-requests/:requestId', async (req, res) => {
    try {
      const projectId = req.params.id;
      if (!getProject(db, projectId)) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      if (!await authorizeLinkedDirAccessRequester(req, res, projectId)) return;
      const request = getLinkedDirAccessRequest(projectId, req.params.requestId)
        ?? getLinkedDirAccessDecision(db, projectId, req.params.requestId);
      if (!request) {
        return sendApiError(res, 404, 'NOT_FOUND', 'request not found');
      }
      res.setHeader('Cache-Control', 'no-store');
      const body: LinkedDirAccessRequestResponse = { request };
      return res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // The user's answer. Only a browser request reaches this: a run token is
  // exactly the caller that must not be able to answer its own question.
  app.post('/api/projects/:id/linked-dir-access-requests/:requestId/resolve', async (req, res) => {
    try {
      const projectId = req.params.id;
      const existing = getProject(db, projectId);
      if (!existing) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      if (hasRunToolToken(req)) {
        return sendApiError(
          res,
          403,
          'TOOL_OPERATION_DENIED',
          'A run token cannot resolve a linked-dir access request',
        );
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        existing.id,
        'writeFiles',
      )) return;
      const approve = req.body?.approve;
      if (typeof approve !== 'boolean') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'approve must be a boolean');
      }
      const resolvedAt = Date.now();
      const pending = getLinkedDirAccessRequest(projectId, req.params.requestId, resolvedAt);
      if (!pending) {
        if (getLinkedDirAccessDecision(db, projectId, req.params.requestId)) {
          return sendApiError(res, 409, 'CONFLICT', 'This request is no longer pending');
        }
        return sendApiError(res, 404, 'NOT_FOUND', 'request not found');
      }
      if (pending.status !== 'pending' || (approve && !isCurrentDirectoryAction(db, pending))) {
        return sendApiError(res, 409, 'CONFLICT', 'This request is no longer pending');
      }

      if (!approve) {
        const request: LinkedDirAccessDecision = { ...pending, status: 'denied', resolvedAt };
        recordLinkedDirAccessDecision(db, request);
        resolveLinkedDirAccessRequest(projectId, pending.requestId, 'denied', resolvedAt);
        emitLinkedDirAccessEvent(projectId, {
          type: LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
          projectId,
          requestId: request.requestId,
          approved: false,
          at: resolvedAt,
        });
        const body: ResolveLinkedDirAccessRequestResponse = { request, project: existing };
        return res.json(body);
      }

      // Re-validate at decision time: the folder may have been deleted,
      // replaced, or moved under daemon data while the request was waiting.
      const resolved = resolveWritableLinkedDir(pending.dir);
      if ('error' in resolved || resolved.canonical !== pending.canonicalDir) {
        const request = resolveLinkedDirAccessRequest(projectId, pending.requestId, 'failed', resolvedAt);
        if (request) {
          emitLinkedDirAccessEvent(projectId, {
            type: LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
            projectId,
            requestId: request.requestId,
            approved: false,
            at: resolvedAt,
          });
        }
        return sendApiError(
          res,
          409,
          'CONFLICT',
          'error' in resolved ? resolved.error : 'The linked directory target changed while approval was pending',
        );
      }
      const request: LinkedDirAccessDecision = { ...pending, status: 'approved', resolvedAt };
      const project = db.transaction(() => {
        const updated = pending.source === 'agent' && pending.turnId
          ? existing
          : grantLinkedDirWrite(projectId, resolved.canonical);
        if (updated) recordLinkedDirAccessDecision(db, request);
        return updated;
      })();
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      resolveLinkedDirAccessRequest(projectId, pending.requestId, 'approved', resolvedAt);
      if (project !== existing) ctx.notifyProjectMetadataChanged?.(projectId);
      emitLinkedDirAccessEvent(projectId, {
        type: LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
        projectId,
        requestId: request.requestId,
        approved: true,
        at: resolvedAt,
      });
      const body: ResolveLinkedDirAccessRequestResponse = { request, project };
      return res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    try {
      let project = getProject(db, req.params.id);
      const asserted = workspaceProjectContextFromRequest(req);
      const binding = getWorkspaceProjectByProjectId(db, req.params.id);
      // Managers may clean up other members' team projects without receiving
      // permission to edit their content. Require verified exact-team scope.
      if (asserted && asserted !== 'missing' && hdwCloudClient
        && typeof hdwCloudClient.getTeamProject === 'function'
        && typeof hdwCloudClient.removeTeamProject === 'function'
        && (!project || binding?.createdByWorkspaceMemberId !== asserted.workspaceMemberId)) {
        const teamCtx = await authoritativeWorkspaceProjectContext(req, res, asserted.workspaceId);
        if (!teamCtx) return;
        if (teamCtx.workspaceType === 'team' && !teamCtx.isDefaultTeam
          && (teamCtx.role === 'owner' || teamCtx.role === 'admin')) {
          const remote = await hdwCloudClient.getTeamProject(teamCtx.workspaceId, req.params.id);
          if (remote && remote.ownerMemberId !== teamCtx.workspaceMemberId) {
            await hdwCloudClient.removeTeamProject(teamCtx.workspaceId, req.params.id, true);
            if (binding?.workspaceId === teamCtx.workspaceId && project) {
              await cancelRunsOwnedBy(design.runs, { projectId: req.params.id });
              if (!await stopTaskProcessesOrRespond(res, req.params.id, project.metadata)) return;
              ctx.sourceSync?.forget(req.params.id);
              dbDeleteProject(db, req.params.id);
              await removeProjectGitWorktree({
                metadata: project.metadata,
                projectId: req.params.id,
                projectsRoot: PROJECTS_DIR,
                dataDir: RUNTIME_DATA_DIR,
                releaseRuntimeRoot: ctx.releaseGitRuntimeRoot,
              }).catch(() => {});
              await removeProjectDir(PROJECTS_DIR, req.params.id).catch(() => {});
              removeGitRuntimeRunnerInBackground(req.params.id, project.metadata);
            }
            collabSync.invalidateTeamProjectCatalog?.();
            return res.json({ ok: true });
          }
        }
      }
      if (
        asserted && asserted !== 'missing'
        && (
          !project || isUnmaterializedSharedPlaceholder(project)
          || (binding && binding.workspaceId !== asserted.workspaceId)
        )
      ) {
        const deleteContext = await authoritativeWorkspaceProjectContext(req, res, asserted.workspaceId);
        if (!deleteContext) return;
        if (deleteContext.workspaceType === 'team') {
          const preparation = await prepareTeamCatalogProject(req.params.id, deleteContext);
          if (preparation === 'denied') {
            return sendApiError(res, 403, 'WORKSPACE_PROJECT_PERMISSION_DENIED', 'project delete forbidden');
          }
          if (preparation === 'unavailable') {
            return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'team project content is temporarily unavailable', { retryable: true });
          }
          project = getProject(db, req.params.id);
        }
      }
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'delete',
      )) return;
      // spec 04 §11: a team-visible project must be unshared from the hub
      // BEFORE it disappears locally — mirrors the 'personal' branch of
      // /move's `requestTeamVisibility`, the one other place this daemon
      // already knows how to take a project out of the team space. Without
      // this, `dbDeleteProject` only ever touches THIS caller's own
      // `workspace_projects` row: the hub's published resource (and every
      // OTHER member's already-bound local row) never learns the project is
      // gone, so teammates keep seeing it. `enforceWorkspaceProjectMutation`
      // just above already proved the caller may mutate this exact row, so
      // no separate `canShareProjects` gate is layered on top here — the
      // whole project is about to stop existing regardless.
      const workspaceRow = getWorkspaceProjectByProjectId(db, project.id);
      if (workspaceRow?.visibility === 'team') {
        // Same context the gate above allowed this delete under — NOT a fresh
        // header read, which is null for a headerless caller and would skip the
        // hub work while still deleting locally.
        const teamCtx = await verifiedWorkspaceProjectContext(req);
        if (!teamCtx) {
          // Unreachable while the gate is intact: it admits a team-bound row only
          // for an explicit authoritative identity. Refuse rather than
          // fall through, so a future gate change cannot quietly reintroduce a
          // local-only delete of a still-shared project.
          return sendApiError(
            res,
            401,
            'WORKSPACE_CONTEXT_REQUIRED',
            'workspace context is required to unshare this project before deleting it',
          );
        }
        // A deleted source project must not leave recipient-scoped Shared-with-me
        // grants behind. Revoke those first; if HDW is unavailable, refuse the
        // destructive delete rather than leaving recipients able to reopen a
        // stale materialized copy through an orphan share row.
        const { unshareProjectFromSharedSpace } = await import('../../http/hdw.js');
        const sharedGrantsCleared = await unshareProjectFromSharedSpace(
          RUNTIME_DATA_DIR,
          project.id,
        );
        if (!sharedGrantsCleared) {
          return sendApiError(
            res,
            502,
            'SHARED_SPACE_UNSHARE_FAILED',
            'failed to revoke shared-with-me access before deleting project',
          );
        }
        await requestTeamVisibility([project.id], teamCtx, 'personal');
      }
      // Stop any live agent run in this project before its row and directory
      // are removed, otherwise the CLI subprocess is orphaned — it keeps
      // billing and writes into a directory that no longer exists (#5468).
      await cancelRunsOwnedBy(design.runs, { projectId: req.params.id });
      if (!await stopTaskProcessesOrRespond(res, req.params.id, project.metadata)) return;
      ctx.sourceSync?.forget(req.params.id);
      dbDeleteProject(db, req.params.id);
      await removeProjectGitWorktree({
        metadata: project.metadata,
        projectId: req.params.id,
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        releaseRuntimeRoot: ctx.releaseGitRuntimeRoot,
      }).catch(() => {});
      await removeProjectDir(PROJECTS_DIR, req.params.id).catch(() => {});
      removeGitRuntimeRunnerInBackground(req.params.id, project.metadata);
      /** @type {import('@open-design/contracts').OkResponse} */
      const body = { ok: true };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // SSE stream of file-changed events for a project. Drives preview live-reload.
  // Receipt of a `file-changed` event triggers a file-list refresh, which
  // propagates new mtimes through to FileViewer iframes (the URL-load
  // `?v=${mtime}` cache-bust from PR #384 then reloads the iframe automatically).
  // Subscribers come and go as users open/close project tabs; the underlying
  // chokidar watcher is refcounted in project-watchers.ts so we never hold
  // descriptors for projects no UI is looking at.
  app.get('/api/projects/:id/events', async (req, res) => {
    if (!getProject(db, req.params.id)) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
    }
    if (!await authorizeProjectReadWithShare(
        req,
        res,
        req.params.id,
        { allowNavigationQuery: true },
      )) return;
    let sub: any;
    let closed = false;
    try {
      const sse = createSseResponse(res);
      const projectId = req.params.id;
      // The watched directory is resolved once, when the stream opens. A task
      // that still owes its managed worktree resolves to its outer root, and
      // the background activation that later flips the selection to `active`
      // puts the real tree in `<root>/.worktree` — a dot-directory the outer
      // watcher deliberately ignores, so the stream would keep watching an
      // emptied root forever. Follow the root whenever metadata changes, and
      // tell the open view to re-read its inventory once the tree has moved.
      let watchedDir: string | null = null;
      const resolveWatchedDir = (metadata: unknown): string | null => {
        try {
          return resolveProjectDir(PROJECTS_DIR, projectId, metadata);
        } catch {
          return null;
        }
      };
      const watchProjectFiles = (metadata: unknown) => {
        const next = subscribeFileEvents(PROJECTS_DIR, projectId, (evt: any) => {
          sse.send('file-changed', evt);
        }, { metadata });
        watchedDir = resolveWatchedDir(metadata);
        return next;
      };
      const followProjectRoot = () => {
        if (closed) return;
        try {
          const metadata = getProject(db, projectId)?.metadata;
          const nextDir = resolveWatchedDir(metadata);
          // Unresolvable (sandbox-unavailable import) or unchanged: the
          // current subscription still describes the tree the view reads.
          if (!nextDir || nextDir === watchedDir) return;
          const previous = sub;
          sub = watchProjectFiles(metadata);
          if (previous) Promise.resolve(previous.unsubscribe()).catch(() => {});
          // The new watcher starts with `ignoreInitial`, so nothing else
          // would announce the files that now live under the new root.
          sse.send('file-changed', { type: 'file-changed', path: '', kind: 'change' });
        } catch (err) {
          // A failed rebind must not read as a dead subscriber (the sink
          // emitter drops a throwing sink): keep the existing watcher until
          // the next metadata change.
          console.warn('[project-events] failed to follow project root for', projectId, err);
        }
      };
      const projectEventSink = (payload: any) => {
        sse.send(payload.type, payload);
        if (payload?.type === 'project-metadata-changed') followProjectRoot();
      };
      let sinks = activeProjectEventSinks.get(projectId);
      if (!sinks) {
        sinks = new Set();
        activeProjectEventSinks.set(projectId, sinks);
      }
      sinks.add(projectEventSink);
      // Register the sink before reading metadata: a root change that lands
      // between this read and the subscription still reaches followProjectRoot.
      sub = watchProjectFiles(getProject(db, projectId)?.metadata);
      sub.ready.then(() => sse.send('ready', { projectId })).catch(() => {});
      const cleanup = () => {
        closed = true;
        if (sub) {
          const { unsubscribe } = sub;
          sub = null;
          Promise.resolve(unsubscribe()).catch(() => {});
        }
        const currentSinks = activeProjectEventSinks.get(projectId);
        currentSinks?.delete(projectEventSink);
        if (currentSinks?.size === 0) activeProjectEventSinks.delete(projectId);
      };
      res.on('close', cleanup);
      res.on('finish', cleanup);
    } catch (err: any) {
      if (sub) Promise.resolve(sub.unsubscribe()).catch(() => {});
      if (!res.headersSent) sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  // Comments have no workspace binding of their own — thread down the SAME
  // authoritative `enforceWorkspaceProjectMutation` instance so a comment's
  // gate matches its parent project's exactly, instead of comments quietly
  // shipping a second, weaker copy.
  registerProjectConversationRoutes(app, {
    ...ctx,
    enforceWorkspaceProjectMutation,
    authorizeProjectRequest,
    sendApiError,
    runtimeDataDir: RUNTIME_DATA_DIR,
  });

  // ---- Tabs -----------------------------------------------------------------

  app.get('/api/projects/:id/tabs', async (req, res) => {
    if (!getProject(db, req.params.id)) {
      return res.status(404).json({ error: 'project not found' });
    }
    if (!await authorizeProjectReadWithShare(req, res, req.params.id)) return;
    res.json(listTabs(db, req.params.id));
  });

  app.put('/api/projects/:id/tabs', async (req, res) => {
    if (!getProject(db, req.params.id)) {
      return res.status(404).json({ error: 'project not found' });
    }
    if (!await enforceWorkspaceProjectMutation(
      req,
      res,
      sendApiError,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      db,
      req.params.id,
      'writeFiles',
    )) return;
    const { tabs = [], active = null, browserTabs = [] } = req.body || {};
    if (!Array.isArray(tabs) || !tabs.every((t) => typeof t === 'string')) {
      return res.status(400).json({ error: 'tabs must be string[]' });
    }
    if (!Array.isArray(browserTabs)) {
      return res.status(400).json({ error: 'browserTabs must be an array' });
    }
    const incoming: ProjectTabsState = {
      tabs,
      active: typeof active === 'string' ? active : null,
      browserTabs,
    };
    const body = (req.body || {}) as Record<string, unknown>;
    const current = listTabs(db, req.params.id);
    const incomingCleanupAt = typeof body.developmentPreviewCleanupAt === 'number'
      && Number.isFinite(body.developmentPreviewCleanupAt)
      ? body.developmentPreviewCleanupAt
      : 0;
    const incomingOpenedAt = typeof body.developmentPreviewOpenedAt === 'number'
      && Number.isFinite(body.developmentPreviewOpenedAt)
      ? body.developmentPreviewOpenedAt
      : 0;
    const cleanupAt = Math.max(
      current.developmentPreviewCleanupAt ?? 0,
      incomingCleanupAt,
    );
    let next = incoming;
    if (hasDevelopmentPreviewTab(next)) {
      if (incomingOpenedAt > cleanupAt) {
        next.developmentPreviewOpenedAt = incomingOpenedAt;
      } else {
        next = withoutDevelopmentPreviewTab(next);
      }
    } else if (
      hasDevelopmentPreviewTab(current)
      && (current.developmentPreviewOpenedAt ?? 0) > incomingCleanupAt
    ) {
      // A pre-reopen PUT arrived after a newer explicit open. Keep the newer
      // tab instead of letting that stale write close it.
      next = preserveNewerDevelopmentPreview(next, current);
    }
    if (cleanupAt > 0) next.developmentPreviewCleanupAt = cleanupAt;
    else delete next.developmentPreviewCleanupAt;
    if (!hasDevelopmentPreviewTab(next)) delete next.developmentPreviewOpenedAt;
    const result = setTabs(
      db,
      req.params.id,
      next,
    );
    res.json(result);
  });

  app.post('/api/projects/:id/tabs/remove-development-preview', async (req, res) => {
    if (!getProject(db, req.params.id)) {
      return res.status(404).json({ error: 'project not found' });
    }
    if (!await enforceWorkspaceProjectMutation(
      req,
      res,
      sendApiError,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      db,
      req.params.id,
      'writeFiles',
    )) return;
    const requestedAt = typeof req.body?.requestedAt === 'number'
      && Number.isFinite(req.body.requestedAt)
      ? req.body.requestedAt
      : Date.now();
    const current = listTabs(db, req.params.id);
    const cleanupAt = Math.max(
      current.developmentPreviewCleanupAt ?? 0,
      requestedAt,
    );
    let next: ProjectTabsState;
    if ((current.developmentPreviewOpenedAt ?? 0) > cleanupAt) {
      // A delayed cleanup must not close a preview that was legitimately
      // reopened after the close request was issued.
      next = { ...current, developmentPreviewCleanupAt: cleanupAt };
    } else {
      next = {
        ...withoutDevelopmentPreviewTab(current),
        developmentPreviewCleanupAt: cleanupAt,
      };
    }
    res.json(setTabs(db, req.params.id, next));
  });

  // ---- Templates ----------------------------------------------------------
  // User-saved snapshots of a project's HTML files. Surfaced in the
  // "From template" tab of the new-project panel so a user can spin up
  // a fresh project pre-seeded with another project's design as a
  // starting point. Created via the project's Share menu (snapshots
  // every .html file in the project folder at the moment of save).

  app.get('/api/templates', (_req, res) => {
    res.json({ templates: listTemplates(db) });
  });

  app.get('/api/templates/:id', (req, res) => {
    const t = getTemplate(db, req.params.id);
    if (!t) return res.status(404).json({ error: 'not found' });
    res.json({ template: t });
  });

  app.post('/api/templates', async (req, res) => {
    try {
      const { name, description, sourceProjectId } = req.body || {};
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'name required' });
      }
      if (name.length > 100) {
        return res.status(400).json({ error: 'name must be 100 characters or fewer' });
      }
      if (typeof sourceProjectId !== 'string') {
        return res.status(400).json({ error: 'sourceProjectId required' });
      }
      const sourceProject = getProject(db, sourceProjectId);
      if (!sourceProject) {
        return res.status(404).json({ error: 'source project not found' });
      }
      // Snapshot every HTML / sketch / text file in the source project.
      // We deliberately skip binary uploads — templates are about the
      // generated design, not the user's reference imagery.
      const files = await listFiles(PROJECTS_DIR, sourceProjectId, {
        metadata: sourceProject.metadata,
      });
      const snapshot = [];
      for (const f of files) {
        if (f.kind !== 'html' && f.kind !== 'text' && f.kind !== 'code')
          continue;
        const entry = await readProjectFile(
          PROJECTS_DIR,
          sourceProjectId,
          f.name,
          sourceProject.metadata,
        );
        if (entry && Buffer.isBuffer(entry.buffer)) {
          snapshot.push({
            name: f.name,
            content: entry.buffer.toString('utf8'),
          });
        }
      }
      const trimmedName = name.trim();
      const descValue = typeof description === 'string' ? description : null;
      const existing = findTemplateByNameAndProject(db, trimmedName, sourceProjectId);
      let t;
      if (existing) {
        t = updateTemplate(db, existing.id, {
          description: descValue,
          files: snapshot,
        });
      } else {
        t = insertTemplate(db, {
          id: randomId(),
          name: trimmedName,
          description: descValue,
          sourceProjectId,
          files: snapshot,
          createdAt: Date.now(),
        });
      }
      res.json({ template: t });
    } catch (err: any) {
      res.status(400).json({ error: String(err) });
    }
  });

  app.delete('/api/templates/:id', (req, res) => {
    deleteTemplate(db, req.params.id);
    res.json({ ok: true });
  });

  return { coverHelpers };
}

export interface RegisterProjectArtifactRoutesDeps extends RouteDeps<'http' | 'uploads' | 'paths' | 'node' | 'artifacts'> {}

export function registerProjectArtifactRoutes(app: Express, ctx: RegisterProjectArtifactRoutesDeps) {
  const { upload } = ctx.uploads;
  const { ARTIFACTS_DIR } = ctx.paths;
  const { path, fs } = ctx.node;
  const { sanitizeSlug, lintArtifact, renderFindingsForAgent } = ctx.artifacts;
  app.post('/api/upload', upload.array('images', 8), (req, res) => {
    const files = ((req.files || []) as any[]).map((f: any) => ({
      name: f.originalname,
      path: f.path,
      size: f.size,
    }));
    res.json({ files });
  });

  // Persist a generated artifact (HTML) to disk so the user can re-open it
  // in their browser or hand it off. Returns the on-disk path + a served URL.
  // The body is also passed through the anti-slop linter; findings are
  // returned alongside the path so the UI can render a P0/P1 badge and the
  // chat layer can splice them into a system reminder for the agent.
  app.post('/api/artifacts/save', (req, res) => {
    try {
      const { identifier, title, html } = req.body || {};
      if (typeof html !== 'string' || html.length === 0) {
        return res.status(400).json({ error: 'html required' });
      }
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const slug = sanitizeSlug(identifier || title || 'artifact');
      const dir = path.join(ARTIFACTS_DIR, `${stamp}-${slug}`);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'index.html');
      fs.writeFileSync(file, html, 'utf8');
      const findings = lintArtifact(html);
      res.json({
        path: file,
        url: `/artifacts/${path.basename(dir)}/index.html`,
        lint: findings,
      });
    } catch (err: any) {
      res.status(500).json({ error: String(err) });
    }
  });

  // Standalone lint endpoint — POST raw HTML, get findings back.
  // The chat layer uses this to lint streamed-in artifacts without writing
  // them to disk first, so a P0 issue can be surfaced before save.
  // Request/response are typed against the shared contract so a producer
  // change that breaks the wire shape fails compilation here.
  app.post('/api/artifacts/lint', (req, res) => {
    try {
      const { html } = (req.body ?? {}) as Partial<LintArtifactRequest>;
      if (typeof html !== 'string' || html.length === 0) {
        return res.status(400).json({ error: 'html required' });
      }
      const findings = lintArtifact(html);
      const payload: LintArtifactResponse = {
        findings,
        agentMessage: renderFindingsForAgent(findings),
      };
      res.json(payload);
    } catch (err: any) {
      res.status(500).json({ error: String(err) });
    }
  });

}

function taskContextProjectFromDetection(
  detection: VueArtifactDetection,
): TaskContextProject {
  return {
    framework: detection.framework,
    isVue: detection.framework === null ? null : detection.framework === 'vue',
    status: detection.status,
    ...(detection.message ? { message: detection.message } : {}),
  };
}

export interface RegisterProjectFileRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'uploads' | 'node' | 'projectStore' | 'projectFiles' | 'documents' | 'artifacts' | 'projectPreviewScopes' | 'collabSync'> {
  /**
   * Second-stage detection for a page the static rules classified as a single
   * view. It receives the page and its local script sources. Optional so
   * existing route tests keep their narrow dependency set.
   */
  detectMultiViewHtmlWithCli?: (
    source: { html: string; scripts: readonly string[] },
    options?: { signal?: AbortSignal },
  ) => Promise<boolean>;
  dependencyToolAuth?: ReturnType<typeof createToolRequestAuth>;
  dependencyActorIdentity?: () => string | null;
  isApiTokenAuthorization?: (authorization: string | undefined) => boolean;
  authorizeProjectToolRequest?: import('../../collab/project-request-authority.js').AuthorizeProjectToolRequest;
  applicationPreviews?: ApplicationPreviews;
  verifyWorkspaceRequestAuthority?: VerifyWorkspaceRequestAuthority;
  authorizeProjectRequest?: AuthorizeProjectRequest;
  /** Startup-hydrated O(1) quarantine lookup for stale Team mirrors. */
  isProjectRevoked?: (projectId: string) => boolean;
  /** Durable first-open placeholder stamp lookup. */
  isProjectUnmaterializedPlaceholder?: (projectId: string) => boolean;
  /** Desktop renderer for screenshots (PDF/PNG). Null when not in desktop env. */
  desktopArtifactExporter?: ((input: any) => Promise<{ ok: boolean; path?: string }>) | null;
  /** Ref to the daemon's own URL, for building baseHref in screenshot rendering. */
  daemonUrlRef?: { current: string };
  /** HDW cloud client for team project cover_digest updates. Null when not configured. */
  hdwCloudClient?: {
    getTeamProject?: import('../../integrations/hdw-cloud.js').HdwCloudClient['getTeamProject'];
    pullResource?: import('../../integrations/hdw-cloud.js').HdwCloudClient['pullResource'];
    listTeamProjects?(workspaceId: string, folderId?: string | null): Promise<Array<{
      projectId: string;
      coverDigest?: string | null;
      syncState?: string;
    }>>;
    upsertTeamProject?(workspaceId: string, projectId: string, input: Record<string, unknown>): Promise<unknown>;
  } | null;
  /** Broadcast cover changes when uploads regenerate the entry screenshot. */
  notifyTeamProjectCoverChanged?: (workspaceId: string, projectId: string) => void;
  notifyProjectCoverChanged?: (workspaceId: string, projectId: string, coverDigest: string) => void;
  /** Gate cover capture behind in-flight content pulls and version mirrors. */
  waitForProjectContentSync?: (projectId: string) => Promise<boolean>;
  /**
   * Thin signal to every open `/api/projects/:id/events` stream. Entering a
   * task through its file inventory warms a worktree the task still owes, and
   * that background write must reach an open view once it lands.
   */
  notifyProjectMetadataChanged?: (projectId: string) => void;
  /** Injectable for route tests and for keeping Vue classification in one place. */
  inspectProjectVueArtifacts?: typeof inspectProjectVueArtifacts;
  /**
   * Push one freshly written task-directory path into this task's Git runner.
   * The task directory is the authority for the paths it owns, so a direct
   * edit must reach the runner without waiting for a watcher event.
   */
  syncGitRuntimeMirrorPath?: (
    taskRoot: string,
    runtimeRoot: string,
    relativePath: string,
  ) => Promise<void>;
}

export function registerProjectFileRoutes(app: Express, ctx: RegisterProjectFileRoutesDeps) {
  const { db } = ctx;
  const { sendApiError, sendMulterError } = ctx.http;
  // The design-token suggestion route reads the design-system roots to resolve
  // a project's tokens, so this scope needs them alongside PROJECTS_DIR.
  const { PROJECTS_DIR, DESIGN_SYSTEMS_DIR, USER_DESIGN_SYSTEMS_DIR, RUNTIME_DATA_DIR } = ctx.paths;
  const htmlPreviewStatusCache = new HtmlPreviewStatusCache(RUNTIME_DATA_DIR);
  const renderThumbnails = createHtmlThumbnailCache();
  /**
   * Push one freshly written task file into this task's Git runner.
   *
   * The task directory is the authority for the paths it owns, so a direct
   * edit has to reach the runner instead of waiting for a watcher event. A
   * task without a runner has nothing to synchronize into; the runner that is
   * created later mirrors the whole task directory.
   */
  const mirrorTaskFileToGitRunner = async (
    projectId: string,
    metadata: ProjectMetadata | null | undefined,
    relativePath: string,
  ): Promise<void> => {
    if (!ctx.syncGitRuntimeMirrorPath || !hasGitWorktreeMetadata(metadata)) return;
    const selection = metadata!.defaultGitBranch!;
    let runnerRoot: string;
    try {
      runnerRoot = gitContextRunnerPath(
        RUNTIME_DATA_DIR,
        selection.repositoryUrl.trim(),
        selection.branch.trim(),
        projectId,
      );
    } catch {
      return;
    }
    if (!(await stat(runnerRoot).catch(() => null))?.isDirectory()) return;
    await ctx.syncGitRuntimeMirrorPath(
      resolveProjectWorktreeRoot(PROJECTS_DIR, projectId, metadata),
      runnerRoot,
      relativePath,
    ).catch((error: unknown) => {
      console.warn(
        `[project-files] task file could not be mirrored into the Git runner for ${projectId}:`,
        error instanceof Error ? error.message : error,
      );
    });
  };
  const { upload } = ctx.uploads;
  const { fs } = ctx.node;
  const { getProject, getWorkspaceProject, getWorkspaceProjectByProjectId, updateProject } = ctx.projectStore;
  const { desktopArtifactExporter, daemonUrlRef, hdwCloudClient } = ctx;
  const authorizeProjectRequest =
    ctx.authorizeProjectRequest ??
    createAuthorizeProjectRequest({
      db,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      isProjectRevoked: (_db, projectId) =>
        ctx.isProjectRevoked?.(projectId) ?? false,
      isProjectUnmaterializedPlaceholder: (_db, projectId) =>
        ctx.isProjectUnmaterializedPlaceholder?.(projectId) ?? false,
      ...(ctx.verifyWorkspaceRequestAuthority
        ? { verifyWorkspaceRequestAuthority: ctx.verifyWorkspaceRequestAuthority }
        : {}),
      sendApiError,
    });
 const enforceWorkspaceProjectMutation = createEnforceWorkspaceProjectMutation(
   ctx.verifyWorkspaceRequestAuthority,
   undefined,
   authorizeProjectRequest,
 );
 // Share-aware read authorization: if a share record exists for this project
 // + the current user, skip workspace-membership authorization.
 async function authorizeProjectReadWithShare(
   req: any,
   res: Response,
   projectId: string,
   options?: { allowNavigationQuery?: boolean },
 ): Promise<boolean> {
   try {
     const shareAuthorized = Boolean(
       await ctx.collabSync?.resolveShareAccess?.(projectId, req) ?? false,
     );
     if (shareAuthorized) return true;
   } catch {
     // Share lookup failed. A Shared-space mirror still fails closed below;
     // ordinary workspace projects may continue through regular authorization.
   }
   const binding = getWorkspaceProjectByProjectId(db, projectId);
   const sharedSpaceMirrorRequiresGrant = binding?.workspaceId === getSharedSpaceTeamId()
     && binding.visibility === 'team'
     && binding.createdByWorkspaceMemberId !== getSharedSpaceMemberId();
   if (sharedSpaceMirrorRequiresGrant) {
     sendApiError(
       res,
       403,
       'WORKSPACE_PROJECT_SHARE_REQUIRED',
       'shared project access is no longer granted',
     );
     return false;
   }
   return authorizeProjectRequest(req, res, projectId, {
     mode: 'read',
     ...(options?.allowNavigationQuery ? { allowNavigationQuery: true } : {}),
   });
 }
 const requestCanWriteWorkspaceProject = createWorkspaceProjectWriteAuthorityCheck(
    ctx.verifyWorkspaceRequestAuthority,
    ctx.isProjectUnmaterializedPlaceholder,
  );
  const { listFiles, listProjectFolders, createProjectFolder, deleteProjectFolder, searchProjectFiles, readProjectFile, resolveProjectDir, resolveProjectFilePath, parseByteRange, renameProjectFile, deleteProjectFile, writeProjectFile, sanitizeName, sanitizePath, ensureProject } = ctx.projectFiles;
  const checkDependencyAccess = (metadata?: ProjectMetadata | null) => ctx.projectFiles.checkTaskDependencyAccess
    ? ctx.projectFiles.checkTaskDependencyAccess(metadata)
    : checkTaskDependencyAccess(metadata?.runtimeDependencies);
  const beginPreviewDependencyAccess: ((metadata?: ProjectMetadata | null) => ReturnType<typeof beginTaskDependencyAccess>) | undefined =
    ctx.projectFiles.beginTaskDependencyAccess;
  const { buildDocumentPreview } = ctx.documents;
  const { validateArtifactManifestInput } = ctx.artifacts;
  const { projectPreviewScopes } = ctx;
  const resolveProjectContext = async (task: { id: string }): Promise<TaskContextProject | undefined> => {
    try {
      const latest = getProject(db, task.id);
      if (!latest) return undefined;
      const cachedDetection = completeVueArtifactDetectionFromMetadata(latest.metadata);
      if (cachedDetection) {
        return taskContextProjectFromDetection(cachedDetection);
      }
      if (!hasGitWorktreeMetadata(latest.metadata)) return undefined;
      return {
        framework: null,
        isVue: null,
        status: 'unresolved',
        message: 'Vue classification is pending Git workspace initialization',
      };
    } catch (error) {
      return {
        framework: null,
        isVue: null,
        status: 'unresolved',
        message: `Vue classification is unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  };
  registerProjectDependencyRoutes(app, {
    getTask: (id) => getProject(db, id),
    updateMetadata: (id, metadata) => { updateProject(db, id, { metadata }); },
    resolveTaskDir: (task) => resolveProjectDir(PROJECTS_DIR, task.id, task.metadata),
    authorizeRead: authorizeProjectReadWithShare,
    authorizeWrite: (req, res, taskId) => enforceWorkspaceProjectMutation(
      req, res, sendApiError, getWorkspaceProject, getWorkspaceProjectByProjectId, db, taskId, 'writeFiles',
    ),
    authorizeAcquisition: async (req, res, taskId, operation = 'project:acquire-dependency') => {
      const authorization = req.get('authorization');
      if (authorization && !ctx.isApiTokenAuthorization?.(authorization)) {
        const grant = ctx.dependencyToolAuth?.authorizeToolRequest(req, res, operation, { endpoint: operation === 'project:context' ? PROJECT_CONTEXT_TOOL_ENDPOINT : PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT });
        if (!grant) {
          if (!res.headersSent) sendApiError(res, 401, 'TOOL_TOKEN_INVALID', 'A valid resource acquisition grant is required');
          return false;
        }
        if (!grant.actorIdentity || grant.actorIdentity !== ctx.dependencyActorIdentity?.()) {
          sendApiError(res, 403, 'DEPENDENCY_ACCESS_DENIED', 'The generation account changed');
          return false;
        }
        if (ctx.dependencyToolAuth!.requestProjectOverride(taskId, grant.projectId)) {
          sendApiError(res, 403, 'FORBIDDEN', 'tool token belongs to a different task');
          return false;
        }
        if (operation === 'project:context' && req.body?.operation === 'release-pack' && req.body.runId !== grant.runId) {
          sendApiError(res, 403, 'DEPENDENCY_ACCESS_DENIED', 'Release packs must be staged in the calling run');
          return false;
        }
        const allowed = Boolean(await ctx.authorizeProjectToolRequest?.(res, taskId, { mode: 'write', capability: 'writeFiles' }));
        if (allowed && grant.actorIdentity !== ctx.dependencyActorIdentity?.()) {
          sendApiError(res, 403, 'DEPENDENCY_ACCESS_DENIED', 'The generation account changed');
          return false;
        }
        return allowed;
      }
      return enforceWorkspaceProjectMutation(req, res, sendApiError, getWorkspaceProject, getWorkspaceProjectByProjectId, db, taskId, 'writeFiles');
    },
    ...(ctx.projectFiles.acquireTaskDependency ? { acquire: ctx.projectFiles.acquireTaskDependency } : {}),
    ...(ctx.projectFiles.useTaskContext ? { context: ctx.projectFiles.useTaskContext } : {}),
    resolveProjectContext,
    sendError: sendApiError,
  });
  const projectPreviewIframeSandbox = 'allow-scripts allow-forms';
  const HTML_POWERED_PREVIEW_HINT_SCAN_MAX_BYTES = 128 * 1024 * 1024;
  const projectPreviewCsp = [
    `sandbox ${projectPreviewIframeSandbox}`,
    "default-src 'self' data: blob:",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; ');
  const previewScopeRe = /^[A-Za-z0-9_-]{8,128}$/u;

  function setProjectPreviewHeaders(res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', projectPreviewCsp);
  }

  type ReadonlyPreviewFile = { mime: string; buffer: Buffer };
  type ReadonlyPreviewSnapshot = {
    scope: string;
    localRevision: string;
    files: Map<string, ReadonlyPreviewFile>;
    bytes: number;
  };
  const readonlySnapshots = new Map<string, ReadonlyPreviewSnapshot>();
  const restoringReadonlySnapshots = new Map<string, Promise<ReadonlyPreviewSnapshot | null>>();
  const maxReadonlyPreviewBytes = 32 * 1024 * 1024;
  const maxInlinePublishedSourceBytes = 64 * 1024;

  function touchReadonlySnapshot(key: string, snapshot: ReadonlyPreviewSnapshot) {
    readonlySnapshots.delete(key);
    readonlySnapshots.set(key, snapshot);
    if (readonlySnapshots.size > 2) readonlySnapshots.delete(readonlySnapshots.keys().next().value!);
  }

  async function resolveReadonlyPreview(
    req: unknown,
    taskId: string,
    entry: string,
    metadata: ProjectMetadata | null,
    version: number,
    restore?: { scope: string; binding: PublishedProjectPreview },
  ): Promise<ReadonlyPreviewSnapshot | null> {
    const actor = ctx.dependencyActorIdentity?.();
    const cloud = ctx.hdwCloudClient;
    if (!actor || !cloud?.getTeamProject || !cloud.pullResource || !ctx.verifyWorkspaceRequestAuthority) return null;
    const verified = await ctx.verifyWorkspaceRequestAuthority(req);
    if (!verified.ok || verified.context.workspaceType !== 'team' || verified.context.role === 'guest') return null;
    const { workspaceId, workspaceMemberId, role } = verified.context;
    if (getWorkspaceProjectByProjectId(db, taskId)?.workspaceId !== workspaceId) return null;
    const task = await cloud.getTeamProject(workspaceId, taskId);
    if (!task) return null;
    const published = await cloud.pullResource(workspaceId, task.resourceId);
    if (!published?.versionId || published.version !== version) return null;
    const entries = published.manifest.entries.filter(file => validOverviewPath(file.path) && !isTaskProcessPath(file.path));
    if (entries.length > 1000 || !entries.some(file => file.path === entry)) return null;
    const bytes = entries.reduce((total, file) => total + file.size, 0);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxReadonlyPreviewBytes) return null;
    const dependencies = JSON.stringify(metadata?.runtimeDependencies ?? []);
    const key = JSON.stringify([
      actor, workspaceId, workspaceMemberId, role, taskId, task.resourceId, version, published.versionId, dependencies,
    ]);
    if (restore && restore.binding.snapshotKey !== key) return null;
    const fileDigests = new Map(entries.map(file => [file.path, file]));
    const readLocalRevision = async () => {
      const local = (await listFiles(PROJECTS_DIR, taskId, { metadata }) as ProjectFile[])
        .filter(file => validOverviewPath(file.name) && !isTaskProcessPath(file.name));
      if (local.length !== entries.length || local.some(file => fileDigests.get(file.name)?.size !== file.size)) return null;
      return JSON.stringify(local.map(file => [file.name, file.size, file.mtime]).sort());
    };
    const localRevision = await readLocalRevision();
    if (localRevision === null || ctx.dependencyActorIdentity?.() !== actor) return null;
    const cached = readonlySnapshots.get(key);
    if (cached?.localRevision === localRevision && projectPreviewScopes.validate(taskId, cached.scope)) {
      touchReadonlySnapshot(key, cached);
      return cached;
    }
    const files = new Map<string, ReadonlyPreviewFile>();
    for (const file of entries) {
      if (!/^[a-f0-9]{64}$/u.test(file.digest) || !Number.isSafeInteger(file.size) || file.size < 0) return null;
      const local = await readProjectFile(PROJECTS_DIR, taskId, file.path, metadata);
      if (local.name !== file.path || local.buffer.length !== file.size
        || createHash('sha256').update(local.buffer).digest('hex') !== file.digest) return null;
      files.set(file.path, { mime: local.mime, buffer: local.buffer });
    }
    if (await readLocalRevision() !== localRevision || ctx.dependencyActorIdentity?.() !== actor) return null;
    const retained = readonlySnapshots.get(key);
    if (retained?.localRevision === localRevision && projectPreviewScopes.validate(taskId, retained.scope)) {
      touchReadonlySnapshot(key, retained);
      return retained;
    }
    if (restore && !projectPreviewScopes.validate(taskId, restore.scope)) return null;
    const scope = restore?.scope ?? projectPreviewScopes.mint(taskId, {
      workspaceId, workspaceMemberId,
      publishedPreview: { snapshotKey: key, actor, role, entry, version, dependencies },
    });
    const snapshot = { scope, localRevision, files, bytes };
    touchReadonlySnapshot(key, snapshot);
    return snapshot;
  }

  function restoreReadonlySnapshot(
    taskId: string,
    scope: string,
    workspace: ProjectPreviewWorkspace,
    binding: PublishedProjectPreview,
    metadata: ProjectMetadata | null,
  ) {
    const inFlight = restoringReadonlySnapshots.get(scope);
    if (inFlight) return inFlight;
    // Iframe navigations have no workspace headers. Verify the membership
    // bound at issuance using the same authority check as preview preparation.
    const headers: Record<string, string> = {
      'x-od-workspace-id': workspace.workspaceId,
      'x-od-workspace-member-id': workspace.workspaceMemberId,
      'x-od-workspace-type': 'team',
      'x-od-workspace-role': binding.role,
    };
    const request = { get: (name: string) => headers[name] };
    const pending = resolveReadonlyPreview(request, taskId, binding.entry, metadata, binding.version, { scope, binding })
      .catch(() => null)
      .finally(() => { restoringReadonlySnapshots.delete(scope); });
    restoringReadonlySnapshots.set(scope, pending);
    return pending;
  }

  // "Powered preview" headers — the opposite trade-off from setProjectPreviewHeaders.
  // Real WebGL / Web Worker / WASM sites (Gaussian-splat viewers, physics demos,
  // ffmpeg.wasm, threaded renderers) need capabilities the opaque-origin preview
  // sandbox blocks: same-origin Workers, real Web Storage, and — for threaded
  // WASM — SharedArrayBuffer, which requires the document to be crossOriginIsolated.
  //
  // `Document-Isolation-Policy: isolate-and-credentialless` grants the SERVED
  // document its own cross-origin-isolated agent cluster WITHOUT requiring the
  // embedding app to opt the whole page into COOP/COEP. That is the key that
  // unlocks SharedArrayBuffer for just this iframe. The `credentialless` variant
  // (vs `require-corp`) still lets artifacts pull no-cors cross-origin
  // subresources (CDN fonts/images) — those loads just drop credentials — so
  // enabling isolation does not blank out otherwise-working artifacts.
  //
  // The web host renders the powered iframe with `allow-same-origin` at the
  // daemon's host-swapped preview origin (see
  // apps/web/src/runtime/powered-preview.ts), so this document gets same-origin
  // Workers/storage for sibling /powered assets while the shared /api
  // middleware rejects browser requests from that origin to normal daemon APIs.
  function setPoweredPreviewHeaders(res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Document-Isolation-Policy', 'isolate-and-credentialless');
    // Let cross-origin-isolated contexts embed these bytes (the doc + its
    // worker/wasm/asset subresources under the same /powered prefix).
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    // No CORS headers: powered documents and their relative subresources load
    // from the same /powered loopback origin. Foreign browser origins must not
    // get read access to project files by adding an Origin header.
    res.removeHeader('Content-Security-Policy');
  }

  function rejectInternalVersionPath(res: Response, value: unknown): boolean {
    if (!isProjectFileVersionPath(value)) return false;
    sendApiError(res, 404, 'FILE_NOT_FOUND', 'file not found');
    return true;
  }

  function normalizeProjectFileVersionSource(value: unknown): ProjectFileVersionSource | undefined {
    return value === 'ai' || value === 'manual' || value === 'restore' ? value : undefined;
  }

  function parseProjectFileVersionSourceInput(
    value: unknown,
    fieldName: 'source' | 'versionSource',
  ): ProjectFileVersionSource | undefined {
    if (value === undefined || value === null) return undefined;
    const normalized = normalizeProjectFileVersionSource(value);
    if (normalized) return normalized;
    throw new Error(`invalid ${fieldName}; expected one of: ai, manual, restore`);
  }

  function requestProjectFileVersionSource(value: unknown): ProjectFileVersionSource {
    return parseProjectFileVersionSourceInput(value, 'source') ?? 'manual';
  }

  function requestProjectFileVersionUploadSource(body: any): ProjectFileVersionSource {
    const hasVersionSource = body?.versionSource !== undefined && body?.versionSource !== null;
    return parseProjectFileVersionSourceInput(
      hasVersionSource ? body.versionSource : body?.source,
      hasVersionSource ? 'versionSource' : 'source',
    ) ?? 'manual';
  }

  function latestProjectPrompt(project: any): { prompt: string | null; promptSource?: Extract<ProjectFileVersionPromptSource, 'message' | 'project'> } {
    try {
      const row = db.prepare(
        `SELECT m.content
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE c.project_id = ?
            AND m.role = 'user'
            AND LENGTH(TRIM(m.content)) > 0
          ORDER BY COALESCE(m.ended_at, m.started_at, m.created_at, 0) DESC,
                   m.position DESC
          LIMIT 1`,
      ).get(project?.id) as { content?: string } | undefined;
      if (typeof row?.content === 'string' && row.content.trim()) {
        return { prompt: row.content.trim(), promptSource: 'message' };
      }
    } catch {
      // Prompt provenance is best-effort; versions still save without it.
    }
    if (typeof project?.pendingPrompt === 'string' && project.pendingPrompt.trim()) {
      return { prompt: project.pendingPrompt.trim(), promptSource: 'project' };
    }
    if (typeof project?.pending_prompt === 'string' && project.pending_prompt.trim()) {
      return { prompt: project.pending_prompt.trim(), promptSource: 'project' };
    }
    return { prompt: null };
  }

  type HtmlVersionOverride = {
    prompt?: string | null;
    promptSource?: ProjectFileVersionPromptSource;
    source?: ProjectFileVersionSource;
    label?: string | null;
    parentVersionId?: string;
  };

  function htmlVersionOptions(
    project: any,
    override?: HtmlVersionOverride,
  ): {
    prompt: string | null;
    promptSource?: ProjectFileVersionPromptSource;
    source?: ProjectFileVersionSource;
    label?: string;
    parentVersionId?: string;
  } {
    const fallbackPromptInfo = latestProjectPrompt(project);
    const prompt = override?.prompt !== undefined
      ? (typeof override.prompt === 'string' && override.prompt.trim() ? override.prompt.trim() : null)
      : (override?.source === 'manual' || override?.source === 'restore' ? null : fallbackPromptInfo.prompt);
    const promptSource = override?.promptSource
      ?? (override?.source === 'manual'
        ? 'manual'
        : override?.source === 'restore'
          ? 'restore'
          : fallbackPromptInfo.promptSource);
    const versionOptions: {
      prompt: string | null;
      promptSource?: ProjectFileVersionPromptSource;
      source?: ProjectFileVersionSource;
      label?: string;
      parentVersionId?: string;
    } = {
      prompt,
    };
    if (promptSource) versionOptions.promptSource = promptSource;
    if (override?.source) versionOptions.source = override.source;
    if (typeof override?.label === 'string' && override.label.trim()) {
      versionOptions.label = override.label.trim();
    }
    if (typeof override?.parentVersionId === 'string' && override.parentVersionId.trim()) {
      versionOptions.parentVersionId = override.parentVersionId.trim();
    }
    return versionOptions;
  }

  type HtmlVersionLock = {
    ensureCurrentVersion: (
      content: string,
      options?: ReturnType<typeof htmlVersionOptions>,
    ) => Promise<ProjectFileVersion | null>;
    createVersion: (
      content: string,
      options?: ReturnType<typeof htmlVersionOptions>,
    ) => Promise<ProjectFileVersion>;
    matchVersionContent: (
      content: string,
      versionId?: string,
    ) => Promise<{
      status: 'matched' | 'missing_version' | 'digest_mismatch' | 'unknown';
      version: ProjectFileVersion | null;
    }>;
  };

  async function matchedHtmlParentVersionId(
    project: any,
    fileName: string,
    requestedParentVersionId: unknown,
    versionLock: HtmlVersionLock,
  ): Promise<string | undefined> {
    if (typeof requestedParentVersionId !== 'string' || !requestedParentVersionId.trim()) {
      return undefined;
    }
    const parentVersionId = requestedParentVersionId.trim();
    try {
      const existing = await readProjectFile(
        PROJECTS_DIR,
        project.id,
        fileName,
        project.metadata,
      );
      const match = await versionLock.matchVersionContent(
        existing.buffer.toString('utf8'),
        parentVersionId,
      );
      return match.status === 'matched' && match.version?.id === parentVersionId
        ? parentVersionId
        : undefined;
    } catch {
      // Missing/unreadable pre-edit bytes cannot prove lineage. The write may
      // still proceed, but the new checkpoint must not inherit an origin.
      return undefined;
    }
  }

  function htmlVersionCaptureWarning(err: unknown): ProjectFileVersionWarning {
    const message = err instanceof Error ? err.message : String(err);
    return {
      code: 'PROJECT_FILE_VERSION_CAPTURE_FAILED',
      message: `HTML version could not be saved: ${message}`,
    };
  }

  async function tryEnsureLockedHtmlCurrentVersion(
    project: any,
    fileName: string,
    content: string,
    ensureCurrentVersion: HtmlVersionLock['ensureCurrentVersion'],
    override?: HtmlVersionOverride,
  ): Promise<{ version: ProjectFileVersion | null; versionWarning?: ProjectFileVersionWarning }> {
    if (!/\.html?$/i.test(fileName)) return { version: null };
    try {
      return { version: await ensureCurrentVersion(content, htmlVersionOptions(project, override)) };
    } catch (err) {
      return { version: null, versionWarning: htmlVersionCaptureWarning(err) };
    }
  }

  function fileFromVersionHistory(fileName: string, versions: ProjectFileVersion[]): ProjectFile | null {
    const latest = versions.at(-1);
    if (!latest) return null;
    return {
      name: latest.fileName || fileName,
      path: latest.fileName || fileName,
      type: 'file',
      size: latest.size,
      mtime: latest.createdAt,
      kind: latest.kind,
      mime: latest.mime,
    };
  }

  // Lets a browser (or the desktop export window, which shares the same Chromium
  // session/cache as the web UI) reuse already-downloaded fonts/CSS/images
  // across loads instead of re-fetching them every time — covers, live preview,
  // and screenshot export all hit /raw/. The ETag/Last-Modified are derived from
  // the file's size+mtime, so any agent rewrite changes them and busts the cache
  // immediately; `no-cache` means "always revalidate" (never serve stale without
  // asking), so a 304 only happens when the bytes are genuinely unchanged.
  function setRawRevalidationHeaders(res: Response, meta: { size: number; mtime: number }): string {
    const mtime = Math.floor(meta.mtime);
    const etag = `W/"${meta.size.toString(16)}-${mtime.toString(16)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', new Date(mtime).toUTCString());
    res.setHeader('Cache-Control', 'no-cache');
    return etag;
  }

  function rawRequestIsFresh(req: any, etag: string, mtimeMs: number): boolean {
    // If-None-Match is authoritative when present (RFC 9110 §13.1.3): freshness
    // is decided solely by whether the ETag matches — do NOT fall through to
    // If-Modified-Since. Otherwise a same-second rewrite (ETag changes
    // immediately, but Last-Modified is identical at HTTP-date second
    // granularity) would 304 stale-but-changed bytes when a client sends both a
    // non-matching ETag and the current If-Modified-Since.
    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string') {
      return ifNoneMatch.split(',').some((tag) => tag.trim() === etag);
    }
    const ifModifiedSince = req.headers['if-modified-since'];
    if (typeof ifModifiedSince === 'string') {
      const since = Date.parse(ifModifiedSince);
      // Last-Modified is second-resolution, so compare at second granularity.
      if (Number.isFinite(since) && Math.floor(mtimeMs / 1000) * 1000 <= since) return true;
    }
    return false;
  }

  // RFC 9110 §13.1.5: a Range request with If-Range may only be served as 206
  // when the If-Range validator still matches the current representation; if it
  // doesn't (the file changed), the range must be ignored and the full current
  // file returned, so a resumed download can't splice stale + fresh bytes.
  //
  // §13.1.5 also requires the entity-tag form to use a STRONG validator. Our
  // ETag is weak (`W/"size-mtime"` — size+mtime is not byte-exact), so an
  // entity-tag If-Range can never authorize partial content: a same-size rewrite
  // or mtime-granularity collision could otherwise splice stale + fresh bytes
  // under a matching weak tag. We therefore reject ALL entity-tag If-Range values
  // (weak ones explicitly; a strong `"…"` never equals our weak ETag anyway) and
  // honor only the date form.
  function ifRangeAllowsPartial(req: any, _etag: string, mtimeMs: number): boolean {
    const ifRange = req.headers['if-range'];
    if (typeof ifRange !== 'string' || ifRange.length === 0) return true; // no If-Range → honor Range
    const value = ifRange.trim();
    // Any entity-tag (weak `W/"…"` or strong `"…"`) → not a strong match against
    // our weak validator → fall back to the full 200.
    if (value.startsWith('"') || value.startsWith('W/')) return false;
    // Date form: honor the range only if the file has NOT changed since (its
    // current Last-Modified is at/before the If-Range date).
    const since = Date.parse(value);
    return Number.isFinite(since) && Math.floor(mtimeMs / 1000) * 1000 <= since;
  }

  async function detectHtmlPreviewHints(meta: {
    filePath: string;
    mime: string;
    size: number;
  }): Promise<ProjectFileTextPreviewResponse['poweredPreview'] & { hasNestedSrcdoc?: boolean }> {
    if (!/^text\/html(?:;|$)/i.test(meta.mime)) {
      return { required: false, scannedBytes: 0, complete: true };
    }
    const scanLimit = Math.min(meta.size, HTML_POWERED_PREVIEW_HINT_SCAN_MAX_BYTES);
    if (scanLimit <= 0) {
      return { required: false, scannedBytes: 0, complete: true };
    }

    let scannedBytes = 0;
    const scanner = createPoweredPreviewScanner();
    let hasNestedSrcdoc = false;
    let powered = false;
    let tail = '';
    const decoder = new TextDecoder();
    for await (const chunk of fs.createReadStream(meta.filePath, {
      start: 0,
      end: scanLimit - 1,
      highWaterMark: 256 * 1024,
    })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      scannedBytes += buffer.byteLength;
      const text = decoder.decode(buffer, { stream: true });
      if (!hasNestedSrcdoc) {
        // A property name or setAttribute call can straddle two stream chunks.
        const sample = tail + text;
        hasNestedSrcdoc = previewHtmlWritesSrcdoc(sample);
        tail = sample.slice(-128);
      }
      // A Worker can occur well before the portal writes its first
      // iframe. Stop parsing scripts once found, but finish the bounded
      // srcdoc search for documents eligible for interactive preloading.
      powered ||= scanner.write(text);
      if (powered && (hasNestedSrcdoc || meta.size > PREVIEW_NESTED_PRELOAD_MAX_HTML_BYTES)) break;
    }

    return {
      hasNestedSrcdoc,
      required: powered || (scannedBytes >= meta.size && scanner.end(decoder.decode())),
      scannedBytes,
      complete: scannedBytes >= meta.size,
    };
  }

  async function sendProjectFile(
    req: any,
    res: Response,
    projectId: string,
    relPath: string,
    metadata?: unknown,
    beforeSend?: (mime: string) => void,
    transformFile?: (file: { mime: string; buffer: Buffer }) => Buffer | string | Promise<Buffer | string>,
    revalidate = false,
  ) {
    if (isTaskProcessPath(relPath)) {
      return sendApiError(res, 403, 'PROCESS_FILE_NOT_RUNTIME', 'Process materials are not application runtime assets');
    }
    const runtimeMetadata = metadata as ProjectMetadata | undefined;
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    const dependencyAuthority = await checkDependencyAccess(runtimeMetadata);
    const meta = await resolveProjectFilePath(
      PROJECTS_DIR,
      projectId,
      relPath,
      metadata,
      controller.signal,
    );
    if (isTaskProcessPath(meta.name)) {
      return sendApiError(res, 403, 'PROCESS_FILE_NOT_RUNTIME', 'Process materials are not application runtime assets');
    }
    const isStreamed = meta.mime.startsWith('video/') || meta.mime.startsWith('audio/');
    const shouldStreamBody = isStreamed || !transformFile;
    // A transform (the Vite dev-entry -> dist/index.html substitution, or preview
    // bridge injection) can replace the response bytes — but only for HTML. For
    // HTML the source file's mtime/size is NOT a valid validator, so its ETag is
    // computed from the actual sent bytes after the transform. Everything else
    // (assets, fonts, images, streamed media — where the transform is a no-op)
    // keeps the fast mtime ETag with an early 304.
    const willSubstitute =
      !isStreamed && !!transformFile && /^text\/html(?:;|$)/i.test(meta.mime);
    // Streaming and metadata-only 304 responses can send without the buffered
    // read's completion check. Buffered responses already recheck after I/O.
    if (shouldStreamBody || (revalidate && !willSubstitute)) await dependencyAuthority.recheck();
    beforeSend?.(meta.mime);

    let currentEtag: string | null = null;
    if (revalidate && !willSubstitute) {
      currentEtag = setRawRevalidationHeaders(res, meta);
      if (rawRequestIsFresh(req, currentEtag, meta.mtime)) {
        return res.status(304).end();
      }
    }

    if (shouldStreamBody) {
      res.setHeader('Content-Type', meta.mime);
      res.setHeader('Accept-Ranges', 'bytes');

      if (meta.size === 0) {
        res.setHeader('Content-Length', '0');
        return res.status(200).end();
      }

      // Honor Range only when If-Range still matches the current file — otherwise
      // a resumed download after a rewrite would splice stale + fresh bytes.
      const range =
        currentEtag === null || ifRangeAllowsPartial(req, currentEtag, meta.mtime)
          ? parseByteRange(req.headers.range, meta.size)
          : null;

      if (range === 'unsatisfiable') {
        res.setHeader('Content-Range', `bytes */${meta.size}`);
        return res.status(416).end();
      }

      let start;
      let end;
      let statusCode;
      if (range) {
        ({ start, end } = range);
        statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${meta.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
      } else {
        start = 0;
        end = meta.size - 1;
        statusCode = 200;
        res.setHeader('Content-Length', String(meta.size));
      }

      res.status(statusCode);
      const stream = fs.createReadStream(meta.filePath, { start, end });
      if (runtimeMetadata?.runtimeDependencies?.some((binding) => binding.source)) {
        stream.on('data', () => {
          try { dependencyAuthority.assertIdentity(); }
          catch (error) { stream.destroy(error); }
        });
      }
      stream.on('error', (streamErr: any) => {
        if (!res.headersSent) {
          sendApiError(res, 500, 'STREAM_ERROR', String(streamErr));
        } else {
          res.destroy(streamErr);
        }
      });
      stream.pipe(res);
      return;
    }

    const file = await readProjectFile(PROJECTS_DIR, projectId, relPath, metadata, controller.signal);
    const body = transformFile ? await transformFile(file) : file.buffer;
    await dependencyAuthority.recheck();
    if (revalidate && willSubstitute) {
      // Validator from the ACTUAL response bytes, so a change to the substituted
      // content (e.g. dist/index.html) busts the cache even when the source
      // file's mtime is unchanged.
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
      const etag = `W/"${createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Last-Modified', new Date(Math.floor(meta.mtime)).toUTCString());
      const ifNoneMatch = req.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
        return res.status(304).end();
      }
      return res.type(file.mime).send(buf);
    }
    res.type(file.mime).send(body);
  }

  function previewFilePathForProject(project: any, queryFile: unknown): string {
    if (typeof queryFile === 'string' && queryFile.trim().length > 0) {
      return queryFile;
    }
    const entryFile = project?.metadata?.entryFile;
    return typeof entryFile === 'string' && entryFile.length > 0 ? entryFile : 'index.html';
  }

  function encodeProjectPathForUrl(filePath: string): string {
    return filePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  }

  function rewriteWorkspaceScopedHtmlAssetUrls(
    html: string,
    projectId: string,
    ownerFilePath: string,
    workspaceId: string,
    workspaceMemberId: string,
  ): string {
    const assetAttr = /(\s)(src|poster|data-src)(\s*=\s*)(["'])([^"']*)\4/gi;
    const linkTag = /<link\b[^>]*>/gi;
    const linkHref = /(\shref\s*=\s*)(["'])([^"']*)\2/i;
    const srcsetAttr = /(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi;
    const cssUrl = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
    const ownerDir = path.posix.dirname(ownerFilePath);
    const scopeQuery = `workspaceId=${encodeURIComponent(workspaceId)}`
      + `&workspaceMemberId=${encodeURIComponent(workspaceMemberId)}`;

    const rewrite = (ref: string): string => {
      const trimmed = ref.trim();
      if (!trimmed || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(trimmed)) return ref;
      const match = trimmed.match(/^([^?#]*)([?#][\s\S]*)?$/);
      const rawPath = match?.[1] ?? trimmed;
      const suffix = match?.[2] ?? '';
      let decodedPath = rawPath;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        return ref;
      }
      const resolved = path.posix.normalize(path.posix.join(ownerDir, decodedPath));
      if (!resolved || resolved === '..' || resolved.startsWith('../') || path.posix.isAbsolute(resolved)) {
        return ref;
      }
      const scoped = `/api/projects/${encodeURIComponent(projectId)}/raw/`
        + `${encodeProjectPathForUrl(resolved)}?${scopeQuery}`;
      if (!suffix) return scoped;
      if (suffix.startsWith('#')) return `${scoped}${suffix}`;
      return `${scoped}&${suffix.slice(1)}`;
    };

    const rewriteChunk = (chunk: string): string => {
      let next = chunk.replace(
        assetAttr,
        (match, space: string, name: string, eq: string, quote: string, value: string) => {
          const rewritten = rewrite(value);
          return rewritten === value ? match : `${space}${name}${eq}${quote}${rewritten}${quote}`;
        },
      );
      next = next.replace(linkTag, (tag) =>
        tag.replace(linkHref, (match, prefix: string, quote: string, value: string) => {
          const rewritten = rewrite(value);
          return rewritten === value ? match : `${prefix}${quote}${rewritten}${quote}`;
        }),
      );
      next = next.replace(srcsetAttr, (match, prefix: string, quote: string, value: string) => {
        // A data URL contains an unescaped comma, so the lightweight candidate
        // splitter below cannot safely rewrite a mixed data-URL srcset. Leave the
        // whole attribute untouched rather than corrupting embedded bytes.
        if (/(?:^|,\s*)data:/i.test(value)) return match;
        const rewritten = value
          .split(',')
          .map((candidate) => {
            const body = candidate.trim();
            if (!body) return candidate;
            const [url = '', ...descriptors] = body.split(/\s+/);
            const rewrittenUrl = rewrite(url);
            if (rewrittenUrl === url) return candidate;
            const leading = candidate.match(/^\s*/)?.[0] ?? '';
            return `${leading}${[rewrittenUrl, ...descriptors].join(' ')}`;
          })
          .join(',');
        return rewritten === value ? match : `${prefix}${quote}${rewritten}${quote}`;
      });
      return next.replace(cssUrl, (match, quote: string, value: string) => {
        const rewritten = rewrite(value);
        return rewritten === value ? match : `url(${quote}${rewritten}${quote})`;
      });
    };

    return rewriteOutsideExecutableHtmlRanges(html, rewriteChunk);
  }

  async function maybeResolveVitePreviewHtml({
    file,
    projectId,
    relPath,
    metadata,
    projectsRoot,
    readProjectFile,
  }: {
    file: { mime: string; buffer: Buffer };
    projectId: string;
    relPath: string;
    metadata?: unknown;
    projectsRoot: string;
    readProjectFile: (projectsRoot: string, projectId: string, relPath: string, metadata?: unknown) => Promise<{ buffer: Buffer }>;
  }): Promise<Buffer | string> {
    if (!/^text\/html(?:;|$)/i.test(file.mime)) return file.buffer;
    const html = file.buffer.toString('utf8');
    return resolveBuiltPreviewHtml(relPath, html, async (name) => {
      const resource = await readProjectFile(projectsRoot, projectId, name, metadata);
      return resource.buffer.toString('utf8');
    });
  }

  // ---- Project cover (screenshot thumbnail) ----
  const pendingCoverRepairs = new Map<string, Promise<string | null | undefined>>();
  const inspectVueForCover = ctx.inspectProjectVueArtifacts ?? inspectProjectVueArtifacts;

  function projectCoverClassification(project: NonNullable<ReturnType<typeof getProject>>) {
    return JSON.stringify([
      project.metadata?.framework ?? null,
      project.metadata?.vueArtifactCheck?.status ?? null,
    ]);
  }

  /**
   * Cover repair materializes a missing thumbnail. Vue classification is
   * corrected by the explicit view-open check, not by every legacy cover read.
   */
  async function refreshVueClassificationForCover(
    project: NonNullable<ReturnType<typeof getProject>>,
  ) {
    try {
      const projectRoot = await ensureProject(PROJECTS_DIR, project.id, project.metadata);
      if (usesProjectGitWorktree(project.metadata)) {
        try {
          await prepareProjectGitWorktree({
            metadata: project.metadata,
            projectId: project.id,
            projectsRoot: PROJECTS_DIR,
            dataDir: RUNTIME_DATA_DIR,
            preferLocalReference: true,
          });
        } catch (error) {
          console.warn(
            `[project-cover] Git Vue classification continues without the task worktree (${project.id}):`,
            error instanceof Error ? error.message : error,
          );
        }
      }
      const inspected = await inspectVueForCover({
        db,
        projectId: project.id,
        projectRoot,
        ...(project.metadata?.defaultGitBranch?.repositoryUrl
          && project.metadata?.defaultGitBranch?.branch
          ? {
              repositoryUrl: project.metadata.defaultGitBranch.repositoryUrl,
              branch: project.metadata.defaultGitBranch.branch,
              dataDir: RUNTIME_DATA_DIR,
            }
          : {}),
        gitBacked: true,
        force: true,
      });
      return inspected.project;
    } catch (error) {
      console.warn(
        `[project-cover] Vue classification refresh failed (${project.id}):`,
        error instanceof Error ? error.message : error,
      );
      return project;
    }
  }

  /** Repair a derived thumbnail once, sharing the render across concurrent card reads. */
  async function repairProjectCover(
    project: NonNullable<ReturnType<typeof getProject>>,
  ) {
    let pending = pendingCoverRepairs.get(project.id);
    if (!pending) {
      pending = (async () => {
        if (project.metadata?.sharedProjectPlaceholderAt != null) return null;
        const files = await listFiles(PROJECTS_DIR, project.id, { metadata: project.metadata });
        const entry = selectProjectCoverEntry(
          files,
          typeof project.metadata?.entryFile === 'string' ? project.metadata.entryFile : null,
        );
        if (!entry) return null;
        const file = await readProjectFile(PROJECTS_DIR, project.id, entry, project.metadata);
        return generateProjectCover(project.id, entry, file.buffer, project);
      })();
      pendingCoverRepairs.set(project.id, pending);
      void pending.finally(() => pendingCoverRepairs.delete(project.id)).catch(() => {});
    }
    return pending;
  }

  // GET /api/projects/:id/cover — serves the stored cover PNG so the web
  // card can render a single <img> instead of an iframe preview. Historical
  // projects lazily materialize a missing thumbnail from their existing content.
  app.get('/api/projects/:id/cover', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id, { allowNavigationQuery: true })) return;
      const storedCover = await readProjectCover(PROJECTS_DIR, req.params.id, project.metadata);
      let data: Buffer | undefined;
      let digest: string | null | undefined;
      if (storedCover && storedCover.buffer.length > 0) {
        data = storedCover.buffer;
        digest = createHash('sha256').update(data).digest('hex');
      } else {
        digest = await repairProjectCover(project);
        if (!digest) return sendApiError(res, 404, 'NOT_FOUND', 'project has no cover source');
        data = await fs.promises.readFile(
          resolveProjectCoverWritePath(PROJECTS_DIR, req.params.id, project.metadata),
        );
      }
      res.set('content-type', 'image/png');
      res.set('cache-control', 'private, max-age=86400');
      res.set('etag', `"${digest}"`);
      return res.end(data);
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', err?.message || String(err));
    }
  });

  // POST /api/projects/cover/check — view-open repair gate. The caller lists
  // the tasks visible in the view that just opened; each missing or
  // blank/monochrome cover is regenerated once. A corrected framework
  // classification also forces one recapture, even when the old thumbnail is
  // not blank. Returns the digests that changed so mounted list cards can
  // republish without a full refresh.
  app.post('/api/projects/cover/check', async (req, res) => {
    try {
      const body = req.body as ProjectCoverCheckRequest | null;
      const ids = Array.isArray(body?.taskIds)
        ? body.taskIds
          .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
          .slice(0, PROJECT_COVER_CHECK_MAX_TASK_IDS)
        : [];
      const changedTasks: ProjectCoverCheckTask[] = [];
      const refreshVueClassification = body?.refreshVueClassification === true;
      for (const projectId of ids) {
        const storedProject = getProject(db, projectId);
        if (!storedProject) continue;
        if (!await authorizeProjectReadWithShare(req, res, projectId)) return;
        if (storedProject.metadata?.sharedProjectPlaceholderAt != null) continue;
        const classificationBefore = refreshVueClassification
          ? projectCoverClassification(storedProject)
          : null;
        let project = refreshVueClassification
          ? await refreshVueClassificationForCover(storedProject)
          : storedProject;
        const classificationChanged = refreshVueClassification
          && projectCoverClassification(project) !== classificationBefore;
        const cover = (await readProjectCover(PROJECTS_DIR, projectId, project.metadata))?.buffer
          ?? Buffer.alloc(0);
        if (cover.length > 0 && !classificationChanged && !await isLikelyBlankCover(cover)) continue;
        const digest = await repairProjectCover(project);
        if (!digest) continue;
        changedTasks.push({ taskId: projectId, coverDigest: digest });
      }
      res.json({ code: 0, data: { changedTasks } satisfies ProjectCoverCheckResponse });
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', err?.message || String(err));
    }
  });

  // POST /api/projects/:id/cover — accepts a PNG screenshot, stores it as
  // .cover.png in the task root, computes the SHA-256 digest, and
  // updates projects.cover_digest.  The web client calls this after saving
  // an HTML file and capturing a rendered screenshot.
  app.post('/api/projects/:id/cover', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      // Accept raw PNG body (Content-Type: image/png) or JSON {data: base64}.
      let buf: Buffer | null = null;
      const ct = (req.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        const body = req.body as Record<string, unknown> | null;
        const data = typeof body?.data === 'string' ? body.data : null;
        if (!data) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'missing "data" field');
        }
        buf = Buffer.from(data, 'base64');
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        buf = Buffer.concat(chunks);
      }
      if (!buf || buf.length === 0) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'empty cover body');
      }
      try {
        buf = await normalizeProjectCover(buf);
      } catch {
        return sendApiError(res, 400, 'INVALID_COVER', 'cover must be a decodable image');
      }
      const digest = createHash('sha256').update(buf).digest('hex');
      const coverFile = resolveProjectCoverWritePath(
        PROJECTS_DIR,
        req.params.id,
        project.metadata,
      );
      await mkdir(path.dirname(coverFile), { recursive: true });
      await fs.promises.writeFile(coverFile, buf);
      updateProject(db, req.params.id, { coverDigest: digest });
      // Sync to HDW cloud for team projects so the team catalog card
      // stays in sync with the latest entry screenshot.
      void syncCoverToHdw(req.params.id, buf, project.metadata).catch(() => {});
      const wp = getWorkspaceProjectByProjectId(db, req.params.id);
      if (wp?.workspaceId) {
        ctx.notifyProjectCoverChanged?.(wp.workspaceId, req.params.id, digest);
      }
      res.json({ code: 0, data: { coverDigest: digest } });
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', err?.message || String(err));
    }
  });

  // POST /api/projects/cover-digests — batch lookup of cover_digest for a
  // set of project IDs. The web client calls this when building the Home
  // "recent projects" strip to enrich localStorage-only entries (shared
  // projects from other workspaces that the scoped ?view=recent query does
  // not return) with fresh cover digests. Local SQLite is the primary
  // source for personal projects; for team projects the HDW team-projects
  // catalog is also queried and its coverDigest takes precedence when
  // present.
  app.post('/api/projects/cover-digests', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      if (ids.length === 0 || ids.length > 200) {
        return res.json({ digests: {}, missingPersonalProjectIds: [], missingProjectIds: [] });
      }
      const idSet = new Set<string>();
      for (const rawId of ids) {
        if (typeof rawId === 'string' && rawId.trim()) idSet.add(rawId);
      }
      if (idSet.size === 0) {
        return res.json({ digests: {}, missingPersonalProjectIds: [], missingProjectIds: [] });
      }

      // Local SQLite lookup.
      const digests: Record<string, string | null> = {};
      const placeholders = Array.from(idSet).map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT id, cover_digest AS coverDigest FROM projects WHERE id IN (${placeholders})`)
        .all(...Array.from(idSet)) as { id: string; coverDigest: string | null }[];
      for (const row of rows) {
        digests[row.id] = row.coverDigest ?? null;
      }

      // HDW team-projects lookup for projects that carry workspace scope.
      // The `projects` array is optional and mirrors the localStorage
      // recently-opened entry shape ({ id, workspaceId, workspaceVisibility }).
      const projects = Array.isArray(req.body?.projects) ? req.body.projects : [];
      const workspaceProjectIds = new Map<string, Set<string>>();
      for (const p of projects) {
        if (!p || typeof p !== 'object') continue;
        const pid = (p as { id?: unknown }).id;
        const workspaceId = (p as { workspaceId?: unknown }).workspaceId;
        const visibility = (p as { workspaceVisibility?: unknown }).workspaceVisibility;
        if (typeof pid !== 'string' || typeof workspaceId !== 'string' || !idSet.has(pid)) continue;
        if (visibility === 'personal') continue;
        let set = workspaceProjectIds.get(workspaceId);
        if (!set) {
          set = new Set<string>();
          workspaceProjectIds.set(workspaceId, set);
        }
        set.add(pid);
      }

      // Fill any remaining gaps from the local workspace binding: projects
      // that are team-scoped locally but didn't carry explicit workspace scope
      // in the request are still worth consulting HDW for.
      if (hdwCloudClient?.listTeamProjects) {
        const coveredIds = new Set<string>();
        for (const set of workspaceProjectIds.values()) {
          for (const id of set) coveredIds.add(id);
        }
        for (const pid of idSet) {
          if (coveredIds.has(pid)) continue;
          const wp = getWorkspaceProjectByProjectId(db, pid);
          if (!wp) continue;
          const wid = typeof wp.workspaceId === 'string' && wp.workspaceId.trim()
            ? wp.workspaceId.trim()
            : '';
          if (!wid || (wp.visibility !== 'team' && wp.visibility !== 'shared')) continue;
          let set = workspaceProjectIds.get(wid);
          if (!set) {
            set = new Set<string>();
            workspaceProjectIds.set(wid, set);
          }
          set.add(pid);
        }
      }

      const confirmedRemoteProjectIdsByWorkspace = new Map<string, Set<string>>();
      if (workspaceProjectIds.size > 0 && hdwCloudClient?.listTeamProjects) {
        const fetches = Array.from(workspaceProjectIds.entries()).map(async ([workspaceId, projectIds]) => {
          try {
            const remoteProjects = await hdwCloudClient.listTeamProjects!(workspaceId);
            confirmedRemoteProjectIdsByWorkspace.set(
              workspaceId,
              new Set(remoteProjects.map((remote) => remote.projectId)),
            );
            for (const remote of remoteProjects) {
              if (projectIds.has(remote.projectId) && remote.coverDigest) {
                digests[remote.projectId] = remote.coverDigest;
              }
            }
          } catch {
            // Best-effort: HDW lookup failure falls back to the local digest.
            // Do not record an authoritative project set: an unavailable team
            // catalog must never make a valid recent project look deleted.
          }
        });
        await Promise.all(fetches);
      }

      // Personal projects shown on Home must still be backed by a local
      // project directory. If the `.od/projects/<id>` root is missing, tell
      // the client to drop the card instead of leaving a dead entry that
      // errors when opened. This check only marks a project as missing when
      // the directory stat is definitive (ENOENT or not a directory).
      const missingPersonalProjectIds: string[] = [];
      const personalProjectIds = new Set<string>();
      const requestVisibilityById = new Map<string, string>();
      for (const p of projects) {
        if (!p || typeof p !== 'object') continue;
        const pid = (p as { id?: unknown }).id;
        const visibility = (p as { workspaceVisibility?: unknown }).workspaceVisibility;
        if (typeof pid === 'string' && typeof visibility === 'string') {
          requestVisibilityById.set(pid, visibility);
        }
      }
      for (const pid of idSet) {
        const visibility = requestVisibilityById.get(pid)
          ?? getWorkspaceProjectByProjectId(db, pid)?.visibility;
        if (visibility === 'personal') personalProjectIds.add(pid);
      }
      if (personalProjectIds.size > 0) {
        const stats = Array.from(personalProjectIds).map(async (pid) => {
          try {
            const project = getProject(db, pid);
            const dir = resolveProjectDir(PROJECTS_DIR, pid, project?.metadata);
            const st = await fs.promises.stat(dir);
            if (!st.isDirectory()) missingPersonalProjectIds.push(pid);
          } catch (err: any) {
            if (err?.code === 'ENOENT') missingPersonalProjectIds.push(pid);
          }
        });
        await Promise.all(stats);
      }

      // The recent-project store may outlive a Team/share row that was deleted
      // on another device or by another member. Personal projects are handled
      // above by their local directory. For non-personal entries, only remove a
      // recent card when we have definitive evidence:
      //   1) the local Team mirror has already been quarantined as deleted; or
      //   2) an explicitly Team-scoped, fully-synced entry is absent from a
      //      successfully fetched HDW workspace catalog.
      // Transient upstream failures and pending uploads remain untouched.
      const missingProjectIds = new Set<string>(missingPersonalProjectIds);
      for (const pid of idSet) {
        const binding = getWorkspaceProjectByProjectId(db, pid);
        if (binding?.resourceState === 'deleted') missingProjectIds.add(pid);
      }
      for (const p of projects) {
        if (!p || typeof p !== 'object') continue;
        const pid = (p as { id?: unknown }).id;
        const workspaceId = (p as { workspaceId?: unknown }).workspaceId;
        const visibility = (p as { workspaceVisibility?: unknown }).workspaceVisibility;
        if (
          typeof pid !== 'string'
          || typeof workspaceId !== 'string'
          || visibility !== 'team'
          || !idSet.has(pid)
          || missingProjectIds.has(pid)
        ) continue;
        const binding = getWorkspaceProjectByProjectId(db, pid);
        if (binding && binding.syncState !== 'synced') continue;
        const confirmedRemoteIds = confirmedRemoteProjectIdsByWorkspace.get(workspaceId);
        if (confirmedRemoteIds && !confirmedRemoteIds.has(pid)) {
          missingProjectIds.add(pid);
        }
      }

      res.json({
        digests,
        missingPersonalProjectIds,
        missingProjectIds: Array.from(missingProjectIds),
      });
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', err?.message || String(err));
    }
  });

 // Saving and explicit generation use the same renderer as community publishing.
 const { generateProjectCover, triggerCoverForProjectEntry, syncCoverToHdw } = createProjectCoverHelpers({
   revokePreviewScope: ctx.projectFiles.revokePreviewScope,
   checkTaskDependencyAccess: ctx.projectFiles.checkTaskDependencyAccess,
   db,
   projectsDir: PROJECTS_DIR,
   runtimeDataDir: ctx.paths.RUNTIME_DATA_DIR,
   desktopArtifactExporter: desktopArtifactExporter ?? null,
   daemonUrlRef: daemonUrlRef ?? null,
   hdwCloudClient: hdwCloudClient ?? null,
   getWorkspaceProjectByProjectId,
   updateProject,
   ensureProject,
   readProjectFile,
   listFiles,
   ...(ctx.waitForProjectContentSync
     ? { waitForProjectContentSync: ctx.waitForProjectContentSync }
     : {}),
   ...(ctx.notifyTeamProjectCoverChanged
     ? { notifyTeamProjectCoverChanged: ctx.notifyTeamProjectCoverChanged }
     : {}),
   ...(ctx.notifyProjectCoverChanged
     ? { notifyProjectCoverChanged: ctx.notifyProjectCoverChanged }
     : {}),
 });
 const preparedCoverEntries = new Map<string, string>();

 // POST /api/projects/:id/cover/generate — capture the project entry or ?file=.
 app.post('/api/projects/:id/cover/generate', async (req, res) => {
   try {
     const project = getProject(db, req.params.id);
     if (!project) {
       return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
     }
     if (!await enforceWorkspaceProjectMutation(
       req,
       res,
       sendApiError,
       getWorkspaceProject,
       getWorkspaceProjectByProjectId,
       db,
       project.id,
       'writeFiles',
     )) return;
     const requestedFile = typeof req.query?.file === 'string' && req.query.file
       ? req.query.file
       : null;
     const targetFile = requestedFile ?? selectProjectCoverEntry(
       await listFiles(PROJECTS_DIR, project.id, { metadata: project.metadata }),
       typeof project.metadata?.entryFile === 'string' ? project.metadata.entryFile : null,
     );
     if (!targetFile) {
       return sendApiError(res, 404, 'FILE_NOT_FOUND', 'project has no cover source');
     }
     const file = await readProjectFile(PROJECTS_DIR, req.params.id, targetFile, project?.metadata ?? null);
     const digest = await generateProjectCover(
       req.params.id,
       targetFile,
       file.buffer,
       { name: project.name, metadata: project.metadata },
     );
      if (!digest) {
        return sendApiError(res, 500, 'COVER_GENERATION_FAILED', 'cover generation returned no digest');
      }
      res.json({ code: 0, data: { coverDigest: digest } });
    } catch (err: any) {
      sendApiError(res, 500, 'INTERNAL_ERROR', err?.message || String(err));
    }
  });

  // Project files. Each project owns a flat folder under .od/projects/<id>/
  // containing every file the user has uploaded, pasted, sketched, or that
  // the agent has generated. Names are sanitized; paths are confined to the
  // project's own folder (see apps/daemon/src/projects.ts).
  app.get('/api/projects/:id/files', async (req, res) => {
    try {
      const since = Number(req.query?.since);
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      if (project?.metadata?.teamMirrorRevokedAt) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      // The workspace is the surface a copied task is entered through, so this
      // read settles a worktree the task still owes. It runs off the response
      // path; the inventory below answers from the current task root meanwhile.
      warmProjectGitWorktree(ctx, project.id, project.metadata, () =>
        authorizeProjectRequest(req, res, project.id, { mode: 'write', capability: 'writeFiles', silent: true }));
      const files = await listFiles(PROJECTS_DIR, req.params.id, {
        since: Number.isFinite(since) ? since : undefined,
        metadata: project?.metadata,
      });
      // The directory is mutated outside HTTP by agent CLIs and filesystem
      // tools. A cached 200 can therefore outlive a completed Write even when
      // the daemon's fresh scan already sees the new file, leaving the
      // workspace on the previous snapshot. The web layer owns its own short
      // request-coalescing window, so transport caches must always revalidate
      // this dynamic inventory.
      res.setHeader('Cache-Control', 'no-store');
      /** @type {import('@open-design/contracts').ProjectFilesResponse} */
      const body = { files };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // Render one bounded batch, without distributing scoped resource URLs or
  // caching grants. Recheck the current task and its grants before publication.
  app.get('/api/projects/:id/files/html-thumbnails', async (req, res) => {
    const files = [...new Set([req.query.files].flat().filter((item): item is string => typeof item === 'string'))].sort();
    const safe = (name: string) => name.length <= 1024 && !/[\\:\0]/.test(name)
      && !isTaskProcessPath(name) && !isProjectFileVersionPath(name)
      && name.split('/').every(part => part && !part.startsWith('.') && part !== 'node_modules');
    if (!files.length || files.length > thumbnailBatchSize || files.some(file => !safe(file) || !/\.html?$/i.test(file))) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid HTML thumbnail batch');
    }
    try {
      const project = getProject(db, req.params.id);
      if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      res.setHeader('Cache-Control', 'no-store');
      if (project.metadata?.baseDir) return res.json({ thumbnails: {} });
      const root = resolveProjectDir(PROJECTS_DIR, project.id, project.metadata);
      const bindings = project.metadata?.runtimeDependencies ?? [];
      const actor = ctx.dependencyActorIdentity?.();
      const authority = await checkDependencyAccess(project.metadata);
      const key = createHash('sha256').update(JSON.stringify([
        project.id, root, actor, workspaceProjectContextFromRequest(req), bindings, files,
      ])).digest('hex');
      const read = async (requested: string) => {
        const name = usesProjectGitWorktree(project.metadata) ? gitPreviewResourcePath(requested) : requested;
        if (name.startsWith('.od-resources/')) {
          const binding = dependencyForPath(name, bindings);
          const file = binding?.files.find(item => name === `${binding.root}/${item.path}`);
          if (!file || binding?.kind !== 'runtime' || file.size > 8 * 1024 * 1024) return null;
          const buffer = await readPinnedPreviewRuntimeFile(root, name, { binding, file });
          return buffer ? { buffer, mime: mimeFor(name) } : null;
        }
        if (!safe(name) || !/\.(?:html?|m?js|css|json|svg|webp|png|jpg|jpeg|gif|ico|woff2?|ttf|otf)$/i.test(name)) return null;
        const info = await resolveProjectFilePath(PROJECTS_DIR, project.id, name, project.metadata).catch(() => null);
        if (!info || info.name !== name || info.size > 8 * 1024 * 1024) return null;
        const file = await readProjectFile(PROJECTS_DIR, project.id, name, project.metadata);
        return file.name === name ? { buffer: file.buffer, mime: file.mime } : null;
      };
      const thumbnails = await renderThumbnails(key, read, load =>
        captureHtmlThumbnails(path.join(RUNTIME_DATA_DIR, 'tmp'), files, load, AbortSignal.timeout(16_000)));
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      await authority.recheck();
      const current = getProject(db, project.id);
      if (!current || current.metadata?.baseDir || ctx.dependencyActorIdentity?.() !== actor
        || JSON.stringify(current.metadata?.runtimeDependencies ?? []) !== JSON.stringify(bindings)
        || resolveProjectDir(PROJECTS_DIR, project.id, current.metadata) !== root) {
        return sendApiError(res, 403, 'FORBIDDEN', 'Preview authority changed');
      }
      authority.assertIdentity();
      return res.json({ thumbnails });
    } catch (error) {
      if (sendDependencyAccessFailure(error, res, sendApiError)) return;
      return res.json({ thumbnails: {} });
    }
  });

  // Static offline-preview classification is requested for the pages a
  // folder is about to show, never for the whole tree up front: parsing every
  // HTML file during listing would scale with task size. Answers persist by
  // size + mtime, so revisiting a folder or sharing a page does not re-check.
  app.get('/api/projects/:id/files/html-preview-status', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      const status: Record<string, boolean> = {};
      const moduleHtml: Record<string, boolean> = {};
      const multiViewHtml: Record<string, boolean> = {};
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });
      // Detailed checks address one literal filename. The older batch API
      // also accepts a comma-separated string for multiple paths.
      const paths = req.query.checkAssets === '1' && typeof req.query.files === 'string'
        ? [req.query.files] : requestedHtmlPreviewPaths(req.query.files);
      const missingAsset: Record<string, string> = {};
      // A review start judges the page as it is right now: never answer it
      // from an earlier classification of the same file.
      const reviewCheck = req.query.multiViewCli === '1' && paths.length === 1;
      await Promise.all(paths.map(async (name) => {
        const pathClass = classifyHtmlPreviewPath(name);
        if (!pathClass) {
          return;
        }
        try {
          const info = await resolveProjectFilePath(
            PROJECTS_DIR,
            project.id,
            name,
            project?.metadata ?? null,
          );
          const result = await htmlPreviewStatusCache.check(
            `task:${project.id}`,
            name,
            { size: info.size, mtime: Math.trunc(info.mtime) },
            () => readFile(info.filePath),
            { fresh: reviewCheck },
          );
          if (req.query.checkAssets === '1' && paths.length === 1 && pathClass === 'check' && result.ok) {
            const missing = await firstMissingHtmlAsset(name, info.size, () => readFile(info.filePath),
              asset => resolveProjectFilePath(PROJECTS_DIR, project.id, asset, project.metadata));
            if (missing) missingAsset[name] = missing;
          }
          status[name] = pathClass === 'output' || (result.ok && !missingAsset[name]);
          moduleHtml[name] = result.moduleHtml;
          multiViewHtml[name] = await resolveHtmlMultiView(result, {
            // Build output is where mount shells with bundled scripts live,
            // so the review start checks those pages the same way.
            enabled: reviewCheck,
            pagePath: name,
            detect: ctx.detectMultiViewHtmlWithCli,
            readHtml: () => readFile(info.filePath),
            readScript: async (scriptPath) => {
              const scriptInfo = await resolveProjectFilePath(
                PROJECTS_DIR,
                project.id,
                scriptPath,
                project.metadata,
              );
              return readFile(scriptInfo.filePath);
            },
            signal: abortController.signal,
          });
        } catch {
          // An unreadable path stays unclassified, so it remains visible
          // instead of disappearing on a transient filesystem error.
        }
      }));
      void htmlPreviewStatusCache.flush();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        status,
        moduleHtml,
        multiViewHtml,
        ...(Object.keys(missingAsset).length ? { missingAsset } : {}),
      });
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.get('/api/projects/:id/search', async (req, res) => {
    try {
      const searchProject = getProject(db, req.params.id);
      if (!searchProject) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, searchProject.id)) return;
      const query = String(req.query.q ?? '');
      if (!query) {
        sendApiError(res, 400, 'BAD_REQUEST', 'q query parameter is required');
        return;
      }
      const pattern = req.query.pattern ? String(req.query.pattern) : null;
      const max = Math.min(Number(req.query.max) || 200, 1000);
      const matches = await searchProjectFiles(PROJECTS_DIR, req.params.id, query, {
        pattern,
        max,
        metadata: searchProject?.metadata,
      });
      res.json({ query, matches });
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  // Design-token reference values for the manual-edit panel: given the style
  // values currently on the selected element, surface the project's own tokens
  // that are near-matches, so an edit can snap back onto the design system
  // instead of drifting into one-off literals.
  app.get('/api/projects/:id/design-token-suggestions', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        return;
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      const allowedProps = new Set([
        'color',
        'backgroundColor',
        'borderColor',
        'fontFamily',
        'fontSize',
        'fontWeight',
        'lineHeight',
        'letterSpacing',
        'width',
        'height',
        'gap',
        'padding',
        'margin',
        'borderRadius',
        'borderWidth',
      ]);
      const props = String(req.query.props ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is ProjectDesignTokenSuggestionProp => allowedProps.has(item));
      const values: Partial<Record<ProjectDesignTokenSuggestionProp, string>> = {};
      for (const [key, raw] of Object.entries(req.query)) {
        if (!key.startsWith('value_')) continue;
        const prop = key.slice('value_'.length);
        if (!allowedProps.has(prop)) continue;
        const value = Array.isArray(raw) ? raw[0] : raw;
        if (typeof value === 'string' && value.trim()) values[prop as ProjectDesignTokenSuggestionProp] = value.trim();
      }
      const query: ProjectDesignTokenSuggestionQuery = { values };
      if (typeof req.query.file === 'string') query.file = req.query.file;
      if (typeof req.query.targetId === 'string') query.targetId = req.query.targetId;
      if (props.length > 0) query.props = props;
      const body = await buildProjectDesignTokenSuggestions({
        projectId: req.params.id,
        project,
        projectMetadata: project.metadata,
        projectsRoot: PROJECTS_DIR,
        designSystemsRoot: DESIGN_SYSTEMS_DIR,
        userDesignSystemsRoot: USER_DESIGN_SYSTEMS_DIR,
        listFiles,
        resolveProjectDir,
        query,
      });
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  app.get('/api/projects/:id/folders', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      const folders = await listProjectFolders(PROJECTS_DIR, req.params.id, {
        metadata: project.metadata,
        hideDisplaylessFolders: true,
      });
      /** @type {import('@open-design/contracts').ProjectFoldersResponse} */
      const body = { folders };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.post('/api/projects/:id/folders', async (req, res) => {
    try {
      const { name } = req.body || {};
      if (typeof name !== 'string' || !name.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'name required');
      }
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      const folder = await createProjectFolder(
        PROJECTS_DIR,
        req.params.id,
        name,
        project.metadata,
      );
      /** @type {import('@open-design/contracts').ProjectFolderResponse} */
      const body = { folder };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  app.delete('/api/projects/:id/folders', async (req, res) => {
    try {
      const { path: folderPath } = req.body || {};
      if (typeof folderPath !== 'string' || !folderPath.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'path required');
      }
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      await deleteProjectFolder(
        PROJECTS_DIR,
        req.params.id,
        folderPath,
        project.metadata,
      );
      /** @type {import('@open-design/contracts').DeleteProjectFolderResponse} */
      const body = { ok: true };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  app.get('/api/projects/:id/preview-url', async (req, res) => {
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', abort);
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        return;
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      const dependencyAuthority = await checkDependencyAccess(project.metadata);
      const requestedPath = previewFilePathForProject(project, req.query.file);
      const meta = await resolveProjectFilePath(
        PROJECTS_DIR,
        project.id,
        requestedPath,
        project.metadata,
      );
      const requestContext = workspaceProjectContextFromRequest(req);
      const previewWorkspace = requestContext === null || requestContext === 'missing'
        ? null : { workspaceId: requestContext.workspaceId, workspaceMemberId: requestContext.workspaceMemberId };
      const scopedUrl = (scope: string, name: string) =>
        `/api/projects/${encodeURIComponent(project.id)}/preview/${scope}/${encodeProjectPathForUrl(name)}`;
      const scopedModulePreloads = async (scope: string, entry: Parameters<typeof findPreviewModulePreloadDependencies>[1]) => {
        const modules = await findPreviewModulePreloadDependencies(
          resolveProjectDir(PROJECTS_DIR, project.id, project.metadata), entry, project.metadata?.runtimeDependencies,
        ).catch(() => []);
        return modules.length ? modules.map(({ module, imports }) => ({
          module: scopedUrl(scope, module), imports: imports.map(name => scopedUrl(scope, name)),
        })) : undefined;
      };
      if (req.query.publishedVersion !== undefined) {
        const version = typeof req.query.publishedVersion === 'string' ? Number(req.query.publishedVersion) : NaN;
        const snapshot = Number.isSafeInteger(version) && version > 0 && /^text\/html(?:;|$)/iu.test(meta.mime)
          ? await resolveReadonlyPreview(req, project.id, meta.name, project.metadata, version).catch(() => null) : null;
        const scope = snapshot?.scope;
        const entry = snapshot?.files.get(meta.name);
        const expiresAt = scope ? projectPreviewScopes.expiresAt(project.id, scope) : undefined;
        if (!entry || !scope || expiresAt === undefined) {
          sendApiError(res, 409, 'PUBLISHED_PREVIEW_UNAVAILABLE', 'A matching published snapshot is unavailable');
          return;
        }
        const modulePreloadDependencies = await scopedModulePreloads(scope, { name: meta.name, buffer: entry.buffer });
        await dependencyAuthority.recheck();
        const publishedSource = req.query.document === 'source' && entry.buffer.length <= maxInlinePublishedSourceBytes
          ? new TextDecoder().decode(entry.buffer) : undefined;
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          url: scopedUrl(scope, meta.name),
          file: meta.name, csp: projectPreviewCsp, iframeSandbox: 'allow-scripts', opaqueOrigin: true, expiresAt,
          publishedEntryRevision: { mtime: meta.mtime, size: meta.size },
          ...(publishedSource === undefined ? {} : { publishedSource }),
          ...(modulePreloadDependencies ? { modulePreloadDependencies } : {}),
        } satisfies ProjectPreviewUrlResponse);
        return;
      }
      const requestedScope = (req.query.runtime === 'application' || req.query.runtime === 'nested')
        && req.get('x-od-preview-scope-renewal') === '1'
        && typeof req.query.scope === 'string' ? req.query.scope : null;
      const previousWorkspace = requestedScope ? projectPreviewScopes.resolve(project.id, requestedScope) : undefined;
      const sameWorkspace = previousWorkspace !== undefined && !previousWorkspace?.publishedPreview && (
        previousWorkspace === null
          ? previewWorkspace === null
          : previewWorkspace !== null
            && previousWorkspace.workspaceId === previewWorkspace.workspaceId
            && previousWorkspace.workspaceMemberId === previewWorkspace.workspaceMemberId
      );
      const scope = requestedScope && sameWorkspace && projectPreviewScopes.renew(project.id, requestedScope) !== undefined
        ? requestedScope : projectPreviewScopes.mint(project.id, previewWorkspace);
      const expiresAt = projectPreviewScopes.expiresAt(project.id, scope);
      if (expiresAt === undefined) {
        sendApiError(res, 503, 'PREVIEW_SCOPE_NOT_FOUND', 'preview scope not found');
        return;
      }
      const body: ProjectPreviewUrlResponse = {
        url: scopedUrl(scope, meta.name),
        file: meta.name,
        csp: projectPreviewCsp,
        iframeSandbox: projectPreviewIframeSandbox,
        opaqueOrigin: true,
        expiresAt,
      };
      // Thumbnails and self-contained nested previews use the existing file
      // on a read-only origin, including legacy tasks. Never start a build.
      if ((req.query.runtime === 'thumbnail' || req.query.runtime === 'nested') && ctx.applicationPreviews
        && !project.metadata?.baseDir && /^text\/html(?:;|$)/i.test(meta.mime)) {
        const application = ctx.applicationPreviews.prepare(project.id, scope, '.', meta.name);
        if (application) body.application = application;
      }
      if (req.query.runtime === 'application' && ctx.applicationPreviews
        && project.metadata?.applicationPreviewVersion === 1 && !project.metadata?.baseDir
        && /^text\/html(?:;|$)/i.test(meta.mime)) {
        const original = await readProjectFile(PROJECTS_DIR, project.id, meta.name, project.metadata);
        const originalHtml = original.buffer.toString('utf8');
        const legacyTransport = previewHtmlKeepsLegacyTransport(originalHtml);
        const readText = async (name: string) => {
          const resource = await readProjectFile(PROJECTS_DIR, project.id, name, project.metadata, controller.signal);
          return resource.buffer.toString('utf8');
        };
        const built = legacyTransport ? null : await resolveBuiltPreviewDocument(meta.name, originalHtml, readText, async (appRoot, entry) => {
          const cwd = resolveProjectDir(PROJECTS_DIR, project.id, project.metadata);
          const inspectResources = async () => {
            for (const binding of (project.metadata as ProjectMetadata | null)?.runtimeDependencies ?? []) {
              if (binding.kind !== 'runtime') continue;
              let actual;
              try { actual = await bindTaskDependency(cwd, binding.root, binding.files.map(file => file.path)); }
              catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                for (const file of binding.files) {
                  const name = `${binding.root}/${file.path}`;
                  try { await fs.promises.access(path.join(cwd, name)); }
                  catch (missing) {
                    if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing;
                    await readText(name); break;
                  }
                }
                actual = await bindTaskDependency(cwd, binding.root, binding.files.map(file => file.path));
              }
              if (actual.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Application runtime resource bytes changed');
            }
          };
          await inspectResources();
          const result = await prepareApplicationBuild({
            taskRoot: cwd, appRoot, entry,
            sparseGit: usesProjectGitWorktree(project.metadata),
            allowCompile: req.get('x-od-preview-readonly') !== '1' && await enforceLocalProjectDataPlaneRequest({ req, projectId: project.id,
              options: { mode: 'write', capability: 'writeFiles' }, db,
              getWorkspaceProject, getWorkspaceProjectByProjectId }),
            dependencies: project.metadata?.runtimeDependencies ?? [], signal: controller.signal,
          });
          await inspectResources();
          await dependencyAuthority.recheck();
          return result;
        });
        if (built && built.html === null) {
          projectPreviewScopes.revoke(scope);
          sendApiError(res, 409, 'PREVIEW_BUILD_REQUIRED', 'application build is missing');
          return;
        }
        const application = legacyTransport ? null : ctx.applicationPreviews.prepare(
          project.id, scope, built?.root ?? '.', built?.entry ?? meta.name,
          previewHtmlNeedsDocumentUrl(originalHtml, { vueCommentSrcdoc: !built }) || built?.requiresDocumentUrl === true,
        );
        if (application) {
          Object.assign(body, { application });
          const applicationScope = /\/preview\/([^/]+)\//.exec(application.documentUrl)?.[1];
          if (applicationScope) Object.assign(body, { expiresAt: projectPreviewScopes.expiresAt(project.id, applicationScope) });
          if (built?.root && req.get('x-od-preview-readonly') !== '1'
            && typeof desktopArtifactExporter === 'function' && preparedCoverEntries.get(project.id) !== built.entry) {
            preparedCoverEntries.set(project.id, built.entry);
            void generateProjectCover(project.id, meta.name, Buffer.from(originalHtml), project)
              .then(digest => { if (!digest && preparedCoverEntries.get(project.id) === built.entry) preparedCoverEntries.delete(project.id); });
          }
        }
      }
      if (!body.application && !project.metadata?.baseDir && /^text\/html(?:;|$)/i.test(meta.mime)) {
        const modulePreloadDependencies = await scopedModulePreloads(scope, meta);
        if (modulePreloadDependencies) {
          dependencyAuthority.assertIdentity();
          body.modulePreloadDependencies = modulePreloadDependencies;
        }
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    } catch (err: any) {
      if (controller.signal.aborted) return;
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    } finally { res.off('close', abort); }
  });

  app.post('/api/projects/:id/preview/:scope/renew', async (req, res) => {
    try {
      const projectId = String(req.params.id ?? '');
      const scope = String(req.params.scope ?? '');
      // The scope is embedded in untrusted preview HTML. Requiring a custom
      // header makes renewal a host-only operation: an opaque-origin iframe
      // cannot set it without a CORS preflight, and this route grants no CORS.
      if (req.get('x-od-preview-scope-renewal') !== '1') {
        sendApiError(res, 403, 'FORBIDDEN', 'preview scope renewal requires host authorization');
        return;
      }
      if (!previewScopeRe.test(scope)) {
        sendApiError(res, 400, 'BAD_REQUEST', 'invalid preview scope');
        return;
      }
      const project = getProject(db, projectId);
      if (!project) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        return;
      }
      const previewWorkspace = projectPreviewScopes.resolve(project.id, scope);
      if (previewWorkspace === undefined) {
        sendApiError(res, 404, 'PREVIEW_SCOPE_NOT_FOUND', 'preview scope not found');
        return;
      }
      const authorityRequest = previewWorkspace
        ? {
            query: {
              ...req.query,
              workspaceId: previewWorkspace.workspaceId,
              workspaceMemberId: previewWorkspace.workspaceMemberId,
            },
            get: req.get.bind(req),
          }
        : req;
      if (!await authorizeProjectReadWithShare(
        authorityRequest,
        res,
        project.id,
        { allowNavigationQuery: true },
      )) return;
      const expiresAt = projectPreviewScopes.renew(project.id, scope);
      if (expiresAt === undefined) {
        sendApiError(res, 404, 'PREVIEW_SCOPE_NOT_FOUND', 'preview scope not found');
        return;
      }
      /** @type {import('@open-design/contracts').ProjectPreviewScopeRenewResponse} */
      const body = { expiresAt };
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err));
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/text-preview\/(.+)$/u, async (req, res) => {
    let handle: import('fs/promises').FileHandle | null = null;
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const relPath = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, relPath)) return;
      const requestedLimit = Number(req.query.limit);
      const limit = Math.max(
        1024,
        Math.min(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 96 * 1024, 512 * 1024),
      );
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(
        req,
        res,
        projectId,
        { allowNavigationQuery: true },
      )) return;
      const meta = await resolveProjectFilePath(
        PROJECTS_DIR,
        projectId,
        relPath,
        project?.metadata,
      );
      const bytesToRead = Math.min(meta.size, limit);
      const buffer = Buffer.allocUnsafe(bytesToRead);
      const opened = await fs.promises.open(meta.filePath, 'r');
      handle = opened;
      const result = bytesToRead > 0
        ? await opened.read(buffer, 0, bytesToRead, 0)
        : { bytesRead: 0 };
      const text = buffer.subarray(0, result.bytesRead).toString('utf8');
      const { hasNestedSrcdoc, ...poweredPreview } = await detectHtmlPreviewHints(meta);
      const body: ProjectFileTextPreviewResponse = {
        text,
        truncated: meta.size > result.bytesRead,
        size: meta.size,
        limit,
        mime: meta.mime,
        kind: meta.kind,
        ...(hasNestedSrcdoc ? { hasNestedSrcdoc } : {}),
        poweredPreview,
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    } finally {
      await handle?.close().catch(() => undefined);
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/preview\/([^/]+)\/(.+)$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string; 2?: string };
      const projectId = String(params[0] ?? '');
      const scope = String(params[1] ?? '');
      const requested = String(params[2] ?? '');
      if (!previewScopeRe.test(scope)) {
        sendApiError(res, 400, 'BAD_REQUEST', 'invalid preview scope');
        return;
      }
      const project = getProject(db, projectId);
      if (!project) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        return;
      }
      const relPath = usesProjectGitWorktree(project.metadata) && !project.metadata?.baseDir
        ? gitPreviewResourcePath(requested) : requested;
      const previewWorkspace = projectPreviewScopes.resolve(project.id, scope);
      if (previewWorkspace === undefined) {
        sendApiError(res, 404, 'PREVIEW_SCOPE_NOT_FOUND', 'preview scope not found');
        return;
      }
      const authorityRequest = previewWorkspace
        ? {
            query: {
              ...req.query,
              workspaceId: previewWorkspace.workspaceId,
              workspaceMemberId: previewWorkspace.workspaceMemberId,
            },
            get: req.get.bind(req),
          }
        : req;
      if (!await authorizeProjectReadWithShare(
        authorityRequest,
        res,
        projectId,
        { allowNavigationQuery: true },
      )) return;
      if (req.headers.origin === 'null') {
        res.header('Access-Control-Allow-Origin', '*');
      }
      if (previewWorkspace?.publishedPreview) {
        const binding = previewWorkspace.publishedPreview;
        const metadata = project.metadata as ProjectMetadata | null;
        const hasPreviewAuthority = (currentMetadata: ProjectMetadata | null | undefined) =>
          binding.actor === ctx.dependencyActorIdentity?.()
          && getWorkspaceProjectByProjectId(db, projectId)?.workspaceId === previewWorkspace.workspaceId
          && binding.dependencies === JSON.stringify(currentMetadata?.runtimeDependencies ?? []);
        if (!hasPreviewAuthority(metadata)) {
          sendApiError(res, 403, 'FORBIDDEN', 'Preview authority changed');
          return;
        }
        const cached = readonlySnapshots.get(binding.snapshotKey);
        // Cached snapshot bytes are already integrity-checked. Verify live
        // dependency access before serving them without a duplicate round.
        const dependencyAuthority = cached ? null : await checkDependencyAccess(metadata);
        if (cached) touchReadonlySnapshot(binding.snapshotKey, cached);
        const snapshot = cached ?? await restoreReadonlySnapshot(projectId, scope, previewWorkspace, binding, metadata);
        if (!snapshot) {
          sendApiError(res, 409, 'PUBLISHED_PREVIEW_UNAVAILABLE', 'A matching published snapshot is unavailable');
          return;
        }
        if (!cached) {
          const current = getProject(db, projectId);
          if (!current || !hasPreviewAuthority(current.metadata)) {
            sendApiError(res, 403, 'FORBIDDEN', 'Preview authority changed');
            return;
          }
        }
        let file = snapshot.files.get(relPath);
        if (!file && metadata?.runtimeDependencies?.some(binding => binding.kind === 'runtime'
          && binding.files.some(entry => `${binding.root}/${entry.path}` === relPath))) {
          const pinned = !metadata.baseDir ? findBufferedPreviewRuntimeFile(relPath, metadata.runtimeDependencies) : undefined;
          const buffer = pinned ? await readPinnedPreviewRuntimeFile(
            resolveProjectDir(PROJECTS_DIR, projectId, metadata), relPath, pinned,
          ).catch(() => null) : null;
          if (buffer) {
            file = { mime: mimeFor(relPath), buffer };
          } else {
            const dependency = await readProjectFile(PROJECTS_DIR, projectId, relPath, metadata);
            file = { mime: dependency.mime, buffer: dependency.buffer };
          }
        }
        if (dependencyAuthority) await dependencyAuthority.recheck();
        else await checkDependencyAccess(metadata);
        const current = getProject(db, projectId);
        if (!current || !hasPreviewAuthority(current.metadata)) {
          sendApiError(res, 403, 'FORBIDDEN', 'Preview authority changed');
          return;
        }
        if (!file || !projectPreviewScopes.validate(projectId, scope)) {
          sendApiError(res, 404, 'FILE_NOT_FOUND', 'Preview file unavailable');
          return;
        }
        if (!snapshot.files.has(relPath) && snapshot.bytes + file.buffer.length <= maxReadonlyPreviewBytes) {
          snapshot.files.set(relPath, file);
          snapshot.bytes += file.buffer.length;
        }
        setProjectPreviewHeaders(res);
        if (req.query.document === 'source' && /^text\/html(?:;|$)/iu.test(file.mime)) {
          res.type('text/plain').send(file.buffer);
          return;
        }
        res.type(file.mime).send(applyUrlPreviewBridgesToHtml(file.buffer, file.mime, ['scroll', 'selection', 'snapshot', 'observability', 'scrollbars']));
        return;
      }
      const bindings: ProjectMetadata['runtimeDependencies'] = project.metadata?.runtimeDependencies;
      if (beginPreviewDependencyAccess && !project.metadata?.baseDir && bindings?.some(binding => binding.kind === 'runtime')
        && /\.(?:m?js|css)$/i.test(relPath)) {
        const runtimeFile = findBufferedPreviewRuntimeFile(relPath, bindings);
        const taskAsset = relPath.split('/').every(part => part && !part.startsWith('.')) && !relPath.includes('\\');
        if (runtimeFile || taskAsset) {
          const authority = beginPreviewDependencyAccess(project.metadata);
          const expectedBindings = JSON.stringify(bindings);
          // These reads only stage bytes. Recovery stays on the regular path,
          // and we check the live grant immediately before sending any asset.
          const readAsset = async (): Promise<Buffer | null> => {
            if (runtimeFile) {
              return readPinnedPreviewRuntimeFile(
                resolveProjectDir(PROJECTS_DIR, project.id, project.metadata), relPath, runtimeFile,
              );
            }
            const meta = await resolveProjectFilePath(PROJECTS_DIR, project.id, relPath, project.metadata);
            if (meta.name !== relPath || meta.size > 2 * 1024 * 1024) return null;
            const file = await readProjectFile(PROJECTS_DIR, project.id, relPath, project.metadata);
            return file.name === relPath ? file.buffer : null;
          };
          const asset = await readAsset().then(buffer => ({ buffer }), (error: unknown) => ({ error }));
          if ('error' in asset || asset.buffer) {
            await authority.recheck();
            authority.assertIdentity();
            if ('error' in asset) throw asset.error;
            const current = getProject(db, projectId);
            if (!current || current.metadata?.baseDir || JSON.stringify(current.metadata?.runtimeDependencies) !== expectedBindings) {
              throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Preview runtime binding changed');
            }
            if (!projectPreviewScopes.validate(project.id, scope)) {
              sendApiError(res, 404, 'PREVIEW_SCOPE_NOT_FOUND', 'preview scope not found');
              return;
            }
            setProjectPreviewHeaders(res);
            res.type(mimeFor(relPath)).send(asset.buffer);
            return;
          }
        }
      }
      await sendProjectFile(
        req,
        res,
        project.id,
        relPath,
        project.metadata,
        () => setProjectPreviewHeaders(res),
        async (file) => maybeResolveVitePreviewHtml({
          file,
          projectId: project.id,
          relPath,
          metadata: project.metadata,
          projectsRoot: PROJECTS_DIR,
          readProjectFile,
        }),
      );
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });


  // Preflight for the raw file route. Current artifact fetches are simple GETs
  // (no preflight needed), but an explicit handler future-proofs the route if
  // artifacts ever add custom request headers.
  app.options(/^\/api\/projects\/([^/]+)\/raw\/(.+)$/u, (req, res) => {
    if (req.headers.origin === 'null') {
      res.header('Access-Control-Allow-Origin', '*');
      res.header('Access-Control-Allow-Methods', 'GET');
      res.header('Access-Control-Allow-Headers', 'Content-Type');
    }
    res.sendStatus(204);
  });

  app.get(/^\/api\/projects\/([^/]+)\/raw\/(.+)$/u, async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const relPath = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, relPath)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(
        req,
        res,
        projectId,
        { allowNavigationQuery: true },
      )) return;
      if (project?.metadata?.teamMirrorRevokedAt) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      // PreviewModal loads artifact HTML via srcdoc, giving the iframe Origin: "null".
      // data: URIs, file://, and some sandboxed iframes also send null — all are
      // local-only callers, so this is safe. Real cross-origin sites send a real
      // origin and remain blocked by the browser's same-origin policy.
      if (req.headers.origin === 'null') {
        res.header('Access-Control-Allow-Origin', '*');
      }
      const meta = await resolveProjectFilePath(
        PROJECTS_DIR,
        projectId,
        relPath,
        project?.metadata,
        controller.signal,
      );
      const skipHtmlPreviewBridge =
        /^text\/html(?:;|$)/i.test(meta.mime) && meta.size > PREVIEW_URL_GUARD_MAX_HTML_BYTES;

      await sendProjectFile(
        req,
        res,
        projectId,
        relPath,
        project?.metadata,
        undefined,
        skipHtmlPreviewBridge ? undefined : async (file) => {
          // Source reads, downloads and code view must return canonical bytes.
          // Built output belongs only to an explicitly requested preview.
          const transformed = req.query.odPreviewBridge === undefined ? file.buffer : await maybeResolveVitePreviewHtml({
            file,
            projectId,
            relPath,
            metadata: project?.metadata,
            projectsRoot: PROJECTS_DIR,
            readProjectFile,
          });
          if (!/^text\/html(?:;|$)/i.test(file.mime)) return transformed;
          const workspaceId = typeof req.query.workspaceId === 'string'
            ? req.query.workspaceId
            : null;
          const workspaceMemberId = typeof req.query.workspaceMemberId === 'string'
            ? req.query.workspaceMemberId
            : null;
          let html = Buffer.isBuffer(transformed) ? transformed.toString('utf8') : transformed;
          if (workspaceId && workspaceMemberId) {
            html = rewriteWorkspaceScopedHtmlAssetUrls(
              html,
              projectId,
              relPath,
              workspaceId,
              workspaceMemberId,
            );
          }
          // Plain raw-file reads (code view, download, API clients) must keep
          // returning the same bytes as before. The containment base is only a
          // URL-preview transport detail requested by FileViewer.
          if (req.query.odPreviewBridge === undefined) return html;
          const headerContext = workspaceProjectContextFromRequest(req);
          const previewWorkspace = workspaceId && workspaceMemberId
            ? { workspaceId, workspaceMemberId }
            : headerContext && headerContext !== 'missing'
              ? {
                  workspaceId: headerContext.workspaceId,
                  workspaceMemberId: headerContext.workspaceMemberId,
                }
              : null;
          const scope = projectPreviewScopes.mint(projectId, previewWorkspace);
          const expiresAt = projectPreviewScopes.expiresAt(projectId, scope);
          const ownerDir = path.posix.dirname(relPath);
          const dirSuffix = ownerDir === '.' ? '' : `${encodeProjectPathForUrl(ownerDir)}/`;
          const href = `/api/projects/${encodeURIComponent(projectId)}/preview/${encodeURIComponent(scope)}/${dirSuffix}`;
          return applyUrlPreviewBridgesToHtml(
            html, file.mime, req.query.odPreviewBridge,
            expiresAt === undefined ? undefined : { href, expiresAt },
          );
        },
        true, // revalidate: emit ETag/Last-Modified so covers/preview/export reuse cached assets
      );
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });

  // Explicitly do not grant CORS for powered previews. Same-origin subresource
  // reads under the powered loopback URL do not preflight; foreign preflights
  // should complete without ACAO so browsers block the read.
  app.options(/^\/api\/projects\/([^/]+)\/powered\/(.+)$/u, (_req, res) => {
    res.sendStatus(204);
  });

  // "Powered preview" file serving. Mirrors /raw but stamps every response
  // (the HTML document AND its relatively-referenced worker/wasm/asset
  // subresources, which resolve under the same /powered/ prefix) with the
  // cross-origin-isolation headers from setPoweredPreviewHeaders. This is the
  // serving half of WebGL/Worker/WASM/SharedArrayBuffer support; the web host
  // decides when to route a preview here (see file-viewer-render-mode.ts).
  app.get(/^\/api\/projects\/([^/]+)\/powered\/(.+)$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const relPath = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, relPath)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(
        req,
        res,
        projectId,
        { allowNavigationQuery: true },
      )) return;
      const meta = await resolveProjectFilePath(
        PROJECTS_DIR,
        projectId,
        relPath,
        project?.metadata,
      );
      const skipPoweredTransform =
        /^text\/html(?:;|$)/i.test(meta.mime) && meta.size > PREVIEW_URL_GUARD_MAX_HTML_BYTES;
      await sendProjectFile(
        req,
        res,
        projectId,
        relPath,
        project?.metadata,
        () => setPoweredPreviewHeaders(res),
        skipPoweredTransform ? undefined : async (file) => {
          const transformed = await maybeResolveVitePreviewHtml({
            file,
            projectId,
            relPath,
            metadata: project?.metadata,
            projectsRoot: PROJECTS_DIR,
            readProjectFile,
          });
          return applyUrlPreviewBridgesToHtml(transformed, file.mime, req.query.odPreviewBridge);
        },
      );
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });

  app.delete(/^\/api\/projects\/([^/]+)\/raw\/(.+)$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const rawSplat = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, rawSplat)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      await deleteProjectFileWithHistory(projectId, rawSplat, project.metadata);
      /** @type {import('@open-design/contracts').DeleteProjectFileResponse} */
      const body = { ok: true };
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });

  app.get('/api/projects/:id/files/:name/preview', async (req, res) => {
    try {
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(
        req,
        res,
        project.id,
        { allowNavigationQuery: true },
      )) return;
      const file = await readProjectFile(
        PROJECTS_DIR,
        req.params.id,
        req.params.name,
        project?.metadata,
      );
      const preview = await buildDocumentPreview(file);
      res.json(preview);
    } catch (err: any) {
      const status =
        err && err.statusCode
          ? err.statusCode
          : err && err.code === 'ENOENT'
            ? 404
            : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        err?.message || 'preview unavailable',
      );
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/files\/(.+)\/versions$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const fileName = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, fileName)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      if (!/\.html?$/i.test(fileName)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'versions are only available for HTML files');
      }
      let file: ProjectFile | null = null;
      let historyFileName = fileName;
      let workingFileContent: string | null = null;
      try {
        const workingFile = await readProjectFile(PROJECTS_DIR, project.id, fileName, project.metadata);
        if (!/\.html?$/i.test(workingFile.name)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'versions are only available for HTML files');
        }
        file = workingFile;
        historyFileName = workingFile.name;
        workingFileContent = workingFile.buffer.toString('utf8');
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
      }
      let versions = await listProjectFileVersions(PROJECTS_DIR, project.id, historyFileName, project.metadata);
      // Bootstrapping a baseline version is a WRITE, so it belongs only to a
      // caller with write authority over this project. A readonly member
      // reading a mirror of someone else's shared project gets the truthful
      // empty history instead — the owner's real history can never be here
      // (`.file-versions` is excluded from member mirrors), so synthesizing
      // one would only manufacture history that never existed, inside a
      // project the member is told they cannot modify. The read itself is
      // never refused: browsing history stays open (飞书 recvq56vFjQKfT).
      if (workingFileContent !== null && versions.length === 0
        && await requestCanWriteWorkspaceProject(
          req,
          getWorkspaceProject,
          getWorkspaceProjectByProjectId,
          db,
          project.id,
        )) {
        const initial = await ensureCurrentProjectFileVersion(
          PROJECTS_DIR,
          project.id,
          historyFileName,
          workingFileContent,
          { source: 'manual', promptSource: 'manual' },
          project.metadata,
        );
        if (initial) {
          versions = await listProjectFileVersions(PROJECTS_DIR, project.id, historyFileName, project.metadata);
        }
      }
      file ??= fileFromVersionHistory(historyFileName, versions);
      if (!file) {
        return sendApiError(res, 404, 'FILE_NOT_FOUND', 'file not found');
      }
      /** @type {import('@open-design/contracts').ProjectFileVersionsResponse} */
      const body = { file, versions };
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  app.post(/^\/api\/projects\/([^/]+)\/files\/(.+)\/versions$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const fileName = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, fileName)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      const requestedFile = await readProjectFile(PROJECTS_DIR, project.id, fileName, project.metadata);
      if (!/\.html?$/i.test(requestedFile.name)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'versions are only available for HTML files');
      }
      const manualPrompt = typeof req.body?.prompt === 'string' && req.body.prompt.trim()
        ? req.body.prompt.trim()
        : null;
      const requestedSource = requestProjectFileVersionSource(req.body?.source);
      const fallbackPromptInfo = requestedSource === 'ai' && !manualPrompt ? latestProjectPrompt(project) : null;
      const versionOptions: {
        prompt: string | null;
        promptSource?: ProjectFileVersionPromptSource;
        source: ProjectFileVersionSource;
        label?: string | null;
        parentVersionId?: string;
      } = {
        prompt: manualPrompt ?? fallbackPromptInfo?.prompt ?? null,
        source: requestedSource,
        label: typeof req.body?.label === 'string' ? req.body.label : null,
      };
      if (manualPrompt) {
        versionOptions.promptSource = 'manual';
      } else if (requestedSource === 'manual') {
        versionOptions.promptSource = 'manual';
      } else if (requestedSource === 'restore') {
        versionOptions.promptSource = 'restore';
      } else if (fallbackPromptInfo?.promptSource) {
        versionOptions.promptSource = fallbackPromptInfo.promptSource;
      }
      const version = await withProjectFileVersionLock(
        PROJECTS_DIR,
        project.id,
        requestedFile.name,
        project.metadata,
        async (versionLock) => {
          const currentFile = await readProjectFile(
            PROJECTS_DIR,
            project.id,
            requestedFile.name,
            project.metadata,
          );
          const parentVersionId = requestedSource === 'manual'
            ? await matchedHtmlParentVersionId(
              project,
              currentFile.name,
              req.body?.parentVersionId,
              versionLock,
            )
            : undefined;
          return versionLock.createVersion(
            currentFile.buffer.toString('utf8'),
            {
              ...versionOptions,
              ...(parentVersionId ? { parentVersionId } : {}),
            },
          );
        },
      );
      if (!version) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'version could not be created');
      }
      /** @type {import('@open-design/contracts').CreateProjectFileVersionResponse} */
      const body = { version };
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  app.post(/^\/api\/projects\/([^/]+)\/files\/(.+)\/versions\/([^/]+)\/restore$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string; 2?: string };
      const projectId = String(params[0] ?? '');
      const fileName = String(params[1] ?? '');
      const versionId = String(params[2] ?? '');
      if (rejectInternalVersionPath(res, fileName)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      const restored = await readProjectFileVersion(
        PROJECTS_DIR,
        project.id,
        fileName,
        versionId,
        project.metadata,
      );
      const requestPrompt = typeof req.body?.prompt === 'string' && req.body.prompt.trim()
        ? req.body.prompt.trim()
        : null;
      const prompt = requestPrompt
        ?? restored.version.prompt
        ?? latestProjectPrompt(project).prompt;
      const { file, version, versionWarning } = await withProjectFileVersionLock(
        PROJECTS_DIR,
        project.id,
        fileName,
        project.metadata,
        async (versionLock) => {
          const file = await writeProjectFile(
            PROJECTS_DIR,
            project.id,
            fileName,
            Buffer.from(restored.content, 'utf8'),
            {},
            project.metadata,
          );
          let version: ProjectFileVersion | null = null;
          let versionWarning: ProjectFileVersionWarning | undefined;
          try {
            version = await versionLock.createVersion(restored.content, {
              prompt,
              promptSource: requestPrompt ? 'manual' : 'restore',
              source: 'restore',
              restoreFromVersionId: restored.version.id,
            });
          } catch (err) {
            versionWarning = htmlVersionCaptureWarning(err);
          }
          return { file, version, versionWarning };
        },
      );
      /** @type {import('@open-design/contracts').RestoreProjectFileVersionResponse} */
      const body = { file, version, ...(versionWarning ? { versionWarning } : {}) };
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'VERSION_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/files\/(.+)\/versions\/([^/]+)$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string; 2?: string };
      const projectId = String(params[0] ?? '');
      const fileName = String(params[1] ?? '');
      const versionId = String(params[2] ?? '');
      if (rejectInternalVersionPath(res, fileName)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(req, res, project.id)) return;
      const body = await readProjectFileVersion(
        PROJECTS_DIR,
        project.id,
        fileName,
        versionId,
        project.metadata,
      );
      /** @type {import('@open-design/contracts').ProjectFileVersionResponse} */
      const typedBody = body;
      res.setHeader('Cache-Control', 'no-store');
      res.json(typedBody);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'VERSION_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  app.get(/^\/api\/projects\/([^/]+)\/files\/(.+)$/u, async (req, res) => {
    try {
      const params = req.params as unknown as { 0?: string; 1?: string };
      const projectId = String(params[0] ?? '');
      const fileSplat = String(params[1] ?? '');
      if (rejectInternalVersionPath(res, fileSplat)) return;
      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await authorizeProjectReadWithShare(
        req,
        res,
        project.id,
        { allowNavigationQuery: true },
      )) return;
      if (project?.metadata?.teamMirrorRevokedAt) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'not found');
      }
      const file = await readProjectFile(
        PROJECTS_DIR,
        projectId,
        fileSplat,
        project?.metadata,
      );
      if (/^W\/"od-text-[a-f0-9]{64}"$/u.test(String(req.headers['if-none-match']))) {
        const textEtag = `W/"od-text-${createHash('sha256').update(new TextDecoder().decode(file.buffer)).digest('hex')}"`;
        res.setHeader('ETag', textEtag);
        res.setHeader('Cache-Control', 'no-cache');
        if (req.headers['if-none-match'] === textEtag) return res.status(304).end();
      }
      res.type(file.mime).send(file.buffer);
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });

  // Two ways to upload: multipart for binary files (images), and JSON
  // {name, content, encoding} for sketches and pasted text. Existing text
  // files also accept {name, patch} with a baseline digest and text edits.
  app.post(
    '/api/projects/:id/files',
    (req, res, next) => {
      upload.single('file')(req, res, (err: any) => {
        if (err) return sendMulterError(res, err);
        next();
      });
    },
    async (req, res) => {
      try {
        const uploadProject = getProject(db, req.params.id);
        if (req.body?.patch !== undefined && !uploadProject) {
          return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        }
        const cleanupRejectedUpload = () => {
          if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
        };
        if (!uploadProject && workspaceProjectContextFromRequest(req) !== null) {
          cleanupRejectedUpload();
          return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        }
        if (!await enforceWorkspaceProjectMutation(
          req,
          res,
          sendApiError,
          getWorkspaceProject,
          getWorkspaceProjectByProjectId,
          db,
          req.params.id,
          'writeFiles',
        )) {
          cleanupRejectedUpload();
          return;
        }
        await ensureProject(PROJECTS_DIR, req.params.id, uploadProject?.metadata);
        if (req.file) {
          try {
            const buf = await fs.promises.readFile(req.file.path);
            // A caller-supplied `name` may carry an intentional subdirectory
            // (e.g. "imagery/hero.png" from the design-kit uploader). Preserve it
            // with sanitizePath (sanitizes each segment, keeps the slashes) so the
            // file lands where brand.json references it; sanitizeName would flatten
            // the slash to "_" and orphan the asset at the project root. Raw
            // multipart originalnames are plain basenames, so sanitizeName fits.
            if (req.body?.name) assertDependencyWritable(req.body.name, uploadProject?.metadata?.runtimeDependencies);
            const desiredName = req.body?.name
              ? sanitizePath(req.body.name)
              : sanitizeName(req.file.originalname);
            if (rejectInternalVersionPath(res, desiredName)) return;
            const requestedSource = uploadProject && /\.html?$/i.test(desiredName)
              ? requestProjectFileVersionUploadSource(req.body)
              : null;
            const writeAndCapture = async (versionLock?: HtmlVersionLock) => {
              const parentVersionId = uploadProject && requestedSource === 'manual' && versionLock
                ? await matchedHtmlParentVersionId(
                  uploadProject,
                  desiredName,
                  req.body?.parentVersionId,
                  versionLock,
                )
                : undefined;
              const meta = await writeProjectFile(
                PROJECTS_DIR,
                req.params.id,
                desiredName,
                buf,
                {},
                uploadProject?.metadata,
              );
              await mirrorTaskFileToGitRunner(req.params.id, uploadProject?.metadata, meta.name);
              const versionCapture = uploadProject && requestedSource && /\.html?$/i.test(meta.name) && versionLock
                ? await (async () => {
                  const savedFile = await readProjectFile(PROJECTS_DIR, uploadProject.id, meta.name, uploadProject.metadata);
                  return tryEnsureLockedHtmlCurrentVersion(
                    uploadProject,
                    meta.name,
                    savedFile.buffer.toString('utf8'),
                    versionLock.ensureCurrentVersion,
                    {
                      prompt: typeof req.body?.versionPrompt === 'string' ? req.body.versionPrompt : null,
                      promptSource: 'manual',
                      source: requestedSource,
                      label: typeof req.body?.versionLabel === 'string' ? req.body.versionLabel : null,
                      ...(parentVersionId ? { parentVersionId } : {}),
                    },
                  );
                })()
                : null;
              return { meta, versionCapture };
            };
            const { meta, versionCapture } = uploadProject && requestedSource
              ? await withProjectFileVersionLock(
                PROJECTS_DIR,
                req.params.id,
                desiredName,
                uploadProject.metadata,
                (versionLock) => writeAndCapture(versionLock),
              )
              : await writeAndCapture();
            /** @type {import('@open-design/contracts').ProjectFileResponse} */
            const body = {
              file: meta,
              ...(versionCapture ? { version: versionCapture.version } : {}),
              ...(versionCapture?.versionWarning ? { versionWarning: versionCapture.versionWarning } : {}),
            };
            if (uploadProject) {
              triggerCoverForProjectEntry(req.params.id, uploadProject, meta.name);
            }
            return res.json(body);
          } finally {
            fs.promises.unlink(req.file.path).catch(() => {});
          }
        }
        const {
          name,
          content,
          patch: requestedPatch,
          encoding,
          artifactManifest,
          artifact,
          overwrite,
          versionLabel,
          versionPrompt,
          parentVersionId: requestedParentVersionId,
        } = req.body || {};
        if (typeof name !== 'string' || (typeof content !== 'string' && requestedPatch === undefined)
          || (content !== undefined && requestedPatch !== undefined)) {
          return sendApiError(
            res,
            400,
            'BAD_REQUEST',
            'name and exactly one of content or patch required',
          );
        }
        const parsedPatch = requestedPatch === undefined ? null : projectFileTextPatchSchema.safeParse(requestedPatch);
        if (parsedPatch && (!parsedPatch.success || (encoding !== undefined && encoding !== 'utf8') || artifact === true)) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'invalid text patch');
        }
        const textPatch = parsedPatch?.success ? parsedPatch.data : null;
        if (rejectInternalVersionPath(res, name)) return;
        assertDependencyWritable(name, uploadProject?.metadata?.runtimeDependencies);
        const desiredName = sanitizePath(name);
        if (rejectInternalVersionPath(res, desiredName)) return;
        const requestedSource = uploadProject && /\.html?$/i.test(desiredName)
          ? requestProjectFileVersionUploadSource(req.body)
          : null;
        if (artifactManifest !== undefined && artifactManifest !== null) {
          const validated = validateArtifactManifestInput(
            artifactManifest,
            name,
          );
          if (!validated.ok) {
            return sendApiError(
              res,
              400,
              'BAD_REQUEST',
              `invalid artifactManifest: ${validated.error}`,
            );
          }
        }
        let buf = textPatch ? Buffer.alloc(0) :
          encoding === 'base64'
            ? Buffer.from(content, 'base64')
            : Buffer.from(content, 'utf8');
        // Manual edits stay local until the user sends a source-sync draft.
        // Keep these writes serialized with build-complete, without capturing
        // a diff or scheduling an agent.
        const manualCompiledEdit = requestedSource === 'manual'
          && artifact !== true && isCompiledOutputFile(desiredName);
        const writeAndCapture = async (versionLock?: HtmlVersionLock) => {
          if (textPatch) {
            const current = await readProjectFile(PROJECTS_DIR, req.params.id, desiredName, uploadProject.metadata);
            const currentSource = new TextDecoder().decode(current.buffer);
            if (createHash('sha256').update(currentSource).digest('hex') !== textPatch.baseDigest) {
              throw Object.assign(new Error('The file changed since this edit was prepared.'), { code: 'FILE_EDIT_CONFLICT' });
            }
            try {
              buf = Buffer.from(applyProjectFileTextEdits(currentSource, textPatch.edits), 'utf8');
            } catch (error) {
              throw Object.assign(error instanceof Error ? error : new Error('Invalid text patch'), { code: 'INVALID_TEXT_PATCH' });
            }
          }
          const parentVersionId = uploadProject && requestedSource === 'manual' && versionLock
            ? await matchedHtmlParentVersionId(
              uploadProject,
              desiredName,
              requestedParentVersionId,
              versionLock,
            )
            : undefined;
          const meta = artifact === true
            ? await createProjectArtifactFile({
              projectsRoot: PROJECTS_DIR,
              projectId: req.params.id,
              input: { name, content, encoding, artifactManifest },
              metadata: uploadProject?.metadata,
              writeProjectFile,
            })
            : await writeProjectFile(
              PROJECTS_DIR,
              req.params.id,
              name,
              buf,
              {
                artifactManifest,
                ...(overwrite === false ? { overwrite: false } : {}),
              },
              uploadProject?.metadata,
            );
          await mirrorTaskFileToGitRunner(req.params.id, uploadProject?.metadata, meta.name);
          const versionCapture = uploadProject && requestedSource && /\.html?$/i.test(meta.name) && versionLock
            ? await (async () => {
              const savedFile = await readProjectFile(PROJECTS_DIR, uploadProject.id, meta.name, uploadProject.metadata);
              const versionOverride: HtmlVersionOverride = {
                source: requestedSource,
                label: typeof versionLabel === 'string' ? versionLabel : null,
                ...(parentVersionId ? { parentVersionId } : {}),
              };
              if (typeof versionPrompt === 'string') {
                versionOverride.prompt = versionPrompt;
              }
              if (requestedSource === 'manual') {
                versionOverride.promptSource = 'manual';
              } else if (requestedSource === 'restore') {
                versionOverride.promptSource = 'restore';
              }
              return tryEnsureLockedHtmlCurrentVersion(
                uploadProject,
                meta.name,
                savedFile.buffer.toString('utf8'),
                versionLock.ensureCurrentVersion,
                versionOverride,
              );
            })()
            : null;
          return { meta, versionCapture };
        };
        const runFileWrite = async () => (uploadProject && (requestedSource || textPatch)
          ? await withProjectFileVersionLock(
            PROJECTS_DIR,
            req.params.id,
            desiredName,
            uploadProject.metadata,
            (versionLock) => writeAndCapture(versionLock),
          )
          : await writeAndCapture());
        const { meta, versionCapture } = manualCompiledEdit
          ? await withCompiledOutputLock(
            resolveProjectDir(PROJECTS_DIR, req.params.id, uploadProject?.metadata),
            runFileWrite,
          )
          : await runFileWrite();
        /** @type {import('@open-design/contracts').ProjectFileResponse} */
        const body = {
          file: meta,
          ...(versionCapture ? { version: versionCapture.version } : {}),
          ...(versionCapture?.versionWarning ? { versionWarning: versionCapture.versionWarning } : {}),
        };
        if (uploadProject) {
          triggerCoverForProjectEntry(req.params.id, uploadProject, meta.name);
        }
        res.json(body);
      } catch (err: any) {
        const message = String(err?.message || err);
        if (err?.code === 'FILE_EDIT_CONFLICT') return sendApiError(res, 409, err.code, message);
        if (err?.code === 'INVALID_TEXT_PATCH') return sendApiError(res, 400, 'BAD_REQUEST', message);
        if (req.body?.patch !== undefined && err?.code === 'ENOENT') return sendApiError(res, 404, 'FILE_NOT_FOUND', 'file not found');
        if (/^invalid (source|versionSource);/u.test(message)) {
          return sendApiError(res, 400, 'BAD_REQUEST', message);
        }
        if (err instanceof ArtifactRegressionError) {
          return sendApiError(res, 422, 'ARTIFACT_REGRESSION', err.message, {
            details: {
              identifier: err.identifier,
              newSize: err.newSize,
              priorSize: err.priorSize,
              priorName: err.priorName,
            },
          });
        }
        if (err instanceof ArtifactPublicationBlockedError) {
          return sendApiError(res, 422, 'ARTIFACT_PUBLICATION_BLOCKED', err.message, {
            details: { placeholders: err.placeholders },
          });
        }
        if (err?.code === 'EEXIST') {
          return sendApiError(res, 409, 'FILE_EXISTS', 'file already exists');
        }
        if (err?.code === 'ARTIFACT_MANIFEST_REQUIRED') {
          return sendApiError(res, 400, 'ARTIFACT_MANIFEST_REQUIRED', err.message);
        }
        if (err?.code === 'ARTIFACT_MANIFEST_INVALID') {
          return sendApiError(res, 400, 'BAD_REQUEST', err.message);
        }
        sendApiError(res, 500, 'INTERNAL_ERROR', 'upload failed');
      }
    },
  );

  function recordOverviewFileMove(taskId: string, from: string, to: string | null) {
    if (from === to || !validOverviewPath(from) || (to !== null && !validOverviewPath(to))) return;
    const project = getProject(db, taskId);
    if (!project || !getWorkspaceProjectByProjectId(db, taskId)) return;
    const metadata = project.metadata ?? {};
    const move: WorkspaceOverviewFileMove = { id: randomUUID(), from, to };
    updateProject(db, taskId, { metadata: { ...metadata, overviewFileMoves: [...(metadata.overviewFileMoves ?? []).slice(-255), move] } });
  }

  async function deleteProjectFileWithHistory(taskId: string, file: string, metadata?: ProjectMetadata | null) {
    await deleteProjectFile(PROJECTS_DIR, taskId, file, metadata);
    recordOverviewFileMove(taskId, file, null);
    await markProjectFileVersionStoreDeleted(PROJECTS_DIR, taskId, file, metadata);
  }

  app.post('/api/projects/:id/files/rename', async (req, res) => {
    try {
      const { from, to } = req.body || {};
      if (typeof from !== 'string' || typeof to !== 'string') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'from and to required');
      }
      if (rejectInternalVersionPath(res, from) || rejectInternalVersionPath(res, to)) return;
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        project.id,
        'writeFiles',
      )) return;
      const result = await renameProjectFile(
        PROJECTS_DIR,
        req.params.id,
        from,
        to,
        project?.metadata,
      );
      recordOverviewFileMove(project.id, result.oldName, result.newName);
      await renameProjectFileVersionStore(
        PROJECTS_DIR,
        req.params.id,
        result.oldName,
        result.newName,
        project?.metadata,
      );
      /** @type {import('@open-design/contracts').RenameProjectFileResponse} */
      const body = result;
      res.json(body);
    } catch (err: any) {
      if (err?.code === 'EEXIST') {
        return sendApiError(res, 409, 'CONFLICT', String(err?.message || err));
      }
      const message = String(err?.message || err);
      if (err?.code === 'ENOENT' || message.includes('ENOENT') || message.includes('no such file or directory')) {
        return sendApiError(res, 404, 'FILE_NOT_FOUND', message);
      }
      sendApiError(res, 400, 'BAD_REQUEST', message);
    }
  });

  app.delete('/api/projects/:id/files/:name', async (req, res) => {
    try {
      if (rejectInternalVersionPath(res, req.params.name)) return;
      const delProject = getProject(db, req.params.id);
      if (!delProject) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await enforceWorkspaceProjectMutation(
        req,
        res,
        sendApiError,
        getWorkspaceProject,
        getWorkspaceProjectByProjectId,
        db,
        delProject.id,
        'writeFiles',
      )) return;
      await deleteProjectFileWithHistory(delProject.id, req.params.name, delProject.metadata);
      /** @type {import('@open-design/contracts').DeleteProjectFileResponse} */
      const body = { ok: true };
      res.json(body);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err),
      );
    }
  });

  return { deleteProjectFileWithHistory, generateProjectCover };
}

export interface RegisterProjectUploadRoutesDeps extends RouteDeps<'db' | 'http' | 'uploads' | 'node' | 'paths' | 'projectStore' | 'projectFiles' | 'collabSync'> {
  verifyWorkspaceRequestAuthority?: VerifyWorkspaceRequestAuthority;
  authorizeProjectRequest?: AuthorizeProjectRequest;
  /** Durable first-open placeholder stamp lookup. */
  isProjectUnmaterializedPlaceholder?: (projectId: string) => boolean;
  /** Desktop renderer for screenshots (PDF/PNG). Null when not in desktop env. */
  desktopArtifactExporter?: ((input: any) => Promise<{ ok: boolean; path?: string }>) | null;
  /** Ref to the daemon's own URL, for building baseHref in screenshot rendering. */
  daemonUrlRef?: { current: string };
  /** HDW cloud client for team project cover_digest updates. Null when not configured. */
  hdwCloudClient?: {
    listTeamProjects?(workspaceId: string, folderId?: string | null): Promise<Array<{
      projectId: string;
      coverDigest?: string | null;
      syncState?: string;
    }>>;
    upsertTeamProject?(workspaceId: string, projectId: string, input: Record<string, unknown>): Promise<unknown>;
  } | null;
  /** Gate cover capture behind in-flight content pulls and version mirrors. */
  waitForProjectContentSync?: (projectId: string) => Promise<boolean>;
}

export function registerProjectUploadRoutes(app: Express, ctx: RegisterProjectUploadRoutesDeps) {
  const { db } = ctx;
  const { sendApiError } = ctx.http;
  const { handleProjectUpload } = ctx.uploads;
  const { PROJECTS_DIR } = ctx.paths;
  const { getProject, getWorkspaceProject, getWorkspaceProjectByProjectId } = ctx.projectStore;
  const { readProjectFile } = ctx.projectFiles;
  const { triggerCoverForProjectEntry } = createProjectCoverHelpers({
    revokePreviewScope: ctx.projectFiles.revokePreviewScope,
    checkTaskDependencyAccess: ctx.projectFiles.checkTaskDependencyAccess,
    db,
    projectsDir: PROJECTS_DIR,
    runtimeDataDir: ctx.paths.RUNTIME_DATA_DIR,
    desktopArtifactExporter: ctx.desktopArtifactExporter ?? null,
    daemonUrlRef: ctx.daemonUrlRef ?? null,
    hdwCloudClient: ctx.hdwCloudClient ?? null,
    getWorkspaceProjectByProjectId,
    updateProject: ctx.projectStore.updateProject,
    ensureProject: ctx.projectFiles.ensureProject,
    readProjectFile,
    listFiles: ctx.projectFiles.listFiles,
    ...(ctx.waitForProjectContentSync
      ? { waitForProjectContentSync: ctx.waitForProjectContentSync }
      : {}),
  });
  const { fs } = ctx.node;
  const authorizeProjectRequest =
    ctx.authorizeProjectRequest ??
    createAuthorizeProjectRequest({
      db,
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      isProjectUnmaterializedPlaceholder: (_db, projectId) =>
        ctx.isProjectUnmaterializedPlaceholder?.(projectId) ?? false,
      ...(ctx.verifyWorkspaceRequestAuthority
        ? { verifyWorkspaceRequestAuthority: ctx.verifyWorkspaceRequestAuthority }
        : {}),
      sendApiError,
    });
 const enforceWorkspaceProjectMutation = createEnforceWorkspaceProjectMutation(
   ctx.verifyWorkspaceRequestAuthority,
   undefined,
   authorizeProjectRequest,
 );

 app.post(
   '/api/projects/:id/upload',
    handleProjectUpload,
    async (req, res) => {
      try {
        const incoming = Array.isArray(req.files) ? req.files : [];
        const cleanupRejectedUpload = () => {
          for (const f of incoming) {
            if (f?.path) fs.promises.unlink(f.path).catch(() => {});
          }
        };
        if (!await enforceWorkspaceProjectMutation(
          req,
          res,
          sendApiError,
          getWorkspaceProject,
          getWorkspaceProjectByProjectId,
          db,
          req.params.id,
          'writeFiles',
        )) {
          cleanupRejectedUpload();
          return;
        }
        // Subfolder the upload targeted (sanitized, forward-slash, '' for root),
        // stashed by the multer destination resolver. Prepend it so callers
        // get the file's true project-relative path, not just its basename.
        const relDir = typeof (req as any)._uploadRelDir === 'string' ? (req as any)._uploadRelDir : '';
        const project = getProject(db, req.params.id);
        const out = [];
        for (const f of incoming) {
          try {
            const stat = await fs.promises.stat(f.path);
            const rel = relDir ? `${relDir}/${f.filename}` : f.filename;
            out.push({
              name: rel,
              path: rel,
              size: stat.size,
              mtime: stat.mtimeMs,
              originalName: f.originalname,
            });
            if (project && /\.html?$/i.test(rel)) {
              const savedFile = await readProjectFile(PROJECTS_DIR, req.params.id, rel, project.metadata);
              await ensureCurrentProjectFileVersion(
                PROJECTS_DIR,
                project.id,
                savedFile.name,
                savedFile.buffer.toString('utf8'),
                { source: 'manual', promptSource: 'manual' },
                project.metadata,
              );
            }
          } catch {
            // skip files that vanished mid-flight
          }
        }
        /** @type {import('@open-design/contracts').UploadProjectFilesResponse} */
        const body = { files: out };
        if (project && out.length) {
          const editedHtml = [...out].reverse().find((file) => /\.html?$/i.test(file.name))?.name;
          triggerCoverForProjectEntry(project.id, project, editedHtml);
        }
        res.json(body);
      } catch (err: any) {
        sendApiError(res, 500, 'INTERNAL_ERROR', 'upload failed');
      }
    },
  );
}
