import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, test } from 'vitest';
import { identityFrame, modelsFrame, parseHostCommand } from '../src/protocol.js';
import { internals } from '../src/index.js';
import { registerRunToolToken } from '../src/shell-tool-token.js';

describe('@open-design/dsh-runtime protocol', () => {
  test('contributes only the current agent’s Run token to its tool environment', () => {
    const currentAgent = {};
    let agent: object | undefined;
    let resolve: (execution: { agent?: unknown }) => Record<string, string> = () => ({});
    let disposed = false;
    const shellEnv = { register(contribution: { resolve: typeof resolve }) {
      resolve = contribution.resolve;
      return () => { disposed = true; };
    } };
    const unregister = registerRunToolToken(shellEnv, 'fixture-run-token', () => agent);
    assert.deepEqual(resolve({ agent: currentAgent }), {});
    agent = currentAgent;
    assert.deepEqual(resolve({ agent: currentAgent }), { DSH_OD_TOOL_TOKEN: 'fixture-run-token' });
    assert.deepEqual(resolve({ agent: {} }), {});
    assert.deepEqual(resolve({}), {});
    unregister();
    assert.equal(disposed, true);
  });

  test('declares a dsh profile bundle patch', () => {
    const manifest = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } };
    };
    assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
    assert.match(readFileSync(resolve('cordis.patch.yml'), 'utf8'), /@open-design\/dsh-runtime/);
  });

  test('emits the strict probe identity', () => {
    assert.deepEqual(identityFrame('probe', 'test'), {
      v: 1,
      type: 'probe',
      runtime: 'open-design',
      protocol_version: 1,
      plugin_version: 'test',
      capabilities: {
        session_resume: true,
        session_cancel: true,
        structured_events: true,
        model_profiles: true,
        assistant_stream: true,
        shell_tool_token: true,
      },
    });
  });

  test('parses execute and cancel without retaining unknown fields', () => {
    assert.deepEqual(parseHostCommand({
      v: 1,
      type: 'execute',
      request_id: 'run-1',
      cwd: '/project',
      prompt: 'create',
      mcp_servers: [],
      ignored: 'value',
    }), {
      v: 1,
      type: 'execute',
      request_id: 'run-1',
      cwd: '/project',
      prompt: 'create',
      mcp_servers: [],
    });
    assert.deepEqual(parseHostCommand({ v: 1, type: 'cancel', request_id: 'run-1' }), {
      v: 1,
      type: 'cancel',
      request_id: 'run-1',
    });
  });

  test('emits a namespaced Harness model catalog', () => {
    assert.deepEqual(modelsFrame([{
      provider: 'deepseek-official',
      provider_name: 'DeepSeek',
      id: 'deepseek-v4-flash',
      name: 'DeepSeek-V4-Flash',
    }]), {
      v: 1,
      type: 'models',
      runtime: 'open-design',
      models: [{
        provider: 'deepseek-official',
        provider_name: 'DeepSeek',
        id: 'deepseek-v4-flash',
        name: 'DeepSeek-V4-Flash',
      }],
    });
  });

  test('keeps per-model reasoning metadata in the catalog', () => {
    assert.deepEqual(modelsFrame([{
      provider: 'deepseek-official',
      provider_name: 'DeepSeek',
      id: 'deepseek-v4-flash',
      name: 'DeepSeek-V4-Flash',
      reasoning_options: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High', default: true },
      ],
    }]).models[0]?.reasoning_options, [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High', default: true },
    ]);
  });

  test('maps terminal reasons and nested tool output', () => {
    assert.equal(internals.resultStatus({ kind: 'completed' }), 'completed');
    assert.equal(internals.resultStatus({ kind: 'aborted', reason: { kind: 'user' } }), 'cancelled');
    assert.equal(internals.resultStatus({ kind: 'blocked' }), 'failed');
    assert.equal(internals.contentText([
      { type: 'text', text: 'one' },
      {
        type: 'tool-result',
        toolCallId: 'call-1' as never,
        content: [{ type: 'text', text: 'two' }],
      },
    ]), 'onetwo');
    assert.deepEqual(internals.terminalOutput(''), {});
    assert.deepEqual(internals.terminalOutput('done'), { output: 'done' });
  });

  test('normalizes every failed terminal reason to a wire error', () => {
    assert.deepEqual(internals.resultError({ kind: 'blocked' }), {
      code: 'DSH_PROFILE_TURN_BLOCKED',
      message: 'DeepSeek Harness blocked the turn before it completed.',
    });
    assert.deepEqual(internals.resultError({
      kind: 'error',
      error: new Error('provider unavailable') as never,
    }), {
      code: 'DSH_PROFILE_TURN_FAILED',
      message: 'provider unavailable',
    });
    assert.deepEqual(internals.resultError(undefined), {
      code: 'DSH_PROFILE_MISSING_TURN_END',
      message: 'DeepSeek Harness became idle without reporting how the turn ended.',
    });
    assert.equal(internals.resultError({ kind: 'completed' }), undefined);
    assert.equal(internals.resultError({ kind: 'aborted', reason: { kind: 'user' } }), undefined);
  });

  test('preserves structured Harness error facts without object coercion', () => {
    assert.deepEqual(internals.errorFacts({
      code: 'MISSING_CREDENTIAL',
      message: 'Configure a DeepSeek API key in Harness.',
    }, 'DSH_PROFILE_TURN_FAILED'), {
      code: 'MISSING_CREDENTIAL',
      message: 'Configure a DeepSeek API key in Harness.',
    });
    assert.deepEqual(internals.errorFacts({ code: 'UNKNOWN', detail: 'private provider data' }, 'fallback'), {
      code: 'UNKNOWN',
      message: 'DeepSeek Harness reported an execution error.',
    });
    assert.doesNotMatch(
      internals.errorFacts({ code: 'UNKNOWN' }, 'fallback').message,
      /\[object Object\]/,
    );
  });

  test('keeps a bounded process-exit fallback after managed profile shutdown', () => {
    const calls: string[] = [];
    let scheduled: (() => void) | undefined;
    internals.requestProfileExit(
      (code) => calls.push(`managed:${code}`),
      () => calls.push('forced'),
      (callback, delayMs) => {
        calls.push(`scheduled:${delayMs}`);
        scheduled = callback;
        return { unref: () => calls.push('unref') };
      },
    );

    assert.deepEqual(calls, ['managed:0', 'scheduled:1000', 'unref']);
    scheduled?.();
    assert.deepEqual(calls, ['managed:0', 'scheduled:1000', 'unref', 'forced']);
  });

  test('replays cancellation received before execute initializes its AbortController', async () => {
    let createSignal: AbortSignal | undefined;
    let disposeCalls = 0;
    const handle = {
      agent: {
        session: { seq: 0 },
        whenIdle: async () => {},
        followup: async () => {},
        cancel: () => {},
      },
      dispose: async () => { disposeCalls += 1; },
    };
    const ctx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      },
      agents: {
        create: async ({ signal }: { signal: AbortSignal }) => {
          createSignal = signal;
          return handle;
        },
      },
      on: () => () => {},
      sessions: { flush: async () => {} },
    };
    const input = new PassThrough();
    const chunks: string[] = [];
    const exitCodes: number[] = [];
    const serving = internals.serve(
      { ...ctx, get: () => undefined } as never,
      { write: (chunk: string) => chunks.push(chunk) },
      (code) => exitCodes.push(code),
      input,
      (exit) => exit(0),
    );

    input.write(`${JSON.stringify({
      v: 1,
      type: 'cancel',
      request_id: 'run-handshake-cancel',
    })}\n`);
    input.write(`${JSON.stringify({
      v: 1,
      type: 'execute',
      request_id: 'run-handshake-cancel',
      cwd: '/project',
      prompt: 'do not start',
      mcp_servers: [],
    })}\n`);
    await serving;

    assert.equal(createSignal?.aborted, true);
    assert.equal(disposeCalls, 1);
    assert.deepEqual(exitCodes, [0]);
    const frames = chunks.map((chunk) => JSON.parse(chunk) as { type: string; status?: string });
    assert.equal(frames.at(-1)?.type, 'result');
    assert.equal(frames.at(-1)?.status, 'cancelled');
  });

  test('cancels a resumed request during restore without starting its follow-up turn', async () => {
    let finishRestore!: () => void;
    const restoring = new Promise<void>((resolveRestore) => { finishRestore = resolveRestore; });
    let followupCalls = 0;
    let disposeCalls = 0;
    const handle = {
      agent: {
        session: { seq: 7 },
        whenIdle: () => restoring,
        followup: async () => { followupCalls += 1; },
      },
      dispose: async () => { disposeCalls += 1; },
    };
    const ctx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      },
      agents: {
        resume: async () => handle,
      },
      on: () => () => {},
      sessions: { flush: async () => {} },
    };
    const chunks: string[] = [];
    const abort = new AbortController();
    const execution = internals.execute(ctx as never, {
      v: 1,
      type: 'execute',
      request_id: 'run-restore-cancel',
      cwd: '/project',
      prompt: 'do not start',
      mcp_servers: [],
      resume_session_id: 'session-1',
    }, { write: (chunk: string) => chunks.push(chunk) }, () => {}, abort.signal);

    await Promise.resolve();
    abort.abort();
    finishRestore();
    await execution;

    assert.equal(followupCalls, 0);
    assert.equal(disposeCalls, 1);
    assert.deepEqual(chunks.map((chunk) => JSON.parse(chunk) as unknown), [
      {
        v: 1,
        type: 'session',
        request_id: 'run-restore-cancel',
        session_id: 'session-1',
        resumed: true,
      },
      {
        v: 1,
        type: 'result',
        request_id: 'run-restore-cancel',
        status: 'cancelled',
        session_id: 'session-1',
        resume_rejected: false,
      },
    ]);
  });

  test('forwards Harness 0.2 live chunks for the active session and includes its reply in the result', async () => {
    const session = { id: 'session-1', seq: 0 };
    const listeners = new Map<string, (...args: any[]) => void>();
    const agent = {
      session,
      whenIdle: async () => {},
      followup: async () => {
        const stream = listeners.get('agent/assistant-stream')!;
        const frame = { type: 'chunk', chunk: { type: 'text-delta', text: 'ok' } };
        stream({ agent: { session: { id: 'other' } }, frame });
        stream({ agent: { session }, frame });
        listeners.get('session/event')!(session, { seq: 1, type: 'turn/end', data: { reason: { kind: 'completed' } } });
      },
    };
    const ctx = {
      agents: { resume: async () => ({ agent, dispose: async () => {} }) },
      on: (name: string, listener: (...args: any[]) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
      sessions: { flush: async () => {} },
    };
    const chunks: string[] = [];
    await internals.execute(ctx as never, {
      v: 1, type: 'execute', request_id: 'smoke', resume_session_id: session.id,
      model: { provider: 'test', id: 'test' }, cwd: '/project', prompt: 'Reply ok', mcp_servers: [],
    }, { write: (chunk) => chunks.push(chunk) }, () => {}, new AbortController().signal);
    const frames = chunks.map((chunk) => JSON.parse(chunk));
    assert.deepEqual(frames.filter(frame => frame.type === 'text').map(frame => frame.content), ['ok']);
    assert.equal(frames.at(-1)?.output, 'ok');
    assert.equal(listeners.size, 0);
  });

  test('cancellation remains authoritative while the active turn is being flushed', async () => {
    let idleCalls = 0;
    let notifyFlushStarted!: () => void;
    const flushStarted = new Promise<void>((resolveFlush) => { notifyFlushStarted = resolveFlush; });
    let finishFlush!: () => void;
    const flushFinished = new Promise<void>((resolveFlush) => { finishFlush = resolveFlush; });
    let disposeCalls = 0;
    const handle = {
      agent: {
        session: { seq: 0 },
        whenIdle: async () => { idleCalls += 1; },
        followup: async () => {},
      },
      dispose: async () => { disposeCalls += 1; },
    };
    const ctx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      },
      agents: {
        create: async () => handle,
      },
      on: () => () => {},
      sessions: {
        flush: async () => {
          notifyFlushStarted();
          await flushFinished;
        },
      },
    };
    const chunks: string[] = [];
    const abort = new AbortController();
    const execution = internals.execute(ctx as never, {
      v: 1,
      type: 'execute',
      request_id: 'run-active-cancel',
      cwd: '/project',
      prompt: 'keep working',
      mcp_servers: [],
    }, { write: (chunk: string) => chunks.push(chunk) }, () => {}, abort.signal);

    await flushStarted;
    abort.abort();
    finishFlush();
    await execution;

    assert.equal(idleCalls, 2);
    assert.equal(disposeCalls, 1);
    const frames = chunks.map((chunk) => JSON.parse(chunk) as { type: string; status?: string; error?: unknown });
    assert.equal(frames.filter((frame) => frame.type === 'result').length, 1);
    assert.equal(frames.at(-1)?.status, 'cancelled');
    assert.equal(frames.at(-1)?.error, undefined);
  });
});
