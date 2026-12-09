import type { CSSProperties } from 'react';
import type {
  SpreadsheetPreviewCellStyle,
  SpreadsheetPreviewGrid,
  SpreadsheetPreviewRange,
} from '@open-design/contracts';

export const coordinate = (row: number, column: number) => `${row}:${column}`;

type VisibleMerge = {
  original: SpreadsheetPreviewRange;
  anchor: string;
  rowSpan: number;
  colSpan: number;
};

export function visibleSpreadsheetMerges(
  ranges: readonly SpreadsheetPreviewRange[],
  viewport: SpreadsheetPreviewRange,
): Map<string, VisibleMerge> {
  const cells = new Map<string, VisibleMerge>();
  for (const original of ranges) {
    const firstRow = Math.max(original.firstRow, viewport.firstRow);
    const firstColumn = Math.max(original.firstColumn, viewport.firstColumn);
    const lastRow = Math.min(original.lastRow, viewport.lastRow);
    const lastColumn = Math.min(original.lastColumn, viewport.lastColumn);
    if (firstRow > lastRow || firstColumn > lastColumn) continue;
    const anchor = coordinate(firstRow, firstColumn);
    if (cells.has(anchor)) continue;
    const keys: string[] = [];
    let overlaps = false;
    for (let row = firstRow; row <= lastRow && !overlaps; row += 1) {
      for (let column = firstColumn; column <= lastColumn && !overlaps; column += 1) {
        const key = coordinate(row, column);
        overlaps = cells.has(key);
        keys.push(key);
      }
    }
    if (overlaps) continue;
    const merge = { original, anchor, rowSpan: lastRow - firstRow + 1, colSpan: lastColumn - firstColumn + 1 };
    for (const key of keys) cells.set(key, merge);
  }
  return cells;
}

export function spreadsheetRowStyles(worksheet: SpreadsheetPreviewGrid) {
  return new Map(worksheet.layout?.rows.map(row => [row.row, row]));
}

export function spreadsheetColumnStyles(worksheet: SpreadsheetPreviewGrid, visibleColumns: readonly number[]) {
  const columns = new Map<number, { width?: number; style?: number }>(visibleColumns.map(column => [column, {}]));
  for (const definition of worksheet.layout?.columns ?? []) {
    for (const column of visibleColumns) {
      if (column < definition.first || column > definition.last) continue;
      const previous = columns.get(column);
      columns.set(column, {
        ...(definition.width === undefined ? previous : { ...previous, width: definition.width }),
        ...(definition.style === undefined ? {} : { style: definition.style }),
      });
    }
  }
  return columns;
}

export function mergeSpreadsheetCellStyle(
  styleAt: (row: number, column: number) => SpreadsheetPreviewCellStyle | undefined,
  range: SpreadsheetPreviewRange,
  viewport: SpreadsheetPreviewRange,
): SpreadsheetPreviewCellStyle {
  const atStart = styleAt(range.firstRow, range.firstColumn);
  const atEnd = styleAt(range.lastRow, range.lastColumn);
  const atTopRight = styleAt(range.firstRow, range.lastColumn);
  const atBottomLeft = styleAt(range.lastRow, range.firstColumn);
  const borders: NonNullable<SpreadsheetPreviewCellStyle['borders']> = {};
  const top = atStart?.borders?.top ?? atTopRight?.borders?.top;
  const left = atStart?.borders?.left ?? atBottomLeft?.borders?.left;
  const bottom = atEnd?.borders?.bottom ?? atBottomLeft?.borders?.bottom ?? atStart?.borders?.bottom;
  const right = atEnd?.borders?.right ?? atTopRight?.borders?.right ?? atStart?.borders?.right;
  if (top && range.firstRow >= viewport.firstRow) borders.top = top;
  if (left && range.firstColumn >= viewport.firstColumn) borders.left = left;
  if (bottom && range.lastRow <= viewport.lastRow) borders.bottom = bottom;
  if (right && range.lastColumn <= viewport.lastColumn) borders.right = right;
  return { ...atStart, borders };
}

export function spreadsheetCellCss(style: SpreadsheetPreviewCellStyle | undefined, numeric?: boolean): CSSProperties {
  const decoration = [style?.underline && 'underline', style?.strike && 'line-through'].filter(Boolean).join(' ');
  const border = (side: 'top' | 'right' | 'bottom' | 'left') => {
    const edge = style?.borders?.[side];
    if (edge) return `${edge.width}px ${edge.line} ${edge.color}`;
    return (side === 'right' || side === 'bottom') && style?.fill ? '1px solid transparent' : undefined;
  };
  return {
    backgroundColor: style?.fill,
    color: style?.color,
    fontFamily: style?.fontFamily ? JSON.stringify(style.fontFamily) + ', sans-serif' : undefined,
    fontSize: style?.fontSize,
    fontWeight: style?.bold ? 700 : undefined,
    fontStyle: style?.italic ? 'italic' : undefined,
    textDecoration: decoration || undefined,
    textAlign: style?.horizontal ?? (numeric ? 'right' : undefined),
    verticalAlign: style?.vertical ?? 'bottom',
    borderTop: border('top'),
    borderRight: border('right'),
    borderBottom: border('bottom'),
    borderLeft: border('left'),
  };
}
