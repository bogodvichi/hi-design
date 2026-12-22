import type { Point } from './svg-document';

export type Axis = 'x' | 'y';
export type ManualGuide = { id: number; axis: Axis; value: number; locked: boolean };
export type DrawingAids = {
  rulers: boolean; grid: boolean; spacing: number; gridSnap: boolean; coordinates: boolean;
  showGuides: boolean; guides: ManualGuide[];
};
export const defaultAids: DrawingAids = {
  rulers: false, grid: false, spacing: 10, gridSnap: false, coordinates: false, showGuides: true, guides: [],
};

type Scale = { origin: number; scale: number; step: number; guides: number[] };
export type Axes = Record<Axis, Scale>;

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
