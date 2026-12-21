export const namespace = 'http://www.w3.org/2000/svg';

export function parseSvg(source: string): XMLDocument | null {
  if (/<!DOCTYPE/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = doc.documentElement;
  return root.localName === 'svg' && root.namespaceURI === namespace && !doc.querySelector('parsererror') ? doc : null;
}
