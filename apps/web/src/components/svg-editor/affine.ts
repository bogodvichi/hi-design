import { Matrix } from '@svgdotjs/svg.js';
import type { Point } from './svg-document';

export type Linear = { rotation: number; sx: number; sy: number; skewX: number; skewY: number };
export type TransformKey = keyof Linear;
const radians = Math.PI / 180;
const clean = (n: number) => Math.abs(n) < 1e-12 ? 0 : Number(n.toPrecision(14));
const angle = (n: number) => clean(((n % 360 + 540) % 360) - 180);
const determinant = (m: Matrix) => m.a * m.d - m.b * m.c;

// A 2D matrix has only four linear coefficients. Preserve an authored angle
// when possible to disambiguate R · skewX · skewY · scale. Otherwise use a
// triangular decomposition, keeping pure vertical shear and mirrors explicit.
export function decompose(m: Matrix, preferred?: number): Linear | undefined {
  const det = determinant(m);
  const x = Math.hypot(m.a, m.b), y = Math.hypot(m.c, m.d);
  if (!m.toArray().every(Number.isFinite) || !Number.isFinite(det) || Math.abs(det) <= x * y * 1e-12) return;
  let rotation = preferred;
  if (rotation === undefined && Math.abs(m.c) < 1e-10 * y && (det < 0 || m.d > 0 || Math.abs(m.b) > 1e-10 * x)) rotation = 0;
  if (rotation === undefined || Math.abs(Math.cos(rotation * radians) * m.d - Math.sin(rotation * radians) * m.c) < y * 1e-9) {
    rotation = Math.atan2(m.b, m.a) / radians;
    if (det < 0 && Math.abs(rotation) > 90) rotation += 180;
  }
  rotation = angle(rotation);
  const c = Math.cos(rotation * radians), s = Math.sin(rotation * radians);
  const sy = c * m.d - s * m.c, sx = det / sy;
  return { rotation, sx, sy, skewX: clean(Math.atan((c * m.c + s * m.d) / sy) / radians),
    skewY: clean(Math.atan((c * m.b - s * m.a) / sx) / radians) };
}

export function linearMatrix({ rotation, sx, sy, skewX, skewY }: Linear) {
  const x = Math.tan(skewX * radians), y = Math.tan(skewY * radians);
  return new Matrix().rotate(rotation).multiply(new Matrix((1 + x * y) * sx, y * sx, x * sy, sy, 0, 0));
}

// Work in parent coordinates. The point underneath the center of the frame
// stays fixed even if the local origin is outside the selected shape.
export function replaceLinear(current: Matrix, linear: Matrix, center: Point) {
  const inv = current.inverse();
  const x = inv.a * center.x + inv.c * center.y + inv.e;
  const y = inv.b * center.x + inv.d * center.y + inv.f;
  const { a, b, c, d } = linear;
  return new Matrix(a, b, c, d, center.x - a * x - c * y, center.y - b * x - d * y);
}

export function parseTransform(text: string) {
  let matrix = new Matrix(), end = 0, rotation: number | undefined = 0;
  for (const match of text.matchAll(/([a-zA-Z]+)\s*\(([^()]*)\)/g)) {
    if (!/^[\s,]*$/.test(text.slice(end, match.index))) return;
    end = match.index + match[0].length;
    const args = match[2]!.trim().split(/[\s,]+/);
    if (args.some(value => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) return;
    const values = args.map(Number);
    if (!values.every(Number.isFinite)) return;
    const x = values[0]!, y = values[1], n = values.length;
    let step: Matrix;
    if (match[1] === 'translate' && n <= 2) step = new Matrix().translate(x, y ?? 0);
    else if (match[1] === 'rotate' && (n === 1 || n === 3)) {
      step = new Matrix().rotate(x, y ?? 0, values[2] ?? 0);
      if (rotation !== undefined) rotation += x;
    } else if (match[1] === 'scale' && n <= 2) step = new Matrix(x, 0, 0, y ?? x, 0, 0);
    else if (match[1] === 'skewX' && n === 1) step = new Matrix(1, 0, Math.tan(x * radians), 1, 0, 0);
    else if (match[1] === 'skewY' && n === 1) step = new Matrix(1, Math.tan(x * radians), 0, 1, 0, 0);
    else if (match[1] === 'matrix' && n === 6) {
      step = new Matrix(values);
      rotation = undefined;
    } else return;
    matrix = matrix.multiply(step);
  }
  if (text.slice(end).trim()) return;
  const parts = decompose(matrix, rotation);
  if (parts) return { matrix, parts };
}

export function formatTransform(matrix: Matrix, rotation?: number) {
  const parts = decompose(matrix, rotation);
  const values = matrix.toArray();
  if (!parts || !linearMatrix(parts).toArray().slice(0, 4).every((n, i) =>
    Math.abs(n - values[i]!) < 1e-8 * Math.max(1, Math.abs(n)))) return matrix.toString();
  const ops: string[] = [];
  const x = clean(matrix.e), y = clean(matrix.f);
  if (x || y) ops.push('translate(' + x + ' ' + y + ')');
  if (parts.rotation) ops.push('rotate(' + parts.rotation + ')');
  if (parts.skewX) ops.push('skewX(' + parts.skewX + ')');
  if (parts.skewY) ops.push('skewY(' + parts.skewY + ')');
  const sx = Number(parts.sx.toPrecision(14)), sy = Number(parts.sy.toPrecision(14));
  if (sx !== 1 || sy !== 1) ops.push('scale(' + sx + (sx === sy ? '' : ' ' + sy) + ')');
  return ops.join(' ');
}

export function prependTransform(delta: Matrix, initial: string, rotationDelta?: number) {
  if (delta.equals(new Matrix())) return initial;
  // Moving a layer only changes its leading translation. Leave imported
  // rotation centers and the remainder of its original transform list alone.
  if (Math.abs(delta.a - 1) + Math.abs(delta.d - 1) + Math.abs(delta.b) + Math.abs(delta.c) < 1e-12) {
    const head = initial.match(/^\s*translate\s*\([^()]*\)/)?.[0];
    const prior = head && parseTransform(head);
    const rest = prior ? initial.slice(head.length).replace(/^[\s,]+/, '') : initial;
    const x = clean(delta.e + (prior ? prior.matrix.e : 0)), y = clean(delta.f + (prior ? prior.matrix.f : 0));
    return ((x || y ? 'translate(' + x + ' ' + y + ') ' : '') + rest).trim();
  }
  const prev = parseTransform(initial);
  if (!prev) return (delta.toString() + ' ' + initial).trim();
  const turn = rotationDelta ?? (determinant(delta) > 0 ? Math.atan2(delta.b, delta.a) / radians : 0);
  return formatTransform(delta.multiply(prev.matrix), prev.parts.rotation + turn);
}

// Read rotation from the authored layers, including reflections. The browser
// matrix remains authoritative for the composed scale and skew.
export function composedParts(node: Element | null | undefined, matrix: Matrix) {
  let rotation = 0;
  for (let el: Element | null = node ?? null; el && el.localName !== 'svg'; el = el.parentElement) {
    const text = el.getAttribute('transform');
    if (!text) continue;
    const parsed = parseTransform(text);
    if (!parsed) return decompose(matrix);
    rotation = parsed.parts.rotation + (determinant(parsed.matrix) < 0 ? -rotation : rotation);
  }
  return decompose(matrix, rotation);
}
