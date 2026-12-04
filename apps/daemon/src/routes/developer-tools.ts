import type { Express } from 'express';
import type { DeveloperToolsAction, DeveloperToolsStatus } from '@open-design/contracts';
import type { RouteDeps } from '../server-context.js';
import type { AuthorizeProjectRequest } from '../collab/project-request-authority.js';
import type { DeveloperToolsService } from '../services/developer-tools.js';
import { developerToolsPrompt } from '../prompts/developer-tools.js';
import { developmentResultMessage, recordDevelopmentResult } from '../storage/development-results.js';
import { compiledArtifactPath, previousBuildRecipe, verifyCompiledArtifact } from '../artifacts/compiled-artifact.js';
import { developerToolsGitContext } from '../git-workspace.js';
import { frontendCapabilities } from '../services/frontend-capabilities.js';
import { registerPagePilotPreparationRoute } from './project/page-pilot-prepare.js';

export interface RegisterDeveloperToolsRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore' | 'projectFiles' | 'conversations'> {
  developerTools: DeveloperToolsService;
  authorizeProjectRequest: AuthorizeProjectRequest;
}

export function registerDeveloperToolsRoutes(app: Express, ctx: RegisterDeveloperToolsRoutesDeps): void {
  registerPagePilotPreparationRoute(app, ctx);
  const route = '/api/projects/:id/conversations/:conversationId/developer-tools';
  for (const method of ['get', 'post'] as const) app[method](route, async (req, res) => {
    const project = ctx.projectStore.getProject(ctx.db, req.params.id);
    if (!project) return ctx.http.sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Task not found');
    if (!await ctx.authorizeProjectRequest(req, res, req.params.id,
      method === 'get' ? { mode: 'read' } : { mode: 'write', capability: 'writeFiles' })) return;
    const conversation = ctx.conversations.getConversation(ctx.db, req.params.conversationId);
    if (!conversation || conversation.projectId !== project.id) {
      return ctx.http.sendApiError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found in this task');
    }
    const root = ctx.projectFiles.resolveProjectDir(ctx.paths.PROJECTS_DIR, project.id, project.metadata);
    const key = conversation.id;
    try {
      if (method === 'get') {
        const status = await ctx.developerTools.status(key, root);
        if (typeof req.query.runId === 'string') {
          const results = developmentResultMessage(ctx.db, key, req.query.runId).results;
          const build = results.find(item => item.kind === 'build');
          status.build = build?.kind === 'build' ? await verifyCompiledArtifact(root, build.build) : null;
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
      const body = req.body as DeveloperToolsAction | undefined;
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
          let status = await ctx.developerTools.status(key, root);
          const previousBuild = status.build;
          let previewConfig;
          let lastRecipe;
          if (body.action === 'prompt-preview') {
            const prepared = await ctx.developerTools.preparePreview(key, root);
            status = prepared.status;
            previewConfig = prepared.config;
            if (status.preview.state === 'running') return await finish(status, 'preview');
            if (prepared.attemptedProjectConfig && status.preview.state === 'failed') return await finish(status);
          } else {
            lastRecipe = await previousBuildRecipe(root, key);
            if (previousBuild?.status !== 'ready') status = await ctx.developerTools.beginBuild(key, root);
          }
          return res.json({ status, prompt: developerToolsPrompt({
            action: body.action, taskId: project.id, conversationId: conversation.id, cwd: root,
            daemonUrl: `http://127.0.0.1:${ctx.http.resolvedPortRef.current}`,
            workspaceId: req.get('x-od-workspace-id'), memberId: req.get('x-od-workspace-member-id'),
            workspaceType: req.get('x-od-workspace-type'),
            buildId: status.build?.id,
            previousBuild, lastRecipe, previewConfig, preview: status.preview,
            existingBuildFile: status.build?.status === 'ready' ? status.build.outputFile : undefined,
          }) });
        }
        case 'begin-build':
          if (typeof body.file !== 'string' || typeof body.sourceFile !== 'string') throw new Error('file and sourceFile are required');
          return await finish(await ctx.developerTools.beginBuild(key, root, { file: body.file, sourceFile: body.sourceFile,
            ...(typeof body.buildId === 'string' ? { buildId: body.buildId } : {}) }), 'build');
        case 'use-build': {
          const status = await ctx.developerTools.status(key, root);
          if (status.build?.status !== 'ready') throw new Error('No matching ready compiled artifact; verify or compile it first');
          return await finish(status, 'build');
        }
        case 'attach-preview':
          if (typeof body.url !== 'string') throw new Error('url is required');
          return await finish(await ctx.developerTools.attach(key, root, body.url), 'preview');
        case 'start': return await finish(await ctx.developerTools.start(key, root, body.config), 'preview');
        case 'stop': return res.json({ status: await ctx.developerTools.stop(key, root, body.instanceId) });
        case 'restart': return await finish(await ctx.developerTools.restart(key, root, body.instanceId), 'preview');
        case 'build-complete':
          if (typeof body.file !== 'string' || typeof body.buildId !== 'string') throw new Error('file and buildId are required');
          return await finish(await ctx.developerTools.completeBuild(key, root, body.file, body.buildId, body.sourceFile, body.recipe), 'build');
        case 'build-failed':
          if (typeof body.buildId !== 'string' || typeof body.error !== 'string') throw new Error('buildId and error are required');
          return await finish(await ctx.developerTools.failBuild(key, root, body.buildId, body.error), 'build');
        default: return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Unknown developer-tools action');
      }
    } catch (error) {
      return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error instanceof Error ? error.message : String(error));
    }
  });
}
