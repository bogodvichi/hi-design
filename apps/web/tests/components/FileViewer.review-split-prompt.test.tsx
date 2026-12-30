// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { CollabProvider, type CollabContextValue } from '../../src/collab/collab-context';
import { FileViewer } from '../../src/components/FileViewer';
import { I18nProvider } from '../../src/i18n';
import { copyToClipboard } from '../../src/lib/copy-to-clipboard';
import { resetSharedCancellableGet } from '../../src/lib/shared-cancellable-get';
import type { ProjectFile } from '../../src/types';
import { workspaceContextFixture } from '../helpers/workspace-context';

vi.mock('../../src/lib/copy-to-clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));

const WORKSPACE_CONTEXT = workspaceContextFixture({
  workspaceId: 'ws-review-split',
  workspaceMemberId: 'member-review-split',
});

const collabValue: CollabContextValue = {
  workspaceContext: WORKSPACE_CONTEXT,
  workspaceContextLoading: false,
  projectResourceAuthority: 'workspace',
  enabled: false,
  member: null,
  present: [],
  publishedVersion: null,
  syncState: null,
  viewerOnly: false,
  writerAuthority: 'pending',
  isOwner: false,
  isEffectiveOwner: false,
  isSharedNonOwner: false,
  ownerDisplayName: null,
  ownerRole: null,
  downloadPending: false,
  reportChange: () => {},
  requestPublish: () => {},
  refreshPresence: () => {},
  checkStatusNow: () => {},
};

function Wrap({ children }: { children: ReactNode }) {
  return <I18nProvider initial="zh-CN"><CollabProvider value={collabValue}>{children}</CollabProvider></I18nProvider>;
}

function pageFile(): ProjectFile {
  return {
    name: 'page.html',
    path: 'page.html',
    type: 'file',
    size: 1024,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
  };
}

interface PendingStatus {
  resolve: (multiView: boolean) => void;
  requests: string[];
  signal: AbortSignal | null;
}

/** Serves the project fixture and parks the status request until the test answers it. */
function installFetchMock(projectId: string): PendingStatus {
  const projectUrl = `/api/projects/${encodeURIComponent(projectId)}`;
  const pending: PendingStatus = { resolve: () => {}, requests: [], signal: null };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const path = url.split('?')[0];
    if (path === `${projectUrl}/files`) {
      return new Response(
        JSON.stringify({ files: [pageFile()] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (path === `${projectUrl}/files/html-preview-status`) {
      pending.requests.push(url);
      pending.signal = init?.signal ?? null;
      return new Promise<Response>((resolve) => {
        pending.resolve = (multiView) => resolve(Response.json({
          status: { 'page.html': true },
          moduleHtml: { 'page.html': false },
          multiViewHtml: { 'page.html': multiView },
        }));
      });
    }
    return new Response('', { status: 404 });
  }));
  return pending;
}

async function openStartReview(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { hidden: true, name: '更多' }));
  fireEvent.click(screen.getByRole('menuitem', { hidden: true, name: '评审' }));
  fireEvent.click(await screen.findByRole('menuitem', { hidden: true, name: '发起评审' }));
}

beforeEach(() => {
  resetSharedCancellableGet();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HTML review start with multi-view detection', () => {
  it('shows the split prompt on a hit, closes it after sending, and starts the review from it', async () => {
    const pending = installFetchMock('proj-review-split-hit');
    const onAppendEditPrompt = vi.fn();
    render(<Wrap><FileViewer projectId="proj-review-split-hit" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>"
      onAppendEditPrompt={onAppendEditPrompt} /></Wrap>);

    await openStartReview();

    // The check runs inside the first dialog; the review dialog stays closed.
    expect(await screen.findByText('正在检测 HTML 页面结构')).toBeInTheDocument();
    const checkingDialog = screen.getByRole('dialog', { name: '发起评审' });
    expect(within(checkingDialog).getByRole('button', { name: '取消' })).toBeInTheDocument();
    expect(screen.queryByText('复制提示词')).not.toBeInTheDocument();
    expect(document.getElementById('review-add-title')).toBeNull();
    expect(pending.requests).toHaveLength(1);
    expect(pending.requests[0]).toContain('files=page.html');
    expect(pending.requests[0]).toContain('multiViewCli=1');

    await act(async () => pending.resolve(true));

    expect(await screen.findByText('当前 HTML 会影响羽点评审标记')).toBeInTheDocument();
    const prompt = screen.getByText(/请将「page\.html」/).textContent!;
    expect(prompt).toContain('整页顶部、侧边或底部导航');
    expect(prompt).toContain('页内锚点定位');
    expect(document.getElementById('review-add-title')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '复制提示词' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
    expect(copyToClipboard).toHaveBeenCalledWith(prompt);

    fireEvent.click(screen.getByRole('button', { name: '发送改造指令' }));
    expect(onAppendEditPrompt).toHaveBeenCalledTimes(1);
    expect(onAppendEditPrompt).toHaveBeenCalledWith(prompt, 'html-split');
    // A sent instruction hands the user back to the chat: the prompt closes
    // and the review dialog is not opened on the user's behalf.
    await waitFor(() => expect(screen.queryByTestId('html-review-split-prompt')).not.toBeInTheDocument());
    expect(document.getElementById('review-add-title')).toBeNull();

    // Starting the review again re-detects the page; the split prompt's own
    // button then opens the review dialog directly.
    await openStartReview();
    expect(await screen.findByText('正在检测 HTML 页面结构')).toBeInTheDocument();
    expect(pending.requests).toHaveLength(2);
    await act(async () => pending.resolve(true));
    expect(await screen.findByText('当前 HTML 会影响羽点评审标记')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发起评审' }));
    expect(screen.queryByTestId('html-review-split-prompt')).not.toBeInTheDocument();
    expect(document.getElementById('review-add-title')).not.toBeNull();
  });

  it('sends the split prompt through the delivery send path with the html-split action card', async () => {
    const pending = installFetchMock('proj-review-split-delivery');
    const htmlDeliverySend = vi.fn(async () => true);
    const onAppendEditPrompt = vi.fn();
    render(<Wrap><FileViewer projectId="proj-review-split-delivery" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>"
      htmlDelivery={{ disabled: false, send: htmlDeliverySend }}
      onAppendEditPrompt={onAppendEditPrompt} /></Wrap>);

    await openStartReview();
    await act(async () => pending.resolve(true));
    const prompt = (await screen.findByText(/请将「page\.html」/)).textContent!;

    fireEvent.click(screen.getByRole('button', { name: '发送改造指令' }));

    expect(htmlDeliverySend).toHaveBeenCalledTimes(1);
    expect(htmlDeliverySend).toHaveBeenCalledWith(prompt, 'html-split');
    expect(onAppendEditPrompt).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('html-review-split-prompt')).not.toBeInTheDocument());
    expect(document.getElementById('review-add-title')).toBeNull();
  });

  it('cancels the detection request from the checking dialog and ignores a late answer', async () => {
    const pending = installFetchMock('proj-review-split-cancel');
    render(<Wrap><FileViewer projectId="proj-review-split-cancel" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);

    await openStartReview();
    const checkingDialog = await screen.findByRole('dialog', { name: '发起评审' });
    expect(within(checkingDialog).getByText('正在检测 HTML 页面结构')).toBeInTheDocument();
    expect(pending.signal?.aborted).toBe(false);

    fireEvent.click(within(checkingDialog).getByRole('button', { name: '取消' }));

    expect(screen.queryByText('正在检测 HTML 页面结构')).not.toBeInTheDocument();
    expect(pending.signal?.aborted).toBe(true);
    expect(document.getElementById('review-add-title')).toBeNull();

    // The request may still resolve after the abort; it must not open anything.
    await act(async () => pending.resolve(true));
    expect(screen.queryByText('当前 HTML 会影响羽点评审标记')).not.toBeInTheDocument();
    expect(document.getElementById('review-add-title')).toBeNull();
  });

  it('skips the split prompt and opens the review dialog when only one view is found', async () => {
    const pending = installFetchMock('proj-review-split-miss');
    render(<Wrap><FileViewer projectId="proj-review-split-miss" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);

    await openStartReview();
    expect(await screen.findByText('正在检测 HTML 页面结构')).toBeInTheDocument();
    await act(async () => pending.resolve(false));

    await waitForReviewDialog();
    expect(screen.queryByText('当前 HTML 会影响羽点评审标记')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发送改造指令' })).not.toBeInTheDocument();
  });

  it('opens the review dialog directly when the detection request fails', async () => {
    const projectId = 'proj-review-split-error';
    const projectUrl = `/api/projects/${projectId}`;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const path = url.split('?')[0];
      if (path === `${projectUrl}/files`) {
        return new Response(JSON.stringify({ files: [pageFile()] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (path === `${projectUrl}/files/html-preview-status`) return new Response('', { status: 503 });
      return new Response('', { status: 404 });
    }));
    render(<Wrap><FileViewer projectId={projectId} projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);

    await openStartReview();
    await waitForReviewDialog();
    expect(screen.queryByText('当前 HTML 会影响羽点评审标记')).not.toBeInTheDocument();
  });
});

async function waitForReviewDialog(): Promise<void> {
  await screen.findByRole('dialog', { name: '发起评审' });
  expect(document.getElementById('review-add-title')).not.toBeNull();
}
