import type { IrdmsLaunchResponse } from '@open-design/contracts';
import { openExternalUrl } from '../providers/registry';

const IRDMS_PROJECT_ORIGIN = 'https://irdmspro.hikvision.com.cn';
const IRDMS_PROJECT_PATH = '/singleProject/';

export function buildIrdmsProjectUrl(projectNumber: string): string | null {
  const value = projectNumber.trim();
  if (!value) return null;
  return `${IRDMS_PROJECT_ORIGIN}${IRDMS_PROJECT_PATH}#/angle/angle_project?routeName=angle_project&projNum=${encodeURIComponent(value)}`;
}

function isIrdmsLaunchUrl(value: unknown, targetUrl: string): value is string {
  if (typeof value !== 'string') return false;
  try {
    const target = new URL(targetUrl);
    const actual = new URL(value);
    return (actual.protocol === 'http:' || actual.protocol === 'https:')
      && actual.hostname === target.hostname
      && actual.pathname === target.pathname
      && !actual.username
      && !actual.password
      && actual.hash === target.hash
      && actual.searchParams.getAll('ticket').length === 1
      && Boolean(actual.searchParams.get('ticket')?.startsWith('ST-'));
  } catch {
    return false;
  }
}

/**
 * Open an IRDMS project in the system browser. The daemon mints a CAS service
 * ticket so the browser can establish the IRDMS session without another login.
 */
export async function openIrdmsProject(projectNumber: string): Promise<boolean> {
  const targetUrl = buildIrdmsProjectUrl(projectNumber);
  if (!targetUrl) return false;

  let launchUrl = targetUrl;
  try {
    const response = await fetch('/api/auth/irdms/launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectNumber: projectNumber.trim() }),
      cache: 'no-store',
    });
    if (response.ok) {
      const body = await response.json().catch(() => null) as Partial<IrdmsLaunchResponse> | null;
      if (body?.ok === true && isIrdmsLaunchUrl(body.launchUrl, targetUrl)) {
        launchUrl = body.launchUrl;
      }
    }
  } catch {
    // Fall back to the normal IRDMS sign-in flow.
  }

  return openExternalUrl(launchUrl);
}
