import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

async function readDeploymentBody(scriptName: string): Promise<string> {
  const script = await readFile(path.resolve(import.meta.dirname, "../../../scripts/remote", scriptName), "utf8");
  const marker = "::PS_BODY";
  const markerIndex = script.indexOf(marker);
  expect(markerIndex).toBeGreaterThan(-1);
  return script.slice(markerIndex + marker.length);
}

describe("server deployment scripts", () => {
  it.each([
    "download-versions-release.bat",
    "download-latest-release.bat",
  ])("verifies %s with the GitHub asset digest", async (scriptName) => {
    const body = await readDeploymentBody(scriptName);
    expect(body).toContain("function Get-GitHubAssetSha256");
    expect(body).toContain("GitHub asset $($Asset.name) has no valid SHA256 digest");
    expect(body).not.toContain("Get-ExpectedSha256");
    expect(body).not.toContain("verifySha256");
  });

  it.each([
    "download-versions-release.bat",
    "download-latest-release.bat",
  ])("downloads %s only from the exact requested release", async (scriptName) => {
    const body = await readDeploymentBody(scriptName);
    expect(body).toContain("releaseTag is required for deployment.");
    expect(body).toContain("Release channel mismatch");
    expect(body).not.toContain("releases?per_page=10");
  });

  it("keeps versions downloads in the version directory only", async () => {
    const body = await readDeploymentBody("download-versions-release.bat");
    expect(body).toContain("Test-PayloadOrChecksumAsset");
    expect(body).not.toContain("Sync-LatestDir");
    expect(body).not.toContain("New-Item -ItemType Directory -Force -Path $latestDir");
  });

  it("publishes latest only from the latest deployment mode", async () => {
    const body = await readDeploymentBody("download-latest-release.bat");
    expect(body).toContain("Sync-LatestDir -VersionDir $versionDir -LatestDir $latestDir");
  });
});
