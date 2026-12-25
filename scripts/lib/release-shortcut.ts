export type ReleaseDeploymentMode = "versions" | "latest";

export const VERSIONS_RELEASE_DEPLOYMENT_MODE: ReleaseDeploymentMode = "versions";
export const LATEST_RELEASE_DEPLOYMENT_MODE: ReleaseDeploymentMode = "latest";
export const DEFAULT_RELEASE_DEPLOYMENT_MODE: ReleaseDeploymentMode = VERSIONS_RELEASE_DEPLOYMENT_MODE;
export const DEFAULT_SERVER_DEPLOY_ATTEMPTS = 50;
export const MAX_SERVER_DEPLOY_ATTEMPTS = 50;
export const OPTIONAL_STAGE_2_UPDATE_SCRIPT = "update-release.bat";

export function parseReleaseDeploymentMode(value: string): ReleaseDeploymentMode {
  if (value === VERSIONS_RELEASE_DEPLOYMENT_MODE || value === LATEST_RELEASE_DEPLOYMENT_MODE) {
    return value;
  }
  throw new Error(`unsupported deployment mode: ${value}; expected versions or latest`);
}

export function isUpgradePackageAsset(assetName: string): boolean {
  const baseName = assetName.toLowerCase().replace(/\.sha256$/, "");
  return /(^|[._-])payload([._-]|$)/.test(baseName);
}

export function getDeploymentScriptName(mode: ReleaseDeploymentMode): string {
  return mode === VERSIONS_RELEASE_DEPLOYMENT_MODE
    ? "download-versions-release.bat"
    : "download-latest-release.bat";
}

export function getDeploymentSuccessMarker(mode: ReleaseDeploymentMode): string {
  return mode === LATEST_RELEASE_DEPLOYMENT_MODE
    ? "All files copied to target directories."
    : "All requested files copied to target directory.";
}

export function shouldRunStage2Update(mode: ReleaseDeploymentMode): boolean {
  return mode === LATEST_RELEASE_DEPLOYMENT_MODE;
}
