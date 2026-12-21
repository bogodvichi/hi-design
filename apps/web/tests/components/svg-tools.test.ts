// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { readPath, pathText, movePoint, splitSegment, removePoint, penPoint, editArc, toggleArc } from '../../src/components/svg-editor/path-data';
import { readGradient, writeGradient, gradientPatch } from '../../src/components/svg-editor/svg-gradient';
import { editSvg } from '../../src/components/svg-editor/svg-document';
import { arcAxes, dragArc } from '../../src/components/svg-editor/arc-geometry';
import { insertStop, moveStop } from '../../src/edit-mode/gradient-stops';

describe('SVG path tools', () => {
  it('locates the rendered ellipse, including SVG radius correction and both arc flags', () => {
    const arc = { rx: 5, ry: 5, rotation: 0, large: false, sweep: true };
    const a = { x: -3, y: 0 }, b = { x: 3, y: 0 };
    expect(arcAxes(a, b, arc).center.y).toBeCloseTo(4);
    expect(arcAxes(a, b, { ...arc, large: true }).center.y).toBeCloseTo(-4);
    expect(arcAxes(a, b, { ...arc, sweep: false }).center.y).toBeCloseTo(-4);
    const scaled = arcAxes(a, b, { ...arc, rx: 1, ry: 2 });
    expect(scaled.rx).toBeCloseTo(3);
    expect(scaled.ry).toBeCloseTo(6);
    expect(scaled.center.x).toBeCloseTo(0);
  });

  it('projects radius drags along rotated axes and rotates around the initial center', () => {
    const arc = { rx: 10, ry: 5, rotation: 90, large: false, sweep: true };
    const axes = arcAxes({ x: 0, y: -10 }, { x: 0, y: 10 }, arc);
    expect(dragArc(axes, 'rx', { x: 0, y: 10 }, { x: -3, y: 16 })).toEqual({ rx: 16 });
    expect(dragArc(axes, 'ry', { x: 5, y: 0 }, { x: 9, y: 4 })).toEqual({ ry: 9 });
    expect(dragArc(axes, 'rotation', { x: 0, y: 20 }, { x: 20, y: 0 })).toEqual({ rotation: 0 });
  });

  it('edits only the selected arc, including both flags, without shifting relative endpoints', () => {
    const path = readPath('m10 20 a40 20 15 0 1 60 0 a10 10 0 1 0 20 0 z');
    const next = editArc(path, 1, { rx: 50.5, ry: 18, rotation: -35, large: true, sweep: false });
    expect(pathText(next)).toBe('M10 20 A50.5 18 -35 1 0 70 20 A10 10 0 1 0 90 20 Z');
    expect(pathText(path)).toContain('A40 20 15 0 1');
    expect(editArc(next, 1, { rx: -1 })).toBe(next);
    expect(editArc(next, 1, { rotation: NaN })).toBe(next);
    expect(pathText(toggleArc(next, 1))).toContain('M10 20 L70 20');
    expect(pathText(toggleArc(readPath('M0 0L20 0'), 1))).toMatch(/^M0 0 A\S+ \S+ 0 0 1 20 0$/);
  });
  it('expands relative and smooth curves while retaining arc flags and subpaths', () => {
    const path = readPath('m1 2 10 5h5v10q3 6 9 0t9 0z m8 2a10 5 0 0 0 6 7');
    expect(path[4]?.c1).toEqual({ x: 18, y: 21 });
    expect(path[5]?.c1).toEqual({ x: 29, y: 13 });
    expect(pathText(path)).toContain('Z M9 4 A10 5 0 0 0 15 11');
    expect(readPath('M0 0 C1 2 3 4 5 6 S8 9 10 11')[2]?.c1).toEqual({ x: 7, y: 8 });
  });

  it('splits without changing a cubic, moves its handles and preserves the other subpath', () => {
    const path = splitSegment(readPath('M0 0 C0 8 8 8 8 0 Z M20 20 L30 30'), 1);
    expect(pathText(path)).toBe('M0 0 C0 4 2 6 4 6 C6 6 8 4 8 0 Z M20 20 L30 30');
    expect(pathText(movePoint(path, 1, 'end', { x: 5, y: 8 }))).toContain('C0 4 3 8 5 8 C7 8');
    expect(pathText(removePoint(path, 0))).toBe('M4 6 C6 6 8 4 8 0 Z M20 20 L30 30');
    expect(pathText(removePoint(path, 4))).toBe(pathText(path));
  });

  it('uses mirrored pen handles and writes d as XML even with author styles', () => {
    const path = penPoint([{ kind: 'M', end: { x: 0, y: 0 } }], { x: 10, y: 10 }, { x: 14, y: 10 }, { x: 4, y: 0 });
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>path{stroke:red}</style><path/></svg>')!;
    expect(editSvg(doc, 0, { d: pathText(path) })).toContain('d="M0 0 C4 0 6 10 10 10"');
  });

  it('keeps both ends of a closed cubic together when moving its seam', () => {
    const path = readPath('M0 0 C1 2 3 4 5 6 L8 9 C9 8 2 1 0 0 Z');
    const expected = 'M1 1 C2 3 3 4 5 6 L8 9 C9 8 3 2 1 1 Z';
    expect(pathText(movePoint(path, 0, 'end', { x: 1, y: 1 }))).toBe(expected);
    expect(pathText(movePoint(path, 3, 'end', { x: 1, y: 1 }))).toBe(expected);
    expect(pathText(removePoint(path, 3))).toBe('M5 6 L8 9 Z');
  });
});

describe('SVG gradient tools', () => {
  it('inserts and constrains stops without replacing existing animated SVG stops', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg"><linearGradient id="g">
      <stop offset=".1" stop-color="#abc"><animate attributeName="offset"/></stop>
      <stop offset=".8" stop-color="#abc"/></linearGradient><path fill="url(#g)"/></svg>`)!;
    const gradient = readGradient(doc, 'url(#g)')!;
    const { stops, index } = insertStop(gradient.stops, 45);
    expect(index).toBe(1);
    expect(stops[1]).toEqual({ color: '#aabbcc', position: 45 });
    const moved = moveStop(stops, index, 95);
    expect(moved[1]?.position).toBe(80);
    const saved = parseSvg(writeGradient(doc, 0, 'fill', gradient, { ...gradient, stops: moved }))!;
    expect(saved.querySelectorAll('stop')).toHaveLength(3);
    expect(saved.querySelectorAll('stop animate')).toHaveLength(1);
  });
  it('preserves the length and center of a shortened gradient when changing its angle', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 0 400 200">
      <linearGradient id="g" gradientUnits="userSpaceOnUse" x1="40" x2="120" y1="30" y2="30"/>
      <rect fill="url(#g)"/></svg>`)!;
    const g = readGradient(doc, 'url(#g)')!;
    const moved = gradientPatch(g.coords, 'move', { x: -10, y: 42 });
    expect(moved).toEqual({ x1: '-10', x2: '70', y1: '42', y2: '42' });
    const rotated = parseSvg(writeGradient(doc, 0, 'fill', g, { ...g, direction: '180deg' }))!;
    const { start, end } = readGradient(rotated, 'url(#g)')!.coords;
    expect(start).toEqual({ x: 80, y: -10 });
    expect(end).toEqual({ x: 80, y: 70 });
  });

  it('moves one inherited linear endpoint and preserves the other end and its original transform', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg"><defs>
      <linearGradient id="base" x1=".15" y1="30%" x2=".8" y2=".9" gradientTransform="rotate(10)"/>
      <linearGradient id="ink" href="#base"/></defs><path fill="url(#ink)"/><rect fill="url(#ink)"/></svg>`)!;
    const g = readGradient(doc, 'url(#ink)')!;
    expect(g.coords.start).toEqual({ x: .15, y: .3 });
    const patch = gradientPatch(g.coords, 'end', { x: 1.25, y: -.1 });
    const copy = parseSvg(writeGradient(doc, 0, 'fill', g, g, patch))!;
    expect(copy.getElementById('base')!.isEqualNode(doc.getElementById('base')!)).toBe(true);
    expect(copy.querySelector('rect')!.getAttribute('fill')).toBe('url(#ink)');
    const moved = readGradient(copy, copy.querySelector('path')!.getAttribute('fill')!)!;
    expect(moved.coords.end).toEqual({ x: 1.25, y: -.1 });
    expect(moved.coords.start).toEqual(g.coords.start);
    expect(copy.getElementById(moved.id)?.getAttribute('href')).toBe('#base');
  });

  it('uses viewport units for a radial gradient and changes the center independently of its radius', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">
      <radialGradient id="g" gradientUnits="userSpaceOnUse" cx="25%" cy="110" r="40%"/></svg>`)!;
    const { coords } = readGradient(doc, 'url(#g)')!;
    expect(coords.start).toEqual({ x: 100, y: 110 });
    expect(coords.radius).toBeCloseTo(Math.sqrt(100000) * .4);
    expect(gradientPatch(coords, 'center', { x: 220, y: 40 })).toEqual({ cx: '220', cy: '40' });
    expect(gradientPatch(coords, 'radius', { x: 130, y: 150 })).toEqual({ r: '50' });
  });
  it('preserves inherited stops and nonstandard coordinates when editing only the radial center', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">
      <defs><linearGradient id="base"><stop/><stop offset="1" stop-color="#fff"/></linearGradient>
      <radialGradient id="r" gradientUnits="userSpaceOnUse" cx="100" cy="80" r="90" href="#base"/></defs>
      <path fill="url(#r)"/></svg>`)!;
    const g = readGradient(doc, 'url(#r)')!;
    expect(g.direction).toBe('ellipse at 25% 40%');
    const edited = parseSvg(writeGradient(doc, 0, 'fill', g, { ...g, direction: 'ellipse at 45% 30%' }))!;
    expect(edited.querySelector('radialGradient')?.getAttribute('r')).toBe('90');
    expect(edited.querySelectorAll('radialGradient stop')).toHaveLength(0);
  });
  it('detaches shared paint, preserves geometry and stop children, and reuses the new definition', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g" gradientTransform="rotate(10)" x2=".8">
        <stop stop-color="#ff0000" stop-opacity=".5"><animate attributeName="offset"/></stop>
        <stop offset="1" stop-color="#0000ff"/></linearGradient></defs>
      <rect fill="url(#g)"/><circle stroke="url(#g)"/></svg>`)!;
    const before = readGradient(doc, 'url("#g")')!;
    expect(before.stops[0]?.color).toBe('#ff000080');
    const next = { ...before, stops: [before.stops[0]!, { color: '#abcdef', position: 40 }, before.stops[1]!] };
    const edited = parseSvg(writeGradient(doc, 0, 'fill', before, next))!;
    const ref = edited.querySelector('rect')!.getAttribute('fill')!;
    expect(ref).not.toBe('url(#g)');
    expect(edited.getElementById('g')!.isEqualNode(doc.getElementById('g')!)).toBe(true);
    const after = readGradient(edited, ref)!;
    expect(after.stops.map(s => s.position)).toEqual([0, 40, 100]);
    const again = parseSvg(writeGradient(edited, 0, 'fill', after, { ...after, direction: '180deg' }))!;
    expect(again.querySelectorAll('linearGradient')).toHaveLength(2);
    expect(again.querySelectorAll('stop animate')).toHaveLength(2);
    expect(again.querySelectorAll('[gradientTransform]')).toHaveLength(2);
  });

  it('edits inherited stops locally and can create radial stroke paint', () => {
    const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="base"><stop stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
      <linearGradient id="ref" href="#base"/></defs><path fill="url(#ref)"/></svg>`)!;
    const g = readGradient(doc, 'url(#ref)')!;
    const edited = parseSvg(writeGradient(doc, 0, 'fill', g, { ...g, stops: [{ ...g.stops[0]!, color: '#112233' }, g.stops[1]!] }))!;
    expect(edited.querySelector('#base stop')?.getAttribute('stop-color')).toBe('#000');
    expect(readGradient(edited, 'url(#ref)')?.stops[0]?.color).toBe('#112233');
    const radial = writeGradient(edited, 0, 'stroke', null, { kind: 'radial', direction: 'ellipse at 20% 60%', stops: g.stops });
    expect(radial).toContain('cx="20%"');
    expect(radial).toContain('cy="60%"');
    expect(radial).toContain('stroke="url(#');
  });
});
