import { Matrix, SVG } from '@svgdotjs/svg.js';
import { pathText, readPath, type Arc } from './path-data';
import type { Point } from './svg-document';
import { booleanKind } from './boolean-edit';
import { maskInfo } from './mask-references';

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

function scaledArc(arc: Arc, sx: number, sy: number): Arc {
  if (same(sx, sy) || arc.rotation % 180 === 0 || !arc.rx || !arc.ry) {
    return { ...arc, rx: clean(arc.rx * sx), ry: clean(arc.ry * sy) };
  }
  // A non-uniform stretch changes the axes of a rotated ellipse. Recover
  // its principal radii and angle from the scaled ellipse's quadratic form.
  const angle = arc.rotation * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const xx = sx * sx * ((arc.rx * c) ** 2 + (arc.ry * s) ** 2);
  const yy = sy * sy * ((arc.rx * s) ** 2 + (arc.ry * c) ** 2);
  const xy = sx * sy * c * s * (arc.rx ** 2 - arc.ry ** 2);
  const major = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
  return { ...arc, rx: clean(major), ry: clean(arc.rx * arc.ry * sx * sy / major),
    rotation: clean(Math.atan2(2 * xy, xx - yy) * 90 / Math.PI) };
}

function localShape(node: SVGGraphicsElement): Resize | undefined {
  const name = node.localName;
  if (name === 'path') {
    const path = readPath(node.getAttribute('d') ?? '');
    if (!path.length) return;
    return ({ a, d, e, f }) => {
      const map = (p: Point) => ({ x: clean(p.x * a + e), y: clean(p.y * d + f) });
      const value = pathText(path.map(s => ({ ...s, end: map(s.end), c1: s.c1 && map(s.c1),
        c2: s.c2 && map(s.c2), arc: s.arc && scaledArc(s.arc, a, d) })));
      if (!/NaN|Infinity/.test(value)) return [{ key: 'd', value }];
    };
  }
  if (name === 'polygon' || name === 'polyline') {
    const points = Array.from((node as SVGPolygonElement).points, ({ x, y }) => ({ x, y }));
    if (!points.length) return;
    return ({ a, d, e, f }) => [{ key: 'points', value: points.map(({ x, y }) =>
      clean(x * a + e) + ',' + clean(y * d + f)).join(' ') }];
  }
  if (!Object.hasOwn(fields, name)) return;
  const lengths: { key: Dimension; n: number; unit: string }[] = [];
  for (const key of fields[name as keyof typeof fields]) {
    const raw = node.getAttribute(key)?.trim() ?? '0';
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px)?$/i.test(raw)) return;
    lengths.push({ key, n: parseFloat(raw), unit: raw.endsWith('px') ? 'px' : '' });
  }
  return ({ a, d, e, f }) => {
    if (name === 'circle' && !same(a, d)) return;
    const updates: ShapeChange[] = [];
    for (const { key, n, unit } of lengths) {
      const next = key === 'width' || key === 'rx' || key === 'r' ? n * a
        : key === 'height' || key === 'ry' ? n * d
        : key.includes('x') ? n * a + e : n * d + f;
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
function styledGeometry(node: SVGGraphicsElement) {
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
export function shapeResize(node: SVGGraphicsElement, screen: Matrix, withOperands = false): Resize | undefined {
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
    if (local.a <= 0 || local.d <= 0 || !same(local.b, 0) || !same(local.c, 0)) return;
    if (same(local.a, 1) && same(local.d, 1) && same(local.e, 0) && same(local.f, 0)) return [];
    return resize(local);
  };
}

// Only the layer's own scale can be folded into its coordinates. Keep the
// translation, orientation and reflections, leaving ancestor transforms intact.
export function appliedScale(node: SVGGraphicsElement) {
  if (!node.getAttribute('transform') || node.localName === 'g') return;
  const matrix = SVG(node).matrixify();
  const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
  if (!sx || !sy || (same(sx, 1) && same(sy, 1))) return;
  const geometry = shapeResize(node, new Matrix())?.(new Matrix(sx, 0, 0, sy, 0, 0));
  if (!geometry?.length) return;
  const rest = matrix.multiply(new Matrix(1 / sx, 0, 0, 1 / sy, 0, 0));
  return [...geometry, { key: 'transform' as const, value: rest.equals(new Matrix()) ? '' : rest.toString() }];
}
