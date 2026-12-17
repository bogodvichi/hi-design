import type { ProjectFileTextPatch } from '@open-design/contracts';

export type ManualEditKind = 'text' | 'link' | 'image' | 'container' | 'token';

export interface ManualEditRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ManualEditComputedSummary {
  display: string;
  position: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  letterSpacing: string;
  color: string;
  backgroundColor: string;
  borderColor: string;
  borderRadius: string;
  padding: string;
  margin: string;
}

export interface ManualEditMeasurement {
  label: string;
  value: number;
  orientation: 'horizontal' | 'vertical';
  from: ManualEditRect;
  to: ManualEditRect;
}

export interface ManualEditAlignmentGuide {
  orientation: 'horizontal' | 'vertical';
  position: number;
  label: string;
}

export interface ManualEditFields {
  text?: string;
  href?: string;
  src?: string;
  alt?: string;
}

export interface ManualEditStyles {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  color: string;
  textAlign: string;
  lineHeight: string;
  letterSpacing: string;
  width: string;
  height: string;
  minHeight: string;
  gap: string;
  flexDirection: string;
  justifyContent: string;
  alignItems: string;
  backgroundColor: string;
  backgroundImage: string;
  opacity: string;
  padding: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  margin: string;
  marginTop: string;
  marginRight: string;
  marginBottom: string;
  marginLeft: string;
  border: string;
  borderTopWidth: string;
  borderRightWidth: string;
  borderBottomWidth: string;
  borderLeftWidth: string;
  borderStyle: string;
  borderColor: string;
  borderRadius: string;
  transform: string;
  display: string;
}

export interface ManualEditTarget {
  id: string;
  kind: ManualEditKind;
  label: string;
  tagName: string;
  className: string;
  text: string;
  rect: ManualEditRect;
  fields: ManualEditFields;
  attributes: Record<string, string>;
  styles: ManualEditStyles;
  computedSummary?: ManualEditComputedSummary;
  parentRect?: ManualEditRect;
  siblingRects?: ManualEditRect[];
  measurements?: ManualEditMeasurement[];
  alignmentGuides?: ManualEditAlignmentGuide[];
  isLayoutContainer: boolean;
  isHidden?: boolean;
  outerHtml: string;
}

export const INTERACTION_STATES = ['hover', 'active', 'focus', 'focus-visible', 'focus-within', 'disabled'] as const;
export type InteractionState = 'normal' | typeof INTERACTION_STATES[number];
export interface StyleInteraction {
  state: InteractionState;
  scope: string;
  exclusions: Partial<Record<keyof ManualEditStyles, InteractionState[]>>;
}

export type ManualEditPatch =
  | { id: string; kind: 'set-text'; value: string }
  | { id: string; kind: 'set-link'; text: string; href: string }
  | { id: string; kind: 'set-image'; src: string; alt: string }
  | { id: string; kind: 'remove-element' }
  | ({ kind: 'move-element' } & ManualEditMove)
  | { kind: 'set-token'; token: string; value: string; definition?: import('./variables').EditVariable }
  | { id: string; kind: 'set-style'; styles: Partial<ManualEditStyles>; interaction?: StyleInteraction; before?: Partial<ManualEditStyles> }
  | { id: string; kind: 'set-attributes'; attributes: Record<string, string> }
  | { id: string; kind: 'set-outer-html'; html: string }
  | { kind: 'set-full-source'; source: string };

export interface ManualEditHistoryEntry {
  id: string;
  label: string;
  patch: ManualEditPatch;
  targetLabel?: string;
  movedId?: string;
  before?: Record<string, string>;
  forward: ProjectFileTextPatch;
  inverse: ProjectFileTextPatch;
  createdAt: number;
}

export interface ManualEditTargetMessage {
  type: 'od-edit-targets';
  targets: ManualEditTarget[];
}

export interface ManualEditSelectMessage {
  type: 'od-edit-select';
  target: ManualEditTarget;
}

export interface ManualEditHoverMessage {
  type: 'od-edit-hover';
  target: ManualEditTarget;
}

export interface ManualEditInspectHoverMessage {
  type: 'od-edit-inspect-hover';
  target: ManualEditTarget;
}

export interface ManualEditInspectSelectMessage {
  type: 'od-edit-inspect-select';
  target: ManualEditTarget;
}

export interface ManualEditBackgroundMessage {
  type: 'od-edit-background';
}

export interface ManualEditPreviewAppliedMessage {
  type: 'od-edit-preview-style-applied';
  id: string;
  version: number;
  ok: boolean;
  error?: string;
}

export interface ManualEditTextDraftMessage {
  type: 'od-edit-text-draft';
  id: string;
  value: string;
}

export interface ManualEditTextCommitMessage {
  type: 'od-edit-text-commit';
  id: string;
  value: string;
}

export interface ManualEditTextSessionMessage {
  type: 'od-edit-text-session';
  id: string;
  active: boolean;
  changed?: boolean;
  committed?: boolean;
}

/** A structural insertion, addressed against the unchanged source document. */
export interface ManualEditMove {
  id: string;
  from: string;
  parent: string;
  before: string | null;
}

export interface ManualEditDragCommitMessage extends ManualEditMove {
  type: 'od-edit-drag-commit';
}

export interface ManualEditTreeNode {
  id: string;
  label: string;
  tag: string;
  depth: number;
}

export type ManualEditBridgeMessage =
  | { type: 'od-edit-interaction'; id: string; interaction: StyleInteraction; states: InteractionState[]; styles: ManualEditStyles }
  | { type: 'od-edit-variables'; id: string; values: Record<string, string>; sheets?: string[]; styles?: ManualEditStyles;
      origins?: Record<string, NonNullable<import('./variables').EditVariable['origin']>> }
  | { type: 'od-edit-tree'; id: string; nodes: ManualEditTreeNode[]; anchor?: ManualEditRect }
  | { type: 'od-edit-dismiss' }
  | { type: 'od-edit-selection-lost'; id: string }
  | ManualEditTargetMessage
  | ManualEditSelectMessage
  | ManualEditHoverMessage
  | ManualEditInspectHoverMessage
  | ManualEditInspectSelectMessage
  | ManualEditBackgroundMessage
  | ManualEditPreviewAppliedMessage
  | ManualEditTextDraftMessage
  | ManualEditTextCommitMessage
  | ManualEditTextSessionMessage
  | ManualEditDragCommitMessage;

export const MANUAL_EDIT_STYLE_PROPS: readonly (keyof ManualEditStyles)[] = [
  'fontFamily', 'fontSize', 'fontWeight', 'color', 'textAlign', 'lineHeight', 'letterSpacing',
  'width', 'height', 'minHeight',
  'gap', 'flexDirection', 'justifyContent', 'alignItems',
  'backgroundColor', 'backgroundImage', 'opacity',
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'border', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'borderStyle', 'borderColor', 'borderRadius',
  'transform', 'display',
];

export function emptyManualEditStyles(): ManualEditStyles {
  return MANUAL_EDIT_STYLE_PROPS.reduce<ManualEditStyles>((acc, key) => {
    acc[key] = '';
    return acc;
  }, {} as ManualEditStyles);
}
