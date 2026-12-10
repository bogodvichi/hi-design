import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, FilterChip } from '@open-design/components';
import type { ProjectFilePreviewSection, SpreadsheetPreviewGrid } from '@open-design/contracts';
import { useT } from '../i18n';
import { Icon } from './Icon';
import {
  coordinate, mergeSpreadsheetCellStyle, spreadsheetCellCss, spreadsheetColumnStyles,
  spreadsheetRowStyles, visibleSpreadsheetMerges,
} from './spreadsheet-preview-layout';
import styles from './SpreadsheetPreview.module.css';

const ROWS_PER_PAGE = 100;
const COLUMNS_PER_PAGE = 26;

function columnLabel(column: number): string {
  let label = '';
  for (let index = column; index > 0; index = Math.floor((index - 1) / 26)) {
    label = String.fromCharCode(65 + (index - 1) % 26) + label;
  }
  return label;
}

export function SpreadsheetWorkbookPreview({ title, sheets }: { title: string; sheets: ProjectFilePreviewSection[] }) {
  const t = useT();
  const id = useId();
  const [sheetIndex, setSheetIndex] = useState(0);
  const active = Math.min(sheetIndex, sheets.length - 1);

  function moveSheet(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index + sheets.length - 1) % sheets.length; break;
      case 'ArrowRight': next = (index + 1) % sheets.length; break;
      case 'Home': next = 0; break;
      case 'End': next = sheets.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setSheetIndex(next);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div className={styles.workbook} role="region" aria-label={title}>
      {sheets.map((sheet, index) => (
        <div
          key={index}
          id={`${id}-sheet-${index}`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${index}`}
          hidden={active !== index}
          className={styles.sheetPanel}
        >
          {active === index && (sheet.worksheet ? (
            <SpreadsheetPreview title={sheet.title} worksheet={sheet.worksheet} />
          ) : (
            <div className={styles.sheetText}>{sheet.lines.join('\n')}</div>
          ))}
        </div>
      ))}
      {sheets.length > 0 && <div className={styles.sheetBar} role="tablist" aria-label={t('fileViewer.spreadsheetSheets')}>
        {sheets.map((sheet, index) => (
          <FilterChip
            key={index}
            size="compact"
            id={`${id}-tab-${index}`}
            role="tab"
            aria-controls={`${id}-sheet-${index}`}
            aria-selected={active === index}
            selected={active === index}
            tabIndex={active === index ? 0 : -1}
            title={sheet.title}
            onClick={() => setSheetIndex(index)}
            onKeyDown={(event) => moveSheet(event, index)}
          >
            {sheet.title}
          </FilterChip>
        ))}
      </div>}
    </div>
  );
}

export function SpreadsheetPreview({ title, worksheet }: { title: string; worksheet: SpreadsheetPreviewGrid }) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const [rowPage, setRowPage] = useState(0);
  const [columnPage, setColumnPage] = useState(0);
  const { cells, rowCount, columnCount, layout } = worksheet;
  const rowStart = Math.min(rowPage, Math.ceil(rowCount / ROWS_PER_PAGE) - 1) * ROWS_PER_PAGE + 1;
  const columnStart = Math.min(columnPage, Math.ceil(columnCount / COLUMNS_PER_PAGE) - 1) * COLUMNS_PER_PAGE + 1;
  const rowEnd = Math.min(rowStart + ROWS_PER_PAGE - 1, rowCount);
  const columnEnd = Math.min(columnStart + COLUMNS_PER_PAGE - 1, columnCount);
  const rows = Array.from({ length: rowEnd - rowStart + 1 }, (_, index) => rowStart + index);
  const columns = Array.from({ length: columnEnd - columnStart + 1 }, (_, index) => columnStart + index);
  const values = useMemo(() => new Map(cells.map(cell => [coordinate(cell.row, cell.column), cell])), [cells]);
  const rowStyles = useMemo(() => spreadsheetRowStyles(worksheet), [worksheet]);
  const columnStyles = spreadsheetColumnStyles(worksheet, columns);
  const viewport = { firstRow: rowStart, lastRow: rowEnd, firstColumn: columnStart, lastColumn: columnEnd };
  const merged = visibleSpreadsheetMerges(layout?.merges ?? [], viewport);
  const columnWidths = columns.map(column => columnStyles.get(column)?.width ?? layout?.defaultColumnWidth ?? 64);

  function styleAt(row: number, column: number) {
    const definitions = columnStyles.has(column) ? columnStyles : spreadsheetColumnStyles(worksheet, [column]);
    const explicitColumn = definitions.get(column)?.style;
    const index = values.get(coordinate(row, column))?.style ?? rowStyles.get(row)?.style ?? explicitColumn ?? 0;
    return layout?.styles[index];
  }

  function rowHeight(row: number): number {
    return rowStyles.get(row)?.height ?? layout?.defaultRowHeight ?? 20;
  }

  function renderCell(row: number, column: number) {
    const key = coordinate(row, column);
    const merge = merged.get(key);
    if (merge && merge.anchor !== key) return null;
    const original = merge?.original;
    const value = values.get(original ? coordinate(original.firstRow, original.firstColumn) : key);
    if (!layout) return <td key={column}>{value?.value}</td>;
    const style = original ? mergeSpreadsheetCellStyle(styleAt, original, viewport) : styleAt(row, column);
    const displayed = !original || (row === original.firstRow && column === original.firstColumn)
      ? value?.displayValue ?? value?.value : undefined;
    const height = merge ? rows.slice(row - rowStart, row - rowStart + merge.rowSpan)
      .reduce((sum, index) => sum + rowHeight(index), 0) : rowHeight(row);
    const maxHeight = Math.max(0, height - (style?.borders?.top?.width ?? 0) - (style?.borders?.bottom?.width ?? 1));
    let overflowWidth: number | undefined;
    if (displayed && !merge && !value?.numeric && !style?.wrap && (!style?.horizontal || style.horizontal === 'left')) {
      // Unwrapped, left-aligned text can extend into empty cells without changing their widths.
      let nextColumn = column + 1;
      for (; nextColumn <= columnEnd; nextColumn += 1) {
        const next = coordinate(row, nextColumn);
        if (merged.has(next) || values.get(next)?.value) break;
      }
      if (nextColumn > column + 1) {
        overflowWidth = columnWidths.slice(column - columnStart, nextColumn - columnStart)
          .reduce((sum, width) => sum + width, 0);
      }
    }
    return (
      <td key={column} rowSpan={merge?.rowSpan} colSpan={merge?.colSpan} style={spreadsheetCellCss(style, value?.numeric)}>
        <div
          className={styles.formattedValue}
          data-wrap={style?.wrap || undefined}
          data-spill={overflowWidth !== undefined || undefined}
          style={{ maxHeight, width: overflowWidth }}
          title={displayed}
        >{displayed}</div>
      </td>
    );
  }

  function moveRows(offset: number) {
    setRowPage(Math.floor((rowStart - 1) / ROWS_PER_PAGE) + offset);
    if (scroller.current) scroller.current.scrollTop = 0;
  }

  function moveColumns(offset: number) {
    setColumnPage(Math.floor((columnStart - 1) / COLUMNS_PER_PAGE) + offset);
    if (scroller.current) scroller.current.scrollLeft = 0;
  }

  return (
    <>
      {(rowCount > ROWS_PER_PAGE || columnCount > COLUMNS_PER_PAGE) && (
        <div className={styles.paging}>
          {rowCount > ROWS_PER_PAGE && (
            <div className={styles.pageControl}>
              <Button size="icon" variant="ghost" aria-label={t('fileViewer.spreadsheetPreviousRows')} disabled={rowStart === 1} onClick={() => moveRows(-1)}>
                <Icon name="chevron-left" size={16} aria-hidden />
              </Button>
              <span aria-live="polite">{t('fileViewer.spreadsheetRowRange', { start: String(rowStart), end: String(rowEnd), total: String(rowCount) })}</span>
              <Button size="icon" variant="ghost" aria-label={t('fileViewer.spreadsheetNextRows')} disabled={rowEnd === rowCount} onClick={() => moveRows(1)}>
                <Icon name="chevron-right" size={16} aria-hidden />
              </Button>
            </div>
          )}
          {columnCount > COLUMNS_PER_PAGE && (
            <div className={styles.pageControl}>
              <Button size="icon" variant="ghost" aria-label={t('fileViewer.spreadsheetPreviousColumns')} disabled={columnStart === 1} onClick={() => moveColumns(-1)}>
                <Icon name="chevron-left" size={16} aria-hidden />
              </Button>
              <span aria-live="polite">{t('fileViewer.spreadsheetColumnRange', { start: columnLabel(columnStart), end: columnLabel(columnEnd), total: String(columnCount) })}</span>
              <Button size="icon" variant="ghost" aria-label={t('fileViewer.spreadsheetNextColumns')} disabled={columnEnd === columnCount} onClick={() => moveColumns(1)}>
                <Icon name="chevron-right" size={16} aria-hidden />
              </Button>
            </div>
          )}
        </div>
      )}
      <div className={styles.scroller} ref={scroller} role="region" aria-label={title} tabIndex={0}>
        <table
          className={styles.grid}
          aria-label={title}
          data-formatted={layout !== undefined || undefined}
          data-hide-grid={layout?.showGridLines === false || undefined}
          style={layout ? { width: 42 + columnWidths.reduce((sum, width) => sum + width, 0) } : undefined}
        >
          {layout && <colgroup><col style={{ width: 42 }} />{columnWidths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>}
          <thead>
            <tr>
              <td className={styles.corner} />
              {columns.map((column) => <th key={column} scope="col">{columnLabel(column)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row} style={layout ? { height: rowHeight(row) } : undefined}>
                <th scope="row">{layout ? <div className={styles.formattedRowLabel} style={{ maxHeight: rowHeight(row) - 1 }}>{row}</div> : row}</th>
                {columns.map(column => renderCell(row, column))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
