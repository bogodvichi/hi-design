// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaceholderCarousel } from '../../src/components/home-hero/PlaceholderCarousel';
import { DEFAULT_TYPEWRITER_TIMING } from '../../src/components/home-hero/placeholderScenarios';
import { VISUAL_STABILITY_STORAGE_KEY } from '../../src/utils/visualStability';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('PlaceholderCarousel', () => {
  it('reports the full prompt corresponding to a randomly selected short preview', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.75);
    const onScenarioChange = vi.fn();
    const selected = { id: 'second', text: 'Full project name', displayText: 'Full…name', chipId: 'document' };
    try {
      render(
        <PlaceholderCarousel
          active
          randomStart
          scenarios={[{ id: 'first', text: 'First', chipId: 'document' }, selected]}
          onScenarioChange={onScenarioChange}
        />,
      );
      expect(screen.getByTestId('home-hero-carousel')).toHaveTextContent('Full…name');
      expect(onScenarioChange).toHaveBeenLastCalledWith(selected);
    } finally {
      random.mockRestore();
    }
  });

  it('pins the first full scenario without scheduling carousel advances in visual stability mode', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    window.localStorage.setItem(VISUAL_STABILITY_STORAGE_KEY, '1');
    const onScenarioChange = vi.fn();

    render(
      <PlaceholderCarousel
        active
        scenarios={[
          { id: 'first', text: 'Pinned first scenario', chipId: 'document' },
          { id: 'second', text: 'Second scenario', chipId: 'deck' },
        ]}
        onScenarioChange={onScenarioChange}
      />,
    );

    expect(screen.getByTestId('home-hero-carousel').textContent).toContain('Pinned first scenario');
    expect(onScenarioChange).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEFAULT_TYPEWRITER_TIMING.holdMs * 2);
    });

    expect(screen.getByTestId('home-hero-carousel').textContent).toContain('Pinned first scenario');
    expect(onScenarioChange).toHaveBeenCalledTimes(1);
  });
});

it('finishes typing, holding and deleting the current line before starting the recommendation', () => {
  vi.useFakeTimers();
  const local = [{ id: 'local', text: '门禁', chipId: 'project' }];
  const next = [{ id: 'ai', text: '补充告警规则', chipId: 'project' }];
  const change = vi.fn();
  const { rerender, container } = render(
    <PlaceholderCarousel active scenarios={local} onScenarioChange={change} />,
  );
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const { typeMs, holdMs, deleteMs, pauseMs } = DEFAULT_TYPEWRITER_TIMING;
  advance(typeMs);
  expect(container.textContent).toBe('门');
  rerender(<PlaceholderCarousel active scenarios={local} nextScenarios={next} onScenarioChange={change} />);
  advance(typeMs);
  expect(container.textContent).toBe('门禁');
  advance(holdMs);
  advance(deleteMs);
  advance(deleteMs);
  expect(container.textContent).toBe('门');
  advance(deleteMs);
  expect(container.textContent).toBe('');
  expect(change).toHaveBeenCalledTimes(1);
  advance(pauseMs);
  advance(typeMs);
  advance(typeMs);
  expect(change).toHaveBeenLastCalledWith(next[0]);
  expect(container.textContent).toBe('补');
  rerender(<PlaceholderCarousel active scenarios={local} onScenarioChange={change} />);
  expect(change).toHaveBeenLastCalledWith(local[0]);
});
