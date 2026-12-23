import { visibleBounds } from './svg-masks';
import { Matrix } from '@svgdotjs/svg.js';
import { boundsOf, mapBounds, type Bounds, type Grip } from './selection-geometry';
import { canvasLength, svgSize, viewAspect, type ViewAlignment } from './svg-document';

export function pageBounds(frame: HTMLIFrameElement) {
  return frame.contentDocument?.querySelector('svg')?.getBoundingClientRect() ??
    { left: 0, top: 0, width: frame.clientWidth, height: frame.clientHeight };
}

export function intersectsCanvas(rect: DOMRect, canvas: DOMRect) {
  return rect.right >= 0 && rect.bottom >= 0 && rect.left < canvas.width && rect.top < canvas.height;
}

export function matchingViewBox(root: Element): Bounds {
  const { width, height } = svgSize(root);
  return { left: 0, top: 0, width, height };
}

// The canvas may include letterboxing (meet) or clip part of the viewBox (slice).
export function canvasBounds(root: Element, { align, mode } = viewAspect(root), box = viewBounds(root)) {
  const { width, height } = svgSize(root);
  const scale = mode === 'slice' ? Math.max(width / box.width, height / box.height)
    : Math.min(width / box.width, height / box.height);
  const sx = mode === 'none' ? width / box.width : scale;
  const sy = mode === 'none' ? height / box.height : scale;
  const x = align.startsWith('xMin') ? 0 : align.startsWith('xMax') ? 1 : .5;
  const y = align.endsWith('YMin') ? 0 : align.endsWith('YMax') ? 1 : .5;
  const left = (width - box.width * sx) * x, top = (height - box.height * sy) * y;
  return { left: box.left - left / sx, top: box.top - top / sy, width: width / sx, height: height / sy };
}

// Map output pixels back onto the undistorted editing surface. The first
// pixel can start outside the viewBox (meet) or inside it (slice).
export function outputPixelGrid(root: Element, page: Bounds, draft?: Bounds) {
  const view = viewBounds(root);
  const box = draft ?? view;
  const output = canvasBounds(root, viewAspect(root), box);
  const size = svgSize(root);
  const sx = page.width / view.width, sy = page.height / view.height;
  const x = (output.left - view.left) * sx, y = (output.top - view.top) * sy;
  const left = (Math.max(box.left, output.left) - view.left) * sx;
  const top = (Math.max(box.top, output.top) - view.top) * sy;
  const right = (Math.min(box.left + box.width, output.left + output.width) - view.left) * sx;
  const bottom = (Math.min(box.top + box.height, output.top + output.height) - view.top) * sy;
  return { left, top, width: right - left, height: bottom - top, offsetX: x - left, offsetY: y - top,
    dx: output.width * sx / size.width, dy: output.height * sy / size.height };
}

// Compare proportions so fractional sizes and physical units do not trigger
// spurious warnings. The axis describes margins, clipping or extra stretch.
export function outputMapping(root: Element) {
  const { width, height } = svgSize(root);
  const box = viewBounds(root);
  const ratio = (width / box.width) / (height / box.height);
  const { mode } = viewAspect(root);
  const axis = Math.abs(ratio - 1) <= 1e-6 ? undefined
    : (ratio > 1) !== (mode === 'slice') ? 'x' : 'y';
  return { width, height, mode, axis } as const;
}

export function viewAlignmentAxis(root: Element) {
  const { mode, axis } = outputMapping(root);
  return mode === 'none' ? undefined : axis;
}

// Each SVG alignment is an x token followed by a Y token. Project onto the
// center row/column for display, but retain the other token when writing.
export function alignmentOnAxis(value: ViewAlignment, axis: 'x' | 'y', base: ViewAlignment = 'xMidYMid'): ViewAlignment {
  const x = axis === 'x' ? value : base;
  const y = axis === 'y' ? value : base;
  return (x.slice(0, 4) + y.slice(4)) as ViewAlignment;
}

// An imported drawing has no editing history. Use the same undistorted
// reference sheet for every output setting, including after a save/reopen.
export function drawingSheet(root: Element) {
  return canvasBounds(root, { align: 'xMidYMid', mode: 'meet' });
}

// A pixel-sized import can describe a crop or a scaled icon. Only extend the
// sheet when painted geometry reaches into its otherwise clipped margins.
export function importedCanvas(root: Element, rendered: Pick<SVGSVGElement, 'getBBox'>) {
  if (!root.hasAttribute('viewBox')) return;
  const w = canvasLength(root.getAttribute('width') ?? '');
  const h = canvasLength(root.getAttribute('height') ?? '');
  if (!w || !h || !/^(px)?$/i.test(w.unit) || !/^(px)?$/i.test(h.unit)) return;
  const box = viewBounds(root);
  const right = box.left + box.width, bottom = box.top + box.height;
  if (box.left < 0 || box.top < 0 || right > w.value || bottom > h.value ||
      (!box.left && !box.top && right === w.value && bottom === h.value)) return;
  const ink = rendered.getBBox();
  const canvas = drawingSheet(root);
  if ((canvas.left > 0 && ink.x < canvas.left) || (canvas.top > 0 && ink.y < canvas.top) ||
      (right < w.value && ink.x + ink.width > canvas.left + canvas.width) ||
      (bottom < h.value && ink.y + ink.height > canvas.top + canvas.height)) {
    return { left: 0, top: 0, width: w.value, height: h.value };
  }
}

// Relative or missing dimensions can be inferred from the viewBox itself.
// Only independent output dimensions can establish that a crop was reset.
export function usesFullCanvas(root: Element) {
  if (!root.hasAttribute('viewBox')) return true;
  const width = canvasLength(root.getAttribute('width') ?? '')?.pixels;
  const height = canvasLength(root.getAttribute('height') ?? '')?.pixels;
  return !!width && !!height && svgSize(root).viewBox === `0 0 ${width} ${height}`;
}

// The editing page follows the view box at a uniform scale. Output alignment,
// cropping and nonuniform scaling belong exclusively to the image previews.
export function workspaceBounds(root: Element, original?: Bounds, cropExtent?: Bounds) {
  const box = viewBounds(root);
  const size = svgSize(root);
  const scale = Math.min(size.width / box.width, size.height / box.height);
  const project = (rect: Bounds) => ({
    left: (rect.left - box.left) * scale, top: (rect.top - box.top) * scale,
    width: rect.width * scale, height: rect.height * scale,
  });
  const page = project(box);
  const sheet = project(original && !usesFullCanvas(root) ? original : drawingSheet(root));
  return { page, sheet, area: boundsOf(cropExtent ? [page, sheet, project(cropExtent)] : [page, sheet]) };
}

export function viewBounds(root: Element): Bounds {
  const box = svgSize(root).viewBox.split(' ').map(Number);
  return { left: box[0]!, top: box[1]!, width: box[2]!, height: box[3]! };
}

export function paddedBounds(box: Bounds, padding: number, ratio?: number): Bounds {
  const w = box.width + 2 * padding, h = box.height + 2 * padding;
  // Expand the shorter axis so the requested padding remains a minimum.
  const width = ratio ? Math.max(w, h * ratio) : w;
  const height = ratio ? Math.max(h, w / ratio) : h;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

export function viewBoxPatch(box: Bounds) {
  return { viewBox: [box.left, box.top, box.width, box.height] };
}

// Screen measurements have subpixel noise, especially at the origin. Keep
// small drawings precise and never round a positive dimension down to zero.
export function measuredViewBox(box: Bounds): Bounds {
  const digits = Math.min(15, Math.max(4, 4 - Math.floor(Math.log10(Math.min(box.width, box.height)))));
  const round = (n: number) => Number(n.toFixed(digits)) || 0;
  return { left: round(box.left), top: round(box.top), width: round(box.width) || box.width,
    height: round(box.height) || box.height };
}

export function editViewBox(box: Bounds, key: keyof Bounds, value: number, ratio?: number): Bounds {
  const next = { ...box, [key]: value };
  if (ratio && key === 'width') next.height = value / ratio;
  if (ratio && key === 'height') next.width = value * ratio;
  return next;
}

export function cropDrag(box: Bounds, grip: Grip | 'move', dx: number, dy: number, ratio?: number): Bounds {
  if (grip === 'move') return { ...box, left: box.left + dx, top: box.top + dy };
  const x = grip.includes('w') ? -1 : grip.includes('e') ? 1 : 0;
  const y = grip.includes('n') ? -1 : grip.includes('s') ? 1 : 0;
  let width = box.width + dx * x, height = box.height + dy * y;
  if (ratio) {
    // Project a corner onto the requested diagonal. Edges scale about the
    // opposite edge's midpoint, including when the imported aspect differs.
    if (x && y) height = (width * ratio + height) / (ratio * ratio + 1);
    else if (x) height = width / ratio;
    height = Math.max(Math.min(.001, box.height), height);
    width = height * ratio;
  } else {
    width = Math.max(Math.min(box.width, .001), width);
    height = Math.max(Math.min(box.height, .001), height);
  }
  return { left: box.left + (box.width - width) * (1 - x) / 2,
    top: box.top + (box.height - height) * (1 - y) / 2, width, height };
}

// Walk rendered leaves only when fitting, including content outside the previous
// viewport. A hidden child must not inflate its group's bounding rectangle.
export function artworkBounds(root: SVGSVGElement, nodes: SVGGraphicsElement[], selection?: number[]) {
  const matrix = root.getScreenCTM();
  if (!matrix || !(matrix.a * matrix.d - matrix.b * matrix.c)) return;
  const inverse = new Matrix(matrix).inverse();
  const chosen = selection && new Set(selection.map(i => nodes[i]));
  const visible = new Map<Element, boolean>();
  const win = root.ownerDocument.defaultView!;
  function included(node: Element | null): boolean {
    if (!node || node === root) return true;
    if (visible.has(node)) return visible.get(node)!;
    const style = win.getComputedStyle(node);
    const show = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 &&
      included(node.parentElement);
    visible.set(node, show);
    return show;
  }
  const rects: Bounds[] = [];
  for (const node of nodes) {
    if (chosen) {
      let ancestor: Element | null = node;
      while (ancestor && !chosen.has(ancestor as SVGGraphicsElement)) ancestor = ancestor.parentElement;
      if (!ancestor) continue;
    }
    if (node.localName === 'g' || (node.localName === 'tspan' && !chosen?.has(node)) || !included(node)) continue;
    const style = win.getComputedStyle(node);
    const stroke = style.stroke !== 'none' && Number(style.strokeOpacity) > 0 ? parseFloat(style.strokeWidth) / 2 : 0;
    const filled = style.fill !== 'none' && Number(style.fillOpacity) > 0 && node.localName !== 'line';
    if (!stroke && !filled && !['image', 'use'].includes(node.localName)) continue;
    const rect = visibleBounds(node, true);
    if (!rect.width && !rect.height) continue;
    const box = mapBounds(rect, inverse);
    if (stroke) {
      const ctm = node.getScreenCTM();
      if (ctm) {
        const m = style.vectorEffect === 'non-scaling-stroke' ? inverse : inverse.multiply(new Matrix(ctm));
        const x = stroke * Math.hypot(m.a, m.c), y = stroke * Math.hypot(m.b, m.d);
        box.left -= x;
        box.top -= y;
        box.width += x * 2;
        box.height += y * 2;
      }
    }
    rects.push(box);
  }
  return rects.length ? boundsOf(rects) : undefined;
}
