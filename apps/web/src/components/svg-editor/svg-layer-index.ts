import { namespace } from './parse-svg';

const shapes = 'g,path,rect,circle,ellipse,line,polyline,polygon,text,tspan,image,use';
const definitions = 'defs,clipPath,mask,pattern,symbol,marker,filter,foreignObject,script,handler,metadata';
export const effectAttribute = 'data-hidesign-effects';
export const effectSelector = 'g[' + effectAttribute + '="preserve"]';

export function svgLayers(doc: Document | Element) {
  const root = 'documentElement' in doc ? doc.documentElement : doc;
  const focus = root.hasAttribute('data-hidesign-session') && root.querySelector<SVGGraphicsElement>('[data-hidesign-focus]');
  return [...(focus || doc).querySelectorAll<SVGGraphicsElement>(shapes)].filter(node => {
    if (node.closest(definitions) || (node.localName === 'g' && node.matches(effectSelector))) return false;
    // Match the frame's layer order even for SVG nested in a foreign namespace.
    for (let parent: Element | null = node; parent && parent !== doc; parent = parent.parentElement) {
      if (parent.namespaceURI !== namespace) return false;
    }
    return true;
  });
}

export function setLayerAttribute(node: SVGGraphicsElement, name: string, value: string, stylesheet: boolean) {
  // A presentation attribute alone cannot override an author stylesheet.
  if (name === 'd' || name === 'transform') node.setAttribute(name, value);
  else if (node.style.getPropertyValue(name) || stylesheet) {
    node.style.setProperty(name, value, node.style.getPropertyPriority(name));
    return 'style';
  } else node.setAttribute(name, value);
  return name;
}
