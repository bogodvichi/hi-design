import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hdwMock = vi.hoisted(() => ({ HDW_BASE: 'http://127.0.0.1/hdw/api' }));

vi.mock('../../src/http/hdw.js', () => ({
  HDW_BASE: hdwMock.HDW_BASE,
  UA: 'hi-design-test',
}));

describe('POST /api/hdw/api/team/add', () => {
  let upstream: Server | null = null;
  let daemon: Server | null = null;

  afterEach(async () => {
    for (const server of [daemon, upstream]) {
      if (!server?.listening) continue;
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    daemon = null;
    upstream = null;
  });

  it('refreshes workspace authority before returning the create response', async () => {
    const upstreamData = {
      workspace_id: 'workspace-new',
      workspace_name: '新项目',
      workspace_member_id: 'member-new',
      workspace_kind: 'irdms',
      irdms_project_id: 'IR-1',
    };
    let releaseMutationRefresh: (() => void) | null = null;
    const mutationRefresh = new Promise<void>((resolve) => {
      releaseMutationRefresh = resolve;
    });

    upstream = createServer((request, response) => {
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/hdw/api/team/add');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 0, msg: 'SUCCESS', data: upstreamData }));
    });
    await listen(upstream);
    hdwMock.HDW_BASE = `http://127.0.0.1:${addressPort(upstream)}/hdw/api`;

    const onWorkspaceMutation = vi.fn(() => mutationRefresh);
    const app = express();
    app.use(express.json());
    const { registerHdwRoutes } = await import('../../src/routes/hik/_routes/hdw.js');
    registerHdwRoutes(app, {
      sendApiError: (res: express.Response, status: number, code: string, message: string) => {
        res.status(status).json({ error: { code, message } });
      },
      onWorkspaceMutation,
    });
    daemon = createServer(app);
    await listen(daemon);

    const responsePromise = fetch(
      `${baseUrl(daemon)}/api/hdw/api/team/add`,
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
