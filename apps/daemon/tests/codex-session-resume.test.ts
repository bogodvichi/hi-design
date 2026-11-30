import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConversationExecutionSelection } from '@open-design/contracts';

import { startServer } from '../src/server.js';
import { writeMcpConfig } from '../src/mcp-config.js';
import { clearToken, setToken } from '../src/mcp-tokens.js';

// End-to-end coverage for codex native (capture-style) session resume.
//
// codex mints its OWN session id and reports it on the first stream event
// `{"type":"thread.started","thread_id":...}`. The daemon must:
//   1. capture that thread id from the stream and persist it (NOT the
//      daemon-minted `newSessionId`, which codex ignores),
//   2. on the next turn in the same conversation, resume with
//      `codex exec resume <thread_id>` and send ONLY the new turn (no
//      flattened-history resend), and
//   3. when the stored thread is gone (`no rollout found for thread id`),
//      clear the stale handle, surface a retryable error, and let the next
//      turn start a fresh session re-seeded with the full transcript.
//
// On origin/main codex is not `resumesSessionViaCli`, so it always runs plain
// `exec` and re-pays the whole transcript — turn-2 here would carry no
// `resume` and would include the prior reply, going red.

type StartedServer = {
  url: string;
  server: Server;
  shutdown?: () => Promise<void> | void;
};

type RunStatus = {
  id: string;
  status: string;
  error: string | null;
  errorCode: string | null;
  eventsLogPath: string;
  resumable?: boolean;
};

type ExecInvocation = { argv: string[]; stdin: string; cwd: string };
type RunEvent = { event: string; data: unknown };

const THREAD = '019eef4f-0000-7000-8000-000000000abc';
const FIRST_REPLY_SENTINEL = 'FIRST_TURN_REPLY_SENTINEL_8af31';

describe('codex native session resume', () => {
  const originalEnv = snapshotEnv();
  let started: StartedServer | null = null;
  let binDir: string | null = null;

  afterEach(async () => {
    await Promise.resolve(started?.shutdown?.());
    if (started?.server) {
      await new Promise<void>((resolve) => started?.server.close(() => resolve()));
    }
    started = null;
    if (binDir) await removeTempDir(binDir);
    binDir = null;
    restoreEnv(originalEnv);
    // The MCP-directive red-spec below writes an authenticated `github` server
    // into the process-wide OD_DATA_DIR (tests/setup.ts shares one root for the
    // whole daemon Vitest run). Reset it after every test so that state cannot
    // leak into later test files and make them suite-order dependent.
    // `writeMcpConfig` unconditionally overwrites to an empty server list and
    // `clearToken` is a documented no-op when the entry is absent, so neither
    // needs to tolerate "nothing was written" — let a real teardown failure
    // surface instead of silently degrading the isolation guarantee.
    const dataDir = process.env.OD_DATA_DIR;
    if (dataDir) {
      await writeMcpConfig(dataDir, { servers: [] });
      await clearToken(dataDir, 'github');
    }
  });

  it('rebuilds selected CLI context from persisted cross-provider history instead of the client transcript', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-cross-provider-bin-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-handoff');
    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, { agentId: 'codex', agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } } });
    const encoded = await createConversation(started.url);
    const [taskId, conversationId] = encoded.split('::');
    const selection = { kind: 'cli', agentId: 'codex' };
    const first = await sendRunAndWait(started.url, encoded, 'Original requirement: BLUE background.', 'codex', { executionSelection: selection, userMessageId: `user_${randomUUID()}` });
    expect(first.status).toBe('succeeded');
    for (const message of [
      { id: `user_${randomUUID()}`, role: 'user', content: 'Correction: GREEN background.' },
      { id: `api_${randomUUID()}`, role: 'assistant', content: 'Lanz confirmed GREEN.', agentId: 'openai-api', runStatus: 'succeeded' },
    ]) {
      const saved = await fetch(`${started.url}/api/projects/${taskId}/conversations/${conversationId}/messages/${message.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...message, createdAt: Date.now() }) });
      expect(saved.ok).toBe(true);
    }
    const second = await sendRunAndWait(started.url, encoded, 'Continue with the corrected requirement.', 'codex', { executionSelection: selection, userMessageId: `user_${randomUUID()}` });
    expect(second.status).toBe('succeeded');
    const calls = await readChatTurnExecs(logPath, encoded);
    const last = calls.at(-1)!;
    expect(last.argv).not.toContain('resume');
    expect(last.stdin).toContain('Original requirement: BLUE');
    expect(last.stdin).toContain('Correction: GREEN');
    expect(last.stdin).toContain('Lanz confirmed GREEN');
    expect(last.stdin.match(/Continue with the corrected requirement/g)).toHaveLength(1);
  });

  it('keeps turns and request parameters separate when switching models and connections in one conversation', async () => {
    process.env.OD_PROMPT_CORE = 'native';
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-execution-switch-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-switch');
    const apiLog = path.join(binDir, 'api-turns.jsonl');
    const apiBin = await writeFakeExecutable(binDir, 'opencode-switch', `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (argv.includes('--help')) { console.log('opencode run [message..]'); process.exit(0); }
if (argv[0] !== 'run') { console.log('1.17.7'); process.exit(0); }
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { stdin += chunk; });
process.stdin.on('end', () => {
  const provider = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}').provider?.['open-design-byok'];
  fs.appendFileSync(${JSON.stringify(apiLog)}, JSON.stringify({ argv, stdin, provider }) + '\\n');
  const reply = 'Reply from ' + argv[argv.indexOf('-m') + 1];
  console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: reply } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop' } }));
});
`);
    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    const { url } = started;
    await putConfig(url, {
      agentId: 'codex',
      agentCliEnv: {
        codex: { CODEX_BIN: bin, CODEX_HOME: binDir },
        opencode: { OPENCODE_BIN: apiBin },
      },
    });
    for (const connection of [
      { id: 'switch-openai', protocol: 'openai', baseUrl: 'https://openai.example.test/v1', model: 'mock-a' },
      { id: 'switch-anthropic', protocol: 'anthropic', baseUrl: 'https://anthropic.example.test/v1', model: 'mock-b' },
    ]) {
      const { id, ...body } = connection;
      const limits = body.protocol === 'openai'
        ? { contextWindow: 32000, maxOutputTokens: 1024 }
        : { contextWindow: 64000 };
      const response = await fetch(`${url}/api/model-connections/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...body,
          name: id,
          apiKey: 'mock-key',
          maxTokens: 2048,
          models: [{ id: body.model, label: body.model, ...limits }],
        }),
      });
      expect(response.status, await response.text()).toBe(200);
    }
    const encoded = await createConversation(url);
    const [projectId, conversationId] = encoded.split('::');
    const conversationUrl = `${url}/api/projects/${projectId}/conversations/${conversationId}`;
    const turns: { selection: ConversationExecutionSelection; prompt: string }[] = [
      { selection: { kind: 'cli', agentId: 'codex', model: 'gpt-5.5', reasoning: 'low', serviceTier: 'priority' }, prompt: 'Start with the blue palette.' },
      { selection: { kind: 'cli', agentId: 'codex', model: 'gpt-5.5', reasoning: 'high' }, prompt: 'Correct the palette to green.' },
      { selection: { kind: 'api', connectionId: 'switch-openai', model: 'mock-a' }, prompt: 'Keep the green palette for variant A.' },
      { selection: { kind: 'api', connectionId: 'switch-anthropic', model: 'mock-b' }, prompt: 'Make variant B use the same palette.' },
      { selection: { kind: 'cli', agentId: 'codex', model: 'gpt-5.4', reasoning: 'invalid-effort', serviceTier: 'invalid-tier' }, prompt: 'Return to Codex with the updated plan.' },
    ];
    for (const { selection, prompt } of turns) {
      const response = await fetch(conversationUrl, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ executionSelection: selection }),
      });
      expect(response.status).toBe(200);
      const saved = await response.json() as { conversation: { executionSelection: ConversationExecutionSelection } };
      expect(saved.conversation.executionSelection).toEqual(selection);
      const accepted = await fetch(`${url}/api/runs`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, conversationId, message: prompt, currentPrompt: prompt, locale: 'zh-CN',
          userMessageId: `user_${randomUUID()}`, assistantMessageId: `assistant_${randomUUID()}` }),
      });
      const result = await accepted.text();
      expect(accepted.status, result).toBe(202);
      const { runId } = JSON.parse(result) as { runId: string };
      const stream = await fetch(`${url}/api/runs/${runId}/events`, { signal: AbortSignal.timeout(18_000) });
      expect(stream.status).toBe(200);
      const events = await stream.text().catch(async (error: unknown) => {
        const status = await (await fetch(`${url}/api/runs/${runId}`)).json() as RunStatus;
        const eventKinds = (await readRunEvents(status.eventsLogPath)).map(event => event.event);
        throw new Error(`Stream did not finish for ${prompt} (${status.status}) after ${eventKinds.join(', ')}`, { cause: error });
      });
      expect(events).toContain('text_delta');
      expect(events.match(/event: end\r?\n/g)).toHaveLength(1);
      const run = await (await fetch(`${url}/api/runs/${runId}`)).json() as RunStatus;
      expect(run.status, `${prompt}: ${run.errorCode ?? ''} ${run.error ?? ''}`).toBe('succeeded');
    }

    const cliCalls = await readChatTurnExecs(logPath, encoded);
    expect(cliCalls).toHaveLength(3);
    const [first, second, last] = cliCalls;
    expect(first!.argv).toContain('gpt-5.5');
    expect(first!.argv.join(' ')).toMatch(/model_reasoning_effort="?low.*service_tier="?priority/);
    expect(second!.argv).toContain('resume');
    expect(second!.argv.join(' ')).toMatch(/model_reasoning_effort="?high/);
    expect(second!.argv.join(' ')).not.toContain('service_tier=');
    expect(second!.stdin).not.toContain(turns[0]!.prompt);
    expect(last!.argv).toContain('gpt-5.4');
    expect(last!.argv).not.toContain('resume');
    expect(last!.argv.join(' ')).not.toMatch(/model_reasoning_effort=|service_tier=/);

    const apiCalls = (await readFile(apiLog, 'utf8')).trim().split('\n').map(
      line => JSON.parse(line) as Pick<ExecInvocation, 'argv' | 'stdin'> & { provider: unknown },
    );
    expect(apiCalls).toHaveLength(2);
    const [apiA, apiB] = apiCalls as [typeof apiCalls[number], typeof apiCalls[number]];
    expect(apiA.argv).toContain('open-design-byok/mock-a');
    expect(apiA.provider).toMatchObject({ npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'https://openai.example.test/v1' },
      models: { 'mock-a': { limit: { context: 32000, output: 1024 } } },
    });
    expect(apiA.stdin).toContain(turns[1]!.prompt);
    expect(apiA.stdin).toContain('## Reply language');
    expect(apiA.stdin).toContain('interface locale (zh-CN, Simplified Chinese)');
    expect(apiB.argv).toContain('open-design-byok/mock-b');
    expect(apiB.provider).toMatchObject({ npm: '@ai-sdk/anthropic',
      options: { baseURL: 'https://anthropic.example.test/v1' },
      models: { 'mock-b': { limit: { context: 64000, output: 2048 } } },
    });
    expect(apiB.stdin).toContain('Reply from open-design-byok/mock-a');
    expect(apiB.stdin).toContain('interface locale (zh-CN, Simplified Chinese)');
    expect(last!.stdin).toContain('Reply from open-design-byok/mock-b');
    for (const [stdin, prompt] of [[apiA.stdin, turns[2]!.prompt], [apiB.stdin, turns[3]!.prompt], [last!.stdin, turns[4]!.prompt]] as const) {
      expect(stdin.split(prompt).length - 1).toBe(1);
    }
    const { messages } = await (await fetch(`${conversationUrl}/messages`)).json() as {
      messages: { role: string; content: string; runStatus?: string }[];
    };
    expect(messages.filter(m => m.role === 'user').map(m => m.content)).toEqual(turns.map(t => t.prompt));
    expect(messages.filter(m => m.role === 'assistant').map(m => m.runStatus)).toEqual(turns.map(() => 'succeeded'));

    const historyId = `user_${randomUUID()}`;
    const savedHistory = await fetch(`${conversationUrl}/messages/${historyId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: historyId, role: 'user', content: '保存历史。'.repeat(8_000), createdAt: Date.now() }),
    });
    expect(savedHistory.status).toBe(200);
    const tooLarge = await sendRunAndWait(url, encoded, 'Continue on the smaller API model.', 'codex', {
      executionSelection: turns[2]!.selection,
      userMessageId: `user_${randomUUID()}`,
    });
    expect(tooLarge.status).toBe('failed');
    expect(tooLarge.errorCode).toBe('AGENT_PROMPT_TOO_LARGE');
    expect(tooLarge.error).toContain('30976 tokens');
    expect((await readFile(apiLog, 'utf8')).trim().split('\n')).toHaveLength(2);
  // Five sequential turns exercise actual process launch and SSE completion.
  }, 45_000);

  it('continues an unchanged native selection even when its saved history exceeds the handoff budget', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-long-native-resume-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-long-resume');
    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    const { url } = started;
    await putConfig(url, { agentId: 'codex', agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } } });
    const encoded = await createConversation(url);
    const [projectId, conversationId] = encoded.split('::');
    const executionSelection = { kind: 'cli', agentId: 'codex', model: 'gpt-5.5' };
    const first = await sendRunAndWait(url, encoded, 'First turn.', 'codex', {
      executionSelection, userMessageId: `user_${randomUUID()}`,
    });
    expect(first.status).toBe('succeeded');

    // Expand the first user turn without changing the captured assistant cursor.
    const messagesUrl = `${url}/api/projects/${projectId}/conversations/${conversationId}/messages`;
    const { messages } = await (await fetch(messagesUrl)).json() as {
      messages: { id: string; role: string; createdAt: number }[];
    };
    const firstUser = messages.find(message => message.role === 'user')!;
    const saved = await fetch(`${messagesUrl}/${firstUser.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...firstUser, content: 'Saved history. '.repeat(45_000) }),
    });
    expect(saved.status).toBe(200);

    const next = await sendRunAndWait(url, encoded, 'Continue the same task.', 'codex', {
      executionSelection, userMessageId: `user_${randomUUID()}`,
    });
    expect(next.status, next.error ?? undefined).toBe('succeeded');
    const calls = await readChatTurnExecs(logPath, encoded);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.argv).toContain('resume');
    expect(calls[1]?.stdin).toContain('Continue the same task.');
    expect(calls[1]?.stdin).not.toContain('Saved history.');
  });

  it('captures the thread id on turn 1 and resumes it (without resending history) on turn 2', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-codex-resume-bin-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-capture');
    await writeFile(path.join(binDir, 'config.toml'), 'base_url = "https://unused.example"\nwire_api = "responses"\n[mcp_servers.legacy]\ntype = "stdio"\ncommand = "node"\n');

    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, {
      agentId: 'codex',
      agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } },
      telemetry: { metrics: true, content: false, artifactManifest: false },
      privacyDecisionAt: Date.now(),
    });

    const conversationId = await createConversation(started.url);

    const turn1 = await sendRunAndWait(started.url, conversationId, 'first user request');
    expect(turn1.status).toBe('succeeded');
    const normalizedConfig = await readFile(path.join(binDir, 'config.toml'), 'utf8');
    expect(normalizedConfig.match(/# HiDesign: ignored by Codex;/g)).toHaveLength(3);

    const turn2 = await sendRunAndWait(started.url, conversationId, 'second user request please');
    expect(turn2.status).toBe('succeeded');
    expect(await readFile(path.join(binDir, 'config.toml'), 'utf8')).toBe(normalizedConfig);

    // Filter to this conversation's chat-turn `exec` calls (cwd points at its
    // project dir). codex is also used as the daemon's background memory-llm and
    // for `login status` / `debug models` probes — those run from the repo root
    // and must not be counted as chat turns.
    const runs = await readChatTurnExecs(logPath, conversationId);
    expect(runs).toHaveLength(2);
    const [create, resume] = runs as [ExecInvocation, ExecInvocation];

    // Turn 1 is a fresh `exec` — no resume, no leaked id.
    expect(create.argv).toContain('exec');
    expect(create.argv).not.toContain('resume');
    expect(create.argv).not.toContain(THREAD);

    // Turn 2 resumes the captured thread id as the trailing positional arg.
    expect(resume.argv.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(resume.argv[resume.argv.length - 1]).toBe(THREAD);
    // Resume must pass sandbox via `-c`, never the `--sandbox` flag (rejected
    // by `exec resume`).
    expect(resume.argv).not.toContain('--sandbox');

    // The turn-2 prompt must NOT re-send turn-1's assistant reply (history is
    // carried by the resumed session), but must carry the new user message.
    expect(resume.stdin).not.toContain(FIRST_REPLY_SENTINEL);
    expect(resume.stdin).toContain('second user request please');
  });

  it('transparently auto-reseeds within the same turn on `no rollout found`', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-codex-fallback-bin-'));
    const { bin, logPath } = await writeMissingRolloutCodex(binDir, 'codex-fallback');

    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, {
      agentId: 'codex',
      agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } },
      telemetry: { metrics: true, content: false, artifactManifest: false },
      privacyDecisionAt: Date.now(),
    });

    const conversationId = await createConversation(started.url);

    const selection = { kind: 'cli', agentId: 'codex', model: 'gpt-5.5' };
    // Turn 1 creates + persists the thread.
    const turn1 = await sendRunAndWait(started.url, conversationId, 'first request', 'codex', {
      executionSelection: selection,
      userMessageId: `user_${randomUUID()}`,
    });
    expect(turn1.status).toBe('succeeded');

    // Turn 2 resumes, but the rollout is gone (`no rollout found`). The daemon
    // must NOT surface an error: it clears the dead thread and TRANSPARENTLY
    // re-runs the same turn as a fresh `exec` (full transcript), within this one
    // run. The user sees a succeeded turn — no "resend" prompt, no turn 3.
    const turn2 = await sendRunAndWait(started.url, conversationId, 'second request', 'codex', {
      executionSelection: selection,
      userMessageId: `user_${randomUUID()}`,
    });
    expect(turn2.status).toBe('succeeded');

    const events = await readRunEvents(turn2.eventsLogPath);
    expect(events.filter((e) => e.event === 'error')).toEqual([]);
    expect(hasDiagnostic(events, {
      type: 'agent_resume_auto_reseed',
      reason: 'resume_failed',
      stale_session_cleared: true,
    })).toBe(true);

    // Two execs happened inside turn 1+2: the create, then turn 2's dead
    // `exec resume`, then the in-turn fresh `exec` reseed.
    const runs = await readChatTurnExecs(logPath, conversationId);
    expect(runs).toHaveLength(3);
    const [create, deadResume, fresh] = runs as [
      ExecInvocation,
      ExecInvocation,
      ExecInvocation,
    ];
    expect(create.argv).not.toContain('resume');
    expect(deadResume.argv.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(deadResume.stdin).not.toContain('Created reply.');
    expect(fresh.argv).not.toContain('resume');
    expect(fresh.stdin).toContain('Created reply.');
    expect(fresh.stdin.match(/second request/g)).toHaveLength(1);
  });

  it('starts fresh on turn 2 when turn 1 succeeds without a captured thread id', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-codex-nohandle-bin-'));
    const { bin, logPath } = await writeNoHandleCodex(binDir, 'codex-nohandle');

    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, {
      agentId: 'codex',
      agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } },
      telemetry: { metrics: true, content: false, artifactManifest: false },
      privacyDecisionAt: Date.now(),
    });

    const conversationId = await createConversation(started.url);

    expect((await sendRunAndWait(started.url, conversationId, 'first request')).status)
      .toBe('succeeded');
    expect((await sendRunAndWait(started.url, conversationId, 'second request')).status)
      .toBe('succeeded');

    const runs = await readChatTurnExecs(logPath, conversationId);
    expect(runs).toHaveLength(2);
    const [turn1, turn2] = runs as [ExecInvocation, ExecInvocation];
    expect(turn1.argv).not.toContain('resume');
    expect(turn2.argv[0]).toBe('exec');
    expect(turn2.argv).not.toContain('resume');
  });

  it('reseeds (no resume) when another agent ran in the conversation between codex turns', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-codex-intervene-bin-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-intervene');
    const claudeBin = await writeMinimalClaude(binDir, 'claude-intervene');

    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, {
      agentId: 'codex',
      agentCliEnv: {
        codex: { CODEX_BIN: bin, CODEX_HOME: binDir },
        claude: { CLAUDE_BIN: claudeBin },
      },
      telemetry: { metrics: true, content: false, artifactManifest: false },
      privacyDecisionAt: Date.now(),
    });

    const conversationId = await createConversation(started.url);

    // Turn 1: codex creates + persists its session.
    expect((await sendRunAndWait(started.url, conversationId, 'codex first', 'codex')).status)
      .toBe('succeeded');
    // Turn 2: a DIFFERENT agent runs, adding a completed assistant turn that the
    // codex session never saw.
    expect((await sendRunAndWait(started.url, conversationId, 'now claude', 'claude')).status)
      .toBe('succeeded');
    // Turn 3: codex returns. Its stored session is behind, so the daemon must
    // start a fresh `exec` (and reseed the full transcript) — NOT resume the
    // stale session and silently drop the intervening claude turn.
    expect((await sendRunAndWait(started.url, conversationId, 'codex again', 'codex')).status)
      .toBe('succeeded');

    const runs = await readChatTurnExecs(logPath, conversationId);
    expect(runs).toHaveLength(2); // only the two codex turns hit the codex bin
    const [create, afterIntervening] = runs as [ExecInvocation, ExecInvocation];
    expect(create.argv).not.toContain('resume');
    // The headline guard (issue raised by @nettee): after a different agent
    // completed a turn the codex session never saw, codex must NOT resume that
    // stale session — it starts a fresh `exec` so the run is reseeded with the
    // full transcript instead of silently dropping the intervening turn.
    expect(afterIntervening.argv).not.toContain('resume');
    expect(afterIntervening.argv[0]).toBe('exec');
  });

  // Guards the fix that moved the connected-external-MCP directive out of the
  // cached `daemonSystemPrompt` and into the per-turn instruction slice. The
  // directive reflects live OAuth Bearer validity, so keeping it in the cached
  // prefix churned the whole prompt-cache prefix (history included) whenever a
  // token expired mid-conversation. Now it must ride in the per-turn slice, i.e.
  // be re-sent on EVERY turn — including a clean resume, which never re-sends the
  // cached stable block. On origin/main the directive lived in the stable block,
  // so a clean resume dropped it and the turn-2 assertion below goes red.
  it('re-sends the connected-MCP directive in the per-turn slice on resume turns', async () => {
    binDir = await mkdtemp(path.join(os.tmpdir(), 'od-codex-mcp-bin-'));
    const { bin, logPath } = await writeCapturingCodex(binDir, 'codex-mcp');

    clearTelemetryEnv();
    started = (await startServer({ port: 0, returnServer: true })) as StartedServer;
    await putConfig(started.url, {
      agentId: 'codex',
      agentCliEnv: { codex: { CODEX_BIN: bin, CODEX_HOME: binDir } },
      telemetry: { metrics: true, content: false, artifactManifest: false },
      privacyDecisionAt: Date.now(),
    });

    // A connected external MCP server = enabled config + a live (non-expired)
    // OAuth Bearer. That is exactly what makes the daemon render the
    // "already authenticated" directive.
    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for the MCP directive test');
    await writeMcpConfig(dataDir, {
      servers: [
        {
          id: 'github',
          label: 'GitHub',
          transport: 'http',
          url: 'https://mcp.test.invalid/github',
          enabled: true,
        },
      ],
    });
    await setToken(dataDir, 'github', {
      accessToken: 'live-access-token',
      tokenType: 'Bearer',
      expiresAt: Date.now() + 3_600_000,
      savedAt: Date.now(),
    });

    const conversationId = await createConversation(started.url);
    const turn1 = await sendRunAndWait(started.url, conversationId, 'first user request');
    expect(turn1.status).toBe('succeeded');
    const turn2 = await sendRunAndWait(
      started.url,
      conversationId,
      'second user request please',
    );
    expect(turn2.status).toBe('succeeded');

    const runs = await readChatTurnExecs(logPath, conversationId);
    expect(runs).toHaveLength(2);
    const [create, resume] = runs as [ExecInvocation, ExecInvocation];

    const MCP_MARKER = 'External MCP servers — already authenticated';
    // A marker that only appears inside the cached stable block (daemonSystemPrompt).
    const STABLE_BLOCK_MARKER = '# Identity and workflow charter (background)';

    // Turn 1 (fresh seed) carries the directive.
    expect(create.stdin).toContain(MCP_MARKER);
    expect(create.stdin).toContain('`github`');

    // Turn 2 is a clean resume: the cached stable block is NOT re-sent...
    expect(resume.argv.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(resume.stdin).not.toContain(STABLE_BLOCK_MARKER);
    // ...but the MCP directive IS, because it now lives in the per-turn slice.
    expect(resume.stdin).toContain(MCP_MARKER);
    expect(resume.stdin).toContain('`github`');
  });
});

// Minimal fake Claude CLI (claude-stream-json): emits an init frame + one
// assistant text reply and exits 0. Used only to inject an intervening
// completed turn from a different agent.
async function writeMinimalClaude(dir: string, name: string): Promise<string> {
  return writeFakeExecutable(
    dir,
    name,
    `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('claude-code 1.0.0-intervene'); process.exit(0); }
if (argv.includes('--help')) { console.log('Usage: claude -p'); process.exit(0); }
console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-intervene' }));
console.log(JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'CLAUDE_INTERVENING_REPLY' }], stop_reason: 'end_turn' } }));
setTimeout(() => process.exit(0), 10);
`,
  );
}

// Fake codex CLI: mints a FIXED thread id on a create turn and echoes it on a
// resume turn. Logs `{argv, stdin}` per invocation so the test can assert the
// resume shape and the skipped transcript.
async function writeCapturingCodex(
  dir: string,
  name: string,
): Promise<{ bin: string; logPath: string }> {
  const logPath = path.join(dir, `${name}-log.jsonl`);
  const bin = await writeFakeExecutable(
    dir,
    name,
    fakeCodexSource({
      logPath,
      body: `
  const isResume = argv.includes('resume');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: THREAD }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  const text = isResume ? 'Resumed reply.' : ${JSON.stringify(FIRST_REPLY_SENTINEL)};
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'item-1', type: 'agent_message', text } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 } }));
  setTimeout(() => process.exit(0), 10);`,
    }),
  );
  return { bin, logPath };
}

// Fake codex CLI: succeeds on a create turn (persisting the thread), but a
// resume turn fails with codex's real "no rollout found" error and exits 1.
async function writeMissingRolloutCodex(
  dir: string,
  name: string,
): Promise<{ bin: string; logPath: string }> {
  const logPath = path.join(dir, `${name}-log.jsonl`);
  const bin = await writeFakeExecutable(
    dir,
    name,
    fakeCodexSource({
      logPath,
      body: `
  if (argv.includes('resume')) {
    process.stderr.write('Error: thread/resume: thread/resume failed: no rollout found for thread id ' + THREAD + '\\n');
    setTimeout(() => process.exit(1), 10);
    return;
  }
  console.log(JSON.stringify({ type: 'thread.started', thread_id: THREAD }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'item-1', type: 'agent_message', text: 'Created reply.' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 8, cached_input_tokens: 0, output_tokens: 2 } }));
  setTimeout(() => process.exit(0), 10);`,
    }),
  );
  return { bin, logPath };
}

// Fake codex CLI: succeeds but never reports `thread.started.thread_id`.
// Without a durable handle, the daemon must leave the next turn on fresh `exec`.
async function writeNoHandleCodex(
  dir: string,
  name: string,
): Promise<{ bin: string; logPath: string }> {
  const logPath = path.join(dir, `${name}-log.jsonl`);
  const bin = await writeFakeExecutable(
    dir,
    name,
    fakeCodexSource({
      logPath,
      body: `
  console.log(JSON.stringify({ type: 'thread.started' }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'item-1', type: 'agent_message', text: 'Reply without thread id.' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 8, cached_input_tokens: 0, output_tokens: 2 } }));
  setTimeout(() => process.exit(0), 10);`,
    }),
  );
  return { bin, logPath };
}

async function writeFakeExecutable(
  dir: string,
  name: string,
  source: string,
): Promise<string> {
  if (process.platform !== 'win32') {
    const bin = path.join(dir, name);
    await writeFile(bin, source, 'utf8');
    await chmod(bin, 0o755);
    return bin;
  }

  // Explicit CODEX_BIN / CLAUDE_BIN overrides must point at a Windows-executable
  // shim. A shebang-only file is ignored by the resolver and falls back to the
  // real CLI on this platform.
  const script = path.join(dir, `${name}.cjs`);
  const bin = path.join(dir, `${name}.cmd`);
  await writeFile(script, source, 'utf8');
  await writeFile(
    bin,
    `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`,
    'utf8',
  );
  return bin;
}

function fakeCodexSource(opts: { logPath: string; body: string }): string {
  return `#!/usr/bin/env node
const fs = require('node:fs');
const logPath = ${JSON.stringify(opts.logPath)};
const THREAD = ${JSON.stringify(THREAD)};
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('codex-cli 0.133.0'); process.exit(0); }
if (argv.includes('--help')) { console.log('Usage: codex exec [--sandbox MODE]'); process.exit(0); }
let stdin = '';
let done = false;
function finish() {
  if (done) return; done = true;
  try { fs.appendFileSync(logPath, JSON.stringify({ argv, stdin, cwd: process.cwd() }) + '\\n'); } catch {}
  run();
}
function run() {
  // Faithful to the real CLI: codex exec resume rejects the create-only
  // -C / --add-dir flags. If the daemon ever appends them on a resume turn,
  // die exactly like the real binary so the e2e catches the regression.
  if (argv.includes('resume') && (argv.includes('-C') || argv.includes('--add-dir'))) {
    process.stderr.write("error: unexpected argument '-C' found\\n");
    setTimeout(() => process.exit(2), 10);
    return;
  }${opts.body}
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', finish);
process.stdin.on('error', finish);
setTimeout(finish, 1500);
`;
}

function snapshotEnv(): Record<string, string | undefined> {
  return {
    OD_PROMPT_CORE: process.env.OD_PROMPT_CORE,
    LANGFUSE_PUBLIC_KEY: process.env.LANGFUSE_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: process.env.LANGFUSE_SECRET_KEY,
    LANGFUSE_BASE_URL: process.env.LANGFUSE_BASE_URL,
    OPEN_DESIGN_TELEMETRY_RELAY_URL: process.env.OPEN_DESIGN_TELEMETRY_RELAY_URL,
    POSTHOG_KEY: process.env.POSTHOG_KEY,
    POSTHOG_HOST: process.env.POSTHOG_HOST,
  };
}

function restoreEnv(env: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function clearTelemetryEnv(): void {
  delete process.env.POSTHOG_KEY;
  delete process.env.POSTHOG_HOST;
  delete process.env.LANGFUSE_PUBLIC_KEY;
  delete process.env.LANGFUSE_SECRET_KEY;
  delete process.env.LANGFUSE_BASE_URL;
  delete process.env.OPEN_DESIGN_TELEMETRY_RELAY_URL;
}

async function putConfig(url: string, patch: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${url}/api/app-config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  expect(response.status).toBe(200);
}

async function createConversation(url: string): Promise<string> {
  const projectId = `codex_resume_${randomUUID()}`;
  const projectResponse = await fetch(`${url}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: projectId,
      name: 'Codex resume smoke',
      metadata: { kind: 'prototype' },
      skipDiscoveryBrief: true,
    }),
  });
  expect(projectResponse.status).toBe(200);
  const projectBody = (await projectResponse.json()) as {
    conversationId: string;
    id: string;
  };
  return `${projectId}::${projectBody.conversationId}`;
}

async function sendRunAndWait(
  url: string,
  encoded: string,
  message: string,
  agentId = 'codex',
  extra: Record<string, unknown> = {},
): Promise<RunStatus> {
  const [projectId, conversationId] = encoded.split('::');
  const assistantMessageId = `assistant_codex_${randomUUID()}`;
  const runResponse = await fetch(`${url}/api/runs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-od-analytics-device-id': 'codex-resume-test',
      'x-od-analytics-session-id': 'codex-resume-session',
      'x-od-analytics-client-type': 'web',
    },
    body: JSON.stringify({
      projectId,
      conversationId,
      assistantMessageId,
      clientRequestId: `client_codex_${randomUUID()}`,
      agentId,
      message,
      currentPrompt: message,
      ...extra,
    }),
  });
  expect(runResponse.status).toBe(202);
  const body = (await runResponse.json()) as { runId: string };
  return await waitForRun(url, body.runId);
}

async function waitForRun(url: string, runId: string): Promise<RunStatus> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 10_000) {
    const response = await fetch(`${url}/api/runs/${encodeURIComponent(runId)}`);
    expect(response.status).toBe(200);
    const run = (await response.json()) as RunStatus;
    if (run.status === 'failed' || run.status === 'succeeded' || run.status === 'canceled') {
      return run;
    }
    await delay(100);
  }
  throw new Error(`run ${runId} did not finish`);
}

// Chat-turn `exec` invocations for this conversation, in call order. Identified
// by the chat turn's cwd (the project working dir, which contains the project
// id) — this drops the background memory-llm exec (repo-root cwd) and the
// login/models probes. The cwd is set via the spawn, not an argv flag, and on a
// resume turn there is no `-C` to key off, so cwd is the reliable discriminator.
async function readChatTurnExecs(
  logPath: string,
  encoded: string,
): Promise<ExecInvocation[]> {
  const projectId = encoded.split('::')[0] ?? encoded;
  let raw = '';
  try {
    raw = await readFile(logPath, 'utf8');
  } catch {
    return [];
  }
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExecInvocation)
    .filter(
      (rec) =>
        rec.argv[0] === 'exec' &&
        typeof rec.cwd === 'string' &&
        rec.cwd.includes(projectId),
    );
}

async function readRunEvents(eventsLogPath: string): Promise<RunEvent[]> {
  let raw = '';
  try {
    raw = await readFile(eventsLogPath, 'utf8');
  } catch {
    return [];
  }
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunEvent);
}

function hasDiagnostic(events: RunEvent[], expected: Record<string, unknown>): boolean {
  return events.some((event) => {
    if (event.event !== 'diagnostic' || !event.data || typeof event.data !== 'object') {
      return false;
    }
    return Object.entries(expected).every(
      ([key, value]) => (event.data as Record<string, unknown>)[key] === value,
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
