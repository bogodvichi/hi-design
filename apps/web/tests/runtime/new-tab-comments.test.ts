import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import type {
  PreviewComment,
  PreviewCommentStatus,
  PreviewCommentTarget,
} from '@open-design/contracts';
import {
  NEW_TAB_COMMENT_CHANNEL_PREFIX,
  buildNewTabCommentsPreviewDocument,
  createNewTabCommentSession,
  isNewTabCommentStatus,
  normalizeNewTabCommentTarget,
  type NewTabCommentLabels,
  type NewTabCommentSession,
} from '../../src/runtime/new-tab-comments';
import { buildNewTabCommentsPreviewDocumentV2 } from '../../src/runtime/new-tab-comments-wrapper';
import { avatarColorForDisplayName } from '../../src/utils/avatarColor';

const FILE_PATH = 'pages/review.html';
const OTHER_FILE_PATH = 'pages/other.html';
const ORIGIN = 'https://open-design.test';
const SIGNED_AVATAR = 'https://moa.hikvision.com/imavatar/person?uid=new-tab-test&bizType=avatar&sign=fixture';
const PIN_AVATAR = 'data:image/png;base64,iVBORw==';

const LABELS: NewTabCommentLabels = {
  comments: 'Comments',
  openComments: 'Open comments',
  closeComments: 'Close comments',
  comment: 'Comment',
  placeholder: 'Write a comment',
  empty: 'No comments',
  showResolved: 'Show resolved',
  unresolved: 'Current page · {n} unresolved',
  searchPlaceholder: 'Search comments',
  sortAndFilter: 'Sort and filter',
  sortNewest: 'Newest first',
  sortOldest: 'Oldest first',
  showCurrentPage: 'Show current page only',
  filterResolved: 'Show resolved',
  filterMentioned: 'Related to me',
  nComments: '{n} comments',
  resolved: 'Resolved',
  markResolved: 'Resolve',
  reopen: 'Reopen',
  deleteComment: 'Delete',
  deleteConfirmMessage: 'This comment will be permanently deleted.',
  deleteReply: 'Delete reply',
  reply: 'Reply',
  nReplies: '{n} replies',
  saved: 'Saved',
  sending: 'Sending',
  failed: 'Failed',
  close: 'Close',
  cancel: 'Cancel',
  justNow: 'Just now',
  minutesAgo: '{n} minutes ago',
  hoursAgo: '{n} hours ago',
  daysAgo: '{n} days ago',
};

class FakeBroadcastChannel {
  readonly name: string;
  readonly posted: Record<string, unknown>[] = [];
  closed = false;
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === 'message' && typeof listener === 'function') {
      this.listeners.add(listener as (event: MessageEvent) => void);
    }
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === 'message' && typeof listener === 'function') {
      this.listeners.delete(listener as (event: MessageEvent) => void);
    }
  }

  postMessage(message: unknown): void {
    this.posted.push(message as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  emit(data: unknown, origin = ORIGIN): void {
    for (const listener of [...this.listeners]) {
      listener({ data, origin } as MessageEvent);
    }
  }
}

const sessions: NewTabCommentSession[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  vi.restoreAllMocks();
});

function makeSession(
  options: Omit<Parameters<typeof createNewTabCommentSession>[0], 'channelFactory' | 'expectedOrigin'> = {
    filePath: FILE_PATH,
    comments: [],
  },
): { session: NewTabCommentSession; channel: FakeBroadcastChannel } {
  let channel: FakeBroadcastChannel | null = null;
  const session = createNewTabCommentSession({
    ...options,
    expectedOrigin: ORIGIN,
    readyTimeoutMs: 10_000,
    channelFactory: (name) => {
      channel = new FakeBroadcastChannel(name);
      return channel as unknown as BroadcastChannel;
    },
  });
  sessions.push(session);
  return { session, channel: channel! };
}

function makeTarget(overrides: Partial<PreviewCommentTarget> = {}): PreviewCommentTarget {
  return {
    filePath: FILE_PATH,
    elementId: 'hero',
    selector: '#hero',
    label: 'Hero',
    text: 'Welcome',
    position: { x: 10, y: 20, width: 200, height: 80 },
    htmlHint: '<section id="hero">Welcome</section>',
    ...overrides,
  };
}

function makeComment(
  id: string,
  overrides: Partial<PreviewComment> = {},
): PreviewComment {
  return {
    id,
    projectId: 'project-1',
    conversationId: 'conversation-1',
    ...makeTarget(),
    note: `Note ${id}`,
    status: 'open',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function channelMessage(
  session: NewTabCommentSession,
  type: string,
  payload: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type,
    token: session.token,
    channel: session.channelName,
    origin: ORIGIN,
    ...payload,
  };
}

async function flushOperations(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function lastPosted(channel: FakeBroadcastChannel): Record<string, unknown> {
  return channel.posted[channel.posted.length - 1]!;
}

describe('new-tab comment protocol', () => {
  it('ignores messages with the wrong token, channel, data origin, or event origin', () => {
    const { session, channel } = makeSession();
    const ready = channelMessage(session, 'ready');

    channel.emit({ ...ready, token: 'wrong-token' });
    channel.emit({ ...ready, channel: 'wrong-channel' });
    channel.emit({ ...ready, origin: 'https://evil.test' });
    channel.emit(ready, 'https://evil.test');

    expect(session.isClosed()).toBe(false);
    expect(channel.posted).toEqual([]);
  });

  it('acknowledges ready and only sends comments for the exact file path', () => {
    const ownComment = makeComment('own');
    const otherComment = makeComment('other', { filePath: OTHER_FILE_PATH });
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [ownComment, otherComment],
      onSave: vi.fn(),
      onReply: vi.fn(),
      onRemove: vi.fn(),
      canDeleteComment: (comment) => comment.id === ownComment.id,
      onChangeStatus: vi.fn(),
    });

    expect(session.channelName).toBe(`${NEW_TAB_COMMENT_CHANNEL_PREFIX}${session.token}`);
    channel.emit(channelMessage(session, 'ready'));

    expect(channel.posted.map((message) => message.type)).toEqual([
      'ready-ack',
      'comments-snapshot',
    ]);
    const snapshot = channel.posted[1]!;
    expect(snapshot.comments).toEqual([
      expect.objectContaining({
        id: 'own',
        filePath: FILE_PATH,
        canDelete: true,
      }),
    ]);
    expect(snapshot.capabilities).toEqual({
      canCreate: true,
      canReply: true,
      canDelete: true,
      canChangeStatus: true,
    });
  });

  it('updates the standalone snapshot with a shared thumbnail for repeated signed avatars', async () => {
    const fetchThumbnail = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }),
    );
    try {
      const { session, channel } = makeSession({
        filePath: FILE_PATH,
        comments: ['first', 'second'].map(id => makeComment(id, { authorAvatarUrl: SIGNED_AVATAR })),
        onChangeStatus: vi.fn(),
      });
      channel.emit(channelMessage(session, 'ready'));
      expect(channel.posted.at(-1)?.comments).toEqual([
        expect.objectContaining({ pinAvatarDataUrl: '', pinAvatarPending: true }),
        expect.objectContaining({ pinAvatarDataUrl: '', pinAvatarPending: true }),
      ]);
      await vi.waitFor(() => expect(channel.posted.at(-1)?.comments).toEqual([
        expect.objectContaining({ id: 'first', pinAvatarDataUrl: PIN_AVATAR, pinAvatarPending: false }),
        expect.objectContaining({ id: 'second', pinAvatarDataUrl: PIN_AVATAR, pinAvatarPending: false }),
      ]));
      channel.emit(channelMessage(session, 'change-comment-status', {
        requestId: 'resolve-with-avatar', commentId: 'first', status: 'resolved',
      }));
      await flushOperations();
      expect(channel.posted.at(-1)).toMatchObject({
        type: 'operation-result',
        ok: true,
        comment: { id: 'first', status: 'resolved', pinAvatarDataUrl: PIN_AVATAR },
      });
      expect(fetchThumbnail).toHaveBeenCalledTimes(1);
    } finally {
      fetchThumbnail.mockRestore();
    }
  });

  it('carries resolved author metadata and stable avatar colors for comments and replies', () => {
    const root = makeComment('root', {
      authorMemberId: 'member-stored',
      authorDisplayName: ' Stored Name ',
      authorAvatarUrl: '/avatars/stored.png',
    });
    const reply = makeComment('reply', {
      parentId: 'root',
      rootCommentId: 'root',
      authorMemberId: 'member-roster',
    });
    const resolveAuthor = vi.fn((memberId: string | null | undefined) => {
      if (memberId === 'member-roster') {
        return {
          displayName: 'Roster Reply',
          avatarUrl: 'https://cdn.open-design.test/reply.png',
        };
      }
      return {
        displayName: 'Roster Should Be Ignored',
        avatarUrl: 'https://cdn.open-design.test/stored-roster.png',
      };
    });
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [root, reply],
      resolveAuthor,
    });

    channel.emit(channelMessage(session, 'ready'));

    const snapshot = channel.posted.find((message) => message.type === 'comments-snapshot');
    expect(snapshot?.comments).toEqual([
      expect.objectContaining({
        id: 'root',
        authorMemberId: 'member-stored',
        authorDisplayName: 'Stored Name',
        authorAvatarUrl: 'https://open-design.test/avatars/stored.png',
        authorAvatarColor: avatarColorForDisplayName('Stored Name'),
      }),
      expect.objectContaining({
        id: 'reply',
        authorMemberId: 'member-roster',
        authorDisplayName: 'Roster Reply',
        authorAvatarUrl: 'https://cdn.open-design.test/reply.png',
        authorAvatarColor: avatarColorForDisplayName('Roster Reply'),
      }),
    ]);
    expect(resolveAuthor).toHaveBeenCalledWith('member-stored');
    expect(resolveAuthor).toHaveBeenCalledWith('member-roster');
  });

  it('normalizes targets to the session file and drops invalid optional style values', () => {
    const target = normalizeNewTabCommentTarget(
      makeTarget({
        filePath: OTHER_FILE_PATH,
        selectionKind: 'pod',
        slideIndex: 3,
        style: {
          color: 'red',
          fontSize: 42 as unknown as string,
        },
      }),
      FILE_PATH,
    );

    expect(target).toEqual(expect.objectContaining({
      filePath: FILE_PATH,
      selectionKind: 'pod',
      slideIndex: 3,
    }));
    expect(target?.style).toBeUndefined();
    expect(normalizeNewTabCommentTarget(
      makeTarget({ position: { x: 0, y: 0, width: -1, height: 20 } }),
      FILE_PATH,
    )).toBeNull();
    expect(isNewTabCommentStatus('resolved')).toBe(true);
    expect(isNewTabCommentStatus('applied')).toBe(false);
  });

  it('persists edits to owned comments and rejects edits to another author’s comment', async () => {
    const own = makeComment('own', { note: 'Original note' });
    const other = makeComment('other');
    const edited = { ...own, note: 'Updated note' };
    const onEdit = vi.fn().mockResolvedValue(edited);
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [own, other],
      onEdit,
      canEditComment: (comment) => comment.id === own.id,
    });
    channel.emit(channelMessage(session, 'ready'));
    expect(channel.posted.at(-1)?.comments).toEqual([
      expect.objectContaining({ id: own.id, canEdit: true }),
      expect.objectContaining({ id: other.id, canEdit: false }),
    ]);

    channel.emit(channelMessage(session, 'edit-comment', {
      requestId: 'denied', commentId: other.id, note: 'Updated note',
    }));
    expect(channel.posted.at(-1)).toMatchObject({ ok: false, error: 'not_permitted' });
    expect(onEdit).not.toHaveBeenCalled();

    channel.emit(channelMessage(session, 'edit-comment', {
      requestId: 'edited', commentId: own.id, note: 'Updated note',
    }));
    await flushOperations();
    expect(onEdit).toHaveBeenCalledWith(own, 'Updated note');
    expect(channel.posted.at(-1)).toMatchObject({
      ok: true,
      comment: { id: own.id, note: 'Updated note' },
    });
  });

  it('saves a comment and materializes it into the shared snapshot', async () => {
    const saved = makeComment('saved', {
      filePath: FILE_PATH,
      note: 'Please tighten this',
      updatedAt: 2,
    });
    const onSave = vi.fn().mockResolvedValue(saved);
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [],
      onSave,
    });
    channel.emit(channelMessage(session, 'ready'));
    channel.posted.length = 0;

    channel.emit(channelMessage(session, 'save-comment', {
      requestId: 'save-1',
      target: makeTarget({
        filePath: OTHER_FILE_PATH,
        position: { ...makeTarget().position, contentPoint: { x: 120, y: 240 } },
      }),
      note: 'Please tighten this',
    }));
    await flushOperations();

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: FILE_PATH,
        position: expect.objectContaining({ contentPoint: { x: 120, y: 240 } }),
      }),
      'Please tighten this',
    );
    expect(channel.posted).toEqual([
      expect.objectContaining({
        type: 'comments-snapshot',
        comments: [expect.objectContaining({ id: 'saved' })],
      }),
      expect.objectContaining({
        type: 'operation-result',
        requestId: 'save-1',
        ok: true,
        comment: expect.objectContaining({ id: 'saved' }),
      }),
    ]);
  });

  it('rejects invalid save and status payloads without calling the host callbacks', async () => {
    const onSave = vi.fn();
    const onChangeStatus = vi.fn();
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [makeComment('root')],
      onSave,
      onChangeStatus,
    });
    channel.emit(channelMessage(session, 'ready'));
    channel.posted.length = 0;

    channel.emit(channelMessage(session, 'save-comment', {
      requestId: 'save-invalid',
      target: makeTarget({ position: { x: 0, y: 0, width: -1, height: 1 } }),
      note: 'Invalid target',
    }));
    channel.emit(channelMessage(session, 'change-comment-status', {
      requestId: 'status-invalid',
      commentId: 'root',
      status: 'applied',
    }));
    await flushOperations();

    expect(onSave).not.toHaveBeenCalled();
    expect(onChangeStatus).not.toHaveBeenCalled();
    expect(channel.posted).toEqual([
      expect.objectContaining({
        type: 'operation-result',
        requestId: 'save-invalid',
        ok: false,
        error: 'invalid_request',
      }),
      expect.objectContaining({
        type: 'operation-result',
        requestId: 'status-invalid',
        ok: false,
        error: 'invalid_request',
      }),
    ]);
  });

  it('replies, resolves, reopens, and removes a comment subtree', async () => {
    const root = makeComment('root');
    const reply = makeComment('reply', {
      parentId: 'root',
      rootCommentId: 'root',
      note: 'Reply',
      createdAt: 2,
    });
    const nestedReply = makeComment('nested', {
      parentId: 'reply',
      rootCommentId: 'root',
      note: 'Nested reply',
      createdAt: 3,
    });
    const onReply = vi.fn().mockResolvedValue(reply);
    const onRemove = vi.fn().mockResolvedValue(true);
    const onChangeStatus = vi.fn();
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [root],
      onReply,
      onRemove,
      canDeleteComment: (comment) => comment.id === root.id,
      onChangeStatus,
    });
    channel.emit(channelMessage(session, 'ready'));
    channel.posted.length = 0;

    channel.emit(channelMessage(session, 'reply-comment', {
      requestId: 'reply-1',
      commentId: 'root',
      note: 'Reply',
    }));
    await flushOperations();
    expect(onReply).toHaveBeenCalledWith(root, 'Reply');
    expect(channel.posted[0]).toEqual(expect.objectContaining({
      type: 'comments-snapshot',
      comments: expect.arrayContaining([
        expect.objectContaining({ id: 'root' }),
        expect.objectContaining({ id: 'reply' }),
      ]),
    }));

    channel.posted.length = 0;
    channel.emit(channelMessage(session, 'change-comment-status', {
      requestId: 'resolve-1',
      commentId: 'root',
      status: 'resolved',
    }));
    await flushOperations();
    expect(onChangeStatus).toHaveBeenCalledWith('root', 'resolved');
    expect(channel.posted[0]).toEqual(expect.objectContaining({
      type: 'comments-snapshot',
      comments: expect.arrayContaining([
        expect.objectContaining({ id: 'root', status: 'resolved' }),
      ]),
    }));

    channel.posted.length = 0;
    channel.emit(channelMessage(session, 'change-comment-status', {
      requestId: 'reopen-1',
      commentId: 'root',
      status: 'open',
    }));
    await flushOperations();
    expect(onChangeStatus).toHaveBeenLastCalledWith('root', 'open');

    // Re-seed a nested subtree through the host snapshot before deletion.
    session.updateSnapshot([root, reply, nestedReply]);
    channel.posted.length = 0;
    channel.emit(channelMessage(session, 'remove-comment', {
      requestId: 'remove-other',
      commentId: reply.id,
    }));
    await flushOperations();
    expect(onRemove).not.toHaveBeenCalled();
    expect(channel.posted[0]).toMatchObject({
      type: 'operation-result',
      requestId: 'remove-other',
      ok: false,
      error: 'not_permitted',
    });

    channel.posted.length = 0;
    channel.emit(channelMessage(session, 'remove-comment', {
      requestId: 'remove-1',
      commentId: 'root',
    }));
    await flushOperations();

    expect(onRemove).toHaveBeenCalledWith('root');
    expect(channel.posted[0]).toEqual(expect.objectContaining({
      type: 'comments-snapshot',
      comments: [],
    }));
    expect(channel.posted[1]).toEqual(expect.objectContaining({
      type: 'operation-result',
      requestId: 'remove-1',
      ok: true,
      commentId: 'root',
    }));
  });

  it('updates snapshots, closes once, and stops posting after cleanup', () => {
    const onClosed = vi.fn();
    const { session, channel } = makeSession({
      filePath: FILE_PATH,
      comments: [],
      onClosed,
    });
    channel.emit(channelMessage(session, 'ready'));
    channel.posted.length = 0;

    session.updateSnapshot([
      makeComment('next', { status: 'needs_review' }),
      makeComment('foreign', { filePath: OTHER_FILE_PATH }),
    ]);
    expect(lastPosted(channel)).toEqual(expect.objectContaining({
      type: 'comments-snapshot',
      comments: [
        expect.objectContaining({
          id: 'next',
          status: 'needs_review',
          filePath: FILE_PATH,
        }),
      ],
    }));

    session.close();
    session.close();

    expect(channel.posted).toEqual([
      expect.objectContaining({ type: 'comments-snapshot' }),
      expect.objectContaining({ type: 'closed' }),
    ]);
    expect(channel.closed).toBe(true);
    expect(onClosed).toHaveBeenCalledOnce();
    expect(session.isClosed()).toBe(true);
  });
});

describe('new-tab comments wrapper', () => {
  it('confirms main-comment deletion and deletes replies immediately', () => {
    const token = 'delete-test';
    const channelName = `${NEW_TAB_COMMENT_CHANNEL_PREFIX}${token}`;
    const channel = new FakeBroadcastChannel(channelName);
    const html = buildNewTabCommentsPreviewDocumentV2('<main>Artifact</main>', 'Review', {
      token, channelName, filePath: FILE_PATH, labels: LABELS,
    });
    const { window } = new JSDOM(html, {
      url: ORIGIN, runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      Object.defineProperty(window, 'BroadcastChannel', { value: class {
        constructor() { return channel; }
      } });
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
      };
      const { document } = window;
      window.eval(document.querySelector('script[data-od-new-tab-comments]')!.textContent!);
      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canDelete: true },
        comments: [
          { ...makeComment('thread'), canDelete: true },
          { ...makeComment('reply', { parentId: 'thread' }), canDelete: true },
        ],
      });
      const requests = () => channel.posted.filter((message) => message.type === 'remove-comment');
      document.querySelector<HTMLButtonElement>('#comments-toggle')!.click();
      const deleteThread = document.querySelector<HTMLButtonElement>(
        '[data-comment-card][data-comment-id="thread"] button[aria-label="Delete"]',
      )!;
      deleteThread.click();
      expect(requests()).toHaveLength(0);
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
      expect(document.activeElement?.textContent).toBe(LABELS.cancel);
      dialog.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
      expect(dialog.open).toBe(false);
      expect(requests()).toHaveLength(0);

      document.querySelector<HTMLButtonElement>('.comment-saved-pin')!.click();
      document.querySelector<HTMLButtonElement>('#comment-popover button[aria-label="Delete reply"]')!.click();
      expect(document.querySelector('dialog[open]')).toBeNull();
      expect(requests()).toEqual([expect.objectContaining({ commentId: 'reply' })]);

      document.querySelector<HTMLButtonElement>(
        '[data-comment-card][data-comment-id="thread"] button[aria-label="Delete"]',
      )!.click();
      document.querySelector<HTMLFormElement>('dialog[open] form')!.dispatchEvent(
        new window.Event('submit', { bubbles: true, cancelable: true }),
      );
      expect(requests()).toEqual([
        expect.objectContaining({ commentId: 'reply' }),
        expect.objectContaining({ commentId: 'thread' }),
      ]);
    } finally {
      window.close();
    }
  });

  it('counts current-file threads and restores the draft after closing and reopening', () => {
    const token = 'toolbar-test';
    const channelName = `${NEW_TAB_COMMENT_CHANNEL_PREFIX}${token}`;
    const channel = new FakeBroadcastChannel(channelName);
    const html = buildNewTabCommentsPreviewDocumentV2('<main>Artifact</main>', 'Review', {
      token, channelName, filePath: FILE_PATH, labels: LABELS,
      currentAuthor: { displayName: 'Mei', avatarUrl: '/avatars/mei.png' },
    });
    const dom = new JSDOM(html, {
      url: ORIGIN,
      runScripts: 'outside-only',
      pretendToBeVisual: true,
    });
    const { window } = dom;
    try {
      Object.defineProperty(window, 'BroadcastChannel', { value: class {
        constructor() { return channel; }
      } });
      const { document } = window;
      window.eval(document.querySelector('script[data-od-new-tab-comments]')!.textContent!);
      const button = document.querySelector<HTMLButtonElement>('#comments-toggle')!;
      const count = document.querySelector<HTMLElement>('#comments-count')!;
      const panel = document.querySelector<HTMLElement>('#panel')!;
      const summary = document.querySelector<HTMLElement>('#panel-unresolved-count')!;
      expect(count.hidden).toBe(true);
      expect(summary.textContent).toBe('Current page · 0 unresolved');
      expect(button.title).toBe('Open comments');

      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canCreate: true },
        comments: [
          makeComment('thread', {
            status: 'applying',
            taskPinNumber: 7,
            authorDisplayName: 'Mei',
            authorAvatarUrl: 'https://open-design.test/avatars/mei.png',
            position: { ...makeTarget().position, mx: 110, my: 30, contentPoint: { x: 180, y: 96 } },
          }),
          makeComment('reply', { parentId: 'thread' }),
          makeComment('resolved', { status: 'resolved' }),
          makeComment('other', { filePath: OTHER_FILE_PATH }),
        ],
      });
      expect(count.hidden).toBe(false);
      expect(count.textContent).toBe('1');
      expect(summary.textContent).toBe('Current page · 1 unresolved');
      expect(button.getAttribute('aria-label')).toBe('Comments (1)');

      button.click();
      const frame = document.querySelector<HTMLIFrameElement>('#preview')!;
      window.dispatchEvent(new window.MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:comment-content-origins', origins: [{ selector: '', x: 0, y: 0, scaleX: 1, scaleY: 1 }] },
      }));
      expect(panel.hidden).toBe(false);
      expect(button.title).toBe('Close comments');
      expect(button.getAttribute('aria-pressed')).toBe('true');
      const sortToggle = document.querySelector<HTMLButtonElement>('#sort-menu-toggle')!;
      sortToggle.click();
      const filters = [...document.querySelectorAll<HTMLButtonElement>('#sort-menu [role="menuitemcheckbox"]')];
      const currentPage = filters.find((option) => option.textContent === 'Show current page only');
      expect(currentPage?.getAttribute('aria-checked')).toBe('true');
      expect(currentPage?.disabled).toBe(true);
      filters.find((option) => option.textContent === LABELS.filterResolved)?.click();
      expect(document.querySelector('[data-comment-card][data-comment-id="thread"]')).toBeNull();
      const statusButton = document.querySelector<HTMLButtonElement>('[data-comment-id="resolved"] [data-comment-card-actions] > button[data-comment-resolved]');
      expect(statusButton?.getAttribute('aria-label')).toBe(LABELS.resolved);
      expect(statusButton?.disabled).toBe(true);
      sortToggle.click();
      [...document.querySelectorAll<HTMLButtonElement>('#sort-menu [role="menuitemcheckbox"]')]
        .find((option) => option.textContent === LABELS.filterResolved)?.click();
      expect(sortToggle.getAttribute('aria-expanded')).toBe('false');
      const pin = document.querySelector<HTMLButtonElement>('.comment-saved-pin')!;
      const avatar = pin.querySelector('img')!;
      expect(pin.style.left).toBe('180px');
      expect(pin.style.top).toBe('96px');
      expect(pin.title).toBe('#7 · Comment: Mei');
      expect(avatar.src).toBe('https://open-design.test/avatars/mei.png');
      avatar.dispatchEvent(new window.Event('load'));
      expect(avatar.hidden).toBe(false);
      avatar.dispatchEvent(new window.Event('error'));
      expect(avatar.hidden).toBe(true);
      expect(pin.textContent).toBe('M');

      const card = document.querySelector<HTMLElement>('[data-comment-card][data-comment-id="thread"]')!;
      card.dispatchEvent(new window.Event('pointerenter'));
      expect(pin.hasAttribute('data-comment-hovered')).toBe(true);
      card.dispatchEvent(new window.Event('pointerleave'));
      expect(pin.hasAttribute('data-comment-hovered')).toBe(false);
      pin.dispatchEvent(new window.Event('pointerenter'));
      expect(card.hasAttribute('data-comment-hovered')).toBe(true);
      pin.dispatchEvent(new window.Event('pointerleave'));
      expect(card.hasAttribute('data-comment-hovered')).toBe(false);

      const popover = document.querySelector<HTMLElement>('#comment-popover')!;
      expect(popover.hidden).toBe(true);
      pin.focus();
      pin.click();
      expect(popover.hidden).toBe(false);
      const activePin = document.querySelector<HTMLButtonElement>('.comment-saved-pin')!;
      expect(activePin.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(activePin);
      expect(document.querySelector('[data-comment-card][aria-current="true"]')?.getAttribute('data-comment-id')).toBe('thread');
      activePin.click();
      expect(popover.hidden).toBe(true);
      expect(panel.hidden).toBe(false);
      const closedPin = document.querySelector<HTMLButtonElement>('.comment-saved-pin')!;
      expect(closedPin.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(closedPin);

      const postMessage = vi.spyOn(frame.contentWindow!, 'postMessage');
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
      window.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Alt' }));
      expect(postMessage).toHaveBeenCalledWith({ type: 'od:comment-modifiers', altKey: true }, '*');
      expect(postMessage).toHaveBeenCalledWith({ type: 'od:comment-modifiers', altKey: false }, '*');
      document.querySelector<HTMLElement>('[data-comment-card][data-comment-id="thread"]')!.click();
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'od:comment-focus',
        anchorOffset: { x: 110, y: 30 },
      }), '*');
      expect(popover.hidden).toBe(true);
      const focus = postMessage.mock.calls.find(([message]) => message?.type === 'od:comment-focus')?.[0];
      window.dispatchEvent(new window.MessageEvent('message', {
        source: frame.contentWindow,
        data: { ...makeTarget(), type: 'od:comment-focus-result', requestId: focus.requestId },
      }));
      window.dispatchEvent(new window.MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:comment-content-origins', origins: [{ selector: '', x: -10, y: -30, scaleX: 1, scaleY: 1 }] },
      }));
      const focusedPin = document.querySelector<HTMLButtonElement>('.comment-saved-pin')!;
      expect(focusedPin.style.left).toBe('170px');
      expect(focusedPin.style.top).toBe('66px');
      popover.click();
      expect(popover.hidden).toBe(false);
      document.querySelector<HTMLElement>('#stage')!.click();
      expect(popover.hidden).toBe(true);
      expect(panel.hidden).toBe(false);

      document.querySelector<HTMLButtonElement>('.comment-saved-pin')!.click();
      window.dispatchEvent(new window.MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:comment-target', ...makeTarget(), freePin: true },
      }));
      expect(popover.hidden).toBe(true);
      expect(panel.hidden).toBe(false);

      window.dispatchEvent(new window.MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:comment-target', ...makeTarget() },
      }));
      const input = document.querySelector<HTMLTextAreaElement>('#new-comment-input')!;
      const composerAvatar = input.parentElement!.querySelector('.comment-popover-meta-avatar')!;
      const composerImage = composerAvatar.querySelector('img')!;
      expect(composerAvatar.textContent).toBe('');
      expect(composerImage.hidden).toBe(true);
      composerImage.dispatchEvent(new window.Event('load'));
      expect(composerImage.hidden).toBe(false);
      expect(composerAvatar.textContent).toBe('');
      input.value = 'Continue this draft';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));

      document.querySelector<HTMLButtonElement>('#panel-close')!.click();
      expect(panel.hidden).toBe(true);
      expect(button.getAttribute('aria-pressed')).toBe('false');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
      button.click();
      expect(document.querySelector<HTMLTextAreaElement>('#new-comment-input')?.value).toBe('Continue this draft');

      const pagePoint = { x: 0.4, y: 0.5 };
      const loopbackAvatar = ORIGIN + '/api/hdw/api/community/avatar/' + 'a'.repeat(64);
      const detail = {
        ...makeComment('detail-pin', {
          elementId: 'pin-detail',
          authorAvatarUrl: loopbackAvatar,
          position: { x: 10, y: 20, width: 24, height: 24, pageId: 'detail', pagePoint },
        }),
        pinAvatarDataUrl: '',
      };
      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canCreate: true }, comments: [detail],
      });
      const fromFrame = (data: Record<string, unknown>) => window.dispatchEvent(
        new window.MessageEvent('message', { source: frame.contentWindow, data }),
      );
      fromFrame({ type: 'od:comment-targets', pageId: 'home', hiddenCommentIds: [detail.id], targets: [] });
      expect(document.querySelector('.comment-saved-pin')).toBeNull();
      document.querySelector<HTMLElement>('[data-comment-card][data-comment-id="detail-pin"]')!.click();
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'od:comment-focus', elementId: 'pin-detail', pageId: 'detail', pagePoint,
      }), '*');
      fromFrame({ type: 'od:comment-targets', pageId: 'detail', hiddenCommentIds: [], targets: [detail] });
      expect(document.querySelector('.comment-saved-pin')?.getAttribute('data-comment-id')).toBe('detail-pin');

      const origins = [{ selector: '', x: 0, y: 0, scaleX: 1, scaleY: 1 }];
      fromFrame({ type: 'od:comment-content-origins', pinSession: 'preview-session', origins });
      expect(document.querySelector('.comment-saved-pin')).toBeNull();
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'od:comment-pin-layer', pinSession: 'preview-session',
        markers: [expect.objectContaining({ id: detail.id, pagePoint, avatar: '' })],
      }), '*');
      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canCreate: true }, comments: [{ ...detail, pinAvatarDataUrl: PIN_AVATAR }],
      });
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'od:comment-pin-layer', pinSession: 'preview-session',
        markers: [expect.objectContaining({ id: detail.id, avatar: PIN_AVATAR })],
      }), '*');
      expect(JSON.stringify(postMessage.mock.calls)).not.toContain(loopbackAvatar);
      postMessage.mockClear();
      fromFrame({ type: 'od:comment-content-origins', pinSession: 'preview-session', origins: [{ ...origins[0], y: -30 }] });
      expect(postMessage).not.toHaveBeenCalled();
      fromFrame({ type: 'od:comment-pin-action', pinSession: 'preview-session', id: detail.id, action: 'enter' });
      expect(document.querySelector('[data-comment-card][data-comment-id="detail-pin"]')?.hasAttribute('data-comment-hovered')).toBe(true);

      const dialog = makeComment('dialog-pin', {
        position: { ...makeTarget().position, interactionSteps: [{ kind: 'dialog', selector: '#dialog' }] },
      });
      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canCreate: true }, comments: [detail, dialog],
      });
      expect(document.querySelector('.comment-saved-pin')?.getAttribute('data-comment-id')).toBe('dialog-pin');

      const moved = makeComment('moved-pin', {
        elementId: 'dom:main > section',
        selector: 'main > section',
        label: 'section.hero',
        htmlHint: '<section data-id="prism">',
        position: { ...makeTarget().position, mx: 150, my: 20 },
      });
      channel.emit({
        type: 'comments-snapshot', token, channel: channelName, origin: ORIGIN,
        capabilities: { canCreate: true }, comments: [moved],
      });
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'od:comment-pin-layer', markers: [],
      }), '*');
      fromFrame({ type: 'od:comment-targets', hiddenCommentIds: [], targets: [{
        ...makeTarget(), commentId: moved.id, elementId: 'dom:main > div > section',
        selector: 'main > div > section',
      }] });
      expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'od:comment-pin-layer',
        markers: [expect.objectContaining({
          id: moved.id, selector: 'main > div > section', elementPoint: { x: 0.75, y: 0.25 },
        })],
      }), '*');
    } finally {
      window.close();
    }
  });

  it('keeps the artifact in an opaque-origin iframe and pins frame messages to that iframe', () => {
    const wrapper = buildNewTabCommentsPreviewDocumentV2(
      '<main id="artifact">Artifact</main>',
      'Review',
      {
        token: 'token-1',
        channelName: `${NEW_TAB_COMMENT_CHANNEL_PREFIX}token-1`,
        filePath: FILE_PATH,
        currentMemberId: 'member-1',
        labels: LABELS,
      },
    );

    expect(wrapper).toContain('sandbox="allow-scripts"');
    expect(wrapper).toContain('<header data-preview-header>');
    expect(wrapper).toContain('id="comments-toggle" type="button"');
    expect(wrapper).not.toContain('allow-same-origin');
    expect(wrapper).toContain('data-od-new-tab-comments');
    expect(wrapper).toContain('"token":"token-1"');
    expect(wrapper).toContain(`"filePath":"${FILE_PATH}"`);
    expect(wrapper).toContain('"currentMemberId":"member-1"');
    expect(wrapper).toContain('if (event.source !== frame.contentWindow) return;');
    expect(wrapper).toContain('od:comment-target');
    expect(wrapper).toContain('od:comment-mode');
    expect(wrapper).toContain('comment-user-avatar-image');
    expect(wrapper).toContain('comment-saved-pin');
    expect(wrapper).toContain('comment-popover');
    expect(wrapper).toContain('comment-popover-meta-avatar');
    expect(wrapper).toContain('comment-popover-reply-bar');
    expect(wrapper).toContain('comment-popover-reply-input-wrap');
    expect(wrapper).toContain('<button data-comment-action="" id="comment-popover-close"');
    expect(wrapper).toContain('authorAvatarUrl');
    expect(wrapper).toContain('comment-card');
    expect(wrapper).toContain('comment-card-avatar');
    expect(wrapper).toContain('comment-card-author');
    expect(wrapper).toContain('comment-card-time');
    expect(wrapper).toContain('comment-card-replies');
    expect(wrapper).toContain('if (replyCount)');
    expect(wrapper).not.toContain('"comment-card-reply-avatar"');
    expect(wrapper).toContain('function renderList()');
    expect(wrapper).not.toContain('reply-form');
    expect(wrapper).not.toContain('comment-popover-status');
    expect(wrapper).not.toContain('comment-popover-footer');
    expect(wrapper).not.toContain('grid-template-columns:minmax(0,1fr) 320px');
    expect(wrapper).toContain('&lt;main id=&quot;artifact&quot;&gt;Artifact&lt;/main&gt;');
    expect(wrapper).not.toContain('<main id="artifact">Artifact</main>');

    const scriptStart = wrapper.indexOf('<script data-od-new-tab-comments>');
    const scriptEnd = wrapper.indexOf('</script>', scriptStart);
    expect(scriptStart).toBeGreaterThan(-1);
    expect(scriptEnd).toBeGreaterThan(scriptStart);
    expect(() => new Function(wrapper.slice(
      scriptStart + '<script data-od-new-tab-comments>'.length,
      scriptEnd,
    ))).not.toThrow();

    const toolbarStart = wrapper.indexOf('<header data-preview-header>');
    expect(toolbarStart).toBeGreaterThan(-1);
    const toolbar = wrapper.slice(toolbarStart, wrapper.indexOf('</header>', toolbarStart) + 9);
    expect(toolbar).toContain('id="comments-toggle"');
    expect(toolbar).toContain('aria-controls="panel"');
    expect(toolbar).not.toContain('resolved-toggle');
    const panel = wrapper.slice(
      wrapper.indexOf('<aside class="panel"'),
      wrapper.indexOf('</aside>', wrapper.indexOf('<aside class="panel"')) + 8,
    );
    expect(panel).not.toContain('id="resolved-toggle"');
    expect(panel).toContain('id="comment-search"');
    expect(panel).toContain('id="sort-menu-toggle"');
    expect(panel).toContain('id="sort-menu"');
    expect(panel).toContain('id="visible-comment-count"');
    expect(panel).toContain('id="comment-list"');
    expect(wrapper).toContain('panel.setAttribute("aria-label", CONFIG.labels.comments);');
    expect(wrapper).toContain('panel.hidden = !open;');
    expect(wrapper).toContain('function renderList()');
    expect(wrapper).toContain('function visibleComments()');
    expect(wrapper).toContain('function commentActivityAt(comment)');
    expect(wrapper).toContain('function commentMatchesSearch(comment, query)');
    expect(wrapper).toContain('if (onlyCurrentPage && comment.filePath !== CONFIG.filePath) return false;');
    expect(wrapper).toContain('function renderSortMenu()');
    expect(wrapper).toContain('"menuitemradio"');
    expect(wrapper).toContain('"menuitemcheckbox"');
    const unresolvedCounter = wrapper.slice(
      wrapper.indexOf('function unresolvedCount()'),
      wrapper.indexOf('function findComment(id)'),
    );
    expect(unresolvedCounter).toContain('&& (!onlyCurrentPage || comment.filePath === CONFIG.filePath)');
    expect(wrapper).toContain('button.disabled = true;');
    expect(wrapper).toContain('button.setAttribute("aria-disabled", "true");');
    expect(wrapper).toContain('searchInput.addEventListener("input"');
    expect(wrapper).toContain('sortMenuToggle.addEventListener("click"');

    expect(wrapper).toContain('--glass-regular: rgba(250, 250, 250, 0.66);');
    expect(wrapper).toContain('--glass-backdrop: blur(28px) saturate(1.8);');
    expect(wrapper).toContain('--material-separator: rgba(73, 73, 73, 0.18);');
    expect(wrapper).toContain('.comment-popover-titlebar { display:flex; flex:0 0 auto; align-items:center; gap:8px; min-height:24px; margin:-2px 0 8px; }');
    expect(wrapper).toContain('class="comment-popover-header-actions"');
    expect(wrapper).toContain('popover.toggleAttribute("data-comment-thread", Boolean(comment));');
    expect(wrapper).toMatch(/\.comment-popover \{\s+width: 320px;\s+max-width: calc\(100% - 28px\);/);
    expect(wrapper).toMatch(/\.comment-popover-composer \{\s+max-height: 50%;\s*\}/);
    expect(wrapper).toContain('padding: 6px 8px 6px 32px;');
    expect(wrapper).toContain('field-sizing: content;');
    expect(wrapper).toContain('row.appendChild(createAvatar(CONFIG.currentAuthor, "comment-popover-meta-avatar"));');
    expect(wrapper).toContain('popoverComposerWrap.appendChild(replyBar);');
    expect(wrapper).toContain('avatar.style.background = avatarColor(name);');
    expect(wrapper).not.toContain('avatar.style.background = comment.authorAvatarColor');
    expect(wrapper).toContain('new ResizeObserver(schedulePopoverPosition)');
    expect(wrapper).toContain('popoverResizeObserver.observe(popover);');
    expect(wrapper).toContain('popoverResizeObserver.observe(popoverComposerWrap);');

    const popoverRenderer = wrapper.slice(
      wrapper.indexOf('function renderPopover()'),
      wrapper.indexOf('function savedCommentHoverPoint('),
    );
    expect(popoverRenderer).toContain('positionPopover();');
    expect(popoverRenderer).not.toContain('requestAnimationFrame(positionPopover)');

    const listRenderer = wrapper.slice(
      wrapper.indexOf('function renderList()'),
      wrapper.indexOf('function savedCommentHoverPoint('),
    );
    expect(listRenderer).toContain('var visible = visibleComments();');

    const pinRenderer = wrapper.slice(
      wrapper.indexOf('function renderPins()'),
      wrapper.indexOf('function renderLabels()'),
    );
    expect(pinRenderer).toContain('var visible = visibleComments();');
    expect(pinRenderer).not.toContain('pinSeq');
    expect(pinRenderer).not.toContain('markerNumber');
  });

  it('uses the same renderer for both new-tab preview entry points', () => {
    const options = {
      token: 'token-1',
      channelName: `${NEW_TAB_COMMENT_CHANNEL_PREFIX}token-1`,
      filePath: FILE_PATH,
      labels: LABELS,
    };
    const doc = '<main id="artifact">Artifact</main>';
    expect(buildNewTabCommentsPreviewDocument(doc, 'Review', options))
      .toBe(buildNewTabCommentsPreviewDocumentV2(doc, 'Review', options));
  });
});
