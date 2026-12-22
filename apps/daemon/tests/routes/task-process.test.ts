import { lstat, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { expect, it, vi } from 'vitest';
import {
  TASK_COMMAND_LOGS_API_PATH, TASK_FILE_DELETE_REQUEST_API_PATH, TASK_SCRATCH_API_PATH,
  taskFileApprovalsApiPath, type TaskCommandLogScope, type TaskFileDeleteApprovalsResponse, type TaskScratchResponse,
} from '@open-design/contracts';
import { sendApiError } from '../../src/http/api-errors.js';
import { createToolRequestAuth } from '../../src/http/tool-request-auth.js';
import { registerTaskProcessRoutes } from '../../src/routes/task-process.js';
import { ToolTokenRegistry } from '../../src/tool-tokens.js';

it('scopes diagnostic storage and file deletion decisions to the active task Run', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'od-task-log-route-'));
  const registry = new ToolTokenRegistry();
  const grant = registry.mint({ runId: 'active-run', projectId: 'task' });
  const inactive = registry.mint({ runId: 'other-run', projectId: 'task' });
  const scope = { cwd, projectId: 'task', conversationId: 'chat',
    actorIdentity: null, isActive: () => true, onApprovalWait: vi.fn() };
  const app = express();
  app.use(express.json());
  registerTaskProcessRoutes(app, {
    auth: createToolRequestAuth(registry), http: { sendApiError },
    findActiveScope: (runId, projectId) => runId === 'active-run' && projectId === 'task' ? scope : undefined,
    authorizeProjectRequest: async (req, res) => {
      if (req.get('x-test-writer') === 'yes') return true;
      res.status(403).end();
      return false;
    },
    actorIdentity: () => null,
    deleteFile: async (currentScope, file) => unlink(path.join(currentScope.cwd, file)),
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server has no port');
    const base = `http://127.0.0.1:${address.port}`;
    const endpoint = base + TASK_COMMAND_LOGS_API_PATH;
    const allocate = (token?: string) => fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ runId: 'other-run', projectId: 'other-task', logDirectory: '../elsewhere' }),
    });
    expect((await allocate()).status).toBe(401);
    expect((await allocate(inactive.token)).status).toBe(403);
    const response = await allocate(grant.token);
    expect(response.status).toBe(200);
    const logScope = await response.json() as TaskCommandLogScope;
    expect(logScope).toEqual({
      taskRoot: await realpath(cwd),
      logDirectory: expect.stringMatching(/^\.od-process\/active-run\/command-[a-zA-Z0-9]+$/),
    });
    const post = (route: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal) =>
      fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    const toolHeaders = { authorization: `Bearer ${grant.token}` };
    const writerHeaders = { 'x-test-writer': 'yes' };
    const scratchResponse = await post(TASK_SCRATCH_API_PATH, { action: 'allocate' }, toolHeaders);
    const scratch = await scratchResponse.json() as TaskScratchResponse;
    if (!('directory' in scratch)) throw new Error('Expected a scratch allocation');
    // Scratch storage is reported absolutely because its root is not
    // necessarily the directory the run works in.
    expect(path.isAbsolute(scratch.directory)).toBe(true);
    const profile = scratch.directory;
    await writeFile(path.join(profile, 'profile.txt'), 'ephemeral');
    await writeFile(path.join(cwd, logScope.logDirectory, 'stdout.log'), 'retain');
    expect((await post(TASK_SCRATCH_API_PATH, { action: 'release', id: '../active-run' }, toolHeaders)).status).toBe(409);
    expect((await post(TASK_SCRATCH_API_PATH, { action: 'release', id: scratch.id }, {
      authorization: `Bearer ${inactive.token}`,
    })).status).toBe(403);
    expect(await post(TASK_SCRATCH_API_PATH, { action: 'release', id: scratch.id }, toolHeaders).then(r => r.json()))
      .toEqual({ released: true });
    await expect(lstat(profile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(cwd, logScope.logDirectory, 'stdout.log'), 'utf8')).toBe('retain');

    const file = 'page.html';
    const filePath = path.join(cwd, file);
    const approvals = taskFileApprovalsApiPath('task', 'chat');
    const readRequests = async () => {
      const response = await fetch(base + approvals, { headers: writerHeaders });
      return (await response.json() as TaskFileDeleteApprovalsResponse).requests;
    };
    const signal = AbortSignal.timeout(5000);
    const request = (input: string) => post(TASK_FILE_DELETE_REQUEST_API_PATH, { file: input }, toolHeaders, signal);
    const pendingRequest = async () => vi.waitFor(async () => {
      const entries = await readRequests();
      expect(entries).toHaveLength(1);
      return entries[0]!;
    });
    const decide = (id: string, decision: string, headers = writerHeaders, route = approvals) =>
      post(route, { id, decision }, headers);
    expect((await request('.od-process/active-run/file')).status).toBe(400);
    await writeFile(filePath, 'first');
    const denied = request(file);
    const first = await pendingRequest();
    expect(scope.onApprovalWait).toHaveBeenLastCalledWith(first.expiresAt);
    expect((await post(approvals, { id: first.id, decision: 'approve' }, { ...toolHeaders, ...writerHeaders })).status).toBe(403);
    expect((await decide(first.id, 'approve', writerHeaders, taskFileApprovalsApiPath('task', 'other-chat'))).status).toBe(409);
    expect((await post(approvals, { id: first.id, decision: 'approve' }, {})).status).toBe(403);
    expect(await readFile(filePath, 'utf8')).toBe('first');
    await decide(first.id, 'deny');
    expect(await denied.then(r => r.json())).toEqual({ outcome: 'denied' });
    expect(scope.onApprovalWait).toHaveBeenLastCalledWith(null);
    expect(await readFile(filePath, 'utf8')).toBe('first');

    const changed = request(file);
    const second = await pendingRequest();
    await writeFile(filePath, 'changed after the request');
    await decide(second.id, 'approve');
    expect(await changed.then(r => r.json())).toEqual({ outcome: 'changed' });

    const approved = request(file);
    const third = await pendingRequest();
    await decide(third.id, 'approve');
    expect(await approved.then(r => r.json())).toEqual({ outcome: 'deleted' });
    await expect(lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await decide(third.id, 'approve')).status).toBe(409);

    await writeFile(filePath, 'expired');
    const expired = request(file);
    const fourth = await pendingRequest();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fourth.expiresAt);
    try {
      await decide(fourth.id, 'approve');
    } finally {
      clock.mockRestore();
    }
    expect(await expired.then(r => r.json())).toEqual({ outcome: 'expired' });
    expect(await readFile(filePath, 'utf8')).toBe('expired');
  } finally {
    registry.revokeToken(grant.token);
    registry.revokeToken(inactive.token);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(cwd, { recursive: true, force: true });
  }
});
