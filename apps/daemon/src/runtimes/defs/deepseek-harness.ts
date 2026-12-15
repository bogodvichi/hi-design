import { existsSync } from 'node:fs';
import { access, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DEFAULT_MODEL_OPTION } from './shared.js';
import type { RuntimeAgentDef } from '../types.js';
import {
  parseDshProfileModelsOutput,
  parseDshProfileProbeOutput,
} from '../../agent-protocol/dsh-profile/index.js';

function parseModels(stdout: string) {
  const catalog = parseDshProfileModelsOutput(stdout);
  if (!catalog) return null;
  return [
    DEFAULT_MODEL_OPTION,
    ...catalog.map((model) => ({
      id: `${model.provider}/${model.id}`,
      label: `${model.name} · ${model.provider_name}`,
      ...(model.reasoning_options?.length
        ? {
            reasoningOptions: model.reasoning_options.map((effort) => ({
              id: effort.id,
              label: effort.name,
              ...(effort.default === true ? { default: true } : {}),
            })),
          }
        : {}),
    })),
  ];
}

export function hasOpenDesignProfile(env: NodeJS.ProcessEnv): boolean {
  return existsSync(path.join(resolveOpenDesignProfileDir(env), 'package.json'));
}

function hasOpenDesignCompanion(env: NodeJS.ProcessEnv): boolean {
  return existsSync(path.join(resolveOpenDesignProfileDir(env), 'node_modules', '@open-design', 'dsh-runtime', 'package.json'));
}

export function resolveOpenDesignProfileDir(env: NodeJS.ProcessEnv): string {
  const configuredHome = env.DSH_HOME?.trim();
  const dshHome = configuredHome
    ? path.resolve(configuredHome)
    : path.join(homedir(), '.dsh');
  return path.join(dshHome, 'profiles', 'open-design');
}

const DSH_VERSION_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;

export function parseDeepSeekHarnessVersion(raw: string): string | null {
  return DSH_VERSION_RE.exec(raw.trim())?.[1] ?? null;
}

async function readHarnessPackageVersion(launcher: string): Promise<string | null> {
  try {
    const entry = 'lib/bin.js';
    const resolved = await realpath(launcher);
    let directory = path.dirname(path.dirname(resolved));
    if (path.basename(resolved).toLowerCase() === 'dsh.cmd') {
      const shim = (await readFile(resolved, 'utf8')).replaceAll('\\', '/');
      if (!/"%(?:dp0%\/|~dp0\/?)node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js"/iu.test(shim)) return null;
      directory = path.join(path.dirname(resolved), 'node_modules', '@deepseek-ai', 'dsh');
      await access(path.join(directory, entry));
    } else if (path.relative(directory, resolved).split(path.sep).join('/') !== entry) {
      return null;
    }
    const pkg = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    if (pkg.name !== '@deepseek-ai/dsh' || pkg.bin?.dsh !== entry || typeof pkg.version !== 'string') return null;
    return parseDeepSeekHarnessVersion(pkg.version);
  } catch {
    return null;
  }
}

export const deepseekHarnessAgentDef = {
  id: 'deepseek-harness',
  name: 'DeepSeek Harness',
  bin: 'dsh',
  versionArgs: ['--version'],
  versionProbeTimeoutMs: 15_000,
  versionPolicy: {
    // `dsh` is published as a stream of release candidates whose sibling
    // packages peer-require each other, so the version our own installer
    // hands the user moves with upstream. Naming one of them made every user
    // who followed our instructions land on an "untested version" warning the
    // week after we bumped the installer. Accept the release line; a version
    // off it still warns.
    supportedVersions: ['0.1.0-rc.8', '0.1.1-rc.2', '0.2.2-rc.5'],
    // The line, not one point on it. Scoping this to `0.1.0-rc.N` was still a
    // pin: upstream shipped `0.1.1-rc.1` two days later and every user on it
    // was told their CLI was untested.
    //
    // Prerelease acceptance may never exceed what `packages/dsh-runtime`'s peer
    // ranges can install, or this suppresses the warning for a version whose
    // companion cannot resolve — a worse failure than the warning, and silent.
    // semver admits a prerelease only against a comparator sharing its exact
    // major.minor.patch AND carrying a prerelease, so the accepted release
    // candidates beyond the exact matches above are `0.1.0-rc.6+` and any
    // `0.1.1-rc.N`. Stable releases on the line need no such comparator.
    // `e2e/tests/dsh-installer-version-policy.test.ts` holds the two together.
    supportedVersionPattern: /^0\.1\.\d+$|^0\.1\.0-rc\.(?:[6-9]|[1-9]\d+)$|^0\.1\.1-rc\.\d+$/u,
    requireVersion: true,
    parse: parseDeepSeekHarnessVersion,
    readInstalledVersion: readHarnessPackageVersion,
  },
  compatibilityProbe: {
    args: ['--profile', 'open-design', '--probe'],
    // Starting the profile loads Harness plugins. The Windows CLI can spend
    // over ten seconds here during a full scan even with the companion installed.
    timeoutMs: 30_000,
    // rc.6 auto-initializes a missing profile before booting it, so avoid
    // invoking --probe until the user-installed profile already exists.
    preflight: hasOpenDesignProfile,
    isInstalled: hasOpenDesignCompanion,
    parse: (stdout, cliVersion: string | null = null) => {
      const probe = parseDshProfileProbeOutput(stdout);
      if (probe.capabilities.model_profiles !== true) {
        throw new Error('The installed connection component predates profile-specific model settings.');
      }
      if (cliVersion?.startsWith('0.2.') && !probe.capabilities.assistant_stream) {
        throw new Error('The installed connection component cannot read Harness 0.2 assistant streams.');
      }
      if (!probe.capabilities.shell_tool_token) {
        throw new Error('The installed connection component cannot authorize Harness shell tools. Update the connection component to use task tools.');
      }
      return probe.plugin_version;
    },
  },
  listModels: {
    args: ['--profile', 'open-design', '--models'],
    parse: parseModels,
    timeoutMs: 25_000,
  },
  fallbackModels: [DEFAULT_MODEL_OPTION],
  buildArgs: () => ['--profile', 'open-design', '--stdio'],
  promptViaStdin: true,
  streamFormat: 'dsh-profile-jsonl',
  resumesSessionViaProfileStdio: true,
  capturesSessionIdFromStream: true,
  supportsCustomModel: false,
} satisfies RuntimeAgentDef;
