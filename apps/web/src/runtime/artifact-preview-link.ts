import { isOpenDesignHostAvailable, openHostExternalUrl } from '@open-design/host';

export const artifactPreviewPath = '/artifact-preview';

export function artifactPreviewHref(
  taskId: string,
  file: string,
  slideIndex: number | null,
): string {
  const params = new URLSearchParams({ task: taskId, file });
  if (slideIndex !== null) params.set('slide', String(slideIndex + 1));
  return `${artifactPreviewPath}?${params}`;
}

export async function openArtifactPreview(href: string): Promise<boolean> {
  const url = new URL(href, window.location.href).href;
  if (isOpenDesignHostAvailable()) {
    return (await openHostExternalUrl(url)).ok;
  }
  // Open synchronously within the click, then detach the opener before navigation.
  const tab = window.open('about:blank', '_blank');
  if (!tab) return false;
  tab.opener = null;
  tab.location.replace(url);
  return true;
}
