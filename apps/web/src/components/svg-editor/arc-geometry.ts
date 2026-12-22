import type { Arc } from './path-data';
import type { Point } from './svg-document';

export type ArcHandle = 'rx' | 'ry' | 'rotation';

// SVG endpoint-to-center conversion. When the authored ellipse is too small,
// the renderer scales both radii together to span the chord.
export function arcAxes(from: Point, to: Point, arc: Arc) {
  const angle = arc.rotation * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const dx = from.x - mid.x, dy = from.y - mid.y;
  const x = dx * cos + dy * sin, y = dy * cos - dx * sin;
  const norm = arc.rx && arc.ry ? Math.hypot(x / arc.rx, y / arc.ry) : 0;
  const rx = arc.rx * Math.max(1, norm), ry = arc.ry * Math.max(1, norm);
  const k = norm > 0 && norm < 1 ? (arc.large === arc.sweep ? -1 : 1) * Math.sqrt(1 - norm * norm) / norm : 0;
  const u = ry ? k * y * rx / ry : 0, v = rx ? -k * x * ry / rx : 0;
  const center = { x: mid.x + cos * u - sin * v, y: mid.y + sin * u + cos * v };
  return { arc, center, rx, ry, xAxis: { x: cos, y: sin }, yAxis: { x: sin, y: -cos } };
}

export function dragArc(axes: ReturnType<typeof arcAxes>, handle: ArcHandle, start: Point, end: Point): Partial<Arc> {
  const { center, arc } = axes;
  if (handle === 'rotation') {
    const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
    const degrees = arc.rotation + (angle(end) - angle(start)) * 180 / Math.PI;
    return { rotation: +((degrees % 360 + 540) % 360 - 180).toFixed(2) };
  }
  const axis = handle === 'rx' ? axes.xAxis : axes.yAxis;
  const delta = (end.x - start.x) * axis.x + (end.y - start.y) * axis.y;
  return { [handle]: Math.max(0, +(arc[handle] + delta).toFixed(4)) };
}
