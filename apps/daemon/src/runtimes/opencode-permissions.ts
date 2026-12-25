import path from 'node:path';

import { pathContains } from '@open-design/platform';
import { agentCapabilities } from './capabilities.js';
import type { RuntimeAgentDef, RuntimeCapabilityMap } from './types.js';

export const OPENCODE_SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions';
export const OPENCODE_AUTO_PERMISSIONS_FLAG = '--auto';
export const OPENCODE_WORKSPACE_DIR_FLAG = '--dir';

export const OPENCODE_PERMISSION_CAPABILITY = {
  helpArgs: ['run', '--help'],
  capabilityFlags: {
    [OPENCODE_AUTO_PERMISSIONS_FLAG]: 'autoPermissions',
    [OPENCODE_SKIP_PERMISSIONS_FLAG]: 'skipPermissions',
  },
} satisfies Pick<RuntimeAgentDef, 'helpArgs' | 'capabilityFlags'>;

export function appendOpenCodePermissionBypass(
  args: string[],
  agentId: string,
  caps: RuntimeCapabilityMap | undefined = agentCapabilities.get(agentId),
): void {
  if (caps?.autoPermissions) {
    args.push(OPENCODE_AUTO_PERMISSIONS_FLAG);
  }
  if (caps?.skipPermissions) {
    args.push(OPENCODE_SKIP_PERMISSIONS_FLAG);
  }
}

/**
 * Pin OpenCode's workspace to the resolved project directory.
 *
 * OpenCode does not treat its process cwd as the project: it walks up to the
 * nearest enclosing git root and adopts THAT as the worktree (verified with
 * `opencode debug scrap`, whose every registered project is a git root). A
 * managed project directory is not a git repository, and a development install
 * keeps the daemon data directory under the repository root — so OpenCode walks
 * past the project and adopts the whole Hi Design checkout.
 *
 * The consequences are all silent: the agent names the repository root as its
 * workspace and writes the deliverable there, the project directory stays
 * empty, `snapshotProjectArtifactsAsync(cwd)` sees nothing, and the Run reports
 * `no_artifact`. `permission.external_directory` cannot catch it either — once
 * the repository is the worktree, writing inside it is an in-project write.
 *
 * Sent unconditionally, matching the BYOK OpenCode definition that already
 * carried this workaround. Gating it on the `--help` capability probe would
 * turn a missing flag back into the silent data-loss bug; an OpenCode build
 * without `--dir` should fail loudly at spawn instead.
 */
export function appendOpenCodeWorkspaceDir(
  args: string[],
  cwd: string | null | undefined,
): void {
  if (typeof cwd !== 'string' || cwd.length === 0) return;
  args.push(OPENCODE_WORKSPACE_DIR_FLAG, cwd);
}

/** OpenCode assigns the handle on creation. Only a validated, captured handle can be continued. */
export function appendOpenCodeResumeSession(args: string[], sessionId?: string | null): void {
  if (typeof sessionId === 'string' && sessionId.length > 0) args.push('-s', sessionId);
}

export type OpenCodeExternalDirectoryDenial =
  | 'platform-managed'
  | 'platform-runtime'
  | 'external';

/**
 * Runtime data may be linked during worktree activation, while the packaged
 * daemon source next to OD_BIN never belongs in the task workspace. Separate
 * the two so a model can be told not to search platform source code.
 */
export function classifyOpenCodeExternalDirectoryDenial({
  deniedDirectory,
  runtimeDataDir,
  daemonRuntimeRoot,
}: {
  deniedDirectory: string | undefined;
  runtimeDataDir: string;
  daemonRuntimeRoot: string;
}): OpenCodeExternalDirectoryDenial {
  if (!deniedDirectory) return 'external';
  if (pathContains(daemonRuntimeRoot, deniedDirectory)) return 'platform-runtime';
  if (pathContains(runtimeDataDir, deniedDirectory)) return 'platform-managed';
  return 'external';
}
