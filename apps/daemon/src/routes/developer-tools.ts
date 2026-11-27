import type { Express } from 'express';
import type { DeveloperToolsAction } from '@open-design/contracts';
import type { RouteDeps } from '../server-context.js';
import type { AuthorizeProjectRequest } from '../collab/project-request-authority.js';
import type { DeveloperToolsService } from '../services/developer-tools.js';
import { developerToolsPrompt } from '../prompts/developer-tools.js';

export interface RegisterDeveloperToolsRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore' | 'projectFiles' | 'conversations'> {
  developerTools: DeveloperToolsService;
  authorizeProjectRequest: AuthorizeProjectRequest;
}

export function registerDeveloperToolsRoutes(app: Express, ctx: RegisterDeveloperToolsRoutesDeps): void {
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
      if (method === 'get') return res.json({ status: await ctx.developerTools.status(key, root) });
      const body = req.body as DeveloperToolsAction | undefined;
      switch (body?.action) {
        case 'prompt-preview': case 'prompt-build': {
          const status = body.action === 'prompt-build' ? await ctx.developerTools.beginBuild(key, root) : await ctx.developerTools.status(key, root);
          return res.json({ status, prompt: developerToolsPrompt({
            action: body.action, taskId: project.id, conversationId: conversation.id, cwd: root,
            daemonUrl: `http://127.0.0.1:${ctx.http.resolvedPortRef.current}`,
            workspaceId: req.get('x-od-workspace-id'), memberId: req.get('x-od-workspace-member-id'),
            workspaceType: req.get('x-od-workspace-type'),
            buildId: status.build?.id,
          }) });
        }
        case 'start': return res.json({ status: await ctx.developerTools.start(key, root, body.config) });
        case 'stop': return res.json({ status: await ctx.developerTools.stop(key, root) });
        case 'restart': return res.json({ status: await ctx.developerTools.restart(key, root) });
        case 'build-complete':
          if (typeof body.file !== 'string' || typeof body.buildId !== 'string') throw new Error('file and buildId are required');
          return res.json({ status: await ctx.developerTools.completeBuild(key, root, body.file, body.buildId, body.sourceFile) });
        case 'build-failed':
          if (typeof body.buildId !== 'string' || typeof body.error !== 'string') throw new Error('buildId and error are required');
          return res.json({ status: await ctx.developerTools.failBuild(key, root, body.buildId, body.error) });
        default: return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Unknown developer-tools action');
      }
    } catch (error) {
      return ctx.http.sendApiError(res, 400, 'DEVELOPER_TOOLS_FAILED', error instanceof Error ? error.message : String(error));
    }
  });
}
