import sharp from 'sharp';

export type Box = [number, number, number, number];
export type Region = { id: string; label: string; box: Box };
export type RegionLink = { from: string; to: string; label: string };
export type Grid = { rows: number; columns: number; region: string };
export type ImagePlan = {
  title: string;
  layout: string;
  whole: boolean;
  regions: Region[];
  links: RegionLink[];
  grid: Grid | null;
};
export type ReadSection = {
  id: string;
  paragraphs: string[];
  tables: { columns: string[]; rows: string[][] }[];
};
export type ReadLink = RegionLink & { evidence: string };

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function textField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => textField(item) ?? []) : [];
}

function readBox(value: unknown): Box | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => Number.isInteger(v) && v >= 0 && v <= 1000)) return null;
  const [left, top, right, bottom] = value as Box;
  return right > left && bottom > top ? [left, top, right, bottom] : null;
}

export function parseImagePlan(value: Record<string, unknown> | undefined, scoped: boolean): ImagePlan | null {
  if (!value || !Array.isArray(value.regions) || value.regions.length === 0 || value.regions.length > 24) return null;
  const regions = new Map<string, Region>();
  const included = new Set<string>();
  for (const entry of value.regions) {
    const raw = record(entry);
    const id = textField(raw?.id);
    const label = textField(raw?.label);
    const box = readBox(raw?.box);
    if (!id || !/^[a-zA-Z0-9_-]{1,24}$/.test(id) || !label || !box || regions.has(id)) return null;
    regions.set(id, { id, label, box });
    if (!scoped || raw?.include !== false) included.add(id);
  }
  const links: RegionLink[] = [];
  for (const entry of Array.isArray(value.links) ? value.links : []) {
    const pair = record(entry);
    const from = textField(pair?.from);
    const to = textField(pair?.to);
    const label = textField(pair?.label);
    if (!from || !to || !label || from === to || !regions.has(from) || !regions.has(to)
      || (!included.has(from) && !included.has(to))) continue;
    if (!links.some((link) => link.from === from && link.to === to && link.label === label)) links.push({ from, to, label });
  }
  // Dependencies supply reading context even when the goal focuses on one region.
  const selected = [...regions.values()].filter(({ id }) => included.has(id)
    || links.some((link) => link.from === id || link.to === id));
  if (!selected.length) return null;
  const candidate = record(value.grid);
  const gridRegion = textField(candidate?.region);
  const rows = candidate?.rows;
  const columns = candidate?.columns;
  const grid = !scoped && gridRegion && included.has(gridRegion)
    && typeof rows === 'number' && Number.isInteger(rows) && rows >= 4 && rows <= 24
    && typeof columns === 'number' && Number.isInteger(columns) && columns >= 1 && columns <= 8
    && rows * columns >= 20 ? { region: gridRegion, rows, columns } : null;
  return { title: textField(value.title) ?? '', layout: textField(value.layout) ?? '',
    whole: value.mode === 'whole', regions: selected, links, grid };
}

export function parseSections(value: unknown, allowedIds: ReadonlySet<string>): ReadSection[] {
  if (!Array.isArray(value)) return [];
  const sections = new Map<string, ReadSection>();
  for (const entry of value) {
    const raw = record(entry);
    const id = textField(raw?.id);
    if (!id || !allowedIds.has(id) || sections.has(id)) continue;
    const paragraphs = textList(raw?.paragraphs);
    const tables = [];
    for (const table of Array.isArray(raw?.tables) ? raw.tables : []) {
      const structured = record(table);
      const columns = textList(structured?.columns);
      if (!columns.length || !Array.isArray(structured?.rows)) continue;
      const rows = structured.rows.filter((row): row is string[] => Array.isArray(row)
        && row.length === columns.length && row.every((cell) => typeof cell === 'string'));
      if (rows.length) tables.push({ columns, rows });
    }
    if (paragraphs.length || tables.length) sections.set(id, { id, paragraphs, tables });
  }
  return [...sections.values()];
}

export function parseLinks(value: unknown, expected: readonly RegionLink[]): ReadLink[] {
  if (!Array.isArray(value)) return [];
  return expected.flatMap((link) => {
    const uniquePair = expected.filter(({ from, to }) => from === link.from && to === link.to).length === 1;
    const found = value.map(record).find((item) => item?.from === link.from && item?.to === link.to && item?.verified === true
      && (item.label === link.label || (uniquePair && !item.label)));
    const evidence = textField(found?.evidence);
    return evidence ? [{ ...link, evidence }] : [];
  });
}

export function unionBox(regions: readonly Region[]): Box {
  return regions.reduce<Box>((acc, { box }) => [
    Math.min(acc[0], box[0]), Math.min(acc[1], box[1]),
    Math.max(acc[2], box[2]), Math.max(acc[3], box[3]),
  ], [1000, 1000, 0, 0]);
}

export function pixelBox(box: Box, width: number, height: number, padding = 0.08) {
  const dx = (box[2] - box[0]) * padding;
  const dy = (box[3] - box[1]) * padding;
  const left = Math.max(0, Math.floor((box[0] - dx) * width / 1000));
  const top = Math.max(0, Math.floor((box[1] - dy) * height / 1000));
  const right = Math.min(width, Math.ceil((box[2] + dx) * width / 1000));
  const bottom = Math.min(height, Math.ceil((box[3] + dy) * height / 1000));
  return { left, top, width: right - left, height: bottom - top };
}

type Color = [number, number, number];
type ColorSpan = { x: number; width: number; color: Color };
const distance = (a: Color, b: Color) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function colorSpans(data: Buffer, width: number, y: number, left: number, right: number, minimum: number): ColorSpan[] {
  const spans: ColorSpan[] = [];
  let start = left;
  let tone: Color | null = null;
  for (let x = left; x <= right; x++) {
    const i = (y * width + x) * 3;
    const pixel: Color = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    const saturated = x < right && Math.max(...pixel) - Math.min(...pixel) >= 36;
    if (tone && saturated && distance(tone, pixel) < 38) continue;
    if (tone && x - start >= minimum) spans.push({ x: start, width: x - start, color: tone });
    tone = saturated ? pixel : null;
    start = x;
  }
  return spans;
}

/** Match repeated card swatches to the colors sampled from the actual legend. */
export async function matchGridLegend(
  source: Buffer,
  edges: readonly number[],
  columns: number,
  labels: readonly string[],
): Promise<{ legend: { label: string; color: string }[]; tags: string[][] } | null> {
  if (labels.length < 2 || labels.length > 12 || new Set(labels).size !== labels.length) return null;
  const { data, info } = await sharp(source).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width } = info;
  let palette: ColorSpan[] = [];
  let bestWidth = 0;
  for (let y = 0; y < edges[0]!; y++) {
    const spans = colorSpans(data, width, y, 0, width, Math.max(8, width * 0.025));
    if (spans.length !== labels.length) continue;
    const coverage = spans.reduce((sum, span) => sum + span.width, 0);
    if (coverage > bestWidth) {
      palette = spans;
      bestWidth = coverage;
    }
  }
  if (bestWidth < width * 0.35 || palette.some((a, i) => palette.slice(i + 1).some((b) => distance(a.color, b.color) < 32))) return null;
  const tags: string[][] = [];
  for (let row = 0; row < edges.length - 1; row++) {
    const first = edges[row]!;
    const rowHeight = edges[row + 1]! - first;
    for (let col = 0; col < columns; col++) {
      const left = Math.floor(col * width / columns);
      const right = Math.floor((col + 1) * width / columns);
      let best: string[] = [];
      for (let y = first; y < first + rowHeight * 0.16; y++) {
        const spans = colorSpans(data, width, y, left, right, Math.max(5, (right - left) * 0.048));
        const matches = spans.flatMap((span) => {
          const nearest = palette.map((sample, index) => ({ index, error: distance(span.color, sample.color) }))
            .sort((a, b) => a.error - b.error);
          return nearest[0]!.error <= 48 && nearest[1]!.error - nearest[0]!.error >= 12 ? [labels[nearest[0]!.index]!] : [];
        });
        const unique = [...new Set(matches)];
        if (unique.length > best.length) best = unique;
      }
      tags.push(best);
    }
  }
  return { legend: palette.map((swatch, index) => ({
    label: labels[index]!,
    color: '#' + swatch.color.map((value) => value.toString(16).padStart(2, '0')).join(''),
  })), tags };
}
