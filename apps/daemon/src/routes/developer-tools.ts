import type { Express } from 'express';
import { stat } from 'node:fs/promises';
import type { CompiledArtifactBuild, DeveloperToolsAction, DeveloperToolsStatus } from '@open-design/contracts';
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
import { compiledArtifactPath, previousBuildRecipe, verifyCompiledArtifact } from '../artifacts/compiled-artifact.js';
import { developerToolsGitContext, ensureProjectGitRuntimeCheckout } from '../git-workspace.js';
import type { GitRuntimeSync } from '../git-runtime-sync.js';
import { frontendCapabilities } from '../services/frontend-capabilities.js';
import { parseTaskBrowserCommand, type TaskBrowserService } from '../browser/task-browser.js';
import { TaskBrowserError } from '../browser/task-browser-error.js';

const manualBuildRequired = 'Click "Compile artifact" in the client to start a build.';

export interface RegisterDeveloperToolsRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore' | 'projectFiles' | 'conversations' | 'auth' | 'isApiTokenAuthorization'> {
  developerTools: DeveloperToolsService;
  gitRuntimeSync?: GitRuntimeSync;
  taskBrowser: TaskBrowserService;
  authorizeProjectRequest: AuthorizeProjectRequest;
  authorizeProjectToolRequest: AuthorizeProjectToolRequest;
  /** Resolves the conversation a run belongs to, or null once the run is gone. */
  findRunConversation: (runId: string) => { projectId: string; conversationId: string } | null;
  /**
   * A verified build artifact just landed. An already team-shared project uses
   * this to republish immediately: compiled outputs can sit in watcher-ignored
   * directories, so file events alone are not a reliable trigger.
   */
  /** The ready build receipt lets callers regenerate derived views, such as covers. */
  onBuildCompleted?: (projectId: string, build: CompiledArtifactBuild) => void;
}

export function registerDeveloperToolsRoutes(app: Express, ctx: RegisterDeveloperToolsRoutesDeps): void {
  const route = '/api/projects/:id/conversations/:conversationId/developer-tools';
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
    if (body?.action === 'prompt-build') {
      // Browser origins are checked by the daemon's API middleware. Agent
      // runs can continue a build via its ID, but cannot issue the UI action.
      const origin = req.get('origin');
      if (toolGrant || body.runId !== undefined || !origin || origin === 'null') {
        return ctx.http.sendApiError(res, 403, 'FORBIDDEN', manualBuildRequired);
      }
    }
    if (body?.action === 'begin-build' && (typeof body.buildId !== 'string' || !body.buildId.trim())) {
      return ctx.http.sendApiError(res, 403, 'FORBIDDEN', manualBuildRequired);
    }
    const root = ctx.projectFiles.resolveProjectDir(ctx.paths.PROJECTS_DIR, project.id, project.metadata);
    const key = conversation.id;
    const preparesRuntimeCheckout = action === 'prompt-preview' || action === 'prompt-build';
    const reusesRuntimeCheckout = action === 'begin-build' || action === 'start';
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
          status.build = build?.kind === 'build'
            ? await verifyCompiledArtifact(root, build.build, undefined, runtimeRoot ?? undefined)
            : null;
          const preview = results.find(item => item.kind === 'preview');
          if (preview?.kind !== 'preview' || preview.generation !== status.preview.generation
            || preview.instanceId !== status.preview.instanceId
            || status.preview.state === 'running' && preview.url !== status.preview.url) {
            Object.assign(status.preview, { state: 'stopped', url: null, canRestart: false });
          }
          if (status.preview.state !== 'running' || status.preview.representativePage?.runId !== req.query.runId) delete status.preview.representativePage;
        } else {
          const git = developerToolsGitContext({ projectsRoot: ctx.paths.PROJECTS_DIR, dataDir: ctx.paths.RUNTIME_DATA_DIR,
            projectId: project.id, metadata: project.metadata });
          status.capabilities = await frontendCapabilities(root, git);
          const build = status.build;
          if (!status.capabilities.build && build?.sourceDigest && build.sourceFile !== build.outputFile) {
            status.capabilities.build = Boolean(await compiledArtifactPath(root, build.sourceFile).catch(() => null));
          }
        }
        return res.json({ status });
      }
      if (body?.action === 'browser') {
        if (!toolGrant) return ctx.http.sendApiError(res, 403, 'FORBIDDEN', 'Task browser access requires an active Run token');
        const command = parseTaskBrowserCommand(body.command);
        const preview = ctx.developerTools.previewStatus(key, root);
        const url = preview.state === 'running' && preview.ownership === 'managed' ? preview.url ?? undefined : undefined;
        // Workspace authorization awaited I/O. Recheck the grant before creating a browser lease.
        if (!ctx.auth.authorizeToolRequest(req, res, 'developer-tools:execute', { endpoint: DEVELOPER_TOOLS_TOOL_ENDPOINT })) return;
        const browser = await ctx.taskBrowser.execute(toolGrant.runId, root, command, url);
        return res.json(browser);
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
        return res.json({ status });
      };
      switch (body?.action) {
        case 'prompt-preview': case 'prompt-build': {
          let status = await ctx.developerTools.status(key, root, runtimeRoot ?? undefined);
          const previousBuild = status.build;
          const artifactPresent = status.artifactPresent === true;
          let previewConfig;
          let lastRecipe;
          if (body.action === 'prompt-preview') {
            const prepared = await ctx.developerTools.preparePreview(key, root, runtimeRoot ?? undefined);
            status = prepared.status;
            previewConfig = prepared.config;
            if (status.preview.state === 'running') return await finish(status, 'preview');
            if (prepared.attemptedProjectConfig && status.preview.state === 'failed') return await finish(status);
          } else {
            lastRecipe = await previousBuildRecipe(root, key, runtimeRoot ?? undefined);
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
            existingBuildFile: artifactPresent ? previousBuild?.outputFile : undefined,
          }) });
        }
        case 'begin-build':
          if (typeof body.file !== 'string' || typeof body.sourceFile !== 'string') throw new Error('file and sourceFile are required');
          return await finish(await ctx.developerTools.beginBuild(key, root, {
            file: body.file, sourceFile: body.sourceFile, buildId: body.buildId,
          }, runtimeRoot ?? undefined), 'build');
        case 'use-build': {
          const status = await ctx.developerTools.status(key, root);
          if (status.build?.status !== 'ready') throw new Error('No matching ready compiled artifact; verify or compile it first');
          return await finish(status, 'build');
        }
        case 'attach-preview':
          if (typeof body.url !== 'string') throw new Error('url is required');
          return await finish(await ctx.developerTools.attach(key, root, body.url), 'preview');
        case 'start': return await finish(await ctx.developerTools.start(key, root, body.config, runtimeRoot ?? undefined), 'preview');
        case 'stop': return res.json({ status: await ctx.developerTools.stop(key, root, body.instanceId) });
        case 'restart': return await finish(await ctx.developerTools.restart(key, root, body.instanceId), 'preview');
        case 'build-complete': {
          if (typeof body.file !== 'string' || typeof body.buildId !== 'string') throw new Error('file and buildId are required');
          if (runtimeRoot && !await stat(runtimeRoot).catch(() => null)) {
            throw new Error('Git runtime runner is missing; run prompt-build again before completing this build');
          }
          if (runtimeRoot) await ctx.gitRuntimeSync?.ensure(root, runtimeRoot);
          const status = await ctx.developerTools.completeBuild(
            key, root, body.file, body.buildId, body.sourceFile, body.recipe, runtimeRoot ?? undefined,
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
}
