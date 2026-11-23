import { EventEmitter } from "node:events";
import type { App } from "electron";
import { expect, test, vi } from "vitest";
import { installWindowsDevTaskbar } from "../../src/main/windows-dev-taskbar.js";

function fixture(isPackaged = false) {
  const app = Object.assign(new EventEmitter(), { isPackaged, setAppUserModelId: vi.fn() });
  const install = (platform = "win32", identity = '["F:/workspace","dev"]') =>
    installWindowsDevTaskbar(app as unknown as App, { platform, identity, iconPath: "F:/assets/Hi Design.ico" });
  return { app, install };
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
  expect(first).toMatch(/^HiDesign\.Dev\.[a-f0-9]{24}$/);
  expect(id('["f:/WORKSPACE","dev"]')).toBe(first);
  expect(id('["G:/workspace","dev"]')).not.toBe(first);
  expect(id('["F:/workspace","other"]')).not.toBe(first);
});
