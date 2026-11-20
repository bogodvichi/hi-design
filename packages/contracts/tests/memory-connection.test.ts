import { describe, expect, it } from 'vitest';
import { memoryModelForConnection } from '../src/api/memory-connection.js';

describe('connection-scoped Memory model', () => {
  it('keeps CLI and API choices independent, including explicit follow-chat', () => {
    const models = { 'cli:codex': 'small', 'api:codex': 'api-small', 'cli:claude': null };
    const legacy = { provider: 'anthropic' as const, executionSelection: { kind: 'cli' as const, agentId: 'claude', model: 'old' } };
    expect(memoryModelForConnection(models, legacy, { kind: 'cli', id: 'codex' })).toBe('small');
    expect(memoryModelForConnection(models, legacy, { kind: 'api', id: 'codex' })).toBe('api-small');
    expect(memoryModelForConnection(models, legacy, { kind: 'cli', id: 'claude' })).toBeNull();
    expect(memoryModelForConnection(models, legacy, { kind: 'cli', id: 'opencode' })).toBeNull();
  });
  it('reuses legacy choices only for the referenced connection or matching API destination', () => {
    const legacy = { provider: 'openai' as const, model: 'small', baseUrl: 'https://a.test/v1/' };
    expect(memoryModelForConnection({}, legacy, { kind: 'api', id: 'a', provider: 'openai', baseUrl: 'https://a.test/v1' })).toBe('small');
    expect(memoryModelForConnection({}, legacy, { kind: 'api', id: 'b', provider: 'openai', baseUrl: 'https://b.test/v1' })).toBeNull();
    const fixed = { ...legacy, executionSelection: { kind: 'api' as const, connectionId: 'a', model: 'fixed' } };
    expect(memoryModelForConnection({}, fixed, { kind: 'api', id: 'a' })).toBe('fixed');
    expect(memoryModelForConnection({}, fixed, { kind: 'cli', id: 'codex' })).toBeNull();
  });
});
