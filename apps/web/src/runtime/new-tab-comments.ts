import type { NewTabCommentAuthor } from '@open-design/preview-comments';
export type { NewTabCommentAuthor, NewTabCommentLabels, NewTabCommentWrapperOptions } from '@open-design/preview-comments';
import type {
  PreviewAnnotationStyle,
  PreviewComment,
  PreviewCommentStatus,
  PreviewCommentTarget,
} from '@open-design/contracts';
import { mergeSavedCommentRecovery, normalizePreviewCommentInteractionSteps, normalizePreviewCommentNoticePresentation, normalizePreviewCommentPageAnchor, normalizePreviewCommentCollectionAnchor, normalizePreviewCommentContentPoint } from '@open-design/contracts';
import { taskCommentPinNumbers } from '../comments';
import { loadCommentPinAvatarThumbnail } from './comment-pin-avatar';
import { avatarColorForDisplayName } from '../utils/avatarColor';

export const NEW_TAB_COMMENT_CHANNEL_PREFIX = 'hi-design:new-tab-comments:';

const MAX_NOTE_LENGTH = 20_000;
const MAX_ID_LENGTH = 512;
const MAX_SELECTOR_LENGTH = 4_096;
const MAX_LABEL_LENGTH = 512;
const MAX_TEXT_LENGTH = 4_000;
const MAX_HTML_HINT_LENGTH = 8_000;
const MAX_AVATAR_URL_LENGTH = 65_536;
const MAX_STYLE_VALUE_LENGTH = 512;
const MAX_POSITION_ABS = 1_000_000;
const MAX_POSITION_EXTENT = 1_000_000;
const MAX_REQUEST_ID_LENGTH = 256;

const STYLE_KEYS: Array<keyof PreviewAnnotationStyle> = [
  'color',
  'backgroundColor',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'textAlign',
  'fontFamily',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderRadius',
];

export interface NewTabCommentSnapshot {
  id: string;
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  text: string;
  position: PreviewCommentTarget['position'];
  htmlHint: string;
  style?: PreviewAnnotationStyle;
  selectionKind?: PreviewCommentTarget['selectionKind'];
  slideIndex?: number;
  note: string;
  status: PreviewCommentStatus;
  createdAt: number;
  updatedAt: number;
  pinSeq?: number;
  taskPinNumber?: number;
  targetType?: string;
  canSend?: boolean;
  canEdit?: boolean;
  canChangeStatus?: boolean;
  parentId?: string;
  rootCommentId?: string;
  authorMemberId?: string;
  authorDisplayName?: string;
  authorAvatarUrl?: string;
  pinAvatarDataUrl?: string;
  pinAvatarPending?: boolean;
  authorAvatarColor?: string;
  canDelete: boolean;
}

export interface NewTabCommentSession {
  token: string;
  channelName: string;
  filePath: string;
  isClosed(): boolean;
  updateSnapshot(comments: readonly PreviewComment[]): void;
  close(): void;
}

export interface NewTabCommentSessionOptions {
  filePath: string;
  comments: readonly PreviewComment[];
  onSave?: (
    target: PreviewCommentTarget,
    note: string,
  ) => Promise<PreviewComment | null>;
  onEdit?: (comment: PreviewComment, note: string) => Promise<PreviewComment | null>;
  canEditComment?: (comment: PreviewComment) => boolean;
  onReply?: (
    comment: PreviewComment,
    note: string,
  ) => Promise<PreviewComment | null | void> | PreviewComment | null | void;
  onRemove?: (commentId: string) => Promise<boolean> | boolean;
  canDeleteComment?: (comment: PreviewComment) => boolean;
  canChangeCommentStatus?: (comment: PreviewComment) => boolean;
  canSendComment?: (comment: PreviewComment) => boolean;
  onSendComments?: (comments: PreviewComment[]) => Promise<boolean>;
  describeTarget?: (comment: PreviewComment) => string;
  onChangeStatus?: (
    commentId: string,
    status: PreviewCommentStatus,
  ) => Promise<void> | void;
  resolveAuthor?: (
    memberId: string | null | undefined,
  ) => NewTabCommentAuthor | null;
  onClosed?: () => void;
  channelFactory?: (name: string) => BroadcastChannel;
  expectedOrigin?: string;
  readyTimeoutMs?: number;
}

interface ChannelMessage {
  type?: unknown;
  token?: unknown;
  channel?: unknown;
  origin?: unknown;
  requestId?: unknown;
  [key: string]: unknown;
}

interface NewTabCommentCapabilities {
  canCreate: boolean;
  canReply: boolean;
  canDelete: boolean;
  canChangeStatus: boolean;
  canSend?: boolean;
}

function expectedWindowOrigin(explicit?: string): string {
  if (typeof explicit === 'string' && explicit) return explicit;
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return window.location.origin;
  }
  return 'null';
}

function absoluteAssetUrl(value: string, baseUrl: string): string {
  if (!value || !baseUrl || baseUrl === 'null') return value;
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

function createRandomToken(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(
  value: unknown,
  maxLength: number,
  options: { trim?: boolean; allowEmpty?: boolean } = {},
): string | null {
  if (typeof value !== 'string' || value.length > maxLength) return null;
  const clean = options.trim === false ? value : value.trim();
  if (!options.allowEmpty && clean.length === 0) return null;
  return clean;
}

function cleanFiniteNumber(
  value: unknown,
  options: { min?: number; max?: number; integer?: boolean } = {},
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (options.integer && !Number.isInteger(value)) return null;
  if (options.min !== undefined && value < options.min) return null;
  if (options.max !== undefined && value > options.max) return null;
  return value;
}

function cleanPosition(value: unknown): PreviewCommentTarget['position'] | null {
  if (!isRecord(value)) return null;
  const x = cleanFiniteNumber(value.x, { min: -MAX_POSITION_ABS, max: MAX_POSITION_ABS });
  const y = cleanFiniteNumber(value.y, { min: -MAX_POSITION_ABS, max: MAX_POSITION_ABS });
  const width = cleanFiniteNumber(value.width, { min: 0, max: MAX_POSITION_EXTENT });
  const height = cleanFiniteNumber(value.height, { min: 0, max: MAX_POSITION_EXTENT });
  if (x === null || y === null || width === null || height === null) return null;
  const position: PreviewCommentTarget['position'] = { x, y, width, height, ...normalizePreviewCommentPageAnchor(value) };
  if (value.mx !== undefined || value.my !== undefined) {
    const mx = cleanFiniteNumber(value.mx, { min: -MAX_POSITION_ABS, max: MAX_POSITION_ABS });
    const my = cleanFiniteNumber(value.my, { min: -MAX_POSITION_ABS, max: MAX_POSITION_ABS });
    if (mx === null || my === null) return null;
    position.mx = mx;
    position.my = my;
  }
  const interactionSteps = normalizePreviewCommentInteractionSteps(value.interactionSteps);
  if (interactionSteps) position.interactionSteps = interactionSteps;
  const collectionAnchor = normalizePreviewCommentCollectionAnchor(value.collectionAnchor);
  if (collectionAnchor) position.collectionAnchor = collectionAnchor;
  const noticePresentation = normalizePreviewCommentNoticePresentation(value.noticePresentation);
  if (noticePresentation) position.noticePresentation = noticePresentation;
  const contentPoint = normalizePreviewCommentContentPoint(value.contentPoint);
  if (contentPoint) position.contentPoint = contentPoint;
  return position;
}

function cleanStyle(value: unknown): PreviewAnnotationStyle | undefined {
  if (!isRecord(value)) return undefined;
  const style: PreviewAnnotationStyle = {};
  let hasValue = false;
  for (const key of STYLE_KEYS) {
    const raw = value[key];
    if (raw === undefined || raw === null) continue;
    const clean = cleanString(raw, MAX_STYLE_VALUE_LENGTH, {
      trim: false,
      allowEmpty: true,
    });
    if (clean === null) return undefined;
    style[key] = clean;
    hasValue = true;
  }
  return hasValue ? style : undefined;
}

export function isNewTabCommentStatus(value: unknown): value is PreviewCommentStatus {
  return value === 'open'
    || value === 'attached'
    || value === 'applying'
    || value === 'needs_review'
    || value === 'resolved'
    || value === 'failed';
}

export function normalizeNewTabCommentTarget(
  value: unknown,
  filePath: string,
): PreviewCommentTarget | null {
  if (!isRecord(value)) return null;
  const elementId = cleanString(value.elementId, MAX_ID_LENGTH);
  const selector = cleanString(value.selector, MAX_SELECTOR_LENGTH);
  const label = cleanString(value.label, MAX_LABEL_LENGTH, { allowEmpty: true });
  const text = cleanString(value.text, MAX_TEXT_LENGTH, { allowEmpty: true });
  const htmlHint = cleanString(value.htmlHint, MAX_HTML_HINT_LENGTH, { allowEmpty: true });
  const position = cleanPosition(value.position);
  if (
    elementId === null
    || selector === null
    || label === null
    || text === null
    || htmlHint === null
    || position === null
  ) {
    return null;
  }
  const target: PreviewCommentTarget = {
    filePath,
    elementId,
    selector,
    label,
    text,
    position,
    htmlHint,
  };
  const style = cleanStyle(value.style);
  if (style) target.style = style;
  if (value.selectionKind === 'element' || value.selectionKind === 'pod') {
    target.selectionKind = value.selectionKind;
  }
  if (value.slideIndex !== undefined) {
    const slideIndex = cleanFiniteNumber(value.slideIndex, {
      min: 0,
      max: 100_000,
      integer: true,
    });
    if (slideIndex === null) return null;
    target.slideIndex = slideIndex;
  }
  return target;
}

function snapshotComment(
  comment: PreviewComment,
  filePath: string,
  resolveAuthor: NewTabCommentSessionOptions['resolveAuthor'],
  origin: string,
  canDelete: boolean,
): NewTabCommentSnapshot {
  const snapshot: NewTabCommentSnapshot = {
    id: comment.id,
    filePath,
    elementId: comment.elementId,
    selector: comment.selector,
    label: comment.label,
    text: comment.text,
    position: { ...mergeSavedCommentRecovery(comment.position, comment.lastGoodPosition) },
    htmlHint: comment.htmlHint,
    note: comment.note,
    status: comment.status,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    canDelete,
  };
  if (comment.style) snapshot.style = { ...comment.style };
  if (comment.selectionKind) snapshot.selectionKind = comment.selectionKind;
  if (typeof comment.slideIndex === 'number') snapshot.slideIndex = comment.slideIndex;
  if (typeof comment.pinSeq === 'number') snapshot.pinSeq = comment.pinSeq;
  if (comment.parentId) snapshot.parentId = comment.parentId;
  if (comment.rootCommentId) snapshot.rootCommentId = comment.rootCommentId;
  if (comment.authorMemberId) snapshot.authorMemberId = comment.authorMemberId;
  const author = resolveAuthor?.(comment.authorMemberId) ?? null;
  const authorDisplayName =
    comment.authorDisplayName?.trim()
    || author?.displayName?.trim()
    || '';
  if (authorDisplayName) {
    snapshot.authorDisplayName = authorDisplayName;
    snapshot.authorAvatarColor = avatarColorForDisplayName(authorDisplayName);
  }
  const authorAvatarUrl = absoluteAssetUrl(
    comment.authorAvatarUrl?.trim()
    || author?.avatarUrl?.trim()
    || '',
    origin || '',
  );
  if (authorAvatarUrl) snapshot.authorAvatarUrl = authorAvatarUrl;
  return snapshot;
}

function commentsForFile(
  comments: readonly PreviewComment[],
  filePath: string,
): PreviewComment[] {
  return comments.filter((comment) => comment.filePath === filePath);
}

function resultCommentForFile(
  value: PreviewComment | null | void,
  filePath: string,
): PreviewComment | null {
  if (!value || value.filePath !== filePath) return null;
  return value;
}

function removeCommentSubtree(comments: PreviewComment[], commentId: string): PreviewComment[] {
  const removed = new Set([commentId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const comment of comments) {
      if (
        !removed.has(comment.id)
        && (
          (comment.parentId && removed.has(comment.parentId))
          || (comment.rootCommentId && removed.has(comment.rootCommentId))
        )
      ) {
        removed.add(comment.id);
        changed = true;
      }
    }
  }
  return comments.filter((comment) => !removed.has(comment.id));
}

function upsertComment(comments: PreviewComment[], comment: PreviewComment): PreviewComment[] {
  const index = comments.findIndex((candidate) => candidate.id === comment.id);
  if (index === -1) return [...comments, comment];
  const next = [...comments];
  next[index] = comment;
  return next;
}

export function createNewTabCommentSession(
  options: NewTabCommentSessionOptions,
): NewTabCommentSession {
  const token = createRandomToken();
  const channelName = `${NEW_TAB_COMMENT_CHANNEL_PREFIX}${token}`;
  const origin = expectedWindowOrigin(options.expectedOrigin);
  const channelFactory = options.channelFactory ?? ((name: string) => new BroadcastChannel(name));
  const channel = channelFactory(channelName);
  let comments = commentsForFile(options.comments, options.filePath);
  let pinNumbers = taskCommentPinNumbers(options.comments);
  let closed = false;
  let ready = false;
  const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();

  const capabilities: NewTabCommentCapabilities = {
    canCreate: Boolean(options.onSave),
    canReply: Boolean(options.onReply),
    canDelete: Boolean(options.onRemove && options.canDeleteComment),
    canChangeStatus: Boolean(options.onChangeStatus),
    ...(options.onSendComments ? { canSend: true } : {}),
  };

  const post = (message: Record<string, unknown>): void => {
    if (closed) return;
    try {
      channel.postMessage({
        token,
        channel: channelName,
        origin,
        ...message,
      });
    } catch {
      // A tab that closed between the host state change and this post is not
      // actionable. Its BroadcastChannel teardown arrives separately.
    }
  };

  const canDeleteComment = (comment: PreviewComment): boolean =>
    capabilities.canDelete && options.canDeleteComment?.(comment) === true;
  const canEditComment = (comment: PreviewComment) =>
    Boolean(options.onEdit && options.canEditComment?.(comment));
  const canChangeStatus = (comment: PreviewComment) =>
    capabilities.canChangeStatus && (options.canChangeCommentStatus?.(comment) ?? true);
  const canSendComment = (comment: PreviewComment) =>
    Boolean(options.onSendComments && options.canSendComment?.(comment));
  const snapshot = (comment: PreviewComment, pendingAvatars?: Set<Promise<void>>): NewTabCommentSnapshot => {
    const value = snapshotComment(comment, options.filePath, options.resolveAuthor, origin, canDeleteComment(comment));
    const avatar = value.parentId ? undefined : loadCommentPinAvatarThumbnail(value.authorAvatarUrl);
    if (avatar?.pending) pendingAvatars?.add(avatar.pending);
    return {
      ...value,
      ...(avatar ? { pinAvatarDataUrl: avatar.dataUrl, pinAvatarPending: Boolean(avatar.pending) } : {}),
      taskPinNumber: comment.taskPinNumber ?? pinNumbers.get(comment.id),
      targetType: options.describeTarget?.(comment),
      canSend: canSendComment(comment),
      canEdit: canEditComment(comment),
      canChangeStatus: canChangeStatus(comment),
    };
  };

  let snapshotRevision = 0;
  const postSnapshot = (): void => {
    const revision = ++snapshotRevision;
    const pendingAvatars = new Set<Promise<void>>();
    const send = () => post({
      type: 'comments-snapshot',
      comments: comments.map(comment => snapshot(comment, pendingAvatars)),
      capabilities,
    });
    send();
    if (pendingAvatars.size) {
      void Promise.all(pendingAvatars).then(() => { if (!closed && revision === snapshotRevision) send(); });
    }
  };

  const operationResult = (
    requestId: string,
    ok: boolean,
    payload: Record<string, unknown> = {},
  ): void => {
    post({
      type: 'operation-result',
      requestId,
      ok,
      ...payload,
    });
  };

  const close = (): void => {
    if (closed) return;
    post({ type: 'closed' });
    closed = true;
    for (const timer of pendingTimeouts) clearTimeout(timer);
    pendingTimeouts.clear();
    channel.removeEventListener('message', handleMessage);
    channel.close();
    options.onClosed?.();
  };

  const readyTimer = setTimeout(() => {
    if (!ready) close();
  }, options.readyTimeoutMs ?? 120_000);
  pendingTimeouts.add(readyTimer);

  const materializeOperationComment = (comment: PreviewComment): void => {
    comments = upsertComment(comments, comment);
    postSnapshot();
  };

  async function handleOperation(message: ChannelMessage): Promise<void> {
    const requestId = cleanString(message.requestId, MAX_REQUEST_ID_LENGTH);
    if (requestId === null) return;
    const commentId = cleanString(message.commentId, MAX_ID_LENGTH);
    const existing = commentId
      ? comments.find((comment) => comment.id === commentId) ?? null
      : null;
    const noteValue = cleanString(message.note, MAX_NOTE_LENGTH);

    try {
      if (message.type === 'save-comment') {
        if (!options.onSave) {
          operationResult(requestId, false, { error: 'unavailable' });
          return;
        }
        const target = normalizeNewTabCommentTarget(message.target, options.filePath);
        if (!target || noteValue === null) {
          operationResult(requestId, false, { error: 'invalid_request' });
          return;
        }
        const saved = await options.onSave(target, noteValue);
        if (!saved || saved.filePath !== options.filePath) {
          operationResult(requestId, false, { error: 'save_failed' });
          return;
        }
        materializeOperationComment(saved);
        operationResult(requestId, true, {
          comment: snapshot(saved),
        });
        return;
      }

      if (message.type === 'edit-comment') {
        if (!existing || noteValue === null) {
          operationResult(requestId, false, { error: 'invalid_request' });
          return;
        }
        if (!options.onEdit || !canEditComment(existing)) {
          operationResult(requestId, false, { error: 'not_permitted' });
          return;
        }
        const edited = await options.onEdit(existing, noteValue);
        if (!edited || edited.id !== existing.id || edited.filePath !== options.filePath) {
          operationResult(requestId, false, { error: 'save_failed' });
          return;
        }
        materializeOperationComment(edited);
        operationResult(requestId, true, { comment: snapshot(edited) });
        return;
      }

      if (message.type === 'reply-comment') {
        if (!options.onReply) {
          operationResult(requestId, false, { error: 'unavailable' });
          return;
        }
        if (!existing || noteValue === null) {
          operationResult(requestId, false, { error: 'invalid_request' });
          return;
        }
        const reply = await options.onReply(existing, noteValue);
        const replyComment = resultCommentForFile(reply, options.filePath);
        if (replyComment) materializeOperationComment(replyComment);
        operationResult(requestId, true, replyComment
          ? {
              comment: snapshot(replyComment),
            }
          : {});
        return;
      }

      if (message.type === 'remove-comment') {
        if (!options.onRemove) {
          operationResult(requestId, false, { error: 'unavailable' });
          return;
        }
        if (!existing) {
          operationResult(requestId, false, { error: 'invalid_request' });
          return;
        }
        if (!canDeleteComment(existing)) {
          operationResult(requestId, false, { error: 'not_permitted' });
          return;
        }
        const removed = await options.onRemove(existing.id);
        if (!removed) {
          operationResult(requestId, false, { error: 'remove_failed' });
          return;
        }
        comments = removeCommentSubtree(comments, existing.id);
        postSnapshot();
        operationResult(requestId, true, { commentId: existing.id });
        return;
      }

      if (message.type === 'send-comments') {
        const ids = new Set(Array.isArray(message.commentIds) ? message.commentIds : []);
        const requested = comments.filter((comment) => ids.has(comment.id) && canSendComment(comment));
        if (!options.onSendComments || !ids.size || requested.length !== ids.size) {
          operationResult(requestId, false, { error: 'not_permitted' });
          return;
        }
        operationResult(requestId, await options.onSendComments(requested));
        return;
      }

      if (message.type === 'change-comment-status') {
        if (!options.onChangeStatus) {
          operationResult(requestId, false, { error: 'unavailable' });
          return;
        }
        const status = message.status;
        if (
          !existing
          || (status !== 'open' && status !== 'resolved')
        ) {
          operationResult(requestId, false, { error: 'invalid_request' });
          return;
        }
        if (!canChangeStatus(existing)) {
          operationResult(requestId, false, { error: 'not_permitted' });
          return;
        }
        const nextStatus: PreviewCommentStatus = status;
        await options.onChangeStatus(existing.id, nextStatus);
        const updated: PreviewComment = {
          ...existing,
          status: nextStatus,
          updatedAt: Date.now(),
        };
        comments = upsertComment(comments, updated);
        postSnapshot();
        operationResult(requestId, true, {
          comment: snapshot(updated),
        });
        return;
      }
    } catch {
      operationResult(requestId, false, { error: 'operation_failed' });
    }
  }

  function handleMessage(event: MessageEvent): void {
    if (closed) return;
    if (event.origin && event.origin !== origin) return;
    const data = event.data as ChannelMessage | null;
    if (
      !isRecord(data)
      || data.token !== token
      || data.channel !== channelName
      || data.origin !== origin
      || typeof data.type !== 'string'
    ) {
      return;
    }
    if (data.type === 'ready') {
      ready = true;
      clearTimeout(readyTimer);
      pendingTimeouts.delete(readyTimer);
      post({ type: 'ready-ack' });
      postSnapshot();
      return;
    }
    if (data.type === 'closed') {
      close();
      return;
    }
    if (
      data.type === 'save-comment'
      || data.type === 'edit-comment'
      || data.type === 'reply-comment'
      || data.type === 'remove-comment'
      || data.type === 'change-comment-status'
      || data.type === 'send-comments'
    ) {
      void handleOperation(data);
    }
  }

  channel.addEventListener('message', handleMessage);

  return {
    token,
    channelName,
    filePath: options.filePath,
    isClosed: () => closed,
    updateSnapshot(nextComments: readonly PreviewComment[]) {
      if (closed) return;
      comments = commentsForFile(nextComments, options.filePath);
      pinNumbers = taskCommentPinNumbers(nextComments);
      if (ready) postSnapshot();
    },
    close,
  };
}

export { buildNewTabCommentsPreviewDocumentV2 as buildNewTabCommentsPreviewDocument } from './new-tab-comments-wrapper';
