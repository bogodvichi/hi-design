import express from 'express';
import multer from 'multer';
import JSZip from 'jszip';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  UEDRO_CREATE_REVIEW_API_PATH, UEDRO_REPLACE_MANUSCRIPT_API_PATH,
  workspaceOverviewReviewApiPath, type WorkspaceOverviewReviewUpdateRequest,
} from '@open-design/contracts';

vi.mock('../../../src/http/hik_logins/hicoo.js', () => ({
  readSsoConfigFile: () => ({ username: 'reviewer', cookies: [{ name: 'session', value: 'test' }] }),
}));
vi.mock('../../../src/http/hik_logins/session-guard.js', () => ({ ensureUedroSession: async () => [] }));

const calls: string[] = [];
const input: WorkspaceOverviewReviewUpdateRequest = {
  requestId: 'replace', reviewId: 'original', reviewType: '12', description: 'Manuscript note',
};
let denied: boolean;
let closed: boolean;
let cloudReviewId: string | null;
let rejectCloudBinding: boolean;
let loseConfirmation: boolean;
let uploadRejected: boolean;
let pageNames: string[];
let version: number;
let base: string;
let otherDevice: string;
let directory: string;
const servers: Array<ReturnType<express.Express['listen']>> = [];

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server port');
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'od-overview-update-'));
  const upstream = express();
  upstream.use(express.json());
  upstream.get('/hdw/api/workspaces/team/overview/review-binding', (_req, res) => {
    if (denied) return res.status(403).json({ error: 'ADMIN_REQUIRED' });
    return res.json({ uedroReviewId: cloudReviewId });
  });
  upstream.put('/hdw/api/workspaces/team/overview/review-binding', (req, res) => {
    if (rejectCloudBinding) return res.sendStatus(503);
    expect(req.body).toMatchObject({ uedroReviewId: 'created-review', submittedAt: expect.any(Number) });
    cloudReviewId = req.body.uedroReviewId;
    return res.sendStatus(204);
  });
  upstream.get('/hdw/api/workspaces/team/overview/review-archive', async (req, res) => {
    if (denied) return res.status(403).json({ error: 'ADMIN_REQUIRED' });
    if (req.query.access === '1') return res.sendStatus(204);
    calls.push('archive');
    expect(req.query.reviewType).toBe('12');
    const zip = new JSZip();
    for (const page of pageNames) zip.file(page, '<p>Page</p>');
    return res.set('x-od-review-type', '12').type('zip').send(await zip.generateAsync({ type: 'nodebuffer' }));
  });
  upstream.get('/uedro/web/review/v1/oneByReviewId', (req, res) => {
    expect(req.query.reviewId).toBe('original');
    res.json({ code: '0', data: { reviewId: 'original', reviewType: 12, endStatus: closed ? 3 : 0 } });
  });
  upstream.post('/uedro/web/review/v1/subProcess', (req, res) => {
    expect(req.body.reviewId).toBe('original');
    res.json({ code: '0', data: { list: [
      { manuscriptId: 'v1', version: 1 },
      { manuscriptId: version === 3 ? 'staged' : 'v2', version, carrierType: 'h5', h5Size: '375x667' },
    ] } });
  });
  upstream.post('/uedro/web/manuscript/v1/upload', multer().single('file'), async (req, res) => {
    calls.push('upload');
    expect(req.body).toMatchObject({ excelJson: '', reviewType: '12', carrierType: 'h5', h5Size: '375x667' });
    expect(Object.keys((await JSZip.loadAsync(req.file!.buffer)).files)).toEqual(['remaining.html']);
    res.json({ code: '0', data: { manuscriptId: 'uploaded', reviewType: '12' } });
  });
  upstream.post('/uedro/web/manuscript/v1/reUpload', multer().single('file'), async (req, res) => {
    calls.push('reUpload');
    expect(req.body).toMatchObject({ manuscriptId: 'v2', reviewType: '12', carrierType: 'h5', h5Size: '375x667' });
    expect(Object.keys((await JSZip.loadAsync(req.file!.buffer)).files)).toEqual(['remaining.html']);
    res.json(uploadRejected ? { code: 'invalid', msg: '上传被拒绝' } : {
      code: '0', data: { manuscriptId: 'v2', middleManuscriptId: 'staged', reviewType: 12 },
    });
  });
  upstream.post('/uedro/web/manuscript/v1/reUploadConfirm', (req, res) => {
    calls.push('reUploadConfirm');
    expect(req.body).toMatchObject({ manuscriptId: 'v2', middleManuscriptId: 'staged', description: 'Manuscript note' });
    version = 3;
    if (loseConfirmation) res.destroy();
    else res.json({ code: '0', data: null });
  });
  upstream.post('/uedro/web/review/v1/addition', (req, res) => {
    calls.push('addition');
    expect(req.body).toMatchObject({ reviewName: 'HTML review', reviewType: '12', manuscriptId: 'uploaded' });
    expect(req.body).not.toHaveProperty('overviewWorkspaceId');
    res.json({ code: '0', data: 'created-review' });
  });
  const upstreamUrl = await listen(upstream);
  vi.doMock('../../../src/http/hdw.js', () => ({ HDW_BASE: `${upstreamUrl}/hdw/api` }));
  vi.doMock('../../../src/http/hik_logins/uedro.js', () => ({
    UEDRO_BASE: upstreamUrl, UEDRO_LOGIN_URL: upstreamUrl, uedroHeaders: () => ({ 'Content-Type': 'application/json' }),
  }));
  const { registerHikUedroRoutes } = await import('../../../src/routes/hik/_routes/uedro.js');
  function startDaemon(dataDir: string) {
    const app = express();
    app.use(express.json());
    registerHikUedroRoutes(app, {
      dataDir,
      sendApiError: (res, status, code, message) => res.status(status).json({ error: { code, message } }),
    });
    return listen(app);
  }
  base = await startDaemon(join(directory, 'first-device'));
  otherDevice = await startDaemon(join(directory, 'second-device'));
});

beforeEach(() => {
  calls.length = 0;
  denied = false;
  closed = false;
  cloudReviewId = null;
  rejectCloudBinding = false;
  uploadRejected = false;
  loseConfirmation = false;
  version = 2;
  pageNames = ['remaining.html', 'removed.html'];
});

afterAll(async () => {
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  if (directory) await rm(directory, { recursive: true, force: true });
});

function replace(requestId: string, changes: Partial<WorkspaceOverviewReviewUpdateRequest> = {}) {
  return postReview(UEDRO_REPLACE_MANUSCRIPT_API_PATH, { ...input, overviewWorkspaceId: 'team', requestId, ...changes });
}

function postReview(path: string, body: Record<string, unknown>) {
  return fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function taskManuscriptForm() {
  const zip = new JSZip();
  zip.file('remaining.html', '<p>Page</p>');
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: 'application/zip' }), 'review.zip');
  form.set('reviewType', '12');
  form.set('carrierType', 'h5');
  form.set('h5Size', '375x667');
  return form;
}

it('uses the same creation endpoint and upstream payload for task and overview submissions', async () => {
  pageNames.pop();
  const bindingUrl = `${base}${workspaceOverviewReviewApiPath('team')}`;
  const review = {
    reviewName: 'HTML review', reviewType: '12', preReviewEndTime: '2026-12-03 23:59:00',
    reviewerMain: [{ name: 'Lead' }], author: [{ name: 'Author' }], coreReviewers: [{ name: 'Core' }], reviewModel: 2,
  };
  const upload = await fetch(`${base}/api/hik/uedro/uploadManuscript`, { method: 'POST', body: await taskManuscriptForm() });
  expect(upload.status).toBe(200);
  expect(await upload.json()).toEqual({ ok: true, data: { manuscriptId: 'uploaded', reviewType: '12' } });
  const task = await postReview(UEDRO_CREATE_REVIEW_API_PATH, { ...review, manuscriptId: 'uploaded' });
  expect(await task.json()).toEqual({ ok: true, data: 'created-review' });
  const empty = await fetch(bindingUrl);
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ uedroReviewId: null });

  const overviewRequest = {
    ...review, overviewWorkspaceId: 'team', requestId: 'create-overview', carrierType: 'h5', h5Size: '375x667',
  };
  rejectCloudBinding = true;
  const rejected = await postReview(UEDRO_CREATE_REVIEW_API_PATH, overviewRequest);
  expect(rejected.status).toBe(502);
  expect(await rejected.json()).toMatchObject({ msg: expect.stringContaining('云端关联保存失败') });
  expect(await (await fetch(`${otherDevice}${workspaceOverviewReviewApiPath('team')}`)).json()).toEqual({ uedroReviewId: null });
  rejectCloudBinding = false;
  const overview = await postReview(UEDRO_CREATE_REVIEW_API_PATH, overviewRequest);
  expect(overview.status).toBe(200);
  expect(await overview.json()).toEqual({ ok: true, data: { manuscriptId: 'uploaded', reviewId: 'created-review' } });
  const binding = await fetch(bindingUrl);
  expect(binding.status).toBe(200);
  expect(await binding.json()).toEqual({ uedroReviewId: 'created-review' });
  const remoteBinding = await fetch(`${otherDevice}${workspaceOverviewReviewApiPath('team')}`);
  expect(await remoteBinding.json()).toEqual({ uedroReviewId: 'created-review' });
  denied = true;
  expect((await fetch(bindingUrl)).status).toBe(403);
  expect(calls).toEqual(['upload', 'addition', 'archive', 'upload', 'addition']);
});

it('uses the same confirmation endpoint for a task manuscript already uploaded', async () => {
  const form = await taskManuscriptForm();
  form.set('manuscriptId', 'v2');
  const upload = await fetch(`${base}/api/hik/uedro/reUploadManuscript`, { method: 'POST', body: form });
  expect(upload.status).toBe(200);
  expect(await upload.json()).toEqual({ ok: true, data: { manuscriptId: 'v2', middleManuscriptId: 'staged', reviewType: 12 } });
  const response = await postReview(UEDRO_REPLACE_MANUSCRIPT_API_PATH, {
    manuscriptId: 'v2', middleManuscriptId: 'staged', description: input.description,
  });
  expect(await response.json()).toEqual({ ok: true, data: null });
  expect(calls).toEqual(['reUpload', 'reUploadConfirm']);
});

it('repackages the current overview and confirms an update on the original review once', async () => {
  pageNames.pop();
  const response = await replace('replace');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ok: true, data: { reviewId: 'original', manuscriptId: 'staged', latestVersionVerified: true },
  });
  expect((await replace('replace')).status).toBe(200);
  expect((await fetch(`${base}${workspaceOverviewReviewApiPath('team')}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })).status).toBe(200);
  expect(calls).toEqual(['archive', 'reUpload', 'reUploadConfirm']);
});

it('blocks unavailable targets before packaging and stops after a rejected upload', async () => {
  denied = true;
  expect((await replace('denied')).status).toBe(403);
  denied = false;
  closed = true;
  expect((await replace('closed')).status).toBe(409);
  closed = false;
  expect((await replace('wrong-type', { reviewType: '1' })).status).toBe(409);
  expect(calls).toEqual([]);
  uploadRejected = true;
  pageNames.pop();
  expect((await replace('rejected')).status).toBe(422);
  expect(calls).toEqual(['archive', 'reUpload']);
});

it('reconciles a lost confirmation against the new manuscript without uploading a second time', async () => {
  loseConfirmation = true;
  pageNames.pop();
  expect((await replace('lost')).status).toBe(409);
  const retry = await replace('lost');
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ data: { reviewId: 'original', manuscriptId: 'staged', latestVersionVerified: true } });
  expect(calls).toEqual(['archive', 'reUpload', 'reUploadConfirm']);
});
