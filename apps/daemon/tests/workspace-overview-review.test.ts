import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createOverviewReviewSubmitter, OverviewReviewError } from '../src/services/workspace-overview-review.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'od-overview-review-test-'));
  return {
    root,
    submit: createOverviewReviewSubmitter(root),
    dispose: () => rm(root, { recursive: true, force: true }),
    input: {
      identity: 'operator', workspaceId: 'workspace', requestId: 'submission', uploadFormat: 'web',
      authorize: vi.fn(async () => {}),
      packageArchive: vi.fn(async () => Buffer.from('frozen overview')),
      upload: vi.fn(async (_archive: Buffer) => 'manuscript'),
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
    await expect(restarted(input)).resolves.toEqual({ manuscriptId: 'manuscript', reviewId: 'review' });
    expect(input.packageArchive).toHaveBeenCalledTimes(2);
    expect(input.upload.mock.calls).toEqual([[Buffer.from('frozen overview')], [Buffer.from('frozen overview')]]);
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
