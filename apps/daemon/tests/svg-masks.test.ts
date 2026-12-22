import { describe, expect, it } from 'vitest';
import { load } from 'cheerio/slim';
import type { SvgMaskAction, SvgMaskKind, SvgMaskResponse } from '@open-design/contracts';
import { svgMask } from '../src/services/svg-masks.js';

const wrap = (xml: string) => '<svg xmlns="http://www.w3.org/2000/svg">' + xml + '</svg>';
const input = { source: wrap('<rect id="bg"/><circle id="shape" fill="url(#paint)"/>'), indices: [1, 0] };
function apply(previous: SvgMaskResponse, action: SvgMaskAction, kind: SvgMaskKind = 'clip') {
  if ('error' in previous) throw new Error(previous.error);
  const output = svgMask({ ...previous, action, kind });
  if ('error' in output) throw new Error(output.error);
  return output;
}

describe('SVG masks', () => {
  it('uses paint order, keeps the originals while disabled and releases without duplicates', () => {
    const masked = apply(input, 'create');
    expect(masked.indices).toEqual([0]);
    const $ = load(masked.source, { xml: true });
    expect($('clipPath > #shape')).toHaveLength(1);
    expect($('g[clip-path] > #bg')).toHaveLength(1);
    const disabled = apply(masked, 'disable');
    expect(disabled.source).not.toContain(' clip-path=');
    const released = apply(apply(disabled, 'enable'), 'release');
    expect(released.indices).toEqual([0, 1]);
    expect(released.source).toContain('<rect id="bg"/><circle id="shape" fill="url(#paint)"/>');
    expect(released.source).not.toContain('clipPath');
  });
  it('creates private copies before edits and leaves existing users intact', () => {
    const shared = { source: wrap('<defs><clipPath id="a"><circle id="c"/></clipPath></defs>' +
      '<g clip-path="url(#a)"><rect/></g><rect style="clip-path:url(#a);fill:red"/>'), indices: [2] };
    const isolated = apply(shared, 'isolate');
    const $ = load(isolated.source, { xml: true });
    expect($('clipPath')).toHaveLength(2);
    expect($('#c')).toHaveLength(1);
    expect($('g').attr('clip-path')).toBe('url(#a)');
    expect($('svg > rect').attr('clip-path')).not.toBe('url(#a)');
    expect($('svg > rect').attr('style')).toBe('fill:red');
    expect(apply(isolated, 'release').source).toContain('clip-path="url(#a)"');
  });
  it('switches mask modes and keeps the nested artwork on release', () => {
    const nested = apply(apply(input, 'create'), 'type', 'alpha');
    expect(nested.source).toContain('mask-type="alpha"');
    const luminance = apply(apply(nested, 'link'), 'type', 'luminance');
    expect(luminance.source).toContain('mask-type="luminance"');
    expect(luminance.source).toContain('data-hidesign-mask-linked="true"');
    const outer = apply({ source: luminance.source.replace('</svg>', '<rect id="frame"/></svg>'), indices: [0, 2] }, 'create');
    expect(apply(outer, 'release').source).toContain('mask-type="luminance"');
    expect(apply(luminance, 'type', 'clip').source).toContain('<clipPath');
  });
  it('protects locks and different parents', () => {
    expect(svgMask({ ...input, source: wrap('<rect data-hidesign-locked="true"/><circle/>'), action: 'create' })).toEqual({ error: 'protected' });
    expect(svgMask({ indices: [1, 2], source: wrap('<g><rect/></g><circle/>'), action: 'create' })).toEqual({ error: 'selection' });
  });
  it('isolates one CSS consumer even when the source contains just one URL', () => {
    const css = '.crop { clip-path: url(#a) !important }';
    const source = wrap('<style>' + css + '</style><defs><clipPath id="a"><circle id="edge"/></clipPath></defs>' +
      '<rect class="crop" style="fill:#abc"/><rect class="crop"/>');
    const request = { source, indices: [0], resolved: { kind: 'clip' as const, id: 'a' } };
    const edit = svgMask({ ...request, action: 'isolate' });
    if ('error' in edit) throw new Error(edit.error);
    const $ = load(edit.source, { xml: true });
    expect($('style').text()).toBe(css);
    expect($('clipPath')).toHaveLength(2);
    expect($('#a > #edge')).toHaveLength(1);
    expect($('rect').last().attr('style')).toBeUndefined();
    expect($('rect').first().attr('style')).toMatch(/fill:#abc;\s*clip-path:\s*url\(#hd-mask-1\)\s*!important/);
    const released = svgMask({ ...request, action: 'release' });
    if ('error' in released) throw new Error(released.error);
    expect(load(released.source, { xml: true })('rect').first().attr('style')).toMatch(/clip-path:\s*none\s*!important/);
  });
  it('preserves CSS overrides across mask type changes, disabling and re-enabling', () => {
    const source = wrap('<style>.photo{clip-path:url(#c)}</style><clipPath id="c"><rect/></clipPath><g class="photo"/>');
    const changed = svgMask({ source, indices: [0], action: 'type', kind: 'alpha', resolved: { id: 'c', kind: 'clip' } });
    if ('error' in changed) throw new Error(changed.error);
    const alpha = load(changed.source, { xml: true });
    expect(alpha('g').attr('style')).toMatch(/clip-path:\s*none\s*!important/);
    expect(alpha('mask').attr('mask-type')).toBe('alpha');
    expect(alpha('#c')).toHaveLength(1);
    const off = apply(changed, 'disable');
    expect(off.source).toContain('data-hidesign-disabled-mask="mask:url(#hd-mask-1)"');
    expect(apply(off, 'enable').source).toMatch(/mask-image:\s*url\(#hd-mask-1\)\s*!important/);
  });
  it('rejects changes to combined, multi-image and nested mask references', () => {
    for (const layer of [
      '<g mask="url(#m)" clip-path="url(#c)"/>',
      '<path style="mask-image:url(#m),url(#n)"/>',
      '<g mask="url(#n)"/>',
    ]) {
      const source = wrap('<clipPath id="c"><circle/></clipPath><mask id="m"><rect/></mask>' +
        '<mask id="n"><rect clip-path="url(#c)"/></mask>' + layer);
      for (const action of ['release', 'type', 'disable', 'isolate'] as const) {
        expect(svgMask({ source, indices: [0], action })).toEqual({ error: 'protected' });
      }
    }
  });
  it('preserves group placement on release and detects XML-escaped CSS consumers', () => {
    const created = apply(input, 'create');
    const moved = { ...created, source: created.source.replace('<g ', '<g transform="translate(4 8)" ') };
    const released = load(apply(moved, 'release').source, { xml: true });
    expect(released('svg > [transform="translate(4 8)"]')).toHaveLength(2);
    const shared = { source: wrap('<clipPath id="a"><rect/></clipPath><path clip-path="url(#a)"/>' +
      '<circle style="clip-path:url(&quot;#a&quot;)"/>'), indices: [0] };
    const isolated = load(apply(shared, 'isolate').source, { xml: true });
    expect(isolated('clipPath')).toHaveLength(2);
    expect(isolated('path').attr('clip-path')).not.toBe('url(#a)');
  });
});
