import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getTeamMemberId } from '../src/ids.js';
import { readMcpConfig, writeMcpConfig } from '../src/mcp-config.js';
import { getToken, setToken } from '../src/mcp-tokens.js';

const identity = vi.hoisted(() => ({ username: 'alice' as string | null }));
vi.mock('../src/sso-user.js', () => ({ getSsoUser: () => identity.username ? { username: identity.username } : null }));
let dataDir: string;
beforeEach(async () => { identity.username = 'alice'; dataDir = await mkdtemp(path.join(os.tmpdir(), 'od-mcp-account-')); });
afterEach(async () => { await rm(dataDir, { recursive: true, force: true }); });

it('keeps manual connections and their credentials separate across account changes and saves', async () => {
  await writeMcpConfig(dataDir, { servers: [{ id: 'alice-server', transport: 'http', url: 'https://example.invalid/alice', headers: { Authorization: 'synthetic-alice' } }] });
  identity.username = 'bob';
  expect((await readMcpConfig(dataDir)).servers).toEqual([]);
  await writeMcpConfig(dataDir, { servers: [{ id: 'bob-server', transport: 'stdio', command: 'echo' }] });
  expect((await readMcpConfig(dataDir)).servers.map((server) => server.id)).toEqual(['bob-server']);
  identity.username = 'alice';
  expect((await readMcpConfig(dataDir)).servers[0]?.headers).toEqual({ Authorization: 'synthetic-alice' });
  identity.username = null;
  expect((await readMcpConfig(dataDir)).servers).toEqual([]);
});

it('recognizes proven legacy installer identities and retains unassigned records without adopting them', async () => {
  await writeFile(path.join(dataDir, 'mcp-config.json'), JSON.stringify({ servers: [
    { id: 'alice-legacy', transport: 'stdio', command: 'echo', workspaceId: 'old-team', ownerMemberId: getTeamMemberId('old-team', 'alice') },
    { id: 'bob-legacy', transport: 'stdio', command: 'echo', workspaceId: 'old-team', ownerMemberId: getTeamMemberId('old-team', 'bob') },
    { id: 'unassigned', transport: 'stdio', command: 'echo' },
  ] }));
  expect((await readMcpConfig(dataDir)).servers.map((server) => server.id)).toEqual(['alice-legacy']);
  await writeMcpConfig(dataDir, await readMcpConfig(dataDir));
  identity.username = 'bob';
  expect((await readMcpConfig(dataDir)).servers.map((server) => server.id)).toEqual(['bob-legacy']);
  identity.username = null;
  expect((await readMcpConfig(dataDir)).servers.map((server) => server.id)).toEqual(['unassigned']);
});

it('rejects overwriting another account server by supplying its ID or ownership metadata', async () => {
  await writeMcpConfig(dataDir, { servers: [{ id: 'same-id', transport: 'stdio', command: 'echo' }] });
  identity.username = 'bob';
  await expect(writeMcpConfig(dataDir, { servers: [{ id: 'same-id', ownerAccountId: 'forged', transport: 'stdio', command: 'other' }] })).rejects.toThrow('MCP_SERVER_ID_CONFLICT');
  identity.username = 'alice';
  expect((await readMcpConfig(dataDir)).servers[0]?.command).toBe('echo');
});

it('removes tokens on disconnection so a later account cannot inherit them by reusing a manual ID', async () => {
  await writeMcpConfig(dataDir, { servers: [{ id: 'reusable', transport: 'http', url: 'https://example.invalid/mcp' }] });
  await setToken(dataDir, 'reusable', { accessToken: 'synthetic-token', tokenType: 'Bearer', savedAt: Date.now() });
  identity.username = 'bob';
  await writeMcpConfig(dataDir, { servers: [] });
  expect(await getToken(dataDir, 'reusable')).not.toBeNull();
  identity.username = 'alice';
  await writeMcpConfig(dataDir, { servers: [] });
  identity.username = 'bob';
  await writeMcpConfig(dataDir, { servers: [{ id: 'reusable', transport: 'http', url: 'https://example.invalid/mcp' }] });
  expect(await getToken(dataDir, 'reusable')).toBeNull();
});
