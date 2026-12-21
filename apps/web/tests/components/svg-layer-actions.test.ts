// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseSvg } from '../../src/components/svg-editor/parse-svg';
import { svgLayers } from '../../src/components/svg-editor/svg-document';
import { changeLayers, pickLayer, selectionRoots } from '../../src/components/svg-editor/layer-actions';

const scene = () => parseSvg(`<svg xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="ink"/></defs>
  <rect id="base"/>
  <g id="a" transform="translate(20 30)" fill="url(#ink)">
    <path id="p" transform="scale(2)"/><circle id="c"/>
  </g>
  <g id="b" transform="translate(5 15)"><rect id="r"/></g>
  <text id="title">Scene<tspan>!</tspan></text>
</svg>`)!;
const ids = (doc: Document) => svgLayers(doc).map(node => node.id);

describe('SVG layer actions', () => {
  it('toggles a selection and extends from a stable anchor in visible order', () => {
    const rows = [6, 4, 5, 1, 0].map(index => ({ index }));
    const start = { indices: [4], anchor: 4 };
    const range = pickLayer(start, 0, rows, { shiftKey: true });
    expect(range.indices).toEqual([4, 5, 1, 0]);
    expect(pickLayer(range, 6, rows, { shiftKey: true }).indices).toEqual([4, 6]);
    const next = pickLayer(start, 1, rows, { ctrlKey: true });
    expect(next.indices).toEqual([4, 1]);
    expect(pickLayer(next, 4, rows, { metaKey: true }).indices).toEqual([1]);
    expect(selectionRoots(svgLayers(scene()), [3, 2, 1, 0])).toEqual([0, 1]);
  });

  it('groups and ungroups non-adjacent layers at the frontmost selected position', () => {
    const doc = scene();
    const group = changeLayers(doc, [4, 0], { kind: 'group', name: 'Landscape' })!;
    const grouped = parseSvg(group.xml)!;
    expect(group.indices).toEqual([3]);
    expect(ids(grouped)).toEqual(['a','p','c','','base','b','r','title','']);
    expect(grouped.querySelector('[data-hidesign-name="Landscape"]')!.firstElementChild!.id).toBe('base');
    const split = changeLayers(grouped, group.indices, { kind: 'ungroup' })!;
    expect(split.indices).toEqual([3, 4]);
    expect(ids(parseSvg(split.xml)!)).toEqual(['a','p','c','base','b','r','title','']);
    expect(ids(doc)[0]).toBe('base');
  });

  it('moves selected siblings together between transformed groups and keeps references', () => {
    const result = changeLayers(scene(), [3, 2], { kind: 'move', to: 4, place: 'inside' })!;
    const moved = parseSvg(result.xml)!;
    expect(ids(moved)).toEqual(['base','a','b','r','p','c','title','']);
    expect(result.indices).toEqual([4, 5]);
    expect(moved.getElementById('p')!.getAttribute('transform')).toMatch(/^matrix\(1[ ,]+0[ ,]+0[ ,]+1[ ,]+15[ ,]+15\) scale\(2\)$/);
    expect(moved.getElementById('c')!.getAttribute('fill')).toBe('url(#ink)');
    expect(moved.getElementById('ink')).toBeTruthy();
    const out = parseSvg(changeLayers(moved, [4], { kind: 'move', to: 2, place: 'above' })!.xml)!;
    expect(out.getElementById('p')!.parentElement).toBe(out.documentElement);
  });

  it('preserves transforms, inherited paint and hidden state on ungroup', () => {
    const doc = scene();
    doc.getElementById('a')!.setAttribute('display', 'none');
    const result = parseSvg(changeLayers(doc, [1], { kind: 'ungroup' })!.xml)!;
    const path = result.getElementById('p')!;
    expect(path.getAttribute('transform')).toContain('scale(2)');
    expect(path.getAttribute('fill')).toBe('url(#ink)');
    expect(path.getAttribute('display')).toBe('none');
  });

  it('groups across branches at their common parent and keeps nested definitions intact on ungroup', () => {
    const result = changeLayers(scene(), [2, 5], { kind: 'group', name: 'Pair' })!;
    const group = parseSvg(result.xml)!.querySelector('[data-hidesign-name="Pair"]')!;
    expect(group.parentElement!.localName).toBe('svg');
    expect([...group.children].map(node => node.id)).toEqual(['p', 'r']);
    expect(group.firstElementChild!.getAttribute('fill')).toBe('url(#ink)');
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g fill="red" opacity=".8" transform="translate(8)"><defs><path id="shape"/></defs><use href="#shape"/></g></svg>')!;
    const split = parseSvg(changeLayers(doc, [0], { kind: 'ungroup' })!.xml)!;
    expect(split.querySelector('defs')!.isEqualNode(doc.querySelector('defs'))).toBe(true);
    expect(split.querySelector('use')!.getAttribute('opacity')).toBe('0.8');
  });

  it('rejects cycles, locked subtrees, invalid text moves and singular transforms', () => {
    const doc = scene();
    const move = (from: number[], to: number) => changeLayers(doc, from, { kind: 'move', to, place: 'inside' });
    expect(move([1], 1)).toBeNull();
    expect(move([7], 1)).toBeNull();
    expect(changeLayers(doc, [1], { kind: 'move', to: 2, place: 'above' })).toBeNull();
    doc.getElementById('c')!.setAttribute('data-hidesign-locked', 'true');
    expect(move([1], 4)).toBeNull();
    expect(changeLayers(doc, [1], { kind: 'ungroup' })).toBeNull();
    doc.getElementById('b')!.setAttribute('transform', 'scale(0)');
    expect(move([0], 4)).toBeNull();
  });

  it.each(['mask="url(#m)"', 'clip-path="url(#c)"', 'filter="url(#blur)"', 'opacity=".5"', 'style="mix-blend-mode:multiply"', ''])(
    'retains compositing and references when exposing children of %s', effect => {
      const doc = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg"><g id="scene"><g id="shape" ${effect}>
        <path id="a"/><circle id="b"/></g><rect id="r"/></g>${effect ? '' : '<use href="#shape"/>'}</svg>`)!;
      const split = changeLayers(doc, [1], { kind: 'ungroup' })!;
      const result = parseSvg(split.xml)!;
      expect(split.indices).toEqual([1, 2]);
      expect(ids(result).slice(0, 4)).toEqual(['scene', 'a', 'b', 'r']);
      expect(result.getElementById('a')!.parentElement!.id).toBe('shape');
      expect(changeLayers(result, [1], { kind: 'move', to: 3, place: 'above' })).toBeNull();
      expect(changeLayers(result, [1, 3], { kind: 'group' })).toBeNull();
      expect(changeLayers(result, [1], { kind: 'move', to: 2, place: 'above' })?.indices).toEqual([2]);
      const regroup = changeLayers(result, split.indices, { kind: 'group' })!;
      expect(regroup.indices).toEqual([1]);
      expect(parseSvg(regroup.xml)!.documentElement.isEqualNode(doc.documentElement)).toBe(true);
    });

  it('can restore a preserved single-child group and split an outer group afterwards', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g id="outer"><g id="filter" filter="url(#f)"><rect id="shape"/></g></g></svg>')!;
    const split = changeLayers(doc, [1], { kind: 'ungroup' })!;
    const nested = parseSvg(split.xml)!;
    const restored = changeLayers(nested, split.indices, { kind: 'group' })!;
    expect(ids(parseSvg(restored.xml)!)).toEqual(['outer', 'filter', 'shape']);
    const outer = changeLayers(nested, [0], { kind: 'ungroup' })!;
    expect(outer.indices).toEqual([0]);
    expect(ids(parseSvg(outer.xml)!)).toEqual(['shape']);
  });

  it('keeps the animation target and exposes only the top-level members', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><animate attributeName="opacity"/><g id="b"><path/></g><circle/></g></svg>')!;
    const result = changeLayers(doc, [0], { kind: 'ungroup' })!;
    expect(result.indices).toEqual([0, 2]);
    expect(parseSvg(result.xml)!.querySelector('#a > animate')).toBeTruthy();
  });
});
