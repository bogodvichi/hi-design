/** References used by both public-static discovery and fixed resource snapshots. */
export function runtimeStylesheetReferences(content: string): string[] {
  const css = content.replace(/\/\*[\s\S]*?\*\//g, '');
  return [
    ...[...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)].map(match => (match[1] ?? match[2] ?? match[3] ?? '').trim()),
    ...[...css.matchAll(/@import\s+["']([^"']+)["']/gi)].map(match => match[1]!),
  ].filter(reference => reference && !/^(?:data:|blob:|#)/i.test(reference));
}
