import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ToolPackCache } from "@/cache/index.js";
import type { ToolPackConfig } from "@/config/index.js";
import { NODE_RUNTIME_DIR_ENV } from "@/resources/node-runtime.js";
import { prepareResourceTree } from "@/win/resources.js";
import type { WinPaths } from "@/win/types.js";

const RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS = 15_000;
const originalNodeRuntimeDir = process.env[NODE_RUNTIME_DIR_ENV];
let nodeRuntimeFixtureRoot = "";
let nodeRuntimeFixtureBinary = "";

async function writeNodeRuntimeFixture(content: string): Promise<void> {
  await writeFile(nodeRuntimeFixtureBinary, content, "utf8");
}

beforeEach(async () => {
  nodeRuntimeFixtureRoot = await mkdtemp(join(tmpdir(), "hi-design-team-win-node-runtime-"));
  nodeRuntimeFixtureBinary = join(nodeRuntimeFixtureRoot, "node.exe");
  await writeNodeRuntimeFixture("fake official node\n");
  process.env[NODE_RUNTIME_DIR_ENV] = nodeRuntimeFixtureRoot;
});

afterEach(async () => {
  if (originalNodeRuntimeDir == null) delete process.env[NODE_RUNTIME_DIR_ENV];
  else process.env[NODE_RUNTIME_DIR_ENV] = originalNodeRuntimeDir;
  await rm(nodeRuntimeFixtureRoot, { force: true, recursive: true });
});

async function writeFakeOpenCodeCompanion(
  source: string,
  content = "#!/bin/sh\nexit 0\n",
): Promise<string> {
  const companion = join(dirname(source), "libexec", "opencode", "opencode");
  await mkdir(dirname(companion), { recursive: true });
  await writeFile(companion, content, "utf8");
  await chmod(companion, 0o755);
  return companion;
}

async function createWorkspaceFixture(workspaceRoot: string): Promise<void> {
  // Required distributable inputs of copyBundledResourceTrees.
  const forDesigner = {
    '.': ['README.txt', 'version.json', 'install.bat', 'install.command', 'install.ps1'],
    config: ['server.json', 'groups.json', 'group-map.json', 'pricing.json', 'member-groups.json'],
    scripts: ['collect_cowork.py', 'parse.py', 'static_org_map.py', 'update_collector.py'],
  };
  for (const [folder, names] of Object.entries(forDesigner)) {
    const target = join(workspaceRoot, 'for-designer', folder);
    await mkdir(target, { recursive: true });
    for (const name of names) await writeFile(join(target, name), 'fixture');
  }
  await mkdir(join(workspaceRoot, "design-templates", "orbit-general"), {
    recursive: true,
  });
  await mkdir(join(workspaceRoot, "design-systems", "sample"), {
    recursive: true,
  });
  await mkdir(join(workspaceRoot, "craft", "sample"), { recursive: true });
  await mkdir(join(workspaceRoot, "plugins", "_official", "sample"), {
    recursive: true,
  });
  await writeFile(
    join(workspaceRoot, "plugins", "_official", "sample", "hi-design-team.json"),
    "{\"id\":\"sample\"}\n",
    "utf8",
  );
  await mkdir(join(workspaceRoot, "plugins", "registry", "community"), {
    recursive: true,
  });
  await writeFile(
    join(workspaceRoot, "plugins", "registry", "community", "hi-design-team-marketplace.json"),
    "{\"plugins\":[]}\n",
    "utf8",
  );
  await mkdir(join(workspaceRoot, "assets", "frames"), { recursive: true });
  await mkdir(join(workspaceRoot, "assets", "community-pets", "sample"), {
    recursive: true,
  });
  await mkdir(join(workspaceRoot, "prompt-templates", "image"), {
    recursive: true,
  });
  await mkdir(join(workspaceRoot, "data", "plugin-previews"), {
    recursive: true,
  });
  await writeFile(
    join(workspaceRoot, "data", "plugin-previews", "manifest.json"),
    "{\"previews\":{}}\n",
    "utf8",
  );
  await mkdir(join(workspaceRoot, "plugins", "registry", "official"), {
    recursive: true,
  });
}

async function createDshRuntimeFixture(workspaceRoot: string): Promise<void> {
  const packageRoot = join(workspaceRoot, "packages", "dsh-runtime");
  await mkdir(join(packageRoot, "dist", "types"), { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    `${JSON.stringify({
      name: "@open-design/dsh-runtime",
      version: "0.1.0",
      files: ["dist"],
    }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(packageRoot, "dist", "index.js"), "export {};\n", "utf8");
  await writeFile(
    join(packageRoot, "dist", "types", "index.d.ts"),
    "export {};\n",
    "utf8",
  );
}

describe("prepareResourceTree", () => {
  it("omits official examples and templates from packaged resources and the cache key", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-official-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "resources");
    const cache = new ToolPackCache(join(root, "cache"));
    const prepare = () => prepareResourceTree(
      { workspaceRoot } as ToolPackConfig, { resourceRoot } as WinPaths, cache, { materialize: true },
    );
    try {
      await createWorkspaceFixture(workspaceRoot);
      const official = join("plugins", "_official");
      const excluded = ["examples", "image-templates", "video-templates"];
      for (const name of [...excluded, "atoms", "scenarios"]) {
        await mkdir(join(workspaceRoot, official, name));
        await writeFile(join(workspaceRoot, official, name, "SKILL.md"), name);
      }
      const first = await prepare();
      expect((await readdir(join(resourceRoot, official))).sort()).toEqual(["atoms", "sample", "scenarios"]);
      for (const name of excluded) {
        await writeFile(join(workspaceRoot, official, name, "SKILL.md"), "changed");
      }
      expect((await prepare()).key).toBe(first.key);
      await writeFile(join(workspaceRoot, official, "atoms", "SKILL.md"), "updated");
      expect((await prepare()).key).not.toBe(first.key);
      expect(await readFile(join(resourceRoot, official, "atoms", "SKILL.md"), "utf8")).toBe("updated");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("bundles the official Node runtime and invalidates the cache when it changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-node-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const bundledNode = join(resourceRoot, "bin", "node.exe");

    try {
      await createWorkspaceFixture(workspaceRoot);

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(bundledNode, "utf8")).resolves.toBe("fake official node\n");

      await writeNodeRuntimeFixture("fake official node v2\n");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(bundledNode, "utf8")).resolves.toBe("fake official node v2\n");
      expect(cache.report().entries.map((entry) => entry.status)).toEqual(["miss", "miss"]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);

  it("ignores retired pets and untracked skills in the resource tree and cache key", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-retired-pets-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "resources");
    const cache = new ToolPackCache(join(root, "cache"));
    try {
      await createWorkspaceFixture(workspaceRoot);
      await mkdir(join(workspaceRoot, "skills", "sample"), { recursive: true });
      const config = { workspaceRoot } as ToolPackConfig;
      const paths = { resourceRoot } as WinPaths;
      const first = await prepareResourceTree(config, paths, cache, { materialize: true });
      await writeFile(join(workspaceRoot, "assets", "community-pets", "sample", "pet.json"), '{}');
      await writeFile(join(workspaceRoot, "skills", "sample", "SKILL.md"), '{}');
      const second = await prepareResourceTree(config, paths, cache, { materialize: true });
      expect(second.key).toBe(first.key);
      expect(cache.report().entries.map((entry) => entry.status)).toEqual(["miss", "hit"]);
      await expect(access(join(resourceRoot, "community-pets"))).rejects.toThrow();
      await expect(access(join(resourceRoot, "skills"))).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);

  it("bundles the DeepSeek Harness runtime into the Windows resource tree", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-dsh-runtime-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;

    try {
      await createWorkspaceFixture(workspaceRoot);
      await createDshRuntimeFixture(workspaceRoot);

      await prepareResourceTree(
        config,
        paths,
        cache,
        { bundleAgentRuntimes: true, materialize: true },
        "workspace-build-dsh-v1",
      );

      const runtimeRoot = join(resourceRoot, "agent-runtimes", "deepseek-harness");
      const manifest = JSON.parse(
        await readFile(join(runtimeRoot, "manifest.json"), "utf8"),
      ) as {
        file: string;
        packageName: string;
        schemaVersion: number;
        sha256: string;
        version: string;
      };
      const tarballs = (await readdir(runtimeRoot)).filter((entry) => entry.endsWith(".tgz"));

      expect(manifest).toMatchObject({
        file: tarballs[0],
        packageName: "@open-design/dsh-runtime",
        schemaVersion: 1,
        version: "0.1.0",
      });
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(tarballs).toHaveLength(1);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);

  it("invalidates the Windows resource tree cache when design templates change", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-resources-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const templatePath = join(
      workspaceRoot,
      "design-templates",
      "orbit-general",
      "SKILL.md",
    );
    const materializedTemplatePath = join(
      resourceRoot,
      "design-templates",
      "orbit-general",
      "SKILL.md",
    );

    try {
      await createWorkspaceFixture(workspaceRoot);
      await writeFile(templatePath, "version one\n", "utf8");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(materializedTemplatePath, "utf8")).resolves.toBe(
        "version one\n",
      );

      await writeFile(templatePath, "version two\n", "utf8");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(materializedTemplatePath, "utf8")).resolves.toBe(
        "version two\n",
      );
      expect(cache.report().entries.map((entry) => entry.status)).toEqual([
        "miss",
        "miss",
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);

  it("invalidates the Windows resource tree cache when the plugin-preview manifest changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-previews-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const manifestPath = join(
      workspaceRoot,
      "data",
      "plugin-previews",
      "manifest.json",
    );
    const materializedManifestPath = join(
      resourceRoot,
      "data",
      "plugin-previews",
      "manifest.json",
    );

    try {
      await createWorkspaceFixture(workspaceRoot);
      await writeFile(manifestPath, "{\"previews\":{\"a\":1}}\n", "utf8");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(materializedManifestPath, "utf8")).resolves.toBe(
        "{\"previews\":{\"a\":1}}\n",
      );

      await writeFile(manifestPath, "{\"previews\":{\"a\":2}}\n", "utf8");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(materializedManifestPath, "utf8")).resolves.toBe(
        "{\"previews\":{\"a\":2}}\n",
      );
      expect(cache.report().entries.map((entry) => entry.status)).toEqual([
        "miss",
        "miss",
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);

  it("copies a configured Vela CLI binary into the Windows resource tree", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-vela-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const source = join(root, "source", "vela.exe");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const originalVelaBin = process.env.OPEN_DESIGN_VELA_CLI_BIN;

    try {
      await createWorkspaceFixture(workspaceRoot);
      await mkdir(join(root, "source"), { recursive: true });
      await writeFile(source, "fake vela exe\n", "utf8");
      await writeFakeOpenCodeCompanion(source, "fake opencode\n");
      process.env.OPEN_DESIGN_VELA_CLI_BIN = source;

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(join(resourceRoot, "bin", "vela.exe"), "utf8")).resolves.toBe(
        "fake vela exe\n",
      );
      await expect(
        readFile(join(resourceRoot, "bin", "libexec", "opencode", "opencode"), "utf8"),
      ).resolves.toBe("fake opencode\n");
    } finally {
      if (originalVelaBin == null) delete process.env.OPEN_DESIGN_VELA_CLI_BIN;
      else process.env.OPEN_DESIGN_VELA_CLI_BIN = originalVelaBin;
      await rm(root, { force: true, recursive: true });
    }
  });

  it("fails strict Windows resource preparation when configured Vela CLI is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-vela-strict-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = {
      workspaceRoot,
      requireVelaCli: true,
    } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const originalVelaBin = process.env.OPEN_DESIGN_VELA_CLI_BIN;

    try {
      await createWorkspaceFixture(workspaceRoot);
      process.env.OPEN_DESIGN_VELA_CLI_BIN = join(root, "missing", "vela.exe");
      await expect(
        prepareResourceTree(config, paths, cache, { materialize: true }),
      ).rejects.toThrow();
    } finally {
      if (originalVelaBin == null) delete process.env.OPEN_DESIGN_VELA_CLI_BIN;
      else process.env.OPEN_DESIGN_VELA_CLI_BIN = originalVelaBin;
      await rm(root, { force: true, recursive: true });
    }
  });

  it("invalidates the Windows resource tree cache when the Vela companion changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-vela-companion-"));
    const workspaceRoot = join(root, "workspace");
    const resourceRoot = join(root, "materialized", "hi-design-team");
    const source = join(root, "source", "vela.exe");
    const cache = new ToolPackCache(join(root, "cache"));
    const config = { workspaceRoot } as ToolPackConfig;
    const paths = { resourceRoot } as WinPaths;
    const originalVelaBin = process.env.OPEN_DESIGN_VELA_CLI_BIN;
    const materializedCompanion = join(
      resourceRoot,
      "bin",
      "libexec",
      "opencode",
      "opencode",
    );

    try {
      await createWorkspaceFixture(workspaceRoot);
      await mkdir(join(root, "source"), { recursive: true });
      await writeFile(source, "fake vela exe\n", "utf8");
      const sourceCompanion = await writeFakeOpenCodeCompanion(source, "companion one\n");
      process.env.OPEN_DESIGN_VELA_CLI_BIN = source;

      await prepareResourceTree(config, paths, cache, { materialize: true });
      await expect(readFile(materializedCompanion, "utf8")).resolves.toBe(
        "companion one\n",
      );

      await writeFile(sourceCompanion, "companion two\n", "utf8");

      await prepareResourceTree(config, paths, cache, { materialize: true });

      await expect(readFile(materializedCompanion, "utf8")).resolves.toBe(
        "companion two\n",
      );
      expect(cache.report().entries.map((entry) => entry.status)).toEqual([
        "miss",
        "miss",
      ]);
    } finally {
      if (originalVelaBin == null) delete process.env.OPEN_DESIGN_VELA_CLI_BIN;
      else process.env.OPEN_DESIGN_VELA_CLI_BIN = originalVelaBin;
      await rm(root, { force: true, recursive: true });
    }
  }, RESOURCE_TREE_CACHE_TEST_TIMEOUT_MS);
});
