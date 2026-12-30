import { describe, expect, it } from 'vitest';
import { automaticStrategyTaskProfileForRouteId } from '@open-design/contracts';
import {
  legacyPrototypeSceneForChipId,
  prototypeSceneProjectMetadata,
  prototypeSubChipForSlug,
} from '../src/components/home-hero/sub-chips';
import { findChip, HOME_HERO_CHIPS } from '../src/components/home-hero/chips';

const savedScenes = [
  'landing-marketing', 'business-dashboards', 'mobile', 'wireframe',
  'app-prototypes', 'developer-tools', 'brand-design', 'docs-reports',
];

it('recognizes saved scenes and only refines mobile and wireframe metadata', () => {
  const scenes = savedScenes.map(prototypeSubChipForSlug);
  expect(scenes.map(scene => scene?.slug)).toEqual(savedScenes);
  expect(scenes.filter(scene => scene?.projectMetadata).map(scene => scene?.slug))
    .toEqual(['mobile', 'wireframe']);
  expect(prototypeSubChipForSlug('unknown')).toBeNull();
});

describe('prototypeSceneProjectMetadata', () => {
  const prototypeChip = findChip('prototype')!;

  it('stamps exactly the parent task type when no scene refines it', () => {
    // 原型 itself stamps nothing beyond the kind the create flow derives, so a
    // scene-less pick must not gain metadata just by going through the merge.
    expect(prototypeSceneProjectMetadata(prototypeChip, null)).toBeNull();
    expect(prototypeSceneProjectMetadata(prototypeChip, prototypeSubChipForSlug('app-prototypes')))
      .toBeNull();
  });

  it('stamps the parent kind plus the scene refinement, and nothing else', () => {
    // The exact metadata these two scenes stamped as first-level chips. This is
    // the whole contract of the second-level rail: same route, same plugin,
    // same project kind, plus the one thing the scene refines. `toEqual` pins
    // that no extra field is introduced, `JSON.stringify` that not even the key
    // order moved (project metadata is persisted and compared as JSON).
    const mobile = prototypeSceneProjectMetadata(
      prototypeChip,
      prototypeSubChipForSlug('mobile'),
    );
    expect(mobile).toEqual({
      kind: 'prototype',
      platform: 'auto',
      platformTargets: ['mobile-ios', 'mobile-android'],
    });
    expect(JSON.stringify(mobile)).toBe(
      '{"kind":"prototype","platform":"auto","platformTargets":["mobile-ios","mobile-android"]}',
    );

    const wireframe = prototypeSceneProjectMetadata(
      prototypeChip,
      prototypeSubChipForSlug('wireframe'),
    );
    expect(wireframe).toEqual({ kind: 'prototype', fidelity: 'wireframe' });
    expect(JSON.stringify(wireframe)).toBe('{"kind":"prototype","fidelity":"wireframe"}');
  });

  it('lets the parent keep the fields the scene does not refine', () => {
    // Witness for a parent that already stamps metadata of its own: a scene
    // layers onto it rather than replacing it, and can never restate `kind`.
    const webClone = findChip('web-clone')!;
    expect(prototypeSceneProjectMetadata(webClone, prototypeSubChipForSlug('wireframe')))
      .toEqual({ kind: 'prototype', intent: 'web-clone', fidelity: 'wireframe' });
    expect(prototypeSceneProjectMetadata(webClone, null))
      .toEqual({ kind: 'prototype', intent: 'web-clone' });
  });
});

describe('legacyPrototypeSceneForChipId', () => {
  it('folds the two retired top-level chip ids onto the scenes they became', () => {
    // Persisted composer drafts and queued cross-surface intents still carry
    // these ids; the scenes themselves are no longer chips.
    expect(legacyPrototypeSceneForChipId('mobile')?.slug).toBe('mobile');
    expect(legacyPrototypeSceneForChipId('wireframe')?.slug).toBe('wireframe');
    expect(findChip('mobile')).toBeUndefined();
    expect(findChip('wireframe')).toBeUndefined();
  });

  it('leaves every live chip id — and no id at all — alone', () => {
    for (const chip of HOME_HERO_CHIPS) {
      expect(legacyPrototypeSceneForChipId(chip.id), chip.id).toBeNull();
    }
    expect(legacyPrototypeSceneForChipId('landing-marketing')).toBeNull();
    expect(legacyPrototypeSceneForChipId(null)).toBeNull();
  });

  it('routes exactly the product-owned OD Next task types and nothing else', () => {
    // Full catalog sweep: a chip id IS a first-level task type now, so the
    // automatic route set is read straight off the catalog. It must not
    // silently grow when a chip is added.
    const routed = HOME_HERO_CHIPS
      .filter((chip) => automaticStrategyTaskProfileForRouteId(chip.id) !== null)
      .map((chip) => chip.id)
      .sort();
    expect(routed).toEqual(['deck', 'prototype']);
    // And a second-level scene has no id of its own to route by, so it can
    // neither claim a route nor strand its parent's.
    for (const slug of savedScenes) {
      expect(automaticStrategyTaskProfileForRouteId(slug), slug).toBeNull();
    }
  });
});
