import { refreshAccessToken } from '../mcp-oauth.js';
import { replaceTokenIfCurrent, type StoredMcpToken } from '../mcp-tokens.js';

/** Reuse the original OAuth client and resource when renewing a saved grant. */
export async function refreshMcpAccessToken(dataDir: string, serverId: string, current: StoredMcpToken, fetchImpl: typeof fetch = fetch): Promise<StoredMcpToken | null> {
  if (!current.refreshToken || !current.tokenEndpoint || !current.clientId) return null;
  const response = await refreshAccessToken({
    tokenEndpoint: current.tokenEndpoint,
    clientId: current.clientId,
    refreshToken: current.refreshToken,
    ...(current.clientSecret ? { clientSecret: current.clientSecret } : {}),
    ...(current.scope ? { scope: current.scope } : {}),
    ...(current.resourceUrl ? { resource: current.resourceUrl } : {}),
  }, fetchImpl);
  const next: StoredMcpToken = {
    ...current,
    accessToken: response.access_token,
    refreshToken: response.refresh_token ?? current.refreshToken,
    tokenType: response.token_type ?? 'Bearer',
    ...(response.scope ? { scope: response.scope } : {}),
    savedAt: Date.now(),
  };
  delete next.expiresAt;
  if (typeof response.expires_in === 'number') next.expiresAt = Date.now() + response.expires_in * 1000;
  return await replaceTokenIfCurrent(dataDir, serverId, current, next) ? next : null;
}
