import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5';
import type { ProjectFileTextPatch } from '@open-design/contracts';

export type SourceEdit = ProjectFileTextPatch['edits'][number];
export type SourceNode = { path: number[]; name: string };
export type SourceChange =
  | { kind: 'attribute'; node: SourceNode; name: string; before: string | null; value: string }
  | { kind: 'text'; node: SourceNode; before: string; value: string }
  | { kind: 'content'; node: SourceNode; before: string; value: string }
  | { kind: 'move'; node: SourceNode; anchor: SourceNode; at: 'before' | 'end' }
  | { kind: 'insert'; node: SourceNode; at: 'end' | 'after'; value: string };

const HTML_NS = 'http://www.w3.org/1999/xhtml';
let indexed: { source: string; document: Html.Document } | undefined;

/** Resolve DOM paths to raw HTML ranges. Missing or implicit locations fall back to serialization. */
export function buildSourceRangeEdits(source: string, changes: SourceChange[]): SourceEdit[] | null {
  if (!changes.length) return [];
  if (indexed?.source !== source) {
    indexed = { source, document: parse(source, { sourceCodeLocationInfo: true, scriptingEnabled: false }) };
  }
  const document = indexed.document;
  function resolve(target: SourceNode): Html.Node | null {
    let node: Html.Node = document;
    for (const index of target.path) {
      const child: Html.ChildNode | undefined = 'childNodes' in node ? node.childNodes[index] : undefined;
      if (!child) return null;
      node = child;
    }
    return node.nodeName === target.name ? node : null;
  }
  const edits: SourceEdit[] = [];
  for (const change of changes) {
    const node = resolve(change.node);
    if (!node) return null;
    const loc = node.sourceCodeLocation;
    if (change.kind === 'text') {
      if (!loc || !('value' in node) || node.value !== change.before) return null;
      // Parser repairs can join text on either side of unrelated markup.
      if (source.slice(loc.startOffset, loc.endOffset).includes('<')) return null;
      edits.push(replace(loc.startOffset, loc.endOffset, change.value));
      continue;
    }
    if (!('tagName' in node) || node.namespaceURI !== HTML_NS) return null;
    const elementLoc = node.sourceCodeLocation;
    if (change.kind === 'move') {
      const anchor = resolve(change.anchor);
      if (!anchor || !('tagName' in anchor) || !elementLoc?.startTag
        || (!elementLoc.endTag && node.tagName !== 'img')) return null;
      const target = anchor.sourceCodeLocation;
      const offset = change.at === 'before' ? target?.startTag?.startOffset
        : target?.endTag?.startOffset ?? (anchor.tagName === 'body' ? source.length : undefined);
      const { startOffset: start, endOffset: end } = elementLoc;
      if (offset == null || (offset >= start && offset <= end)) return null;
      edits.push(replace(start, end, ''), replace(offset, offset, source.slice(start, end)));
    } else if (change.kind === 'attribute') {
      if (!elementLoc?.startTag) return null;
      const attr = node.attrs.find((item) => item.name === change.name);
      if ((attr?.value ?? null) !== change.before) return null;
      const attrLoc = elementLoc.attrs?.[change.name];
      if (attr && !attrLoc) return null;
      // In a void element such as <img/>, insert before the slash.
      const end = elementLoc.startTag.endOffset;
      const slashIsAttribute = Object.values(elementLoc.attrs ?? {}).some((attr) => attr.endOffset >= end - 1);
      const insertAt = source[end - 2] === '/' && !slashIsAttribute ? end - 2 : end - 1;
      edits.push(attrLoc
        ? replace(attrLoc.startOffset, attrLoc.endOffset, change.value)
        : replace(insertAt, insertAt, ` ${change.value}`));
    } else if (change.kind === 'content') {
      if (!elementLoc?.startTag || !elementLoc.endTag) return null;
      if (node.childNodes.some((child) => child.nodeName !== '#text' && child.nodeName !== '#comment')) return null;
      if (node.childNodes.map((child) => 'value' in child ? child.value : '').join('') !== change.before) return null;
      const start = elementLoc.startTag.endOffset;
      const end = elementLoc.endTag.startOffset;
      if (node.tagName !== 'style' && node.tagName !== 'script' && source.slice(start, end).includes('<')) return null;
      edits.push(replace(start, end, change.value));
    } else {
      let offset = change.at === 'after' ? elementLoc?.endTag?.endOffset : elementLoc?.endTag?.startOffset;
      // Generated HTML may omit closing head/body tags. Insert before the
      // next explicit section or at the end of an unwrapped body.
      if (offset === undefined && change.at === 'end' && node.tagName === 'head') {
        const body = node.parentNode?.childNodes.find((child) => child.nodeName === 'body');
        if (body && 'tagName' in body) offset = body.sourceCodeLocation?.startTag?.startOffset;
      }
      if (offset === undefined && change.at === 'end' && node.tagName === 'body') {
        const html = node.parentNode;
        if (html && 'tagName' in html) offset = html.sourceCodeLocation?.endTag?.startOffset ?? source.length;
      }
      if (offset === undefined) return null;
      edits.push(replace(offset, offset, change.value));
    }
  }
  edits.sort((a, b) => a.start - b.start);
  const combined: SourceEdit[] = [];
  for (const edit of edits) {
    const last = combined.at(-1);
    if (last?.start === edit.start && last.deleteCount === 0 && edit.deleteCount === 0) {
      last.insert += edit.insert;
    } else {
      if (last && last.start + last.deleteCount > edit.start) return null;
      combined.push(edit);
    }
  }
  return combined;
}

function replace(start: number, end: number, insert: string): SourceEdit {
  return { start, deleteCount: end - start, insert };
}
