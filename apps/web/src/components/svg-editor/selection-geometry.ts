import { Matrix } from '@svgdotjs/svg.js';
import { svgLayers, type Point } from './svg-document';

export type Bounds = { left: number; top: number; width: number; height: number };
export type GeometryKey = keyof Bounds | 'rotation';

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

// The property panel uses root SVG user units. Canvas gestures use iframe pixels.
export function toScreen(delta: Matrix, root: Matrix) {
  return root.multiply(delta).multiply(root.inverse());
}

export function geometryDelta(box: Bounds, key: GeometryKey, value: number, locked: boolean) {
  const { left, top, width, height } = box;
  if (!Number.isFinite(value)) return new Matrix();
  if (key === 'left') return new Matrix().translate(value - left, 0);
  if (key === 'top') return new Matrix().translate(0, value - top);
  if (key === 'rotation') return new Matrix().rotate(value, left + width / 2, top + height / 2);
  if (value <= 0 || !box[key]) return new Matrix();
  const factor = value / box[key];
  const sx = locked || key === 'width' ? factor : 1;
  const sy = locked || key === 'height' ? factor : 1;
  return new Matrix(sx, 0, 0, sy, left * (1 - sx), top * (1 - sy));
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

export function gestureMatrix(mode: TransformMode, box: Bounds, start: Point, end: Point, snap: boolean, locked = false) {
  const { left, top, width, height } = box;
  const dx = end.x - start.x, dy = end.y - start.y;
  if (mode === 'move') return new Matrix().translate(dx, dy);
  if (mode === 'rotate') {
    const cx = left + width / 2, cy = top + height / 2;
    const angle = (Math.atan2(end.y - cy, end.x - cx) - Math.atan2(start.y - cy, start.x - cx)) * 180 / Math.PI;
    return new Matrix().rotate(snap ? Math.round(angle / 15) * 15 : angle, cx, cy);
  }
  const x = mode.includes('w') ? -width : mode.includes('e') ? width : 0;
  const y = mode.includes('n') ? -height : mode.includes('s') ? height : 0;
  const ax = x < 0 ? left + width : x ? left : left + width / 2;
  const ay = y < 0 ? top + height : y ? top : top + height / 2;
  // Project corner drags onto the diagonal to preserve the aspect ratio.
  const factor = Math.max(.01, 1 + (dx * x + dy * y) / Math.max(.001, x * x + y * y));
  const sx = locked || x || mode.length === 2 ? factor : 1, sy = locked || y || mode.length === 2 ? factor : 1;
  return new Matrix(sx, 0, 0, sy, ax * (1 - sx), ay * (1 - sy));
}

// A common canvas-space operation needs a different local transform under each parent.
export function localTransform(delta: Matrix, parent: Matrix, initial: string) {
  const local = parent.inverse().multiply(delta).multiply(parent);
  if (local.equals(new Matrix())) return initial;
  const prefix = local.a === 1 && local.d === 1 && local.b === 0 && local.c === 0
    ? 'translate(' + local.e + ' ' + local.f + ')' : local.toString();
  return (prefix + ' ' + initial).trim();
}

export function writeTransforms(doc: Document, changes: { index: number; value: string }[]) {
  const copy = doc.cloneNode(true) as Document;
  const layers = svgLayers(copy);
  for (const { index, value } of changes) layers[index]!.setAttribute('transform', value);
  return new XMLSerializer().serializeToString(copy);
}
