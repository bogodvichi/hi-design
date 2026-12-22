import { SVG_MASK_API, SVG_PATH_API, type SvgMaskRequest, type SvgMaskResponse, type SvgPathRequest, type SvgPathResponse } from '@open-design/contracts';

export async function requestSvgMask(request: SvgMaskRequest, signal: AbortSignal): Promise<SvgMaskResponse> {
  const response = await fetch(SVG_MASK_API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
  if (!response.ok && response.status !== 422) throw new Error('HTTP ' + response.status);
  return response.json();
}

export async function requestSvgPaths(request: SvgPathRequest, signal: AbortSignal): Promise<SvgPathResponse> {
  const response = await fetch(SVG_PATH_API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
  if (!response.ok && response.status !== 422) throw new Error('HTTP ' + response.status);
  return response.json();
}
