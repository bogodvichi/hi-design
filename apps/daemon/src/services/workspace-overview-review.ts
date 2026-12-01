import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkspaceOverviewReviewBindingWrite, WorkspaceOverviewReviewResult, WorkspaceOverviewReviewUpdateResult } from '@open-design/contracts';

export class OverviewReviewError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface OverviewReviewManuscript {
  bytes: Buffer;
  filename: string;
  contentType: string;
}

interface OverviewReviewReplacement {
  manuscriptId: string;
  middleManuscriptId: string;
  previousVersion?: number;
}

export function createOverviewReviewUpdater(dataDir: string) {
  const active = new Set<string>();
  return async function update(options: {
    identity: string;
    workspaceId: string;
    requestId: string;
    reviewId: string;
    format: string;
    authorize: () => Promise<void>;
    prepare: () => Promise<OverviewReviewReplacement>;
    confirm: (replacement: OverviewReviewReplacement) => Promise<void>;
    latestManuscript: () => Promise<{ manuscriptId: string; version: number } | undefined>;
  }): Promise<WorkspaceOverviewReviewUpdateResult> {
    const { reviewId } = options;
    if (active.has(reviewId)) throw new OverviewReviewError(409, '该评审稿正在更新，请稍后重试');
    active.add(reviewId);
    const key = createHash('sha256')
      .update(JSON.stringify([options.identity, options.workspaceId, reviewId, options.requestId])).digest('hex');
    const directory = join(dataDir, 'overview-review-updates', key);
    const pendingPath = join(directory, 'confirming.json');
    const completedPath = join(directory, 'result.json');

    async function load<T>(path: string): Promise<T | undefined> {
      const value = await readFile(path, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      return value === undefined ? undefined : JSON.parse(value) as T;
    }

    async function complete(manuscriptId: string, latestVersionVerified: boolean) {
      const result = { manuscriptId, reviewId, latestVersionVerified };
      const temporary = join(directory, randomUUID());
      try {
        await writeFile(temporary, JSON.stringify(result), { flush: true });
        await rename(temporary, completedPath);
      } finally {
        await rm(temporary, { force: true });
      }
      return result;
    }

    const uncertain = () => new OverviewReviewError(409, '羽点评审稿更新结果待确认，请到原评审单核对最新版本');
    try {
      await options.authorize();
      const pending = await load<OverviewReviewReplacement & { format: string }>(pendingPath);
      if (pending && pending.format !== options.format) throw new OverviewReviewError(409, '请使用首次提交的评审类型和成果物重试');
      const result = await load<WorkspaceOverviewReviewUpdateResult>(completedPath);
      if (result) return result;
      if (pending) {
        const latest = await options.latestManuscript().catch(() => undefined);
        if (latest?.manuscriptId === pending.middleManuscriptId && latest.manuscriptId !== pending.manuscriptId) {
          return await complete(latest.manuscriptId, true);
        }
        throw uncertain();
      }

      const replacement = await options.prepare();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      try {
        // A retry must not confirm again after a lost response or daemon restart.
        await writeFile(pendingPath, JSON.stringify({ ...replacement, format: options.format }), { flag: 'wx', flush: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw uncertain();
        throw error;
      }
      try {
        await options.confirm(replacement);
      } catch (error) {
        if (error instanceof OverviewReviewError && error.status === 422) {
          await rm(pendingPath);
          throw error;
        }
        throw uncertain();
      }
      const latest = await options.latestManuscript().catch(() => undefined);
      if (latest && ((latest.manuscriptId === replacement.middleManuscriptId && latest.manuscriptId !== replacement.manuscriptId)
        || (replacement.previousVersion !== undefined && latest.version > replacement.previousVersion))) {
        return await complete(latest.manuscriptId, true);
      }
      return await complete(replacement.manuscriptId, false);
    } finally {
      active.delete(reviewId);
    }
  };
}

export function createOverviewReviewSubmitter(dataDir: string) {
  const active = new Set<string>();

  return async function submit(options: {
    identity: string;
    workspaceId: string;
    requestId: string;
    uploadFormat: string;
    legacyHtml?: boolean;
    authorize: () => Promise<void>;
    saveBinding: (binding: WorkspaceOverviewReviewBindingWrite) => Promise<void>;
    packageArchive: () => Promise<OverviewReviewManuscript>;
    upload: (archive: OverviewReviewManuscript) => Promise<string>;
    beforeCreate: () => Promise<void>;
    create: (manuscriptId: string) => Promise<{ reviewId?: string; rejection?: string }>;
    findCreated: (manuscriptId: string) => Promise<string | undefined>;
  }): Promise<WorkspaceOverviewReviewResult> {
    const key = createHash('sha256').update(JSON.stringify([options.identity, options.workspaceId, options.requestId])).digest('hex');
    if (active.has(key)) throw new OverviewReviewError(409, '这次评审正在提交，请稍后重试');
    active.add(key);
    const directory = join(dataDir, 'overview-reviews', key);
    const archivePath = join(directory, 'archive');
    const legacyArchivePath = join(directory, 'review.zip');
    const claim = join(directory, 'creating');
    async function load<T>(name: string): Promise<T | undefined> {
      try { return JSON.parse(await readFile(join(directory, name), 'utf8')) as T; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    async function save(name: string, content: string | Buffer[]) {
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
    function formatChanged() {
      return new OverviewReviewError(409, '本次提交已保存评审稿，请使用首次提交的评审类型和成果物');
    }
    async function bind(result: WorkspaceOverviewReviewResult) {
      const { mtimeMs } = await stat(join(directory, 'result.json'));
      // Replaying a confirmed submission must preserve its original ordering.
      await options.saveBinding({ uedroReviewId: result.reviewId, submittedAt: Math.floor(mtimeMs) });
      return result;
    }
    async function complete(manuscriptId: string, reviewId: string) {
      const result = { manuscriptId, reviewId };
      await save('result.json', JSON.stringify(result));
      return bind(result);
    }
    try {
      await options.authorize();
      let upload = await load<{ manuscriptId: string; format: string }>('manuscript.json');
      if (upload && upload.format !== options.uploadFormat) throw formatChanged();
      const result = await load<WorkspaceOverviewReviewResult>('result.json');
      if (result) return await bind(result);
      const reserved = await access(claim).then(() => true, error => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
      if (reserved) {
        const reviewId = upload && await options.findCreated(upload.manuscriptId).catch(() => undefined);
        if (upload && reviewId) return await complete(upload.manuscriptId, reviewId);
        throw uncertain();
      }
      if (!upload) {
        const readArchive = (path: string) => readFile(path).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        const cached = await readArchive(archivePath);
        let archive: OverviewReviewManuscript;
        if (cached) {
          const separator = cached.indexOf(10);
          const { filename, contentType, format } = JSON.parse(cached.subarray(0, separator).toString());
          if (format !== options.uploadFormat) throw formatChanged();
          archive = { filename, contentType, bytes: cached.subarray(separator + 1) };
        } else {
          const oldArchive = await readArchive(legacyArchivePath);
          if (oldArchive && !options.legacyHtml) throw formatChanged();
          archive = oldArchive
            ? { bytes: oldArchive, filename: 'overview-review.zip', contentType: 'application/zip' }
            : await options.packageArchive();
          await mkdir(directory, { recursive: true, mode: 0o700 });
          const header = JSON.stringify({ filename: archive.filename, contentType: archive.contentType, format: options.uploadFormat });
          await save('archive', [Buffer.from(header + '\n'), archive.bytes]);
        }
        upload = { manuscriptId: await options.upload(archive), format: options.uploadFormat };
        await save('manuscript.json', JSON.stringify(upload));
        await rm(archivePath, { force: true });
        await rm(legacyArchivePath, { force: true });
      }
      await options.beforeCreate();
      // Reserve the irreversible call before sending it. On a lost response or
      // process exit the reservation survives, even if there is no review ID.
      try {
        await writeFile(claim, 'true', { flag: 'wx', flush: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const completed = await load<WorkspaceOverviewReviewResult>('result.json');
        if (completed) return await bind(completed);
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
