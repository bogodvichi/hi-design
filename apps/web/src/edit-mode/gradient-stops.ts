import { colorText, parseColor } from './color';
import { clamp, rounded, stopOffsets, type Stop } from './fill';

export function moveStop(stops: Stop[], index: number, value: number) {
  const offsets = stopOffsets(stops);
  const position = Math.max(offsets[index - 1] ?? 0, Math.min(rounded(value), offsets[index + 1] ?? 100));
  return stops.map((stop, i) => i === index ? { ...stop, position } : stop);
}

// Sample the current ramp so inserting a handle does not create a flat band.
// Keep original stop objects (including SVG source indices) for all other stops.
export function insertStop(stops: Stop[], value: number, resolve = (color: string) => color) {
  const position = rounded(clamp(value));
  const offsets = stopOffsets(stops);
  let index = 0;
  while (index < stops.length && offsets[index]! <= position) index++;
  const from = stops[Math.max(0, index - 1)]!.color;
  const to = stops[index]?.color;
  let color = from;
  if (index && to && from !== to && position > offsets[index - 1]!) {
    const percent = rounded((position - offsets[index - 1]!) * 100 / (offsets[index]! - offsets[index - 1]!));
    const mixed = parseColor('color-mix(in srgb, ' + resolve(from) + ', ' + resolve(to) + ' ' + percent + '%)');
    if (mixed) color = colorText(mixed, 'HEX');
  }
  const next = [...stops];
  next.splice(index, 0, { color, position });
  return { stops: next, index };
}
