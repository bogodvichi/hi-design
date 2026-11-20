import { createHash } from "node:crypto";
import type { App } from "electron";

/** Give the unbundled host its own taskbar identity instead of electron.exe's. */
export function installWindowsDevTaskbar(
  app: Pick<App, "isPackaged" | "setAppUserModelId" | "on">,
  options: { platform: string; identity: string; iconPath: string },
): void {
  if (options.platform !== "win32" || app.isPackaged) return;
  // A stable, bounded ID separates workspaces/namespaces and installed clients.
  // Do not use NODE_ENV: a dev client can use production window chrome.
  const suffix = createHash("sha256").update(options.identity.toLowerCase()).digest("hex").slice(0, 24);
  const appId = `HiDesign.Dev.${suffix}`;
  app.setAppUserModelId(appId);
  app.on("browser-window-created", (_event, window) => {
    // Windows taskbar grouping uses these properties independently of WM_SETICON.
    window.setAppDetails({ appId, appIconPath: options.iconPath, appIconIndex: 0 });
    window.setIcon(options.iconPath);
  });
}
