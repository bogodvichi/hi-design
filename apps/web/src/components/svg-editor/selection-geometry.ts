import { Matrix } from '@svgdotjs/svg.js';
import { prependTransform, type Linear } from './affine';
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

// Keep the true edge directions, with lengths already accounted for by the
// measured box. Remove reflections so the handles still name the visible sides.
export function frameAxes(matrix: Matrix, parts: Linear) {
  const x = Math.hypot(matrix.a, matrix.b) * Math.sign(parts.sx);
  const y = Math.hypot(matrix.c, matrix.d) * Math.sign(parts.sy);
  const axes = new Matrix(matrix.a / x, matrix.b / x, matrix.c / y, matrix.d / y, 0, 0);
  if (Math.abs(axes.a * axes.d - axes.b * axes.c) < 1e-6) return new Matrix().rotate(parts.rotation);
  return axes;
}

// A pivot is temporary selection state. Signed fractions keep it attached to
// the same part of the artwork across zoom, resize, reflection and undo.
export function pivotSpace(box: Bounds, axes: Matrix | undefined, parts: Linear | undefined, zoom: number) {
  const sx = (box.width || zoom) * Math.sign(parts?.sx ?? 1);
  const sy = (box.height || zoom) * Math.sign(parts?.sy ?? 1);
  const basis = new Matrix(sx, 0, 0, sy, box.left + box.width / 2, box.top + box.height / 2);
  return axes ? axes.multiply(basis) : basis;
}

export function pivotOffset(point: Point, space: Matrix, snap: boolean) {
  if (snap) {
    let distance = 8, best: Point | undefined;
    for (const x of [0, -.5, .5]) for (const y of [0, -.5, .5]) {
      const p = mapPoint({ x, y }, space);
      const d = Math.hypot(point.x - p.x, point.y - p.y);
      if (d < distance) { best = { x, y }; distance = d; }
    }
    if (best) return best;
  }
  return mapPoint(point, space.inverse());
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

export function geometryDelta(box: Bounds & { rotation?: number }, key: GeometryKey, value: number, locked: boolean,
  axes?: Matrix, pivot?: Point) {
  const { left, top, width, height } = box;
  if (!Number.isFinite(value)) return new Matrix();
  if (key === 'left') return new Matrix().translate(value - left, 0);
  if (key === 'top') return new Matrix().translate(0, value - top);
  if (key === 'rotation') return new Matrix().rotate(value, pivot?.x ?? left + width / 2, pivot?.y ?? top + height / 2);
  if (value <= 0 || !box[key]) return new Matrix();
  const factor = value / measuredSize(box[key]);
  const sx = locked || key === 'width' ? factor : 1;
  const sy = locked || key === 'height' ? factor : 1;
  const delta = new Matrix(sx, 0, 0, sy, left * (1 - sx), top * (1 - sy));
  const basis = axes ?? new Matrix().rotate(box.rotation ?? 0);
  return toScreen(delta, centeredAxes(basis, { x: left + width / 2, y: top + height / 2 }));
}

export function centeredAxes(axes: Matrix, center: Point) {
  const { x, y } = center;
  return new Matrix().translate(x, y).multiply(axes).multiply(new Matrix().translate(-x, -y));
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

export function gripScale(mode: Grip, box: Bounds, delta: Point, locked: boolean, turn?: Matrix) {
  const { left, top, width, height } = box;
  const { x: dx, y: dy } = turn ? mapPoint(delta, turn.inverse()) : delta;
  const x = mode.includes('w') ? -width : mode.includes('e') ? width : 0;
  const y = mode.includes('n') ? -height : mode.includes('s') ? height : 0;
  const ax = x < 0 ? left + width : x ? left : left + width / 2;
  const ay = y < 0 ? top + height : y ? top : top + height / 2;
  // Project onto the diagonal in the quadrant of the pointer. A locked side
  // scales both axes but reflects only the axis that crossed its anchor.
  const flipX = x * (x + dx) < 0, flipY = y * (y + dy) < 0;
  const length2 = x * x + y * y;
  const factor = length2 ? Math.max(.01, (Math.abs((x + dx) * x) + Math.abs((y + dy) * y)) / length2) : 1;
  const sx = locked || x || mode.length === 2 ? factor : 1, sy = locked || y || mode.length === 2 ? factor : 1;
  const scale = (a: number, d: number) => {
    const m = new Matrix(a, 0, 0, d, ax * (1 - a), ay * (1 - d));
    return turn ? toScreen(m, turn) : m;
  };
  return { delta: scale(flipX ? -sx : sx, flipY ? -sy : sy),
    reflection: flipX || flipY ? scale(flipX ? -1 : 1, flipY ? -1 : 1) : undefined };
}

export function gestureMatrix(mode: TransformMode, box: Bounds, start: Point, end: Point, snap: boolean, locked = false,
  turn?: Matrix, pivot?: Point, rotation?: number) {
  const { left, top, width, height } = box;
  const delta = { x: end.x - start.x, y: end.y - start.y };
  if (mode === 'move') return new Matrix().translate(delta.x, delta.y);
  if (mode === 'rotate') {
    const center = { x: left + width / 2, y: top + height / 2 };
    const { x: cx, y: cy } = pivot ?? (turn ? mapPoint(center, turn) : center);
    const angle = (Math.atan2(end.y - cy, end.x - cx) - Math.atan2(start.y - cy, start.x - cx)) * 180 / Math.PI;
    const current = rotation ?? (turn ? angleOf(turn) : 0);
    return new Matrix().rotate(snap ? Math.round((angle + current) / 15) * 15 - current : angle, cx, cy);
  }
  return gripScale(mode, box, delta, locked, turn).delta;
}

// A common canvas-space operation needs a different local transform under each parent.
export function localTransform(delta: Matrix, parent: Matrix, initial: string, resizing = false) {
  const local = parent.inverse().multiply(delta).multiply(parent);
  // Conjugating a rotation by a stretched parent adds local shear. Use the
  // gesture angle, reversing it if the parent has mirrored the axes.
  const rotates = Math.abs(delta.a - delta.d) + Math.abs(delta.b + delta.c) < 1e-10;
  const direction = Math.sign(parent.a * parent.d - parent.b * parent.c);
  return prependTransform(local, initial, !resizing && rotates ? angleOf(delta) * direction : 0);
}

export function writeTransforms(doc: Document, changes: { index: number; value: string }[]) {
  const copy = doc.cloneNode(true) as Document;
  const layers = svgLayers(copy);
  for (const { index, value } of changes) layers[index]!.setAttribute('transform', value);
  return new XMLSerializer().serializeToString(copy);
}
