'use client';

import { useEffect, useRef, useState } from 'react';
import {
  advanceTypewriter,
  DEFAULT_TYPEWRITER_TIMING,
  initialTypewriterState,
  type PlaceholderScenario,
} from './placeholderScenarios';
import { isVisualStabilityMode } from '../../utils/visualStability';

// Reports the OS "reduce motion" preference, live. SSR/jsdom without
// matchMedia falls back to false (animate) — the animation is purely
// decorative, so a missing matcher must not crash the home composer.
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(query.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    // addEventListener is the modern API; addListener is the Safari<14 fallback.
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    query.addListener(onChange);
    return () => query.removeListener(onChange);
  }, []);
  return reduced;
}

interface Props {
  scenarios: ReadonlyArray<PlaceholderScenario>;
  // Asynchronous recommendations take over at the next line boundary.
  nextScenarios?: ReadonlyArray<PlaceholderScenario>;
  randomStart?: boolean;
  // When false the carousel stops and renders nothing (the editor shows its
  // own static placeholder instead). The parent gates this on "empty composer,
  // nothing else bound".
  active: boolean;
  // Fired whenever the displayed scenario changes (including on first show).
  onScenarioChange: (scenario: PlaceholderScenario) => void;
  // The user has put a cursor in the editor. Typing animation stops and the
  // overlay hides: once someone is about to type, a second stream of text
  // animating under their caret reads as a second cursor (#118). The parent
  // keeps `active` true so Send still submits the current scenario from an
  // empty composer — this only silences the animation.
  paused?: boolean;
  // Hide the decorative caret when the editor already owns the visible caret.
  showCaret?: boolean;
}

// Pointer-events-none overlay that types the rotating scenario placeholders
// over the (empty) Lexical editor. It owns the per-character animation state so
// the frequent re-renders stay confined here and never touch the editor.
export function PlaceholderCarousel({
  scenarios: localScenarios,
  nextScenarios,
  randomStart = false,
  active,
  paused = false,
  showCaret = true,
  onScenarioChange,
}: Props) {
  const reducedMotion = usePrefersReducedMotion();
  const visualStabilityMode = isVisualStabilityMode();
  const [state, setState] = useState(initialTypewriterState);
  const [applied, setApplied] = useState<Props['nextScenarios']>();
  // A late response must not restart the current character or hold timer.
  const pending = useRef(nextScenarios);
  pending.current = nextScenarios;
  const scenarios = nextScenarios?.length && (visualStabilityMode || applied === nextScenarios)
    ? nextScenarios : localScenarios;
  const [seed] = useState(Math.random);
  const offset = randomStart && !visualStabilityMode ? Math.floor(seed * scenarios.length) : 0;
  const scenario = scenarios.length ? scenarios[(state.index + offset) % scenarios.length] : undefined;
  const text = scenario?.displayText ?? scenario?.text ?? '';
  const onChangeRef = useRef(onScenarioChange);
  onChangeRef.current = onScenarioChange;
  const reportedIndexRef = useRef(-1);

  // Reset to the starting scenario whenever the carousel is (re)activated, so a
  // user who types then clears the composer sees it start fresh.
  useEffect(() => {
    if (!active) {
      reportedIndexRef.current = -1;
      setState(initialTypewriterState());
    }
  }, [active]);

  // Restart from the starting scenario whenever the pool changes — e.g. a
  // different template is selected, which swaps the scenario set. (The parent
  // memoises the array, so this fires only on a real switch, not every render.)
  useEffect(() => {
    reportedIndexRef.current = -1;
    setState(initialTypewriterState());
  }, [scenarios]);

  // Report the active scenario up on every index change (incl. first show).
  // Pausing only hides/stops the decorative animation: the parent still needs
  // the current scenario so an empty, focused composer remains submittable.
  useEffect(() => {
    if (!active || scenarios.length === 0) return;
    if (scenario && reportedIndexRef.current !== state.index) {
      reportedIndexRef.current = state.index;
      onChangeRef.current(scenario);
    }
  }, [active, state.index, scenarios, scenario]);

  // Drive the machine: each committed state schedules the next step. Changing
  // state re-runs this effect, whose cleanup clears the prior timer — so the
  // chain self-sustains without overlapping timers (StrictMode-safe).
  useEffect(() => {
    if (!active || paused || visualStabilityMode || scenarios.length === 0) return;
    const { state: nextState, delayMs } = advanceTypewriter(
      state,
      text.length,
      scenarios.length,
      DEFAULT_TYPEWRITER_TIMING,
      reducedMotion,
    );
    const timer = window.setTimeout(() => {
      const next = pending.current;
      if ((reducedMotion || state.phase === 'pausing') && next?.length && next !== scenarios) {
        setApplied(next);
        setState(initialTypewriterState());
      } else {
        setState(nextState);
      }
    }, Math.max(16, delayMs));
    return () => window.clearTimeout(timer);
  }, [active, paused, state, scenarios, text, reducedMotion, visualStabilityMode]);

  if (!active || paused || scenarios.length === 0) return null;
  if (!scenario) return null;
  const visible = reducedMotion || visualStabilityMode
    ? text
    : text.slice(0, state.charCount);
  return (
    <div className="home-hero__carousel" aria-hidden="true" data-testid="home-hero-carousel">
      <span className="home-hero__carousel-text">{visible}</span>
      {showCaret ? <span className="home-hero__carousel-caret" /> : null}
    </div>
  );
}
