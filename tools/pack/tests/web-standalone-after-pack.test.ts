import { access, chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path, { join } from "node:path";

import { Arch } from "electron-builder";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const runWebStandaloneAfterPack = require("../resources/web-standalone-after-pack.cjs") as (context: unknown) => Promise<void>;

const CONFIG_ENV = "OD_TOOLS_PACK_WEB_STANDALONE_HOOK_CONFIG";
const darwinSymlinkIt = process.platform === "win32" ? it.skip : it;

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writePackage(packageRoot: string, packageName: string): Promise<void> {
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    `${JSON.stringify({ name: packageName, version: "0.0.0" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(packageRoot, "index.js"), "module.exports = {};\n", "utf8");
}

async function writeEsmPackage(packageRoot: string, packageName: string, source: string): Promise<void> {
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    `${JSON.stringify({ exports: "./index.js", name: packageName, type: "module", version: "0.0.0" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(packageRoot, "index.js"), source, "utf8");
}

async function writeSharpRuntimeFixture(options: {
  arch: string;
  omitPackage?: string;
  platformName: "darwin" | "win32";
  resourcesRoot: string;
  runtimeSourceRoot: string;
}): Promise<void> {
  const arch = options.arch;
  const platform = options.platformName === "darwin" ? "darwin" : "win32";
  const nativePackage = `@img/sharp-${platform}-${arch}`;
  const libvipsPackage = options.platformName === "darwin"
    ? `@img/sharp-libvips-${platform}-${arch}`
    : null;
  const packages = ["@img/colour", nativePackage, ...(libvipsPackage == null ? [] : [libvipsPackage])];
  const sourceNodeModulesRoot = join(options.runtimeSourceRoot, "node_modules");

  for (const packageName of packages) {
    if (packageName === options.omitPackage) continue;
    await writeEsmPackage(
      join(sourceNodeModulesRoot, ...packageName.split("/")),
      packageName,
      `export default ${JSON.stringify(packageName)};\n`,
    );
  }
  if (options.omitPackage !== "sharp") {
    await writeEsmPackage(
      join(sourceNodeModulesRoot, "sharp"),
      "sharp",
      [
        'import colour from "@img/colour";',
        `import native from ${JSON.stringify(nativePackage)};`,
        ...(libvipsPackage == null
          ? ["export default { colour, native };"]
          : [
              `import libvips from ${JSON.stringify(libvipsPackage)};`,
              "export default { colour, native, libvips };",
            ]),
        "",
      ].join("\n"),
    );
  }

  const appPath = options.platformName === "darwin"
    ? path.dirname(path.dirname(options.resourcesRoot))
    : path.dirname(options.resourcesRoot);
  const bundledNodePath = options.platformName === "win32"
    ? join(appPath, "Hi Design Team.exe")
    : join(appPath, "Contents", "MacOS", "Hi Design Team");
  await mkdir(path.dirname(bundledNodePath), { recursive: true });
  try {
    await link(process.execPath, bundledNodePath);
  } catch {
    await copyFile(process.execPath, bundledNodePath);
    // A successful hard link may share a CI-owned inode that the test user cannot chmod.
    await chmod(bundledNodePath, 0o755);
  }
}

async function writePnpmLinkedPackage(standaloneRoot: string, packageName: string): Promise<string> {
  const packageDirectoryName = `${packageName}@0.0.0`.split("/").join("+");
  const packageRoot = join(standaloneRoot, "node_modules", ".pnpm", packageDirectoryName, "node_modules", packageName);
  const hoistPath = join(standaloneRoot, "node_modules", ".pnpm", "node_modules", packageName);
  await writePackage(packageRoot, packageName);
  await mkdir(path.dirname(hoistPath), { recursive: true });
  await symlink(packageRoot, hoistPath);
  return packageRoot;
}

async function writeRootWebPackage(resourcesRoot: string): Promise<void> {
  const webPackageRoot = join(resourcesRoot, "app", "node_modules", "@open-design", "web");
  await mkdir(join(webPackageRoot, "dist", "sidecar"), { recursive: true });
  await writeFile(join(webPackageRoot, "package.json"), "{\"name\":\"@open-design/web\"}\n", "utf8");
  await writeFile(join(webPackageRoot, "dist", "sidecar", "index.js"), "module.exports = {};\n", "utf8");
}

async function writeStandaloneFixture(
  workspaceRoot: string,
  options: {
    includeHoistedNext: boolean;
    includeRootHoistStubs?: boolean;
    includeRootNextNestedSharp?: boolean;
    includeRootNext?: boolean;
    includeWebNext: boolean;
    useAbsolutePnpmSymlinks?: boolean;
  },
): Promise<string> {
  const standaloneRoot = join(workspaceRoot, "apps", "web", ".next", "standalone");
  const sourceWebRoot = join(standaloneRoot, "apps", "web");
  const hoistRoot = join(standaloneRoot, "node_modules", ".pnpm", "node_modules");

  if (options.useAbsolutePnpmSymlinks) {
    const nextPackageRoot = options.includeHoistedNext ? await writePnpmLinkedPackage(standaloneRoot, "next") : null;
    await writePnpmLinkedPackage(standaloneRoot, "react");
    await writePnpmLinkedPackage(standaloneRoot, "react-dom");
    await writePnpmLinkedPackage(standaloneRoot, "styled-jsx");
    if (options.includeWebNext && nextPackageRoot != null) {
      await mkdir(join(sourceWebRoot, "node_modules"), { recursive: true });
      await symlink(nextPackageRoot, join(sourceWebRoot, "node_modules", "next"));
    }
  } else {
    const rootNextRoot = join(standaloneRoot, "node_modules", "next");
    if (options.includeRootNext) {
      await writePackage(rootNextRoot, "next");
    }
    if (options.includeRootNextNestedSharp) {
      await writePackage(join(rootNextRoot, "node_modules", "sharp"), "sharp");
      await writePackage(
        join(rootNextRoot, "node_modules", "@img", "sharp-win32-x64"),
        "@img/sharp-win32-x64",
      );
    }
    if (options.includeHoistedNext) {
      await writePackage(join(hoistRoot, "next"), "next");
    }
    await writePackage(join(hoistRoot, "react"), "react");
    await writePackage(join(hoistRoot, "react-dom"), "react-dom");
    await writePackage(join(hoistRoot, "styled-jsx"), "styled-jsx");
    if (options.includeWebNext) {
      await writePackage(join(sourceWebRoot, "node_modules", "next"), "next");
      const pnpmRoot = join(standaloneRoot, "node_modules", ".pnpm");
      await writePackage(join(pnpmRoot, "next@0.0.0_peer", "node_modules", "next"), "next");
      const differentNext = join(pnpmRoot, "next@0.0.0_other", "node_modules", "next");
      await writePackage(differentNext, "next");
      await writeFile(join(differentNext, "index.js"), "module.exports = { other: true };\n");
    }

    if (options.includeRootHoistStubs) {
      await writePackage(join(hoistRoot, "@next", "env"), "@next/env");
      for (const [packageName, main] of [
        ["@next/env", "index.js"],
        ["react", "index.js"],
      ] as const) {
        const stubRoot = join(standaloneRoot, "node_modules", ...packageName.split("/"));
        await mkdir(stubRoot, { recursive: true });
        await writeFile(
          join(stubRoot, "package.json"),
          `${JSON.stringify({ main, name: packageName, version: "0.0.0" }, null, 2)}\n`,
          "utf8",
        );
      }
    }
  }

  await mkdir(join(sourceWebRoot, ".next", "static"), { recursive: true });
  await writeFile(join(sourceWebRoot, "server.js"), "module.exports = {};\n", "utf8");
  await writeFile(join(sourceWebRoot, ".next", "BUILD_ID"), "fixture\n", "utf8");

  await mkdir(join(workspaceRoot, "apps", "web", ".next", "static"), { recursive: true });
  await writeFile(join(workspaceRoot, "apps", "web", ".next", "static", "client.js"), "client();\n", "utf8");

  return standaloneRoot;
}

async function runFixture(options: {
  arch?: "arm64" | "x64";
  includeOnnx?: boolean;
  includeHoistedNext?: boolean;
  includeRootHoistStubs?: boolean;
  includeRootNextNestedSharp?: boolean;
  includeRootNext?: boolean;
  includeWebNext: boolean;
  macAdhocBundleSign?: boolean;
  omitSharpRuntimePackage?: string;
  omitMacAdhocBundleSign?: boolean;
  omitRootWebPackage?: boolean;
  platformName?: "darwin" | "win32";
  pruneCopiedSharp?: boolean;
  requireRootWebPackageAudit?: boolean;
  useAbsolutePnpmSymlinks?: boolean;
  writeMacCodeBundleFixture?: boolean;
}): Promise<{
  appOutDir: string;
  auditReportPath: string;
  destinationRoot: string;
  root: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "hi-design-team-web-standalone-hook-"));
  const workspaceRoot = join(root, "workspace");
  const standaloneSourceRoot = await writeStandaloneFixture(workspaceRoot, {
    includeHoistedNext: options.includeHoistedNext ?? true,
    includeRootHoistStubs: options.includeRootHoistStubs,
    includeRootNextNestedSharp: options.includeRootNextNestedSharp,
    includeRootNext: options.includeRootNext,
    includeWebNext: options.includeWebNext,
    useAbsolutePnpmSymlinks: options.useAbsolutePnpmSymlinks,
  });
  const platformName = options.platformName ?? "win32";
  const appOutDir = join(root, "builder", platformName === "darwin" ? "mac-arm64" : "win-unpacked");
  const resourcesRoot = platformName === "darwin"
    ? join(appOutDir, "Hi Design Team.app", "Contents", "Resources")
    : join(appOutDir, "resources");
  const appPath = join(appOutDir, "Hi Design Team.app");
  const auditReportPath = join(root, "audit.json");
  const configPath = join(root, "config.json");
  const runtimeSourceRoot = join(workspaceRoot, "assembled", "app");
  const oldConfigEnv = process.env[CONFIG_ENV];

  await mkdir(resourcesRoot, { recursive: true });
  if (platformName === "darwin" && options.writeMacCodeBundleFixture) {
    const frameworksRoot = join(appPath, "Contents", "Frameworks");
    const electronFrameworkRoot = join(frameworksRoot, "Electron Framework.framework");
    await mkdir(join(electronFrameworkRoot, "Resources"), { recursive: true });
    await mkdir(join(electronFrameworkRoot, "Versions", "A", "Resources"), { recursive: true });
    await mkdir(join(electronFrameworkRoot, "Versions", "A", "Helpers"), { recursive: true });
    await mkdir(join(electronFrameworkRoot, "Versions", "Current", "Resources"), { recursive: true });
    await writeFile(join(electronFrameworkRoot, "Electron Framework"), "binary\n", "utf8");
    await writeFile(join(electronFrameworkRoot, "Versions", "A", "Electron Framework"), "binary\n", "utf8");
    await writeFile(join(electronFrameworkRoot, "Versions", "A", "Helpers", "chrome_crashpad_handler"), "binary\n", "utf8");
    await writeFile(join(electronFrameworkRoot, "Versions", "Current", "Electron Framework"), "binary\n", "utf8");
    await mkdir(join(frameworksRoot, "ReactiveObjC.framework"), { recursive: true });
    await mkdir(join(frameworksRoot, "Hi Design Team Helper.app"), { recursive: true });
  }
  if (options.omitRootWebPackage !== true) {
    await writeRootWebPackage(resourcesRoot);
  }
  await writeSharpRuntimeFixture({
    arch: options.arch ?? "x64",
    omitPackage: options.omitSharpRuntimePackage,
    platformName,
    resourcesRoot,
    runtimeSourceRoot,
  });
  const prebuilds = join(runtimeSourceRoot, "node_modules", "node-pty", "prebuilds");
  for (const dir of ["win32-x64", "darwin-arm64", "darwin-x64"]) {
    const target = join(prebuilds, dir);
    await mkdir(target, { recursive: true });
    const files = dir === "win32-x64"
      ? ["conpty.node", "conpty_console_list.node", "pty.node", "winpty-agent.exe", "winpty.dll", "pty.pdb"]
      : ["pty.node", "spawn-helper"];
    for (const file of files) await writeFile(join(target, file), file);
  }
  if (options.includeOnnx) {
    for (const dir of ["win32/x64", "darwin/arm64", "darwin/x64", "linux/x64"]) {
      const target = join(runtimeSourceRoot, "node_modules", "onnxruntime-node", "bin", "napi-v3", dir);
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "onnxruntime_binding.node"), dir);
      await writeFile(join(target, dir.startsWith("win32") ? "onnxruntime.dll" : "libonnxruntime.dylib"), dir);
    }
  }
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        auditReportPath,
        runtimeSourceRoot,
        ...(options.omitMacAdhocBundleSign ? {} : { macAdhocBundleSign: options.macAdhocBundleSign ?? false }),
        pruneCopiedSharp: options.pruneCopiedSharp ?? false,
        pruneRootNext: false,
        pruneRootSharp: true,
        ...(options.requireRootWebPackageAudit == null
          ? {}
          : { requireRootWebPackageAudit: options.requireRootWebPackageAudit }),
        resourceName: "hi-design-team-web-standalone",
        standaloneSourceRoot,
        version: 1,
        webPublicSourceRoot: join(workspaceRoot, "apps", "web", "public"),
        webStaticSourceRoot: join(workspaceRoot, "apps", "web", ".next", "static"),
        workspaceRoot,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  process.env[CONFIG_ENV] = configPath;
  try {
    await runWebStandaloneAfterPack({
      appOutDir,
      arch: Arch[options.arch ?? "x64"],
      electronPlatformName: platformName,
      packager: { appInfo: { productFilename: "Hi Design Team" } },
    });
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  } finally {
    if (oldConfigEnv == null) {
      delete process.env[CONFIG_ENV];
    } else {
      process.env[CONFIG_ENV] = oldConfigEnv;
    }
  }

  return {
    appOutDir,
    auditReportPath,
    destinationRoot: join(resourcesRoot, "hi-design-team-web-standalone"),
    root,
  };
}

describe("web standalone afterPack hook", () => {
  it("retains the native image runtime without shipping a local video renderer", async () => {
    const fixture = await runFixture({ includeWebNext: true });
    try {
      const root = join(fixture.destinationRoot, "..", "app", "node_modules");
      expect(await pathExists(join(root, "sharp"))).toBe(true);
      expect(await pathExists(join(root, "hyperframes"))).toBe(false);
      expect(await pathExists(join(root, "onnxruntime-node"))).toBe(false);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it.each([
    ["darwin", "arm64"], ["darwin", "x64"], ["win32", "x64"],
  ] as const)("ships only %s-%s node-pty without debug symbols", async (platformName, arch) => {
    const fixture = await runFixture({ includeWebNext: true, platformName, arch, includeOnnx: true });
    try {
      const dir = join(fixture.destinationRoot, "..", "app", "node_modules", "node-pty", "prebuilds");
      const onnx = join(fixture.destinationRoot, "..", "app", "node_modules", "onnxruntime-node", "bin", "napi-v3");
      expect(await readdir(onnx)).toEqual([platformName]);
      expect(await readdir(join(onnx, platformName))).toEqual([arch]);
      expect(await readFile(join(onnx, platformName, arch, "onnxruntime_binding.node"), "utf8")).toBe(`${platformName}/${arch}`);
      expect(await pathExists(join(onnx, platformName, arch, platformName === "win32" ? "onnxruntime.dll" : "libonnxruntime.dylib"))).toBe(true);
      expect(await readdir(dir)).toEqual([`${platformName}-${arch}`]);
      const target = join(dir, `${platformName}-${arch}`);
      expect(await pathExists(join(target, "pty.pdb"))).toBe(false);
      expect(await pathExists(join(target, platformName === "darwin" ? "spawn-helper" : "winpty.dll"))).toBe(true);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("fails packaging when the target native sharp payload is absent", async () => {
    await expect(runFixture({
      includeWebNext: true,
      omitSharpRuntimePackage: "@img/sharp-win32-x64",
    })).rejects.toThrow(/required source missing.*sharp-win32-x64/);
  });

  it("rejects unsupported packaging platforms", async () => {
    await expect(runWebStandaloneAfterPack({
      appOutDir: "/tmp/hi-design-team-linux",
      electronPlatformName: "linux",
      packager: { appInfo: { productFilename: "Hi Design Team" } },
    })).rejects.toThrow(/unsupported platform: linux/);
  });

  darwinSymlinkIt("keeps one physical copy of identical Next trees on macOS and preserves distinct builds", async () => {
    const fixture = await runFixture({ includeWebNext: true, platformName: "darwin" });
    try {
      const modules = join(fixture.destinationRoot, "node_modules");
      const pnpm = join(modules, ".pnpm");
      const web = join(fixture.destinationRoot, "apps", "web");
      const retained = createRequire(join(web, "server.js")).resolve("next/package.json");
      for (const root of [modules, join(pnpm, "node_modules"), join(pnpm, "next@0.0.0_peer", "node_modules")]) {
        expect(await realpath(join(root, "next", "package.json"))).toBe(retained);
      }
      expect(await readFile(join(pnpm, "next@0.0.0_other", "node_modules", "next", "index.js"), "utf8"))
        .toContain("other: true");
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("deduplicates win32 copied standalone Next while retaining the app-local Next package", async () => {
    const fixture = await runFixture({ includeWebNext: true });

    try {
      expect(await pathExists(join(fixture.destinationRoot, "node_modules", "next"))).toBe(false);
      expect(await pathExists(join(fixture.destinationRoot, "node_modules", ".pnpm", "node_modules", "next"))).toBe(false);
      const pnpm = join(fixture.destinationRoot, "node_modules", ".pnpm");
      expect(await pathExists(join(pnpm, "next@0.0.0_peer", "node_modules", "next"))).toBe(false);
      expect(await pathExists(join(pnpm, "next@0.0.0_other", "node_modules", "next"))).toBe(true);
      expect(await pathExists(join(fixture.destinationRoot, "apps", "web", "node_modules", "next", "package.json"))).toBe(true);

      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        copiedAudit: { resolvedModules: Record<string, string>; brokenSymlinks: string[] };
        copiedNextDedupe: { removedPaths: Array<{ reason: string }>; retainedPath: string };
        copiedNextDedupeAudit: { resolvedNextPackagePath: string; remainingPaths: string[] };
      };
      const resolvedNextPath = report.copiedNextDedupeAudit.resolvedNextPackagePath.split(path.sep).join("/");

      expect(report.copiedNextDedupe.removedPaths.map((entry) => entry.reason)).toEqual([
        "copied standalone root next public-hoist duplicate",
        "copied standalone pnpm-hoisted next duplicate",
        "copied standalone pnpm store next duplicate",
      ]);
      expect(report.copiedNextDedupe.retainedPath.split(path.sep).join("/")).toMatch(
        /apps\/web\/node_modules\/next$/,
      );
      expect(report.copiedNextDedupeAudit.remainingPaths).toEqual([]);
      expect(resolvedNextPath).toMatch(
        /hi-design-team-web-standalone\/apps\/web\/node_modules\/next\/package\.json$/,
      );
      expect(report.copiedAudit.brokenSymlinks).toEqual([]);
      expect(report.copiedAudit.resolvedModules["next/package.json"].split(path.sep).join("/")).toMatch(
        /hi-design-team-web-standalone\/apps\/web\/node_modules\/next\/package\.json$/,
      );
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("deduplicates win32 copied standalone Next while retaining the root-only Next package", async () => {
    const fixture = await runFixture({
      includeHoistedNext: false,
      includeRootNextNestedSharp: true,
      includeRootNext: true,
      includeWebNext: false,
      pruneCopiedSharp: true,
    });

    try {
      expect(await pathExists(join(fixture.destinationRoot, "node_modules", "next", "package.json"))).toBe(true);
      expect(await pathExists(join(fixture.destinationRoot, "node_modules", ".pnpm", "node_modules", "next"))).toBe(false);

      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        copiedPrune: Array<{ reason: string }>;
        copiedNextDedupe: { retainedPath: string };
        copiedNextDedupeAudit: { resolvedNextPackagePath: string };
      };

      expect(await pathExists(join(fixture.destinationRoot, "node_modules", "next", "node_modules", "sharp"))).toBe(false);
      expect(await pathExists(
        join(fixture.destinationRoot, "node_modules", "next", "node_modules", "@img", "sharp-win32-x64"),
      )).toBe(false);
      expect(report.copiedPrune.map((entry) => entry.reason)).toContain("copied next nested sharp package");
      expect(report.copiedPrune.map((entry) => entry.reason)).toContain("copied next nested @img sharp package");

      expect(report.copiedNextDedupe.retainedPath.split(path.sep).join("/")).toMatch(
        /hi-design-team-web-standalone\/node_modules\/next$/,
      );
      expect(report.copiedNextDedupeAudit.resolvedNextPackagePath.split(path.sep).join("/")).toMatch(
        /hi-design-team-web-standalone\/node_modules\/next\/package\.json$/,
      );
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("fails the win32 Next dedupe when no copied Next package exists", async () => {
    await expect(runFixture({ includeHoistedNext: false, includeWebNext: false })).rejects.toThrow(
      /copied standalone Next package missing/,
    );
  });

  it("fills win32 public-hoist destinations that only contain a package.json stub", async () => {
    const fixture = await runFixture({ includeRootHoistStubs: true, includeWebNext: true });

    try {
      const nodeModulesRoot = join(fixture.destinationRoot, "node_modules");
      expect(await readFile(join(nodeModulesRoot, "@next", "env", "index.js"), "utf8")).toBe("module.exports = {};\n");
      expect(await readFile(join(nodeModulesRoot, "react", "index.js"), "utf8")).toBe("module.exports = {};\n");

      const serverRequire = createRequire(join(fixture.destinationRoot, "apps", "web", "server.js"));
      expect(serverRequire.resolve("@next/env")).toBe(path.join(nodeModulesRoot, "@next", "env", "index.js"));
      expect(serverRequire.resolve("react")).toBe(path.join(nodeModulesRoot, "react", "index.js"));
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("defaults the mac ad-hoc signing hook option off for win32 configs", async () => {
    const fixture = await runFixture({ includeWebNext: true, omitMacAdhocBundleSign: true });

    try {
      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        macAdhocBundleSign: unknown[];
        platformName: string;
      };

      expect(report.platformName).toBe("win32");
      expect(report.macAdhocBundleSign).toEqual([]);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("allows win32 prebundle mode to omit the root web package audit", async () => {
    const fixture = await runFixture({
      includeWebNext: true,
      omitRootWebPackage: true,
      requireRootWebPackageAudit: false,
    });

    try {
      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        rootWebPackageAudit: unknown;
      };

      expect(report.rootWebPackageAudit).toBeNull();
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  darwinSymlinkIt("rewrites darwin copied pnpm symlinks to stay inside the packaged resource", async () => {
    const fixture = await runFixture({
      includeWebNext: true,
      platformName: "darwin",
      useAbsolutePnpmSymlinks: true,
    });

    try {
      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        copiedAudit: { externalSymlinks: string[]; resolvedModules: Record<string, string> };
      };
      const copiedNextLink = join(fixture.destinationRoot, "apps", "web", "node_modules", "next");
      const nextTarget = await readlink(copiedNextLink);

      expect(path.isAbsolute(nextTarget)).toBe(false);
      expect(report.copiedAudit.externalSymlinks).toEqual([]);
      expect(report.copiedAudit.resolvedModules["next/package.json"].split(path.sep).join("/")).toMatch(
        /hi-design-team-web-standalone\/node_modules\/\.pnpm\/next@0\.0\.0\/node_modules\/next\/package\.json$/,
      );
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  darwinSymlinkIt("signs versioned mac frameworks at their Current version path", async () => {
    const codesignRoot = await mkdtemp(join(tmpdir(), "hi-design-team-fake-codesign-"));
    const codesignBin = join(codesignRoot, "bin");
    const codesignLog = join(codesignRoot, "codesign.log");
    const oldPath = process.env.PATH;
    const oldCodesignLog = process.env.OD_FAKE_CODESIGN_LOG;

    await mkdir(codesignBin, { recursive: true });
    await writeFile(
      join(codesignBin, "codesign"),
      "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$OD_FAKE_CODESIGN_LOG\"\n",
      "utf8",
    );
    await chmod(join(codesignBin, "codesign"), 0o755);

    process.env.PATH = `${codesignBin}${path.delimiter}${oldPath ?? ""}`;
    process.env.OD_FAKE_CODESIGN_LOG = codesignLog;

    let fixture: Awaited<ReturnType<typeof runFixture>> | null = null;
    try {
      fixture = await runFixture({
        includeWebNext: true,
        macAdhocBundleSign: true,
        platformName: "darwin",
        writeMacCodeBundleFixture: true,
      });

      const report = JSON.parse(await readFile(fixture.auditReportPath, "utf8")) as {
        macAdhocBundleSign: string[];
      };
      const signedTargets = report.macAdhocBundleSign.map((target) => target.split(path.sep).join("/"));
      const codesignInvocations = await readFile(codesignLog, "utf8");

      expect(signedTargets).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/Electron Framework\.framework\/Versions\/Current$/),
          expect.stringMatching(/ReactiveObjC\.framework$/),
          expect.stringMatching(/Hi Design Team Helper\.app$/),
          expect.stringMatching(/Hi Design Team\.app$/),
        ]),
      );
      expect(signedTargets).not.toContainEqual(expect.stringMatching(/Electron Framework\.framework$/));
      await expect(
        readlink(join(
          fixture.appOutDir,
          "Hi Design Team.app",
          "Contents",
          "Frameworks",
          "Electron Framework.framework",
          "Versions",
          "Current",
        )),
      ).resolves.toBe("A");
      await expect(
        readlink(join(
          fixture.appOutDir,
          "Hi Design Team.app",
          "Contents",
          "Frameworks",
          "Electron Framework.framework",
          "Electron Framework",
        )),
      ).resolves.toBe("Versions/Current/Electron Framework");
      await expect(
        readlink(join(
          fixture.appOutDir,
          "Hi Design Team.app",
          "Contents",
          "Frameworks",
          "Electron Framework.framework",
          "Resources",
        )),
      ).resolves.toBe("Versions/Current/Resources");
      expect(codesignInvocations.split(path.sep).join("/")).toContain(
        "Electron Framework.framework/Versions/Current",
      );
      expect(codesignInvocations.split(/\r?\n/).some((line) => {
        const normalized = line.split(path.sep).join("/");
        return normalized.includes("--deep") && normalized.includes("Electron Framework.framework/Versions/Current");
      })).toBe(true);
    } finally {
      if (fixture != null) {
        await rm(fixture.root, { force: true, recursive: true });
      }
      await rm(codesignRoot, { force: true, recursive: true });
      if (oldPath == null) {
        delete process.env.PATH;
      } else {
        process.env.PATH = oldPath;
      }
      if (oldCodesignLog == null) {
        delete process.env.OD_FAKE_CODESIGN_LOG;
      } else {
        process.env.OD_FAKE_CODESIGN_LOG = oldCodesignLog;
      }
    }
  });
});
