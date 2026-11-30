import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import type { Context } from 'egg';
import { readWorkspaceLibraryBatch } from '../../../../app/utils/workspace-library.ts';

const require = createRequire(import.meta.url);
const extension = require('egg-multipart/app/extend/context.js');
async function context(form: FormData) {
  const request = new Request('http://localhost/upload', { method: 'POST', body: form });
  const req = Readable.from(Buffer.from(await request.arrayBuffer()));
  Object.assign(req, { headers: { 'content-type': request.headers.get('content-type') } });
  const ctx = { req, request: {}, is: () => true, app: { config: { multipartParseOptions: {
    limits: { files: 10, fileSize: 50 }, checkFile: () => new Error('Image-only default must be overridden'),
  } } }, multipart: extension.multipart };
  return ctx as unknown as Context;
}
test('real Egg multipart parser accepts 25 arbitrary file formats and preserves original bytes', async () => {
  const form = new FormData();
  const operations = Array.from({ length: 25 }, (_, i) => ({ action: 'create', id: `file-${i}`, kind: 'file', name: `${i}.docx`, parentId: null, fileKey: `file-${i}` }));
  for (const op of operations) form.append(op.fileKey, new File([`original-${op.id}`], op.name));
  form.append('operations', JSON.stringify(operations));
  const parsed = await readWorkspaceLibraryBatch(await context(form));
  assert.deepEqual(parsed.operations, operations);
  assert.equal(parsed.files.size, 25);
  assert.equal(parsed.files.get('file-24')?.bytes.toString(), 'original-file-24');
});
test('malformed multipart operations are a client error, not an unavailable backend', async () => {
  const form = new FormData(); form.append('operations', '{');
  await assert.rejects(() => context(form).then(readWorkspaceLibraryBatch), { code: 'INVALID_REQUEST' });
});
test('duplicate file fields are rejected instead of silently overwriting bytes', async () => {
  const form = new FormData(); form.append('file', new File(['one'], 'one.md')); form.append('file', new File(['two'], 'two.md'));
  await assert.rejects(() => context(form).then(readWorkspaceLibraryBatch), { code: 'INVALID_REQUEST' });
});
