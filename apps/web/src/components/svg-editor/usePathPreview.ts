import { useLayoutEffect, type RefObject } from 'react';
import { requestSvgPaths } from '../../providers/svg-paths';
import { pathRequest } from './path-operations';
import { namespace } from './parse-svg';
import type { LayerPatch } from './svg-patches';

// Keep previews out of the editing document, layer index, history and export.
// Cancel superseded jobs so an old reply cannot cover a new selection.
export function usePathPreview(doc: Document, nodes: RefObject<SVGGraphicsElement[]>, roots: number[],
  patch: LayerPatch[] | undefined, operation: 'offset' | 'simplify' | undefined, amount: number) {
  useLayoutEffect(() => {
    const target = nodes.current?.[roots[0]!];
    if (!target || !operation || !amount || roots.length !== 1) return;
    const controller = new AbortController();
    let overlay: SVGPathElement | undefined;
    const timer = setTimeout(async () => {
      try {
        const request = pathRequest(doc, roots, nodes.current!, operation);
        if (!request) return;
        if (operation === 'offset') request.distance = amount;
        else request.tolerance = amount;
        const result = await requestSvgPaths(request, controller.signal);
        if (controller.signal.aborted || 'error' in result || !target.isConnected) return;
        const path = target.ownerDocument.createElementNS(namespace, 'path');
        path.setAttribute('data-path-preview', operation);
        path.setAttribute('d', result.paths[0]!);
        path.style.cssText = 'fill:none!important;stroke:#3378f6!important;stroke-width:1.5!important;' +
          'vector-effect:non-scaling-stroke!important;pointer-events:none!important;stroke-dasharray:4 3!important';
        if (target.hasAttribute('transform')) path.setAttribute('transform', target.getAttribute('transform')!);
        target.after(path);
        overlay = path;
      } catch { /* The apply command reports any persistent geometry error. */ }
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); overlay?.remove(); };
  }, [doc, nodes, roots, patch, operation, amount]);
}
