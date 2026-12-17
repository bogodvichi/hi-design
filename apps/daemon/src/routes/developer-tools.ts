import type { Express } from 'express';
import chokidar, { type FSWatcher } from 'chokidar';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  OFFLINE_BUILD_NOT_AVAILABLE,
  RUN_STOPPED_BUILD_ERROR,
  type CompiledArtifactBuild,
  type DeveloperToolsAction,
  type DeveloperToolsStatus,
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
import { DEVELOPER_TOOLS_TOOL_ENDPOINT } from '../tool-tokens.js';
import { developerToolsPrompt } from '../prompts/developer-tools.js';
import { developmentResultMessage, recordDevelopmentResult } from '../storage/development-results.js';
import { previousBuildRecipe, readRunBuildOutput, verifyCompiledArtifact } from '../artifacts/compiled-artifact.js';
import {
  developerToolsGitContext,
  getSharedProjectGitContextCheckout,
  ensureProjectGitRuntimeCheckout,
  projectWorktreePreparationState,
  projectWorktreePreparations,
} from '../git-workspace.js';
import type { GitRuntimeSync } from '../git-runtime-sync.js';
import { frontendCapabilities, inspectFrontend } from '../services/frontend-capabilities.js';
import { parseTaskBrowserCommand, type TaskBrowserService } from '../browser/task-browser.js';
import { TaskBrowserError } from '../browser/task-browser-error.js';
import type { RepresentativePageObservation } from '@open-design/contracts';
import { makeIgnored } from '../project-watchers.js';
import { isLikelyBlankCover, normalizeProjectCover } from '../artifacts/project-cover.js';
import { updateProject } from '../db.js';

const manualBuildRequired = 'Click "Compile artifact" in the client to start a build.';
/** Keep the Run watchdog fed while a daemon-owned compile command owns the turn. */
const BUILD_COMMAND_KEEPALIVE_INTERVAL_MS = 60_000;
const sharedCapabilityCheckouts = new Map<string, Promise<void>>();
const failedCapabilityCheckouts = new Set<string>();
const completedCapabilityCheckouts = new Set<string>();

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

/** Warm a read-only branch checkout without blocking a capability status read. */
function warmSharedCapabilityCheckout(input: {
  repositoryUrl: string;
  branch: string;
  dataDir: string;
  afterCheckout?: (checkoutPath: string) => Promise<unknown>;
}): boolean {
  const cacheKey = `${input.repositoryUrl}\0${input.branch}`;
  if (sharedCapabilityCheckouts.has(cacheKey) || completedCapabilityCheckouts.has(cacheKey)) {
    return sharedCapabilityCheckouts.has(cacheKey);
  }
  if (failedCapabilityCheckouts.has(cacheKey)) return false;

  const operation = getSharedProjectGitContextCheckout({
    repositoryUrl: input.repositoryUrl,
    branch: input.branch,
    dataDir: input.dataDir,
    preferLocalReference: true,
  }).then(async checkoutPath => {
    completedCapabilityCheckouts.add(cacheKey);
    try {
      await input.afterCheckout?.(checkoutPath);
    } catch (error) {
      console.warn('[developer-tools] capability scan failed:',
        error instanceof Error ? error.message : error);
    }
  }).catch((error: unknown) => {
    console.warn('[developer-tools] capability checkout failed:',
      error instanceof Error ? error.message : error);
    failedCapabilityCheckouts.add(cacheKey);
  }).finally(() => {
    if (sharedCapabilityCheckouts.get(cacheKey) === operation) {
      sharedCapabilityCheckouts.delete(cacheKey);
    }
  });
  sharedCapabilityCheckouts.set(cacheKey, operation);
  return true;
}

function validRunLoggedScope(scope: TaskCommandLogScope | undefined): scope is TaskCommandLogScope {
  return Boolean(scope && typeof scope.taskRoot === 'string' && scope.taskRoot
    && typeof scope.logDirectory === 'string' && scope.logDirectory
    && (scope.runtimeRoot === undefined || Boolean(scope.runtimeRoot)));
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
  capturePreviewPage: (url: string) => Promise<string | null>;
  gitRuntimeSync?: GitRuntimeSync;
  taskBrowser: TaskBrowserService;
  authorizeProjectRequest: AuthorizeProjectRequest;
  authorizeProjectToolRequest: AuthorizeProjectToolRequest;
  /** Resolves the conversation a run belongs to, or null once the run is gone. */
  findRunConversation: (runId: string) => { projectId: string; conversationId: string } | null;
  /** Refresh the named Run's inactivity watchdog without emitting agent output. */
  noteRunActivity?: (runId: string) => void;
  /**
   * A verified build artifact just landed. An already team-shared project uses
   * this to republish immediately: compiled outputs can sit in watcher-ignored
   * directories, so file events alone are not a reliable trigger.
   */
  /** Reuse the manual project-cover HDW upload path for preview covers. */
  syncPreviewCoverToHdw?: (projectId: string, coverBuffer: Buffer, projectDir: string) => Promise<void>;
  /** Notify mounted task lists after a local preview cover digest changes. */
  notifyPreviewCoverChanged?: (projectId: string, coverDigest: string) => void;
  /** The ready build receipt lets callers regenerate derived views, such as covers. */
  onBuildCompleted?: (projectId: string, build: CompiledArtifactBuild) => void;
}

export function registerDeveloperToolsRoutes(app: Express, ctx: RegisterDeveloperToolsRoutesDeps) {
  const route = '/api/projects/:id/conversations/:conversationId/developer-tools';
  const coverJobs = new Map<string, Promise<void>>();
  const coverForceRequested = new Map<string, boolean>();
  const previewWatchers = new Map<string, { watcher: FSWatcher; runtimeRoot: string }>();
  /** Best-effort preview cover: only replaces a blank or missing cover so a
   * good static-file cover is not overwritten by an unverified screenshot. */
  async function storePreviewCover(projectId: string, projectDir: string, screenshotBase64: string,
    options: { force?: boolean } = {}): Promise<void> {
    const coverFile = path.join(projectDir, '.cover.png');
    let existing: Buffer | undefined;
    try {
      existing = await readFile(coverFile);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
    if (!options.force && existing && existing.length > 0 && !await isLikelyBlankCover(existing)) return;
    const buffer = Buffer.from(screenshotBase64, 'base64');
    const normalized = await normalizeProjectCover(buffer);
    if (await isLikelyBlankCover(normalized)) return;
    const digest = createHash('sha256').update(normalized).digest('hex');
    const tempCoverFile = path.join(projectDir, '.cover.tmp.png');
    await writeFile(tempCoverFile, normalized);
    await rename(tempCoverFile, coverFile);
    updateProject(ctx.db, projectId, { coverDigest: digest });
    void ctx.syncPreviewCoverToHdw?.(projectId, normalized, projectDir).catch(() => {});
    ctx.notifyPreviewCoverChanged?.(projectId, digest);
  }
  async function hasHealthyCover(projectId: string, projectDir: string): Promise<boolean> {
    try {
      const existing = await readFile(path.join(projectDir, '.cover.png'));
      if (existing.length > 0 && !await isLikelyBlankCover(existing)) return true;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
    return false;
  }
  /**
   * Verify before capturing so a cover is an observed UI, not merely an HTTP
   * response. Jobs are conversation-scoped and never delay the API response.
   */
  async function captureCover(projectId: string, key: string, projectDir: string,
    options: { force?: boolean } = {}): Promise<void> {
    const jobKey = `${projectId}:${key}`;
    const running = coverJobs.get(jobKey);
    if (running) {
      if (options.force) coverForceRequested.set(jobKey, true);
      return running;
    }
    const job = (async () => {
      const started = ctx.developerTools.previewStatus(key, projectDir);
      if (started.state !== 'running' || !started.url) return;
      if (!options.force && await hasHealthyCover(projectId, projectDir)) return;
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
      await storePreviewCover(projectId, projectDir, screenshot, options);
    })();
    coverJobs.set(jobKey, job);
    void job.finally(() => {
      if (coverJobs.get(jobKey) === job) coverJobs.delete(jobKey);
      if (coverForceRequested.get(jobKey) === true) {
        coverForceRequested.delete(jobKey);
        void captureCover(projectId, key, projectDir, { force: true }).catch(() => {});
      }
    }).catch(() => {});
    return job;
  }
  function schedulePreviewCover(projectId: string, key: string, projectDir: string,
    options: { force?: boolean } = {}): void {
    void captureCover(projectId, key, projectDir, options).catch(() => {});
  }
  /** Preview changes happen in the runtime checkout, not the sparse task root. */
  function watchPreviewFiles(projectId: string, key: string, projectDir: string, runtimeRoot?: string) {
    const watchRoot = path.resolve(runtimeRoot ?? projectDir);
    const existing = previewWatchers.get(key);
    if (existing?.runtimeRoot === watchRoot) return;
    void closePreviewWatcher(key);
    const watcher = chokidar.watch(watchRoot, {
      ignored: makeIgnored(watchRoot),
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
      followSymlinks: false,
    });
    previewWatchers.set(key, { watcher, runtimeRoot: watchRoot });
    let timer: NodeJS.Timeout | undefined;
    watcher.on('all', () => {
      clearTimeout(timer);
      timer = setTimeout(() => schedulePreviewCover(projectId, key, projectDir, { force: true }), 750);
    });
    watcher.on('error', () => {});
  }
  async function closePreviewWatcher(key: string): Promise<void> {
    const watcher = previewWatchers.get(key);
    if (!watcher) return;
    previewWatchers.delete(key);
    await watcher.watcher.close().catch(() => {});
  }
  function latestUserDevelopmentAction(conversationId: string): 'preview' | 'build' | null {
    const row = ctx.db.prepare(`SELECT development_action AS developmentAction
      FROM messages WHERE conversation_id = ? AND role = 'user'
      ORDER BY position DESC LIMIT 1`).get(conversationId) as { developmentAction?: string } | undefined;
    return row?.developmentAction === 'preview' || row?.developmentAction === 'build'
      ? row.developmentAction
      : null;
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
    const key = conversation.id;
    const preparesRuntimeCheckout = action === 'prompt-preview' || action === 'prompt-build';
    const reusesRuntimeCheckout = action === 'begin-build' || action === 'run-logged' || action === 'start'
      || action === 'restart' || action === 'build-complete';
    const gitContext = developerToolsGitContext({
      projectsRoot: ctx.paths.PROJECTS_DIR,
      dataDir: ctx.paths.RUNTIME_DATA_DIR,
      projectId: project.id,
      metadata: project.metadata,
    });
    let runtimeRoot: string | null = null;
    try {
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
            onReady: (runnerRoot, taskRoot) => ctx.gitRuntimeSync?.ensure(taskRoot, runnerRoot) ?? Promise.resolve(),
          })
        : gitContext?.runtimeRoot ?? null;
      runtimeRoot ??= gitContext?.runtimeRoot ?? null;
      if (method === 'get') {
        const status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
        if (typeof req.query.runId === 'string') {
          const results = developmentResultMessage(ctx.db, key, req.query.runId).results;
          const build = results.find(item => item.kind === 'build');
          const currentBuild = status.build;
          status.build = build?.kind === 'build'
            ? await verifyCompiledArtifact(root, build.build, undefined, runtimeRoot ?? undefined)
            : null;
          if (status.build) {
            const output = await readRunBuildOutput(root, status.build, currentBuild);
            if (output) status.buildOutput = output;
          }
          // Each recorded preview opens the current service in this conversation.
          if (!results.some(item => item.kind === 'preview')) {
            Object.assign(status.preview, { state: 'stopped', url: null, canRestart: false });
          }
          if (status.preview.state !== 'running' || status.preview.representativePage?.runId !== req.query.runId) delete status.preview.representativePage;
        } else {
          const git = developerToolsGitContext({ projectsRoot: ctx.paths.PROJECTS_DIR, dataDir: ctx.paths.RUNTIME_DATA_DIR,
            projectId: project.id, metadata: project.metadata });
          if (project.metadata?.framework === 'vue') {
            status.capabilities = {
              preview: true,
              build: true,
              checkoutPending: projectWorktreePreparationState(projectWorktreePreparations, {
                projectsRoot: ctx.paths.PROJECTS_DIR,
                dataDir: ctx.paths.RUNTIME_DATA_DIR,
                projectId: project.id,
                metadata: project.metadata,
              }),
            };
          } else {
            // Existing artifact records remain openable, but capability buttons
            // describe the code on the currently selected branch, not history.
            status.capabilities = await frontendCapabilities(root, git, runtimeRoot ?? undefined);
            if (/\.html?$/i.test(status.build?.outputFile ?? '')) status.capabilities.preview = true;
            // The first capability read has no runner yet. Kick off a read-only
            // shared checkout in the background; the next poll can inspect it.
            if (!runtimeRoot && git && !(status.capabilities.preview && status.capabilities.build)) {
              const selection = selectedCapabilityBranch(project.metadata);
              if (selection) {
                const warming = warmSharedCapabilityCheckout({
                  ...selection,
                  dataDir: ctx.paths.RUNTIME_DATA_DIR,
                  afterCheckout: checkoutPath => frontendCapabilities(root, {
                    directory: checkoutPath,
                    preparing: false,
                  }),
                });
                status.capabilities.checkoutPending ||= warming;
              }
            }
          }
          // Entering a conversation is cheap: keep a healthy existing cover.
          if (status.preview.state === 'running' && status.preview.url) {
            schedulePreviewCover(project.id, key, root);
            watchPreviewFiles(project.id, key, root, runtimeRoot ?? undefined);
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
        const result = await ctx.taskBrowser.execute(toolGrant.runId, root, command, url);
        return res.json(result);
      }
      if (body?.runId !== undefined) {
        if (typeof body.runId !== 'string' || !body.runId || body.runId.length > 128) throw new Error('Invalid runId');
        developmentResultMessage(ctx.db, key, body.runId);
      }
      const finish = async (status: DeveloperToolsStatus, kind?: 'preview' | 'build') => {
        if (body?.runId) {
          if (kind === 'preview' && status.preview.state === 'running' && status.preview.url) {
            status = await ctx.developerTools.observeExpectedPage(key, root, body.runId, status, body.action === 'prompt-preview');
            if (status.preview.state === 'running' && status.preview.url) {
              recordDevelopmentResult(ctx.db, key, body.runId, { kind, url: status.preview.url,
                generation: status.preview.generation, ownership: status.preview.ownership ?? 'managed',
                ...(status.preview.instanceId ? { instanceId: status.preview.instanceId } : {}) });
            }
          }
          if (kind === 'build' && status.build) recordDevelopmentResult(ctx.db, key, body.runId, { kind, build: status.build });
        }
        if (kind === 'preview' && status.preview.state === 'running' && status.preview.url) {
          schedulePreviewCover(project.id, key, root, { force: true });
          watchPreviewFiles(project.id, key, root, runtimeRoot ?? undefined);
        }
        return res.json({ status });
      };
      switch (body?.action) {
        case 'prompt-preview': case 'prompt-build': {
          let status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          const previousBuild = status.build;
          const artifactPresent = status.artifactPresent === true;
          // The recompile prompt must follow the output that is really on disk; an
          // in-progress build that never captured input only carries the default path.
          const existingBuildFile = artifactPresent ? status.artifactFile ?? previousBuild?.outputFile : undefined;
          let previewConfig;
          let lastRecipe;
          const offlineBuild = body.action === 'prompt-build' && project.metadata?.framework !== 'vue'
            ? (await inspectFrontend(root, gitContext, runtimeRoot ?? undefined)).offlineBuild
            : undefined;
          if (body.action === 'prompt-preview') {
            const prepared = await ctx.developerTools.preparePreview(key, root, runtimeRoot ?? undefined);
            status = prepared.status;
            previewConfig = prepared.config;
            if (status.preview.state === 'running') return await finish(status, 'preview');
            if (prepared.attemptedProjectConfig && status.preview.state === 'failed') return await finish(status);
          } else {
            if (body.offlineBuild && !offlineBuild) {
              return ctx.http.sendApiError(res, 409, 'DEVELOPER_TOOLS_FAILED', OFFLINE_BUILD_NOT_AVAILABLE);
            }
            if (!offlineBuild) lastRecipe = await previousBuildRecipe(root, key, runtimeRoot ?? undefined);
            if (previousBuild?.status !== 'building') {
              status = await ctx.developerTools.beginBuild(key, root, undefined, runtimeRoot ?? undefined);
            }
          }
          return res.json({ status, prompt: developerToolsPrompt({
            action: body.action, taskId: project.id, conversationId: conversation.id, cwd: root,
            runtimeRoot: runtimeRoot ?? undefined,
            daemonUrl: `http://127.0.0.1:${ctx.http.resolvedPortRef.current}`,
            workspaceId: toolGrant ? toolWorkspace?.workspace?.workspaceId : req.get('x-od-workspace-id'),
            memberId: toolGrant ? toolWorkspace?.workspace?.workspaceMemberId : req.get('x-od-workspace-member-id'),
            workspaceType: toolGrant ? undefined : req.get('x-od-workspace-type'),
            buildId: status.build?.id,
            previousBuild, lastRecipe, previewConfig, preview: status.preview,
            existingBuildFile, offlineBuild,
          }) });
        }
        case 'stop-build': {
          let status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          if (status.build?.status === 'building') {
            const stoppedCommand = await ctx.developerTools.stopBuildProcess(key);
            const activeRuns = ctx.design.runs.list({ conversationId: key, status: 'active' });
            // Only the latest compile request owns permission to interrupt its Run;
            // an active unrelated turn must not be cancelled by a stale build receipt.
            const canStopRun = activeRuns.length > 0 && latestUserDevelopmentAction(key) === 'build';
            if (canStopRun) {
              await Promise.all(activeRuns.map(
                (run: NonNullable<ReturnType<typeof ctx.design.runs.get>>) =>
                  ctx.design.runs.cancel(run, 'user_stop'),
              ));
            }
            if (stoppedCommand || canStopRun || activeRuns.length === 0) {
              status = await ctx.developerTools.abandonBuild(key, root, RUN_STOPPED_BUILD_ERROR);
            }
            if (stoppedCommand && !canStopRun && activeRuns.length > 0) {
              // The daemon-owned command is gone, but this turn owns unrelated
              // work; leave the Run and receipt untouched until the agent reports.
              status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
            }
          }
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
          const offlineBuild = body.buildId && body.args.length === 2 && body.args[0] === 'run'
            && body.args[1] === 'build:offline' && project.metadata?.framework !== 'vue'
            ? (await inspectFrontend(root, gitContext, runtimeRoot ?? undefined)).offlineBuild
            : undefined;
          if (offlineBuild && body.command.toLowerCase().replace(/\.cmd$/, '') !== offlineBuild.packageManager) {
            throw new Error('Run build:offline with the project package manager.');
          }
          const { status, run } = await runLoggedWithBuildKeepAlive({
            runId: toolGrant.runId,
            buildId: body.buildId,
            noteRunActivity: ctx.noteRunActivity,
            operation: () => ctx.developerTools.runLogged(
              key, root, body, runtimeRoot ?? undefined, Boolean(offlineBuild),
            ),
          });
          return res.json({ status, run });
        }
        case 'begin-build':
          if (typeof body.file !== 'string' || typeof body.sourceFile !== 'string') throw new Error('file and sourceFile are required');
          return await finish(await ctx.developerTools.beginBuild(key, root, {
            file: body.file, sourceFile: body.sourceFile, buildId: body.buildId,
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
        case 'start': return await finish(await ctx.developerTools.start(key, root, body.config, runtimeRoot ?? undefined), 'preview');
        case 'stop':
          await closePreviewWatcher(key);
          return res.json({ status: await ctx.developerTools.stop(key, root, body.instanceId) });
        case 'restart': return await finish(await ctx.developerTools.restart(
          key, root, body.instanceId, runtimeRoot ?? undefined,
        ), 'preview');
        case 'capture-cover': {
          await captureCover(project.id, key, root, { force: true }).catch(() => {});
          return res.json({
            status: await ctx.developerTools.status(key, root, runtimeRoot ?? undefined),
          });
        }
        case 'build-complete': {
          if (typeof body.file !== 'string' || typeof body.buildId !== 'string') throw new Error('file and buildId are required');
          if (runtimeRoot && !await stat(runtimeRoot).catch(() => null)) {
            throw new Error('Git runtime runner is missing; run prompt-build again before completing this build');
          }
          if (runtimeRoot) await ctx.gitRuntimeSync?.ensure(root, runtimeRoot);
          const offlineBuild = project.metadata?.framework !== 'vue'
            ? (await inspectFrontend(root, gitContext, runtimeRoot ?? undefined)).offlineBuild
            : undefined;
          const status = await ctx.developerTools.completeBuild(
            key, root, body.file, body.buildId, body.sourceFile, body.recipe, runtimeRoot ?? undefined, Boolean(offlineBuild),
          );
          const completedBuild = status.build;
          if (!completedBuild) throw new Error('Compiled artifact receipt is missing');
          ctx.onBuildCompleted?.(project.id, completedBuild);
          return await finish(status, 'build');
        }
        case 'build-failed':
          if (typeof body.buildId !== 'string' || typeof body.error !== 'string') throw new Error('buildId and error are required');
          return await finish(await ctx.developerTools.failBuild(key, root, body.buildId, body.error), 'build');
        default: return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Unknown developer-tools action');
      }
    } catch (error) {
      if (error instanceof TaskBrowserError) {
        return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error.message, { details: { browserCode: error.code } });
      }
      return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error instanceof Error ? error.message : String(error));
    }
  });
  return {
    /** Release the file watchers of conversations that are about to disappear. */
    async closePreviewWatchers(keys: Iterable<string>) {
      for (const key of keys) await closePreviewWatcher(key);
    },
  };
}
