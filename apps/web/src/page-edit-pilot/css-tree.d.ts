declare module 'css-tree' {
  export function parse(source: string, options?: { context?: 'declarationList'; positions?: boolean }): unknown;
  export function generate(node: unknown): string;
}
