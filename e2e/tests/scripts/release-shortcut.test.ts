import { describe, expect, it } from "vitest";

import {
  DEFAULT_SERVER_SHORTCUT_ATTEMPTS,
  DEFAULT_SERVER_SHORTCUT,
  MAX_SERVER_SHORTCUT_ATTEMPTS,
  METADATA_SERVER_SHORTCUT,
  OPTIONAL_STAGE_2_UPDATE_SHORTCUT,
  getOptionalStage2UpdateShortcut,
} from "../../../scripts/lib/release-shortcut.ts";

describe("optional stage-2 update action selection", () => {
  it("runs the optional update only for the exact metadata-enabled shortcut name", () => {
    expect(getOptionalStage2UpdateShortcut(METADATA_SERVER_SHORTCUT)).toBe(OPTIONAL_STAGE_2_UPDATE_SHORTCUT);
  });

  it.each([
    ["default shortcut", DEFAULT_SERVER_SHORTCUT],
    ["empty value", ""],
    ["leading whitespace", ` ${METADATA_SERVER_SHORTCUT}`],
    ["trailing whitespace", `${METADATA_SERVER_SHORTCUT} `],
    ["lnk suffix", `${METADATA_SERVER_SHORTCUT}.lnk`],
    ["additional suffix", `${METADATA_SERVER_SHORTCUT}-copy`],
    ["additional prefix", `copy-${METADATA_SERVER_SHORTCUT}`],
    ["extra internal whitespace", METADATA_SERVER_SHORTCUT.replace("最新", "最 新")],
  ])("does not run the optional update for %s", (_label, shortcutName) => {
    expect(getOptionalStage2UpdateShortcut(shortcutName)).toBeNull();
  });
});

describe("stage-2 retry budget", () => {
  it("defaults to 50 attempts and allows up to 50", () => {
    expect(DEFAULT_SERVER_SHORTCUT_ATTEMPTS).toBe(50);
    expect(MAX_SERVER_SHORTCUT_ATTEMPTS).toBe(50);
  });
});
