// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ArtifactBrowserPreview from '../../src/components/ArtifactBrowserPreview';
import { artifactPreviewHref, artifactPreviewNewTabMode, openArtifactPreview } from '../../src/runtime/artifact-preview-link';
import type { ProjectEvent } from '../../src/providers/project-events';

const { fetchProjectFiles, fetchPreviewComments, fetchProjectHtmlPreviewStatus, subscribeToProjectEvents, viewer } = vi.hoisted(() => ({
  fetchProjectFiles: vi.fn(),
  fetchPreviewComments: vi.fn(),
  fetchProjectHtmlPreviewStatus: vi.fn(),
  subscribeToProjectEvents: vi.fn(),
  viewer: vi.fn<(props: Parameters<typeof import('../../src/components/FileViewer').FileViewer>[0]) => React.ReactNode>(),
}));
vi.mock('../../src/providers/registry', () => ({ fetchProjectFiles, fetchPreviewComments, fetchProjectHtmlPreviewStatus }));
vi.mock('../../src/providers/project-events', () => ({ useProjectFileEvents: subscribeToProjectEvents }));
vi.mock('../../src/components/FileViewer', () => ({ FileViewer: viewer }));
vi.mock('../../src/collab/useProjectCollab', () => ({
  useProjectCollab: () => ({ viewerOnly: false, materializationPending: false }),
}));
vi.mock('../../src/i18n', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('../../src/state/projects', () => ({
  listConversations: vi.fn().mockResolvedValue([]),
  workspaceProjectHeaders: vi.fn(),
}));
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

beforeEach(() => {
  fetchProjectHtmlPreviewStatus.mockResolvedValue({ status: {}, moduleHtml: {} });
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

test('reserves the web tab before refreshing a preview and closes it when the refresh fails', async () => {
  const tab = { opener: window as Window | null, location: { replace: vi.fn() }, close: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  const refresh = vi.fn(async () => null);

  const result = openArtifactPreview(async () => {
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    return refresh();
  });

  await expect(result).resolves.toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(tab.location.replace).not.toHaveBeenCalled();
  expect(tab.close).toHaveBeenCalledTimes(1);
});

test('mounts the task FileViewer with the selected file, slide, and synced comments', async () => {
  const file = { name: 'drafts/index.html', kind: 'html', mtime: 1, size: 123, mime: 'text/html' };
  const nextFile = { ...file, name: 'next.html' };
  const comment = { id: 'comment-1', filePath: file.name, note: '调整间距' };
  const nextComment = { ...comment, id: 'comment-2', filePath: nextFile.name };
  window.history.replaceState(null, '', artifactPreviewHref('task-1', file.name, 2, {
    conversationId: 'conversation-1',
  }));
  fetchProjectFiles.mockResolvedValue([file, nextFile]);
  fetchPreviewComments.mockResolvedValue([comment]);
  viewer.mockImplementation(props => <div data-testid="shared-file-viewer">{props.file.name}</div>);

  render(<ArtifactBrowserPreview />);

  expect(await screen.findByTestId('shared-file-viewer')).toHaveTextContent(file.name);
  expect(screen.getByRole('banner')).toHaveTextContent(file.name);
  expect(screen.getByRole('button', { name: 'fileViewer.copyShareLink' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'fileViewer.expandPageMenu' })).toBeTruthy();
  await waitFor(() => expect(viewer.mock.lastCall?.[0]).toMatchObject({
    projectId: 'task-1',
    previewConversationId: 'conversation-1',
    slideNavRequest: { slideIndex: 2 },
    externalCommentToolbar: { actionsTarget: expect.any(HTMLElement) },
    previewComments: [comment],
  }));
  fetchPreviewComments.mockResolvedValue([comment, nextComment]);
  const subscription = subscribeToProjectEvents.mock.calls.find(([, enabled]) => enabled);
  const onProjectEvent = subscription?.[2] as (event: ProjectEvent) => void;
  act(() => onProjectEvent({ type: 'comment-changed', projectId: 'task-1', at: 1 }));
  await waitFor(() => expect(viewer.mock.lastCall?.[0].previewComments).toEqual([comment, nextComment]));

  act(() => viewer.mock.lastCall?.[0].onOpenFile?.(nextFile.name, nextComment.id));
  await waitFor(() => expect(screen.getByTestId('shared-file-viewer')).toHaveTextContent(nextFile.name));
  expect(viewer.mock.lastCall?.[0].commentActivationRequest?.commentId).toBe(nextComment.id);
  expect(new URLSearchParams(window.location.search).get('conversation')).toBe('conversation-1');
});

test('hides only module HTML pages from the standalone preview', async () => {
  const moduleFile = { name: 'module.html', kind: 'html', mtime: 1, size: 123, mime: 'text/html' };
  const pageFile = { name: 'page.html', kind: 'html', mtime: 2, size: 123, mime: 'text/html' };
  window.history.replaceState(null, '', artifactPreviewHref('task-1', moduleFile.name, null, {
    conversationId: 'conversation-1',
  }));
  fetchProjectFiles.mockResolvedValue([moduleFile, pageFile]);
  fetchProjectHtmlPreviewStatus.mockResolvedValue({
    status: { [moduleFile.name]: false, [pageFile.name]: true },
    moduleHtml: { [moduleFile.name]: true, [pageFile.name]: false },
  });
  viewer.mockImplementation(props => <div data-testid="shared-file-viewer">{props.file.name}</div>);

  render(<ArtifactBrowserPreview />);

  await waitFor(() => expect(fetchProjectHtmlPreviewStatus).toHaveBeenCalledWith(
    'task-1',
    [moduleFile.name, pageFile.name],
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  ));
  await screen.findByText('fileViewer.previewUnavailable');
  expect(viewer).not.toHaveBeenCalled();
});

test('routes a design file opened in a new tab to the FileViewer share dialog', async () => {
  const file = { name: 'index.html', kind: 'html', mtime: 1, size: 123, mime: 'text/html' };
  window.history.replaceState(null, '', artifactPreviewHref('task-1', file.name, null, {
    conversationId: 'conversation-1',
    openMode: artifactPreviewNewTabMode,
  }));
  fetchProjectFiles.mockResolvedValue([file]);
  fetchPreviewComments.mockResolvedValue([]);

  render(<ArtifactBrowserPreview />);

  await waitFor(() => expect(viewer.mock.lastCall?.[0].externalCommentToolbar).toEqual({
    actionsTarget: expect.any(HTMLElement),
    showShare: true,
  }));
  expect(screen.queryByRole('button', { name: 'fileViewer.copyShareLink' })).toBeNull();
});

test('sends FileViewer comment attachments to the linked conversation', async () => {
  const file = { name: 'index.html', kind: 'html', mtime: 1, size: 123, mime: 'text/html' };
  window.history.replaceState(null, '', artifactPreviewHref('task-1', file.name, null, {
    conversationId: 'conversation-1',
  }));
  fetchProjectFiles.mockResolvedValue([file]);
  fetchPreviewComments.mockResolvedValue([]);
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  viewer.mockImplementation(props => <div data-testid="shared-file-viewer">{props.file.name}</div>);
  render(<ArtifactBrowserPreview />);

  expect(await screen.findByTestId('shared-file-viewer')).toHaveTextContent(file.name);
  const send = viewer.mock.lastCall?.[0].onSendBoardCommentAttachments;
  expect(send).toBeDefined();
  const attachment = { id: 'comment-1', filePath: file.name, comment: '调整间距' };
  await expect(send?.([attachment as Parameters<NonNullable<typeof send>>[0][number]])).resolves.toEqual({
    status: 'queued', commentIds: ['comment-1'],
  });
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
    conversationId: 'conversation-1',
    currentPrompt: '调整间距',
    commentAttachments: [{ id: 'comment-1', filePath: file.name, commentContext: 'query' }],
  });
});

test('shows an unavailable state for a missing file', async () => {
  window.history.replaceState(null, '', artifactPreviewHref('task-1', 'missing.html', null));
  fetchProjectFiles.mockResolvedValue([]);
  render(<ArtifactBrowserPreview />);
  await screen.findByText('fileViewer.previewUnavailable');
  expect(viewer).not.toHaveBeenCalled();
});
