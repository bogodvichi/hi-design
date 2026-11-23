import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractWorkspaceLibraryText } from '../../../../app/utils/workspace-library-text.ts';
const require = createRequire(import.meta.url);
const JSZip = require('jszip');

test('indexes UTF-8 text without changing the downloadable bytes', async () => {
  const source = Buffer.from('项目结论\r\n确认交付');
  assert.deepEqual(await extractWorkspaceLibraryText('记录.md', source), { text: source.toString(), indexStatus: 'ready' });
});

for (const [name, entry] of [['review.docx', 'word/document.xml'], ['review.pptx', 'ppt/slides/slide1.xml'], ['review.xlsx', 'xl/sharedStrings.xml']]) {
  test(`extracts searchable text from ${name}`, async () => {
    const zip = new JSZip();
    zip.file(entry, '<root><t>Design &amp; review &#x4E2D;&#25991;</t></root>');
    const index = await extractWorkspaceLibraryText(name!, await zip.generateAsync({ type: 'nodebuffer' }));
    assert.equal(index.indexStatus, 'ready');
    assert.match(index.text!, /Design & review 中文/);
  });
}

test('extracts a real PDF without relying on a locally installed converter', async () => {
  const stream = 'BT /F1 16 Tf 40 100 Td (Confirmed conclusion) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const index = await extractWorkspaceLibraryText('review.pdf', Buffer.from(pdf));
  assert.equal(index.indexStatus, 'ready');
  assert.match(index.text!, /Confirmed conclusion/);
});

test('unreadable attachments retain an explicit failed index state instead of a false successful extraction', async () => {
  assert.deepEqual(await extractWorkspaceLibraryText('broken.docx', Buffer.from('not an archive')), { indexStatus: 'failed' });
  assert.deepEqual(await extractWorkspaceLibraryText('assets.zip', Buffer.from('download only')), { indexStatus: 'unsupported' });
});
