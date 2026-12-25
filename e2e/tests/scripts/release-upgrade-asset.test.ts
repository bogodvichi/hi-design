import { describe, expect, it } from "vitest";

import { isUpgradePackageAsset } from "../../../scripts/lib/release-shortcut.ts";

describe("release upgrade-asset selection", () => {
  it("treats payload archives and their checksums as upgrade packages", () => {
    expect(isUpgradePackageAsset("Hi Design-0.20.4-win-x64-payload.7z")).toBe(true);
    expect(isUpgradePackageAsset("Hi Design-0.20.4-mac-arm64-payload.zip")).toBe(true);
    expect(isUpgradePackageAsset("Hi Design-0.20.4-win-x64-payload.7z.sha256")).toBe(true);
  });

  it("does not treat installers or installer checksums as upgrade packages", () => {
    expect(isUpgradePackageAsset("Hi Design-0.20.4-win-x64-setup.exe")).toBe(false);
    expect(isUpgradePackageAsset("Hi Design-0.20.4-mac-arm64.dmg")).toBe(false);
    expect(isUpgradePackageAsset("Hi Design-0.20.4-mac-arm64.dmg.sha256")).toBe(false);
  });
});
