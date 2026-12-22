import type { SvgMaskKind } from '@open-design/contracts';

type MaskReference = { id: string; def: SVGElement; kind: SvgMaskKind; key: 'clip-path' | 'mask' };
export type SelectedMask = NonNullable<ReturnType<typeof maskInfo>> & { protection: ReturnType<typeof maskProtection> };
type Frame = { rendered: WeakMap<Element, SVGGraphicsElement>; styles: WeakMap<Element, CSSStyleDeclaration> };
const frames = new WeakMap<Document, Frame>();

// The source XML has no CSS cascade. Resolve styles lazily on its mounted
// counterpart, using the same browser that paints the SVG.
export function bindMaskStyles(doc: Document, layers: SVGGraphicsElement[], root: SVGSVGElement, nodes: SVGGraphicsElement[]) {
  if (![...doc.querySelectorAll('style')].some(style => /(?:clip-path|mask(?:-image|-type)?)\s*:/i.test(style.textContent ?? ''))) return;
  const frame: Frame = { rendered: new WeakMap(), styles: new WeakMap() };
  layers.forEach((layer, i) => { if (nodes[i]) frame.rendered.set(layer, nodes[i]); });
  frames.set(doc, frame);
  frames.set(root.ownerDocument, frame);
  return () => {
    frames.delete(doc);
    frames.delete(root.ownerDocument);
  };
}

function renderedStyle(element: Element) {
  const frame = frames.get(element.ownerDocument);
  const target = frame?.rendered.get(element) ?? element;
  const view = target.ownerDocument.defaultView;
  if (!view || !frame) return;
  let style = frame.styles.get(target);
  if (!style) {
    style = view.getComputedStyle(target);
    frame.styles.set(target, style);
  }
  return style;
}

function values(element: Element) {
  const computed = renderedStyle(element);
  const style = (element as SVGElement).style;
  return {
    clip: computed?.clipPath || style?.getPropertyValue('clip-path') || element.getAttribute('clip-path'),
    mask: computed?.maskImage || style?.getPropertyValue('mask-image') || style?.getPropertyValue('mask') || element.getAttribute('mask'),
  };
}

export function maskInfo(node?: Element) {
  if (!node) return;
  const css = frames.get(node.ownerDocument);
  const saved = node.getAttribute('data-hidesign-disabled-mask');
  if (!css && !saved && !node.hasAttribute('clip-path') && !node.hasAttribute('mask') && !node.hasAttribute('style')) return;
  const { clip, mask } = values(node);
  const references: MaskReference[] = [];
  let multiple = false;
  for (const key of ['clip-path', 'mask'] as const) {
    const value = saved?.startsWith(key + ':') ? saved.slice(key.length + 1) : key === 'clip-path' ? clip : mask;
    if (!value || value === 'none') continue;
    const urls = [...value.matchAll(/url\(\s*['"]?#([^\s'")]+)['"]?\s*\)/gi)];
    if (urls.length !== 1 || value.includes(',') || references.length) multiple = true;
    for (const match of urls) {
      const id = match[1]!;
      const def = node.ownerDocument.getElementById(id) as SVGElement | null;
      if (!def || def.localName !== (key === 'clip-path' ? 'clipPath' : 'mask')) continue;
      const rendered = css?.rendered.get(node)?.ownerDocument.getElementById(id) ?? def;
      const kind = key === 'clip-path' ? 'clip' :
        (renderedStyle(rendered)?.getPropertyValue('mask-type') || def.style?.getPropertyValue('mask-type') ||
          def.getAttribute('mask-type')) === 'alpha' ? 'alpha' : 'luminance';
      references.push({ id, def, key, kind });
    }
  }
  const first = references[0];
  if (!first) return;
  return { ...first, references, multiple, enabled: !saved, linked: node.getAttribute('data-hidesign-mask-linked') === 'true',
    css: !!css || /(?:^|;)\s*mask-image\s*:/i.test(node.getAttribute('style') ?? '') };
}

// Only inspect the selected definition. Never follow a reference recursively:
// nested masks, including cyclic imports, must stay intact.
export function maskProtection(node: Element, info: NonNullable<ReturnType<typeof maskInfo>>) {
  if (info.multiple) return 'svgEditor.maskStack';
  const def = frames.get(node.ownerDocument)?.rendered.get(node)?.ownerDocument.getElementById(info.id) ?? info.def;
  for (const element of [def, ...def.querySelectorAll('*')]) {
    const { clip, mask } = values(element);
    if ((clip && clip !== 'none') || (mask && mask !== 'none') || element.hasAttribute('data-hidesign-disabled-mask')) {
      return 'svgEditor.maskNested';
    }
  }
}
