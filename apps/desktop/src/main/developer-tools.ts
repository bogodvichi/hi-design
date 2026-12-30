import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, Input } from "electron";
import type { OpenDesignHostActionResult } from "@open-design/host";
const OPEN_CHANNEL = "od:developer-tools:open";
const TOGGLE_CHANNEL = "od:developer-tools:toggle";

/** End-user troubleshooting is available in both installed and development clients. */
export function installDeveloperTools(
  window: BrowserWindow,
  ipc: Pick<IpcMain, "handle" | "removeHandler">,
): () => void {
  const requireMainHiDesignFrame = (event: IpcMainInvokeEvent): void => {
    if (window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error("developer tools are only available to the main HiDesign frame");
    }
  };
  const toggleDetached = (): void => {
    const contents = window.webContents;
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: "detach" });
  };
  const handleF12 = (
    event: { preventDefault(): void },
    input: Input,
  ): void => {
    if (input.type !== "keyDown" || input.code !== "F12"
      || input.control || input.alt || input.meta) {
      return;
    }
    event.preventDefault();
    toggleDetached();
  };
  const attachedDevTools = new Set<BrowserWindow["webContents"]>();
  const attachDevToolsShortcut = (): void => {
    const devTools = window.webContents.devToolsWebContents;
    if (!devTools || devTools.isDestroyed() || attachedDevTools.has(devTools)) return;
    attachedDevTools.add(devTools);
    devTools.on("before-input-event", handleF12);
  };
  ipc.handle(OPEN_CHANNEL, (event): OpenDesignHostActionResult => {
    requireMainHiDesignFrame(event);
    toggleDetached();
    return { ok: true };
  });
  ipc.handle(TOGGLE_CHANNEL, (event): OpenDesignHostActionResult => {
    requireMainHiDesignFrame(event);
    toggleDetached();
    return { ok: true };
  });
  window.webContents.on("before-input-event", handleF12);
  window.webContents.on("devtools-opened", attachDevToolsShortcut);
  window.webContents.on("devtools-focused", attachDevToolsShortcut);
  const dispose = () => {
    ipc.removeHandler(OPEN_CHANNEL);
    ipc.removeHandler(TOGGLE_CHANNEL);
    if (!window.isDestroyed()) {
      window.webContents.removeListener("before-input-event", handleF12);
      window.webContents.removeListener("devtools-opened", attachDevToolsShortcut);
      window.webContents.removeListener("devtools-focused", attachDevToolsShortcut);
    }
    for (const devTools of attachedDevTools) {
      if (!devTools.isDestroyed()) devTools.removeListener("before-input-event", handleF12);
    }
    attachedDevTools.clear();
    window.removeListener("closed", dispose);
  };
  window.once("closed", dispose);
  return dispose;
}
