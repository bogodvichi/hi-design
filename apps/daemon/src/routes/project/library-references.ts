import { createHash } from 'node:crypto';
import type { Express } from 'express';
import type { Project, WorkspaceLibraryMaterial, WorkspaceLibraryReferenceResponse } from '@open-design/contracts';
import type { RouteDeps } from '../../server-context.js';
import type { BoundWorkspaceResourceMutationGate } from '../../collab/workspace-resource-mutation.js';
import { HdwCloudError, type HdwCloudClient } from '../../integrations/hdw-cloud.js';

export interface RegisterWorkspaceLibraryReferenceRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore' | 'projectFiles'> {
  hdwClient: HdwCloudClient | null;
  enforceWorkspaceProjectMutation?: BoundWorkspaceResourceMutationGate;
  onLibraryFilesChanged?: (projectId: string) => void;
}

export function registerWorkspaceLibraryReferenceRoutes(app: Express, ctx: RegisterWorkspaceLibraryReferenceRoutesDeps): void {
  app.post('/api/projects/:id/library-references', async (req, res) => {
    const { workspaceId, itemIds } = req.body ?? {};
    if (typeof workspaceId !== 'string' || !Array.isArray(itemIds) || itemIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id))) {
      res.status(400).json({ error: 'INVALID_REQUEST' }); return;
    }
    const taskId = String(req.params.id);
    const gate = ctx.enforceWorkspaceProjectMutation;
    if (!gate) { res.status(503).json({ error: 'UNAVAILABLE' }); return; }
    const { getProject, getWorkspaceProject, getWorkspaceProjectByProjectId, updateProject } = ctx.projectStore;
    const authorize = () => gate(req, res, ctx.http.sendApiError, getWorkspaceProject, getWorkspaceProjectByProjectId, ctx.db, taskId, 'writeFiles');
    if (!await authorize()) return;
    const binding = getWorkspaceProjectByProjectId(ctx.db, taskId);
    if (binding?.workspaceId !== workspaceId) { res.status(403).json({ error: 'WORKSPACE_MISMATCH' }); return; }
    if (!ctx.hdwClient) { res.status(503).json({ error: 'UNAVAILABLE' }); return; }
    const response: WorkspaceLibraryReferenceResponse = { references: [], results: [] };
    for (const id of [...new Set<string>(itemIds)]) {
      try {
        const upstream: { payload: { item: WorkspaceLibraryMaterial; contentBase64: string } } = await ctx.hdwClient.request('GET', `/api/workspaces/${encodeURIComponent(workspaceId)}/library/${encodeURIComponent(id)}/reference`);
        const { item, contentBase64 } = upstream.payload;
        if (!item || item.workspaceId !== workspaceId || item.id !== id || !item.permissions.reference || item.kind === 'folder' || typeof contentBase64 !== 'string') throw new Error('FORBIDDEN');
        const bytes = Buffer.from(contentBase64, 'base64');
        const digest = createHash('sha256').update(bytes).digest('hex');
        if (item.digest && digest !== item.digest) throw new Error('DIGEST_MISMATCH');
        if (!await authorize()) return;
        const task: Project | null = getProject(ctx.db, taskId);
        if (!task) throw new Error('NOT_FOUND');
        const source = createHash('sha256').update(`${workspaceId}:${id}`).digest('hex');
        const name = item.url ? `${item.name}.url` : item.name;
        const path = `资料库/${source}/${digest}/${name}`;
        const file = await ctx.projectFiles.writeProjectFile(ctx.paths.PROJECTS_DIR, taskId, path, bytes, task.metadata);
        const reference = { workspaceId, materialId: id, digest, name: item.name, path: file.name };
        // Merge with the latest metadata after the asynchronous write; never overwrite a concurrent update.
        const current: Project = getProject(ctx.db, taskId);
        const references = current.metadata?.libraryReferences ?? [];
        updateProject(ctx.db, taskId, { metadata: { ...current.metadata, libraryReferences: [...references.filter(entry => entry.path !== reference.path), reference] } });
        response.references.push(reference);
        response.results.push({ id, ok: true });
        ctx.onLibraryFilesChanged?.(taskId);
      } catch (error) { response.results.push({ id, ok: false, error: error instanceof HdwCloudError && error.status === 403 ? 'FORBIDDEN' : error instanceof HdwCloudError && error.status === 404 ? 'NOT_FOUND' : 'UNAVAILABLE' }); }
    }
    res.json(response);
  });
}
