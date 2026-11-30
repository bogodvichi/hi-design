import { createRequire } from "node:module";
import type { BrowserWindow } from "electron";
import type { DesktopRuntimeMode } from "./runtime-mode.js";

const WS_CAPTION = 0x00c00000;
const WS_THICKFRAME = 0x00040000;
const GWL_STYLE = -16;
const SWP_REFRESH_FRAME = 0x0037; // FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
const WM_DWMCOMPOSITIONCHANGED = 0x031e;

export interface WindowsFrameApi {
  restoreFrame(handle: Buffer): void;
}

function loadWindowsFrameApi(): WindowsFrameApi {
  // Keep the native dependency out of non-Windows startup and renderer code.
  // createRequire also preserves the installed binary's location in prebundles.
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const user32 = koffi.load("user32.dll");
  const dwm = koffi.load("dwmapi.dll");
  const getStyle = user32.func("uint32_t __stdcall GetWindowLongW(void *hwnd, int index)");
  const setStyle = user32.func("int32_t __stdcall SetWindowLongW(void *hwnd, int index, uint32_t style)");
  const refresh = user32.func("bool __stdcall SetWindowPos(void *hwnd, void *after, int x, int y, int width, int height, uint32_t flags)");
  const margins = koffi.struct({ left: "int", right: "int", top: "int", bottom: "int" });
  const extend = dwm.func("__stdcall", "DwmExtendFrameIntoClientArea", "long", ["void *", koffi.pointer(margins)]);
  const attribute = dwm.func("long __stdcall DwmSetWindowAttribute(void *hwnd, uint32_t attribute, const void *value, uint32_t size)");
  return {
    restoreFrame(handle) {
      const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
      const style = getStyle(hwnd, GWL_STYLE);
      const desiredStyle = (style | WS_CAPTION | WS_THICKFRAME) >>> 0;
      if (style !== desiredStyle) {
        if (!setStyle(hwnd, GWL_STYLE, desiredStyle)) throw new Error("Unable to restore native window sizing styles");
        if (!refresh(hwnd, null, 0, 0, 0, 0, SWP_REFRESH_FRAME)) throw new Error("Unable to refresh native window frame");
      }
      // Electron's thickFrame:false keeps the client flush with all four edges.
      // Restore the Win32 sizing styles and a DWM shadow separately, avoiding
      // Electron 41.3's external resize insets (visible borders on Windows 10).
      const result = extend(hwnd, { left: 1, right: 1, top: 1, bottom: 1 });
      if (result < 0) throw new Error(`DwmExtendFrameIntoClientArea failed: ${result}`);
      // Windows 11 only. Older Windows returns E_INVALIDARG for these attributes;
      // the Windows 10 shadow and full client area above do not depend on them.
      const corner = Buffer.alloc(4);
      corner.writeUInt32LE(2); // DWMWCP_ROUND
      attribute(hwnd, 33, corner, corner.length);
      const border = Buffer.alloc(4);
      border.writeUInt32LE(0xfffffffe); // DWMWA_COLOR_NONE: shadow without outline
      attribute(hwnd, 34, border, border.length);
    },
  };
}

export function installWindowsNativeFrame(
  window: BrowserWindow,
  platform: string,
  mode: DesktopRuntimeMode,
  loadApi: () => WindowsFrameApi = loadWindowsFrameApi,
): () => void {
  if (platform !== "win32" || mode !== "production") return () => {};
  const api = loadApi();
  const restore = () => {
    if (!window.isDestroyed() && !window.isFullScreen() && !window.isMaximized()) {
      api.restoreFrame(window.getNativeWindowHandle());
    }
  };
  restore();
  window.on("show", restore);
  window.on("restore", restore);
  window.on("unmaximize", restore);
  window.on("leave-full-screen", restore);
  window.hookWindowMessage(WM_DWMCOMPOSITIONCHANGED, restore);
  const dispose = () => {
    window.removeListener("show", restore);
    window.removeListener("restore", restore);
    window.removeListener("unmaximize", restore);
    window.removeListener("leave-full-screen", restore);
    if (!window.isDestroyed()) window.unhookWindowMessage(WM_DWMCOMPOSITIONCHANGED);
    window.removeListener("closed", dispose);
  };
  window.once("closed", dispose);
  return dispose;
}
