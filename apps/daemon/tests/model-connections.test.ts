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
