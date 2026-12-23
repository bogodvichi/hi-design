import { Matrix } from '@svgdotjs/svg.js';
import { parseTransform, prependTransform } from './affine';
import { booleanKind } from './boolean-edit';
import { maskInfo } from './mask-references';
import { namespace } from './parse-svg';
import { asPath } from './path-operations';
import { operandWriter, type ResizeChange } from './resize-plan';
import { shapeResize, styledGeometry } from './shape-resize';
import { svgLayers } from './svg-layer-index';

function canBake(node: SVGGraphicsElement) {
  if (maskInfo(node) || node.hasAttribute('transform-origin') || styledGeometry(node) ||
      node.querySelector('animate,animateTransform,animateMotion,set')) return false;
  const style = node.ownerDocument.defaultView?.getComputedStyle(node);
  return !style || [style.filter, style.clipPath, style.maskImage, style.fill, style.stroke,
    style.markerStart, style.markerMid, style.markerEnd].every(value => !value?.includes('url('));
}

// Apply only the selected layer. For groups, push the matrix one level down
// without ungrouping the children or rewriting shared definitions.
export function bakeTransform(node: SVGGraphicsElement, index: number, indices: ReadonlyMap<Element, number>) {
  const parsed = parseTransform(node.getAttribute('transform') ?? '');
  if (!parsed || !node.hasAttribute('transform') || !canBake(node)) return;
  const { matrix } = parsed;
  const edits: ResizeChange[] = [{ index, key: 'transform', value: '' }];
  if (node.localName === 'g') {
    for (const child of node.children) {
      if (child.matches('title,desc,metadata,defs')) continue;
      const key = indices.get(child);
      if (key === undefined || styledGeometry(child as SVGGraphicsElement) || child.hasAttribute('transform-origin')) return;
      edits.push({ index: key, key: 'transform', value: prependTransform(matrix, child.getAttribute('transform') ?? '') });
    }
  } else {
    const geometry = shapeResize(node, new Matrix(), true, true)?.(matrix);
    if (!geometry) return;
    if (booleanKind(node)) {
      try { edits.push({ index, key: 'operands', value: operandWriter(node)(matrix) }); }
      catch { return; }
    }
    for (const attr of geometry) edits.push({ index, ...attr });
    // Unlike a V resize, applying a transform must preserve the outline.
    // A lone rx/ry sets both radii before the two axes are scaled.
    if (node.localName === 'rect' && (node.hasAttribute('rx') || node.hasAttribute('ry'))) {
      for (const key of ['rx', 'ry'] as const) {
        const raw = node.getAttribute(key) ?? node.getAttribute(key === 'rx' ? 'ry' : 'rx')!;
        const radius = Number(raw.trim().replace(/px$/i, ''));
        if (!Number.isFinite(radius) || radius < 0) return;
        const factor = Math.abs(key === 'rx' ? matrix.a : matrix.d);
        edits.push({ index, key, value: String(Number((radius * factor).toPrecision(12))) });
      }
    }
  }
  return edits;
}

// A sheared rectangle or rotated ellipse cannot generally keep its native
// tag. Offer the conversion explicitly, and preserve the rendered paint.
export function bakeAsPath(node: SVGGraphicsElement) {
  if (!['rect', 'ellipse', 'circle'].includes(node.localName) || !node.hasAttribute('transform') || !canBake(node)) return;
  const parsed = parseTransform(node.getAttribute('transform')!);
  if (!parsed || !node.getBBox) return;
  const { x, y, width: w, height: h } = node.getBBox();
  if (!w || !h) return;
  let rx = w / 2, ry = h / 2;
  if (node.localName === 'rect') {
    const rect = node as SVGRectElement;
    const a = rect.rx.baseVal.value, b = rect.ry.baseVal.value;
    rx = Math.min(rx, rect.hasAttribute('rx') ? a : b);
    ry = Math.min(ry, rect.hasAttribute('ry') ? b : a);
  }
  const arc = 'A' + rx + ' ' + ry + ' 0 0 1 ';
  const d = !rx || !ry ? ['M', x, y, 'h', w, 'v', h, 'h', -w, 'Z'] : [
    'M', x + rx, y, 'H', x + w - rx, arc, x + w, y + ry, 'V', y + h - ry, arc, x + w - rx, y + h,
    'H', x + rx, arc, x, y + h - ry, 'V', y + ry, arc, x + rx, y, 'Z',
  ];
  const path = node.ownerDocument.createElementNS(namespace, 'path');
  path.setAttribute('d', d.join(' '));
  const result = shapeResize(path, new Matrix(), false, true)?.(parsed.matrix)?.[0]?.value;
  if (!result) return;
  return (doc: Document, index: number) => {
    const copy = doc.cloneNode(true) as Document;
    const layer = svgLayers(copy)[index]!;
    const baked = asPath(layer, result, node);
    baked.removeAttribute('transform');
    layer.replaceWith(baked);
    return { xml: new XMLSerializer().serializeToString(copy), indices: [index] };
  };
}
