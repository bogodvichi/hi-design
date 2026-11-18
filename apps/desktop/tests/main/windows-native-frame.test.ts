import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";
import { installWindowsNativeFrame } from "../../src/main/windows-native-frame.js";

function fixture() {
  let destroyed = false, fullscreen = false, maximized = false;
  const handle = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]);
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed, isFullScreen: () => fullscreen, isMaximized: () => maximized,
    getNativeWindowHandle: () => handle,
    hookWindowMessage: vi.fn<(message: number, callback: () => void) => void>(), unhookWindowMessage: vi.fn(),
  });
  const api = { restoreFrame: vi.fn() }, load = vi.fn(() => api);
  return { window, api, load, handle,
    install: (platform = "win32", mode: "production" | "development" = "production") =>
      installWindowsNativeFrame(window as unknown as BrowserWindow, platform, mode, load),
    maximize: () => { maximized = true; },
    fullscreen: () => { fullscreen = true; },
    restore: () => { maximized = false; fullscreen = false; window.emit("unmaximize"); },
    destroy: () => { destroyed = true; window.emit("closed"); },
  };
}

test("loads the native bridge only for production Windows", () => {
  const f = fixture();
  f.install("darwin")(); f.install("linux")(); f.install("win32", "development")();
  expect(f.load).not.toHaveBeenCalled();
  f.install()();
  expect(f.api.restoreFrame).toHaveBeenCalledWith(f.handle);
});

test("restores the DWM shadow after tray/minimize/fullscreen transitions without extending maximized frames", () => {
  const f = fixture(), dispose = f.install();
  f.window.emit("show"); f.window.emit("restore");
  expect(f.api.restoreFrame).toHaveBeenCalledTimes(3);
  f.maximize(); f.window.emit("show");
  f.fullscreen(); f.window.emit("restore");
  expect(f.api.restoreFrame).toHaveBeenCalledTimes(3);
  f.restore();
  const [message, onCompositionChanged] = f.window.hookWindowMessage.mock.calls[0];
  expect(message).toBe(0x031e);
  onCompositionChanged();
  expect(f.api.restoreFrame).toHaveBeenCalledTimes(5);
  dispose();
  f.window.emit("show");
  expect(f.api.restoreFrame).toHaveBeenCalledTimes(5);
  expect(f.window.unhookWindowMessage).toHaveBeenCalledWith(0x031e);
});

test("window destruction releases listeners without calling a destroyed HWND", () => {
  const f = fixture(); f.install(); f.destroy();
  expect(f.window.listenerCount("show")).toBe(0);
  expect(f.window.unhookWindowMessage).not.toHaveBeenCalled();
});
