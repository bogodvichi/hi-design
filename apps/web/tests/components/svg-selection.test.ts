// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Matrix, SVG } from '@svgdotjs/svg.js';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { svgLayers } from '../../src/components/svg-editor/svg-document';
import { mapBounds, mapPoint, frameGeometry, angleOf, geometryDelta, toScreen } from '../../src/components/svg-editor/selection-geometry';
import { guideIndex, snapDrag } from '../../src/components/svg-editor/smart-guides';
import { appliedScale, shapeResize } from '../../src/components/svg-editor/shape-resize';
import { resizePlan } from '../../src/components/svg-editor/resize-plan';
import { releaseBoolean } from '../../src/components/svg-editor/boolean-edit';
import { applyPatch, preparePatch } from '../../src/components/svg-editor/svg-patches';
import { readPath } from '../../src/components/svg-editor/path-data';
import { boundsOf, boxFrom, enclosed, gestureMatrix, layoutOffsets, localTransform, writeTransforms } from '../../src/components/svg-editor/selection-geometry';

describe('SVG selection geometry', () => {
  it('serializes a pure move as a translation even when zoom introduces round-off', () => {
    const parent = new Matrix().scale(1.3).rotate(17);
    expect(localTransform(new Matrix().translate(32, -31), parent, '')).toMatch(/^translate\(/);
  });

  it('keeps imported wrapper content with the selection while resizing ordinary siblings directly', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g><a><rect width="5" height="4"/></a>' +
      '<rect width="10" height="8"/></g></svg>')!;
    const nodes = svgLayers(doc);
    const plan = resizePlan(nodes[0]!, new Map(nodes.map((node, i) => [node, i])), new Matrix());
    applyPatch(nodes, preparePatch(doc, plan(new Matrix().scale(2))));
    expect(SVG(nodes[0]!).matrixify().a * Number(nodes[1]!.getAttribute('width'))).toBe(10);
    expect(nodes[2]!.getAttribute('width')).toBe('20');
    expect(SVG(nodes[0]!).matrixify().multiply(SVG(nodes[2]!).matrixify()).a).toBe(1);
  });

  it('uses the same integer dimensions for editing that the inspector shows after browser rounding', () => {
    const box = { left: 0, top: 0, width: 100.000002, height: 25 };
    expect(geometryDelta(box, 'width', 120, false).a).toBe(1.2);
  });

  it('resizes nested geometry and masked content together without editing a shared clip or scaling strokes', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="c"><rect width="20" height="20"/></clipPath></defs>' +
      '<g stroke="red" stroke-width="2"><g transform="translate(5 4)"><rect width="5" height="6" rx="1"/></g>' +
      '<g clip-path="url(#c)"><rect width="24" height="25" rx="2"/></g></g><g clip-path="url(#c)"/></svg>')!;
    const nodes = svgLayers(doc);
    const original = doc.documentElement.outerHTML;
    const plan = resizePlan(nodes[0]!, new Map(nodes.map((n, i) => [n, i])), new Matrix());
    const edits = plan(new Matrix().scale(2, 3));
    const undo = applyPatch(nodes, preparePatch(doc, edits));
    expect(nodes[0]!.hasAttribute('transform')).toBe(false);
    expect(nodes[2]!.getAttribute('width')).toBe('10');
    expect(nodes[2]!.getAttribute('x')).toBe('5');
    expect(nodes[2]!.getAttribute('rx')).toBe('1');
    expect(nodes[4]!.getAttribute('height')).toBe('75');
    expect(nodes[4]!.getAttribute('rx')).toBe('2');
    expect(SVG(nodes[3]!).matrixify().multiply(SVG(nodes[4]!).matrixify()).equals(new Matrix())).toBe(true);
    expect(doc.querySelector('#c rect')!.getAttribute('width')).toBe('20');
    expect(nodes[5]!.hasAttribute('transform')).toBe(false);
    applyPatch(nodes, undo);
    expect(doc.documentElement.outerHTML).toBe(original);
  });

  it('resizes a live boolean and its recoverable source shapes in one undo step', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><path stroke="red" stroke-width="2" d="M0 0H20V10Z">' +
      '<metadata data-hidesign-boolean="unite"/></path></svg>')!;
    doc.querySelector('metadata')!.textContent = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/>' +
      '<rect transform="translate(10 0)" width="10" height="10"/></svg>';
    const original = doc.documentElement.outerHTML;
    const nodes = svgLayers(doc);
    const plan = resizePlan(nodes[0]!, new Map([[nodes[0]!, 0]]), new Matrix());
    const undo = applyPatch(nodes, preparePatch(doc, plan(new Matrix().scale(2))));
    expect(nodes[0]!.getAttribute('d')).toContain('40');
    expect(nodes[0]!.hasAttribute('transform')).toBe(false);
    const released = svgLayers(parseSvg(releaseBoolean(doc, 0, false).xml)!);
    expect(released[0]!.getAttribute('width')).toBe('20');
    const second = released[1]!;
    expect(Number(second.getAttribute('x')) + SVG(second).matrixify().e).toBe(20);
    applyPatch(nodes, undo);
    expect(doc.documentElement.outerHTML).toBe(original);
  });

  it('writes geometry in local units without resizing a stroke or a corner radius and undoes all attributes together', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>.icon{stroke:black}</style>' +
      '<rect class="icon" width="2" height="1.6" rx=".15" stroke-width=".4" transform="rotate(30)"/></svg>')!;
    const nodes = svgLayers(doc);
    const rect = nodes[0]!;
    const original = rect.outerHTML;
    const screen = new Matrix().rotate(30).scale(2).translate(2, 4);
    const resize = shapeResize(rect, screen)!;
    const edits = resize(toScreen(new Matrix(2, 0, 0, 1, -2, 0), screen))!;
    const patch = preparePatch(doc, edits.map(edit => ({ ...edit, index: 0 })));
    const undo = applyPatch(nodes, patch);
    expect(rect.getAttribute('width')).toBe('4');
    expect(rect.getAttribute('x')).toBe('-2');
    expect(rect.getAttribute('stroke-width')).toBe('.4');
    expect(rect.getAttribute('rx')).toBe('.15');
    expect(rect.getAttribute('transform')).toBe('rotate(30)');
    expect(rect.hasAttribute('style')).toBe(false);
    applyPatch(nodes, undo);
    expect(rect.outerHTML).toBe(original);
  });

  it('applies existing scale only on request and keeps rotation, placement and the parent untouched', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g transform="scale(3)">' +
      '<rect x="3" width="4" height="5" transform="translate(5 7) rotate(90) scale(2 4)" stroke-width=".4"/></g></svg>')!;
    const nodes = svgLayers(doc);
    const rect = nodes[1]!;
    const changes = appliedScale(rect)!;
    const undo = applyPatch(nodes, preparePatch(doc, changes.map(edit => ({ ...edit, index: 1 }))));
    expect(nodes[0]!.getAttribute('transform')).toBe('scale(3)');
    expect(rect.getAttribute('x')).toBe('6');
    expect(rect.getAttribute('width')).toBe('8');
    expect(rect.getAttribute('height')).toBe('20');
    expect(rect.getAttribute('stroke-width')).toBe('.4');
    expect(SVG(rect).matrixify().equals(new Matrix(0, 1, -1, 0, 5, 7))).toBe(true);
    expect(appliedScale(rect)).toBeUndefined();
    applyPatch(nodes, undo);
    expect(rect.getAttribute('transform')).toBe('translate(5 7) rotate(90) scale(2 4)');
  });

  it('resizes ellipse radii, line endpoints, circles and compound paths with rotated arcs', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><ellipse cx="2" cy="3" rx="1" ry="2"/>' +
      '<line x1="5" y1="2" x2="1" y2="4"/><circle cx="1" cy="2" r="3"/>' +
      '<path d="M1 0 a3 2 45 1 0 2 2z m3 1 l1 1z"/></svg>')!;
    const nodes = svgLayers(doc);
    const stretch = new Matrix(2, 0, 0, 3, 1, 1);
    const edits = nodes.flatMap((node, index) => shapeResize(node, new Matrix())!(index === 2 ?
      new Matrix().scale(2) : stretch)!.map(edit => ({ ...edit, index })));
    applyPatch(nodes, preparePatch(doc, edits));
    const attrs = (i: number, keys: string) => keys.split(' ').map(key => nodes[i]!.getAttribute(key));
    expect(attrs(0, 'cx cy rx ry')).toEqual(['5', '10', '2', '6']);
    expect(attrs(1, 'x1 y1 x2 y2')).toEqual(['11', '7', '3', '13']);
    expect(attrs(2, 'cx cy r')).toEqual(['2', '4', '6']);
    const path = readPath(nodes[3]!.getAttribute('d')!);
    expect(path[1]!.end).toEqual({ x: 7, y: 7 });
    expect(path[3]!.end).toEqual({ x: 9, y: 4 });
    const arc = path[1]!.arc!;
    expect(arc.large).toBe(true);
    expect(arc.sweep).toBe(false);
    expect(arc.rx * arc.ry).toBeCloseTo(36, 6);
    expect(arc.rotation).toBeGreaterThan(45);
  });

  it('keeps group, mask, live boolean and skew handling out of the single-shape writer', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="c"><circle r="1"/></clipPath></defs>' +
      '<g/><rect width="50%" height="9"/><rect width="3" height="2" clip-path="url(#c)"/>' +
      '<path d="M0 0H1V2Z"><metadata data-hidesign-boolean="unite"/></path><rect width="2" height="2"/></svg>')!;
    const nodes = svgLayers(doc);
    for (const node of nodes.slice(0, 4)) expect(shapeResize(node, new Matrix())).toBeUndefined();
    expect(shapeResize(nodes[4]!, new Matrix().rotate(23))!(new Matrix().scale(2, 1))).toBeUndefined();
  });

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
