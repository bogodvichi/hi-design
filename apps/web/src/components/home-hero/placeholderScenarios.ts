// Home composer placeholder carousel — data + pure typewriter state machine.
//
// The empty Home composer rotates a set of scenario placeholders with a
// typewriter effect (type → hold → delete → next). Each scenario is bound to
// one of the create-rail templates (see `home-hero/chips.ts`): when the user
// presses Send on an empty composer while a scenario is showing, HomeView
// seeds the prompt with that scenario's text AND binds its template, so a
// single click creates a fully-routed project — the low-cost "just start"
// path mirrored from Claude Design's rotating placeholder.
//
// Copy is localised: each scenario carries a `textKey` into the i18n Dict
// (`homeHero.carousel.*`), resolved with `t()` at render time in HomeHero so
// the typed placeholder AND the submitted query follow the user's locale. The
// resolved `{ id, text, chipId, prototypeSubtypeId? }` shape
// (PlaceholderScenario) is what flows to the carousel and the submit path.
//
// `chipId` must match an `apply-scenario` create chip id in `HOME_HERO_CHIPS`,
// and `prototypeSubtypeId` — when a line belongs to one of that chip's
// second-level scenes rather than to the chip at large — a scene slug under it;
// `home-hero-placeholder-scenarios.test.ts` asserts every binding resolves and
// every `textKey` is present in the English Dict, so a renamed chip or a
// missing translation can't silently break the one-click create.

import type { Dict } from '../../i18n/types';
import type { ChatSessionMode, WorkspaceCollabContext } from '@open-design/contracts';

// A scenario after its copy has been resolved through `t()`. Carousel display
// and the submit path consume this shape.
export interface PlaceholderScenario {
  // Stable key (React list key + test selector).
  id: string;
  // The localized text typed into the placeholder AND sent as the project query.
  text: string;
  // Only the preview may abbreviate a long name. Send always uses text.
  displayText?: string;
  // Create-rail chip id the scenario binds on submit (the "template").
  chipId: string;
  // Second-level scene under `chipId` the scenario belongs to, when it is
  // specific to one (Mobile app, Wireframe). Submitting binds the parent chip
  // with this scene selected — the scene is a metadata refinement of the
  // template, not a template of its own.
  prototypeSubtypeId?: string;
  // Optional per-turn mode for in-project follow-up scenarios.
  sessionMode?: ChatSessionMode;
}

// The data table: stable id + i18n key + bound template. HomeHero maps each
// def's `textKey` through `t()` to build the resolved PlaceholderScenario list.
export interface PlaceholderScenarioDef {
  id: string;
  textKey: keyof Dict;
  chipId: string;
  prototypeSubtypeId?: string;
}

// i18n key for the idle hint shown as the editor's accessible placeholder while
// the visual carousel animates on top. Not part of the rotation — it is
// instructional copy ("here is what you can do"), not a submittable query, so
// it never binds a template.
export const PLACEHOLDER_BASE_HINT_KEY: keyof Dict = 'homeHero.carousel.hint';

export const PLACEHOLDER_SCENARIO_DEFS: ReadonlyArray<PlaceholderScenarioDef> = [
  { id: 'patrolNeeds', textKey: 'homeHero.carousel.patrolNeeds', chipId: 'document' },
  { id: 'playbackResearch', textKey: 'homeHero.carousel.playbackResearch', chipId: 'document' },
  { id: 'campusOverview', textKey: 'homeHero.carousel.campusOverview', chipId: 'prototype' },
  { id: 'playbackHtml', textKey: 'homeHero.carousel.playbackHtml', chipId: 'prototype' },
  { id: 'alarmFlow', textKey: 'homeHero.carousel.alarmFlow', chipId: 'document' },
  { id: 'deviceTests', textKey: 'homeHero.carousel.deviceTests', chipId: 'document' },
  { id: 'entryFlow', textKey: 'homeHero.carousel.entryFlow', chipId: 'document' },
  { id: 'cameraSetup', textKey: 'homeHero.carousel.cameraSetup', chipId: 'prototype' },
  { id: 'competitorReview', textKey: 'homeHero.carousel.competitorReview', chipId: 'document' },
  { id: 'monitorGrid', textKey: 'homeHero.carousel.monitorGrid', chipId: 'prototype', prototypeSubtypeId: 'wireframe' },
  { id: 'alarmRequirements', textKey: 'homeHero.carousel.alarmRequirements', chipId: 'document' },
  { id: 'entryHtml', textKey: 'homeHero.carousel.entryHtml', chipId: 'prototype' },
  { id: 'operatorResearch', textKey: 'homeHero.carousel.operatorResearch', chipId: 'document' },
  { id: 'alarmMobile', textKey: 'homeHero.carousel.alarmMobile', chipId: 'prototype', prototypeSubtypeId: 'mobile' },
  { id: 'offlineCases', textKey: 'homeHero.carousel.offlineCases', chipId: 'document' },
  { id: 'securityNavigation', textKey: 'homeHero.carousel.securityNavigation', chipId: 'prototype', prototypeSubtypeId: 'wireframe' },
  { id: 'deviceList', textKey: 'homeHero.carousel.deviceList', chipId: 'prototype' },
  { id: 'monitorReview', textKey: 'homeHero.carousel.monitorReview', chipId: 'document' },
  { id: 'statusLabels', textKey: 'homeHero.carousel.statusLabels', chipId: 'prototype' },
  { id: 'securityDeck', textKey: 'homeHero.carousel.securityDeck', chipId: 'deck' },
];

const IRDMS_SCENARIOS: ReadonlyArray<PlaceholderScenarioDef> = [
  { id: 'iterationNeeds', textKey: 'homeHero.carousel.iterationNeeds', chipId: 'document' },
  { id: 'iterationFlow', textKey: 'homeHero.carousel.iterationFlow', chipId: 'prototype' },
  { id: 'iterationResearch', textKey: 'homeHero.carousel.iterationResearch', chipId: 'document' },
  { id: 'iterationScreens', textKey: 'homeHero.carousel.iterationScreens', chipId: 'document' },
  { id: 'iterationReview', textKey: 'homeHero.carousel.iterationReview', chipId: 'deck' },
  { id: 'iterationTasks', textKey: 'homeHero.carousel.iterationTasks', chipId: 'document' },
  { id: 'iterationHtml', textKey: 'homeHero.carousel.iterationHtml', chipId: 'prototype' },
  { id: 'iterationScope', textKey: 'homeHero.carousel.iterationScope', chipId: 'document' },
  { id: 'iterationAcceptance', textKey: 'homeHero.carousel.iterationAcceptance', chipId: 'document' },
  { id: 'iterationBackground', textKey: 'homeHero.carousel.iterationBackground', chipId: 'document' },
  { id: 'iterationPlan', textKey: 'homeHero.carousel.iterationPlan', chipId: 'document' },
  { id: 'iterationSummary', textKey: 'homeHero.carousel.iterationSummary', chipId: 'deck' },
];

export interface BuildPlaceholderScenariosInput {
  activeChipId: string | null;
  // Second-level scene selected under `activeChipId`, when it has one.
  activePrototypeSubtypeId?: string | null;
  irdmsProjectName?: string;
  resolveTextKey: (key: keyof Dict, vars?: Record<string, string | number>) => string;
  examplesForChip?: (chipId: string) => ReadonlyArray<string>;
  fallbackForChip?: (chipId: string) => string | null;
}

export function irdmsPromptName(
  context: Pick<WorkspaceCollabContext, 'workspaceKind' | 'workspaceId' | 'workspaceName' | 'teamName' | 'isDefaultTeam'> | null,
): string | undefined {
  if (context?.workspaceKind !== 'irdms' || context.isDefaultTeam) return;
  return [context.workspaceName, context.teamName]
    .map(name => name?.trim())
    .find(name => name && name !== context.workspaceId);
}

export function shortPromptName(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= 16) return name;
  return chars.slice(0, 7).join('') + '…' + chars.slice(-8).join('');
}

export function buildPlaceholderScenarios({
  activeChipId,
  activePrototypeSubtypeId = null,
  resolveTextKey,
  examplesForChip = () => [],
  fallbackForChip = () => null,
  irdmsProjectName,
}: BuildPlaceholderScenariosInput): PlaceholderScenario[] {
  const name = irdmsProjectName?.trim();
  const shortName = name && shortPromptName(name);
  const scenarioDefs = name ? IRDMS_SCENARIOS : PLACEHOLDER_SCENARIO_DEFS;
  function resolveScenario({ textKey, ...scenario }: PlaceholderScenarioDef): PlaceholderScenario {
    return {
      ...scenario,
      text: resolveTextKey(textKey, name ? { name } : undefined),
      ...(shortName && shortName !== name ? { displayText: resolveTextKey(textKey, { name: shortName }) } : {}),
    };
  }
  if (activeChipId) {
    // A selected scene narrows its parent's lines to its own — but only when it
    // curates some. A scene with no lines of its own (Dashboards, Apps, …)
    // keeps showing the parent's, which in turn never include another scene's.
    const sceneScenarioDefs = activePrototypeSubtypeId
      ? scenarioDefs.filter(
          (def) =>
            def.chipId === activeChipId && def.prototypeSubtypeId === activePrototypeSubtypeId,
        )
      : [];
    const chipScenarioDefs = sceneScenarioDefs.length > 0
      ? sceneScenarioDefs
      : scenarioDefs.filter((def) => def.chipId === activeChipId && !def.prototypeSubtypeId);
    if (chipScenarioDefs.length > 0) {
      return chipScenarioDefs.map(resolveScenario);
    }
    const examples = examplesForChip(activeChipId);
    if (examples.length > 0) {
      return examples.map((text, index) => ({
        id: `${activeChipId}-prompt-example-${index + 1}`,
        chipId: activeChipId,
        text,
      }));
    }
    const fallback = fallbackForChip(activeChipId);
    return fallback
      ? [{ id: `${activeChipId}-fallback`, chipId: activeChipId, text: fallback }]
      : [];
  }

  return scenarioDefs.map(resolveScenario);
}

// ---- Typewriter state machine (pure, so it is unit-testable) --------------

export type TypewriterPhase = 'typing' | 'holding' | 'deleting' | 'pausing';

export interface TypewriterState {
  // Index into the scenario list.
  index: number;
  // Number of visible characters of the current scenario's text.
  charCount: number;
  phase: TypewriterPhase;
}

export interface TypewriterTiming {
  // Per-character delay while typing.
  typeMs: number;
  // Per-character delay while deleting (faster than typing reads as decisive).
  deleteMs: number;
  // Dwell once a line is fully typed.
  holdMs: number;
  // Gap after a line is fully deleted, before the next line starts.
  pauseMs: number;
}

export const DEFAULT_TYPEWRITER_TIMING: TypewriterTiming = {
  typeMs: 50,
  deleteMs: 20,
  holdMs: 3000,
  pauseMs: 400,
};

export function initialTypewriterState(): TypewriterState {
  return { index: 0, charCount: 0, phase: 'typing' };
}

// Advance the machine one step and report how long to wait before applying it.
// `length` is the current scenario's text length; `count` is the scenario
// count (for wraparound). With `reducedMotion`, the per-character animation
// collapses to whole-line swaps held for `holdMs` (the caller renders the full
// text rather than a `slice`).
export function advanceTypewriter(
  state: TypewriterState,
  length: number,
  count: number,
  timing: TypewriterTiming,
  reducedMotion: boolean,
): { state: TypewriterState; delayMs: number } {
  if (count <= 0) return { state, delayMs: timing.holdMs };
  if (reducedMotion) {
    // Hold the current line, then jump straight to the next one.
    return {
      state: { index: (state.index + 1) % count, charCount: length, phase: 'holding' },
      delayMs: timing.holdMs,
    };
  }
  switch (state.phase) {
    case 'typing':
      if (state.charCount < length) {
        return { state: { ...state, charCount: state.charCount + 1 }, delayMs: timing.typeMs };
      }
      return { state: { ...state, phase: 'holding' }, delayMs: timing.holdMs };
    case 'holding':
      return { state: { ...state, phase: 'deleting' }, delayMs: timing.deleteMs };
    case 'deleting':
      if (state.charCount > 0) {
        return { state: { ...state, charCount: state.charCount - 1 }, delayMs: timing.deleteMs };
      }
      return { state: { ...state, phase: 'pausing' }, delayMs: timing.pauseMs };
    case 'pausing':
    default:
      return {
        state: { index: (state.index + 1) % count, charCount: 0, phase: 'typing' },
        delayMs: timing.typeMs,
      };
  }
}
