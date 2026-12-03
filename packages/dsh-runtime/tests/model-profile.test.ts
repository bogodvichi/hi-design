import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readModelProfile } from '../src/model-profile.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it('imports model entries only from the chosen profile and preserves the integration default', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'od-model-profile-'));
  homes.push(home);
  const patch = (profile: string, rows: unknown[]) => {
    const dir = path.join(home, 'profiles', profile);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'cordis.patch.yml'), JSON.stringify(rows));
  };
  const defaults = { provider: 'custom', model: 'one' };
  const providers = { custom: { models: [{ id: 'one' }] } };
  patch('web', [
    { id: 'llm-pi-ai', config: { providers } },
    { id: 'agent-default-model', config: defaults },
    { id: 'sandbox-policy', config: { mode: 'read-only' } },
  ]);
  const env = { DSH_HOME: home };
  expect(readModelProfile(env)).toEqual({
    'llm-pi-ai': { providers }, 'agent-default-model': defaults,
  });
  expect(readModelProfile({ ...env, OD_DSH_MODEL_PROFILE: 'open-design' })).toEqual({});
  patch('desktop', [{ id: 'llm-deepseek', config: { models: [{ id: 'two' }] } }]);
  expect(readModelProfile({ ...env, OD_DSH_MODEL_PROFILE: 'desktop' })).toEqual({
    'llm-deepseek': { models: [{ id: 'two' }] },
  });
  patch('open-design', [{ id: 'agent-default-model', config: { provider: 'own', model: 'own' } }]);
  expect(readModelProfile(env)).toEqual({ 'llm-pi-ai': { providers } });
});
