// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Matrix } from '@svgdotjs/svg.js';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { svgLayers } from '../../src/components/svg-editor/svg-document';
import { mapBounds, mapPoint, frameGeometry, angleOf, geometryDelta, toScreen } from '../../src/components/svg-editor/selection-geometry';
import { guideIndex, snapDrag } from '../../src/components/svg-editor/smart-guides';
import { boundsOf, boxFrom, enclosed, gestureMatrix, layoutOffsets, localTransform, writeTransforms } from '../../src/components/svg-editor/selection-geometry';

describe('SVG selection geometry', () => {
  it('maps nonzero viewBox coordinates, letterboxing and nested rotations independently of zoom', () => {
    const root = new Matrix(2, 0, 0, 3, 50, 90);
    const box = mapBounds({ left: 10, top: 30, width: 120, height: 60 }, root.inverse());
    expect(box).toEqual({ left: -20, top: -20, width: 60, height: 20 });
    const move = geometryDelta(box, 'left', -12.5, false);
    expect(toScreen(move, root).equals(new Matrix().translate(15, 0))).toBe(true);
    const turn = geometryDelta(box, 'rotation', 45, false);
    const nested = root.multiply(new Matrix().rotate(-15));
    expect(angleOf(root.inverse().multiply(toScreen(turn, root)).multiply(nested))).toBeCloseTo(30);
  });

  it('scales the selection from its top left, locks proportions and handles flat lines', () => {
    const box = { left: -10, top: 15, width: 40, height: 20 };
    expect(mapBounds(box, geometryDelta(box, 'height', 30, true))).toEqual({ ...box, width: 60, height: 30 });
    expect(mapBounds(box, geometryDelta(box, 'width', 60, false))).toEqual({ ...box, width: 60 });
    expect(geometryDelta({ ...box, width: 0 }, 'width', 25, true).equals(new Matrix())).toBe(true);
    expect(geometryDelta(box, 'width', 0, false).equals(new Matrix())).toBe(true);
  });

  const rects = [
    { left: 40, top: 20, width: 20, height: 10 },
    { left: 0, top: 0, width: 10, height: 10 },
    { left: 90, top: 80, width: 10, height: 20 },
  ];
  const bounds = { left: 0, top: 0, width: 100, height: 100 };

  it('keeps the local anchor fixed for both inspector and drag resizing under rotation', () => {
    const turn = new Matrix().rotate(37);
    const box = { ...bounds, height: 40 };
    const fields = frameGeometry(box, turn);
    const change = geometryDelta(fields, 'width', 130, false);
    const drag = gestureMatrix('e', box, { x: 0, y: 0 }, mapPoint({ x: 30, y: 7 }, turn), false, false, turn);
    expect(change.equals(drag)).toBe(true);
    expect(mapPoint({ x: 0, y: 0 }, drag)).toEqual({ x: 0, y: 0 });
    const next = frameGeometry(box, drag.multiply(turn));
    expect(next.width).toBeCloseTo(130);
    expect(next.height).toBeCloseTo(40);
    expect(next.rotation).toBeCloseTo(37);
  });

  it('snaps a rotated side in screen space and never moves the opposite edge', () => {
    const index = guideIndex([{ left: 0, top: 120, width: 10, height: 20 }]);
    const turn = new Matrix().rotate(90);
    const result = snapDrag(index, bounds, 'e', { x: -4, y: 18 }, false, undefined, turn);
    expect(result.delta.y).toBeCloseTo(20);
    expect(result.guides).toMatchObject([{ axis: 'y', value: 120 }]);
    const drag = gestureMatrix('e', bounds, { x: 0, y: 0 }, result.delta, false, false, turn);
    expect(drag.equals(new Matrix(1, 0, 0, 1.2, 0, 0))).toBe(true);
  });

  it('normalizes a reverse marquee, including fully enclosed lines but not partial shapes', () => {
    expect(boundsOf(rects)).toEqual(bounds);
    expect(boxFrom({ x: 100, y: 100 }, { x: 0, y: 0 })).toEqual(bounds);
    expect(enclosed(bounds, { left: 100, top: 40, width: 0, height: 25 })).toBe(true);
    expect(enclosed(bounds, { left: 97, top: 42, width: 8, height: 5 })).toBe(false);
  });

  it('aligns edges and centers in canvas space', () => {
    expect(layoutOffsets(rects, 'alignLeft').map(p => p.x)).toEqual([-40, 0, -90]);
    expect(layoutOffsets(rects, 'alignCenter').map(p => p.x)).toEqual([0, 45, -45]);
    expect(layoutOffsets(rects, 'alignRight').map(p => p.x)).toEqual([40, 90, 0]);
    expect(layoutOffsets(rects, 'alignTop').map(p => p.y)).toEqual([-20, 0, -80]);
    expect(layoutOffsets(rects, 'alignMiddle').map(p => p.y)).toEqual([25, 45, -40]);
    expect(layoutOffsets(rects, 'alignBottom').map(p => p.y)).toEqual([70, 90, 0]);
  });

  it('distributes actual edge gaps for mixed sizes, preserving both endpoints and paint order', () => {
    const uneven = [{ left: 31, top: 36, width: 24, height: 16 }, ...rects.slice(1)];
    expect(layoutOffsets(uneven, 'spaceX')).toEqual([{ x: 7, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }]);
    expect(layoutOffsets(uneven, 'spaceY')).toEqual([{ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 0, y: 0 }]);
    expect(layoutOffsets(uneven.slice(1), 'spaceX')).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  });

  it('scales about the opposite corner, rotates about the center and snaps with Shift', () => {
    expect(gestureMatrix('nw', bounds, { x: 0, y: 0 }, { x: -50, y: -50 }, false)
      .equals(new Matrix(1.5, 0, 0, 1.5, -50, -50))).toBe(true);
    expect(gestureMatrix('rotate', bounds, { x: 50, y: -20 }, { x: 120, y: 49 }, true)
      .equals(new Matrix(0, 1, -1, 0, 100, 0))).toBe(true);
    expect(gestureMatrix('e', bounds, { x: 100, y: 50 }, { x: 160, y: 60 }, false)
      .equals(new Matrix(1.6, 0, 0, 1, 0, 0))).toBe(true);
    expect(gestureMatrix('e', bounds, { x: 100, y: 50 }, { x: 160, y: 60 }, false, true)
      .equals(new Matrix(1.6, 0, 0, 1.6, 0, -30))).toBe(true);
  });

  it('converts screen deltas through each transformed parent and updates a single cloned document', () => {
    const parent = new Matrix(0, 2, -2, 0, 10, 20);
    const delta = new Matrix().translate(10, 30);
    const value = localTransform(delta, parent, 'scale(3)');
    expect(value).toBe('translate(15 -5) scale(3)');
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g><path transform="scale(3)"/></g><rect/></svg>')!;
    const xml = writeTransforms(doc, [{ index: 1, value }, { index: 2, value: 'translate(10 30)' }]);
    expect(svgLayers(parseSvg(xml)!).map(n => n.getAttribute('transform'))).toEqual([null, value, 'translate(10 30)']);
    expect(doc.querySelector('path')!.getAttribute('transform')).toBe('scale(3)');
  });
});
