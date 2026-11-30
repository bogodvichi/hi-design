import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import multer from 'multer';
import type { Request, RequestHandler } from 'express';
import { SKILL_UPLOAD_MAX_BYTES, SKILL_UPLOAD_MAX_MB } from '@open-design/contracts';
import { sendApiError } from '../http/api-errors.js';

interface UploadRequest extends Request {
  skillUploadTempRoot: string;
}

/** Stream uploads to the daemon's temp directory with a request-wide byte budget. */
export function createSkillCloudUpload(dataDir: string): RequestHandler {
  const totals = new WeakMap<Request, number>();
  const upload = multer({
    storage: {
      _handleFile(req, file, done) {
        const target = path.join((req as UploadRequest).skillUploadTempRoot, randomUUID());
        file.path = target;
        const output = createWriteStream(target);
        const budget = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            const total = (totals.get(req) ?? 0) + chunk.length;
            totals.set(req, total);
            callback(total > SKILL_UPLOAD_MAX_BYTES ? new multer.MulterError('LIMIT_FILE_SIZE') : null, chunk);
          },
        });
        let settled = false;
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          file.stream.unpipe(budget);
          budget.unpipe(output);
          file.stream.resume();
          output.destroy();
          output.once('close', () => {
            void rm(target, { force: true }).then(() => done(error), () => done(error));
          });
        };
        budget.once('error', fail);
        output.once('error', fail);
        file.stream.once('error', () => { budget.destroy(); output.destroy(); });
        output.once('finish', () => {
          if (settled) return;
          settled = true;
          done(null, { path: target, size: output.bytesWritten });
        });
        file.stream.pipe(budget).pipe(output);
      },
      _removeFile(_req, file, done) {
        void rm(file.path, { force: true }).then(() => done(null), done);
      },
    },
    limits: { fieldSize: 2 * 1024 * 1024 },
  }).any();
  return async (req, res, next) => {
    const parent = path.join(dataDir, 'tmp', 'skill-upload');
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(path.join(parent, 'request-'));
    (req as UploadRequest).skillUploadTempRoot = root;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      void rm(root, { recursive: true, force: true }).catch(error => console.warn('[skill-upload] temp cleanup failed', error));
    };
    res.once('finish', cleanup);
    res.once('close', cleanup);
    upload(req, res, (error: unknown) => {
      totals.delete(req);
      if (error instanceof multer.MulterError) {
        const tooLarge = error.code === 'LIMIT_FILE_SIZE';
        sendApiError(res, tooLarge ? 413 : 400, tooLarge ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
          tooLarge ? `Skill upload exceeds ${SKILL_UPLOAD_MAX_MB} MB.` : 'Skill upload form is invalid.');
        return;
      }
      next(error);
    });
  };
}
