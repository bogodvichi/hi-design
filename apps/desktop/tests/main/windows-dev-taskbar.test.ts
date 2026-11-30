import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "electron";
import { expect, test, vi } from "vitest";
import { installWindowsDevTaskbar } from "../../src/main/windows-dev-taskbar.js";

function fixture(isPackaged = false) {
  const app = Object.assign(new EventEmitter(), { isPackaged, setAppUserModelId: vi.fn(), getPath: vi.fn() });
  const writeShortcut = vi.fn(() => true);
  const install = (platform = "win32", identity = '["F:/workspace","dev"]', launcher?: { target: string; script: string }) =>
    installWindowsDevTaskbar(app as unknown as App, { platform, identity, iconPath: "F:/assets/Hi Design.ico", launcher, writeShortcut });
  return { app, install, writeShortcut };
}

test("leaves installed clients and non-Windows hosts untouched", () => {
  for (const [platform, packaged] of [["win32", true], ["darwin", false], ["linux", false]] as const) {
    const f = fixture(packaged); f.install(platform);
    expect(f.app.setAppUserModelId).not.toHaveBeenCalled();
    expect(f.app.listenerCount("browser-window-created")).toBe(0);
  }
});

test("brands both startup and main windows before they join the taskbar", () => {
  const f = fixture(); f.install();
  const appId = f.app.setAppUserModelId.mock.calls[0][0];
  for (let i = 0; i < 2; i++) {
    const window = { setAppDetails: vi.fn(), setIcon: vi.fn() };
    f.app.emit("browser-window-created", {}, window);
    expect(window.setAppDetails).toHaveBeenCalledWith({ appId, appIconPath: "F:/assets/Hi Design.ico", appIconIndex: 0 });
    expect(window.setIcon).toHaveBeenCalledWith("F:/assets/Hi Design.ico");
  }
});

test("keeps taskbar groups stable across restarts and distinct across workspaces and namespaces", () => {
  const id = (identity: string) => { const f = fixture(); f.install("win32", identity); return f.app.setAppUserModelId.mock.calls[0][0]; };
  const first = id('["F:/workspace","dev"]');
  expect(first).toMatch(/^HiDesign\.Desktop\.Dev\.[a-f0-9]{24}$/);
  expect(id('["f:/WORKSPACE","dev"]')).toBe(first);
  expect(id('["G:/workspace","dev"]')).not.toBe(first);
  expect(id('["F:/workspace","other"]')).not.toBe(first);
});

test("uses the development launcher and display name together in the taskbar menu", () => {
  const f = fixture();
  const appData = mkdtempSync(join(tmpdir(), "hidesign-taskbar-"));
  const launcher = { target: "F:\\Node\\node.exe", script: "F:\\Hi Design\\start-client.ts" };
  f.app.getPath.mockReturnValue(appData);
  try {
    f.install("win32", '["F:/workspace","dev"]', launcher);
    expect(f.writeShortcut).toHaveBeenCalledWith(expect.stringContaining("HiDesign Dev.lnk"), expect.objectContaining({
      appUserModelId: f.app.setAppUserModelId.mock.calls[0][0],
      target: launcher.target,
      args: `"${launcher.script}"`,
      icon: "F:/assets/Hi Design.ico",
    }));
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
  const window = { setAppDetails: vi.fn(), setIcon: vi.fn() };
  f.app.emit("browser-window-created", {}, window);
  expect(window.setAppDetails).toHaveBeenCalledWith(expect.objectContaining({
    relaunchCommand: `"${launcher.target}" "${launcher.script}"`,
    relaunchDisplayName: "HiDesign Dev",
    appIconPath: "F:/assets/Hi Design.ico",
  }));
});
