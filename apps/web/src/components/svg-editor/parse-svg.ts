export const namespace = 'http://www.w3.org/2000/svg';

const declaration = /^\uFEFF?<\?xml\s[^?]*\?>\s*/;

export function svgDeclaration(source: string) {
  return source.match(declaration)?.[0] ?? '';
}

// Chromium can retain the declaration on a parsed Document but omit it on
// a clone. Restore the original prefix exactly once, only for generated XML.
export function withSvgDeclaration(xml: string, original: string) {
  return original + xml.replace(declaration, '');
}

export function parseSvg(source: string): XMLDocument | null {
  if (/<!DOCTYPE/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = doc.documentElement;
  return root.localName === 'svg' && root.namespaceURI === namespace && !doc.querySelector('parsererror') ? doc : null;
}
