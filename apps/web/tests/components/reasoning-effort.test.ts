import { describe, expect, it } from 'vitest';
import {
  REASONING_EFFORT_LEVELS,
  defaultReasoningEffortLevel,
  reasoningEffortLevels,
  reasoningEffortForModelChange,
  reasoningEffortOptionId,
  selectedReasoningEffortLevel,
} from '../../src/components/reasoningEffort';

const options = (ids: string[]) => ids.map((id) => ({ id, label: id }));

describe('reasoning effort levels', () => {
  it('only ever exposes the four canonical stops', () => {
    expect(REASONING_EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('maps CLI ids onto the canonical stops and drops off/default', () => {
    expect(
      reasoningEffortLevels(
        options(['default', 'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
      ),
    ).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(reasoningEffortLevels(options(['minimal', 'x-high']))).toEqual(['low', 'xhigh']);
    expect(reasoningEffortLevels(undefined)).toEqual([]);
  });

  it('prefers the exact CLI id for a stop', () => {
    expect(reasoningEffortOptionId(options(['minimal', 'low']), 'low')).toBe('low');
    expect(reasoningEffortOptionId(options(['max']), 'xhigh')).toBe('max');
    expect(reasoningEffortOptionId(options(['medium']), 'high')).toBeUndefined();
  });

  it('defaults to medium when the CLI supports it, otherwise the lowest stop', () => {
    expect(defaultReasoningEffortLevel(options(['low', 'high']))).toBe('low');
    expect(defaultReasoningEffortLevel(options(['high', 'xhigh']))).toBe('high');
    expect(defaultReasoningEffortLevel(options(['low', 'medium', 'high']))).toBe('medium');
  });

  it('falls back to the default level when nothing is saved', () => {
    expect(selectedReasoningEffortLevel(options(['medium', 'high']), undefined)).toBe('medium');
    expect(selectedReasoningEffortLevel(options(['low', 'high']), 'default')).toBe('low');
    expect(selectedReasoningEffortLevel(options(['low', 'high']), 'high')).toBe('high');
  });

  it('keeps the selected effort when the next model supports it', () => {
    expect(
      reasoningEffortForModelChange(
        options(['low', 'medium', 'high', 'xhigh']),
        'high',
      ),
    ).toBe('high');
    expect(
      reasoningEffortForModelChange(options(['minimal', 'low']), 'minimal'),
    ).toBe('minimal');
  });

  it('downgrades only as far as needed for the next model', () => {
    expect(
      reasoningEffortForModelChange(options(['low', 'medium', 'high']), 'xhigh'),
    ).toBe('high');
    expect(
      reasoningEffortForModelChange(options(['low', 'max']), 'high'),
    ).toBe('low');
    expect(
      reasoningEffortForModelChange(options(['minimal']), 'medium'),
    ).toBe('minimal');
    expect(
      reasoningEffortForModelChange(options(['max']), 'xhigh'),
    ).toBe('max');
  });

  it('clears the effort only when no equal or lower supported level exists', () => {
    expect(
      reasoningEffortForModelChange(options(['medium', 'high']), 'low'),
    ).toBeUndefined();
    expect(
      reasoningEffortForModelChange(options(['low', 'medium']), undefined),
    ).toBeUndefined();
    expect(
      reasoningEffortForModelChange(options([]), 'xhigh'),
    ).toBeUndefined();
  });
});
