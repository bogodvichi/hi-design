import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ToolPackConfig } from "@/config/index.js";
import { buildCustomWinNsisInstaller } from "@/win/custom-installer.js";
import { resolveWinPaths } from "@/win/paths.js";
import { copyWinIcon } from "@/win/resources.js";

const BUILD_HOST_NSIS_LOG_PATH = "D:\\a\\_temp\\tools-pack\\logs\\nsis.log";
const PORTABLE_NSIS_LOG_DIR = "$TEMP\\Hi Design Team\\test-namespace";
const PORTABLE_NSIS_LOG_PATH = `${PORTABLE_NSIS_LOG_DIR}\\nsis.log`;

function createConfig(root: string, portable: boolean): ToolPackConfig {
  return {
    appVersion: "1.2.3",
    electronBuilderCliPath: "/unused/electron-builder",
    electronDistPath: "/unused/electron",
    electronVersion: "0.0.0",
    macCompression: "normal",
    namespace: "test-namespace",
    platform: "win",
    portable,
    releaseChannel: null,
    removeData: false,
    removeLogs: false,
    removeProductUserData: false,
    removeSidecars: false,
    requireVelaCli: false,
    roots: {
      cacheRoot: join(root, "cache"),
      output: {
        appBuilderRoot: join(root, "out", "builder"),
        namespaceRoot: join(root, "out", "win", "namespaces", "test-namespace"),
        platformRoot: join(root, "out", "win"),
        root: join(root, "out"),
      },
      runtime: {
        namespaceBaseRoot: join(root, "runtime", "win", "namespaces"),
        namespaceRoot: join(root, "runtime", "win", "namespaces", "test-namespace"),
      },
      toolPackRoot: join(root, "tools-pack"),
    },
    signed: false,
    productName: "Hi Design Team",
    displayName: "Hi Design Team",
    silent: true,
    to: "nsis",
    webOutputMode: "standalone",
    workspaceRoot: root,
  };
}

function nsisFunction(script: string, name: string): string {
  const start = script.indexOf(`Function ${name}\n`);
  if (start < 0) throw new Error(`missing NSIS function: ${name}`);
  const end = script.indexOf("\nFunctionEnd", start);
  if (end < 0) throw new Error(`unterminated NSIS function: ${name}`);
  return script.slice(start, end);
}

async function writeFakeMakensis(root: string): Promise<void> {
  const command = join(
    root,
    "node_modules",
    ".cache",
    "electron-builder",
    "nsis",
    "nsis-3.0.4.1-nsis-3.0.4.1",
    "makensis.exe",
  );
  await mkdir(dirname(command), { recursive: true });
  await writeFile(
    command,
    `#!/bin/sh
output=""
for arg in "$@"; do
  case "$arg" in
    /DOUTPUT_EXE=*) output="\${arg#/DOUTPUT_EXE=}" ;;
  esac
done
test -n "$output" || exit 2
: > "$output"
`,
    "utf8",
  );
  await chmod(command, 0o755);
}

async function generateInstallerScript(
  root: string,
  portable: boolean,
  preferredDataRoot?: string,
): Promise<string> {
  await writeFakeMakensis(root);
  const config = { ...createConfig(root, portable), preferredDataRoot };
  const paths = { ...resolveWinPaths(config), nsisLogPath: BUILD_HOST_NSIS_LOG_PATH };
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (platformDescriptor == null) throw new Error("process.platform descriptor is unavailable");

  Object.defineProperty(process, "platform", { ...platformDescriptor, value: "win32" });
  try {
    await copyWinIcon(paths, config);
    await mkdir(dirname(paths.installerBasePayloadPath), { recursive: true });
    await writeFile(paths.installerBasePayloadPath, "payload-base");
    await writeFile(paths.installerOverlayPayloadPath, "payload-overlay");
    await buildCustomWinNsisInstaller(config, paths);
  } finally {
    Object.defineProperty(process, "platform", platformDescriptor);
  }
  return readFile(paths.installerScriptPath, "utf8");
}

describe("buildCustomWinNsisInstaller logging", () => {
  it("uses the same runtime-writable log path for portable install and uninstall", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-custom-installer-"));
    try {
      const script = await generateInstallerScript(root, true);
      const installerLogger = nsisFunction(script, "LogInstallerEvent");
      const uninstallerLogger = nsisFunction(script, "un.LogInstallerEvent");

      for (const logger of [installerLogger, uninstallerLogger]) {
        expect(logger).toContain(`CreateDirectory "${PORTABLE_NSIS_LOG_DIR}"`);
        expect(logger).toContain(`FileOpen $1 "${PORTABLE_NSIS_LOG_PATH}" a`);
      }
      expect(script).not.toContain(BUILD_HOST_NSIS_LOG_PATH);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("retains tools-pack log readback for non-portable install and uninstall", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-custom-installer-"));
    try {
      const script = await generateInstallerScript(root, false);

      expect(nsisFunction(script, "LogInstallerEvent")).toContain(`FileOpen $1 "${BUILD_HOST_NSIS_LOG_PATH}" a`);
      expect(nsisFunction(script, "un.LogInstallerEvent")).toContain(`FileOpen $1 "${BUILD_HOST_NSIS_LOG_PATH}" a`);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("removes both preferred and legacy namespace roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-custom-installer-"));
    try {
      const script = await generateInstallerScript(root, true, "D:\\Hi Design Team Data");
      const removeLocalData = nsisFunction(script, "un.RemoveLocalDataRoot");
      const removeCacheData = nsisFunction(script, "un.RemoveCacheDataRoots");
      const preferredRoot = "D:\\Hi Design Team Data\\namespaces\\test-namespace";
      const legacyRoot = "$APPDATA\\Hi Design Team\\namespaces\\test-namespace";

      expect(removeLocalData).toContain(`"${preferredRoot}"`);
      expect(removeLocalData).toContain(`if exist "${preferredRoot}" rmdir /s /q`);
      expect(removeLocalData).toContain(`"${legacyRoot}"`);
      expect(removeLocalData).toContain(`if exist "${legacyRoot}" rmdir /s /q`);
      expect(removeLocalData.indexOf(preferredRoot)).toBeLessThan(removeLocalData.indexOf(legacyRoot));

      for (const namespaceRoot of [preferredRoot, legacyRoot]) {
        expect(removeCacheData).toContain(`if exist "${namespaceRoot}\\cache" rmdir /s /q`);
        expect(removeCacheData).toContain(`if exist "${namespaceRoot}\\updates\\downloads" rmdir /s /q`);
        expect(removeCacheData).toContain(`if exist "${namespaceRoot}\\updates\\releases" rmdir /s /q`);
        expect(removeCacheData).toContain(`if exist "${namespaceRoot}\\updates\\staging" rmdir /s /q`);
      }
      expect(script).not.toContain("un.SelectLocalDataRoot");
      expect(script).not.toContain("$SelectedLocalDataRoot");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("removes only the legacy namespace root without a preferred root", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-custom-installer-"));
    try {
      const script = await generateInstallerScript(root, false);
      const removeLocalData = nsisFunction(script, "un.RemoveLocalDataRoot");
      const removeCacheData = nsisFunction(script, "un.RemoveCacheDataRoots");

      expect(removeLocalData).toContain('if exist "$APPDATA\\Hi Design Team\\namespaces\\test-namespace" rmdir /s /q');
      expect(removeLocalData).not.toContain("preferred_local_data");
      expect(removeCacheData).toContain('if exist "$APPDATA\\Hi Design Team\\namespaces\\test-namespace\\cache" rmdir /s /q');
      expect(removeCacheData).not.toContain("preferred_local_data");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
