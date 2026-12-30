import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL } from '@open-design/contracts';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  closeDatabase, getConversation, getProject, insertConversation, insertProject,
  listMessages, openDatabase, upsertMessage,
} from '../../src/db.js';
import { registerProjectConversationRoutes } from '../../src/routes/project/conversations.js';
import { ModelConnectionStore } from '../../src/storage/model-connections.js';

const suggestions = ['补充门禁离线告警规则', '设计门禁告警详情页', '编写门禁告警验收用例'];
const request = globalThis.fetch;
const model = vi.fn<typeof fetch>();
const account = { load: vi.fn() };
let root: string;
let db: ReturnType<typeof openDatabase>;
let server: Server;
let url: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'od-chat-suggestions-'));
  db = openDatabase(root, { dataDir: root });
  insertProject(db, { id: 'task', name: '园区门禁', createdAt: 1, updatedAt: 1 });
  insertConversation(db, { id: 'chat', projectId: 'task', createdAt: 1, updatedAt: 1 });
  upsertMessage(db, 'chat', { id: 'user', role: 'user', content: '梳理门禁告警需求', createdAt: 1 });
  upsertMessage(db, 'chat', { id: 'answer', role: 'assistant', content: '已完成需求分析', createdAt: 2, runStatus: 'succeeded' });
  const app = express();
  app.use(express.json());
  registerProjectConversationRoutes(app, {
    db, paths: { RUNTIME_DATA_DIR: root }, http: {
      sendApiError: (res: express.Response, status: number) => res.sendStatus(status),
    },
    projectStore: { getProject }, conversations: { getConversation }, ids: {}, agents: {}, appConfig: {},
    authorizeProjectRequest: async (_req: express.Request, res: express.Response) => {
      if (!_req.headers['x-deny']) return true;
      res.sendStatus(403);
      return false;
    },
    lanzAccountService: account,
  } as never);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', error => error ? reject(error) : resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  url = `http://127.0.0.1:${address.port}/api/projects/task/conversations/chat/suggestions`;
  account.load.mockResolvedValue({ ok: true, apiKey: 'account-key' });
  model.mockImplementation(async () => Response.json({
    choices: [{ message: { content: JSON.stringify(suggestions) }, finish_reason: 'stop' }],
  }));
  vi.stubGlobal('fetch', model);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  await new Promise<void>(resolve => server.close(() => resolve()));
  closeDatabase();
  rmSync(root, { recursive: true, force: true });
});

function suggest(body = {}, endpoint = url, headers = {}) {
  return request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

it('uses the configured Lanz model for the latest saved exchange without creating another chat turn', async () => {
  new ModelConnectionStore(root).save('lanz', {
    name: 'Lanz', protocol: 'openai', baseUrl: LANZ_OPENAI_BASE_URL, apiKey: 'saved-key', model: 'my-lanz-model',
  });
  const response = await suggest({ latestMessageId: 'answer', locale: 'zh-CN' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ suggestions });
  const [endpoint, init] = model.mock.calls[0]!;
  expect(endpoint).toBe(`${LANZ_OPENAI_BASE_URL}/chat/completions`);
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer saved-key');
  const payload = JSON.parse(String(init?.body));
  expect(payload.model).toBe('my-lanz-model');
  expect(payload.max_tokens).toBe(1024);
  expect(payload.messages[1].content).toContain('梳理门禁告警需求');
  expect(payload.messages[1].content).toContain('已完成需求分析');
  expect(listMessages(db, 'chat')).toHaveLength(2);
});

it('uses the built-in Lanz default and the signed-in account when no model was configured', async () => {
  model.mockResolvedValueOnce(new Response([
    'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(suggestions) } }] }),
    'data: {"choices":[{"finish_reason":"stop"}]}', 'data: [DONE]',
  ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } }));
  expect(await (await suggest()).json()).toEqual({ suggestions });
  const init = model.mock.calls[0]![1];
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer account-key');
  expect(JSON.parse(String(init?.body)).model).toBe(LANZ_DEFAULT_MODEL);
});

it('shows only distinct, short, plain requests and falls back when the answer is incomplete', async () => {
  const complete = (items: unknown[]) => Response.json({
    choices: [{ message: { content: '\u0060\u0060\u0060json\n' + JSON.stringify(items) + '\n\u0060\u0060\u0060' }, finish_reason: 'stop' }],
  });
  model.mockResolvedValueOnce(complete([
    ' ', 'https://private.example', '<script>test</script>', 'a'.repeat(110),
    ...suggestions, ' ' + suggestions[0] + ' ', 'two\nlines', 5,
  ]));
  expect(await (await suggest()).json()).toEqual({ suggestions });
  model.mockResolvedValueOnce(complete(['only one', 'only one']));
  expect(await (await suggest({ locale: 'en' })).json()).toEqual({ suggestions: [], fallbackReason: 'invalid_response' });
});

it('sends only bounded visible context from the current conversation to Lanz', async () => {
  insertConversation(db, { id: 'other', projectId: 'task', createdAt: 1, updatedAt: 1 });
  upsertMessage(db, 'other', { id: 'private', role: 'user', content: 'foreign-only', createdAt: 2 });
  for (let i = 0; i < 5; i++) {
    upsertMessage(db, 'chat', {
      id: 'm' + i, role: i % 2 ? 'assistant' : 'user', createdAt: 3 + i,
      content: '补充告警策略 https://internal.local/path ' + 'x'.repeat(800),
    });
  }
  upsertMessage(db, 'chat', {
    id: 'final', role: 'assistant', runStatus: 'succeeded', createdAt: 8,
    content: '已完成告警策略\n\u0060\u0060\u0060ts\ncode-only\n\u0060\u0060\u0060\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz1234567890',
    producedFiles: [{ name: 'private-name.html', kind: 'html' }],
    events: [{ type: 'text', text: 'tool-only' }],
  });
  expect(await (await suggest()).json()).toEqual({ suggestions });
  const transcript = JSON.parse(String(model.mock.calls[0]![1]?.body)).messages[1].content;
  expect(transcript).toContain('已完成告警策略');
  expect(transcript).toContain('html');
  expect(transcript).not.toMatch(/private-name|梳理门禁|foreign-only|tool-only|code-only|internal.local|abcdef|x{601}/);
});

it('reuses one generation for the same turn but never across model changes or conversation boundaries', async () => {
  const first = await Promise.all([suggest(), suggest()]);
  for (const response of first) expect(await response.json()).toEqual({ suggestions });
  expect(await (await suggest()).json()).toEqual({ suggestions });
  expect(model).toHaveBeenCalledTimes(1);
  new ModelConnectionStore(root).save('lanz', {
    name: 'Lanz', protocol: 'openai', baseUrl: LANZ_OPENAI_BASE_URL, apiKey: 'saved-key', model: 'another-lanz-model',
  });
  expect(await (await suggest()).json()).toEqual({ suggestions });
  expect(model).toHaveBeenCalledTimes(2);
  expect((await suggest({}, url, { 'x-deny': 'yes' })).status).toBe(403);
  expect((await suggest({}, url.replace('/task/', '/other/'))).status).toBe(404);
  expect(await (await suggest({ latestMessageId: 'old' })).json()).toEqual({ suggestions: [] });
  expect(model).toHaveBeenCalledTimes(2);
});

it('keeps the configured model with account credentials and recovers from an unavailable model', async () => {
  new ModelConnectionStore(root).save('lanz', {
    name: 'Lanz', protocol: 'openai', baseUrl: LANZ_OPENAI_BASE_URL, model: 'selected-model',
  }, true);
  account.load.mockResolvedValueOnce({ ok: false, kind: 'not_signed_in' });
  expect(await (await suggest()).json()).toEqual({ suggestions: [], fallbackReason: 'unavailable' });
  expect(model).not.toHaveBeenCalled();
  model.mockRejectedValueOnce(new Error('temporary failure'));
  expect(await (await suggest()).json()).toEqual({ suggestions: [], fallbackReason: 'unavailable' });
  expect(await (await suggest()).json()).toEqual({ suggestions });
  expect(JSON.parse(String(model.mock.calls[0]![1]?.body)).model).toBe('selected-model');
});

it('distinguishes a truncated model reply from malformed suggestions without returning partial content', async () => {
  model.mockResolvedValueOnce(Response.json({
    choices: [{ message: { content: JSON.stringify(suggestions) }, finish_reason: 'length' }],
  }));
  expect(await (await suggest()).json()).toEqual({ suggestions: [], fallbackReason: 'truncated' });
  model.mockResolvedValueOnce(Response.json({
    choices: [{ message: { content: 'not JSON' }, finish_reason: 'stop' }],
  }));
  expect(await (await suggest()).json()).toEqual({ suggestions: [], fallbackReason: 'invalid_response' });
  expect(await (await suggest()).json()).toEqual({ suggestions });
});

it('allows 15 seconds for generation and reports timeout without caching it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let signalReady!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>(resolve => { signalReady = resolve; });
  model.mockImplementationOnce(async (_url, init) => {
    const signal = init!.signal!;
    signalReady(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  });
  try {
    const pending = suggest();
    const signal = await started;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect(await (await pending).json()).toEqual({ suggestions: [], fallbackReason: 'timeout' });
    expect(await (await suggest()).json()).toEqual({ suggestions });
  } finally {
    vi.useRealTimers();
  }
});

it('reuses the last turn beyond five minutes and invalidates it on edits or a new reply', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    expect(await (await suggest()).json()).toEqual({ suggestions });
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(await (await suggest()).json()).toEqual({ suggestions });
    expect(model).toHaveBeenCalledTimes(1);
    upsertMessage(db, 'chat', { id: 'answer', role: 'assistant', content: '改为告警验收', createdAt: 2 });
    await suggest();
    expect(model).toHaveBeenCalledTimes(2);
    upsertMessage(db, 'chat', { id: 'next', role: 'assistant', content: '补充验收清单', createdAt: 3 });
    expect(await (await suggest({ latestMessageId: 'answer' })).json()).toEqual({ suggestions: [] });
    await suggest({ latestMessageId: 'next' });
    expect(model).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
