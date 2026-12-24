import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ToolPackConfig } from "@/config/index.js";
import { createWinRemovalPlan } from "@/win/paths.js";

const savedAppData = process.env.APPDATA;

afterEach(() => {
  if (savedAppData == null) delete process.env.APPDATA;
  else process.env.APPDATA = savedAppData;
});

function createConfig(root: string, removeCache: boolean): ToolPackConfig {
  return {
    electronBuilderCliPath: "electron-builder",
    electronDistPath: "electron-dist",
    electronVersion: "41.3.0",
    macCompression: "normal",
    namespace: "cache-test",
    platform: "win",
    portable: false,
    releaseChannel: null,
    removeCache,
    removeData: false,
    removeLogs: false,
    removeProductUserData: false,
    removeSidecars: false,
    requireVelaCli: false,
    roots: {
      cacheRoot: join(root, ".cache"),
      output: {
        appBuilderRoot: join(root, "out", "builder"),
        namespaceRoot: join(root, "out", "win", "namespaces", "cache-test"),
        platformRoot: join(root, "out", "win"),
        root: join(root, "out"),
      },
      runtime: {
        namespaceBaseRoot: join(root, "runtime", "win", "namespaces"),
        namespaceRoot: join(root, "runtime", "win", "namespaces", "cache-test"),
      },
      toolPackRoot: join(root, ".tmp", "tools-pack"),
    },
    signed: false,
    productName: "Hi Design Team",
    displayName: "Hi Design Team",
    silent: true,
    to: "dir",
    webOutputMode: "server",
    workspaceRoot: root,
  };
}

describe("createWinRemovalPlan", () => {
  it("models download/cache directories separately from user data", async () => {
    const root = await mkdtemp(join(tmpdir(), "od-win-removal-plan-"));
    try {
      const config = createConfig(root, true);
      config.preferredDataRoot = undefined;
      const runtimeRoot = config.roots.runtime.namespaceRoot;
      const appDataRoot = join(root, "appdata");
      const legacyRoot = join(appDataRoot, "Hi Design Team", "namespaces", "cache-test");
      process.env.APPDATA = appDataRoot;
      await mkdir(join(runtimeRoot, "cache"), { recursive: true });
      await mkdir(join(runtimeRoot, "updates", "downloads"), { recursive: true });
      await mkdir(join(runtimeRoot, "updates", "releases"), { recursive: true });
      await mkdir(join(runtimeRoot, "updates", "staging"), { recursive: true });
      await mkdir(join(runtimeRoot, "data"), { recursive: true });

      const plan = await createWinRemovalPlan(config);

      expect(plan.filter((target) => target.scope === "cache").slice(0, 4)).toEqual([
        expect.objectContaining({ exists: true, path: join(runtimeRoot, "cache"), willRemove: true }),
        expect.objectContaining({ exists: true, path: join(runtimeRoot, "updates", "downloads"), willRemove: true }),
        expect.objectContaining({ exists: true, path: join(runtimeRoot, "updates", "releases"), willRemove: true }),
        expect.objectContaining({ exists: true, path: join(runtimeRoot, "updates", "staging"), willRemove: true }),
      ]);
      expect(plan.filter((target) => target.scope === "cache").at(-4)).toEqual(
        expect.objectContaining({ exists: false, path: join(legacyRoot, "cache"), willRemove: true }),
      );
      expect(plan.find((target) => target.scope === "data")).toEqual(
        expect.objectContaining({ exists: true, path: join(runtimeRoot, "data"), willRemove: false }),
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("plans preferred data even when the legacy namespace root is absent", async () => {
    const root = await mkdtemp(join(tmpdir(), "od-win-removal-plan-"));
    const preferredRoot = join(root, "preferred");
    const appDataRoot = join(root, "appdata", "roaming");
    await mkdir(join(preferredRoot, "namespaces", "cache-test"), { recursive: true });
    process.env.APPDATA = appDataRoot;
    try {
      const config = createConfig(root, false);
      config.preferredDataRoot = preferredRoot;
      config.removeProductUserData = true;
      const plan = await createWinRemovalPlan(config);
      expect(plan.filter((target) => target.scope === "product-user-data")).toEqual([
        expect.objectContaining({
          exists: true,
          path: join(preferredRoot, "namespaces", "cache-test"),
          willRemove: true,
        }),
        expect.objectContaining({
          exists: false,
          path: join(appDataRoot, "Hi Design Team", "namespaces", "cache-test"),
          willRemove: true,
        }),
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("plans both preferred and legacy namespace roots together", async () => {
    const root = await mkdtemp(join(tmpdir(), "od-win-removal-plan-"));
    const preferredRoot = join(root, "preferred");
    const appDataRoot = join(root, "appdata", "roaming");
    const fallbackRoot = join(appDataRoot, "Hi Design Team", "namespaces", "cache-test");
    await mkdir(join(preferredRoot, "namespaces", "cache-test"), { recursive: true });
    await mkdir(fallbackRoot, { recursive: true });
    process.env.APPDATA = appDataRoot;
    try {
      const config = createConfig(root, false);
      config.preferredDataRoot = preferredRoot;
      config.removeProductUserData = true;
      const plan = await createWinRemovalPlan(config);
      expect(plan.filter((target) => target.scope === "product-user-data")).toEqual([
        expect.objectContaining({
          exists: true,
          path: join(preferredRoot, "namespaces", "cache-test"),
          willRemove: true,
        }),
        expect.objectContaining({ exists: true, path: fallbackRoot, willRemove: true }),
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("plans cache and update roots independently under both namespace roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "od-win-removal-plan-"));
    const preferredRoot = join(root, "preferred");
    const appDataRoot = join(root, "appdata", "roaming");
    const preferredNamespaceRoot = join(preferredRoot, "namespaces", "cache-test");
    const legacyNamespaceRoot = join(appDataRoot, "Hi Design Team", "namespaces", "cache-test");
    await mkdir(join(preferredNamespaceRoot, "cache"), { recursive: true });
    await mkdir(join(legacyNamespaceRoot, "cache"), { recursive: true });
    process.env.APPDATA = appDataRoot;
    try {
      const config = createConfig(root, true);
      config.preferredDataRoot = preferredRoot;
      const plan = await createWinRemovalPlan(config);

      for (const namespaceRoot of [preferredNamespaceRoot, legacyNamespaceRoot]) {
        expect(plan.find((target) => target.path === join(namespaceRoot, "cache"))).toEqual(
          expect.objectContaining({ exists: true, willRemove: true }),
        );
        expect(plan.find((target) => target.path === join(namespaceRoot, "updates", "downloads"))).toEqual(
          expect.objectContaining({ exists: false, willRemove: true }),
        );
        expect(plan.find((target) => target.path === join(namespaceRoot, "updates", "releases"))).toEqual(
          expect.objectContaining({ exists: false, willRemove: true }),
        );
        expect(plan.find((target) => target.path === join(namespaceRoot, "updates", "staging"))).toEqual(
          expect.objectContaining({ exists: false, willRemove: true }),
        );
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
