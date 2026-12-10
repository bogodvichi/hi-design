import type { OkResponse } from '../common.js';

export type PreviewCommentStatus =
  | 'open'
  | 'attached'
  | 'applying'
  | 'needs_review'
  | 'resolved'
  | 'failed';

export type PreviewCommentTriggerAction = 'click' | 'focus' | 'pointerover' | 'pointerenter' | 'mouseover' | 'mouseenter' | 'contextmenu' | 'keydown' | 'pointerdown' | 'drop';

const hoverDisplays = ['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table'] as const;

export interface PreviewCommentInteractionStep {
  kind: 'tab' | 'dialog' | 'details' | 'popover' | 'view';
  selector: string;
  trigger?: string;
  /** Accessible label or verified identity of a trigger observed opening this state. */
  triggerLabel?: string;
  /** Input that was observed opening or changing a layer. Omitted on legacy steps. */
  triggerAction?: PreviewCommentTriggerAction;
  /** Key chord observed opening a panel. */
  triggerKey?: string;
  /** Pointer location relative to its opener, so replay survives a resize. */
  triggerPoint?: { x: number; y: number };
  triggerPointer?: 'mouse' | 'touch' | 'pen';
  /** A disclosure whose rendered content was verified without a declared panel role. */
  observedSurface?: true;
  /** Display confirmed when an authored :hover rule showed this tooltip. */
  hoverDisplay?: typeof hoverDisplays[number];
  /** Verified receiving element for a native HTML drag. No transfer data is stored. */
  dropTarget?: { selector: string; key: string };
  /** Identifies the active content of a reused dialog, popover or view. */
  contentKey?: string;
  /** The same popover with its recorded inline child layers visible. */
  nestedContentKey?: string;
  /** A control observed closing this exact dialog. */
  dismiss?: { selector: string; label: string; contentKey: string };
  /** Same-document hash for a routed view. An empty value represents its default route. */
  routeHash?: string;
  /** Identity of the rendered main view confirmed for an outer route. */
  routePageKey?: string;
  /** Page explicitly observed before expanding a table row. */
  pager?: { selector: string; page: number };
}

export function normalizePreviewCommentInteractionSteps(input: unknown): PreviewCommentInteractionStep[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const steps: PreviewCommentInteractionStep[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') return undefined;
    const { kind, selector, trigger, triggerLabel, triggerAction, triggerKey, triggerPoint, triggerPointer, observedSurface, hoverDisplay, dropTarget,
      contentKey, nestedContentKey, routeHash, routePageKey, dismiss, pager } = item as Partial<PreviewCommentInteractionStep>;
    if (kind !== 'tab' && kind !== 'dialog' && kind !== 'details' && kind !== 'popover' && kind !== 'view') return undefined;
    if (typeof selector !== 'string' || !selector.trim() || selector.length > 1024) return undefined;
    if (trigger !== undefined && (typeof trigger !== 'string' || !trigger.trim() || trigger.length > 1024)) return undefined;
    if (triggerLabel !== undefined && (!trigger || (kind !== 'view' && kind !== 'tab' && kind !== 'dialog' && kind !== 'popover' && kind !== 'details')
      || typeof triggerLabel !== 'string' || !triggerLabel.trim() || triggerLabel.length > 160)) return undefined;
    if (triggerAction !== undefined && (!triggerLabel || (kind !== 'tab' && kind !== 'dialog' && kind !== 'popover')
      || (kind === 'tab' && triggerAction !== 'click')
      || !['click', 'focus', 'pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'contextmenu', 'keydown', 'pointerdown', 'drop'].includes(triggerAction))) return undefined;
    const passive = triggerAction && triggerAction !== 'click' && triggerAction !== 'focus';
    if (passive && !contentKey) return undefined;
    if (observedSurface !== undefined && (observedSurface !== true || kind !== 'popover' || triggerAction !== 'click' || !contentKey)) return undefined;
    if (hoverDisplay !== undefined && (kind !== 'popover' || triggerAction !== 'pointerover' || !hoverDisplays.includes(hoverDisplay))) return undefined;
    if (triggerAction === 'drop' ? kind !== 'popover' || !triggerLabel?.startsWith('drag:')
      || !dropTarget || typeof dropTarget.selector !== 'string' || !dropTarget.selector.trim() || dropTarget.selector.length > 1024
      || typeof dropTarget.key !== 'string' || !/^[0-9a-z]{1,7}$/.test(dropTarget.key)
      : dropTarget !== undefined) return undefined;
    if (triggerAction === 'keydown'
      ? typeof triggerKey !== 'string' || !/^(?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?(?:Arrow(?:Up|Down|Left|Right)|F10|[A-Z0-9/?])$/.test(triggerKey)
      : triggerKey !== undefined) return undefined;
    const pointer = passive && triggerAction !== 'keydown';
    if (triggerPoint !== undefined && (!pointer || !triggerPoint
      || ![triggerPoint.x, triggerPoint.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1))) return undefined;
    if (triggerPointer !== undefined && (!pointer || !['mouse', 'touch', 'pen'].includes(triggerPointer))) return undefined;
    if (contentKey !== undefined && ((kind !== 'dialog' && kind !== 'view' && kind !== 'popover' && kind !== 'details')
      || typeof contentKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(contentKey))) return undefined;
    const expansion = kind === 'details' && triggerLabel && /^hui-row-expand(?::[0-9a-z]{1,7})?$/.test(triggerLabel) && trigger && contentKey;
    if ((kind === 'details' && (triggerLabel || contentKey) && !expansion) || (pager !== undefined && (!expansion
      || typeof pager?.selector !== 'string' || !pager.selector.trim() || pager.selector.length > 1024
      || !Number.isSafeInteger(pager.page) || pager.page < 1))) return undefined;
    if (nestedContentKey !== undefined && (kind !== 'popover' || !triggerAction || !contentKey
      || typeof nestedContentKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(nestedContentKey))) return undefined;
    if (routeHash !== undefined && (kind !== 'view' || typeof routeHash !== 'string' || routeHash.length > 1024
      || (routeHash !== '' && !routeHash.startsWith('#/')
        && !(routeHash.startsWith('#') && contentKey && trigger && triggerLabel)) || /\s/.test(routeHash))) return undefined;
    if (routePageKey !== undefined && (kind !== 'view' || contentKey || !routeHash || Boolean(trigger) !== Boolean(triggerLabel)
      || typeof routePageKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(routePageKey))) return undefined;
    if (dismiss !== undefined && (kind !== 'dialog' || !dismiss
      || typeof dismiss.selector !== 'string' || !dismiss.selector.trim() || dismiss.selector.length > 1024
      || typeof dismiss.label !== 'string' || !dismiss.label.trim() || dismiss.label.length > 160
      || typeof dismiss.contentKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(dismiss.contentKey)
      || (contentKey && dismiss.contentKey !== contentKey))) return undefined;
    steps.push({ kind, selector, ...(trigger ? { trigger } : {}), ...(triggerLabel ? { triggerLabel } : {}),
      ...(triggerAction ? { triggerAction } : {}), ...(triggerKey ? { triggerKey } : {}),
      ...(triggerPoint ? { triggerPoint: { x: triggerPoint.x, y: triggerPoint.y } } : {}),
      ...(triggerPointer ? { triggerPointer } : {}), ...(observedSurface ? { observedSurface } : {}), ...(contentKey ? { contentKey } : {}),
      ...(hoverDisplay ? { hoverDisplay } : {}), ...(dropTarget ? { dropTarget: { selector: dropTarget.selector, key: dropTarget.key } } : {}),
      ...(nestedContentKey ? { nestedContentKey } : {}),
      ...(dismiss ? { dismiss: { selector: dismiss.selector, label: dismiss.label, contentKey: dismiss.contentKey } } : {}),
      ...(routePageKey ? { routePageKey } : {}),
      ...(pager ? { pager: { selector: pager.selector, page: pager.page } } : {}),
      ...(routeHash === undefined ? {} : { routeHash }) });
  }
  const route = steps[0];
  if (steps.slice(1).some(isOuterRoute) || (isOuterRoute(route)
    && steps.slice(1).some(step => step.routeHash && step.routeHash !== route.routeHash))) return undefined;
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

export interface PreviewCommentCollectionAnchor {
  selector: string;
  scopeKey: string;
  itemKey: string;
  itemPath: string;
  columnKey?: string;
  ambiguous?: true;
  pager?: { selector: string; page: number };
  scroll?: { selector: string; top: number; left: number };
  appliedFilters?: {
    action: { selector: string; key: string };
    choices: {
      selector: string;
      key: string;
      valueKey: string;
      optionKey: string;
      popupKey: string;
      triggerAction: 'click' | 'focus';
    }[];
  };
}

export function normalizePreviewCommentCollectionAnchor(input: unknown): PreviewCommentCollectionAnchor | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { selector, scopeKey, itemKey, itemPath, columnKey, ambiguous, pager, scroll, appliedFilters } = input as PreviewCommentCollectionAnchor;
  const validSelector = (value: unknown): value is string =>
    typeof value === 'string' && Boolean(value.trim()) && value.length <= 1024;
  const validKey = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
  const validOffset = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
  if (!validSelector(selector) || !validKey(scopeKey) || !validKey(itemKey)
    || typeof itemPath !== 'string' || itemPath.length > 1024
    || !/^(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\))*$/.test(itemPath)) return undefined;
  const action = appliedFilters?.action;
  const choices = appliedFilters?.choices;
  const validAppliedFilters = action && validSelector(action.selector) && validKey(action.key)
    && Array.isArray(choices) && choices.length >= 1 && choices.length <= 4
    && choices.every((choice) => choice && validSelector(choice.selector) && validKey(choice.key)
      && validKey(choice.valueKey) && validKey(choice.optionKey)
      && typeof choice.popupKey === 'string' && /^[0-9a-z]{1,7}$/.test(choice.popupKey)
      && (choice.triggerAction === 'click' || choice.triggerAction === 'focus'));
  return {
    selector, scopeKey, itemKey, itemPath,
    ...(validKey(columnKey) ? { columnKey } : {}),
    ...(ambiguous === true ? { ambiguous: true } : {}),
    ...(pager && validSelector(pager.selector) && Number.isSafeInteger(pager.page) && pager.page > 0
      ? { pager: { selector: pager.selector, page: pager.page } } : {}),
    ...(scroll && validSelector(scroll.selector) && validOffset(scroll.top) && validOffset(scroll.left)
      ? { scroll: { selector: scroll.selector, top: scroll.top, left: scroll.left } } : {}),
    ...(validAppliedFilters ? { appliedFilters: {
      action: { selector: action.selector, key: action.key },
      choices: choices.map(({ selector, key, valueKey, optionKey, popupKey, triggerAction }) =>
        ({ selector, key, valueKey, optionKey, popupKey, triggerAction })),
    } } : {}),
  };
}

export interface PreviewCommentNoticePresentation {
  markup: string;
  top?: number;
  /** Relative target for old anchors placed on the message inside the notice. */
  anchorPath?: string;
}

export function normalizePreviewCommentNoticePresentation(input: unknown): PreviewCommentNoticePresentation | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { markup, top, anchorPath } = input as Partial<PreviewCommentNoticePresentation>;
  if (typeof markup !== 'string' || !markup.trim() || markup.length > 12000) return undefined;
  if (top !== undefined && (!Number.isFinite(top) || Math.abs(top) > 10000)) return undefined;
  if (anchorPath !== undefined && (typeof anchorPath !== 'string' || anchorPath.length > 1024 || !anchorPath.startsWith(':scope > '))) return undefined;
  return { markup, ...(top === undefined ? {} : { top }), ...(anchorPath ? { anchorPath } : {}) };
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
  /** Inert presentation of a transient notice observed in the preview. */
  noticePresentation?: PreviewCommentNoticePresentation;
  /** Data item identity and the collection state needed to render it. */
  collectionAnchor?: PreviewCommentCollectionAnchor;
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

function sameReplayStep(previous: PreviewCommentInteractionStep, next: PreviewCommentInteractionStep | undefined): boolean {
  return Boolean(next && next.kind === previous.kind && next.selector === previous.selector
    && next.contentKey === previous.contentKey && next.trigger === previous.trigger
    && next.triggerLabel === previous.triggerLabel && next.triggerAction === previous.triggerAction
    && next.triggerKey === previous.triggerKey && next.triggerPointer === previous.triggerPointer
    && next.observedSurface === previous.observedSurface
    && next.hoverDisplay === previous.hoverDisplay
    && next.dropTarget?.selector === previous.dropTarget?.selector && next.dropTarget?.key === previous.dropTarget?.key
    && next.triggerPoint?.x === previous.triggerPoint?.x && next.triggerPoint?.y === previous.triggerPoint?.y
    && next.nestedContentKey === previous.nestedContentKey && next.routeHash === previous.routeHash
    && next.routePageKey === previous.routePageKey
    && next.pager?.selector === previous.pager?.selector && next.pager?.page === previous.pager?.page);
}

function isOuterRoute(step: PreviewCommentInteractionStep | undefined): step is PreviewCommentInteractionStep {
  return Boolean(step?.kind === 'view' && !step.contentKey && step.routeHash?.startsWith('#/')
    && ((step.trigger && step.triggerLabel) || (step.routePageKey && !step.trigger)));
}

export function mergeObservedCommentRecovery(
  position: PreviewCommentPosition,
  evidence: unknown,
): PreviewCommentPosition {
  return mergeCommentRecovery(position, evidence, false);
}

/** Read previously persisted route evidence before validating any new observation. */
export function mergeSavedCommentRecovery(position: PreviewCommentPosition, evidence: unknown): PreviewCommentPosition {
  return mergeCommentRecovery(position, evidence, true);
}

function mergeCommentRecovery(
  position: PreviewCommentPosition,
  evidence: unknown,
  fromStorage: boolean,
): PreviewCommentPosition {
  if (!evidence || typeof evidence !== 'object') return position;
  const candidate = evidence as Partial<PreviewCommentPosition>;
  const notice = fromStorage && !position.noticePresentation
    && normalizePreviewCommentNoticePresentation(candidate.noticePresentation);
  if (notice) position = { ...position, noticePresentation: notice };
  const previousSteps = position.interactionSteps ?? [];
  const steps = normalizePreviewCommentInteractionSteps(candidate.interactionSteps);
  if (steps && steps.length === previousSteps.length && steps.some((step, index) => step.dismiss && !previousSteps[index]?.dismiss)
    && previousSteps.every((step, index) => sameReplayStep(step, steps[index]))) {
    return { ...position, interactionSteps: previousSteps.map((step, index) => (
      step.dismiss || !steps[index]?.dismiss ? step : { ...step, dismiss: steps[index].dismiss }
    )) };
  }
  if (steps && steps.length === previousSteps.length) {
    const popup = previousSteps.findIndex((saved, index) => {
      const observed = steps[index];
      if (saved.hoverDisplay && saved.triggerLabel && saved.trigger === saved.selector
        && observed?.trigger && observed.trigger !== observed.selector) {
        return sameReplayStep(saved, { ...observed, trigger: saved.trigger, triggerLabel: saved.triggerLabel });
      }
      return saved.kind === 'popover' && !saved.trigger && observed?.kind === 'popover'
        && observed.trigger && observed.triggerAction === 'click' && observed.triggerLabel === '每页条数'
        && observed.selector === saved.selector && observed.contentKey && observed.contentKey === saved.contentKey;
    });
    if (popup >= 0 && previousSteps.every((step, index) => index === popup || sameReplayStep(step, steps[index]))) {
      return { ...position, interactionSteps: previousSteps.map((step, index) => index === popup ? steps[index]! : step) };
    }
  }

  const collection = position.collectionAnchor;
  const observedCollection = normalizePreviewCommentCollectionAnchor(candidate.collectionAnchor);
  const sameCollection = collection && observedCollection && !collection.ambiguous && !observedCollection.ambiguous
    && collection.selector === observedCollection.selector && collection.scopeKey === observedCollection.scopeKey
    && collection.itemKey === observedCollection.itemKey && collection.itemPath === observedCollection.itemPath
    && collection.columnKey === observedCollection.columnKey;

  const route = steps?.[0];
  const savedRoute = previousSteps[0];
  if (!previousSteps.length && !collection && !observedCollection && !position.contentPoint
    && steps?.length === 1 && route?.kind === 'view' && route.contentKey
    && route.trigger && route.triggerLabel && route.routeHash === undefined) {
    return { ...position, interactionSteps: steps };
  }
  if (isOuterRoute(route) && steps) {
    if (isOuterRoute(savedRoute)) {
      const { routePageKey: savedKey, ...savedEntry } = savedRoute;
      const { routePageKey: observedKey, ...observedEntry } = route;
      if (!sameReplayStep(savedEntry, observedEntry) || (savedKey && observedKey && savedKey !== observedKey)) return position;
      const confirmedRoute = !savedKey && observedKey ? route : savedRoute;
      const base = { ...position, interactionSteps: previousSteps.slice(1) };
      const inner = mergeCommentRecovery(base, { ...candidate, interactionSteps: steps.slice(1) }, fromStorage);
      return inner === base && confirmedRoute === savedRoute ? position
        : { ...inner, interactionSteps: [confirmedRoute, ...(inner.interactionSteps ?? [])] };
    }
    if (previousSteps.some(isOuterRoute)) return position;
    const knownRoutes = new Set(previousSteps.map(step => step.routeHash).filter(hash => hash?.startsWith('#/')));
    if (knownRoutes.size ? knownRoutes.size !== 1 || !knownRoutes.has(route.routeHash) : !fromStorage) return position;
    const inner = mergeCommentRecovery(position, { ...candidate, interactionSteps: steps.slice(1) }, fromStorage);
    const innerSteps = inner.interactionSteps ?? [];
    const savedLayer = !collection && innerSteps.some(step =>
      (step.kind === 'dialog' || step.kind === 'popover') && step.triggerLabel && step.triggerAction);
    // A separately verified legacy shell can have no inner steps or collection.
    // Read its persisted recovery without accepting new route guesses from a write-back.
    const savedDirectTarget = fromStorage && knownRoutes.size === 0 && previousSteps.length === 0 && !collection
      && route.routePageKey && !route.trigger;
    if ((sameCollection || savedLayer || savedDirectTarget) && steps.length === innerSteps.length + 1
      && innerSteps.every((step, index) => sameReplayStep(step, steps[index + 1]))) {
      return { ...inner, interactionSteps: [route, ...innerSteps] };
    }
  }

  const last = steps?.at(-1);
  if (steps && steps.length === previousSteps.length + 1 && last
    && (last.hoverDisplay || last.dropTarget)
    && !previousSteps.some(step => step.selector === last.selector)
    && previousSteps.every((step, index) => sameReplayStep(step, steps[index]))) {
    return { ...position, interactionSteps: steps };
  }
  if (!sameCollection) return position;
  if (steps?.length === previousSteps.length + 1 && !previousSteps.some(step => step.kind === 'details' && step.triggerLabel)
    && last?.kind === 'details' && (last.triggerLabel?.startsWith('hui-row-expand:') || (fromStorage && last.triggerLabel === 'hui-row-expand'))
    && previousSteps.every((step, index) => sameReplayStep(step, steps[index]))) {
    return { ...position, interactionSteps: steps };
  }
  if (steps?.length === previousSteps.length) {
    const index = previousSteps.findIndex((step, i) => {
      const next = steps[i]!;
      const { pager, ...withoutPager } = next;
      if (step.kind === 'details' && step.triggerLabel?.startsWith('hui-row-expand:')
        && !step.pager && pager && sameReplayStep(step, withoutPager)) return true;
      return step.kind === 'details' && step.triggerLabel === 'hui-row-expand' && next?.triggerLabel?.startsWith('hui-row-expand:')
        && sameReplayStep(step, { ...next, trigger: step.trigger!, triggerLabel: step.triggerLabel });
    });
    if (index >= 0 && previousSteps.every((step, i) => i === index || sameReplayStep(step, steps[i]))) {
      return { ...position, interactionSteps: steps };
    }
  }
  const pager = collection.pager ?? observedCollection.pager;
  if (pager && !collection.pager && previousSteps.length === (steps?.length ?? 0)
    && previousSteps.every((step, index) => sameReplayStep(step, steps?.[index]))) {
    return { ...position, collectionAnchor: { ...collection, pager } };
  }

  if (!steps || steps.length !== Math.max(1, previousSteps.length)) return position;
  const viewIndex = previousSteps.length ? previousSteps.findIndex((saved, index) => !sameReplayStep(saved, steps[index])) : 0;
  const saved = previousSteps[viewIndex];
  const observed = steps[viewIndex];
  if (observed?.kind !== 'view' || !observed.trigger || !observed.triggerLabel || !observed.contentKey
    || !previousSteps.every((step, index) => index === viewIndex || sameReplayStep(step, steps[index]))) return position;
  if (saved ? saved.kind !== 'view' || saved.trigger || observed.selector !== saved.selector
    || observed.contentKey !== saved.contentKey || (saved.routeHash !== undefined && observed.routeHash !== saved.routeHash)
    : !observed.triggerLabel.startsWith('ability:')) return position;

  const updated = previousSteps.slice();
  updated[viewIndex] = saved ? { ...saved, trigger: observed.trigger, triggerLabel: observed.triggerLabel,
    ...(observed.routeHash === undefined ? {} : { routeHash: observed.routeHash }) } : observed;
  return {
    ...position,
    interactionSteps: updated,
    collectionAnchor: { ...collection, ...(pager ? { pager } : {}) },
  };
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
