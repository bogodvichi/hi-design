import { normalizePreviewCommentCollectionAnchor, normalizePreviewCommentContentPoint, normalizePreviewCommentInteractionSteps, normalizePreviewCommentNoticePresentation, normalizePreviewCommentPageAnchor, type WorkspaceCollabContext } from '@open-design/contracts';
import type {
  ChatCommentAttachment,
  ChatCommentSelectionKind,
  ChatMessage,
  PreviewAnnotationStyle,
  PreviewCommentAnchorState,
  PreviewCommentAttachment,
  PreviewCommentMember,
  PreviewComment,
  PreviewCommentSelectionKind,
  PreviewCommentTarget,
  PreviewVisualMarkKind,
} from './types';

export interface PreviewCommentSnapshot {
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  text: string;
  position: PreviewComment['position'];
  hoverPoint?: { x: number; y: number };
  htmlHint: string;
  style?: PreviewAnnotationStyle;
  selectionKind?: PreviewCommentSelectionKind;
  memberCount?: number;
  podMembers?: PreviewCommentMember[];
  slideIndex?: number;
}

const NESTED_PREVIEW_COMMENT_PREFIX = /^nested-frame:[a-zA-Z_][a-zA-Z0-9_-]{0,100}\|/;

export function isNestedPreviewCommentId(elementId: string | undefined): boolean {
  return Boolean(elementId && NESTED_PREVIEW_COMMENT_PREFIX.test(elementId));
}

export function isFreePreviewCommentId(elementId: string): boolean {
  return elementId.replace(NESTED_PREVIEW_COMMENT_PREFIX, '').startsWith('pin-');
}

export function previewCommentAuthorId(
  context: WorkspaceCollabContext | null | undefined,
  fallbackMemberId?: string | null,
): string | null {
  return (context?.isSharedSpace ? context.collaboratorMemberId : null)
    || context?.workspaceMemberId
    || fallbackMemberId
    || null;
}

export function isPreviewCommentAuthor(
  comment: PreviewComment,
  memberId: string | null,
  shared: boolean,
): boolean {
  return comment.authorMemberId ? comment.authorMemberId === memberId : !shared;
}

export interface CommentOverlayBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VisualAnnotationTarget {
  filePath: string;
  elementId?: string;
  selector?: string;
  label?: string;
  text?: string;
  position?: { x: number; y: number; width: number; height: number };
  htmlHint?: string;
  style?: PreviewAnnotationStyle;
}

export interface VisualAnnotationAttachmentInput {
  order: number;
  idSeed?: string;
  /** Absent when the preview screenshot could not be captured (#4080); the
   *  attachment then carries only the structured location (file/position/
   *  markKind) so the agent can still find the marked region (#4084). */
  screenshotPath?: string;
  markKind: PreviewVisualMarkKind;
  note: string;
  bounds: { x: number; y: number; width: number; height: number };
  target?: VisualAnnotationTarget | null;
}

export function isInternalCommentTargetName(value: string | undefined | null): boolean {
  const trimmed = String(value ?? '').trim();
  return /^path-\d+(?:-\d+)*$/.test(trimmed);
}

export function commentTargetDisplayName(
  target: {
    elementId?: string | null;
    label?: string | null;
    selectionKind?: ChatCommentSelectionKind | PreviewCommentSelectionKind | null;
  },
  fallback = 'Annotation',
): string {
  if (target.selectionKind === 'visual') return 'Visual mark';
  const label = String(target.label ?? '').trim();
  if (label && !isInternalCommentTargetName(label)) return label;
  const elementId = String(target.elementId ?? '').trim();
  if (elementId && !isInternalCommentTargetName(elementId)) return elementId;
  return fallback;
}

export function targetFromSnapshot(snapshot: PreviewCommentSnapshot): PreviewCommentTarget {
  const podMembers = normalizeMembers(snapshot.podMembers);
  const position = normalizePosition(snapshot.position);
  const interactionSteps = normalizePreviewCommentInteractionSteps(snapshot.position.interactionSteps);
  if (interactionSteps) position.interactionSteps = interactionSteps;
  const hoverX = optionalFinite(snapshot.hoverPoint?.x);
  const hoverY = optionalFinite(snapshot.hoverPoint?.y);
  if (hoverX !== undefined && hoverY !== undefined) {
    position.mx = hoverX - position.x;
    position.my = hoverY - position.y;
  }
  return {
    filePath: snapshot.filePath,
    elementId: snapshot.elementId,
    selector: snapshot.selector,
    label: snapshot.label,
    text: trimContextText(snapshot.text),
    position,
    htmlHint: trimHtmlHint(snapshot.htmlHint),
    style: normalizeStyle(snapshot.style),
    selectionKind: snapshot.selectionKind === 'pod' ? 'pod' : 'element',
    memberCount:
      snapshot.selectionKind === 'pod'
        ? (podMembers.length > 0
            ? podMembers.length
            : Number.isFinite(snapshot.memberCount)
              ? Math.round(snapshot.memberCount as number)
              : 0)
        : undefined,
    podMembers: podMembers.length > 0 ? podMembers : undefined,
    ...(snapshot.slideIndex === undefined ? {} : { slideIndex: snapshot.slideIndex }),
  };
}

export function isHtmlCommentLayoutElement(label: string): boolean {
  return /^(?:body|main|section|article|aside|header|footer|div|figure|nav|form)(?:[.#]|$)/i.test(label);
}

export function legacyCommentElementPoint(
  comment: Pick<PreviewComment, 'elementId' | 'label' | 'position'>,
): { x: number; y: number } | undefined {
  const { mx, my, width, height, contentPoint, pagePoint } = comment.position;
  // Older background picks recorded a pixel offset in the surrounding layout element.
  if (!comment.elementId.startsWith('dom:') || contentPoint || pagePoint
    || !isHtmlCommentLayoutElement(comment.label)
    || mx == null || my == null || ![mx, my, width, height].every(Number.isFinite)
    || width <= 0 || height <= 0 || mx < 0 || mx > width || my < 0 || my > height) return undefined;
  return { x: mx / width, y: my / height };
}

export function savedCommentHoverPoint(
  position: PreviewComment['position'] | undefined,
  currentPosition?: PreviewComment['position'],
  elementPoint?: { x: number; y: number },
): { x: number; y: number } | undefined {
  if (currentPosition && elementPoint) {
    return {
      x: currentPosition.x + currentPosition.width * elementPoint.x,
      y: currentPosition.y + currentPosition.height * elementPoint.y,
    };
  }
  const offsetX = optionalFinite(position?.mx);
  const offsetY = optionalFinite(position?.my);
  const currentX = optionalFinite((currentPosition ?? position)?.x);
  const currentY = optionalFinite((currentPosition ?? position)?.y);
  return offsetX === undefined || offsetY === undefined || currentX === undefined || currentY === undefined
    ? undefined
    : { x: currentX + offsetX, y: currentY + offsetY };
}

export function isValidCommentOverlayPosition(
  position: { x: number; y: number; width: number; height: number } | undefined | null,
): boolean {
  if (!position) return false;
  const normalized = normalizePosition(position);
  return (
    Number.isFinite(normalized.x)
    && Number.isFinite(normalized.y)
    && Number.isFinite(normalized.width)
    && Number.isFinite(normalized.height)
    && normalized.width > 0
    && normalized.height > 0
  );
}

export function commentVisibleOnDeckSlide(
  comment: Pick<PreviewComment, 'slideIndex'>,
  activeSlideIndex: number | null | undefined,
): boolean {
  if (activeSlideIndex == null) return true;
  if (typeof comment.slideIndex !== 'number') return true;
  return comment.slideIndex === activeSlideIndex;
}

// When a queued chat send starts processing, the deck preview should flip to
// the slide its marked element lives on so the user watches the edit land in
// context instead of staring at slide 1. The mark's `slideIndex` is captured
// at queue time and carried on each comment attachment. Return the first
// attachment that names a deck file and a concrete slide; null means there is
// nothing slide-scoped to navigate to (plain prompt, free pin, missing index).
export function queuedSlideNavTarget(
  commentAttachments: readonly ChatCommentAttachment[] | null | undefined,
): { filePath: string; slideIndex: number } | null {
  if (!commentAttachments) return null;
  for (const attachment of commentAttachments) {
    const filePath = attachment.filePath?.trim();
    const slideIndex = attachment.slideIndex;
    if (
      filePath &&
      typeof slideIndex === 'number' &&
      Number.isFinite(slideIndex) &&
      slideIndex >= 0
    ) {
      return { filePath, slideIndex: Math.floor(slideIndex) };
    }
  }
  return null;
}

export function commentSnapshotOverlayEqual(
  a: PreviewCommentSnapshot,
  b: PreviewCommentSnapshot,
): boolean {
  const positionA = normalizePosition(a.position);
  const positionB = normalizePosition(b.position);
  return (
    a.elementId === b.elementId
    && a.filePath === b.filePath
    && positionA.x === positionB.x
    && positionA.y === positionB.y
    && positionA.width === positionB.width
    && positionA.height === positionB.height
    && positionA.pageId === positionB.pageId
    && positionA.collectionAnchor?.itemKey === positionB.collectionAnchor?.itemKey
    && positionA.collectionAnchor?.scopeKey === positionB.collectionAnchor?.scopeKey
    && positionA.pagePoint?.x === positionB.pagePoint?.x
    && positionA.pagePoint?.y === positionB.pagePoint?.y
    && positionA.contentPoint?.x === positionB.contentPoint?.x
    && positionA.contentPoint?.y === positionB.contentPoint?.y
    && positionA.contentPoint?.containerSelector === positionB.contentPoint?.containerSelector
    && positionA.contentPoint?.documentPoint?.x === positionB.contentPoint?.documentPoint?.x
    && positionA.contentPoint?.documentPoint?.y === positionB.contentPoint?.documentPoint?.y
    && positionA.contentPoint?.viewportWidth === positionB.contentPoint?.viewportWidth
    && positionA.contentPoint?.viewportHeight === positionB.contentPoint?.viewportHeight
    && positionA.contentPoint?.flowAnchor?.selector === positionB.contentPoint?.flowAnchor?.selector
    && positionA.contentPoint?.flowAnchor?.y === positionB.contentPoint?.flowAnchor?.y
    && positionA.contentPoint?.flowAnchor?.height === positionB.contentPoint?.flowAnchor?.height
    && (a.slideIndex ?? -1) === (b.slideIndex ?? -1)
  );
}

export function commentSnapshotEqual(
  a: PreviewCommentSnapshot,
  b: PreviewCommentSnapshot,
): boolean {
  if (!commentSnapshotOverlayEqual(a, b)) return false;
  return (
    a.selector === b.selector
    && a.label === b.label
    && trimContextText(a.text) === trimContextText(b.text)
    && trimHtmlHint(a.htmlHint) === trimHtmlHint(b.htmlHint)
    && normalizeSelectionKind(a.selectionKind) === normalizeSelectionKind(b.selectionKind)
    && normalizeMemberCount(a.memberCount) === normalizeMemberCount(b.memberCount)
    && JSON.stringify(normalizeStyle(a.style) ?? null) === JSON.stringify(normalizeStyle(b.style) ?? null)
    && JSON.stringify(normalizeMembers(a.podMembers)) === JSON.stringify(normalizeMembers(b.podMembers))
    && normalizeHoverPoint(a.hoverPoint).x === normalizeHoverPoint(b.hoverPoint).x
    && normalizeHoverPoint(a.hoverPoint).y === normalizeHoverPoint(b.hoverPoint).y
  );
}

export function liveCommentTargetMapsEqual(
  current: Map<string, PreviewCommentSnapshot>,
  next: Map<string, PreviewCommentSnapshot>,
): boolean {
  if (current.size !== next.size) return false;
  for (const [elementId, snapshot] of current) {
    const candidate = next.get(elementId);
    if (!candidate || !commentSnapshotEqual(snapshot, candidate)) return false;
  }
  return true;
}

export function overlayBoundsFromSnapshot(
  snapshot: PreviewCommentSnapshot,
  scale: number,
  offset: { x: number; y: number } = { x: 0, y: 0 },
): CommentOverlayBounds {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const position = normalizePosition(snapshot.position);
  return {
    left: offset.x + position.x * safeScale,
    top: offset.y + position.y * safeScale,
    width: Math.max(1, position.width * safeScale),
    height: Math.max(1, position.height * safeScale),
  };
}

export function liveSnapshotForComment(
  comment: PreviewComment,
  snapshots: Map<string, PreviewCommentSnapshot>,
): PreviewCommentSnapshot | null {
  // Legacy single-user behavior — exact elementId match, plus free-pin fallback.
  // The team-collab drift ladder lives in resolveCommentAnchor (opted into by the
  // collab UI) so this path is unchanged for existing single-user callers.
  const snapshot = snapshots.get(comment.elementId);
  if (snapshot && snapshot.filePath === comment.filePath && (!comment.position.pageId || snapshot.position.pageId === comment.position.pageId) && isValidCommentOverlayPosition(snapshot.position)) {
    return withSavedCommentHoverPoint(snapshot, comment);
  }
  if ((comment.position.contentPoint || (!comment.position.pageId && isFreePreviewCommentId(comment.elementId)))
    && isValidCommentOverlayPosition(comment.position)) {
    return ghostSnapshotFromComment(comment);
  }
  return null;
}

export interface CommentAnchorResolution {
  /** Where the ladder landed. See {@link PreviewCommentAnchorState}. */
  state: PreviewCommentAnchorState;
  /**
   * Overlay to render: the live snapshot for anchored/reanchored/stale, or a
   * ghost pin (at last-good position) for `lost`. Null only when there is no
   * position at all to render even a ghost.
   */
  snapshot: PreviewCommentSnapshot | null;
}

/**
 * Team collaboration comment drift ladder. Resolves a stored comment against
 * the live DOM snapshots without relying on an injected stable id:
 *   0. exact anchor hit + matching version → `anchored` (older version → `reanchored`)
 *   1. content-based fuzzy match (selector / htmlHint / text, position tie-break) → `stale`
 *   2. nothing found → `lost` (ghost pin at lastGoodPosition, explicitly badged by the UI)
 * The explicit stale/lost states are the safety net: drift is surfaced, never
 * silently mis-pointed.
 */
export function resolveCommentAnchor(
  comment: PreviewComment,
  snapshots: Map<string, PreviewCommentSnapshot>,
  currentVersion?: number,
): CommentAnchorResolution {
  const exact = snapshots.get(comment.elementId);
  if (exact && exact.filePath === comment.filePath && (!comment.position.pageId || exact.position.pageId === comment.position.pageId) && isValidCommentOverlayPosition(exact.position)) {
    return {
      state: anchoredOrReanchored(comment, currentVersion),
      snapshot: withSavedCommentHoverPoint(exact, comment),
    };
  }
  if (!comment.position.pageId && isFreePreviewCommentId(comment.elementId) && isValidCommentOverlayPosition(comment.position)) {
    return { state: anchoredOrReanchored(comment, currentVersion), snapshot: ghostSnapshotFromComment(comment) };
  }
  if (comment.position.pageId) return {
    state: 'lost',
    snapshot: comment.position.contentPoint && isValidCommentOverlayPosition(comment.position)
      ? ghostSnapshotFromComment(comment) : null,
  };
  const fuzzy = fuzzyFindSnapshot(comment, snapshots);
  if (fuzzy) {
    return { state: 'stale', snapshot: withSavedCommentHoverPoint(fuzzy, comment) };
  }
  const ghostPos = validPosition(comment.lastGoodPosition) ?? validPosition(comment.position);
  return { state: 'lost', snapshot: ghostPos ? ghostSnapshotFromComment(comment, ghostPos) : null };
}

export interface AnchorWriteBack {
  commentId: string;
  anchorState: PreviewCommentAnchorState;
  lastGoodPosition: PreviewCommentSnapshot['position'];
}

/**
 * The only durable fact the drift ladder needs to persist: when a comment first
 * becomes `lost`, capture its last-good position so the ghost pin keeps a stable
 * spot even after the anchoring content is gone. The anchored /
 * reanchored / stale states are derived per-viewer against that viewer's live
 * snapshots, so they are intentionally NOT written back — persisting them would
 * let one member's view overwrite another's. This is idempotent: a comment that
 * already carries a stored lastGoodPosition is skipped, so re-renders of the
 * same lost comment never produce a write storm.
 */
export function planLostAnchorWriteBacks(
  entries: Array<{ comment: PreviewComment; resolution: CommentAnchorResolution }>,
): AnchorWriteBack[] {
  const out: AnchorWriteBack[] = [];
  for (const { comment, resolution } of entries) {
    if (resolution.state !== 'lost') continue;
    if (validPosition(comment.lastGoodPosition)) continue; // already durable — idempotent
    const lastGoodPosition = resolution.snapshot ? validPosition(resolution.snapshot.position) : undefined;
    if (!lastGoodPosition) continue; // no ghost position to anchor even a lost pin
    out.push({ commentId: comment.id, anchorState: 'lost', lastGoodPosition });
  }
  return out;
}

function anchoredOrReanchored(
  comment: PreviewComment,
  currentVersion: number | undefined,
): PreviewCommentAnchorState {
  if (
    typeof currentVersion === 'number'
    && typeof comment.anchoredVersion === 'number'
    && comment.anchoredVersion !== currentVersion
  ) {
    return 'reanchored';
  }
  return 'anchored';
}

// Content-based recovery: find the live snapshot that best matches the comment's
// selector / htmlHint / text. A weak position-proximity bonus only breaks ties;
// a match must carry a real content signal (score >= 2), never position alone.
function fuzzyFindSnapshot(
  comment: PreviewComment,
  snapshots: Map<string, PreviewCommentSnapshot>,
): PreviewCommentSnapshot | null {
  const wantSelector = String(comment.selector || '').trim();
  const wantHint = trimHtmlHint(comment.htmlHint || '');
  const wantText = trimContextText(comment.text || '');
  const wantPos = validPosition(comment.lastGoodPosition) ?? validPosition(comment.position);
  const frameScope = NESTED_PREVIEW_COMMENT_PREFIX.exec(comment.elementId)?.[0];
  let best: PreviewCommentSnapshot | null = null;
  let bestScore = 0;
  for (const snap of snapshots.values()) {
    if (snap.filePath !== comment.filePath) continue;
    if (NESTED_PREVIEW_COMMENT_PREFIX.exec(snap.elementId)?.[0] !== frameScope) continue;
    if ((snap.slideIndex ?? -1) !== (comment.slideIndex ?? -1)) continue;
    if (!isValidCommentOverlayPosition(snap.position)) continue;
    let score = 0;
    if (wantSelector && String(snap.selector || '').trim() === wantSelector) score += 4;
    if (wantHint && trimHtmlHint(snap.htmlHint) === wantHint) score += 3;
    if (wantText && trimContextText(snap.text) === wantText) score += 2;
    if (wantPos) score += positionProximityScore(snap.position, wantPos);
    if (score > bestScore) {
      bestScore = score;
      best = snap;
    }
  }
  return bestScore >= 2 ? best : null;
}

function positionProximityScore(
  a: PreviewCommentSnapshot['position'],
  b: PreviewCommentSnapshot['position'],
): number {
  const na = normalizePosition(a);
  const nb = normalizePosition(b);
  const dist = Math.hypot(na.x + na.width / 2 - (nb.x + nb.width / 2), na.y + na.height / 2 - (nb.y + nb.height / 2));
  return Math.max(0, 1 - dist / 400);
}

function validPosition(
  position: PreviewComment['position'] | undefined,
): PreviewCommentSnapshot['position'] | undefined {
  return position && isValidCommentOverlayPosition(position) ? normalizePosition(position) : undefined;
}

function ghostSnapshotFromComment(
  comment: PreviewComment,
  position?: PreviewComment['position'],
): PreviewCommentSnapshot {
  const snapshotPosition = normalizePosition(position ?? comment.position);
  const savedHoverPoint =
    savedCommentHoverPoint(position, snapshotPosition)
    ?? savedCommentHoverPoint(comment.position, snapshotPosition);
  return {
    filePath: comment.filePath,
    elementId: comment.elementId,
    selector: comment.selector,
    label: comment.label,
    text: trimContextText(comment.text),
    position: snapshotPosition,
    htmlHint: trimHtmlHint(comment.htmlHint),
    style: normalizeStyle(comment.style),
    selectionKind: comment.selectionKind === 'pod' ? 'pod' : 'element',
    memberCount: comment.memberCount,
    podMembers: normalizeMembers(comment.podMembers),
    slideIndex: comment.slideIndex,
    ...(savedHoverPoint ? { hoverPoint: savedHoverPoint } : {}),
  };
}

export function commentToAttachment(
  comment: PreviewComment,
  order: number,
): ChatCommentAttachment {
  const podMembers = normalizeMembers(comment.podMembers);
  const imageAttachments = mergePreviewCommentAttachments(undefined, comment.attachments);
  return {
    id: comment.id,
    order,
    filePath: comment.filePath,
    elementId: comment.elementId,
    selector: comment.selector,
    label: comment.label,
    comment: comment.note.trim() || imageOnlyCommentFallback(imageAttachments.length),
    currentText: trimContextText(comment.text),
    pagePosition: normalizePosition(comment.position),
    htmlHint: trimHtmlHint(comment.htmlHint),
    style: normalizeStyle(comment.style),
    selectionKind: comment.selectionKind === 'pod' ? 'pod' : 'element',
    memberCount:
      comment.selectionKind === 'pod'
        ? (podMembers.length > 0
            ? podMembers.length
            : typeof comment.memberCount === 'number'
              ? Math.round(comment.memberCount)
              : 0)
        : undefined,
    podMembers: podMembers.length > 0 ? podMembers : undefined,
    ...(typeof comment.slideIndex === 'number' ? { slideIndex: comment.slideIndex } : {}),
    imageAttachments: imageAttachments.length > 0 ? imageAttachments : undefined,
    source: 'saved-comment',
  };
}

export function commentsToAttachments(comments: PreviewComment[]): ChatCommentAttachment[] {
  return comments.map((comment, index) => commentToAttachment(comment, index + 1));
}

export function countUnresolvedPreviewCommentThreads(comments: readonly PreviewComment[], filePath: string): number {
  return comments.filter(comment =>
    comment.filePath === filePath && !comment.parentId && comment.status !== 'resolved',
  ).length;
}

/** Number root comments across the task, independently of the relay sequence and display order. */
export function taskCommentPinNumbers(comments: readonly PreviewComment[]): ReadonlyMap<string, number> {
  const roots = comments.filter((comment) => !comment.parentId).sort((a, b) =>
    (a.createdAt - b.createdAt) || a.id.localeCompare(b.id),
  );
  const numbers = new Map<string, number>();
  for (const comment of roots) {
    if (typeof comment.taskPinNumber === 'number') numbers.set(comment.id, comment.taskPinNumber);
  }
  let next = 1;
  const assigned = new Set(numbers.values());
  for (const comment of roots) {
    if (numbers.has(comment.id)) continue;
    while (assigned.has(next)) next += 1;
    numbers.set(comment.id, next++);
  }
  return numbers;
}

export function buildBoardCommentAttachments(input: {
  target: PreviewCommentTarget;
  notes: string[];
}): ChatCommentAttachment[] {
  const podMembers = normalizeMembers(input.target.podMembers);
  const selectionKind = input.target.selectionKind === 'pod' ? 'pod' : 'element';
  const memberCount =
    selectionKind === 'pod'
      ? (podMembers.length > 0
          ? podMembers.length
          : typeof input.target.memberCount === 'number'
            ? Math.round(input.target.memberCount)
            : 0)
      : undefined;
  const notes = input.notes
    .map((note) => note.trim())
    .filter(Boolean);
  return notes.map((note, index) => ({
    id: `${input.target.elementId}-board-${index + 1}`,
    order: index + 1,
    filePath: input.target.filePath,
    elementId: input.target.elementId,
    selector: input.target.selector,
    label: input.target.label,
    comment: note,
    currentText: trimContextText(input.target.text),
    pagePosition: normalizePosition(input.target.position),
    htmlHint: trimHtmlHint(input.target.htmlHint),
    style: normalizeStyle(input.target.style),
    selectionKind,
    memberCount,
    podMembers: podMembers.length > 0 ? podMembers : undefined,
    ...(typeof input.target.slideIndex === 'number' ? { slideIndex: input.target.slideIndex } : {}),
    source: 'board-batch',
  }));
}

export function buildVisualAnnotationAttachment(input: VisualAnnotationAttachmentInput): ChatCommentAttachment {
  const target = input.target ?? null;
  const intent = input.screenshotPath
    ? visualAnnotationIntent(input.markKind)
    : visualAnnotationIntentWithoutScreenshot();
  const visualId = sanitizeVisualAttachmentId(input.idSeed || input.screenshotPath || String(input.order));
  const elementId = target?.elementId?.trim() || `visual-mark-${visualId}`;
  const label = target?.label?.trim() || (input.screenshotPath ? 'Marked screenshot region' : 'Marked preview region');
  const comment = input.note.trim() || intent;
  return {
    id: `${elementId}-visual-${visualId}`,
    order: input.order,
    filePath: target?.filePath?.trim() || input.screenshotPath || '',
    elementId,
    selector: target?.selector?.trim() || '',
    label,
    comment,
    currentText: trimContextText(target?.text || ''),
    pagePosition: normalizePosition(target?.position ?? input.bounds),
    htmlHint: trimHtmlHint(target?.htmlHint || ''),
    style: normalizeStyle(target?.style),
    selectionKind: 'visual',
    screenshotPath: input.screenshotPath,
    markKind: input.markKind,
    intent,
    source: 'board-batch',
  };
}

function sanitizeVisualAttachmentId(value: string): string {
  const id = value.trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return id || 'mark';
}

export function messageContentWithCommentAttachments(
  content: string,
  commentAttachments: ChatCommentAttachment[],
): string {
  if (commentAttachments.length === 0) return content;
  const visibleContent = content.trim() || '(No extra typed instruction.)';
  return `${visibleContent}${renderCommentAttachmentContext(commentAttachments)}`;
}

export function historyWithCommentAttachmentContext(
  history: ChatMessage[],
  messageId: string,
): ChatMessage[] {
  return history.map((message) => {
    const commentAttachments = message.commentAttachments ?? [];
    if (message.id !== messageId || message.role !== 'user' || commentAttachments.length === 0) return message;
    return {
      ...message,
      content: messageContentWithCommentAttachments(message.content, commentAttachments),
    };
  });
}

export function mergeAttachedComments(
  current: PreviewComment[],
  next: PreviewComment,
): PreviewComment[] {
  const byId = new Map(current.map((comment) => [comment.id, comment]));
  byId.set(next.id, next);
  return Array.from(byId.values());
}

export function removeAttachedComment(
  current: PreviewComment[],
  commentId: string,
): PreviewComment[] {
  return current.filter((comment) => comment.id !== commentId);
}

export function mergePreviewCommentAttachments(
  existing: PreviewCommentAttachment[] | undefined,
  incoming: PreviewCommentAttachment[] | undefined,
): PreviewCommentAttachment[] {
  const merged: PreviewCommentAttachment[] = [];
  const seen = new Set<string>();
  for (const item of [...(existing ?? []), ...(incoming ?? [])]) {
    const path = String(item.path || '').trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const name = String(item.name || '').trim() || path.split('/').pop() || path;
    merged.push({ path, name });
  }
  return merged;
}

export function simplePositionLabel(position: PreviewComment['position']): string {
  const normalized = normalizePosition(position);
  return `x${normalized.x} y${normalized.y}`;
}

export function selectionKindLabel(
  selectionKind: ChatCommentSelectionKind | undefined,
  memberCount?: number,
): string {
  if (selectionKind === 'visual') return 'Visual mark';
  if (selectionKind === 'pod') {
    return memberCount && memberCount > 0 ? `Pod · ${memberCount} items` : 'Pod';
  }
  return 'Element';
}

export function trimContextText(value: string): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

export function trimHtmlHint(value: string): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function renderCommentAttachmentContext(commentAttachments: ChatCommentAttachment[]): string {
  const lines = [
    '',
    '',
    '<attached-preview-comments>',
    "Hard scope: change ONLY the elements identified below by selector / position / pod members. Do NOT modify sibling sub-pages, parent layout, global CSS, design tokens, or unrelated rules even if you notice issues there — surface those as a follow-up note in your reply instead of editing them. If the user's request cannot be satisfied without touching outside this scope, ask the user before proceeding. For visual marks, inspect the screenshot when one is provided (otherwise locate the region from the structured fields) and modify the marked region first.",
  ];
  commentAttachments.forEach((item) => {
    const position = normalizePosition(item.pagePosition);
    const selectionKind =
      item.selectionKind === 'visual' ? 'visual' : item.selectionKind === 'pod' ? 'pod' : 'element';
    lines.push(
      '',
      `${item.order}. ${item.elementId}`,
      `targetKind: ${selectionKind}`,
      `file: ${item.filePath}`,
      `label: ${item.label || '(unlabeled)'}`,
      `position: x${position.x} y${position.y} ${position.width}x${position.height}`,
      `currentText: ${trimContextText(item.currentText || '') || '(empty)'}`,
      `htmlHint: ${trimHtmlHint(item.htmlHint || '') || '(none)'}`,
      `computedStyle: ${formatAnnotationStyle(item.style) || '(none)'}`,
    );
    if (item.comment && item.commentContext !== 'query') {
      lines.push(`comment: ${item.comment}`);
    }
    if (selectionKind === 'visual') {
      if (item.screenshotPath) {
        lines.push(
          `screenshot: ${item.screenshotPath}`,
          `markKind: ${item.markKind || 'stroke'}`,
          `intent: ${item.intent || visualAnnotationIntent(item.markKind || 'stroke')}`,
        );
      } else {
        lines.push(
          `markKind: ${item.markKind || 'stroke'}`,
          `intent: ${item.intent || visualAnnotationIntentWithoutScreenshot()}`,
        );
      }
      if (item.selector) lines.push(`selector: ${item.selector}`);
    } else {
      lines.splice(lines.length - 4, 0, `selector: ${item.selector}`);
    }
    if (selectionKind === 'pod') {
      lines.push(`memberCount: ${item.memberCount || item.podMembers?.length || 0}`);
      (item.podMembers ?? []).slice(0, 8).forEach((member, memberIndex) => {
        lines.push(
          `member.${memberIndex + 1}: ${member.elementId} | ${member.label || '(unlabeled)'} | ${member.selector}`,
        );
        const memberStyle = formatAnnotationStyle(member.style);
        if (memberStyle) lines.push(`member.${memberIndex + 1}.computedStyle: ${memberStyle}`);
      });
    }
    const imageAttachments = mergePreviewCommentAttachments(undefined, item.imageAttachments);
    if (imageAttachments.length > 0) {
      lines.push(`imageAttachments: ${imageAttachments.length}`);
      imageAttachments.forEach((attachment, attachmentIndex) => {
        lines.push(`image.${attachmentIndex + 1}: ${attachment.path} | ${attachment.name}`);
      });
    }
  });
  lines.push('</attached-preview-comments>');
  return lines.join('\n');
}

function imageOnlyCommentFallback(count: number): string {
  if (count <= 0) return '';
  return count > 1
    ? `Use the ${count} attached images as the comment reference.`
    : 'Use the attached image as the comment reference.';
}

function visualAnnotationIntent(markKind: PreviewVisualMarkKind): string {
  if (markKind === 'click') {
    return 'The screenshot has a blue focus box around the picked element; modify that picked part first.';
  }
  if (markKind === 'click+stroke') {
    return 'The screenshot has a blue focus box and red strokes; together they identify the part the user wants changed.';
  }
  return 'The screenshot has red strokes that identify the visual region the user wants changed.';
}

// Screenshot-less variant (#4084): the capture failed (#4080), so pointing the
// agent at a screenshot would point at nothing. The structured fields are the
// only anchor.
function visualAnnotationIntentWithoutScreenshot(): string {
  return 'The user marked a region of the live preview; no screenshot was captured, so locate the region using file, position, and currentText.';
}

function normalizePosition(input: PreviewComment['position']): PreviewComment['position'] {
  const position: PreviewComment['position'] = {
    x: finite(input?.x),
    y: finite(input?.y),
    width: finite(input?.width),
    height: finite(input?.height),
    ...normalizePreviewCommentPageAnchor(input),
  };
  const mx = optionalFinite(input?.mx);
  const my = optionalFinite(input?.my);
  const collectionAnchor = normalizePreviewCommentCollectionAnchor(input?.collectionAnchor);
  if (collectionAnchor) position.collectionAnchor = collectionAnchor;
  const noticePresentation = normalizePreviewCommentNoticePresentation(input?.noticePresentation);
  if (noticePresentation) position.noticePresentation = noticePresentation;
  const contentPoint = normalizePreviewCommentContentPoint(input?.contentPoint);
  if (contentPoint) position.contentPoint = contentPoint;
  if (mx !== undefined && my !== undefined) {
    position.mx = mx;
    position.my = my;
  }
  return position;
}

function finite(value: number | undefined): number {
  return Number.isFinite(value) ? Math.round(value as number) : 0;
}

function optionalFinite(value: number | undefined): number | undefined {
  return Number.isFinite(value) ? Math.round(value as number) : undefined;
}

function withSavedCommentHoverPoint(
  snapshot: PreviewCommentSnapshot,
  comment: PreviewComment,
): PreviewCommentSnapshot {
  const hoverPoint = savedCommentHoverPoint(comment.position, snapshot.position, legacyCommentElementPoint(comment));
  const contentPoint = normalizePreviewCommentContentPoint(snapshot.position.contentPoint ?? comment.position.contentPoint);
  if (!hoverPoint && !contentPoint) return snapshot;
  return {
    ...snapshot,
    ...(hoverPoint ? { hoverPoint } : {}),
    ...(contentPoint ? { position: { ...snapshot.position, contentPoint } } : {}),
  };
}

function normalizeSelectionKind(
  selectionKind: PreviewCommentSnapshot['selectionKind'],
): PreviewCommentSelectionKind {
  return selectionKind === 'pod' ? 'pod' : 'element';
}

function normalizeMemberCount(value: number | undefined): number | undefined {
  return Number.isFinite(value) ? Math.round(value as number) : undefined;
}

function normalizeHoverPoint(
  input: PreviewCommentSnapshot['hoverPoint'],
): { x: number | undefined; y: number | undefined } {
  if (!input) return { x: undefined, y: undefined };
  return {
    x: Number.isFinite(input.x) ? Math.round(input.x) : undefined,
    y: Number.isFinite(input.y) ? Math.round(input.y) : undefined,
  };
}

function normalizeMembers(input: PreviewCommentMember[] | undefined): PreviewCommentMember[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((member) => ({
      elementId: String(member.elementId || '').trim(),
      selector: String(member.selector || '').trim(),
      label: String(member.label || '').trim(),
      text: trimContextText(String(member.text || '')),
      position: normalizePosition(member.position),
      htmlHint: trimHtmlHint(String(member.htmlHint || '')),
      style: normalizeStyle(member.style),
    }))
    .filter((member) => member.elementId && member.selector);
}

function normalizeStyle(input: unknown): PreviewAnnotationStyle | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  const style: PreviewAnnotationStyle = {};
  for (const key of ANNOTATION_STYLE_KEYS) {
    const value = raw[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (trimmed) style[key] = trimmed.slice(0, 120);
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function formatAnnotationStyle(style: PreviewAnnotationStyle | undefined): string {
  if (!style) return '';
  return ANNOTATION_STYLE_KEYS
    .map((key) => {
      const value = style[key];
      return value ? `${key}: ${value}` : null;
    })
    .filter((item): item is string => Boolean(item))
    .join('; ');
}

const ANNOTATION_STYLE_KEYS = [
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
] as const;
