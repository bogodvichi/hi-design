// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { groupReferences, selectionRoots } from '../../src/components/svg-editor/layer-actions';
import { isCompoundPath, pathOptions, replaceWithPaths } from '../../src/components/svg-editor/path-operations';
import { maskInfo, maskProtection } from '../../src/components/svg-editor/mask-references';
import { svgLayers } from '../../src/components/svg-editor/svg-layer-index';

describe('SVG path editing', () => {
  it('distinguishes multiple subpaths from implicit lines, including relative moves', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M1 1 3 4 5 6z"/><path d="m0 2h4z M4 6h8z"/><path d="M1 1h3 m2 3v4"/><rect/></svg>')!;
    expect(svgLayers(doc).map(isCompoundPath)).toEqual([false, true, true, false]);
  });
  it('records multiple local references in order and protects cycles without following them', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><mask id="one" mask-type="alpha"><rect/></mask>' +
      '<mask id="two"><g mask="url(#two)"/></mask></defs>' +
      '<g style="mask-image:url(#one),url(#two)"/><rect mask="url(#two)"/></svg>')!;
    const [stack, cycle] = svgLayers(doc);
    const info = maskInfo(stack)!;
    expect(info.references.map(ref => ref.kind)).toEqual(['alpha', 'luminance']);
    expect(maskProtection(stack!, info)).toBe('svgEditor.maskStack');
    expect(maskProtection(cycle!, maskInfo(cycle)!)).toBe('svgEditor.maskNested');
  });
  const scene = () => parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="paint"/></defs>' +
    '<g transform="scale(2)"><rect id="base" x="1" y="2" width="10" height="8" fill="url(#paint)" style="stroke:red" data-hidesign-name="card"><title>Title</title></rect></g>' +
    '<circle id="upper" cx="5" cy="2" r="4"/><text>Text</text></svg>')!;
  it('keeps the base style, title, identifier and parent and leaves the original untouched', () => {
    const doc = scene();
    const indices = selectionRoots(svgLayers(doc), [2, 1]);
    const next = replaceWithPaths(doc, indices, 'subtract', ['M1 2L4 8H3Z']);
    expect(next.indices).toEqual([1]);
    const path = parseSvg(next.xml)!.getElementById('base')!;
    expect(path.localName).toBe('path');
    expect(path.getAttribute('data-hidesign-name')).toBe('card');
    expect(path.getAttribute('fill')).toBe('url(#paint)');
    expect(path.getAttribute('style')).toContain('stroke');
    expect(path.textContent).toBe('Title');
    expect(path.hasAttribute('width')).toBe(false);
    expect(path.parentElement!.getAttribute('transform')).toBe('scale(2)');
    expect(next.xml).not.toContain('upper');
    expect(svgLayers(doc)).toHaveLength(4);
  });
  it('keeps conversion separate from closed area operations and refuses partial results', () => {
    const doc = scene();
    const nodes = svgLayers(doc);
    expect(pathOptions(nodes.slice(1, 3))).toEqual({ convertible: true, closed: true, shapes: true });
    expect(pathOptions(nodes.slice(1)).closed).toBe(false);
    expect(() => replaceWithPaths(doc, [1, 2], 'convert', ['M0 0Z'])).toThrow();
    expect(() => replaceWithPaths(doc, [1, 2], 'intersect', [''])).toThrow();
    expect(groupReferences(doc).has('paint')).toBe(true);
  });
});
