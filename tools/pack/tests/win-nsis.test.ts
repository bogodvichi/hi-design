import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ToolPackConfig } from "@/config/index.js";
import { writeNsisInclude } from "@/win/nsis.js";
import type { WinPaths } from "@/win/types.js";

function makeConfig(namespaceRoot: string): ToolPackConfig {
  return {
    electronBuilderCliPath: "/unused",
    electronDistPath: "/unused",
    electronVersion: "0.0.0",
    macCompression: "normal",
    namespace: "test-namespace",
    platform: "win",
    portable: false,
    releaseChannel: null,
    removeData: false,
    removeLogs: false,
    removeProductUserData: false,
    removeSidecars: false,
    requireVelaCli: false,
    roots: {
      output: {
        appBuilderRoot: "/unused/builder",
        namespaceRoot: "/unused/ns",
        platformRoot: "/unused/platform",
        root: "/unused/root",
      },
      runtime: {
        namespaceBaseRoot: "/unused/base",
        namespaceRoot,
      },
      cacheRoot: "/unused/cache",
      toolPackRoot: "/unused/tools-pack",
    },
    signed: false,
    productName: "Hi Design Team",
    displayName: "Hi Design Team",
    silent: true,
    to: "nsis",
    webOutputMode: "standalone",
    workspaceRoot: "/unused/workspace",
  };
}

describe("writeNsisInclude", () => {
  it("escapes double quotes and newlines in the local-data root", async () => {
    const root = await mkdtemp(join(tmpdir(), "open-design-win-nsis-"));
    try {
      const includePath = join(root, "include", "open-design.nsh");
      const paths = { nsisIncludePath: includePath } as WinPaths;
      const config = makeConfig('C:\\Open "Design"\nbeta');

      await writeNsisInclude(config, paths);
      const written = await readFile(includePath, "utf8");

      expect(written).toContain('C:\\Open $\\"Design$\\"$\\r$\\nbeta');
      expect(written).not.toContain('C:\\Open "Design"\n');
      expect(written).toContain('$EXEPATH:Zone.Identifier');
      expect(written).toContain('HostUrl=');
      expect(written).toContain('data\\observations\\installer');
      expect(written).toContain('download-attribution.json');
      expect(written).not.toContain("odPreferredLocalDataRoot");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("writes portable installer observations under the Electron namespace", async () => {
    const root = await mkdtemp(join(tmpdir(), "open-design-win-nsis-"));
    try {
      const includePath = join(root, "include", "open-design.nsh");
      const paths = { nsisIncludePath: includePath } as WinPaths;
      const config = { ...makeConfig("C:\\ignored"), portable: true };

      await writeNsisInclude(config, paths);
      const written = await readFile(includePath, "utf8");

      expect(written).toContain('$APPDATA\\Hi Design Team\\namespaces\\test-namespace\\data\\observations\\installer');
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("removes both namespace roots for portable official installs", async () => {
    const root = await mkdtemp(join(tmpdir(), "open-design-win-nsis-"));
    try {
      const includePath = join(root, "include", "open-design.nsh");
      const paths = { nsisIncludePath: includePath } as WinPaths;
      const config = {
        ...makeConfig("C:\\ignored"),
        namespace: "release-beta-win",
        portable: true,
        preferredDataRoot: "D:\\Hi Design Team Beta Data",
      };

      await writeNsisInclude(config, paths);
      const written = await readFile(includePath, "utf8");

      const preferredRoot = "D:\\Hi Design Team Beta Data\\namespaces\\release-beta-win";
      const legacyRoot = "$APPDATA\\Hi Design Team\\namespaces\\release-beta-win";

      expect(written).toContain(`DetailPrint "Removing local Hi Design data: ${preferredRoot}"`);
      expect(written).toContain(`RMDir /r "${preferredRoot}"`);
      expect(written).toContain(`DetailPrint "Removing local Hi Design data: ${legacyRoot}"`);
      expect(written).toContain(`RMDir /r "${legacyRoot}"`);
      expect(written).not.toContain("SelectOpenDesignLocalDataRoot");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
