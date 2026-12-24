import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { hashJson, hashPath, ToolPackCache } from "../cache/index.js";
import type { ToolPackConfig } from "../config/index.js";
import {
  PACKAGED_RESOURCE_DIR_NAME,
} from "../config/index.js";
import {
  bundledOfficialPluginPaths,
  copyBundledResourceTrees,
  packBundledDshRuntime,
  winIconResource,
  winResources,
} from "../resources/index.js";
import {
  installNodeRuntime,
  nodeRuntimeCacheIdentity,
  resolveNodeRuntime,
  type ResolvedNodeRuntime,
} from "../resources/node-runtime.js";
import {
  copyOptionalVelaCliBinary,
  resolveOptionalVelaCliBinary,
  resolveOptionalVelaCliOpenCodeCompanionTree,
} from "../vela-cli.js";
import type { WinPaths, ResourceTreeCacheMetadata } from "./types.js";

const RESOURCE_TREE_CACHE_SCHEMA_VERSION = 12;

async function createResourceTreeCacheKey(
  config: ToolPackConfig,
  workspaceBuildKey: string,
  nodeRuntime: ResolvedNodeRuntime,
): Promise<string> {
  const velaCliBin = await resolveOptionalVelaCliBinary({
    requireBundled: config.requireVelaCli,
  });
  const velaOpenCodeCompanion =
    velaCliBin == null
      ? null
      : await resolveOptionalVelaCliOpenCodeCompanionTree(velaCliBin);
  return hashJson({
    assetsFrames: await hashPath(join(config.workspaceRoot, "assets", "frames")),
    craft: await hashPath(join(config.workspaceRoot, "craft")),
    designTemplates: await hashPath(join(config.workspaceRoot, "design-templates")),
    forDesigner: await hashPath(join(config.workspaceRoot, "for-designer")),
    node: "win.resource-tree",
    // The official Node binary under bin/ is part of this node's output; its
    // version and pinned archive digest must therefore be key inputs (R1).
    nodeRuntime: await nodeRuntimeCacheIdentity(nodeRuntime),
    pluginOfficial: await Promise.all((await bundledOfficialPluginPaths(config.workspaceRoot))
      .map((path) => hashPath(join(config.workspaceRoot, path)))),
    pluginPreviews: await hashPath(join(config.workspaceRoot, "data", "plugin-previews")),
    pluginRegistry: await hashPath(join(config.workspaceRoot, "plugins", "registry")),
    promptTemplates: await hashPath(join(config.workspaceRoot, "prompt-templates")),
    schemaVersion: RESOURCE_TREE_CACHE_SCHEMA_VERSION,
    sevenZipDll: await hashPath(winResources.sevenZipDll),
    sevenZipExe: await hashPath(winResources.sevenZipExe),
    requireVelaCli: config.requireVelaCli,
    velaCliBin: velaCliBin ? await hashPath(velaCliBin) : null,
    velaOpenCodeCompanion: velaOpenCodeCompanion
      ? await hashPath(velaOpenCodeCompanion)
      : null,
    workspaceBuildKey,
  });
}

export type ResourceTreeResult = {
  key: string;
  resourceRoot: string;
};

export async function prepareResourceTree(
  config: ToolPackConfig,
  paths: WinPaths,
  cache: ToolPackCache,
  options: { bundleAgentRuntimes?: boolean; materialize: boolean },
  workspaceBuildKey = "workspace-build-not-provided",
): Promise<ResourceTreeResult> {
  const nodeRuntime = await resolveNodeRuntime({ platform: "win32", arch: "x64" });
  const key = await createResourceTreeCacheKey(config, workspaceBuildKey, nodeRuntime);
  const node = {
    id: "win.resource-tree",
    key,
    outputs: [PACKAGED_RESOURCE_DIR_NAME],
    invalidate: async () => null,
    build: async ({ entryRoot }: { entryRoot: string }): Promise<ResourceTreeCacheMetadata> => {
      const resourceRoot = join(entryRoot, PACKAGED_RESOURCE_DIR_NAME);
      await mkdir(resourceRoot, { recursive: true });
      await copyBundledResourceTrees({
        workspaceRoot: config.workspaceRoot,
        resourceRoot,
      });
      if (options.bundleAgentRuntimes === true) {
        await packBundledDshRuntime({
          workspaceRoot: config.workspaceRoot,
          resourceRoot,
        });
      }
      await mkdir(join(resourceRoot, "bin"), { recursive: true });
      await cp(winResources.sevenZipExe, join(resourceRoot, "bin", "7z.exe"));
      await cp(winResources.sevenZipDll, join(resourceRoot, "bin", "7z.dll"));
      await installNodeRuntime({ resourceRoot, runtime: nodeRuntime, cacheDir: cache.root });
      await copyOptionalVelaCliBinary({
        platform: "win",
        requireBundled: config.requireVelaCli,
        resourceRoot,
      });
      return { resourceName: PACKAGED_RESOURCE_DIR_NAME };
    },
  };
  const manifest = await cache.acquire({
    materialize: options.materialize ? [{ from: PACKAGED_RESOURCE_DIR_NAME, to: paths.resourceRoot }] : [],
    node,
  });
  return {
    key,
    resourceRoot: options.materialize ? paths.resourceRoot : join(manifest.entryPath, PACKAGED_RESOURCE_DIR_NAME),
  };
}

export async function copyWinIcon(
  paths: WinPaths,
  config: Pick<ToolPackConfig, "releaseChannel">,
): Promise<void> {
  await mkdir(dirname(paths.winIconPath), { recursive: true });
  await cp(winIconResource(config), paths.winIconPath);
}
