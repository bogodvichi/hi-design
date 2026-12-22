import type { LayerTransition } from './layer-actions';
import type { Dimension } from './shape-resize';
import { setLayerAttribute, svgLayers } from './svg-layer-index';
import { layerName, lockedSelector, updateLayerState, type LayerStateEdit } from './svg-layers';

type Property = 'transform' | Dimension | 'fill' | 'stroke' | 'stroke-width' | 'opacity' | 'text' | 'operands';
type Edit = { index: number } & ({ key: Property; value: string } | LayerStateEdit);
export type PatchLayers = (edits: Edit[], group?: string, transition?: LayerTransition) => void;
export type LayerPatch = { index: number; key: string; value: string | null };

// The editing document has a stable structure until a full XML change. This
// index must never be shared with a mutable structural operation or the frame.
const indices = new WeakMap<Document, { layers: SVGGraphicsElement[]; stylesheet: boolean }>();
export function editIndex(doc: Document) {
  const cached = indices.get(doc);
  if (cached) return cached;
  const index = { layers: svgLayers(doc), stylesheet: !!doc.querySelector('style') };
  indices.set(doc, index);
  return index;
}

// Resolve presentation attributes versus inline style on a shallow copy. Store
// the exact attribute, including CSS priority and absence, for lossless undo.
export function preparePatch(doc: Document, edits: Edit[]) {
  const { layers, stylesheet } = editIndex(doc);
  const patch: LayerPatch[] = [];
  for (const edit of edits) {
    const { index, key } = edit;
    const layer = layers[index];
    if (!layer) return [];
    if (key === 'operands') {
      const metadata = layer.querySelector(':scope > metadata[data-hidesign-boolean]');
      if (!metadata) return [];
      if (metadata.textContent !== edit.value) patch.push({ index, key, value: edit.value });
    } else if (key === 'text') {
      if (layer.childElementCount || !['text', 'tspan'].includes(layer.localName)) return [];
      if (layer.textContent !== edit.value) patch.push({ index, key, value: edit.value });
    } else if (key === 'rename' || key === 'lock' || key === 'visibility' ||
        key === 'fill' || key === 'stroke' || key === 'stroke-width' || key === 'opacity') {
      if (key === 'rename' && (!edit.value.trim() || layer.closest(lockedSelector) || layerName(layer) === edit.value.trim())) return [];
      const copy = layer.cloneNode(false) as SVGGraphicsElement;
      const attrs = key === 'lock' || key === 'visibility' || key === 'rename'
        ? updateLayerState(copy, edit, stylesheet) : [setLayerAttribute(copy, key, edit.value, stylesheet)];
      for (const attr of attrs) {
        const next = copy.getAttribute(attr);
        if (next !== layer.getAttribute(attr)) patch.push({ index, key: attr, value: next });
      }
    } else {
      const value = key === 'transform' && !edit.value ? null : edit.value;
      if (layer.getAttribute(key) !== value) patch.push({ index, key, value });
    }
  }
  return patch;
}

export function applyPatch(layers: SVGGraphicsElement[], patch: LayerPatch[]) {
  const inverse: LayerPatch[] = [];
  for (const { index, key, value } of patch) {
    const layer = layers[index]!;
    const content = key === 'operands' ? layer.querySelector(':scope > metadata[data-hidesign-boolean]') : key === 'text' ? layer : null;
    inverse.push({ index, key, value: content ? content.textContent : layer.getAttribute(key) });
    if (content) content.textContent = value;
    else if (value === null) layer.removeAttribute(key);
    else layer.setAttribute(key, value);
  }
  return inverse;
}
