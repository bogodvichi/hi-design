import { Matrix, SVG } from '@svgdotjs/svg.js';
import { prependTransform } from './affine';
import { namespace } from './parse-svg';
import { effectAttribute, effectSelector, svgLayers } from './svg-layer-index';
import { lockedSelector } from './svg-layers';

export type LayerPick = { indices: number[]; anchor: number };
export type LayerTransition = { before: number[]; after: number[] };
export type Placement = 'above' | 'below' | 'inside';
export type LayerAction =
  | { kind: 'move'; to: number; place: Placement }
  | { kind: 'group'; name?: string }
  | { kind: 'ungroup' }
  | { kind: 'delete' };

export function pickLayer(current: LayerPick, index: number, rows: { index: number }[],
  keys: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): LayerPick {
  const add = keys.ctrlKey || keys.metaKey;
  if (keys.shiftKey) {
    const start = rows.findIndex(row => row.index === current.anchor);
    const end = rows.findIndex(row => row.index === index);
    if (start >= 0 && end >= 0) {
      const range = rows.slice(Math.min(start, end), Math.max(start, end) + 1).map(row => row.index);
      if (end < start) range.reverse();
      const span = new Set(range);
      return { indices: add ? [...current.indices.filter(i => !span.has(i)), ...range] : range, anchor: current.anchor };
    }
  }
  const indices = !add ? [index] : current.indices.includes(index)
    ? current.indices.filter(i => i !== index) : [...current.indices, index];
  return { indices, anchor: indices.at(-1) ?? -1 };
}

// A selected ancestor carries its descendants. Process each subtree once, in paint order.
export function selectionRoots(layers: SVGGraphicsElement[], indices: number[]) {
  const picked = new Set<Element | undefined>(indices.map(index => layers[index]));
  return [...new Set(indices)].filter(index => {
    const layer = layers[index];
    if (!layer) return false;
    for (let p = layer.parentElement; p; p = p.parentElement) {
      if (picked.has(p)) return false;
    }
    return true;
  }).sort((a, b) => a - b);
}

export function movable(node: Element) {
  return !node.closest(lockedSelector) && !node.querySelector(lockedSelector);
}

// A mask, filter, shared reference or group opacity applies to the composite.
// Moving part of it across this boundary would silently change the picture.
export function effectParent(node: Element) {
  return node.parentElement?.closest(effectSelector) ?? null;
}

export function canGroupLayers(nodes: Element[]) {
  if (!nodes.length || nodes.some(node => node.localName === 'tspan')) return false;
  const parent = effectParent(nodes[0]!);
  if (nodes.length === 1) return !!parent && nodes[0]!.parentElement === parent &&
    svgLayers(parent).every(layer => nodes[0]!.contains(layer));
  return nodes.every(node => effectParent(node) === parent);
}

export function dropParent(sources: Element[], target: Element, place: Placement) {
  const parent = place === 'inside' ? target : target.parentElement;
  if (!parent || parent.closest(lockedSelector) || (place === 'inside' && target.localName !== 'g')) return null;
  const boundary = parent.closest(effectSelector);
  if (sources.some(source => effectParent(source) !== boundary)) return null;
  if (!sources.length || sources.some(source => source.contains(target) ||
    (source.parentElement !== parent && (source.localName === 'tspan' || !['svg', 'g'].includes(parent.localName))))) return null;
  return parent;
}

function commonParent(nodes: Element[]) {
  let parent = nodes[0]!.parentElement;
  while (parent && !nodes.every(node => parent!.contains(node))) parent = parent.parentElement;
  return parent;
}

const inherited = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'color', 'font-size', 'font-family', 'font-weight',
  'font-style', 'text-anchor', 'letter-spacing', 'visibility', 'paint-order', 'marker-start', 'marker-mid', 'marker-end'];

function property(node: Element, key: string) {
  return (node as SVGElement).style?.getPropertyValue(key) || node.getAttribute(key);
}

function inheritedValue(parent: Element, key: string) {
  for (let el: Element | null = parent; el; el = el.parentElement) {
    const value = property(el, key);
    if (value && value !== 'inherit') return value;
  }
  return null;
}

// Use the actual frame matrices when available, including viewBox and CSS transforms.
// Detached XML and hidden groups can fall back to their SVG transform lists.
function coordinates(node: Element, rendered?: Element) {
  const matrix = (rendered as SVGGraphicsElement | undefined)?.getScreenCTM?.();
  if (matrix) return new Matrix(matrix);
  let result = new Matrix();
  for (let el: Element | null = node; el; el = el.parentElement) {
    const transform = el.getAttribute('transform');
    if (!transform) continue;
    if (!/^(?:\s*(?:matrix|translate|rotate|scale|skewX|skewY)\s*\([\d.,+eE\s-]+\)[,\s]*)+$/.test(transform)) return null;
    result = SVG(el).matrixify().multiply(result);
  }
  return result;
}

function preservePlacement(node: Element, parent: Element, rendered: Map<Element, Element>) {
  const from = node.parentElement!;
  if (from === parent) return true;
  const before = coordinates(from, rendered.get(from));
  const after = coordinates(parent, rendered.get(parent));
  if (!before || !after || !(after.a * after.d - after.b * after.c)) return false;
  if (!before.equals(after)) {
    const delta = after.inverse().multiply(before);
    if (!delta.toArray().every(Number.isFinite) || property(node, 'transform') !== node.getAttribute('transform')) return false;
    const next = prependTransform(delta, node.getAttribute('transform') ?? '');
    if (next) node.setAttribute('transform', next);
    else node.removeAttribute('transform');
  }
  for (const key of inherited) {
    if (property(node, key)) continue;
    const value = inheritedValue(from, key);
    if (value !== inheritedValue(parent, key)) node.setAttribute(key, value ?? 'initial');
  }
  return true;
}

export function groupReferences(doc: Document) {
  const ids = new Set<string>();
  for (const element of doc.querySelectorAll('*')) {
    if (element.localName === 'style') {
      for (const match of (element.textContent ?? '').matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/gi)) ids.add(match[1]!);
    }
    for (const attr of element.attributes) {
      if (attr.localName === 'href' && attr.value.startsWith('#')) ids.add(attr.value.slice(1));
      for (const match of attr.value.matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/gi)) ids.add(match[1]!);
      if (attr.localName === 'begin' || attr.localName === 'end') {
        for (const value of attr.value.split(';')) ids.add(value.trim().split('.')[0]!);
      }
    }
  }
  return ids;
}

function needsContainer(group: Element, children: Element[], references: Set<string>, stylesheet: boolean) {
  if (stylesheet || references.has(group.id) || group.querySelector(':scope > :is(animate,animateTransform,animateMotion,set)')) return true;
  const opacity = Number(property(group, 'opacity') ?? 1);
  if (!Number.isFinite(opacity) || (opacity !== 1 && children.length > 1)) return true;
  if ((group as SVGElement).style.transform || property(group, 'transform-origin')) return true;
  return ['clip-path', 'mask', 'filter', 'mix-blend-mode', 'isolation'].some(key => {
    const value = property(group, key);
    return value && !['none', 'normal', 'auto'].includes(value);
  });
}

function visibleChildren(layers: SVGGraphicsElement[]) {
  const parents = new Set<Element>(layers);
  const children = new Map<Element, Element[]>();
  for (const layer of layers) {
    let parent = layer.parentElement;
    while (parent) {
      const listed = parents.has(parent);
      if (listed || parent.matches(effectSelector)) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent)!.push(layer);
      }
      if (listed) break;
      parent = parent.parentElement;
    }
  }
  return children;
}

export function changeLayers(doc: Document, indices: number[], action: LayerAction, frame: SVGGraphicsElement[] = []) {
  const copy = doc.cloneNode(true) as Document;
  const layers = svgLayers(copy);
  const roots = selectionRoots(layers, indices);
  const nodes = roots.map(i => layers[i]!);
  if (!nodes.length || !nodes.every(movable)) return null;
  const rendered = new Map<Element, Element>();
  if (frame.length) {
    layers.forEach((node, i) => {
      const live = frame[i];
      if (!live) return;
      rendered.set(node, live);
      if (node.parentElement && live.parentElement) rendered.set(node.parentElement, live.parentElement);
    });
  }
  const selected = new Set<Element>();
  if (action.kind === 'delete') {
    nodes.forEach(node => node.remove());
  } else if (action.kind === 'group') {
    const parent = commonParent(nodes);
    if (!canGroupLayers(nodes) || !parent || !['svg', 'g'].includes(parent.localName)) return null;
    if (parent.matches(effectSelector) && visibleChildren(layers).get(parent)?.length === nodes.length &&
        nodes.every(node => node.parentElement === parent)) {
      parent.removeAttribute(effectAttribute);
      return { xml: new XMLSerializer().serializeToString(copy), indices: [svgLayers(copy).findIndex(layer => layer.isSameNode(parent))] };
    }
    let front: Element = nodes.at(-1)!;
    while (front.parentElement !== parent) front = front.parentElement!;
    const group = copy.createElementNS(namespace, 'g');
    if (action.name) group.setAttribute('data-hidesign-name', action.name);
    front.after(group);
    for (const node of nodes) {
      if (!preservePlacement(node, parent, rendered)) return null;
      group.append(node);
    }
    selected.add(group);
  } else if (action.kind === 'ungroup') {
    const references = groupReferences(copy);
    const stylesheet = !!copy.querySelector('style');
    const children = visibleChildren(layers);
    for (const group of nodes) {
      const members = children.get(group);
      if (group.localName !== 'g' || !members?.length) return null;
      members.forEach(child => selected.add(child));
      if (needsContainer(group, members, references, stylesheet)) {
        if (property(group, 'display') === 'none' || property(group, 'visibility') === 'hidden') return null;
        group.setAttribute(effectAttribute, 'preserve');
        continue;
      }
      const opacity = Number(property(group, 'opacity') ?? 1);
      for (const child of group.children) {
        // Definitions and descriptive nodes move with the contents, without
        // taking on presentation attributes intended for painted children.
        if (child.namespaceURI !== namespace || child.matches(
          'defs,metadata,title,desc,style,script,symbol,clipPath,mask,pattern,marker,filter,linearGradient,radialGradient',
        )) continue;
        if (!preservePlacement(child, group.parentElement!, rendered)) return null;
        if (property(group, 'display') === 'none') child.setAttribute('display', 'none');
        if (opacity !== 1) {
          const combined = opacity * Number(property(child, 'opacity') ?? 1);
          if (!Number.isFinite(combined)) return null;
          const style = (child as SVGElement).style;
          if (style?.opacity) style.setProperty('opacity', String(combined), style.getPropertyPriority('opacity'));
          else child.setAttribute('opacity', String(combined));
        }
      }
      group.replaceWith(...group.childNodes);
    }
  } else {
    const target = layers[action.to];
    const parent = target && dropParent(nodes, target, action.place);
    if (!target || !parent) return null;
    const sameParent = nodes.every(node => node.parentElement === parent);
    for (const node of nodes) {
      if (!preservePlacement(node, parent, rendered)) return null;
      selected.add(node);
    }
    if (action.place === 'inside') parent.append(...nodes);
    else if (action.place === 'above') target.after(...nodes);
    else target.before(...nodes);
    if (sameParent) {
      const reordered = svgLayers(copy);
      if (layers.every((node, i) => node === reordered[i])) return null;
    }
  }
  const next = svgLayers(copy);
  return { xml: new XMLSerializer().serializeToString(copy),
    indices: next.flatMap((node, i) => selected.has(node) ? [i] : []) };
}
