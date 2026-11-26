import path from 'node:path';
import type { ProjectPreviewUrlResponse } from '@open-design/contracts';
import type { ProjectPreviewScopeDeps } from '../server-context.js';
import { TaskDependencyError } from './task-dependencies.js';

export interface ApplicationExport {
  html: string;
  relPath: string;
  sourceUrl: string;
  dispose(): void;
}

/** Export and covers use the same authorized preparation endpoint as FileViewer. */
export async function prepareApplicationExport(input: {
  daemonUrl: string;
  taskId: string;
  file: string;
  workspace?: { workspaceId: string; workspaceMemberId: string } | null;
  scopes: Pick<ProjectPreviewScopeDeps, 'revoke'>;
  signal?: AbortSignal;
}): Promise<ApplicationExport | null> {
  const response = await fetch(new URL(`/api/projects/${encodeURIComponent(input.taskId)}/preview-url?${new URLSearchParams({ file: input.file, runtime: 'application' })}`, input.daemonUrl), {
    headers: { 'x-od-preview-readonly': '1', ...(input.workspace ? { 'x-od-workspace-id': input.workspace.workspaceId, 'x-od-workspace-member-id': input.workspace.workspaceMemberId } : {}) },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    const code = body?.error?.code;
    throw new TaskDependencyError(typeof code === 'string' && /^(?:DEPENDENCY_|PREVIEW_)/.test(code) ? code : 'PREVIEW_BUILD_REQUIRED',
      body?.error?.message ?? 'Application preview could not be prepared for export');
  }
  const body = await response.json() as ProjectPreviewUrlResponse;
  const application = body.application;
  const match = /\/preview\/([^/]+)\/(.+)$/.exec(application?.documentUrl ?? '');
  if (!application || !match) return null;
  const dispose = () => input.scopes.revoke(match[1]!);
  try {
    const document = await fetch(new URL(application.documentUrl, input.daemonUrl), input.signal ? { signal: input.signal } : {});
    if (!document.ok) throw new TaskDependencyError('PREVIEW_BUILD_REQUIRED', 'The prepared application document is unavailable');
    const relPath = decodeURIComponent(match[2]!);
    return { html: await document.text(), relPath,
      sourceUrl: new URL(encodeURIComponent(path.posix.basename(relPath)), application.baseHref).href, dispose };
  } catch (error) { dispose(); throw error; }
}
