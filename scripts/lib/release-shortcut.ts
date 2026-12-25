export const DEFAULT_SERVER_SHORTCUT = "发布hidesign最新版本专用启动程序-no-metadata";
export const METADATA_SERVER_SHORTCUT = "发布hidesign最新版本专用启动程序";
export const OPTIONAL_STAGE_2_UPDATE_SHORTCUT = "update-release-hidesign";
export const DEFAULT_SERVER_SHORTCUT_ATTEMPTS = 50;
export const MAX_SERVER_SHORTCUT_ATTEMPTS = 50;

export function getOptionalStage2UpdateShortcut(selectedShortcutName: string): string | null {
  return selectedShortcutName === METADATA_SERVER_SHORTCUT
    ? OPTIONAL_STAGE_2_UPDATE_SHORTCUT
    : null;
}
