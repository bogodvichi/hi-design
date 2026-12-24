import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createPackageManagerInvocation } from "@open-design/platform";

import type { ToolPackConfig } from "../config/index.js";

const execFileAsync = promisify(execFile);

function resolveToolsPackRoot(startDir: string): string {
  const maxDepth = 6;
  let current = startDir;

  for (let depth = 0; depth < maxDepth; depth += 1) {
    try {
      const raw = readFileSync(join(current, "package.json"), "utf8");
      const parsed = JSON.parse(raw) as { name?: unknown };
      if (parsed.name === "@open-design/tools-pack") {
        return current;
      }
    } catch {
      // Keep walking until we find the tools-pack package root.
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  throw new Error(`tools-pack: unable to resolve package root from ${startDir}`);
}

export const toolsPackRoot = resolveToolsPackRoot(dirname(fileURLToPath(import.meta.url)));
export const resourcesRoot = join(toolsPackRoot, "resources");

export const macResources = {
  entitlements: join(resourcesRoot, "mac", "entitlements.mac.plist"),
  entitlementsInherit: join(resourcesRoot, "mac", "entitlements.mac.inherit.plist"),
  icon: join(resourcesRoot, "mac", "icon.icns"),
  iconBeta: join(resourcesRoot, "mac", "icon-beta.icns"),
  iconBetaPng: join(resourcesRoot, "mac", "icon-beta.png"),
  iconPng: join(resourcesRoot, "mac", "icon.png"),
  notarizeHook: join(resourcesRoot, "mac", "notarize.cjs"),
  webStandaloneAfterPackHook: join(resourcesRoot, "web-standalone-after-pack.cjs"),
} as const;

export const winResources = {
  icon: join(resourcesRoot, "win", "icon.ico"),
  iconBeta: join(resourcesRoot, "win", "icon-beta.ico"),
  sevenZipDll: join(resourcesRoot, "win", "7zip", "7z.dll"),
  sevenZipExe: join(resourcesRoot, "win", "7zip", "7z.exe"),
  webStandaloneAfterPackHook: join(resourcesRoot, "web-standalone-after-pack.cjs"),
} as const;

export const linuxResources = {
  icon: join(resourcesRoot, "linux", "icon.png"),
  iconBeta: join(resourcesRoot, "linux", "icon-beta.png"),
  desktopTemplate: join(resourcesRoot, "linux", "open-design.desktop.template"),
} as const;

type IconChannelConfig = Pick<ToolPackConfig, "releaseChannel">;

function isBetaIconChannel(config: IconChannelConfig): boolean {
  return config.releaseChannel === "beta";
}

// Beta ships a green-bordered icon so the two co-installed channels stay
// distinguishable on the desktop. Stable keeps the original artwork.
export function winIconResource(config: IconChannelConfig): string {
  return isBetaIconChannel(config) ? winResources.iconBeta : winResources.icon;
}

export function macIconResource(config: IconChannelConfig): string {
  return isBetaIconChannel(config) ? macResources.iconBeta : macResources.icon;
}

export function linuxIconResource(config: IconChannelConfig): string {
  return isBetaIconChannel(config) ? linuxResources.iconBeta : linuxResources.icon;
}

// Tray/window icon for the packaged desktop runtime (read from
// process.resourcesPath at runtime; dev resolves from the source tree).
export function runtimeIconResource(
  config: Pick<ToolPackConfig, "workspaceRoot" | "releaseChannel">,
): string {
  return isBetaIconChannel(config)
    ? macResources.iconBetaPng
    : join(config.workspaceRoot, "apps", "web", "public", "app-icon.png");
}

const BUNDLED_RESOURCE_TREES = [
  // After the skills/design-templates split (specs/current/skills-and-design-templates.md)
  // the rendering catalogue lives under its own root and the daemon
  // resolves it via DESIGN_TEMPLATES_DIR. Bundle it like any other
  // first-class resource so packaged builds carry the full template set.
  { from: "design-templates", to: "design-templates" },
  { from: "craft", to: "craft" },
  { from: join("plugins", "registry"), to: join("plugins", "registry") },
  { from: join("assets", "frames"), to: "frames" },
  { from: "prompt-templates", to: "prompt-templates" },
  // Baked plugin-preview manifest. The gallery's pre-rendered hover-pan clips
  // live on R2; the daemon needs this checked-in manifest to map each plugin to
  // its clip (it serves clips from R2 when the files aren't on disk, which is the
  // packaged case). Without it the packaged daemon reads an empty manifest and the
  // gallery falls back to live, GPU-expensive iframes instead of the baked clips.
  { from: join("data", "plugin-previews"), to: join("data", "plugin-previews") },
] as const;

export async function bundledOfficialPluginPaths(workspaceRoot: string): Promise<string[]> {
  const root = join("plugins", "_official");
  const excluded = new Set(["examples", "image-templates", "video-templates"]);
  return (await readdir(join(workspaceRoot, root)))
    .filter((name) => !excluded.has(name))
    .sort()
    .map((name) => join(root, name));
}

export async function copyBundledResourceTrees({
  workspaceRoot,
  resourceRoot,
}: {
  workspaceRoot: string;
  resourceRoot: string;
}): Promise<void> {
  const official = await bundledOfficialPluginPaths(workspaceRoot);
  for (const entry of [...BUNDLED_RESOURCE_TREES, ...official.map((from) => ({ from, to: from }))]) {
    await cp(join(workspaceRoot, entry.from), join(resourceRoot, entry.to), {
      recursive: true,
    });
  }

  // Bundle only distributable ForDesigner files. In particular, never ship the
  // sample data/ state files, local identity.json, tests, or Python __pycache__.
  // They are user-owned state and must not be introduced by a packaged build.
  const forDesignerSource = join(workspaceRoot, 'for-designer');
  const forDesignerDest = join(resourceRoot, 'for-designer');
  const distributable = {
    '.': ['README.txt', 'version.json', 'install.bat', 'install.command', 'install.ps1'],
    config: ['server.json', 'groups.json', 'group-map.json', 'pricing.json', 'member-groups.json'],
    scripts: ['collect_cowork.py', 'parse.py', 'static_org_map.py', 'update_collector.py'],
  } as const;
  for (const [folder, names] of Object.entries(distributable)) {
    const dst = folder === '.' ? forDesignerDest : join(forDesignerDest, folder);
    await mkdir(dst, { recursive: true });
    for (const name of names) {
      const src = folder === '.' ? join(forDesignerSource, name) : join(forDesignerSource, folder, name);
      await cp(src, join(dst, name));
    }
  }
}

export const DSH_RUNTIME_RESOURCE_DIRECTORY = join("agent-runtimes", "deepseek-harness");

export type BundledDshRuntimeManifest = {
  file: string;
  packageName: "@open-design/dsh-runtime";
  schemaVersion: 1;
  sha256: string;
  version: string;
};

/**
 * Materializes the OD-owned DSH profile as a fixed, integrity-addressed
 * package inside the application resources. The user's official `dsh`
 * installation remains external; this tarball is only the thin bridge that
 * teaches it Hi Design's versioned JSONL stdio protocol.
 */
export async function packBundledDshRuntime({
  workspaceRoot,
  resourceRoot,
}: {
  workspaceRoot: string;
  resourceRoot: string;
}): Promise<BundledDshRuntimeManifest> {
  const packageRoot = join(workspaceRoot, "packages", "dsh-runtime");
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
    name?: unknown;
    version?: unknown;
  };
  if (packageJson.name !== "@open-design/dsh-runtime" || typeof packageJson.version !== "string") {
    throw new Error("tools-pack: invalid @open-design/dsh-runtime package metadata");
  }

  const destination = join(resourceRoot, DSH_RUNTIME_RESOURCE_DIRECTORY);
  await rm(destination, { force: true, recursive: true });
  await mkdir(destination, { recursive: true });

  const invocation = createPackageManagerInvocation(
    ["-C", packageRoot, "pack", "--pack-destination", destination],
    process.env,
  );
  await execFileAsync(invocation.command, invocation.args, {
    cwd: workspaceRoot,
    env: process.env,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });

  const tarballs = (await readdir(destination)).filter((entry) => entry.endsWith(".tgz"));
  if (tarballs.length !== 1 || tarballs[0] == null) {
    throw new Error(`tools-pack: expected one DSH runtime tarball, got ${tarballs.length}`);
  }
  const file = tarballs[0];
  const sha256 = createHash("sha256").update(await readFile(join(destination, file))).digest("hex");
  const manifest: BundledDshRuntimeManifest = {
    file,
    packageName: "@open-design/dsh-runtime",
    schemaVersion: 1,
    sha256,
    version: packageJson.version,
  };
  await writeFile(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}
