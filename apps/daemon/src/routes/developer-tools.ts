import type { Express } from 'express';
import chokidar, { type FSWatcher } from 'chokidar';
import type { Stats } from 'node:fs';
import { link, lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathContains } from '@open-design/platform';
import {
  DEVELOPMENT_PREVIEW_REFRESH_EVENT,
  RUN_STOPPED_BUILD_ERROR,
  type CompiledArtifactBuild,
  type DeveloperToolsAction,
  type DeveloperToolsStatus,
  type DevelopmentPreviewRefreshSsePayload,
  type ProjectFrontendCapabilities,
  type ProjectMetadata,
  type TaskCommandLogScope,
} from '@open-design/contracts';
import type { RouteDeps } from '../server-context.js';
import type {
  AuthorizedProjectToolRequest,
  AuthorizeProjectRequest,
  AuthorizeProjectToolRequest,
} from '../collab/project-request-authority.js';
import type { DeveloperToolsService } from '../services/developer-tools.js';
import type { TaskFileActionScope } from '../services/task-file-actions.js';
import { taskProcessRoot } from '../runtimes/task-process-context.js';
import { DEVELOPER_TOOLS_TOOL_ENDPOINT } from '../tool-tokens.js';
import { developerToolsPrompt } from '../prompts/developer-tools.js';
import { developmentResultMessage, recordDevelopmentResult } from '../storage/development-results.js';
import { checkRunnerOutput, assertCompiledOutputFile, CompiledArtifactInputsChangedError, isCompiledArtifactBuilding, previousBuildRecipe, readRunBuildOutput, verifyCompiledArtifact } from '../artifacts/compiled-artifact.js';
import { withCompiledOutputLock } from '../services/source-sync/compiled-output-lock.js';
import type { SourceSyncRouteHost } from '../services/source-sync/host.js';
import {
  developerToolsGitContext,
  ensureProjectGitRuntimeCheckout,
  projectWorktreePreparationState,
  projectWorktreePreparations,
} from '../git-workspace.js';
import type { GitRuntimeSync } from '../git-runtime-sync.js';
import {
  frontendCapabilities,
  frontendCapabilitiesFromTrees,
  localServiceCapability,
} from '../services/frontend-capabilities.js';
import { resolveGitObjectContext } from '../services/git-object-context.js';
import {
  fileSystemSourceTree,
  gitObjectSourceTree,
  type SourceTree,
} from '../services/source-tree.js';
import type { OfflinePageCapture } from '../browser/offline-page.js';
import { parseTaskBrowserCommand, type TaskBrowserService } from '../browser/task-browser.js';
import { TaskBrowserError } from '../browser/task-browser-error.js';
import type { RepresentativePageObservation } from '@open-design/contracts';
import { makeIgnored } from '../project-watchers.js';
import { isArtifactOutputPath } from '../artifact-output-dirs.js';
import { isLikelyBlankCover, normalizeProjectCover } from '../artifacts/project-cover.js';
import {
  readProjectCover,
  resolveProjectCoverTempPath,
  resolveProjectCoverWritePath,
} from '../artifacts/project-cover-storage.js';
import { SYNC_KEEPS_UPDATED_AT, updateProject } from '../db.js';

const manualBuildRequired = 'Click "Compile artifact" in the client to start a build.';
/** Keep the Run watchdog fed while a daemon-owned compile command owns the turn. */
const BUILD_COMMAND_KEEPALIVE_INTERVAL_MS = 60_000;
/** Debounce before a burst of runtime file events becomes one refresh signal. */
const PREVIEW_REFRESH_DEBOUNCE_MS = 750;

interface PreviewWatcherEntry {
  watcher: FSWatcher;
  runtimeRoot: string;
  /** Only a linked Git branch's runtime checkout may ask the client to refresh. */
  gitLinked: boolean;
  timer?: NodeJS.Timeout;
}

function selectedCapabilityBranch(metadata: ProjectMetadata | null | undefined) {
  const selection = metadata?.defaultGitBranch;
  const repositoryUrl = typeof selection?.repositoryUrl === 'string'
    ? selection.repositoryUrl.trim()
    : '';
  const branch = typeof selection?.branch === 'string'
    ? selection.branch.trim()
    : '';
  return repositoryUrl && branch ? { repositoryUrl, branch } : null;
}

/**
 * Capability detection answers "can this branch preview or compile?", which is
 * a property of the selected repository/branch, not of a conversation or of a
 * daemon process. A confirmed answer is therefore recorded in project
 * metadata, so entering the task reads it instead of walking the tree again —
 * including the first entry after a restart, which the in-memory confirmation
 * cache cannot survive.
 */
function confirmedMetadataCapabilities(
  metadata: ProjectMetadata | null | undefined,
  revision: string | null,
): ProjectFrontendCapabilities | null {
  const selection = selectedCapabilityBranch(metadata);
  const record = metadata?.frontendCapabilities;
  if (!record || record.schemaVersion !== 1) return null;
  // The answer belongs to the repository/branch that was scanned: a branch
  // switch invalidates it instead of silently reusing it.
  if ((record.repositoryUrl ?? '') !== (selection?.repositoryUrl ?? '')
    || (record.branch ?? '') !== (selection?.branch ?? '')) return null;
  // A linked answer is only valid for the immutable object revision it
  // scanned. Legacy records and records from an advanced object cache must be
  // detected again; neither case may fall back to a task runner.
  if (selection ? !revision || record.revision !== revision : record.revision !== undefined) return null;
  // A scan that confirmed nothing is never recorded, so an older record can
  // only be a positive one — but treat a negative record as "detect again".
  // Service implies both user-facing actions regardless of how preview/build
  // were recorded; its compiler flow still distinguishes a real pipeline from
  // a service-only branch when preparing the prompt.
  // A service record is only meaningful for a linked branch; an imported
  // folder cannot run branch-scoped service compilation.
  if (record.service && !selection) return null;
  if (record.service && selection) {
    return { ...record, preview: true, build: true };
  }
  return record.preview || record.build || record.service ? record : null;
}

/** Record a confirmed scan without reordering the task list. */
function persistFrontendCapabilities(
  ctx: RegisterDeveloperToolsRoutesDeps,
  projectId: string,
  record: ProjectFrontendCapabilities,
): void {
  try {
    ctx.db.transaction(() => {
      // Re-read inside the transaction: a concurrent metadata write (worktree
      // activation, runtime dependencies, folder moves) must survive this one.
      const current = ctx.projectStore.getProject(ctx.db, projectId);
      const metadata = current?.metadata;
      if (!current || !metadata) return;
      const existing = metadata.frontendCapabilities;
      if (existing
        && existing.schemaVersion === record.schemaVersion
        && existing.preview === record.preview
        && existing.build === record.build
        && existing.service === record.service
        && (existing.repositoryUrl ?? '') === (record.repositoryUrl ?? '')
        && (existing.branch ?? '') === (record.branch ?? '')
        && existing.revision === record.revision) return;
      updateProject(ctx.db, projectId, {
        metadata: { ...metadata, frontendCapabilities: record },
        // A capability read is not a task edit: it must not move the card.
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      });
    })();
  } catch (error) {
    console.warn('[developer-tools] capability record failed:',
      error instanceof Error ? error.message : error);
  }
}

function validRunLoggedScope(scope: TaskCommandLogScope | undefined): scope is TaskCommandLogScope {
  return Boolean(scope && typeof scope.taskRoot === 'string' && scope.taskRoot
    && typeof scope.logDirectory === 'string' && scope.logDirectory
    && (scope.processRoot === undefined || Boolean(scope.processRoot))
    && (scope.runtimeRoot === undefined || Boolean(scope.runtimeRoot)));
}

type ActiveTaskProcessScope = Pick<
  TaskFileActionScope,
  'cwd' | 'processRoot' | 'runtimeRoot' | 'isActive'
>;

async function sameDirectory(left?: string, right?: string): Promise<boolean> {
  if (Boolean(left) !== Boolean(right)) return false;
  if (!left || !right) return true;
  try {
    return path.relative(await realpath(left), await realpath(right)) === '';
  } catch {
    return false;
  }
}

export async function isAuthorizedRunLoggedScope(
  scope: TaskCommandLogScope | undefined,
  activeScope: ActiveTaskProcessScope,
): Promise<boolean> {
  if (!validRunLoggedScope(scope) || !activeScope.isActive()) return false;
  const authorizedTaskRoot = await realpath(
    activeScope.processRoot ? activeScope.cwd : taskProcessRoot(activeScope.cwd),
  ).catch(() => null);
  if (!authorizedTaskRoot) return false;
  return await sameDirectory(scope.taskRoot, authorizedTaskRoot)
    && await sameDirectory(scope.processRoot, activeScope.processRoot)
    && await sameDirectory(scope.runtimeRoot, activeScope.runtimeRoot);
}

export async function runLoggedWithBuildKeepAlive<T>(params: {
  runId: string;
  buildId?: string | undefined;
  noteRunActivity?: ((runId: string) => void) | undefined;
  intervalMs?: number;
  operation: () => Promise<T>;
}): Promise<T> {
  let keepAlive: NodeJS.Timeout | undefined;
  if (params.buildId && params.noteRunActivity) {
    keepAlive = setInterval(
      () => params.noteRunActivity!(params.runId),
      params.intervalMs ?? BUILD_COMMAND_KEEPALIVE_INTERVAL_MS,
    );
    keepAlive.unref?.();
  }
  try {
    return await params.operation();
  } finally {
    if (keepAlive) clearInterval(keepAlive);
  }
}

export interface RegisterDeveloperToolsRoutesDeps extends RouteDeps<'db' | 'design' | 'http' | 'paths' | 'projectStore' | 'projectFiles' | 'conversations' | 'auth' | 'isApiTokenAuthorization'> {
  developerTools: DeveloperToolsService;
  /** Isolated-browser checks and URL screenshots are injected by the server. */
  observePreviewPage: (url: string) => Promise<RepresentativePageObservation>;
  capturePreviewPage: (url: string, options?: { exactTarget?: boolean }) => Promise<string | null>;
  /** Convert a page the running preview already rendered into an offline document. */
  captureOfflinePage: (url: string) => Promise<OfflinePageCapture>;
  gitRuntimeSync?: GitRuntimeSync;
  taskBrowser: TaskBrowserService;
  authorizeProjectRequest: AuthorizeProjectRequest;
  authorizeProjectToolRequest: AuthorizeProjectToolRequest;
  /** Resolves the conversation a run belongs to, or null once the run is gone. */
  findRunConversation: (runId: string) => { projectId: string; conversationId: string } | null;
  /** Returns the run's daemon-allocated process scope while the Run is active. */
  findTaskProcessScope: (runId: string) => Pick<
    TaskFileActionScope,
    'cwd' | 'processRoot' | 'runtimeRoot' | 'isActive'
  > | undefined;
  /** Refresh the named Run's inactivity watchdog without emitting agent output. */
  noteRunActivity?: (runId: string) => void;
  /**
   * A verified build artifact just landed. An already team-shared project uses
   * this to republish immediately: compiled outputs can sit in watcher-ignored
   * directories, so file events alone are not a reliable trigger.
   */
  /** Reuse the manual project-cover HDW upload path for preview covers. */
  syncPreviewCoverToHdw?: (
    projectId: string,
    coverBuffer: Buffer,
    metadata?: ProjectMetadata | null,
  ) => Promise<void>;
  /** Notify mounted task lists after a local preview cover digest changes. */
  notifyPreviewCoverChanged?: (projectId: string, coverDigest: string) => void;
  /**
   * Files in a linked branch's runtime checkout changed while its preview
   * service is running. The client reopens or reloads the preview tab so the
   * latest source is visible without depending on hot reload.
   */
  notifyPreviewRefresh?: (projectId: string, payload: DevelopmentPreviewRefreshSsePayload) => void;
  /** The ready build receipt lets callers regenerate derived views, such as covers. */
  onBuildCompleted?: (projectId: string, build: CompiledArtifactBuild) => void;
  /**
   * Keeps a hand-edited compiled deliverable and the branch source in step.
   * Absent in fixtures that never exercise manual edits of `preview-dist`.
   */
  sourceSync?: SourceSyncRouteHost;
}

export function registerDeveloperToolsRoutes(app: Express, ctx: RegisterDeveloperToolsRoutesDeps) {
  const route = '/api/projects/:id/conversations/:conversationId/developer-tools';
  const coverJobs = new Map<string, Promise<void>>();
  const coverForceRequested = new Map<string, boolean>();
  const coverForcedFollowUps = new Map<string, Promise<void>>();
  const linkedCoverJobs = new Map<string, Promise<void>>();
  const previewWatchers = new Map<string, PreviewWatcherEntry>();
  /** Best-effort preview cover: only replaces a blank or missing cover so a
   * good static-file cover is not overwritten by an unverified screenshot. */
  async function storePreviewCover(projectId: string, screenshotBase64: string,
    metadata: ProjectMetadata | null | undefined,
    options: { force?: boolean; fallbackOnly?: boolean } = {}): Promise<void> {
    const existing = (await readProjectCover(
      ctx.paths.PROJECTS_DIR,
      projectId,
      metadata,
    ))?.buffer;
    if (options.fallbackOnly && existing) return;
    if (!options.force && existing && existing.length > 0 && !await isLikelyBlankCover(existing)) return;
    const buffer = Buffer.from(screenshotBase64, 'base64');
    const normalized = await normalizeProjectCover(buffer);
    if (await isLikelyBlankCover(normalized)) return;
    const digest = createHash('sha256').update(normalized).digest('hex');
    const coverFile = resolveProjectCoverWritePath(
      ctx.paths.PROJECTS_DIR,
      projectId,
      metadata,
    );
    const tempCoverFile = resolveProjectCoverTempPath(
      ctx.paths.PROJECTS_DIR,
      projectId,
      metadata,
    );
    await mkdir(path.dirname(coverFile), { recursive: true });
    if (options.fallbackOnly) {
      const temporary = `${tempCoverFile}.${randomUUID()}`;
      await writeFile(temporary, normalized, { flag: 'wx' });
      try {
        // A task file or preview can produce a cover while the fallback is
        // rendering. Publish only if that destination is still unoccupied.
        await link(temporary, coverFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
        throw error;
      } finally {
        await unlink(temporary).catch(() => {});
      }
    } else {
      await writeFile(tempCoverFile, normalized);
      await rename(tempCoverFile, coverFile);
    }
    updateProject(ctx.db, projectId, { coverDigest: digest });
    if (!options.fallbackOnly) void ctx.syncPreviewCoverToHdw?.(projectId, normalized, metadata).catch(() => {});
    ctx.notifyPreviewCoverChanged?.(projectId, digest);
  }
  async function hasHealthyCover(
    projectId: string,
    metadata: ProjectMetadata | null | undefined,
  ): Promise<boolean> {
    const existing = (await readProjectCover(
      ctx.paths.PROJECTS_DIR,
      projectId,
      metadata,
    ))?.buffer;
    if (existing && existing.length > 0 && !await isLikelyBlankCover(existing)) return true;
    return false;
  }
  /**
   * Verify before capturing so a cover is an observed UI, not merely an HTTP
   * response. Jobs are conversation-scoped and never delay the API response.
   */
  async function captureCover(projectId: string, key: string, projectDir: string,
    metadata: ProjectMetadata | null | undefined,
    options: { force?: boolean } = {}): Promise<void> {
    const jobKey = `${projectId}:${key}`;
    const running = coverJobs.get(jobKey);
    if (running) {
      if (!options.force) return running;
      // An explicit capture must not resolve before its fresh cover lands, so
      // wait for the forced follow-up the running job schedules.
      coverForceRequested.set(jobKey, true);
      return running.catch(() => undefined).then(async () => {
        await coverForcedFollowUps.get(jobKey);
      });
    }
    const job = (async () => {
      const started = ctx.developerTools.previewStatus(key, projectDir);
      if (started.state !== 'running' || !started.url) return;
      if (!options.force && await hasHealthyCover(projectId, metadata)) return;
      const observed = await ctx.observePreviewPage(started.url);
      if (observed.state !== 'observed') return;
      const beforeCapture = ctx.developerTools.previewStatus(key, projectDir);
      if (beforeCapture.state !== 'running' || beforeCapture.url !== started.url
        || beforeCapture.instanceId !== started.instanceId
        || beforeCapture.generation !== started.generation) return;
      const screenshot = await ctx.capturePreviewPage(started.url);
      if (!screenshot) return;
      const afterCapture = ctx.developerTools.previewStatus(key, projectDir);
      if (afterCapture.state !== 'running' || afterCapture.url !== started.url
        || afterCapture.instanceId !== started.instanceId
        || afterCapture.generation !== started.generation) return;
      await storePreviewCover(projectId, screenshot, metadata, options);
    })();
    coverJobs.set(jobKey, job);
    void job.finally(() => {
      if (coverJobs.get(jobKey) === job) coverJobs.delete(jobKey);
      if (coverForceRequested.get(jobKey) === true) {
        if (coverJobs.has(jobKey)) {
          // Another job already took over this key; its own completion owns
          // the forced follow-up, so keep the request pending for it.
          return;
        }
        coverForceRequested.delete(jobKey);
        const followUp = captureCover(projectId, key, projectDir, metadata, { force: true })
          .catch(() => undefined);
        coverForcedFollowUps.set(jobKey, followUp);
        void followUp.finally(() => {
          if (coverForcedFollowUps.get(jobKey) === followUp) {
            coverForcedFollowUps.delete(jobKey);
          }
        });
      }
    }).catch(() => {});
    return job;
  }
  function schedulePreviewCover(projectId: string, key: string, projectDir: string,
    metadata: ProjectMetadata | null | undefined,
    options: { force?: boolean } = {}): void {
    void captureCover(projectId, key, projectDir, metadata, options).catch(() => {});
  }

  function captureLinkedFileCoverFallback(options: {
    projectId: string;
    conversationId: string;
    projectDir: string;
    metadata?: ProjectMetadata | null;
    tryTaskOutput: () => Promise<boolean>;
    openLinkedPreview: () => Promise<{ url: string; close: () => void } | null>;
  }): Promise<void> {
    const { projectId, conversationId, projectDir, metadata, tryTaskOutput, openLinkedPreview } = options;
    const existingJob = linkedCoverJobs.get(projectId);
    if (existingJob) return existingJob.catch(() => {}).then(() => captureLinkedFileCoverFallback(options));
    const hasCover = async () => {
      const project = ctx.projectStore.getProject(ctx.db, projectId);
      if (!project || project.metadata?.teamMirrorRevokedAt) return true;
      return Boolean(project.coverDigest || await readProjectCover(ctx.paths.PROJECTS_DIR, projectId, metadata));
    };
    const job = (async () => {
      if (await hasCover()) return;
      const hasTaskOutput = await tryTaskOutput();
      if (await hasCover()) return;
      await captureCover(projectId, conversationId, projectDir, metadata).catch(() => {});
      if (hasTaskOutput || await hasCover() || await tryTaskOutput()) return;
      const preview = await openLinkedPreview();
      if (!preview) return;
      try {
        const screenshot = await ctx.capturePreviewPage(preview.url, { exactTarget: true });
        if (screenshot && !await hasCover() && !await tryTaskOutput()) {
          await storePreviewCover(projectId, screenshot, metadata, { fallbackOnly: true });
        }
      } finally {
        preview.close();
      }
    })().finally(() => {
      linkedCoverJobs.delete(projectId);
    });
    linkedCoverJobs.set(projectId, job);
    return job;
  }
  /** Preview changes happen in the runtime checkout, not the sparse task root. */
  function watchPreviewFiles(projectId: string, key: string, projectDir: string,
    metadata: ProjectMetadata | null | undefined, runtimeRoot?: string) {
    const watchRoot = path.resolve(runtimeRoot ?? projectDir);
    const existing = previewWatchers.get(key);
    if (existing?.runtimeRoot === watchRoot) return;
    void closePreviewWatcher(key);
    /** Compiled deliverables are build results, never a source edit to follow. */
    const isCompiledOutput = (absPath: string): boolean => {
      const relative = path.relative(watchRoot, absPath);
      return Boolean(relative) && !relative.startsWith('..') && isArtifactOutputPath(relative);
    };
    const ignoreProjectPath = makeIgnored(watchRoot);
    const watcher = chokidar.watch(watchRoot, {
      // A compile writes its outputs into these directories; neither the cover
      // nor the preview tab is meant to follow that churn.
      ignored: (absPath: string, stats?: Stats) => ignoreProjectPath(absPath, stats) || isCompiledOutput(absPath),
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
      followSymlinks: false,
    });
    const entry: PreviewWatcherEntry = { watcher, runtimeRoot: watchRoot, gitLinked: typeof runtimeRoot === 'string' };
    previewWatchers.set(key, entry);
    const flush = async (): Promise<void> => {
      // A stopped preview (or a re-pointed watcher) already replaced this
      // entry; the service it was watching is no longer the current one.
      if (previewWatchers.get(key) !== entry) return;
      schedulePreviewCover(projectId, key, projectDir, metadata, { force: true });
      // Refresh is a linked-branch fallback only: a project without a Git
      // branch, or one whose preview is not running, never signals. This
      // path never starts or restarts a service the user stopped.
      if (!entry.gitLinked) return;
      if (ctx.developerTools.previewStatus(key, projectDir).state !== 'running') return;
      // A compile owns the checkout while it runs, so the preview stays as the
      // user left it until the build reports a result. An unreadable receipt
      // fails open: the fallback must keep working.
      if (await isCompiledArtifactBuilding(projectDir, key).catch(() => false)) return;
      if (previewWatchers.get(key) !== entry) return;
      const preview = ctx.developerTools.previewStatus(key, projectDir);
      if (preview.state !== 'running' || !preview.url) return;
      ctx.notifyPreviewRefresh?.(projectId, {
        type: DEVELOPMENT_PREVIEW_REFRESH_EVENT,
        projectId,
        conversationId: key,
        url: preview.url,
        at: Date.now(),
      });
    };
    watcher.on('all', (event, changed) => {
      // `ignored` already drops compiled outputs; this keeps a late event for a
      // directory that was watched before it became one harmless.
      if (isCompiledOutput(changed)) return;
      if (event === 'add' || event === 'change') {
        void ctx.developerTools.registerPreviewFile(
          key, projectDir, runtimeRoot, path.relative(watchRoot, changed),
        ).catch(() => {});
      }
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        delete entry.timer;
        void flush().catch(() => {});
      }, PREVIEW_REFRESH_DEBOUNCE_MS);
    });
    watcher.on('error', () => {});
  }
  async function closePreviewWatcher(key: string): Promise<void> {
    const entry = previewWatchers.get(key);
    if (!entry) return;
    previewWatchers.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    await entry.watcher.close().catch(() => {});
  }
  /**
   * A running linked-branch preview must also mirror the task directory into
   * its runtime checkout, so an edit made in the session editor reaches the
   * service before the refresh signal above is emitted. Idempotent: an
   * already-mirrored pair returns immediately, and a missing checkout is
   * ignored. Never armed without a runtime checkout, i.e. without a linked
   * Git branch.
   */
  function mirrorTaskRootIntoRuntime(projectDir: string, runtimeRoot: string | null): void {
    if (!runtimeRoot) return;
    void (ctx.gitRuntimeSync?.ensure(projectDir, runtimeRoot) ?? Promise.resolve()).catch(() => {});
  }
  function latestUserDevelopmentAction(conversationId: string): 'preview' | 'build' | null {
    const row = ctx.db.prepare(`SELECT development_action AS developmentAction
      FROM messages WHERE conversation_id = ? AND role = 'user'
      ORDER BY position DESC LIMIT 1`).get(conversationId) as { developmentAction?: string } | undefined;
    return row?.developmentAction === 'preview' || row?.developmentAction === 'build'
      ? row.developmentAction
      : null;
  }
  async function cancelPreviewOwnerRuns(conversationId: string): Promise<void> {
    if (latestUserDevelopmentAction(conversationId) !== 'preview') return;
    const activeRuns = ctx.design.runs.list({
      conversationId, status: 'active',
    }) as { id: string }[];
    await Promise.all(activeRuns.map(
      run => ctx.design.runs.cancel(run, 'user_stop'),
    ));
  }
  for (const method of ['get', 'post'] as const) app[method](route, async (req, res) => {
    const body = method === 'post' ? req.body as DeveloperToolsAction | undefined : undefined;
    const action = body?.action;
    const project = ctx.projectStore.getProject(ctx.db, req.params.id);
    if (!project) return ctx.http.sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Task not found');
    // A run-scoped tool token is authoritative over workspace headers, which are
    // captured when the Run starts and can go stale after a Team rebind or sync.
    const authorization = req.get('authorization');
    const usesToolToken = Boolean(authorization) && !ctx.isApiTokenAuthorization?.(authorization);
    const toolGrant = usesToolToken
      ? ctx.auth.authorizeToolRequest(req, res, method === 'get' ? 'developer-tools:status' : 'developer-tools:execute', { endpoint: DEVELOPER_TOOLS_TOOL_ENDPOINT })
      : null;
    if (usesToolToken && !toolGrant) return;
    let toolWorkspace: AuthorizedProjectToolRequest | null = null;
    if (toolGrant) {
      if (ctx.auth.requestProjectOverride(req.params.id, toolGrant.projectId)) {
        return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'tool token belongs to a different task');
      }
      const runConversation = ctx.findRunConversation(toolGrant.runId);
      if (!runConversation || runConversation.projectId !== req.params.id
        || runConversation.conversationId !== req.params.conversationId) {
        return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'tool token does not belong to this conversation');
      }
      const requestedRunId = method === 'get'
        ? (typeof req.query.runId === 'string' ? req.query.runId : undefined)
        : body?.runId;
      if (ctx.auth.requestRunOverride(requestedRunId, toolGrant.runId)) {
        return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'runId is derived from the tool token');
      }
      toolWorkspace = await ctx.authorizeProjectToolRequest(res, req.params.id,
        method === 'get' ? { mode: 'read' } : { mode: 'write', capability: 'writeFiles' });
      if (!toolWorkspace) return;
    } else if (!await ctx.authorizeProjectRequest(req, res, req.params.id,
      method === 'get' ? { mode: 'read' } : { mode: 'write', capability: 'writeFiles' })) return;
    const conversation = ctx.conversations.getConversation(ctx.db, req.params.conversationId);
    if (!conversation || conversation.projectId !== project.id) {
      return ctx.http.sendApiError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found in this task');
    }
    if (body?.action === 'begin-build' && (typeof body.buildId !== 'string' || !body.buildId.trim())) {
      return ctx.http.sendApiError(res, 403, 'FORBIDDEN', manualBuildRequired);
    }
    const root = ctx.projectFiles.resolveProjectDir(ctx.paths.PROJECTS_DIR, project.id, project.metadata);
    // A hidden source-sync run owns a private conversation but works on behalf
    // of the conversation the user is looking at, so its compile receipt is
    // the visible one and it never records development results of its own.
    const sourceSyncScope = toolGrant && ctx.sourceSync
      ? ctx.sourceSync.scopeForRun(toolGrant.runId)
      : null;
    // A hidden source-sync run only folds a manual edit back into source. It
    // never compiles, never registers a deliverable and never starts a
    // preview, so every mutating action is refused for its run token.
    if (method === 'post' && sourceSyncScope) {
      return ctx.http.sendApiError(res, 403, 'FORBIDDEN',
        'A source sync run edits source only; it must not compile, build, or start a preview.');
    }
    const key = sourceSyncScope?.visibleConversationId ?? conversation.id;
    const developmentRunId = sourceSyncScope ? undefined : body?.runId;
    const statusRunId = sourceSyncScope
      ? undefined
      : (typeof req.query.runId === 'string' ? req.query.runId : undefined);
    const preparesRuntimeCheckout = action === 'prompt-preview' || action === 'prompt-build';
    const reusesRuntimeCheckout = action === 'begin-build' || action === 'run-logged' || action === 'start'
      || action === 'restart' || action === 'build-complete' || action === 'capture-offline-page';
    const gitContext = developerToolsGitContext({
      projectsRoot: ctx.paths.PROJECTS_DIR,
      dataDir: ctx.paths.RUNTIME_DATA_DIR,
      projectId: project.id,
      metadata: project.metadata,
    });
    let runtimeRoot: string | null = null;
    try {
      // A status read is checkout-free: it may inspect the immutable object
      // cache, but it must not create, stat, or read this task's runner.
      if (method !== 'get') {
        runtimeRoot = preparesRuntimeCheckout
          ? await ensureProjectGitRuntimeCheckout({
            metadata: project.metadata,
            projectId: project.id,
            projectsRoot: ctx.paths.PROJECTS_DIR,
            dataDir: ctx.paths.RUNTIME_DATA_DIR,
            onStale: staleRuntimeRoot => ctx.developerTools.releaseRuntimeRoot(staleRuntimeRoot),
            onReady: (runnerRoot, taskRoot) => ctx.gitRuntimeSync?.ensure(taskRoot, runnerRoot) ?? Promise.resolve(),
          })
          : reusesRuntimeCheckout
            ? await ensureProjectGitRuntimeCheckout({
              metadata: project.metadata,
              projectId: project.id,
              projectsRoot: ctx.paths.PROJECTS_DIR,
              dataDir: ctx.paths.RUNTIME_DATA_DIR,
              allowRecreate: false,
              onStale: staleRuntimeRoot => ctx.developerTools.releaseRuntimeRoot(staleRuntimeRoot),
              onReady: (runnerRoot, taskRoot) => ctx.gitRuntimeSync?.ensure(taskRoot, runnerRoot) ?? Promise.resolve(),
            })
            : gitContext?.runtimeRoot ?? null;
        runtimeRoot ??= gitContext?.runtimeRoot ?? null;
      }
      if (method === 'get') {
        const status = await ctx.developerTools.status(key, root);
        if (statusRunId !== undefined) {
          const results = developmentResultMessage(ctx.db, key, statusRunId).results;
          const build = results.find(item => item.kind === 'build');
          const currentBuild = status.build;
          const recorded = build?.build;
          // Older messages captured the in-progress receipt before finalization.
          // Only the very same build can supply a newer state or a verified output.
          if (recorded?.status === 'building') {
            status.build = currentBuild?.id === recorded.id ? currentBuild
              : { ...recorded, status: 'failed', error: recorded.error || RUN_STOPPED_BUILD_ERROR };
          } else {
            status.build = recorded ? await verifyCompiledArtifact(root, recorded) : null;
          }
          if (status.build) {
            const output = await readRunBuildOutput(root, status.build, currentBuild);
            if (output) status.buildOutput = output;
          }
          // Each recorded preview opens the current service in this conversation.
          if (!results.some(item => item.kind === 'preview')) {
            Object.assign(status.preview, { state: 'stopped', url: null, canRestart: false });
          }
          if (status.preview.state !== 'running' || status.preview.representativePage?.runId !== statusRunId) delete status.preview.representativePage;
        } else {
          const checkoutPending = projectWorktreePreparationState(projectWorktreePreparations, {
            projectsRoot: ctx.paths.PROJECTS_DIR,
            dataDir: ctx.paths.RUNTIME_DATA_DIR,
            projectId: project.id,
            metadata: project.metadata,
          });
          const selection = selectedCapabilityBranch(project.metadata);
          let repositoryTree: SourceTree | null = null;
          let revision: string | null = null;
          if (selection && project.metadata?.framework !== 'vue') {
            try {
              const context = await resolveGitObjectContext({
                dataDir: ctx.paths.RUNTIME_DATA_DIR,
                repositoryUrl: selection.repositoryUrl,
                branch: selection.branch,
              });
              revision = context.revision;
              repositoryTree = await gitObjectSourceTree(context);
            } catch {
              // Object-cache discovery is intentionally read-only. A cache that
              // is not ready leaves only task-owned evidence and must never
              // fall back to creating or inspecting a runner.
              repositoryTree = null;
              revision = null;
            }
          }
          const confirmed = confirmedMetadataCapabilities(project.metadata, revision);
          if (project.metadata?.framework === 'vue') {
            status.capabilities = {
              preview: true,
              build: true,
              service: false,
              checkoutPending,
            };
          } else if (confirmed) {
            // Metadata already answers this immutable repository revision, so
            // entering the task must not scan the tree again.
            status.capabilities = {
              preview: confirmed.preview,
              build: confirmed.build,
              service: selection ? confirmed.service : false,
              checkoutPending,
            };
          } else {
            // Existing artifact records remain openable, but capability buttons
            // describe the code on the currently selected branch, not history.
            status.capabilities = await frontendCapabilitiesFromTrees({
              taskTree: fileSystemSourceTree(root),
              repositoryTree,
              sourceKey: [
                path.resolve(root),
                selection?.repositoryUrl ?? '',
                selection?.branch ?? '',
              ].join('\0'),
              revision,
              gitLinked: selection !== null,
              checkoutPending,
            });
            if (/\.html?$/i.test(status.build?.outputFile ?? '')) status.capabilities.preview = true;
            if ((!selection || revision)
              && (status.capabilities.preview || status.capabilities.build || status.capabilities.service)) {
              persistFrontendCapabilities(ctx, project.id, {
                schemaVersion: 1,
                preview: status.capabilities.preview,
                build: status.capabilities.build,
                service: status.capabilities.service,
                ...(selection ? {
                  repositoryUrl: selection.repositoryUrl,
                  branch: selection.branch,
                  revision: revision!,
                } : {}),
                detectedAt: Date.now(),
              });
            }
          }
          // Re-entering a conversation must reattach an already-running preview
          // to its runner mirror and file watcher without creating a checkout.
          if (status.preview.state === 'running' && status.preview.url) {
            const linkedRuntimeRoot = gitContext?.runtimeRoot ?? null;
            mirrorTaskRootIntoRuntime(root, linkedRuntimeRoot);
            schedulePreviewCover(project.id, key, root, project.metadata);
            watchPreviewFiles(project.id, key, root, project.metadata, linkedRuntimeRoot ?? undefined);
          } else {
            void closePreviewWatcher(key);
          }
        }
        return res.json({ status });
      }
      if (body?.action === 'browser') {
        if (!toolGrant) return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'Task browser access requires an active Run token');
        const command = parseTaskBrowserCommand(body.command);
        const preview = ctx.developerTools.previewStatus(key, root);
        const url = preview.state === 'running' ? preview.url ?? undefined : undefined;
        // Workspace authorization awaited I/O. Recheck the grant before creating a browser lease.
        if (!ctx.auth.authorizeToolRequest(req, res, 'developer-tools:execute', { endpoint: DEVELOPER_TOOLS_TOOL_ENDPOINT })) return;
        if (command.operation === 'open' && command.target.kind === 'runner-file') {
          if (!runtimeRoot) throw new Error('Runner verification requires a linked Git task');
          const runner = runtimeRoot;
          const result = await checkRunnerOutput(root, key, runner, toolGrant.runId, command.target.buildId, command.target.file, async () => {
            if (!ctx.auth.authorizeToolRequest(req, res, 'developer-tools:execute', { endpoint: DEVELOPER_TOOLS_TOOL_ENDPOINT })) {
              throw new Error('Run token expired');
            }
            return ctx.taskBrowser.execute(toolGrant.runId, runner, command, url);
          });
          return res.json(result);
        }
        const result = await ctx.taskBrowser.execute(toolGrant.runId, root, command, url);
        return res.json(result);
      }
      if (developmentRunId !== undefined) {
        if (typeof developmentRunId !== 'string' || !developmentRunId || developmentRunId.length > 128) throw new Error('Invalid runId');
        developmentResultMessage(ctx.db, key, developmentRunId);
      }
      const finish = async (status: DeveloperToolsStatus, kind?: 'preview' | 'build') => {
        if (developmentRunId) {
          if (kind === 'preview' && status.preview.state === 'running' && status.preview.url) {
            status = await ctx.developerTools.observeExpectedPage(key, root, developmentRunId, status, body?.action === 'prompt-preview');
            if (status.preview.state === 'running' && status.preview.url) {
              recordDevelopmentResult(ctx.db, key, developmentRunId, { kind, url: status.preview.url,
                generation: status.preview.generation, ownership: status.preview.ownership ?? 'managed',
                ...(status.preview.instanceId ? { instanceId: status.preview.instanceId } : {}) });
            }
          }
          if (kind === 'build' && status.build) recordDevelopmentResult(ctx.db, key, developmentRunId, { kind, build: status.build });
        }
        if (kind === 'preview' && status.preview.state === 'running' && status.preview.url) {
          mirrorTaskRootIntoRuntime(root, runtimeRoot);
          schedulePreviewCover(project.id, key, root, project.metadata, { force: true });
          watchPreviewFiles(project.id, key, root, project.metadata, runtimeRoot ?? undefined);
        }
        return res.json({ status });
      };
      // An agent action binds the failure lease to its Run: while that Run is
      // still working on the preview or compile, the panel keeps showing
      // "starting"/"compiling" instead of a retry button for a known problem.
      if (toolGrant && method === 'post') ctx.developerTools.noteAgentAttempt(key, root, toolGrant.runId);
      switch (body?.action) {
        case 'prompt-preview': case 'prompt-build': {
          if (!toolGrant) ctx.developerTools.expectAgentAttempt(key, root);
          let status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          const previousBuild = status.build;
          const artifactPresent = status.artifactPresent === true;
          // The recompile prompt must follow the output that is really on disk; an
          // in-progress build that never captured input only carries the default path.
          const existingBuildFile = artifactPresent ? status.artifactFile ?? previousBuild?.outputFile : undefined;
          let previewConfig;
          let lastRecipe;
          let service = false;
          if (body.action === 'prompt-preview') {
            const prepared = await ctx.developerTools.preparePreview(
              key, root, runtimeRoot ?? undefined, body.attemptId,
            );
            status = prepared.status;
            previewConfig = prepared.config;
            if (status.preview.state === 'running') return await finish(status, 'preview');
          } else {
            const buildRequestStartedAt = Date.now();
            lastRecipe = await previousBuildRecipe(root, key, runtimeRoot ?? undefined);
            if (previousBuild?.status !== 'building') {
              status = await ctx.developerTools.beginBuild(key, root, undefined, runtimeRoot ?? undefined);
            }
            // The user may have pressed Stop while this request was preparing:
            // the receipt it just created belongs to a compile that is already
            // over, so retire it and hand back no prompt.
            if (status.build?.status === 'building'
              && ctx.developerTools.buildStoppedSince(key, root, buildRequestStartedAt)) {
              status = await ctx.developerTools.abandonBuild(key, root, RUN_STOPPED_BUILD_ERROR, status.build.id);
              if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
              return res.json({ status });
            }
            // A branch that can only start a local service still compiles: its
            // static templates are built by hand, otherwise the running
            // preview page is captured. Never offered without a linked Git
            // branch, and never when a real build pipeline exists.
            const serviceRoot = gitContext ? runtimeRoot : null;
            service = serviceRoot !== null && project.metadata?.framework !== 'vue'
              && !(await frontendCapabilities(root, gitContext, serviceRoot)).build
              && await localServiceCapability(serviceRoot);
          }
          // A compile error withheld from the panel still has to reach the
          // agent, or it would retry blind.
          const heldBuild = ctx.developerTools.heldBuildFailure(key, root);
          const buildError = heldBuild && heldBuild.buildId === status.build?.id ? heldBuild.error : undefined;
          return res.json({ status, prompt: developerToolsPrompt({
            action: body.action, taskId: project.id, conversationId: conversation.id, cwd: root,
            runtimeRoot: runtimeRoot ?? undefined,
            daemonUrl: `http://127.0.0.1:${ctx.http.resolvedPortRef.current}`,
            workspaceId: toolGrant ? toolWorkspace?.workspace?.workspaceId : req.get('x-od-workspace-id'),
            memberId: toolGrant ? toolWorkspace?.workspace?.workspaceMemberId : req.get('x-od-workspace-member-id'),
            workspaceType: toolGrant ? undefined : req.get('x-od-workspace-type'),
            buildId: status.build?.id,
            previousBuild, lastRecipe, previewConfig, preview: status.preview,
            buildError,
            existingBuildFile,
            service,
          }) });
        }
        case 'stop-build': {
          let status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          const buildId = typeof body.buildId === 'string' && body.buildId.trim()
            ? body.buildId.trim() : undefined;
          // A conversation or unload Stop names the build it owns: once that
          // receipt has been replaced, the newer build must survive it. The
          // explicit Stop control instead means "stop the compile this
          // conversation is showing", even when the panel's id is one poll
          // behind the receipt.
          const named = body.conversationStop === true || body.unload === true;
          if (named && buildId && status.build?.id !== buildId) return res.json({ status });
          const targetBuildId = named ? buildId : status.build?.id;
          if (status.build?.status === 'building') {
            // Compilation is always interruptible: a chat turn taking over, a
            // conversation Stop, and the explicit Stop control all end the
            // build command, the Run that owns the attempt, and the receipt.
            await ctx.developerTools.stopBuildProcess(key, targetBuildId);
            const activeRuns = ctx.design.runs.list({ conversationId: key, status: 'active' }) as { id: string }[];
            // The Run that began this attempt owns it: stopping the build cancels
            // that Run and nothing else, even when the user has since chatted in
            // this conversation. Receipts from before Run binding keep the older
            // heuristic: the latest user turn being a compile request is the
            // only sign of who owns the build.
            const ownerRunId = status.build.runId;
            const ownerRun = ownerRunId ? activeRuns.find((run) => run.id === ownerRunId) : undefined;
            const legacyOwner = ownerRunId === undefined
              && activeRuns.length > 0 && latestUserDevelopmentAction(key) === 'build';
            const ownedRuns = ownerRun ? [ownerRun] : legacyOwner ? activeRuns : [];
            if (ownedRuns.length > 0) {
              await Promise.all(ownedRuns.map(
                run => ctx.design.runs.cancel(run, 'user_stop'),
              ));
            }
            status = await ctx.developerTools.abandonBuild(key, root, RUN_STOPPED_BUILD_ERROR, targetBuildId);
          } else {
            // The build handoff may not have created a daemon receipt yet, but
            // its Run is still the conversation's owner and must terminate.
            // Remember the Stop too: a prompt-build still in flight creates
            // its receipt after this request and must retire it, not compile.
            ctx.developerTools.noteBuildStop(key, root);
            if (latestUserDevelopmentAction(key) === 'build') {
              const activeRuns = ctx.design.runs.list({
                conversationId: key, status: 'active',
              }) as { id: string }[];
              await Promise.all(activeRuns.map(
                run => ctx.design.runs.cancel(run, 'user_stop'),
              ));
            }
          }
          // Whatever was withheld is now the final answer, not something an
          // agent is still fixing.
          if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
          return res.json({ status });
        }
        case 'run-logged': {
          if (!toolGrant) return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'Logged commands require an active Run token');
          if (!body || !Array.isArray(body.args)
            || typeof body.command !== 'string' || typeof body.cwd !== 'string'
            || !validRunLoggedScope(body.scope)) {
            return ctx.http.sendApiError(res, 400, 'BAD_REQUEST',
              'Expected command, args, cwd, and an allocated TaskCommandLogScope');
          }
          const taskProcessScope = ctx.findTaskProcessScope(toolGrant.runId);
          if (!taskProcessScope?.isActive()
            || !await isAuthorizedRunLoggedScope(body.scope, taskProcessScope)) {
            return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED',
              'Logged command storage must match the active Run allocation');
          }
          const { status, run } = await runLoggedWithBuildKeepAlive({
            runId: toolGrant.runId,
            buildId: body.buildId,
            noteRunActivity: ctx.noteRunActivity,
            operation: () => ctx.developerTools.runLogged(
              key, root, body, runtimeRoot ?? undefined,
            ),
          });
          return res.json({ status, run });
        }
        case 'begin-build':
          if (typeof body.file !== 'string' || typeof body.sourceFile !== 'string') throw new Error('file and sourceFile are required');
          return await finish(await ctx.developerTools.beginBuild(key, root, {
            file: body.file, sourceFile: body.sourceFile, buildId: body.buildId,
            ...(body.volatile === undefined ? {} : { volatile: body.volatile }),
            ...(toolGrant ? { runId: toolGrant.runId } : {}),
          }, runtimeRoot ?? undefined), 'build');
        case 'set-build-output':
          if (typeof body.buildId !== 'string' || typeof body.file !== 'string') throw new Error('buildId and file are required');
          return res.json({ status: await ctx.developerTools.setBuildOutput(
            key, root, body.buildId, body.file, runtimeRoot ?? undefined,
          ) });
        case 'use-build': {
          const status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          if (status.build?.status !== 'ready') throw new Error('No matching ready compiled artifact; verify or compile it first');
          return await finish(status, 'build');
        }
        case 'attach-preview':
          if (typeof body.url !== 'string') throw new Error('url is required');
          return await finish(await ctx.developerTools.attach(key, root, body.url), 'preview');
        case 'start':
          if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
          return await finish(await ctx.developerTools.start(key, root, body.config, runtimeRoot ?? undefined), 'preview');
        case 'stop': {
          const livePreview = ctx.developerTools.previewStatus(key, root);
          const previewState = livePreview.state;
          if (body.conversationStop) {
            // A chat Stop owns only the attempt it interrupted. Once the
            // agent's launch has crossed the spawn boundary the preview keeps
            // running; only the explicit developer-tools Stop takes it down.
            const fenced = typeof body.attemptId === 'string' && body.attemptId.trim()
              ? body.attemptId.trim() : undefined;
            const live = ctx.developerTools.previewStatus(key, root);
            if ((fenced && live.attemptId !== fenced) || live.launchStarted
              || ['running', 'stopping'].includes(previewState)) {
              return res.json({ status: await ctx.developerTools.status(key, root, runtimeRoot ?? undefined) });
            }
            if (previewState === 'starting') {
              const status = await ctx.developerTools.stop(key, root, undefined, fenced);
              if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
              return res.json({ status });
            }
            await closePreviewWatcher(key);
            if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
            return res.json({ status: await ctx.developerTools.status(key, root, runtimeRoot ?? undefined) });
          }
          await closePreviewWatcher(key);
          if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
          const externalUnload = body.unload === true && livePreview.ownership === 'external';
          const stopped = externalUnload
            ? await ctx.developerTools.status(key, root, runtimeRoot ?? undefined)
            : await ctx.developerTools.stop(key, root, body.instanceId, body.attemptId);
          // A page that disappears is an explicit termination. When that page's
          // last development turn was preview, its Run must not keep working in
          // the background after the preview command has been stopped.
          if (body.unload === true
            || (['starting', 'running'].includes(previewState)
              && livePreview.ownership !== 'external')) {
            await cancelPreviewOwnerRuns(key);
          }
          return res.json({ status: stopped });
        }
        case 'restart':
          if (!toolGrant) await ctx.developerTools.clearAgentAttempt(key, root);
          return await finish(await ctx.developerTools.restart(
            key, root, body.instanceId, runtimeRoot ?? undefined,
          ), 'preview');
        case 'capture-cover': {
          await captureCover(project.id, key, root, project.metadata, { force: true }).catch(() => {});
          return res.json({
            status: await ctx.developerTools.status(key, root, runtimeRoot ?? undefined),
          });
        }
        case 'capture-offline-page': {
          if (!toolGrant) return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'Offline capture requires an active Run token');
          if (typeof body.file !== 'string') throw new Error('file is required');
          const outputFile = assertCompiledOutputFile(body.file);
          if (!/\.html?$/i.test(outputFile)) throw new Error('Offline capture must be written to an HTML file inside preview-dist');
          const route = body.path ?? '/';
          if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) {
            throw new Error('path must be a preview route that starts with /');
          }
          // Hard gate: never without a linked Git branch that can start its own
          // local service. An imported folder or a branch that lost its service
          // entry must be refused, whatever the agent asks for.
          if (!runtimeRoot || !gitContext || !await localServiceCapability(runtimeRoot)) {
            return ctx.http.sendApiError(res, 403, 'FORBIDDEN',
              'Offline capture requires a linked Git branch that can start its own local service');
          }
          let preview = ctx.developerTools.previewStatus(key, root);
          if (preview.state !== 'running') {
            preview = (await ctx.developerTools.preparePreview(key, root, runtimeRoot)).status.preview;
          }
          if (preview.state !== 'running' && preview.canRestart) {
            try {
              preview = (await ctx.developerTools.restart(key, root, undefined, runtimeRoot)).preview;
            } catch { /* The refusal below tells the agent how to start the service. */ }
          }
          if (preview.state !== 'running' || !preview.url) {
            return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED',
              `Preview service is not running and could not be started automatically. Write ${JSON.stringify(path.join(runtimeRoot, 'preview.config.json'))} and run prompt-preview, then retry capture-offline-page.`);
          }
          const url = new URL(route, preview.url);
          if (url.origin !== new URL(preview.url).origin) throw new Error('Capture path must stay on the preview origin');
          const captured = await ctx.captureOfflinePage(url.href);
          const after = ctx.developerTools.previewStatus(key, root);
          if (after.state !== 'running' || after.url !== preview.url || after.instanceId !== preview.instanceId
            || after.generation !== preview.generation) {
            throw new Error('Preview changed while the page was captured; retry capture-offline-page');
          }
          // The runner is the build authority: build-complete mirrors its
          // preview-dist into the task directory, so write there.
          const segments = outputFile.split('/');
          const runtimeCanonical = await realpath(runtimeRoot);
          const directory = path.join(runtimeCanonical, ...segments.slice(0, -1));
          await mkdir(directory, { recursive: true });
          const canonicalDirectory = await realpath(directory);
          if (!pathContains(runtimeCanonical, canonicalDirectory)) {
            throw new Error('Compiled output must stay inside the branch runtime directory');
          }
          const target = path.join(canonicalDirectory, segments.at(-1)!);
          if ((await lstat(target).catch(() => null))?.isSymbolicLink()) {
            throw new Error('Compiled output must not be written through a symlink');
          }
          await writeFile(target, captured.html);
          if (!pathContains(runtimeCanonical, await realpath(target))) {
            throw new Error('Compiled output must stay inside the branch runtime directory');
          }
          return res.json({
            status: await ctx.developerTools.status(key, root, runtimeRoot),
            capture: {
              file: outputFile, url: url.href, bytes: captured.html.byteLength,
              inlined: captured.inlined, skipped: captured.skipped,
            },
          });
        }
        case 'build-complete': {
          if (typeof body.file !== 'string' || typeof body.buildId !== 'string') throw new Error('file and buildId are required');
          if (runtimeRoot && !await stat(runtimeRoot).catch(() => null)) {
            throw new Error('Git runtime runner is missing; run prompt-build again before completing this build');
          }
          // Mirroring the runner output tree into the task directory and a
          // manual edit of that tree replace the same bytes, so they queue.
          return await withCompiledOutputLock(root, async () => {
            if (runtimeRoot) await ctx.gitRuntimeSync?.ensure(root, runtimeRoot);
            const status = await ctx.developerTools.completeBuild(
              key, root, body.file, body.buildId, body.sourceFile, body.recipe, runtimeRoot ?? undefined, toolGrant?.runId,
            );
            const completedBuild = status.build;
            if (!completedBuild) throw new Error('Compiled artifact receipt is missing');
            ctx.onBuildCompleted?.(project.id, completedBuild);
            await ctx.sourceSync?.afterBuildComplete(project.id);
            return await finish(status, 'build');
          });
        }
        case 'build-failed':
          if (typeof body.buildId !== 'string' || typeof body.error !== 'string') throw new Error('buildId and error are required');
          return await finish(await ctx.developerTools.failBuild(key, root, body.buildId, body.error), 'build');
        default: return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Unknown developer-tools action');
      }
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof TaskBrowserError) {
        return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error.message, { details: { browserCode: error.code } });
      }
      if (error instanceof CompiledArtifactInputsChangedError) {
        return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error.message, { details: error.details });
      }
      return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error instanceof Error ? error.message : String(error));
    }
  });
  return {
    captureLinkedFileCoverFallback,
    /** Release the file watchers of conversations that are about to disappear. */
    async closePreviewWatchers(keys: Iterable<string>) {
      for (const key of keys) await closePreviewWatcher(key);
    },
  };
}
