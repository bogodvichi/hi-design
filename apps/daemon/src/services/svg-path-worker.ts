import { parentPort, workerData } from 'node:worker_threads';
import { SVGPathData, SVGShapes } from 'svg-pathdata';
import type { SvgPathOperand, SvgPathRequest, SvgPathResponse } from '@open-design/contracts';

function coordinate(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) > 1e9) throw new Error('Invalid SVG coordinate');
  return value;
}

function outline(shape: SvgPathOperand): SVGPathData {
  switch (shape.type) {
    case 'path':
      if (typeof shape.d !== 'string') throw new Error('Missing path data');
      return new SVGPathData(shape.d);
    case 'line':
      return SVGShapes.createPolyline([shape.x1, shape.y1, shape.x2, shape.y2].map(coordinate));
    case 'polyline':
    case 'polygon': {
      const closed = shape.type === 'polygon';
      if (!Array.isArray(shape.points) || shape.points.length < (closed ? 3 : 2)) throw new Error('Missing points');
      const coords = shape.points.flatMap(point => {
        if (!Array.isArray(point) || point.length !== 2) throw new Error('Invalid point');
        return point.map(coordinate);
      });
      return closed ? SVGShapes.createPolygon(coords) : SVGShapes.createPolyline(coords);
    }
    case 'circle':
    case 'ellipse': {
      const x = coordinate(shape.cx), y = coordinate(shape.cy);
      const rx = coordinate(shape.type === 'circle' ? shape.r : shape.rx);
      const ry = coordinate(shape.type === 'circle' ? shape.r : shape.ry);
      if (rx <= 0 || ry <= 0) throw new Error('Invalid radius');
      return SVGShapes.createEllipse(rx, ry, x, y);
    }
    case 'rect': {
      const x = coordinate(shape.x), y = coordinate(shape.y);
      const w = coordinate(shape.width), h = coordinate(shape.height);
      const rx = coordinate(shape.rx ?? shape.ry ?? 0);
      const ry = coordinate(shape.ry ?? shape.rx ?? 0);
      if (w <= 0 || h <= 0 || rx < 0 || ry < 0) throw new Error('Invalid rectangle');
      return SVGShapes.createRect(x, y, w, h, rx, ry);
    }
    default: throw new Error('Unsupported shape');
  }
}

async function operate({ operation, shapes, stroke, distance, tolerance }: SvgPathRequest): Promise<SvgPathResponse> {
  const closed = !['convert', 'outline', 'simplify', 'compound', 'split'].includes(operation);
  const paths: string[] = [];
  let count = 0;
  for (const shape of shapes) {
    const data = outline(shape).toAbs();
    if (data.commands[0]?.type !== SVGPathData.MOVE_TO) return { error: 'invalid' };
    count += data.commands.length;
    if (count > 4096) return { error: 'complex' };
    let open = false;
    for (const command of data.commands) {
      for (const value of Object.values(command)) if (typeof value === 'number') coordinate(value);
      if (closed && command.type === SVGPathData.MOVE_TO && open) return { error: 'open' };
      open = command.type !== SVGPathData.CLOSE_PATH;
    }
    if (closed && open) return { error: 'open' };
    paths.push(data.encode());
  }
  if (operation === 'convert') return { paths };

  // Only the isolated Boolean job pays the cost of loading the geometry engine.
  // Use Paper's worker environment to avoid probing for jsdom and native canvas.
  Object.defineProperty(globalThis, 'self', { value: globalThis, configurable: true });
  const { default: paper } = await import('paper');
  paper.setup(new paper.Size(1, 1));
  paper.settings.insertItems = false;
  const operands = paths.map((d, index) => {
    const { matrix, fillRule } = shapes[index]!;
    const path = new paper.CompoundPath(d);
    if (fillRule !== undefined && fillRule !== 'nonzero' && fillRule !== 'evenodd') throw new Error('Invalid fill rule');
    path.fillRule = fillRule ?? 'nonzero';
    if (matrix !== undefined) {
      if (!Array.isArray(matrix) || matrix.length !== 6) throw new Error('Invalid transform');
      matrix.forEach(coordinate);
      const [a, b, c, d] = matrix;
      if (a * d === b * c) throw new Error('Singular transform');
      path.transform(new paper.Matrix(...matrix));
    }
    return path;
  });
  const first = operands[0]!;
  const options = { insert: false };
  let results: paper.PathItem[];
  let sources: number[] | undefined;
  switch (operation) {
    case 'outline': {
      if (!stroke || !(coordinate(stroke.width) > 0) || !['butt', 'round', 'square'].includes(stroke.cap ?? 'butt') ||
        !['miter', 'round', 'bevel'].includes(stroke.join ?? 'miter')) return { error: 'invalid' };
      if (stroke.dash?.length) {
        if (!Array.isArray(stroke.dash) || stroke.dash.some(n => coordinate(n) < 0) || !stroke.dash.some(n => n > 0)) return { error: 'invalid' };
        const period = stroke.dash.reduce((a, b) => a + b, 0);
        if (first.length / period * stroke.dash.length > 2048) return { error: 'complex' };
        first.dashArray = stroke.dash;
        first.dashOffset = coordinate(stroke.dashOffset ?? 0);
      }
      results = [first.outline({ ...options, width: stroke.width, cap: stroke.cap ?? 'butt', join: stroke.join ?? 'miter',
        miterLimit: coordinate(stroke.miterLimit ?? 4) })];
      break;
    }
    case 'offset':
      if (!distance || Math.abs(coordinate(distance)) > 1e5) return { error: 'invalid' };
      results = [first.offset(distance, options)];
      break;
    case 'simplify': {
      if (!tolerance || coordinate(tolerance) <= 0 || tolerance > 1e4) return { error: 'invalid' };
      for (const sub of first.children as paper.Path[]) {
        if (sub.segments.length < 4) continue;
        const candidate = sub.clone({ insert: false }) as paper.Path;
        if (candidate.simplify(tolerance) && candidate.segments.length < sub.segments.length &&
          candidate.segments.length >= (sub.closed ? 3 : 2)) sub.segments = candidate.segments;
      }
      results = [first];
      break;
    }
    case 'compound':
      results = operands;
      break;
    case 'split':
      results = first.children as paper.Path[];
      if (results.length < 2) return { error: 'invalid' };
      break;
    case 'divide': {
      const second = operands[1]!;
      const overlap = first.intersect(second, options);
      if (overlap.isEmpty()) return { error: 'empty' };
      const pieces = [first.subtract(second, options), overlap, second.subtract(first, options)];
      sources = pieces.flatMap((item, i) => item.isEmpty() ? [] : [i === 0 ? 0 : 1]);
      results = pieces.filter(item => !item.isEmpty());
      break;
    }
    default: results = [first[operation](operands.slice(1), options)];
  }
  if (!results.length || results.some(item => item.isEmpty())) return { error: 'empty' };
  // Paper's pathData getter rounds to five places, which loses small details
  // when a path lives inside a scaled group. The precision overload is untyped.
  const output = results.map(item => (item as paper.PathItem & {
    getPathData(matrix: null, precision: number): string;
  }).getPathData(null, 10));
  if (output.some(d => !d)) return { error: 'empty' };
  const combined = output.join('');
  if (/NaN|Infinity/.test(combined)) return { error: 'failed' };
  if (combined.length > 512_000 || output.length > 512 || new SVGPathData(combined).commands.length > 8192) return { error: 'complex' };
  return { paths: operation === 'compound' ? [combined] : output, ...(sources && { sources }) };
}

operate(workerData).then(result => parentPort!.postMessage(result),
  () => parentPort!.postMessage({ error: 'invalid' }));
