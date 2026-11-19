import type { Express, Request, Response } from 'express';
import type { ProjectMetadata, TaskDependenciesResponse } from '@open-design/contracts';
import { bindStagedTaskDependency, listStagedTaskRoots, TaskDependencyError, withTaskDependencyLock } from '../../artifacts/task-dependencies.js';

interface DependencyTask { id: string; metadata?: ProjectMetadata | null }
interface Dependencies {
  getTask: (id: string) => DependencyTask | null;
  updateMetadata: (id: string, metadata: ProjectMetadata) => void;
  resolveTaskDir: (task: DependencyTask) => string;
  authorizeRead: (req: Request, res: Response, taskId: string) => Promise<boolean>;
  authorizeWrite: (req: Request, res: Response, taskId: string) => Promise<boolean>;
  sendError: (res: Response, status: number, code: string, message: string) => unknown;
}

export function registerProjectDependencyRoutes(app: Express, deps: Dependencies): void {
  const route = '/api/projects/:id/dependencies';
  for (const method of ['get', 'post', 'delete'] as const) {
    app[method](route, async (req, res) => {
      const taskId = String(req.params.id);
      const task = deps.getTask(taskId);
      if (!task) { deps.sendError(res, 404, 'PROJECT_NOT_FOUND', 'task not found'); return; }
      if (!await (method === 'get' ? deps.authorizeRead : deps.authorizeWrite)(req, res, taskId)) return;
      try {
        const cwd = deps.resolveTaskDir(task);
        await withTaskDependencyLock(cwd, async () => {
          const current = deps.getTask(taskId)!;
          let dependencies = current.metadata?.runtimeDependencies ?? [];
          if (method === 'post') {
            if (typeof req.body?.root !== 'string') throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'root is required');
            const binding = await bindStagedTaskDependency(cwd, req.body.root);
            const existing = dependencies.find((item) => item.root === binding.root);
            if (existing && existing.digest !== binding.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'An existing binding cannot be replaced with changed bytes');
            if (!existing) dependencies = [...dependencies, binding];
          } else if (method === 'delete') {
            if (typeof req.body?.id !== 'string') throw new TaskDependencyError('INVALID_DEPENDENCY_ROOT', 'id is required');
            // Unbinding does not delete staged bytes or rewrite business code.
            dependencies = dependencies.filter((binding) => binding.id !== req.body.id);
          }
          if (method !== 'get') deps.updateMetadata(taskId, { ...current.metadata, kind: current.metadata?.kind ?? 'prototype', runtimeDependencies: dependencies });
          const body: TaskDependenciesResponse = { taskId, dependencies, stagedRoots: await listStagedTaskRoots(cwd) };
          res.setHeader('Cache-Control', 'no-store');
          res.json(body);
        });
      } catch (error) {
        const code = error instanceof TaskDependencyError ? error.code : 'DEPENDENCY_UNAVAILABLE';
        deps.sendError(res, 400, code, error instanceof Error ? error.message : String(error));
      }
    });
  }
}
