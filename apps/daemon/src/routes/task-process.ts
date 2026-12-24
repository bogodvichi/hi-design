import { TASK_COMMAND_LOGS_API_PATH, TASK_FILE_DELETE_REQUEST_API_PATH, TASK_SCRATCH_API_PATH } from '@open-design/contracts';
import type { Express } from 'express';
import { allocateTaskCommandLogs } from '../runtimes/task-process-context.js';
import { createTaskFileActions, type TaskFileActionScope } from '../services/task-file-actions.js';
import type { RouteDeps } from '../server-context.js';
import type { AuthorizeProjectRequest } from '../collab/project-request-authority.js';

export interface RegisterTaskProcessRoutesDeps {
  auth: Pick<RouteDeps<'auth'>['auth'], 'authorizeToolRequest'>;
  http: Pick<RouteDeps<'http'>['http'], 'sendApiError'>;
  findActiveScope(runId: string, projectId: string): TaskFileActionScope | undefined;
  authorizeProjectRequest: AuthorizeProjectRequest;
  actorIdentity(): string | null;
  deleteFile(scope: TaskFileActionScope, file: string): Promise<void>;
}

export function registerTaskProcessRoutes(app: Express, ctx: RegisterTaskProcessRoutesDeps): void {
  const actions = createTaskFileActions();
  app.post(TASK_COMMAND_LOGS_API_PATH, async (req, res) => {
    const grant = ctx.auth.authorizeToolRequest(req, res, 'task-process:command-logs');
    if (!grant) return;
    // Scope comes from the token and the active run, never the request body.
    const scope = ctx.findActiveScope(grant.runId, grant.projectId);
    if (!scope) {
      return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'Command logging requires an active task Run with process storage');
    }
    try {
      const logs = await allocateTaskCommandLogs(
        scope.cwd, grant.runId, scope.runtimeRoot, scope.processRoot,
      );
      if (ctx.findActiveScope(grant.runId, grant.projectId) !== scope) {
        return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'The task Run ended before logs could be allocated');
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json(logs);
    } catch {
      return ctx.http.sendApiError(res, 409, 'CONFLICT', 'Could not allocate a command log directory in this task Run');
    }
  });

  app.post(TASK_SCRATCH_API_PATH, async (req, res) => {
    const grant = ctx.auth.authorizeToolRequest(req, res, 'task-process:scratch');
    if (!grant) return;
    const scope = ctx.findActiveScope(grant.runId, grant.projectId);
    if (!scope || !scope.isActive() || scope.actorIdentity !== ctx.actorIdentity()) {
      return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'Scratch storage requires the active task Run');
    }
    try {
      if (req.body?.action === 'allocate') return res.json(await actions.allocateScratch(scope, grant.runId));
      if (req.body?.action === 'release' && typeof req.body.id === 'string') {
        return res.json(await actions.releaseScratch(scope, grant.runId, req.body.id));
      }
      return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Expected a scratch allocation or allocation ID to release');
    } catch {
      return ctx.http.sendApiError(res, 409, 'CONFLICT', 'Scratch storage is unavailable or has changed');
    }
  });

  app.post(TASK_FILE_DELETE_REQUEST_API_PATH, async (req, res) => {
    const grant = ctx.auth.authorizeToolRequest(req, res, 'task-process:file-delete');
    if (!grant) return;
    const scope = ctx.findActiveScope(grant.runId, grant.projectId);
    if (!scope || !scope.isActive() || scope.actorIdentity !== ctx.actorIdentity()) {
      return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'File deletion requires the active task Run');
    }
    const connection = new AbortController();
    const onClose = () => connection.abort();
    res.once('close', onClose);
    try {
      const outcome = await actions.requestDelete(scope, req.body?.file, connection.signal);
      if (!connection.signal.aborted) return res.json({ outcome });
    } catch (error) {
      if (!connection.signal.aborted) return ctx.http.sendApiError(res, 400, 'BAD_REQUEST',
        error instanceof Error ? error.message : 'Invalid file deletion request');
    } finally {
      res.off('close', onClose);
    }
  });

  const approvalsPath = '/api/projects/:id/conversations/:conversationId/file-delete-approvals';
  for (const method of ['get', 'post'] as const) app[method](approvalsPath, async (req, res) => {
    if (/^Bearer\s+odtt_/i.test(req.get('authorization')?.trim() ?? '')) {
      return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'Run tokens cannot approve file deletion');
    }
    const { id: projectId, conversationId } = req.params;
    if (!await ctx.authorizeProjectRequest(req, res, projectId, { mode: 'write', capability: 'writeFiles' })) return;
    const actor = ctx.actorIdentity();
    res.setHeader('Cache-Control', 'no-store');
    if (method === 'get') return res.json({ requests: actions.list(projectId, conversationId, actor) });
    const { id, decision } = req.body ?? {};
    if (typeof id !== 'string' || (decision !== 'approve' && decision !== 'deny')) {
      return ctx.http.sendApiError(res, 400, 'BAD_REQUEST', 'Expected an approval ID and approve or deny');
    }
    const outcome = await actions.decide(projectId, conversationId, actor, id, decision, ctx.deleteFile);
    if (!outcome) return ctx.http.sendApiError(res, 409, 'CONFLICT', 'This request is no longer pending');
    return res.json({ outcome });
  });
}
