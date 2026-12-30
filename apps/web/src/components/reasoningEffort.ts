import type { AgentModelOption } from '@open-design/contracts';

// The picker only ever surfaces these four reasoning levels. A CLI may
// support any subset (its own ids are mapped into the nearest level), but it
// can never introduce a fifth stop.
export const REASONING_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const;

export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];

const LEVEL_BY_OPTION_ID: Record<string, ReasoningEffortLevel> = {
  minimal: 'low',
  min: 'low',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  extrahigh: 'xhigh',
  max: 'xhigh',
  maximum: 'xhigh',
};

function normalizeOptionId(id: string): string {
  return id.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function reasoningEffortLevelForOption(
  id: string | null | undefined,
): ReasoningEffortLevel | undefined {
  if (!id) return undefined;
  return LEVEL_BY_OPTION_ID[normalizeOptionId(id)];
}

/** Canonical levels the CLI supports, ordered low -> xhigh and de-duplicated. */
export function reasoningEffortLevels(
  options?: readonly AgentModelOption[] | null,
): ReasoningEffortLevel[] {
  const supported = new Set<ReasoningEffortLevel>();
  for (const option of options ?? []) {
    const level = reasoningEffortLevelForOption(option.id);
    if (level) supported.add(level);
  }
  return REASONING_EFFORT_LEVELS.filter((level) => supported.has(level));
}

/** CLI option id for a level: an exact id wins, otherwise the first mapped id. */
export function reasoningEffortOptionId(
  options: readonly AgentModelOption[] | null | undefined,
  level: ReasoningEffortLevel,
): string | undefined {
  const exact = options?.find(
    (option) => normalizeOptionId(option.id) === level,
  );
  if (exact) return exact.id;
  return options?.find(
    (option) => reasoningEffortLevelForOption(option.id) === level,
  )?.id;
}

/** The slider defaults to medium; a CLI without medium falls back to its lowest. */
export function defaultReasoningEffortLevel(
  options?: readonly AgentModelOption[] | null,
): ReasoningEffortLevel | undefined {
  const levels = reasoningEffortLevels(options);
  return levels.includes('medium') ? 'medium' : levels[0];
}

export function selectedReasoningEffortLevel(
  options: readonly AgentModelOption[] | null | undefined,
  savedReasoning: string | null | undefined,
): ReasoningEffortLevel | undefined {
  return (
    reasoningEffortLevelForOption(savedReasoning) ??
    defaultReasoningEffortLevel(options)
  );
}

/**
 * Carry the selected effort to a newly selected model. Exact ids survive when
 * supported; otherwise step down through lower canonical levels and clear only
 * after no equal-or-lower option remains.
 */
export function reasoningEffortForModelChange(
  options: readonly AgentModelOption[] | null | undefined,
  savedReasoning: string | null | undefined,
): string | undefined {
  if (!savedReasoning) return undefined;
  if (options?.some((option) => option.id === savedReasoning)) {
    return savedReasoning;
  }
  const savedLevel = reasoningEffortLevelForOption(savedReasoning);
  if (!savedLevel) return undefined;
  const savedIndex = REASONING_EFFORT_LEVELS.indexOf(savedLevel);
  for (let index = savedIndex; index >= 0; index -= 1) {
    const optionId = reasoningEffortOptionId(
      options,
      REASONING_EFFORT_LEVELS[index]!,
    );
    if (optionId) return optionId;
  }
  return undefined;
}
