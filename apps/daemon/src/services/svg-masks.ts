import { load } from 'cheerio/slim';
import postcss from 'postcss';
import type { SvgMaskRequest, SvgMaskResponse } from '@open-design/contracts';

const layers = 'g,path,rect,circle,ellipse,line,polyline,polygon,text,tspan,image,use';
const excluded = 'defs,clipPath,mask,pattern,symbol,marker,filter,foreignObject,script,handler,metadata';
const disabled = 'data-hidesign-disabled-mask';
const created = 'data-hidesign-mask-group';
const linked = 'data-hidesign-mask-linked';
const locked = '[data-hidesign-locked="true"]';
const clipShapes = ['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'text', 'use'];
const maskProperty = /^(?:clip-path|mask|mask-image)$/i;

const localUrl = /^url\(\s*['"]?#([^\s'"()\\;{}]+)['"]?\s*\)$/i;
const hasMask = /(?:^|;)\s*(?:clip-path|mask|mask-image)\s*:\s*(?!none\b)\S/i;

export function svgMask(input: SvgMaskRequest): SvgMaskResponse {
  if (!input || typeof input.source !== 'string' || input.source.length > 8_000_000 || /<!DOCTYPE/i.test(input.source) ||
    !Array.isArray(input.indices) || !input.indices.length || input.indices.length > 4096 || !input.indices.every(Number.isSafeInteger) ||
    (input.kind !== undefined && !['clip', 'alpha', 'luminance'].includes(input.kind))) return { error: 'invalid' };
  const { action, kind = 'clip' } = input;
  const $ = load(input.source, { xml: true });
  const svg = $.root().children('svg');
  if (svg.length !== 1 || svg.attr('xmlns') !== 'http://www.w3.org/2000/svg') return { error: 'invalid' };
  const list = () => svg.find(layers).filter((_, node) => !$(node).closest(excluded).length &&
    !(node.name === 'g' && node.attribs['data-hidesign-effects'] === 'preserve'));
  const all = list();
  const selection = [...new Set(input.indices)].sort((a, b) => a - b);
  if (selection.some(index => index < 0 || index >= all.length)) return { error: 'selection' };
  const selected = selection.map(index => all.eq(index));
  const bottom = selected[0]!;
  const top = selected.at(-1)!;
  if (selected.some(item => item.closest(locked).length || item.find(locked).length)) return { error: 'protected' };
  function result(items: typeof selected): SvgMaskResponse {
    const next = new Map(list().toArray().map((node, index) => [node, index]));
    const indices = items.map(item => next.get(item[0]!) ?? -1).filter(i => i >= 0);
    return { source: $.xml(), indices };
  }
  const ids = new Set($('[id]').toArray().map(el => el.attribs.id));
  let suffix = 1;
  function unique() {
    while (ids.has('hd-mask-' + suffix)) suffix++;
    const id = 'hd-mask-' + suffix++;
    ids.add(id);
    return id;
  }
  const tag = kind === 'clip' ? 'clipPath' : 'mask';
  const property = kind === 'clip' ? 'clip-path' : 'mask';
  if (action === 'create') {
    if (selected.length < 2 || selected.some(item => item.parent()[0] !== bottom.parent()[0] || item.is('tspan')) ||
      !bottom.parent().is('g,svg') || (kind === 'clip' && !clipShapes.includes(top[0]!.name))) return { error: 'selection' };
    if (top.is('[clip-path],[mask],[data-hidesign-disabled-mask]') || hasMask.test(top.attr('style') ?? '')) return { error: 'protected' };
    const id = unique();
    const definition = $('<' + tag + '/>').attr('id', id);
    if (kind !== 'clip') definition.attr('mask-type', kind);
    let defs = svg.children('defs').first();
    if (!defs.length) { svg.prepend('<defs/>'); defs = svg.children('defs').first(); }
    const group = $('<g/>').filter('g').attr(created, 'true').attr(property, 'url(#' + id + ')');
    if (typeof input.name === 'string' && input.name.trim()) group.attr('data-hidesign-name', input.name.trim());
    bottom.before(group);
    for (const item of selected.slice(0, -1)) group.append(item);
    definition.append(top);
    defs.append(definition);
    return result([group]);
  }
  if (selected.length !== 1) return { error: 'selection' };
  const { resolved } = input;
  if (resolved !== undefined && (!resolved || typeof resolved.id !== 'string' ||
    !/^[^\s'"()\\;{}]+$/.test(resolved.id) || !['clip', 'alpha', 'luminance'].includes(resolved.kind))) return { error: 'invalid' };
  let style: postcss.Root;
  try { style = postcss.parse(bottom.attr('style') ?? ''); } catch { return { error: 'protected' }; }
  const inline = new Map<string, string>();
  style.walkDecls(maskProperty, decl => { inline.set(decl.prop === 'clip-path' ? 'clip-path' : 'mask', decl.value); });
  const stored = bottom.attr(disabled);
  const active = ['clip-path', 'mask'].filter(prop => {
    const value = inline.get(prop) ?? bottom.attr(prop);
    return value && value !== 'none';
  });
  if (active.length > 1 || active.some(prop => (inline.get(prop) ?? bottom.attr(prop))?.includes(','))) return { error: 'protected' };
  const key = stored?.split(':')[0] ?? (resolved ? (resolved.kind === 'clip' ? 'clip-path' : 'mask') : active[0]);
  if (key !== 'clip-path' && key !== 'mask') return { error: 'invalid' };
  const url = stored?.slice(key.length + 1) ?? (resolved ? 'url(#' + resolved.id + ')' : inline.get(key) ?? bottom.attr(key));
  const id = url?.match(localUrl)?.[1];
  if (!id || !url) return { error: 'invalid' };
  let definition = $(key === 'clip-path' ? 'clipPath' : 'mask').filter((_, el) => el.attribs.id === id);
  if (definition.length !== 1 || definition.is(locked) || definition.find(locked).length ||
    [definition[0]!, ...definition.find('*').toArray()].some(el => el.attribs[disabled] ||
      ['clip-path', 'mask'].some(attr => el.attribs[attr] && el.attribs[attr] !== 'none') || hasMask.test(el.attribs.style ?? ''))) {
    return { error: 'protected' };
  }
  // A class can match many layers. Override only the selected element, even
  // for release and disable, where removing a declaration exposes the rule again.
  const css = !!resolved || /(?:^|;)\s*mask-image\s*:/i.test(bottom.attr('style') ?? '');
  const bind = (prop: string, value: string | undefined, off = false) => {
    bottom.removeAttr(key).removeAttr(disabled);
    if (css) {
      for (const name of new Set([key, prop])) {
        const field = name === 'mask' ? 'mask-image' : name;
        style.walkDecls(field, decl => { decl.remove(); });
        style.append({ prop: field, value: name === prop && value && !off ? value : 'none', important: true });
      }
    } else {
      style.walkDecls(key, decl => { decl.remove(); });
      if (value && !off) bottom.attr(prop, value);
    }
    if (off && value) bottom.attr(disabled, prop + ':' + value);
    const rest = style.toString().trim();
    if (rest) bottom.attr('style', rest);
    else bottom.removeAttr('style');
  };
  if (action === 'enable' || action === 'disable') {
    bind(key, url, action === 'disable');
    return result([bottom]);
  }
  if (action === 'link' || action === 'unlink') {
    bottom.attr(linked, String(action === 'link'));
    return result([bottom]);
  }
  // Count local URL and href consumers, including inline CSS and disabled masks.
  const referenced = input.source.replace(/&(?:quot|apos|#34|#39|#x22|#x27);/gi, '"');
  let consumers = 0;
  for (const match of referenced.matchAll(/(?:url\(\s*['"]?|href\s*=\s*['"])#([^\s'")&]+)/gi)) {
    if (match[1] === id && ++consumers > 1) break;
  }
  const direct = (inline.get(key) ?? bottom.attr(key))?.match(localUrl)?.[1];
  const shared = consumers > 1 || (!!resolved && !stored && direct !== id);
  if (action === 'release') {
    bind(key, undefined);
    bottom.removeAttr(linked);
    if (bottom.attr(created) !== 'true') return result([bottom]);
    bottom.removeAttr(created);
    if (shared) return result([bottom]);
    bottom.append(definition.contents());
    definition.remove();
    const contents = bottom.children(layers).toArray().map(node => $(node));
    // Keep a transformed or styled parent so releasing never shifts the artwork.
    const transform = bottom.attr('transform');
    if (transform && !svg.find('style').length && contents.every(child => !child.attr('style')?.includes('transform')) &&
      Object.keys(bottom[0]!.attribs).every(key => key === 'data-hidesign-name' || key === 'transform')) {
      for (const child of contents) child.attr('transform', [transform, child.attr('transform')].filter(Boolean).join(' '));
      bottom.removeAttr('transform');
    }
    if (Object.keys(bottom[0]!.attribs).every(key => key === 'data-hidesign-name')) {
      bottom.before(bottom.contents());
      bottom.remove();
      return result(contents);
    }
    return result([bottom]);
  }
  if (action !== 'isolate' && action !== 'type') return { error: 'invalid' };
  if (shared) {
    const copy = definition.clone();
    const remap = new Map<string, string>();
    for (const node of [copy[0]!, ...copy.find('[id]').toArray()]) {
      if (node.attribs.id) {
        const next = unique();
        remap.set(node.attribs.id, next);
        node.attribs.id = next;
      }
    }
    copy.find('*').each((_, node) => {
      for (const [name, value] of Object.entries(node.attribs)) {
        node.attribs[name] = value.replace(/#([^\s'")]+)/g, (text, ref) => remap.has(ref) ? '#' + remap.get(ref) : text);
      }
    });
    definition.after(copy);
    definition = copy;
  }
  if (action === 'type' && property !== key) {
    if (definition.attr('clipPathUnits') === 'objectBoundingBox' || definition.attr('maskContentUnits') === 'objectBoundingBox' ||
        definition.attr('transform') || (kind === 'clip' && definition.children().toArray().some(node => !clipShapes.includes(node.name)))) {
      return { error: 'protected' };
    }
    definition[0]!.name = tag;
    definition.removeAttr('clipPathUnits maskUnits maskContentUnits mask-type x y width height');
  }
  const maskType = action === 'type' ? kind : shared && resolved?.kind;
  if (maskType && maskType !== 'clip') {
    definition.attr('mask-type', maskType);
    const existing = definition.attr('style');
    if (css || existing) {
      const rules = postcss.parse(existing ?? '');
      rules.walkDecls('mask-type', decl => { decl.remove(); });
      rules.append({ prop: 'mask-type', value: maskType, important: true });
      definition.attr('style', rules.toString());
    }
  }
  if (shared || action === 'type' || css) {
    const finalKey = action === 'type' ? property : key;
    const finalUrl = 'url(#' + definition.attr('id') + ')';
    bind(finalKey, finalUrl, !!stored);
  }
  return result([bottom]);
}
