import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, win32 } from "node:path";
import type { App, ShortcutDetails } from "electron";

type DevLauncher = { target: string; script: string };
const DISPLAY_NAME = "HiDesign Dev";

/** Give the unbundled host its own taskbar identity instead of electron.exe's. */
export function installWindowsDevTaskbar(
  app: Pick<App, "isPackaged" | "setAppUserModelId" | "getPath" | "on">,
  options: {
    platform: string;
    identity: string;
    iconPath: string;
    launcher?: DevLauncher;
    writeShortcut: (path: string, details: ShortcutDetails) => boolean;
  },
): void {
  if (options.platform !== "win32" || app.isPackaged) return;
  // A stable, bounded ID separates workspaces/namespaces and installed clients.
  // Do not use NODE_ENV: a dev client can use production window chrome.
  const suffix = createHash("sha256").update(options.identity.toLowerCase()).digest("hex").slice(0, 24);
  // This ID supersedes the original dev group that Explorer learned from
  // the generic Electron executable before a branded shortcut existed.
  const appId = `HiDesign.Desktop.Dev.${suffix}`;
  const { launcher } = options;
  const relaunchCommand = launcher ? `"${launcher.target}" "${launcher.script}"` : undefined;
  if (launcher) {
    // Explorer resolves the taskbar group to a Start menu shortcut with the
    // same AppID. The launcher keeps the local desktop/web environment split.
    const folder = join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", `${DISPLAY_NAME} ${suffix}`);
    try {
      mkdirSync(folder, { recursive: true });
      const created = options.writeShortcut(join(folder, `${DISPLAY_NAME}.lnk`), {
        target: launcher.target,
        args: `"${launcher.script}"`,
        cwd: win32.dirname(launcher.script),
        description: DISPLAY_NAME,
        icon: options.iconPath,
        iconIndex: 0,
        appUserModelId: appId,
      });
      if (!created) console.warn("[open-design desktop] could not write the dev taskbar shortcut");
    } catch (error) {
      console.warn("[open-design desktop] dev taskbar shortcut unavailable", error);
    }
  }
  app.setAppUserModelId(appId);
  app.on("browser-window-created", (_event, window) => {
    // Windows taskbar grouping uses these properties independently of WM_SETICON.
    window.setAppDetails({
      appId,
      appIconPath: options.iconPath,
      appIconIndex: 0,
      // Windows uses the display name only when it also has a command.
      ...(relaunchCommand ? {
        relaunchCommand,
        relaunchDisplayName: DISPLAY_NAME,
      } : {}),
    });
    window.setIcon(options.iconPath);
  });
}
