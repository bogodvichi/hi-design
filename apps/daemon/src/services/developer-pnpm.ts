import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createCommandInvocation } from '@open-design/platform';

const execFileAsync = promisify(execFile);

function workspaceRoot(cwd: string): string {
  for (let directory = cwd; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, 'pnpm-workspace.yaml'))) return directory;
    if (path.dirname(directory) === directory) return cwd;
  }
}

function projectRegistries(directory: string): Map<string, string> {
  const registries = new Map<string, string>();
  const filename = path.join(directory, '.npmrc');
  if (!existsSync(filename)) return registries;
  for (const line of readFileSync(filename, 'utf8').split(/\r?\n/)) {
    const match = /^\s*((?:@[\w.-]+:)?registry)\s*=\s*(.+?)\s*$/i.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const value = match[2].replace(/\s+[;#].*$/, '').replace(/^(['"])(.*)\1$/, '$2')
      .replace(/\$\{([\w]+)\}/g, (placeholder, name: string) => process.env[name] ?? placeholder);
    registries.set(match[1], value);
  }
  return registries;
}

function normalizeRegistry(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The preflight and install deliberately share the same launcher, cwd and environment. */
export async function installProjectPnpmDependencies(input: {
  cwd: string;
  pnpm?: string;
  checkOnly?: boolean;
  outputToStderr?: boolean;
}): Promise<number> {
  const { cwd } = input;
  if (!existsSync(path.join(cwd, 'package.json'))) throw new Error('Run install-pnpm from the directory containing package.json.');
  const root = workspaceRoot(cwd);
  const env = process.env;
  const executable = input.pnpm ?? (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
  const invocation = (args: string[]) => /\.[cm]?js$/i.test(executable)
    ? createCommandInvocation({ command: process.execPath, args: [executable, ...args], env })
    : createCommandInvocation({ command: executable, args, env });
  const registries = projectRegistries(root);
  if (root !== cwd) {
    for (const [key, value] of projectRegistries(cwd)) registries.set(key, value);
  }
  for (const [key, declared] of registries) {
    const config = invocation(['config', 'get', key]);
    const { stdout } = await execFileAsync(config.command, config.args, {
      cwd, env, timeout: 30_000, windowsHide: true, windowsVerbatimArguments: config.windowsVerbatimArguments,
    }).catch(() => { throw new Error(`PNPM_REGISTRY_CHECK_FAILED: unable to read pnpm configuration for ${key}.`); });
    const active = normalizeRegistry(stdout.trim());
    if (!active || active !== normalizeRegistry(declared)) {
      throw new Error(`PNPM_REGISTRY_MISMATCH: active pnpm ${key} differs from the project's .npmrc. Check registry overrides and use a pnpm launcher that reads the project configuration.`);
    }
  }
  if (input.checkOnly) return 0;
  const installArgs = existsSync(path.join(root, 'pnpm-lock.yaml')) ? ['install', '--frozen-lockfile'] : ['install'];
  const install = invocation(installArgs);
  return await new Promise<number>((resolve, reject) => {
    const child = spawn(install.command, install.args, {
      cwd, env, stdio: input.outputToStderr ? ['inherit', 2, 'inherit'] : 'inherit',
      windowsHide: true, windowsVerbatimArguments: install.windowsVerbatimArguments,
    });
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}
