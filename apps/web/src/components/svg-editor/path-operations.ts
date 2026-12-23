import type { SvgPathOperand, SvgPathOperation, SvgPathRequest } from '@open-design/contracts';
import { effectParent, groupReferences, movable } from './layer-actions';
import { namespace } from './parse-svg';
import { svgLayers } from './svg-layer-index';
import { editIndex } from './svg-patches';

const geometry = new Set(['x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'x1', 'y1', 'x2', 'y2', 'd']);
const primitives = new Set(['rect', 'circle', 'ellipse', 'polygon', 'line', 'polyline']);

export function isCompoundPath(node?: Element) {
  return node?.localName === 'path' && /[mM][^mM]*[mM]/.test(node.getAttribute('d') ?? '');
}

export function pathOptions(nodes: SVGGraphicsElement[]) {
  const convertible = nodes.length > 0 && nodes.every(node => primitives.has(node.localName));
  const closed = nodes.length > 0 && nodes.every(node => node.localName === 'path'
    ? /z\s*$/i.test(node.getAttribute('d') ?? '')
    : primitives.has(node.localName) && !['line', 'polyline'].includes(node.localName));
  const shapes = nodes.length > 0 && nodes.every(node => primitives.has(node.localName) || node.localName === 'path');
  return { convertible, closed, shapes };
}

function shapeData(node: SVGGraphicsElement, style: CSSStyleDeclaration): SvgPathOperand {
  const type = node.localName;
  if (type === 'path') return { type, d: node.getAttribute('d') ?? '' };
  if (type === 'line') {
    const { x1, y1, x2, y2 } = node as SVGLineElement;
    return { type, x1: x1.baseVal.value, y1: y1.baseVal.value, x2: x2.baseVal.value, y2: y2.baseVal.value };
  }
  if (type === 'polyline' || type === 'polygon') {
    const points = (node as SVGPolygonElement).points;
    return { type, points: Array.from(points, p => [p.x, p.y]) };
  }
  // getBBox is local to the shape, with CSS lengths and percentages resolved.
  const { x, y, width, height } = node.getBBox();
  if (type === 'rect') {
    const rect = node as SVGRectElement;
    const radius = (key: 'rx' | 'ry') => {
      const raw = style.getPropertyValue(key);
      if (raw === 'auto') return;
      return raw.endsWith('px') ? parseFloat(raw) : rect[key].baseVal.value;
    };
    const rx = radius('rx'), ry = radius('ry');
    return { type, x, y, width, height, ...(rx !== undefined && { rx }), ...(ry !== undefined && { ry }) };
  }
  const cx = x + width / 2, cy = y + height / 2;
  if (type === 'circle') return { type, cx, cy, r: width / 2 };
  if (type === 'ellipse') return { type, cx, cy, rx: width / 2, ry: height / 2 };
  throw new Error('Unsupported SVG shape');
}

function hasEffects(style: CSSStyleDeclaration) {
  return ['clip-path', 'mask-image', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'animation-name']
    .some(key => {
      const value = style.getPropertyValue(key);
      return value && value !== 'none';
    });
}

// Only inspect references and read layout when the command is invoked.
export function pathRequest(doc: Document, roots: number[], rendered: SVGGraphicsElement[],
  operation: SvgPathOperation): SvgPathRequest | null {
  const nodes = roots.map(index => editIndex(doc).layers[index]!);
  const boolean = roots.length > 1 && operation !== 'convert';
  const options = pathOptions(nodes);
  if (!options.shapes || (operation === 'convert' && !options.convertible) || nodes.some(node => !movable(node) || effectParent(node))) return null;
  const references = groupReferences(doc);
  const shapes: SvgPathOperand[] = [];
  let inverse: DOMMatrix | undefined;
  for (const index of roots) {
    const target = rendered[index];
    if (!target || target.querySelector('metadata[data-hidesign-boolean]') || (target.id && references.has(target.id)) || target.style.getPropertyValue('d') ||
      target.querySelector(':scope > :not(title,desc,metadata)')) return null;
    const view = target.ownerDocument.defaultView!;
    const style = view.getComputedStyle(target);
    if (style.visibility !== 'visible' || style.display === 'none' || hasEffects(style)) return null;
    if (boolean) {
      for (let parent = target.parentElement; parent && parent.localName !== 'svg'; parent = parent.parentElement) {
        if (hasEffects(view.getComputedStyle(parent)) || parent.querySelector(':scope > :is(animate,animateTransform,animateMotion,set)')) return null;
      }
    }
    const shape = shapeData(target, style);
    shape.fillRule = style.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
    if (boolean) {
      const matrix = target.getScreenCTM();
      if (!matrix || !(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c) > 0)) return null;
      if (!inverse) inverse = matrix.inverse();
      else {
        // The result keeps the bottom layer's transform and its parent.
        const m = inverse.multiply(matrix);
        shape.matrix = [m.a, m.b, m.c, m.d, m.e, m.f];
      }

    }
    shapes.push(shape);
  }
  if (operation === 'outline') {
    const layer = rendered[roots[0]!]!;
    const style = layer.ownerDocument.defaultView!.getComputedStyle(layer);
    if (style.stroke === 'none' || style.vectorEffect === 'non-scaling-stroke' || style.strokeWidth.includes('%') ||
      style.strokeDasharray.includes('%') || layer.hasAttribute('pathLength')) return null;
    const dash = style.strokeDasharray === 'none' ? [] : style.strokeDasharray.split(/[, ]+/).map(parseFloat);
    return { operation, shapes, stroke: { width: parseFloat(style.strokeWidth), dash, dashOffset: parseFloat(style.strokeDashoffset),
      join: style.strokeLinejoin as 'round' | 'miter' | 'bevel', cap: style.strokeLinecap as 'round' | 'square' | 'butt',
      miterLimit: Number(style.strokeMiterlimit) } };
  }
  return { operation, shapes };
}


export function asPath(source: SVGGraphicsElement, d: string, rendered?: SVGGraphicsElement) {
  const path = source.ownerDocument.createElementNS(namespace, 'path');
  for (const attr of source.attributes) {
    if (!attr.namespaceURI && geometry.has(attr.localName)) continue;
    path.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  }
  for (const key of geometry) path.style.removeProperty(key);
  if (path.getAttribute('style') === '') path.removeAttribute('style');
  path.setAttribute('d', d);
  path.append(...source.cloneNode(true).childNodes);
  // Element selectors such as "rect.icon" can stop matching after conversion.
  // Compare both tags in the sandbox and pin only properties that would change.
  if (rendered && rendered.localName !== 'path' && rendered.ownerDocument.querySelector('style')) {
    const view = rendered.ownerDocument.defaultView!;
    const probe = rendered.ownerDocument.createElementNS(namespace, 'path');
    for (const attr of rendered.attributes) {
      if (attr.namespaceURI || !geometry.has(attr.localName)) probe.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    probe.setAttribute('d', d);
    const keys = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linejoin',
      'stroke-linecap', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'paint-order', 'vector-effect'];
    const original = view.getComputedStyle(rendered);
    const before = keys.map(key => original.getPropertyValue(key));
    rendered.replaceWith(probe);
    try {
      const after = view.getComputedStyle(probe);
      keys.forEach((key, i) => {
        if (before[i] && before[i] !== after.getPropertyValue(key)) path.style.setProperty(key, before[i]!, 'important');
      });
    } finally { probe.replaceWith(rendered); }
  }
  return path;
}

function outlineStroke(source: SVGGraphicsElement, path: SVGPathElement, rendered: SVGGraphicsElement) {
  const style = rendered.ownerDocument.defaultView!.getComputedStyle(rendered);
  path.style.setProperty('fill', style.stroke, 'important');
  path.style.setProperty('fill-opacity', style.strokeOpacity);
  path.style.setProperty('fill-rule', 'nonzero');
  path.style.setProperty('stroke', 'none', 'important');
  if (style.fill === 'none' || source.localName === 'line' || Number(style.fillOpacity) === 0) return path;
  const group = source.ownerDocument.createElementNS(namespace, 'g');
  const once = ['id', 'transform', 'data-hidesign-name', 'opacity'];
  for (const key of once) {
    if (source.hasAttribute(key)) group.setAttribute(key, source.getAttribute(key)!);
    source.removeAttribute(key);
    path.removeAttribute(key);
  }
  group.style.opacity = style.opacity;
  source.style.opacity = path.style.opacity = '1';
  source.style.setProperty('stroke', 'none', 'important');
  path.replaceChildren();
  if (style.paintOrder.startsWith('stroke')) group.append(path, source);
  else group.append(source, path);
  return group;
}

export function replaceWithPaths(doc: Document, roots: number[], operation: SvgPathOperation, paths: string[],
  rendered?: SVGGraphicsElement[], sources?: number[], preserve?: SvgPathRequest) {
  const pieces = operation === 'divide' || operation === 'split';
  if (!roots.length || !paths.length || (!pieces && paths.length !== (operation === 'convert' ? roots.length : 1)) ||
    paths.some(d => !/^m/i.test(d) || /NaN|Infinity/.test(d))) throw new Error('Invalid path result');
  const copy = doc.cloneNode(true) as Document;
  const layers = svgLayers(copy);
  const original = roots.map(index => layers[index]!);
  const base = original[0]!;
  const created: SVGGraphicsElement[] = [];
  if (operation === 'convert') {
    original.forEach((node, i) => {
      const path = asPath(node, paths[i]!, rendered?.[roots[i]!]);
      node.replaceWith(path);
      created.push(path);
    });
  } else {
    const used = new Set<Element>();
    for (const [index, d] of paths.entries()) {
      const source = original[sources?.[index] ?? 0]!;
      const path = asPath(source, d, rendered?.[roots[sources?.[index] ?? 0]!]);
      if (used.has(source)) {
        path.removeAttribute('id');
        path.removeAttribute('data-hidesign-name');
        path.replaceChildren();
      }
      used.add(source);
      if (source !== base) {
        path.removeAttribute('transform');
        if (base.hasAttribute('transform')) path.setAttribute('transform', base.getAttribute('transform')!);
      }
      if (operation === 'compound') path.style.setProperty('fill-rule', 'evenodd');
      if (preserve) {
        const metadata = copy.createElementNS(namespace, 'metadata');
        metadata.setAttribute('data-hidesign-boolean', operation);
        const children = copy.createElementNS(namespace, 'svg');
        original.forEach((node, i) => {
          const child = node.cloneNode(true) as SVGGraphicsElement;
          const matrix = preserve.shapes[i]?.matrix;
          if (matrix) child.setAttribute('transform', 'matrix(' + matrix.join(' ') + ')');
          else child.removeAttribute('transform');
          children.append(child);
        });
        metadata.textContent = new XMLSerializer().serializeToString(children);
        path.append(metadata);
      }
      created.push(operation === 'outline' ? outlineStroke(base.cloneNode(true) as SVGGraphicsElement, path, rendered![roots[0]!]!) : path);
    }
    base.before(...created);
    original.forEach(node => node.remove());
  }
  const selected = new Set(created);
  return { xml: new XMLSerializer().serializeToString(copy),
    indices: svgLayers(copy).flatMap((node, i) => selected.has(node) ? [i] : []) };
}
