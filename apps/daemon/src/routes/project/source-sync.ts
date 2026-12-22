import type { Express } from 'express';

import type { SourceSyncRouteHost } from '../../services/source-sync/host.js';
import type { RouteDeps } from '../../server-context.js';

export interface RegisterSourceSyncRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore'> {
  sourceSync?: SourceSyncRouteHost;
  authorizeProjectRequest: RouteDeps<'authorizeProjectRequest'>['authorizeProjectRequest'];
}

/**
 * Status and manual control of the source sync that keeps a linked Git
 * branch's source in step with hand-edited compiled deliverables.
 */
export function registerSourceSyncRoutes(app: Express, ctx: RegisterSourceSyncRoutesDeps): void {
  const { db } = ctx;
  const { sendApiError } = ctx.http;

  const authorize = async (
    req: any,
    res: any,
    projectId: string,
    mode: 'read' | 'write',
  ): Promise<boolean> => {
    if (!ctx.projectStore.getProject(db, projectId)) {
      sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Task not found');
      return false;
    }
    if (!ctx.sourceSync) {
      sendApiError(res, 404, 'SOURCE_SYNC_UNAVAILABLE', 'Source sync is not available');
      return false;
    }
    return ctx.authorizeProjectRequest(req, res, projectId, mode === 'read'
      ? { mode: 'read' }
      : { mode: 'write', capability: 'writeFiles' });
  };

  app.get('/api/projects/:id/source-sync', async (req, res) => {
    try {
      if (!await authorize(req, res, req.params.id, 'read')) return;
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ status: ctx.sourceSync!.status(req.params.id) });
    } catch (error) {
      return sendApiError(res, 400, 'SOURCE_SYNC_FAILED',
        error instanceof Error ? error.message : String(error));
    }
  });

  app.post('/api/projects/:id/source-sync/flush', async (req, res) => {
    try {
      if (!await authorize(req, res, req.params.id, 'write')) return;
      return res.json(await ctx.sourceSync!.flush(req.params.id));
    } catch (error) {
      return sendApiError(res, 400, 'SOURCE_SYNC_FAILED',
        error instanceof Error ? error.message : String(error));
    }
  });

  app.post('/api/projects/:id/source-sync/retry', async (req, res) => {
    try {
      if (!await authorize(req, res, req.params.id, 'write')) return;
      return res.json({ status: ctx.sourceSync!.retry(req.params.id) });
    } catch (error) {
      return sendApiError(res, 400, 'SOURCE_SYNC_FAILED',
        error instanceof Error ? error.message : String(error));
    }
  });

  app.post('/api/projects/:id/source-sync/release', async (req, res) => {
    try {
      if (!await authorize(req, res, req.params.id, 'write')) return;
      return res.json({ status: ctx.sourceSync!.release(req.params.id) });
    } catch (error) {
      return sendApiError(res, 400, 'SOURCE_SYNC_FAILED',
        error instanceof Error ? error.message : String(error));
    }
  });
}
