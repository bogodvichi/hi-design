import { describe, expect, it } from 'vitest';
import { acceptsVariable, backgroundPatch, degrees, gradientDefinition, gradientText, parseGradient, radialGeometry, stopOffsets } from '../../src/edit-mode/fill';
import { colorText, parseColor } from '../../src/edit-mode/color';
import { manualEditInspectorStyleValue } from '../../src/edit-mode/inspector-styles';

describe('editor fills', () => {
  it('routes a whole paint by the resolved value, without flattening its binding', () => {
    const gradient = 'radial-gradient(circle, #111, #222)';
    expect(acceptsVariable('backgroundColor', gradient)).toBe(true);
    expect(acceptsVariable('backgroundImage', gradient)).toBe(true);
    expect(acceptsVariable('color', gradient)).toBe(false);
    expect(acceptsVariable('backgroundImage', 'url(banner.jpg)')).toBe(false);
    expect(backgroundPatch('backgroundColor', 'var(--paint)', gradient)).toEqual({ backgroundImage: 'var(--paint)' });
    expect(backgroundPatch('backgroundImage', 'var(--ink)', '#abc')).toEqual({
      backgroundImage: 'none', backgroundColor: 'var(--ink)',
    });
  });

  it('keeps authored stops when detaching a chain of whole-gradient aliases', () => {
    const origin = { file: 'theme.css', scope: ':root', index: 0, count: 1 };
    const value = 'linear-gradient(#112233, #eeeeee)';
    const raw = 'linear-gradient(var(--first), var(--last))';
    expect(gradientDefinition('var(--alias)', new Map([
      ['--alias', { name: '--alias', value, origin: { ...origin, value: 'var(--paint)' } }],
      ['--paint', { name: '--paint', value, origin: { ...origin, value: raw } }],
    ]))).toBe(raw);
  });

  it('keeps references, fallback functions and implicit stops when one stop changes', () => {
    const gradient = parseGradient('linear-gradient(to top right, var(--Start, rgba(1, 2, 3, .4)), #fff, var(--End) 80%, transparent)')!;
    expect(degrees(gradient.direction)).toBe(45);
    expect(stopOffsets(gradient.stops)).toEqual([0, 40, 80, 100]);
    gradient.stops[1]!.color = 'var(--middle)';
    expect(gradientText(gradient)).toBe('linear-gradient(to top right, var(--Start, rgba(1, 2, 3, .4)), var(--middle), var(--End) 80%, transparent)');
  });

  it('preserves radial shape and size when editing a color', () => {
    const gradient = parseGradient('radial-gradient(circle closest-side at 15% 65%, var(--a), var(--b))')!;
    expect(radialGeometry(gradient.direction)).toEqual({ shape: 'circle closest-side', x: 15, y: 65 });
    expect(gradientText(gradient, value => value === 'var(--a)' ? '#ff0000' : value))
      .toBe('radial-gradient(circle closest-side at 15% 65%, #ff0000, var(--b))');
    expect(radialGeometry('at top right')).toEqual({ shape: '', x: 100, y: 0 });
    expect(degrees('0.25turn')).toBe(90);
    expect(degrees('200grad')).toBe(180);
  });

  it.each([
    'linear-gradient(red, blue), linear-gradient(orange, green)',
    'linear-gradient(red 10px, blue 50px)', 'url(image.png)', 'conic-gradient(red, blue)',
    'linear-gradient(var(--a), url(x))', 'linear-gradient(red, blue); display:none',
    'repeating-linear-gradient(red, blue)', 'linear-gradient(red 20% 30%, blue)',
  ])('protects unsupported image syntax %s', value => {
    expect(parseGradient(value)).toBeNull();
  });

  it('round-trips hue, alpha and percentages without losing translucent colors', () => {
    expect(colorText(parseColor('#ef444480')!, 'HEX')).toBe('#ef444480');
    expect(colorText(parseColor('#00f8')!, 'RGB')).toBe('rgba(0, 0, 255, 0.533)');
    expect(colorText(parseColor('rgb(0% 100% 0% / 25%)')!, 'HSL')).toBe('hsl(120 100% 50% / 0.25)');
    expect(colorText(parseColor('transparent')!, 'HEX')).toBe('#00000000');
    expect(manualEditInspectorStyleValue('color', 'rgba(33, 44, 55, 0.3)')).toBe('rgba(33, 44, 55, 0.3)');
  });
});
