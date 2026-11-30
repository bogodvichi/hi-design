// Red-spec for the `od files write` / `od files upload` crash:
// both sub-verbs called the CommonJS `require('node:fs')` inside the ESM
// cli.ts (`"type": "module"`), so the moment the verb past arg-parsing was
// reached, Node threw (`require is not defined` under the tsx test runner;
// `ERR_AMBIGUOUS_MODULE_SYNTAX` from the compiled dist entry) and the file
// never reached the daemon. `files read|list|delete` never touched
// `require`, which is why only the two writing verbs were broken.
//
// The tests pin the behavior contract, not the crash message: each verb
// must exit 0 and emit the documented POST /api/projects/:id/files body
// (`encoding: 'utf8'` for write-from-stdin, base64 for upload). Stub-server
// + exec-the-real-cli pattern follows cli-templates.test.ts.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve as pathResolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAEMON_ROOT = pathResolve(__dirname, '..');
const REPO_ROOT = pathResolve(__dirname, '../../..');
const CLI_SRC = pathResolve(__dirname, '../src/cli.ts');
const TSX_CLI = pathResolve(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');

interface CapturedRequest {
  method: string;
  url: string;
  body: string;
  authorization?: string;
}

interface StubServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

async function startStubServer(): Promise<StubServer> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', body: raw, ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) });
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/context')) {
        res.end(JSON.stringify({ operation: 'read', content: '知识目录与规范内容。'.repeat(3000) }));
        return;
      }
      if (req.url?.endsWith('/dependencies/acquire') && JSON.parse(raw).files.length > 10) {
        res.end(JSON.stringify({ dependency: { root: '.od-resources/web-fixed', files: JSON.parse(raw).files.map((file: string) => ({ path: file, size: 1, sha256: 'a'.repeat(64) })) } }));
        return;
      }
      res.end(JSON.stringify(req.url?.endsWith('/dependencies/acquire') ? { taskId: 'task-1', dependency: { root: '.od-resources/git-fixed' } } : req.url?.endsWith('/dependencies') ? { taskId: 'task-1', dependencies: [], stagedRoots: ['.od-skills/demo'] } : { file: { name: 'stub-echo' } }));
    });
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('stub server has no address');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}

/** Exec the real cli.ts entry, optionally feeding stdin (which `files write`
 *  reads synchronously via fd 0). */
function runCli(
  args: string[],
  options: { stdin?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolveRun) => {
    const env = { ...process.env, ...options.env };
    delete env.NODE_OPTIONS;
    const child = spawn(process.execPath, [TSX_CLI, CLI_SRC, ...args], {
      cwd: DAEMON_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('close', (code) => resolveRun({ stdout, stderr, code }));
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}

describe('od files write / upload (ESM require regression)', () => {
  let stub: StubServer;
  let scratchDir: string;

  beforeAll(async () => {
    stub = await startStubServer();
    scratchDir = mkdtempSync(join(tmpdir(), 'od-files-cli-'));
  });

  afterAll(async () => {
    await stub.close();
    rmSync(scratchDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    stub.requests.length = 0;
  });

  it('files preview resolves the same application preview contract as the web viewer', async () => {
    const result = await runCli(['files', 'preview', 'task-1', 'app/index.html', '--json', '--daemon-url', stub.baseUrl]);
    expect(result.code).toBe(0);
    expect(stub.requests).toEqual([{ method: 'GET', url: '/api/projects/task-1/preview-url?file=app%2Findex.html&runtime=application', body: '' }]);
    expect(JSON.parse(result.stdout)).toEqual({ file: { name: 'stub-echo' } });
  });

  it.each([
    ['dependencies', undefined, 'GET', ''],
    ['bind-dependency', '.od-skills/demo', 'POST', JSON.stringify({ root: '.od-skills/demo' })],
    ['unbind-dependency', 'demo', 'DELETE', JSON.stringify({ id: 'demo' })],
  ])('files %s uses the task dependency API with JSON output', async (verb, value, method, body) => {
    const result = await runCli(['files', verb!, 'task-1', ...(value ? [value] : []), '--json', '--daemon-url', stub.baseUrl]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).taskId).toBe('task-1');
    expect(stub.requests).toEqual([{ method, url: '/api/projects/task-1/dependencies', body }]);
  });

  it('registers a runtime file declaration from stdin using the existing dependency API', async () => {
    const result = await runCli(['files', 'bind-dependency', 'task-1', '.od-resources/components', '--prompt-file', '-', '--json', '--daemon-url', stub.baseUrl], {
      stdin: JSON.stringify({ files: ['runtime.js', 'fonts/demo.woff2'] }),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(stub.requests).toEqual([{ method: 'POST', url: '/api/projects/task-1/dependencies', body: JSON.stringify({ root: '.od-resources/components', files: ['runtime.js', 'fonts/demo.woff2'] }) }]);
  });

  it('rejects an invalid runtime declaration before making a binding request', async () => {
    const result = await runCli(['files', 'bind-dependency', 'task-1', '.od-resources/components', '--prompt-file', '-', '--daemon-url', stub.baseUrl], { stdin: '{invalid' });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Expected --prompt-file JSON');
    expect(stub.requests).toEqual([]);
  });

  it('acquires a fixed runtime set from stdin through the same API using the run grant', async () => {
    const request = { source: { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'team/runtime', revision: 'a'.repeat(40) }, files: ['assets/runtime.js'] };
    const result = await runCli(['files', 'acquire-dependency', 'task-1', '--prompt-file', '-', '--json', '--daemon-url', stub.baseUrl], { stdin: JSON.stringify(request), env: { OD_TOOL_TOKEN: 'fixture-grant' } });
    expect(result.code, result.stderr).toBe(0);
    expect(stub.requests).toEqual([{ method: 'POST', url: '/api/projects/task-1/dependencies/acquire', body: JSON.stringify(request), authorization: 'Bearer fixture-grant' }]);
    expect(JSON.parse(result.stdout).dependency.root).toBe('.od-resources/git-fixed');
    expect(result.stdout).not.toContain('fixture-grant');
  });

  it('reads Skill knowledge through the platform context endpoint with the run grant', async () => {
    const request = { operation: 'read', id: 'a'.repeat(64), path: 'docs/指南.md', startLine: 1, lineCount: 200 };
    const result = await runCli(['files', 'context', 'task-1', '--prompt-file', '-', '--json', '--daemon-url', stub.baseUrl], {
      stdin: JSON.stringify(request), env: { OD_TOOL_TOKEN: 'fixture-context-grant' },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(stub.requests).toEqual([{ method: 'POST', url: '/api/projects/task-1/context', body: JSON.stringify(request), authorization: 'Bearer fixture-context-grant' }]);
    expect(JSON.parse(result.stdout).content).toBe('知识目录与规范内容。'.repeat(3000));
    expect(result.stdout).not.toContain('fixture-context-grant');
  });

  it('drains a large fixed dependency inventory before the CLI dispatcher exits', async () => {
    const files = Array.from({ length: 1000 }, (_, index) => `fonts/resource-${index}.woff2`);
    const result = await runCli(['files', 'acquire-dependency', 'task-1', '--prompt-file', '-', '--json', '--daemon-url', stub.baseUrl], {
      stdin: JSON.stringify({ source: { provider: 'static-web', baseUrl: 'https://cdn.jsdelivr.net/npm/fixture@1.0.0' }, files }),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).dependency.files.map((file: { path: string }) => file.path)).toEqual(files);
  });

  it('rejects malformed acquisition JSON before requesting resources', async () => {
    const result = await runCli(['files', 'acquire-dependency', 'task-1', '--prompt-file', '-', '--daemon-url', stub.baseUrl], { stdin: '{"files":[]}' });
    expect(result.code).toBe(2);
    expect(stub.requests).toEqual([]);
  });

  it('`files version-create` rejects an invalid --source before sending a request', async () => {
    const result = await runCli([
      'files',
      'version-create',
      'proj-1',
      'index.html',
      '--source',
      'typo',
      '--daemon-url',
      stub.baseUrl,
    ]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Invalid --source "typo"');
    expect(stub.requests).toHaveLength(0);
  });

  it('`files write` streams stdin into POST /api/projects/:id/files as utf8', async () => {
    const result = await runCli(
      ['files', 'write', 'proj-1', 'notes/brief.md', '--daemon-url', stub.baseUrl],
      { stdin: '# brief\nhello from stdin\n' },
    );

    expect(result.stderr).not.toMatch(/require is not defined|ERR_AMBIGUOUS_MODULE_SYNTAX/);
    expect(result.code).toBe(0);
    expect(stub.requests).toHaveLength(1);
    const req = stub.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/projects/proj-1/files');
    expect(JSON.parse(req.body)).toEqual({
      name: 'notes/brief.md',
      content: '# brief\nhello from stdin\n',
      encoding: 'utf8',
    });
    expect(result.stdout).toMatch(/\[files\] wrote/);
  });

  it('`files upload` POSTs the local file as base64, named by basename', async () => {
    const localPath = join(scratchDir, 'hero.bin');
    writeFileSync(localPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const result = await runCli([
      'files',
      'upload',
      'proj-1',
      localPath,
      '--daemon-url',
      stub.baseUrl,
    ]);

    expect(result.stderr).not.toMatch(/require is not defined|ERR_AMBIGUOUS_MODULE_SYNTAX/);
    expect(result.code).toBe(0);
    expect(stub.requests).toHaveLength(1);
    const req = stub.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/projects/proj-1/files');
    expect(JSON.parse(req.body)).toEqual({
      name: 'hero.bin',
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
      encoding: 'base64',
    });
  });

  // Same-pattern site: `safeReadJsonFile` also called `require('node:fs')`,
  // but inside its own try/catch — so instead of crashing, `od project create
  // --metadata-json <file>` SILENTLY dropped the metadata from the POST body.
  it('`project create --metadata-json` actually sends the file content as metadata', async () => {
    const metadataPath = join(scratchDir, 'metadata.json');
    writeFileSync(metadataPath, JSON.stringify({ kind: 'template', templateId: 't-1' }));

    const result = await runCli([
      'project',
      'create',
      '--name',
      'From template',
      '--metadata-json',
      metadataPath,
      '--daemon-url',
      stub.baseUrl,
    ]);

    expect(result.code).toBe(0);
    expect(stub.requests).toHaveLength(1);
    expect(JSON.parse(stub.requests[0]!.body)).toMatchObject({
      name: 'From template',
      metadata: { kind: 'template', templateId: 't-1' },
    });
  });

  it('`files upload --as` overrides the destination name', async () => {
    const localPath = join(scratchDir, 'local-name.txt');
    writeFileSync(localPath, 'asset body');

    const result = await runCli([
      'files',
      'upload',
      'proj-1',
      localPath,
      '--as',
      'assets/renamed.txt',
      '--daemon-url',
      stub.baseUrl,
    ]);

    expect(result.code).toBe(0);
    expect(stub.requests).toHaveLength(1);
    expect(JSON.parse(stub.requests[0]!.body)).toMatchObject({
      name: 'assets/renamed.txt',
      encoding: 'base64',
    });
  });
});
