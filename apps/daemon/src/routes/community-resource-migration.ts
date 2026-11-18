import type { Express } from 'express';
import type { CommunityResourceMigrationPlan, CommunityResourceMigrationResult } from '@open-design/contracts';
import type { RouteDeps } from '../server-context.js';
import { HdwCloudError, type HdwCloudClient } from '../integrations/hdw-cloud.js';

export interface RegisterCommunityResourceMigrationRoutesDeps extends RouteDeps<'http'> {
  hdwClient: HdwCloudClient | null;
}

export function registerCommunityResourceMigrationRoutes(app: Express, ctx: RegisterCommunityResourceMigrationRoutesDeps): void {
  for (const method of ['get', 'post'] as const) {
    app[method]('/api/community/resource-migrations', async (req, res) => {
      if (!ctx.http.isLocalSameOrigin(req, ctx.http.resolvedPortRef.current)) return res.status(403).json({ error: 'CROSS_ORIGIN_REQUEST' });
      if (!ctx.hdwClient) return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
      if (method === 'post' && (typeof req.body?.planId !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.planId))) {
        return res.status(400).json({ error: 'INVALID_MIGRATION_PLAN' });
      }
      try {
        const result = await ctx.hdwClient.request<{ code: number; error?: string; data?: CommunityResourceMigrationPlan | CommunityResourceMigrationResult }>(
          method.toUpperCase(), '/api/community/resource-migrations', method === 'post' ? { planId: req.body.planId } : undefined,
        );
        if (result.payload.code !== 0 || !result.payload.data) return res.status(503).json({ error: result.payload.error || 'COMMUNITY_MIGRATION_NOT_READY' });
        return res.json(result.payload.data);
      } catch (error) {
        return res.status(error instanceof HdwCloudError ? error.status : 503).json({ error: error instanceof HdwCloudError ? error.code : 'COMMUNITY_MIGRATION_UNAVAILABLE' });
      }
    });
  }
}
