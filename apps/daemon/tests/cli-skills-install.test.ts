import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as pathResolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const execFileP = promisify(execFile);
const currentDir = dirname(fileURLToPath(import.meta.url));
const daemonRoot = pathResolve(currentDir, '..');
const repoRoot = pathResolve(currentDir, '../../..');
const cliSource = pathResolve(currentDir, '../src/cli.ts');
const tsxCli = pathResolve(repoRoot, 'node_modules/tsx/dist/cli.mjs');

interface CapturedRequest {
  method: string;
  url: string;
  body: string;
  headers: http.IncomingHttpHeaders;
}

describe('od skill install CLI', () => {
  const requests: CapturedRequest[] = [];
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        requests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          body,
          headers: req.headers,
        });
        res.setHeader('content-type', 'application/json');
        if (req.url?.endsWith('/share?scope=public')) {
          res.end(JSON.stringify({ shared: true, version: 3 }));
          return;
        }
        if (req.url === '/api/skills' || req.url === '/api/skills?scope=all') {
          res.end(JSON.stringify({ skills: [
            { id: 'remote-skill', name: 'remote-skill', aggregatesExamples: true },
            { id: 'remote-skill:report', name: 'Report', parentSkillId: 'remote-skill' },
          ] }));
          return;
        }
        res.end(JSON.stringify({
          skill: {
            id: 'remote-skill',
            name: 'remote-skill',
            source: 'user',
          },
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('stub server has no address');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  beforeEach(() => {
    requests.length = 0;
  });

  async function runCli(args: string[]) {
    try {
      const { stdout, stderr } = await execFileP(
        process.execPath,
        [tsxCli, cliSource, ...args],
        {
          cwd: daemonRoot,
          env: { ...process.env, NODE_OPTIONS: undefined },
          timeout: 15_000,
        },
      );
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: failed.code ?? 1,
        stdout: failed.stdout ?? '',
        stderr: failed.stderr ?? '',
      };
    }
  }

  it.each([false, true])('lists the parent Skill without its examples with JSON mode %s', async (json) => {
    const result = await runCli(['skill', 'list', '--daemon-url', baseUrl, ...(json ? ['--json'] : [])]);
    expect(result.code).toBe(0);
    expect(requests[0]?.url).toBe('/api/skills');
    if (json) {
      expect(JSON.parse(result.stdout).skills).toEqual([
        { id: 'remote-skill', name: 'remote-skill', aggregatesExamples: true },
      ]);
    } else {
      expect(result.stdout.trim()).toBe('remote-skill\tremote-skill');
    }
  });

  it('publishes the cloud Skill with an explicit workspace and category', async () => {
    const result = await runCli(['skill', 'publish', 'skill-team-a-analysis', '--category', 'data_analysis',
      '--logo', 'research', '--workspace', 'team-a', '--workspace-member', 'member-a', '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ shared: true, version: 3 });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/workspace/skills/skill-team-a-analysis/share?scope=public',
      headers: { 'x-od-workspace-id': 'team-a', 'x-od-workspace-member-id': 'member-a' },
      body: JSON.stringify({ category: 'data_analysis', logoKey: 'research' }) });
  });

  it.each(['list', 'install', 'uninstall'])('keeps legacy team %s on the acquisition API', async (action) => {
    const result = await runCli(['skill', 'team', action, ...(action === 'list' ? [] : ['skill-cloud-review']),
      '--workspace', 'team-a', '--workspace-member', 'member-a', '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: action === 'list' ? 'GET' : action === 'install' ? 'POST' : 'DELETE',
      url: action === 'list' ? '/api/skills?scope=all' : `/api/workspace/skills/cloud/skill-cloud-review/${action}`,
      headers: { 'x-od-workspace-id': 'team-a', 'x-od-workspace-member-id': 'member-a' },
    });
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });

  it('rejects an invalid publication category before sending a request', async () => {
    const result = await runCli(['skill', 'publish', 'skill-team-a-analysis', '--category', 'invalid',
      '--workspace', 'team-a', '--workspace-member', 'member-a', '--daemon-url', baseUrl]);
    expect(result.code).toBe(2);
    expect(requests).toHaveLength(0);
  });

  it.each([false, true])('queries the community cloud Skill catalog with My publishes %s', async (mine) => {
    const result = await runCli(['skill', 'hub', 'list', '--source', 'hdw', ...(mine ? ['--mine'] : []),
      '--workspace', 'personal', '--workspace-member', 'personal-member', '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    const query = new URL(requests[0]!.url, baseUrl).searchParams;
    expect(query.get('scope')).toBe('community');
    expect(query.get('range')).toBe('all');
    expect(query.get('source')).toBe('hdw');
    expect(query.get('owner_member_id')).toBe(mine ? 'personal-member' : null);
  });

  it.each(['popular', 'updated'])('requests cloud Skill ordering by %s', async (sort) => {
    const result = await runCli(['skill', 'hub', 'list', '--source', 'all', '--sort', sort,
      '--workspace', 'personal', '--workspace-member', 'personal-member', '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    expect(new URL(requests[0]!.url, baseUrl).searchParams.get('sort')).toBe(sort);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });

  it('uploads a replacement package for the specified cloud Skill', async () => {
    const dir = await mkdtemp(pathResolve(tmpdir(), 'skill-update-'));
    try {
      const file = pathResolve(dir, 'SKILL.md');
      await writeFile(file, '# Replacement instructions');
      const result = await runCli(['skill', 'update', 'id/opaque', file,
        '--workspace', 'team-a', '--workspace-member', 'member-a', '--daemon-url', baseUrl, '--json']);
      expect(result.code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        method: 'POST', url: '/api/workspace/skills/cloud/upload?resource_id=id%2Fopaque',
        headers: { 'x-od-workspace-id': 'team-a', 'x-od-workspace-member-id': 'member-a' },
      });
      expect(requests[0]?.body).toContain('# Replacement instructions');
      expect(() => JSON.parse(result.stdout)).not.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('updates a local Skillhub copy through the same upgrade request as the card', async () => {
    const result = await runCli(['skill', 'hub', 'update', 'remote-id', '--source', 'maas-skillhub',
      '--home-workspace', 'source-home', '--workspace', 'team-a', '--workspace-member', 'member-a',
      '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/api/workspace/skills/cloud/remote-id/install?source=maas-skillhub&home_workspace_id=source-home&update=1',
    });
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });

  it('rejects an unsupported Skill sort without sending a request', async () => {
    const result = await runCli(['skill', 'hub', 'list', '--sort', 'invalid',
      '--workspace', 'personal', '--workspace-member', 'personal-member', '--daemon-url', baseUrl]);
    expect(result.code).toBe(2);
    expect(requests).toHaveLength(0);
  });

  it('POSTs the plugin-compatible source and prints the response as JSON', async () => {
    const result = await runCli([
      'skill',
      'install',
      'github:owner/skill-repo',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/api/skills/install',
      body: JSON.stringify({ source: 'github:owner/skill-repo' }),
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      skill: { id: 'remote-skill' },
    });
  });

  it('passes a browser GitHub repository URL to the shared daemon installer', async () => {
    const result = await runCli([
      'skill',
      'install',
      'https://github.com/leonxlnx/taste-skill',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/api/skills/install',
      body: JSON.stringify({ source: 'https://github.com/leonxlnx/taste-skill' }),
    });
  });

  it.each([
    ['install', ['install', 'github:owner/skill-repo']],
    ['uninstall', ['uninstall', 'remote-skill']],
  ])('sends the exact workspace pair for skill %s', async (_label, command) => {
    const result = await runCli([
      'skill',
      ...command,
      '--workspace',
      'workspace-a',
      '--workspace-member',
      'member-a',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers).toMatchObject({
      'x-od-workspace-id': 'workspace-a',
      'x-od-workspace-member-id': 'member-a',
    });
  });

  it.each([
    ['install', ['install', 'github:owner/skill-repo']],
    ['uninstall', ['uninstall', 'remote-skill']],
  ])('rejects an incomplete workspace pair before skill %s', async (_label, command) => {
    const result = await runCli([
      'skill',
      ...command,
      '--workspace',
      'workspace-a',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--workspace-member');
    expect(requests).toHaveLength(0);
  });

  it('queries MAAS Skillhub through the shared cloud-skill API', async () => {
    const result = await runCli([
      'skill',
      'hub',
      'list',
      '--query',
      'design',
      '--workspace',
      'workspace-a',
      '--workspace-member',
      'member-a',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'GET',
      url: '/api/workspace/skills/cloud?source=maas-skillhub&scope=community&range=all&q=design',
    });
    expect(requests[0]?.headers).toMatchObject({
      'x-od-workspace-id': 'workspace-a',
      'x-od-workspace-member-id': 'member-a',
    });
  });

  it('installs a MAAS Skillhub skill through the shared cloud-skill API', async () => {
    const result = await runCli([
      'skill',
      'hub',
      'install',
      '2086757671402340354',
      '--workspace',
      'workspace-a',
      '--workspace-member',
      'member-a',
      '--daemon-url',
      baseUrl,
      '--json',
    ]);

    expect(result.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/api/workspace/skills/cloud/2086757671402340354/install?source=maas-skillhub',
    });
  });
  it.each(['install', 'uninstall'])('preserves HDW source and home workspace through hub %s', async (action) => {
    const result = await runCli(['skill', 'hub', action, 'hdw-resource', '--source', 'hdw', '--home-workspace', 'publisher-home',
      '--workspace', 'personal', '--workspace-member', 'alice', '--daemon-url', baseUrl, '--json']);
    expect(result.code).toBe(0);
    const request = new URL(requests[0]!.url, baseUrl);
    expect(request.searchParams.get('source')).toBe('hdw');
    expect(request.searchParams.get('home_workspace_id')).toBe('publisher-home');
    expect(requests[0]!.method).toBe(action === 'install' ? 'POST' : 'DELETE');
  });

});
