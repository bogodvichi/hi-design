// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ArtifactBrowserPreview from '../../src/components/ArtifactBrowserPreview';
import { artifactPreviewHref, openArtifactPreview } from '../../src/runtime/artifact-preview-link';

const { fetchProjectPreviewDocument, fetchProjectFiles, fetchPreviewComments } = vi.hoisted(() => ({
  fetchProjectPreviewDocument: vi.fn(),
  fetchProjectFiles: vi.fn(),
  fetchPreviewComments: vi.fn(),
}));
vi.mock('../../src/providers/registry', () => ({
  fetchProjectPreviewDocument,
  fetchProjectFiles,
  fetchPreviewComments,
}));
vi.mock('../../src/i18n', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
const { isOpenDesignHostAvailable, openHostExternalUrl } = vi.hoisted(() => ({
  isOpenDesignHostAvailable: vi.fn(),
  openHostExternalUrl: vi.fn(),
}));
vi.mock('@open-design/host', () => ({ isOpenDesignHostAvailable, openHostExternalUrl }));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test('opens the direct preview in a new web tab and detaches the opener', async () => {
  const href = artifactPreviewHref('task-1', 'index.html', null);
  const tab = { opener: window as Window | null, location: { replace: vi.fn() } };
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  const result = openArtifactPreview(href);

  expect(open).toHaveBeenCalledWith('about:blank', '_blank');
  expect(tab.opener).toBeNull();
  expect(tab.location.replace).toHaveBeenCalledWith(new URL(href, location.href).href);
  expect(openHostExternalUrl).not.toHaveBeenCalled();
  await expect(result).resolves.toBe(true);
});

test('hands the direct preview to the desktop host', async () => {
  const href = artifactPreviewHref('task-1', 'index.html', null);
  isOpenDesignHostAvailable.mockReturnValue(true);
  openHostExternalUrl.mockResolvedValue({ ok: true });
  const open = vi.spyOn(window, 'open');

  await expect(openArtifactPreview(href)).resolves.toBe(true);
  expect(openHostExternalUrl).toHaveBeenCalledWith(new URL(href, location.href).href);
  expect(open).not.toHaveBeenCalled();
});

test('opens a nested deck at the requested slide with its scoped asset base', async () => {
  const file = 'drafts/方案 #2.html';
  window.history.replaceState(null, '', artifactPreviewHref('task-1', file, 2));
  const href = new URL('/api/projects/task-1/preview/scope123/drafts/', location.href).href;
  const documentUrl = new URL(encodeURIComponent('方案 #2.html'), href).href;
  fetchProjectPreviewDocument.mockResolvedValue({ href, documentUrl });
  fetchProjectFiles.mockResolvedValue([{ name: 'assets/style.css' }]);
  const fetch = vi.fn().mockResolvedValue(new Response(
    '<html><head><link rel="stylesheet" href="/assets/style.css"></head><body></body></html>',
  ));
  vi.stubGlobal('fetch', fetch);

  render(<ArtifactBrowserPreview />);

  const frame = await screen.findByTitle(file);
  expect(fetchProjectPreviewDocument).toHaveBeenCalledWith('task-1', file, expect.any(AbortSignal));
  expect(fetch).toHaveBeenCalledWith(documentUrl, expect.objectContaining({ cache: 'no-store' }));
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-downloads');
  expect(frame.getAttribute('srcdoc')).toContain(`<base href="${href}"`);
  expect(frame.getAttribute('srcdoc')).toContain('href="../assets/style.css"');
  expect(frame.getAttribute('srcdoc')).toContain('var initialSlideIndex = 2;');
});

test('shows an unavailable preview when the visitor cannot obtain a file scope', async () => {
  window.history.replaceState(null, '', artifactPreviewHref('task-1', 'index.html', null));
  fetchProjectPreviewDocument.mockResolvedValue(null);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);

  render(<ArtifactBrowserPreview />);

  await screen.findByText('fileViewer.previewUnavailable');
  expect(fetch).not.toHaveBeenCalled();
});

test('keeps the browser preview isolated while connecting conversation comments', async () => {
  const file = 'index.html';
  window.history.replaceState(null, '', artifactPreviewHref('task-1', file, null, {
    conversationId: 'conversation-1',
  }));
  const href = new URL('/api/projects/task-1/preview/scope123/', location.href).href;
  fetchProjectPreviewDocument.mockResolvedValue({ href, documentUrl: new URL(file, href).href });
  fetchPreviewComments.mockResolvedValue([]);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html><body><h1>Artifact</h1></body></html>')));

  render(<ArtifactBrowserPreview />);

  const frame = await screen.findByTitle(file);
  await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('data-od-new-tab-comments'));
  expect(fetchPreviewComments).toHaveBeenCalledWith('task-1', 'conversation-1', null);
  expect(frame.getAttribute('srcdoc')).toContain('"anchorUnavailable":"chat.comments.anchorUnavailable"');
  expect(frame.getAttribute('srcdoc')).toContain('sandbox="allow-scripts allow-downloads"');
  const wrapper = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html');
  const artifact = new DOMParser().parseFromString(wrapper.querySelector('#preview')?.getAttribute('srcdoc') ?? '', 'text/html');
  expect(artifact.querySelector('h1')?.textContent).toBe('Artifact');
  expect(wrapper.querySelector('h1')).toBeNull();
});

test('keeps the comment session token out of the preview request query', () => {
  const href = artifactPreviewHref('task-1', 'index.html', null, { commentToken: 'session-token' });
  const url = new URL(href, location.href);
  expect(url.search).not.toContain('session-token');
  expect(url.hash).toBe('#comments=session-token');
});
