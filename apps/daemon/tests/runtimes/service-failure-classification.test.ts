import { describe, expect, it } from 'vitest';
import { classifyAgentServiceFailure } from '../../src/runtimes/auth.js';
import { classifyRunFailure } from '../../src/run-failure-classification.js';

const EMPTY_OUTPUT_WITH_QUOTA_GUIDANCE =
  'Agent completed without producing any output. The model or provider may have returned an empty response. Check the agent logs for upstream errors, then try re-authenticating the agent, checking quota, or switching models.';

describe('classifyAgentServiceFailure', () => {
  it.each([
    EMPTY_OUTPUT_WITH_QUOTA_GUIDANCE,
    'Check your quota before retrying.',
    'quota',
  ])('does not infer a service failure from quota advice: %s', (text) => {
    expect(classifyAgentServiceFailure(text)).toBeNull();
  });

  it.each(['quota exceeded', 'quota exhausted', 'quota_exceeded', 'quota_exhausted', 'Individual quota reached'])(
    'recognizes explicit quota exhaustion: %s', (text) => {
      expect(classifyAgentServiceFailure(text)).toBe('RATE_LIMITED');
    },
  );

  it('classifies the official DeepSeek Harness missing-credential failure', () => {
    expect(
      classifyAgentServiceFailure(
        'dsh: MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"; export DEEPSEEK_API_KEY',
      ),
    ).toBe('AGENT_AUTH_REQUIRED');
  });

  it('classifies auth failures (Claude Code / codex style)', () => {
    for (const text of [
      'Error: 401 {"type":"authentication_error","message":"invalid x-api-key"}',
      'Incorrect API key provided: sk-***. ',
      'Please run /login to authenticate.',
      'Unauthorized: OAuth token has expired',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBe('AGENT_AUTH_REQUIRED');
    }
  });

  it('classifies quota / rate-limit / balance failures', () => {
    for (const text of [
      'Error: 429 Too Many Requests',
      'rate_limit_error: rate limit exceeded',
      'You exceeded your current quota, please check your plan and billing details.',
      'Your credit balance is too low to access the Anthropic API.',
      'insufficient_quota',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBe('RATE_LIMITED');
    }
  });

  it('classifies upstream/provider failures', () => {
    for (const text of [
      'Error: 529 {"type":"overloaded_error"}',
      'Service temporarily unavailable (503)',
      'Bad gateway',
      'The model is currently overloaded. Please try again later.',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBe('UPSTREAM_UNAVAILABLE');
    }
  });

  it('classifies a 5xx only with status context, not a bare number', () => {
    for (const text of [
      'HTTP 500 from provider',
      'status 503',
      'server error 502',
      '502 Bad Gateway',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBe('UPSTREAM_UNAVAILABLE');
    }
  });

  it('requires status context for auth/rate numbers too', () => {
    expect(classifyAgentServiceFailure('HTTP 401 Unauthorized')).toBe('AGENT_AUTH_REQUIRED');
    expect(classifyAgentServiceFailure('status code 429')).toBe('RATE_LIMITED');
  });

  it('checks auth before rate/upstream so a 401 is never misread', () => {
    expect(
      classifyAgentServiceFailure('401 unauthorized — also saw a 503 earlier'),
    ).toBe('AGENT_AUTH_REQUIRED');
  });

  it('returns null for ordinary process failures and empty text', () => {
    expect(classifyAgentServiceFailure('')).toBeNull();
    expect(classifyAgentServiceFailure('spawn ENOENT')).toBeNull();
    expect(
      classifyAgentServiceFailure('Segmentation fault (core dumped)'),
    ).toBeNull();
    expect(
      classifyAgentServiceFailure('TypeError: cannot read properties of undefined'),
    ).toBeNull();
  });

  it('does not misread unrelated numbers (line/size/duration) as a provider outage', () => {
    for (const text of [
      'Compiled 500 modules in 503ms; read 502 bytes at line 529',
      'Build failed at line 500 (exit code 1)',
      'Processed 4290 rows, 401 skipped, took 4290ms',
      'wrote 502 files',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBeNull();
    }
  });

  it('does not treat a process exit code as an HTTP status', () => {
    for (const text of [
      'exit code 401',
      'process exited with code 429',
      'command failed: exit code 503',
      'child process exited with code 500',
    ]) {
      expect(classifyAgentServiceFailure(text)).toBeNull();
    }
  });
});

describe('empty-output failure evidence', () => {
  it.each([
    { upstream: '', detail: 'empty_output', retryable: true },
    { upstream: 'insufficient_quota: You exceeded your current quota', detail: 'hard_quota', retryable: false },
    { upstream: 'quota exhausted', detail: 'hard_quota', retryable: false },
    { upstream: 'HTTP 429: Too many requests', detail: 'rate_limit_429', retryable: true },
    {
      upstream: 'You have reached the 5-hour usage limit for Kimi K2.6. Try again after 2026-08-12T06:34:47Z. This request was not charged to Wallet Credits.',
      detail: 'model_window_limit', retryable: true,
    },
  ])('uses upstream evidence rather than empty-output advice: $detail / $upstream', ({ upstream, detail, retryable }) => {
    const result = classifyRunFailure({
      result: 'failed',
      status: {
        status: 'failed', error: EMPTY_OUTPUT_WITH_QUOTA_GUIDANCE,
        errorCode: 'AGENT_EXECUTION_FAILED', exitCode: 0, signal: null,
      },
      agentId: 'byok-opencode',
      events: [
        { event: 'agent', data: { type: 'tool_use', id: 'call-1', name: 'bash', input: {} } },
        { event: 'agent', data: { type: 'tool_result', toolUseId: 'call-1', content: 'The user rejected permission to use this specific tool call.', isError: true } },
        { event: 'stderr', data: { chunk: upstream } },
        { event: 'error', data: { code: 'AGENT_EXECUTION_FAILED', message: EMPTY_OUTPUT_WITH_QUOTA_GUIDANCE, retryable: true } },
      ],
    });
    expect(result).toMatchObject({
      failure_category: detail === 'empty_output' ? 'empty_output' : 'rate_limit',
      failure_detail: detail,
      retryable,
      user_action: retryable ? 'retry' : 'none',
    });
    if (!upstream) expect(result?.failure_stage).toBe('post_tool_resume');
  });
});
