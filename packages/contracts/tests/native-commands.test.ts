import { describe, expect, it } from 'vitest';
import { isContextSizeError, isRequestBodySizeError, parseCompactCommand } from '../src/api/native-commands.js';

describe('native command recognition', () => {
  it('recognizes only a standalone /compact command with optional focus', () => {
    expect(parseCompactCommand('/compact')).toEqual({ instructions: '' });
    expect(parseCompactCommand('/compact 保留布局要求')).toEqual({ instructions: '保留布局要求' });
    for (const text of ['What does /compact do?', '`/compact`', '```\n/compact\n```', '/compactness', '/compact\nPlease edit this file']) {
      expect(parseCompactCommand(text)).toBeNull();
    }
  });
  it.each([
    ['API Error: 400 {"error":"request body so large (1000)"}', true, false],
    ['Request Entity Too Large', true, false],
    ['Payload Too Large', true, false],
    ['HTTP/1.1 413', true, false],
    ['{"statusCode":413}', true, false],
    ['{"code":"payload_too_large"}', true, false],
    ['Prompt is too long', false, true],
    ['maximum context length exceeded', false, true],
    ['context window exceeded', false, true],
    ['{"code":"context_length_exceeded"}', false, true],
    ['API Error: 400 invalid tool schema', false, false],
    ['HTTP 401 unauthorized', false, false],
    ['failed to upload image', false, false],
  ])('distinguishes the request and context size limits for %s', (error, requestSize, contextSize) => {
    expect(isRequestBodySizeError(error)).toBe(requestSize);
    expect(isContextSizeError(error)).toBe(contextSize);
  });
});
