export interface FileTabSize {
  id: string;
  fixedWidth?: number | undefined;
  minimumWidth?: number | undefined;
}

/** Reserve fixed/oversized items, then share the remaining width equally. */
export function distributeFileTabWidths(items: readonly FileTabSize[], available: number, gap = 4): number[] {
  let remaining = Math.max(0, available - Math.max(0, items.length - 1) * gap);
  const widths = items.map(item => item.fixedWidth ?? 0);
  const flexible = items.flatMap((item, index) => {
    if (item.fixedWidth != null) {
      remaining -= item.fixedWidth;
      return [];
    }
    return [{ index, minimum: Math.max(90, item.minimumWidth ?? 90) }];
  });
  let count = flexible.length;
  for (const item of [...flexible].sort((a, b) => b.minimum - a.minimum)) {
    if (item.minimum > remaining / Math.max(1, count)) {
      widths[item.index] = item.minimum;
      remaining -= item.minimum;
      count -= 1;
    }
  }
  const shared = Math.max(90, Math.min(240, remaining / Math.max(1, count)));
  for (const item of flexible) if (!widths[item.index]) widths[item.index] = Math.max(item.minimum, shared);
  return widths;
}

export function fileTabRevealDelta(viewport: { left: number; right: number }, tab: { left: number; right: number }, inset = 0): number {
  const left = viewport.left + inset;
  const right = viewport.right - inset;
  if (tab.left < left) return tab.left - left;
  if (tab.right > right) return tab.right - right;
  return 0;
}
