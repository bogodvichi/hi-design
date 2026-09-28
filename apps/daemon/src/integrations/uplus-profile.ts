import { createCipheriv, pbkdf2Sync } from 'node:crypto';

const UPLUS_ORIGIN = 'http://uplus.hikvision.com.cn';
const UPLUS_LOGIN_URL = `${UPLUS_ORIGIN}/api/v2/a/auth/login`;
const UPLUS_LOGIN_TIMEOUT_MS = 10_000;
const UPLUS_PASSWORD_SECRET = 'a33c970a7e99a981707d035bdcf6c5a4';
const UPLUS_PASSWORD_IV = 'efc7a08ddd8caeb63b0952121d7d57f7';
const UPLUS_PASSWORD_SALT = 'uplus';

export type UplusAvatarResult =
  | { ok: true; avatarUrl: string | null }
  | { ok: false };

export interface UplusProfileDeps {
  request?: typeof fetch;
}

function normalizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), UPLUS_ORIGIN);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function encryptUplusPassword(password: string): string {
  const key = pbkdf2Sync(
    UPLUS_PASSWORD_SECRET,
    UPLUS_PASSWORD_SALT,
    1_000,
    16,
    'sha1',
  );
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.from(UPLUS_PASSWORD_IV, 'hex'));
  return Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]).toString('base64');
}

/**
 * Resolve the avatar while the user is already submitting their OA credentials
 * to OpenDesign. The UPlus password protocol is reproduced in-memory; neither
 * the encrypted password nor the returned UPlus token is persisted.
 */
export async function fetchUplusAvatarOnLogin(
  username: string,
  password: string,
  deps: UplusProfileDeps = {},
): Promise<UplusAvatarResult> {
  const expectedUsername = username.trim().toLowerCase();
  if (!expectedUsername || !password) return { ok: false };

  try {
    const response = await (deps.request ?? fetch)(UPLUS_LOGIN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        username: username.trim(),
        password: encryptUplusPassword(password),
      }),
      signal: AbortSignal.timeout(UPLUS_LOGIN_TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false };

    const payload = await response.json() as {
      code?: unknown;
      data?: { list?: unknown };
    };
    const profile = payload.code === 1 && Array.isArray(payload.data?.list)
      ? payload.data.list[0] as { user_name?: unknown; avatar_url?: unknown } | undefined
      : undefined;
    const actualUsername = typeof profile?.user_name === 'string'
      ? profile.user_name.trim().toLowerCase()
      : '';
    if (!profile || actualUsername !== expectedUsername) return { ok: false };

    return { ok: true, avatarUrl: normalizeAvatarUrl(profile.avatar_url) };
  } catch {
    // Avatar enrichment is optional; OA login remains the source of truth.
    return { ok: false };
  }
}
