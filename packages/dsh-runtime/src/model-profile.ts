import { homedir } from 'node:os';
import path from 'node:path';
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot';

/** Import only model settings from the interactive profile. DSH composes
 * open-design and home overrides on top of the bundle in its normal order. */
export function readModelProfile(env: NodeJS.ProcessEnv) {
  const source = env.OD_DSH_MODEL_PROFILE || 'web';
  const configs: Record<string, unknown> = Object.create(null);
  if (source === 'open-design') return configs;
  if (source !== 'web' && source !== 'desktop') {
    throw new Error('OD_DSH_MODEL_PROFILE must be web, desktop, or open-design.');
  }
  const home = path.resolve(env.DSH_HOME?.trim() || path.join(homedir(), '.dsh'));
  const read = (dir: string) => loadOptionalPatches('open-design', path.join(dir, 'cordis.patch.yml')) ?? [];
  const modelEntries = new Set(['llm-pi-ai', 'llm-deepseek', 'llm-deepseek-account', 'agent-default-model']);
  for (const patch of read(path.join(home, 'profiles', source))) {
    if (patch.id && modelEntries.has(patch.id) && patch.config !== undefined) {
      configs[patch.id] = patch.config;
    }
  }
  // The default is read at execution time so a profile without a saved
  // selection retains the installed CLI version's own default.
  if (configs['agent-default-model'] && [path.join(home, 'profiles', 'open-design'), home]
    .some(dir => read(dir).some(patch => patch.id === 'agent-default-model' && patch.config !== undefined))) {
    delete configs['agent-default-model'];
  }
  return configs;
}
