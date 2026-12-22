// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSvg, svgDeclaration, withSvgDeclaration } from '../../src/components/svg-editor/parse-svg';
import { addShape, editSvg, svgLayers, displaySvg, shapeDimensions } from '../../src/components/svg-editor/svg-document';
import { layerName, layerStateReader, layerTree, layerOrder, renameLayer, toggleLayerLock, toggleLayerVisibility } from '../../src/components/svg-editor/svg-layers';
import { changeLayers } from '../../src/components/svg-editor/layer-actions';
import { applyPatch, editIndex, preparePatch } from '../../src/components/svg-editor/svg-patches';
import { selectionTargets } from '../../src/components/svg-editor/svg-selection-prompt';
import { svgSize, updateCanvas } from '../../src/components/svg-editor/svg-document';

function layerStates(layers: SVGGraphicsElement[]) {
  const read = layerStateReader(layers);
  return layers.map((_, i) => read(i)!);
}

describe('SVG document edits', () => {
  it('restores the original XML declaration exactly once across parsed documents and clones', () => {
    const prefix = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\r\n";
    const body = '<?xml-stylesheet type="text/css" href="#style"?><!--title--><svg xmlns="http://www.w3.org/2000/svg"/>';
    const original = svgDeclaration(prefix + body);
    expect(original).toBe(prefix);
    expect(svgDeclaration(body)).toBe('');
    for (const xml of [body, '<?xml version="1.0" encoding="UTF-8"?>' + body]) {
      const restored = withSvgDeclaration(xml, original);
      expect(restored).toBe(prefix + body);
      expect(withSvgDeclaration(restored, original)).toBe(restored);
      expect(withSvgDeclaration(xml, '')).toBe(body);
      expect(parseSvg(restored)).not.toBeNull();
    }
    expect(parseSvg(prefix + prefix + body)).toBeNull();
  });

  it('patches only affected nodes and reverses inline priority, text and absent attributes', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>path{fill:blue}</style><path style="fill:red!important"/><text>Hello</text><rect/></svg>')!;
    const { layers } = editIndex(doc);
    const original = new XMLSerializer().serializeToString(doc);
    const untouched = layers[2];
    const frame = displaySvg(doc, document);
    const patch = preparePatch(doc, [{ index: 0, key: 'fill', value: 'lime' }, { index: 1, key: 'text', value: 'A < B' },
      { index: 2, key: 'transform', value: 'translate(8)' }]);
    const inverse = applyPatch(layers, patch);
    applyPatch(svgLayers(frame), patch);
    expect(layers[0]!.style.fill).toBe('lime');
    expect(layers[0]!.style.getPropertyPriority('fill')).toBe('important');
    expect(frame.querySelector('text')!.textContent).toBe('A < B');
    expect(frame.querySelector('rect')!.getAttribute('transform')).toBe('translate(8)');
    expect(editIndex(doc).layers).toBe(layers);
    expect(doc.querySelector('rect')).toBe(untouched);
    applyPatch(layers, inverse);
    expect(new XMLSerializer().serializeToString(doc)).toBe(original);
  });

  it('reverses layer names, locks and visibility without losing the original display style or id', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g style="display:inline!important"><path id="a"/></g></svg>')!;
    const { layers } = editIndex(doc);
    const original = new XMLSerializer().serializeToString(doc);
    const name = applyPatch(layers, preparePatch(doc, [{ index: 1, key: 'rename', value: 'Peak' }]));
    expect(layerName(layers[1]!)).toBe('Peak');
    expect(layers[1]!.id).toBe('a');
    const lock = applyPatch(layers, preparePatch(doc, [{ index: 0, key: 'lock' }]));
    expect(preparePatch(doc, [{ index: 1, key: 'rename', value: 'Blocked' }])).toEqual([]);
    const hide = applyPatch(layers, preparePatch(doc, [{ index: 0, key: 'visibility' }]));
    expect(layerStates(layers)[1]).toMatchObject({ hidden: true, locked: true });
    for (const patch of [hide, lock, name]) applyPatch(layers, patch);
    expect(new XMLSerializer().serializeToString(doc)).toBe(original);
  });

  it('locates anonymous and duplicate-id shapes against the original XML, including non-layer siblings', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs/><g><title>art</title><rect id="x"/><rect id="x"/><path/></g></svg>')!;
    const nodes = svgLayers(doc).slice(2);
    const paths = selectionTargets(nodes)!.split('\n');
    expect(paths).toHaveLength(2);
    paths.forEach((path, i) => expect(doc.querySelector(path.split('  (id=')[0]!)).toBe(nodes[i]));
    expect(selectionTargets(Array(500).fill(nodes[0]))).toBeNull();
  });

  it('edits the viewBox independently of responsive sizes and preserves unmodified units', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="25.4mm" preserveAspectRatio="xMaxYMin slice"><path d="M0 0H5"/></svg>')!;
    expect(svgSize(doc.documentElement).height).toBeCloseTo(96);
    const next = parseSvg(updateCanvas(doc, { viewBox: [-12.5, 10, 120, 60] }))!;
    expect(next.documentElement.getAttribute('width')).toBe('100%');
    expect(next.documentElement.getAttribute('height')).toBe('25.4mm');
    expect(next.documentElement.getAttribute('viewBox')).toBe('-12.5 10 120 60');
    expect(next.documentElement.getAttribute('preserveAspectRatio')).toBe('xMaxYMin slice');
    expect(next.querySelector('path')!.getAttribute('d')).toBe('M0 0H5');
    expect(doc.documentElement.hasAttribute('viewBox')).toBe(false);
  });

  it('keeps omitted sizes implicit and can remove a size without synthesizing a viewBox', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="240px"/>')!;
    const next = parseSvg(updateCanvas(doc, { width: '55%' }))!;
    expect(next.documentElement.getAttribute('width')).toBe('55%');
    expect(next.documentElement.hasAttribute('height')).toBe(false);
    expect(next.documentElement.hasAttribute('viewBox')).toBe(false);
    expect(parseSvg(updateCanvas(next, { width: null }))!.documentElement.hasAttribute('width')).toBe(false);
  });

  const grouped = '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="ink"/></defs><rect id="back"/><g id="group" transform="translate(10)"><path fill="url(#ink)"/><circle/></g><text id="top">A</text></svg>';

  it('persists a display name without changing ids, references or rendered text', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><text id="label">ALPINE</text><use href="#label"/><text>Caption</text></svg>')!;
    const copy = parseSvg(renameLayer(doc, 0, '  山间 & "清晨"  ')!)!;
    const [label, use, caption] = svgLayers(copy);
    expect(layerName(label!)).toBe('山间 & "清晨"');
    expect(label!.id).toBe('label');
    expect(label!.textContent).toBe('ALPINE');
    expect(use!.getAttribute('href')).toBe('#label');
    expect(layerName(caption!)).toBe('Caption');
    expect(layerName(svgLayers(doc)[0]!)).toBe('label');
    expect(renameLayer(copy, 0, '  ')).toBeNull();
    expect(renameLayer(copy, 0, layerName(label!))).toBeNull();
    const locked = parseSvg(toggleLayerLock(parseSvg(grouped)!, 1))!;
    expect(renameLayer(locked, 2, 'Locked child')).toBeNull();
  });

  it('orders sibling layers front to back and moves a whole group without flattening it', () => {
    const doc = parseSvg(grouped)!;
    const layers = svgLayers(doc);
    const tree = layerTree(layers);
    expect(layerOrder(tree, new Set()).map(row => row.index)).toEqual([4, 1, 0]);
    expect(layerOrder(tree, new Set([tree.keys[1]!])).map(row => [row.index, row.depth])).toEqual([[4, 0], [1, 0], [3, 1], [2, 1], [0, 0]]);
    const result = changeLayers(doc, [1], { kind: 'move', to: 4, place: 'above' })!;
    const moved = parseSvg(result.xml)!;
    expect(result.indices).toEqual([2]);
    expect(svgLayers(moved).map(n => n.localName)).toEqual(['rect', 'text', 'g', 'path', 'circle']);
    expect(moved.getElementById('group')!.isEqualNode(doc.getElementById('group')!)).toBe(true);
    expect(moved.getElementById('ink')).toBeTruthy();
    expect(changeLayers(doc, [4], { kind: 'move', to: 2, place: 'above' })!.indices).toEqual([3]);
    expect(changeLayers(doc, [1], { kind: 'move', to: 4, place: 'below' })).toBeNull();
    const reordered = parseSvg(changeLayers(doc, [3], { kind: 'move', to: 2, place: 'below' })!.xml)!;
    expect(reordered.querySelector('g')!.firstElementChild!.localName).toBe('circle');
  });

  it('only traverses expanded branches, including text spans and nested groups', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g><g><rect/></g><text><tspan>A</tspan></text></g></svg>')!;
    const tree = layerTree(svgLayers(doc));
    const expanded = new Set([tree.keys[0]!, tree.keys[3]!]);
    expect(layerOrder(tree, expanded).map(row => row.index)).toEqual([0, 3, 4, 1]);
    expanded.delete(tree.keys[0]!);
    expect(layerOrder(tree, expanded).map(row => row.index)).toEqual([0]);
    expect(tree.parents).toEqual([-1, 0, 1, 0, 3]);
  });

  it('inherits locks and visibility without losing independent child settings', () => {
    const doc = parseSvg(grouped)!;
    const locked = parseSvg(toggleLayerLock(doc, 1))!;
    expect(layerStates(svgLayers(locked)).map(s => s.locked)).toEqual([false, true, true, true, false]);
    expect(changeLayers(locked, [2], { kind: 'move', to: 3, place: 'above' })).toBeNull();
    expect(changeLayers(locked, [1], { kind: 'move', to: 4, place: 'above' })).toBeNull();
    expect(parseSvg(toggleLayerLock(locked, 1))!.documentElement.isEqualNode(doc.documentElement)).toBe(true);
    const child = parseSvg(toggleLayerVisibility(doc, 2))!;
    const hidden = parseSvg(toggleLayerVisibility(child, 1))!;
    expect(layerStates(svgLayers(hidden)).map(s => s.hidden)).toEqual([false, true, true, true, false]);
    const restored = parseSvg(toggleLayerVisibility(hidden, 1))!;
    expect(layerStates(svgLayers(restored)).map(s => s.hidden)).toEqual([false, false, true, false, false]);
    expect(restored.documentElement.isEqualNode(child.documentElement)).toBe(true);
  });

  it('restores authored display declarations and reveals initially hidden layers', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>.shape{display:inline}</style><rect style="display:block!important;fill:red"/><path visibility="hidden"/><circle display="none"/></svg>')!;
    const hidden = parseSvg(toggleLayerVisibility(doc, 0))!;
    expect(svgLayers(hidden)[0]!.style.display).toBe('none');
    const shown = parseSvg(toggleLayerVisibility(hidden, 0))!;
    expect(svgLayers(shown)[0]!.style.display).toBe('block');
    expect(svgLayers(shown)[0]!.style.getPropertyPriority('display')).toBe('important');
    expect(svgLayers(shown)[0]!.style.fill).toBe('red');
    for (const i of [1, 2]) {
      const visible = parseSvg(toggleLayerVisibility(doc, i))!;
      expect(layerStates(svgLayers(visible))[i]!.hidden).toBe(false);
    }
  });

  it.each(['official_badge.svg', 'composer-matrix-loader.svg'])('only changes the selected attribute in %s', name => {
    const source = readFileSync(new URL('../../public/' + name, import.meta.url), 'utf8');
    const doc = parseSvg(source)!;
    const edited = editSvg(doc, 0, { opacity: '0.75' });
    expect(edited).not.toBe(source);
    const expected = parseSvg(source)!;
    svgLayers(expected)[0]!.setAttribute('opacity', '0.75');
    expect(parseSvg(edited)!.documentElement.isEqualNode(expected.documentElement)).toBe(true);
    expect(doc.documentElement.isEqualNode(parseSvg(source)!.documentElement)).toBe(true);
  });

  it('keeps CSS, animation, metadata and text children out of destructive replacements', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="tile"/></defs><g><text style="--ink:red;fill:var(--ink)" data-a="1">A<tspan>B</tspan><animate attributeName="x"/></text></g></svg>')!;
    expect(svgLayers(doc).map(el => el.localName)).toEqual(['g', 'text', 'tspan']);
    const edited = editSvg(doc, 2, {}, 'B < C');
    expect(edited).toContain('B &lt; C');
    expect(edited).toContain('--ink:red;fill:var(--ink)');
    expect(edited).toContain('data-a="1"');
    expect(edited).toContain('<animate');
    expect(edited).toContain('A<tspan>');
  });

  it('matches layer indices when the SVG copy is mounted in an HTML frame', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect/><other xmlns="urn:custom"><svg xmlns="http://www.w3.org/2000/svg"><line/></svg></other><circle/></svg>')!;
    const frame = document.implementation.createHTMLDocument();
    const root = displaySvg(doc, frame);
    frame.body.append(root);
    expect(svgLayers(doc).map(el => el.localName)).toEqual(['rect', 'circle']);
    expect(svgLayers(root).map(el => el.localName)).toEqual(['rect', 'circle']);
  });

  it('isolates the displayed copy and never inserts active content in the editing canvas', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" onload="bad()"><script>bad()</script><foreignObject/><a href="https://example.org"><path onclick="bad()"/></a></svg>')!;
    const display = displaySvg(doc, document);
    expect(display.querySelector('script,foreignObject,[onclick],[href]')).toBeNull();
    expect(display.hasAttribute('onload')).toBe(false);
    expect(doc.querySelector('script')).toBeTruthy();
  });

  it('updates a styled shape without changing the shared CSS or its siblings', () => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:green}</style><rect class="a"/><rect class="a"/></svg>')!;
    const edited = parseSvg(editSvg(doc, 0, { fill: '#ff0000' }))!;
    expect(svgLayers(edited)[0]!.style.fill).toBe('rgb(255, 0, 0)');
    expect(svgLayers(edited)[1]!.isEqualNode(svgLayers(doc)[1]!)).toBe(true);
    expect(edited.querySelector('style')!.textContent).toBe('.a{fill:green}');
  });

  it('uses the inserted size for flat shape drags while keeping horizontal and vertical lines flat', () => {
    const start = { x: 60, y: -10 }, up = { x: 60, y: -70 }, left = { x: 20, y: -10 };
    expect(shapeDimensions('line', start, up, 2)).toEqual({ width: 0, height: 60 });
    expect(shapeDimensions('line', start, left, 2)).toEqual({ width: 40, height: 0 });
    expect(shapeDimensions('line', start, start, 2)).toEqual({ width: 40, height: 0 });
    expect(shapeDimensions('rect', start, up, 2)).toEqual({ width: 40, height: 60 });
    expect(shapeDimensions('ellipse', start, left, 2)).toEqual({ width: 40, height: 28 });
  });

  it.each(['rect', 'ellipse', 'text', 'line'] as const)('adds and removes a %s in SVG space', tool => {
    const doc = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -20 40 40"/>')!;
    const added = parseSvg(addShape(doc, tool, { x: 8, y: 8 }, { x: -5, y: -6 }, 'Hi'))!;
    const layer = svgLayers(added)[0]!;
    expect(layer.localName).toBe(tool);
    if (tool === 'text') expect(layer.textContent).toBe('Hi');
    if (tool === 'rect') expect(layer.getAttribute('width')).toBe('13');
    expect(svgLayers(parseSvg(editSvg(added, 0, null))!)).toHaveLength(0);
  });

  it('rejects broken XML, non-SVG roots and external document types', () => {
    for (const xml of ['<svg><g></svg>', '<div/>', '<!DOCTYPE svg SYSTEM "file:///bad"><svg/>']) {
      expect(parseSvg(xml)).toBeNull();
    }
  });
});
