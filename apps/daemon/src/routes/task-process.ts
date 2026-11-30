import { TASK_COMMAND_LOGS_API_PATH } from '@open-design/contracts';
import type { Express } from 'express';
import { allocateTaskCommandLogs } from '../runtimes/task-process-context.js';
import type { RouteDeps } from '../server-context.js';

export interface RegisterTaskProcessRoutesDeps {
  auth: Pick<RouteDeps<'auth'>['auth'], 'authorizeToolRequest'>;
  http: Pick<RouteDeps<'http'>['http'], 'sendApiError'>;
  findActiveScope(runId: string, projectId: string): { cwd: string; protectedOutputs: boolean } | undefined;
}

export function registerTaskProcessRoutes(app: Express, ctx: RegisterTaskProcessRoutesDeps): void {
  app.post(TASK_COMMAND_LOGS_API_PATH, async (req, res) => {
    const grant = ctx.auth.authorizeToolRequest(req, res, 'task-process:command-logs');
    if (!grant) return;
    // Scope comes from the token and the active run, never the request body.
    const scope = ctx.findActiveScope(grant.runId, grant.projectId);
    if (!scope) {
      return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'Command logging requires an active task Run with process storage');
    }
    try {
      const logs = await allocateTaskCommandLogs(scope.cwd, grant.runId, scope.protectedOutputs);
      if (ctx.findActiveScope(grant.runId, grant.projectId) !== scope) {
        return ctx.http.sendApiError(res, 403, 'TOOL_OPERATION_DENIED', 'The task Run ended before logs could be allocated');
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json(logs);
    } catch {
      return ctx.http.sendApiError(res, 409, 'CONFLICT', 'Could not allocate a command log directory in this task Run');
    }
  });
}
