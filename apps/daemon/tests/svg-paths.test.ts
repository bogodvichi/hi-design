import { describe, expect, it } from 'vitest';
import type { SvgPathOperand, SvgPathOperation } from '@open-design/contracts';
import { runSvgPaths } from '../src/routes/svg-paths.js';

const rect: SvgPathOperand = { type: 'rect', x: 0, y: 0, width: 20, height: 20 };
const upper: SvgPathOperand = { ...rect, matrix: [1, 0, 0, 1, 10, 0] };
const run = (operation: SvgPathOperation, ...shapes: SvgPathOperand[]) => runSvgPaths({ operation, shapes });

describe('SVG path jobs', () => {
  it('converts radii, open shapes and closed polygons without flattening arcs', async () => {
    const result = await run('convert', { ...rect, ry: 15 }, { type: 'ellipse', cx: 20, cy: 20, rx: 12, ry: 8 },
      { type: 'polyline', points: [[0, 0], [3, 3]] }, { type: 'polygon', points: [[0, 0], [3, 3], [6, 0]] });
    expect(result).toEqual({ paths: [expect.stringMatching(/A10 10/), expect.stringMatching(/A12 8/), 'M0 0L3 3', 'M0 0L3 3L6 0z'] });
  });
  it('handles all four operations on transformed elements in bottom layer units', async () => {
    expect(await run('unite', rect, upper)).toEqual({ paths: ['M0,0h30v20h-30z'] });
    expect(await run('subtract', rect, upper)).toEqual({ paths: ['M0,0h10v20h-10z'] });
    expect(await run('intersect', rect, upper)).toEqual({ paths: ['M10,0h10v20h-10z'] });
    expect(await run('exclude', rect, upper)).toEqual({ paths: [expect.stringMatching(/zM.*z$/)] });
  });
  it('honors evenodd holes and multi-operand subtraction', async () => {
    const ring: SvgPathOperand = { type: 'path', d: 'M0 0H20V20H0ZM3 3H17V17H3Z', fillRule: 'evenodd' };
    expect(await run('intersect', ring, { type: 'circle', cx: 10, cy: 10, r: 3 })).toEqual({ error: 'empty' });
    expect(await run('subtract', rect, upper, { ...rect, x: -10 })).toEqual({ error: 'empty' });
  });
  it('refuses broken geometry, open subpaths and excessive work', async () => {
    expect(await run('subtract', rect, { type: 'path', d: 'M0 0L5 5M1 1L0 5Z' })).toEqual({ error: 'open' });
    expect(await run('unite', rect, { type: 'path', d: 'M20x' })).toEqual({ error: 'invalid' });
    expect(await run('unite', ...Array(65).fill(rect))).toEqual({ error: 'complex' });
    expect(await run('convert', { ...rect, width: -1 })).toEqual({ error: 'invalid' });
  });
  it('partitions overlapping areas and can split a compound into separate editable paths', async () => {
    const divided = await run('divide', rect, upper);
    expect(divided).toMatchObject({ sources: [0, 1, 1], paths: [expect.any(String), expect.any(String), expect.any(String)] });
    const compound = await run('compound', rect, upper);
    if ('error' in compound) throw new Error(compound.error);
    expect(await run('split', { type: 'path', d: compound.paths[0]! })).toEqual({
      paths: ['M0,0h20v20h-20z', 'M10,0h20v20h-20z'],
    });
  });
  it('outlines dashed strokes, offsets closed areas and simplifies a sampled line', async () => {
    const line: SvgPathOperand = { type: 'path', d: 'M0 0L5 0L10 0L15 0L20 0' };
    const stroke = { width: 2, cap: 'round' as const, dash: [4, 4] };
    const outlined = await runSvgPaths({ operation: 'outline', shapes: [line], stroke });
    expect(outlined).toEqual({ paths: [expect.stringMatching(/zM.*z$/)] });
    expect(await runSvgPaths({ operation: 'offset', shapes: [rect], distance: 1 })).toEqual({ paths: [expect.stringContaining('22')] });
    const simplified = await runSvgPaths({ operation: 'simplify', shapes: [line], tolerance: 1 });
    expect(simplified).toEqual({ paths: [expect.stringMatching(/^M0,0c[\d.]+,0 [\d.]+,0 20,0$/)] });
  });
});
