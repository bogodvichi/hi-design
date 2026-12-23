// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Matrix, SVG } from '@svgdotjs/svg.js';
import { decompose, formatTransform, parseTransform, replaceLinear, linearMatrix } from '../../src/components/svg-editor/affine';
import { frameAxes, frameGeometry, geometryDelta, gestureMatrix, gripScale, localTransform, mapBounds, mapPoint,
  pivotOffset, pivotSpace } from '../../src/components/svg-editor/selection-geometry';
import { snapDrag, guideIndex } from '../../src/components/svg-editor/smart-guides';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { svgLayers } from '../../src/components/svg-editor/svg-document';
import { applyPatch, preparePatch } from '../../src/components/svg-editor/svg-patches';
import { bakeTransform } from '../../src/components/svg-editor/bake-transform';
import { readPath } from '../../src/components/svg-editor/path-data';
import { appliedScale } from '../../src/components/svg-editor/shape-resize';

const matrixOf = (text: string) => SVG(svgLayers(parseSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect transform="' + text + '"/></svg>')!)[0]!).matrixify();

describe('SVG layer transforms', () => {
  const box = { left: 10, top: 20, width: 100, height: 60 };
  const origin = { x: 0, y: 0 };
  it('measures the real sheared edges and uses them for both input and drag resizing', () => {
    const { matrix, parts } = parseTransform('rotate(25) skewX(20) skewY(-12) scale(3 2)')!;
    const axes = frameAxes(matrix, parts);
    const local = axes.inverse().multiply(matrix);
    expect(local.b).toBeCloseTo(0);
    expect(local.c).toBeCloseTo(0);
    const frame = frameGeometry(box, axes);
    const change = geometryDelta(frame, 'width', 160, false, axes);
    const drag = gestureMatrix('e', box, origin, mapPoint({ x: 60, y: 3 }, axes), false, false, axes);
    expect(change.equals(drag)).toBe(true);
    const nw = mapPoint({ x: 10, y: 20 }, axes);
    expect(mapPoint(nw, change).x).toBeCloseTo(nw.x);
    expect(mapPoint(nw, change).y).toBeCloseTo(nw.y);
  });

  it('tracks a snapped pivot through signed scaling and snaps authored rotation independently of shear', () => {
    const { matrix, parts } = parseTransform('skewY(32)')!;
    const axes = frameAxes(matrix, parts);
    const space = pivotSpace(box, axes, parts, 1);
    const nw = mapPoint({ x: 10, y: 20 }, axes);
    const next = pivotOffset({ x: nw.x + 2, y: nw.y }, space, true);
    expect(next).toEqual({ x: -.5, y: -.5 });
    expect(mapPoint(next, pivotSpace(box, undefined, { ...parts, sx: -1 }, 1))).toEqual({ x: 110, y: 20 });
    const start = { x: nw.x + 50, y: nw.y };
    const end = { x: nw.x + 1, y: nw.y + 48 };
    const turn = gestureMatrix('rotate', box, start, end, true, false, axes, nw, 0);
    expect(turn.equals(new Matrix().rotate(90, nw.x, nw.y))).toBe(true);
    expect(turn.equals(geometryDelta(box, 'rotation', 90, false, axes, nw))).toBe(true);
  });

  it('crosses sides and corners without collapsing or reflecting the other locked side', () => {
    const side = gripScale('e', box, { x: -150, y: 0 }, true);
    expect(side.delta.equals(new Matrix(-.5, 0, 0, .5, 15, 25))).toBe(true);
    expect(side.reflection!.multiply(side.delta).a).toBeCloseTo(.5);
    expect(gripScale('e', box, { x: -100, y: 0 }, false).delta.a).toBeGreaterThan(0);
    const corner = gripScale('se', box, { x: -150, y: -90 }, false);
    expect(mapBounds(box, corner.delta)).toEqual({ left: -40, top: -10, width: 50, height: 30 });
    const guides = guideIndex([{ left: -40, top: 0, width: 5, height: 10 }]);
    expect(snapDrag(guides, box, 'e', { x: -149, y: 0 }, false).delta.x).toBeCloseTo(-150);
  });

  it.each([
    'translate(5 9) rotate(170 20 24) skewX(17) skewY(-24) scale(-2 3)',
    'scale(-1 -1)', 'rotate(180)', 'skewY(30)', 'skewX(-40)', 'scale(2 3) rotate(40)',
    'matrix(-2 0 0 3 7 4)', 'matrix(0 2 3 -1 80 12)', 'matrix(1 0.5 0 1 0 0)',
  ])('round trips %s without moving any corners', text => {
    const { matrix, parts } = parseTransform(text)!;
    expect(matrix.equals(matrixOf(text))).toBe(true);
    expect(matrixOf(formatTransform(matrix, parts.rotation)).equals(matrix)).toBe(true);
  });

  it('keeps shear, rotation and reflection independent, including on raw matrices', () => {
    expect(parseTransform('skewY(30)')!.parts).toMatchObject({ rotation: 0, sx: 1, sy: 1, skewX: 0 });
    expect(parseTransform('matrix(1 1 0 1 0 0)')!.parts.skewY).toBeCloseTo(45);
    expect(parseTransform('matrix(-1 0 0 1 0 0)')!.parts).toMatchObject({ rotation: 0, sx: -1, sy: 1 });
    expect(parseTransform('scale(-1 -1)')!.parts).toMatchObject({ sx: -1, sy: -1, rotation: 0 });
    expect(decompose(new Matrix(0, 0, 0, 1, 0, 0))).toBeUndefined();
    expect(parseTransform('translate(1) scale(0)')).toBeUndefined();
    expect(parseTransform('rotate(45) bogus(1)')).toBeUndefined();
  });

  it.each([2, -2])('keeps the canvas rotation under a parent with X scale %s', sx => {
    const parent = new Matrix(sx, 0, 0, 1, 0, 0);
    const delta = new Matrix().rotate(30, 12, 6);
    const next = parseTransform(localTransform(delta, parent, 'rotate(10)'))!;
    expect(next.parts.rotation).toBeCloseTo(10 + 30 * Math.sign(sx));
    expect(parent.multiply(next.matrix).equals(delta.multiply(parent).multiply(new Matrix().rotate(10)))).toBe(true);
    expect(Math.abs(decompose(new Matrix().rotate(180))!.rotation)).toBeCloseTo(180);
  });

  it('changes two shear axes at a fixed center and coalesces repeated edits', () => {
    const { matrix, parts } = parseTransform('rotate(34 5 8) scale(-2 3)')!;
    const center = { x: 17, y: 13 };
    const pivot = mapPoint(center, matrix);
    const next = replaceLinear(matrix, linearMatrix({ ...parts, skewX: 12, skewY: -17 }), pivot);
    expect(mapPoint(center, next).x).toBeCloseTo(pivot.x);
    expect(mapPoint(center, next).y).toBeCloseTo(pivot.y);
    let text = formatTransform(next, parts.rotation);
    for (let i = 0; i < 50; i++) {
      text = localTransform(new Matrix().translate(1, 2), new Matrix(), text);
      text = localTransform(new Matrix().rotate(1), new Matrix(), text);
    }
    expect(text.match(/translate\(/g)).toHaveLength(1);
    const final = parseTransform(text)!.parts;
    expect(final.rotation).toBeCloseTo(84);
    expect(final.skewX).toBeCloseTo(12);
    expect(final.skewY).toBeCloseTo(-17);
    expect(final.sx).toBeCloseTo(-2);
    expect(final.sy).toBeCloseTo(3);
  });

  it('applies a layer transform without touching its parent and restores the exact imported list on undo', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g transform="scale(4)"><rect x="2" width="10" height="5" rx="1" transform="translate(12,8) scale(-2 3)"/></g></svg>')!;
    const layers = svgLayers(doc);
    const original = doc.documentElement.outerHTML;
    const edits = bakeTransform(layers[1]!, 1, new Map(layers.map((layer, i) => [layer, i])))!;
    const undo = applyPatch(layers, preparePatch(doc, edits));
    expect(layers[1]!.hasAttribute('transform')).toBe(false);
    expect(layers[1]!.getAttribute('x')).toBe('-12');
    expect(layers[1]!.getAttribute('width')).toBe('20');
    expect(layers[1]!.getAttribute('rx')).toBe('2');
    expect(layers[1]!.getAttribute('ry')).toBe('3');
    expect(layers[0]!.getAttribute('transform')).toBe('scale(4)');
    applyPatch(layers, undo);
    expect(doc.documentElement.outerHTML).toBe(original);
  });

  it('retains imported rotation centers through repeated moves and never treats a skew as scale', () => {
    const text = 'rotate(50 20 15) skewY(30)';
    let value = text;
    for (let i = 0; i < 5; i++) value = localTransform(new Matrix().translate(1, 3), new Matrix(), value);
    expect(value).toBe('translate(5 15) ' + text);
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="3" transform="' + text + '"/></svg>')!;
    expect(appliedScale(svgLayers(doc)[0]!)).toBeUndefined();
  });

  it('pushes a transformed group into its immediate children and leaves a shared clip intact', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="clip"><rect width="8" height="8"/></clipPath></defs>' +
      '<g transform="rotate(23) scale(-1 2)"><g transform="translate(4 7)" clip-path="url(#clip)"><rect width="3" height="5"/></g></g></svg>')!;
    const nodes = svgLayers(doc);
    const index = new Map(nodes.map((node, i) => [node, i]));
    const before = SVG(nodes[0]!).matrixify().multiply(SVG(nodes[1]!).matrixify());
    const edits = bakeTransform(nodes[0]!, 0, index)!;
    applyPatch(nodes, preparePatch(doc, edits));
    expect(nodes[0]!.hasAttribute('transform')).toBe(false);
    expect(SVG(nodes[1]!).matrixify().equals(before)).toBe(true);
    expect(nodes[2]!.hasAttribute('transform')).toBe(false);
    expect(bakeTransform(nodes[1]!, 1, index)).toBeUndefined();
    expect(doc.querySelector('#clip rect')!.hasAttribute('transform')).toBe(false);
  });

  it('maps arc endpoints and reverses sweep when applying a reflection to a path', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 2 A6 3 25 0 1 9 4" transform="matrix(-2 1 0 3 7 5)"/></svg>')!;
    const nodes = svgLayers(doc);
    const edits = bakeTransform(nodes[0]!, 0, new Map([[nodes[0]!, 0]]))!;
    applyPatch(nodes, preparePatch(doc, edits));
    const arc = readPath(nodes[0]!.getAttribute('d')!)[1]!;
    expect(arc.end).toEqual({ x: -11, y: 26 });
    expect(arc.arc!.sweep).toBe(false);
    expect(arc.arc!.rx * arc.arc!.ry).toBeCloseTo(108, 7);
  });
});
