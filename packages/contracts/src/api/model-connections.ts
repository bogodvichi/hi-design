import type { ByokChatProtocol } from './chat.js';

/** A connection reference, never credentials. Stored independently for each conversation. */
export type ConversationExecutionSelection =
  | {
      kind: 'cli';
      agentId: string;
      model?: string;
      reasoning?: string;
      serviceTier?: string;
    }
  | { kind: 'api'; connectionId: string; model: string };

export interface ConnectionModelDefinition {
  id: string;
  label: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Image input capability reported by the provider's model catalogue. */
  supportsImageInput?: boolean;
  /** User override. Omit to use the reported or preset capability. */
  imageInput?: boolean;
}

/** Per-connection defaults shared by the composer, run API and CLI. */
export interface ModelConnectionDefaults {
  models?: ConnectionModelDefinition[] | null;
  maxTokens?: number;
  byokImageModel?: string;
  byokVideoModel?: string;
  byokSpeechModel?: string;
  byokSpeechVoice?: string;
}

export type ModelConnectionAvailability =
  | 'unknown'
  | 'checking'
  | 'available'
  | 'unavailable';
export interface ModelConnectionHealthResponse {
  availability: 'available' | 'unavailable';
  checkedAt: number;
}

export interface ModelConnection extends ModelConnectionDefaults {
  availability?: ModelConnectionAvailability;
  checkedAt?: number;
  id: string;
  name: string;
  protocol: ByokChatProtocol;
  baseUrl: string;
  model: string;
  apiVersion?: string;
  requiresApiKey: boolean;
  apiKeyConfigured: boolean;
}

export interface SaveModelConnectionRequest extends ModelConnectionDefaults {
  name: string;
  protocol: ByokChatProtocol;
  baseUrl: string;
  model: string;
  apiVersion?: string;
  requiresApiKey?: boolean;
  /** Omit to retain the stored credential; an empty string explicitly clears it. */
  apiKey?: string;
}

export interface ModelConnectionsResponse {
  connections: ModelConnection[];
}

export interface ModelConnectionKeyResponse {
  apiKey: string;
}

export interface PresetProviderModelsResponse {
  models: ConnectionModelDefinition[];
}

export function parseConversationExecutionSelection(
  value: unknown,
): ConversationExecutionSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const nonempty = (key: string) =>
    typeof input[key] === 'string' &&
    input[key].trim().length > 0 &&
    input[key].length <= 512;
  if (input.kind === 'api' && nonempty('connectionId') && nonempty('model')) {
    return {
      kind: 'api',
      connectionId: (input.connectionId as string).trim(),
      model: (input.model as string).trim(),
    };
  }
  if (input.kind !== 'cli' || !nonempty('agentId')) return null;
  const result: ConversationExecutionSelection = {
    kind: 'cli',
    agentId: (input.agentId as string).trim(),
  };
  for (const key of ['model', 'reasoning', 'serviceTier'] as const) {
    if (input[key] !== undefined && !nonempty(key)) return null;
    if (nonempty(key)) result[key] = (input[key] as string).trim();
  }
  return result;
}
