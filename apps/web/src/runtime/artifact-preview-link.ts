import { isOpenDesignHostAvailable, openHostExternalUrl } from '@open-design/host';
import { buildPath } from '../router';

export const artifactPreviewPath = '/artifact-preview';
export const artifactPreviewOpenModeParam = 'openMode';
export const artifactPreviewNewTabMode = 'new-tab';

export function liveArtifactBrowserPreviewHref(taskId: string, artifactId: string, title: string, workspaceId?: string): string {
  const params = new URLSearchParams({ task: taskId, live: artifactId, title });
  if (workspaceId) params.set('workspace', workspaceId);
  return `${artifactPreviewPath}?${params}`;
}

export function artifactPreviewHref(
  taskId: string,
  file: string,
  slideIndex: number | null,
  comments?: { conversationId?: string | null; workspaceId?: string; commentToken?: string; title?: string; openMode?: typeof artifactPreviewNewTabMode },
): string {
  const params = new URLSearchParams({ task: taskId, file });
  if (slideIndex !== null) params.set('slide', String(slideIndex + 1));
  if (comments?.conversationId) params.set('conversation', comments.conversationId);
  if (comments?.workspaceId) params.set('workspace', comments.workspaceId);
  if (comments?.title) params.set('title', comments.title);
  if (comments?.openMode) params.set(artifactPreviewOpenModeParam, comments.openMode);
  const fragment = comments?.commentToken ? `#${new URLSearchParams({ comments: comments.commentToken })}` : '';
  return `${artifactPreviewPath}?${params}${fragment}`;
}

export function taskArtifactPreviewHref(
  taskId: string,
  fileName: string,
  slideIndex: number | null,
  conversationId: string | null,
): string {
  const path = buildPath({ kind: 'project', projectId: taskId, conversationId, fileName });
  const params = new URLSearchParams({ preview: '1' });
  if (slideIndex !== null) params.set('slide', String(slideIndex + 1));
  return `${path}?${params}`;
}

export async function openArtifactPreview(href: string | (() => Promise<string | null>)): Promise<boolean> {
  let tab: Window | null = null;
  try {
    if (!isOpenDesignHostAvailable()) {
      // Reserve the web tab within the click, before any asynchronous URL refresh.
      tab = window.open('about:blank', '_blank');
      if (!tab) return false;
      tab.opener = null;
    }

    const target = typeof href === 'string' ? href : await href();
    if (!target) {
      tab?.close();
      return false;
    }
    const url = new URL(target, window.location.href).href;
    if (!tab) return (await openHostExternalUrl(url)).ok;
    if (tab.closed) return false;
    tab.location.replace(url);
    return true;
  } catch {
    tab?.close();
    return false;
  }
}
