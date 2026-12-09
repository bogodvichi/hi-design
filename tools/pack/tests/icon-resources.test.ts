import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ToolPackConfig } from "@/config/index.js";
import { desktopIconResource } from "@/dom-to-pptx-resource.js";
import {
  linuxIconResource,
  macIconResource,
  runtimeIconResource,
  winIconResource,
} from "@/resources/index.js";
import { copyWinIcon } from "@/win/resources.js";
import type { WinPaths } from "@/win/types.js";

function channelConfig(
  releaseChannel: ToolPackConfig["releaseChannel"],
): Pick<ToolPackConfig, "releaseChannel"> {
  return { releaseChannel };
}

const workspaceRoot = join("fixture", "workspace");

describe("channel icon resources", () => {
  it("selects the green-bordered beta icons for the beta channel", () => {
    const beta = channelConfig("beta");

    expect(winIconResource(beta)).toMatch(/win[\\/]icon-beta\.ico$/);
    expect(macIconResource(beta)).toMatch(/mac[\\/]icon-beta\.icns$/);
    expect(linuxIconResource(beta)).toMatch(/linux[\\/]icon-beta\.png$/);
    expect(runtimeIconResource({ workspaceRoot, releaseChannel: "beta" })).toMatch(
      /mac[\\/]icon-beta\.png$/,
    );
  });

  it("keeps the stable icons for stable and non-beta channels", () => {
    for (const releaseChannel of ["stable", "prerelease", null] as const) {
      const config = channelConfig(releaseChannel);

      expect(winIconResource(config)).toMatch(/win[\\/]icon\.ico$/);
      expect(macIconResource(config)).toMatch(/mac[\\/]icon\.icns$/);
      expect(linuxIconResource(config)).toMatch(/linux[\\/]icon\.png$/);
      expect(runtimeIconResource({ workspaceRoot, releaseChannel })).toBe(
        join(workspaceRoot, "apps", "web", "public", "app-icon.png"),
      );
    }
  });

  it("routes the packaged runtime icon through the channel", () => {
    const beta = { workspaceRoot, releaseChannel: "beta" } as const;
    const stable = { workspaceRoot, releaseChannel: null } as const;

    expect(desktopIconResource(beta, "win32")).toEqual({
      from: winIconResource(channelConfig("beta")),
      to: "app-icon.ico",
    });
    expect(desktopIconResource(beta, "darwin")).toEqual({
      from: runtimeIconResource(beta),
      to: "app-icon.png",
    });
    expect(desktopIconResource(stable, "linux")).toEqual({
      from: runtimeIconResource(stable),
      to: "app-icon.png",
    });
  });

  it("copies the channel icon into the Windows build path", async () => {
    const root = await mkdtemp(join(tmpdir(), "hi-design-team-win-icon-"));
    const paths = { winIconPath: join(root, "resources", "win", "icon.ico") } as WinPaths;

    try {
      await copyWinIcon(paths, channelConfig("beta"));
      expect(await readFile(paths.winIconPath)).toEqual(
        await readFile(winIconResource(channelConfig("beta"))),
      );

      await copyWinIcon(paths, channelConfig(null));
      expect(await readFile(paths.winIconPath)).toEqual(
        await readFile(winIconResource(channelConfig(null))),
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
