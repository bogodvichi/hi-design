import type http from 'node:http';
import { request } from 'node:http';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSkillCloudUpload } from '../../src/skills/cloud-upload-middleware.js';

describe('Skill multipart upload budget', () => {
  let server: http.Server;
  let url: string;
  let dataDir: string;
  let uploadDir: string;
  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'skill-upload-test-'));
    uploadDir = path.join(dataDir, 'tmp', 'skill-upload');
    const app = express();
    app.post('/upload', createSkillCloudUpload(dataDir), async (req, res) => {
      const files = req.files as Express.Multer.File[];
      for (const file of files) expect((await stat(file.path)).size).toBe(file.size);
      expect(files.every(file => file.buffer === undefined)).toBe(true);
      res.json({ files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) });
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/upload`;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });
  afterEach(async () => {
    await expect.poll(() => readdir(uploadDir)).toEqual([]);
  });

  function sendMegabytes(sizes: number[]) {
    const boundary = 'skill-budget-test';
    const chunk = Buffer.alloc(1024 * 1024);
    const body = Readable.from((function* () {
      for (const [index, megabytes] of sizes.entries()) {
        yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${index}.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
        for (let i = 0; i < megabytes; i++) yield chunk;
        yield Buffer.from('\r\n');
      }
      yield Buffer.from(`--${boundary}--\r\n`);
    })());
    return fetch(url, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body, duplex: 'half' } as unknown as RequestInit);
  }

  it('receives a folder with more than 500 files without dropping entries', async () => {
    const form = new FormData();
    for (let i = 0; i < 601; i++) form.append('files', new Blob(['x']), `${i}.md`);
    const response = await fetch(url, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ files: 601, bytes: 601 });
  });

  it('accepts exactly 500 MB of file data without buffering it in memory', async () => {
    const response = await sendMegabytes([500]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ files: 1, bytes: 500 * 1024 * 1024 });
  });

  it('rejects the combined size of individually valid files with readable JSON and recovers', async () => {
    const response = await sendMegabytes([260, 260]);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Skill upload exceeds 500 MB.' } });
    const retry = new FormData();
    retry.append('files', new Blob(['skill']), 'SKILL.md');
    const recovered = await fetch(url, { method: 'POST', body: retry });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({ files: 1, bytes: 5 });
  });

  it('cleans up partial files when the client disconnects', async () => {
    const pending = request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=aborted-upload' } });
    pending.on('error', () => {});
    pending.write('--aborted-upload\r\nContent-Disposition: form-data; name="files"; filename="partial.bin"\r\n\r\n');
    pending.write(Buffer.alloc(1024 * 1024));
    await expect.poll(async () => {
      const roots = await readdir(uploadDir);
      return roots[0] ? (await readdir(path.join(uploadDir, roots[0]))).length : 0;
    }).toBeGreaterThan(0);
    pending.destroy();
    await new Promise<void>(resolve => pending.once('close', resolve));
  });
});
