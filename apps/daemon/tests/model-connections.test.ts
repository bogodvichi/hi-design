import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelConnectionStore } from '../src/storage/model-connections.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
describe('model connection persistence', () => {
  it('rejects incomplete configurations without changing saved connections and supports keyless providers', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'od-connections-'));
    dirs.push(dir);
    const store = new ModelConnectionStore(dir);
    const input = {
      name: 'OpenAI',
      protocol: 'openai' as const,
      baseUrl: 'https://example.test/v1',
      model: 'm',
      apiKey: 'test-key',
    };
    expect(() => store.save('new', { ...input, model: ' ' })).toThrow(/model/);
    expect(() => store.save('new', { ...input, apiKey: '' })).toThrow(
      /API key/,
    );
    expect(store.list()).toHaveLength(1);
    store.save('new', input);
    expect(() => store.save('new', { ...input, apiKey: '' })).toThrow(
      /API key/,
    );
    expect(store.resolve('new').apiKey).toBe('test-key');
    store.save('local', {
      ...input,
      protocol: 'ollama',
      baseUrl: 'http://localhost:11434',
      requiresApiKey: false,
      apiKey: '',
    });
    expect(store.resolve('local').apiKey).toBe('');
  });
  it('persists and clears per-connection generation defaults without changing another connection', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'od-connections-'));
    dirs.push(dir);
    const store = new ModelConnectionStore(dir);
    const input = {
      name: 'Gateway',
      protocol: 'aihubmix' as const,
      baseUrl: 'https://aihubmix.com/v1',
      model: 'chat-a',
      apiKey: 'test-key',
    };
    store.save('one', {
      ...input,
      maxTokens: 8192,
      byokImageModel: 'image-a',
      byokSpeechVoice: 'nova',
    });
    store.save('two', { ...input, maxTokens: 4096, byokImageModel: 'image-b' });
    const reopened = new ModelConnectionStore(dir);
    expect(reopened.resolve('one')).toMatchObject({
      maxTokens: 8192,
      byokImageModel: 'image-a',
      byokSpeechVoice: 'nova',
    });
    reopened.save('one', input);
    expect(reopened.resolve('one').maxTokens).toBeUndefined();
    expect(reopened.resolve('one').byokImageModel).toBeUndefined();
    expect(reopened.resolve('two')).toMatchObject({
      maxTokens: 4096,
      byokImageModel: 'image-b',
    });
    expect(() => reopened.save('one', { ...input, maxTokens: -1 })).toThrow(
      'Invalid maximum',
    );
  });
  it('cannot redirect the automatic Lanz connection to another credential destination', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'od-connections-'));
    dirs.push(dir);
    const store = new ModelConnectionStore(dir);
    expect(() =>
      store.save('lanz', {
        name: 'Lanz',
        protocol: 'openai',
        baseUrl: 'https://other.test/v1',
        model: 'm',
      }),
    ).toThrow(/preset gateway/);
    expect(store.resolve('lanz').baseUrl).toContain('lanz.hikvision.com');
  });
  it('keeps same-protocol providers independent, never returns credentials, and survives reopening', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'od-connections-'));
    dirs.push(dir);
    const store = new ModelConnectionStore(dir);
    store.save('one', {
      name: 'One',
      protocol: 'openai',
      baseUrl: 'https://one.test/v1',
      model: 'shared',
      apiKey: 'secret-one',
    });
    store.save('two', {
      name: 'Two',
      protocol: 'openai',
      baseUrl: 'https://two.test/v1',
      model: 'shared',
      apiKey: 'secret-two',
    });
    store.save('one', {
      name: 'Renamed',
      protocol: 'openai',
      baseUrl: 'https://one.test/v1',
      model: 'next',
    });
    expect(JSON.stringify(store.list())).not.toContain('secret-');
    const reopened = new ModelConnectionStore(dir);
    expect(reopened.resolve('one').apiKey).toBe('secret-one');
    expect(reopened.resolve('two').apiKey).toBe('secret-two');
    expect(reopened.list().find((c) => c.id === 'one')?.model).toBe('next');
    reopened.remove('two');
    expect(() => reopened.resolve('two')).toThrow();
    expect(reopened.list().find((c) => c.id === 'lanz')?.baseUrl).toContain(
      'lanz.hikvision.com',
    );
  });
  it('requires new credentials when changing the destination of a saved connection', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'od-connections-'));
    dirs.push(dir);
    const store = new ModelConnectionStore(dir);
    store.save('one', {
      name: 'One',
      protocol: 'openai',
      baseUrl: 'https://one.test/v1',
      model: 'm',
      apiKey: 'secret',
    });
    expect(() =>
      store.save('one', {
        name: 'One',
        protocol: 'openai',
        baseUrl: 'https://other.test/v1',
        model: 'm',
      }),
    ).toThrow();
    expect(store.resolve('one').baseUrl).toBe('https://one.test/v1');
  });
});

it('persists ordered catalogues, retains overrides for older clients and validates IDs', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'od-catalog-')); dirs.push(dir);
  const store = new ModelConnectionStore(dir);
  const input = { name: 'Local', protocol: 'openai' as const, baseUrl: 'http://localhost:8000/v1', model: 'one', requiresApiKey: false };
  const models = [{ id: 'two', label: 'Second', contextWindow: 1000000, maxOutputTokens: 128000, supportsImageInput: true, imageInput: false }, { id: 'one', label: '' }];
  store.save('local', { ...input, models });
  expect(new ModelConnectionStore(dir).resolve('local').models).toEqual(models);
  store.save('local', input);
  expect(store.resolve('local').models).toEqual(models);
  expect(() => store.save('local', { ...input, models: [models[0]!, models[0]!] })).toThrow(/duplicate/);
  expect(store.resolve('local').models).toEqual(models);
  store.save('local', { ...input, models: null });
  expect(store.resolve('local').models).toBeUndefined();
});
