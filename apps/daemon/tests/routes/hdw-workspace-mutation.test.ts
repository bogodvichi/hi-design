import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const hdwMock = vi.hoisted(() => ({ HDW_BASE: 'http://127.0.0.1/hdw/api' }));

vi.mock('../../src/http/hdw.js', () => ({
  HDW_BASE: hdwMock.HDW_BASE,
  UA: 'hi-design-test',
}));

describe('HDW workspace mutations', () => {
  let upstream: Server | null = null;
  let daemon: Server | null = null;
  let releaseMutationRefresh: (() => void) | null = null;
  let upstreamHandler: (request: IncomingMessage, response: ServerResponse) => void = () => {};
  let registerHdwRoutes: typeof import('../../src/routes/hik/_routes/hdw.js').registerHdwRoutes;

  beforeAll(async () => {
    upstream = createServer((request, response) => upstreamHandler(request, response));
    await listen(upstream);
    hdwMock.HDW_BASE = `http://127.0.0.1:${addressPort(upstream)}/hdw/api`;
    ({ registerHdwRoutes } = await import('../../src/routes/hik/_routes/hdw.js'));
  });

  afterEach(async () => {
    releaseMutationRefresh?.();
    releaseMutationRefresh = null;
    if (daemon?.listening) await new Promise<void>((resolve) => daemon!.close(() => resolve()));
    daemon = null;
  });

  afterAll(async () => {
    if (upstream?.listening) await new Promise<void>((resolve) => upstream!.close(() => resolve()));
    upstream = null;
  });

  it.each([
    ['add', '/api/hdw/api/team/add'],
    ['change-irdms', '/api/hdw/api/team/change-irdms'],
    ['link-irdms', '/api/hdw/api/team/link-irdms'],
    ['unlink-irdms', '/api/hdw/api/team/unlink-irdms'],
  ])('refreshes workspace authority before returning the %s response', async (action, daemonPath) => {
    const upstreamData = {
      workspace_id: 'workspace-new',
      workspace_name: '新项目',
      workspace_member_id: 'member-new',
      workspace_kind: 'irdms',
      irdms_project_id: 'IR-1',
    };
    const mutationRefresh = new Promise<void>((resolve) => {
      releaseMutationRefresh = resolve;
    });

    upstreamHandler = (request, response) => {
      expect(request.method).toBe('POST');
      expect(request.url).toBe(`/hdw/api/team/${action}`);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 0, msg: 'SUCCESS', data: upstreamData }));
    };

    const onWorkspaceMutation = vi.fn(() => mutationRefresh);
    const app = express();
    app.use(express.json());
    registerHdwRoutes(app, {
      sendApiError: (res: express.Response, status: number, code: string, message: string) => {
        res.status(status).json({ error: { code, message } });
      },
      onWorkspaceMutation,
    });
    daemon = createServer(app);
    await listen(daemon);

    const responsePromise = fetch(
      `${baseUrl(daemon)}${daemonPath}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace_name: '新项目' }),
      },
    );
    await vi.waitFor(() => {
      expect(onWorkspaceMutation).toHaveBeenCalledTimes(1);
    });
    releaseMutationRefresh!();

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ code: 0, msg: 'SUCCESS', data: upstreamData });
    expect(onWorkspaceMutation).toHaveBeenCalledWith(upstreamData);
  });

  it.each([
    [500, { code: 0, data: { workspace_id: 'failed' } }],
    [200, { code: -1, msg: 'FAIL', data: { workspace_id: 'failed' } }],
  ])('does not refresh after an unsuccessful response (status=%s)', async (status, payload) => {
    upstreamHandler = (_request, response) => {
      response.statusCode = status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(payload));
    };

    const onWorkspaceMutation = vi.fn();
    const app = express();
    app.use(express.json());
    registerHdwRoutes(app, {
      sendApiError: (res: express.Response, statusCode: number, code: string, message: string) => {
        res.status(statusCode).json({ error: { code, message } });
      },
      onWorkspaceMutation,
    });
    daemon = createServer(app);
    await listen(daemon);

    const response = await fetch(
      `${baseUrl(daemon)}/api/hdw/api/team/change-irdms`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace_id: 'workspace-1' }),
      },
    );

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(payload);
    expect(onWorkspaceMutation).not.toHaveBeenCalled();
  });
});

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function addressPort(server: Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('server did not bind to a TCP port');
  }
  return address.port;
}

function baseUrl(server: Server): string {
  return `http://127.0.0.1:${addressPort(server)}`;
}
