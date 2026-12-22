import { Matrix } from '@svgdotjs/svg.js';
import { svgLayers, type Point } from './svg-document';

export type Bounds = { left: number; top: number; width: number; height: number };
export type GeometryKey = keyof Bounds | 'rotation';

// Chromium reports screen bounds as floats. Use the same stabilized integer
// for the inspector and its next edit, especially inside transformed groups.
export function measuredSize(value: number) {
  const integer = Math.round(value);
  return Math.abs(value - integer) < Math.min(.001, Math.abs(value) * 1e-7) ? integer : value;
}

export function mapBounds(box: Bounds, matrix: Matrix): Bounds {
  const { a, b, c, d, e, f } = matrix;
  const { left, top, width, height } = box;
  return {
    left: a * left + c * top + e + Math.min(0, a * width) + Math.min(0, c * height),
    top: b * left + d * top + f + Math.min(0, b * width) + Math.min(0, d * height),
    width: Math.abs(a * width) + Math.abs(c * height),
    height: Math.abs(b * width) + Math.abs(d * height),
  };
}

export function angleOf(matrix: Matrix) {
  return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
}

export function mapPoint({ x, y }: Point, m: Matrix): Point {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

// A frame is measured along its own axes. Its origin is the rotated canvas
// origin, so there is no second pivot to update during a resize.
export function frameGeometry(box: Bounds, mapping: Matrix) {
  const center = mapPoint({ x: box.left + box.width / 2, y: box.top + box.height / 2 }, mapping);
  const width = box.width * Math.hypot(mapping.a, mapping.b);
  const height = box.height * Math.hypot(mapping.c, mapping.d);
  return { left: center.x - width / 2, top: center.y - height / 2, width, height,
    rotation: (angleOf(mapping) + 540) % 360 - 180 };
}

// The property panel uses root SVG user units. Canvas gestures use iframe pixels.
export function toScreen(delta: Matrix, root: Matrix) {
  return root.multiply(delta).multiply(root.inverse());
}

export function geometryDelta(box: Bounds & { rotation?: number }, key: GeometryKey, value: number, locked: boolean) {
  const { left, top, width, height } = box;
  if (!Number.isFinite(value)) return new Matrix();
  if (key === 'left') return new Matrix().translate(value - left, 0);
  if (key === 'top') return new Matrix().translate(0, value - top);
  if (key === 'rotation') return new Matrix().rotate(value, left + width / 2, top + height / 2);
  if (value <= 0 || !box[key]) return new Matrix();
  const factor = value / measuredSize(box[key]);
  const sx = locked || key === 'width' ? factor : 1;
  const sy = locked || key === 'height' ? factor : 1;
  const delta = new Matrix(sx, 0, 0, sy, left * (1 - sx), top * (1 - sy));
  return box.rotation ? toScreen(delta, new Matrix().rotate(box.rotation, left + width / 2, top + height / 2)) : delta;
}
export type Grip = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 'e' | 's' | 'w';
export type TransformMode = Grip | 'move' | 'rotate';
export type Layout = 'alignLeft' | 'alignCenter' | 'alignRight' | 'alignTop' | 'alignMiddle' | 'alignBottom' | 'spaceX' | 'spaceY';

export function boxFrom(a: Point, b: Point): Bounds {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

export function boundsOf(rects: Bounds[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.left + r.width);
    bottom = Math.max(bottom, r.top + r.height);
  }
  return { left, top, width: right - left, height: bottom - top };
}

export function enclosed(area: Bounds, r: Bounds) {
  return r.left >= area.left && r.top >= area.top &&
    r.left + r.width <= area.left + area.width && r.top + r.height <= area.top + area.height;
}

export function layoutOffsets(rects: Bounds[], layout: Layout): Point[] {
  const offsets = rects.map(() => ({ x: 0, y: 0 }));
  if (rects.length < 2) return offsets;
  const horizontal = ['alignLeft', 'alignCenter', 'alignRight', 'spaceX'].includes(layout);
  const axis = horizontal ? 'x' : 'y';
  const start = horizontal ? 'left' : 'top';
  const size = horizontal ? 'width' : 'height';
  if (layout === 'spaceX' || layout === 'spaceY') {
    if (rects.length < 3) return offsets;
    const sorted = rects.map((rect, index) => ({ rect, index })).sort((a, b) => a.rect[start] - b.rect[start]);
    const first = sorted[0]!.rect, last = sorted.at(-1)!.rect;
    const occupied = rects.reduce((sum, rect) => sum + rect[size], 0);
    const gap = (last[start] + last[size] - first[start] - occupied) / (rects.length - 1);
    let edge = first[start] + first[size] + gap;
    for (const { rect, index } of sorted.slice(1, -1)) {
      offsets[index]![axis] = edge - rect[start];
      edge += rect[size] + gap;
    }
  } else {
    const box = boundsOf(rects);
    const factor = layout === 'alignCenter' || layout === 'alignMiddle' ? .5 :
      layout === 'alignRight' || layout === 'alignBottom' ? 1 : 0;
    rects.forEach((rect, i) => {
      offsets[i]![axis] = box[start] - rect[start] + (box[size] - rect[size]) * factor;
    });
  }
  return offsets;
}

export function gestureMatrix(mode: TransformMode, box: Bounds, start: Point, end: Point, snap: boolean, locked = false,
  turn?: Matrix) {
  const { left, top, width, height } = box;
  const delta = { x: end.x - start.x, y: end.y - start.y };
  if (mode === 'move') return new Matrix().translate(delta.x, delta.y);
  if (mode === 'rotate') {
    const center = { x: left + width / 2, y: top + height / 2 };
    const { x: cx, y: cy } = turn ? mapPoint(center, turn) : center;
    const angle = (Math.atan2(end.y - cy, end.x - cx) - Math.atan2(start.y - cy, start.x - cx)) * 180 / Math.PI;
    const current = turn ? angleOf(turn) : 0;
    return new Matrix().rotate(snap ? Math.round((angle + current) / 15) * 15 - current : angle, cx, cy);
  }
  const { x: dx, y: dy } = turn ? mapPoint(delta, turn.inverse()) : delta;
  const x = mode.includes('w') ? -width : mode.includes('e') ? width : 0;
  const y = mode.includes('n') ? -height : mode.includes('s') ? height : 0;
  const ax = x < 0 ? left + width : x ? left : left + width / 2;
  const ay = y < 0 ? top + height : y ? top : top + height / 2;
  // Project corner drags onto the diagonal to preserve the aspect ratio.
  const factor = Math.max(.01, 1 + (dx * x + dy * y) / Math.max(.001, x * x + y * y));
  const sx = locked || x || mode.length === 2 ? factor : 1, sy = locked || y || mode.length === 2 ? factor : 1;
  const resize = new Matrix(sx, 0, 0, sy, ax * (1 - sx), ay * (1 - sy));
  return turn ? toScreen(resize, turn) : resize;
}

// A common canvas-space operation needs a different local transform under each parent.
export function localTransform(delta: Matrix, parent: Matrix, initial: string) {
  const local = parent.inverse().multiply(delta).multiply(parent);
  if (local.equals(new Matrix())) return initial;
  // Conjugating a translation preserves its linear identity. Test it before
  // the matrix round trip so fractional viewport scales do not leak into XML.
  const prefix = delta.a === 1 && delta.d === 1 && delta.b === 0 && delta.c === 0
    ? 'translate(' + local.e + ' ' + local.f + ')' : local.toString();
  return (prefix + ' ' + initial).trim();
}

export function writeTransforms(doc: Document, changes: { index: number; value: string }[]) {
  const copy = doc.cloneNode(true) as Document;
  const layers = svgLayers(copy);
  for (const { index, value } of changes) layers[index]!.setAttribute('transform', value);
  return new XMLSerializer().serializeToString(copy);
}
