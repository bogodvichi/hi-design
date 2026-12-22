import type { RefObject } from 'react';
import type { SvgBooleanOperation } from '@open-design/contracts';
import { Matrix, SVG } from '@svgdotjs/svg.js';
import { requestSvgPaths } from '../../providers/svg-paths';
import { namespace, parseSvg } from './parse-svg';
import { pathOptions, pathRequest } from './path-operations';
import { svgLayers } from './svg-layer-index';
import type { ObjectSession } from './svg-masks';

export function booleanKind(node?: Element) {
  const operation = node?.querySelector(':scope > metadata[data-hidesign-boolean]')?.getAttribute('data-hidesign-boolean');
  return operation && ['unite', 'subtract', 'exclude', 'intersect'].includes(operation) ? operation as SvgBooleanOperation : undefined;
}

export function unpack(path: SVGGraphicsElement) {
  const metadata = path.querySelector('metadata[data-hidesign-boolean]')!;
  const saved = parseSvg(metadata.textContent ?? '');
  const doc = path.ownerDocument;
  if (!saved) throw new Error('Missing source shapes');
  const shapes = [...saved.documentElement.children] as SVGGraphicsElement[];
  if (shapes.length < 2 || shapes.length > 64 || !pathOptions(shapes).closed ||
    shapes.some(node => node.namespaceURI !== namespace || node.querySelector(':scope > :not(title,desc), :scope > * > *') ||
      [node, ...node.children].some(child => [...child.attributes].some(attr => /^on/i.test(attr.localName))))) {
    throw new Error('Invalid source shapes');
  }
  return shapes.map(node => doc.importNode(node, true));
}

export function releaseBoolean(source: Document, index: number, flatten: boolean) {
  const doc = source.cloneNode(true) as Document;
  const path = svgLayers(doc)[index]!;
  const metadata = path.querySelector('metadata[data-hidesign-boolean]')!;
  const indices = [index];
  if (flatten) metadata.remove();
  else {
    const children = unpack(path);
    const group = SVG(path).matrixify();
    children.forEach((node, i) => {
      node.setAttribute('transform', new Matrix(group).multiply(SVG(node).matrixify()).toString());
      if (i) indices.push(index + i);
      if (node.id && doc.getElementById(node.id) && node.id !== path.id) node.removeAttribute('id');
    });
    path.replaceWith(...children);
  }
  return { xml: new XMLSerializer().serializeToString(doc), indices };
}

export function operandSession(source: Document, index: number, nodes: RefObject<SVGGraphicsElement[]>): ObjectSession {
  const doc = source.cloneNode(true) as Document;
  const path = svgLayers(doc)[index]!;
  const focus = doc.createElementNS(namespace, 'g');
  const shapes = unpack(path);
  const operation = booleanKind(path)!;
  focus.setAttribute('data-hidesign-focus', 'children');
  if (path.hasAttribute('transform')) focus.setAttribute('transform', path.getAttribute('transform')!);
  focus.append(...shapes);
  path.setAttribute('data-hidesign-subject', '');
  path.after(focus);
  doc.documentElement.setAttribute('data-hidesign-session', 'operands');
  const serialize = (node: Node) => new XMLSerializer().serializeToString(node);
  return { mode: 'operands', index, selection: [shapes.length - 1], source: serialize(doc),
    async complete(edited) {
      const copy = edited.cloneNode(true) as Document;
      const result = copy.querySelector<SVGPathElement>('[data-hidesign-subject]')!;
      const group = copy.querySelector<SVGGElement>('[data-hidesign-focus]')!;
      const request = pathRequest(copy, svgLayers(copy).map((_, i) => i), nodes.current!, operation);
      if (!request) throw new Error('Cannot combine these shapes');
      // The first operand may have moved too. Map every operand to the
      // combination's original coordinate system rather than adopting its move.
      const parent = (nodes.current![0]!.parentElement as SVGGraphicsElement | null)!.getScreenCTM()!.inverse();
      request.shapes.forEach((shape, i) => {
        const m = parent.multiply(nodes.current![i]!.getScreenCTM()!);
        shape.matrix = [m.a, m.b, m.c, m.d, m.e, m.f];
      });
      const response = await requestSvgPaths(request, AbortSignal.timeout(8000));
      if ('error' in response || !response.paths[0]) throw new Error('No result');
      result.setAttribute('d', response.paths[0]);
      const children = copy.createElementNS(namespace, 'svg');
      children.append(...group.childNodes);
      result.querySelector('metadata[data-hidesign-boolean]')!.textContent = serialize(children);
      group.remove();
      result.removeAttribute('data-hidesign-subject');
      copy.documentElement.removeAttribute('data-hidesign-session');
      return serialize(copy);
    } };
}
