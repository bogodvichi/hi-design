// The parser-only entry point ships without declarations. We use raw rule
// preludes and declaration ranges so variable edits leave other bytes intact.
declare module 'css-tree/parser' {
  interface Block {
    children: Iterable<
      | { type: 'Rule' | 'Atrule'; name?: string; prelude?: { value: string }; block?: Block }
      | { type: 'Declaration'; property: string; value: { loc: { start: { offset: number }; end: { offset: number } } } }
      | { type: 'Raw' }
    >;
  }
  export default function parse(source: string, options: {
    positions: true; parseRulePrelude: false; parseAtrulePrelude: false;
  }): Block;
}
