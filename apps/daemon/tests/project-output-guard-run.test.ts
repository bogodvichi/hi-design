import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { expect, it, vi } from 'vitest';
import type { ChatRunStatusResponse } from '@open-design/contracts';

// Isolate run shutdown from repository provisioning; command detection and the
// JSON stream, SSE, persistence, and child-close paths remain real.
vi.mock('../src/runtimes/project-output-containment.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/runtimes/project-output-containment.js')>(),
  resolveProjectOutputContainmentRoot: async ({ cwd }: { cwd: string }) => cwd,
}));

import { startServer } from '../src/server.js';

it.each([
  { command: 'git status --short --branch 2>&1', blocked: false },
  { command: 'Write-Output "path => exists"', blocked: false },
  { command: `/bin/zsh -c "cat <<'END_OD_CHECK'\ncheck => passed\nEND_OD_CHECK"`, blocked: false },
  { command: 'Write-Output "path => exists" > index.html', blocked: true },
  { command: 'echo replace > index.html', blocked: true },
])('keeps the terminal cause for $command', async ({ command, blocked }) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'od-output-guard-run-'));
  const previousPath = process.env.PATH;
  let started: { url: string; server: Server; shutdown?: () => Promise<void> | void } | undefined;
  try {
    const events = [
      { type: 'step_start' },
      { type: 'tool_use', part: { type: 'tool', tool: 'bash', callID: 'diagnostic-command',
        state: { status: 'completed', input: { command }, output: 'command output', metadata: { exit: 0 } } } },
      ...(blocked ? [{ type: 'error', error: { message: 'late shutdown error' } }] : []),
      { type: 'text', part: { text: 'diagnostic completed' } },
      { type: 'step_finish', part: { tokens: { input: 1, output: 1 } } },
    ];
    const script = `
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('Usage: opencode run --format json'); process.exit(0); }
if (process.argv.includes('models')) { console.log('test/model'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write(${JSON.stringify(events.map(event => JSON.stringify(event)).join('\n') + '\n')}, () => process.exit(0));
});
`;
    if (process.platform === 'win32') {
      const runner = path.join(dir, 'agent.cjs');
      await writeFile(runner, script);
      await writeFile(path.join(dir, 'opencode.cmd'), `@echo off\r\n"${process.execPath}" "${runner}" %*\r\n`);
    } else {
      const bin = path.join(dir, 'opencode');
      await writeFile(bin, `#!/usr/bin/env node\n${script}`);
      await chmod(bin, 0o755);
    }
    process.env.PATH = `${dir}${path.delimiter}${previousPath ?? ''}`;
    started = await startServer({ port: 0, returnServer: true }) as typeof started;
    if (!started) throw new Error('Server did not start');
    const projectId = randomUUID();
    const projectResponse = await fetch(`${started.url}/api/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Output guard regression', skipDiscoveryBrief: true }),
    });
    expect(projectResponse.status).toBe(200);
    const { conversationId } = await projectResponse.json() as { conversationId: string };
    const runResponse = await fetch(`${started.url}/api/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, conversationId, agentId: 'opencode',
        assistantMessageId: randomUUID(), clientRequestId: randomUUID(), message: 'Check the workspace' }),
    });
    expect(runResponse.status).toBe(202);
    const { runId } = await runResponse.json() as { runId: string };
    const stream = await fetch(`${started.url}/api/runs/${runId}/events`, { signal: AbortSignal.timeout(15_000) });
    expect(stream.ok).toBe(true);
    const transcript = await stream.text(); // SSE ends only after run finalization.
    const status = await fetch(`${started.url}/api/runs/${runId}`).then(response => response.json()) as ChatRunStatusResponse;
    expect(status.status).toBe(blocked ? 'failed' : 'succeeded');
    if (blocked) {
      expect(status.errorCode).toBe('PROJECT_OUTPUT_DESTRUCTIVE_COMMAND_BLOCKED');
      expect(status.error).toContain('shell output truncation');
      expect(transcript).toContain('PROJECT_OUTPUT_DESTRUCTIVE_COMMAND_BLOCKED');
      expect(transcript).not.toContain('AGENT_EXECUTION_FAILED');
      expect(transcript).not.toContain('late shutdown error');
    } else {
      expect(status.errorCode).toBeNull();
      expect(transcript).toContain('diagnostic completed');
    }
  } finally {
    await started?.shutdown?.();
    if (started?.server.listening) await new Promise<void>((resolve, reject) => started!.server.close(error => error ? reject(error) : resolve()));
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
