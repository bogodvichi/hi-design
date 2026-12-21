import type { BrowserWindow, IpcMain } from "electron";
import type { OpenDesignHostActionResult } from "@open-design/host";

const FORCE_RELOAD_CHANNEL = "od:browser:force-reload";

/** Electron's reload call returns before the document can veto unloading. */
export function forceReloadMainWindow(window: BrowserWindow): Promise<OpenDesignHostActionResult> {
  const contents = window.webContents;
  return new Promise((resolve) => {
    const finish = (result: OpenDesignHostActionResult) => {
      contents.removeListener("did-navigate", navigated);
      contents.removeListener("will-prevent-unload", blocked);
      contents.removeListener("did-stop-loading", stopped);
      contents.removeListener("destroyed", stopped);
      resolve(result);
    };
    const navigated = () => finish({ ok: true });
    const blocked = () => finish({ ok: false, reason: "Page prevented reload" });
    const stopped = () => finish({ ok: false, reason: "Reload did not navigate" });
    contents.once("did-navigate", navigated);
    contents.once("will-prevent-unload", blocked);
    contents.once("did-stop-loading", stopped);
    contents.once("destroyed", stopped);
    try {
      contents.reloadIgnoringCache();
    } catch (error) {
      finish({ ok: false, reason: String(error) });
    }
  });
}

/** Available in every desktop build, independently of native DevTools access. */
export function installForceReload(
  window: BrowserWindow,
  ipc: Pick<IpcMain, "handle" | "removeHandler">,
): () => void {
  ipc.handle(FORCE_RELOAD_CHANNEL, (event) => {
    if (window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error("force reload is only available to the main HiDesign frame");
    }
    return forceReloadMainWindow(window);
  });
  const dispose = () => {
    ipc.removeHandler(FORCE_RELOAD_CHANNEL);
    window.removeListener("closed", dispose);
  };
  window.once("closed", dispose);
  return dispose;
}
