// Count XML element siblings, including definitions and unsupported nodes that
// are absent from the sandbox. Never insert identifiers into the saved SVG.
export function selectionTargets(roots: Element[]) {
  const positions = new Map<Element, number>();
  const paths = new Map<Element, string>();
  function path(node: Element): string {
    const parent = node.parentElement;
    if (!parent) return 'svg:root';
    const cached = paths.get(node);
    if (cached) return cached;
    if (!positions.has(node)) {
      let i = 0;
      for (const child of parent.children) positions.set(child, ++i);
    }
    const selector = path(parent) + ' > ' + node.localName + ':nth-child(' + positions.get(node) + ')';
    paths.set(node, selector);
    return selector;
  }

  let result = '';
  for (const node of roots) {
    const id = node.id ? '  (id=' + JSON.stringify(node.id) + ')' : '';
    result += (result ? '\n' : '') + path(node) + id;
    if (result.length > 6000) return null;
  }
  return result;
}
