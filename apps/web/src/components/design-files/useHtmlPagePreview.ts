import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceIdentityCacheKey } from '../../collab/workspace-identity';
import { requestDeveloperTools } from '../../providers/developer-tools';
import { adoptDeveloperToolsStatus } from '../../providers/developer-tools-status';

interface Options {
  projectId: string;
  conversationId: string | null | undefined;
  workspaceContext: WorkspaceCollabContext | null | undefined;
  mutationBlocked: boolean;
  serviceUrl: string | null | undefined;
  onOpen: ((url: string) => void) | undefined;
}

export function useHtmlPagePreview({
  projectId, conversationId, workspaceContext, mutationBlocked, serviceUrl, onOpen,
}: Options) {
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const active = useRef<{ file: string; controller: AbortController } | null>(null);
  const scope = workspaceIdentityCacheKey(workspaceContext);

  useLayoutEffect(() => {
    setPending(null);
    setFailed(null);
    return () => {
      active.current?.controller.abort();
      active.current = null;
    };
  }, [projectId, conversationId, scope, mutationBlocked]);

  async function open(file: string) {
    if (!conversationId || !onOpen || active.current?.file === file) return;
    active.current?.controller.abort();
    const controller = new AbortController();
    active.current = { file, controller };
    setFailed(null);
    setPending(file);
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const segments = file.split('/');
      if (segments.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid page path');
      // Resolve from the service root, even if the previous page was nested.
      const path = '/' + segments.map(encodeURIComponent).join('/');
      let url = serviceUrl;
      if (!url) {
        if (mutationBlocked) throw new Error('Preview start is unavailable');
        // The daemon serializes starts for the conversation. A card click can
        // launch the built-in static server, never a project command or AI run.
        const { status } = await requestDeveloperTools(projectId, conversationId, workspaceContext,
          { action: 'start', config: { static: true, path } }, controller.signal);
        if (active.current?.controller !== controller) return;
        adoptDeveloperToolsStatus({ projectId, conversationId, workspaceContext }, status);
        if (status.preview.state !== 'running' || !status.preview.url) throw new Error('Preview unavailable');
        url = status.preview.url;
      }
      onOpen(new URL(path, url).href);
    } catch {
      if (active.current?.controller === controller) setFailed(file);
    } finally {
      clearTimeout(timeout);
      if (active.current?.controller === controller) {
        active.current = null;
        setPending(null);
      }
    }
  }

  return { open, pending, failed, retry: () => { if (failed) void open(failed); } };
}
