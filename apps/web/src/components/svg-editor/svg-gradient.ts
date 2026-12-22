import { colorText, parseColor } from '../../edit-mode/color';
import { clamp, degrees, radialGeometry, rounded, type Gradient, type Stop } from '../../edit-mode/fill';
import { namespace } from './parse-svg';
import { editSvg, svgLayers, svgSize, type Point } from './svg-document';

type SvgStop = Stop & { source?: number };
export type GradientHandle = 'start' | 'end' | 'center' | 'radius' | 'move';
export type GradientCoords = { user: boolean; start: Point; end: Point; radius: number };
export type SvgGradient = Omit<Gradient, 'stops'> & { id: string; stops: SvgStop[]; radius: number; coords: GradientCoords };

// Keep playback and the rest of the frame intact while dragging. A temporary
// local paint server inherits stops and transforms, even for a shared gradient.
export function previewPaint(target: SVGGraphicsElement, field: 'fill' | 'stroke', gradient: SvgGradient) {
  const doc = target.ownerDocument;
  const preview = doc.createElementNS(namespace, gradient.kind + 'Gradient');
  let id = 'svg-preview';
  while (doc.getElementById(id)) id += '-';
  preview.id = id;
  preview.setAttribute('href', '#' + gradient.id);
  const style = target.getAttribute('style');
  doc.getElementById(gradient.id)!.after(preview);
  target.style.setProperty(field, 'url(#' + id + ')', 'important');
  return { preview, restore() {
    preview.remove();
    if (style === null) target.removeAttribute('style');
    else target.setAttribute('style', style);
  } };
}

function gradientChain(doc: Document, id: string) {
  const chain: Element[] = [];
  let node = doc.getElementById(id);
  while (node && node.namespaceURI === namespace && ['linearGradient', 'radialGradient'].includes(node.localName) && !chain.includes(node)) {
    chain.push(node);
    const href = node.getAttribute('href') ?? node.getAttribute('xlink:href');
    node = href?.startsWith('#') ? doc.getElementById(href.slice(1)) : null;
  }
  return chain;
}

function stopsOf(chain: Element[]) {
  for (const node of chain) {
    const stops = [...node.children].filter(child => child.localName === 'stop' && child.namespaceURI === namespace) as SVGStopElement[];
    if (stops.length) return stops;
  }
  return [];
}

function percent(raw: string | null, fallback: number, unit = 1) {
  if (!raw || !Number.isFinite(parseFloat(raw))) return fallback;
  return parseFloat(raw) * (raw.endsWith('%') ? 1 : 100 / unit);
}

export function readGradient(doc: Document, paint: string, viewport?: SVGSVGElement | null): SvgGradient | null {
  const id = /^url\(\s*["']?[^#)]*#([^"')]+)["']?\s*\)/.exec(paint)?.[1];
  if (!id) return null;
  const chain = gradientChain(doc, id);
  if (!chain.length) return null;
  const attr = (name: string) => chain.find(node => node.hasAttribute(name))?.getAttribute(name) ?? null;
  const root = viewport ?? doc.querySelector('svg')!;
  const box = svgSize(root).viewBox.split(' ').map(Number);
  const user = attr('gradientUnits') === 'userSpaceOnUse';
  const width = user ? box[2]! : 1, height = user ? box[3]! : 1;
  const unit = user ? Math.hypot(width, height) / Math.SQRT2 : 1;
  const length = (name: string, fallback: number, extent: number) => {
    const raw = attr(name)?.trim();
    if (!raw || !Number.isFinite(parseFloat(raw))) return fallback * extent;
    if (raw.endsWith('%')) return parseFloat(raw) / 100 * extent;
    return parseFloat(raw);
  };
  const kind = chain[0]!.localName === 'linearGradient' ? 'linear' : 'radial';
  const radius = length('r', .5, unit);
  const start = kind === 'linear' ? { x: length('x1', 0, width), y: length('y1', 0, height) }
    : { x: length('cx', .5, width), y: length('cy', .5, height) };
  const end = kind === 'linear' ? { x: length('x2', 1, width), y: length('y2', 0, height) }
    : { x: start.x + radius, y: start.y };
  const angle = Math.atan2(end.x - start.x, start.y - end.y) * 180 / Math.PI;
  const direction = kind === 'linear' ? rounded((angle + 360) % 360) + 'deg'
    : 'ellipse at ' + rounded(start.x / width * 100) + '% ' + rounded(start.y / height * 100) + '%';
  let position = 0;
  const stops: SvgStop[] = stopsOf(chain).map((stop, source) => {
    const style = doc.defaultView?.getComputedStyle(stop) ?? stop.style;
    const color = parseColor(style.getPropertyValue('stop-color') || stop.getAttribute('stop-color') || '') ?? parseColor('#000')!;
    const opacity = percent(style.getPropertyValue('stop-opacity') || stop.getAttribute('stop-opacity'), 100);
    position = Math.max(position, clamp(percent(stop.getAttribute('offset'), 0)));
    return { source, color: colorText({ ...color, a: color.a * clamp(opacity) / 100 }, 'HEX'), position };
  });
  if (!stops.length) stops.push({ color: '#00000000', position: 0 });
  if (stops.length === 1) stops.push({ color: stops[0]!.color, position: 100 });
  return { id, kind, direction, stops, radius: rounded(radius / unit * 100), coords: { start, end, user, radius } };
}

// The gradient coordinate system precedes the element's own transform. Read
// the browser's transform list without consolidating or changing the frame.
export function gradientMatrix(target: SVGGraphicsElement, gradient: SvgGradient) {
  const screen = target.getScreenCTM();
  if (!screen) return null;
  // SVGMatrix.scale accepts only a uniform factor in some runtimes.
  let matrix = DOMMatrix.fromMatrix(screen);
  if (!gradient.coords.user) {
    const box = target.getBBox();
    if (!box.width || !box.height) return null;
    matrix = matrix.translate(box.x, box.y).scale(box.width, box.height);
  }
  const source = gradientChain(target.ownerDocument, gradient.id).find(el => el.hasAttribute('gradientTransform'));
  const transforms = (source as SVGGradientElement | undefined)?.gradientTransform?.baseVal;
  if (transforms) {
    for (let i = 0; i < transforms.numberOfItems; i++) matrix = matrix.multiply(transforms.getItem(i).matrix);
  }
  return Number.isFinite(matrix.inverse().a) ? matrix : null;
}

// Write only the parameters that the handle controls. A drag must not turn
// an offset or shortened gradient into a new, full-width angle preset.
export function gradientPatch(coords: GradientCoords, handle: GradientHandle, p: Point): Record<string, string> {
  const length = (v: number) => coords.user ? String(+v.toFixed(6)) : +(v * 100).toFixed(6) + '%';
  if (handle === 'center') return { cx: length(p.x), cy: length(p.y) };
  if (handle === 'radius') return { r: length(Math.hypot(p.x - coords.start.x, p.y - coords.start.y)) };
  if (handle === 'start') return { x1: length(p.x), y1: length(p.y) };
  if (handle === 'end') return { x2: length(p.x), y2: length(p.y) };
  return { x1: length(p.x), y1: length(p.y), x2: length(p.x + coords.end.x - coords.start.x),
    y2: length(p.y + coords.end.y - coords.start.y) };
}

function geometry(node: Element, gradient: Gradient, previous: SvgGradient | null) {
  if (gradient.kind === 'radial') {
    const { x, y } = radialGeometry(gradient.direction);
    node.setAttribute('cx', x + '%');
    node.setAttribute('cy', y + '%');
  } else {
    const radians = degrees(gradient.direction) * Math.PI / 180;
    const x = Math.sin(radians), y = -Math.cos(radians);
    if (previous?.kind === 'linear') {
      const { start, end } = previous.coords;
      const half = Math.hypot(end.x - start.x, end.y - start.y) / 2;
      const cx = (start.x + end.x) / 2, cy = (start.y + end.y) / 2;
      const values = { ...gradientPatch(previous.coords, 'start', { x: cx - x * half, y: cy - y * half }),
        ...gradientPatch(previous.coords, 'end', { x: cx + x * half, y: cy + y * half }) };
      for (const [name, value] of Object.entries(values)) node.setAttribute(name, value);
      return;
    }
    const half = 50 * (Math.abs(x) + Math.abs(y));
    for (const [name, value] of Object.entries({ x1: 50 - x*half, y1: 50 - y*half, x2: 50 + x*half, y2: 50 + y*half })) {
      node.setAttribute(name, rounded(value) + '%');
    }
  }
}

// Inherited paints, stylesheet rules and href chains can have many consumers.
// Only edit a definition in place when a single local reference owns it.
function exclusive(doc: Document, target: SVGGraphicsElement, field: 'fill' | 'stroke', id: string) {
  const ref = '#' + id;
  if (!(target.style.getPropertyValue(field) || target.getAttribute(field))?.includes(ref)) return false;
  let count = 0;
  for (const node of doc.querySelectorAll('*')) {
    if (node.localName === 'style' && node.textContent?.includes(ref)) return false;
    for (const attr of node.attributes) {
      count += attr.value.split(ref).length - 1;
      if (count > 1) return false;
    }
  }
  return count === 1;
}

export function writeGradient(doc: Document, index: number, field: 'fill' | 'stroke', previous: SvgGradient | null,
  next: Gradient & { radius?: number }, patch?: Record<string, string>) {
  const copy = doc.cloneNode(true) as Document;
  const target = svgLayers(copy)[index]!;
  const chain = previous ? gradientChain(copy, previous.id) : [];
  const source = chain[0];
  const sameKind = previous?.kind === next.kind;
  const reuse = source && sameKind && exclusive(copy, target, field, source.id);
  const node = reuse ? source : source && sameKind ? source.cloneNode(true) as Element
    : copy.createElementNS(namespace, next.kind + 'Gradient');
  if (!reuse) {
    let n = 1;
    while (copy.getElementById('gradient-' + n)) n++;
    node.id = 'gradient-' + n;
    for (const child of node.querySelectorAll('[id]')) child.removeAttribute('id');
    const root = copy.documentElement;
    let defs = [...root.children].find(el => el.localName === 'defs' && el.namespaceURI === namespace);
    if (!defs) {
      defs = copy.createElementNS(namespace, 'defs');
      root.prepend(defs);
    }
    defs.append(node);
  }
  if (patch) {
    for (const [name, value] of Object.entries(patch)) node.setAttribute(name, value);
  } else if (!sameKind || previous.direction !== next.direction) geometry(node, next, previous);
  if (next.kind === 'radial' && next.radius !== undefined && next.radius !== previous?.radius) {
    node.setAttribute('r', next.radius + '%');
  }
  // A geometry-only edit must keep live href inheritance and stop animations.
  const serialize = () => reuse ? new XMLSerializer().serializeToString(copy)
    : editSvg(copy, index, { [field]: 'url(#' + node.id + ')' });
  if (sameKind && previous.stops === next.stops) return serialize();
  const originals = stopsOf(chain);
  const existing = stopsOf([node]);
  const updated = next.stops.map((stop: SvgStop) => {
    const original = stop.source === undefined ? undefined : originals[stop.source];
    const before = stop.source === undefined ? undefined : previous?.stops[stop.source];
    const el = original ? original.cloneNode(true) as SVGStopElement : copy.createElementNS(namespace, 'stop') as SVGStopElement;
    if (original && original.parentElement !== node) {
      el.removeAttribute('id');
      for (const child of el.querySelectorAll('[id]')) child.removeAttribute('id');
    }
    if (!before || before.position !== stop.position) el.setAttribute('offset', (stop.position ?? 0) + '%');
    if (!before || before.color !== stop.color) {
      const color = parseColor(stop.color)!;
      const values = { 'stop-color': colorText({ ...color, a: 1 }, 'HEX'), 'stop-opacity': String(color.a) };
      for (const [key, value] of Object.entries(values)) {
        if (el.style.getPropertyValue(key) || copy.querySelector('style')) el.style.setProperty(key, value, el.style.getPropertyPriority(key));
        else el.setAttribute(key, value);
      }
    }
    return el;
  });
  if (existing.length) existing[0]!.before(...updated);
  else node.append(...updated);
  existing.forEach(stop => stop.remove());
  return serialize();
}
