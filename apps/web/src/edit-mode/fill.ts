import type { ManualEditStyles } from './types';
import { boundVariable, compatibleValue, safeCssVariableValue, type EditVariable } from './variables';

export type GradientKind = 'linear' | 'radial';
export type Stop = { color: string; position?: number };
export type Gradient = { kind: GradientKind; direction: string; stops: Stop[] };

// Background has one picker for two CSS longhands. Never offer images to
// text, borders, or individual color stops.
export function acceptsVariable(field: keyof ManualEditStyles, value: string) {
  if (field !== 'backgroundColor' && field !== 'backgroundImage') return compatibleValue(field, value);
  return compatibleValue('backgroundColor', value) || !!parseGradient(value);
}

export function fillSwatch(value: string) {
  if (compatibleValue('color', value)) return { backgroundColor: value };
  if (parseGradient(value)) return { backgroundImage: value };
}

export function backgroundPatch(current: 'backgroundImage' | 'backgroundColor', value: string, resolved: string): Partial<ManualEditStyles> {
  if (parseGradient(resolved)) return { backgroundImage: value };
  return current === 'backgroundImage' ? { backgroundImage: 'none', backgroundColor: value } : { backgroundColor: value };
}

// Follow the active declaration chain, retaining authored stop references
// when detaching the whole fill or opening it for local editing.
export function gradientDefinition(raw: string, live: ReadonlyMap<string, EditVariable>) {
  const seen = new Set<string>();
  let next = raw;
  const first = boundVariable(raw);
  for (let name = first; name && !seen.has(name); name = boundVariable(next)) {
    seen.add(name);
    const origin = live.get(name)?.origin;
    if (!origin || typeof origin !== 'object') break;
    next = origin.value;
  }
  if (!first || parseGradient(next)) return next;
  return live.get(first)?.value ?? /^var\(\s*--[^,]+,\s*(.+)\)$/s.exec(raw)?.[1] ?? '';
}

export function clamp(value: number, max = 100) {
  return Math.min(max, Math.max(0, value));
}

export function rounded(value: number) {
  return Math.round(value * 100) / 100;
}

// A comma in var(--name, rgb(...)) is part of the stop, not a delimiter.
function argumentsOf(body: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    if (body[i] === ')' && --depth < 0) return [];
    if (!depth && body[i] === ',') {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth) return [];
  parts.push(body.slice(start).trim());
  return parts;
}

export function parseGradient(value: string): Gradient | null {
  const match = /^(linear|radial)-gradient\(([\s\S]*)\)$/i.exec(value.trim());
  if (!match || !safeCssVariableValue(value)) return null;
  if (typeof CSS !== 'undefined' && CSS.supports && !CSS.supports('background-image', value)) return null;
  const kind = match[1]!.toLowerCase() as GradientKind;
  const args = argumentsOf(match[2]!);
  const first = args[0] ?? '';
  const prelude = kind === 'linear'
    ? /^(?:[+-]?(?:\d*\.)?\d+(?:deg|grad|turn|rad)|0|to\s+(?:left|right|top|bottom)(?:\s+(?:left|right|top|bottom))?)$/i
    : /^(?:circle|ellipse|closest-(?:side|corner)|farthest-(?:side|corner)|at|\d+(?:\.\d+)?(?:px|%))(?:\s+[\w.%+-]+)*$/i;
  const direction = prelude.test(first) ? args.shift()! : '';
  if (args.length < 2) return null;
  const stops: Stop[] = [];
  for (const arg of args) {
    const part = /^(.+?)(?:\s+([+-]?(?:\d*\.)?\d+)%)?$/s.exec(arg);
    if (!part) return null;
    const color = part[1]!.trim();
    const position = part[2] === undefined ? undefined : Number(part[2]);
    if (position !== undefined && (position < 0 || position > 100)) return null;
    if (!boundVariable(color) && !(typeof CSS !== 'undefined' && CSS.supports
      ? CSS.supports('color', color)
      : /^(?:#[a-f\d]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch|color)\(.+\))$/i.test(color))) return null;
    stops.push(position === undefined ? { color } : { color, position });
  }
  return { kind, direction, stops };
}

export function gradientText(gradient: Gradient, resolve = (color: string) => color) {
  const parts = gradient.stops.map(({ color, position }) => resolve(color) + (position === undefined ? '' : ' ' + position + '%'));
  if (gradient.direction) parts.unshift(gradient.direction);
  return gradient.kind + '-gradient(' + parts.join(', ') + ')';
}

// Calculate CSS implicit stop offsets for the handles. Keep implicit offsets
// implicit in the saved CSS when only colors or geometry change.
export function stopOffsets(stops: Stop[]) {
  const offsets = [stops[0]?.position ?? 0];
  let prev = 0;
  for (let i = 1; i < stops.length; i++) {
    const to = stops[i]!.position ?? (i === stops.length - 1 ? 100 : undefined);
    if (to === undefined) continue;
    const from = offsets[prev]!;
    for (let j = prev + 1; j <= i; j++) offsets[j] = rounded(from + Math.max(0, to - from) * (j - prev) / (i - prev));
    prev = i;
  }
  return offsets;
}

export function degrees(direction: string) {
  if (!direction) return 180;
  if (direction.startsWith('to ')) {
    const x = Number(direction.includes('right')) - Number(direction.includes('left'));
    const y = Number(direction.includes('top')) - Number(direction.includes('bottom'));
    return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
  }
  const unit = direction.match(/[a-z]+$/i)?.[0]?.toLowerCase();
  const scale = unit === 'turn' ? 360 : unit === 'grad' ? 0.9 : unit === 'rad' ? 180 / Math.PI : 1;
  return rounded(parseFloat(direction) * scale);
}

export function radialGeometry(direction: string) {
  const [shape, center = ''] = direction.split(/\bat\s+/i);
  const [first = 'center', second = 'center'] = center.trim().split(/\s+/);
  const vertical = /^(top|bottom)$/i.test(first) || /^(left|right)$/i.test(second);
  const offset = (arg: string) => {
    if (arg.endsWith('%')) return parseFloat(arg);
    if (/^(left|top)$/i.test(arg)) return 0;
    if (/^(right|bottom)$/i.test(arg)) return 100;
    return 50;
  };
  return { shape: shape!.trim(), x: offset(vertical ? second : first), y: offset(vertical ? first : second) };
}
