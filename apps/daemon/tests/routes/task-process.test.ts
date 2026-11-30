import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { expect, it } from 'vitest';
import { TASK_COMMAND_LOGS_API_PATH } from '@open-design/contracts';
import { sendApiError } from '../../src/http/api-errors.js';
import { createToolRequestAuth } from '../../src/http/tool-request-auth.js';
import { registerTaskProcessRoutes } from '../../src/routes/task-process.js';
import { ToolTokenRegistry } from '../../src/tool-tokens.js';

it('allocates command logs for the active token scope, ignoring request-supplied identities', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'od-task-log-route-'));
  const registry = new ToolTokenRegistry();
  const grant = registry.mint({ runId: 'active-run', projectId: 'task' });
  const inactive = registry.mint({ runId: 'other-run', projectId: 'task' });
  const scope = { cwd, protectedOutputs: true };
  const app = express();
  app.use(express.json());
  registerTaskProcessRoutes(app, {
    auth: createToolRequestAuth(registry), http: { sendApiError },
    findActiveScope: (runId, projectId) => runId === 'active-run' && projectId === 'task' ? scope : undefined,
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server has no port');
    const endpoint = `http://127.0.0.1:${address.port}${TASK_COMMAND_LOGS_API_PATH}`;
    const allocate = (token?: string) => fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ runId: 'other-run', projectId: 'other-task', logDirectory: '../elsewhere' }),
    });
    expect((await allocate()).status).toBe(401);
    expect((await allocate(inactive.token)).status).toBe(403);
    const response = await allocate(grant.token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      taskRoot: await realpath(cwd),
      logDirectory: expect.stringMatching(/^\.od-process\/active-run\/command-[a-zA-Z0-9]+$/),
      protectedOutputs: true,
    });
  } finally {
    registry.revokeToken(grant.token);
    registry.revokeToken(inactive.token);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(cwd, { recursive: true, force: true });
  }
});
