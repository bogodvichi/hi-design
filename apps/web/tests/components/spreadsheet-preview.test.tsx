// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SpreadsheetPreview, SpreadsheetWorkbookPreview } from '../../src/components/SpreadsheetPreview';
import { I18nProvider } from '../../src/i18n';

afterEach(cleanup);

it('switches worksheets by click and keyboard while keeping one visible grid', () => {
  render(
    <I18nProvider initial="en">
      <SpreadsheetWorkbookPreview title="Workbook" sheets={[
        { title: 'Summary', lines: [], worksheet: { rowCount: 2, columnCount: 2, cells: [{ row: 2, column: 2, value: 'Total' }] } },
        { title: 'Details', lines: [], worksheet: { rowCount: 1, columnCount: 1, cells: [{ row: 1, column: 1, value: 'Record' }] } },
      ]} />
    </I18nProvider>,
  );

  const summary = screen.getByRole('tab', { name: 'Summary' });
  const details = screen.getByRole('tab', { name: 'Details' });
  expect(summary.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('cell', { name: 'Total' })).toBeTruthy();
  fireEvent.click(details);
  expect(details.getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('cell', { name: 'Total' })).toBeNull();
  expect(screen.getByRole('cell', { name: 'Record' })).toBeTruthy();
  fireEvent.keyDown(details, { key: 'Home' });
  expect(summary.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(summary);
});

it('renders sparse worksheets with their original row and column headers', () => {
  const { container } = render(
    <I18nProvider initial="en">
      <SpreadsheetPreview title="Sheet 1" worksheet={{
        rowCount: 3,
        columnCount: 4,
        cells: [{ row: 2, column: 3, value: 'Platform' }, { row: 3, column: 4, value: '0' }],
      }} />
    </I18nProvider>,
  );

  const table = container.querySelector('table[aria-label="Sheet 1"]') as HTMLTableElement;
  const row = (index: number) => Array.from(table.rows[index]!.cells, cell => cell.textContent);
  expect(row(0)).toEqual(['', 'A', 'B', 'C', 'D']);
  expect(row(1)).toEqual(['1', '', '', '', '']);
  expect(row(2)).toEqual(['2', '', '', 'Platform', '']);
  expect(row(3)).toEqual(['3', '', '', '', '0']);
});

it('keeps absolute coordinates when showing the next column range', () => {
  render(
    <I18nProvider initial="en">
      <SpreadsheetPreview title="Wide sheet" worksheet={{
        rowCount: 2,
        columnCount: 27,
        cells: [{ row: 2, column: 27, value: 'End' }],
      }} />
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Next columns' }));

  expect(screen.getByRole('columnheader', { name: 'AA' })).toBeTruthy();
  expect(screen.getByRole('cell', { name: 'End' }).closest('tr')?.cells[0]?.textContent).toBe('2');
});

it('keeps blank rows and absolute row numbers on later pages', () => {
  render(
    <I18nProvider initial="en">
      <SpreadsheetPreview title="Tall sheet" worksheet={{
        rowCount: 102,
        columnCount: 1,
        cells: [{ row: 102, column: 1, value: 'End' }],
      }} />
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Next rows' }));

  const table = screen.getByRole<HTMLTableElement>('table', { name: 'Tall sheet' });
  expect(Array.from(table.rows[1]!.cells, cell => cell.textContent)).toEqual(['101', '']);
  expect(Array.from(table.rows[2]!.cells, cell => cell.textContent)).toEqual(['102', 'End']);
});

it('applies workbook styles and clips a merged area at column page boundaries', () => {
  render(
    <I18nProvider initial="en">
      <SpreadsheetPreview title="Styled sheet" worksheet={{
        rowCount: 2,
        columnCount: 28,
        cells: [{ row: 1, column: 1, value: '46023', displayValue: '2026年01月', style: 1 }],
        layout: {
          defaultRowHeight: 20, defaultColumnWidth: 64, showGridLines: true,
          columns: [{ first: 1, last: 1, width: 82 }],
          rows: [{ row: 1, height: 38 }],
          merges: [{ firstRow: 1, firstColumn: 1, lastRow: 2, lastColumn: 28 }],
          styles: { 1: { fill: '#FFF8E8', color: '#233B50', bold: true, borders: {
            bottom: { color: '#C6D3DE', line: 'solid', width: 1 },
          } } },
        },
      }} />
    </I18nProvider>,
  );

  const table = screen.getByRole<HTMLTableElement>('table', { name: 'Styled sheet' });
  const cell = screen.getByRole<HTMLTableCellElement>('cell', { name: '2026年01月' });
  expect([cell.colSpan, cell.rowSpan]).toEqual([26, 2]);
  expect(cell.style.backgroundColor).toBe('rgb(255, 248, 232)');
  expect(cell.style.color).toBe('rgb(35, 59, 80)');
  expect(cell.style.borderBottom).toBe('1px solid rgb(198, 211, 222)');
  expect(table.querySelectorAll('col')[1]?.style.width).toBe('82px');
  expect(table.tBodies[0]?.rows[0]?.style.height).toBe('38px');

  fireEvent.click(screen.getByRole('button', { name: 'Next columns' }));
  expect(screen.queryByText('2026年01月')).toBeNull();
  expect(table.tBodies[0]?.rows[0]?.cells[1]?.colSpan).toBe(2);
  expect(table.tBodies[0]?.rows[1]?.cells.length).toBe(1);
});

it('lets unwrapped text span empty neighbors while retaining the cell grid', () => {
  render(
    <I18nProvider initial="en">
      <SpreadsheetPreview title="Notes" worksheet={{
        rowCount: 1,
        columnCount: 4,
        cells: [{ row: 1, column: 1, value: 'A long worksheet heading' }, { row: 1, column: 3, value: 'Occupied' }],
        layout: { defaultRowHeight: 20, defaultColumnWidth: 64, showGridLines: true, columns: [], rows: [], merges: [], styles: {} },
      }} />
    </I18nProvider>,
  );

  expect(screen.getByText('A long worksheet heading').style.width).toBe('128px');
  expect(screen.getByRole<HTMLTableElement>('table').tBodies[0]?.rows[0]?.cells.length).toBe(5);
});
