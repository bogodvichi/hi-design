// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { alignmentOnAxis, canvasBounds, cropDrag, drawingSheet, editViewBox, importedCanvas, matchingViewBox, measuredViewBox, outputMapping, outputPixelGrid, paddedBounds, viewAlignmentAxis, viewBoxPatch, workspaceBounds } from '../../src/components/svg-editor/canvas-layout';
import { rasterSize } from '../../src/components/svg-editor/icon-preview';
import { updateCanvas, viewAlignments, viewAspect } from '../../src/components/svg-editor/svg-document';
import { guideIndex, snapDrag } from '../../src/components/svg-editor/smart-guides';
import { defaultAids, drawingAxes, rulerTicks, shapeEndpoint, snapPoint } from '../../src/components/svg-editor/drawing-aids';
import { zoomAt, zoomLimits } from '../../src/components/svg-editor/useCanvasZoom';

describe('SVG layout', () => {
  const box = { left: -20, top: 10, width: 100, height: 60 };
  it('snaps to an invisible one-unit grid by default without hiding nearby alignment guides', () => {
    const matrix = { a: 2, d: 2, e: 0, f: 0 };
    const axes = drawingAxes(matrix, defaultAids);
    expect(defaultAids).toMatchObject({ rulers: true, grid: false, pixelGrid: false, coordinates: false, spacing: 1, gridSnap: true });
    expect(snapPoint(axes, { x: 7.2, y: 10.4 })).toEqual({ x: 8, y: 10 });
    const index = guideIndex([{ left: 93, top: 200, width: 50, height: 40 }]);
    const move = snapDrag(index, box, 'move', { x: 11.2, y: 10.4 }, false, axes);
    expect(move.delta.x).toBeCloseTo(13, 10);
    expect(move.delta.y).toBeCloseTo(10, 10);
    expect(move.guides).toHaveLength(1);
    expect(drawingAxes(matrix, { ...defaultAids, grid: true })).toEqual(axes);
    expect(drawingAxes(matrix, { ...defaultAids, grid: true, gridSnap: false }).x.step).toBe(0);
  });

  it('locks squares and circles to the starting corner in all quadrants, including on a guide', () => {
    const start = { x: 80, y: 60 };
    for (const tool of ['rect', 'ellipse'] as const) {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const p = { x: 80 + sx * 25, y: 60 + sy * 42 };
        expect(shapeEndpoint(tool, start, p, true)).toEqual({ x: 80 + sx * 42, y: 60 + sy * 42 });
        expect(shapeEndpoint(tool, start, p, false)).toEqual(p);
      }
    }
    const axes = drawingAxes({ a: 1, d: 1, e: 0, f: 0 }, { ...defaultAids, gridSnap: true, spacing: 10,
      guides: [{ id: 1, axis: 'y', value: 103, locked: false }] });
    expect(shapeEndpoint('ellipse', start, { x: 121, y: 79 }, true, axes)).toEqual({ x: 123, y: 103 });
    expect(shapeEndpoint('line', start, { x: 117, y: 85 }, true, axes)).toEqual({ x: 110, y: 90 });
  });

  it('snaps lines to the nearest of eight directions and keeps the unsnapped end without Shift', () => {
    const start = { x: -10, y: 15 };
    for (let angle = 0; angle < 360; angle += 45) {
      for (const offset of [-22, 22]) {
        const radians = (angle + offset) * Math.PI / 180;
        const p = { x: start.x + 90 * Math.cos(radians), y: start.y + 90 * Math.sin(radians) };
        const end = shapeEndpoint('line', start, p, true);
        const degrees = Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
        expect((degrees + 360) % 360).toBeCloseTo(angle, 6);
        expect(shapeEndpoint('line', start, p, false)).toEqual(p);
      }
    }
  });

  it('preserves successive cursor anchors when batching wheel samples and reversing direction', () => {
    const start = { zoom: 1, left: 300.25, top: 245.5 };
    const limits = zoomLimits(800, 500, 1);
    const first = zoomAt(start, -120, -85, 36, 800, 500, limits);
    const next = zoomAt(first, 120, 73, 40, 800, 500, limits);
    expect((first.left - 85) / first.zoom).toBeCloseTo(start.left - 85, 8);
    expect((first.top + 36) / first.zoom).toBeCloseTo(start.top + 36, 8);
    expect(next.zoom).toBeCloseTo(start.zoom, 8);
    expect(next.left + 73).toBeCloseTo((first.left + 73) / first.zoom, 8);
    expect(next.top + 40).toBeCloseTo((first.top + 40) / first.zoom, 8);
    expect(next.left).not.toBeCloseTo(start.left);
  });

  it('clamps each sample at the zoom and scroll limits without discarding a later reversal', () => {
    const limits = { min: .1, max: 8 };
    const max = zoomAt({ zoom: 1, left: 380, top: 15 }, -5000, 100, -100, 400, 240, limits);
    expect(max).toEqual({ zoom: 8, left: 3200, top: 0 });
    expect(zoomAt(max, -500, 0, 0, 400, 240, limits)).toBe(max);
    expect(zoomAt(max, 5000, 200, -150, 400, 240, limits)).toEqual({ zoom: .1, left: 0, top: 24 });
  });

  it('stops at actual size for icons and preserves the cursor anchor at the limit', () => {
    const fit = 707 / 16;
    const limits = zoomLimits(16, 16, fit);
    expect(limits.max).toBeGreaterThanOrEqual(fit * 8);
    const actual = zoomAt({ zoom: fit, left: 353.5, top: 353.5 }, Math.log(fit) / .002, 0, 0, 16, 16, limits);
    expect(actual.zoom).toBeCloseTo(1);
    expect(actual.left).toBeCloseTo(8);
    expect(zoomAt(actual, 5000, 0, 0, 16, 16, limits).zoom).toBe(1);
  });

  it.each([[2, 1], [1.999, .5], [1.001, .5], [1, .1], [.8, .1], [.04, .04]])(
    'sets a minimum for both viewport axes at fit %s', (fit, expected) => {
      expect(zoomLimits(800, 400, fit).min).toBe(expected);
    },
  );

  it('projects the same SVG origin through a stretched and offset viewport for drawing and rulers', () => {
    const axes = drawingAxes({ a: 2, d: 3, e: 56, f: 20 },
      { ...defaultAids, grid: true, gridSnap: true, spacing: 5 });
    expect(axes.x).toMatchObject({ origin: 56, scale: 2, step: 10 });
    expect(axes.y).toMatchObject({ origin: 20, scale: 3, step: 15 });
    expect(snapPoint(axes, { x: 33, y: 67 })).toEqual({ x: 36, y: 65 });
    const ticks = rulerTicks(axes.x.origin + 100, axes.x.scale, 300);
    expect(ticks.find(tick => tick.label === '0')?.at).toBe(156);
    expect(ticks.some(tick => tick.label?.startsWith('-'))).toBe(true);
    expect(rulerTicks(0, .0001, 720).length).toBeLessThan(130);
    expect(rulerTicks(0, 1000, 720).some(tick => tick.label === '0.1')).toBe(true);
  });

  it('snaps movement and edge resizing to the grid independently of smart alignment', () => {
    const axes = drawingAxes({ a: 1, d: 1, e: 0, f: 0 }, { ...defaultAids, grid: true, gridSnap: true, spacing: 10 });
    expect(snapDrag(undefined, box, 'move', { x: 26, y: -13 }, false, axes).delta).toEqual({ x: 30, y: -10 });
    expect(snapDrag(undefined, box, 'e', { x: 13, y: 5 }, false, axes).delta.x).toBeCloseTo(10, 10);
    const corner = snapDrag(undefined, box, 'se', { x: 49, y: 29.4 }, false, axes);
    expect(corner.delta.x).toBeCloseTo(50);
    expect(corner.delta.y).toBeCloseTo(30);
  });

  it('prefers a visible locked guide within four screen pixels and ignores hidden guides', () => {
    const settings = { ...defaultAids, grid: true, gridSnap: true, spacing: 10,
      guides: [{ id: 1, axis: 'x' as const, value: 43, locked: true }] };
    const identity = { a: 1, d: 1, e: 0, f: 0 };
    const axes = drawingAxes(identity, settings);
    expect(snapPoint(axes, { x: 41, y: 32 })).toEqual({ x: 43, y: 30 });
    expect(snapDrag(undefined, box, 'move', { x: 11, y: 3 }, false, axes).delta).toEqual({ x: 13, y: 0 });
    const hidden = drawingAxes(identity, { ...settings, showGuides: false });
    expect(snapPoint(hidden, { x: 41, y: 32 })).toEqual({ x: 40, y: 30 });
  });
  it('ignores legacy fit bounds and restores the full output canvas after an oversized fit', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000" data-hidesign-canvas="-177.77 -294 2115.2 1322"><rect x="100" width="30" height="20"/></svg>')!;
    const page = { left: 0, top: 0, width: 1600, height: 1000 };
    const fit = { left: -177.77, top: -294, width: 2115.2, height: 1322 };
    expect(canvasBounds(doc.documentElement)).toEqual(page);
    const expanded = parseSvg(updateCanvas(doc, viewBoxPatch(fit)))!;
    expect(expanded.documentElement.hasAttribute('data-hidesign-canvas')).toBe(false);
    const saved = updateCanvas(expanded, viewBoxPatch(page));
    expect(saved).not.toContain('data-hidesign-canvas');
    const root = parseSvg(saved)!.documentElement;
    expect(workspaceBounds(root, fit)).toEqual({ sheet: page, area: page, page });
    expect(root.getAttribute('viewBox')).toBe('0 0 1600 1000');
    expect(root.getAttribute('width')).toBe('1600');
    expect(root.getAttribute('height')).toBe('1000');
    expect(root.querySelector('rect')!.getAttribute('x')).toBe('100');
  });

  it('leaves scaled icons at their normal zoom when all artwork fits inside the view box', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="512px" height="512px" viewBox="0 0 24 24"/>')!.documentElement;
    const rendered = { getBBox: () => new DOMRect(1, 1, 22, 22) };
    expect(importedCanvas(root, rendered)).toBeUndefined();
  });

  it('maps the output pixel origin to the editing surface for letterboxing, cropping, stretch and draft bounds', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16" viewBox="-8 4 24 24"/>')!.documentElement;
    const page = { left: 28, top: 42, width: 480, height: 480 };
    expect(outputPixelGrid(root, page)).toEqual({ left: 0, top: 0, width: 480, height: 480,
      dx: 30, dy: 30, offsetX: -240, offsetY: 0 });
    root.setAttribute('preserveAspectRatio', 'xMidYMax slice');
    expect(outputPixelGrid(root, page)).toMatchObject({ top: 240, height: 240, dx: 15, dy: 15 });
    root.setAttribute('preserveAspectRatio', 'none');
    expect(outputPixelGrid(root, page)).toMatchObject({ width: 480, height: 480, dx: 15, dy: 30 });
    expect(outputPixelGrid(root, page, { left: -4, top: 8, width: 16, height: 8 }))
      .toMatchObject({ left: 80, top: 80, width: 320, height: 160, dx: 10, dy: 10 });
  });

  it('retains half-pixel alignment for an odd margin and rounds icon samples without empty axes', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="17" height="16" viewBox="0 0 16 16"/>')!.documentElement;
    expect(outputPixelGrid(root, { left: 0, top: 0, width: 160, height: 160 })).toMatchObject({ offsetX: -5, dx: 10 });
    expect(rasterSize({ width: 17, height: 10 }, 24)).toEqual({ width: 24, height: 14 });
    expect(rasterSize({ width: 1, height: 400 }, 16)).toEqual({ width: 1, height: 16 });
    expect(rasterSize({ width: 15.8, height: 16.1 })).toEqual({ width: 16, height: 16 });
  });

  it('keeps the editing area when a cropped viewBox also supplies the intrinsic dimensions', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 80 40"/>')!.documentElement;
    const original = { left: 0, top: 0, width: 200, height: 100 };
    expect(workspaceBounds(root, original).area).toEqual(original);
  });

  it('retains the original sheet around a trimmed viewport without rebasing SVG positions', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="84" height="64" viewBox="4 4 42 32"/>')!.documentElement;
    const original = { left: -20, top: -10, width: 200, height: 100 };
    const sheet = { left: -48, top: -28, width: 400, height: 200 };
    expect(workspaceBounds(root, original)).toMatchObject({ area: sheet, sheet });
    expect(root.getAttribute('viewBox')).toBe('4 4 42 32');
    root.removeAttribute('viewBox');
    const page = { left: 0, top: 0, width: 84, height: 64 };
    expect(workspaceBounds(root, original)).toEqual({ area: page, sheet: page, page });
  });

  it('keeps the drawing and view box stable across every output mode and alignment', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 100 100"/>')!.documentElement;
    const page = { left: 0, top: 0, width: 200, height: 200 };
    const sheet = { left: -100, top: 0, width: 400, height: 200 };
    expect(canvasBounds(root)).toEqual({ left: -50, top: 0, width: 200, height: 100 });
    const original = drawingSheet(root);
    for (const setting of ['xMinYMax meet', 'xMidYMin slice', 'xMaxYMax slice', 'none']) {
      root.setAttribute('preserveAspectRatio', setting);
      expect(importedCanvas(root, { getBBox: () => new DOMRect(0, 0, 135, 100) })).toBeUndefined();
      expect(drawingSheet(root)).toEqual(original);
      expect(workspaceBounds(root, original)).toEqual({ area: sheet, sheet, page });
    }
    root.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    expect(canvasBounds(root)).toEqual({ left: 0, top: 25, width: 100, height: 50 });
  });

  it.each([
    ['400', '200', 'x', 'y'],
    ['200', '400', 'y', 'x'],
    ['200', '200', undefined, undefined],
    ['200.00001', '200', undefined, undefined],
    ['1in', '96px', undefined, undefined],
  ] as const)('offers only the effective alignment axis on a %s × %s canvas', (width, height, fit, fill) => {
    const root = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="-20 5 100 100"/>`)!.documentElement;
    expect(viewAlignmentAxis(root)).toBe(fit);
    expect(outputMapping(root)).toMatchObject({ mode: 'meet', axis: fit });
    root.setAttribute('preserveAspectRatio', 'xMaxYMin slice');
    expect(viewAlignmentAxis(root)).toBe(fill);
    expect(outputMapping(root)).toMatchObject({ mode: 'slice', axis: fill });
    root.setAttribute('preserveAspectRatio', 'none');
    expect(viewAlignmentAxis(root)).toBeUndefined();
    expect(outputMapping(root)).toMatchObject({ mode: 'none', axis: fit });
  });

  it('shows the active axis in the middle row or column and retains the other coordinate on edits', () => {
    expect(alignmentOnAxis('xMinYMax', 'x')).toBe('xMinYMid');
    expect(alignmentOnAxis('xMinYMax', 'y')).toBe('xMidYMax');
    expect(alignmentOnAxis('xMaxYMid', 'x', 'xMinYMax')).toBe('xMaxYMax');
    expect(alignmentOnAxis('xMidYMin', 'y', 'xMaxYMax')).toBe('xMaxYMin');
  });

  it.each(viewAlignments)('maps %s to the correct origin for both fit and fill', align => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="-20 5 100 100"/>')!;
    const index = viewAlignments.indexOf(align);
    const meet = parseSvg(updateCanvas(doc, { preserveAspectRatio: `${align} meet` }))!.documentElement;
    expect(viewAspect(meet)).toEqual({ align, mode: 'meet' });
    expect(canvasBounds(meet)).toEqual({ left: -20 - (index % 3) * 50, top: 5, width: 200, height: 100 });
    const slice = parseSvg(updateCanvas(doc, { preserveAspectRatio: `${align} slice` }))!.documentElement;
    expect(canvasBounds(slice)).toEqual({ left: -20, top: 5 + Math.floor(index / 3) * 25, width: 100, height: 50 });
    expect(doc.documentElement.hasAttribute('preserveAspectRatio')).toBe(false);
  });

  it('reads implicit meet, defaults and stretch without rewriting the original attribute', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="7 3 100 100"/>')!.documentElement;
    expect(viewAspect(root)).toEqual({ align: 'xMidYMid', mode: 'meet' });
    root.setAttribute('preserveAspectRatio', ' xMinYMax ');
    expect(viewAspect(root)).toEqual({ align: 'xMinYMax', mode: 'meet' });
    root.setAttribute('preserveAspectRatio', 'xMaxYMax invalid');
    expect(viewAspect(root)).toEqual({ align: 'xMidYMid', mode: 'meet' });
    root.setAttribute('preserveAspectRatio', 'none');
    expect(canvasBounds(root)).toEqual({ left: 7, top: 3, width: 100, height: 100 });
  });

  it('matches the resolved viewport without rewriting relative units or the fit mode', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="1in" viewBox="-10 10 50 25" preserveAspectRatio="xMaxYMin slice"/>')!;
    const root = parseSvg(updateCanvas(doc, viewBoxPatch(matchingViewBox(doc.documentElement))))!.documentElement;
    expect(root.getAttribute('viewBox')).toBe('0 0 192 96');
    expect(root.getAttribute('width')).toBe('100%');
    expect(root.getAttribute('height')).toBe('1in');
    expect(root.getAttribute('preserveAspectRatio')).toBe('xMaxYMin slice');
  });

  it('frames the entire pending match without changing the saved viewport or active sheet', () => {
    const root = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180" viewBox="-20 -10 100 100" preserveAspectRatio="xMaxYMax slice"/>')!.documentElement;
    const sheet = { left: -20, top: -10, width: 100, height: 100 };
    const before = workspaceBounds(root, sheet);
    const draft = workspaceBounds(root, sheet, matchingViewBox(root));
    expect(draft.sheet).toEqual(before.sheet);
    expect(draft.area).toEqual({ left: 0, top: 0, width: 684, height: 342 });
    expect(workspaceBounds(root, sheet)).toEqual(before);
  });

  it('fits with minimum padding on all sides and centers the artwork at the canvas ratio', () => {
    expect(viewBoxPatch(paddedBounds(box, 5))).toEqual({ viewBox: [-25, 5, 110, 70] });
    expect(paddedBounds(box, 5, 2)).toEqual({ left: -40, top: 5, width: 140, height: 70 });
    expect(paddedBounds(box, 5, .5)).toEqual({ left: -25, top: -70, width: 110, height: 220 });
  });

  it('cleans subpixel noise from measured positions without rounding typed coordinates or tiny SVGs', () => {
    const measured = { left: -6.1e-7, top: 60.000001, width: 80, height: 40 };
    expect(viewBoxPatch(measuredViewBox(measured))).toEqual({ viewBox: [0, 60, 80, 40] });
    expect(viewBoxPatch(measured).viewBox[0]).toBe(-6.1e-7);
    expect(measuredViewBox({ ...measured, width: 1e-8, height: 1e-7 }).width).toBe(1e-8);
  });

  it.each(['width="100mm" height="50mm"', 'width="100%"', 'height="auto"', ''])(
    'preserves the original canvas declarations through fit and removal (%s)', attrs => {
      const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs} viewBox="0 0 200 100"/>`)!;
      const fitted = parseSvg(updateCanvas(doc, viewBoxPatch(paddedBounds(box, 5, 2))))!;
      const removed = parseSvg(updateCanvas(fitted, { viewBox: null }))!;
      for (const key of ['width', 'height']) {
        const value = doc.documentElement.getAttribute(key);
        expect(fitted.documentElement.getAttribute(key)).toBe(value);
        expect(removed.documentElement.getAttribute(key)).toBe(value);
      }
    });

  it('locks dimension fields and edge drags to the canvas ratio even for a mismatched input', () => {
    expect(editViewBox(box, 'left', 1, 2)).toEqual({ ...box, left: 1 });
    expect(editViewBox(box, 'width', 80, 2)).toEqual({ ...box, width: 80, height: 40 });
    expect(editViewBox(box, 'height', 50, 2)).toEqual({ ...box, width: 100, height: 50 });
    expect(editViewBox(box, 'height', 35)).toEqual({ ...box, height: 35 });
    expect(cropDrag(box, 'e', 60, 0, 2)).toEqual({ left: -20, top: 0, width: 160, height: 80 });
    expect(cropDrag(box, 'n', 0, 20, 2)).toEqual({ left: -10, top: 30, width: 80, height: 40 });
    expect(cropDrag(box, 'move', 10, -5, 2)).toEqual({ ...box, left: -10, top: 5 });
  });

  it('moves and resizes from opposite edges without allowing inverted view boxes', () => {
    expect(cropDrag(box, 'move', 2, -4)).toEqual({ ...box, left: -18, top: 6 });
    expect(cropDrag(box, 'nw', 10, -10)).toEqual({ left: -10, top: 0, width: 90, height: 70 });
    expect(cropDrag(box, 'w', 120, 0).width).toBeGreaterThan(0);
    expect(cropDrag(box, 'e', -8, 6)).toEqual({ ...box, width: 92 });
  });

  it('keeps the starting aspect and the opposite corner with Shift on every corner', () => {
    for (const grip of ['nw', 'sw', 'ne', 'se'] as const) {
      const next = cropDrag(box, grip, 13, -8, box.width / box.height);
      expect(next.width / next.height).toBeCloseTo(box.width / box.height, 8);
      expect(grip.includes('w') ? next.left + next.width : next.left).toBeCloseTo(grip.includes('w') ? 80 : -20);
      expect(grip.includes('n') ? next.top + next.height : next.top).toBeCloseTo(grip.includes('n') ? 70 : 10);
    }
  });

  it('snaps an edge and center independently within a fixed screen tolerance', () => {
    const index = guideIndex([{ left: 120, top: 35, width: 80, height: 40 }]);
    const result = snapDrag(index, box, 'move', { x: 38, y: 17 }, false);
    expect(result.delta).toEqual({ x: 40, y: 15 });
    expect(result.guides).toHaveLength(2);
    expect(snapDrag(index, box, 'move', { x: 34, y: -5 }, false).guides).toHaveLength(0);
    expect(snapDrag(index, box, 'e', { x: 42, y: 17 }, false).delta).toEqual({ x: 40, y: 17 });
  });

  it('keeps corner scaling proportional and chooses the nearest guide', () => {
    const index = guideIndex([{ left: 130, top: 150, width: 20, height: 30 }]);
    const result = snapDrag(index, box, 'se', { x: 49, y: 29.4 }, false);
    expect(result.delta.x).toBeCloseTo(50);
    expect(result.delta.y).toBeCloseTo(30);
    expect(result.guides).toHaveLength(1);
  });
});
