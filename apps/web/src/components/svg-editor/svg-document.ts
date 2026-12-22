import { SVG } from '@svgdotjs/svg.js';
import { namespace } from './parse-svg';
import { setLayerAttribute, svgLayers } from './svg-layer-index';
export { svgLayers } from './svg-layer-index';

// Only a disposable copy goes into the scriptless, resource-restricted frame.
// Keep the original XML (including unsupported extensions) detached from the page.
export function displaySvg(doc: Document, target: Document) {
  const root = target.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
  for (const node of [root, ...root.querySelectorAll('*')]) {
    if (node.namespaceURI !== namespace || ['script', 'foreignObject', 'handler'].includes(node.localName)) {
      node.remove();
      continue;
    }
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.localName) || (attr.localName === 'href' &&
        (node.localName === 'a' || !/^(#|data:image\/)/i.test(attr.value)))) node.removeAttributeNode(attr);
    }
  }
  return root;
}

const absoluteUnits: Record<string, number> = { '': 1, px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16, q: 96 / 101.6 };

export function canvasLength(raw: string) {
  const parts = /^\+?((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|mm|cm|in|pt|pc|q|%|em|rem|ex|ch|vw|vh|vmin|vmax)?$/i.exec(raw.trim());
  if (!parts) return;
  const value = Number(parts[1]), unit = parts[2] ?? '';
  if (!(value > 0) || !Number.isFinite(value)) return;
  const factor = absoluteUnits[unit.toLowerCase()];
  return { value, unit, pixels: factor ? value * factor : undefined };
}

export function svgSize(root: Element) {
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const validBox = box?.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0;
  const w = canvasLength(root.getAttribute('width') ?? '')?.pixels;
  const h = canvasLength(root.getAttribute('height') ?? '')?.pixels;
  // An unresolved relative length only needs a working viewport for the editor.
  // Keep the actual declaration (including omitted attributes) in the source.
  const width = w ?? (validBox ? (h ?? box[3]!) * box[2]! / box[3]! : 300);
  const height = h ?? (validBox ? (w ?? box[2]!) * box[3]! / box[2]! : 150);
  return { width, height, viewBox: validBox ? box.join(' ') : '0 0 ' + width + ' ' + height };
}

export const viewAlignments = [
  'xMinYMin', 'xMidYMin', 'xMaxYMin',
  'xMinYMid', 'xMidYMid', 'xMaxYMid',
  'xMinYMax', 'xMidYMax', 'xMaxYMax',
] as const;
export type ViewAlignment = typeof viewAlignments[number];
export type ScaleMode = 'meet' | 'slice' | 'none';

export function viewAspect(root: Element): { align: ViewAlignment; mode: ScaleMode } {
  const raw = root.getAttribute('preserveAspectRatio')?.trim().replace(/^defer\s+/, '');
  const [position, mode = 'meet', extra] = raw?.split(/\s+/) ?? [];
  if (!extra && (mode === 'meet' || mode === 'slice')) {
    if (position === 'none') return { align: 'xMidYMid', mode: 'none' };
    const align = viewAlignments.find(value => value === position);
    if (align) return { align, mode };
  }
  return { align: 'xMidYMid', mode: 'meet' };
}

export type CanvasPatch = {
  width?: string | null; height?: string | null; viewBox?: number[] | null;
  preserveAspectRatio?: 'none' | `${ViewAlignment} ${Exclude<ScaleMode, 'none'>}`;
};

export function updateCanvas(doc: Document, patch: CanvasPatch) {
  const copy = doc.cloneNode(true) as Document;
  const root = copy.documentElement;
  for (const key of ['width', 'height', 'viewBox', 'preserveAspectRatio'] as const) {
    const value = patch[key];
    if (value === null) root.removeAttribute(key);
    else if (typeof value === 'string') root.setAttribute(key, value);
    else if (value) root.setAttribute(key, value.join(' '));
  }
  // Older edits could leave an expanded fit rectangle on the document.
  root.removeAttribute('data-hidesign-canvas');
  return new XMLSerializer().serializeToString(copy);
}

export function editSvg(doc: Document, index: number, attrs: Record<string, string> | null, text?: string) {
  const copy = doc.cloneNode(true) as Document;
  const node = svgLayers(copy)[index]!;
  if (!attrs) node.remove();
  else {
    for (const [name, value] of Object.entries(attrs)) {
      setLayerAttribute(node, name, value, !!copy.querySelector('style'));
    }
    if (text !== undefined && !node.childElementCount && ['text', 'tspan'].includes(node.localName)) {
      node.textContent = text;
    }
  }
  return new XMLSerializer().serializeToString(copy);
}

export type DrawTool = 'rect' | 'ellipse' | 'text' | 'line';
export interface Point { x: number; y: number }
export function addPath(doc: Document, d: string) {
  const copy = doc.cloneNode(true) as Document;
  const box = svgSize(copy.documentElement).viewBox.split(' ').map(Number);
  const node = copy.createElementNS(namespace, 'path');
  SVG(node).attr({ d, fill: 'none', stroke: '#222222', 'stroke-width': Math.min(box[2]!, box[3]!) / 150,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  copy.documentElement.append(node);
  return new XMLSerializer().serializeToString(copy);
}

export function drawingUnit(viewBox: string) {
  const box = viewBox.split(' ').map(Number);
  return Math.min(box[2]!, box[3]!) / 100;
}

// The live dimensions and the inserted shape must agree even when one
// axis snaps back to the starting point. Lines can have a zero dimension.
export function shapeDimensions(tool: DrawTool, start: Point, end: Point, unit: number) {
  const width = Math.abs(end.x - start.x), height = Math.abs(end.y - start.y);
  if (tool === 'line') return { width: width || height ? width : unit * 20, height };
  return { width: width || unit * 20, height: height || unit * 14 };
}

// Both the transient overlay and the inserted SVG use these exact attributes.
export function shapeOutline(tool: Exclude<DrawTool, 'text'>, start: Point, end: Point, unit: number) {
  const size = shapeDimensions(tool, start, end, unit);
  const { width, height } = size;
  const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
  if (tool === 'rect') return { tool, size, attrs: { x, y, width, height } };
  if (tool === 'ellipse') return { tool, size, attrs: { cx: x + width / 2, cy: y + height / 2, rx: width / 2, ry: height / 2 } };
  const x2 = start.x === end.x && start.y === end.y ? start.x + width : end.x;
  return { tool, size, attrs: { x1: start.x, y1: start.y, x2, y2: end.y } };
}

export function addShape(doc: Document, tool: DrawTool, start: Point, end: Point, label: string) {
  const copy = doc.cloneNode(true) as Document;
  const unit = drawingUnit(svgSize(copy.documentElement).viewBox);
  const node = copy.createElementNS(namespace, tool);
  const shape = SVG(node);
  if (tool === 'text') {
    shape.attr({ x: start.x, y: start.y, fill: '#222222', 'font-size': unit * 6 });
    node.textContent = label;
  } else {
    const { attrs } = shapeOutline(tool, start, end, unit);
    shape.attr(attrs);
    shape.attr(tool === 'line' ? { stroke: '#222222', 'stroke-width': unit * 0.6 } : { fill: '#5680ef' });
  }
  copy.documentElement.append(node);
  return new XMLSerializer().serializeToString(copy);
}
