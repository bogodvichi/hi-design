// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { previewCommentSourceRevision } from '@open-design/contracts';
import { useAuth } from '../../src/auth/LoginGate';
import { CollabProvider, type CollabContextValue } from '../../src/collab/collab-context';
import { FileViewer } from '../../src/components/FileViewer';
import { TaskPreviewTabContext } from '../../src/components/TaskPreviewTabContext';
import { REMIX_ICON_PATHS } from '../../src/components/remix-icon-paths';
import { resetSharedCancellableGet } from '../../src/lib/shared-cancellable-get';
import type { PreviewComment, ProjectFile } from '../../src/types';
import { workspaceContextFixture } from '../helpers/workspace-context';

vi.mock('../../src/auth/LoginGate', () => ({
  useAuth: vi.fn(),
}));

const WORKSPACE_CONTEXT = workspaceContextFixture({
  workspaceId: 'ws-presentation-comments',
  workspaceMemberId: 'member-presentation-comments',
});

function collabValue(): CollabContextValue {
  return {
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
}

function Wrap({ children, collab }: { children: ReactNode; collab?: Partial<CollabContextValue> }) {
  return <CollabProvider value={{ ...collabValue(), ...collab }}>{children}</CollabProvider>;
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

const PAGE_HTML = '<html><body><main data-od-id="hero">Hero</main></body></html>';

function installFetchMock(projectId: string, file = pageFile(), html = PAGE_HTML) {
  const filesUrl = `/api/projects/${encodeURIComponent(projectId)}/files`;
  const rawUrl = `/api/projects/${encodeURIComponent(projectId)}/raw/${file.name}`;
  const textPreviewUrl = `/api/projects/${encodeURIComponent(projectId)}/text-preview/${file.name}`;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.split('?')[0] === filesUrl) {
      return new Response(
        JSON.stringify({ files: [file] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.startsWith(rawUrl)) return new Response(html, { status: 200 });
    if (url.startsWith(textPreviewUrl)) {
      return Response.json({ text: html, poweredPreview: { required: false, reasons: [] } });
    }
    return new Response('', { status: 404 });
  }));
}

function overlay(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.present-overlay');
  if (!element) throw new Error('presentation overlay not rendered');
  return element;
}

function presentationFrame(): HTMLIFrameElement {
  const frame = overlay().querySelector<HTMLIFrameElement>('iframe[title="present"]');
  if (!frame) throw new Error('presentation iframe not rendered');
  return frame;
}

async function enterPresentation(mode: 'tab' | 'fullscreen' = 'tab') {
  const trigger = document.querySelector('button[aria-label="More"]');
  if (!(trigger instanceof HTMLButtonElement)) throw new Error('present trigger not rendered');
  fireEvent.click(trigger);
  const menuItem = await screen.findByRole('menuitem', {
    hidden: true, name: /Fullscreen preview|全屏预览/i,
  });
  fireEvent.click(menuItem);
  await waitFor(() => expect(document.querySelector('.present-overlay')).not.toBeNull());
}

function commentTarget(elementId: string, label = elementId) {
  return {
    type: 'od:comment-target',
    elementId,
    selector: `[data-od-id="${elementId}"]`,
    label,
    text: label,
    position: { x: 40, y: 30, width: 200, height: 100 },
    hoverPoint: { x: 60, y: 50 },
    style: {},
    selectionKind: 'element',
  };
}

async function openAnchoredComment(card: HTMLElement, frame: HTMLIFrameElement, comment: PreviewComment) {
  const source = frame.contentWindow;
  if (!source) throw new Error('comment preview iframe has no window');
  const postMessage = vi.spyOn(source, 'postMessage');

  fireEvent.click(card);
  expect(screen.queryByTestId('comment-popover')).toBeNull();
  const requestId = await waitFor(() => {
    const request = postMessage.mock.calls.find(([message]) =>
      message?.type === 'od:comment-focus' && message.elementId === comment.elementId,
    )?.[0];
    expect(request?.requestId).toBeTypeOf('string');
    return request.requestId;
  });

  act(() => {
    const target = commentTarget(comment.elementId, comment.label);
    window.dispatchEvent(new MessageEvent('message', {
      source,
      data: {
        ...target,
        type: 'od:comment-focus-result',
        requestId,
        pageId: comment.position.pageId,
        position: { ...target.position, pageId: comment.position.pageId },
      },
    }));
  });
  return screen.getByTestId('comment-popover');
}

function savedComment(): PreviewComment {
  return {
    id: 'comment-saved',
    projectId: 'project-presentation-comments',
    conversationId: 'conversation-presentation-comments',
    filePath: 'page.html',
    elementId: 'saved-hero',
    selector: '[data-od-id="saved-hero"]',
    label: 'Saved hero',
    text: 'Saved hero',
    htmlHint: '<main data-od-id="saved-hero">Saved hero</main>',
    position: { x: 30, y: 20, width: 180, height: 80 },
    note: 'Keep this visible in presentation',
    status: 'open',
    createdAt: 10,
    updatedAt: 10,
  };
}

function replyComment(input: { id: string; note: string; createdAt: number; authorDisplayName: string; authorAvatarUrl: string }): PreviewComment {
  return {
    ...savedComment(),
    id: input.id,
    parentId: 'comment-saved',
    rootCommentId: 'comment-saved',
    note: input.note,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    authorDisplayName: input.authorDisplayName,
    authorAvatarUrl: input.authorAvatarUrl,
  };
}

function otherPageComment(): PreviewComment {
  return {
    ...savedComment(),
    id: 'comment-other-page',
    filePath: 'other.html',
    elementId: 'other-hero',
    selector: '[data-od-id="other-hero"]',
    label: 'Other hero',
    text: 'Other hero',
    note: 'Hidden other page comment',
  };
}

beforeEach(() => {
  resetSharedCancellableGet();
  vi.mocked(useAuth).mockReturnValue({ username: null, userInfo: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FileViewer presentation comments', () => {
  it.each([false, true])('uses original task comments and send permissions in a new tab (viewer only: %s)', async viewerOnly => {
    const projectId = 'project-new-tab-comment-authority';
    installFetchMock(projectId);
    const send = vi.fn(async () => ({ status: 'queued' as const, commentIds: ['saved-hero'] }));
    render(
      <Wrap>
        <TaskPreviewTabContext.Provider value={{
          taskId: projectId, initialFile: pageFile().name, initialSlide: null, close: vi.fn(),
        }}>
          <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
            viewerOnly={viewerOnly} previewComments={[savedComment()]}
            onSendBoardCommentAttachments={send} />
        </TaskPreviewTabContext.Provider>
      </Wrap>,
    );
    fireEvent.click(await screen.findByTestId('present-comment-toggle'));
    const panel = within(await screen.findByTestId('comment-side-panel'));
    const sendAction = panel.queryByRole('button', { name: 'Send to chat' });
    if (viewerOnly) {
      expect(sendAction).toBeNull();
      expect(panel.queryByRole('checkbox', { name: 'Select all' })).toBeNull();
      expect(send).not.toHaveBeenCalled();
      return;
    }
    expect(sendAction).toBeEnabled();
    fireEvent.click(sendAction!);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('returns to the same large HTML URL document after focusing a saved comment', async () => {
    const projectId = 'project-url-preview-comment-focus';
    const saved = savedComment();
    const comment = { ...saved, position: { ...saved.position, anchorId: 'saved-hero', pageId: 'details' } };
    const file = { ...pageFile(), size: 3 * 1024 * 1024 };
    installFetchMock(projectId, file, `<html><body>${comment.htmlHint}</body></html>`);
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={file}
          onManualEditExitHandlerChange={() => {}} previewComments={[comment]} />
      </Wrap>,
    );

    const urlFrame = await waitFor(() => {
      const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
      expect(frame).toHaveAttribute('data-od-render-mode', 'url-load');
      expect(frame.src).toContain('odPreviewBridge=selection');
      return frame;
    });
    const url = urlFrame.src;
    const urlWindow = urlFrame.contentWindow;
    // Large raw documents skip bridge injection at the daemon.
    fireEvent.load(urlFrame);
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));

    const fullBridgeFrame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    expect(fullBridgeFrame).toHaveAttribute('data-od-render-mode', 'srcdoc');
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fullBridgeFrame.contentWindow,
        data: { type: 'od:comment-visibility', pageId: 'list', hiddenCommentIds: [comment.id] },
      }));
    });
    const card = await screen.findByTestId('comment-side-item');
    const popover = await openAnchoredComment(card, fullBridgeFrame, comment);

    expect(screen.getByTestId('artifact-preview-frame')).toBe(fullBridgeFrame);
    expect(card).toHaveAttribute('aria-current', 'true');
    expect(popover).toHaveTextContent(comment.note);
    expect(popover).not.toHaveClass('comment-popover-docked');
    const pin = screen.getByRole('button', { name: /open comment for/i });
    expect(pin).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(pin);
    expect(screen.queryByTestId('comment-popover')).toBeNull();
    expect(screen.getByTestId('artifact-preview-frame')).toBe(fullBridgeFrame);

    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    expect(screen.getByTestId('artifact-preview-frame')).toBe(urlFrame);
    expect(urlFrame.src).toBe(url);
    expect(urlFrame.contentWindow).toBe(urlWindow);
  });

  it('preserves the large HTML document and its comment source revision when opening Edit first', async () => {
    const projectId = 'project-large-html-comment-source';
    const file = { ...pageFile(), size: 3 * 1024 * 1024 };
    installFetchMock(projectId, file);
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={file} onManualEditExitHandlerChange={() => {}} />
      </Wrap>,
    );
    const edit = await screen.findByTestId('manual-edit-mode-toggle');
    fireEvent.click(edit);
    const editFrame = await waitFor(() => {
      expect(edit).toHaveAttribute('aria-pressed', 'true');
      const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
      expect(frame.srcdoc.match(/var artifactSourceRevision = "([^"]*)"/)?.[1] ?? '').toMatch(/^\d+:[0-9a-f]+$/);
      return frame;
    });
    const document = editFrame.srcdoc;
    fireEvent.click(edit);
    await waitFor(() => expect(edit).toHaveAttribute('aria-pressed', 'false'));
    const comments = screen.getByTestId('chrome-comment-panel-toggle');
    fireEvent.click(comments);
    await waitFor(() => expect(comments).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('artifact-preview-frame')).toBe(editFrame);
    expect(editFrame.srcdoc).toBe(document);
  });

  it('uses the signed-in account avatar in the reply field when the workspace has no avatar', async () => {
    const projectId = 'project-reply-account-avatar';
    const accountAvatar = 'https://example.test/account-avatar.png';
    vi.mocked(useAuth).mockReturnValue({
      username: 'reviewer',
      userInfo: { displayName: 'Reviewer', avatarUrl: accountAvatar },
    });
    installFetchMock(projectId);
    const comment = savedComment();
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[comment]} onReplyPreviewComment={vi.fn()} />
      </Wrap>,
    );
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const card = await screen.findByTestId('comment-side-item');
    await openAnchoredComment(card, screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame'), comment);
    expect(screen.getByTestId('comment-popover-reply-bar').querySelector('img')).toHaveAttribute('src', accountAvatar);
  });

  it('places the discussion using the final dialog geometry on the first frame', async () => {
    const projectId = 'project-comment-dialog-animation';
    installFetchMock(projectId);
    const comment = savedComment();
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[comment]} />
      </Wrap>,
    );
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const card = await screen.findByTestId('comment-side-item');
    const source = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame').contentWindow!;
    const post = vi.spyOn(source, 'postMessage');
    fireEvent.click(card);
    const requestId = await waitFor(() => {
      const focus = post.mock.calls.find(([message]) => message?.type === 'od:comment-focus')?.[0];
      expect(focus?.requestId).toBeTypeOf('string');
      return focus.requestId;
    });
    const send = (data: object) => fireEvent(window, new MessageEvent('message', { source, data }));
    const origin = { selector: '#dialog', x: 20, y: 10, scaleX: 1, scaleY: 1 };
    send({ type: 'od:comment-content-origins', origins: [
      { ...origin, scaleX: 0.4, scaleY: 0.4, clip: { x: 0, y: 0, width: 10, height: 10 } },
    ] });
    const target = commentTarget(comment.elementId);
    send({ ...target, type: 'od:comment-focus-result', requestId, locationKind: 'exact', origins: [origin],
      position: { ...target.position, contentPoint: { containerSelector: '#dialog', x: 40, y: 40 } },
    });
    const placement = () => {
      const panel = screen.getByTestId('comment-popover');
      expect(panel).toBeVisible();
      return [panel.style.left, panel.style.top];
    };
    const initial = placement();
    send({ type: 'od:comment-content-origins', origins: [origin] });
    expect(placement()).toEqual(initial);
  });

  it('closes the discussion and keeps its sidebar card when the preview closes a replay', async () => {
    const projectId = 'project-replay-comment-visibility';
    installFetchMock(projectId);
    const comment = savedComment();
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[comment]} />
      </Wrap>,
    );
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const card = await screen.findByTestId('comment-side-item');
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    expect(await openAnchoredComment(card, frame, comment)).toHaveTextContent(comment.note);

    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:comment-visibility', hiddenCommentIds: [comment.id], closedDisplayCommentId: comment.id },
      }));
    });

    expect(screen.queryByTestId('comment-popover')).toBeNull();
    expect(card).toBeVisible();
    expect(card).not.toHaveAttribute('aria-current', 'true');
  });

  it('sends sibling evidence before first focus and retries in a newly loaded preview', async () => {
    const projectId = 'project-comment-cold-start';
    installFetchMock(projectId);
    const legacy = savedComment();
    legacy.position.homePoint = { x: 30, y: 32 };
    const sibling = { ...legacy, id: 'sibling', position: { ...legacy.position, anchorId: 'other' } };
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[legacy, sibling]} />
      </Wrap>,
    );
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const cards = await screen.findAllByTestId('comment-side-item');
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.click(cards.find(card => card.dataset.commentId === legacy.id)!);
    await waitFor(() => {
      const messages = post.mock.calls.map(([data]) => data).filter(data =>
        data.type === 'od:comment-watch-anchors' || data.type === 'od:comment-focus');
      const attempts = messages.flatMap((message, i) => message.type === 'od:comment-focus' ? [i] : []);
      expect(attempts.length).toBeGreaterThanOrEqual(2);
      for (const i of attempts) expect(messages[i - 1]).toMatchObject({
        type: 'od:comment-watch-anchors', comments: expect.arrayContaining([expect.objectContaining({ id: sibling.id })]),
      });
    });
  });

  it('uses the stored position after observing and reopening an old comment', async () => {
    const projectId = 'project-comment-old-position';
    installFetchMock(projectId);
    const comment = savedComment();
    const open = () => render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[comment]} />
      </Wrap>,
    );
    const viewer = open();
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const source = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame').contentWindow;
    fireEvent(window, new MessageEvent('message', { source, data: {
      type: 'od:comment-display-recovered', commentId: comment.id, anchorId: 'auto_0123456789abcdef',
      sourceRevision: previewCommentSourceRevision(PAGE_HTML),
    } }));
    viewer.unmount();
    open();
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.click(await screen.findByTestId('comment-side-item'));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
      type: 'od:comment-focus', position: comment.position,
    }), '*'));
  });

  it.each([
    { overview: false, hasHome: true }, { overview: false, hasHome: false },
    { overview: true, hasHome: true }, { overview: true, hasHome: false },
  ])('replays a blocked comment once (overview $overview, home point $hasHome)', async ({ overview, hasHome }) => {
    const projectId = 'project-comment-dialog-to-view';
    const actionsTarget = document.createElement('div');
    installFetchMock(projectId);
    const dialog = savedComment();
    dialog.position.homePoint = { x: 40, y: 30 };
    const view = { hash: '', landmark: 'Category' };
    const category: PreviewComment = {
      ...dialog, id: 'category', elementId: 'category-title', note: 'Category title',
      position: {
        ...dialog.position, homePoint: hasHome ? dialog.position.homePoint : undefined, anchorId: 'auto_0123456789abcdef',
        artifactAnchor: {
          sourceRevision: '1:12345678', target: { selector: 'h1', tag: 'h1', text: 'Category' }, view,
          display: { view, steps: [{
            kind: 'view', action: 'click', trigger: { selector: '#category', tag: 'button' }, view,
            table: { sourceRevision: '1:12345678', row: {
              cells: ['R2', 'Open'], column: 1, columnKey: 'actions', key: { property: 'code', value: 'R2' },
              category: { label: 'Group', key: 'second' }, page: 2,
            } },
          }] },
        },
      },
    };
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          viewerOnly={overview} overviewComments={overview ? { actionsTarget } : undefined}
          liveHtml={PAGE_HTML} previewComments={[dialog, category]} />
      </Wrap>,
    );
    fireEvent.click(overview ? within(actionsTarget).getByRole('button') : screen.getByTestId('chrome-comment-panel-toggle'));
    const cards = await screen.findAllByTestId('comment-side-item');
    const focusIn = async (frame: HTMLIFrameElement, comment: PreviewComment, click = false) => {
      const source = frame.contentWindow!;
      const post = vi.spyOn(source, 'postMessage');
      if (click) fireEvent.click(cards.find(card => card.textContent?.includes(comment.note))!);
      const focus = await waitFor(() => {
        const message = post.mock.calls.find(([data]) => data.type === 'od:comment-focus' && data.commentId === comment.id)?.[0];
        expect(message).toBeDefined();
        return message;
      });
      const reply = (result: object) => act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source, data: { ...result, type: 'od:comment-focus-result', requestId: focus.requestId },
        }));
      });
      return { focus, reply };
    };
    const replay = () => screen.getByTestId<HTMLIFrameElement>('artifact-comment-replay-frame');
    const blocked = { hidden: true, locationReason: 'blockedByOverlay' };
    const original = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const initial = await focusIn(original, dialog, true);
    const background = vi.spyOn(original.contentWindow!, 'postMessage').mockClear();
    initial.reply(blocked);
    const visible = replay();
    const opened = await focusIn(visible, dialog);
    expect(background.mock.calls.map(([message]) => message.type)).not.toContain('od:comment-watch-anchors');
    expect(background).toHaveBeenCalledWith({ type: 'od:comment-projection', paused: true }, '*');
    opened.reply(commentTarget(dialog.elementId));
    expect(screen.queryByTestId('comment-popover-reply-bar')).toBeNull();
    expect(screen.queryByTestId('comment-popover-edit')).toBeNull();
    const next = await focusIn(replay(), category, true);
    const projection = vi.spyOn(visible.contentWindow!, 'postMessage').mockClear();
    next.reply(blocked);
    const retryFrame = replay();
    expect(projection).toHaveBeenCalledWith({ type: 'od:comment-projection', paused: true }, '*');
    expect(visible.isConnected).toBe(true);
    expect(visible.style.maskImage).toBe('');
    expect(retryFrame.style.opacity).not.toBe('0');
    expect(retryFrame.style.maskImage).toBe('linear-gradient(transparent, transparent)');
    expect(retryFrame.style.pointerEvents).toBe('none');
    expect(retryFrame.getAttribute('aria-hidden')).toBe('true');
    const retry = await focusIn(retryFrame, category);
    expect(retry.focus.requestId).not.toBe(next.focus.requestId);
    expect(retry.focus.homeOnly).toBe(false);
    expect(retry.focus.position.artifactAnchor.display).toEqual(category.position.artifactAnchor?.display);
    retry.reply(blocked);
    if (hasHome) {
      const home = await focusIn(replay(), category);
      expect(home.focus.homeOnly).toBe(true);
      expect(visible.style.maskImage).toBe('');
      home.reply({ hidden: true });
    }
    const discussion = screen.getByTestId('comment-popover');
    expect(discussion).toBeVisible();
    expect(discussion).toHaveClass('comment-popover-docked');
    expect(discussion).toHaveTextContent(category.note);
    expect(retryFrame.isConnected).toBe(false);
    expect(replay()).toBe(visible);
    expect(projection).toHaveBeenCalledWith({ type: 'od:comment-projection', paused: false }, '*');
    expect(visible.style.maskImage).toBe('');
  });

  it('focuses the first comment in the resized canvas before ResizeObserver delivers its first update', async () => {
    const comment = savedComment();
    comment.position.anchorId = 'saved-hero';
    installFetchMock(comment.projectId);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      if (this.classList.contains('comment-frame-clip')) return 1050;
      if (this.getAttribute('data-testid') !== 'comment-preview-canvas') return 0;
      return this.closest('.comment-preview-layer-with-side-dock') ? 1050 : 1370;
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(700);
    render(
      <Wrap>
        <FileViewer projectId={comment.projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={[comment]} />
      </Wrap>,
    );
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const canvas = screen.getByTestId('comment-preview-canvas');
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const panel = await openAnchoredComment(screen.getByTestId('comment-side-item'), frame, comment);
    expect(canvas.querySelector('.comment-frame-clip > div')).toHaveStyle({ width: '1050px' });
    expect(panel.style.left).toBe('66px');
  });

  function replayComment(kind: 'point' | 'element', viewportWidth: number): PreviewComment {
    const comment = savedComment();
    comment.position.contentPoint = { x: 60, y: 50, viewportWidth, viewportHeight: 700 };
    comment.position.replay = {
      version: 1, kind, sourceRevision: previewCommentSourceRevision(PAGE_HTML),
      target: { tag: 'main', path: '0123456789abcdef', identity: 'abcdef0123456789' },
      offset: { x: 0.1, y: 0.2 }, view: '0123456789abcdef', steps: [],
    };
    return comment;
  }

  it('preserves the current canvas and manual zoom when switching and closing element comments', async () => {
    const projectId = 'project-comment-manual-zoom';
    const comments = [1340, 1181].map((viewportWidth, index) => {
      return {
        ...replayComment('element', viewportWidth), projectId, id: `comment-${index}`,
        elementId: `element-${index}`, note: `Review element ${index}`,
      };
    });
    installFetchMock(projectId);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(950);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(726);
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          liveHtml={PAGE_HTML} previewComments={comments} />
      </Wrap>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const zoom = screen.getByRole('textbox', { name: 'Zoom', hidden: true });
    fireEvent.change(zoom, { target: { value: '125%' } });
    fireEvent.blur(zoom);
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const panel = within(screen.getByTestId('comment-side-panel'));
    const expectCurrentCanvas = () => {
      const layout = frame.closest<HTMLElement>('.comment-frame-clip > div')!;
      expect(layout).toHaveStyle({ width: '950px', height: '726px' });
      expect(Number(layout.style.zoom)).toBe(1.25);
    };
    expectCurrentCanvas();
    for (const comment of comments) {
      const thread = await openAnchoredComment(panel.getByText(comment.note), frame, comment);
      expect(thread).toHaveTextContent(comment.note);
      expectCurrentCanvas();
    }
    fireEvent.click(within(screen.getByTestId('comment-popover')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('comment-popover')).toBeNull();
    expectCurrentCanvas();
  });

  it.each([
    { kind: 'element', canvasWidth: 1181 },
    { kind: 'element', canvasWidth: 900 },
    { kind: 'point', canvasWidth: 1340, overview: true },
    { kind: 'point', canvasWidth: 1181 },
    { kind: 'point', canvasWidth: 900 },
  ] as const)('keeps the current canvas and zoom during $kind replay at $canvasWidth px', async (scenario) => {
    const { kind, canvasWidth } = scenario;
    const actionsTarget = 'overview' in scenario ? document.createElement('div') : null;
    const comment = replayComment(kind, 1066);
    if (kind === 'point') comment.elementId = 'pin-5';
    comment.position.homePoint = { x: 60, y: 50 };
    installFetchMock(comment.projectId);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(canvasWidth);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(640);
    render(
      <Wrap>
        <FileViewer projectId={comment.projectId} projectKind="prototype" file={pageFile()}
          viewerOnly={Boolean(actionsTarget)} overviewComments={actionsTarget ? { actionsTarget } : undefined}
          liveHtml={PAGE_HTML} previewComments={[comment]} />
      </Wrap>,
    );
    fireEvent.click(actionsTarget ? within(actionsTarget).getByRole('button') : screen.getByTestId('chrome-comment-panel-toggle'));
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const source = frame.contentWindow!;
    const post = vi.spyOn(source, 'postMessage');
    fireEvent.click(screen.getByTestId('comment-side-item'));
    const request = await waitFor(() => {
      const focus = post.mock.calls.find(([message]) => message?.type === 'od:comment-focus')?.[0];
      expect(focus?.requestId).toBeTypeOf('string');
      return focus;
    });
    const layout = frame.closest<HTMLElement>('.comment-frame-clip > div')!;
    expect(layout).toHaveStyle({ width: `${canvasWidth}px`, height: '640px' });
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data: {
        type: 'od:comment-focus-result', requestId: request.requestId, hidden: true, homeRequired: true,
      } }));
    });
    expect(screen.getByTestId('artifact-comment-replay-frame')).toBeInTheDocument();
    expect(layout).toHaveStyle({ width: `${canvasWidth}px`, height: '640px' });
    expect(Number(layout.style.zoom)).toBe(1);
  });

  it('keeps the comments dock fixed and stacks it on narrow previews', () => {
    const projectId = 'project-comment-dock-fixed';
    installFetchMock(projectId);
    let viewportWidth = 900;
    const getRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.classList.contains('viewer-body')
        ? new DOMRect(0, 0, viewportWidth, 700)
        : getRect.call(this);
    });
    render(<Wrap><FileViewer projectId={projectId} projectKind="prototype" file={pageFile()} liveHtml={PAGE_HTML} /></Wrap>);
    fireEvent.click(screen.getByTestId('chrome-comment-panel-toggle'));

    const dock = screen.getByTestId('comment-side-dock');
    const heading = screen.getByText('Comments', { selector: '.comment-side-title span' });
    const pointer = (type: string, clientX: number) => {
      fireEvent(heading, Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerId: 1 }));
    };
    pointer('pointerdown', 700);
    pointer('pointermove', 500);
    pointer('pointerup', 500);
    expect(dock).not.toHaveAttribute('data-comment-panel-moved');
    expect(screen.queryByRole('separator', { name: 'Resize comments panel' })).toBeNull();

    const layout = screen.getByTestId('comment-preview-layout');
    expect(layout).not.toHaveClass('comment-preview-layer-side-dock-stacked');
    viewportWidth = 575;
    fireEvent(window, new Event('resize'));
    expect(layout).toHaveClass('comment-preview-layer-side-dock-stacked');
  });

  it.each([
    { role: 'read-only author', isOwner: false, writer: false, ownsComment: true },
    { role: 'member with file write access', isOwner: false, writer: true, ownsComment: false },
    { role: 'conversation owner', isOwner: true, writer: true, ownsComment: false },
  ])('shares comment action permissions across the sidebar and popover for a $role', async ({ isOwner, writer, ownsComment }) => {
    const projectId = 'project-comment-action-permissions';
    installFetchMock(projectId);
    const comment = {
      ...savedComment(),
      authorMemberId: ownsComment ? WORKSPACE_CONTEXT.workspaceMemberId : 'other-member',
    };
    const removeComment = vi.fn(async () => true);
    const changeStatus = vi.fn();
    render(
      <Wrap collab={{
        enabled: true,
        member: { memberId: WORKSPACE_CONTEXT.workspaceMemberId!, role: 'member' },
        isOwner,
        viewerOnly: !writer,
        writerAuthority: writer ? 'allowed' : 'denied',
      }}>
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          previewComments={[comment]}
          viewerOnly={!writer}
          onSavePreviewComment={vi.fn()}
          onReplyPreviewComment={vi.fn()}
          onRemovePreviewComment={removeComment}
          onChangeCommentStatus={changeStatus}
        />
      </Wrap>,
    );

    fireEvent.click(await screen.findByTestId('chrome-comment-panel-toggle'));
    const card = await screen.findByTestId('comment-side-item');
    const sidebarResolve = within(card).queryByRole('button', { name: 'Mark as resolved' });
    const sidebarDelete = within(card).queryByRole('button', { name: 'Delete comment' });
    const frame = screen.getByTestId<HTMLIFrameElement>('artifact-preview-frame');
    const popover = await openAnchoredComment(card, frame, comment);
    const popoverResolve = within(popover).queryByRole('button', { name: 'Mark as resolved' });
    const popoverDelete = within(popover).queryByTestId('comment-popover-delete');

    const canManage = isOwner || ownsComment;
    expect(Boolean(sidebarResolve)).toBe(canManage);
    expect(Boolean(sidebarDelete)).toBe(ownsComment);
    expect(Boolean(popoverResolve)).toBe(canManage);
    expect(Boolean(popoverDelete)).toBe(ownsComment);
    expect(Boolean(within(popover).queryByTestId('comment-popover-edit'))).toBe(ownsComment);
    expect(within(popover).getByTestId('comment-popover-reply-bar')).toBeInTheDocument();
    if (!canManage) return;

    fireEvent.click(sidebarResolve!);
    fireEvent.click(popoverResolve!);
    expect(changeStatus.mock.calls).toEqual([[comment.id, 'resolved'], [comment.id, 'resolved']]);
    if (!ownsComment) return;

    fireEvent.click(sidebarDelete!);
    expect(removeComment).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(removeComment).not.toHaveBeenCalled();

    fireEvent.click(popoverDelete!);
    expect(removeComment).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(removeComment).toHaveBeenCalledExactlyOnceWith(comment.id);

  });

  it('only offers deletion on the viewer’s own reply inside the presentation overlay', async () => {
    const projectId = 'project-presentation-reply-deletion';
    installFetchMock(projectId);
    const comment = savedComment();
    const reply = {
      ...replyComment({
        id: 'other-author-reply',
        note: 'My review feedback',
        authorDisplayName: 'Collaborator',
        authorAvatarUrl: '',
        createdAt: 20,
      }),
      authorMemberId: 'other-member',
    };
    const ownReply = {
      ...reply,
      id: 'own-reply',
      note: 'My reply',
      authorMemberId: WORKSPACE_CONTEXT.workspaceMemberId,
    };
    const removeComment = vi.fn(async () => true);
    render(
      <Wrap collab={{ enabled: true, isOwner: true }}>
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          previewComments={[comment, reply, ownReply]}
          onRemovePreviewComment={removeComment}
        />
      </Wrap>,
    );

    await waitFor(() => expect(document.querySelector('button[aria-label="More"]')).not.toBeNull());
    await enterPresentation();
    fireEvent.click(screen.getByTestId('present-comment-toggle'));
    const card = await screen.findByTestId('comment-side-item');
    const popover = await openAnchoredComment(card, presentationFrame(), comment);
    expect(overlay()).toContainElement(popover);
    const [otherReplyItem, ownReplyItem] = within(popover).getAllByTestId('comment-popover-reply-item');
    expect(within(otherReplyItem!).queryByRole('button', { name: 'Delete reply' })).toBeNull();
    fireEvent.click(within(ownReplyItem!).getByRole('button', { name: 'Delete reply' }));
    await waitFor(() => expect(removeComment).toHaveBeenCalledExactlyOnceWith(ownReply.id));
  });

  it.each([0, 1])('shares the toolbar comment icon and count (%i), opens comment mode and switches URL-load HTML to bridge-enabled srcdoc', async (count) => {
    const projectId = 'project-presentation-comments-render-mode';
    installFetchMock(projectId);

    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()}
          previewComments={count === 0 ? [] : [
            savedComment(), otherPageComment(), { ...savedComment(), id: 'resolved', status: 'resolved' }, replyComment({
            id: 'reply-count', note: 'Reply is not counted', createdAt: 20,
            authorDisplayName: 'Reply author', authorAvatarUrl: '',
          })]} />
      </Wrap>,
    );

    await waitFor(() => expect(document.querySelector('button[aria-label="More"]')).not.toBeNull());
    await enterPresentation();

    const buttons = overlay().querySelectorAll('button');
    expect(buttons[0]).toHaveAttribute('data-testid', 'present-comment-toggle');
    expect(buttons[1]).toHaveAccessibleName('Share');
    expect(buttons[1]?.textContent).toBe('');
    expect(buttons[2]).toHaveAccessibleName('Exit fullscreen');
    expect(presentationFrame()).toHaveAttribute('data-od-render-mode', 'url-load');
    if (count === 0) {
      const frame = presentationFrame();
      const postMessage = vi.spyOn(frame.contentWindow!, 'postMessage');
      fireEvent.load(frame);
      expect(postMessage).toHaveBeenCalledWith({ type: 'od:preview-navigation-connect' }, '*');
      const navigationState = (source: Window, expanded: boolean) => {
        act(() => window.dispatchEvent(new MessageEvent('message', {
          source,
          data: { type: 'od:preview-navigation-state', expanded },
        })));
      };
      navigationState(window, false);
      expect(within(overlay()).queryByRole('button', { name: 'Expand menu' })).toBeNull();
      navigationState(frame.contentWindow!, false);
      const navigationToggle = within(overlay()).getByRole('button', { name: 'Expand menu' });
      expect(navigationToggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(navigationToggle);
      expect(postMessage).toHaveBeenCalledWith({ type: 'od:preview-navigation-toggle' }, '*');
      navigationState(frame.contentWindow!, true);
      expect(navigationToggle).toHaveAccessibleName('Collapse menu');
      expect(navigationToggle).toHaveAttribute('aria-expanded', 'true');
      postMessage.mockRestore();
    }
    const commentToggle = screen.getByTestId('present-comment-toggle');
    expect(commentToggle.querySelector('svg path')).toHaveAttribute(
      'd',
      REMIX_ICON_PATHS['question-answer-line'],
    );
    const toolbarCommentToggle = screen.getByTestId('chrome-comment-panel-toggle');
    expect(commentToggle.textContent).toBe(count > 0 ? String(count) : '');
    expect(commentToggle.textContent).toBe(toolbarCommentToggle.textContent);
    expect(commentToggle.getAttribute('aria-label')).toBe(toolbarCommentToggle.getAttribute('aria-label'));
    expect(commentToggle).toHaveAttribute('title', 'Open comments');

    fireEvent.click(commentToggle);

    await waitFor(() => {
      expect(presentationFrame()).toHaveAttribute('data-od-render-mode', 'srcdoc');
      expect(document.querySelector('.present-overlay [data-testid="comment-side-dock"]')).not.toBeNull();
    });
    expect(commentToggle).toHaveAttribute('aria-pressed', 'true');
    expect(commentToggle).toHaveAttribute('title', 'Close comments');

    const postMessage = vi.spyOn(presentationFrame().contentWindow!, 'postMessage');
    fireEvent.load(presentationFrame());
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'od:comment-mode', enabled: true, mode: 'inspect', altHint: 'Hold {key} to comment' },
      '*',
    );

    fireEvent.click(commentToggle);

    await waitFor(() => {
      expect(document.querySelector('.present-overlay')).not.toBeNull();
      expect(screen.queryByTestId('comment-side-dock')).toBeNull();
      expect(presentationFrame()).toHaveAttribute('data-od-render-mode', 'url-load');
    });
    expect(commentToggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps an unsent comment draft across presentation comment toggles', async () => {
    const projectId = 'project-presentation-comment-draft';
    installFetchMock(projectId);
    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()} />
      </Wrap>,
    );
    await waitFor(() => expect(document.querySelector('button[aria-label="More"]')).not.toBeNull());
    await enterPresentation();
    const toggle = screen.getByTestId('present-comment-toggle');
    fireEvent.click(toggle);
    await waitFor(() => expect(presentationFrame()).toHaveAttribute('data-od-render-mode', 'srcdoc'));
    window.dispatchEvent(new MessageEvent('message', {
      source: presentationFrame().contentWindow,
      data: commentTarget('hero', 'Hero'),
    }));
    fireEvent.change(await screen.findByTestId('comment-popover-input'), {
      target: { value: 'Continue this draft' },
    });

    fireEvent.click(toggle);
    expect(screen.queryByTestId('comment-popover-input')).toBeNull();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(await screen.findByTestId('comment-popover-input')).toHaveValue('Continue this draft');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['in-tab', 'tab'],
  ] as const)(
    'renders %s presentation targets, locks current-page filtering, and ignores competing messages from the background preview',
    async (_modeName, mode) => {
    const projectId = 'project-presentation-comments-target';
    installFetchMock(projectId);
    const saved = savedComment();
    saved.position.anchorId = 'saved-hero';

    render(
      <Wrap>
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          previewComments={[
            saved,
            replyComment({
              id: 'reply-earlier',
              note: 'Earlier reply',
              createdAt: 20,
              authorDisplayName: 'Earlier author',
              authorAvatarUrl: 'https://example.test/earlier.png',
            }),
            replyComment({
              id: 'reply-latest',
              note: 'Latest reply',
              createdAt: 30,
              authorDisplayName: 'Latest author',
              authorAvatarUrl: 'https://example.test/latest.png',
            }),
            replyComment({
              id: 'reply-middle',
              note: 'Middle reply',
              createdAt: 25,
              authorDisplayName: 'Middle author',
              authorAvatarUrl: 'https://example.test/middle.png',
            }),
            otherPageComment(),
          ]}
        />
      </Wrap>,
    );

    await waitFor(() => expect(document.querySelector('button[aria-label="More"]')).not.toBeNull());
    await enterPresentation(mode);
    fireEvent.click(screen.getByTestId('present-comment-toggle'));

    await waitFor(() => {
      expect(presentationFrame()).toHaveAttribute('data-od-render-mode', 'srcdoc');
    });

    const postMessage = vi.spyOn(presentationFrame().contentWindow!, 'postMessage');
    fireEvent.keyDown(window, { key: 'Alt', altKey: true });
    fireEvent.keyUp(window, { key: 'Alt' });
    expect(postMessage).toHaveBeenCalledWith({ type: 'od:comment-modifiers', altKey: true }, '*');
    expect(postMessage).toHaveBeenCalledWith({ type: 'od:comment-modifiers', altKey: false }, '*');
    window.dispatchEvent(new MessageEvent('message', {
      source: presentationFrame().contentWindow,
      data: {
        type: 'od:comment-targets',
        targets: [
          { ...commentTarget('saved-hero', 'Saved hero'), commentId: saved.id, position: saved.position },
          commentTarget('hero', 'Hero'),
        ],
      },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      source: presentationFrame().contentWindow,
      data: commentTarget('hero', 'Hero'),
    }));

    const composer = await screen.findByTestId('comment-popover-input');
    const dock = screen.getByTestId('comment-side-dock');
    expect(overlay().contains(composer)).toBe(true);
    expect(overlay().contains(dock)).toBe(true);
    const inlineReply = dock.querySelector('.comment-card-user-inline');
    expect(inlineReply).not.toBeNull();
    expect(inlineReply).toHaveTextContent('3 replies');
    expect(inlineReply?.querySelector('.avatar')).toBeNull();
    expect(within(dock).queryByText('Hidden other page comment')).toBeNull();
    expect(dock.querySelectorAll('[data-testid="comment-side-item"]')).toHaveLength(1);
    expect(dock.querySelector('.comment-side-unresolved-count')).toHaveTextContent('1 unresolved');

    const sortAndFilterButton = dock.querySelector<HTMLButtonElement>(
      '.comment-tool-control button[aria-haspopup="menu"]',
    );
    expect(sortAndFilterButton).not.toBeNull();
    fireEvent.click(sortAndFilterButton!);
    const currentPageFilter = screen.getByRole('menuitemcheckbox', {
      name: /Show current page only|显示当前页面的/i,
    });
    expect(currentPageFilter).toBeDisabled();
    expect(currentPageFilter).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(currentPageFilter);
    expect(currentPageFilter).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('comment-saved-marker-saved-hero')).toBeTruthy();
    expect(
      overlay().querySelectorAll('[data-testid="comment-side-dock"]'),
    ).toHaveLength(1);
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'od:comment-active-target',
        commentId: null,
        elementId: 'hero',
        selector: '[data-od-id="hero"]',
      },
      '*',
    );

    const backgroundFrame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
    window.dispatchEvent(new MessageEvent('message', {
      source: backgroundFrame.contentWindow,
      data: commentTarget('background-hero', 'Background hero'),
    }));

    await waitFor(() => {
      expect(overlay().querySelector('.comment-target-overlay-label')?.textContent).toBe('hero');
    });
  });

  it('cleans up the presentation comment surface when presentation exits', async () => {
    const projectId = 'project-presentation-comments-cleanup';
    installFetchMock(projectId);

    render(
      <Wrap>
        <FileViewer projectId={projectId} projectKind="prototype" file={pageFile()} />
      </Wrap>,
    );

    await waitFor(() => expect(document.querySelector('button[aria-label="More"]')).not.toBeNull());
    await enterPresentation();
    fireEvent.click(screen.getByTestId('present-comment-toggle'));
    await waitFor(() => expect(screen.getByTestId('comment-side-dock')).toBeTruthy());

    const exit = within(overlay()).getByRole('button', { name: 'Exit fullscreen' });
    fireEvent.click(exit);

    await waitFor(() => {
      expect(document.querySelector('.present-overlay')).toBeNull();
      expect(screen.queryByTestId('comment-side-dock')).toBeNull();
    });
    expect(screen.getByTestId('artifact-preview-frame')).toHaveAttribute(
      'data-od-render-mode',
      'url-load',
    );
  });
});
