import path from 'node:path';
import type {
  ProjectFilePreviewSection,
  SpreadsheetPreviewGrid,
  SpreadsheetPreviewLayout,
  SpreadsheetPreviewRange,
} from '@open-design/contracts';
import {
  formatSpreadsheetNumber,
  loadSpreadsheetXml,
  readSpreadsheetStyles,
  xmlChildren,
  type SpreadsheetXmlNodes,
} from './spreadsheet-style.js';

const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const MILLISECONDS_PER_DAY = 86_400_000;

type WorkbookReadText = (entry: string) => Promise<string>;
type WorkbookStyles = ReturnType<typeof readSpreadsheetStyles>;
type CellAddress = { row: number; column: number };

function cellAddress(ref: string | undefined): CellAddress | null {
  const match = ref?.match(/^([A-Z]{1,3})([1-9]\d{0,6})$/i);
  if (!match) return null;
  let column = 0;
  for (const letter of (match[1] ?? '').toUpperCase()) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  const row = Number(match[2]);
  return row <= MAX_ROWS && column <= MAX_COLUMNS ? { row, column } : null;
}

function cellRange(ref: string | undefined): SpreadsheetPreviewRange | null {
  const [from, to = from] = ref?.split(':') ?? [];
  const start = cellAddress(from);
  const end = cellAddress(to);
  if (!start || !end || start.row > end.row || start.column > end.column) return null;
  return { firstRow: start.row, firstColumn: start.column, lastRow: end.row, lastColumn: end.column };
}

function workbookPart(target: string): string {
  if (target.startsWith('/')) return path.posix.normalize(target).slice(1);
  return target.startsWith('xl/') ? path.posix.normalize(target) : path.posix.normalize(path.posix.join('xl', target));
}

function spreadsheetText(element: SpreadsheetXmlNodes): string {
  return xmlChildren(element, 't').text() + xmlChildren(xmlChildren(element, 'r'), 't').text();
}

function dateSerial(value: string, date1904: boolean): string {
  const timestamp = Date.parse(value.includes('T') && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value + 'Z' : value);
  if (!Number.isFinite(timestamp)) return '';
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  // The 1900 calendar reserves a serial for February 29, 1900.
  const leapDay = !date1904 && timestamp >= Date.UTC(1900, 2, 1) ? 1 : 0;
  return String((timestamp - epoch) / MILLISECONDS_PER_DAY + leapDay);
}

async function readWorkbook(fileNames: string[], readText: WorkbookReadText) {
  const [workbookXml, relsXml] = await Promise.all([
    readText('xl/workbook.xml').catch(() => ''),
    readText('xl/_rels/workbook.xml.rels').catch(() => ''),
  ]);
  const $rels = loadSpreadsheetXml(relsXml);
  const relationships = new Map<string, string>();
  let stylePath = 'xl/styles.xml';
  let themePath = 'xl/theme/theme1.xml';
  for (const node of xmlChildren(xmlChildren($rels.root(), 'Relationships'), 'Relationship').toArray()) {
    const rel = $rels(node);
    const id = rel.attr('Id');
    const target = rel.attr('Target');
    if (!target || rel.attr('TargetMode') === 'External') continue;
    const entry = workbookPart(target);
    const type = rel.attr('Type');
    if (id) relationships.set(id, entry);
    if (type?.endsWith('/styles')) stylePath = entry;
    if (type?.endsWith('/theme')) themePath = entry;
  }

  const $book = loadSpreadsheetXml(workbookXml);
  const workbook = xmlChildren($book.root(), 'workbook');
  const date1904 = ['1', 'true'].includes(xmlChildren(workbook, 'workbookPr').attr('date1904') ?? '');
  const sheets: { name: string; entry: string }[] = [];
  for (const node of xmlChildren(xmlChildren(workbook, 'sheets'), 'sheet').toArray()) {
    const sheet = $book(node);
    const id = sheet.attr('r:id') ?? Object.entries(sheet.attr() ?? {}).find(([key]) => key.endsWith(':id'))?.[1];
    const entry = id && relationships.get(id);
    if (entry) sheets.push({ name: sheet.attr('name') || 'Sheet ' + (sheets.length + 1), entry });
  }
  if (sheets.length === 0) {
    const fallback = fileNames.filter(name => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
    fallback.sort((a, b) => Number(a.match(/(\d+)\.xml$/i)?.[1]) - Number(b.match(/(\d+)\.xml$/i)?.[1]));
    fallback.forEach((entry, index) => sheets.push({ name: 'Sheet ' + (index + 1), entry }));
  }
  return { sheets, stylePath, themePath, date1904 };
}

function widthInPixels(width: string | undefined, digitWidth: number): number | undefined {
  const chars = Number(width);
  if (!Number.isFinite(chars) || chars < 0 || chars > 255) return undefined;
  return Math.max(1, Math.floor(((256 * chars + Math.floor(128 / digitWidth)) / 256) * digitWidth));
}

function heightInPixels(height: string | undefined): number | undefined {
  const points = Number(height);
  return Number.isFinite(points) && points >= 0 && points <= 409 ? Math.max(1, points * 96 / 72) : undefined;
}

function styleIndex(value: string | undefined, styles: WorkbookStyles): number | undefined {
  const index = Number(value);
  return Number.isInteger(index) && styles.formats[index] ? index : undefined;
}

function collectColumnStyles(columns: SpreadsheetPreviewLayout['columns'], usedStyles: Set<number>) {
  const result: (number | undefined)[] = [];
  const next = Uint16Array.from({ length: MAX_COLUMNS + 2 }, (_value, index) => index);
  function firstUnassigned(start: number): number {
    let column = start;
    while (next[column] !== column) {
      const successor = next[column] ?? column;
      next[column] = next[successor] ?? successor;
      column = successor;
    }
    return column;
  }
  for (let index = columns.length - 1; index >= 0; index -= 1) {
    const definition = columns[index];
    if (definition?.style === undefined) continue;
    usedStyles.add(definition.style);
    for (let column = firstUnassigned(definition.first); column <= definition.last; column = firstUnassigned(column)) {
      result[column] = definition.style;
      next[column] = column + 1;
    }
  }
  return result;
}

function extractWorksheet(
  xml: string,
  sharedStrings: string[],
  styles: WorkbookStyles,
  date1904: boolean,
): { lines: string[]; worksheet: SpreadsheetPreviewGrid } {
  const $ = loadSpreadsheetXml(xml);
  const sheet = xmlChildren($.root(), 'worksheet');
  const dimension = cellRange(xmlChildren(sheet, 'dimension').attr('ref'));
  const settings = xmlChildren(sheet, 'sheetFormatPr');
  const sheetView = xmlChildren(xmlChildren(sheet, 'sheetViews'), 'sheetView').first();
  const worksheet: SpreadsheetPreviewGrid = {
    rowCount: dimension?.lastRow ?? 1,
    columnCount: dimension?.lastColumn ?? 1,
    cells: [],
  };
  const layout: SpreadsheetPreviewLayout = {
    defaultRowHeight: heightInPixels(settings.attr('defaultRowHeight')) ?? 20,
    defaultColumnWidth: widthInPixels(settings.attr('defaultColWidth'), styles.digitWidth) ?? 64,
    showGridLines: !['0', 'false'].includes(sheetView.attr('showGridLines') ?? ''),
    rows: [],
    columns: [],
    merges: [],
    styles: {},
  };
  const usedStyles = new Set<number>([0]);
  for (const node of xmlChildren(xmlChildren(sheet, 'cols'), 'col').toArray()) {
    const col = $(node);
    const first = Number(col.attr('min'));
    const last = Number(col.attr('max'));
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > MAX_COLUMNS) continue;
    const width = widthInPixels(col.attr('width'), styles.digitWidth);
    const style = styleIndex(col.attr('style'), styles);
    if (width === undefined && style === undefined) continue;
    layout.columns.push({ first, last, ...(width === undefined ? {} : { width }), ...(style === undefined ? {} : { style }) });
  }
  // Later declarations win. The lookup visits each assigned column once
  // even when an input declares overlapping column ranges.
  const columnStyles = collectColumnStyles(layout.columns, usedStyles);
  for (const node of xmlChildren(xmlChildren(sheet, 'mergeCells'), 'mergeCell').toArray()) {
    const range = cellRange($(node).attr('ref'));
    if (!range || (range.firstRow === range.lastRow && range.firstColumn === range.lastColumn)) continue;
    worksheet.rowCount = Math.max(worksheet.rowCount, range.lastRow);
    worksheet.columnCount = Math.max(worksheet.columnCount, range.lastColumn);
    layout.merges.push(range);
  }

  const lines: string[] = [];
  let rowNumber = 0;
  const sheetData = xmlChildren(sheet, 'sheetData');
  for (const node of xmlChildren(sheetData.length ? sheetData : sheet, 'row').toArray()) {
    const row = $(node);
    const declared = Number(row.attr('r'));
    rowNumber = Number.isInteger(declared) && declared > 0 && declared <= MAX_ROWS ? declared : rowNumber + 1;
    if (rowNumber > MAX_ROWS) continue;
    worksheet.rowCount = Math.max(worksheet.rowCount, rowNumber);
    const height = heightInPixels(row.attr('ht'));
    const rowStyle = styleIndex(row.attr('s'), styles);
    if (height !== undefined || rowStyle !== undefined) {
      layout.rows.push({ row: rowNumber, ...(height === undefined ? {} : { height }), ...(rowStyle === undefined ? {} : { style: rowStyle }) });
      if (rowStyle !== undefined) usedStyles.add(rowStyle);
    }
    let column = 0;
    const values: string[] = [];
    for (const cellNode of xmlChildren(row, 'c').toArray()) {
      const cell = $(cellNode);
      const address = cellAddress(cell.attr('r'));
      const cellRow = address?.row ?? rowNumber;
      column = address?.column ?? column + 1;
      if (column > MAX_COLUMNS) continue;
      rowNumber = Math.max(rowNumber, cellRow);
      worksheet.rowCount = Math.max(worksheet.rowCount, cellRow);
      worksheet.columnCount = Math.max(worksheet.columnCount, column);
      const type = cell.attr('t');
      const cellStyle = styleIndex(cell.attr('s'), styles);
      const inheritedStyle = cellStyle ?? rowStyle ?? columnStyles[column] ?? 0;
      const raw = xmlChildren(cell, 'v').text();
      let value = raw;
      if (type === 's') value = raw.trim() ? sharedStrings[Number(raw)] ?? '' : '';
      if (type === 'inlineStr') value = spreadsheetText(xmlChildren(cell, 'is'));
      let serial = '';
      if (type === 'd') serial = dateSerial(value, date1904);
      else if (!type || type === 'n') serial = value;
      const numeric = Boolean(serial && Number.isFinite(Number(serial)));
      const display = numeric ? formatSpreadsheetNumber(serial, styles.formats[inheritedStyle], date1904, value) : value;
      if (value || cellStyle !== undefined) {
        if (cellStyle !== undefined) usedStyles.add(cellStyle);
        worksheet.cells.push({
          row: cellRow,
          column,
          value,
          ...(display !== value ? { displayValue: display } : {}),
          ...(cellStyle !== undefined ? { style: cellStyle } : {}),
          ...(numeric && styles.formats.length > 0 ? { numeric: true } : {}),
        });
      }
      if (display.trim()) values.push(display.trim());
    }
    if (values.length > 0) lines.push(values.join(' | '));
  }
  for (const index of usedStyles) {
    const format = styles.formats[index];
    if (format) layout.styles[index] = format.style;
  }
  if (styles.formats.length || layout.columns.length || layout.rows.length || layout.merges.length
    || settings.length || !layout.showGridLines) {
    worksheet.layout = layout;
  }
  return { lines, worksheet };
}

export async function previewSpreadsheet(fileNames: string[], readText: WorkbookReadText): Promise<ProjectFilePreviewSection[]> {
  const [sharedXml, workbook] = await Promise.all([readText('xl/sharedStrings.xml').catch(() => ''), readWorkbook(fileNames, readText)]);
  const $shared = loadSpreadsheetXml(sharedXml);
  const shared = xmlChildren(xmlChildren($shared.root(), 'sst'), 'si').toArray().map(node => spreadsheetText($shared(node)));
  const [styleXml, themeXml] = await Promise.all([
    readText(workbook.stylePath).catch(() => ''),
    readText(workbook.themePath).catch(() => ''),
  ]);
  const styles = readSpreadsheetStyles(styleXml, themeXml);
  const sections: ProjectFilePreviewSection[] = [];
  for (const sheet of workbook.sheets) {
    const xml = await readText(sheet.entry).catch(() => '');
    const { lines, worksheet } = extractWorksheet(xml, shared, styles, workbook.date1904);
    sections.push({
      title: sheet.name,
      lines: lines.length ? lines : ['No readable cell values found.'],
      ...(xml ? { worksheet } : {}),
    });
  }
  return sections.length ? sections : [{ title: 'Spreadsheet', lines: ['No readable sheets found.'] }];
}
