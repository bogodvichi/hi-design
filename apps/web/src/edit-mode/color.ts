import { clamp, rounded } from './fill';

export type Color = { h: number; s: number; v: number; a: number };
export type ColorFormat = 'HEX' | 'RGB' | 'HSL';

function fromRGB(red: number, green: number, blue: number, a: number): Color {
  const r = red / 255, g = green / 255, b = blue / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const delta = max - min;
  const hue = !delta ? 0 : max === r ? (g - b) / delta
    : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { h: (hue * 60 + 360) % 360, s: max ? delta / max * 100 : 0, v: max * 100, a };
}

export function parseColor(value: string): Color | null {
  const text = value.trim();
  if (text === 'transparent') return fromRGB(0, 0, 0, 0);
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(text)) {
    const hex = text.length < 6 ? text.slice(1).replace(/./g, '$&$&') : text.slice(1);
    const bytes = hex.match(/../g)!.map(n => parseInt(n, 16));
    return fromRGB(bytes[0]!, bytes[1]!, bytes[2]!, (bytes[3] ?? 255) / 255);
  }
  const rgb = /^rgba?\(\s*([\d.]+%?)[,\s]+([\d.]+%?)[,\s]+([\d.]+%?)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(text);
  if (rgb) {
    const scale = (v: string, max: number) => clamp(parseFloat(v) * (v.endsWith('%') ? max / 100 : 1), max);
    return fromRGB(scale(rgb[1]!, 255), scale(rgb[2]!, 255), scale(rgb[3]!, 255), scale(rgb[4] ?? '1', 1));
  }
  // Use the browser's color parser for named colors, HSL and wider gamuts.
  // Sampling only affects the picker. Simply opening it never rewrites CSS.
  if (typeof CSS === 'undefined' || !CSS.supports?.('color', text) || /var\(/i.test(text)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = text;
  ctx.fillRect(0, 0, 1, 1);
  const rgba = ctx.getImageData(0, 0, 1, 1).data;
  return fromRGB(rgba[0]!, rgba[1]!, rgba[2]!, rgba[3]! / 255);
}

export function colorText({ h, s, v, a }: Color, format: ColorFormat) {
  const alpha = Math.round(a * 1000) / 1000;
  if (format === 'HSL') {
    const light = v * (1 - s / 200);
    const saturation = light === 0 || light === 100 ? 0 : (v - light) / Math.min(light, 100 - light) * 100;
    return 'hsl(' + rounded(h) + ' ' + rounded(saturation) + '% ' + rounded(light) + '%' + (a < 1 ? ' / ' + alpha : '') + ')';
  }
  const channels = [5, 3, 1].map(n => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * v / 100 * (1 - s / 100 * Math.max(0, Math.min(k, 4 - k, 1))));
  });
  if (format === 'RGB') return (a < 1 ? 'rgba(' : 'rgb(') + channels.join(', ') + (a < 1 ? ', ' + alpha : '') + ')';
  if (a < 1) channels.push(Math.round(255 * a));
  return '#' + channels.map(n => n.toString(16).padStart(2, '0')).join('');
}
