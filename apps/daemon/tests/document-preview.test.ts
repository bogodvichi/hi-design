import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildDocumentPreview } from '../src/document-preview.js';

describe('Excel document preview', () => {
  it.each(['', 'x:'])('preserves worksheet coordinates and empty space with XML prefix %j', async (prefix) => {
    const zip = new JSZip();
    const spreadsheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const namespace = prefix ? `xmlns:x="${spreadsheetNamespace}"` : `xmlns="${spreadsheetNamespace}"`;
    zip.file('xl/workbook.xml', `
      <${prefix}workbook ${namespace} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <${prefix}sheets>
          <${prefix}sheet name="月度汇总" sheetId="1" r:id="rId1"/>
          <${prefix}sheet name="使用明细" sheetId="2" r:id="rId2"/>
        </${prefix}sheets>
      </${prefix}workbook>
    `);
    zip.file('xl/_rels/workbook.xml.rels', `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="worksheets/sheet2.xml"/>
        <Relationship Id="rId2" Target="/xl/worksheets/sheet1.xml"/>
      </Relationships>
    `);
    zip.file('xl/sharedStrings.xml', `
      <${prefix}sst ${namespace}>
        <${prefix}si/>
        <${prefix}si><${prefix}t>平台</${prefix}t></${prefix}si>
      </${prefix}sst>
    `);
    zip.file('xl/worksheets/sheet2.xml', `
      <${prefix}worksheet ${namespace}>
        <${prefix}dimension ref="B2:G7"/>
        <${prefix}sheetData>
          <${prefix}row r="2">
            <${prefix}c r="A2"/>
            <${prefix}c r="B2" t="s"><${prefix}v>1</${prefix}v></${prefix}c>
            <${prefix}c r="E2" t="inlineStr"><${prefix}is><${prefix}t>次数</${prefix}t></${prefix}is></${prefix}c>
          </${prefix}row>
          <${prefix}row r="5">
            <${prefix}c r="C5"><${prefix}v>0</${prefix}v></${prefix}c>
          </${prefix}row>
        </${prefix}sheetData>
      </${prefix}worksheet>
    `);
    zip.file('xl/worksheets/sheet1.xml', `
      <${prefix}worksheet ${namespace}>
        <${prefix}sheetData>
          <${prefix}row>
            <${prefix}c t="str"><${prefix}v>日期</${prefix}v></${prefix}c>
            <${prefix}c r="AA1"/>
          </${prefix}row>
          <${prefix}row r="4"/>
        </${prefix}sheetData>
      </${prefix}worksheet>
    `);

    const preview = await buildDocumentPreview({
      name: '台账.xlsx',
      buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    });

    expect(preview.sections).toEqual([
      {
        title: '月度汇总',
        lines: ['平台 | 次数', '0'],
        worksheet: {
          rowCount: 7,
          columnCount: 7,
          cells: [
            { row: 2, column: 2, value: '平台' },
            { row: 2, column: 5, value: '次数' },
            { row: 5, column: 3, value: '0' },
          ],
        },
      },
      {
        title: '使用明细',
        lines: ['日期'],
        worksheet: { rowCount: 4, columnCount: 27, cells: [{ row: 1, column: 1, value: '日期' }] },
      },
    ]);
  });

  it('retains date formatting, authored geometry, merge ranges and cell paint', async () => {
    const zip = new JSZip();
    zip.file('xl/workbook.xml', '<workbook><workbookPr date1904="1"/></workbook>');
    zip.file('xl/styles.xml', `
      <styleSheet>
        <numFmts><numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;mm&quot;月&quot;dd&quot;日&quot;"/></numFmts>
        <fonts><font/><font><b/><color rgb="FF203B50"/></font></fonts>
        <fills><fill/><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills>
        <borders><border/><border><bottom style="thin"><color rgb="FFC6D3DE"/></bottom></border></borders>
        <cellXfs><xf/><xf numFmtId="164" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs>
      </styleSheet>
    `);
    zip.file('xl/theme/theme1.xml', '<a:theme xmlns:a="urn:theme"><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="0000FF"/></a:accent1></a:clrScheme></a:themeElements></a:theme>');
    zip.file('xl/worksheets/sheet1.xml', `
      <worksheet>
        <sheetViews><sheetView showGridLines="0"/></sheetViews>
        <sheetFormatPr defaultRowHeight="15"/>
        <cols><col min="2" max="3" width="14" style="1"/></cols>
        <sheetData>
          <row r="2" ht="24"><c r="A2" t="d" s="1"><v>1904-01-03T00:00:00</v></c><c r="B2"><v>1</v></c><c r="C2" s="1"/></row>
        </sheetData>
        <mergeCells><mergeCell ref="B2:D3"/></mergeCells>
      </worksheet>
    `);
    const preview = await buildDocumentPreview({
      name: 'styled.xlsx',
      buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    });

    expect(preview.sections[0]).toMatchObject({
      lines: ['1904年01月03日 | 1904年01月02日'],
      worksheet: {
        rowCount: 3,
        columnCount: 4,
        cells: [
          { row: 2, column: 1, value: '1904-01-03T00:00:00', displayValue: '1904年01月03日', style: 1, numeric: true },
          { row: 2, column: 2, value: '1', displayValue: '1904年01月02日', numeric: true },
          { row: 2, column: 3, value: '', style: 1 },
        ],
        layout: {
          defaultRowHeight: 20,
          showGridLines: false,
          rows: [{ row: 2, height: 32 }],
          columns: [{ first: 2, last: 3, width: 98, style: 1 }],
          merges: [{ firstRow: 2, firstColumn: 2, lastRow: 3, lastColumn: 4 }],
          styles: { 1: { color: '#203B50', fill: '#8080FF', bold: true, horizontal: 'center', wrap: true, borders: {
            bottom: { color: '#C6D3DE', width: 1, line: 'solid' },
          } } },
        },
      },
    });
  });
});
