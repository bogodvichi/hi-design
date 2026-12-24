import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveDaemonResourceRoot, resolveProcessResourcesPath } from './daemon-paths.js';
import { resolveProjectRoot } from './project-root.js';

/**
 * Node runtime selection for daemon-owned child processes.
 *
 * The daemon itself must stay on Electron-as-Node in packaged installs
 * because its native modules (better-sqlite3, sharp, node-pty, ...) are rebuilt
 * for the Electron ABI. Child processes must not: Electron's bundled Node
 * cannot read `package.json` files past the Windows MAX_PATH limit when
 * `LongPathsEnabled` is off, so every `#imports` specifier inside a deep
 * `node_modules` tree resolves as "not defined"
 * (`ERR_PACKAGE_IMPORT_NOT_DEFINED`) and Vite/Babel fail to start. The
 * official Node build shipped next to the app resources handles those paths,
 * so preview, build and logged commands run on it whenever it is available.
 */
export interface NodeBinOptions {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  execPath?: string;
  platform?: NodeJS.Platform;
  resourceRoot?: string | null;
  exists?: (candidate: string) => boolean;
}

export type NodeBinRuntimeOptions = Omit<NodeBinOptions, 'env' | 'resourceRoot'>;

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';

export function resolveOpenDesignNodeBin({
  env = process.env,
  execPath = process.execPath,
  platform = process.platform,
  resourceRoot = null,
  exists = fs.existsSync,
}: NodeBinOptions = {}): string {
  const configured = env.OD_NODE_BIN?.trim();
  if (configured) return configured;

  const bundledName = platform === 'win32' ? 'node.exe' : 'node';
  const bundled = resourceRoot
    ? (platform === 'win32' ? path.win32 : path).join(resourceRoot, 'bin', bundledName)
    : null;
  if (bundled && exists(bundled)) return bundled;

  return execPath;
}

function daemonResourceRoot(): string | null {
  try {
    return resolveDaemonResourceRoot({
      safeBases: [
        resolveProjectRoot(path.dirname(fileURLToPath(import.meta.url))),
        resolveProcessResourcesPath(),
        process.env.OD_INSTALLATION_DIR,
      ],
    });
  } catch {
    // A misconfigured OD_RESOURCE_ROOT must not take engineering tools down;
    // the daemon falls back to its own runtime instead.
    return null;
  }
}

let cachedNodeBin: string | undefined;

/** The Node-compatible runtime every daemon-owned child process must use. */
export function daemonNodeBin(): string {
  cachedNodeBin ??= resolveOpenDesignNodeBin({ resourceRoot: daemonResourceRoot() });
  return cachedNodeBin;
}

/**
 * True when `nodeBin` is a real Node binary rather than the daemon's own
 * executable. Electron-as-Node children need `ELECTRON_RUN_AS_NODE`, so the
 * environment may only be rewritten for a genuinely separate runtime.
 */
export function isStandaloneNodeBin(
  nodeBin: string,
  { execPath = process.execPath, platform = process.platform, exists = fs.existsSync }: NodeBinRuntimeOptions = {},
): boolean {
  if (!nodeBin || !path.isAbsolute(nodeBin) || !exists(nodeBin)) return false;
  const fold = (value: string) => (platform === 'win32' ? value.toLowerCase() : value);
  return fold(path.resolve(nodeBin)) !== fold(path.resolve(execPath));
}

/**
 * Prepare a child environment for a real Node runtime: drop Electron-as-Node
 * markers (Windows environment keys are case-insensitive), put the runtime
 * directory first on PATH so nested `node` shims resolve to it, and repair a
 * broken PATHEXT.
 */
export function withNodeRuntimeEnv(
  env: NodeJS.ProcessEnv,
  { nodeBin = daemonNodeBin(), execPath = process.execPath, platform = process.platform, exists = fs.existsSync }:
    NodeBinRuntimeOptions & { nodeBin?: string } = {},
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env };
  if (!isStandaloneNodeBin(nodeBin, { execPath, platform, exists })) return result;

  for (const key of Object.keys(result)) {
    if (/^ELECTRON_RUN_AS_NODE$/i.test(key)) delete result[key];
  }

  const nodeBinDir = path.dirname(nodeBin);
  const fold = (value: string) => (platform === 'win32' ? value.toLowerCase() : value);
  const normalize = (value: string) => value.replace(/[/\\]+$/, '');
  const pathKey = Object.keys(result).find(key => key.toLowerCase() === 'path') ?? 'PATH';
  const existingPath = typeof result[pathKey] === 'string' ? (result[pathKey] as string) : '';
  const parts = existingPath.split(path.delimiter).filter(part => part.length > 0);
  const alreadyIncluded = parts.some(part => fold(normalize(part)) === fold(normalize(nodeBinDir)));
  if (!alreadyIncluded) result[pathKey] = [nodeBinDir, ...parts].join(path.delimiter);

  if (platform === 'win32') {
    const pathextKey = Object.keys(result).find(key => key.toLowerCase() === 'pathext') ?? 'PATHEXT';
    const pathext = typeof result[pathextKey] === 'string' ? (result[pathextKey] as string) : '';
    if (!/\.exe/i.test(pathext)) result[pathextKey] = DEFAULT_PATHEXT;
  }

  return result;
}

/**
 * Map a `node` invocation — or a launch config that captured the daemon's own
 * executable — onto the resolved Node runtime, so recipes written against
 * either form keep working when the runtime changes.
 */
export function resolveNodeCommand(
  command: string,
  { nodeBin = daemonNodeBin(), execPath = process.execPath, platform = process.platform }:
    Omit<NodeBinRuntimeOptions, 'exists'> & { nodeBin?: string } = {},
): string {
  if (command === 'node') return nodeBin;
  if (!path.isAbsolute(command)) return command;
  const fold = (value: string) => (platform === 'win32' ? value.toLowerCase() : value);
  return fold(path.resolve(command)) === fold(path.resolve(execPath)) ? nodeBin : command;
}
