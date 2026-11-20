import type { MemoryExtractionMaskedConfig, MemoryExtractionConfig } from './memory.js';

/** Resolve only the model; credentials always come from the current connection. */
export function memoryModelForConnection(
  models: Record<string, string | null> | undefined,
  legacy: MemoryExtractionConfig | MemoryExtractionMaskedConfig | null | undefined,
  context: { kind: 'api' | 'cli'; id: string; provider?: string; baseUrl?: string },
): string | null {
  const key = `${context.kind}:${context.id}`;
  if (models && Object.prototype.hasOwnProperty.call(models, key)) return models[key] ?? null;
  const selection = legacy?.executionSelection;
  if (selection) {
    if (selection.kind === 'api' && context.kind === 'api' && selection.connectionId === context.id) return selection.model;
    if (selection.kind === 'cli' && context.kind === 'cli' && selection.agentId === context.id) return selection.model ?? null;
    return null;
  }
  // Old API overrides copied the endpoint into the global config. Only reuse
  // that model for the same destination, never another provider's credentials.
  if (context.kind === 'api' && legacy?.provider === context.provider && legacy?.baseUrl
    && legacy.baseUrl.replace(/\/$/, '') === context.baseUrl?.replace(/\/$/, '')) return legacy.model || null;
  return null;
}
