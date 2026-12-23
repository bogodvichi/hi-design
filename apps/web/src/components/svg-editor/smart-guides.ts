import { Matrix } from '@svgdotjs/svg.js';
import { gestureMatrix, mapBounds, mapPoint, type Bounds, type Grip, type TransformMode } from './selection-geometry';
import type { Point } from './svg-document';
import { intersectsCanvas, pageBounds } from './canvas-layout';
import { gridPosition, nearestGuide, type Axes } from './drawing-aids';

type Axis = 'x' | 'y';
type Line = { value: number; from: number; to: number };
export type Guide = Line & { axis: Axis };
const tolerance = 4;

function marks(rect: Bounds, axis: Axis) {
  const horizontal = axis === 'x';
  const start = horizontal ? rect.left : rect.top, size = horizontal ? rect.width : rect.height;
  const from = horizontal ? rect.top : rect.left, to = from + (horizontal ? rect.height : rect.width);
  return [start, start + size / 2, start + size].map(value => ({ value, from, to }));
}

export function guideIndex(rects: Bounds[]) {
  function index(axis: Axis) {
    const edges: Line[] = [], centers: Line[] = [];
    for (const rect of rects) {
      const lines = marks(rect, axis);
      edges.push(lines[0]!, lines[2]!);
      centers.push(lines[1]!);
    }
    const compare = (a: Line, b: Line) => a.value - b.value;
    return { edges: edges.sort(compare), centers: centers.sort(compare) };
  }
  return { x: index('x'), y: index('y') };
}

type Index = ReturnType<typeof guideIndex>;

// Index on the first actual drag, not on selection or every pointer move.
// Use sibling group bounds, descending only along branches containing a target.
export function collectGuides(frame: HTMLIFrameElement, nodes: SVGGraphicsElement[], targets: SVGGraphicsElement[]) {
  const excluded = new Set<Element>(targets);
  const branches = new Set<Element>();
  for (const node of targets) {
    for (let p = node.parentElement; p && !branches.has(p); p = p.parentElement) branches.add(p);
  }
  const rects: Bounds[] = [pageBounds(frame)];
  const canvas = frame.getBoundingClientRect();
  for (const node of nodes) {
    if (excluded.has(node) || branches.has(node) || node.localName === 'tspan') continue;
    const parent = node.parentElement?.closest('g');
    if (parent && !branches.has(parent)) continue;
    const rect = node.getBoundingClientRect();
    if ((!rect.width && !rect.height) || !intersectsCanvas(rect, canvas)) continue;
    const style = node.ownerDocument.defaultView!.getComputedStyle(node);
    if (style.visibility === 'hidden' || style.opacity === '0') continue;
    rects.push(rect);
  }
  return guideIndex(rects);
}

function closest(lines: Line[], value: number) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid]!.value < value) lo = mid + 1;
    else hi = mid;
  }
  const before = lines[lo - 1], after = lines[lo];
  return before && (!after || value - before.value < after.value - value) ? before : after;
}

// A rotated grip moves along one line (the side normal or the diagonal).
// Choose the nearest intersection along that line, keeping the opposite grip fixed.
function snapRotated(index: Index | undefined, box: Bounds, grip: Grip, delta: Point, turn: Matrix, axes?: Axes) {
  const dx = grip.includes('w') ? -box.width : grip.includes('e') ? box.width : 0;
  const dy = grip.includes('n') ? -box.height : grip.includes('s') ? box.height : 0;
  const held = mapPoint({ x: box.left + (box.width + dx) / 2, y: box.top + (box.height + dy) / 2 }, turn);
  const anchor = mapPoint({ x: box.left + (box.width - dx) / 2, y: box.top + (box.height - dy) / 2 }, turn);
  const projected = mapPoint(held, gestureMatrix(grip, box, { x: 0, y: 0 }, delta, false, false, turn));
  const vector = { x: projected.x - anchor.x, y: projected.y - anchor.y };
  const length = Math.hypot(vector.x, vector.y);
  if (!length) return { delta, guides: [] };
  let best: { distance: number; scale: number; guide?: Guide } | undefined;
  for (const axis of ['x', 'y'] as const) {
    if (Math.abs(vector[axis]) < .0001) continue;
    const at = projected[axis];
    const scaleAxis = axes?.[axis];
    const candidate = index && closest(index[axis].edges, at);
    const line = candidate && Math.abs(candidate.value - at) * length / Math.abs(vector[axis]) <= tolerance ? candidate : undefined;
    const fixed = scaleAxis && (nearestGuide(scaleAxis, at) ?? (!line && scaleAxis.step ? gridPosition(scaleAxis, at) : undefined));
    const value = fixed ?? line?.value;
    if (value === undefined) continue;
    const scale = (value - anchor[axis]) / vector[axis];
    const distance = Math.abs(scale - 1) * length;
    if (scale <= 0 || (best && best.distance <= distance) || (!scaleAxis?.step && distance > tolerance)) continue;
    const other = axis === 'x' ? 'y' : 'x';
    const cross = anchor[other] + vector[other] * scale;
    best = { distance, scale, guide: fixed === undefined && line ? { axis, value,
      from: Math.min(line.from, cross), to: Math.max(line.to, cross) } : undefined };
  }
  return best ? { delta: { x: anchor.x + vector.x * best.scale - held.x, y: anchor.y + vector.y * best.scale - held.y },
    guides: best.guide ? [best.guide] : [] }
    : { delta, guides: [] };
}

export function snapDrag(index: Index | undefined, bounds: Bounds, mode: TransformMode, delta: Point, locked: boolean,
  axes?: Axes, turn?: Matrix) {
  if (mode !== 'move' && mode !== 'rotate' && (turn || (mode.includes('e') && delta.x < -bounds.width) ||
      (mode.includes('w') && delta.x > bounds.width) || (mode.includes('s') && delta.y < -bounds.height) ||
      (mode.includes('n') && delta.y > bounds.height))) {
    return snapRotated(index, bounds, mode, delta, turn ?? new Matrix(), axes);
  }
  const origin = { x: 0, y: 0 };
  const preview = (d: Point) => mapBounds(bounds, gestureMatrix(mode, bounds, origin, d, false, locked));
  const proposed = preview(delta);
  const matches: { axis: Axis; diff: number; line: Line; position: number; fixed?: boolean }[] = [];
  for (const axis of ['x', 'y'] as const) {
    const near = axis === 'x' ? 'w' : 'n', far = axis === 'x' ? 'e' : 's';
    const positions = mode === 'move' ? [1, 0, 2] : mode.includes(near) ? [0] : mode.includes(far) ? [2] : [];
    const points = marks(proposed, axis);
    let best: typeof matches[number] | undefined;
    // Manual guides take precedence. Grid movement anchors the top left of
    // the selection, while resize snaps the edge held by the pointer.
    const scale = axes?.[axis];
    if (scale) {
      for (const position of positions) {
        const mark = points[position]!;
        const value = nearestGuide(scale, mark.value);
        if (value !== undefined && (!best || Math.abs(value - mark.value) < Math.abs(best.diff))) {
          best = { axis, diff: value - mark.value, line: { ...mark, value }, position, fixed: true };
        }
      }
    }
    if (best) { matches.push(best); continue; }
    if (index) for (const position of positions) {
      const value = points[position]!.value;
      const line = closest(position === 1 ? index[axis].centers : index[axis].edges, value);
      if (!line) continue;
      const diff = line.value - value;
      if (Math.abs(diff) <= tolerance && (!best || Math.abs(diff) < Math.abs(best.diff) - .01)) best = { axis, diff, line, position };
    }
    // The default one-unit grid must not suppress nearby alignment targets.
    if (!best && scale?.step && positions.length) {
      const position = mode === 'move' ? 0 : positions[0]!;
      const mark = points[position]!, value = gridPosition(scale, mark.value);
      best = { axis, diff: value - mark.value, line: { ...mark, value }, position, fixed: true };
    }
    if (best) matches.push(best);
  }
  if (!matches.length) return { delta, guides: [] as Guide[] };
  const adjusted = { ...delta };
  if (mode.length === 2) {
    // Both corner coordinates share one scale factor. Snap only the closest
    // dimension and derive the other, keeping the opposite corner stationary.
    matches.sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff));
    const { axis, line, position } = matches[0]!;
    const size = axis === 'x' ? bounds.width : bounds.height;
    const anchor = marks(bounds, axis)[2 - position]!.value;
    const factor = size && (line.value - anchor) / (position ? size : -size);
    if (factor < .01) return { delta, guides: [] as Guide[] };
    adjusted.x = (factor - 1) * bounds.width * (mode.includes('w') ? -1 : 1);
    adjusted.y = (factor - 1) * bounds.height * (mode.includes('n') ? -1 : 1);
  } else {
    for (const { axis, diff } of matches) adjusted[axis] += diff;
  }
  const final = preview(adjusted);
  const guides: Guide[] = [];
  for (const { axis, line, position, fixed } of matches) {
    if (fixed) continue;
    const mark = marks(final, axis)[position]!;
    if (Math.abs(mark.value - line.value) < .01) guides.push({ axis, value: line.value,
      from: Math.min(line.from, mark.from), to: Math.max(line.to, mark.to) });
  }
  return { delta: adjusted, guides };
}
