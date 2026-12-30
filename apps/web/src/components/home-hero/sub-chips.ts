// Scene IDs survive in saved drafts, cross-page requests and carousel submissions.
import type { ProjectMetadata } from '@open-design/contracts';
import type { HomeHeroChip } from './chips';

export interface HomeHeroSubChip {
  slug: string;
  projectMetadata?: Omit<Partial<ProjectMetadata>, 'kind'>;
}

const PROTOTYPE_SUB_CHIPS: readonly HomeHeroSubChip[] = [
  { slug: 'landing-marketing' },
  { slug: 'business-dashboards' },
  {
    slug: 'mobile',
    // Frames the screens for handheld viewports; the Prototype task profile
    // already carries mobile guidance down to touch reach and breakpoints.
    projectMetadata: { platform: 'auto', platformTargets: ['mobile-ios', 'mobile-android'] },
  },
  {
    slug: 'wireframe',
    // Keeps the agent in structural/greybox territory instead of jumping to
    // high-fidelity styling; the Prototype task profile downgrades its content
    // and interaction-state requirements for exactly this fidelity.
    projectMetadata: { fidelity: 'wireframe' },
  },
  { slug: 'app-prototypes' },
  { slug: 'developer-tools' },
  { slug: 'brand-design' },
  { slug: 'docs-reports' },
];

export function prototypeSubChipForSlug(slug: string | null): HomeHeroSubChip | null {
  if (!slug) return null;
  return PROTOTYPE_SUB_CHIPS.find((item) => item.slug === slug) ?? null;
}

/**
 * Retired first-level chip ids and the Prototype scene each one became.
 *
 * `mobile` and `wireframe` were top-level Home task types until the creation
 * hierarchy moved them under Prototype; they are scenes now and carry no chip
 * id of their own. The two strings survive here for one reason only: they are
 * already sitting in users' persisted composer drafts and in queued
 * cross-surface intents. Nothing new belongs in this table — a scene that never
 * shipped as a chip has no legacy id to fold.
 */
const LEGACY_TASK_TYPE_CHIP_SCENE_SLUGS: Readonly<Record<string, string>> = {
  mobile: 'mobile',
  wireframe: 'wireframe',
};

/**
 * The Prototype scene a retired top-level chip id became, or `null` for every
 * live chip id.
 *
 * Applied wherever a chip id arrives from outside the live catalog — a
 * persisted draft, a queued intent, the placeholder-carousel table — so those
 * ids are folded onto `prototype` + scene BEFORE anything tries to look them up
 * in `HOME_HERO_CHIPS`, where they no longer exist.
 */
export function legacyPrototypeSceneForChipId(chipId: string | null): HomeHeroSubChip | null {
  if (!chipId) return null;
  const slug = LEGACY_TASK_TYPE_CHIP_SCENE_SLUGS[chipId];
  return slug ? prototypeSubChipForSlug(slug) : null;
}

/**
 * The project metadata a task type stamps once a second-level scene refines it.
 *
 * A scene refines WHAT to build, never WHETHER the parent's product route
 * applies, so the parent owns `kind` (and everything else it already stamps)
 * and the scene may only layer its own fields on top. With no scene — or a
 * scene that stamps nothing — this is exactly what the bare parent stamps.
 */
export function prototypeSceneProjectMetadata(
  parent: HomeHeroChip,
  scene: HomeHeroSubChip | null,
): ProjectMetadata | null {
  const action = parent.action;
  const bindsProject =
    action.kind === 'apply-scenario' || action.kind === 'apply-figma-migration';
  const parentMetadata = bindsProject ? action.projectMetadata ?? null : null;
  const refinement = scene?.projectMetadata;
  if (!refinement) return parentMetadata;
  if (parentMetadata) return { ...parentMetadata, ...refinement };
  if (!bindsProject) return null;
  return { kind: action.projectKind, ...refinement };
}
