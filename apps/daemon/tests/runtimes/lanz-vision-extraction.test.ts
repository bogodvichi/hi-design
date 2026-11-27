import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { extractLanzLongImage, isPlainImageExtraction, renderLanzVisionResult } from '../../src/runtimes/lanz-vision-extraction.js';
import { matchGridLegend } from '../../src/runtimes/image-extraction-layout.js';

const width = 96;
const height = 400;
const edges = [20, 110, 200, 290, 380];
const goal = '结构化提取图片中的信息';
const grid = {
  title: '测试长图', mode: 'regions',
  regions: [{ id: 'cards', label: '卡片', box: [0, 50, 1000, 950] }],
  grid: { region: 'cards', rows: 4, columns: 5 }, links: [],
};
let dir: string;
let imagePath: string;
let checkpointPath: string;
let image: Buffer;

function completion(value: unknown, finishReason = 'stop'): Response {
  const content = JSON.stringify(value);
  const chunks = [content.slice(0, 7), content.slice(7)].map((part) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\r\n\r\n`);
  chunks.push(`data: ${JSON.stringify({ choices: [{ finish_reason: finishReason }] })}\r\n\r\ndata: [DONE]\r\n\r\n`);
  const bytes = new TextEncoder().encode(chunks.join(''));
  return new Response(new ReadableStream({
    start(controller) {
      for (let start = 0; start < bytes.length; start += 13) controller.enqueue(bytes.slice(start, start + 13));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

function rowItems(row: number) {
  return Array.from({ length: 5 }, (_, i) => {
    const id = (row - 1) * 5 + i + 1;
    return { id, name: `名称 ${id}`, description: '说明', example: '示例' };
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'lanz-vision-test-'));
  imagePath = path.join(dir, 'fixture.png');
  checkpointPath = path.join(dir, 'checkpoint.json');
  const pixels = Buffer.alloc(width * height, 220);
  pixels.fill(24, 0, width * 8);
  pixels.fill(24, width * (height - 16));
  for (let row = 0; row < edges.length - 1; row++) {
    for (let y = edges[row]! + 5; y < edges[row + 1]! - 5; y++) {
      for (let x = 0; x < width; x++) pixels[y * width + x] = x % 7 < 4 ? 32 + row * 20 : 220;
    }
  }
  image = await sharp(pixels, { raw: { width, height, channels: 1 } }).png().toBuffer();
  await writeFile(imagePath, image);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('isolates each request and saves out-of-order rows before starting the next group', async () => {
  const lengths = new Map<number, number>();
  const crops: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = String(init?.body);
    const payload = JSON.parse(body);
    expect(payload.messages).toHaveLength(1);
    const parts = payload.messages[0].content;
    expect(parts.map((part: { type: string }) => part.type)).toEqual(['text', 'image_url']);
    const row = Number(parts[0].text.match(/第 (\d+) 行/)?.[1] ?? 0);
    lengths.set(row, Buffer.byteLength(body));
    const dataUrl = parts[1].image_url.url as string;
    const sent = Buffer.from(dataUrl.split(',')[1]!, 'base64');
    if (row === 0) {
      expect(sent).toEqual(image);
      return completion(grid);
    }
    const { height } = await sharp(sent).metadata();
    expect(height).toBeGreaterThanOrEqual(88);
    expect(height).toBeLessThanOrEqual(100);
    const middle = await sharp(sent).extract({ left: 0, top: Math.floor(height! / 2), width: 12, height: 1 })
      .greyscale().raw().toBuffer();
    expect(Math.min(...middle)).toBeCloseTo(32 + (row - 1) * 20, -1);
    expect(crops).not.toContain(dataUrl);
    crops.push(dataUrl);
    if (row === 1) {
      await firstGate;
      const saved = JSON.parse(await readFile(checkpointPath, 'utf8'));
      expect(saved.items).toEqual(rowItems(2));
    }
    if (row > 2) {
      const saved = JSON.parse(await readFile(checkpointPath, 'utf8'));
      expect(saved.items.slice(0, 10)).toEqual([...rowItems(1), ...rowItems(2)]);
    }
    return completion({ items: rowItems(row).reverse() });
  });
  const onRequest = vi.fn();
  const onProgress = vi.fn((savedRows: number) => { if (savedRows === 1) releaseFirst(); });
  const extracted = await extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: new AbortController().signal, fetch, onProgress, onRequest,
  });
  expect(extracted?.items.map((item) => item.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  expect(extracted?.issue).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(5);
  for (const [trace] of onRequest.mock.calls) expect(trace.requestBytes).toBe(lengths.get(trace.row ?? 0));
  expect(onProgress).toHaveBeenLastCalledWith(4, 4, 20);
  expect(renderLanzVisionResult(extracted!, true)).toContain('| 20 | 名称 20 | 说明 | 示例 |');
});

it.each([
  ['request_size', () => new Response('Request Entity Too Large', { status: 413 })],
  ['context_size', () => new Response('{"error":{"code":"context_length_exceeded"}}', { status: 400 })],
  ['output_limit', () => completion({ items: [] }, 'length')],
  ['invalid_response', () => completion({ items: rowItems(1) })],
] as const)('keeps the completed batch when a later batch fails with %s', async (issue, failure) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const row = requestedRow(init);
    return row === 0 ? completion(grid) : row === 1 ? completion({ items: rowItems(1) }) : failure();
  });
  const extracted = await extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: new AbortController().signal, onProgress: vi.fn(), onRequest: vi.fn(), fetch,
  });
  expect(extracted).toMatchObject({ issue, items: rowItems(1), expectedItems: 20 });
  expect(JSON.parse(await readFile(checkpointPath, 'utf8')).items).toEqual(rowItems(1));
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('keeps a compact chart and its key together, then rereads a missing note and an unverified relationship', async () => {
  expect(isPlainImageExtraction('结构化提取图片中的信息')).toBe(true);
  expect(isPlainImageExtraction('提取图片中的图表数据和图例，保留坐标轴单位和底部注释。')).toBe(true);
  expect(isPlainImageExtraction('结构化提取图片中的信息，然后制作演示稿')).toBe(false);
  const plan = {
    title: '图表', mode: 'whole', grid: null,
    regions: [
      { id: 'plot', label: '数据', box: [0, 0, 930, 750] },
      { id: 'legend', label: '图例', box: [200, 750, 900, 850] },
      { id: 'note', label: '说明', box: [0, 850, 1000, 1000] },
    ],
    links: [{ from: 'plot', to: 'legend', label: '颜色与系列' }],
  };
  const shot = await sharp(image).resize({ width: 200, height: 160, fit: 'fill' }).png().toBuffer();
  await writeFile(imagePath, shot);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(completion(plan))
    .mockResolvedValueOnce(completion({ sections: [
      { id: 'plot', paragraphs: ['蓝线是 40 MWh'] },
      { id: 'legend', paragraphs: ['蓝线表示峰值'] },
    ], links: [] }))
    .mockResolvedValueOnce(completion({ sections: [{ id: 'note', paragraphs: ['排除检修时段'] }] }))
    .mockResolvedValueOnce(completion({ sections: [], links: [
      { from: 'plot', to: 'legend', verified: true, evidence: '蓝线峰值为 40 MWh' },
    ] }));
  const onRequest = vi.fn();
  const extracted = await extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: new AbortController().signal, onProgress: vi.fn(), onRequest, fetch,
  });
  expect(extracted).toMatchObject({ strategy: 'whole', missing: [], issue: null });
  expect(extracted?.sections.map(({ id }) => id)).toEqual(['plot', 'legend', 'note']);
  expect(extracted?.links.map(({ evidence }) => evidence)).toEqual(['蓝线峰值为 40 MWh']);
  expect(onRequest.mock.calls.map(([trace]) => trace.phase)).toEqual(['overview', 'whole', 'region', 'verify']);
});

it.each([['compact', 180, 140], ['long', 180, 480]] as const)(
  'groups links sharing a view and rereads only an uncertain link on a %s image', async (_layout, shotWidth, shotHeight) => {
    const shot = await sharp(image).resize({ width: shotWidth, height: shotHeight, fit: 'fill' }).png().toBuffer();
    await writeFile(imagePath, shot);
    const regions = [
      { id: 'table', label: '数据表', box: [140, 250, 860, 490] },
      { id: 'rule', label: '判定规则', box: [200, 20, 740, 130] },
      { id: 'note', label: '统计说明', box: [160, 860, 840, 980] },
    ];
    const rule = { from: 'rule', to: 'table', label: '状态判定' };
    const note = { from: 'note', to: 'table', label: '统计范围' };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(completion({ mode: 'whole', regions, links: [rule, note] }))
      .mockResolvedValueOnce(completion({ sections: regions.map(({ id, label }) => ({ id, paragraphs: [label] })) }))
      .mockResolvedValueOnce(completion({ links: [
        { ...rule, verified: true, evidence: '状态由第二列标记' },
        { ...note, verified: false, evidence: '未读清脚注' },
      ] }))
      .mockResolvedValueOnce(completion({ links: [
        { ...note, verified: true, evidence: '统计仅包括当前批次' },
      ] }));
    const onRequest = vi.fn();
    const extracted = await extractLanzLongImage({
      imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
      signal: new AbortController().signal, onProgress: vi.fn(), onRequest, fetch,
    });
    expect(extracted).toMatchObject({ missing: [], issue: null, links: [rule, note] });
    expect(onRequest.mock.calls.slice(2).map(([trace]) => trace)).toMatchObject([
      { phase: 'verify', attempt: 'group', relationCount: 2, regions: ['table', 'rule', 'note'] },
      { phase: 'verify', attempt: 'detail', relationCount: 1, regions: ['table', 'note'] },
    ]);
    const detail = JSON.parse(String(fetch.mock.calls[3]?.[1]?.body)).messages[0].content;
    expect(detail).toHaveLength(2);
    expect(detail[0].text).toContain(JSON.stringify([note]));
    expect(detail[0].text).not.toContain(rule.label);
    const crop = Buffer.from(detail[1].image_url.url.split(',')[1], 'base64');
    expect(crop.equals(shot)).toBe(false);
  },
);

it('stops sending requests on cancellation and retains the last saved batch', async () => {
  const abort = new AbortController();
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const row = requestedRow(init);
    if (!row) return completion(grid);
    if (row === 1) return completion({ items: rowItems(1) });
    return new Promise<Response>((_resolve, reject) => {
      if (abort.signal.aborted) return reject(abort.signal.reason);
      abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true });
    });
  });
  await expect(extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: abort.signal, onRequest: vi.fn(), fetch,
    onProgress: (rowsRead) => { if (rowsRead === 1) abort.abort(); },
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(await readFile(checkpointPath, 'utf8')).items).toEqual(rowItems(1));
});

it('uses the full-image audit to recover an unplanned footer from a mixed layout', async () => {
  const trace = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(completion({ title: '混排长图', mode: 'regions', regions: [
      { id: 'body', label: '正文', box: [0, 0, 1000, 800] },
    ] }))
    .mockResolvedValueOnce(completion({ sections: [{ id: 'body', paragraphs: ['主体信息'] }] }))
    .mockResolvedValueOnce(completion({ regions: [{ id: 'note', label: '底部来源', box: [0, 810, 1000, 1000] }],
      links: [{ from: 'note', to: 'body', label: '数据来源' }] }))
    .mockResolvedValueOnce(completion({ sections: [{ id: 'note', paragraphs: ['来源为巡检记录'] }] }))
    .mockResolvedValueOnce(completion({ sections: [], links: [
      { from: 'note', to: 'body', verified: true, evidence: '正文数据来自巡检记录' },
    ] }));
  const extracted = await extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: new AbortController().signal, fetch, onProgress: vi.fn(), onRequest: trace,
  });
  expect(extracted).toMatchObject({ strategy: 'regions', missing: [], issue: null });
  expect(extracted?.sections.map(({ id }) => id)).toEqual(['body', 'note']);
  expect(extracted?.plannedRegions.map(({ id }) => id)).toEqual(['body', 'note']);
  expect(extracted?.links.map(({ evidence }) => evidence)).toEqual(['正文数据来自巡检记录']);
  expect(trace.mock.calls.map(([event]) => event.phase)).toEqual(['overview', 'region', 'audit', 'region', 'verify']);
});

it('resolves grid tags against the sampled legend and preserves multiple tags on a card', async () => {
  const pixels = Buffer.alloc(240 * 120 * 3, 240);
  const red = [220, 50, 60];
  const blue = [55, 100, 200];
  const rect = (left: number, top: number, width: number, height: number, color: number[]) => {
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) pixels.set(color, (y * 240 + x) * 3);
    }
  };
  rect(10, 10, 100, 10, red);
  rect(130, 10, 100, 10, blue);
  rect(35, 32, 13, 6, red);
  rect(48, 32, 13, 6, blue);
  rect(175, 32, 13, 6, blue);
  rect(42, 72, 13, 6, blue);
  rect(170, 72, 13, 6, red);
  const source = await sharp(pixels, { raw: { width: 240, height: 120, channels: 3 } }).png().toBuffer();
  const matched = await matchGridLegend(source, [30, 70, 110], 2, ['风险', '运维']);
  expect(matched?.legend.map(({ label }) => label)).toEqual(['风险', '运维']);
  expect(matched?.tags).toEqual([['风险', '运维'], ['运维'], ['运维'], ['风险']]);
});

function requestedRow(init: RequestInit | undefined): number {
  const content = JSON.parse(String(init?.body)).messages[0].content;
  return Number(content[0].text.match(/第 (\d+) 行/)?.[1] ?? 0);
}

it('magnifies captions in one image and retries only the affected row after an output limit', async () => {
  await sharp(image).resize({ width: 480, height: 2000, kernel: 'nearest' }).png().toFile(imagePath);
  const sent: { row: number; format: string }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const row = requestedRow(init);
    if (!row) return completion(grid);
    const { messages } = JSON.parse(String(init?.body));
    expect(messages).toHaveLength(1);
    const images = messages[0].content.filter((part: { type: string }) => part.type === 'image_url');
    expect(images).toHaveLength(1);
    const [, prefix, encoded] = /^data:image\/(png|jpeg);base64,(.+)$/.exec(images[0].image_url.url)!;
    sent.push({ row, format: prefix! });
    const { height, width } = await sharp(Buffer.from(encoded!, 'base64')).metadata();
    expect(width).toBe(480);
    if (prefix === 'png') {
      expect(height).toBeGreaterThan(600);
      if (row === 2) return completion({}, 'length');
    }
    return completion({ items: rowItems(row) });
  });
  const extracted = await extractLanzLongImage({
    imagePath, goal, apiKey: 'test-key', maxOutputTokens: 8192, checkpointPath,
    signal: new AbortController().signal, fetch, onProgress: vi.fn(), onRequest: vi.fn(),
  });
  expect(extracted?.items).toHaveLength(20);
  expect(extracted?.issue).toBeNull();
  expect(sent.filter((request) => request.format === 'png').map(({ row }) => row).sort()).toEqual([1, 2, 3, 4]);
  expect(sent.filter((request) => request.format === 'jpeg')).toEqual([{ row: 2, format: 'jpeg' }]);
});
