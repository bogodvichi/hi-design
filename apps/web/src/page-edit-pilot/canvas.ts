import { defaultTreeAdapter, html as htmlSyntax, parse, serialize, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { marker, type PilotSource } from './source';

const disabledControl = ':disabled, [disabled], [aria-disabled="true"], .is-disabled, .disabled';
const tagged = `[${marker}]`;
export const selectionRevisionAttr = 'data-od-page-pilot-selection';

export function pilotElements(doc: Document, model: PilotSource): Map<string, HTMLElement> {
  const elements = new Map<string, HTMLElement>();
  const duplicates = new Set<string>();
  for (const element of doc.querySelectorAll<HTMLElement>(tagged)) {
    const id = element.getAttribute(marker)!;
    if (!model.nodes.has(id) || duplicates.has(id)) continue;
    if (elements.has(id)) {
      elements.delete(id);
      duplicates.add(id);
    } else {
      elements.set(id, element);
    }
  }
  return elements;
}

export function selectionCanvas(html: string, baseHref: string, revision?: string): string {
  const doc = parse(html, { scriptingEnabled: false });
  const blocked = new Set(['script', 'base', 'iframe', 'frame', 'portal', 'object', 'embed']);
  const root = doc.childNodes.find((node): node is Html.Element => 'tagName' in node && node.tagName === 'html');
  const head = root?.childNodes.find((node): node is Html.Element => 'tagName' in node && node.tagName === 'head');
  function clean(parent: Html.ParentNode) {
    for (const node of [...parent.childNodes]) {
      if (!('tagName' in node)) continue;
      const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]));
      if (blocked.has(node.tagName) || (node.tagName === 'meta' && attrs.has('http-equiv'))
        || (node.tagName === 'link' && !attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet'))) {
        defaultTreeAdapter.detachNode(node);
        continue;
      }
      node.attrs = node.attrs.filter(attr => attr.name !== 'autofocus' && !/^on/i.test(attr.name));
      clean(node);
    }
  }
  clean(doc);
  if (head) {
    const csp = defaultTreeAdapter.createElement('meta', htmlSyntax.NS.HTML, [
      { name: 'http-equiv', value: 'Content-Security-Policy' },
      { name: 'content', value: "script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; connect-src 'none';" },
    ]);
    if (revision) csp.attrs.push({ name: selectionRevisionAttr, value: revision });
    const base = defaultTreeAdapter.createElement('base', htmlSyntax.NS.HTML, [{ name: 'href', value: baseHref }]);
    const first = head.childNodes[0];
    if (first) {
      defaultTreeAdapter.insertBefore(head, csp, first);
      defaultTreeAdapter.insertBefore(head, base, first);
    } else {
      defaultTreeAdapter.appendChild(head, csp);
      defaultTreeAdapter.appendChild(head, base);
    }
  }
  return serialize(doc);
}

export function bindPilotSelection(
  doc: Document,
  elements: Map<string, HTMLElement>,
  onSelect: (id: string) => void,
  onControl: (isHeld: boolean) => void,
) {
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  const window = doc.defaultView!;
  for (const el of elements.values()) {
    if (el.matches(disabledControl) && window.getComputedStyle(el).pointerEvents === 'none') {
      el.style.setProperty('pointer-events', 'auto', 'important');
    }
  }
  function choose(el: Element) {
    const disabled = el.closest(`${tagged}:is(${disabledControl})`);
    const hit = el.closest(tagged);
    for (const target of [disabled, hit]) {
      const id = target?.getAttribute(marker);
      if (id && elements.get(id) === target) { onSelect(id); return; }
    }
  }
  let pressed: { control: Element; pointerId: number } | undefined;
  doc.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const control = (event.target as Element).closest(':disabled');
    pressed = control ? { control, pointerId: event.pointerId } : undefined;
  }, options);
  doc.addEventListener('pointerup', event => {
    if (pressed?.pointerId !== event.pointerId) return;
    const { control } = pressed;
    pressed = undefined;
    const hit = doc.elementFromPoint(event.clientX, event.clientY);
    if (event.button === 0 && hit?.closest(':disabled') === control) choose(hit);
  }, options);
  doc.addEventListener('pointercancel', () => { pressed = undefined; }, options);
  doc.addEventListener('click', event => {
    event.preventDefault();
    choose(event.target as Element);
  }, options);
  for (const type of ['auxclick', 'contextmenu', 'submit']) {
    doc.addEventListener(type, event => event.preventDefault(), options);
  }
  doc.addEventListener('keydown', event => {
    if (event.key === 'Control' && !event.repeat) onControl(true);
  }, options);
  doc.addEventListener('keyup', event => {
    if (event.key === 'Control') onControl(false);
  }, options);
  return () => events.abort();
}

export function availableCssVariables(doc: Document, authored: Iterable<string>) {
  const names = new Set(authored);
  function collect(style: CSSStyleDeclaration) {
    for (const field of Array.from(style)) if (field.startsWith('--')) names.add(field);
  }
  function visit(rules: CSSRuleList) {
    for (const rule of rules) {
      if ('style' in rule) collect((rule as CSSStyleRule).style);
      if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  }
  for (const sheet of doc.styleSheets) {
    try { visit(sheet.cssRules); } catch { /* Cross-origin stylesheets have no readable rules. */ }
  }
  for (const element of doc.querySelectorAll<HTMLElement>('[style*="--"]')) collect(element.style);
  return [...names].sort();
}
