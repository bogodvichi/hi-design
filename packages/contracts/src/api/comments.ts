import type { OkResponse } from '../common.js';

export type PreviewCommentStatus =
  | 'open'
  | 'attached'
  | 'applying'
  | 'needs_review'
  | 'resolved'
  | 'failed';

export interface PreviewCommentInteractionStep {
  kind: 'tab' | 'dialog' | 'details' | 'popover' | 'view';
  selector: string;
  trigger?: string;
  /** Identifies the active content of a reused dialog or view. */
  contentKey?: string;
  /** Same-document hash for a routed view. An empty value represents its default route. */
  routeHash?: string;
}

export function normalizePreviewCommentInteractionSteps(input: unknown): PreviewCommentInteractionStep[] | undefined {
  if (!Array.isArray(input) || input.length === 0 || input.length > 8) return undefined;
  const steps: PreviewCommentInteractionStep[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') return undefined;
    const { kind, selector, trigger, contentKey, routeHash } = item as Partial<PreviewCommentInteractionStep>;
    if (kind !== 'tab' && kind !== 'dialog' && kind !== 'details' && kind !== 'popover' && kind !== 'view') return undefined;
    if (typeof selector !== 'string' || !selector.trim() || selector.length > 1024) return undefined;
    if (trigger !== undefined && (typeof trigger !== 'string' || !trigger.trim() || trigger.length > 1024)) return undefined;
    if (contentKey !== undefined && ((kind !== 'dialog' && kind !== 'view') || typeof contentKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(contentKey))) return undefined;
    if (routeHash !== undefined && (kind !== 'view' || typeof routeHash !== 'string' || routeHash.length > 1024
      || (routeHash !== '' && !routeHash.startsWith('#/')) || /\s/.test(routeHash))) return undefined;
    steps.push({ kind, selector, ...(trigger ? { trigger } : {}), ...(contentKey ? { contentKey } : {}),
      ...(routeHash === undefined ? {} : { routeHash }) });
  }
  return steps;
}

export const PREVIEW_COMMENT_PAGE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function normalizePreviewCommentPageId(value: unknown): string | undefined {
  return typeof value === 'string' && PREVIEW_COMMENT_PAGE_ID_PATTERN.test(value) ? value : undefined;
}

export function normalizePreviewCommentPageAnchor(input: unknown): Pick<PreviewCommentPosition, 'pageId' | 'pagePoint'> {
  if (!input || typeof input !== 'object') return {};
  const { pageId: rawId, pagePoint } = input as Partial<PreviewCommentPosition>;
  const pageId = normalizePreviewCommentPageId(rawId);
  if (!pageId) return {};
  const x = pagePoint?.x;
  const y = pagePoint?.y;
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
  return { pageId, ...(valid(x) && valid(y) ? { pagePoint: { x, y } } : {}) };
}

export function normalizePreviewCommentContentPoint(input: unknown): PreviewCommentPosition['contentPoint'] {
  if (!input || typeof input !== 'object') return undefined;
  const { x, y, containerSelector, documentPoint, viewportWidth, viewportHeight, flowAnchor } =
    input as NonNullable<PreviewCommentPosition['contentPoint']>;
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
  if (!valid(x) || !valid(y)) return undefined;
  if (containerSelector !== undefined && (typeof containerSelector !== 'string'
    || !containerSelector.trim() || containerSelector.length > 1024)) return undefined;
  const documentX = documentPoint?.x;
  const documentY = documentPoint?.y;
  return {
    x, y,
    ...(containerSelector ? { containerSelector } : {}),
    ...(valid(documentX) && valid(documentY) ? { documentPoint: { x: documentX, y: documentY } } : {}),
    ...(valid(viewportWidth) && viewportWidth > 0 ? { viewportWidth } : {}),
    ...(valid(viewportHeight) && viewportHeight > 0 ? { viewportHeight } : {}),
    ...(containerSelector && flowAnchor && typeof flowAnchor.selector === 'string'
      && flowAnchor.selector.trim() && flowAnchor.selector.length <= 1024
      && valid(flowAnchor.y) && valid(flowAnchor.height) && flowAnchor.height > 0
      ? { flowAnchor: { selector: flowAnchor.selector, y: flowAnchor.y, height: flowAnchor.height } } : {}),
  };
}

export interface PreviewCommentPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Pointer offset from the target DOM element's top-left corner when the
   * comment was created. Stored alongside the DOM bounds in the existing
   * position JSON; consumers fall back to x/y for comments created before
   * these fields existed.
   */
  mx?: number;
  my?: number;
  /** Fixed HTML content coordinates before preview zoom. A selector scopes the point to a nested scroller. */
  contentPoint?: {
    x: number;
    y: number;
    containerSelector?: string;
    /** Original document position, also available after a nested scroller is deleted. */
    documentPoint?: { x: number; y: number };
    /** Layout viewport width at capture, before preview zoom. */
    viewportWidth?: number;
    viewportHeight?: number;
    /** Content-space bounds of the nearby block at capture. */
    flowAnchor?: { selector: string; y: number; height: number };
  };
  interactionSteps?: PreviewCommentInteractionStep[];
  /** Stable page within a single HTML prototype. */
  pageId?: string;
  /** Free-pin position as a fraction of the scrollable page content. */
  pagePoint?: { x: number; y: number };
}

export interface PreviewAnnotationStyle {
  color?: string;
  backgroundColor?: string;
  fontSize?: string;
  fontWeight?: string;
  lineHeight?: string;
  textAlign?: string;
  fontFamily?: string;
  paddingTop?: string;
  paddingRight?: string;
  paddingBottom?: string;
  paddingLeft?: string;
  borderRadius?: string;
}

export type PreviewCommentSelectionKind = 'element' | 'pod';
export type PreviewVisualMarkKind = 'click' | 'stroke' | 'click+stroke';

/**
 * Team-collaboration comment anchor state.
 * Resolved each render from the live DOM — this is an anchor state, not a
 * processing state. Ladder (strong → weak): exact selector/xpath hit →
 * `anchored`; content changed but re-found via htmlHint → `reanchored`
 * (shows a "based on older v{anchoredVersion}" badge); fuzzy match on
 * selector + htmlHint + position → `stale` (dashed warning); nothing found →
 * `lost` (ghost pin at `lastGoodPosition` + explicit "anchor lost" badge).
 * The explicit `stale`/`lost` marking is load-bearing: with no injected id,
 * drift must be surfaced, never silently mis-pointed.
 */
export type PreviewCommentAnchorState =
  | 'anchored'
  | 'reanchored'
  | 'stale'
  | 'lost';

/**
 * An image attached to a preview comment. `path` is the project-relative file
 * path (uploaded via the normal file API) that the web app resolves to a raw
 * URL for display; `name` is the original filename for labels/alt text.
 */
export interface PreviewCommentAttachment {
  path: string;
  name: string;
}

export interface PreviewCommentMember {
  elementId: string;
  selector: string;
  label: string;
  text: string;
  position: PreviewCommentPosition;
  htmlHint: string;
  style?: PreviewAnnotationStyle;
}

export interface PreviewCommentTarget {
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  text: string;
  position: PreviewCommentPosition;
  htmlHint: string;
  style?: PreviewAnnotationStyle;
  selectionKind?: PreviewCommentSelectionKind;
  memberCount?: number;
  podMembers?: PreviewCommentMember[];
  /** Zero-based deck slide index when the comment was placed. */
  slideIndex?: number;
  /**
   * Team collaboration: content version this anchor was captured against. Persisted as
   * {@link PreviewComment.anchoredVersion}; drives the drift ladder's
   * "based on older vN" badge.
   */
  anchoredVersion?: number;
}

export interface PreviewComment {
  id: string;
  projectId: string;
  conversationId: string;
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  text: string;
  position: PreviewCommentPosition;
  htmlHint: string;
  style?: PreviewAnnotationStyle;
  selectionKind?: PreviewCommentSelectionKind;
  memberCount?: number;
  podMembers?: PreviewCommentMember[];
  /** Zero-based deck slide index when the comment was placed. */
  slideIndex?: number;
  note: string;
  attachments?: PreviewCommentAttachment[];
  status: PreviewCommentStatus;
  createdAt: number;
  updatedAt: number;
  /** Legacy pin sequence, reconciled to the cloud relay cursor for team comments. */
  pinSeq?: number;
  /** Persisted display number shared by the task's files. Replies do not have a number. */
  taskPinNumber?: number;
  /**
   * Persisted sidebar display-order key (higher sorts first; default sort is
   * descending so a fresh comment — with the largest key — shows at the top).
   * Purely a local display preference: unlike `pinSeq` it is never
   * reconciled against the collab cloud, so two devices may show a shared
   * project's comments in a different order without that being a bug.
   * Rewritten only by an explicit drag-reorder (see the `/reorder` route);
   * absent on legacy rows, which fall back to sorting by `createdAt`.
   */
  sortKey?: number;
  /**
   * Team-collaboration anchor fields (all optional; single-user comments omit
   * them). See {@link PreviewCommentAnchorState}. Resolved/updated at render or
   * sync time by the drift ladder; persisted as the last-known values.
   */
  anchorState?: PreviewCommentAnchorState;
  /** Content version the comment was anchored to; drives the "based on older vN" badge. */
  anchoredVersion?: number;
  /** Comment author's workspaceMemberId (for cross-member attribution/display). */
  authorMemberId?: string;
  /** Comment author's stable English login name, captured at authoring time. */
  authorUsername?: string;
  /** Denormalized comment author display name, captured at authoring time. */
  authorDisplayName?: string;
  /** Denormalized comment author avatar URL, captured at authoring/sync time. */
  authorAvatarUrl?: string | null;
  /**
   * Reply linkage: id of the comment this entry is a reply to. Absent for a
   * top-level comment. The parent is expected to live in the same project
   * (and, when synced, the same team relay partition).
   */
  parentId?: string;
  /**
   * The top-level comment id of the thread this reply belongs to. Absent for
   * a top-level comment, which is its own thread root. Denormalized so a
   * thread can be fetched without recursive queries even when nested replies
   * are added later.
   */
  rootCommentId?: string;
  /**
   * Bbox written back on each successful anchor. The `lost` ghost pin renders
   * here (last known-good position), NOT the creation-time `position`, which
   * may point somewhere unrelated after the author restructures the HTML.
   */
  lastGoodPosition?: PreviewCommentPosition;
}

export interface PreviewCommentUpsertRequest {
  /**
   * Existing comment id when editing a comment. Omit to create a new comment,
   * even if the same author comments on the same element again.
   */
  id?: string;
  target: PreviewCommentTarget;
  note: string;
  /**
   * Optional reply linkage. When present, this comment is a reply to another
   * comment in the same project. The server validates it in sync paths; the
   * client should not set `rootCommentId` because the backend derives it.
   */
  parentId?: string;
  /**
   * Team collaboration: comment author's workspaceMemberId. Server-set from the request
   * identity (B token → member context); clients do not supply it.
   */
  authorMemberId?: string;
}

/**
 * Team collaboration: drift-ladder write-back. The anchoring engine reports where a
 * comment resolved this render so the resolved state persists across sessions
 * (see {@link PreviewCommentAnchorState}).
 */
export interface PreviewCommentAnchorUpdateRequest {
  anchorState: PreviewCommentAnchorState;
  /** Written back on a successful (anchored/reanchored) resolve; the `lost` ghost pin renders here. */
  lastGoodPosition?: PreviewCommentPosition;
  /** Optional: refresh the anchored content version. */
  anchoredVersion?: number;
}

export interface PreviewCommentStatusRequest {
  status: PreviewCommentStatus;
}

/**
 * PATCH .../comments/:commentId/reorder request. The client computes the
 * target `sortKey` itself (a midpoint between the dragged item's new
 * neighbors, or one past the current max/min at either end) and this route
 * simply persists it for the one dragged comment — no server-side move
 * semantics, no rewrite of any other row's `sortKey`.
 */
export interface PreviewCommentReorderRequest {
  sortKey: number;
}

export interface PreviewCommentResponse {
  comment: PreviewComment;
}

export interface PreviewCommentsResponse {
  comments: PreviewComment[];
}

export interface PreviewCommentDeleteResponse extends OkResponse {}
