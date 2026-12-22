import { describe, expect, it } from 'vitest';

import { NET_DIFF_MAX_BYTES, computeNetDiff } from '../../../src/services/source-sync/net-diff.js';

describe('computeNetDiff', () => {
  it('reports no change for identical content', () => {
    expect(computeNetDiff('a\nb\n', 'a\nb\n')).toEqual({
      changed: false,
      diff: '',
      truncated: false,
      addedLines: 0,
      removedLines: 0,
    });
  });

  it('treats a line-ending change as no change in content order', () => {
    const result = computeNetDiff('a\r\nb', 'a\nb');
    expect(result.changed).toBe(true);
    expect(result.addedLines).toBe(0);
    expect(result.removedLines).toBe(0);
  });

  it('describes a changed line with surrounding context', () => {
    const before = Array.from({ length: 15 }, (_, index) => `line ${index}`).join('\n');
    const after = before.replace('line 7', 'LINE 7');
    const result = computeNetDiff(before, after);
    expect(result.changed).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.diff).toContain('-line 7');
    expect(result.diff).toContain('+LINE 7');
    expect(result.diff).toContain(' line 6');
    expect(result.diff).toContain(' line 8');
    // Unrelated far-away lines stay out of the description.
    expect(result.diff).not.toContain('line 0');
    expect(result.diff).not.toContain('line 14');
  });

  it('keeps a pure insertion and a pure deletion apart', () => {
    const inserted = computeNetDiff('a\nc', 'a\nb\nc');
    expect(inserted.diff).toContain('+b');
    expect(inserted.diff).not.toContain('-');
    const deleted = computeNetDiff('a\nb\nc', 'a\nc');
    expect(deleted.diff).toContain('-b');
    expect(deleted.diff).not.toContain('+');
  });

  it('summarizes a change that is too large for an exact script', () => {
    const before = Array.from({ length: 4_000 }, (_, index) => `before ${index}`).join('\n');
    const after = Array.from({ length: 4_000 }, (_, index) => `after ${index}`).join('\n');
    const result = computeNetDiff(before, after);
    expect(result.changed).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.diff).toContain('changed span starts at line 1');
    expect(result.diff.length).toBeLessThan(NET_DIFF_MAX_BYTES);
  });

  it('bounds the description of a single enormous line', () => {
    const before = 'x'.repeat(200_000);
    const after = 'y'.repeat(200_000);
    const result = computeNetDiff(before, after);
    expect(result.changed).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff, 'utf8')).toBeLessThanOrEqual(NET_DIFF_MAX_BYTES + 32);
  });

  it('stays bounded when a mid-sized edit overflows the byte budget', () => {
    const before = Array.from({ length: 900 }, (_, index) => `before ${index} ${'p'.repeat(200)}`).join('\n');
    const after = Array.from({ length: 900 }, (_, index) => `after ${index} ${'q'.repeat(200)}`).join('\n');
    const result = computeNetDiff(before, after);
    expect(result.changed).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff, 'utf8')).toBeLessThanOrEqual(NET_DIFF_MAX_BYTES + 32);
  });
});
