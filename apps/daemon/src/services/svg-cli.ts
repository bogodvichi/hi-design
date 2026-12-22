import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { SVG_MASK_API, SVG_PATH_API, type SvgMaskRequest, type SvgMaskResponse, type SvgPathRequest, type SvgPathResponse } from '@open-design/contracts';

export async function runSvgCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    file: { type: 'string' }, 'daemon-url': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help || !values.file || positionals.length !== 1) {
    console.log('od svg <convert|unite|subtract|intersect|exclude> --file <shapes.json|-> [--json]\n' +
      'Supply a JSON array of shapes in back-to-front order, e.g. [{"type":"circle","cx":5,"cy":5,"r":4}].\n' +
      'od svg <outline|compound|split|divide|offset|simplify> --file <request.json|-> [--json]\n' +
      'Supply {shapes, stroke?:{width,cap?,join?,dash?}, distance?, tolerance?}.\n' +
      'od svg mask --file <request.json|-> [--json]  {source, indices, action, kind?} using zero-based SVG layer indices.\n' +
      'For a CSS mask, supply resolved: {id, kind} with the effective local definition.\n' +
      'Actions: create, release, enable, disable, link, unlink, type, isolate. Kinds: clip, alpha, luminance.');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const shapes = JSON.parse(readFileSync(values.file === '-' ? 0 : values.file, 'utf8').replace(/^\uFEFF/, ''));
  const mask = positionals[0] === 'mask';
  const request: SvgPathRequest | SvgMaskRequest = mask ? shapes :
    { ...(Array.isArray(shapes) ? { shapes } : shapes), operation: positionals[0] as SvgPathRequest['operation'] };
  const response = await fetch(new URL(mask ? SVG_MASK_API : SVG_PATH_API, await resolveBase(values)), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  });
  const result = await response.json() as SvgPathResponse | SvgMaskResponse;
  if (values.json) console.log(JSON.stringify(result));
  else if ('source' in result) console.log(result.source);
  else if ('paths' in result) console.log(result.paths.join('\n'));
  else console.error('SVG operation failed: ' + result.error);
  if (!response.ok || 'error' in result) process.exitCode = 1;
}
