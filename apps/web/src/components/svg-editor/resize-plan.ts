import { Matrix } from '@svgdotjs/svg.js';
import { formatTransform, parseTransform } from './affine';
import { booleanKind, unpack } from './boolean-edit';
import { maskInfo } from './mask-references';
import { namespace } from './parse-svg';
import { mapPoint } from './selection-geometry';
import { shapeResize, type Dimension } from './shape-resize';

export type ResizeChange = { index: number; key: Dimension | 'transform' | 'operands' | 'stroke-width'; value: string };
type Step = (delta: Matrix, changes: ResizeChange[], preview: boolean) => void;

// Operands live in the result path's local space. Update the saved XML only
// on commit, so dragging a boolean never reparses its operands on each frame.
export function operandWriter(path: SVGGraphicsElement) {
  const shapes = unpack(path).map(node => {
    const parsed = parseTransform(node.getAttribute('transform') ?? '');
    if (!parsed) throw new Error('Invalid operand transform');
    const { matrix } = parsed;
    return { node, matrix, resize: shapeResize(node, matrix) };
  });
  return (local: Matrix) => {
    const root = path.ownerDocument.createElementNS(namespace, 'svg');
    for (const { node, matrix, resize } of shapes) {
      const copy = node.cloneNode(true) as SVGGraphicsElement;
      const edits = resize?.(local);
      if (edits) for (const { key, value } of edits) copy.setAttribute(key, value);
      else copy.setAttribute('transform', local.multiply(matrix).toString());
      root.append(copy);
    }
    return new XMLSerializer().serializeToString(root);
  };
}

// Capture local transforms and geometry once. A group can contain thousands
// of layers, so pointer moves must not perform layout reads or rebuild an index.
export function resizePlan(root: SVGGraphicsElement, indices: ReadonlyMap<Element, number>, parent: Matrix) {
  const steps: Step[] = [];
  function visit(node: SVGGraphicsElement, basis: Matrix, carried: boolean) {
    const index = indices.get(node);
    if (index === undefined) return;
    const parsed = parseTransform(node.getAttribute('transform') ?? '');
    if (!parsed) return;
    const initial = parsed.matrix;
    const screen = basis.multiply(initial);
    if (!(screen.a * screen.d - screen.b * screen.c)) return;
    const inverse = basis.inverse();
    const transform = (delta: Matrix) => formatTransform(inverse.multiply(delta).multiply(screen), parsed.parts.rotation);
    if (node.localName === 'g') {
      // Keep the mask coordinate system with the group, including shared and
      // objectBoundingBox definitions. Cancel this matrix on resized leaves
      // so neither their geometry nor their stroke receives the scale twice.
      const children = [...node.children];
      const carry = !!maskInfo(node) || children.some(child =>
        !indices.has(child) && child.matches('a,svg,switch,g,foreignObject'));
      if (carry && !carried) steps.push((delta, changes) => {
        changes.push({ index, key: 'transform', value: transform(delta) });
      });
      for (const child of children) visit(child as SVGGraphicsElement, screen, carried || carry);
      return;
    }
    let operands: ReturnType<typeof operandWriter> | undefined;
    const live = booleanKind(node);
    if (live) {
      try { operands = operandWriter(node); } catch { /* Keep unrecognized metadata intact. */ }
    }
    const resize = shapeResize(node, screen, !!operands);
    const local = screen.inverse();
    const text = node.localName === 'text' && node !== root && node.getBBox?.();
    const center = text && mapPoint({ x: text.x + text.width / 2, y: text.y + text.height / 2 }, screen);
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    const stroke = style && style.stroke !== 'none' && style.vectorEffect !== 'non-scaling-stroke'
      && style.strokeWidth.endsWith('px') ? parseFloat(style.strokeWidth) : 0;
    steps.push((delta, changes, preview) => {
      const edits = resize?.(delta);
      if (edits || center) {
        if (edits) for (const edit of edits) changes.push({ index, ...edit });
        if (operands && !preview) {
          changes.push({ index, key: 'operands', value: operands(local.multiply(delta).multiply(screen)) });
        }
        if (center || carried) {
          const next = center && mapPoint(center, delta);
          const move = center && next ? new Matrix().translate(next.x - center.x, next.y - center.y) : new Matrix();
          changes.push({ index, key: 'transform', value: transform(carried ? delta.inverse().multiply(move) : move) });
        }
        return;
      }
      // Imported effects, skewed axes and relative units may require a
      // transform. A uniform scale still allows exact stroke compensation.
      if (!carried) changes.push({ index, key: 'transform', value: transform(delta) });
      const factor = Math.hypot(delta.a, delta.b);
      if (stroke && factor && Math.abs(factor - Math.hypot(delta.c, delta.d)) < 1e-7 &&
          Math.abs(delta.a * delta.c + delta.b * delta.d) < 1e-7) {
        changes.push({ index, key: 'stroke-width', value: String(stroke / factor) });
      }
    });
  }
  visit(root, parent, false);
  return (delta: Matrix, preview = false) => {
    const changes: ResizeChange[] = [];
    if (!delta.equals(new Matrix())) for (const step of steps) step(delta, changes, preview);
    return changes;
  };
}
