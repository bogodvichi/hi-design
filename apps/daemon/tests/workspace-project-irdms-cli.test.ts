import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const daemonRoot = fileURLToPath(new URL('..', import.meta.url));
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  })));
});

describe('workspace project IRDMS CLI', () => {
  it.each([
    {
      command: 'change-irdms',
      path: '/api/hdw/api/team/change-irdms',
      response: { code: 0, msg: 'SUCCESS', data: { changed: true, member_count: 2 } },
    },
    {
      command: 'link-irdms',
      path: '/api/hdw/api/team/link-irdms',
      response: { code: 0, msg: 'SUCCESS', data: { linked: true, member_count: 2 } },
    },
  ])('sends the complete $command mutation', async ({ command, path, response }) => {
    const requests = await createServer(response);
    const { stdout } = await execFileAsync(process.execPath, [
      '--import', 'tsx', cli,
      'workspace', 'projects', command,
      '--workspace', 'workspace-1',
      '--member', 'operator-1',
      '--name', '  New project  ',
      '--irdms-project-id', '  IRDMS-2  ',
      '--irdms-project-num', '  2002  ',
      '--description', '  Project description  ',
      '--members-json', JSON.stringify([
        { username: 'alice', displayname: 'Alice', role: 'admin' },
        { username: 'bob', email: 'bob@example.com' },
      ]),
      '--daemon-url', requests.baseUrl,
      '--json',
    ], { cwd: daemonRoot, env: { ...process.env } });

    expect(JSON.parse(stdout)).toEqual(response);
    expect(requests.items).toEqual([{
      method: 'POST',
      url: path,
      body: {
        workspace_id: 'workspace-1',
        operator_member_id: 'operator-1',
        workspace_name: 'New project',
        irdms_project_id: 'IRDMS-2',
        irdms_project_num: '2002',
        description: 'Project description',
        members: [
          { username: 'alice', displayname: 'Alice', role: 'admin' },
          { username: 'bob', email: 'bob@example.com' },
        ],
      },
    }]);
  });

  it('unlinks an IRDMS project', async () => {
    const response = { code: 0, msg: 'SUCCESS', data: { unlinked: true } };
    const requests = await createServer(response);
    const { stdout } = await execFileAsync(process.execPath, [
      '--import', 'tsx', cli,
      'workspace', 'projects', 'unlink-irdms',
      '--workspace', 'workspace-1',
      '--member', 'operator-1',
      '--daemon-url', requests.baseUrl,
      '--json',
    ], { cwd: daemonRoot, env: { ...process.env } });

    expect(JSON.parse(stdout)).toEqual(response);
    expect(requests.items).toEqual([{
      method: 'POST',
      url: '/api/hdw/api/team/unlink-irdms',
      body: {
        workspace_id: 'workspace-1',
        operator_member_id: 'operator-1',
      },
    }]);
  });

  it('exits with status 2 when --members-json is not an array', async () => {
    const requests = await createServer({ code: 0, msg: 'SUCCESS', data: {} });
    const failure = await runCliExpectFailure([
      'workspace', 'projects', 'change-irdms',
      '--workspace', 'workspace-1',
      '--member', 'operator-1',
      '--name', 'New project',
      '--irdms-project-id', 'IRDMS-2',
      '--members-json', JSON.stringify({ username: 'alice' }),
      '--daemon-url', requests.baseUrl,
    ]);

    expect(failure).toMatchObject({ code: 2 });
    expect(failure.stderr).toContain('--members-json must be a JSON array');
    expect(requests.items).toEqual([]);
  });

  it.each([
    {
      label: 'HTTP failure',
      status: 500,
      response: { code: 0, msg: 'SUCCESS', data: {} },
    },
    {
      label: 'business failure',
      status: 200,
      response: { code: -1, msg: 'FAIL', error: 'mutation failed' },
    },
  ])('exits with status 1 on $label', async ({ status, response }) => {
    const requests = await createServer(response, status);
    const failure = await runCliExpectFailure([
      'workspace', 'projects', 'link-irdms',
      '--workspace', 'workspace-1',
      '--member', 'operator-1',
      '--name', 'New project',
      '--irdms-project-id', 'IRDMS-2',
      '--daemon-url', requests.baseUrl,
    ]);

    expect(failure).toMatchObject({ code: 1 });
    expect(failure.stderr).toContain(`POST /api/hdw/api/team/link-irdms failed: ${status}`);
    expect(requests.items).toHaveLength(1);
  });
});

async function createServer(response: unknown, status = 200) {
  const items: Array<{ method: string; url: string; body: unknown }> = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    items.push({
      method: req.method ?? '',
      url: req.url ?? '',
      body: body ? JSON.parse(body) : null,
    });
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(response));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing server address');
  return { baseUrl: `http://127.0.0.1:${address.port}`, items };
}

async function runCliExpectFailure(args: string[]) {
  try {
    await execFileAsync(process.execPath, ['--import', 'tsx', cli, ...args], {
      cwd: daemonRoot,
      env: { ...process.env },
    });
    throw new Error('CLI unexpectedly succeeded');
  } catch (error) {
    const failure = error as { code?: number; stderr?: string };
    if (failure.code === undefined) throw error;
    return failure;
  }
}
