import { describe, expect, it } from "vitest";

import {
  DEFAULT_RELEASE_DEPLOYMENT_MODE,
  DEFAULT_SERVER_DEPLOY_ATTEMPTS,
  MAX_SERVER_DEPLOY_ATTEMPTS,
  OPTIONAL_STAGE_2_UPDATE_SCRIPT,
  VERSIONS_RELEASE_DEPLOYMENT_MODE,
  getDeploymentScriptName,
  getDeploymentSuccessMarker,
  parseReleaseDeploymentMode,
  shouldRunStage2Update,
} from "../../../scripts/lib/release-shortcut.ts";

describe("stage-2 deployment mode selection", () => {
  it("defaults to versions deployment and accepts both modes", () => {
    expect(DEFAULT_RELEASE_DEPLOYMENT_MODE).toBe("versions");
    expect(VERSIONS_RELEASE_DEPLOYMENT_MODE).toBe("versions");
    expect(parseReleaseDeploymentMode("versions")).toBe("versions");
    expect(parseReleaseDeploymentMode("latest")).toBe("latest");
    expect(() => parseReleaseDeploymentMode("no-metadata")).toThrow("expected versions or latest");
    expect(() => parseReleaseDeploymentMode("metadata")).toThrow("unsupported deployment mode");
  });

  it("selects the mode-specific deployment script and success marker", () => {
    expect(getDeploymentScriptName("versions")).toBe("download-versions-release.bat");
    expect(getDeploymentScriptName("latest")).toBe("download-latest-release.bat");
    expect(getDeploymentSuccessMarker("versions"))
      .toBe("All requested files copied to target directory.");
    expect(getDeploymentSuccessMarker("latest"))
      .toBe("All files copied to target directories.");
  });

  it("runs the release-page update only for latest mode", () => {
    expect(shouldRunStage2Update("latest")).toBe(true);
    expect(shouldRunStage2Update("versions")).toBe(false);
    expect(OPTIONAL_STAGE_2_UPDATE_SCRIPT).toBe("update-release.bat");
  });
});

describe("stage-2 retry budget", () => {
  it("defaults to 50 attempts and allows up to 50", () => {
    expect(DEFAULT_SERVER_DEPLOY_ATTEMPTS).toBe(50);
    expect(MAX_SERVER_DEPLOY_ATTEMPTS).toBe(50);
  });
});
