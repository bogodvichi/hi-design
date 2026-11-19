import { describe, expect, it } from 'vitest';
import { distributeFileTabWidths, fileTabRevealDelta } from '../src/file-tabs-layout';

describe('file tab width allocation', () => {
  const fixed = { id: 'design-files', fixedWidth: 95 };
  it('reserves the unchanged root width and gaps, caps files at 240, and leaves spare space', () => {
    expect(distributeFileTabWidths([fixed, { id: 'a' }, { id: 'b' }], 1000)).toEqual([95, 240, 240]);
  });
  it('compresses equally until the minimum then overflows', () => {
    const tabs = [fixed, { id: 'a' }, { id: 'b' }];
    expect(distributeFileTabWidths(tabs, 403)).toEqual([95, 150, 150]);
    expect(distributeFileTabWidths(tabs, 200)).toEqual([95, 90, 90]);
  });
  it('reserves oversized actions or renaming before sharing the remainder', () => {
    expect(distributeFileTabWidths([fixed, { id: 'rename', minimumWidth: 160 }, { id: 'a' }], 300)).toEqual([95, 160, 90]);
    expect(distributeFileTabWidths([{ id: 'badge', minimumWidth: 290 }, { id: 'a' }, { id: 'b' }], 608)).toEqual([290, 155, 155]);
  });
  it('reveals the active tab beyond overlay arrows without moving already visible content', () => {
    expect(fileTabRevealDelta({ left: 0, right: 300 }, { left: 0, right: 95 }, 28)).toBe(-28);
    expect(fileTabRevealDelta({ left: 0, right: 300 }, { left: 240, right: 330 }, 28)).toBe(58);
    expect(fileTabRevealDelta({ left: 0, right: 300 }, { left: 60, right: 200 }, 28)).toBe(0);
  });
});
