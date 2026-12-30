/**
 * @module host
 *
 * Public barrel for `@open-design/host` — the OpenDesign renderer host-bridge
 * protocol. Re-exports the exact prior flat surface from the cohesive sibling
 * modules: the wire protocol (constants + types), bridge detection/validation,
 * adapter-result normalizers, and the renderer-facing action wrappers. This
 * file contains no logic.
 */

// --- protocol: constant registries + wire types ---
export {
  OPEN_DESIGN_HOST_GLOBAL,
  OPEN_DESIGN_HOST_VERSION,
  DESIGN_BROWSER_PARTITION,
  OPEN_DESIGN_HOST_APPEARANCE_THEMES,
  OPEN_DESIGN_HOST_CLIENT_TYPES,
  OPEN_DESIGN_HOST_UPDATER_ACTIONS,
  OPEN_DESIGN_HOST_UPDATER_STATES,
} from "./protocol.ts";
export type {
  OpenDesignHostClientType,
  OpenDesignHostClient,
  OpenDesignHostFailure,
  OpenDesignHostActionResult,
  OpenDesignHostWorkspaceContext,
  OpenDesignHostProjectImportInit,
  OpenDesignHostProjectImportSuccess,
  OpenDesignHostProjectImportResult,
  OpenDesignHostProjectReplaceWorkingDirSuccess,
  OpenDesignHostProjectReplaceWorkingDirResult,
  OpenDesignHostPickWorkingDirSuccess,
  OpenDesignHostPickWorkingDirResult,
  OpenDesignHostPickSkillSourceFile,
  OpenDesignHostPickSkillSourceSuccess,
  OpenDesignHostPickSkillSourceResult,
  OpenDesignHostPdfPrintOptions,
  OpenDesignHostCaptureClip,
  OpenDesignHostCaptureOptions,
  OpenDesignHostCaptureSuccess,
  OpenDesignHostCaptureResult,
  OpenDesignHostPreviewNavigationFailure,
  OpenDesignHostPreviewNavigationFailureListener,
  OpenDesignHostAppearanceTheme,
  OpenDesignHostBrowserClearDataOptions,
  OpenDesignHostUpdaterAction,
  OpenDesignHostUpdaterState,
  OpenDesignHostUpdaterMode,
  OpenDesignHostUpdaterChannel,
  OpenDesignHostUpdaterActionOptions,
  OpenDesignHostUpdaterCapabilitySet,
  OpenDesignHostUpdaterPathSnapshot,
  OpenDesignHostUpdaterChecksumSnapshot,
  OpenDesignHostUpdaterArtifactSnapshot,
  OpenDesignHostUpdaterProgressSnapshot,
  OpenDesignHostUpdaterErrorSnapshot,
  OpenDesignHostUpdaterInstallResult,
  OpenDesignHostUpdaterReleaseSnapshot,
  OpenDesignHostUpdaterIncomingSnapshot,
  OpenDesignHostUpdaterCacheLifecycleTrigger,
  OpenDesignHostUpdaterReleaseLifecycleState,
  OpenDesignHostUpdaterCacheLifecycleSummary,
  OpenDesignHostUpdaterCacheSnapshot,
  OpenDesignHostUpdaterReinstallReason,
  OpenDesignHostUpdaterReinstallSnapshot,
  OpenDesignHostUpdaterStatusSnapshot,
  OpenDesignHostUpdaterResult,
  OpenDesignHostUpdaterStatusListener,
  OpenDesignHostUpdaterMenuLabels,
  OpenDesignHostUpdaterOpenDialogRequest,
  OpenDesignHostUpdaterOpenDialogListener,
  OpenDesignHostBridge,
  OpenDesignHostRecentProject,
  OpenDesignHostGlobalScope,
} from "./protocol.ts";

// --- detection: locate + validate the injected bridge ---
export {
  isOpenDesignHostBridge,
  getOpenDesignHost,
  isOpenDesignHostAvailable,
  detectOpenDesignHostClientType,
} from "./detection.ts";

// --- normalize: adapter result -> renderer contract ---
export {
  normalizeOpenDesignHostProjectImportResult,
  normalizeOpenDesignHostProjectReplaceWorkingDirResult,
  normalizeOpenDesignHostPickWorkingDirResult,
} from "./normalize.ts";

// --- actions: renderer-facing host action wrappers ---
export {
  openHostDeveloperTools,
  toggleHostDeveloperTools,
  forceReloadHostWindow,
  openHostExternalUrl,
  openHostProjectPath,
  clearHostBrowserData,
  captureHostPage,
  pickAndImportHostProject,
  pickAndReplaceHostProjectWorkingDir,
  pickHostWorkingDir,
  printHostPdf,
  setHostPetVisible,
  getHostUpdaterStatus,
  checkHostUpdater,
  clearHostUpdaterCache,
  downloadHostUpdater,
  installHostUpdater,
  quitHostAfterUpdaterInstallerOpen,
  getLatestHostPreviewNavigationFailure,
  subscribeHostUpdater,
  subscribeHostUpdaterOpenDialog,
  subscribeHostPreviewNavigationFailure,
  setHostUpdaterMenuLabels,
} from "./actions.ts";
