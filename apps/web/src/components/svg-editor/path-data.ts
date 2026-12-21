import { PathArray } from '@svgdotjs/svg.js';
import type { Point } from './svg-document';

export type Arc = { rx: number; ry: number; rotation: number; large: boolean; sweep: boolean };
export type Segment = {
  kind: 'M' | 'L' | 'C' | 'A' | 'Z';
  end: Point;
  c1?: Point;
  c2?: Point;
  arc?: Arc;
};
export type Handle = 'end' | 'c1' | 'c2';

function mix(a: Point, b: Point, t = 0.5) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// SVG.js resolves relative commands. Expand shorthand before moving any point,
// so an edit never changes an unrelated reflected control on the next curve.
export function readPath(d: string): Segment[] {
  const path: Segment[] = [];
  let start = { x: 0, y: 0 };
  let prev = start;
  let cubic: Point | undefined;
  let quadratic: Point | undefined;
  try {
    for (const [kind, ...args] of new PathArray(d)) {
      const at = (i: number) => ({ x: args[i]!, y: args[i + 1]! });
      const end = kind === 'Z' ? start : kind === 'H' ? { x: args[0]!, y: prev.y }
        : kind === 'V' ? { x: prev.x, y: args[0]! } : at(args.length - 2);
      if (kind === 'M') start = end;
      let q: Point | undefined;
      let c: Point | undefined;
      if (kind === 'C' || kind === 'S') {
        const c1 = kind === 'C' ? at(0) : cubic ? mix(cubic, prev, 2) : prev;
        c = at(args.length - 4);
        path.push({ kind: 'C', c1, c2: c, end });
      } else if (kind === 'Q' || kind === 'T') {
        q = kind === 'Q' ? at(0) : quadratic ? mix(quadratic, prev, 2) : prev;
        path.push({ kind: 'C', c1: mix(prev, q, 2/3), c2: mix(end, q, 2/3), end });
      } else if (kind === 'A') {
        path.push({ kind, arc: { rx: args[0]!, ry: args[1]!, rotation: args[2]!, large: args[3] === 1, sweep: args[4] === 1 }, end });
      }
      else if (kind === 'M' || kind === 'Z') path.push({ kind, end });
      else path.push({ kind: 'L', end });
      prev = end;
      cubic = c;
      quadratic = q;
    }
  } catch { return []; }
  return path[0]?.kind === 'M' && !/NaN|Infinity|undefined/.test(pathText(path)) ? path : [];
}

export function pathText(path: Segment[]) {
  const xy = (p: Point) => p.x + ' ' + p.y;
  return path.map(s => {
    if (s.kind === 'Z') return 'Z';
    if (s.kind === 'C') return 'C' + xy(s.c1!) + ' ' + xy(s.c2!) + ' ' + xy(s.end);
    if (s.kind === 'A') {
      const { rx, ry, rotation, large, sweep } = s.arc!;
      return 'A' + [rx, ry, rotation, Number(large), Number(sweep)].join(' ') + ' ' + xy(s.end);
    }
    return s.kind + xy(s.end);
  }).join(' ');
}

export function editArc(path: Segment[], index: number, patch: Partial<Arc>) {
  const segment = path[index];
  if (!segment?.arc) return path;
  const arc = { ...segment.arc, ...patch };
  if (arc.rx < 0 || arc.ry < 0 || ![arc.rx, arc.ry, arc.rotation].every(Number.isFinite)) return path;
  const next = path.slice();
  next[index] = { ...segment, arc };
  return next;
}

export function toggleArc(path: Segment[], index: number) {
  const segment = path[index], from = path[index - 1]?.end;
  if (!from || !segment || !['A', 'L', 'C'].includes(segment.kind)) return path;
  const { end } = segment;
  const radius = Math.hypot(end.x - from.x, end.y - from.y);
  const next = path.slice();
  next[index] = segment.arc ? { kind: 'L', end }
    : { kind: 'A', arc: { rx: radius, ry: radius, rotation: 0, large: false, sweep: true }, end };
  return next;
}

export function penPoint(path: Segment[], end: Point, handle?: Point, outgoing?: Point): Segment[] {
  if (!path.length) return [{ kind: 'M', end }];
  if (!outgoing && !handle) return [...path, { kind: 'L', end }];
  return [...path, { kind: 'C', c1: outgoing ?? path.at(-1)!.end, c2: handle ? mix(handle, end, 2) : end, end }];
}

// Some closed paths end with a curve back to M followed by Z. Its two
// coincident endpoints are one visible anchor, with one handle on each side.
function subpath(path: Segment[], index: number) {
  let first = index, last = index;
  while (first > 0 && path[first]!.kind !== 'M' && path[first - 1]!.kind !== 'Z') first--;
  while (path[last + 1] && !['M', 'Z'].includes(path[last + 1]!.kind)) last++;
  const a = path[first]!.end, b = path[last]!.end;
  const joined = last > first && path[last + 1]?.kind === 'Z' && a.x === b.x && a.y === b.y;
  return { first, last, joined };
}

export function movePoint(path: Segment[], index: number, handle: Handle, point: Point) {
  const next = path.slice();
  const current = path[index]!;
  next[index] = { ...current, [handle]: point };
  if (handle === 'end') {
    const shift = (p: Point) => ({ x: p.x + point.x - current.end.x, y: p.y + point.y - current.end.y });
    const { first, last, joined } = subpath(path, index);
    const seam = joined && (index === first || index === last);
    const incoming = seam ? last : index;
    const outgoing = (seam ? first : index) + 1;
    if (seam) {
      next[first] = { ...path[first]!, end: point };
      next[last] = { ...path[last]!, end: point };
    }
    if (path[incoming]?.c2) next[incoming] = { ...next[incoming]!, c2: shift(path[incoming]!.c2!) };
    if (path[outgoing]?.c1) next[outgoing] = { ...next[outgoing]!, c1: shift(path[outgoing]!.c1!) };
  }
  return next;
}

// de Casteljau subdivision at t = 1/2 preserves the exact curve.
export function splitSegment(path: Segment[], index: number) {
  const segment = path[index];
  const from = path[index - 1]?.end;
  if (!segment || !from || segment.kind === 'M' || segment.kind === 'A') return path;
  const next = path.slice();
  const { c1, c2, end } = segment;
  if (c1 && c2) {
    const a = mix(from, c1), b = mix(c1, c2), c = mix(c2, end);
    const left = mix(a, b), right = mix(b, c);
    next.splice(index, 1, { kind: 'C', c1: a, c2: left, end: mix(left, right) }, { kind: 'C', c1: right, c2: c, end });
  } else next.splice(index, 0, { kind: 'L', end: mix(from, end) });
  return next;
}

export function removePoint(path: Segment[], index: number) {
  if (!path[index] || path[index]!.kind === 'Z') return path;
  const { first, last, joined } = subpath(path, index);
  if (last - first < (joined ? 3 : 2)) return path;
  const next = path.slice();
  if (joined && (index === first || index === last)) {
    next.splice(last, 1);
    index = first;
  }
  next.splice(index, 1);
  if (index === first) next[index] = { kind: 'M', end: next[index]!.end };
  return next;
}

export function toggleCurve(path: Segment[], index: number) {
  const s = path[index], from = path[index - 1]?.end;
  if (!s || !from || (s.kind !== 'C' && s.kind !== 'L')) return path;
  const next = path.slice();
  next[index] = s.kind === 'C' ? { kind: 'L', end: s.end }
    : { kind: 'C', c1: mix(from, s.end, 1/3), c2: mix(from, s.end, 2/3), end: s.end };
  return next;
}
