import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createOverviewReviewSubmitter, OverviewReviewError, type OverviewReviewManuscript } from '../src/services/workspace-overview-review.js';
import type { WorkspaceOverviewReviewBindingWrite } from '@open-design/contracts';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'od-overview-review-test-'));
  return {
    root,
    submit: createOverviewReviewSubmitter(root),
    dispose: () => rm(root, { recursive: true, force: true }),
    input: {
      identity: 'operator', workspaceId: 'workspace', requestId: 'submission', uploadFormat: 'web',
      authorize: vi.fn(async () => {}),
      saveBinding: vi.fn(async (_binding: WorkspaceOverviewReviewBindingWrite) => {}),
      packageArchive: vi.fn(async () => ({
        bytes: Buffer.from('frozen overview'), filename: 'overview-review.pdf', contentType: 'application/pdf',
      })),
      upload: vi.fn(async (_archive: OverviewReviewManuscript) => 'manuscript'),
      beforeCreate: vi.fn(async () => {}),
      create: vi.fn(async (_manuscriptId: string): Promise<{ reviewId?: string; rejection?: string }> => ({ reviewId: 'review' })),
      findCreated: vi.fn(async (_manuscriptId: string): Promise<string | undefined> => undefined),
    },
  };
}

test('missing files block upload and creation, then an upload retry uses the saved archive', async () => {
  const { root, submit, dispose, input } = await fixture();
  try {
    input.packageArchive.mockRejectedValueOnce(new OverviewReviewError(422, '缺少评审文件：task/assets/font.woff2'));
    await expect(submit(input)).rejects.toThrow('task/assets/font.woff2');
    expect(input.upload).not.toHaveBeenCalled();
    expect(input.create).not.toHaveBeenCalled();

    input.upload.mockRejectedValueOnce(new Error('upload interrupted'));
    await expect(submit(input)).rejects.toThrow('upload interrupted');
    const restarted = createOverviewReviewSubmitter(root);
    await expect(restarted({ ...input, uploadFormat: 'other-format' })).rejects.toThrow('首次提交');
    await expect(restarted(input)).resolves.toEqual({ manuscriptId: 'manuscript', reviewId: 'review' });
    expect(input.packageArchive).toHaveBeenCalledTimes(2);
    expect(input.upload.mock.calls[1]).toEqual(input.upload.mock.calls[0]);
    expect(input.upload.mock.calls[1]?.[0]).toEqual({
      bytes: Buffer.from('frozen overview'), filename: 'overview-review.pdf', contentType: 'application/pdf',
    });
    await expect(restarted(input)).resolves.toEqual({ manuscriptId: 'manuscript', reviewId: 'review' });
    expect(input.create).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});

test('concurrent submission and lost create response cannot create a duplicate across daemon restarts', async () => {
  const { root, submit, dispose, input } = await fixture();
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  try {
    input.create.mockImplementationOnce(async () => {
      await promise;
      throw new Error('response lost');
    });
    const initial = submit(input);
    const outcome = expect(initial).rejects.toThrow('结果待确认');
    await expect(submit(input)).rejects.toThrow('正在提交');
    resolve();
    await outcome;
    const restarted = createOverviewReviewSubmitter(root);
    await expect(restarted(input)).rejects.toThrow('结果待确认');
    input.findCreated.mockResolvedValueOnce('existing-review');
    await expect(restarted(input)).resolves.toEqual({ manuscriptId: 'manuscript', reviewId: 'existing-review' });
    expect(input.create).toHaveBeenCalledTimes(1);
    expect(input.upload).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});

test('confirmed upstream rejection retries with the existing manuscript', async () => {
  const { submit, dispose, input } = await fixture();
  try {
    input.create.mockResolvedValueOnce({ rejection: '评审表单被拒绝' });
    await expect(submit(input)).rejects.toThrow('评审表单被拒绝');
    await expect(submit(input)).resolves.toMatchObject({ reviewId: 'review' });
    expect(input.create.mock.calls).toEqual([['manuscript'], ['manuscript']]);
    expect(input.upload).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});

test('resumes a pending HTML archive saved by an older daemon', async () => {
  const { root, submit, dispose, input } = await fixture();
  try {
    const key = createHash('sha256').update(JSON.stringify([input.identity, input.workspaceId, input.requestId])).digest('hex');
    const directory = join(root, 'overview-reviews', key);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'review.zip'), 'previous HTML ZIP');
    await expect(submit({ ...input, legacyHtml: true })).resolves.toMatchObject({ reviewId: 'review' });
    expect(input.packageArchive).not.toHaveBeenCalled();
    expect(input.upload).toHaveBeenCalledWith({
      bytes: Buffer.from('previous HTML ZIP'), filename: 'overview-review.zip', contentType: 'application/zip',
    });
  } finally { await dispose(); }
});

test('retries cloud binding with the original receipt and submission timestamp after a restart', async () => {
  const { root, submit, dispose, input } = await fixture();
  try {
    input.saveBinding.mockRejectedValueOnce(new OverviewReviewError(502, 'cloud write failed'));
    await expect(submit(input)).rejects.toThrow('cloud write failed');
    const restarted = createOverviewReviewSubmitter(root);
    await expect(restarted(input)).resolves.toMatchObject({ reviewId: 'review' });
    expect(input.saveBinding.mock.calls[1]).toEqual(input.saveBinding.mock.calls[0]);
    expect(input.create).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});
