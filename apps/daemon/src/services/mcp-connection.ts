import { randomUUID } from 'node:crypto';
import * as tls from 'node:tls';
import { Agent, fetch as systemFetch } from 'undici';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpConnectionResult } from '@open-design/contracts';
import type { McpServerConfig } from '../mcp-config.js';
import { getToken, isTokenExpired } from '../mcp-tokens.js';
import { hdwPost, fetchHiMindMcpToken, fetchAiResearchMcpToken } from '../http/hdw.js';
import { DEFAULT_HIMIND_MCP_PROXY_URL } from '../runtimes/himind-mcp-bridge.js';
import { DEFAULT_AI_RESEARCH_MCP_URL } from '../runtimes/ai-research-mcp-bridge.js';
import { resolveActiveManagedMcpBridges } from '../managed-mcp-bridges.js';
import { refreshMcpAccessToken } from './mcp-oauth-tokens.js';

export function mcpConnectionConfigKey(server: McpServerConfig): string {
  return JSON.stringify([server.transport, server.command, server.args, server.env,
    server.url, server.headers, server.authMode, server.templateId]);
}

/** Checks protocol initialization and tool discovery; never invokes a business tool. */
export async function probeMcpConnection(server: McpServerConfig, options: {
  dataDir: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<McpConnectionResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const client = new Client({ name: 'hidesign-connection-check', version: '1.0.0' }, { capabilities: {} });
  let transport: Transport | undefined;
  let dispatcher: Agent | undefined;
  let closePromise: Promise<unknown> | undefined;
  let oauthChallenge = false;
  const close = () => {
    closePromise ??= Promise.allSettled([client.close(), transport?.close()]);
    return closePromise;
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    if (server.transport === 'stdio') {
      transport = new StdioClientTransport({ command: server.command!, args: server.args ?? [],
        env: { ...getDefaultEnvironment(), ...server.env }, stderr: 'ignore' });
    } else {
      const managed = resolveActiveManagedMcpBridges([{ ...server, enabled: true }])[0];
      let fetchImpl = options.fetchImpl ?? fetch;
      if (managed?.env?.NODE_USE_SYSTEM_CA === '1' && !options.fetchImpl) {
        const { getCACertificates } = tls as typeof tls & { getCACertificates(type: 'default' | 'system'): string[] };
        dispatcher = new Agent({ connect: { ca: [...getCACertificates('default'), ...getCACertificates('system')] } });
        fetchImpl = ((url, init) => systemFetch(String(url), { ...init, dispatcher: dispatcher! } as Parameters<typeof systemFetch>[1]) as unknown as Promise<Response>) as typeof fetch;
      }
      const token = await getToken(options.dataDir, server.id);
      const managedToken = managed?.cliArgs[1] === 'himind' ? fetchHiMindMcpToken
        : managed?.cliArgs[1] === 'ai-research' ? fetchAiResearchMcpToken : null;
      let accessToken = token && !isTokenExpired(token) ? token.accessToken : undefined;
      const manualAuthorization = Boolean(new Headers(server.headers).get('authorization')?.trim());
      if (!managedToken && !manualAuthorization && server.authMode !== 'none' && token && isTokenExpired(token) && token.refreshToken) {
        try {
          const refreshed = await refreshMcpAccessToken(options.dataDir, server.id, token,
            (url, init) => fetchImpl(url, { ...init, signal }));
          accessToken = refreshed?.accessToken;
        } catch { signal.throwIfAborted(); }
      }
      // The central service still verifies the current OA session and token audience.
      const tokenFetch = async () => {
        const value = await managedToken!(options.dataDir, `probe-${randomUUID()}`, (path, body, cookies) => hdwPost(path, body, cookies, { signal }));
        if (!value) throw Object.assign(new Error('MCP_AUTH_REQUIRED'), { code: 401 });
        signal.throwIfAborted();
        return value.accessToken;
      };
      if (managedToken) accessToken = await tokenFetch();
      const authenticatedFetch: typeof fetch = async (url, init) => {
        const headers = new Headers(init?.headers);
        new Headers(server.headers).forEach((value, key) => headers.set(key, value));
        if (managedToken || (!headers.has('authorization') && server.authMode !== 'none' && accessToken)) {
          headers.set('authorization', `Bearer ${accessToken}`);
        }
        const request = { ...init, headers, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal };
        const response = await fetchImpl(url, request);
        if (!managedToken && !manualAuthorization && server.authMode !== 'none' && response.status === 401
          && /(?:^|,\s*)Bearer\b/i.test(response.headers.get('www-authenticate') ?? '')) oauthChallenge = true;
        if (response.status !== 401 || !managedToken) return response;
        await response.body?.cancel();
        headers.set('authorization', `Bearer ${await tokenFetch()}`);
        return fetchImpl(url, request);
      };
      const url = managed?.cliArgs[1] === 'himind' ? process.env.OD_HIMIND_MCP_PROXY_URL ?? DEFAULT_HIMIND_MCP_PROXY_URL
        : managed?.cliArgs[1] === 'ai-research' ? process.env.OD_AI_RESEARCH_MCP_URL ?? DEFAULT_AI_RESEARCH_MCP_URL : server.url!;
      transport = (server.transport === 'sse'
        ? new SSEClientTransport(new URL(url), { fetch: authenticatedFetch })
        : new StreamableHTTPClientTransport(new URL(url), { fetch: authenticatedFetch })) as unknown as Transport;
    }
    await client.connect(transport, { signal });
    if (!client.getServerCapabilities()?.tools) {
      return { status: 'failed', checkedAt: new Date().toISOString(), error: 'MCP_NO_TOOLS' };
    }
    let cursor: string | undefined;
    let toolCount = 0;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { signal });
      toolCount += page.tools.length;
      cursor = page.nextCursor;
    } while (cursor);
    signal.throwIfAborted();
    return { status: 'ready', checkedAt: new Date().toISOString(), toolCount };
  } catch (error) {
    const auth = !signal.aborted && oauthChallenge;
    return { status: auth ? 'auth-required' : 'failed', checkedAt: new Date().toISOString(),
      error: signal.aborted ? 'MCP_CONNECTION_TIMEOUT' : auth ? 'MCP_AUTH_REQUIRED' : 'MCP_CONNECTION_FAILED' };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', close);
    await close();
    await dispatcher?.close();
  }
}
