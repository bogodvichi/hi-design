import { createHash } from 'node:crypto';
import { posix } from 'node:path';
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
        const name = item.url ? `${item.name}.url` : item.name;
        let file: { name: string } | undefined;
        const prior = task.metadata?.libraryReferences?.find(entry => entry.workspaceId === workspaceId && entry.materialId === id && entry.digest === digest && entry.path === posix.basename(entry.path));
        if (prior) {
          try {
            const saved = await ctx.projectFiles.readProjectFile(ctx.paths.PROJECTS_DIR, taskId, prior.path, task.metadata);
            if (createHash('sha256').update(saved.buffer).digest('hex') === digest) file = { name: prior.path };
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        const extension = posix.extname(name);
        const stem = extension ? name.slice(0, -extension.length) : name;
        for (let suffix = 0; !file; suffix++) {
          const destination = suffix ? `${stem} (${suffix})${extension}` : name;
          try {
            file = await ctx.projectFiles.writeProjectFile(ctx.paths.PROJECTS_DIR, taskId, destination, bytes, { overwrite: false }, task.metadata);
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        }
        const reference = { workspaceId, materialId: id, digest, name: file.name, path: file.name };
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
