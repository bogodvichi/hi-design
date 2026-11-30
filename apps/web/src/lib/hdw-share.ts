import type { HdwRuntimeConfigResponse } from '@open-design/contracts';

export async function fetchHdwSharePublicBase(signal?: AbortSignal): Promise<string> {
  const response = await fetch('/api/hdw/runtime-config', { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json() as Partial<HdwRuntimeConfigResponse>;
  const publicBase = typeof data.sharePublicBase === 'string'
    ? data.sharePublicBase.trim().replace(/\/+$/, '')
    : '';
  if (!/^https?:\/\//i.test(publicBase)) throw new Error('Invalid HDW share public base');
  return publicBase;
}
