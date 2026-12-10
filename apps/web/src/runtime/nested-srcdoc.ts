/** The parent can prepare authored srcdoc without giving either sandbox access to the other. */
export function installNestedSrcdocTransform(transform: (frame: HTMLIFrameElement, html: string) => string) {
  const prototype = HTMLIFrameElement.prototype;
  const srcdoc = Object.getOwnPropertyDescriptor(prototype, 'srcdoc');
  if (!srcdoc?.set) return;
  const write = srcdoc.set;
  Object.defineProperty(prototype, 'srcdoc', {
    ...srcdoc,
    set(this: HTMLIFrameElement, html: string) {
      write.call(this, transform(this, String(html)));
    },
  });
  const setAttribute = prototype.setAttribute;
  prototype.setAttribute = function (name, value) {
    const attribute = String(name);
    setAttribute.call(this, attribute, attribute.toLowerCase() === 'srcdoc' ? transform(this, String(value)) : value);
  };
}

export function nestedScriptArgument(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
