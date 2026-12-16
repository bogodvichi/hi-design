export interface HtmlInjectionPoints {
  /** Content offsets inside the opening and closing head tags. */
  headOpen: number;
  headEnd: number;
  bodyStart: number;
  bodyEnd: number;
  doctypeEnd: number;
}

export function findHtmlInjectionPoints(html: string): HtmlInjectionPoints {
  // This function is serialized into preview HTML, so it cannot close over
  // module-level helpers.
  const rawTextTags = new Set(['script', 'style', 'textarea', 'title']);
  const tagEnd = (value: string, start: number): number => {
    let quote = '';
    for (let i = start + 1; i < value.length; i += 1) {
      const char = value[i];
      if (quote) {
        if (char === quote) quote = '';
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === '>') return i;
    }
    return -1;
  };
  const tagName = (source: string, closing: boolean): string | null => {
    const match = closing
      ? /^<\/([a-zA-Z][a-zA-Z0-9-]*)/.exec(source)
      : /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(source);
    return match ? match[1]!.toLowerCase() : null;
  };
  const rawTextClose = (lower: string, start: number, tag: string): number => {
    const marker = `</${tag}`;
    for (let i = lower.indexOf(marker, start); i >= 0; i = lower.indexOf(marker, i + 1)) {
      const next = lower[i + marker.length];
      if (next === undefined || next === '>' || next === '/' || /\s/.test(next)) return i;
    }
    return lower.length;
  };

  const points: HtmlInjectionPoints = {
    headOpen: -1,
    headEnd: -1,
    bodyStart: -1,
    bodyEnd: -1,
    doctypeEnd: -1,
  };
  const lower = html.toLowerCase();
  let rawTextTag = '';
  let i = 0;

  while (i < html.length) {
    if (html[i] !== '<') {
      i += 1;
      continue;
    }
    if (rawTextTag) {
      const close = rawTextClose(lower, i, rawTextTag);
      if (close < html.length) rawTextTag = '';
      i = close;
      continue;
    }
    if (lower.startsWith('<!--', i)) {
      const end = lower.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const end = tagEnd(html, i);
    if (end < 0) break;
    const source = html.slice(i, end + 1);
    const closing = html[i + 1] === '/';
    const name = tagName(source, closing);
    if (closing && rawTextTag && lower.startsWith(`</${rawTextTag}`, i)) rawTextTag = '';
    if (!name) {
      if (!closing && lower.startsWith('<!doctype', i)) points.doctypeEnd = end + 1;
      i = end + 1;
      continue;
    }

    if (closing) {
      if (name === 'head') points.headEnd = i;
      if (name === 'body') points.bodyEnd = i;
      i = end + 1;
      continue;
    }

    if (name === 'head' && points.headOpen < 0) points.headOpen = end + 1;
    if (name === 'body' && points.bodyStart < 0) points.bodyStart = i;
    if (rawTextTags.has(name)) rawTextTag = name;
    i = end + 1;
  }

  return points;
}
