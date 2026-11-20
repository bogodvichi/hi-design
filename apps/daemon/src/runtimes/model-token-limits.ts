export interface ModelTokenLimits {
  context: number;
  output: number;
}

export function parseModelTokenLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 10_000_000
    ? value
    : undefined;
}

/** Shared estimate for runtimes that do not disclose their token limits. */
export function resolveModelTokenLimits(contextWindow: unknown, maxOutputTokens: unknown): ModelTokenLimits {
  const context = parseModelTokenLimit(contextWindow) ?? 128_000;
  const defaultOutput = Math.max(1, Math.min(16_384, Math.floor(context / 4)));
  return { context, output: parseModelTokenLimit(maxOutputTokens) ?? defaultOutput };
}
