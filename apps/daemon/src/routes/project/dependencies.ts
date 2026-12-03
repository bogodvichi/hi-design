import type { Express, Request, Response } from 'express';
import type { AcquireTaskDependencyRequest, AcquireTaskDependencyResponse, ProjectMetadata, TaskContextProject, TaskDependenciesResponse, TaskDependencyBinding, TaskContextRequest, TaskContextResponse } from '@open-design/contracts';
import { bindTaskDependency, listStagedTaskRoots, TaskDependencyError, withTaskDependencyLock } from '../../artifacts/task-dependencies.js';

interface DependencyTask { id: string; metadata?: ProjectMetadata | null }
interface Dependencies {
  getTask: (id: string) => DependencyTask | null;
  updateMetadata: (id: string, metadata: ProjectMetadata) => void;
  resolveTaskDir: (task: DependencyTask) => string;
  authorizeRead: (req: Request, res: Response, taskId: string) => Promise<boolean>;
  authorizeWrite: (req: Request, res: Response, taskId: string) => Promise<boolean>;
  authorizeAcquisition?: (req: Request, res: Response, taskId: string, operation?: 'project:acquire-dependency' | 'project:context') => Promise<boolean>;
  acquire?: (task: DependencyTask, request: AcquireTaskDependencyRequest, signal: AbortSignal, authorizeTask: () => Promise<boolean>) => Promise<TaskDependencyBinding>;
  context?: (task: DependencyTask, request: TaskContextRequest, signal: AbortSignal, authorizeTask: () => Promise<boolean>) => Promise<TaskContextResponse>;
  resolveProjectContext?: (task: DependencyTask) => Promise<TaskContextProject | undefined>;
  sendError: (res: Response, status: number, code: string, message: string) => unknown;
}

export function sendDependencyAccessFailure(error: unknown, res: Response, sendError: Dependencies['sendError']): boolean {
  if (!(error instanceof TaskDependencyError)) return false;
  const status = error.code === 'DEPENDENCY_ACCESS_DENIED' ? 403
    : error.code === 'DEPENDENCY_AUTHORITY_UNAVAILABLE' || error.code === 'DEPENDENCY_SOURCE_UNAVAILABLE' ? 503
    : error.code === 'DEPENDENCY_VERSION_UNAVAILABLE' || error.code === 'DEPENDENCY_CHANGED'
      || error.code.startsWith('PREVIEW_BUILD_') || error.code === 'PREVIEW_SOURCE_CHANGED' ? 409 : null;
  if (!status) return false;
  sendError(res, status, error.code, error.message);
  return true;
}

export function registerProjectDependencyRoutes(app: Express, deps: Dependencies): void {
  const route = '/api/projects/:id/dependencies';
  app.post('/api/projects/:id/context', async (req, res) => {
    const taskId = String(req.params.id), task = deps.getTask(taskId);
    if (!task) { deps.sendError(res, 404, 'PROJECT_NOT_FOUND', 'task not found'); return; }
    const authorizeTask = () => deps.authorizeAcquisition
      ? deps.authorizeAcquisition(req, res, taskId, 'project:context') : deps.authorizeWrite(req, res, taskId);
    if (!await authorizeTask()) return;
    if (!deps.context) { deps.sendError(res, 503, 'DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Context preparation is unavailable'); return; }
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', abort); res.once('close', abort);
    try {
      const response = await deps.context(task, req.body, controller.signal, authorizeTask);
      if (controller.signal.aborted || res.headersSent) return;
      const project = await deps.resolveProjectContext?.(task);
      if (controller.signal.aborted || res.headersSent || !await authorizeTask()) return;
      res.setHeader('Cache-Control', 'no-store');
      res.json(project ? { ...response, project } : response);
    } catch (error) {
      if (controller.signal.aborted || res.headersSent) return;
      if (!sendDependencyAccessFailure(error, res, deps.sendError)) {
        deps.sendError(res, 400, error instanceof TaskDependencyError ? error.code : 'CONTEXT_UNAVAILABLE', error instanceof TaskDependencyError ? error.message : 'Context preparation failed');
      }
    } finally { req.off('aborted', abort); res.off('close', abort); }
  });
  app.post(`${route}/acquire`, async (req, res) => {
    const taskId = String(req.params.id);
    const task = deps.getTask(taskId);
    if (!task) { deps.sendError(res, 404, 'PROJECT_NOT_FOUND', 'task not found'); return; }
    const authorizeTask = () => (deps.authorizeAcquisition ?? deps.authorizeWrite)(req, res, taskId);
    if (!await authorizeTask()) return;
    if (!deps.acquire) { deps.sendError(res, 503, 'DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Runtime resource preparation is unavailable'); return; }
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      if (!req.body?.source || !Array.isArray(req.body?.files)) throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'source and an explicit runtime file list are required');
      const dependency = await deps.acquire(task, req.body as AcquireTaskDependencyRequest, controller.signal, authorizeTask);
      if (controller.signal.aborted || res.headersSent || !await authorizeTask()) return;
      const body: AcquireTaskDependencyResponse = { taskId, dependency };
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    } catch (error) {
      if (controller.signal.aborted || res.headersSent) return;
      if (sendDependencyAccessFailure(error, res, deps.sendError)) return;
      deps.sendError(res, 400, error instanceof TaskDependencyError ? error.code : 'DEPENDENCY_UNAVAILABLE', error instanceof TaskDependencyError ? error.message : 'Runtime resource preparation failed');
    } finally {
      req.off('aborted', abort);
      res.off('close', abort);
    }
  });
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
            if (/^\.od-resources\/(?:vela|git|web)-/.test(req.body.root) && !dependencies.some((binding) => binding.root === req.body.root && binding.source)) {
              throw new TaskDependencyError('DEPENDENCY_SOURCE_REQUIRED', 'Acquired resources must be restored through their authorized source');
            }
            const binding = await bindTaskDependency(cwd, req.body.root, req.body.files);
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
