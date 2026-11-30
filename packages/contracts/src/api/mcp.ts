// External MCP (Model Context Protocol) server configuration.
//
// HiDesign acts as an MCP CLIENT here: the user configures one or more
// external MCP servers (stdio, SSE, or streamable HTTP), and the daemon
// surfaces those servers to the underlying agent (Claude Code, ACP agents,
// etc.) at spawn time so the agent can call their tools.
//
// This file is the wire-level shape between the web UI and the daemon. The
// daemon persists the same shape to <dataDir>/mcp-config.json and rewrites
// per-spawn config files (e.g. project-cwd `.mcp.json` for Claude Code).

import type { CloudResourceWorkspaceContext } from './community.js';

export type McpTransport = 'stdio' | 'sse' | 'http';
export type McpAuthMode = 'none' | 'oauth';

export interface McpConnectionResult {
  status: 'ready' | 'auth-required' | 'failed';
  checkedAt: string;
  toolCount?: number;
  error?: 'MCP_AUTH_REQUIRED' | 'MCP_CONNECTION_TIMEOUT' | 'MCP_NO_TOOLS' | 'MCP_CONNECTION_FAILED';
}

export interface McpLocalCredentials {
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpConnectionProbeRequest {
  /** Values stay on this device and are never uploaded to a community template. */
  credentials?: McpLocalCredentials;
}

export interface McpServerConfig {
  /** Last daemon-verified handshake and complete tool-discovery result. */
  connection?: McpConnectionResult;
  /** Stable slug (lowercase, alphanumeric + dash/underscore). Doubles as the
   * MCP server name passed to agents. */
  id: string;
  /** Optional human label shown in the UI. Falls back to `id`. */
  label?: string;
  /** Optional template id this entry was instantiated from. Lets the UI
   * render the template's logo/help text without re-deriving from the URL. */
  templateId?: string;
  /** Daemon-assigned stable local account identity; independent of project/team. */
  ownerAccountId?: string;
  cloudResourceId?: string;
  cloudHomeWorkspaceId?: string;
  /** Legacy installer membership retained for compatibility. */
  ownerMemberId?: string;
  /** Legacy installation workspace, not the connection ownership boundary. */
  workspaceId?: string;
  /** Transport selector. `http` is "streamable HTTP" per MCP spec; `sse` is
   * the older Server-Sent-Events variant some servers (Higgsfield) still
   * publish. Both flow through the same upstream URL field. */
  transport: McpTransport;
  /** Master enable switch. Disabled entries are persisted but skipped at
   * spawn so users can keep credentials around without them being wired into
   * every run. */
  enabled: boolean;
  /** HTTP/SSE only: whether HiDesign should offer its managed OAuth flow.
   * `none` means no daemon-managed OAuth; credentials, if any, are supplied
   * by headers or by a trusted local server. */
  authMode?: McpAuthMode;

  // ── stdio ──
  command?: string;
  args?: string[];
  env?: Record<string, string>;

  // ── sse / http ──
  url?: string;
  headers?: Record<string, string>;
}

export interface McpConfig {
  servers: McpServerConfig[];
}

/** An optional environment variable / header field a template needs the user
 * to supply before the server can start. The UI renders these as inputs. */
export interface McpTemplateField {
  key: string;
  label?: string;
  required?: boolean;
  placeholder?: string;
  /** Render the value with a password-style input (api keys, tokens). */
  secret?: boolean;
}

/** Coarse-grained category used to group templates in the picker UI so the
 * 30+ built-in entries stay scannable. Stable string union — adding a new
 * category requires a matching entry in `CATEGORY_ORDER` on the web side
 * so the group has a label / display order. */
export type McpTemplateCategory =
  | 'image-generation'
  | 'image-editing'
  | 'web-capture'
  | 'design-systems'
  | 'ui-components'
  | 'data-viz'
  | 'publishing'
  | 'utilities';

/** A built-in MCP server preset surfaced in the Settings UI's "Add MCP
 * server" picker. Selecting one fills in the form with defaults; the
 * resulting `McpServerConfig` is saved like any custom entry. */
export interface McpTemplate {
  id: string;
  label: string;
  description: string;
  /** Optional community-card logo key. Unknown values are ignored by the UI
   * and fall back to a deterministic built-in MCP logo. */
  logoKey?: string;
  transport: McpTransport;
  /** HTTP/SSE only. Defaults are inferred by URL when omitted. */
  authMode?: McpAuthMode;
  /** Picker grouping. Required so the UI can always find a home for the
   * template — fall back to `utilities` for true grab-bag entries. */
  category: McpTemplateCategory;
  /** Marketing-grade homepage / docs URL. Optional. */
  homepage?: string;
  /** A one-liner the user can paste into the chat composer to try this MCP
   * server end-to-end. Surfaced in the Settings UI both inside the picker
   * and inline on each saved row, so the user always has at least one
   * concrete idea of what tools this server unlocks. Optional. */
  example?: string;

  // stdio template defaults
  command?: string;
  args?: string[];
  envFields?: McpTemplateField[];

  // sse / http template defaults
  url?: string;
  headerFields?: McpTemplateField[];
}

export interface McpServersResponse {
  servers: McpServerConfig[];
  templates: McpTemplate[];
}

export interface UpdateMcpServersRequest {
  servers: McpServerConfig[];
}

// ─────────────────────────────────────────────────────────────────────
// Daemon-owned OAuth flow for HTTP / SSE MCP servers.
//
// The daemon hosts the OAuth client end-to-end so cloud deployments work
// without a transient `localhost:<port>` listener and so the issued token
// survives across agent turns. Tokens are persisted server-side and are
// injected as `Authorization: Bearer …` headers into the per-spawn
// `.mcp.json` the daemon writes for Claude Code.
// ─────────────────────────────────────────────────────────────────────

/** Body for `POST /api/mcp/oauth/start`. */
export interface StartMcpOAuthRequest {
  /** id of an already-saved McpServerConfig (transport must be http or sse). */
  serverId: string;
}

/** Response from `POST /api/mcp/oauth/start`. The web UI should
 * `window.open(authorizeUrl, '_blank', 'noopener,noreferrer=no')` so the
 * provider's auth page opens in a new tab; the callback HTML then
 * `postMessage`s the result back to the opener. */
export interface StartMcpOAuthResponse {
  authorizeUrl: string;
  /** Echoed back so the UI can correlate with the postMessage payload. */
  state: string;
  /** The exact `redirect_uri` the daemon registered with the provider —
   * useful for diagnosing redirect-mismatch errors. */
  redirectUri: string;
}

/** Response from `GET /api/mcp/oauth/status?serverId=…`. */
export interface McpOAuthStatusResponse {
  connected: boolean;
  /** Epoch ms when the access token expires. `null` when the provider
   * issued a non-expiring token. Absent when not connected. */
  expiresAt?: number | null;
  /** Space-separated scopes the issued token is good for. */
  scope?: string | null;
  /** Epoch ms when the token was first persisted. */
  savedAt?: number;
}

/** Body for `POST /api/mcp/oauth/disconnect`. */
export interface DisconnectMcpOAuthRequest {
  serverId: string;
}

/** Shape of the `postMessage` payload the OAuth callback page emits to
 * its opener (and broadcasts on the `open-design-mcp-oauth` channel). */
export type McpOAuthPostMessage =
  | { type: 'mcp-oauth'; ok: true; serverId: string | null }
  | { type: 'mcp-oauth'; ok: false; message: string | null };


// ─────────────────────────────────────────────────────────────────────
// Cloud MCP template catalog.
//
// Mirrors the skill cloud pattern: MCP templates are stored as HDW
// resources (kind = 'mcp') and surfaced through the daemon's
// `/api/workspace/mcp/cloud/*` routes. The web UI renders them in the
// Personal-All → MCP tab, with install (add to mcp-config.json),
// uninstall (remove from mcp-config.json), and delete (remove from
// cloud) affordances.
// ─────────────────────────────────────────────────────────────────────

/** A cloud-stored MCP template. Same shape as `McpTemplate` plus
 *  cloud metadata (resourceId, owner, version, timestamps). */
export interface CloudMcpTemplate extends McpTemplate, Partial<CloudResourceWorkspaceContext> {
  /** Server-verified source alias retained after a team-to-community migration. */
  previousHomeWorkspaceId?: string;
  /** HDW resource id. Used for install/uninstall/delete operations. */
  resourceId: string;
  /** Workspace member id of the owner. */
  ownerMemberId: string;
  /** Published version number, or null when never published. */
  version: number | null;
  /** Published version id, or null. */
  versionId: string | null;
  /** ISO timestamp of resource creation. */
  createdAt: string;
  /** ISO timestamp of last update. */
  updatedAt: string;
}

/** Response from `GET /api/workspace/mcp/cloud`. */
export interface CloudMcpListResponse {
  templates: CloudMcpTemplate[];
}

/** Publish an existing cloud MCP through POST /api/workspace/mcp/cloud/:resourceId/publish. */
export interface PublishCloudMcpRequest {
  publicationScope?: import('./community.js').CommunityPublicationScope;
  description?: string;
  logoKey?: string;
}

export interface PublishCloudMcpResponse {
  ok: boolean;
}

/** Body for `POST /api/workspace/mcp/cloud` (create a new cloud MCP template). */
export interface CreateCloudMcpRequest {
  template: Omit<McpTemplate, 'id'> & { id?: string };
}

/** Response from `POST /api/workspace/mcp/cloud`. */
export interface CreateCloudMcpResponse {
  template: CloudMcpTemplate;
}

/** Body for `PUT /api/workspace/mcp/cloud/:resourceId` (update a cloud MCP template). */
export interface UpdateCloudMcpRequest {
  template: Omit<McpTemplate, 'id'>;
}

/** Response from `PUT /api/workspace/mcp/cloud/:resourceId`. */
export interface UpdateCloudMcpResponse {
  template: CloudMcpTemplate;
}

/** Local credentials are stored on this device, never in the community template. */
export interface InstallCloudMcpRequest {
  credentials?: McpLocalCredentials;
}

/** Response from `POST /api/workspace/mcp/cloud/:resourceId/install`. */
export interface InstallCloudMcpResponse {
  installed: boolean;
  serverId: string;
}

/** Response from `DELETE /api/workspace/mcp/cloud/:resourceId/uninstall`. */
export interface UninstallCloudMcpResponse {
  ok: boolean;
  serverId: string;
}

/** Response from `DELETE /api/workspace/mcp/cloud/:resourceId` (delete from cloud). */
export interface DeleteCloudMcpResponse {
  ok: boolean;
}
