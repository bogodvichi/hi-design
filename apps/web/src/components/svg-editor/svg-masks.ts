import { maskInfo } from './mask-references';
export { maskInfo } from './mask-references';
import { namespace, parseSvg } from './parse-svg';
import { svgLayers } from './svg-layer-index';
import { Matrix, SVG } from '@svgdotjs/svg.js';
import { mapBounds } from './selection-geometry';

export type ObjectSession = {
  mode: 'outline' | 'content' | 'operands';
  source: string;
  index: number;
  selection: number[];
  complete: (doc: Document) => string | Promise<string>;
};


export function maskOwner(node: Element) {
  let owner = node;
  for (let p = node.parentElement; p && p.localName !== 'svg'; p = p.parentElement) {
    if (p.hasAttribute('data-hidesign-focus')) break;
    if (p.getAttribute('data-hidesign-effects') === 'preserve') continue;
    if (maskInfo(p)?.enabled) owner = p;
  }
  return owner;
}

function transformOf(node: Element) {
  return new Matrix(SVG(node as SVGElement).matrixify());
}

function definitionMatrix(node: SVGGraphicsElement, def: SVGElement) {
  let matrix = new Matrix();
  const units = def.getAttribute(def.localName === 'mask' ? 'maskContentUnits' : 'clipPathUnits');
  if (units === 'objectBoundingBox') {
    const box = node.getBBox();
    matrix = new Matrix(box.width, 0, 0, box.height, box.x, box.y);
  }
  return matrix.multiply(transformOf(def));
}

function projectedRect(box: SVGRect, matrix: Matrix) {
  const { left, top, width, height } = mapBounds({ left: box.x, top: box.y, width: box.width, height: box.height }, matrix);
  return new DOMRect(left, top, width, height);
}

// getBoundingClientRect ignores clipping. Project the artwork and mask into
// the same axes before intersecting them, including for a rotated selection.
export function visibleBounds(node: SVGGraphicsElement, ancestors = false, axes?: Matrix): DOMRect {
  const screen = axes && node.getScreenCTM();
  let rect = axes && screen ? projectedRect(node.getBBox(), axes.multiply(screen)) : node.getBoundingClientRect();
  for (let layer: SVGGraphicsElement | null = node; layer && layer.localName !== 'svg';
    layer = ancestors ? layer.parentElement as SVGGraphicsElement | null : null) {
    const info = maskInfo(layer);
    if (!info?.enabled) continue;
    const ctm = layer.getScreenCTM();
    const svg = layer.ownerSVGElement;
    if (!ctm || !svg) continue;
    // A clip intersects the mask. Several mask-image layers can use different
    // composite operators, so don't approximate them with the first layer.
    const masks = info.references.filter(ref => ref.key === 'mask');
    for (const { def, key } of info.references) {
      if (key === 'mask' && masks.length > 1) continue;
      const measure = node.ownerDocument.createElementNS(namespace, 'g');
      measure.style.cssText = 'visibility:hidden;pointer-events:none';
      for (const child of def.children) measure.append(child.cloneNode(true));
      const matrix = new Matrix(ctm).multiply(definitionMatrix(layer, def));
      svg.append(measure);
      try {
        const box = measure.getBBox();
        if (!box.width || !box.height) continue;
        const clip = projectedRect(box, axes ? axes.multiply(matrix) : matrix);
        const x = Math.max(rect.left, clip.left);
        const y = Math.max(rect.top, clip.top);
        const right = Math.min(rect.right, clip.right);
        const bottom = Math.min(rect.bottom, clip.bottom);
        if (right > x && bottom > y) rect = new DOMRect(x, y, right - x, bottom - y);
      } finally { measure.remove(); }
    }
  }
  return rect;
}

export function maskSession(source: string, index: number, rendered: SVGGraphicsElement, mode: 'outline' | 'content'): ObjectSession {
  const doc = parseSvg(source)!;
  let layer = svgLayers(doc)[index]!;
  const info = mode === 'content' ? maskInfo(rendered) : maskInfo(layer);
  if (!info || info.multiple) throw new Error('Cannot isolate mask');
  const root = doc.documentElement;
  if (root.hasAttribute('data-hidesign-session') || doc.querySelector('[data-hidesign-focus]')) throw new Error('Nested session');
  root.setAttribute('data-hidesign-session', mode);
  // Give an imported leaf a stationary mask parent before moving its content.
  // No wrapper is saved when the user cancels or exits without making an edit.
  if (mode === 'content' && layer.localName !== 'g') {
    const wrapper = doc.createElementNS(namespace, 'g');
    for (const name of [info.key, 'transform', 'data-hidesign-disabled-mask', 'data-hidesign-mask-linked']) {
      if (!layer.hasAttribute(name)) continue;
      wrapper.setAttribute(name, layer.getAttribute(name)!);
      layer.removeAttribute(name);
    }
    if (info.css) {
      const key = info.key === 'mask' ? 'mask-image' : 'clip-path';
      wrapper.style.setProperty(key, info.enabled ? 'url("#' + info.id + '")' : 'none', 'important');
      layer.style.setProperty(key, 'none', 'important');
    } else if (layer.style.getPropertyValue(info.key)) {
      wrapper.style.setProperty(info.key, layer.style.getPropertyValue(info.key), layer.style.getPropertyPriority(info.key));
      layer.style.removeProperty(info.key);
    }
    layer.replaceWith(wrapper);
    wrapper.append(layer);
    layer = wrapper;
  }
  layer.setAttribute('data-hidesign-subject', '');
  let focus: SVGGraphicsElement;
  if (mode === 'outline') {
    const screen = rendered.getScreenCTM()!;
    const base = rendered.ownerDocument.querySelector('svg')!.getScreenCTM()!;
    focus = doc.createElementNS(namespace, 'g');
    focus.setAttribute('transform', new Matrix(base.inverse().multiply(screen)).multiply(definitionMatrix(rendered, info.def)).toString());
    focus.append(...info.def.childNodes);
    root.append(focus);
  } else {
    focus = layer;
  }
  focus.setAttribute('data-hidesign-focus', 'children');
  const children = svgLayers(doc);
  if (!children.length) throw new Error('No editable layers');
  const initial = transformOf(children[0]!);
  const moveTogether = mode === 'outline' && info.linked && focus.childElementCount === 1;
  const mapping = moveTogether && definitionMatrix(rendered, info.def);
  return {
    mode, index, source: new XMLSerializer().serializeToString(doc), selection: [0],
    complete(edited) {
      const copy = edited.cloneNode(true) as Document;
      const target = copy.querySelector<SVGGraphicsElement>('[data-hidesign-subject]')!;
      const working = copy.querySelector<SVGGraphicsElement>('[data-hidesign-focus]')!;
      if (!target || !working || !svgLayers(copy).length) throw new Error('Empty session');
      if (mode === 'outline') {
        const def = copy.getElementById(info.id)!;
        if (mapping && working.childElementCount === 1) {
          const child = svgLayers(copy)[0]!;
          const delta = transformOf(child).multiply(initial.inverse());
          if (!delta.equals(new Matrix())) {
            target.setAttribute('transform', transformOf(target).multiply(mapping).multiply(delta).multiply(mapping.inverse()).toString());
            child.setAttribute('transform', initial.toString());
          }
        }
        def.append(...working.childNodes);
        working.remove();
      }
      working.removeAttribute('data-hidesign-focus');
      target.removeAttribute('data-hidesign-subject');
      copy.documentElement.removeAttribute('data-hidesign-session');
      return new XMLSerializer().serializeToString(copy);
    },
  };
}

export function showSession(root: SVGSVGElement) {
  const mode = root.getAttribute('data-hidesign-session');
  if (!mode) return;
  const focus = root.querySelector<SVGGraphicsElement>('[data-hidesign-focus]');
  if (!focus) return;
  const subject = root.querySelector<SVGGraphicsElement>('[data-hidesign-subject]');
  const context = mode === 'outline' && subject ? subject : focus;
  for (let current: Element = context; current !== root && current.parentElement; current = current.parentElement) {
    for (const sibling of current.parentElement.children) {
      if (sibling !== current && sibling !== focus && sibling.namespaceURI === namespace && !['defs', 'style'].includes(sibling.localName)) {
        (sibling as SVGElement).style.setProperty('opacity', '.20', 'important');
      }
    }
  }
  if (mode === 'content') {
    const info = maskInfo(focus);
    if (!info) return;
    focus.style.setProperty(info.key, 'none', 'important');
    // Keep the original boundary visible while positioning uncropped artwork.
    const boundary = root.ownerDocument.createElementNS(namespace, 'g');
    boundary.setAttribute('data-mask-boundary', '');
    boundary.setAttribute('transform', transformOf(focus).multiply(definitionMatrix(focus, info.def)).toString());
    for (const child of info.def.children) {
      const outline = child.cloneNode(true) as SVGElement;
      for (const item of [outline, ...outline.querySelectorAll<SVGElement>('*')]) {
        item.removeAttribute('id');
        if (item.localName === 'image') item.style.visibility = 'hidden';
        item.style.cssText += ';fill:none!important;stroke:#3378f6!important;stroke-dasharray:4 3!important;' +
          'stroke-width:1.5!important;vector-effect:non-scaling-stroke!important;pointer-events:none!important';
      }
      boundary.append(outline);
    }
    focus.after(boundary);
  } else if (mode === 'operands') {
    subject?.style.setProperty('display', 'none', 'important');
  } else if (mode === 'outline') {
    const info = maskInfo(subject ?? undefined);
    if (!info || !subject) return;
    if (info.kind === 'clip') {
      subject.style.setProperty(info.key, 'none', 'important');
      subject.style.setProperty('opacity', '.60', 'important');
      focus.style.opacity = '.35';
      for (const shape of focus.querySelectorAll<SVGGraphicsElement>('rect,circle,ellipse,path,polygon,polyline')) {
        shape.style.setProperty('fill', '#5290ff', 'important');
        shape.style.setProperty('stroke', '#2464df', 'important');
        shape.style.setProperty('stroke-width', '2', 'important');
        shape.style.setProperty('vector-effect', 'non-scaling-stroke', 'important');
      }
    } else {
      // The frame-only reference follows handles, nodes and stop edits live.
      // The source definition is restored only on Finish.
      focus.style.opacity = '0.001';
      subject.style.setProperty('mask', 'url(#' + info.id + ')', 'important');
      for (const child of focus.children) {
        if (['title', 'desc', 'metadata'].includes(child.localName)) continue;
        if (!child.id) child.id = 'hd-preview-' + Math.random().toString(36).slice(2);
        const use = root.ownerDocument.createElementNS(namespace, 'use');
        use.setAttribute('href', '#' + child.id);
        info.def.append(use);
      }
    }
  }
}
