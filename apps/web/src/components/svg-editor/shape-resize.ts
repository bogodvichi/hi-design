import { Matrix } from '@svgdotjs/svg.js';
import { pathText, readPath, type Arc } from './path-data';
import type { Point } from './svg-document';
import { booleanKind } from './boolean-edit';
import { maskInfo } from './mask-references';
import { formatTransform, parseTransform } from './affine';

const fields = {
  rect: ['x', 'y', 'width', 'height'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  line: ['x1', 'y1', 'x2', 'y2'],
} as const;
export type Dimension = typeof fields[keyof typeof fields][number] | 'points' | 'd';
export type ShapeChange = { key: Dimension; value: string };
type Resize = (matrix: Matrix) => ShapeChange[] | undefined;

const clean = (n: number) => Number(n.toPrecision(12));
const same = (a: number, b: number) => Math.abs(a - b) < 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));

function scaledArc(arc: Arc, matrix: Matrix): Arc {
  const { a: sx, b, c: shear, d: sy } = matrix;
  const det = sx * sy - b * shear;
  if (!arc.rx || !arc.ry) return arc;
  if (sx > 0 && sy > 0 && same(b, 0) && same(shear, 0) && (same(sx, sy) || arc.rotation % 180 === 0)) {
    return { ...arc, rx: clean(arc.rx * sx), ry: clean(arc.ry * sy) };
  }
  // A non-uniform stretch changes the axes of a rotated ellipse. Recover
  // its principal radii and angle from the scaled ellipse's quadratic form.
  const angle = arc.rotation * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const ux = arc.rx * (sx * c + shear * s), uy = arc.rx * (b * c + sy * s);
  const vx = arc.ry * (shear * c - sx * s), vy = arc.ry * (sy * c - b * s);
  const xx = ux * ux + vx * vx, yy = uy * uy + vy * vy, xy = ux * uy + vx * vy;
  const major = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
  return { ...arc, rx: clean(major), ry: clean(arc.rx * arc.ry * Math.abs(det) / major), sweep: det < 0 ? !arc.sweep : arc.sweep,
    rotation: clean(Math.atan2(2 * xy, xx - yy) * 90 / Math.PI) };
}

function localShape(node: SVGGraphicsElement): Resize | undefined {
  const name = node.localName;
  if (name === 'path') {
    const path = readPath(node.getAttribute('d') ?? '');
    if (!path.length) return;
    return matrix => {
      const { a, b, c, d, e, f } = matrix;
      const map = (p: Point) => ({ x: clean(p.x * a + p.y * c + e), y: clean(p.x * b + p.y * d + f) });
      const value = pathText(path.map(s => ({ ...s, end: map(s.end), c1: s.c1 && map(s.c1),
        c2: s.c2 && map(s.c2), arc: s.arc && scaledArc(s.arc, matrix) })));
      if (!/NaN|Infinity/.test(value)) return [{ key: 'd', value }];
    };
  }
  if (name === 'polygon' || name === 'polyline') {
    const points = Array.from((node as SVGPolygonElement).points, ({ x, y }) => ({ x, y }));
    if (!points.length) return;
    return ({ a, b, c, d, e, f }) => [{ key: 'points', value: points.map(({ x, y }) =>
      clean(x * a + y * c + e) + ',' + clean(x * b + y * d + f)).join(' ') }];
  }
  if (!Object.hasOwn(fields, name)) return;
  const lengths: { key: Dimension; n: number; unit: string }[] = [];
  for (const key of fields[name as keyof typeof fields]) {
    const raw = node.getAttribute(key)?.trim() ?? '0';
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px)?$/i.test(raw)) return;
    lengths.push({ key, n: parseFloat(raw), unit: raw.endsWith('px') ? 'px' : '' });
  }
  return ({ a, b, c, d, e, f }) => {
    if (name !== 'line' && (!same(b, 0) || !same(c, 0))) return;
    if (name === 'circle' && !same(Math.abs(a), Math.abs(d))) return;
    const get = (key: string) => lengths.find(item => item.key === key)?.n ?? 0;
    const updates: ShapeChange[] = [];
    for (const { key, n, unit } of lengths) {
      const next = key === 'width' || key === 'rx' || key === 'r' ? n * Math.abs(a)
        : key === 'height' || key === 'ry' ? n * Math.abs(d)
        : key.includes('x') ? n * a + e + (key === 'x' ? Math.min(a, 0) * get('width') : c * get(key.replace('x', 'y')))
        : n * d + f + (key === 'y' ? Math.min(d, 0) * get('height') : b * get(key.replace('y', 'x')));
      if (!Number.isFinite(next)) return;
      if (!same(n, next)) updates.push({ key, value: clean(next) + unit });
    }
    return updates;
  };
}

const geometryRule = /(?:^|[;{])\s*(?:x|y|cx|cy|width|height|r|rx|ry|d|transform|transform-origin)\s*:/i;

function controlsGeometry(node: Element, rules: CSSRuleList): boolean {
  for (const rule of rules) {
    if ('selectorText' in rule && typeof rule.selectorText === 'string' &&
        geometryRule.test(rule.cssText) && node.matches(rule.selectorText)) return true;
    if ('cssRules' in rule && controlsGeometry(node, (rule as CSSGroupingRule).cssRules)) return true;
  }
  return false;
}

// The mounted tree is replaced when its stylesheets change. Look up relevant
// rules once per SVG, even if a selected group has thousands of descendants.
const geometryStyles = new WeakMap<Element, SVGStyleElement[]>();
export function styledGeometry(node: SVGGraphicsElement) {
  if (geometryRule.test(node.getAttribute('style') ?? '')) return true;
  const svg = node.ownerSVGElement;
  if (!svg) return false;
  let styles = geometryStyles.get(svg);
  if (!styles) {
    styles = [...svg.ownerDocument.querySelectorAll<SVGStyleElement>('svg style')]
      .filter(el => geometryRule.test(el.textContent ?? ''));
    geometryStyles.set(svg, styles);
  }
  return styles.some(({ sheet }) => !sheet || controlsGeometry(node, sheet.cssRules));
}

// Snapshot once at pointer-down. All deltas are relative to this geometry,
// including the last pointer-up after any number of live previews.
export function shapeResize(node: SVGGraphicsElement, screen: Matrix, withOperands = false, baking = false): Resize | undefined {
  if (!(screen.a * screen.d - screen.b * screen.c) || maskInfo(node) || (!withOperands && booleanKind(node)) ||
      node.querySelector('animate,animateTransform,animateMotion,set') || node.hasAttribute('transform-origin')) return;
  const style = node.ownerDocument.defaultView?.getComputedStyle(node);
  if (style && ((style.filter && style.filter !== 'none') || (style.clipPath && style.clipPath !== 'none') ||
      (style.maskImage && style.maskImage !== 'none'))) return;
  if (styledGeometry(node)) return;
  const resize = localShape(node);
  if (!resize) return;
  const inverse = screen.inverse();
  return delta => {
    const local = inverse.multiply(delta).multiply(screen);
    if (!baking && (local.a <= 0 || local.d <= 0 || !same(local.b, 0) || !same(local.c, 0))) return;
    if (local.equals(new Matrix())) return [];
    return resize(local);
  };
}

// Only the layer's own scale can be folded into its coordinates. Keep the
// translation, orientation and reflections, leaving ancestor transforms intact.
export function appliedScale(node: SVGGraphicsElement) {
  if (!node.getAttribute('transform') || node.localName === 'g') return;
  const parsed = parseTransform(node.getAttribute('transform')!);
  if (!parsed) return;
  const { matrix, parts } = parsed;
  const sx = Math.abs(parts.sx), sy = Math.abs(parts.sy);
  if (!sx || !sy || (same(sx, 1) && same(sy, 1))) return;
  const geometry = shapeResize(node, new Matrix())?.(new Matrix(sx, 0, 0, sy, 0, 0));
  if (!geometry?.length) return;
  const rest = matrix.multiply(new Matrix(1 / sx, 0, 0, 1 / sy, 0, 0));
  return [...geometry, { key: 'transform' as const, value: formatTransform(rest, parts.rotation) }];
}
