import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkspaceOverviewReviewResult } from '@open-design/contracts';

export class OverviewReviewError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createOverviewReviewSubmitter(dataDir: string) {
  const active = new Set<string>();

  return async function submit(options: {
    identity: string;
    workspaceId: string;
    requestId: string;
    uploadFormat: string;
    authorize: () => Promise<void>;
    packageArchive: () => Promise<Buffer>;
    upload: (archive: Buffer) => Promise<string>;
    beforeCreate: () => Promise<void>;
    create: (manuscriptId: string) => Promise<{ reviewId?: string; rejection?: string }>;
    findCreated: (manuscriptId: string) => Promise<string | undefined>;
  }): Promise<WorkspaceOverviewReviewResult> {
    const key = createHash('sha256').update(JSON.stringify([options.identity, options.workspaceId, options.requestId])).digest('hex');
    if (active.has(key)) throw new OverviewReviewError(409, '这次评审正在提交，请稍后重试');
    active.add(key);
    const directory = join(dataDir, 'overview-reviews', key);
    const archivePath = join(directory, 'review.zip');
    const claim = join(directory, 'creating');
    async function load<T>(name: string): Promise<T | undefined> {
      try { return JSON.parse(await readFile(join(directory, name), 'utf8')) as T; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    async function save(name: string, content: string | Buffer) {
      const temporary = join(directory, randomUUID());
      try {
        await writeFile(temporary, content, { flush: true });
        await rename(temporary, join(directory, name));
      } finally {
        await rm(temporary, { force: true });
      }
    }
    function uncertain() {
      return new OverviewReviewError(409, '羽点评审结果待确认。请到羽点核对评审记录，重试会保留本次提交');
    }
    async function complete(manuscriptId: string, reviewId: string) {
      const result = { manuscriptId, reviewId };
      await save('result.json', JSON.stringify(result));
      return result;
    }
    try {
      await options.authorize();
      const result = await load<WorkspaceOverviewReviewResult>('result.json');
      if (result) return result;
      let upload = await load<{ manuscriptId: string; format: string }>('manuscript.json');
      const reserved = await access(claim).then(() => true, error => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
      if (reserved) {
        const reviewId = upload && await options.findCreated(upload.manuscriptId).catch(() => undefined);
        if (upload && reviewId) return await complete(upload.manuscriptId, reviewId);
        throw uncertain();
      }
      if (upload && upload.format !== options.uploadFormat) {
        throw new OverviewReviewError(409, '评审稿已上传，请使用首次上传时的评审稿类型和尺寸');
      }
      if (!upload) {
        const archive = await readFile(archivePath).catch(async error => {
          if (error.code !== 'ENOENT') throw error;
          const buffer = await options.packageArchive();
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await save('review.zip', buffer);
          return buffer;
        });
        upload = { manuscriptId: await options.upload(archive), format: options.uploadFormat };
        await save('manuscript.json', JSON.stringify(upload));
        await rm(archivePath, { force: true });
      }
      await options.beforeCreate();
      // Reserve the irreversible call before sending it. On a lost response or
      // process exit the reservation survives, even if there is no review ID.
      try {
        await writeFile(claim, 'true', { flag: 'wx', flush: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const completed = await load<WorkspaceOverviewReviewResult>('result.json');
        if (completed) return completed;
        throw uncertain();
      }
      try {
        const created = await options.create(upload.manuscriptId);
        if (created.reviewId) {
          return await complete(upload.manuscriptId, created.reviewId);
        }
        if (created.rejection) {
          await rm(claim);
          throw new OverviewReviewError(422, created.rejection);
        }
      } catch (error) {
        if (error instanceof OverviewReviewError) throw error;
      }
      throw uncertain();
    } finally {
      active.delete(key);
    }
  };
}
