import type { LayerTransition } from './layer-actions';
import { setLayerAttribute, svgLayers } from './svg-layer-index';
import { layerName, lockedSelector, updateLayerState, type LayerStateEdit } from './svg-layers';

type Property = 'transform' | 'd' | 'fill' | 'stroke' | 'stroke-width' | 'opacity' | 'text';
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
    if (key === 'text') {
      if (layer.childElementCount || !['text', 'tspan'].includes(layer.localName)) return [];
      if (layer.textContent !== edit.value) patch.push({ index, key, value: edit.value });
    } else {
      if (key === 'rename' && (!edit.value.trim() || layer.closest(lockedSelector) || layerName(layer) === edit.value.trim())) return [];
      const copy = layer.cloneNode(false) as SVGGraphicsElement;
      const attrs = key === 'lock' || key === 'visibility' || key === 'rename'
        ? updateLayerState(copy, edit, stylesheet) : [setLayerAttribute(copy, key, edit.value, stylesheet)];
      for (const attr of attrs) {
        const next = copy.getAttribute(attr);
        if (next !== layer.getAttribute(attr)) patch.push({ index, key: attr, value: next });
      }
    }
  }
  return patch;
}

export function applyPatch(layers: SVGGraphicsElement[], patch: LayerPatch[]) {
  const inverse: LayerPatch[] = [];
  for (const { index, key, value } of patch) {
    const layer = layers[index]!;
    inverse.push({ index, key, value: key === 'text' ? layer.textContent : layer.getAttribute(key) });
    if (key === 'text') layer.textContent = value;
    else if (value === null) layer.removeAttribute(key);
    else layer.setAttribute(key, value);
  }
  return inverse;
}
