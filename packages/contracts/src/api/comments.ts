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
  /** Identity of a hidden layer observed moving from its original container. */
  portalOrigin?: { selector: string; key: string };
  /** Layer identity independent of its mutable body. */
  surfaceKey?: string;
  /** The visible layer was identified, but its opener was not. */
  missingEntry?: true;
  /** Collection and item containing the observed opener. */
  triggerRow?: { scopeKey: string; itemKey: string; selector?: string; schemaKey?: string; tabId?: string; pager?: { selector: string; page: number } };
  /** Version of the trusted adapter that observed this row opening this surface. */
  confirmationAdapter?: string;
  /** A trusted Tab transition replaced a collection rendered outside its panel. */
  sharedCollectionTab?: true;
  /** Stable identity of a preview-managed row confirmation, scoped to this document. */
  managedConfirmation?: {
    adapter: 'native-confirmation-v1';
    viewKey: string;
    tableKey: string;
    actionKey: string;
    dialogKey: string;
  };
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
      portalOrigin, surfaceKey, missingEntry, triggerRow, confirmationAdapter, sharedCollectionTab, managedConfirmation, contentKey, nestedContentKey, routeHash, routePageKey, dismiss, pager } = item as Partial<PreviewCommentInteractionStep>;
    if (kind !== 'tab' && kind !== 'dialog' && kind !== 'details' && kind !== 'popover' && kind !== 'view') return undefined;
    if (typeof selector !== 'string' || !selector.trim() || selector.length > 1024) return undefined;
    if (trigger !== undefined && (typeof trigger !== 'string' || !trigger.trim() || trigger.length > 1024)) return undefined;
    if (triggerLabel !== undefined && (!trigger || (kind !== 'view' && kind !== 'tab' && kind !== 'dialog' && kind !== 'popover' && kind !== 'details')
      || typeof triggerLabel !== 'string' || !triggerLabel.trim() || triggerLabel.length > 160)) return undefined;
    if (triggerAction !== undefined && (!triggerLabel || (kind !== 'tab' && kind !== 'dialog' && kind !== 'popover')
      || (kind === 'tab' && triggerAction !== 'click')
      || !['click', 'focus', 'pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'contextmenu', 'keydown', 'pointerdown', 'drop'].includes(triggerAction))) return undefined;
    if (sharedCollectionTab !== undefined && (sharedCollectionTab !== true || kind !== 'tab' || triggerAction !== 'click')) return undefined;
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
    if (portalOrigin !== undefined && ((kind !== 'dialog' && kind !== 'popover') || !triggerAction
      || typeof portalOrigin?.selector !== 'string' || !portalOrigin.selector.trim() || portalOrigin.selector.length > 1024
      || typeof portalOrigin.key !== 'string' || !/^[0-9a-z]{1,7}$/.test(portalOrigin.key))) return undefined;
    const isLayer = kind === 'dialog' || kind === 'popover';
    if (surfaceKey !== undefined && (!isLayer || typeof surfaceKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(surfaceKey))) return undefined;
    if (missingEntry !== undefined && (missingEntry !== true || !isLayer || !surfaceKey || trigger || triggerAction)) return undefined;
    if (triggerRow !== undefined && (kind !== 'dialog' || triggerAction !== 'click' || !triggerRow
      || ![triggerRow.scopeKey, triggerRow.itemKey, ...(triggerRow.schemaKey === undefined ? [] : [triggerRow.schemaKey])]
        .every(value => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value))
      || (triggerRow.tabId !== undefined && (!triggerRow.schemaKey || typeof triggerRow.tabId !== 'string'
        || !/^[a-zA-Z0-9_-]{1,120}$/.test(triggerRow.tabId)))
      || (triggerRow.selector !== undefined && (typeof triggerRow.selector !== 'string' || !triggerRow.selector.trim() || triggerRow.selector.length > 1024))
      || (triggerRow.pager !== undefined && (!triggerRow.selector || typeof triggerRow.pager?.selector !== 'string'
        || !triggerRow.pager.selector.trim() || triggerRow.pager.selector.length > 1024
        || !Number.isSafeInteger(triggerRow.pager.page) || triggerRow.pager.page < 1)))) return undefined;
    if (contentKey !== undefined && ((kind !== 'dialog' && kind !== 'view' && kind !== 'popover' && kind !== 'details')
      || typeof contentKey !== 'string' || !/^[0-9a-z]{1,7}$/.test(contentKey))) return undefined;
    if (confirmationAdapter !== undefined && (!triggerRow?.schemaKey || !surfaceKey
      || typeof confirmationAdapter !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(confirmationAdapter))) return undefined;
    if (managedConfirmation !== undefined && (!managedConfirmation || kind !== 'dialog' || triggerAction !== 'click'
      || !triggerRow?.schemaKey || triggerRow.tabId || confirmationAdapter || !surfaceKey
      || managedConfirmation.adapter !== 'native-confirmation-v1'
      || ![managedConfirmation.viewKey, managedConfirmation.tableKey, managedConfirmation.actionKey, managedConfirmation.dialogKey]
        .every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value)))) return undefined;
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
      ...(portalOrigin ? { portalOrigin: { selector: portalOrigin.selector, key: portalOrigin.key } } : {}),
      ...(surfaceKey ? { surfaceKey } : {}), ...(missingEntry ? { missingEntry } : {}),
      ...(confirmationAdapter ? { confirmationAdapter } : {}),
      ...(sharedCollectionTab ? { sharedCollectionTab } : {}),
      ...(managedConfirmation ? { managedConfirmation: { adapter: managedConfirmation.adapter, viewKey: managedConfirmation.viewKey,
        tableKey: managedConfirmation.tableKey, actionKey: managedConfirmation.actionKey, dialogKey: managedConfirmation.dialogKey } } : {}),
      ...(triggerRow ? { triggerRow: { scopeKey: triggerRow.scopeKey, itemKey: triggerRow.itemKey,
        ...(triggerRow.selector ? { selector: triggerRow.selector } : {}),
        ...(triggerRow.schemaKey ? { schemaKey: triggerRow.schemaKey } : {}),
        ...(triggerRow.tabId ? { tabId: triggerRow.tabId } : {}),
        ...(triggerRow.pager ? { pager: { selector: triggerRow.pager.selector, page: triggerRow.pager.page } } : {}) } } : {}),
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

// Validate records already written by clients that stored interaction steps.
function isOuterRoute(step: PreviewCommentInteractionStep | undefined): step is PreviewCommentInteractionStep {
  return Boolean(step?.kind === 'view' && !step.contentKey && step.routeHash?.startsWith('#/')
    && ((step.trigger && step.triggerLabel) || (step.routePageKey && !step.trigger)));
}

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

export interface PreviewCommentRegion {
  tag: 'section' | 'article' | 'div';
  heading: string;
  x: number;
  y: number;
}

function normalizeCommentRegion(value: unknown): PreviewCommentRegion | undefined {
  const region = value as PreviewCommentRegion;
  if (!region || !['section', 'article', 'div'].includes(region.tag)
    || typeof region.heading !== 'string' || !region.heading.trim() || region.heading.length > 160) return;
  const point = referenceOffset(region);
  return point && { tag: region.tag, heading: region.heading, ...point };
}

export function normalizePreviewCommentContentPoint(input: unknown): PreviewCommentPosition['contentPoint'] {
  if (!input || typeof input !== 'object') return undefined;
  const { x, y, containerSelector, documentPoint, viewportWidth, viewportHeight, flowAnchor, region, unverified } =
    input as NonNullable<PreviewCommentPosition['contentPoint']>;
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
  if (!valid(x) || !valid(y)) return undefined;
  if (containerSelector !== undefined && (typeof containerSelector !== 'string'
    || !containerSelector.trim() || containerSelector.length > 1024)) return undefined;
  const area = normalizeCommentRegion(region);
  const documentX = documentPoint?.x;
  const documentY = documentPoint?.y;
  return {
    x, y,
    ...(containerSelector ? { containerSelector } : {}),
    ...(area ? { region: area } : unverified === true || region ? { unverified: true as const } : {}),
    ...(valid(documentX) && valid(documentY) ? { documentPoint: { x: documentX, y: documentY } } : {}),
    ...(valid(viewportWidth) && viewportWidth > 0 ? { viewportWidth } : {}),
    ...(valid(viewportHeight) && viewportHeight > 0 ? { viewportHeight } : {}),
    ...(containerSelector && flowAnchor && typeof flowAnchor.selector === 'string'
      && flowAnchor.selector.trim() && flowAnchor.selector.length <= 1024
      && valid(flowAnchor.y) && valid(flowAnchor.height) && flowAnchor.height > 0
      ? { flowAnchor: { selector: flowAnchor.selector, y: flowAnchor.y, height: flowAnchor.height } } : {}),
  };
}

export type PreviewCommentViewContext = { verified: false } | {
  verified: true;
  groupKey: string;
  viewKey: string;
  source: 'panel' | 'dataBinding' | 'observedTransition';
  /** Committed business row identities, for previews without a data-binding marker. */
  bindingKey?: string;
};

export interface PreviewCommentCollectionAnchor {
  selector: string;
  scopeKey: string;
  itemKey: string;
  itemPath: string;
  schemaKey?: string;
  columnKey?: string;
  viewContext?: PreviewCommentViewContext;
  ambiguous?: true;
  pager?: { selector: string; page: number };
  scroll?: { selector: string; top: number; left: number };
  appliedFilters?: {
    action: { selector: string; key: string };
    observed?: { version: 1; scopeKey: string; itemKey: string; columnKey?: string; page?: number; fingerprint: string };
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
  const { selector, scopeKey, itemKey, itemPath, schemaKey, columnKey, viewContext, ambiguous, pager, scroll, appliedFilters } = input as PreviewCommentCollectionAnchor;
  const validSelector = (value: unknown): value is string =>
    typeof value === 'string' && Boolean(value.trim()) && value.length <= 1024;
  const validKey = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
  const validViewKey = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
  const normalizedView: PreviewCommentViewContext | undefined = viewContext === undefined ? undefined
    : viewContext?.verified === true && validViewKey(viewContext.groupKey) && validViewKey(viewContext.viewKey)
      && (viewContext.source === 'panel' || viewContext.source === 'dataBinding'
        || (viewContext.source === 'observedTransition' && validKey(viewContext.bindingKey)))
      ? { verified: true, groupKey: viewContext.groupKey, viewKey: viewContext.viewKey, source: viewContext.source,
          ...(viewContext.source === 'observedTransition' ? { bindingKey: viewContext.bindingKey } : {}) }
      : { verified: false };
  const validOffset = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
  if (!validSelector(selector) || !validKey(scopeKey) || !validKey(itemKey)
    || typeof itemPath !== 'string' || itemPath.length > 1024
    || !/^(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\))*$/.test(itemPath)) return undefined;
  const action = appliedFilters?.action;
  const choices = appliedFilters?.choices;
  const observed = appliedFilters?.observed;
  const validObservation = observed?.version === 1 && observed.scopeKey === scopeKey && observed.itemKey === itemKey
    && observed.columnKey === columnKey && observed.page === pager?.page && validKey(observed.fingerprint);
  const validAppliedFilters = action && validSelector(action.selector) && validKey(action.key)
    && Array.isArray(choices) && choices.length >= 1 && choices.length <= 4
    && choices.every((choice) => choice && validSelector(choice.selector) && validKey(choice.key)
      && validKey(choice.valueKey) && validKey(choice.optionKey)
      && typeof choice.popupKey === 'string' && /^[0-9a-z]{1,7}$/.test(choice.popupKey)
      && (choice.triggerAction === 'click' || choice.triggerAction === 'focus'));
  return {
    selector, scopeKey, itemKey, itemPath,
    ...(validKey(schemaKey) ? { schemaKey } : {}),
    ...(validKey(columnKey) ? { columnKey } : {}),
    ...(normalizedView ? { viewContext: normalizedView } : {}),
    ...(ambiguous === true ? { ambiguous: true } : {}),
    ...(pager && validSelector(pager.selector) && Number.isSafeInteger(pager.page) && pager.page > 0
      ? { pager: { selector: pager.selector, page: pager.page } } : {}),
    ...(scroll && validSelector(scroll.selector) && validOffset(scroll.top) && validOffset(scroll.left)
      ? { scroll: { selector: scroll.selector, top: scroll.top, left: scroll.left } } : {}),
    ...(validAppliedFilters ? { appliedFilters: {
      action: { selector: action.selector, key: action.key },
      ...(validObservation ? { observed: {
        version: 1, scopeKey, itemKey, fingerprint: observed.fingerprint,
        ...(validKey(columnKey) ? { columnKey } : {}),
        ...(pager ? { page: pager.page } : {}),
      } } : {}),
      choices: choices.map(({ selector, key, valueKey, optionKey, popupKey, triggerAction }) =>
        ({ selector, key, valueKey, optionKey, popupKey, triggerAction })),
    } } : {}),
  };
}

export interface PreviewCommentNoticePresentation {
  markup: string;
  top?: number;
  feedbackKind?: 'success' | 'error' | 'warning' | 'info';
  placement?: { containerKey?: string; stackIndex: number; x: number; y: number };
  geometry?: { width: number; height: number };
  /** Relative target for old anchors placed on the message inside the notice. */
  anchorPath?: string;
}

export function normalizePreviewCommentNoticePresentation(input: unknown): PreviewCommentNoticePresentation | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { markup, top, anchorPath, feedbackKind, placement, geometry } = input as Partial<PreviewCommentNoticePresentation>;
  if (typeof markup !== 'string' || !markup.trim() || markup.length > 12000) return undefined;
  if (top !== undefined && (!Number.isFinite(top) || Math.abs(top) > 10000)) return undefined;
  if (anchorPath !== undefined && (typeof anchorPath !== 'string' || anchorPath.length > 1024 || !anchorPath.startsWith(':scope > '))) return undefined;
  return { markup, ...(top === undefined ? {} : { top }), ...(anchorPath ? { anchorPath } : {}),
    ...(feedbackKind && ['success', 'error', 'warning', 'info'].includes(feedbackKind) ? { feedbackKind } : {}),
    ...(placement && [placement.x, placement.y].every(value => Number.isFinite(value) && Math.abs(value) <= 10000)
      && Number.isInteger(placement.stackIndex) && placement.stackIndex >= 0 && placement.stackIndex <= 100
      ? { placement: { x: placement.x, y: placement.y, stackIndex: placement.stackIndex,
        ...(validMarkerKey(placement.containerKey) ? { containerKey: placement.containerKey } : {}) } } : {}),
    ...(geometry && [geometry.width, geometry.height].every(value => Number.isFinite(value) && value > 0 && value <= 10000)
      ? { geometry: { width: geometry.width, height: geometry.height } } : {}),
  };
}

const commentAnchorKinds = ['element', 'control', 'row', 'field', 'text'] as const;
const commentIdentityAttributes = [
  'id', 'data-od-id', 'data-screen-label', 'data-testid', 'data-key', 'data-id',
  'data-section', 'data-category', 'name', 'aria-label', 'role', 'type',
] as const;

export interface PreviewCommentIdentity {
  tag: string;
  attributes: Partial<Record<(typeof commentIdentityAttributes)[number], string>>;
  quote?: string;
  scopeRoot?: true;
  classes?: string[];
  unverified?: true;
  owner?: { tag: string; attribute: (typeof commentIdentityAttributes)[number]; value: string };
}

export function normalizePreviewCommentIdentity(input: unknown): Pick<PreviewCommentPosition, 'schemaVersion' | 'anchorKind' | 'identity'> {
  if (!input || typeof input !== 'object') return {};
  const { schemaVersion, anchorKind, identity } = input as PreviewCommentPosition;
  // Preserve versioned records even if their identity cannot be decoded here.
  const version = schemaVersion === undefined ? {} : { schemaVersion: Number.isSafeInteger(schemaVersion) ? schemaVersion : 0 };
  if (!anchorKind || !commentAnchorKinds.includes(anchorKind) || !identity
    || typeof identity.tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(identity.tag)
    || !identity.attributes || typeof identity.attributes !== 'object') return version;
  const attributes: PreviewCommentIdentity['attributes'] = {};
  for (const name of commentIdentityAttributes) {
    const value = identity.attributes[name];
    if (typeof value === 'string' && value.length > 0 && value.length <= 240) attributes[name] = value;
  }
  const quote = identity.quote;
  if (anchorKind === 'text' && (typeof quote !== 'string' || !quote.trim() || quote.length > 512)) return version;
  const owner = identity.owner;
  const classes = identity.classes;
  return { ...version, anchorKind, identity: { tag: identity.tag, attributes,
    ...(anchorKind === 'text' && typeof quote === 'string' ? { quote } : {}),
    ...(identity.scopeRoot === true ? { scopeRoot: true } : {}),
    ...(identity.unverified === true ? { unverified: true } : {}),
    ...(Array.isArray(classes) && classes.length >= 1 && classes.length <= 8
      && classes.every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)) ? { classes: [...classes] } : {}),
    ...(owner && typeof owner.tag === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(owner.tag)
      && commentIdentityAttributes.includes(owner.attribute)
      && typeof owner.value === 'string' && owner.value.length > 0 && owner.value.length <= 240
      ? { owner: { tag: owner.tag, attribute: owner.attribute, value: owner.value } } : {}),
  } };
}

export const PREVIEW_COMMENT_MARKER_KEY = /^[a-zA-Z0-9_:.~-]{1,180}$/;
export type PreviewCommentLocationKind = 'exact' | 'historical' | 'reference' | 'text';
type EvidenceFailure = 'entryAmbiguous' | 'ownerAmbiguous' | 'targetInsufficient' | 'missingEntry' | 'invalidEvidence';
export type PreviewCommentLocationReason = EvidenceFailure | 'targetRemoved' | 'markerConflict' | 'blockedByOverlay' | 'notVisible' | 'stateMismatch' | 'renderTimeout';

const anchorSemanticKeys = ['tabGroupKey', 'tabKey', 'tableKey', 'rowKey', 'colKey', 'fieldKey'] as const;
export type PreviewCommentSemantics = Partial<Record<(typeof anchorSemanticKeys)[number], string>>;

export interface PreviewCommentPresentation {
  entry: string;
  pageKey?: string;
  tabKey?: string;
  expectedOverlay?: string;
  /** Ordered, target-specific display or query state values. */
  dependencies?: Array<{ key: string; value: string | number | boolean }>;
}

const fingerprintAttributes = ['id', 'data-od-page-id', 'data-comment-key', 'data-testid', 'data-key', 'data-row-key', 'data-device-id',
  'data-comment-row-key', 'data-record-id', 'data-item-id', 'data-id', 'data-uuid', 'data-row-id',
  'data-resource-id', 'data-order-id', 'data-product-id', 'data-user-id', 'name', 'aria-label'] as const;

export interface PreviewCommentFingerprint {
  /** Surrounding captions and paired description fields, independent of column grouping. */
  detailHash?: string;
  resourceHash?: string;
  childTags?: string;
  selector: string;
  tag: string;
  placeholder?: string;
  label?: string;
  key?: { attribute: typeof fingerprintAttributes[number]; value: string };
  attributes?: Partial<Record<typeof fingerprintAttributes[number] | 'type' | 'role', string>>;
  textHash?: string;
  text?: string;
}

type CommentScope = Pick<PreviewCommentFingerprint, 'selector' | 'tag' | 'key'>;

interface PreviewCommentOwner {
  root: CommentScope;
  parentKeys?: string[];
  itemKey?: string;
  itemSelf?: true;
  record?: {
    key: string; tag: string; list: CommentScope; link: 'controls' | 'text'; detailKey?: true;
    /** Ancestors of the selection and the controlled region can belong to separate records. */
    listKeys?: string[];
    detailKeys?: string[];
  };
}

interface PreviewCommentChoice {
  scope?: CommentScope;
  kind: 'radio' | 'filter';
  group: string;
  value: string;
  options: string[];
}

export interface PreviewCommentReference {
  /** The authored active page and URL fragment at creation. */
  view: { pageId?: string; hash: string; route?: string; tabs?: string[]; choices?: PreviewCommentChoice[] };
  fingerprint?: PreviewCommentFingerprint;
  /** The view can be restored even when its controls have no distinct identity. */
  unresolved?: {
    sourceRevision: string;
    owner?: PreviewCommentOwner;
    display?: PreviewCommentArtifactAnchor['display'];
    reason?: EvidenceFailure;
    candidate?: PreviewCommentArtifactAnchor['display'];
  };
  ancestorChain: Array<{ identity: PreviewCommentFingerprint; anchorOffset: { x: number; y: number } }>;
  viewportOffset: { x: number; y: number };
}

type PreviewCommentDisplayView = PreviewCommentReference['view'] & { route?: string; landmark?: string };

export interface PreviewCommentTableRow {
  /** The unique label of a vertical description field, never a paged record. */
  detailField?: string;
  cells: string[];
  header?: string;
  /** The cells describe a column header tier, independent of rows and pagination. */
  headerRow?: true;
  column: number;
  /** The target belongs to the keyed row's expansion, not the toggle cell. */
  expanded?: true;
  tableKey?: string;
  nativeTable?: PreviewCommentFingerprint;
  key?: { property: string; value: string };
  columnKey?: string;
  category?: { label: string; key: string };
  page?: number;
}

export interface PreviewCommentDisplayStep {
  kind: 'view' | 'menu' | 'dialog' | 'popover';
  /** A single opener both navigates from this view and displays the layer. */
  fromView?: PreviewCommentDisplayView;
  form?: PreviewCommentFingerprint;
  action: 'click' | 'dblclick' | 'contextmenu' | 'pointerdown' | 'hover' | 'focus' | 'ArrowDown' | 'ArrowRight' | 'Enter' | ' ';
  trigger: PreviewCommentFingerprint;
  /** A visible button opened this dialog and became transparent after pointer exit. */
  hoverOwnerHash?: string;
  /** Record path from this popup to its next opener or final target. */
  contentKeys?: string[];
  contentOwner?: PreviewCommentOwner;
  contentChoices?: PreviewCommentChoice[];
  owner?: PreviewCommentFingerprint;
  table?: { sourceRevision: string; row: PreviewCommentTableRow; scope?: CommentScope };
  ownerRegion?: 'main' | 'left' | 'right';
  container?: PreviewCommentFingerprint;
  view?: PreviewCommentDisplayView;
}

/** Platform-captured evidence. The revision identifies the HTML seen at the click. */
export interface PreviewCommentArtifactAnchor {
  /** Non-tabular description. The containing region supplies the paired field digest. */
  detail?: { field: string; part: 'label' | 'value'; self: boolean };
  objectView?: { trigger: PreviewCommentFingerprint; caption: PreviewCommentFingerprint };
  owner?: PreviewCommentOwner;
  sourceRevision: string;
  target: PreviewCommentFingerprint;
  imageRevision?: string;
  scope?: PreviewCommentFingerprint;
  sourceMarked?: true;
  display?: {
    version?: 1;
    steps: PreviewCommentDisplayStep[];
    view: PreviewCommentDisplayView;
    optionValue?: string;
  };
  row?: PreviewCommentTableRow;
  view: PreviewCommentReference['view'];
}

export const PREVIEW_COMMENT_EVIDENCE_ATTRIBUTE = 'data-od-comment-evidence';
const commentEvidenceStart = `\n<script type="application/json" ${PREVIEW_COMMENT_EVIDENCE_ATTRIBUTE}>`;
const commentEvidenceEnd = '</script>\n';

/** Reads evidence written into the artifact by older preview clients. */
export function splitPreviewCommentEvidence(html: string): {
  source: string;
  anchors: Record<string, PreviewCommentArtifactAnchor>;
} {
  const start = html.lastIndexOf(commentEvidenceStart);
  if (start >= 0 && html.endsWith(commentEvidenceEnd)) {
    try {
      const data = JSON.parse(html.slice(start + commentEvidenceStart.length, -commentEvidenceEnd.length));
      if (data.version === 1 && data.anchors && typeof data.anchors === 'object' && !Array.isArray(data.anchors)) {
        const anchors = Object.fromEntries(Object.entries(data.anchors).flatMap(([id, value]) => {
          const evidence = normalizePreviewCommentArtifactAnchor(value);
          return /^auto_[0-9a-f]{16}$/.test(id) && evidence ? [[id, evidence]] : [];
        }));
        return { source: html.slice(0, start), anchors };
      }
    } catch {
      // An invalid block is part of the original source.
    }
  }
  return { source: html, anchors: {} };
}

export function previewCommentSourceRevision(source: string, beforePresentationEdits = false): string {
  // Older clients wrote automatic markers into the source without changing its revision.
  source = source.replace(/ data-comment-anchor="auto_[0-9a-f]{16}"/g, '');
  // The editor stores runtime copy separately from the application. Only
  // recognize the generated applier, never an arbitrary script with its id.
  if (beforePresentationEdits && source.includes('od-manual-edit-runtime-overrides')) {
    // Runtime typography edits are stored separately from the page code. Only
    // recognize the editor's serialized rules, never an arbitrary stylesheet.
    source = source.replace(/<style data-od-manual-edit-runtime-overrides="">([^<]*)<\/style>/,
      (block, css: string) => {
        if (!css.endsWith('\n}\n')) return block;
        const rules = css.slice(0, -3).split('\n}\n');
        const selector = /^(?:body(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\))+|\[data-od-id="[a-zA-Z0-9_.:-]+"\]) \{$/;
        const property = /^  (?:font-family|font-size|font-weight|color|text-align|line-height|letter-spacing|background-color): [^;{}<>]+ !important;$/;
        return rules.every(rule => {
          const [target, ...lines] = rule.split('\n');
          return !!target && selector.test(target) && lines.length > 0 && lines.every(line => property.test(line));
        }) ? '' : block;
      });
    const data = /<script id="od-manual-edit-runtime-overrides" type="application\/json">([\s\S]*?)<\/script>/.exec(source);
    const apply = /<script id="od-manual-edit-runtime-apply">[\s\S]*?<\/script>/.exec(source);
    if (data && apply) {
      try {
        const edits = JSON.parse(data[1]!);
        const presentation = Object.keys(edits).every(key => key === 'text' || key === 'html')
          && Object.values(edits.html ?? {}).every(value => typeof value === 'string'
            && !/<(?!\/?(?:h[1-6]|p|span|div|strong|em|b|i|small|svg|path|g|circle|rect|br)\b)|\s(?:on\w+|href|src|role|tabindex|data-[\w-]+)\s*=/i.test(value));
        // The editor inlines two helpers with Function.toString(). Different
        // bundlers preserve different quoting and indentation in those helpers.
        if (presentation && ['5192:efb01731', '5145:28df7e3d'].includes(previewCommentSourceRevision(apply[0]))) {
          source = source.replace(data[0], '').replace(apply[0], '');
        }
      } catch {
        // Malformed editor metadata remains part of the source.
      }
    }
  }
  return previewCommentRevisionDigest(source);
}

// Shared with sandboxed frames, which hash the file before injecting the preview base.
export function previewCommentRevisionDigest(source: string): string {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  }
  return `${source.length}:${(hash >>> 0).toString(16)}`;
}

function validMarkerKey(value: unknown): value is string {
  return typeof value === 'string' && PREVIEW_COMMENT_MARKER_KEY.test(value);
}

function normalizeCommentFingerprint(input: unknown): PreviewCommentFingerprint | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { selector, tag, key, text, placeholder, label, attributes, textHash, detailHash, childTags, resourceHash } = input as PreviewCommentFingerprint;
  if (childTags !== undefined && (typeof childTags !== 'string' || childTags.length > 256
    || !/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/.test(childTags))) return;
  if (typeof selector !== 'string' || !selector || selector.length > 1024
    || typeof tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(tag)) return undefined;
  const stableKey = key && fingerprintAttributes.includes(key.attribute)
    && typeof key.value === 'string' && key.value.length > 0 && key.value.length <= 180 ? key : undefined;
  if (key !== undefined && !stableKey) return;
  if (attributes !== undefined && (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)
    || !Object.entries(attributes).every(([name, value]) => (name === 'type' || name === 'role'
      || fingerprintAttributes.some(attribute => attribute === name))
      && typeof value === 'string' && value.length > 0 && value.length <= 180))) return;
  if (detailHash !== undefined && (typeof detailHash !== 'string' || !/^[0-9a-f]{16}$/.test(detailHash) || !text)) return;
  if (textHash !== undefined && (typeof textHash !== 'string' || !/^[0-9a-f]{16}$/.test(textHash) || text?.length !== 160)) return;
  if (label !== undefined && (typeof label !== 'string' || !label.trim() || label.length > 160)) return;
  if (text !== undefined && (typeof text !== 'string' || text.length > 160)) return;
  if (placeholder !== undefined && (!['input', 'textarea'].includes(tag)
    || typeof placeholder !== 'string' || !placeholder.trim() || placeholder.length > 160)) return;
  if (resourceHash !== undefined && (typeof resourceHash !== 'string' || !/^[0-9a-f]{16}$/.test(resourceHash))) return;
  if (!stableKey && !text?.trim() && !placeholder && !label && !resourceHash) return;
  return { selector, tag, ...(resourceHash ? { resourceHash } : {}), ...(childTags ? { childTags } : {}), ...(stableKey ? { key: { attribute: stableKey.attribute, value: stableKey.value } } : {}),
    ...(attributes ? { attributes: { ...attributes } } : {}), ...(textHash ? { textHash } : {}), ...(detailHash ? { detailHash } : {}),
    ...(text?.trim() ? { text } : {}), ...(placeholder ? { placeholder } : {}), ...(label ? { label } : {}) };
}

function normalizeScope(input: CommentScope | undefined): CommentScope | undefined {
  if (!input || typeof input.selector !== 'string' || !input.selector || input.selector.length > 1024
    || typeof input.tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(input.tag)) return;
  const key = normalizeCommentFingerprint(input)?.key;
  if (input.key !== undefined && !key) return;
  return { selector: input.selector, tag: input.tag, ...(key ? { key: { attribute: key.attribute, value: key.value } } : {}) };
}

function normalizeOwner(input: PreviewCommentOwner | undefined): PreviewCommentOwner | undefined {
  const root = normalizeScope(input?.root);
  if (!input || !root) return;
  const { parentKeys, itemKey, itemSelf, record } = input;
  if (itemSelf !== undefined && (itemSelf !== true || itemKey === undefined)) return;
  const valid = (value: unknown) => typeof value === 'string' && value.length <= 210 && value.trim();
  if (itemKey !== undefined && !valid(itemKey)) return;
  if (parentKeys !== undefined && (!itemKey || !Array.isArray(parentKeys)
    || parentKeys.length > 24 || !parentKeys.every(valid))) return;
  const owner: PreviewCommentOwner = { root, ...(parentKeys ? { parentKeys: [...parentKeys] } : {}),
    ...(itemKey ? { itemKey } : {}), ...(itemSelf ? { itemSelf } : {}) };
  if (record === undefined) return owner;
  const list = normalizeScope(record?.list);
  if (!list || !valid(record.key) || typeof record.tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(record.tag)
    || (record.detailKey !== undefined && (record.detailKey !== true || record.link !== 'controls'))
    || (record.link !== 'controls' && record.link !== 'text')) return;
  for (const path of [record.listKeys, record.detailKeys]) {
    if (path !== undefined && (!Array.isArray(path) || path.length > 25 || !path.every(valid))) return;
  }
  return { ...owner, record: { key: record.key, tag: record.tag, list, link: record.link, ...(record.detailKey ? { detailKey: true } : {}),
    ...(record.listKeys ? { listKeys: [...record.listKeys] } : {}), ...(record.detailKeys ? { detailKeys: [...record.detailKeys] } : {}) } };
}

function normalizeChoices(input: unknown): PreviewCommentChoice[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > 8) return;
  const valid = (value: unknown) => typeof value === 'string' && value.trim() && value.length < 160;
  const choices: PreviewCommentChoice[] = [];
  for (const item of input) {
    const scope = normalizeScope(item?.scope);
    if (!item || (item.kind !== 'filter' && item.kind !== 'radio') || !valid(item.group)
      || (item.scope !== undefined && !scope)
      || !Array.isArray(item.options) || item.options.length < 2 || item.options.length > 32
      || !item.options.every(valid) || !item.options.includes(item.value)
      || new Set(item.options).size !== item.options.length
      || choices.some(choice => choice.kind === item.kind && choice.group === item.group
        && choice.scope?.selector === scope?.selector && JSON.stringify(choice.options) === JSON.stringify(item.options))) return;
    choices.push({ kind: item.kind, group: item.group, value: item.value, options: [...item.options], ...(scope ? { scope } : {}) });
  }
  return choices;
}

function normalizeCommentDisplayView(view: unknown): PreviewCommentDisplayView | undefined {
  if (!view || typeof view !== 'object') return undefined;
  const { hash, tabs, pageId, route, landmark } = view as PreviewCommentDisplayView;
  if (typeof hash !== 'string' || hash.length > 1024
    || (pageId !== undefined && !validMarkerKey(pageId))
    || (tabs !== undefined && (!Array.isArray(tabs) || tabs.length > 24 || !tabs.every(validMarkerKey)))
    || (route !== undefined && (typeof route !== 'string' || route.length > 1024 || !/^\/(?![\/\\])/.test(route)))
    || (landmark !== undefined && (typeof landmark !== 'string' || landmark.length > 160))) return undefined;
  return { hash, ...(pageId ? { pageId } : {}), ...(tabs ? { tabs: [...tabs] } : {}),
    ...(route ? { route } : {}), ...(landmark ? { landmark } : {}) };
}

function normalizeCommentRow(row: PreviewCommentTableRow | undefined): PreviewCommentTableRow | undefined {
  const nativeTable = normalizeCommentFingerprint(row?.nativeTable);
  if (!row || (row.nativeTable !== undefined && (nativeTable?.tag !== 'table' || !nativeTable.key || row.tableKey !== undefined))
    || !Array.isArray(row.cells) || row.cells.length > 64
    || !row.cells.every(cell => typeof cell === 'string' && cell.length <= 160)
    || !Number.isInteger(row.column) || row.column < 0 || row.column >= row.cells.length
    || (row.detailField !== undefined && (typeof row.detailField !== 'string' || !row.detailField.trim()
      || row.detailField.length > 160 || row.key || row.page !== undefined || row.tableKey || row.headerRow || row.category))
    || (row.headerRow !== undefined && (row.headerRow !== true || row.key || row.page !== undefined || row.nativeTable))
    || (row.expanded !== undefined && (row.expanded !== true || !row.key))
    || (row.header !== undefined && (!row.key || typeof row.header !== 'string' || !row.header.trim() || row.header.length > 160))
    || (row.tableKey !== undefined && !validMarkerKey(row.tableKey))
    || (row.columnKey !== undefined && !validMarkerKey(row.columnKey))
    || (row.page !== undefined && (!Number.isSafeInteger(row.page) || row.page < 1))
    || (row.key !== undefined && (!validMarkerKey(row.key?.property)
      || typeof row.key.value !== 'string' || !row.key.value || row.key.value.length > 160))
    || (row.category !== undefined && (!validMarkerKey(row.category?.key)
      || typeof row.category.label !== 'string' || !row.category.label.trim() || row.category.label.length > 160))) return undefined;
  return {
    cells: [...row.cells], column: row.column,
    ...(nativeTable ? { nativeTable } : {}),
    ...(row.detailField ? { detailField: row.detailField } : {}),
    ...(row.headerRow ? { headerRow: true } : {}),
    ...(row.header ? { header: row.header } : {}),
    ...(row.expanded ? { expanded: true } : {}),
    ...(row.tableKey ? { tableKey: row.tableKey } : {}),
    ...(row.key ? { key: { property: row.key.property, value: row.key.value } } : {}),
    ...(row.columnKey ? { columnKey: row.columnKey } : {}),
    ...(row.category ? { category: { label: row.category.label, key: row.category.key } } : {}),
    ...(row.page ? { page: row.page } : {}),
  };
}

function normalizeCommentDisplay(input: unknown): PreviewCommentArtifactAnchor['display'] {
  if (!input || typeof input !== 'object') return undefined;
  const { version, steps, view, optionValue } = input as NonNullable<PreviewCommentArtifactAnchor['display']>;
  const destination = normalizeCommentDisplayView(view);
  if ((version !== undefined && version !== 1) || !destination || !Array.isArray(steps) || steps.length === 0 || steps.length > 16
    || (optionValue !== undefined && (typeof optionValue !== 'string' || optionValue.length > 160))) return undefined;
  const normalized: PreviewCommentDisplayStep[] = [];
  for (const step of steps) {
    if (!step || !['view', 'menu', 'dialog', 'popover'].includes(step.kind)
      || !['click', 'dblclick', 'contextmenu', 'pointerdown', 'hover', 'focus', 'ArrowDown', 'ArrowRight', 'Enter', ' '].includes(step.action)) return undefined;
    const trigger = normalizeCommentFingerprint(step.trigger);
    const owner = normalizeCommentFingerprint(step.owner);
    const container = normalizeCommentFingerprint(step.container);
    const form = normalizeCommentFingerprint(step.form);
    if (step.form !== undefined && (form?.tag !== 'form' || !form.key || step.kind !== 'dialog')) return;
    const nextView = normalizeCommentDisplayView(step.view);
    if (step.view !== undefined && !nextView) return;
    const fromView = normalizeCommentDisplayView(step.fromView);
    if (step.fromView !== undefined && (!fromView || !nextView || step.kind === 'view' || step.action !== 'click'
      || normalized.some(previous => previous.kind !== 'view'))) return undefined;
    const row = normalizeCommentRow(step.table?.row);
    const scope = normalizeScope(step.table?.scope);
    if (step.table?.scope !== undefined && !scope?.key) return;
    if (step.table !== undefined && (!row || typeof step.table?.sourceRevision !== 'string'
      || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(step.table.sourceRevision))) return undefined;
    if (!trigger || (step.owner !== undefined && !owner)
      || (step.ownerRegion !== undefined && (!owner || !['main', 'left', 'right'].includes(step.ownerRegion)))
      || (step.kind === 'view' ? !nextView : !container)) return undefined;
    const { contentKeys, hoverOwnerHash } = step;
    if (hoverOwnerHash !== undefined && (typeof hoverOwnerHash !== 'string' || !/^[0-9a-f]{16}$/.test(hoverOwnerHash)
      || step.kind !== 'dialog' || step.action !== 'click' || trigger.tag !== 'button' || nextView)) return;
    const contentOwner = normalizeOwner(step.contentOwner);
    const contentChoices = normalizeChoices(step.contentChoices);
    if (step.contentChoices !== undefined && (!contentKeys || !contentChoices)) return;
    if (step.contentOwner !== undefined && (!contentKeys || !contentOwner?.record || contentOwner.itemKey)) return;
    if (contentKeys !== undefined && (step.kind === 'view' || !Array.isArray(contentKeys) || contentKeys.length > 25
      || !contentKeys.every(key => typeof key === 'string' && key.trim() && key.length <= 210))) return;
    normalized.push({ kind: step.kind, action: step.action, trigger, ...(form ? { form } : {}), ...(fromView ? { fromView } : {}),
      ...(hoverOwnerHash ? { hoverOwnerHash } : {}),
      ...(contentKeys ? { contentKeys: [...contentKeys] } : {}),
      ...(contentOwner ? { contentOwner } : {}),
      ...(contentChoices ? { contentChoices } : {}),
      ...(row && step.table ? { table: { sourceRevision: step.table.sourceRevision, row, ...(scope ? { scope } : {}) } } : {}),
      ...(owner ? { owner } : {}),
      ...(step.ownerRegion ? { ownerRegion: step.ownerRegion } : {}),
      ...(container ? { container } : {}), ...(nextView ? { view: nextView } : {}) });
  }
  const plan = { ...(version ? { version } : {}), steps: normalized, view: destination,
    ...(optionValue !== undefined ? { optionValue } : {}) };
  return JSON.stringify(plan).length <= 32000 ? plan : undefined;
}

function normalizePreviewCommentArtifactAnchor(input: unknown): PreviewCommentArtifactAnchor | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { sourceRevision, target, imageRevision, scope, sourceMarked, display, row, view, objectView } = input as PreviewCommentArtifactAnchor;
  const identity = normalizeCommentFingerprint(target);
  const owner = normalizeCommentFingerprint(scope);
  const displayChain = normalizeCommentDisplay(display);
  if (!identity || (scope !== undefined && !owner)
    || typeof sourceRevision !== 'string' || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(sourceRevision)
    || !view || typeof view.hash !== 'string' || view.hash.length > 1024
    || (view.route !== undefined && !normalizeCommentDisplayView(view))
    || (view.pageId !== undefined && !validMarkerKey(view.pageId))
    || (view.tabs !== undefined && (!Array.isArray(view.tabs) || view.tabs.length > 24 || !view.tabs.every(validMarkerKey)))) {
    return undefined;
  }
  const trigger = normalizeCommentFingerprint(objectView?.trigger);
  const caption = normalizeCommentFingerprint(objectView?.caption);
  if (objectView !== undefined) {
    const label = trigger?.key?.attribute === 'aria-label' ? trigger.key.value : trigger?.attributes?.['aria-label'];
    if (!trigger?.text || !caption?.text || caption.textHash || !label?.startsWith(trigger.text)
      || label.slice(trigger.text.length).trim() !== caption.text) return;
  }
  const { detail } = input as PreviewCommentArtifactAnchor;
  if (detail !== undefined && (!detail || typeof detail.field !== 'string' || !detail.field.trim()
    || detail.field.length > 160 || (detail.part !== 'label' && detail.part !== 'value')
    || typeof detail.self !== 'boolean' || row !== undefined || objectView !== undefined || display !== undefined)) return;
  const normalizedRow = normalizeCommentRow(row);
  const savedOwner = (input as PreviewCommentArtifactAnchor).owner;
  const binding = normalizeOwner(savedOwner);
  if (savedOwner !== undefined && !binding) return;
  const choices = normalizeChoices(view.choices);
  if (view.choices !== undefined && !choices) return;
  // A partial chain could resolve the same label or row in the wrong view.
  if ((row !== undefined && !normalizedRow) || (display !== undefined && !displayChain)) return undefined;
  return {
    sourceRevision, target: identity,
    ...(trigger && caption ? { objectView: { trigger, caption } } : {}),
    ...(binding ? { owner: binding } : {}),
    ...(identity.tag === 'img' && typeof imageRevision === 'string' && /^\d{1,12}:[0-9a-f]{1,8}$/.test(imageRevision)
      ? { imageRevision } : {}),
    ...(owner ? { scope: owner } : {}),
    ...(displayChain ? { display: displayChain } : {}),
    ...(sourceMarked === true ? { sourceMarked: true } : {}),
    ...(detail ? { detail: { field: detail.field, part: detail.part, self: detail.self } } : {}),
    ...(normalizedRow ? { row: normalizedRow } : {}),
    view: { hash: view.hash, ...(view.route ? { route: view.route } : {}), ...(view.pageId ? { pageId: view.pageId } : {}), ...(view.tabs ? { tabs: [...view.tabs] } : {}),
      ...(choices ? { choices } : {}) },
  };
}

function referenceOffset(value: unknown): { x: number; y: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { x, y } = value as { x: number; y: number };
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
}

interface ReplayNode {
  /** Independent group or field caption at the original hit. */
  context?: string;
  tag: string;
  path: string;
  identity: string;
  /** Region fingerprint for otherwise identical controls. */
  region?: string;
}

export interface PreviewCommentReplay {
  version: 1;
  /** A separate observation inside the verified destination iframe. */
  child?: PreviewCommentReplay;
  sourceRevision: string;
  kind: 'element' | 'point';
  target: ReplayNode;
  /** Local structure and record identity of a passive region, independent of page copy. */
  layoutHash?: string;
  /** Descendant identity, or the verified point on a direct hover target. */
  hit?: string;
  /** Fingerprint of a passive hover caption, bound to the original hit. */
  captionHash?: string;
  /** The selected group and its hover caption are siblings inside the chart. */
  captionOnParent?: true;
  /** A pointer move on the annotated element itself produced the caption. */
  captionOnTarget?: true;
  offset: { x: number; y: number };
  view: string;
  steps: {
    action: 'click' | 'pointerdown' | 'hover' | 'focus' | 'dblclick' | 'contextmenu' | 'ArrowDown' | 'ArrowRight' | 'Enter' | ' ';
    /** Same-control inputs observed before the first visible change. */
    precedingActions?: ['hover'] | ['hover', 'pointerdown'];
    control: ReplayNode;
    /** Witnessed selection affecting this target, independent of the page digest. */
    choice?: { before: string; after: string };
    /** A click inside the previously visible child that switched the portal to another frame. */
    fromFrame?: { page: string; sourceRevision: string; view: string; owner: string };
    before?: string;
    effect: string;
    /** Verified table and pager binding, destination page, and rows per page. */
    pagination?: { binding: string; page: number; size: number };
    /** A newly visible branch in an otherwise unchanged view. */
    reveals?: ReplayNode;
  }[];
}

// No selector, input value, script, URL or arbitrary event payload crosses this boundary.
export function normalizePreviewCommentReplay(input: unknown): PreviewCommentReplay | undefined {
  return normalizeReplay(input, 0);
}

function normalizeReplay(input: unknown, depth: number): PreviewCommentReplay | undefined {
  if (!input || typeof input !== 'object' || depth > 8) return;
  const { version, sourceRevision, kind, target, layoutHash, hit, captionHash, captionOnParent, captionOnTarget, offset, view, steps } = input as PreviewCommentReplay;
  const digest = (s: string) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
  function node(value: ReplayNode) {
    if (!value || typeof value.tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.tag)
      || !digest(value.path) || !digest(value.identity) || (value.region !== undefined && !digest(value.region))) return;
    if (value.context !== undefined && !digest(value.context)) return;
    return { tag: value.tag, path: value.path, identity: value.identity, ...(value.context && { context: value.context }), ...(value.region ? { region: value.region } : {}) };
  }
  const subject = node(target);
  const point = referenceOffset(offset);
  if (version !== 1 || typeof sourceRevision !== 'string' || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(sourceRevision)
    || !subject || !point || !digest(view) || (hit !== undefined && (kind !== 'element' || !digest(hit))) || !Array.isArray(steps) || steps.length > 24
    || (kind !== 'element' && kind !== 'point')) return;
  const actions: PreviewCommentReplay['steps'] = [];
  for (const step of steps) {
    const control = node(step?.control);
    const reveals = step?.reveals && node(step.reveals);
    const choice = step?.choice;
    if (choice !== undefined && (!digest(choice?.before) || !digest(choice.after) || choice.before === choice.after
      || !step.before || step.pagination || step.fromFrame || !['click', 'pointerdown', 'Enter', ' '].includes(step.action))) return;
    const pagination = step?.pagination;
    const source = step?.fromFrame;
    const preceding = step?.precedingActions;
    if (preceding !== undefined && (!Array.isArray(preceding) || preceding[0] !== 'hover'
      || !step.before || source || pagination || choice || !['pointerdown', 'click'].includes(step.action)
      || (preceding.length !== 1 && !(preceding.length === 2 && preceding[1] === 'pointerdown' && step.action === 'click')))) return;
    if (source !== undefined && (subject.tag !== 'iframe' || step.action !== 'click' || !step.before
      || step.before === step.effect || step.reveals !== undefined || pagination !== undefined
      || !digest(source?.page) || !digest(source.view) || !digest(source.owner)
      || typeof source.sourceRevision !== 'string' || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(source.sourceRevision))) return;
    if (pagination !== undefined && (!digest(pagination?.binding) || !Number.isSafeInteger(pagination.page)
      || pagination.page < 1 || !Number.isSafeInteger(pagination.size) || pagination.size < 1
      || step.action !== 'click' || step.reveals !== undefined || !step.before || step.before === step.effect)) return;
    if (!control || !digest(step.effect) || (step.before !== undefined && !digest(step.before))
      || (step.reveals !== undefined && (!reveals || step.before !== step.effect))
      || !['click', 'pointerdown', 'hover', 'focus', 'dblclick', 'contextmenu', 'ArrowDown', 'ArrowRight', 'Enter', ' '].includes(step.action)) return;
    actions.push({ action: step.action, control, ...(choice && { choice: { before: choice.before, after: choice.after } }), ...(step.before ? { before: step.before } : {}),
      ...(preceding && { precedingActions: [...preceding] }),
      ...(source ? { fromFrame: { page: source.page, sourceRevision: source.sourceRevision, view: source.view, owner: source.owner } } : {}),
      effect: step.effect, ...(reveals ? { reveals } : {}),
      ...(pagination ? { pagination: { binding: pagination.binding, page: pagination.page, size: pagination.size } } : {}) });
  }
  if (layoutHash !== undefined && (kind !== 'point' || actions.length || !digest(layoutHash))) return;
  if (captionHash !== undefined && (!hit || !digest(captionHash))) return;
  if (captionOnTarget !== undefined && (!captionHash || !subject.region || captionOnTarget !== true || captionOnParent !== undefined)) return;
  if (captionOnParent !== undefined && (!captionHash || captionOnParent !== true)) return;
  const nested = (input as PreviewCommentReplay).child;
  const child = nested !== undefined && subject.tag === 'iframe' ? normalizeReplay(nested, depth + 1) : undefined;
  if (nested !== undefined && !child) return;
  return { version, sourceRevision, kind, ...(child && { child }), target: subject, ...(layoutHash ? { layoutHash } : {}),
    ...(hit ? { hit } : {}), ...(captionHash && { captionHash }), ...(captionOnParent && { captionOnParent }),
    ...(captionOnTarget && { captionOnTarget }), offset: point, view, steps: actions };
}

export function normalizePreviewCommentMarker(input: unknown): Pick<PreviewCommentPosition,
  'anchorId' | 'artifactAnchor' | 'containerId' | 'containerPath' | 'semantics' | 'presentation' | 'reference' | 'homePoint' | 'replay' | 'replayIncomplete'> {
  if (!input || typeof input !== 'object') return {};
  const { anchorId, artifactAnchor, containerId, containerPath, semantics, presentation, reference, homePoint } = input as PreviewCommentPosition;
  const position = input as PreviewCommentPosition;
  const replay = !position.replayIncomplete && normalizePreviewCommentReplay(position.replay);
  const isAutomatic = typeof anchorId === 'string' && /^auto_[0-9a-f]{16}$/.test(anchorId);
  const automatic = isAutomatic ? normalizePreviewCommentArtifactAnchor(artifactAnchor) : undefined;
  // Legacy IDs without inline evidence may still resolve from the original artifact.
  const invalidEvidence = isAutomatic && artifactAnchor !== undefined && !automatic;
  const semanticKeys: PreviewCommentSemantics = {};
  for (const key of anchorSemanticKeys) {
    const value = semantics?.[key];
    if (validMarkerKey(value)) semanticKeys[key] = value;
  }
  const dependencies = Array.isArray(presentation?.dependencies) && presentation.dependencies.length <= 24
    && presentation.dependencies.every(step => step && validMarkerKey(step.key)
      && (typeof step.value === 'string' && step.value.length <= 240 || typeof step.value === 'boolean' || Number.isFinite(step.value)))
    && new Set(presentation.dependencies.map(step => step.key)).size === presentation.dependencies.length
    ? presentation.dependencies.map(({ key, value }) => ({ key, value })) : undefined;
  const viewportOffset = referenceOffset(reference?.viewportOffset);
  const view = reference?.view;
  const choices = normalizeChoices(view?.choices);
  const fingerprint = normalizeCommentFingerprint(reference?.fingerprint);
  const unresolved: PreviewCommentReference['unresolved'] = invalidEvidence && artifactAnchor
    ? { sourceRevision: artifactAnchor.sourceRevision, reason: 'invalidEvidence',
      ...(artifactAnchor.owner ? { owner: artifactAnchor.owner } : {}) }
    : !anchorId ? reference?.unresolved : undefined;
  const owner = normalizeOwner(unresolved?.owner);
  const reason = unresolved?.owner !== undefined && !owner ? 'invalidEvidence' : unresolved?.reason;
  const candidate = normalizeCommentDisplay(unresolved?.candidate);
  const display = !reason && !unresolved?.candidate && normalizeCommentDisplay(unresolved?.display);
  const homeView = normalizeCommentDisplayView(homePoint?.view);
  return {
    ...(replay ? { replay } : position.replayIncomplete || position.replay != null ? { replayIncomplete: true } : {}),
    ...(homePoint && [homePoint.x, homePoint.y].every(value => Number.isFinite(value) && value >= 0 && value <= 10_000_000)
      ? { homePoint: { x: homePoint.x, y: homePoint.y, ...(homeView ? { view: homeView } : {}) } } : {}),
    ...(!invalidEvidence && validMarkerKey(anchorId) ? { anchorId } : {}),
    ...(automatic ? { artifactAnchor: automatic } : {}),
    ...(validMarkerKey(containerId) ? { containerId } : {}),
    ...(Array.isArray(containerPath) && containerPath.length > 1 && containerPath.length <= 24
      && containerPath.at(-1) === containerId && new Set(containerPath).size === containerPath.length
      && containerPath.every(key => typeof key === 'string' && PREVIEW_COMMENT_MARKER_KEY.test(key))
      ? { containerPath: [...containerPath] } : {}),
    ...(Object.keys(semanticKeys).length ? { semantics: semanticKeys } : {}),
    ...(presentation && validMarkerKey(presentation.entry) ? { presentation: {
      entry: presentation.entry,
      ...(validMarkerKey(presentation.pageKey) ? { pageKey: presentation.pageKey } : {}),
      ...(validMarkerKey(presentation.tabKey) ? { tabKey: presentation.tabKey } : {}),
      ...(validMarkerKey(presentation.expectedOverlay) ? { expectedOverlay: presentation.expectedOverlay } : {}),
      ...(dependencies ? { dependencies } : {}),
    } } : {}),
    ...(view && typeof view.hash === 'string' && view.hash.length <= 1024 && viewportOffset
      && (view.route === undefined || normalizeCommentDisplayView(view)) ? { reference: {
      view: { hash: view.hash, ...(view.route ? { route: view.route } : {}), ...(validMarkerKey(view.pageId) ? { pageId: view.pageId } : {}),
        ...(choices ? { choices } : {}),
        ...(Array.isArray(view.tabs) && view.tabs.length <= 24 && view.tabs.every(validMarkerKey) ? { tabs: [...view.tabs] } : {}) },
      ...(fingerprint ? { fingerprint } : {}),
      ...(unresolved && typeof unresolved.sourceRevision === 'string' && /^\d{1,12}:[0-9a-f]{1,8}$/.test(unresolved.sourceRevision)
        ? { unresolved: {
          sourceRevision: unresolved.sourceRevision, ...(owner ? { owner } : {}), ...(display ? { display } : {}),
          ...(reason === 'invalidEvidence' || reason === 'entryAmbiguous' || reason === 'ownerAmbiguous' || reason === 'targetInsufficient' || reason === 'missingEntry'
            ? { reason, ...(candidate ? { candidate } : {}) } : {}),
        } } : {}),
      viewportOffset,
      ancestorChain: Array.isArray(reference?.ancestorChain) ? reference.ancestorChain.slice(0, 24).flatMap(item => {
        const identity = normalizeCommentFingerprint(item?.identity);
        const anchorOffset = referenceOffset(item?.anchorOffset);
        return identity && anchorOffset ? [{ identity, anchorOffset }] : [];
      }) : [],
    } } : {}),
  };
}

export interface PreviewCommentPosition {
  replay?: PreviewCommentReplay;
  /** A required observation was rejected or exceeded the capture budget. */
  replayIncomplete?: true;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Stable target in the artifact. Many comments can refer to one target. */
  anchorId?: string;
  artifactAnchor?: PreviewCommentArtifactAnchor;
  /** Original unscaled document coordinate, used on the artifact's entry view. */
  homePoint?: { x: number; y: number; view?: PreviewCommentDisplayView };
  /** Identity of the presentation instance, including its owning record when applicable. */
  containerId?: string;
  /** Containing presentation instances from outermost to innermost. */
  containerPath?: string[];
  semantics?: PreviewCommentSemantics;
  presentation?: PreviewCommentPresentation;
  reference?: PreviewCommentReference;
  schemaVersion?: number;
  anchorKind?: (typeof commentAnchorKinds)[number];
  identity?: PreviewCommentIdentity;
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
    region?: PreviewCommentRegion;
    unverified?: true;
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

/** Previously recorded anchor state, retained when reading or syncing stored comments. */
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
   * Historic anchor state from earlier records and sync payloads.
   */
  anchorState?: PreviewCommentAnchorState;
  /** Content version when the comment was authored. */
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
  /** Historical anchor position from earlier records, retained for sync and import. */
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

export type PreviewCommentRecovery = {
  region: PreviewCommentRegion;
  pageId: string;
} | {
  anchorId: string;
  sourceRevision: string;
  childTags: string;
} | {
  anchorId: string;
  sourceRevision: string;
  resourceHash: string;
} | {
  anchorId: string;
  sourceRevision: string;
  imageRevision?: string;
  display: NonNullable<PreviewCommentArtifactAnchor['display']>;
};

/** Only supplement an unresolved legacy target. Never replace its route, selector or original coordinates. */
export function recoverPreviewCommentTarget(position: PreviewCommentPosition, selector: string, elementId: string, recovery: unknown) {
  const patch = recovery as { resourceHash?: string; childTags?: string; anchorId?: string; sourceRevision?: string; pageId?: string; region?: unknown };
  const reference = position.reference;
  const pending = reference?.unresolved;
  if (patch?.resourceHash && reference && !position.anchorId && !position.artifactAnchor && !position.presentation
    && pending?.reason === 'targetInsufficient' && !reference.fingerprint && !reference.view.choices
    && !reference.view.tabs?.length && position.pageId && position.pageId === reference.view.pageId
    && pending.sourceRevision === patch.sourceRevision && pending.owner?.root.key
    && !pending.owner.itemKey && !pending.owner.record && !pending.display
    && typeof patch.anchorId === 'string' && /^auto_[0-9a-f]{16}$/.test(patch.anchorId)
    && / > img:nth-of-type\(\d+\)$/.test(selector)) {
    const pages = (reference.ancestorChain ?? []).filter(({ identity }) => identity.key?.attribute === 'data-od-page-id');
    const page = pages[0]?.identity;
    if (pages.length !== 1 || !page?.label || page.key?.value !== position.pageId
      || !page.selector.startsWith(pending.owner.root.selector + ' > ') || !selector.startsWith(page.selector + ' > ')) return;
    const artifactAnchor = normalizePreviewCommentArtifactAnchor({
      sourceRevision: pending.sourceRevision, owner: pending.owner, scope: pending.owner.root, view: reference.view,
      target: { selector, tag: 'img', label: page.label, resourceHash: patch.resourceHash },
    });
    if (!artifactAnchor) return;
    const updated = { ...reference, fingerprint: artifactAnchor.target };
    delete updated.unresolved;
    return { ...position, anchorId: patch.anchorId, artifactAnchor, reference: updated };
  }
  if (patch?.childTags && !position.anchorId && !position.artifactAnchor && !position.presentation
    && pending && !pending.reason && !pending.owner && !pending.candidate && !reference.view.choices
    && pending.sourceRevision === patch.sourceRevision && reference.fingerprint?.selector === selector
    && reference.fingerprint.text && !reference.fingerprint.key
    && typeof patch.anchorId === 'string' && /^auto_[0-9a-f]{16}$/.test(patch.anchorId)) {
    const scope = reference.ancestorChain?.[0]?.identity;
    if (!scope || !selector.startsWith(scope.selector + ' > ')) return;
    const artifactAnchor = normalizePreviewCommentArtifactAnchor({
      sourceRevision: pending.sourceRevision, target: { ...reference.fingerprint, childTags: patch.childTags },
      scope, display: pending.display, view: reference.view,
    });
    if (!artifactAnchor) return;
    const updated = { ...reference };
    delete updated.unresolved;
    return { ...position, anchorId: patch.anchorId, artifactAnchor, reference: updated };
  }
  if (!position.contentPoint || position.contentPoint.region || position.contentPoint.containerSelector
    || position.reference || position.anchorId || !position.pagePoint || !position.pageId
    || position.homePoint?.view?.pageId !== position.pageId || !/^pin-[\w-]+$/.test(elementId)) return;
  // Shared free pins historically stored only the generated pin UUID.
  if (selector ? selector !== `[data-od-pin="${elementId}"]` : !/^pin-[0-9a-f-]{36}$/.test(elementId)) return;
  const region = patch?.pageId === position.pageId && normalizeCommentRegion(patch.region);
  if (region) return { ...position, contentPoint: { ...position.contentPoint, region } };
}

/** Merge only validated marker evidence into the stored position, never client-supplied geometry. */
export function mergePreviewCommentRecovery(position: PreviewCommentPosition, evidence: unknown) {
  if (position.reference?.unresolved?.reason || position.reference?.unresolved?.candidate) return;
  const { anchorId, artifactAnchor } = normalizePreviewCommentMarker(evidence);
  if (!anchorId || !artifactAnchor?.display || position.artifactAnchor?.display
    || (position.anchorId && position.anchorId !== anchorId)) return;
  const revision = position.artifactAnchor?.sourceRevision ?? position.reference?.unresolved?.sourceRevision;
  if (revision && revision !== artifactAnchor.sourceRevision) return;
  if (position.artifactAnchor?.owner && JSON.stringify(position.artifactAnchor.owner) !== JSON.stringify(artifactAnchor.owner)) return;
  const recovered = { ...position, anchorId, artifactAnchor };
  if (position.reference?.unresolved) {
    recovered.reference = { ...position.reference };
    delete recovered.reference.unresolved;
  }
  return recovered;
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
