import type { DrawTool, Point } from './svg-document';

export type Axis = 'x' | 'y';
export type ManualGuide = { id: number; axis: Axis; value: number; locked: boolean };
export type DrawingAids = {
  rulers: boolean; grid: boolean; pixelGrid: boolean; spacing: number; gridSnap: boolean; coordinates: boolean;
  showGuides: boolean; guides: ManualGuide[];
};
export const defaultAids: DrawingAids = {
  rulers: true, grid: false, pixelGrid: false, spacing: 1, gridSnap: true, coordinates: false, showGuides: true, guides: [],
};

type Scale = { origin: number; scale: number; step: number; guides: number[] };
export type Axes = Record<Axis, Scale>;

// The workspace stays fixed while the paper pans and zooms. Keep the badge
// beside the actual pointer, even when a snapped handle or the pointer leaves it.
export function readoutPosition({ clientX, clientY }: { clientX: number; clientY: number }, rect: DOMRect, preferAbove = false) {
  const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
  const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
  const flip = x > Math.max(rect.width / 2, rect.width - 160);
  const above = y > rect.height - 48 || (preferAbove && y >= 48);
  return {
    left: x + (flip ? -14 : 14) + 'px',
    top: (above ? y - 39 : y + 16) + 'px',
    transform: flip ? 'translateX(-100%)' : '',
  };
}

// Shared by the rulers, grid and gestures. Positions are relative to the
// iframe, which can extend beyond the output page on either side.
export function drawingAxes(matrix: Pick<DOMMatrix, 'a' | 'd' | 'e' | 'f'>, aids: DrawingAids): Axes {
  function axis(key: Axis, scale: number, origin: number): Scale {
    const guides = aids.showGuides ? aids.guides.filter(g => g.axis === key).map(g => origin + g.value * scale) : [];
    return { origin, scale, guides, step: aids.gridSnap ? aids.spacing * scale : 0 };
  }
  return {
    x: axis('x', matrix.a, matrix.e),
    y: axis('y', matrix.d, matrix.f),
  };
}

export function gridPosition({ origin, step }: Scale, pixel: number) {
  return step ? origin + Math.round((pixel - origin) / step) * step : pixel;
}

export function nearestGuide(axis: Scale, pixel: number) {
  let best: number | undefined;
  for (const value of axis.guides) {
    const distance = Math.abs(pixel - value);
    if (distance <= 4 && (best === undefined || distance < Math.abs(pixel - best))) best = value;
  }
  return best;
}

export function snapPoint(axes: Axes, point: Point) {
  const snap = (axis: Scale, value: number) => nearestGuide(axis, value) ?? gridPosition(axis, value);
  return { x: snap(axes.x, point.x), y: snap(axes.y, point.y) };
}

// Choose the direction from the unsnapped pointer. Snapping both axes
// independently afterwards would break a square or tilt a diagonal line.
export function shapeEndpoint(tool: DrawTool, start: Point, pointer: Point, shift: boolean, axes?: Axes): Point {
  const snap = (p: Point) => axes ? snapPoint(axes, p) : p;
  if (!shift || tool === 'text') return snap(pointer);
  const dx = pointer.x - start.x, dy = pointer.y - start.y;
  const w = Math.abs(dx), h = Math.abs(dy);
  if (tool === 'line') {
    const threshold = Math.tan(Math.PI / 8);
    if (h <= w * threshold) return { x: snap(pointer).x, y: start.y };
    if (w <= h * threshold) return { x: start.x, y: snap(pointer).y };
  }
  // Project the line onto its nearest diagonal. For shapes, the longer
  // side sets the size, with the initial corner fixed in every quadrant.
  let side = tool === 'line' ? (w + h) / 2 : Math.max(w, h);
  const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
  if (axes && side) {
    const x = start.x + sx * side, y = start.y + sy * side;
    const gx = nearestGuide(axes.x, x), gy = nearestGuide(axes.y, y);
    if (gx !== undefined && (gy === undefined || Math.abs(gx - x) <= Math.abs(gy - y))) side = Math.abs(gx - start.x);
    else if (gy !== undefined) side = Math.abs(gy - start.y);
    else if (axes.x.step) side = Math.round(side / axes.x.step) * axes.x.step;
  }
  return { x: start.x + sx * side, y: start.y + sy * side };
}

// Keep numeric labels legible at arbitrary zoom levels. Compute only the
// visible ticks, using integer indices to avoid cumulative rounding errors.
export function rulerTicks(origin: number, scale: number, length: number) {
  const power = 10 ** Math.floor(Math.log10(60 / scale));
  const major = ([1, 2, 5, 10].find(k => k * power * scale >= 60) ?? 10) * power;
  const unit = major / 10, gap = unit * scale;
  const ticks: { at: number; label?: string; size: number }[] = [];
  if (!(gap > 0) || !Number.isFinite(gap)) return ticks;
  const start = Math.ceil(-origin / gap);
  for (let i = 0; i <= Math.ceil(length / gap); i++) {
    const index = start + i;
    const at = origin + index * gap;
    if (at > length) break;
    ticks.push({ at, label: index % 10 ? undefined : String(Number((index * unit).toPrecision(10))),
      size: index % 10 === 0 ? 8 : index % 5 === 0 ? 6 : 3 });
  }
  return ticks;
}
