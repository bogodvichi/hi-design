import { afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { ModelConnectionStore } from '../../src/storage/model-connections.js';
import { CommunityDesignJobs, createCommunityAnalyzer, formatDesignNotes } from '../../src/services/community-design.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const input = {
  sources: [{ name: 'index.html', text: '<main>Grid</main>' }],
  locale: 'zh-CN', screenshot: null,
  selection: { kind: 'api' as const, connectionId: 'chosen', model: 'selected' },
};

function provider(imageInput: boolean, protocol: 'openai' | 'anthropic' | 'google' | 'ollama' = 'openai') {
  const resolve = vi.spyOn(ModelConnectionStore.prototype, 'resolve').mockReturnValue({
    id: 'chosen', name: 'Chosen', baseUrl: 'http://127.0.0.1:9001/v1', protocol,
    apiKey: 'fixture', requiresApiKey: true, model: 'default-model',
    models: [{ id: 'selected', label: 'Selected', imageInput }],
  });
  const http = vi.fn();
  vi.stubGlobal('fetch', http);
  return { resolve, http };
}
const responseText = JSON.stringify({
  layout: 'Grid', components: 'Card', designTokens: '8px', visualStyle: 'Light', interactions: 'Hover',
});
const markdown = '## 视觉风格\nLight\n\n## 布局结构\nGrid\n\n## 设计规范\n8px\n\n## 组件构成\nCard\n\n## 交互方式\nHover';

it('renders an ordered localized outline regardless of field order and ignores extra fields', () => {
  expect(formatDesignNotes(responseText, 'zh-CN')).toBe(markdown);
  expect(formatDesignNotes(JSON.stringify({ layout: 'Grid', extra: 'ignored' }), 'en').match(/^## .+$/gm))
    .toEqual(['## Visual style', '## Layout', '## Design tokens', '## Components', '## Interactions']);
  expect(formatDesignNotes('{}', 'zh-CN')).toBe('');
  expect(formatDesignNotes('invalid', 'zh-CN')).toBe('');
});

function completion(reason: string) {
  return Response.json({ choices: [{ message: { content: reason === 'stop' ? responseText : 'Partial' }, finish_reason: reason }] });
}

it('retries truncated output once using the same selected connection and a shorter prompt', async () => {
  const { http, resolve } = provider(false);
  http.mockResolvedValueOnce(completion('length')).mockResolvedValueOnce(completion('stop'));
  const screenshot = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  expect(await createCommunityAnalyzer('unused')({ ...input, screenshot })).toBe(markdown);
  expect(resolve).toHaveBeenCalledWith('chosen');
  expect(http).toHaveBeenCalledTimes(2);
  for (const [url, init] of http.mock.calls) {
    expect(url).toBe('http://127.0.0.1:9001/v1/chat/completions');
    expect(init.headers.authorization).toBe('Bearer fixture');
    expect(JSON.parse(init.body)).toMatchObject({ model: 'selected', max_tokens: 8192 });
    expect(init.body).not.toContain('image_url');
  }
  expect(http.mock.calls[1]![1].body).toContain('500 characters');
});

it('includes images for visual models and never returns truncated notes', async () => {
  const { http } = provider(true);
  http.mockImplementation(() => completion('length'));
  const screenshot = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
  await expect(createCommunityAnalyzer('unused')({ ...input, screenshot })).rejects.toThrow('Design output truncated');
  expect(http).toHaveBeenCalledTimes(2);
  expect(http.mock.calls[0]![1].body).toContain('data:image/png;base64');
});

it.each([
  { protocol: 'anthropic', path: '/messages', reply: { stop_reason: 'end_turn', content: [{ type: 'text', text: responseText }] } },
  { protocol: 'google', path: 'generateContent', reply: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: responseText }] } }] } },
  { protocol: 'ollama', path: '/api/chat', reply: { done_reason: 'stop', message: { content: responseText } } },
] as const)('uses the selected $protocol protocol', async ({ protocol, path, reply }) => {
  const { http } = provider(false, protocol);
  http.mockResolvedValueOnce(Response.json(reply));
  expect(await createCommunityAnalyzer('unused')(input)).toBe(markdown);
  expect(http.mock.calls[0]![0]).toContain(path);
  expect(http.mock.calls[0]![1].body).toContain('<main>Grid</main>');
});

it('cancels before authorization completes without affecting other analyses', async () => {
  const jobs = new CommunityDesignJobs();
  const run = vi.fn(async () => 'notes');
  jobs.cancel('early');
  expect(await jobs.start('early', 'task', run)).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(await jobs.start('other', 'task', run)).toEqual({ notes: 'notes' });
  expect(jobs.cancel('other')).toBe(false);
});

it('does not fall back to an unrelated provider on a missing connection', async () => {
  const { http, resolve } = provider(false);
  resolve.mockImplementation(() => { throw new Error('Unavailable'); });
  await expect(createCommunityAnalyzer('unused')(input)).rejects.toThrow('Unavailable');
  expect(http).not.toHaveBeenCalled();
});
