import { rawRequest, UA, type Cookie, type RawRequestOptions, type RawResult } from '../http.js';
import { readSsoConfigFile, writeSsoConfigFile, type SsoSession } from './hicoo.js';

/** IRDMS 上游基址，可用环境变量覆盖。 */
export const IRDMS_BASE = (process.env.IRDMS_BASE || 'https://irdmspro.hikvision.com.cn').replace(/\/$/, '');

/** CAS 建立会话用的服务地址；该接口本身也用于连通性探测。 */
export const IRDMS_CURRENT_USER_URL = `${IRDMS_BASE}/webApi/irdms-basic-web/user/getCurrentUserInfo`;

const IRDMS_HOST = 'irdmspro.hikvision.com.cn';

/**
 * CAS 建会话必须使用 HTTP service URL。用 HTTPS service 会再次被 IRDMS
 * 弹回 SSO 登录页；业务请求随后仍可继续使用 HTTPS。
 */
const IRDMS_CAS_SERVICE_URL = IRDMS_CURRENT_USER_URL.replace(/^https:/i, 'http:');

const IRDMS_PROJECT_PAGE_ORIGIN = IRDMS_BASE;
const IRDMS_PROJECT_PAGE_PATH = '/singleProject/';
const IRDMS_PROJECT_CAS_SERVICE_URL = `${IRDMS_PROJECT_PAGE_ORIGIN.replace(/^https:/i, 'http:')}${IRDMS_PROJECT_PAGE_PATH}`;

/** hicoo SSO session 存在但无法建立 IRDMS 会话时抛出。 */
export class IrdmsUnauthorizedError extends Error {
  constructor(message = 'hicoo session not found, please login first') {
    super(message);
    this.name = 'IrdmsUnauthorizedError';
  }
}

export interface IrdmsSessionCookies {
  cookies: Cookie[];
}

export interface IrdmsRawResult {
  status: number;
  body: string;
  finalUrl: string;
  contentType: string;
}

type IrdmsRequest = (
  method: string,
  urlStr: string,
  cookies: Cookie[],
  opts?: RawRequestOptions,
) => Promise<RawResult>;

function projectNumberFromInput(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const projectNumber = value.trim();
  if (!projectNumber || projectNumber.length > 128 || /[\u0000-\u001f\u007f]/.test(projectNumber)) {
    return null;
  }
  return projectNumber;
}

/** Build the exact browser route for an IRDMS project number. */
export function buildIrdmsProjectUrl(value: unknown): string | null {
  const projectNumber = projectNumberFromInput(value);
  if (!projectNumber) return null;
  return `${IRDMS_PROJECT_PAGE_ORIGIN}${IRDMS_PROJECT_PAGE_PATH}#/angle/angle_project?routeName=angle_project&projNum=${encodeURIComponent(projectNumber)}`;
}

/** True only for a CAS redirect back to the IRDMS single-project entry page. */
export function isIrdmsProjectTicketUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const expectedOrigin = new URL(IRDMS_PROJECT_CAS_SERVICE_URL).origin;
    return url.protocol === 'http:'
      && url.origin === expectedOrigin
      && url.pathname === IRDMS_PROJECT_PAGE_PATH
      && !url.username
      && !url.password
      && !url.hash
      && url.searchParams.getAll('ticket').length === 1
      && Boolean(url.searchParams.get('ticket')?.startsWith('ST-'));
  } catch {
    return false;
  }
}

/**
 * Mint a one-time IRDMS browser login URL without consuming its CAS ticket.
 * The returned HTTP URL is intentional: IRDMS only accepts HTTP CAS service
 * callbacks. The hash route is client-side and does not affect CAS validation.
 */
export async function createIrdmsLaunchUrl(
  cookies: Cookie[],
  projectNumber: string,
  request: IrdmsRequest = rawRequest,
): Promise<string> {
  const projectUrl = buildIrdmsProjectUrl(projectNumber);
  if (!projectUrl) throw new Error('invalid IRDMS project number');
  if (!cookies?.length) throw new Error('hicoo login is required');

  const casLoginUrl = `https://sso.hikvision.com/login?service=${encodeURIComponent(IRDMS_PROJECT_CAS_SERVICE_URL)}&anchor_32768=`;
  const result = await request('GET', casLoginUrl, cookies, {
    stopRedirect: (nextUrl) => isIrdmsProjectTicketUrl(nextUrl),
  });
  if (!isIrdmsProjectTicketUrl(result.finalUrl)) {
    throw new Error('IRDMS login ticket could not be issued');
  }

  const ticketUrl = new URL(result.finalUrl);
  ticketUrl.hash = new URL(projectUrl).hash;
  return ticketUrl.toString();
}

const irdmsSessionLocks = new Map<string, Promise<unknown>>();

async function withIrdmsSessionLock<T>(dataDir: string, task: () => Promise<T>): Promise<T> {
  const key = `irdms:${dataDir}`;
  const previous = irdmsSessionLocks.get(key) ?? Promise.resolve();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const chained = previous.catch(() => {}).then(() => gate);
  irdmsSessionLocks.set(key, chained);
  try {
    await previous.catch(() => {});
    return await task();
  } finally {
    release?.();
    if (irdmsSessionLocks.get(key) === chained) irdmsSessionLocks.delete(key);
  }
}

function isIrdmsCookie(cookie: Cookie): boolean {
  const domain = cookie.domain.replace(/^\./, '').toLowerCase();
  return domain === IRDMS_HOST || domain.endsWith(`.${IRDMS_HOST}`);
}

function hicooCookieHeader(cookies: Cookie[]): string {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

/** IRDMS 上游统一请求头；cookies 已由会话守卫解析为业务域名有效 cookies。 */
function irdmsHeaders(cookies: Cookie[], contentType = 'application/json'): Record<string, string> {
  return {
    Cookie: hicooCookieHeader(cookies),
    'Content-Type': contentType,
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    'User-Agent': UA,
    Referer: `${IRDMS_BASE}/`,
  };
}

function isIrdmsRedirect(result: { finalUrl: string; contentType?: unknown; body: string }): boolean {
  try {
    if (/^sso\.hikvision\.com(?:\.cn)?$/i.test(new URL(result.finalUrl).hostname)) return true;
  } catch {
    // A malformed final URL cannot itself prove a redirect.
  }
  const contentType = String(result.contentType ?? '');
  return contentType.toLowerCase().includes('text/html')
    && /sso\.hikvision\.com(?:\.cn)?\/login/i.test(result.body);
}

function toIrdmsResult(result: {
  status: number;
  body: string;
  finalUrl: string;
  headers?: any;
}): IrdmsRawResult {
  return {
    status: result.status,
    body: result.body,
    finalUrl: result.finalUrl,
    contentType: String(result.headers?.['content-type'] ?? ''),
  };
}

async function createIrdmsSession(dataDir: string): Promise<IrdmsSessionCookies> {
  const session = readSsoConfigFile(dataDir);
  if (!session?.cookies?.length) {
    throw new IrdmsUnauthorizedError();
  }

  const serviceUrl = `${IRDMS_CAS_SERVICE_URL}?_t=${Math.floor(Date.now() / 1000)}`;
  const casLoginUrl = `https://sso.hikvision.com/login?service=${encodeURIComponent(serviceUrl)}&anchor_32768=`;
  const cas = await rawRequest('GET', casLoginUrl, session.cookies);
  const cookies = cas.cookies.filter(isIrdmsCookie);
  if (!cookies.length) {
    throw new IrdmsUnauthorizedError('CASTGC expired, please login hicoo first');
  }

  const userInfoResult = toIrdmsResult(await rawRequest('GET', `${IRDMS_CURRENT_USER_URL}?_t=${Math.floor(Date.now() / 1000)}`, [], {
    extraHeaders: irdmsHeaders(cookies),
  }));
  if (isIrdmsRedirect(userInfoResult)) {
    throw new IrdmsUnauthorizedError('IRDMS cookies did not establish a valid session');
  }
  let useInfo: unknown;
  try {
    useInfo = JSON.parse(userInfoResult.body);
  } catch {
    // A transient non-JSON userinfo response should not invalidate usable IRDMS cookies.
  }

  writeSsoConfigFile(dataDir, {
    ...session,
    irdms: {
      cookies,
      useInfo,
      loginAt: Date.now(),
    },
  });
  return { cookies };
}

function invalidateIrdmsSession(dataDir: string): void {
  const session = readSsoConfigFile(dataDir);
  if (!session?.irdms) return;
  const { irdms: _removed, ...nextSession } = session;
  writeSsoConfigFile(dataDir, nextSession);
}

/** 读取缓存的 IRDMS cookies；没有缓存时用 hicoo SSO 的 CASTGC 建立。 */
export async function ensureIrdmsSession(dataDir: string): Promise<IrdmsSessionCookies> {
  return withIrdmsSessionLock(dataDir, async () => {
    const cached = (readSsoConfigFile(dataDir)?.irdms?.cookies ?? []).filter(isIrdmsCookie);
    if (cached.length) {
      return { cookies: cached };
    }
    return createIrdmsSession(dataDir);
  });
}

/** 清掉失效缓存后重建 IRDMS cookies；调用方负责避免普通路径频繁触发。 */
export async function refreshIrdmsSession(dataDir: string): Promise<IrdmsSessionCookies> {
  return withIrdmsSessionLock(dataDir, async () => createIrdmsSession(dataDir));
}

/** IRDMS 统一 GET：会话失效时自动重建并重试一次。 */
export async function irdmsGet(dataDir: string, url: string): Promise<IrdmsRawResult> {
  const { cookies } = await ensureIrdmsSession(dataDir);
  const result = toIrdmsResult(await rawRequest('GET', url, [], {
    extraHeaders: irdmsHeaders(cookies),
  }));
  if (!isIrdmsRedirect(result)) return result;

  invalidateIrdmsSession(dataDir);
  const refreshed = await refreshIrdmsSession(dataDir);
  return toIrdmsResult(await rawRequest('GET', url, [], {
    extraHeaders: irdmsHeaders(refreshed.cookies),
  }));
}

async function irdmsPostWithBody(
  dataDir: string,
  url: string,
  body: string | undefined,
  contentType: string,
  cookies?: Cookie[],
): Promise<IrdmsRawResult> {
  const sessionCookies = cookies ?? (await ensureIrdmsSession(dataDir)).cookies;
  const result = toIrdmsResult(await rawRequest('POST', url, [], {
    ...(body === undefined ? {} : { body }),
    extraHeaders: irdmsHeaders(sessionCookies, contentType),
  }));
  if (!isIrdmsRedirect(result)) return result;

  invalidateIrdmsSession(dataDir);
  const refreshed = await refreshIrdmsSession(dataDir);
  return toIrdmsResult(await rawRequest('POST', url, [], {
    ...(body === undefined ? {} : { body }),
    extraHeaders: irdmsHeaders(refreshed.cookies, contentType),
  }));
}

/** IRDMS 统一 POST（JSON body）：会话失效时自动重建并重试一次。 */
export async function irdmsPost(
  dataDir: string,
  url: string,
  payload?: unknown,
  cookies?: Cookie[],
): Promise<IrdmsRawResult> {
  return irdmsPostWithBody(
    dataDir,
    url,
    payload === undefined ? undefined : JSON.stringify(payload),
    'application/json',
    cookies,
  );
}

/** IRDMS 统一 POST（表单 body）：上游 FormData 接口使用 application/x-www-form-urlencoded。 */
export async function irdmsFormPost(
  dataDir: string,
  url: string,
  payload: Record<string, string | number | undefined | null> = {},
): Promise<IrdmsRawResult> {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    form.set(key, String(value));
  }
  return irdmsPostWithBody(
    dataDir,
    url,
    form.toString(),
    'application/x-www-form-urlencoded',
  );
}
