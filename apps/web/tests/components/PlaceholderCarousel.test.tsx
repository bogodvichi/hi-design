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
