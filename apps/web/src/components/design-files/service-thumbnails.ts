import { useEffect, useMemo } from 'react';
import type { HtmlThumbnailsResponse, ProjectFile, WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceIdentityCacheKey, workspaceProjectHeaders } from '../../collab/workspace-identity';

export type ServiceThumbnails = ReturnType<typeof createServiceThumbnails>;

export function useServiceThumbnails(projectId: string, conversationId: string | null | undefined,
  workspace: WorkspaceCollabContext | null | undefined, files: readonly ProjectFile[], shared?: ServiceThumbnails) {
  // A shared script, data file or stylesheet can change without touching HTML.
  const inventory = useMemo(() => shared ? '' : JSON.stringify(files.map(f => [f.name, f.size, f.mtime])), [files, shared]);
  const scope = workspaceIdentityCacheKey(workspace);
  const loader = useMemo(() => shared ?? createServiceThumbnails(projectId, workspace),
    [shared, projectId, conversationId, scope, inventory]);
  useEffect(() => {
    if (!shared) return () => loader.dispose();
  }, [loader, shared]);
  return loader;
}

// Owned by one mounted workspace and one file inventory. Retain small images
// across category switches, never task scripts, DOMs or preview credentials.
function createServiceThumbnails(projectId: string, workspace?: WorkspaceCollabContext | null) {
  const pending = new Map<string, Promise<string | null>>();
  const images = new Map<string, { url: string; expires: number }>();
  const queue = new Map<string, (url: string | null) => void>();
  const running = new Set<AbortController>();

  async function flush() {
    const batch = [...queue].slice(0, 6);
    if (!batch.length) return;
    const query = new URLSearchParams();
    for (const [name] of batch) {
      queue.delete(name);
      query.append('files', name);
    }
    const controller = new AbortController();
    running.add(controller);
    const timeout = setTimeout(() => controller.abort(), 20_000);
    let result: HtmlThumbnailsResponse | undefined;
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/files/html-thumbnails?${query}`, {
        cache: 'no-store', signal: controller.signal,
        ...(workspace ? { headers: workspaceProjectHeaders(workspace) } : {}),
      });
      if (response.ok) result = await response.json();
    } catch {
      // Older daemons and machines without a browser use the isolated frame.
    } finally {
      clearTimeout(timeout);
      running.delete(controller);
      for (const [name, resolve] of batch) {
        pending.delete(name);
        const url = result?.thumbnails?.[name];
        if (url?.startsWith('data:image/png;base64,')) {
          if (images.size >= 32) images.delete(images.keys().next().value!);
          images.set(name, { url, expires: Date.now() + 60_000 });
          resolve(url);
        } else resolve(null);
      }
      if (queue.size) void flush();
    }
  }

  return {
    get(name: string) {
      const image = images.get(name);
      if (image && image.expires > Date.now()) return Promise.resolve(image.url);
      const existing = pending.get(name);
      if (existing) return existing;
      const promise = new Promise<string | null>(resolve => queue.set(name, resolve));
      pending.set(name, promise);
      if (queue.size === 1 && !running.size) setTimeout(flush, 24);
      return promise;
    },
    dispose() {
      for (const controller of running) controller.abort();
      for (const resolve of queue.values()) resolve(null);
      queue.clear();
      images.clear();
      pending.clear();
    },
  };
}
