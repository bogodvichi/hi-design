import { svgLayers } from './svg-layer-index';

const lock = 'data-hidesign-locked';
export const lockedSelector = '[' + lock + '="true"]';
const savedDisplay = 'data-hidesign-display';
const nameAttribute = 'data-hidesign-name';

export function layerName(layer: SVGGraphicsElement) {
  return layer.getAttribute(nameAttribute)?.trim() || layer.getAttribute('inkscape:label')?.trim() ||
    layer.getAttribute('data-name')?.trim() || layer.id ||
    (['text', 'tspan'].includes(layer.localName) && layer.textContent?.trim()) || '';
}

export function renameLayer(doc: Document, index: number, value: string) {
  const name = value.trim();
  if (!name) return null;
  const copy = doc.cloneNode(true) as Document;
  const node = svgLayers(copy)[index];
  if (!node || node.closest(lockedSelector) || name === layerName(node)) return null;
  // Keep identifiers, CSS selectors, <use> references and visible text intact.
  node.setAttribute(nameAttribute, name);
  return new XMLSerializer().serializeToString(copy);
}

// Store only direct relationships. Traversal stops at each collapsed branch.
export function layerTree(layers: SVGGraphicsElement[]) {
  const indices = new Map<Element, number>();
  const roots: number[] = [];
  const children: number[][] = [];
  const parents: number[] = [];
  const keys: string[] = [];
  layers.forEach((layer, index) => {
    let ancestor = layer.parentElement;
    while (ancestor && !indices.has(ancestor)) ancestor = ancestor.parentElement;
    const parent = ancestor ? indices.get(ancestor)! : -1;
    const siblings = parent < 0 ? roots : children[parent]!;
    // Identified groups follow their id through sorting. Anonymous groups retain
    // their structural position across reparses and edits in other branches.
    keys.push(layer.id ? '#' + layer.id : (keys[parent] ?? '') + '/' + siblings.length);
    indices.set(layer, index);
    parents.push(parent);
    children.push([]);
    siblings.push(index);
  });
  return { roots, parents, children, keys };
}

// SVG paints later siblings in front, so pop each sibling list in reverse.
export function layerOrder(tree: ReturnType<typeof layerTree>, expanded: ReadonlySet<string>) {
  const rows: { index: number; depth: number }[] = [];
  const stack = tree.roots.map(index => ({ index, depth: 0 }));
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    if (!expanded.has(tree.keys[row.index]!)) continue;
    for (const index of tree.children[row.index]!) stack.push({ index, depth: row.depth + 1 });
  }
  return rows;
}

function visibility(node: Element) {
  const style = node.ownerDocument.defaultView?.getComputedStyle(node) ?? (node as SVGElement).style;
  const displayNone = (style?.display || node.getAttribute('display')) === 'none';
  const invisible = ['hidden', 'collapse'].includes(style?.visibility || node.getAttribute('visibility') || '');
  return { displayNone, invisible };
}

// Read layout-dependent styles once per mounted document, only for rows we actually visit.
export function layerStateReader(layers: SVGGraphicsElement[]) {
  const hidden = new Map<Element, boolean>();
  function isHidden(node: Element | null): boolean {
    if (!node || node.namespaceURI !== 'http://www.w3.org/2000/svg') return false;
    if (!hidden.has(node)) {
      const { displayNone, invisible } = visibility(node);
      hidden.set(node, displayNone || invisible || isHidden(node.parentElement));
    }
    return hidden.get(node)!;
  }
  const cache = new Map<number, LayerState>();
  return (index: number) => {
    const node = layers[index];
    if (!node) return undefined;
    const known = cache.get(index);
    if (known) return known;
    const state = {
      hidden: isHidden(node),
      inheritedHidden: isHidden(node.parentElement),
      locked: !!node.closest(lockedSelector),
      inheritedLock: !!node.parentElement?.closest(lockedSelector),
      lockedChild: node.childElementCount > 0 && !!node.querySelector(lockedSelector),
    };
    cache.set(index, state);
    return state;
  };
}

export interface LayerState {
  hidden: boolean;
  inheritedHidden: boolean;
  locked: boolean;
  inheritedLock: boolean;
  lockedChild: boolean;
}

export function toggleLayerLock(doc: Document, index: number) {
  const copy = doc.cloneNode(true) as Document;
  const node = svgLayers(copy)[index]!;
  updateLayerState(node, { key: 'lock' }, false);
  return new XMLSerializer().serializeToString(copy);
}

export function toggleLayerVisibility(doc: Document, index: number, rendered?: SVGGraphicsElement) {
  const copy = doc.cloneNode(true) as Document;
  const node = svgLayers(copy)[index]!;
  updateLayerState(node, { key: 'visibility', rendered }, !!copy.querySelector('style'));
  return new XMLSerializer().serializeToString(copy);
}

export type LayerStateEdit = { key: 'rename'; value: string } | { key: 'lock' } |
  { key: 'visibility'; rendered?: SVGGraphicsElement };

export function updateLayerState(node: SVGGraphicsElement, edit: LayerStateEdit, sheet: boolean) {
  if (edit.key === 'rename') {
    node.setAttribute(nameAttribute, edit.value.trim());
    return [nameAttribute];
  }
  if (edit.key === 'lock') {
    if (node.getAttribute(lock) === 'true') node.removeAttribute(lock);
    else node.setAttribute(lock, 'true');
    return [lock];
  }
  const { displayNone, invisible } = visibility(edit.rendered ?? node);
  const original = node.getAttribute(savedDisplay);
  if (original !== null) {
    node.removeAttribute(savedDisplay);
    if (original) node.style.setProperty('display', original.replace(/!important$/, ''), original.endsWith('!important') ? 'important' : '');
    else node.style.removeProperty('display');
    if (!node.getAttribute('style')) node.removeAttribute('style');
  } else if (displayNone || invisible) {
    for (const [key, value] of [['display', 'inline'], ['visibility', 'visible']] as const) {
      if (key === 'display' ? !displayNone : !invisible) continue;
      if (sheet || node.style.getPropertyValue(key)) node.style.setProperty(key, value, 'important');
      else node.removeAttribute(key);
    }
  } else if (sheet || node.style.display || node.hasAttribute('display')) {
    // Keep the original inline display and its priority across saves.
    node.setAttribute(savedDisplay, node.style.display + (node.style.getPropertyPriority('display') ? '!important' : ''));
    node.style.setProperty('display', 'none', 'important');
  } else node.setAttribute('display', 'none');
  return [savedDisplay, 'style', 'display', 'visibility'];
}
