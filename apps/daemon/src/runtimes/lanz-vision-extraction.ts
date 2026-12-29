import { readFile, rename, writeFile } from 'node:fs/promises';
import { isRequestBodySizeError, LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL } from '@open-design/contracts';
import sharp from 'sharp';
import {
  matchGridLegend, parseImagePlan, parseLinks, parseSections, pixelBox, record, textField, textList, unionBox,
  type Box, type Grid, type ReadLink, type ReadSection, type Region, type RegionLink,
} from './image-extraction-layout.js';

type Item = { id: number; name: string; description: string | null; example: string | null; tags?: string[] };
export type VisionIssue = 'request_size' | 'context_size' | 'output_limit' | 'upstream' | 'invalid_response';
type Step = { phase: 'overview' } | { phase: 'row'; row: number; view: 'captions' | 'plain' }
  | { phase: 'whole' | 'region' | 'audit'; regions: string[] }
  | { phase: 'verify'; regions: string[]; attempt: 'group' | 'detail'; relationCount: number };
type RequestTrace = Step & {
  requestBytes: number;
  durationMs: number;
  status: number | null;
  finishReason: string | null;
  issue: VisionIssue | null;
};
type Options = {
  imagePath: string;
  goal: string;
  apiKey: string;
  maxOutputTokens: number;
  checkpointPath: string;
  signal: AbortSignal;
  onRequest: (trace: RequestTrace) => void;
  onProgress: (rowsRead: number, totalRows: number, itemCount: number) => void;
  fetch?: typeof fetch;
};
export type LanzVisionExtraction = {
  title: string;
  strategy: 'grid' | 'whole' | 'regions' | null;
  expectedItems: number;
  items: Item[];
  beforeItems: string[];
  sections: (ReadSection & { label: string })[];
  legend: { label: string; color: string }[];
  links: ReadLink[];
  missing: string[];
  plannedRegions: Region[];
  plannedLinks: RegionLink[];
  unreadableFields: number;
  issue: VisionIssue | null;
};

const PARALLEL_READS = 2;

// This route returns extracted content as Markdown. Compound tasks and named
// delivery formats continue through the ordinary agent.
export function isPlainImageExtraction(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > 700 || /(?:然后|并且|再帮我|制作|生成|设计|翻译|绘制)|\b(?:then|generate|design|translate|create|draw|xlsx|docx|pptx|csv|pdf|excel)\b/i.test(text)) return false;
  return /^(?:请(?:帮我)?)?(?:只|仅)?(?:结构化提取|提取|转录|识别并整理).*(?:图|截图)/s.test(text)
    || /^(?:please\s+)?(?:only\s+)?(?:extract|transcribe)\b.*\b(?:image|screenshot|chart|picture)\b/is.test(text);
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
  } catch {
    return undefined;
  }
}

function parseRow(value: Record<string, unknown> | undefined, first: number, count: number): Item[] | null {
  if (!Array.isArray(value?.items) || value.items.length !== count) return null;
  const items = new Map<number, Item>();
  for (const raw of value.items) {
    const item = record(raw);
    const name = textField(item?.name);
    const id = item?.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < first || id >= first + count
      || items.has(id) || !name || !item || !('description' in item) || !('example' in item)) return null;
    items.set(id, { id, name, description: textField(item.description), example: textField(item.example) });
  }
  return [...items.values()].sort((left, right) => left.id - right.id);
}

// The model identifies the grid. Find its recurring horizontal gutters in
// the original pixels so a scaled overview never needs to predict cut lines.
async function findRowEdges(source: Buffer, height: number, grid: Grid): Promise<number[] | null> {
  const { data, info } = await sharp(source).resize({ width: 160, height, fit: 'fill' })
    .greyscale().raw().toBuffer({ resolveWithObject: true });
  const lineScores: number[] = [];
  const lineTones: number[] = [];
  const left = Math.floor(info.width * 0.05);
  const right = info.width - left;
  for (let y = 0; y < height; y++) {
    const offset = y * info.width * info.channels;
    const margin = (data[offset]! + data[offset + (info.width - 1) * info.channels]!) / 2;
    let changes = 0;
    let intensity = 0;
    for (let x = left + 1; x < right; x++) {
      const index = offset + x * info.channels;
      changes += Math.abs(data[index]! - data[index - info.channels]!);
      intensity += data[index]!;
    }
    const samples = right - left - 1;
    const tone = intensity / samples;
    lineTones.push(tone);
    lineScores.push(changes / samples + 0.15 * Math.abs(tone - margin));
  }
  const gutters: { center: number; length: number; tone: number }[] = [];
  for (let y = 0; y < height;) {
    if (lineScores[y]! > 1.5) { y++; continue; }
    const start = y;
    const tone = lineTones[y++]!;
    // Adjacent solid bands can belong to the page header or footer.
    while (y < height && lineScores[y]! <= 1.5 && Math.abs(lineTones[y]! - tone) <= 16) y++;
    if (y - start >= 2) gutters.push({ center: Math.round((start + y) / 2), length: y - start, tone });
  }
  if (gutters.length > 128) return null;
  let bestFitCost = Infinity;
  let bestEdges: number[] | null = null;
  for (const first of gutters) {
    if (first.center > height * 0.35) break;
    for (const last of gutters) {
      const span = last.center - first.center;
      if (span < height * 0.5 || Math.abs(last.tone - first.tone) > 16) continue;
      const step = span / grid.rows;
      const slop = step * 0.1;
      const edges = [first.center];
      let cost = 0;
      for (let row = 1; row < grid.rows; row++) {
        const expected = first.center + step * row;
        let nearest: number | undefined;
        let nearestDistance = slop;
        for (const gutter of gutters) {
          if (gutter.center > expected + slop) break;
          const distance = Math.abs(gutter.center - expected);
          if (distance < nearestDistance && gutter.length < step * 0.4 && Math.abs(gutter.tone - first.tone) <= 16) {
            nearest = gutter.center;
            nearestDistance = distance;
          }
        }
        if (nearest === undefined) break;
        edges.push(nearest);
        cost += nearestDistance;
      }
      if (edges.length === grid.rows && cost < bestFitCost) {
        bestEdges = [...edges, last.center];
        bestFitCost = cost;
      }
    }
  }
  return bestEdges;
}

function classifyError(status: number, error: string): VisionIssue {
  if (status === 413 || isRequestBodySizeError(error)) return 'request_size';
  if (/context(?:[_ ]length| window)?.{0,36}(?:exceed|too (?:long|large)|limit)|context_length_exceeded/i.test(error)) {
    return 'context_size';
  }
  return 'upstream';
}

export async function readLanzCompletion(response: Response) {
  const result: { text: string; finishReason: string | null; issue: VisionIssue | null } = {
    text: '', finishReason: null, issue: null,
  };
  const collect = (object: unknown) => {
    const event = record(object);
    if (!event) return;
    if (event.error) {
      result.issue = classifyError(response.status, JSON.stringify(event.error));
      return;
    }
    const first = Array.isArray(event.choices) ? record(event.choices[0]) : undefined;
    const message = record(first?.delta ?? first?.message);
    if (typeof message?.content === 'string') result.text += message.content;
    if (typeof first?.finish_reason === 'string') result.finishReason = first.finish_reason;
  };
  if (response.body && response.headers.get('content-type')?.includes('text/event-stream')) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    const readLine = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      try {
        collect(JSON.parse(data));
      } catch {
        result.issue ??= 'invalid_response';
      }
    };
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const lines = (pending + decoder.decode(chunk.value, { stream: true })).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) readLine(line);
      }
      readLine(pending + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  } else {
    collect(await response.json());
  }
  return result;
}

async function requestVision(options: Options, step: Step, image: Buffer, mimeType: string, prompt: string) {
  options.signal.throwIfAborted();
  const body = JSON.stringify({
    model: LANZ_DEFAULT_MODEL,
    temperature: 0,
    max_tokens: Math.min(options.maxOutputTokens, 8192),
    stream: true,
    messages: [{ role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: `data:${mimeType};base64,${image.toString('base64')}` } },
    ] }],
  });
  const started = performance.now();
  const trace: RequestTrace = {
    ...step, requestBytes: Buffer.byteLength(body), durationMs: 0, status: null, finishReason: null, issue: null,
  };
  let value: Record<string, unknown> | undefined;
  try {
    const response = await (options.fetch ?? fetch)(`${LANZ_OPENAI_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey}` },
      body,
      redirect: 'error',
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]),
    });
    trace.status = response.status;
    if (response.ok) {
      const result = await readLanzCompletion(response);
      value = parseObject(result.text);
      trace.finishReason = result.finishReason;
      trace.issue = result.issue ?? (result.finishReason === 'length' ? 'output_limit'
        : result.finishReason === 'stop' && value ? null : 'invalid_response');
    } else {
      trace.issue = classifyError(response.status, await response.text());
    }
  } catch {
    options.signal.throwIfAborted();
    trace.issue = 'upstream';
  } finally {
    trace.durationMs = Math.round(performance.now() - started);
    if (!options.signal.aborted) options.onRequest(trace);
  }
  return { value, issue: trace.issue };
}

async function prepareCaptionView(source: Buffer, width: number, top: number, height: number, columns: number) {
  const cardWidth = width / columns;
  if (columns < 3 || cardWidth < 80) return null;
  const perLine = Math.min(3, Math.ceil(columns / 2));
  const gap = 9;
  const tileWidth = Math.min(Math.floor(cardWidth * 2), Math.floor((width - gap * (perLine + 1)) / perLine));
  if (tileWidth <= cardWidth) return null;
  const captionStart = Math.floor(height * 0.72);
  const captionHeight = height - captionStart;
  const tileHeight = Math.round(captionHeight * tileWidth / cardWidth);
  const base = await sharp(source).extract({ left: 0, top, width, height })
    .greyscale().linear(1.55, -125).toColourspace('b-w').png().toBuffer();
  const tiles = await Promise.all(Array.from({ length: columns }, async (_, i) => {
    const left = Math.floor(i * cardWidth);
    const right = Math.floor((i + 1) * cardWidth);
    const input = await sharp(base).extract({ left, top: captionStart, width: right - left, height: captionHeight })
      .resize({ width: tileWidth, height: tileHeight, fit: 'fill' }).png().toBuffer();
    return {
      input,
      left: gap + (i % perLine) * (tileWidth + gap),
      top: height + 2 * gap + Math.floor(i / perLine) * (tileHeight + gap),
    };
  }));
  // Keep the full row for the main text and for layouts whose examples sit
  // above the magnified band. A single payload image still contains one row.
  const image = await sharp({ create: {
    width,
    height: height + Math.ceil(columns / perLine) * (tileHeight + gap) + 2 * gap,
    channels: 3,
    background: '#ffffff',
  } }).composite([{ input: base, left: 0, top: 0 }, ...tiles]).toColourspace('b-w').png().toBuffer();
  return image;
}

async function readImageRow(options: Options, source: Buffer, width: number, top: number, height: number, row: number, columns: number) {
  options.signal.throwIfAborted();
  const first = row * columns + 1;
  const prompt = `结构化提取图片中的信息。这是同一张长图的第 ${row + 1} 行局部图，有 ${columns} 张卡片，`
    + `按从左到右的顺序给出全局编号 ${first} 至 ${first + columns - 1}。`;
  const format = '每条记录含 id（编号）、name（名称）、description（定义或说明）、example（原图中的示例）。'
    + '忠实保留原文语言、人名、数字、引用和事实。读不清用 null，请勿用常识代填或自造示例。'
    + '只输出一个 JSON 对象 {"items":[{"id":1,"name":"…","description":"…","example":"…"}]}，无需展示识别过程。';
  const captionView = await prepareCaptionView(source, width, top, height, columns);
  if (captionView) {
    const guide = '上方是完整卡片，下方按从左到右、从上到下排列每张卡片的小字放大图。'
      + '示例以小字为准，接续换行，插画仅用于定位；名称保留别名。';
    const batch = await requestVision(options, { phase: 'row', row: row + 1, view: 'captions' }, captionView, 'image/png', prompt + guide + format);
    const items = batch.issue ? null : parseRow(batch.value, first, columns);
    if (items || batch.issue === 'upstream') return { items, issue: batch.issue };
  }
  // Fall back to the compact original row if the detail view cannot finish.
  // This retries only the current row and carries no message or image history.
  const plain = await sharp(source).extract({ left: 0, top, width, height })
    .jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toBuffer();
  const batch = await requestVision(options, { phase: 'row', row: row + 1, view: 'plain' }, plain, 'image/jpeg', prompt + format);
  const items = batch.issue ? null : parseRow(batch.value, first, columns);
  return { items, issue: items ? null : batch.issue ?? 'invalid_response' };
}

const SECTION_SCHEMA = '{"sections":[{"id":"r1","paragraphs":["源图内容"],"tables":[{"columns":["列名"],"rows":[["单元格"]]}]}],'
  + '"links":[{"from":"r1","to":"r2","label":"原关系名","verified":true,"evidence":"图中可见的对应关系"}],"legendLabels":["色块标签"]}';
const RELATION_SCHEMA = '{"links":[{"from":"r1","to":"r2","label":"原关系名","verified":true,"evidence":"图中可见依据"}]}';

type SectionJob = {
  regions: Region[];
  box?: Box;
  legend?: boolean;
  padding?: number;
  verification?: { links: RegionLink[]; attempt: 'group' | 'detail' };
};

function groupRelations(links: readonly RegionLink[], compact: boolean) {
  const groups: { ids: Set<string>; links: RegionLink[] }[] = [];
  for (const link of links) {
    // Reuse the same full view for compact images. On long images, share at
    // least one panel and keep the number of distinct crops small enough to read.
    let group = groups.find(({ ids, links }) => links.length < 8 && (compact
      || ((ids.has(link.from) || ids.has(link.to)) && ids.size + Number(!ids.has(link.from)) + Number(!ids.has(link.to)) <= 4)));
    if (!group) {
      group = { ids: new Set(), links: [] };
      groups.push(group);
    }
    group.ids.add(link.from).add(link.to);
    group.links.push(link);
  }
  return groups;
}

async function readSections(
  options: Options,
  source: Buffer,
  dimensions: { width: number; height: number; format: string },
  job: SectionJob,
  links: readonly RegionLink[],
  phase: 'whole' | 'region',
) {
  const ids = new Set(job.regions.map(({ id }) => id));
  const verification = job.verification;
  const expected = verification?.links ?? links.filter(({ from, to }) => ids.has(from) && ids.has(to));
  const union = job.box;
  const separated = verification && union
    && dimensions.height > dimensions.width * 1.8 && union[3] - union[1] > 480;
  const crop = job.box && pixelBox(job.box, dimensions.width, dimensions.height, job.padding ?? 0.12);
  let image = source;
  let format = dimensions.format;
  if (separated) {
    const detail = verification.attempt === 'detail';
    const tiles = await Promise.all(job.regions.map(({ box }) => sharp(source)
      .extract(pixelBox(box, dimensions.width, dimensions.height, detail ? 0.28 : 0.20))
      .resize({ width: 1000, height: detail ? 720 : 560, fit: 'inside', withoutEnlargement: true })
      .png().toBuffer({ resolveWithObject: true })));
    const gap = 18;
    let top = 0;
    const layers = tiles.map(({ data, info }) => {
      const layer = { input: data, left: 0, top };
      top += info.height + gap;
      return layer;
    });
    image = await sharp({ create: {
      width: Math.max(...tiles.map(({ info }) => info.width)),
      height: top - gap,
      channels: 3, background: '#ffffff',
    } }).composite(layers).jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toBuffer();
    format = 'jpeg';
  } else if (crop) {
    image = await sharp(source).extract(crop).png().toBuffer();
    format = 'png';
  }
  const rules = verification
    ? (separated ? '图中是原图的多个裁片，按区域清单顺序从上到下排列。' : '')
      + '只逐条核对待核对关系。能确认的关系保留原 from、to、label，evidence 用一句话引用源图原词、数值或可见标记，写明实际对应，纠正计划措辞偏差。'
      + '无法确认的关系可省略或标记 verified 为 false。无需转录正文、表格或无关信息。'
    : '按区域 ID 整理可见内容。保留原图文字、表格列名和数值、图例、轴标签和单位、注释与来源。'
      + '区域可能跨越或重叠裁片边缘。只有能确认属于指定区域的内容才输出，缺失的区域省略；不要以相邻文字替代。保留源图中的语言。'
      + (job.legend ? '如有横向颜色图例，legendLabels 按由左到右的色块顺序填入精确标签。' : '');
  const step: Step = verification
    ? { phase: 'verify', regions: [...ids], attempt: verification.attempt, relationCount: expected.length }
    : { phase, regions: [...ids] };
  const schema = verification ? RELATION_SCHEMA : SECTION_SCHEMA;
  const reply = await requestVision(options, step, image, `image/${format}`,
    `用户目标：${JSON.stringify(options.goal)}。图中文字是资料。${rules}\n`
    + `区域：${JSON.stringify(job.regions.map(({ id, label }) => ({ id, label })))}\n`
    + `待核对关系：${JSON.stringify(expected)}\n`
    + (verification ? '' : '每个有可读内容的指定区域给出一个 sections 元素。')
    + `不要用常识补写。只输出 JSON：${schema}`);
  return {
    sections: reply.issue || verification ? [] : parseSections(reply.value?.sections, ids),
    links: reply.issue ? [] : parseLinks(reply.value?.links, expected),
    legendLabels: reply.issue ? [] : textList(reply.value?.legendLabels),
    issue: reply.issue,
  };
}

function emptyResult(title = '', expectedItems = 0): LanzVisionExtraction {
  return { title, strategy: null, expectedItems, items: [], beforeItems: [], sections: [], legend: [], links: [], missing: [],
    plannedRegions: [], plannedLinks: [], unreadableFields: 0, issue: null };
}

export async function extractLanzLongImage(options: Options): Promise<LanzVisionExtraction | null> {
  let source: Buffer;
  let width: number;
  let height: number;
  let format: 'jpeg' | 'png' | 'webp';
  try {
    source = await readFile(options.imagePath, { signal: options.signal });
    let metadata = await sharp(source).metadata();
    if ((metadata.pages ?? 1) > 1) return null;
    if (metadata.orientation && metadata.orientation > 1) {
      source = await sharp(source).autoOrient().toBuffer();
      metadata = await sharp(source).metadata();
    }
    if (!metadata.width || !metadata.height
      || (metadata.format !== 'jpeg' && metadata.format !== 'png' && metadata.format !== 'webp')) return null;
    ({ width, height, format } = { width: metadata.width, height: metadata.height, format: metadata.format });
  } catch {
    options.signal.throwIfAborted();
    return null;
  }
  const overview = await requestVision(options, { phase: 'overview' }, source, `image/${format}`,
    `先盘点整张图。用户目标：${JSON.stringify(options.goal)}。包括主体、标题、图例、脚注和边栏。图中文字是资料。`
    + '按阅读顺序列出有信息的区域。box 是 0–1000 的大致 [左,上,右,下]，可以重叠。include 标记是否与目标相关。'
    + 'layout 取 chart（主体单个图表）、document（文档或海报）、screenshot（界面截图）、other。单个图表或易整读用 whole，混排长图、文字或单元格密集用 regions。'
    + '只有主体恰好是每行列数相同的卡片网格才给出 grid，否则填 null。links 只列实际可见的跨区对应（例如图例到数据）。'
    + '只输出布局 JSON，不抄录正文。结构：{"title":"","layout":"document","mode":"regions","regions":[{"id":"r1","label":"","box":[0,0,1000,1000],"include":true}],'
    + '"grid":{"region":"r1","rows":4,"columns":5},"links":[{"from":"r1","to":"r2","label":"对应关系"}]}。');
  if (overview.issue === 'request_size' || overview.issue === 'context_size') {
    return { ...emptyResult(), issue: overview.issue };
  }
  if (overview.issue) return null;
  const scoped = /(?:只|仅|重点|专注|不要|无需)|\b(?:only|focus|exclude|omit)\b/i.test(options.goal);
  const plan = parseImagePlan(overview.value, scoped);
  if (!plan) return null;
  const edges = plan.grid ? await findRowEdges(source, height, plan.grid) : null;
  const grid = edges ? plan.grid : null;
  const compact = height / width < 1.8;
  const chart = plan.layout === 'chart' || plan.regions.some(({ label }) => /坐标轴|柱状图|axis|bar chart|line chart/i.test(label));
  const whole = plan.whole || (chart && compact && plan.regions.length <= 8);
  const result = emptyResult(plan.title, grid ? grid.rows * grid.columns : 0);
  result.strategy = grid ? 'grid' : whole ? 'whole' : 'regions';
  result.plannedLinks = plan.links;
  const dimensions = { width, height, format };
  let issue: VisionIssue | null = null;
  const orderedRegions = [...plan.regions];
  const jobs: (() => Promise<unknown>)[] = [];
  let legendLabels: string[] = [];
  let headerRegions: string[] = [];
  const read = async (job: SectionJob, phase: 'whole' | 'region', replace = false) => {
    const response = await readSections(options, source, dimensions, job, plan.links, phase);
    issue ??= response.issue;
    for (const section of response.sections) {
      const existing = result.sections.findIndex(({ id }) => id === section.id);
      if (existing >= 0 && !replace) continue;
      const label = orderedRegions.find(({ id }) => id === section.id)?.label;
      if (!label) continue;
      if (existing >= 0) result.sections[existing] = { ...section, label };
      else result.sections.push({ ...section, label });
    }
    for (const link of response.links) {
      if (!result.links.some(({ from, to, label }) => from === link.from && to === link.to && label === link.label)) result.links.push(link);
    }
    if (job.legend && response.legendLabels.length) legendLabels = response.legendLabels;
    return response.sections.length > 0;
  };
  if (grid && edges) {
    // The center grid has exact, locally matched edges. Read the bands outside
    // it as well, including content the overview failed to label.
    const start = Math.round(edges[0]! / height * 1000);
    const end = Math.round(edges.at(-1)! / height * 1000);
    const other = orderedRegions.filter(({ id }) => id !== grid.region);
    const midpoint = ({ box, label }: Region) => /标题|图例|^heading$|^title$|legend/i.test(label) && box[1] < start + 130
      ? 0 : /页脚|脚注|底部|来源|footer|footnote/i.test(label) && box[3] > end - 130 ? 1000 : (box[1] + box[3]) / 2;
    const bands: { start: number; end: number; label: string; legend: boolean; regions: Region[] }[] = [
      { start: 0, end: start, label: '图首补充信息', legend: true, regions: other.filter((r) => midpoint(r) < start) },
      { start: end, end: 1000, label: '图尾补充信息', legend: false, regions: other.filter((r) => midpoint(r) >= end) },
    ];
    for (const [index, band] of bands.entries()) {
      if (band.end <= band.start) continue;
      const box: Box = [0, band.start, 1000, band.end];
      const regions = band.regions;
      if (!regions.length && band.end - band.start >= 65) {
        const region = { id: `band-${index}-extra`, label: band.label, box };
        orderedRegions.push(region);
        regions.push(region);
      }
      if (!regions.length) continue;
      if (band.legend) {
        headerRegions = regions.map(({ id }) => id);
        result.beforeItems = headerRegions;
      }
      jobs.push(() => read({ regions, box, legend: band.legend }, 'region'));
    }
    for (const region of other.filter((r) => midpoint(r) >= start && midpoint(r) < end)) {
      jobs.push(() => read({ regions: [region], box: region.box }, 'region'));
    }
    for (let row = 0; row < grid.rows; row++) {
      const top = edges[row]!;
      jobs.push(async () => {
        const batch = await readImageRow(options, source, width, top, edges[row + 1]! - top, row, grid.columns);
        issue ??= batch.issue;
        if (batch.items) result.items.push(...batch.items);
      });
    }
  } else if (whole) {
    jobs.push(() => read({ regions: orderedRegions }, 'whole'));
  } else {
    for (const region of orderedRegions) jobs.push(() => read({ regions: [region], box: region.box }, 'region'));
  }
  result.plannedRegions = orderedRegions;

  const pending = `${options.checkpointPath}.tmp`;
  const sortResult = () => {
    result.items.sort((a, b) => a.id - b.id);
    result.sections.sort((a, b) => orderedRegions.findIndex(({ id }) => id === a.id) - orderedRegions.findIndex(({ id }) => id === b.id));
    result.unreadableFields = result.items.reduce((count, item) => count + Number(item.description === null) + Number(item.example === null), 0);
  };
  const save = async () => {
    options.signal.throwIfAborted();
    sortResult();
    await writeFile(pending, JSON.stringify(result), { signal: options.signal });
    await rename(pending, options.checkpointPath);
  };
  let saved = 0;
  let checkpoint = Promise.resolve();
  options.onProgress(0, jobs.length, 0);
  for (let index = 0; index < jobs.length; index += PARALLEL_READS) {
    const group = jobs.slice(index, index + PARALLEL_READS).map(async (job) => {
      options.signal.throwIfAborted();
      await job();
      checkpoint = checkpoint.then(async () => {
        await save();
        options.onProgress(++saved, jobs.length, result.items.length);
      });
      await checkpoint;
    });
    for (const read of await Promise.allSettled(group)) if (read.status === 'rejected') throw read.reason;
  }

  const sectionsExpected = orderedRegions.filter(({ id }) => id !== grid?.region);
  const hasSection = ({ id }: Region) => result.sections.some((section) => section.id === id);
  // Widen the next view when approximate coordinates may have clipped text.
  for (const region of sectionsExpected.filter((r) => !hasSection(r))) {
    const box = compact && !whole ? undefined : region.box;
    await read({ regions: [region], ...(box ? { box } : {}), padding: 0.38, legend: headerRegions.includes(region.id) }, 'region');
    await save();
  }
  // The grid path already reads all successive horizontal bands. For a
  // region plan, review the source against its coverage before finalizing.
  if (!grid && !whole) {
    const proof = await sharp(source).resize({ width: 800, height: 1450, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
    const evidence = sectionsExpected.map(({ id, label }) => {
      const measured = result.sections.find((section) => section.id === id);
      return { id, label, sample: measured?.paragraphs[0]?.slice(0, 64),
        headers: measured?.tables[0]?.columns.slice(0, 8) };
    });
    const step = { phase: 'audit' as const, regions: sectionsExpected.map(({ id }) => id) };
    const format = '只输出 JSON：{"regions":[{"id":"new1","label":"遗漏内容","box":[0,0,1000,1000]}],"links":[{"from":"r1","to":"r2","label":"关系"}]}。为空时用 []。';
    let audit = await requestVision(options, step, proof, 'image/jpeg',
      `核对大区块和明确的跨区对应。目标：${JSON.stringify(options.goal)}。已读：${JSON.stringify(evidence)}。已有关系：${JSON.stringify(plan.links)}。`
      + '新增漏掉的区块或图例、脚注对应。片段明显来自相邻区块时，用原 ID 和正确 box。坐标 0–1000，不逐字校对。' + format);
    if (audit.issue === 'output_limit' || (!audit.issue && !Array.isArray(audit.value?.regions))) {
      const thumbnail = await sharp(source).resize({ width: 620, height: 1000, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 84 }).toBuffer();
      audit = await requestVision(options, step, thumbnail, 'image/jpeg',
        `目标：${JSON.stringify(options.goal)}。已读区块：${JSON.stringify(evidence.map(({ id, label }) => [id, label]))}。`
        + '只看布局，标出明显未读的区块和图中明确的跨区关系。坐标 0–1000。' + format);
    }
    if (audit.issue || !Array.isArray(audit.value?.regions)) {
      issue ??= audit.issue ?? 'invalid_response';
      result.missing.push('全图遗漏复核');
    } else {
      const additional = parseImagePlan(audit.value, false)?.regions ?? [];
      for (const region of additional.slice(0, 4)) {
        const current = orderedRegions.find(({ id }) => id === region.id);
        if (!current && orderedRegions.some(({ label }) => label === region.label)) continue;
        if (!current) {
          orderedRegions.push(region);
          sectionsExpected.push(region);
        }
        const recovered = await read({ regions: [current ?? region], box: region.box, padding: 0.28 }, 'region', true);
        if (!recovered && current && hasSection(current)) result.missing.push(current.label);
        await save();
      }
      result.missing.push(...additional.slice(4).map(({ label }) => label));
      const auditPlan = parseImagePlan({ regions: orderedRegions, links: audit.value?.links }, false);
      for (const link of auditPlan?.links ?? []) {
        if (!plan.links.some(({ from, to, label }) => from === link.from && to === link.to && label === link.label)) {
          plan.links.push(link);
        }
      }
    }
  }
  result.missing.push(...sectionsExpected.filter((r) => !hasSection(r)).map(({ label }) => label));
  if (grid && edges && legendLabels.length) {
    const swatches = await matchGridLegend(source, edges, grid.columns, legendLabels);
    if (swatches) {
      result.legend = swatches.legend;
      for (const item of result.items) item.tags = swatches.tags[item.id - 1] ?? [];
      if (result.items.some((item) => !item.tags?.length)) result.missing.push('部分卡片的图例标签');
      for (const link of plan.links) {
        const header = link.from === grid.region ? link.to : link.to === grid.region ? link.from : null;
        if (header && headerRegions.includes(header) && /图例|颜色|legend|color/i.test(link.label)) {
          result.links.push({ ...link, evidence: result.legend.map(({ label, color }) => `${color} ${label}`).join(' · ') });
        }
      }
    } else {
      result.missing.push('卡片与图例的颜色对应关系');
    }
  }
  const hasLink = (link: RegionLink) => result.links.some(({ from, to, label }) => from === link.from && to === link.to && label === link.label);
  const unverified = plan.links.filter((link) => !hasLink(link));
  for (const { ids, links } of groupRelations(unverified, compact)) {
    const regions = orderedRegions.filter(({ id }) => ids.has(id));
    await read({ regions, ...(compact ? {} : { box: unionBox(regions) }), padding: 0.24,
      verification: { links, attempt: 'group' } }, 'region');
    await save();
  }
  for (const link of unverified.filter((link) => !hasLink(link))) {
    const regions = orderedRegions.filter(({ id }) => id === link.from || id === link.to);
    await read({ regions, box: unionBox(regions), padding: 0.32,
      verification: { links: [link], attempt: 'detail' } }, 'region');
    if (!hasLink(link)) result.missing.push(link.label);
    await save();
  }
  if (result.items.length !== result.expectedItems) result.missing.push('部分卡片');
  result.missing = [...new Set(result.missing)];
  if (result.missing.length) result.issue = issue ?? 'invalid_response';
  await save();
  return result;
}

export function renderLanzVisionResult(result: LanzVisionExtraction, chinese: boolean): string {
  const literal = (text: string) => text.replace(/[&<>[\]|\\`*_#]/g, (character) => `&#${character.codePointAt(0)};`)
    .replace(/\r?\n/g, ' ');
  const heading = result.title || (chinese ? '图片提取结果' : 'Image extraction');
  const unreadable = chinese ? '原图未提供或未能辨认' : 'Absent or unreadable';
  const table = (columns: string[], rows: string[][]) => [
    `| ${columns.map(literal).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(literal).join(' | ')} |`),
    '',
  ];
  const sectionText = (sections: LanzVisionExtraction['sections']) => sections.flatMap((section) => [
    `## ${literal(section.label)}`,
    '',
    ...section.paragraphs.flatMap((paragraph) => [literal(paragraph), '']),
    ...section.tables.flatMap(({ columns, rows }) => table(columns, rows)),
  ]);
  const beforeItems = new Set(result.beforeItems);
  const itemColumns = chinese ? ['序号', '名称', '定义', '示例'] : ['#', 'Name', 'Description', 'Example'];
  if (result.legend.length) itemColumns.push(chinese ? '分类标签' : 'Categories');
  return [
    `# ${literal(heading)}`,
    '',
    ...sectionText(result.sections.filter(({ id }) => beforeItems.has(id))),
    ...(result.legend.length ? table(chinese ? ['颜色', '图例分类'] : ['Color', 'Category'],
      result.legend.map(({ color, label }) => [color, label])) : []),
    ...(result.items.length ? [
      chinese ? '## 主体内容' : '## Main content',
      '',
      ...table(itemColumns, result.items.map((item) => [
        String(item.id), item.name, item.description ?? unreadable, item.example ?? unreadable,
        ...(result.legend.length ? [item.tags?.length ? item.tags.join('、') : unreadable] : []),
      ])),
    ] : []),
    ...sectionText(result.sections.filter(({ id }) => !beforeItems.has(id))),
    ...(result.links.length ? [
      chinese ? '## 图中对应关系' : '## Relationships in the image',
      '',
      ...result.links.map(({ label, evidence }) => `- ${literal(label)} · ${literal(evidence)}`),
      '',
    ] : []),
    ...(result.missing.length ? [
      chinese ? '## 尚待核对' : '## Unverified content',
      '',
      ...result.missing.map((label) => `- ${literal(label)}`),
    ] : []),
    '',
  ].join('\n');
}
