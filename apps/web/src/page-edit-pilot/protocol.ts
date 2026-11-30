import type { PilotDraft, PilotText, PilotToken, StyleKey } from './source';

export const pilotStyleMarker = 'data-od-page-pilot-style';
export const pilotNodeMarker = 'data-od-page-pilot';
export const pilotStyleKeys = ['width', 'height', 'font-size', 'color', 'background-color'] as const;
export const pilotInteractionStates = ['hover', 'focus', 'focus-visible', 'active', 'disabled'] as const;
export type PilotInteractionState = typeof pilotInteractionStates[number];
export type PilotStyleState = 'normal' | PilotInteractionState;
export const pilotTableMarker = 'data-od-pilot-table';
export const pilotTableColumnPrefix = 'od-pilot-column-';
export const pilotProjectedStyleKeys = ['font-size', 'color', 'background-color'] as const;
export type PilotTextAttribute = 'placeholder' | 'title' | 'label' | 'empty-text';
export type PilotTableProjection = { tableId: string; anchor: string; columnClass?: string };

export type PilotRuntimeNode = {
  tag: string;
  interactionStates?: readonly PilotInteractionState[];
  label?: string;
  style: string;
  texts: Pick<PilotText, 'key' | 'value'>[];
  attributes: Partial<Record<PilotTextAttribute, string>>;
  repeated: boolean;
  projection?: PilotTableProjection;
  projectionSelector?: string;
  protected: boolean;
  sortable: boolean;
  boundStyle: boolean;
  variant: boolean;
  size: boolean;
  parentId: string | null;
};

export type PilotRuntimeToken = Pick<PilotToken, 'name' | 'value' | 'selector' | 'context' | 'important'> & { sheet: string };

export type PilotRuntimeConfig = {
  nodes: Record<string, PilotRuntimeNode>;
  tokens: Record<string, PilotRuntimeToken>;
  accent: string;
};

export type PilotNavigationState = { back: boolean; forward: boolean };

export type PilotRuntimeCommand =
  | { type: 'init'; config: PilotRuntimeConfig }
  | { type: 'draft'; draft: PilotDraft; version: number }
  | { type: 'select'; id: string; scroll: boolean }
  | { type: 'browse'; expanded: string[]; search: string }
  | { type: 'style-state'; id: string; state: PilotStyleState }
  | { type: 'navigate'; step: -1 | 1 }
  | { type: 'mode'; interacting: boolean; active: boolean };

export type PilotRuntimeField = { original: string; resolved: string; fill?: string; readOnly?: boolean };
export type PilotInspection = {
  id: string;
  itemId: string;
  sortable: string[];
  canHide: boolean;
  texts: number[];
  attributes: PilotTextAttribute[];
  theme: string[];
  variant: boolean;
  size: boolean;
  fields: Partial<Record<StyleKey, PilotRuntimeField>>;
  styleState: PilotStyleState;
  variables: { name: string; value: string }[];
  version: number;
};

export type PilotRuntimeLayer = { id: string; label: string; parentId: string | null };

export type PilotRuntimeEvent =
  | { type: 'ready' }
  | { type: 'layers'; items: PilotRuntimeLayer[]; initialId?: string }
  | { type: 'inspection'; value: PilotInspection | null }
  | { type: 'selected'; id: string; ancestors: string[] }
  | { type: 'navigation'; state: PilotNavigationState }
  | { type: 'control'; held: boolean };
