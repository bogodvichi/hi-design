import { findHtmlInjectionPoints, type HtmlInjectionPoints } from './html-injection-points.ts';

/** The parent can prepare authored srcdoc without giving either sandbox access to the other. */
export function installNestedSrcdocTransform(
  transform: (
    frame: HTMLIFrameElement,
    html: string,
    points: HtmlInjectionPoints,
  ) => string,
  findInjectionPoints: (html: string) => HtmlInjectionPoints,
) {
  const prototype = HTMLIFrameElement.prototype;
  const srcdoc = Object.getOwnPropertyDescriptor(prototype, 'srcdoc');
  if (!srcdoc?.set) return;
  const write = srcdoc.set;
  Object.defineProperty(prototype, 'srcdoc', {
    ...srcdoc,
    set(this: HTMLIFrameElement, html: string) {
      write.call(this, transform(this, String(html), findInjectionPoints(String(html))));
    },
  });
  const setAttribute = prototype.setAttribute;
  prototype.setAttribute = function (name, value) {
    const attribute = String(name);
    setAttribute.call(this, attribute, attribute.toLowerCase() === 'srcdoc'
      ? transform(this, String(value), findInjectionPoints(String(value)))
      : value);
  };
}

/** The installer is itself injected as source, so bundle its parser dependency with it. */
export function nestedSrcdocInstallerSource(): string {
  return `const findHtmlInjectionPoints = (${findHtmlInjectionPoints.toString()});
    const install = transform => (${installNestedSrcdocTransform.toString()})(transform, findHtmlInjectionPoints);`;
}

export function nestedScriptArgument(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
