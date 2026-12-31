// @ts-nocheck
import {
  isDeferredProjectGitWorktreeState,
  isCommunityPublicationScope,
  LANZ_DEFAULT_MODEL,
  LANZ_OPENAI_BASE_URL,
  RUN_STOPPED_BUILD_ERROR,
} from '@open-design/contracts';
import { loadTemplateTurn } from './services/community-template-context.js';
import { refreshMcpAccessToken as refreshAndPersistToken } from './services/mcp-oauth-tokens.js';
import { createTeamResourcePollBackoff } from './collab/team-resource-poll-backoff.js';
import { readSharedTeamResourceListing } from './collab/team-resource-shared-reader.js';
import { createTaskDependencyAccess } from './collab/task-dependency-authority.js';
import { createEnterpriseGitResources } from './integrations/enterprise-git-resources.js';
import { createStaticWebResources, normalizeStaticWebBaseUrl, STATIC_WEB_RESOURCE_ORIGINS } from './integrations/static-web-resources.js';
import { acquireTaskDependency } from './artifacts/acquire-task-dependency.js';
import { useTaskContext, taskContextPrompt } from './artifacts/task-context.js';
import { buildTurnReuseContext, FORM_ANSWERS_HEADER_RE, needsPreviousTurnReference } from './runtimes/turn-reuse-context.js';
import { prepareTaskProcessDirectory, TASK_PROCESS_DIRECTORY, taskProcessPrompt, taskProcessRelativeRoot, taskProcessRoot, taskProcessRuntimeFact } from './runtimes/task-process-context.js';
import { shouldUseVelaCliResourceTransport } from './collab/vela-cli-resource-adapter.js';
import { shouldUseHdwHttpResourceTransport } from './collab/hdw-http-team-projects.js';
import { configureHdwSession, hdwSessionIdentity } from './http/hdw-session.js';
import { readSsoConfigFile } from './http/hik_logins/hicoo.js';
import { activeClaudeCompactions } from './runtimes/claude-compact.js';
import { configureOpenCodeCompactionPlugin, formatOpenCodeVisionBatchingHint, openCodeVisionResultDraftName } from './runtimes/opencode-compaction.js';
import { classifyOpenCodeExternalDirectoryDenial } from './runtimes/opencode-permissions.js';
import { publishOpenCodeVisionResult } from './runtimes/opencode-vision-result.js';
import { extractLanzLongImage, isPlainImageExtraction, renderLanzVisionResult } from './runtimes/lanz-vision-extraction.js';
import { STRUCTURED_CLARIFICATION_PROMPT } from '@open-design/contracts';
import { requestsStandaloneHtml, checkHtmlDelivery } from './artifacts/html-delivery.js';
import { detectMultiViewHtmlWithCli } from './artifacts/html-multi-view-cli.js';
import { renderDevelopmentContract, shouldObserveFirstPreview } from './prompts/development-contract.js';
import { FILE_COPY_EDIT_GUIDANCE } from './prompts/file-copy-edits.js';
import { codexRejectedPreviewStart, developmentDependencyFailure, developmentRunIsReady } from './services/development-run.js';
import { developmentResultMessage } from './storage/development-results.js';
import {
  listGitReferenceFiles,
  normalizeProjectGitTaskWorktree,
} from './git-workspace.js';
import {
  unchangedGitHeadInputs,
  unchangedGitInputs,
} from './run-artifact-fs.js';
import { withGitSparseCheckoutDisabled } from './runtimes/project-git-sparse-guard.js';
import {
  SIDECAR_ENV,
} from '@open-design/sidecar-proto';
import express from 'express';
import multer from 'multer';
import { parseFrontmatter } from './design-systems/frontmatter.js';
import type { CloudSkillInstallResponse, CloudSkillUploadResponse } from '@open-design/contracts';
import { createSkillCloudUpload } from './skills/cloud-upload-middleware.js';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  composeOdNextStrategyBundleHeadV2,
  composeOdNextStrategyCorePromptV2,
  OD_NEXT_BUNDLE_ECHO_GUARD_V2,
  odNextStrategyRecipeIdentityV2,
  renderOdNextRuntimeFactsV2,
  composeOdNextStrategyStableRequestContextV2,
  executionProfileFromStreamFormat,
  PLUGIN_SHARE_ACTION_PLUGIN_IDS,
  emptySkillCategoryCounts,
  isSkillCategory,
  isCommunitySkillSort,
  sortCommunitySkills,
  normalizeSkillCategory,
  detectOdNextDevicePlatformFromText,
  isTodoWriteToolName,
  resolveOdNextDevicePlatform,
  selectOdNextDeviceFrameContextV2,
  stopReasonIsTruncation,
  todoItemsFromTodoWriteInput,
} from '@open-design/contracts';
import type {
  ProjectGitRunnerRefreshResult,
  ProjectMetadata,
} from '@open-design/contracts';
import {
  loadOdNextTaskResourcesForSnapshot,
  materializeOdNextDeviceFrames,
  observeOdNextDeviceShell,
} from './strategies/od-next/device-frames.js';
import {
  composeSystemPrompt,
  detectDeckIntentSignal,
  detectMediaIntentSignal,
  detectPlatformIntentSignal,
  extractUserAuthoredSignalText,
  renderConnectedExternalMcpDirective,
  renderPageDeliveryHint,
  resolveExclusiveSurface,
  resolvePromptCoreVariant,
  selectNativeSkillContext,
} from './prompts/system.js';
import {
  shouldPrepareProjectGitRuntimeRunner,
  shouldPrepareProjectGitWorkspace,
} from './runtimes/project-git-workspace-intent.js';
import { detectSkillInstallIntent } from './prompts/skill-install-contract.js';
import {
  relocateStraySkills,
  resolveStraySkillRoots,
  snapshotStraySkillRoots,
} from './services/stray-skill-relocation.js';
import {
  computeStableSectionHashes,
  serializeStableSections,
  type StableSectionHashes,
} from './prompts/stable-sections.js';
import { emittedRenderableQuestionForm, recoverExplicitChoiceForm } from './question-form-detect.js';
import { resolveProjectRoot } from './project-root.js';
import { setRuntimeDataDir, getDefaultTeamId, getSharedSpaceMemberId, getTeamMemberId, stripPrefixAndValidateId } from './ids.js';
import { fetchHdwTeams, fetchAiResearchMcpToken, fetchHiMindMcpToken, fetchSharedSpaceInfo } from './http/hdw.js';
import { getSsoUser } from './sso-user.js';
import { accountResourceScope, accountOwnsLegacyResource } from './services/account-resources.js';
import { OPEN_DESIGN_PLUGIN_ID } from './mcp-observability.js';
import {
  resolveDaemonCliPath,
  resolveDaemonPluginPreviewsDir,
  resolveDaemonResourceDir,
  resolveDaemonResourceRoot,
  resolveDataDir,
  resolveProcessResourcesPath,
} from './daemon-paths.js';
import { resolveOpenDesignNodeBin } from './node-bin.js';
import {
  registerStaticSpaFallback,
  resolveStaticSpaFallbackPath,
} from './static-spa.js';
import {
  createCompatApiError,
  sendApiError,
} from './http/api-errors.js';
import { withTeamProjectOwnerDisplayNames } from './collab/team-project-owner-names.js';
import {
  applyBakedPreviews,
  PLUGIN_PREVIEWS_ROUTE,
} from './plugins/plugin-preview-bakes.js';
import { userFacingAgentLabel } from './user-facing-agent-label.js';
import {
  developerToolsGitContext,
  activateProjectGitWorktreeSelection,
  ensureProjectGitRuntimeCheckout,
  prepareProjectGitWorktree,
  relocateProjectGitWorktreeProcessEntries,
  removeLegacySharedProjectGitContextCheckouts,
  projectGitWorktreeNeedsRebuild,
  removeOrphanProjectGitRuntimeRunners,
  renderProjectGitWorktreeHintForRun,
} from './git-workspace.js';
import { gitPlatformDataRoots } from './git-cache-paths.js';
import {
  buildBrowserUseRunState,
  isBrowserUseRequested,
  renderBrowserUseUnavailablePrompt,
  openBrowser,
} from './browser/index.js';
import {
  UPLOAD_DIR,
  composeChatAgentTextPayload,
  formatDesignFilesWorkspaceHint,
  formatProjectAttachmentHint,
  normalizeCommentAttachments,
  renderCommentAttachmentHint,
  resolveChatExtraAllowedDirs,
  describeStablePromptCache,
  resolveResearchCommandContract,
  resolveSkillInstallContract,
  resolveSafeProjectAttachments,
  resolveByokImageAttachments,
  resolveSafePromptImagePaths,
  resolveOdNextRequestUserPrompt,
  excludeAcpImagePathsAlreadyDeliveredAsResources,
  selectPromptImagePaths,
} from './runtimes/chat-prompt-inputs.js';
import {
  writePromptAndEndStdin,
  applyClaudeStreamJsonRunBookkeeping,
  assertValidRuntimeDefFirstOutputTimeoutMs,
  assertValidRuntimeDefInactivityTimeoutMs,
  bufferedAntigravityGeminiFirstTokenAt,
  classifyChatRunCloseStatus,
  looksLikeGeminiJsonEventStream,
  resolveAcpStageTimeoutMs,
  resolveActiveInactivityTimeoutMs,
  resolveChatRunArtifactQuietPeriodMs,
  resolveChatRunFirstOutputTimeoutMs,
  resolveChatRunInactivityTimeoutMs,
  runtimeEmissionCountsAsAgentProgress,
  resolveChatRunShutdownGraceMs,
} from './runtimes/chat-run-lifecycle.js';
import { assertOdNextSemanticRequestFactProducerCoverage } from './runtimes/od-next-exact-input.js';
import {
  normalizeRunContextSelection,
  projectMetadataContextSelection,
  resolveProjectMcpReferences,
  renderRunContextPrompt,
  renderSelectedMcpRunContextPrompt,
} from './runtimes/chat-run-context.js';
import { buildRunMcpPlan } from './runtimes/run-mcp-plan.js';
import { decideCodexTransport, resolveCodexTransport } from './runtimes/codex-transport.js';
import {
  persistRunEventToAssistantMessage,
  flushRunMessageEvents,
  finalizeRunMessageEvents,
  persistRunFailureClassification,
  pinAssistantMessageOnRunCreate,
} from './runtimes/chat-run-messages.js';
import {
  createRunSideEffectLedger,
  foldEventIntoRunSideEffectLedger,
  resolveRunProjectKindForAnalytics,
  runArtifactCountForRun,
  runDesignSystemCreatedForRun,
  runFilesWrittenForRun,
  runPreviewModuleCountForRun,
  runRetryEventsForAnalytics,
  runSideEffectsForRun,
} from './runtimes/run-lifecycle-analytics.js';
import { createCommandInvocation } from '@open-design/platform';
import {
  buildLiveArtifactsMcpServersForAgent,
  checkPromptArgvBudget,
  checkWindowsCmdShimCommandLineBudget,
  checkWindowsDirectExeCommandLineBudget,
  detectAgents,
  getAgentDef,
  isKnownModel,
  isKnownReasoningEffort,
  isKnownServiceTier,
  openDesignAmrRunAttempt,
  applyAgentLaunchEnv,
  resolveAgentLaunch,
  sanitizeCustomModel,
  spawnEnvForAgent,
} from './agents.js';
import {
  findKnownModel,
  getRememberedLiveModels,
  preferFreshLiveModels,
  rememberLiveModels,
  resolveDefaultModelFromOptions,
  resolveModelForAgent,
  resolveModelForServiceTier,
} from './runtimes/models.js';
import { resolveModelTokenLimits } from './runtimes/model-token-limits.js';
import { loadMmdRouteLaunchEnv } from './runtimes/mmd-routes.js';
import { preflightCodexDefaultModel, resolveCodexDefaultCatalogConfig } from './runtimes/codex-model-preflight.js';
import { CodexModelCatalog } from './runtimes/codex-model-catalog.js';
import { preparePromptFileForAgent } from './runtimes/prompt-file.js';
import { TerminalControlSequenceStripper } from './runtimes/terminal-control.js';
import {
  buildOpenCodeByokProviderConfig,
  BYOK_OPENCODE_PROVIDER_REQUIRED_MESSAGE,
} from './runtimes/byok-opencode.js';
import {
  configureOpenCodeProjectTemp,
  WINDOWS_OPENCODE_FILE_SCRIPT_HINT,
} from './runtimes/opencode-project-temp.js';
import {
  extractPlainStreamArtifacts,
  persistPlainStreamArtifactList,
  plainStdoutFromRunEvents,
} from './runtimes/plain-stream.js';
import {
  readVelaLoginStatus,
  resolveAmrProfile,
  readVelaControlApiContext,
  readVelaCredentialRevision,
} from './integrations/vela.js';
import { projectResourceIdFor } from './integrations/vela-team-projects.js';
import {
  getTeamProjectMaterialization,
  latestTeamProjectMaterializationVersion,
  materializePulledTeamMirror,
  teamProjectMaterializationMatches,
  teamProjectMaterializationSupersedes,
} from './collab/team-mirror-materializer.js';
import { recoverAuthorizedTeamProjectPromotions } from './collab/team-mirror-promotion.js';
import {
  amrAccountFailureDetails,
  classifyAmrAccountFailureSignal,
} from './integrations/vela-errors.js';
import { amrModelLoadingCache } from './runtimes/amr-model-cache.js';
import {
  fetchVelaPresetModels,
  fetchVelaRemoteModelsWithRetry,
} from './runtimes/defs/amr.js';
import {
  migrateLegacyDataDirSync,
} from './migration/index.js';
import { autoImportInstalledProjects, drainPendingCoverTasks, enqueuePendingCoverTasks } from './migration/auto-import-installed.js';
import {
  consumedImportNonces,
  getDesktopAuthSecret,
  isDesktopAuthGateActive,
  pruneExpiredImportNonces,
  verifyDesktopImportToken,
} from './desktop-auth.js';
import { normalizeDaemonBindHost } from './daemon-startup.js';
import { readCurrentAppVersionInfo } from './app-version.js';
import {
  findSkillById,
  listSkills,
  resolveSkillId,
} from './skills.js';
import { resolveSkillCatalogScope } from './skill-catalog-scope.js';
import { listCloudResourceRecords, skillPublicationDepartment } from './collab/cloud-resource-catalog.js';
import { canInstallCloudResource, communityPublicationSourceType, setCommunityPublication, updateCommunityPublication, SourceSkillSnapshotUnavailableError } from './collab/community-resource-copy.js';
import {
  prepareSkillFromZip,
  prepareSkillFromFiles,
  cleanupSkillTempDir,
} from './skills/cloud-upload.js';
import { communitySkillMatchesQuery } from './skills/community-search.js';
import { createHdwHttpResourceAdapter } from './collab/hdw-http-resource-adapter.js';
import {
  activateWorkspaceTeamSkillIfStillShared,
  resolveAndActivateWorkspaceTeamSkill,
  skillIdFromWorkspaceTeamBinding,
  workspaceTeamSkillBindingActivationFence,
  workspaceTeamSkillBindingResourceId,
} from './skills/workspace-team-binding.js';
import { listTeamSkillCatalog } from './skills/team-catalog.js';
import { uninstallCloudSkillFromWorkspace, uninstallCloudSkillFromAccount } from './skills/cloud-uninstall.js';
import { isBlockedWriteGrantDir, isInsideDirectory, validateLinkedDirs } from './linked-dirs.js';
import { uninstallById } from './library-install.js';
import {
  buildWindowsFolderDialogCommand,
  parseFolderDialogStdout,
} from './native-folder-dialog.js';
import {
  AssetCacheError,
  assetCacheRewriteUrl,
  createPluginAssetCache,
  isCacheableExternalUrl,
} from './plugins/plugin-asset-cache.js';
import { defaultMediaExecutionPolicy } from './media/policy.js';
import {
  applySandboxRuntimeEnv,
  ensureSandboxRuntimeDirs,
  isSandboxModeEnabled,
  resolveSandboxRuntimeConfig,
} from './sandbox-mode.js';
import {
  authorizeCreatedProjectWorkspace,
  bindCreatedProjectToWorkspace,
  createCreatedProjectWorkspaceResolver,
  sendCreatedProjectWorkspaceError,
} from './collab/created-project-workspace.js';
import {
  applyPlugin,
  buildConnectorProbe,
  defaultBundledRoot,
  dismissSkillPluginCandidate,
  doctorPlugin,
  FIRST_PARTY_ATOMS,
  generateSkillPluginDraft,
  getInstalledPlugin,
  getSnapshot,
  installFromLocalFolder,
  installPlugin,
  listSkillPluginCandidates,
  listInstalledPlugins,
  MissingInputError,
  pluginPromptBlock,
  pruneExpiredSnapshots,
  readPluginLockfile,
  readVerifiedProjectExampleBinding,
  registerBuiltInAtomWorkers,
  configureLazyBundledPlugins,
  pluginVisibleFromWorkspace,
  registryRootsForDataDir,
  resolveLocalPluginBySource,
  restoreProjectSnapshotLink,
  resolvePluginSnapshot,
  runPipelineForRun,
  isSafePluginId,
  runStageWithRegistry,
  startSnapshotGc,
  uninstallPlugin,
} from './plugins/index.js';
import {
  activateWorkspaceTeamPluginIfStillShared,
  pluginIdFromWorkspaceTeamPluginBinding,
  resolveAndActivateWorkspaceTeamPlugin,
  resolvePluginFolder,
  resolveWorkspaceTeamPluginWithBindingGate,
  workspaceTeamPluginBindingActivationFence,
  workspaceTeamPluginBindingAllowsRead,
  workspaceTeamPluginBindingResourceId,
} from './plugins/registry.js';
import {
  marketplaceManifestUrlForRegistry,
  marketplaceRegistryIdFromUrl,
} from './plugins/marketplaces.js';
import {
  composeMemoryBody,
  extractFromMessage,
  readMemoryConfig,
} from './memory.js';
import { runAutoExtractionCleanup } from './memory-cleanup.js';
import { attachAcpSession, attachDshProfileSession, attachPiRpcSession } from './agent-protocol/index.js';
import { prepareDshWindowsWorkspace } from './agent-protocol/dsh-profile/windows-workspace.js';
import { stageAmrImagePaths } from './media/amr-image-staging.js';
import { ingestRoutineConnectorEvolution } from './automation-routine-evolution.js';
import { createClaudeStreamHandler } from './runtimes/claude-stream.js';
import { createAgentTitleMarkerStripper } from './title-marker.js';
import { createRoleMarkerGuard } from './role-marker-guard.js';
import { createToolLoopGuard, resolveToolLoopMode, type ToolLoopVerdict } from './tool-loop-guard.js';
import { diagnoseClaudeCliFailure } from './claude-diagnostics.js';
import { loadCritiqueConfigFromEnv } from './critique/config.js';
import { reconcileStaleRuns } from './critique/persistence.js';
import { runOrchestrator } from './critique/orchestrator.js';
import { createRunRegistry } from './critique/run-registry.js';
import { handleCritiqueInterrupt } from './critique/interrupt-handler.js';
import { handleCritiqueArtifact } from './critique/artifact-handler.js';
import {
  isCritiqueEnabled,
  parseEnvEnabled,
  parseRolloutPhase,
  type SkillCritiquePolicy,
} from './critique/rollout.js';
import { narrowProjectCritiqueOverride } from './critique/spawn-inputs.js';
import { createCopilotStreamHandler } from './copilot-stream.js';
import { createJsonEventStreamHandler } from './runtimes/json-event-stream.js';
import {
  createCodexAppServerVirtualChild,
  shutdownCodexAppServers,
} from './runtimes/codex-app-server.js';
import {
  PROJECT_OUTPUT_CONTAINMENT_VIOLATION,
  findProjectOutputContainmentViolation,
  resolveProjectOutputContainmentRoot,
} from './runtimes/project-output-containment.js';
import {
  CODEX_PROJECT_CONTEXT_VERSION,
  codexNeedsDangerFullAccessSandbox,
  codexOpenDesignShellEnvironmentArgs,
} from './runtimes/defs/codex.js';
import {
  ensureDetectedRuntimeVersions,
  getDetectedRuntimeVersions,
  ensureDetectedRuntimeCapabilities,
} from './runtimes/detection.js';
import { resolveBundledOdNextRuntimeCapability } from './runtimes/od-next-capability-gate.js';
import {
  createOdNextNativeBuildPackageBindings,
  nativeBuildPackageBindingMap,
} from './strategies/od-next/native-build-package.js';
import {
  resolveAutomaticContinuationEvidence,
  rolloutStopSignalForBlockedContinuation,
  type OdNextComplexProductionResolver,
  type OdNextExecutionPreflightResolver,
} from './strategies/od-next/automatic-continuation-service.js';
import {
  antigravityAuthGuidance,
  antigravityQuotaGuidance,
  classifyAgentAuthFailure,
  classifyAgentServiceFailure,
  cursorAuthGuidance,
  normalizeDeepSeekHarnessFailure,
} from './runtimes/auth.js';
import { readOpenCodeServiceFailure } from './runtimes/opencode-log.js';
import { createAgentStderrVisibilityFilter } from './amr-stderr-filter.js';
import { createQoderStreamHandler } from './runtimes/qoder-stream.js';
import { subscribe as subscribeFileEvents } from './project-watchers.js';
import { createChatRunService } from './runtimes/runs.js';
import { createInternalRunCreationService } from './services/internal-run-service.js';
import {
  createOdNextRunInputProjection,
  OdNextTaskInputSnapshotError,
  removeOdNextRunInputProjection,
} from './strategies/od-next/task-input-snapshot.js';
import {
  createOdNextInitialPromptBundleService,
  resolveOdNextPromptRecipeForRun,
} from './strategies/od-next/initial-prompt-bundle-service.js';
import { OdNextMachineProtocolStream } from './strategies/od-next/protocol.js';
import {
  blockAutomaticContinuation,
  prepareAutomaticStrategyContinuation,
  projectStrategyTask,
  odNextTurnMayInferDirectEditCompletion,
  odNextTurnMayInferProductionCompletion,
} from './strategies/od-next/automatic-simple-production.js';
import {
  odNextRolloutSignalForRun,
  readOdNextRolloutPolicy,
  stopModeForOdNextSignal,
} from './strategies/od-next/rollout.js';
import { latchOdNextRolloutStopOperationally } from './strategies/od-next/rollout-control-telemetry.js';
import {
  getStrategyTaskExecutionByRunId,
  reconcileStrategyTaskRunTerminal,
} from './strategies/task-store.js';
import {
  InvalidFrozenSkillPackageError,
  materializeFrozenSkillPackage,
  renderFrozenSkillRosterContext,
} from './strategies/od-next/frozen-skill-package.js';
import { odNextExampleReferenceFact } from './strategies/od-next/example-skill-source.js';
import { runtimeResumesSessionById } from './runtimes/types.js';
import {
  createRunLifecycleTracer,
  runLifecycleMarkersForStreamEvent,
} from './run-lifecycle-tracer.js';
import { deriveRunErrorCode, runResultFromStatus } from './run-result.js';
import { classifyRunFailure, isResumableFailure } from './run-failure-classification.js';
import { validateRunDeliverable } from './run-deliverable-validation.js';
import {
  POST_TOOL_RESUME_CONTINUATION_PROMPT,
  decidePostToolResumeRecovery,
  decideSafeRunRetry,
} from './run-retry-policy.js';
import {
  scanRunEventsForUsageAnalytics,
} from './run-analytics-observability.js';
import {
  createRunArtifactBaselines,
  diffLinkedFiles,
  diffRunArtifacts,
  snapshotProjectArtifacts,
  snapshotProjectArtifactsAsync,
} from './run-artifact-fs.js';
import {
  AiHtmlVersionSnapshotError,
  artifactOriginForRun,
  snapshotAiHtmlVersionsForRun,
} from './run-html-version-snapshots.js';
import { reportRunCompletedFromDaemon } from './langfuse-bridge.js';
import {
  describeRunTelemetrySink,
  readRunTelemetrySinkConfig,
} from './langfuse-trace.js';
import { reconcileDurableRunTerminals } from './runtimes/run-terminal-reconciliation.js';
import { createTaskObservationRolloutService } from './observability/task-observation-rollout.js';
import { strategyTaskRunObservationId } from './observability/task-observation-aggregation.js';
import { collectCodexChildEvidence } from './runtimes/codex-child-evidence.js';
import {
  collectOpenCodeChildEvidenceFacts,
  createOpenCodeSanitizedExportLoader,
} from './runtimes/opencode-child-evidence.js';
import {
  InvalidOdNextExactSendPromptError,
  bindOdNextExactSendPromptEvidence,
  buildPromptStackTelemetry,
} from './prompt-telemetry.js';
import { newInsertId, readAnalyticsContext, type AnalyticsService } from './analytics.js';
import {
  agentIdToTracking,
  modelIdForTracking,
} from '@open-design/contracts/analytics';
import {
  mergeNoProxyWithLoopbackDefaults,
  redactSecrets,
  testAgentConnection,
  testProviderConnection,
  validateBaseUrl,
  validateBaseUrlResolved,
} from './connectionTest.js';
import { listProviderModels } from './integrations/provider-models.js';
import { importClaudeDesignZip, defaultBaseUrlForFinalizeProtocol, EmptyTranscriptError, finalizeDesignPackage, FinalizePackageLockedError, FinalizeUpstreamError, isFinalizeProviderProtocol, synthesizeHandoffPrompt } from './design/index.js';
import { buildDocumentPreview } from './document-preview.js';
import { lintArtifact, renderFindingsForAgent } from './lint-artifact.js';
import { loadCraftSections, resolveCraftRequirements } from './craft.js';
import { skillCwdAliasSegment } from './cwd-aliases.js';
import { beginTaskDependencyAccess, bindStagedTaskDependency, bindTaskDependency, checkTaskDependencyAccess, copyTaskDependencies, stageTaskSkillDependency, TaskDependencyError, withTaskDependencyLock } from './artifacts/task-dependencies.js';
import { withTaskDependencyRecovery } from './artifacts/recover-task-dependency.js';
import { taskRuntimeArchiveManifest } from './artifacts/task-dependency-archive.js';
import { writeProjectManifest } from './project-locations.js';
import { buildDesktopArtifactExportInput, buildDesktopPdfExportInput } from './pdf-export.js';
import { generateMedia } from './media/index.js';
import { listElevenLabsVoiceOptions } from './integrations/elevenlabs-voices.js';
import { searchResearch, ResearchError } from './research/index.js';
import {
  AUDIO_DURATIONS_SEC,
  AUDIO_MODELS_BY_KIND,
  IMAGE_MODELS,
  MEDIA_ASPECTS,
  MEDIA_PROVIDERS,
  VIDEO_LENGTHS_SEC,
  VIDEO_MODELS,
} from './media/models.js';
import { readMaskedConfig, writeConfig } from './media/config.js';
import {
  listMediaTasksByProject,
  listRecentMediaTasks,
  reconcileMediaTasksOnBoot,
} from './media/tasks.js';
import { TASK_TTL_AFTER_DONE_MS, createMediaTaskStore } from './media/task-store.js';
import {
  buildAcpMcpServers,
  buildClaudeMcpJson,
  buildOpenCodeMcpConfigContent,
  isManagedProjectCwd,
  readMcpConfig,
} from './mcp-config.js';
import {
  readProjectManagedMcpBridgeServerIds,
  replaceManagedMcpServersWithBridges,
  resolveManagedMcpBridgeServerIds,
  resolveRunManagedMcpBridges,
} from './managed-mcp-bridges.js';
import {
  buildCodexExternalMcpBridgeInjection,
  readProjectMcpServerConfigs,
  resolveMentionedMcpServerIds,
} from './runtimes/external-mcp-bridge.js';
import {
  resolveExternalMcpServersForRun,
} from './run-tool-bundle.js';
import {
  PendingAuthCache,
} from './mcp-oauth.js';
import {
  isTokenExpired,
  readAllTokens,
} from './mcp-tokens.js';
import {
  agentCliEnvForAgent,
  readAppConfig,
  readAppConfigSync,
  readPluginEnvKnobs,
  writeAppConfig,
} from './app-config.js';
import { OrbitService, formatLocalProjectTimestamp, renderOrbitTemplateSystemPrompt } from './orbit.js';
import { buildOrbitNoLiveArtifactSummary } from './orbit-agent-summary.js';
import {
  RoutineService,
} from './routines.js';
import { createDiagnosticsExportHandler } from './diagnostics-export.js';
import { DIAGNOSTICS_EXPORT_PATH } from '@open-design/diagnostics';
import {
  createProjectArchiveStream,
  prepareProjectPublicationFiles,
  createBatchArchiveStream,
  createProjectFolder,
  decodeMultipartFilename,
  deleteProjectFile,
  assertSandboxProjectRootAvailable,
  deleteProjectFolder,
  detectEntryFile,
  ensureProject,
  ensureProjectSubdir,
  hasGitWorktreeMetadata,
  isRunTouchedProjectFile,
  isSafeId,
  listFiles,
  listProjectFolders,
  mimeFor,
  parseByteRange,
  projectDir,
  readProjectFile,
  renameProjectFile,
  removeProjectDir,
  removeOrphanEmptyProjectGitWorktrees,
  resolveProjectDir,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
  SandboxImportedProjectError,
  sanitizeName,
  sanitizePath,
  searchProjectFiles,
  stageProjectGitWorktreeOutput,
  stageProjectDirsForDelete,
  resolveProjectFilePath,
  writeProjectFile,
  reconcileHtmlArtifactManifest,
} from './projects.js';
import {
  completeVueArtifactDetectionFromMetadata,
  inspectProjectVueArtifacts,
} from './projects/vue-artifact.js';
import { inspectProjectVueAfterConversation } from './projects/vue-workspace-inspection.js';
import { validateArtifactManifestInput } from './artifacts/manifest.js';
import {
  appendMessageStatusEvent,
  confirmPreviewCommentPinSeq,
  deleteConversation,
  deletePreviewComment,
  deleteProject as dbDeleteProject,
  deleteWorkspaceProject,
  deleteWorkspaceResourceByResourceId,
  deleteTemplate,
  getConversation,
  getDeployment,
  getDeploymentById,
  getMessage,
  getMessageTelemetryFinalizationState,
  getPreviewComment,
  getProjectCommentAnchorConversationId,
  getLatestConversationIdForProject,
  getLatestConversationAgentId,
  getProjectFolderId,
  getProjectPreviewComment,
  getProject,
  countWorkspaceProjectRefs,
  findTeamWorkspaceIdForProject,
  getWorkspaceProject,
  getWorkspaceProjectByProjectId,
  listWorkspaceProjectBindings,
  getTemplate,
  ensureWorkspaceProject,
  ensureTeamProjectCommentConversations,
  ensureWorkspaceResource,
  getWorkspaceResource,
  getWorkspaceResourceByResourceId,
  insertConversation,
  insertProject,
  insertRoutineRun,
  insertScheduledRoutineRun,
  insertTemplate,
  latchConversationIntentSignals,
  readConversationIntentSignals,
  findTemplateByNameAndProject,
  updateTemplate,
  listProjectsAwaitingInput,
  listConversations,
  listDeployments,
  listLatestProjectRunStatuses,
  listMessages,
  previousTurnReference,
  listPreviewComments,
  listProjectPreviewComments,
  listProjects,
  listUnboundProjects,
  listTeamWorkspaceProjectShares,
  listTeamWorkspaceResourceWorkspaceIds,
  listWorkspaceActivity,
  listWorkspaceProjects,
  listWorkspaceResources,
  listRoutines,
  listTabs,
  listTemplates,
  getLatestRoutineRun,
  mergeSyncedPreviewComment,
  normalizeConversationSessionMode,
  openDatabase,
  reorderPreviewComment,
  repairTeamProjectCommentAnchorConversations,
  setTabs,
  SYNC_KEEPS_UPDATED_AT,
  updateConversation,
  updatePreviewCommentStatus,
  updateProject,
  updateWorkspaceProject,
  setWorkspaceProjectMetadataRefreshPending,
  updateWorkspaceResource,
  rebindWorkspaceProject,
  updateRoutineRun,
  clearAgentSession,
  upsertAgentSession,
  upsertDeployment,
  upsertMessage,
  upsertPreviewComment,
} from './db.js';
import {
  computeIncludeStable,
  hashStableInstructions,
  persistCapturedAgentSession,
  resolveAgentResumeContext,
  resolveAgentResumeFailurePolicy,
  resolveAgentResumePromptPolicy,
} from './agent-session-resume.js';
import {
  initialNativeSessionRecoveryMetadata,
  markNativeSessionAutoReseeded,
  markNativeSessionCaptured,
} from './native-session-recovery.js';
import {
  createLiveArtifact,
  deleteLiveArtifact,
  ensureLiveArtifactPreview,
  getLiveArtifact,
  listLiveArtifacts,
  listLiveArtifactRefreshLogEntries,
  readLiveArtifactCode,
  recoverStaleLiveArtifactRefreshes,
  updateLiveArtifact,
} from './live-artifacts/store.js';
import { refreshLiveArtifact } from './live-artifacts/refresh-service.js';
import {
  sendLiveArtifactRouteError,
  setLiveArtifactCodeHeaders,
  setLiveArtifactPreviewHeaders,
} from './live-artifacts/http-helpers.js';
import { registerConnectorRoutes } from './connectors/routes.js';
import { registerActiveContextRoutes } from './routes/active-context.js';
import { registerAutomationRoutes } from './routes/automation.js';
import { registerAttributionRoutes } from './routes/attribution.js';
import { registerModelConnectionRoutes } from './routes/model-connections.js';
import { buildConversationHandoff, conversationHandoffBudgetError } from './prompts/conversation-transcript.js';
import { registerDaemonRoutes } from './routes/daemon.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerLanzAccountRoutes } from './routes/auth-lanz.js';
import { registerHikUedroRoutes } from './routes/hik/_routes/uedro.js';
import { registerHikHikkeRoutes } from './routes/hik/_routes/hikke.js';
import { registerHikIrdmsRoutes } from './routes/hik/_routes/irdms.js';
import { registerHdwRoutes } from './routes/hik/_routes/hdw.js';
import { registerGitRemoteBranchRoutes } from './routes/git-remote-branches.js';
import { registerSharedGitRepositoryRoutes } from './routes/git-repository-options.js';
import { registerGenuiRoutes } from './routes/genui.js';
import { registerSvgPathRoutes } from './routes/svg-paths.js';
import { registerHostToolsRoutes } from './routes/host-tools.js';
import { registerPluginAssetRoutes } from './routes/plugins/assets.js';
import { registerPluginMarketplaceRoutes } from './routes/plugins/marketplaces.js';
import { registerPluginEventRoutes, registerPluginRoutes, registerProjectPluginRoutes } from './routes/plugins/index.js';
import { registerMcpRoutes } from './mcp-routes.js';
import { registerXaiRoutes } from './routes/xai.js';
import { registerLiveArtifactRoutes } from './routes/live-artifact.js';
import { registerTaskProcessRoutes } from './routes/task-process.js';
import { registerAiResearchMcpRoutes, registerHiMindMcpRoutes } from './routes/himind-mcp.js';
import { registerDeployRoutes, registerDeploymentCheckRoutes } from './routes/deploy.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerProjectRoutes, registerProjectArtifactRoutes, registerProjectFileRoutes, registerProjectUploadRoutes, createEnforceWorkspaceProjectMutation } from './routes/project/index.js';
import { createApplicationPreviews } from './artifacts/application-preview.js';
import { abortApplicationBuilds, shutdownApplicationBuilds } from './artifacts/application-build.js';
import { isCompiledArtifactBuilding } from './artifacts/compiled-artifact.js';
import { registerVelaRoutes } from './routes/vela.js';
import { registerVela2HideSignRoutes } from './routes/vela-hidesign.js';
import { registerCollabContextHideSignRoutes } from './routes/collab-context-hidesign.js';
import { registerFinalizeRoutes, registerImportRoutes, registerProjectExportRoutes } from './import-export-routes.js';
import { registerHandoffRoutes } from './routes/handoff.js';
import { TranscriptExportLockedError } from './transcript-export.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerStrategyRolloutRoutes } from './routes/strategy-rollout.js';
import { registerTerminalRoutes } from './routes/terminal.js';
import { registerDeveloperToolsRoutes } from './routes/developer-tools.js';
import { createDeveloperToolsService } from './services/developer-tools.js';
import { createSourceSyncService } from './services/source-sync/service.js';
import { resolveSourceSyncAgentId } from './services/source-sync/agent.js';
import {
  getSourceSyncRunScope,
  markSourceSyncRun,
  releaseSourceSyncRun,
} from './services/source-sync/run-scope.js';
import { reconcileGitRunnerWriteback } from './services/git-runner-writeback.js';
import { registerSourceSyncRoutes } from './routes/project/source-sync.js';
import { createGitRuntimeSync } from './git-runtime-sync.js';
import { registerBrowserSessionRoutes } from './routes/browser-sessions.js';
import { registerLinkedFilePreviewRoutes } from './routes/linked-file-preview.js';
import { registerFolderRoutes } from './routes/folders.js';
import { createTerminalService } from './terminals.js';
import { createBrowserSessionService } from './browser-sessions.js';
import { capturePreviewCover, observeRepresentativePage } from './browser/representative-page.js';
import { selectProjectCoverEntry } from './artifacts/project-cover.js';
import { LINKED_DIR_ACCESS_REQUEST_EVENT } from '@open-design/contracts';
import {
  createLinkedDirAccessRequest,
  deniedWriteDirectory,
  existingWriteDirectory,
  previousWriteTargets,
  getRunLinkedDirAccess,
  requiresDirectoryWriteApproval,
  resolveWritableLinkedDir,
  setRunLinkedDirAccess,
} from './services/linked-dir-access-requests.js';
import { continuesPreviousWrite, matchesConversationOutput, rememberConversationOutputFiles, requestsLinkedFolderWrite, resolveConversationOutputTargets } from './artifacts/conversation-output-folders.js';
import { OFFLINE_EXTERNAL_OUTPUT_PROMPT } from './prompts/offline-external-output.js';
import { captureOfflinePage } from './browser/offline-page.js';
import { createTaskBrowserService } from './browser/task-browser.js';
import { registerSocialShareRoutes } from './routes/social-share.js';
import { registerOpenDesignPublicMetadataRoutes } from './routes/open-design-public-metadata.js';
import { registerWhatsNewRoutes } from './routes/whats-new.js';
import { registerMemoryRoutes } from './routes/memory.js';
import {
  createCollabPresenceCloudClient,
  registerCollabPresenceRoutes,
} from './routes/collab-presence.js';
import {
  registerCollabSyncRoutes,
  type TeamMirrorPullScope,
} from './routes/collab-sync.js';
import { waitForProjectContentSync as waitUntilProjectContentSynced } from './collab/project-content-sync-waiter.js';
import {
  emitWorkspaceEventToAllScopes,
  emitWorkspaceEventToScope,
  registerCollabContextRoutes,
} from './routes/collab-context.js';
import { registerTeamResourceRoutes } from './routes/team-resources.js';
import { registerTeamResourceShareRoutes } from './routes/team-resource-share.js';
import { createCollabRuntime } from './collab/runtime.js';
import { createSqlitePublicFilePublicationStore } from './collab/public-file-publication-store.js';
import {
  createActiveWorkspaceSelectionStore,
} from './collab/active-workspace-selection.js';
import {
  resolveOptionalLocalWorkspaceRequestAuthority,
  workspaceResourceContextFromRequest,
} from './collab/workspace-resource-mutation.js';
import {
  createAuthorizeProjectRequest,
} from './collab/project-request-authority.js';
import { withLastKnownWorkspaceContext } from './collab/workspace-context.js';
import {
  createWorkspaceTypeRegistry,
  impossibleTeamShareRows,
} from './collab/team-share-scope.js';
import {
  AmrWorkspaceScopeRequiredError,
  openDesignAmrTraceEnvForRun,
  pinRunWorkspaceScopeForProject,
} from './runtimes/project-amr-trace-env.js';
import {
  createWorkspaceDirectoryAuthorityBroker,
  createWorkspaceContextProviderFromEnv,
  fetchVelaWorkspaceDirectory,
  resolveVelaWorkspaceHubEventsEndpoint,
  velaWorkspaceDirectoryIdentity,
  workspaceContextFromDirectoryItem,
} from './collab/vela-workspace-context.js';
import { verifyWorkspaceRequestContext } from './collab/request-workspace-context.js';
import {
  createWorkspaceBillingRuntimeCoordinator,
  shouldEmitWorkspaceBillingRuntimeNudge,
  WorkspaceBillingAccessRevokedError,
} from './collab/workspace-billing-runtime.js';
import {
  AUTHORITATIVE_PROJECT_PRESENCE_CAPABILITY,
  startHubEventsSubscriber,
  WORKSPACE_DIRECTORY_EVENTS_CAPABILITY,
} from './collab/hub-events-subscriber.js';
import {
  createWorkspaceAuthorityHealthCoordinator,
  resolveWorkspaceAuthorityCacheMode,
} from './collab/workspace-authority-health.js';
import {
  recordWorkspaceAuthorityDecision,
  recordWorkspaceAuthorityInvalidation,
  recordWorkspaceAuthorityRealtimeTransition,
  recordWorkspaceAuthorityRevocationClear,
  recordWorkspaceAuthoritySuppressedRequest,
} from './metrics/workspace-authority.js';
import {
  createWorkspaceHubSubscriptionManager,
  type WorkspaceHubSubscriptionManager,
} from './collab/workspace-hub-subscriptions.js';
import {
  activeTeamWorkspaceIdentity,
  createProactiveContentPull,
  type ProactiveContentPullTarget,
} from './collab/proactive-content-pull.js';
import {
  backgroundPullMaxEntriesFromEnv,
  createBackgroundPullSizeGuard,
} from './collab/background-pull-size-guard.js';
import {
  inspectAuthorizedTeamProjectPull,
} from './collab/authorized-team-project-pull.js';
import { createProjectContentTransferStateStore } from './collab/project-content-transfer-state.js';
import {
  emitSharedProjectPullTiming,
  sharedProjectPullProfileEnabled,
} from './collab/pull-profile.js';
import { createSyncDigestReader } from './collab/sync-digest.js';
import {
  createCollabSyncSnapshotStore,
  parseMemberDirectorySnapshot,
  parseTeamProjectSnapshot,
} from './collab/sync-snapshot-store.js';
import { createPersistentSyncCache } from './collab/persistent-sync-cache.js';
import { createSwrCache } from './collab/swr-cache.js';
import {
  COLLAB_VELA_FANOUT_CONCURRENCY,
  ConcurrencyGate,
} from './collab/concurrency-gate.js';
import {
  createTeamResourceListCache,
  invalidateTeamResourceListingCaches,
} from './collab/team-resource-list-cache.js';
import { createVelaResourcePullBatcher } from './collab/vela-cli-resource-pull-batcher.js';
import {
  createRememberedTeamResourceScopes,
  type RememberedTeamResourceScopeLease,
} from './collab/remembered-team-resource-scopes.js';
import {
  fetchBillingCheckoutUrl,
  fetchVelaBillingCatalog,
  fetchVelaBillingSummary,
  fetchVelaWorkspaceBillingProjection,
  isVelaWorkspaceAuthorizationError,
} from './integrations/vela-billing.js';
import { createAccountBillingSummaryCache } from './collab/account-billing-summary-cache.js';
import { createEventRefreshCoordinator } from './collab/event-refresh-coordinator.js';
import { createWorkspaceExactAuthorityCache } from './collab/workspace-exact-authority-cache.js';
import { createCollabPublishWatcher } from './collab/collab-publish-watcher.js';
import {
  isUnmaterializedSharedPlaceholder,
  SHARED_PROJECT_PLACEHOLDER_METADATA_KEY,
} from './collab/shared-project-placeholder.js';
import { recoverPersistedTeamShareOwnership } from './collab/persisted-team-share.js';
import {
  resolveProjectPullTransferDir,
  resolveProjectShareDir,
} from './collab/project-share-dir.js';
import { ensureProjectVueClassificationBeforePublication } from './collab/vue-publication-gate.js';
import { hasProjectContent } from './collab/project-content-probe.js';
import { createTeamProjectsLister } from './collab/team-projects.js';
import {
  createTeamResourceShareService,
  teamResourceRequestScopeFromContext,
  teamResourceRequestScopeForWorkspaceId,
  type TeamResourceRequestScope,
  type TeamResourceShareRecord,
  type TeamResourceSharedReadOptions,
  type TeamResourceShareService,
} from './collab/team-resource-share.js';
import {
  materializeWorkspaceScopedTeamResource,
  readTeamResourceMaterialization,
  teamResourceMaterializationDir,
  teamResourceSourceKey,
  teamResourceWorkspaceRoot,
} from './collab/team-resource-materialization.js';
import { createTeamResourceVersionStore } from './collab/team-resource-version-store.js';
import {
  contextToResourceHubPrincipal,
  type ResourceHubPrincipal,
} from './collab/resource-principal.js';
import { createCollabCloudClientFromEnv } from './integrations/collab-cloud.js';
import { createCollabCloudService } from './collab/collab-cloud-service.js';
import {
  commentRelayLocalBindingMatches,
  createCommentRelayOutboxStore,
} from './collab/comment-relay-outbox.js';
import { createWorkspaceInvalidationPoller } from './collab/workspace-invalidation-poller.js';
import { createWorkspaceExactContextCache } from './collab/workspace-exact-context-cache.js';
import {
  handleHubProjectMetadataChanged,
  handleHubTeamProjectsChanged,
  handlePolledWorkspaceInvalidation,
  reconcileWorkspaceProjectMetadataWithRemote,
  reconcileWorkspaceProjectsWithRemote,
  reconcilerRemoteTeamProjects,
  type LocalTeamProjectBinding,
  type WorkspaceProjectsReconcilerDeps,
} from './collab/workspace-projects-reconciler.js';
import {
  createWorkspaceTeamResourceEventCoordinator,
  reconcileWorkspaceResourcesWithRemote,
  type LocalTeamResourceBinding,
  type MaterializedTeamResourceRef,
  type WorkspaceTeamResourceRefreshReason,
} from './collab/workspace-resources-reconciler.js';
import { createVelaCliCollabClientFromEnv } from './collab/vela-cli-collab-client.js';
import {
  createScopedVelaTeamProjectCatalogClientCache,
  createVelaCliTeamProjectCatalogClientFromEnv,
  createVelaCliTeamProjectCatalogFromEnv,
} from './collab/vela-cli-team-projects.js';
import {
  createHdwHttpTeamProjectCatalogClientFromEnv,
  createHdwHttpTeamProjectCatalogFromEnv,
  shouldUseHdwHttpTeamProjectCatalog,
} from './collab/hdw-http-team-projects.js';
import { createHdwCloudClientFromEnv, HdwCloudError } from './integrations/hdw-cloud.js';
import {
  createMaasSkillhubClient,
  installMaasSkillLocally,
  maasSkillLocalId,
  MAAS_SKILLHUB_PROVIDER,
} from './integrations/maas-skillhub.js';
import { createTeamProjectsChangeEmitter } from './collab/team-projects-change-emitter.js';
import { registerTelemetryRoutes } from './routes/telemetry.js';
import {
  assembleExample,
  registerAtomRoutes,
  registerStaticResourceRoutes,
} from './routes/static-resource.js';
import { registerRoutineRoutes, routineDbRowToContract } from './routes/routine.js';
import {
  bindProjectToPersistedAutomationWorkspace,
  normalizePersistedAutomationWorkspaceScope,
} from './automations/workspace-scope.js';
import { resolveAmrModelProbe } from './runtimes/amr-model-probe.js';
import { createPluginInstallationHelpers, normalizeProjectPluginFolderPath, resolveProjectChildDirectory } from './services/plugin-installation.js';
import { createPluginShareTaskStore } from './services/plugin-share-tasks.js';
import { getRouteRegistrationInventory, installRouteRegistrationGuard } from './route-registration-guard.js';
import { assertServerContextSatisfiesRoutes } from './route-context-contract.js';
import { configureConnectorCredentialStore, connectorService, FileConnectorCredentialStore } from './connectors/service.js';
import { composioConnectorProvider } from './connectors/composio.js';
import { configureComposioConfigStore } from './connectors/composio-config.js';
import {
  CHAT_TOOL_ENDPOINTS,
  CHAT_TOOL_OPERATIONS,
  PROJECT_EXPORT_TOOL_ENDPOINT,
  PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT,
  PROJECT_CONTEXT_TOOL_ENDPOINT,
  resolveChatToolTokenTtlMs,
  toolTokenRegistry,
} from './tool-tokens.js';
import {
  buildDeployFileSet,
  checkDeploymentUrl,
  CLOUDFLARE_PAGES_PROVIDER_ID,
  DeployError,
  deployToCloudflarePages,
  deployToVercel,
  isDeployProviderId,
  listCloudflarePagesZones,
  prepareDeployPreflight,
  publicDeployConfigForProvider,
  readDeployConfig,
  VERCEL_PROVIDER_ID,
  writeDeployConfig,
} from './deploy.js';
import {
  checkCloudflarePagesDeploymentLinks,
  cloudflarePagesDeploymentMetadata,
  cloudflarePagesProjectNameForDeploy,
  cloudflarePagesProjectNameFromDeployment,
  publicDeployment,
  publicDeployments,
} from './deploy/cloudflare-pages-helpers.js';
import {
  allowedBrowserPorts,
  configuredAllowedOrigins,
  isAllowedBrowserOrigin,
  isLocalSameOrigin,
  isZeroConfigClipperLibraryRequest,
  parseHostHeader,
} from './origin-validation.js';
import { registerLibraryRoutes } from './routes/library.js';
import { registerWorkspaceLibraryReferenceRoutes } from './routes/project/library-references.js';
import { registerLibraryRevisionDraftRoutes } from './routes/project/library-revision-draft.js';
import { registerProjectGitRoutes } from './routes/project/git.js';
import {
  libraryExtensionAllowedOrigins,
  seedLibraryExtensionOrigins,
} from './library-tokens.js';
import { listLibraryTokenOrigins } from './library-store.js';
import {
  API_TOKEN_BASIC_CHALLENGE,
  apiTokenAuthorizationMatches,
  apiTokenFromEnv,
  isApiAuthDisabled,
} from './api-token-auth.js';
import { createOpenDesignPublicMetadataService } from './services/open-design-public-metadata.js';
import { createWhatsNewService } from './services/whats-new.js';
import { execCommandViaLoginShell } from './services/login-shell.js';
import {
  OFFICIAL_MARKETPLACE_ID,
  createMarketplaceSeedHelpers,
} from './plugins/marketplace-seed.js';
import {
  PLUGIN_SHARE_ACTION_LABELS,
  USER_PLUGIN_SOURCE_KINDS,
  copyPluginFolderForProjectContext,
  detectSkillPluginCandidateOnRunSuccess,
  githubRepoNameFromPluginName,
  hasGeneratedPluginArtifacts,
  isPluginAuthoringRun,
  normalizePluginShareAction,
  reconcileAssistantMessageOnRunEnd,
  renderPluginBriefTemplate,
  renderPluginSharePrompt,
} from './plugins/share-helpers.js';
import { sanitizeArchiveFilename } from './projects/archive-filename.js';
import {
  isLoopbackHostname,
  isLoopbackPeerAddress,
  requireLocalDaemonRequest,
} from './http/local-daemon-request.js';
import { bearerTokenFromRequest, createToolRequestAuth } from './http/tool-request-auth.js';
import { createSkillServerServices } from './skills/server-services.js';
import type { DesktopExportArtifactInput, DesktopExportArtifactResult, DesktopExportPdfInput, DesktopExportPdfResult, DesktopRenderSlidesInput, DesktopRenderSlidesResult } from '@open-design/sidecar-proto';
import type { CollabCloudMemberDirectoryEntry, TeamProject, WorkspaceCollabContext, WorkspaceDirectoryItem } from '@open-design/contracts';
import type { VelaTeamProjectRecord } from './integrations/vela-team-projects.js';
import type { UserDesignSystemInput } from './design-systems/index.js';
export {
resolveDaemonCliPath,
resolveDaemonPluginPreviewsDir,
resolveDaemonResourceRoot,
resolveDataDir
} from './daemon-paths.js';
export {
createCompatApiError,
createCompatApiErrorResponse
} from './http/api-errors.js';
export {
composeChatAgentTextPayload,
composeLiveInstructionPrompt,describeStablePromptCache,
designSystemIdFromPluginSnapshot,excludeAcpImagePathsAlreadyDeliveredAsResources,formatDesignFilesWorkspaceHint,
formatProjectAttachmentHint,
normalizeCommentAttachments,
renderCommentAttachmentHint,
resolveChatExtraAllowedDirs,resolveEffectiveDesignSystemSelection,
resolveResearchCommandContract,
resolveSkillInstallContract,
resolveSafeProjectAttachments,
resolveSafePromptImagePaths,selectPromptImagePaths
} from './runtimes/chat-prompt-inputs.js';
export {
renderRunContextPrompt,
renderSelectedMcpRunContextPrompt
} from './runtimes/chat-run-context.js';
export {
applyClaudeStreamJsonRunBookkeeping,
assertValidRuntimeDefFirstOutputTimeoutMs,
assertValidRuntimeDefInactivityTimeoutMs,
bufferedAntigravityGeminiFirstTokenAt,
classifyChatRunCloseStatus,
looksLikeGeminiJsonEventStream,
resolveAcpStageTimeoutMs,
resolveActiveInactivityTimeoutMs,
resolveChatRunArtifactQuietPeriodMs,
resolveChatRunFirstOutputTimeoutMs,
resolveChatRunInactivityTimeoutMs,
runtimeEmissionCountsAsAgentProgress
} from './runtimes/chat-run-lifecycle.js';
export {
daemonAgentPayloadToPersistedAgentEvent,
persistRunEventToAssistantMessage,
pinAssistantMessageOnRunCreate
} from './runtimes/chat-run-messages.js';
export {
resolveRunProjectKindForAnalytics as __forTestResolveRunProjectKindForAnalytics,
retryFinalResultForRunStatus as __forTestRetryFinalResultForRunStatus,
runRetryEventsForAnalytics as __forTestRunRetryEventsForAnalytics,
scanRunEventsForFinishedProps as __forTestScanRunEventsForFinishedProps,
scanRunEventsForRetrySideEffects as __forTestScanRunEventsForRetrySideEffects
} from './runtimes/run-lifecycle-analytics.js';
export {
isStaticSpaFallbackRequest,
resolveStaticSpaFallbackPath
} from './static-spa.js';

export { resolveProjectRoot };
export {
isDesktopAuthGateActive,
isDesktopAuthRegistered,
resetDesktopAuthForTests,
setDesktopAuthSecret,
signDesktopImportToken,
verifyDesktopImportToken
} from './desktop-auth.js';
export { rewriteSkillAssetUrls } from './routes/static-resource.js';

/** @typedef {import('@open-design/contracts').ApiErrorCode} ApiErrorCode */
/** @typedef {import('@open-design/contracts').ApiError} ApiError */
/** @typedef {import('@open-design/contracts').ApiErrorResponse} ApiErrorResponse */
/** @typedef {import('@open-design/contracts').ChatRequest} ChatRequest */
/** @typedef {import('@open-design/contracts').ChatSseEvent} ChatSseEvent */
/** @typedef {import('@open-design/contracts').ProxyStreamRequest} ProxyStreamRequest */
/** @typedef {import('@open-design/contracts').ProxySseEvent} ProxySseEvent */
/** @typedef {import('@open-design/contracts').ProjectConversationCreatedSsePayload} ProjectConversationCreatedSsePayload */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = resolveProjectRoot(__dirname);
const RESOURCE_ROOT_ENV = 'OD_RESOURCE_ROOT';

const DAEMON_RESOURCE_ROOT = resolveDaemonResourceRoot({
  safeBases: [
    PROJECT_ROOT,
    resolveProcessResourcesPath(),
    process.env.OD_INSTALLATION_DIR,
  ],
});
// Built web app lives in `out/` — that's where Next.js writes the static
// export configured in next.config.ts. The folder name used to be `dist/`
// when this project shipped with Vite; the daemon serves whatever the
// frontend toolchain emits, no further config needed.
const STATIC_DIR = path.join(PROJECT_ROOT, 'apps', 'web', 'out');
// Baked plugin preview clips (scripts/bake-plugin-previews.mjs). Served at
// PLUGIN_PREVIEWS_ROUTE; their manifest rewrites html plugins' previews to a
// cheap poster + hover-play video in the home gallery.
const PLUGIN_PREVIEWS_DIR = resolveDaemonPluginPreviewsDir({
  resourceRoot: DAEMON_RESOURCE_ROOT,
  projectRoot: PROJECT_ROOT,
});
const OD_BIN = resolveDaemonCliPath();
export { resolveOpenDesignNodeBin };

const OD_NODE_BIN = resolveOpenDesignNodeBin({ resourceRoot: DAEMON_RESOURCE_ROOT });
const SKILLS_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'skills',
  path.join(PROJECT_ROOT, 'skills'),
);
const DESIGN_SYSTEMS_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'design-systems',
  path.join(PROJECT_ROOT, 'design-systems'),
);
// Renderable templates pulled out of `skills/` by the skills/design-templates
// split (PR #955) so the EntryView Templates tab gets the large rendering
// catalogue and Settings → Skills only carries functional skills the agent
// invokes mid-task. See specs/current/skills-and-design-templates.md.
const DESIGN_TEMPLATES_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'design-templates',
  path.join(PROJECT_ROOT, 'design-templates'),
);
const CRAFT_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'craft',
  path.join(PROJECT_ROOT, 'craft'),
);
// User-installed skills live under the runtime data dir
// so they respect OD_DATA_DIR overrides (test isolation, packaged runs).
// Defined after RUNTIME_DATA_DIR is resolved below.
const FRAMES_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'frames',
  path.join(PROJECT_ROOT, 'assets', 'frames'),
);
const PROMPT_TEMPLATES_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'prompt-templates',
  path.join(PROJECT_ROOT, 'prompt-templates'),
);
const BUNDLED_PLUGINS_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  path.join('plugins', '_official'),
  defaultBundledRoot(PROJECT_ROOT),
);
const PLUGIN_REGISTRY_DIR = resolveDaemonResourceDir(
  DAEMON_RESOURCE_ROOT,
  'plugins/registry',
  path.join(PROJECT_ROOT, 'plugins', 'registry'),
);
const {
  bundledPluginRegistrySource,
  createMarketplaceFetcher,
  defaultMarketplaceSeedConfig,
  marketplaceSeedManifestText,
} = createMarketplaceSeedHelpers({
  bundledPluginsDir: BUNDLED_PLUGINS_DIR,
  projectRoot: PROJECT_ROOT,
  pluginRegistryDir: PLUGIN_REGISTRY_DIR,
  marketplaceManifestUrlForRegistry,
  marketplaceRegistryIdFromUrl,
  getDataDir: () => RUNTIME_DATA_DIR,
});

const SANDBOX_MODE_ENABLED = isSandboxModeEnabled(process.env);
const RUNTIME_DATA_DIR = resolveDataDir(process.env.OD_DATA_DIR, PROJECT_ROOT, {
  requireExplicit: SANDBOX_MODE_ENABLED,
});
configureHdwSession(() => readSsoConfigFile(RUNTIME_DATA_DIR));
const codexModelCatalog = new CodexModelCatalog(RUNTIME_DATA_DIR);
const SANDBOX_RUNTIME = resolveSandboxRuntimeConfig(SANDBOX_MODE_ENABLED, RUNTIME_DATA_DIR);
ensureSandboxRuntimeDirs(SANDBOX_RUNTIME);
 setRuntimeDataDir(RUNTIME_DATA_DIR);
 // Ensure the shared space team exists in the HDW database on startup.
 // Best-effort warmup. Permission checks require a later successful read.
 fetchSharedSpaceInfo(RUNTIME_DATA_DIR).catch(() => {});
 const PLUGIN_LOCKFILE_PATH = path.join(RUNTIME_DATA_DIR, 'od-plugin-lock.json');
// Canonical (realpath-resolved) form of RUNTIME_DATA_DIR for the few callers
// that compare it against a user-supplied realpath() result. On macOS, /var
// is a symlink to /private/var, so an import realpath lands in /private/var
// and would never start-with the raw RUNTIME_DATA_DIR. Keep RUNTIME_DATA_DIR
// itself as the stable, user-shaped path so OD_DATA_DIR resolution stays
// predictable; only this canonical alias is used for symlink-aware checks.
const RUNTIME_DATA_DIR_CANONICAL = (() => {
  try {
    return fs.realpathSync(RUNTIME_DATA_DIR);
  } catch {
    return RUNTIME_DATA_DIR;
  }
})();
const GIT_PLATFORM_OUTPUT_ROOTS = gitPlatformDataRoots(RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR);
// One-shot legacy data migration. When OD_LEGACY_DATA_DIR is set and the
// new data root is fresh (no app.sqlite), copy the 0.3.x .od/ payload
// across before SQLite opens. Synchronous on purpose: openDatabase below
// would race an async copy. See apps/daemon/src/legacy-data-migrator.ts
// and https://github.com/nexu-io/open-design/issues/710.
migrateLegacyDataDirSync({
  legacyDir: process.env.OD_LEGACY_DATA_DIR,
  dataDir: RUNTIME_DATA_DIR,
});
const ARTIFACTS_DIR = path.join(RUNTIME_DATA_DIR, 'artifacts');
// Critique Theater artifacts intentionally live outside the static
// `/artifacts` tree. The per-run artifact endpoint is the sanctioned
// read path so project-membership, size, and CSP guards cannot be bypassed.
const CRITIQUE_ARTIFACTS_DIR = path.join(RUNTIME_DATA_DIR, 'critique-artifacts');
const PROJECTS_DIR = path.join(RUNTIME_DATA_DIR, 'projects');
const pendingProjectGitWorktreeActivations = new Map<string, Promise<ProjectMetadata | null>>();
const USER_SKILLS_DIR = path.join(RUNTIME_DATA_DIR, 'skills');
const USER_DESIGN_SYSTEMS_DIR = path.join(RUNTIME_DATA_DIR, 'design-systems');
// Brand metadata (brand.json + meta.json per brand) lives here; each brand
// also registers a `user:<id>` design system under USER_DESIGN_SYSTEMS_DIR.
const BRANDS_DIR = path.join(RUNTIME_DATA_DIR, 'brands');
const PLUGIN_REGISTRY_ROOTS = registryRootsForDataDir(RUNTIME_DATA_DIR);
// Disk cache + same-origin proxy for external preview media (cross-border CDN
// images/videos referenced by plugin example.html). See plugin-asset-cache.ts.
const pluginAssetCache = createPluginAssetCache({
  cacheDir: path.join(RUNTIME_DATA_DIR, 'plugin-asset-cache'),
});
// User-imported design templates mirror USER_SKILLS_DIR but are scanned
// against DESIGN_TEMPLATES_DIR rather than SKILLS_DIR so the EntryView
// Templates surface and the Settings → Skills surface stay decoupled.
const USER_DESIGN_TEMPLATES_DIR = path.join(RUNTIME_DATA_DIR, 'design-templates');
// Multi-root tuples used everywhere the daemon resolves a skill / template
// id without knowing which surface it came from. SKILL_ROOTS drives
// Settings → Skills; DESIGN_TEMPLATE_ROOTS drives the EntryView Templates
// gallery; ALL_SKILL_LIKE_ROOTS spans both for chat run system-prompt
// composition and the orbit template resolver, where stored project ids
// can resolve to either root after the split.
const SKILL_ROOTS = [USER_SKILLS_DIR, SKILLS_DIR];
const DESIGN_TEMPLATE_ROOTS = [USER_DESIGN_TEMPLATES_DIR, DESIGN_TEMPLATES_DIR];
const ALL_SKILL_LIKE_ROOTS = [
  USER_SKILLS_DIR,
  USER_DESIGN_TEMPLATES_DIR,
  SKILLS_DIR,
  DESIGN_TEMPLATES_DIR,
];
// Global OD Library data root — owned, content-addressed assets captured by
// the clipper / `od library import`. Derived from RUNTIME_DATA_DIR per the
// daemon data directory contract.
const LIBRARY_DIR = path.join(RUNTIME_DATA_DIR, 'library');
fs.mkdirSync(PROJECTS_DIR, { recursive: true });
for (const dir of [USER_SKILLS_DIR, USER_DESIGN_TEMPLATES_DIR, PLUGIN_REGISTRY_ROOTS.userPluginsRoot, LIBRARY_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}
fs.mkdirSync(CRITIQUE_ARTIFACTS_DIR, { recursive: true });
const orbitService = new OrbitService(RUNTIME_DATA_DIR);

let routineService = null;

// In-memory OAuth state cache. Lives for the daemon process's lifetime.
// Maps the OAuth `state` parameter we generated in /api/mcp/oauth/start
// to the verifier + endpoint info needed to finish the exchange when the
// browser hits /api/mcp/oauth/callback.
const mcpPendingAuth = new PendingAuthCache();

/**
 * Resolve the daemon's public base URL — the origin the user's browser
 * (or the OAuth provider) reaches us at. Order of precedence:
 *
 *   1. `OD_PUBLIC_BASE_URL` env var. Cloud and packaged-electron deployments
 *      set this to the externally-routable URL (e.g. `https://app.example.com`).
 *   2. `req.protocol://req.get('host')` from the inbound request. Works in
 *      local dev and most reverse-proxy setups (Express respects
 *      `trust proxy` so X-Forwarded-* headers are honored).
 *
 * The OAuth callback URI is derived from this — it MUST be reachable from
 * the user's browser, otherwise the redirect after auth lands on
 * ERR_CONNECTION_REFUSED. Misconfiguration is loud: the OAuth provider
 * will reject `redirect_uri` mismatches.
 */
function getPublicBaseUrl(req) {
  const env = process.env.OD_PUBLIC_BASE_URL;
  if (env && /^https?:\/\//i.test(env)) {
    return env.replace(/\/+$/u, '');
  }
  const proto = req.protocol || 'http';
  const host = req.get('host');
  if (!host) return `http://localhost:${process.env.OD_PORT ?? '7456'}`;
  return `${proto}://${host}`;
}

function mcpOAuthCallbackUrl(req) {
  return `${getPublicBaseUrl(req)}/api/mcp/oauth/callback`;
}

const activeChatAgentEventSinks = new Map();
const activeProjectEventSinks = new Map();
// Collab realtime hop-2: subscribers to the WORKSPACE-scoped invalidation SSE
// (`GET /api/workspace/events`). Every connection is freshly verified for an
// exact Workspace/member pair; sinks are partitioned by Workspace so one
// daemon can safely serve tabs viewing A and B concurrently. Delivery is
// workspace-wide within a partition because roster/catalog/context/team
// billing invalidations legitimately affect every member of that Workspace.
const workspaceEventSinks =
  new Map<string, Set<(payload: unknown) => void>>();
// Per-chat-run handles, keyed by runId. Lets non-stream side effects
// (live-artifact create, project events) reach back into the chat
// run's local state — currently used by the artifact quiet-period
// shortcut (#1451) so a successful artifact registration can shorten
// the inactivity watchdog without the chat path having to poll a
// store.
const activeChatRunHandles = new Map();

function emitChatAgentEvent(runId, payload) {
  const sink = activeChatAgentEventSinks.get(runId);
  if (!sink) return false;
  return sink(payload);
}

// Exported for tests covering the artifact quiet-period plumbing
// (#1451). The chat run path is a deep closure inside startServer, so
// pin the hook contract at the emit/handle boundary instead of
// driving a full fake-agent e2e for every invariant.
export const __forTestChatRunHandles = activeChatRunHandles;

export function __forTestEmitLiveArtifactEvent(
  grant: { runId?: string; projectId?: string },
  action: 'created' | 'updated' | 'deleted',
  artifact: { id: string; projectId?: string; title?: string; refreshStatus?: string },
) {
  return emitLiveArtifactEvent(grant, action, artifact);
}

function emitLiveArtifactEvent(grant, action, artifact) {
  if (!artifact?.id) return false;
  const payload = {
    type: 'live_artifact',
    action,
    projectId: artifact.projectId ?? grant.projectId,
    artifactId: artifact.id,
    title: artifact.title ?? artifact.id,
    refreshStatus: artifact.refreshStatus,
  };
  let emitted = emitProjectEvent(payload.projectId, payload);
  if (grant?.runId) emitted = emitChatAgentEvent(grant.runId, payload) || emitted;
  // After the deliverable exists, switch the chat run into a shorter
  // "quiet period" watchdog: agents sometimes keep their child process
  // alive after a successful artifact write (post-write reasoning, log
  // flushes, claude-code stream-json's idle stdin) and the 10-minute
  // default leaves the UI parked on Working until the watchdog fires
  // an unrelated "stalled" error. See #1451.
  if (action === 'created' && grant?.runId) {
    const handle = activeChatRunHandles.get(grant.runId);
    if (handle?.noteArtifactRegistered) {
      try { handle.noteArtifactRegistered(); } catch {}
    }
  }
  return emitted;
}

function emitLiveArtifactRefreshEvent(grant, payload) {
  if (!payload?.artifactId) return false;
  const event = {
    type: 'live_artifact_refresh',
    projectId: grant.projectId,
    ...payload,
  };
  let emitted = emitProjectEvent(grant.projectId, event);
  if (grant?.runId) emitted = emitChatAgentEvent(grant.runId, event) || emitted;
  return emitted;
}

// Broadcast an event to every SSE subscriber currently watching the given
// project's `/api/projects/:id/events` stream. The payload's `type` field
// becomes the SSE event name (see routes/project/index.ts). Used for live-artifact
// events and `conversation-created` events emitted by routine runs (#1361).
function emitProjectEvent(projectId, payload) {
  const sinks = activeProjectEventSinks.get(projectId);
  if (!sinks || sinks.size === 0) return false;
  for (const sink of Array.from(sinks)) {
    try {
      sink(payload);
    } catch {
      sinks.delete(sink);
    }
  }
  if (sinks.size === 0) activeProjectEventSinks.delete(projectId);
  return true;
}

// Broadcast a thin WORKSPACE-scoped invalidation only to the verified sink
// partition for `workspaceId`. There is deliberately no account-wide fallback:
// every producer below is attached to an explicit hub/poller/billing/project
// scope, and broad delivery would reveal cross-workspace activity timing.
function emitWorkspaceEvent(
  workspaceId: string,
  payload: { type: string; at?: number },
): boolean {
  return emitWorkspaceEventToScope(
    workspaceEventSinks,
    workspaceId,
    payload,
  );
}

function emitWorkspaceDirectoryChanged(): boolean {
  return emitWorkspaceEventToAllScopes(workspaceEventSinks, {
    type: 'workspace-directory-changed',
    at: Date.now(),
  });
}

function hubEventRefreshToken(event: {
  type?: string;
  revision?: string;
  revisionClock?: { epoch: string; counter: string };
  workspaceMemberId?: string;
  memberId?: string;
  projectId?: string;
  resourceId?: string;
  seq?: number;
  version?: number;
  at?: string;
}): string | undefined {
  const scope = [
    event.type ?? '',
    event.workspaceMemberId ?? '',
    event.memberId ?? '',
    event.projectId ?? '',
    event.resourceId ?? '',
  ].join(':');
  if (event.revisionClock) {
    return `${scope}:clock:${event.revisionClock.epoch}:${event.revisionClock.counter}`;
  }
  if (event.revision) return `${scope}:revision:${event.revision}`;
  if (event.seq != null) return `${scope}:seq:${event.seq}`;
  if (event.version != null) return `${scope}:version:${event.version}`;
  if (event.at) return `${scope}:at:${event.at}`;
  return undefined;
}

function accountBillingInvalidationToken(event: {
  type: 'billing-changed' | 'billing-subscription-changed' | 'wallet-balance-changed';
  revision?: string;
  revisionClock?: { epoch: string; counter: string };
  at?: string;
}): string | undefined {
  let revision: string | undefined;
  if (event.revisionClock) {
    revision = `clock:${event.revisionClock.epoch}:${event.revisionClock.counter}`;
  } else if (event.revision) {
    revision = `revision:${event.revision}`;
  } else if (event.at) {
    revision = `at:${event.at}`;
  }
  if (!revision) return undefined;
  // Current Vela producers emit a subscription mutation under both names.
  // Wallet clocks are independent and therefore need a separate domain.
  const domain = event.type === 'wallet-balance-changed' ? 'wallet' : 'billing';
  return `${domain}:${revision}`;
}

/**
 * Hub → daemon handling for the `workspace-context-changed` event (see
 * `startHubEventsSubscriber`'s `onEvent` below). Vela sends this same event
 * both for directory changes and membership changes (e.g. removal from a
 * team). Besides forwarding the thin signal to the web, this kicks one
 * immediate background reconciliation cycle. Request mutations independently
 * perform fresh exact-scope authority checks and do not depend on this poll.
 *
 * Extracted as its own named, exported step (rather than inlined in the
 * switch) so this invariant is directly unit-testable without standing up a
 * real hub connection.
 */
export function handleHubWorkspaceContextChanged(
  workspaceId: string,
  pollWorkspaceInvalidation: () => Promise<void>,
  invalidateWorkspaceDirectory: () => void = () => undefined,
): Promise<void> {
  // Retire the settled authority generation before either the web or the
  // daemon can start a refresh. A directory request that began before this
  // event is allowed to finish for its original caller, but the broker will
  // not let it repopulate the post-event generation.
  invalidateWorkspaceDirectory();
  emitWorkspaceEvent(
    workspaceId,
    { type: 'workspace-context-changed', at: Date.now() },
  );
  return pollWorkspaceInvalidation().catch(() => undefined);
}

/** Terminal counterpart to workspace-context-changed. Vela has already
 * re-derived the stream principal and is closing the connection, so local
 * directory and billing projections must be retired synchronously before any
 * reconciliation I/O starts. */
export function handleHubWorkspaceAccessRevoked(
  workspaceId: string,
  pollWorkspaceInvalidation: () => Promise<void>,
  invalidateWorkspaceDirectory: () => void,
  revokeWorkspaceBilling: (workspaceId: string) => void,
): void {
  invalidateWorkspaceDirectory();
  revokeWorkspaceBilling(workspaceId);
  emitWorkspaceEvent(
    workspaceId,
    { type: 'workspace-context-changed', at: Date.now() },
  );
  void pollWorkspaceInvalidation().catch(() => undefined);
}

/**
 * A verified hub connection is itself a freshness boundary, including the
 * daemon's very first connection. Published content and billing may already
 * have changed before the subscriber came online, so both scopes catch up
 * immediately instead of waiting for a later reconnect or poll tick.
 */
export function handleHubVerifiedConnection(
  workspaceId: string | undefined,
  catchUpPublishedHeads: (workspaceId: string) => Promise<void>,
  catchUpWorkspaceBilling: (workspaceId: string) => void,
): void {
  if (!workspaceId) return;
  void catchUpPublishedHeads(workspaceId).catch(() => undefined);
  catchUpWorkspaceBilling(workspaceId);
}

// Windows ENAMETOOLONG mitigation constants
const CMD_BAT_RE = /\.(cmd|bat)$/i;
const PROMPT_TEMP_FILE = () =>
  '.od-prompt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.md';
const promptFileBootstrap = (fp) =>
  `Your full instructions are stored in the file: ${fp.replace(/\\/g, '/')}. ` +
  'Open that file first and follow every instruction in it exactly — ' +
  'it contains the system prompt, design system, skill workflow, and user request. ' +
  'Do not begin your response until you have read the entire file.';

// Load Critique Theater config once at startup so a bad OD_CRITIQUE_* value
// surfaces immediately as a boot-time RangeError instead of silently at
// run time. Default: enabled=false (M0 dark launch).
const critiqueCfg = loadCritiqueConfigFromEnv();
// Per-run baselines of the project's artifact files, captured before the agent
// runs and diffed at run-finish to derive `artifact_count` agent-agnostically
// (see `run-artifact-fs.ts`). Keyed by run id because the run-start scope and
// the run-finished analytics scope are different closures. The registry also
// flags runs that overlapped another run in the same cwd as `contended`; those
// must not trust the whole-tree diff (it would cross-attribute writes) and fall
// back to the per-run tool-stream count.
const runArtifactBaselines = createRunArtifactBaselines();
const linkedFileBaselines = createRunArtifactBaselines(2000, (a, b) =>
  a === b || isInsideDirectory(a, b) || isInsideDirectory(b, a),
);
// Tracks adapter streamFormat values that have already received a one-time
// warning explaining why the Critique Theater orchestrator was bypassed.
// Adapter denylist for orchestrator routing is implicit: anything that is
// not the 'plain' streamFormat falls through to legacy single-pass.
const critiqueWarnedAdapters = new Set<string>();

// In-process registry of in-flight critique runs so the interrupt endpoint
// can cascade an AbortController to the matching orchestrator invocation.
// Created once per process; not persisted across daemon restarts.
const critiqueRunRegistry = createRunRegistry();
export const SSE_KEEPALIVE_INTERVAL_MS = 25_000;

export function createAgentRuntimeEnv(
  baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined>,
  daemonUrl: string,
  toolTokenGrant: { token?: string } | null = null,
  nodeBin: string = OD_NODE_BIN,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = applySandboxRuntimeEnv(
    {
      ...baseEnv,
      OD_DATA_DIR: RUNTIME_DATA_DIR,
      OD_DAEMON_URL: daemonUrl,
      OD_NODE_BIN: nodeBin,
    },
    SANDBOX_RUNTIME,
  );
  // The daemon API token authorizes the whole non-loopback API surface. Agent
  // children receive only their run-scoped tool capability, never that broad
  // credential inherited from the daemon process (including Windows casing).
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'OD_API_TOKEN' || isRunToolTokenEnvKey(key)) delete env[key];
  }
  // A GUI-launched daemon can inherit a broken PATHEXT such as `.CPL` (issue
  // #6934). Nested native commands then lose stdout/stderr or fail with
  // ERROR_NO_DATA. On Windows, recover a usable executable-extension list while
  // preserving an already-valid value and the inherited key casing.
  if (process.platform === 'win32') {
    const pathextKey =
      Object.keys(env).find((key) => key.toLowerCase() === 'pathext') ?? 'PATHEXT';
    const pathextValue = typeof env[pathextKey] === 'string' ? (env[pathextKey] as string) : '';
    if (!/\.exe/i.test(pathextValue)) {
      env[pathextKey] = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';
    }
  }
  const sidecarIpcPath = baseEnv[SIDECAR_ENV.IPC_PATH];
  if (typeof sidecarIpcPath === 'string' && sidecarIpcPath.length > 0) {
    env[SIDECAR_ENV.IPC_PATH] = sidecarIpcPath;
  }
  if (SANDBOX_RUNTIME.enabled) {
    const noProxy = mergeNoProxyWithLoopbackDefaults(env.NO_PROXY ?? env.no_proxy);
    if (noProxy) {
      env.NO_PROXY = noProxy;
      if (process.platform !== 'win32') env.no_proxy = noProxy;
    }
  }

  // Ensure the node binary directory is on PATH so agent sub-processes —
  // in particular npm .cmd shims on Windows that run `"node" script.js` —
  // can find the same node binary that runs the daemon even when the daemon
  // was launched with a full path to node and the directory was not on PATH.
  const nodeBinDir = path.dirname(nodeBin);
  if (nodeBinDir) {
    // On Windows, process.env spreads with the search path under 'Path' rather
    // than 'PATH'. Locate the key case-insensitively so we read and write the
    // same entry that child_process.spawn consults. If we blindly write a new
    // 'PATH' key alongside an existing 'Path', Node's case-insensitive env
    // de-duplication on Windows lets the new key win — dropping all inherited
    // directories (git, npm, agent shims, etc.) from the child's search path.
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const existingPath = typeof env[pathKey] === 'string' ? (env[pathKey] as string) : '';
    const parts = existingPath.split(path.delimiter).filter((p) => p.length > 0);
    const normalize = (p: string) => p.replace(/[/\\]+$/, '');
    const normalizedDir = normalize(nodeBinDir);
    const alreadyIncluded = parts.some((p) => {
      const n = normalize(p);
      return process.platform === 'win32'
        ? n.toLowerCase() === normalizedDir.toLowerCase()
        : n === normalizedDir;
    });
    if (!alreadyIncluded) {
      env[pathKey] = [nodeBinDir, ...parts].join(path.delimiter);
    }
  }

  if (toolTokenGrant?.token) {
    env.OD_TOOL_TOKEN = toolTokenGrant.token;
  }

  return env;
}

export function createAgentRuntimeToolPrompt(
  daemonUrl: string,
  toolTokenGrant: { token?: string } | null = null,
): string {
  const tokenLine = toolTokenGrant?.token
    ? '- Use the current Run token through project wrapper commands. The environment variable is `OD_TOOL_TOKEN` or `DSH_OD_TOOL_TOKEN` in a DeepSeek Harness tool shell. Do not print, persist, or override it.'
    : '- `OD_TOOL_TOKEN` is not available for this run, so `/api/tools/*` wrapper commands may be unavailable.';

  return [
    '## Runtime tool environment',
    '',
    `- Daemon URL: \`${daemonUrl}\` (also available as \`OD_DAEMON_URL\`).`,
    '- `OD_NODE_BIN` is the absolute path to the Node-compatible runtime that started the daemon; packaged desktop installs provide this even when the user has no system `node` on PATH.',
    '- `OD_BIN` is the absolute path to the HiDesign CLI script. On POSIX shells run wrappers with `"$OD_NODE_BIN" "$OD_BIN" tools ...`; do not call bare `od`, which may resolve to the system octal-dump command on Unix-like systems.',
    '- On PowerShell use `& $env:OD_NODE_BIN $env:OD_BIN tools ...`; on cmd.exe use `"%OD_NODE_BIN%" "%OD_BIN%" tools ...`.',
    tokenLine,
    '- Prefer project wrapper commands through `OD_NODE_BIN` + `OD_BIN` over raw HTTP. The wrappers read these environment values automatically.',
  ].join('\n');
}

export function createOpenDesignToolEnv({
  daemonUrl,
  projectDir,
  projectId,
  runId,
  processRoot,
}: {
  daemonUrl: string;
  projectDir?: string | null;
  projectId?: string | null;
  runId?: string | null;
  processRoot?: string | null;
}): NodeJS.ProcessEnv {
  const hasProcessRoot = Boolean(processRoot);
  return {
    OD_BIN,
    OD_DATA_DIR: RUNTIME_DATA_DIR,
    OD_NODE_BIN,
    OD_DAEMON_URL: daemonUrl,
    OD_PROCESS_DIR: projectDir && projectId && runId
      ? path.join(processRoot ?? taskProcessRoot(projectDir), taskProcessRelativeRoot(runId))
      : '',
    OD_PROCESS_RELATIVE_DIR: projectDir && projectId && runId && !hasProcessRoot
      ? taskProcessRelativeRoot(runId)
      : '',
    ...(typeof projectId === 'string' && projectId && projectDir
      ? {
          OD_PROJECT_ID: projectId,
          OD_PROJECT_DIR: projectDir,
        }
      : {}),
  };
}

export function createDaemonDataDirConfiguredAgentEnv(
  configuredAgentEnv: Record<string, string> = {},
): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(configuredAgentEnv).filter(([key]) => !isRunToolTokenEnvKey(key))),
    OD_DATA_DIR: RUNTIME_DATA_DIR,
  };
}

function isRunToolTokenEnvKey(key: string): boolean {
  const normalized = key.toUpperCase();
  return normalized === 'OD_TOOL_TOKEN' || normalized === 'DSH_OD_TOOL_TOKEN';
}

export function normalizeProjectDisplayStatus(status) {
  return status === 'starting' || status === 'queued' ? 'running' : status;
}

export function composeProjectDisplayStatus(
  baseStatus,
  awaitingInputProjects,
  projectId,
) {
  if (
    baseStatus.value === 'succeeded' &&
    awaitingInputProjects.has(projectId)
  ) {
    return { ...baseStatus, value: 'awaiting_input' };
  }
  return {
    ...baseStatus,
    value: normalizeProjectDisplayStatus(baseStatus.value),
  };
}

const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'canceled']);
const LANGFUSE_TERMINAL_FALLBACK_DELAY_MS = 15_000;

// Fold per-run work-completeness signals off the agent event stream (#1247 /
// #1060). Invoked for EVERY agent event via the single emitAgentEvent choke
// point, so it covers every runtime (Claude stream, qoder, pi-rpc, ACP, …), not
// just Claude:
//   - the most recent TodoWrite snapshot's `todos` become run.lastTodoSnapshot,
//     so finish() can judge whether declared work was left unfinished;
//   - a turn-terminal event cut off by max_tokens sets run.truncatedMidTurn, so
//     a truncated generation is flagged incomplete regardless of its todos.
// Never keys off a mid-turn `tool_use` pause — only turn_end / usage terminals.
function captureRunWorkCompletenessSignals(run, ev) {
  if (!run || !ev || typeof ev !== 'object') return;
  if (ev.type === 'tool_use' && isTodoWriteToolName(ev.name)) {
    const todos = todoItemsFromTodoWriteInput(ev.input);
    if (Array.isArray(todos)) run.lastTodoSnapshot = todos;
    return;
  }
  if ((ev.type === 'turn_end' || ev.type === 'usage') && stopReasonIsTruncation(ev.stopReason)) {
    run.truncatedMidTurn = true;
  }
}

function fileNameFromToolInputPath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\\/g, '/');
  return normalized.split('/').filter(Boolean).at(-1) ?? trimmed;
}

function filesystemWriteFileNamesFromRunEvents(events) {
  const names = [];
  const seen = new Set();
  for (const rec of Array.isArray(events) ? events : []) {
    const data = rec?.data;
    if (!data || typeof data !== 'object') continue;
    if (data.type !== 'tool_use' && data.type !== 'artifact') continue;

    const toolName = typeof data.name === 'string' ? data.name : '';
    const isFileTool =
      data.type === 'artifact' ||
      /^(Write|Edit|MultiEdit|write_file|edit_file|replace_file)$/i.test(toolName);
    if (!isFileTool) continue;

    const input = data.input && typeof data.input === 'object' ? data.input : {};
    const candidate =
      fileNameFromToolInputPath(input.file_path) ||
      fileNameFromToolInputPath(input.filePath) ||
      fileNameFromToolInputPath(input.path) ||
      fileNameFromToolInputPath(input.filename) ||
      fileNameFromToolInputPath(data.path) ||
      fileNameFromToolInputPath(data.filePath) ||
      fileNameFromToolInputPath(data.name);
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    names.push(candidate);
  }
  return names;
}

export function __forTestFilesystemWriteFileNamesFromRunEvents(events) {
  return filesystemWriteFileNamesFromRunEvents(events);
}

function filesystemEmptyAnswerFallbackText(fileNames) {
  if (!Array.isArray(fileNames) || fileNames.length === 0) {
    return 'Wrote project files.';
  }
  const shown = fileNames.slice(0, 3);
  if (fileNames.length === 1) {
    return `Wrote ${shown[0]}.`;
  }
  if (fileNames.length <= 3) {
    const last = shown.at(-1);
    const first = shown.slice(0, -1).join(', ');
    return `Wrote ${first} and ${last}.`;
  }
  return `Wrote ${shown.join(', ')}, and ${fileNames.length} files total.`;
}

export function __forTestFilesystemEmptyAnswerFallbackText(fileNames) {
  return filesystemEmptyAnswerFallbackText(fileNames);
}


export function shouldReportRunCompletedFromMessage(saved, body = {}) {
  return Boolean(
    saved &&
      saved.runId &&
      typeof saved.runStatus === 'string' &&
      TERMINAL_RUN_STATUSES.has(saved.runStatus) &&
      body?.telemetryFinalized === true,
  );
}

export function telemetryPromptFromRunRequest(message, currentPrompt) {
  return typeof currentPrompt === 'string' ? currentPrompt : message;
}

// Aggressive OVERRIDE for weak / medium-strength plain agents (e.g.
// GPT-OSS-120B Medium, Gemini 3.5 Flash) that otherwise echo RULE 1's
// fenced form example back after the user has answered it. Strong models
// (Claude Sonnet 4.6, Gemini 3.1 Pro) already handle a shorter OVERRIDE;
// enumerating the anti-patterns is a no-op for them and a strong suppressor
// for the weaker ones. RULE 1 stays conditional: a genuinely new material
// blocker may still require a new, targeted form on any turn.
//
// Exported so tests pin both the trigger condition and the literal
// anti-patterns we ask the model to skip \u2014 silently weakening the
// list (e.g. dropping the markdown-fence ban) would reintroduce the
// form-echo regression on GPT-OSS / Gemini Flash.
export const FORM_ANSWERED_SYSTEM_OVERRIDE = `## OVERRIDE \u2014 submitted form answers are authoritative

The user already submitted their form answers (see # User request below).
Apply those answers. RULE 1 does not require another form merely because its
example appears in the system prompt.

Forbidden output for this turn:
- Re-emitting the answered \`discovery\` or \`task-type\` form, or asking again
  for information the submitted answers already provide.
- A markdown \`\`\`json fenced block echoing an answered form's schema or example.
- Form-asking prose that repeats the answered questions, such as
  "Got it \u2014 tell me the following" or
  "\u8bf7\u544a\u8bc9\u6211\u4ee5\u4e0b\u4fe1\u606f".
- Narrating fake system events such as "subagents stopped" or
  "server restart".

Required output for this turn:
- Open with a brief prose confirmation of what the brief is.
- Then apply RULE 2 as relevant and proceed to RULE 3 or the matching active
  workflow.
- Only if a new, materially blocking requirement remains unresolved may you
  emit one new targeted \`<question-form>\`; never repeat answered fields.

`;

// Smaller override for non-discovery / non-task-type form ids. These
// forms are not artifact-build transitions, so we only need to suppress
// the form re-ask without directing the model toward RULE 2 / RULE 3.
// Exported so tests can pin the literal content independently.
export const FORM_ANSWERED_GENERIC_OVERRIDE = `## OVERRIDE \u2014 submitted form answers are authoritative

The user already submitted their form answers (see # User request below).
Do not ask the same form again. Treat the submitted answers as the active
user instruction and respond accordingly. Ask again only if a new, materially
blocking requirement remains unresolved.

`;

function formAnswerTransitionForCurrentPrompt(currentPrompt) {
  if (typeof currentPrompt !== 'string') return null;
  const trimmed = currentPrompt.trim();
  if (!trimmed) return null;
  const match = FORM_ANSWERS_HEADER_RE.exec(trimmed);
  if (!match) return null;
  const rawFormId = (match[1] || 'form').trim() || 'form';
  const formId = rawFormId.replace(/[^\w.-]/g, '') || 'form';
  const lines = [
    '## Latest user turn - form answers submitted',
    trimmed,
    '',
    // Keep the wording in lock-step with main — the stronger answered-form
    // dedupe now lives in the system-prompt
    // `FORM_ANSWERED_SYSTEM_OVERRIDE` block, which every plain /
    // stream-json adapter sees. Diverging the
    // user-request transition string here breaks `chat-route.test
    // marks submitted discovery form answers ...` which asserts on
    // the exact main wording.
    `The user has answered the ${formId} form. Do not re-emit the answered form or repeat fields it already answered.`,
  ];
  if (formId.toLowerCase() === 'discovery' || formId.toLowerCase() === 'task-type') {
    lines.push(
      'Apply the submitted answers and continue with RULE 2 / RULE 3 or the matching active workflow. Only if a new, materially blocking requirement remains unresolved may you emit one targeted form; never repeat answered fields.',
    );
  } else {
    lines.push(
      'Treat these form answers as the active user turn instead of replaying the transcript as a fresh request.',
    );
  }
  return lines.join('\n');
}

export function composeChatUserRequestForAgent(
  message,
  currentPrompt,
  options: { skipTranscript?: boolean } = {},
) {
  // When the adapter resumes its own session, the
  // daemon-rendered `## user` / `## assistant` transcript is a duplicate
  // of what the upstream CLI already has in memory — and the embedded
  // copy carries the literal `<question-form>` markup the agent emitted
  // on turn 1, which the model then re-emits on turn 2. Send only the
  // latest user turn (`currentPrompt`) in that case; the external runtime's
  // native session memory provides the rest.
  const skip = options.skipTranscript === true;
  // Native-session clients normally provide `currentPrompt`, but headless
  // callers such as `od run start --message` only populate `message`. On a
  // resumed session that value is the latest turn, not a rendered transcript,
  // so dropping it would send the misleading empty-turn placeholder instead.
  const bodySource = skip
    ? (typeof currentPrompt === 'string' ? currentPrompt : message)
    : message;
  const body =
    typeof bodySource === 'string' && bodySource.trim()
      ? bodySource
      : '(No extra typed instruction.)';
  const transition = formAnswerTransitionForCurrentPrompt(currentPrompt);
  if (!transition) return body;
  if (skip) {
    // The transition block already embeds the trimmed `currentPrompt`
    // (the submitted form answers). On the resume path `body` IS
    // `currentPrompt`, so appending it would ship the answers twice
    // (issue #6239); the transition alone carries the whole turn.
    return transition;
  }
  return [
    transition,
    '## Full conversation transcript',
    body,
  ].join('\n\n');
}

export function createFinalizedMessageTelemetryReporter({
  design,
  db,
  dataDir,
  reportedRuns,
  taskObservationRollout,
  getAppVersion = () => null,
  report = reportRunCompletedFromDaemon,
}: {
  design: any;
  db: unknown;
  dataDir: string;
  reportedRuns: Set<string>;
  taskObservationRollout?: {
    modeForRun(runId: string): 'off' | 'observe' | 'send';
    representationForRun(runId: string):
      | 'single_run'
      | 'task_pending'
      | 'task_accepted'
      | 'task_not_expected';
    beginFinalizeForRun(runId: string): {
      durableTaskTruth: boolean;
      suppressSingleRun: boolean;
      completion: Promise<unknown>;
    };
    finalizeForRun(runId: string): Promise<unknown>;
  };
  getAppVersion?: () => any;
  report?: typeof reportRunCompletedFromDaemon;
}) {
  const appVersionForCapture = () => {
    const appVersion = getAppVersion();
    if (typeof appVersion === 'string') return appVersion;
    if (appVersion && typeof appVersion.version === 'string') return appVersion.version;
    if (typeof design?.getAppVersion === 'function') return design.getAppVersion();
    return 'unknown';
  };
  const captureResult = ({
    analyticsContext,
    conversationId,
    delivery,
    durationMs,
    projectId,
    reportResult,
    reportTrigger = 'final_message',
    run,
    runId,
    skipReason,
    status,
  }) => {
    const context = analyticsContext ?? run?.analyticsContext ?? null;
    if (!context || !design?.analytics?.capture || !runId || !delivery) return;
    const terminalResult = status ? runResultFromStatus(status) : undefined;
    design.analytics.capture({
      eventName: 'langfuse_report_result',
      context,
      appVersion: appVersionForCapture(),
      properties: {
        page_name: 'chat_panel',
        area: 'chat_panel',
        project_id: run?.projectId ?? projectId ?? null,
        conversation_id: run?.conversationId ?? conversationId ?? null,
        run_id: runId,
        langfuse_trace_id: runId,
        langfuse_expected: delivery.langfuse_expected,
        langfuse_delivery_status: delivery.langfuse_delivery_status,
        ...(delivery.langfuse_drop_reason
          ? { langfuse_drop_reason: delivery.langfuse_drop_reason }
          : {}),
        langfuse_report_result: reportResult,
        langfuse_report_trigger: reportTrigger,
        ...(skipReason ? { langfuse_report_skip_reason: skipReason } : {}),
        ...(durationMs !== undefined ? { report_duration_ms: durationMs } : {}),
        ...(terminalResult ? { result: terminalResult } : {}),
        ...(run?.errorCode ? { error_code: run.errorCode } : {}),
        ...(run?.agentId ? { agent_provider_id: agentIdToTracking(run.agentId) } : {}),
        ...(run?.model !== undefined || run?.resolvedModelId !== undefined
          ? { model_id: modelIdForTracking(run.resolvedModelId ?? run.model) }
          : {}),
      },
      insertId: `${runId}-langfuse-report-${reportTrigger}-${reportResult}${skipReason ? `-${skipReason}` : ''}`,
    });
  };
  const reportFinalized = (saved, body = {}, options = {}) => {
    if (!shouldReportRunCompletedFromMessage(saved, body)) return;
    const runId = saved.runId;
    const run = design.runs.get(runId);
    if (!run) {
      captureResult({
        analyticsContext: options.analyticsContext,
        conversationId: options.conversationId ?? saved.conversationId,
        delivery: {
          langfuse_expected: true,
          langfuse_delivery_status: 'failed',
          langfuse_drop_reason: 'network_error',
        },
        projectId: options.projectId,
        reportTrigger: options.reportTrigger,
        reportResult: 'skipped',
        runId,
        skipReason: 'run_not_found',
        status: saved.runStatus,
      });
      return;
    }
    const reportTrigger = options.reportTrigger ?? 'final_message';
    if (reportedRuns.has(run.id)) {
      captureResult({
        analyticsContext: options.analyticsContext,
        conversationId: options.conversationId ?? saved.conversationId,
        delivery: {
          langfuse_expected: true,
          langfuse_delivery_status: 'failed',
          langfuse_drop_reason: 'network_error',
        },
        projectId: options.projectId,
        reportTrigger: options.reportTrigger,
        reportResult: 'skipped',
        run,
        runId: run.id,
        skipReason: 'duplicate_run',
        status: saved.runStatus,
      });
      return;
    }
    let taskObservationMode = 'off';
    try {
      taskObservationMode = taskObservationRollout?.modeForRun(run.id) ?? 'off';
    } catch (error) {
      // Representation persistence is a best-effort optimization. A SQLite
      // claim/insert failure must leave the ordinary single-Run obligation
      // intact instead of aborting the reporter before it reaches that path.
      console.warn('[telemetry] task observation representation failed', String(error));
    }
    if (taskObservationMode === 'observe') {
      void taskObservationRollout!.finalizeForRun(run.id).catch((error) => {
        console.warn('[telemetry] task observation failed in observe mode', String(error));
      });
    } else if (taskObservationMode === 'send') {
      let taskCompletion: Promise<unknown> | null = null;
      try {
        // Establish task-level durable truth before erasing the compatibility
        // single-Run obligation. The returned completion may continue across
        // network I/O, but the SQLite claim is already committed here.
        const handle = taskObservationRollout!.beginFinalizeForRun(run.id);
        if (handle.suppressSingleRun) taskCompletion = handle.completion;
      } catch (error) {
        // A claim/storage failure leaves this Run on the compatibility path;
        // never suppress the only recoverable telemetry obligation.
        console.warn('[telemetry] task observation claim failed', String(error));
      }
      if (!taskCompletion) {
        // Fall through to the existing single-Run reporter below.
      } else {
        // The pending Task row owns this Run, but ownership alone is not a
        // delivery checkpoint. Keep the Run unfinished until the Task is
        // accepted/not-expected. A deterministic pre-network release removes
        // the process-local gate and immediately resumes this same Run through
        // the compatibility reporter.
        reportedRuns.add(run.id);
        void taskCompletion.then(() => {
          if (taskObservationRollout!.representationForRun(run.id) !== 'single_run') {
            return;
          }
          reportedRuns.delete(run.id);
          reportFinalized(saved, body, options);
        }).catch((error) => {
          console.warn('[telemetry] task observation delivery failed', String(error));
        });
        return;
      }
    }
    const existingDelivery = run.telemetryDelivery;
    if (
      existingDelivery?.status === 'in_flight'
      || typeof existingDelivery?.finalizedAt === 'number'
    ) {
      reportedRuns.add(run.id);
      const alreadyTerminal = typeof existingDelivery.finalizedAt === 'number';
      captureResult({
        analyticsContext: options.analyticsContext,
        conversationId: options.conversationId ?? saved.conversationId,
        delivery: {
          langfuse_expected: alreadyTerminal
            ? existingDelivery.status !== 'not_expected'
            : true,
          langfuse_delivery_status: alreadyTerminal
            ? existingDelivery.status
            : 'failed',
          ...(alreadyTerminal && existingDelivery.dropReason
            ? { langfuse_drop_reason: existingDelivery.dropReason }
            : !alreadyTerminal
              ? { langfuse_drop_reason: 'network_error' }
              : {}),
        },
        projectId: options.projectId,
        reportTrigger: options.reportTrigger,
        reportResult: 'skipped',
        run,
        runId: run.id,
        skipReason: 'duplicate_run',
        status: saved.runStatus,
      });
      return;
    }
    const deliveryAttempt = design.runs.beginTelemetryDelivery?.(run);
    reportedRuns.add(run.id);
    void (async () => {
      const start = Date.now();
      let delivery;
      try {
        delivery = await report({
          db,
          dataDir,
          run,
          persistedRunStatus: saved.runStatus,
          persistedEndedAt: saved.endedAt,
          appVersion: getAppVersion(),
          ...(deliveryAttempt?.idempotencyKey
            ? { deliveryIdempotencyKey: deliveryAttempt.idempotencyKey }
            : {}),
          ...(design.runs.recordTelemetryDeliveryAttempt
            ? {
                onDeliveryAttempt: () => {
                  design.runs.recordTelemetryDeliveryAttempt(run);
                },
              }
            : {}),
        });
      } catch {
        // The production bridge already converts provider and assembly errors
        // into a failed result. Keep this final guard so an injected/custom
        // reporter cannot reject out of the detached telemetry task or leave
        // a normal failure looking like a daemon crash window.
        delivery = {
          langfuse_expected: true,
          langfuse_delivery_status: 'failed',
          langfuse_drop_reason: 'network_error',
          langfuse_attempt_count: 0,
          ...(deliveryAttempt?.idempotencyKey
            ? { langfuse_idempotency_key: deliveryAttempt.idempotencyKey }
            : {}),
        };
      }
      const state = delivery ?? {
        langfuse_expected: true,
        langfuse_delivery_status: 'accepted',
      };
      captureResult({
        analyticsContext: options.analyticsContext,
        conversationId: options.conversationId ?? saved.conversationId,
        delivery: state,
        durationMs: Date.now() - start,
        projectId: options.projectId,
        reportTrigger,
        reportResult: state.langfuse_expected === false
          ? 'skipped'
          : state.langfuse_delivery_status === 'accepted'
            ? 'accepted'
            : state.langfuse_delivery_status === 'failed'
              ? 'failed'
              : 'skipped',
        run,
        runId: run.id,
        skipReason: state.langfuse_expected === false ? 'not_expected' : undefined,
        status: saved.runStatus,
      });
      design.runs.finalizeTelemetryDelivery?.(run, state);
    })();
  };
  return reportFinalized;
}

export function shouldReportRunCompletionTelemetryFallbackStatus(status: unknown): boolean {
  return status === 'failed' || status === 'canceled';
}

const PROJECT_PREVIEW_SCOPE_TTL_MS = 60 * 60 * 1000;
const PROJECT_PREVIEW_ASSET_PATH_RE = /^\/projects\/([^/]+)\/preview\/([^/]+)\/.+$/u;
const PROJECT_RUN_SCOPED_EXPORT_PATH_RE =
  /^\/projects\/[^/]+\/export(?:\/(?:pptx|pdf-image|image))?$/u;
const PROJECT_RUN_SCOPED_DEPENDENCY_PATH_RE = /^\/projects\/[^/]+\/dependencies\/acquire$/u;
const PROJECT_RUN_SCOPED_CONTEXT_PATH_RE = /^\/projects\/[^/]+\/context$/u;

function createProjectPreviewScopeRegistry() {
  const scopes = new Map();

  function pruneExpired(now = Date.now()) {
    for (const [scope, entry] of scopes) {
      if (entry.expiresAt <= now) scopes.delete(scope);
    }
  }

  return {
    mint(projectId, workspace = null, options = {}) {
      pruneExpired();
      const scope = randomUUID();
      scopes.set(scope, {
        projectId: String(projectId),
        workspace,
        expiresAt: Date.now() + (options.ttlMs ?? PROJECT_PREVIEW_SCOPE_TTL_MS),
      });
      return scope;
    },
    revoke(scope) {
      scopes.delete(String(scope || ''));
    },
    expiresAt(projectId, scope) {
      const key = String(scope || '');
      const entry = scopes.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        scopes.delete(key);
        return undefined;
      }
      if (entry.projectId !== String(projectId)) return undefined;
      return entry.expiresAt;
    },
    renew(projectId, scope, options = {}) {
      const key = String(scope || '');
      const entry = scopes.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        scopes.delete(key);
        return undefined;
      }
      if (entry.projectId !== String(projectId)) return undefined;
      entry.expiresAt = Date.now() + (options.ttlMs ?? PROJECT_PREVIEW_SCOPE_TTL_MS);
      return entry.expiresAt;
    },
    validate(projectId, scope) {
      const key = String(scope || '');
      const entry = scopes.get(key);
      if (!entry) return false;
      if (entry.expiresAt <= Date.now()) {
        scopes.delete(key);
        return false;
      }
      return entry.projectId === String(projectId);
    },
    resolve(projectId, scope) {
      const key = String(scope || '');
      const entry = scopes.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        scopes.delete(key);
        return undefined;
      }
      if (entry.projectId !== String(projectId)) return undefined;
      return entry.workspace ?? null;
    },
  };
}

function parseProjectPreviewAssetPath(pathname) {
  const match = PROJECT_PREVIEW_ASSET_PATH_RE.exec(String(pathname || ''));
  if (!match) return null;
  try {
    return {
      projectId: decodeURIComponent(match[1]),
      scope: match[2],
    };
  } catch {
    return null;
  }
}

function openNativeFolderDialog() {
  return new Promise((resolve) => {
    const platform = process.platform;
    if (platform === 'darwin') {
      // `choose folder` is handled specially by the system: it presents a fully
      // interactive standard navigation panel that reliably takes key focus
      // (unlike a JXA-driven NSOpenPanel from background-only osascript, which
      // renders but can't be clicked). That standard panel already includes a
      // "New Folder" button in the bottom-left, so users can create a folder
      // inline without any extra wiring.
      execFile(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "Select a code folder to link")'],
        { timeout: 120_000 },
        (err, stdout) => {
          if (err) return resolve(null);
          const p = stdout.trim().replace(/\/$/, '');
          resolve(p || null);
        },
      );
    } else if (platform === 'win32') {
      const command = buildWindowsFolderDialogCommand();
      execFile(command.command, command.args, { timeout: 120_000 }, (err, stdout) => {
        resolve(parseFolderDialogStdout(err, stdout));
      });
    } else {
      resolve(null);
    }
  });
}

/**
 * @param {ApiErrorCode} code
 * @param {string} message
 * @param {Omit<ApiError, 'code' | 'message'>} [init]
 */
function createSseErrorPayload(code, message, init = {}) {
  return { message, error: createCompatApiError(code, message, init) };
}

function rewriteKnownAgentStreamError(agentId, message, failureText = '') {
  const rawMessage =
    typeof message === 'string' && message.trim()
      ? message.trim()
      : 'Agent stream error';
  const combined = `${rawMessage}\n${failureText}`;
  if (
    /bufio\.scanner:\s*token too long/i.test(combined) &&
    /opencode/i.test(combined) &&
    (agentId === 'opencode' || agentId === 'mimo' || agentId === 'amr' || /json-rpc id \d+/i.test(combined))
  ) {
    return 'The run failed due to an unknown upstream streaming error. Please retry.';
  }
  return rawMessage;
}

function createAmrModelUnavailablePayload(model, init = {}) {
  const modelText = typeof model === 'string' && model.trim()
    ? `"${model.trim()}"`
    : 'the selected model';
  return createSseErrorPayload(
    'AMR_MODEL_UNAVAILABLE',
    `AMR model ${modelText} is not available from Vela. Refresh the AMR model list, choose a supported model, and retry this run.`,
    {
      retryable: false,
      details: {
        kind: 'amr_model',
        action: 'choose_model',
        ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}),
        ...init,
      },
    },
  );
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => {
      file.originalname = decodeMultipartFilename(file.originalname);
      const safe = sanitizeName(file.originalname);
      cb(
        null,
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`,
      );
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const importUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => {
      file.originalname = decodeMultipartFilename(file.originalname);
      const safe = sanitizeName(file.originalname);
      cb(
        null,
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`,
      );
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
});

const PLUGIN_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
const pluginUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: PLUGIN_UPLOAD_MAX_BYTES,
    files: 500,
    fieldSize: 2 * 1024 * 1024,
  },
});

const pluginShareTaskStore = createPluginShareTaskStore({
  randomUUID,
  execCommandViaLoginShell,
  OD_NODE_BIN,
  OD_BIN,
  dataDir: RUNTIME_DATA_DIR,
});

// Extract publisher identity from request headers + SSO session so the
// task-based publish path passes the same publisher params as the direct
// path. Without this, the CLI falls back to publisherUsername='unknown'.
async function resolvePublisherInfoFromRequest(req: express.Request): Promise<{
  publisherMemberId?: string;
  publisherWorkspaceId?: string;
  publisherUsername?: string;
  publisherDisplayname?: string;
}> {
  const publisherMemberId = String(req.get('x-od-workspace-member-id') ?? '').trim() || undefined;
  const publisherWorkspaceId = String(req.get('x-od-workspace-id') ?? '').trim() || undefined;
  let publisherUsername: string | undefined;
  let publisherDisplayname: string | undefined;
  try {
    const { readSsoConfigFile } = await import('./http/hik_logins/hicoo.js');
    const sso = readSsoConfigFile(RUNTIME_DATA_DIR);
    if (sso?.username) publisherUsername = sso.username;
    const display = sso?.userInfo?.displayName?.trim();
    if (display) publisherDisplayname = display;
  } catch { /* best-effort: CLI falls back to 'unknown' */ }
  return { publisherMemberId, publisherWorkspaceId, publisherUsername, publisherDisplayname };
}

// Project-scoped multi-file upload. Lands files directly in the project
// folder (flat — same shape FileWorkspace expects), so the composer's
// pasted/dropped/picked images become referenceable filenames the agent
// can Read or @-mention without any cross-folder gymnastics.
// Bridge between the multer upload-storage destination (built at module
// init) and the per-process project DB (instantiated inside startServer).
// startServer() sets this so the upload destination can route attachments
// into the right project root, including folder-imported projects whose
// files live under metadata.baseDir.
let projectMetadataLookup: ((id: string) => Record<string, unknown> | null) | null = null;

const projectUpload = multer({
  storage: multer.diskStorage({
    destination: async (req, _file, cb) => {
      try {
        // Route uploads into the project's actual root: for folder-imported
        // projects (metadata.baseDir set) attachments need to land alongside
        // the user's files so the agent can read them via the same path
        // it sees. projectMetadataLookup is populated at startServer() boot
        // and keyed by project id; null fallback gives the standard
        // .od/projects/<id>/ behavior for non-imported projects.
        const meta = projectMetadataLookup?.(req.params.id) ?? null;
        // Optional `dir` form field (sent BEFORE the file parts by the web
        // client) routes uploads into a subfolder, so files dropped/picked
        // while viewing a folder land there instead of the project root. The
        // sanitized relative dir is stashed on the request so the route can
        // report each file's true project-relative path.
        const subdir = typeof req.body?.dir === 'string' ? req.body.dir : '';
        const { absDir, relDir } = await ensureProjectSubdir(
          PROJECTS_DIR,
          req.params.id,
          subdir,
          meta,
        );
        (req as any)._uploadRelDir = relDir;
        (req as any)._uploadAbsDir = absDir;
        cb(null, absDir);
      } catch (err) {
        cb(err, '');
      }
    },
    filename: (req, file, cb) => {
      // multer@1 hands us latin1-decoded multipart filenames; restore the
      // original UTF-8 so the response (and the on-disk name) preserves
      // non-ASCII characters instead of mangling them. Then run the shared
      // sanitiser and only add a suffix when that sanitized source name
      // would collide with an existing or same-batch upload.
      file.originalname = decodeMultipartFilename(file.originalname);
      const safe = sanitizeName(file.originalname);
      const uploadDir = typeof (req as any)._uploadAbsDir === 'string' ? (req as any)._uploadAbsDir : '';
      const reserved = (req as any)._uploadReservedNames instanceof Set
        ? (req as any)._uploadReservedNames
        : ((req as any)._uploadReservedNames = new Set());
      cb(null, uniqueUploadFileName(uploadDir, safe, reserved));
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024 },  // 200MB — covers the largest design assets we expect (PPTX/PDF/raw images)
});

function uniqueUploadFileName(uploadDir, safeName, reserved) {
  const parsed = path.parse(safeName);
  const base = parsed.name || parsed.base || 'file';
  const ext = parsed.ext || '';
  for (let index = 0; index < 10_000; index += 1) {
    const candidate = index === 0 ? safeName : `${base}-${index}${ext}`;
    if (reserved.has(candidate)) continue;
    if (uploadDir && fs.existsSync(path.join(uploadDir, candidate))) continue;
    reserved.add(candidate);
    return candidate;
  }
  const fallback = `${base}-${Date.now().toString(36)}${ext}`;
  reserved.add(fallback);
  return fallback;
}

function handleProjectUpload(req, res, next) {
  projectUpload.array('files', 12)(req, res, (err) => {
    if (err) {
      return sendMulterError(res, err);
    }
    next();
  });
}

function sendMulterError(res, err) {
  if (err instanceof multer.MulterError) {
    const code = err.code || 'UPLOAD_ERROR';
    const statusByCode = {
      LIMIT_FILE_SIZE: 413,
      LIMIT_FILE_COUNT: 400,
      LIMIT_UNEXPECTED_FILE: 400,
      LIMIT_PART_COUNT: 400,
      LIMIT_FIELD_KEY: 400,
      LIMIT_FIELD_VALUE: 400,
      LIMIT_FIELD_COUNT: 400,
      MISSING_FIELD_NAME: 400,
    };
    const errorByCode = {
      LIMIT_FILE_SIZE: 'file too large',
      LIMIT_FILE_COUNT: 'too many files',
      LIMIT_UNEXPECTED_FILE: 'unexpected file field',
      LIMIT_PART_COUNT: 'too many form parts',
      LIMIT_FIELD_KEY: 'field name too long',
      LIMIT_FIELD_VALUE: 'field value too long',
      LIMIT_FIELD_COUNT: 'too many form fields',
      MISSING_FIELD_NAME: 'missing field name',
    };
    const status = statusByCode[code] ?? 400;
    const message = errorByCode[code] ?? 'upload failed';
    return sendApiError(
      res,
      status,
      code === 'LIMIT_FILE_SIZE' ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
      message,
      { details: { legacyCode: code } },
    );
  }

  if (err) {
    return sendApiError(res, 500, 'INTERNAL_ERROR', 'upload failed');
  }

  return sendApiError(res, 500, 'INTERNAL_ERROR', 'upload failed');
}

export function createSseResponse(
  res,
  { keepAliveIntervalMs = SSE_KEEPALIVE_INTERVAL_MS } = {},
) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const canWrite = () => !res.destroyed && !res.writableEnded;
  const writeKeepAlive = () => {
    if (canWrite()) {
      res.write(': keepalive\n\n');
      return true;
    }
    return false;
  };

  let heartbeat = null;
  if (keepAliveIntervalMs > 0) {
    heartbeat = setInterval(writeKeepAlive, keepAliveIntervalMs);
    heartbeat.unref?.();
  }

  const cleanup = () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };

  res.on('close', cleanup);
  res.on('finish', cleanup);

  return {
    /** @param {ChatSseEvent['event'] | ProxySseEvent['event'] | string} event */
    send(event, data, id: string | number | null | undefined = null) {
      if (!canWrite()) return false;
      // Assemble the full SSE event into a single write so id/event/data land
      // in one TCP chunk. Three separate writes would let `event: <type>` flush
      // ahead of the `data:` payload, which produces partial events for
      // consumers that read chunk-by-chunk (e.g. tests using a Response body
      // reader with a substring marker).
      const idLine = id !== null && id !== undefined ? `id: ${id}\n` : '';
      res.write(`${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    },
    writeKeepAlive,
    cleanup,
    end() {
      cleanup();
      if (canWrite()) {
        res.end();
      }
    },
  };
}

export type DesktopPdfExporter = (input: DesktopExportPdfInput) => Promise<DesktopExportPdfResult>;
export type DesktopSlideRenderer = (input: DesktopRenderSlidesInput) => Promise<DesktopRenderSlidesResult>;
export type DesktopArtifactExporter = (input: DesktopExportArtifactInput) => Promise<DesktopExportArtifactResult>;

// Loosely typed shape — we only access `namespace`, `base`, `mode`, and
// `source` from the runtime context when building the diagnostics export.
// Anything richer would force a dependency from server.ts into the sidecar
// package, which the boundary checks explicitly forbid.
export interface DaemonRuntimeContext {
  namespace: string;
  base: string;
  mode?: string;
  source?: string;
}

export interface StartServerOptions {
  desktopArtifactExporter?: DesktopArtifactExporter | null;
  desktopPdfExporter?: DesktopPdfExporter | null;
  desktopSlideRenderer?: DesktopSlideRenderer | null;
  host?: string;
  port?: number;
  returnServer?: boolean;
  runtime?: DaemonRuntimeContext | null;
  staticDir?: string;
  /** Daemon-owned host capability facts. HTTP/model output cannot populate it. */
  odNextExecutionPreflightResolver?: OdNextExecutionPreflightResolver | null;
  /**
   * Daemon-owned, runtime-neutral capability/Child facts for complex OD Next
   * Production. Runtime adapters normalize their native events before this
   * boundary; HTTP bodies, assistant prose, and raw stdout are never inputs.
   */
  odNextComplexProductionResolver?: OdNextComplexProductionResolver | null;
}

export interface StartServerResult {
  url: string;
  server: import('node:http').Server;
  shutdown: () => Promise<void> | void;
  routeInventory: import('./route-registration-guard.js').RouteRegistration[];
}

export async function startServer({
  port = 7456,
  host = normalizeDaemonBindHost(process.env.OD_BIND_HOST),
  returnServer = false,
  desktopPdfExporter = null,
  desktopSlideRenderer = null,
  desktopArtifactExporter = null,
  runtime = null,
  staticDir = STATIC_DIR,
  odNextExecutionPreflightResolver = null,
  odNextComplexProductionResolver = null,
}: StartServerOptions = {}) {
  host = normalizeDaemonBindHost(host);
  let resolvedPort = port;
  let daemonShuttingDown = false;
  const extraAllowedOrigins = configuredAllowedOrigins();
  const workspaceAuthorityCacheMode = resolveWorkspaceAuthorityCacheMode(
    process.env.OD_WORKSPACE_AUTHORITY_CACHE_MODE,
  );

  // Plan §3.K1 / spec §15.7 — bound-API-token guard.
  //
  // The daemon refuses to bind to a public interface unless an
  // OD_API_TOKEN is set. This is the spec §16 Phase 5 safety floor:
  // a hosted operator can no longer accidentally publish an unsecured
  // daemon by setting OD_BIND_HOST=0.0.0.0 without a token.
  //
  // Loopback hosts (127.0.0.1 / ::1 / localhost) are always allowed —
  // the desktop / dev flow remains unchanged. Setting OD_API_TOKEN is
  // purely additive: when present, every /api/* request must carry a
  // matching Bearer token or browser Basic credentials (loopback origins
  // are exempted so the desktop UI keeps working).
  const apiToken = apiTokenFromEnv();
  const apiAuthDisabled = isApiAuthDisabled();
  const apiTokenAuthEnabled = apiToken.length > 0 && !apiAuthDisabled;
  const isApiTokenAuthorization = (authorization: string | undefined): boolean =>
    apiTokenAuthEnabled && apiTokenAuthorizationMatches(authorization, apiToken);
  if (!isLoopbackHostname(host) && apiToken.length === 0 && !apiAuthDisabled) {
    throw new Error(
      `OD_BIND_HOST=${host} requires OD_API_TOKEN to be set. ` +
      `Generate one with \`openssl rand -hex 32\` and re-launch. ` +
      `(Loopback hosts 127.0.0.1 / ::1 / localhost do not need a token.) ` +
      `Set OD_DISABLE_API_AUTH=1 only when a trusted reverse proxy already authenticates every request.`,
    );
  }

  const app = express();
  installRouteRegistrationGuard(app);
  // Clipper page captures are self-contained HTML with inlined images plus a
  // Figma IR, which for an image-heavy site (The Economist, news front pages)
  // runs to tens of MB — far past a normal JSON body. Give the ingest route a
  // dedicated generous limit so a full-page capture doesn't 413; the rest of the
  // API stays at the conservative 4mb. Registered first so this parser claims
  // the ingest body before the global one (express.json is a no-op once a body
  // has already been read).
  app.use('/api/library/ingest', express.json({ limit: '128mb' }));
  // Brand extract-from-html carries the full rendered page DOM (+ collected CSS)
  // the web read out of the in-app browser tab after the user cleared an anti-bot
  // wall — well past 4mb for image/markup-heavy sites. Give it a dedicated limit
  // (registered before the global parser so it claims the body first).
  // Initial imports and full-source edits can include bundled scripts and images.
  // Keep the larger body allowance on the exact file upload/save endpoint.
  app.use(/^\/api\/projects\/[^/]+\/files\/?$/u, express.json({ limit: '32mb' }));
  app.use(express.json({ limit: '4mb' }));
  const projectPreviewScopes = createProjectPreviewScopeRegistry();
  const applicationPreviews = createApplicationPreviews({
    scopes: projectPreviewScopes,
    daemonOrigin: () => daemonUrl,
    ...(process.env.OD_APPLICATION_PREVIEW_ORIGIN ? { applicationOrigin: process.env.OD_APPLICATION_PREVIEW_ORIGIN } : {}),
  });
  app.use(applicationPreviews.middleware);

  // Plan §3.K1 — API-token middleware.
  //
  // Active only when OD_API_TOKEN is set and API auth is not disabled.
  // Loopback origins skip the check (the desktop UI / local CLI never carry
  // credentials); every other request must present a matching bearer token
  // (CLI / proxy) or matching HTTP Basic credentials (browser UI). A currently
  // valid run-scoped token may pass only its exact export/acquisition endpoint;
  // its route rechecks the operation and project. Health / readiness / version
  // remain open. Server-minted project preview asset scopes are also accepted
  // for GETs so sandboxed
  // browser iframes can load HTML/CSS/JS without privileged headers.
  // Rich daemon status stays authenticated because it includes local
  // runtime paths.
  if (apiTokenAuthEnabled) {
    const openProbePaths = new Set([
      '/health',
      '/api/health',
      '/ready',
      '/api/ready',
      '/version',
      '/api/version',
    ]);
    app.use('/api', (req, res, next) => {
      if (openProbePaths.has(req.path)) return next();
      if (req.method === 'GET') {
        const previewAsset = parseProjectPreviewAssetPath(req.path);
        if (
          previewAsset &&
          projectPreviewScopes.validate(previewAsset.projectId, previewAsset.scope)
        ) {
          return next();
        }
      }
      // Loopback short-circuit. We ignore the proxied X-Forwarded-For
      // header here because a reverse proxy MUST always forward the
      // credentials; the loopback bypass exists for the localhost desktop
      // UI which has no proxy in the path.
      if (isLoopbackPeerAddress(req.socket?.remoteAddress)) return next();
      if (apiTokenAuthorizationMatches(req.get('authorization'), apiToken)) return next();
      const toolOperation = PROJECT_RUN_SCOPED_EXPORT_PATH_RE.test(req.path)
        ? { endpoint: PROJECT_EXPORT_TOOL_ENDPOINT, operation: 'project:export' }
        : PROJECT_RUN_SCOPED_DEPENDENCY_PATH_RE.test(req.path)
          ? { endpoint: PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT, operation: 'project:acquire-dependency' }
          : PROJECT_RUN_SCOPED_CONTEXT_PATH_RE.test(req.path)
            ? { endpoint: PROJECT_CONTEXT_TOOL_ENDPOINT, operation: 'project:context' } : null;
      if (
        req.method === 'POST'
        && toolOperation
        && toolTokenRegistry.validate(bearerTokenFromRequest(req), toolOperation).ok
      ) {
        return next();
      }
      res.setHeader('WWW-Authenticate', API_TOKEN_BASIC_CHALLENGE);
      return res.status(401).json({
        error: {
          code: 'API_TOKEN_REQUIRED',
          message: 'Authorization: Bearer <OD_API_TOKEN> or browser Basic authentication required',
        },
      });
    });

    // Docker Desktop forwards host-browser traffic across its bridge, so the
    // daemon correctly sees a non-loopback peer. Challenge the SPA document
    // navigation before serving any shell bytes; browsers then cache the Basic
    // credentials for same-origin /api requests. Static assets do not need a
    // separate challenge because the authenticated shell is the only entry
    // point and API routes still enforce credentials independently.
    app.use((req, res, next) => {
      if (isLoopbackPeerAddress(req.socket?.remoteAddress)) return next();
      if (resolveStaticSpaFallbackPath(req, staticDir) === null) return next();
      if (apiTokenAuthorizationMatches(req.get('authorization'), apiToken)) return next();

      res.setHeader('WWW-Authenticate', API_TOKEN_BASIC_CHALLENGE);
      return res.status(401).type('text/plain').send(
        'HiDesign authentication required. Use username "open-design" and OD_API_TOKEN as the password.',
      );
    });
  }

  const { listAllSkills, listAllDesignTemplates, listAllSkillLikeEntries, validateProjectSkillId } = createSkillServerServices({
    getDb: () => db,
    account: { scope: () => accountResourceScope(RUNTIME_DATA_DIR),
      ownsLegacy: (workspace, member) => accountOwnsLegacyResource(RUNTIME_DATA_DIR, workspace, member) },
    roots: { SKILL_ROOTS, DESIGN_TEMPLATE_ROOTS, ALL_SKILL_LIKE_ROOTS },
    skills: { listSkills, findSkillById },
  });
  const validateProjectDesignSystemId = async () => ({ ok: true, id: null });

  // Chrome may strip the port from the Origin header on same-origin GET
  // requests. Only use this as a fallback for safe, idempotent GET requests;
  // mutating routes always require an exact origin/host match.
  function isPortlessLoopbackOrigin(origin) {
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])$/.test(origin);
  }

  function reportHostForPoweredPreview(): string {
    return host === '0.0.0.0' || host === '::' || host === '[::]' || host === '::1'
      ? '127.0.0.1'
      : host;
  }

  function poweredPreviewHost(): string | null {
    const reportHost = reportHostForPoweredPreview();
    if (reportHost === '127.0.0.1') return 'localhost';
    if (reportHost === 'localhost') return '127.0.0.1';
    return null;
  }

  // Routes that serve content to sandboxed iframes (Origin: null) for
  // read-only purposes.  All other /api routes reject Origin: null.
  const _NULL_ORIGIN_SAFE_GET_RE =
    /^\/projects\/[^/]+\/(?:raw|preview)\/|^\/asset-cache$/;
  const _POWERED_PREVIEW_SAFE_RE = /^\/projects\/[^/]+\/powered\/.+$/u;

  // Reject cross-origin requests to API endpoints.
  // Health/version remain open for monitoring probes.
  // Non-browser clients (no Origin header) are always allowed.
  app.use('/api', (req, res, next) => {
    // Live artifact previews have stricter local-daemon validation and
    // loopback CORS handling on the route itself. Let that middleware produce
    // the structured error shape and preflight headers for preview embeds.
    if (/^\/live-artifacts\/[^/]+\/preview$/.test(req.path)) return next();

    // Zero-config browser extension: the OD Clipper only needs a liveness probe
    // plus POST /api/library/ingest. A web page cannot forge a
    // chrome-extension:// (or moz-extension://) origin, and the daemon is
    // loopback-bound, so these two bootstrap routes are auto-trusted without a
    // pairing handshake. Library read routes still fall through to the normal
    // origin guard.
    // NOTE: `req.path` here is mount-relative (the `/api` prefix is stripped),
    // so the predicate matches `/library/ingest`, not `/api/library/ingest`.
    if (isZeroConfigClipperLibraryRequest(req.method, req.path, req.headers.origin)) {
      return next();
    }

    const poweredHost = poweredPreviewHost();
    if (poweredHost && resolvedPort) {
      const requestHost = parseHostHeader(req.headers.host);
      const fetchMetadataPresent =
        req.headers['sec-fetch-site'] != null ||
        req.headers['sec-fetch-mode'] != null ||
        req.headers['sec-fetch-dest'] != null;
      const poweredReferer = (() => {
        const raw = Array.isArray(req.headers.referer) ? req.headers.referer[0] : req.headers.referer;
        if (typeof raw !== 'string' || raw.length === 0) return false;
        try {
          const parsed = new URL(raw);
          return parsed.hostname === poweredHost &&
            (parsed.port || (parsed.protocol === 'https:' ? '443' : '80')) === String(resolvedPort) &&
            /^\/api\/projects\/[^/]+\/powered\/.+/u.test(parsed.pathname);
        } catch {
          return false;
        }
      })();
      const isPoweredPreviewBrowserRequest =
        requestHost?.hostname === poweredHost &&
        requestHost.port === String(resolvedPort) &&
        (fetchMetadataPresent || poweredReferer);
      if (isPoweredPreviewBrowserRequest && !_POWERED_PREVIEW_SAFE_RE.test(req.path)) {
        return res.status(403).json({
          error: 'Powered preview origin cannot access this API route',
        });
      }
    }

    const origin = req.headers.origin;
    // Non-browser client → allow.
    if (origin == null || origin === '') return next();

    // Origin: null (sandboxed iframes).  Only allowed for safe, read-only
    // routes that set their own CORS headers for canvas drawing.
    if (origin === 'null') {
      const isSafeReadOnly =
        req.method === 'GET' && _NULL_ORIGIN_SAFE_GET_RE.test(req.path);
      if (!isSafeReadOnly) {
        return res.status(403).json({ error: 'Origin: null not allowed for this route' });
      }
      return next();
    }

    // Fail-closed: block all browser origins until port is resolved.
    if (!resolvedPort) {
      return res.status(403).json({ error: 'Server initializing' });
    }

    const ports = allowedBrowserPorts(resolvedPort);
    // Paired browser-extension origins are persisted in library_tokens and
    // seeded into this in-memory allowlist at boot / on pairing.
    const allowedOrigins = [...extraAllowedOrigins, ...libraryExtensionAllowedOrigins()];
    if (!isAllowedBrowserOrigin(origin, req.headers.host, ports, host, allowedOrigins)) {
      if (req.method !== 'GET' || !isPortlessLoopbackOrigin(String(origin))) {
        return res.status(403).json({ error: 'Cross-origin requests are not allowed' });
      }
    }
    next();
  });
  const db = openDatabase(PROJECT_ROOT, { dataDir: RUNTIME_DATA_DIR });
  const commentAnchorRepair = repairTeamProjectCommentAnchorConversations(db);
  if (commentAnchorRepair.created > 0) {
    console.warn(
      `[comments] repaired ${commentAnchorRepair.created} historical Team project comment anchor(s)`,
    );
  }
  // Restore paired browser-extension origins into the in-memory allowlist the
  // /api origin middleware above consults, so a paired clipper survives daemon
  // restarts without re-pairing.
  try {
    seedLibraryExtensionOrigins(listLibraryTokenOrigins(db));
  } catch {
    // best-effort: a fresh db with no library_tokens is fine
  }
  const isDeferredProjectGitWorktree = (metadata: ProjectMetadata | null | undefined) => {
    return isDeferredProjectGitWorktreeState(metadata?.defaultGitBranch?.worktreeState);
  };
  const isSameProjectGitBranchBinding = (
    a: ProjectMetadata['defaultGitBranch'],
    b: ProjectMetadata['defaultGitBranch'],
  ) => {
    if (!a || !b) return false;
    return String(a.repositoryUrl ?? '').trim() === String(b.repositoryUrl ?? '').trim()
      && String(a.branch ?? '').trim() === String(b.branch ?? '').trim();
  };
  // `.od-process` stays where it is while a Run of this task still writes
  // into it; the next task entry repairs it instead.
  const isTaskProcessStorageBusy = (projectId: string) =>
    [...activeChatRunHandles.values()].some(
      (handle) => handle?.processScope?.projectId === projectId && handle.processScope.isActive(),
    );
  const activateProjectGitWorktreeForRun = async (
    projectId: string,
    requestedMetadata: ProjectMetadata | null,
  ): Promise<ProjectMetadata | null> => {
    const previousActivation = pendingProjectGitWorktreeActivations.get(projectId)
      ?? Promise.resolve(null);
    const activation = (async () => {
      await previousActivation.catch(() => null);
      // The latest metadata wins when a queued run was superseded by a new
      // branch/repository selection while an older activation was in flight.
      const project = getProject(db, projectId);
      const metadata = project?.metadata ?? requestedMetadata;
      // Process storage belongs to the task root, so a copy an older daemon
      // or an agent left inside `.worktree` moves back out on every entry,
      // including a task whose directory shape is otherwise healthy.
      await relocateProjectGitWorktreeProcessEntries({
        projectsRoot: PROJECTS_DIR,
        projectId,
        metadata,
        isProcessStorageBusy: () => isTaskProcessStorageBusy(projectId),
      });
      const deferred = isDeferredProjectGitWorktree(metadata);
      // An already-activated task is re-entered only when its directory shape
      // broke: files stranded beside `.worktree`, or a `.worktree` that lost
      // its `.git`. A task with no row left never owes a repair.
      const repairing = !deferred && project != null && await projectGitWorktreeNeedsRebuild({
        metadata,
        projectId,
        projectsRoot: PROJECTS_DIR,
      });
      if (!deferred && !repairing) return metadata;
      const requestedBranch = metadata?.defaultGitBranch ?? null;
      // A long clone can outlive the selection that asked for it. Anything
      // that deletes or overwrites task-root content must first confirm the
      // task still owes this exact worktree.
      const stillOwesThisWorktree = async () => {
        try {
          const current = getProject(db, projectId)?.metadata ?? null;
          if (!isSameProjectGitBranchBinding(current?.defaultGitBranch, requestedBranch)) {
            return false;
          }
          return deferred
            ? isDeferredProjectGitWorktree(current)
            : !isDeferredProjectGitWorktree(current);
        } catch {
          return false;
        }
      };
      const activeMetadata = await activateProjectGitWorktreeSelection({
        metadata,
        projectId,
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        shouldProceed: stillOwesThisWorktree,
        isProcessStorageBusy: () => isTaskProcessStorageBusy(projectId),
      });
      if (!activeMetadata) {
        // Superseded mid-flight: another surface owns the selection now, so
        // this activation must neither persist nor clean up anything.
        const current = getProject(db, projectId)?.metadata ?? null;
        if (!current) {
          throw new Error('Project disappeared during Git worktree activation.');
        }
        return current;
      }
      // Re-read inside the transaction so a concurrent metadata write (runtime
      // dependencies, folder moves) survives; only the worktree state flips.
      const updatedProject = db.transaction(() => {
        const current = getProject(db, projectId);
        if (!current) return null;
        const currentMetadata = current.metadata ?? {};
        const currentBranch = currentMetadata.defaultGitBranch;
        if (!isSameProjectGitBranchBinding(currentBranch, requestedBranch)) {
          return current;
        }
        // A repair restores the directory shape around a selection that is
        // already active, so it has nothing to persist.
        if (!deferred) return current;
        if (!isDeferredProjectGitWorktree(currentMetadata)) return current;
        return updateProject(db, projectId, {
          metadata: {
            ...currentMetadata,
            defaultGitBranch: { ...currentBranch, worktreeState: 'active' },
          },
        });
      })();
      if (!updatedProject) {
        throw new Error('Project disappeared during Git worktree activation.');
      }
      // The activation moved task files into `.worktree`, a dot-directory the
      // outer watcher ignores, so an open view needs explicit signals to
      // re-read the tree and the record.
      emitProjectEvent(projectId, { type: 'file-changed', path: '', kind: 'change' });
      emitProjectEvent(projectId, {
        type: 'project-metadata-changed',
        projectId,
        at: Date.now(),
      });
      return updatedProject.metadata;
    })();
    pendingProjectGitWorktreeActivations.set(projectId, activation);
    activation.catch(() => undefined).finally(() => {
      if (pendingProjectGitWorktreeActivations.get(projectId) === activation) {
        pendingProjectGitWorktreeActivations.delete(projectId);
      }
    });
    return activation;
  };
  const pluginInstallation = createPluginInstallationHelpers({
    db,
    installFromLocalFolder,
    PLUGIN_REGISTRY_ROOTS,
    PLUGIN_LOCKFILE_PATH,
    PLUGIN_UPLOAD_MAX_BYTES,
  });
  const mediaTaskStore = createMediaTaskStore(db, {
    isRunActive: (runId) => toolTokenRegistry.activeRunTokenCount(runId) > 0,
  });
  const {
    authorizeToolRequest,
    optionalToolGrantFromRequest,
    requestProjectOverride,
    requestRunOverride,
  } = createToolRequestAuth(toolTokenRegistry);
  // Wire the upload-destination bridge to this db so multer can route
  // file uploads into baseDir-rooted projects' actual folders.
  projectMetadataLookup = (id) => {
    try { return getProject(db, id)?.metadata ?? null; } catch { return null; }
  };
  configureConnectorCredentialStore(new FileConnectorCredentialStore(RUNTIME_DATA_DIR));
  configureComposioConfigStore(RUNTIME_DATA_DIR);
  composioConnectorProvider.configureCatalogCache(RUNTIME_DATA_DIR);
  composioConnectorProvider.startCatalogRefreshLoop();

  // RoutineService persistence is a thin adapter over the SQLite helpers.
  // Routines are stored as DB rows; the service holds in-memory timers and
  // delegates "list me everything" / "record a run" back to SQLite.
  routineService = new RoutineService({
    list: () => listRoutines(db).map((row) => routineDbRowToContract(row, null)),
    insertRun: (run, options) => {
      const row = {
        id: run.id,
        routineId: run.routineId,
        trigger: run.trigger,
        status: run.status,
        projectId: run.projectId,
        conversationId: run.conversationId,
        agentRunId: run.agentRunId,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        summary: run.summary,
        error: run.error,
        errorCode: run.errorCode,
      };
      if (options?.scheduledSlotAt != null) {
        return Boolean(insertScheduledRoutineRun(db, row, options.scheduledSlotAt));
      }
      insertRoutineRun(db, row);
      return true;
    },
    updateRun: (id, patch) => {
      updateRoutineRun(db, id, patch);
    },
    getLatestRun: (routineId) => getLatestRoutineRun(db, routineId),
  });
  let daemonUrl = `http://127.0.0.1:${port}`;

  // Boot reconcile: any critique_runs row left in 'running' state by a prior
  // daemon crash gets flipped to 'interrupted' with rounds_json.recoveryReason
  // = 'daemon_restart' so the spec's daemon-restart-mid-run failure mode is
  // honored on every boot. staleAfterMs comes from CritiqueConfig, not a
  // hardcoded constant.
  const reconciledStaleRuns = reconcileStaleRuns(db, { staleAfterMs: critiqueCfg.totalTimeoutMs });
  if (reconciledStaleRuns > 0) {
    console.warn(`[critique] reconcileStaleRuns flipped ${reconciledStaleRuns} stale running row(s) to interrupted`);
  }
  const mediaReconcile = reconcileMediaTasksOnBoot(db, {
    terminalTtlMs: TASK_TTL_AFTER_DONE_MS,
  });
  if (mediaReconcile.interrupted > 0 || mediaReconcile.deleted > 0) {
    console.warn(
      `[media] reconcileMediaTasksOnBoot interrupted ${mediaReconcile.interrupted} task(s), ` +
        `deleted ${mediaReconcile.deleted} expired terminal task(s)`,
    );
  }
  mediaTaskStore.mediaTasks.clear();
  for (const row of listRecentMediaTasks(db, { terminalTtlMs: TASK_TTL_AFTER_DONE_MS })) {
    mediaTaskStore.hydrateMediaTask(row);
  }

  if (process.env.OD_CODEX_DISABLE_PLUGINS === '1') {
    console.log('[od] Codex plugins disabled via OD_CODEX_DISABLE_PLUGINS=1');
  }

  let bundledMarketplaceEntries = [];
  configureLazyBundledPlugins({
    db,
    bundledRoot: BUNDLED_PLUGINS_DIR,
    marketplaceProvenance: {
      sourceMarketplaceId: OFFICIAL_MARKETPLACE_ID,
      marketplaceTrust: 'official',
      entryNamePrefix: 'open-design',
    },
  });
  let bundledMarketplaceReady: Promise<void> | undefined;
  const seedBundledMarketplaces = async () => {
    const bundled = listInstalledPlugins(db).filter((plugin) => plugin.sourceKind === 'bundled');
    bundledMarketplaceEntries = bundled.map((plugin) => ({
      name:        `open-design/${plugin.id}`,
      title:       plugin.title,
      title_i18n:  plugin.manifest.title_i18n,
      description: plugin.manifest.description,
      description_i18n: plugin.manifest.description_i18n,
      version:     plugin.version,
      source:      bundledPluginRegistrySource(plugin.source),
      publisher:   { id: 'open-design', url: 'https://open-design.ai' },
      homepage:    plugin.manifest.homepage,
      license:     plugin.manifest.license,
      tags:        plugin.manifest.tags,
      capabilitiesSummary: Array.isArray(plugin.manifest.od?.capabilities)
        ? plugin.manifest.od.capabilities
        : undefined,
    }));
    try {
      const seedDirs = await fs.promises.readdir(PLUGIN_REGISTRY_DIR, { withFileTypes: true }).catch((err) => {
        if (err?.code === 'ENOENT') return [];
        throw err;
      });
      const { ensureMarketplaceManifest } = await import('./plugins/marketplaces.js');
      for (const dirent of seedDirs) {
        if (!dirent.isDirectory()) continue;
        const id = dirent.name;
        const manifestText = await marketplaceSeedManifestText(id, bundledMarketplaceEntries);
        if (!manifestText) continue;
        const configured = defaultMarketplaceSeedConfig(id);
        const result = ensureMarketplaceManifest(db, {
          id,
          url: configured.url,
          trust: configured.trust,
          manifestText,
        });
        if (result.ok) {
          console.log(`[plugins] seeded ${id} registry source (${result.row.manifest.plugins.length} plugin(s))`);
        } else {
          console.warn(`[plugins] ${id} registry seed failed: ${result.message}`);
        }
      }
    } catch (err) {
      console.warn(`[plugins] registry seed failed: ${(err)?.message ?? err}`);
    }
  };
  app.use('/api/marketplaces', (_req, _res, next) => {
    bundledMarketplaceReady ??= seedBundledMarketplaces();
    void bundledMarketplaceReady.then(() => next(), next);
  });

  // Refresh the optional community catalog after listening, so an unavailable
  // HDW backend cannot delay local APIs or the login screen.
  let communityCatalogReady = Promise.resolve();
  const seedHdwCommunityMarketplace = async () => {
    try {
      const {
        HDW_MARKETPLACE_ID,
        HDW_MARKETPLACE_URL,
        fetchHdwMarketplaceManifestText,
      } = await import('./http/hdw.js');
      const { ensureMarketplaceManifest } = await import('./plugins/marketplaces.js');
      const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, RUNTIME_DATA_DIR);
      if (daemonShuttingDown) return;
      if (manifestText) {
        const result = ensureMarketplaceManifest(db, {
          id: HDW_MARKETPLACE_ID,
          url: HDW_MARKETPLACE_URL,
          trust: 'trusted',
          manifestText,
        });
        if (result.ok) {
          console.log(`[plugins] seeded HDW community marketplace (${result.row.manifest.plugins.length} plugin(s))`);
        } else {
          console.warn(`[plugins] HDW community marketplace seed failed: ${result.message}`);
        }
      } else {
        console.log('[plugins] HDW community marketplace not available (fetch failed or HDW unreachable)');
      }
    } catch (err) {
      console.warn(`[plugins] HDW community marketplace seed failed: ${(err as Error)?.message ?? err}`);
    }
  };

  // Plan §3.A5 / spec §16 Phase 5 / PB2: periodic snapshot GC. Disabled
  // when OD_SNAPSHOT_GC_INTERVAL_MS is 0; otherwise one-time bootstrap
  // sweep + interval. The function returns a NOOP_HANDLE when disabled
  // so we don't have to branch on the result.
  const snapshotGc = startSnapshotGc({ db });
  // One immediate sweep so a daemon that just gained the ALTER doesn't
  // wait the full interval before reaping pre-existing expired rows.
  try {
    const initialSweep = pruneExpiredSnapshots(db);
    if (initialSweep.removed > 0) {
      console.log(`[plugins] snapshot GC startup sweep removed ${initialSweep.removed} row(s)`);
    }
  } catch (err) {
    console.warn(`[plugins] snapshot GC startup sweep failed: ${(err)?.message ?? err}`);
  }
  void snapshotGc; // keep handle alive for the daemon's lifetime

  // Memory hygiene: one-time removal of entries the retired chat
  // auto-extraction pipelines wrote (regex-pack artifacts + chat-form
  // residue in user_profile). Marker-gated inside, so this is a no-op on
  // every boot after the first. Best-effort — memory cleanup must never
  // block the daemon from serving.
  try {
    const memoryCleanup = await runAutoExtractionCleanup(RUNTIME_DATA_DIR);
    if (memoryCleanup.ran && (memoryCleanup.deletedIds.length > 0 || memoryCleanup.profilePruned)) {
      console.log(
        `[memory] auto-extraction cleanup removed ${memoryCleanup.deletedIds.length} entr(y/ies)`
        + `${memoryCleanup.profilePruned ? ' and pruned user_profile to canonical fields' : ''}`,
      );
    }
  } catch (err) {
    console.warn('[memory] auto-extraction cleanup failed:', err);
  }

  // Warm agent-capability probes (e.g. whether the installed Claude Code
  // build advertises --include-partial-messages) so the first /api/chat
  // hits a populated cache even if /api/agents hasn't been called yet.
  void readAppConfig(RUNTIME_DATA_DIR)
    .then((config) => {
      orbitService.configure(config.orbit);
      return detectAgents(config.agentCliEnv ?? {});
    })
    .catch(() => detectAgents().catch(() => {}));

  await recoverStaleLiveArtifactRefreshes({ projectsRoot: PROJECTS_DIR }).catch((error) => {
    console.warn('[od] Failed to recover stale live artifact refreshes:', error);
  });

  // Auto-import projects from locally installed Hi Design product data
  // directories. Best-effort: errors are logged, never thrown, so the
  // daemon always starts. Idempotent: projects already imported are skipped.
  try {
    const importResult = await autoImportInstalledProjects(db, RUNTIME_DATA_DIR, PROJECTS_DIR);
    if (importResult.imported > 0) {
      console.log(
        `[od] Auto-imported ${importResult.imported} project(s) from ${importResult.scanned} installed product data dir(s)` +
        `${importResult.skipped > 0 ? `, skipped ${importResult.skipped} already-imported` : ''}`,
      );
    }
    if (importResult.errors.length > 0) {
      console.warn(`[od] Auto-import errors: ${importResult.errors.join('; ')}`);
    }
    // Enqueue cover tasks for imported projects that have an HTML entry
    // file. The tasks are suspended here and drained later, after the
    // project routes (and their cover helpers) are registered — which
    // happens once the desktop renderer is available. This avoids
    // polling/retrying and lets the renderer trigger covers naturally.
    if (importResult.importedProjects.length > 0) {
      enqueuePendingCoverTasks(importResult.importedProjects);
    }
  } catch (error) {
    console.warn('[od] Auto-import of installed product projects failed:', error);
  }

  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
  }

  // ---- Projects (DB-backed) -------------------------------------------------


  // Team collaboration subsystem: presence + author-side publish scheduler.
  // Product team workspaces publish and pull through the login-backed Vela CLI;
  // non-Vela local modes retain the in-memory adapter for isolated development.
  const describeCollabProject = (projectId: string) => {
    const project = getProject(db, projectId);
    if (!project) return null;
    return {
      name: project.name,
      skillId: project.skillId ?? null,
      designSystemId: project.designSystemId ?? null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      ...(project.metadata ? { metadata: {
        ...project.metadata,
        ...(project.metadata.runtimeDependencies ? { runtimeDependencies:
          taskRuntimeArchiveManifest(project.metadata).dependencies } : {}),
      } } : {}),
    };
  };
  const activeWorkspace = createActiveWorkspaceSelectionStore(RUNTIME_DATA_DIR);
  const teamMirrorPromotionJournalDir = path.join(
    RUNTIME_DATA_DIR,
    'team-mirror-promotions',
  );
  await recoverAuthorizedTeamProjectPromotions({
    journalDir: teamMirrorPromotionJournalDir,
    allowedProjectsRoot: PROJECTS_DIR,
    isCommitted: (entry) => {
      const stored = getTeamProjectMaterialization(
        db,
        entry.receipt.workspaceId,
        entry.receipt.projectId,
      );
      return teamProjectMaterializationMatches(stored, entry.receipt);
    },
    isSuperseded: (entry) => {
      const stored = getTeamProjectMaterialization(
        db,
        entry.receipt.workspaceId,
        entry.receipt.projectId,
      );
      return teamProjectMaterializationSupersedes(stored, entry.receipt);
    },
    onError: (error) => {
      console.warn('[od] failed to recover authorized team mirror promotion:', error);
    },
  });
  // What this daemon has learned about each workspace's type, memoized from
  // exact directory/context reads it already performs. It is the
  // second witness behind the team-share invariant: a team share may only be
  // recorded in — and a project-scoped collab call may only be pinned to — a
  // workspace that can actually host a team plane. See collab/team-share-scope.ts.
  const workspaceTypes = createWorkspaceTypeRegistry();
  const configuredAmrEnv = () =>
    agentCliEnvForAgent(readAppConfigSync(RUNTIME_DATA_DIR).agentCliEnv, 'amr');
  const workspaceAccountIdentity = () => process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() === 'vela'
    ? velaWorkspaceDirectoryIdentity(readVelaControlApiContext, configuredAmrEnv())
    : hdwSessionIdentity(readSsoConfigFile(RUNTIME_DATA_DIR));
  const workspaceExactAuthorityCache = createWorkspaceExactAuthorityCache({
    identity: () => workspaceAccountIdentity(),
  });
  const teamResourcePollBackoff = createTeamResourcePollBackoff();
  const publishMembershipKeys = new Map<string, {
    memberId: string;
    authority: string;
    activeTeamMember: boolean;
  }>();
  let publishDirectoryIdentity = '';
  let invalidatePublishAuthority = () => {};
  const workspaceDirectoryAuthority = createWorkspaceDirectoryAuthorityBroker({
    fetchDirectory: async () => {
      // In dev/hidesign mode (no vela), build the directory from HDW teams
      // so verifiedTeamMirrorScope can validate pull scopes. Without this,
      // fetchVelaWorkspaceDirectory returns an empty directory and every
      // team project pull fails with TEAM_PROJECT_PULL_REGISTER_UNAVAILABLE.
      if (process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() !== 'vela') {
        try {
          const TEAM_WORKSPACE_ID = getDefaultTeamId();
          const TEAM_WORKSPACE_MEMBER_ID = getTeamMemberId(TEAM_WORKSPACE_ID);
         const hdwTeams = await fetchHdwTeams(RUNTIME_DATA_DIR);
         const sharedSpaceInfo = await fetchSharedSpaceInfo(RUNTIME_DATA_DIR);
         // The HDW /team/my endpoint may also return the shared space as a
         // regular team. Filter it out so it doesn't appear twice.
         const sharedSpaceId = sharedSpaceInfo?.workspace_id ?? '';
         const ssoDisplayName = getSsoUser(RUNTIME_DATA_DIR)?.displayName || '';
         const filteredTeams = sharedSpaceId
           ? hdwTeams.filter(t => t.workspace_id !== sharedSpaceId)
           : hdwTeams;
        const items: WorkspaceDirectoryItem[] = [
          ...filteredTeams.map(t => ({
             workspaceId: t.workspace_id,
             workspaceName: t.workspace_name,
             workspaceType: 'team' as const,
             workspaceMemberId: t.workspace_member_id,
             workspaceKind: t.workspace_kind ?? (t.irdms_project_id ? 'irdms' : 'normal'),
             displayName: ssoDisplayName,
             role: t.role,
             memberStatus: 'active' as const,
             lifecycleState: 'active' as const,
           })),
           ...(sharedSpaceInfo ? [{
             workspaceId: sharedSpaceInfo.workspace_id,
             workspaceName: sharedSpaceInfo.workspace_name,
             workspaceType: 'team' as const,
             workspaceMemberId: sharedSpaceInfo.workspace_member_id,
             displayName: ssoDisplayName,
             role: 'member',//sharedSpaceInfo.role,
             memberStatus: 'active' as const,
             lifecycleState: 'active' as const,
             isDefaultTeam: true,
             isSharedSpace: true,
             workspaceKind: 'normal',
           }] : []),
          ];
          workspaceTypes.learn(items);
          return { ok: true, items };
        } catch {
          return { ok: false, items: [], reason: 'upstream', status: 503 };
        }
      }
      const result = await fetchVelaWorkspaceDirectory({
        configuredEnv: configuredAmrEnv(),
      });
      if (result.ok) workspaceTypes.learn(result.items);
      return result;
    },
    identityKey: () => workspaceAccountIdentity(),
    onDecision: (input) => recordWorkspaceAuthorityDecision({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
    onSuppressedRequest: (input) => recordWorkspaceAuthoritySuppressedRequest({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
    onInvalidation: (input) => {
      recordWorkspaceAuthorityInvalidation({ mode: workspaceAuthorityCacheMode, ...input });
      teamResourcePollBackoff.reset();
      invalidatePublishAuthority();
    },
    onAcceptedResult: (result, identity) => {
      workspaceExactAuthorityCache.observe(identity, result.items);
      const nextKeys = new Map(result.items.map((item) => [item.workspaceId, {
        memberId: item.workspaceMemberId,
        activeTeamMember: item.workspaceType === 'team'
          && item.memberStatus === 'active' && item.lifecycleState === 'active',
        authority: JSON.stringify([
          item.workspaceMemberId, item.workspaceType, item.role, item.memberStatus, item.lifecycleState,
        ]),
      }]));
      const changed = identity !== publishDirectoryIdentity
        || nextKeys.size !== publishMembershipKeys.size
        || [...nextKeys].some(([id, key]) => publishMembershipKeys.get(id)?.authority !== key.authority);
      publishDirectoryIdentity = identity;
      publishMembershipKeys.clear();
      for (const [id, key] of nextKeys) publishMembershipKeys.set(id, key);
      if (changed) {
        teamResourcePollBackoff.reset();
        invalidatePublishAuthority();
      }
    },
  });
  const fetchWorkspaceDirectory = workspaceDirectoryAuthority.read;
  const fetchFreshMutationWorkspaceDirectory =
    workspaceDirectoryAuthority.fresh;
  const fetchFreshBackgroundWorkspaceDirectory =
    workspaceDirectoryAuthority.backgroundFresh;
  let workspaceHubSubscriptions: WorkspaceHubSubscriptionManager | null = null;
  const verifyExplicitWorkspaceRequestContext = async (input: {
    req: any;
    requireTeam?: boolean;
  }, options: { fresh?: boolean; backgroundFresh?: boolean } = {}) => {
    if (process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() !== 'local') {
      let fetchDirectory = fetchFreshMutationWorkspaceDirectory;
      if (options.fresh === false) {
        fetchDirectory = fetchWorkspaceDirectory;
      } else if (options.backgroundFresh) {
        fetchDirectory = fetchFreshBackgroundWorkspaceDirectory;
      }
      return verifyWorkspaceRequestContext({
        ...input,
        fetchWorkspaceDirectory: fetchDirectory,
        configuredEnv: configuredAmrEnv(),
      });
    }
    // Local/dev has no signed membership directory. Its explicit request
    // headers are the complete, static authority; still never consult the
    // daemon's mutable active-workspace context.
    const claimed = workspaceResourceContextFromRequest(input.req);
    if (claimed === null) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'WORKSPACE_CONTEXT_REQUIRED' as const,
        message: 'an explicit workspace context is required',
      };
    }
    if (claimed === 'missing') {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'WORKSPACE_CONTEXT_INCOMPLETE' as const,
        message: 'both workspace and member identity are required',
      };
    }
    if (
      claimed.memberStatus !== 'active'
      || claimed.lifecycleState === 'deleted'
      || (input.requireTeam && claimed.workspaceType !== 'team')
    ) {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_ACCESS_DENIED' as const,
        message: 'the requested workspace is not available to this member',
      };
    }
    return {
      ok: true as const,
      context: {
        ...workspaceContextFromDirectoryItem({
          workspaceId: claimed.workspaceId,
          workspaceName: claimed.workspaceId,
          workspaceType: claimed.workspaceType,
          workspaceMemberId: claimed.workspaceMemberId,
          role: claimed.role,
          memberStatus: claimed.memberStatus,
          lifecycleState: claimed.lifecycleState,
          ...(claimed.isDefaultTeam ? { isDefaultTeam: true } : {}),
        }, configuredAmrEnv()),
        displayName: getSsoUser(RUNTIME_DATA_DIR)?.displayName,
      },
    };
  };
  const verifyWorkspaceReadAuthority = (req: unknown) =>
    verifyExplicitWorkspaceRequestContext({ req }, { fresh: false });
  const verifyWorkspaceRequestAuthority = (req: unknown) =>
    verifyExplicitWorkspaceRequestContext({ req });
  const verifyPersonalProjectDeleteLeaseAuthority =
    process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() === 'vela'
      ? (req: unknown) => verifyWorkspaceRequestContext({
          req,
          // A miss is intentionally returned as unavailable. The project gate
          // then falls through to the existing fresh authority verifier.
          fetchWorkspaceDirectory: workspaceDirectoryAuthority.cached,
          configuredEnv: configuredAmrEnv(),
        })
      : undefined;
  // Project-creation writes must be authorized by AMR in production, while
  // local/dev and explicitly anonymous clients keep their legacy behavior.
  // Keep this separate from read-side directory fetches so an unconfigured
  // daemon never turns ordinary local creation into a network-dependent path.
  const fetchProjectCreationWorkspaceDirectory =
    process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() === 'vela'
      ? fetchFreshMutationWorkspaceDirectory
      : undefined;
  const listWorkspaceDirectory = async () => {
    const result = await fetchWorkspaceDirectory();
    return result.items;
  };
  const resolveAuthoritativeTeamWorkspaceContext = async (
    workspaceId: string | null | undefined,
    options: { fresh?: boolean; backgroundFresh?: boolean } = {},
  ): Promise<WorkspaceCollabContext | null> => {
    const requestedWorkspaceId = workspaceId?.trim() ?? '';
    if (!requestedWorkspaceId) return null;
    let fetchDirectory = fetchWorkspaceDirectory;
    if (options.fresh) {
      fetchDirectory = options.backgroundFresh
        ? fetchFreshBackgroundWorkspaceDirectory
        : fetchFreshMutationWorkspaceDirectory;
    }
    const directory = await fetchDirectory().catch(() => ({
      ok: false as const,
      items: [],
    }));
    if (!directory.ok) return null;
    const membership = directory.items.find(
      (item) =>
        item.workspaceId === requestedWorkspaceId
        && item.workspaceType === 'team'
        && item.memberStatus === 'active'
        && item.lifecycleState === 'active',
    );
    return membership
      ? workspaceContextFromDirectoryItem(membership, configuredAmrEnv())
      : null;
  };
  const teamResourceVersions = createTeamResourceVersionStore(RUNTIME_DATA_DIR);
  const teamProjectContentResourceId = (
    projectId: string,
    scope: { resourceTeamId: string; ownerMemberId: string },
  ) =>
    projectResourceIdFor(projectId, {
      teamId: scope.resourceTeamId,
      memberId: scope.ownerMemberId,
      role: 'member',
      lifecycleState: 'active',
      workspaceType: 'team',
    });
  // Persistent half of the sync design: a cheap digest GET decides whether the
  // catalog / member payload this daemon already has on disk is still current,
  // so a cold start (or a workspace not touched in a while) can skip the real
  // round-trip entirely. Snapshots live in the daemon database, which was
  // opened from the resolved runtime data root. See collab/persistent-sync-cache.ts.
  const collabSyncSnapshots = createCollabSyncSnapshotStore(db);
  const velaCliCollabClient = createVelaCliCollabClientFromEnv(process.env);
  const velaCliTeamProjectCatalog = createVelaCliTeamProjectCatalogFromEnv();
  const velaCliWorkspaceTeamProjectCatalog =
    createVelaCliTeamProjectCatalogClientFromEnv();
  // hdw HTTP transport: when OD_RESOURCE_TRANSPORT=hdw-http (or
  // OD_TEAM_PROJECTS_TRANSPORT=hdw-http), use the hdw REST API for both the
  // team project catalog and the resource publish/pull adapter.
  const hdwCloudClient = createHdwCloudClientFromEnv(process.env, RUNTIME_DATA_DIR);
  const maasSkillhubClient = createMaasSkillhubClient(RUNTIME_DATA_DIR);
  const hdwTeamProjectCatalog = hdwCloudClient
    ? createHdwHttpTeamProjectCatalogFromEnv(hdwCloudClient, async () =>
        (await import('./http/hdw.js')).fetchSharedWithMe(RUNTIME_DATA_DIR))
    : null;
  const hdwWorkspaceTeamProjectCatalog = hdwCloudClient
    ? createHdwHttpTeamProjectCatalogClientFromEnv(hdwCloudClient)
    : null;
  // Generic stale-while-revalidate cache (with an `invalidate()` escape hatch)
  // — see collab/swr-cache.ts.
  // Cache the workspace-scoped team catalog behind /api/workspaces/:id/projects
  // ?view=… (the "All projects"/"Recent" pages) the same way. The wrapper keeps
  // the verified request principal in both its key and its upstream call, so
  // navigation stays instant without letting an active-workspace switch retarget
  // an in-flight read.
  const activeTeamProjectCatalogClient = hdwWorkspaceTeamProjectCatalog ?? velaCliWorkspaceTeamProjectCatalog;
  const workspaceTeamProjectCatalog = activeTeamProjectCatalogClient
    ? (shouldUseHdwHttpTeamProjectCatalog() && hdwWorkspaceTeamProjectCatalog
      ? hdwWorkspaceTeamProjectCatalog
      : createScopedVelaTeamProjectCatalogClientCache(activeTeamProjectCatalogClient))
    : null;
  // Preserve the legacy observation API for compatibility tests and dev
  // tooling. Production data-plane routes never read current/lastKnown; they
  // verify the exact Workspace/member carried by each request.
  const workspaceContext = withLastKnownWorkspaceContext(
    createWorkspaceContextProviderFromEnv(process.env, {
      configuredEnv: configuredAmrEnv,
      fetchWorkspaceDirectory,
      getActiveWorkspaceId: () => activeWorkspace.get(),
      // The expected value keeps a directory-derived bootstrap/recovery write
      // from overwriting a newer user switch queued by another tab.
      replaceLocalSelection: (expectedWorkspaceId, workspaceId) =>
        activeWorkspace.replaceIf(expectedWorkspaceId, workspaceId),
    }),
  );
  const workspaceExactContextCache = createWorkspaceExactContextCache({
    provider: workspaceContext,
    identity: () => workspaceAccountIdentity(),
    onDecision: (input) => recordWorkspaceAuthorityDecision({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
    onSuppressedRequest: (input) => recordWorkspaceAuthoritySuppressedRequest({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
    onInvalidation: (input) => recordWorkspaceAuthorityInvalidation({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
  });
  let workspaceHubAccountIdentity = workspaceAccountIdentity();
  const resetWorkspaceIdentityCaches = (): void => {
    workspaceDirectoryAuthority.resetIdentity();
    teamResourcePollBackoff.reset();
    invalidatePublishAuthority();
    workspaceExactAuthorityCache.resetIdentity();
    workspaceExactContextCache.resetIdentity();
  };
  const refreshWorkspaceHubAccountIdentity = (): void => {
    const currentIdentity = workspaceAccountIdentity();
    if (currentIdentity === workspaceHubAccountIdentity) return;
    workspaceHubAccountIdentity = currentIdentity;
    resetWorkspaceIdentityCaches();
    workspaceHubSubscriptions?.refreshEndpoints();
  };
  const fetchWorkspaceDirectoryForAccountSurface = () => {
    refreshWorkspaceHubAccountIdentity();
    return fetchWorkspaceDirectory();
  };
  const workspaceContextProvider = workspaceExactContextCache.provider;
  const cachedWorkspaceContextForRequest = (
    req: unknown,
    requestedWorkspaceId?: string,
  ): WorkspaceCollabContext | null => {
    refreshWorkspaceHubAccountIdentity();
    const claimed = workspaceResourceContextFromRequest(req);
    if (!claimed || claimed === 'missing') return null;
    if (
      requestedWorkspaceId &&
      claimed.workspaceId !== requestedWorkspaceId.trim()
    ) {
      return null;
    }
    const cached = workspaceExactContextCache.cached(claimed.workspaceId);
    return cached &&
      cached.workspaceMemberId === claimed.workspaceMemberId &&
      cached.memberStatus === 'active' &&
      cached.lifecycleState !== 'deleted'
      ? cached
      : null;
  };
  const verifyWorkspaceContextReadAuthority = async (req: unknown) => {
    refreshWorkspaceHubAccountIdentity();
    const claimed = workspaceResourceContextFromRequest(req);
    if (claimed && claimed !== 'missing') {
      const cached = workspaceExactAuthorityCache.cached(
        claimed.workspaceId,
        claimed.workspaceMemberId,
      );
      if (cached) {
        return {
          ok: true as const,
          context: workspaceContextFromDirectoryItem(cached, configuredAmrEnv()),
        };
      }
    }
    // The exact cache is directory-sourced and usable only under strict SSE
    // health. Every miss preserves the legacy directory verification.
    return verifyWorkspaceReadAuthority(req);
  };
  /**
   * Where a created project belongs for the surfaces with no authorization gate
   * of their own. An explicit pair is verified through the same fresh directory
   * authority as `POST /api/projects`; a headerless legacy/local request remains
   * unbound. No active/current/last-known Workspace is consulted.
   */
  const resolveCreatedProjectHome = createCreatedProjectWorkspaceResolver({
    ...(fetchProjectCreationWorkspaceDirectory
      ? { fetchWorkspaceDirectory: fetchProjectCreationWorkspaceDirectory }
      : {}),
    configuredEnv: configuredAmrEnv,
  });
  function persistWorkspaceProjectSyncState(
    projectId: string,
    workspaceId: string | null | undefined,
    syncState: 'synced' | 'sync_failed',
  ) {
    if (!workspaceId) return;
    // Where a background upload got to is sync bookkeeping, not a change to the
    // project — see SYNC_KEEPS_UPDATED_AT.
    updateWorkspaceProject(db, workspaceId, projectId, {
      syncState,
      updatedAt: SYNC_KEEPS_UPDATED_AT,
    });
  }
  function persistWorkspaceProjectVisibility(
    input: {
      projectId: string;
      principal?: ResourceHubPrincipal | null;
      visibility: 'personal' | 'team';
      ownerMemberId?: string | null;
      updatedByMemberId?: string | null;
    },
  ) {
    const workspaceId = input.principal?.teamId;
    if (!workspaceId) return;
    const project = getProject(db, input.projectId);
    // Keyed on the PROJECT, not on (workspace, project): a project belongs to
    // exactly one workspace (collab/workspace-project-home.ts), so a project
    // already bound elsewhere must not gain a second row here.
    if (project && !getWorkspaceProjectByProjectId(db, input.projectId)) {
      ensureWorkspaceProject(db, {
        projectId: input.projectId,
        workspaceId,
        visibility: 'personal',
        resourceState: 'active',
        createdByWorkspaceMemberId: input.ownerMemberId ?? input.updatedByMemberId ?? null,
        updatedByWorkspaceMemberId: input.updatedByMemberId ?? input.ownerMemberId ?? null,
        resourceHubResourceId: null,
        cloudTombstonedAt: null,
        syncState: 'local_only',
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      });
    }
    const patch = input.visibility === 'team'
      ? {
          visibility: 'team',
          createdByWorkspaceMemberId: input.ownerMemberId ?? input.updatedByMemberId ?? null,
          updatedByWorkspaceMemberId: input.updatedByMemberId ?? input.ownerMemberId ?? null,
          resourceHubResourceId: getWorkspaceProject(db, workspaceId, input.projectId)?.resourceHubResourceId
            ?? projectResourceIdFor(input.projectId, input.principal),
          cloudTombstonedAt: null,
          syncState: 'synced',
        }
      : {
          visibility: 'personal',
          updatedByWorkspaceMemberId: input.updatedByMemberId ?? input.ownerMemberId ?? null,
          resourceHubResourceId: null,
          cloudTombstonedAt: Date.now(),
          syncState: 'local_only',
        };
    const persist = db.transaction(() => {
      // `rebindWorkspaceProject`, not `updateWorkspaceProject`: the row this
      // event is about can predate the share — a personal draft the user made
      // before ever joining the team it just got shared into — so it sits under
      // an unrelated, stale workspace_id. Asking for an update scoped to the
      // NEW workspaceId would find nothing and silently never migrate it.
      rebindWorkspaceProject(db, input.projectId, { ...patch, workspaceId });
      if (input.visibility === 'team') {
        ensureTeamProjectCommentConversations(db, input.projectId);
      }
    });
    persist();
  }
  /**
   * The recvqzaDvUU6B3 fresh-install wipe guard's one db-backed predicate:
   * is this project's local record still an unmaterialized shared-project
   * placeholder (see collab/shared-project-placeholder.ts)? Consulted by the
   * publish watcher's shouldPublish AND the runtime's scheduler publish gate,
   * so neither a new watch nor an already-scheduled flush can push a
   * placeholder's empty directory over the team's real hub content.
   */
  const projectIsUnmaterializedSharedPlaceholder = (projectId: string): boolean =>
    isUnmaterializedSharedPlaceholder(getProject(db, projectId));
  let invalidatePresenceReadCache = (
    _projectId: string,
    _workspaceId?: string,
  ): void => {};
  let markPresenceReadCacheStale = (
    _projectId: string,
    _workspaceId?: string,
  ): void => {};
  let prepareRuntimePublication: ((projectId: string) => Promise<import('./collab/publish-scheduler.js').ProjectPublicationFiles | null>) | undefined;
  const collab = createCollabRuntime({
    workspaceContext: workspaceContextProvider,
    canPublishProjectContent: (projectId) =>
      !projectIsUnmaterializedSharedPlaceholder(projectId),
    resolveProjectDir: async (projectId) => {
      const project = getProject(db, projectId);
      if (project) await ensureProject(PROJECTS_DIR, projectId, project.metadata);
      return resolveProjectShareDir(PROJECTS_DIR, projectId, project, resolveProjectDir);
    },
    resolvePullDir: async (projectId, metadata) => {
      const project = getProject(db, projectId);
      // The persisted project metadata is authoritative: it carries the Git
      // selection, so an active worktree resolves to `.worktree` while a
      // pending one keeps receiving the pull in the outer task root.
      const transferMetadata = project?.metadata ?? metadata ?? null;
      if (!transferMetadata) throw new Error(`Project ${projectId} Vue inspection metadata is missing`);
      const projectRoot = await ensureProject(
        PROJECTS_DIR,
        projectId,
        transferMetadata ?? undefined,
      );
      return resolveProjectPullTransferDir(projectRoot, transferMetadata);
    },
    prepareProjectFiles: async projectId => {
      const project = getProject(db, projectId);
      const metadata = project?.metadata;
      if (metadata?.baseDir || (metadata?.applicationPreviewVersion !== 1 && !metadata?.runtimeDependencies?.some(binding => binding.kind === 'runtime'))) return null;
      if (!prepareRuntimePublication) throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'Task publication preparation is not ready');
      try {
        return await prepareRuntimePublication(projectId);
      } catch (error) {
        if (metadata?.applicationPreviewVersion === 1 || !(error instanceof TaskDependencyError)) throw error;
        return null;
      }
    },
   describeProject: describeCollabProject,
   ...((hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)
     ? { teamProjectCatalog: (hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)! }
     : {}),
   hdwClient: hdwCloudClient,
   ownerContentVersions: teamResourceVersions,
   onPublished: ({ projectId, principal }) => {
      persistWorkspaceProjectSyncState(projectId, principal?.teamId, 'synced');
    },
    onError: ({ projectId, principal }) => {
      persistWorkspaceProjectSyncState(projectId, principal?.teamId, 'sync_failed');
    },
    onMetadataRefreshError: ({ projectId, principal, error }) => {
      console.warn(
        `[od] team project metadata refresh will retry (${principal.teamId}/${projectId}):`,
        error,
      );
    },
    onMetadataRefreshPending: ({ projectId, principal }) => {
      setWorkspaceProjectMetadataRefreshPending(db, principal.teamId, projectId, true);
    },
    onMetadataRefreshComplete: ({ projectId, principal }) => {
      setWorkspaceProjectMetadataRefreshPending(db, principal.teamId, projectId, false);
    },
    // Collab realtime hop-2: a member joined/left this project's presence set
    // (fires only on explicit join/leave, not on every heartbeat). Push a thin
    // `presence-changed` onto the project's existing events SSE so the open
    // project view re-fetches presence instead of waiting for its poll tick.
    onPresenceChange: ({ projectId }) => {
      markPresenceReadCacheStale(projectId);
      emitProjectEvent(projectId, { type: 'presence-changed', projectId, at: Date.now() });
    },
  });
  for (const share of listTeamWorkspaceProjectShares(db)) {
    const restored = recoverPersistedTeamShareOwnership(share);
    if (!restored) continue;
    collab.rememberTeamShare(
      restored.projectId,
      restored.principal,
      share.syncState === 'synced' || share.syncState === 'sync_failed' || share.syncState === 'pending_upload'
        ? share.syncState
        : 'pending_upload',
      { metadataRefreshPending: Boolean(share.metadataRefreshPending) },
    );
  }
  /**
   * Heal `workspace_projects` rows that already violate the team-share
   * invariant: `visibility: 'team'` pinned to a PERSONAL workspace (see
   * collab/team-share-scope.ts). Older builds let a share taken while the client
   * sat on its personal workspace persist such a row, and the code guards alone
   * leave an affected user permanently stuck — the row 403s every collab call it
   * scopes and nothing ever rewrites it.
   *
   * Reconciliation at startup rather than a schema migration: the contradiction
   * is only decidable against the workspace DIRECTORY (which ids are teams),
   * which is a signed-in network fact a migration cannot see. Demotion is
   * therefore evidence-gated — a workspace the directory does not name is left
   * exactly as-is, and `visibility: 'personal'` rows are never candidates.
   *
   * A demoted row goes back to a local draft rather than being re-pointed at
   * some team: which team was intended is not recoverable, and the user can
   * simply re-share from the team workspace, which now writes a valid row. This
   * touches local state only — no hub resource is deleted — and deliberately
   * leaves `cloudTombstonedAt` null, so a copy that genuinely exists in the team
   * catalog keeps showing up instead of being suppressed as "unshared here".
   */
  const reconcileImpossibleTeamShares = async (): Promise<number> => {
    await listWorkspaceDirectory();
    const broken = impossibleTeamShareRows(listTeamWorkspaceProjectShares(db), workspaceTypes);
    for (const row of broken) {
      console.warn(
        `[od] healing project ${row.projectId}: its team share pointed at personal workspace ` +
          `${row.workspaceId}, which has no team plane. Re-share it from a team workspace.`,
      );
      updateWorkspaceProject(db, row.workspaceId, row.projectId, {
        visibility: 'personal',
        resourceHubResourceId: null,
        cloudTombstonedAt: null,
        syncState: 'local_only',
        // A startup heal of a row that was never valid; nobody changed the
        // project — see SYNC_KEEPS_UPDATED_AT.
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      });
    }
    return broken.length;
  };
  void reconcileImpossibleTeamShares().catch((error) => {
    console.warn('[od] team-share scope reconciliation failed:', error);
  });
  const collabCloudClient = velaCliCollabClient ?? createCollabCloudClientFromEnv();
  const resolveBoundProjectWorkspaceContext = async (
    projectId: string,
    options: { fresh?: boolean } = {},
  ): Promise<WorkspaceCollabContext | null> => {
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    const workspaceId = binding?.workspaceId?.trim();
    if (!workspaceId) return null;
    const directory = await (
      options.fresh
        // `fresh` is requested only by the durable comment-outbox recovery
        // service. It must bypass a settled success lease but share the daemon's
        // account-wide outage circuit with other background recovery work.
        ? fetchFreshBackgroundWorkspaceDirectory()
        : fetchWorkspaceDirectory()
    ).catch(() => ({
      ok: false as const,
      items: [],
    }));
    if (!directory.ok) return null;
    const membership = directory.items.find(
      (item) =>
        item.workspaceId === workspaceId
        && item.workspaceType === 'team'
        && item.memberStatus === 'active'
        && item.lifecycleState !== 'deleted',
    );
    return membership
      ? workspaceContextFromDirectoryItem(membership, configuredAmrEnv())
      : null;
  };

  // Uncached remote catalog authority for both comment relay delivery and the
  // later project-sharing routes. A missing row is authoritative unshare;
  // transport failure throws so the durable outbox keeps the delivery pending.
  const teamProjectsLister = createTeamProjectsLister({
    ...((hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)
      ? { teamProjectCatalog: (hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)! }
      : {}),
  });

  // Collab cloud (C-lane §D2.5/§D4): cross-daemon comment sync + member
  // directory. The client is null (all calls degrade to no-op) only when
  // neither OD_COLLAB_CLOUD_URL nor HDW cloud config is available. The service
  // ties it to the one workspace context
  // so a single identity drives member registration, comment push, and the
  // pull+merge poller. Kept out of collab/runtime.ts to avoid colliding with the
  // team-project-catalog work also editing that file.
  const collabCloud = collabCloudClient
    ? createCollabCloudService({
        client: collabCloudClient,
        commentOutbox: createCommentRelayOutboxStore(db),
        resolveLocalProjectRelayBinding: (projectId) => {
          const binding = getWorkspaceProjectByProjectId(db, projectId);
          const workspaceId = binding?.workspaceId?.trim() ?? '';
          const ownerMemberId = binding?.createdByWorkspaceMemberId?.trim() || null;
          if (
            !workspaceId
            || binding?.visibility !== 'team'
            || binding?.resourceState === 'deleted'
          ) return null;
          return { workspaceId, ownerMemberId };
        },
        validateCommentRelayProjectBinding: (record) =>
          commentRelayLocalBindingMatches(
            record,
            getWorkspaceProjectByProjectId(db, record.projectId),
          ),
        resolveCommentRelayWorkspaceContext: async (queuedIdentity) => {
          const context = await resolveAuthoritativeTeamWorkspaceContext(
            queuedIdentity.workspaceId,
            { fresh: true, backgroundFresh: true },
          );
          const principal = contextToResourceHubPrincipal(context);
          if (
            !context
            || !principal
            || principal.memberId !== queuedIdentity.workspaceMemberId
            || principal.teamId !== queuedIdentity.teamId
          ) return null;
          return context;
        },
        listRemoteProjectRelayBindings: async (context) =>
          (await teamProjectsLister(context.workspaceId)).map((project) => ({
            projectId: project.projectId,
            ownerMemberId: project.ownerMemberId,
          })),
        resolveRemoteProjectOwnerMemberId: async (projectId, context) =>
          (await teamProjectsLister(context.workspaceId))
            .find((project) => project.projectId === projectId)
            ?.ownerMemberId ?? null,
        workspaceContext: collab.workspaceContext,
        // Only poll comments for projects the UI is actively viewing — those
        // have a live `/api/projects/:id/events` SSE subscriber, so their id is
        // a key in activeProjectEventSinks. Polling every local project each 5s
        // cycle spawned one `vela collab comment pull` subprocess per project
        // and did not scale: a workspace with many shared projects turned every
        // tick into a spawn storm that starved the pull the open project was
        // waiting on. A member picks up a project's comments when they open it
        // (a fresh sink) and stops polling it once they navigate away.
        listProjectIds: () => [...activeProjectEventSinks.keys()],
        resolveProjectWorkspaceContext: resolveBoundProjectWorkspaceContext,
        resolveLocalConversationId: (projectId) =>
          getProjectCommentAnchorConversationId(db, projectId),
        mergeComment: ({ projectId, conversationId, comment }) =>
          mergeSyncedPreviewComment(db, projectId, conversationId, comment),
        onError: (error) => console.warn('[od] collab cloud sync error:', error),
        onCommentPushed: ({ projectId, commentId, seq }) => {
          confirmPreviewCommentPinSeq(db, projectId, commentId, seq);
        },
        // Collab realtime hop-2 (reference path): when the ~5s comment self-poll
        // merges any teammate change into local storage (a new comment, a
        // strictly-newer edit/status change, or a delete tombstone all count),
        // push a thin `comment-changed` onto the project's existing events SSE.
        // The open project view re-fetches the comment list on receipt, so the
        // owner sees a member's freshly-synced comment without waiting for the
        // web poll tick.
        onMerged: ({ projectId }) =>
          emitProjectEvent(projectId, {
            type: 'comment-changed',
            projectId,
            at: Date.now(),
          }),
      })
    : null;
  // The poller registers each open project's exact bound membership before it
  // pulls. There is deliberately no ambient startup registration: no project
  // scope exists yet, so active-workspace state is not data-plane authority.
  collabCloud?.start();
  // Server-authoritative owner lookup for register-on-pull: read the shared
  // project's owner from the team hub (the same list the discovery endpoint
  // serves) rather than trusting a client-supplied id, so a pulled project is
  // recorded read-only under its true single writer.
  type TeamProjectsDisplayScope = {
    workspaceId: string;
    workspaceMemberId: string;
  };
  const teamProjectsDisplayScopeFromContext = (
    context: WorkspaceCollabContext | null,
  ): TeamProjectsDisplayScope | null => {
    if (
      !context
      || context.workspaceType !== 'team'
      || context.memberStatus !== 'active'
      || context.lifecycleState === 'deleted'
    ) {
      return null;
    }
    const workspaceId = context.workspaceId.trim();
    const workspaceMemberId = context.workspaceMemberId.trim();
    return workspaceId && workspaceMemberId
      ? { workspaceId, workspaceMemberId }
      : null;
  };
  const teamProjectsDisplayScopeKey = (
    scope: TeamProjectsDisplayScope,
  ): string => JSON.stringify([scope.workspaceId, scope.workspaceMemberId]);
  // Persistent snapshot layer for the display catalog. Each fetcher and digest
  // reader closes over one immutable Workspace scope; no await can retarget it
  // through a later active-workspace switch.
  const teamProjectsCatalogSnapshots = new Map<
    string,
    ReturnType<typeof createPersistentSyncCache<TeamProject[]>>
  >();
  const teamProjectsCatalogSnapshotFor = (
    scope: TeamProjectsDisplayScope,
  ) => {
    const key = teamProjectsDisplayScopeKey(scope);
    let snapshot = teamProjectsCatalogSnapshots.get(key);
    if (!snapshot) {
      const capturedScope = { ...scope };
      snapshot = createPersistentSyncCache({
        face: 'catalog',
        fetch: () => teamProjectsLister(capturedScope.workspaceId),
        readDigest: createSyncDigestReader({
          env: process.env,
          getWorkspaceId: () => capturedScope.workspaceId,
          onError: (error) =>
            console.warn('[od] team projects digest error:', error),
        }),
        store: collabSyncSnapshots,
        parseSnapshot: parseTeamProjectSnapshot,
        onError: (error) =>
          console.warn('[od] team projects snapshot cache error:', error),
      });
      teamProjectsCatalogSnapshots.set(key, snapshot);
    }
    return snapshot;
  };
  // Short-TTL, single-flight cache for the read-only DISPLAY path
  // (GET /api/workspace/projects/team). Each entry is keyed by the explicit,
  // immutable workspace + member scope captured for that request, so a later
  // active-workspace switch cannot retarget an in-flight read or its cache
  // write. Deliberately NOT used by resolveSharedProject below: the pull gate
  // and comment/presence relays must observe an unshare immediately, so those
  // use the uncached exact lookup. A just-shared/unshared project shows up in
  // this list within the TTL.
  const teamProjectsDisplayCache = (() => {
    const freshMs = 3000;
    const lists = new Map<
      string,
      ReturnType<typeof createSwrCache<TeamProject[]>>
    >();
    const workspaceIds = new Map<string, string>();
    const read = (scope: TeamProjectsDisplayScope) => {
      const key = teamProjectsDisplayScopeKey(scope);
      let list = lists.get(key);
      if (!list) {
        const snapshot = teamProjectsCatalogSnapshotFor(scope);
        list = createSwrCache(
          () => snapshot(),
          () => key,
          freshMs,
        );
        lists.set(key, list);
        workspaceIds.set(key, scope.workspaceId);
      }
      return list();
    };
    return Object.assign(read, {
      invalidate(scope?: TeamProjectsDisplayScope) {
        if (scope) {
          const key = teamProjectsDisplayScopeKey(scope);
          lists.get(key)?.invalidate();
          lists.delete(key);
          workspaceIds.delete(key);
          teamProjectsCatalogSnapshots.get(key)?.invalidate();
          teamProjectsCatalogSnapshots.delete(key);
          return;
        }
        for (const list of lists.values()) list.invalidate();
        for (const snapshot of teamProjectsCatalogSnapshots.values()) {
          snapshot.invalidate();
        }
        lists.clear();
        teamProjectsCatalogSnapshots.clear();
        workspaceIds.clear();
      },
      invalidateWorkspace(workspaceIdInput: string) {
        const workspaceId = workspaceIdInput.trim();
        if (!workspaceId) return;
        for (const [key, cachedWorkspaceId] of workspaceIds) {
          if (cachedWorkspaceId !== workspaceId) continue;
          lists.get(key)?.invalidate();
          lists.delete(key);
          teamProjectsCatalogSnapshots.get(key)?.invalidate();
          teamProjectsCatalogSnapshots.delete(key);
          workspaceIds.delete(key);
        }
      },
    });
  })();
  /**
   * Drop catalog rows this member has already moved back to "personal".
   *
   * A move to personal deletes the hub catalog row in the same request, but
   * every display read above goes through a stale-while-revalidate cache, so
   * for up to one TTL the list still carries the row that was just deleted.
   * That is long enough to paint the "shared" badge back onto a project the
   * user just made private — the unshare looks like it silently reverted. It
   * would also let the publish watcher re-adopt the project as owned-and-
   * shared and republish it.
   *
   * `cloudTombstonedAt` on the local workspace row is the truth for "this
   * member unshared it"; a re-share clears it (see `workspaceProjectMovePatch`
   * in routes/project). The filter runs on the cache OUTPUT, not inside it, so
   * a value cached before the unshare is still gated. Owner scoping keeps a
   * teammate's own share of the same project id visible.
   */
  const withoutLocallyUnsharedProjects = async <
    T extends { projectId: string; ownerMemberId: string },
  >(
    projects: T[],
    explicitScope?: { workspaceId: string; workspaceMemberId: string },
  ): Promise<T[]> => {
    if (!explicitScope || projects.length === 0) return projects;
    const { workspaceId, workspaceMemberId: memberId } = explicitScope;
    const tombstoned = new Set(
      listWorkspaceProjects(db, workspaceId)
        .filter((row: any) => row.workspaceVisibility === 'personal' && row.cloudTombstonedAt != null)
        .map((row: any) => row.id),
    );
    if (tombstoned.size === 0) return projects;
    return projects.filter(
      (entry) => !(entry.ownerMemberId === memberId && tombstoned.has(entry.projectId)),
    );
  };
  const teamProjectsForDisplay = async (
    context: WorkspaceCollabContext | null,
  ): Promise<TeamProject[]> => {
    const scope = teamProjectsDisplayScopeFromContext(context);
    if (!scope) return [];
    const projects = await withoutLocallyUnsharedProjects(
      await teamProjectsDisplayCache(scope),
      scope,
    );
    return withTeamProjectOwnerDisplayNames(projects, context, teamMembersForDisplay);
  };
  const teamProjectsForRequest = async (
    context: WorkspaceCollabContext,
  ): Promise<TeamProject[]> => {
    const projects = await withoutLocallyUnsharedProjects(
      await teamProjectsLister(context.workspaceId),
      {
        workspaceId: context.workspaceId,
        workspaceMemberId: context.workspaceMemberId,
      },
    );
    return withTeamProjectOwnerDisplayNames(projects, context, teamMembersForDisplay);
  };
  /**
   * Non-destructive quarantine marker for a pulled Team mirror. The binding
   * state is the central data-plane gate; the project metadata marker also
   * protects legacy/raw read surfaces and records why the bytes remain on
   * disk. Only a later authorized materialization clears it.
   */
  const revokedTeamProjectMirrors = new Set(
    listProjects(db)
      .filter((project: any) => project?.metadata?.teamMirrorRevokedAt)
      .map((project: any) => project.id as string),
  );
  const setTeamProjectMirrorRevoked = (
    projectId: string,
    revoked: boolean,
  ): void => {
    const project = getProject(db, projectId);
    if (!project) return;
    const metadata: Record<string, unknown> = {
      ...((project.metadata as Record<string, unknown> | null) ?? {}),
    };
    if (revoked) {
      revokedTeamProjectMirrors.add(projectId);
      if (metadata.teamMirrorRevokedAt) return;
      metadata.teamMirrorRevokedAt = Date.now();
    } else {
      revokedTeamProjectMirrors.delete(projectId);
      if (!metadata.teamMirrorRevokedAt) return;
      delete metadata.teamMirrorRevokedAt;
    }
    updateProject(db, projectId, {
      metadata,
      updatedAt: SYNC_KEEPS_UPDATED_AT,
    });
  };
  // Collab realtime reconciliation: react to a `team-projects-changed` signal
  // (hub push OR the 15s poller's own diff, wired below) by actually
  // re-checking this daemon's `workspace_projects` rows against the remote
  // catalog, not just refreshing the display cache. See
  // `collab/workspace-projects-reconciler.ts` for the full design and its
  // relationship to `reconcileUnboundProjectBeforeMove` /
  // `reconcileLocalRowWithRemoteTeamAccess` (routes/project/index.ts), which
  // this does NOT replace.
  const workspaceProjectsReconcilerDeps = (
    requestedWorkspaceId: string,
  ): WorkspaceProjectsReconcilerDeps => {
    // Capture the trigger's Workspace before the first await. Hub events pass
    // their subscribed/event Workspace and pollers pass their persisted exact
    // subscription scope. The directory then verifies that identity once, and
    // the result is carried through every catalog/list/tombstone step below.
    const capturedWorkspaceId = requestedWorkspaceId.trim();
    return {
      getWorkspaceIdentity: async () => {
        if (!capturedWorkspaceId) return null;
        const directory = await fetchWorkspaceDirectory().catch(() => ({
          ok: false,
          items: [],
        }));
        if (!directory.ok) return null;
        const scope = teamResourceRequestScopeForWorkspaceId(
          directory.items,
          capturedWorkspaceId,
        );
        if (!scope) return null;
        const username = getSsoUser(RUNTIME_DATA_DIR)?.username ?? '';
        const selfMemberIds = Array.from(new Set([
          scope.principal.memberId,
          ...directory.items.map((item) => item.workspaceMemberId),
          getTeamMemberId(getDefaultTeamId(), username),
          getSharedSpaceMemberId(username),
          getTeamMemberId(capturedWorkspaceId, username),
        ].filter((memberId): memberId is string => Boolean(memberId?.trim()))));
        return {
          workspaceId: capturedWorkspaceId,
          workspaceMemberId: scope.principal.memberId,
          selfMemberIds,
          principal: scope.principal,
        };
      },
      // Membership, not display: a catalog row whose latest publish failed is
      // still registered to its owner, so it must keep counting as "remote
      // lists it" here even though the display list hides it. Judging this
      // dep by the display read demoted a teammate's sync-failed mirror into
      // a self-attributed personal draft (recvqzjnshIlOe) — see
      // `reconcilerRemoteTeamProjects`'s invariant comment. Both sources run
      // through `withoutLocallyUnsharedProjects` so a row this member just
      // moved back to personal cannot be re-bound out from under the move
      // while the hub deletion is still propagating.
      // The membership read is deliberately UNCACHED (the raw catalog client,
      // not the SWR-wrapped display caches): reconciliation only runs on
      // team-projects-changed signals, and a ≤TTL-stale list here is exactly
      // the shape that misreads a just-shared row as absent.
      listRemoteTeamProjects: async (identity) => {
        // An absent row is destructive evidence only when the complete,
        // unfiltered catalog was read successfully. The display list hides
        // failed/pending publishes, so falling back to it could mistake a
        // partial view for a real unshare and revoke a valid mirror. Throwing
        // here makes the reconciler fail closed and leave every local binding
        // untouched until the authoritative transport is available again.
        if (!velaCliWorkspaceTeamProjectCatalog) {
          throw new Error('complete team project catalog unavailable');
        }
        return reconcilerRemoteTeamProjects({
          listCatalogMembership: async () =>
            (await withoutLocallyUnsharedProjects(
              await velaCliWorkspaceTeamProjectCatalog.list(identity.principal),
              {
                workspaceId: identity.workspaceId,
                workspaceMemberId: identity.workspaceMemberId,
              },
            )).map((record) => ({
              projectId: record.projectId,
              ownerMemberId: record.ownerMemberId,
              displayName: record.displayName,
              catalogRevisionAt: Number.isFinite(Date.parse(record.updatedAt))
                ? Date.parse(record.updatedAt)
                : null,
              originProjectUpdatedAt: record.originProjectUpdatedAt,
            })),
          listDisplayTeamProjects: async () => {
            throw new Error('display team project catalog is not authoritative');
          },
        });
      },
      // Materialization gate for the bind direction — see the dep's doc
      // comment in workspace-projects-reconciler.ts. `getProject` is the same
      // `projects`-table read `workspace_projects`' FOREIGN KEY points at.
      hasLocalProject: (projectId) => getProject(db, projectId) != null,
      listLocalTeamRows: (workspaceId): LocalTeamProjectBinding[] =>
        listWorkspaceProjects(db, workspaceId)
          .filter((row: any) => row.workspaceVisibility === 'team')
          .map((row: any) => ({
            projectId: row.id,
            workspaceId: row.workspaceId,
            visibility: row.workspaceVisibility,
            resourceState: row.resourceState ?? null,
            createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
            resourceHubResourceId: row.resourceHubResourceId ?? null,
            materializationPending:
              projectIsUnmaterializedSharedPlaceholder(row.id),
          })),
      getLocalBinding: (projectId): LocalTeamProjectBinding | null => {
        const row = getWorkspaceProjectByProjectId(db, projectId) as any;
        if (!row) return null;
        return {
          projectId,
          workspaceId: row.workspaceId,
          visibility: row.visibility,
          resourceState: row.resourceState ?? null,
          createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
          resourceHubResourceId: row.resourceHubResourceId ?? null,
          materializationPending:
            projectIsUnmaterializedSharedPlaceholder(projectId),
        };
      },
      getLocalProjectMetadata: (projectId) => {
        const project = getProject(db, projectId);
        return project
          ? { name: project.name, updatedAt: project.updatedAt }
          : null;
      },
      applyMetadataRefresh: (projectId, patch) => {
        // `patch.updatedAt` is the owner's origin project time carried in the
        // catalog metadata, never the catalog row's retry/observation time.
        updateProject(db, projectId, patch);
      },
      applyBind: (projectId, patch) => {
        // `rebindWorkspaceProject` only corrects an EXISTING row (it never
        // inserts — see its own doc comment in db.ts); a project this daemon
        // has never locally bound at all needs `ensureWorkspaceProject`
        // instead, seeded with the same patch so the fresh row is correct on
        // arrival.
        //
        // Reconciling a binding against B's catalog changes no project content,
        // so it must not restamp "last changed" — see SYNC_KEEPS_UPDATED_AT.
        // Unification safety net: if the patch nulls createdBy but
        // updatedBy is set, preserve a foreign creator so the mirror's
        // ownership evidence survives reconciliation. A stale ID that still
        // belongs to this user must be cleared; the planner has already
        // decided it is not the remote owner.
        let synced = { ...patch, updatedAt: SYNC_KEEPS_UPDATED_AT };
        if (
          patch.createdByWorkspaceMemberId == null &&
          patch.updatedByWorkspaceMemberId
        ) {
          const existingBinding = getWorkspaceProjectByProjectId(db, projectId) as any;
          const existingCreator = existingBinding?.createdByWorkspaceMemberId;
          if (
            existingCreator
            && !identity.selfMemberIds?.includes(existingCreator)
          ) {
            synced.createdByWorkspaceMemberId = existingCreator;
          }
        }
        if (rebindWorkspaceProject(db, projectId, synced)) return;
        ensureWorkspaceProject(db, { projectId, ...synced });
      },
      applyDemote: (workspaceId, projectId, patch) => updateWorkspaceProject(db, workspaceId, projectId, {
        ...patch,
        updatedAt: SYNC_KEEPS_UPDATED_AT,
      }),
      applyRevoke: (workspaceId, projectId, patch) => {
        // Write the binding denial before the metadata marker. A crash between
        // the two operations therefore fails closed, never open. The
        // transaction keeps the auditable marker and authority state aligned.
        db.transaction(() => {
          updateWorkspaceProject(db, workspaceId, projectId, {
            ...patch,
            updatedAt: SYNC_KEEPS_UPDATED_AT,
          });
          setTeamProjectMirrorRevoked(projectId, true);
        })();
      },
      onError: (error) => console.warn('[od] workspace-projects reconciliation error:', error),
    };
  };
  const reconcileWorkspaceProjectsFromRemote = (
    requestedWorkspaceId: string,
  ) => reconcileWorkspaceProjectsWithRemote(
    workspaceProjectsReconcilerDeps(requestedWorkspaceId),
  );
  const reconcileWorkspaceProjectMetadataFromRemote = (
    requestedWorkspaceId: string,
    projectId: string,
  ) => reconcileWorkspaceProjectMetadataWithRemote(
    workspaceProjectsReconcilerDeps(requestedWorkspaceId),
    projectId,
  );
  const resolveSharedProject = async (
    projectId: string,
    scope?: Pick<TeamMirrorPullScope, 'workspaceId' | 'viewerMemberId'> | null,
  ) => {
    // Catalog reads are data-plane operations: never let the Vela adapter
    // substitute the daemon's mutable active Workspace.
    if (!scope?.workspaceId || !scope.viewerMemberId) return null;
    // Personal catalog lists are owner-scoped; a recipient must authorize the
    // exact shared project instead of searching their own project list.
    const project = (hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)
      ? await (hdwTeamProjectCatalog ?? velaCliTeamProjectCatalog)!.get(projectId, scope.workspaceId)
      : (await teamProjectsLister(scope.workspaceId))
          .find((entry) => entry.projectId === projectId) ?? null;
    if (!project) return null;
    return (await withoutLocallyUnsharedProjects(
      [project],
      {
        workspaceId: scope.workspaceId,
        workspaceMemberId: scope.viewerMemberId,
      },
    ))[0] ?? null;
  };
  // Security-sensitive ownership decisions stay fresh. Pull, publish,
  // presence, and mutation paths all use this exact lookup so an unshare or
  // member revocation is observed immediately.
 const resolveSharedProjectOwner = async (
   projectId: string,
   explicitScope: { workspaceId: string; workspaceMemberId: string },
 ): Promise<string | null> => {
    const project = await resolveSharedProject(projectId, {
      workspaceId: explicitScope.workspaceId,
      viewerMemberId: explicitScope.workspaceMemberId,
    });
    return project?.ownerMemberId ?? null;
 };
 // GET /collab/status is a display read whose request authority has already
 // been verified. Reuse the explicit workspace+member catalog cache here so
 // repeated project-open polls do not each wait on another Vela list process.
 // No security-sensitive caller receives this resolver.
 const resolveSharedProjectOwnerForStatus = async (
   projectId: string,
   explicitScope: { workspaceId: string; workspaceMemberId: string },
 ): Promise<string | null> => {
   if (hdwTeamProjectCatalog) return resolveSharedProjectOwner(projectId, explicitScope);
   const list = await withoutLocallyUnsharedProjects(
     await teamProjectsDisplayCache(explicitScope),
     explicitScope,
   );
    const raw = list.find((entry) => entry.projectId === projectId)?.ownerMemberId ?? null;
    return raw;
 };
  // Presence is project-bound data. Its relay scope comes only from the
  // persisted project binding; an ambient active workspace is never a fallback.
  const authoritativePresenceWorkspaces = new Set<string>();
  const presenceScopeFor = (projectId: string): string | undefined =>
    findTeamWorkspaceIdForProject(db, projectId)?.trim() || undefined;
  const verifyPresenceWorkspaceRequest = async (
    req: any,
    projectId: string,
    options: { fresh?: boolean; backgroundFresh?: boolean } = {},
  ) => {
    const verified = await verifyExplicitWorkspaceRequestContext(
      { req },
      options,
    );
    if (!verified.ok) return verified;
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    if (
      binding?.workspaceId
      && binding.workspaceId !== verified.context.workspaceId
    ) {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_ACCESS_DENIED' as const,
        message: 'the requested workspace does not own this project',
      };
    }
    return verified;
  };
  const presenceRoutes = registerCollabPresenceRoutes(app, {
    collab,
    // Null when this run has no vela-cli collab transport, which is what keeps
    // the process-local presence fallback reachable. See
    // `createCollabPresenceCloudClient` for the invariant.
    cloud: createCollabPresenceCloudClient(velaCliCollabClient, presenceScopeFor),
    verifyWorkspaceRequest: (req, projectId) =>
      verifyPresenceWorkspaceRequest(req, projectId, { fresh: false }),
    verifyWorkspaceLeaveRequest: (req, projectId) =>
      verifyPresenceWorkspaceRequest(req, projectId, { fresh: true }),
    verifyWorkspaceReadRequest: (req, projectId) =>
      verifyPresenceWorkspaceRequest(req, projectId, { fresh: false }),
    isProjectShared: async (projectId, context) => {
      const projectContext =
        context ?? await resolveBoundProjectWorkspaceContext(projectId);
      if (!projectContext || projectContext.workspaceType !== 'team') return false;
      return Boolean(
        await resolveSharedProjectOwner(projectId, {
          workspaceId: projectContext.workspaceId,
          workspaceMemberId: projectContext.workspaceMemberId,
        }),
      );
    },
    cloudAuthorizesProjectPresence: (projectId) => {
      const workspaceId = findTeamWorkspaceIdForProject(db, projectId)?.trim();
      return Boolean(
        workspaceId && authoritativePresenceWorkspaces.has(workspaceId),
      );
    },
  });
  invalidatePresenceReadCache = presenceRoutes.invalidatePresence;
  markPresenceReadCacheStale = presenceRoutes.markPresenceStale;
  // Owner copies are writable on every device. Only a managed task with a
  // plain publication tree can apply a published snapshot directly.
  const canReconcileOwnerFiles = (projectId: string) => {
    const project = getProject(db, projectId);
    const metadata = project?.metadata;
    return shouldUseHdwHttpResourceTransport() && Boolean(hdwCloudClient && project)
      && !projectIsUnmaterializedSharedPlaceholder(projectId)
      && !hasGitWorktreeMetadata(metadata)
      && !metadata?.baseDir
      && metadata?.applicationPreviewVersion !== 1
      && !metadata?.runtimeDependencies?.some(binding => binding.kind === 'runtime');
  };
  const ownerContentChecks = new Map<string, {
    checkedAt: number;
    inFlight: boolean;
    checkAgain: boolean;
  }>();
  const reconcileOwnerContent = (
    projectId: string,
    principal: ResourceHubPrincipal,
    fromEvent = false,
  ): void => {
    const account = workspaceAccountIdentity();
    const canApply = () => {
      const binding = getWorkspaceProjectByProjectId(db, projectId);
      const member = publishMembershipKeys.get(principal.teamId);
      return workspaceAccountIdentity() === account
        && publishDirectoryIdentity === account
        && member?.activeTeamMember === true
        && member.memberId === principal.memberId
        && !revokedTeamProjectMirrors.has(projectId)
        && binding?.workspaceId === principal.teamId
        && binding.visibility === 'team'
        && binding.resourceState === 'active'
        && binding.cloudTombstonedAt === null
        && canReconcileOwnerFiles(projectId)
        && collab.projectSyncState(projectId, principal) === 'synced';
    };
    if (!canApply()) return;
    const checkKey = JSON.stringify([account, principal.teamId, principal.memberId, projectId]);
    const existing = ownerContentChecks.get(checkKey);
    if (existing?.inFlight) {
      if (fromEvent) existing.checkAgain = true;
      return;
    }
    if (!fromEvent && existing && Date.now() - existing.checkedAt < 10_000) return;
    const check = { checkedAt: Date.now(), inFlight: true, checkAgain: false };
    ownerContentChecks.set(checkKey, check);
    const metadata = getProject(db, projectId)?.metadata ?? null;
    void collab.pullOwned(projectId, principal, metadata, canApply)
      .then(async result => {
        if (!result) return;
        if (result.filesChanged) {
          emitProjectEvent(projectId, { type: 'file-changed', path: '', kind: 'change' });
        }
        const scope = {
          workspaceId: principal.teamId,
          resourceTeamId: principal.teamId,
          viewerMemberId: principal.memberId,
          ownerMemberId: principal.memberId,
        };
        const resourceKey = teamProjectContentResourceId(projectId, scope);
        if (Number(teamResourceVersions.get(scope.workspaceId, 'project-content', resourceKey)) < result.version) {
          await teamResourceVersions.set(scope.workspaceId, 'project-content', resourceKey, String(result.version));
        }
      })
      .catch(error => console.warn('[od] owner project content sync failed:', error))
      .finally(() => {
        check.inFlight = false;
        if (check.checkAgain && workspaceAccountIdentity() === account) {
          reconcileOwnerContent(projectId, principal, true);
        }
      });
  };
  const collabPublishWatcher = createCollabPublishWatcher({
    identityKey: (projectId) => {
      const workspaceId = findTeamWorkspaceIdForProject(db, projectId)?.trim() ?? '';
      return JSON.stringify([workspaceAccountIdentity(), workspaceId, publishMembershipKeys.get(workspaceId)?.memberId ?? null]);
    },
    notifyChanged: (projectId, principal) =>
      collab.scheduler.notifyChanged(projectId, 'file-change', principal),
    onWatchStarted: (projectId, principal) => {
      if (principal && canReconcileOwnerFiles(projectId)
        && getWorkspaceProject(db, principal.teamId, projectId)?.syncState === 'synced') {
        if (collab.projectSyncState(projectId, principal) === 'local_only') {
          collab.rememberTeamShare(projectId, principal, 'synced');
        }
        reconcileOwnerContent(projectId, principal);
        return;
      }
      // A new subscription hasn't observed an edit or a deletion yet.
      collab.scheduler.notifyChanged(projectId, 'watch-start', principal);
    },
    listProjectIds: () => listProjects(db).map((project: { id: string }) => project.id),
    shouldPublish: async (projectId) => {
      if (projectIsUnmaterializedSharedPlaceholder(projectId)) return false;
      const workspaceId = findTeamWorkspaceIdForProject(db, projectId)?.trim();
      if (!workspaceId) return false;
      const directory = await fetchWorkspaceDirectory();
      if (!directory.ok) throw new Error('workspace membership authority is temporarily unavailable');
      const scope = teamResourceRequestScopeForWorkspaceId(
        directory.items,
        workspaceId,
      );
      if (!scope?.canShare) return false;
      const ownerMemberId = await resolveSharedProjectOwner(projectId, {
        workspaceId,
        workspaceMemberId: scope.principal.memberId,
      });
      if (ownerMemberId !== scope.principal.memberId) return false;
      collab.rememberTeamShare(projectId, scope.principal);
      return scope.principal;
    },
    subscribeFiles: (projectId, onChange) => {
      const watchProject = getProject(db, projectId);
      const sub = subscribeFileEvents(PROJECTS_DIR, projectId, (evt) => {
        if (evt.type === 'file-changed') onChange();
      }, { metadata: watchProject?.metadata });
      return { unsubscribe: () => sub.unsubscribe() };
    },
    onError: (error) => console.warn('[od] collab publish watcher error:', error),
  });
  invalidatePublishAuthority = () => collabPublishWatcher.invalidate();
  collabPublishWatcher.start();
  const sharedProjectPullProfiling =
    sharedProjectPullProfileEnabled(process.env);
  const verifyProjectWorkspaceContextForRequest = async (
    req: any,
    projectId?: string,
    options: { fresh?: boolean } = {},
  ) => {
    const verified = await verifyExplicitWorkspaceRequestContext(
      { req },
      options,
    );
    if (!verified.ok) return verified;
    if (projectId) {
      const binding = getWorkspaceProjectByProjectId(db, projectId);
      if (
        binding?.workspaceId
        && binding.workspaceId !== verified.context.workspaceId
      ) {
        // Stale personal-space binding reconciliation: a project moved
        // cross-workspace on the cloud can still have a local binding
        // pointing at the personal/default-team workspace with null or
        // default-team member IDs (created by ensureWorkspaceProjection
        // before the transfer completed, or materialized from an older
        // session). Instead of hard-failing with 403, check the HDW cloud
        // catalog: if the project is confirmed to be in the requested
        // workspace, rebind the local row so the project is accessible and
        // subsequent routes work. This is the path that unblocks a project
        // whose binding went stale after a cross-workspace transfer.
       const defaultMemberId = getTeamMemberId(getDefaultTeamId());
       const isStalePersonalBinding =
         binding.visibility === 'personal'
         && binding.syncState === 'local_only'
         && (
           !binding.createdByWorkspaceMemberId
           || (defaultMemberId != null && binding.createdByWorkspaceMemberId === defaultMemberId)
         );
       // A synced team mirror bound to a different workspace is the same kind
       // of stale cross-workspace binding: the project was pulled/materialized
       // under workspace B but its cloud binding is to workspace A.  Member ids
       // are workspace-scoped so we do NOT check createdByWorkspaceMemberId
       // here — the HDW catalog verification below confirms the project is
       // shared to the caller's workspace before rebinding, and the rebind
       // writes the correct workspace-A member id.
       const isCrossWorkspaceTeamBinding =
         binding.visibility === 'team'
         && binding.syncState === 'synced'
         && binding.resourceState === 'active'
         && binding.cloudTombstonedAt === null;
       if (
         (isStalePersonalBinding || isCrossWorkspaceTeamBinding)
         && resolveSharedProjectOwnerForStatus
       ) {
          try {
            const hubOwner = await resolveSharedProjectOwnerForStatus(
              projectId,
              {
                workspaceId: verified.context.workspaceId,
                workspaceMemberId: verified.context.workspaceMemberId,
              },
            );
            if (hubOwner != null) {
              rebindWorkspaceProject(db, projectId, {
                workspaceId: verified.context.workspaceId,
                visibility: 'team',
                resourceState: 'active',
                createdByWorkspaceMemberId: hubOwner,
                updatedByWorkspaceMemberId: verified.context.workspaceMemberId,
                resourceHubResourceId: null,
                cloudTombstonedAt: null,
                syncState: 'synced',
                updatedAt: SYNC_KEEPS_UPDATED_AT,
              });
              return verified;
            }
          } catch {
            // Hub unavailable: fall back to the 403 below.
          }
        }
        return {
          ok: false as const,
          status: 403 as const,
          code: 'WORKSPACE_ACCESS_DENIED' as const,
          message: 'the requested workspace does not own this project',
        };
      }
    }
    return verified;
  };
  const verifiedWorkspaceContextForRequest = (
    req: any,
    projectId?: string,
  ) => verifyProjectWorkspaceContextForRequest(req, projectId);
  const verifiedWorkspaceReadContextForRequest = (
    req: any,
    projectId?: string,
  ) => verifyProjectWorkspaceContextForRequest(
    req,
    projectId,
    { fresh: false },
  );
  const resolveLocalProjectCommentWorkspaceContext = async (
    req: any,
    projectId: string,
  ) => {
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    if (revokedTeamProjectMirrors.has(projectId)) {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_PROJECT_PERMISSION_DENIED',
        message: 'workspace project read is not allowed',
      };
    }
    if (!binding?.workspaceId) {
      return { ok: true as const, context: null };
    }
    if (binding.resourceState === 'deleted') {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_PROJECT_PERMISSION_DENIED',
        message: 'workspace project read is not allowed',
      };
    }
    // Cross-team share check: if this project is shared with the current
    // user via HDW folder/project shares, grant comment access with the
    // shared-space collaborator identity (not the home workspace member ID).
    try {
      const shareAccess = await resolveShareAccess(projectId, req);
      if (shareAccess) {
        const shareDisplayName = getSsoUser(RUNTIME_DATA_DIR)?.displayName;
        return {
         ok: true as const,
        context: {
          workspaceId: shareAccess.workspaceId,
           workspaceType: 'team' as const,
           workspaceMemberId: shareAccess.viewerMemberId,
           teamId: shareAccess.workspaceId,
           role: 'member' as const,
           memberStatus: 'active' as const,
           lifecycleState: 'active' as const,
          ...(shareDisplayName ? { displayName: shareDisplayName } : {}),
          isSharedSpace: true,
          collaboratorMemberId: shareAccess.viewerMemberId,
        } as any,
       };
      }
    } catch {
      // share lookup failed — fall through to local authority
    }
    const local = resolveOptionalLocalWorkspaceRequestAuthority(req);
    if (!local.ok) return local;
   if (local.context) {
     const localDisplayName = getSsoUser(RUNTIME_DATA_DIR)?.displayName;
     if (
        binding.visibility !== 'team'
        && (
          local.context.workspaceId !== binding.workspaceId
          || (
            binding.createdByWorkspaceMemberId
            && local.context.workspaceMemberId
              !== binding.createdByWorkspaceMemberId
          )
        )
     ) {
        return {
          ok: false as const,
          status: 403 as const,
          code: 'WORKSPACE_PROJECT_PERMISSION_DENIED',
          message: 'workspace project access is not allowed',
        };
      }
      return {
        ok: true as const,
        context: {
          ...local.context,
          ...(localDisplayName ? { displayName: localDisplayName } : {}),
          workspaceType: binding.visibility === 'team' ? 'team' : 'personal',
          ...(binding.visibility === 'team'
            ? { teamId: binding.workspaceId }
            : { teamId: null }),
        },
      };
    }
    const persistedMemberId = binding.createdByWorkspaceMemberId?.trim()
      || 'local-user';
    const fallbackDisplayName = getSsoUser(RUNTIME_DATA_DIR)?.displayName;
    return {
      ok: true as const,
      context: workspaceContextFromDirectoryItem({
        workspaceId: binding.workspaceId,
        workspaceName: binding.workspaceId,
        workspaceType: binding.visibility === 'team' ? 'team' : 'personal',
        workspaceMemberId: persistedMemberId,
        role: 'member',
        memberStatus: 'active',
        lifecycleState: 'active',
        ...(fallbackDisplayName ? { displayName: fallbackDisplayName } : {}),
      }, configuredAmrEnv()),
    };
  };
  const resolveProjectCommentWorkspaceContext = (
    req: any,
    projectId: string,
  ) => resolveLocalProjectCommentWorkspaceContext(req, projectId);
  const resolveProjectCommentReadWorkspaceContext = (
    req: any,
    projectId: string,
  ) => resolveLocalProjectCommentWorkspaceContext(req, projectId);
  const resolveFreshProjectCommentWorkspaceContext = async (
    req: any,
    projectId: string,
  ) => {
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    if (
      revokedTeamProjectMirrors.has(projectId)
      || binding?.resourceState === 'deleted'
    ) {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_PROJECT_PERMISSION_DENIED',
        message: 'workspace project read is not allowed',
      };
    }
    if (!binding?.workspaceId) {
      return { ok: true as const, context: null };
    }
    return verifiedWorkspaceContextForRequest(req, projectId);
  };
  const verifiedTeamMirrorScope = async (
    scope: TeamMirrorPullScope,
  ): Promise<boolean> => {
    const directory = await fetchWorkspaceDirectory().catch(() => ({
      ok: false as const,
      items: [],
    }));
    if (!directory.ok) return false;
    return directory.items.some(
      (item) =>
        item.workspaceId === scope.workspaceId
        && item.workspaceMemberId === scope.viewerMemberId
        && item.workspaceType === 'team'
        && item.memberStatus === 'active'
        && item.lifecycleState === 'active'
        && item.workspaceId === scope.resourceTeamId,
    );
  };
  const projectContentTransferStates =
    createProjectContentTransferStateStore({
      onChange: (scope, state) => {
        emitProjectEvent(scope.projectId, {
          type: 'project-content-transfer-state',
          projectId: scope.projectId,
          at: state.updatedAt,
        });
      },
    });
  let observeLegacyTeamProjectPull = async (
    _projectId: string,
    _scope: TeamMirrorPullScope,
    _version: number,
  ): Promise<void> => {};
  const collabSyncRoutes = registerCollabSyncRoutes(app, {
    collab,
    publicFilePublicationStore: createSqlitePublicFilePublicationStore(db),
    verifyWorkspaceRequest: verifiedWorkspaceContextForRequest,
    verifyWorkspaceReadRequest: verifiedWorkspaceReadContextForRequest,
    verifyWorkspaceScope: verifiedTeamMirrorScope,
    reconcileOwnerContent,
    readContentTransferState: (projectId, scope) =>
      projectContentTransferStates.read({ projectId, ...scope }),
    beginContentTransfer: (projectId, scope, version) =>
      projectContentTransferStates.begin(
        { projectId, ...scope },
        version,
      ).token,
    finishContentTransfer: (projectId, scope, token, version) => {
      projectContentTransferStates.finish(
        { projectId, ...scope },
        token,
        version,
      );
    },
    // Register-on-pull: after a member pulls a shared project, insert a local
    // project record so it appears in /api/projects and opens read-only (the
    // member is not the owner). Idempotent — an already-local project is a no-op.
    projectStore: {
      get: (projectId) => getProject(db, projectId),
      has: (projectId) => getProject(db, projectId) != null,
     register: (input) => {
       insertProject(db, {
         id: input.id,
         name: input.name,
         skillId: input.skillId,
         designSystemId: input.designSystemId,
         metadata: input.metadata,
         createdAt: input.createdAt,
         updatedAt: input.updatedAt,
         ...(input.coverDigest != null ? { coverDigest: input.coverDigest } : {}),
       });
     },
     update: (input) => {
       updateProject(db, input.id, {
         name: input.name,
         skillId: input.skillId,
         designSystemId: input.designSystemId,
         metadata: input.metadata,
         updatedAt: input.updatedAt,
         ...(input.coverDigest != null ? { coverDigest: input.coverDigest } : {}),
       });
     },
      materializeTeamMirror: (input, scope) => materializePulledTeamMirror(db, input, scope),
      materializeTeamPlaceholder: (input, scope) =>
        materializePulledTeamMirror(db, input, scope, undefined, { placeholder: true }),
      materializeAuthorizedTeamMirror: (input, scope, receipt) =>
        materializePulledTeamMirror(db, input, scope, receipt),
    },
    resolveProjectDir: async (projectId) => {
      const project = getProject(db, projectId);
      if (project) await ensureProject(PROJECTS_DIR, projectId, project.metadata);
      return resolveProjectShareDir(PROJECTS_DIR, projectId, project, resolveProjectDir);
    },
    resolvePullDir: async (projectId, metadata) => {
      const project = getProject(db, projectId);
      const transferMetadata = project?.metadata ?? metadata ?? null;
      if (!transferMetadata) throw new Error(`Project ${projectId} Vue inspection metadata is missing`);
      const projectRoot = await ensureProject(
        PROJECTS_DIR,
        projectId,
        transferMetadata ?? undefined,
      );
      return resolveProjectPullTransferDir(projectRoot, transferMetadata);
    },
    readMaterializedVersion: (projectId, scope) => {
      const authorized = getTeamProjectMaterialization(
        db,
        scope.workspaceId,
        projectId,
      );
      return latestTeamProjectMaterializationVersion(
        authorized,
        teamResourceVersions.get(
          scope.workspaceId,
          'project-content',
          teamProjectContentResourceId(projectId, scope),
        ),
        projectId,
        scope,
      );
    },
    authorizedTeamProjectPull: {
      journalDir: teamMirrorPromotionJournalDir,
    },
    writeMaterializedVersion: (projectId, scope, version) =>
      teamResourceVersions.set(
        scope.workspaceId,
        'project-content',
        teamProjectContentResourceId(projectId, scope),
        String(version),
      ),
    onLegacyPullMaterialized: (projectId, scope, version) =>
      observeLegacyTeamProjectPull(projectId, scope, version),
    resolveSharedProject,
    resolveSharedProjectOwner,
    resolveSharedProjectOwnerForStatus,
    readFailedTeamProjectBinding: (projectId) =>
      getWorkspaceProjectByProjectId(db, projectId) ?? null,
    readProjectFolderId: (projectId, workspaceId) =>
      getProjectFolderId(db, workspaceId, projectId),
    isTeamProjectRevoked: (projectId) =>
      revokedTeamProjectMirrors.has(projectId),
    // Non-destructive revocation flag for a pulled team mirror: the pull gate
    // sets it when a project has left the team (files stay on disk but stop
    // being served) and clears it on a successful re-pull. Read routes refuse to
    // serve a project once this is set.
    markTeamProjectRevoked: setTeamProjectMirrorRevoked,
    // Set/clear the unmaterialized shared-project placeholder stamp (the
    // recvqzaDvUU6B3 fresh-install wipe guard) — same non-destructive
    // metadata-flag pattern as markTeamProjectRevoked above.
    markSharedProjectPlaceholder: (projectId: string, placeholder: boolean) => {
      const project = getProject(db, projectId);
      if (!project) return;
      const metadata: Record<string, unknown> = { ...((project.metadata as Record<string, unknown> | null) ?? {}) };
      if (placeholder) {
        if (metadata[SHARED_PROJECT_PLACEHOLDER_METADATA_KEY]) return;
        metadata[SHARED_PROJECT_PLACEHOLDER_METADATA_KEY] = Date.now();
      } else {
        if (!metadata[SHARED_PROJECT_PLACEHOLDER_METADATA_KEY]) return;
        delete metadata[SHARED_PROJECT_PLACEHOLDER_METADATA_KEY];
      }
      // Raised on placeholder registration and lowered the moment a pull
      // materializes real content. Both are sync steps on someone else's
      // project — see SYNC_KEEPS_UPDATED_AT. This is the flag that made a
      // member's very first open of a shared project read 「刚刚更新」.
      updateProject(db, projectId, { metadata, updatedAt: SYNC_KEEPS_UPDATED_AT });
    },
    // Retracted-share heal (飞书 recvqA6qhV7St1): delete a placeholder record
    // whose backing hub resource turned out to be tombstoned. Re-checks the
    // placeholder stamp HERE — deletion is only ever legal for a record the
    // stamp proves contentless, so a pull that materialized real content
    // between the heal's decision and this call is never destroyed. The
    // `workspace_projects` binding (if any) goes with it via ON DELETE
    // CASCADE, and the empty content directory is removed best-effort.
    retireUnmaterializedSharedPlaceholder: (projectId: string) => {
      const project = getProject(db, projectId);
      if (!isUnmaterializedSharedPlaceholder(project)) return;
      dbDeleteProject(db, projectId);
      void removeProjectDir(PROJECTS_DIR, projectId).catch(() => {});
    },
    invalidateTeamProjectCatalog: () => {
      teamProjectsDisplayCache.invalidate();
      workspaceTeamProjectCatalog?.invalidate();
    },
    onTeamShareStateChanged: persistWorkspaceProjectVisibility,
    // See `notifyFilesChanged`'s doc comment on RegisterCollabSyncRoutesDeps
    // (recvq6CIesNvWZ): a pull's directory-replace can silently orphan the
    // project's chokidar watcher, so a successful pull notifies any open
    // FileViewer directly over the existing `file-changed` SSE channel
    // instead of depending on the watcher having survived the swap.
    notifyFilesChanged: (projectId: string) =>
      emitProjectEvent(projectId, { type: 'file-changed', path: '', kind: 'change' }),
    // A pull that replaces the "共享项目" placeholder record with the real
    // project name (registerPulledProject) changed metadata the web renders
    // from its `projects` state; push the existing `project-metadata-changed`
    // thin signal so the open view re-fetches the record instead of keeping
    // the placeholder title until a page reload (recvqhwv6RPU1j).
    notifyProjectMetadataChanged: (projectId: string) =>
      emitProjectEvent(projectId, {
        type: 'project-metadata-changed',
        projectId,
        at: Date.now(),
      }),
   ...(sharedProjectPullProfiling
     ? {
         onPullTiming: emitSharedProjectPullTiming,
       }
     : {}),
  resolveShareAccess: async (projectId, _req) => {
    // Check the HDW shared-space backend for a share record targeting
    // this project + the current user. The HDW cloud client uses a shared
    // bearer token, so the actual content pull does not check per-user
    // team membership — only this daemon-level gate does.
    try {
      const { fetchSharedWithMe } = await import('./http/hdw.js');
      const { getSharedSpaceMemberId } = await import('./ids.js');
      const { readSsoUsername } = await import('./http/hik_logins/hicoo.js');
      const shares = await fetchSharedWithMe(RUNTIME_DATA_DIR);
      const share = shares.find((s) => s.projectId === projectId);
      if (!share || !share.ownerMemberId || !share.homeWorkspaceId) return null;
      const username = readSsoUsername(RUNTIME_DATA_DIR);
      const recipientMemberId = getSharedSpaceMemberId(username);
     return {
       workspaceId: share.homeWorkspaceId,
       resourceTeamId: share.homeWorkspaceId,
       viewerMemberId: recipientMemberId || '',
       ownerMemberId: share.ownerMemberId,
       coverDigest: share.coverDigest ?? null,
     };
   } catch {
     return null;
   }
 },
 isShareAuthorizedScope: async (scope, projectId) => {
   // A scope is share-authorized when a share record exists for the
   // project and the scope's ownerMemberId matches the share's owner.
   // The viewerMemberId is a Shared Space member ID (not a home workspace
   // member ID), so it won't appear in the directory — this bypass lets
   // capturedScopeIsStillAuthorized pass for share-verified scopes.
   try {
     const { fetchSharedWithMe } = await import('./http/hdw.js');
     const shares = await fetchSharedWithMe(RUNTIME_DATA_DIR);
     // fetchSharedWithMe already filters by the current user's
     // recipient_member_id, so every share returned is for this user.
     // Match on home workspace + owner to confirm the scope is valid.
     const { getSharedSpaceMemberId } = await import('./ids.js');
     const { readSsoUsername } = await import('./http/hik_logins/hicoo.js');
     const viewerMemberId = getSharedSpaceMemberId(readSsoUsername(RUNTIME_DATA_DIR));
     return scope.viewerMemberId === viewerMemberId && shares.some((share) =>
       share.projectId === projectId
       && share.ownerMemberId === scope.ownerMemberId
       && share.homeWorkspaceId === scope.workspaceId
       && share.homeWorkspaceId === scope.resourceTeamId
       && share.access.canView && !share.access.frozen);
   } catch {
     return false;
   }
 },
 // Resolve the owner's display name + role from the collab-cloud directory so
   // /collab/status can hand the client a named "shared project" banner.
    ...(collabCloud
      ? {
          resolveOwnerDisplayName: async (
            memberId: string,
            context: WorkspaceCollabContext,
          ) => {
            const entry = await collabCloud.resolveMember(memberId, context);
            return entry ? { displayName: entry.displayName, role: entry.role } : null;
          },
        }
      : {}),
  });
  // Hub push-channel consumer for 'project-content-changed' (recvqmKQRiIlYf):
  // when a teammate publishes new content for a shared project, pull it NOW —
  // daemon-side, no open tab required — through the SAME flow the member
  // web's POST /collab/pull runs (collabSyncRoutes.pullSharedProject, which
  // also coalesces the two when they race). Every guard is fail-closed and
  // every failure degrades silently to the web's ~5s status polling, which
  // stays running untouched as the fallback; see
  // collab/proactive-content-pull.ts for the guard boundary (never pull a
  // project this member owns; an unbound first share requires an exact
  // event-workspace/active-workspace match; dedupe by hub version).
  const proactiveTeamProjectMaterializedVersion = (
    target: ProactiveContentPullTarget,
  ) => {
    const authorized = getTeamProjectMaterialization(
      db,
      target.workspaceId,
      target.projectId,
    );
    const version = latestTeamProjectMaterializationVersion(
      authorized,
      teamResourceVersions.get(
        target.workspaceId,
        'project-content',
        teamProjectContentResourceId(target.projectId, target),
      ),
      target.projectId,
      target,
    );
    return version == null ? null : String(version);
  };
  // Background pull size guard (issue #6518, incident #6512): before any
  // background lane downloads a published version, an authorize-only Vela
  // probe reads the manifest entry count; oversized versions are deferred to
  // the foreground open-project pull. Fail-closed here means PULL AS BEFORE —
  // an old CLI, a countless output, or a probe failure keeps today's
  // behavior. See collab/background-pull-size-guard.ts.
  const backgroundPullSizeGuard = createBackgroundPullSizeGuard({
    maxEntries: backgroundPullMaxEntriesFromEnv(),
    inspect: (scope, version) =>
      inspectAuthorizedTeamProjectPull({
        projectId: scope.projectId,
        scope: {
          workspaceId: scope.workspaceId,
          resourceTeamId: scope.resourceTeamId,
          viewerMemberId: scope.viewerMemberId,
          ownerMemberId: scope.ownerMemberId,
        },
        expectedVersion: version,
      }),
    onDeferred: (info) => {
      console.info(
        '[od] background shared-project pull deferred (oversized): ' +
          `projectId=${info.projectId} workspaceId=${info.workspaceId} ` +
          `version=${info.version} entries=${info.entryCount} ` +
          `maxEntries=${info.maxEntries}; opening the project pulls it on demand`,
      );
    },
    onError: (error) =>
      console.warn(
        '[od] background pull size probe failed open (pulling as before):',
        String(error),
      ),
  });
  const proactiveContentPull = createProactiveContentPull({
    assessBackgroundContentPull: (target, version) =>
      backgroundPullSizeGuard.assess(target, version),
    getLocalBinding: (projectId) => {
      const row = getWorkspaceProjectByProjectId(db, projectId) as
        | { workspaceId: string; visibility: 'personal' | 'team' }
        | null;
      if (!row) return null;
      return { workspaceId: row.workspaceId, visibility: row.visibility };
    },
    // Resolve the event/binding Workspace itself. Global active Workspace is
    // control-plane selection only and cannot retarget or cancel this pull.
    getWorkspaceIdentity: async (workspaceId) =>
      activeTeamWorkspaceIdentity(
        await resolveAuthoritativeTeamWorkspaceContext(workspaceId),
      ),
    // A witness may skip the route's pre-transport catalog gate, so only this
    // uncached authoritative lookup is allowed to mint one. The display SWR
    // owner cache remains wired everywhere else.
    resolveSharedProjectOwner: async (projectId, workspaceId) => {
      const context =
        await resolveAuthoritativeTeamWorkspaceContext(workspaceId);
      const identity = activeTeamWorkspaceIdentity(context);
      if (!context || !identity) return null;
      return resolveSharedProjectOwner(projectId, {
        workspaceId: identity.workspaceId,
        workspaceMemberId: identity.workspaceMemberId,
      });
    },
    // Catch-up reads the rich catalog exactly once per verified connection
    // (or missing-project floor). Re-check the same exact directory scope
    // after the CLI await; changing global active Workspace is irrelevant.
    listSharedProjects: async (workspaceId) => {
      if (!velaCliWorkspaceTeamProjectCatalog) return [];
      const beforeContext =
        await resolveAuthoritativeTeamWorkspaceContext(workspaceId);
      if (!beforeContext) return [];
      const principal = contextToResourceHubPrincipal(beforeContext);
      if (!principal || principal.teamId !== workspaceId) return [];
      const projects = await velaCliWorkspaceTeamProjectCatalog.list(principal);
      const afterContext =
        await resolveAuthoritativeTeamWorkspaceContext(workspaceId);
      if (!afterContext) return [];
      const afterPrincipal = contextToResourceHubPrincipal(afterContext);
      if (
        !afterPrincipal
        || afterPrincipal.teamId !== principal.teamId
        || afterPrincipal.memberId !== principal.memberId
      ) {
        return [];
      }
      return projects
        .filter((project) => project.workspaceId === workspaceId && project.access.canView)
        .map((project) => ({
          projectId: project.projectId,
          ownerMemberId: project.ownerMemberId,
        }));
    },
    hasMaterializedProject: async (projectId, target) => {
      const project = getProject(db, projectId);
      if (!project) return false;
      // Authorized Vela mirrors contain the shared project files, not the
      // local-only `.open-design/project.json`. Their exact-scope receipt is
      // the durable version proof; the live directory proves the promoted
      // namespace still exists. Both are required so a deleted tree heals,
      // while another workspace/owner's receipt can never satisfy this pull.
      if (proactiveTeamProjectMaterializedVersion(target) == null) {
        return false;
      }
      const projectDir = resolveProjectShareDir(
        PROJECTS_DIR,
        projectId,
        project,
        resolveProjectDir,
      );
      return await hasProjectContent(projectDir).catch(() => false);
    },
    materializedVersion: proactiveTeamProjectMaterializedVersion,
    // The resource is owner-scoped; the same captured team/owner principal is
    // used by the shared pull below. The member session remains the transport
    // credential, while Vela authorizes this explicit target principal.
    publishedHead: (target) =>
      collab.publishedHead(target.projectId, {
        teamId: target.resourceTeamId,
        memberId: target.ownerMemberId,
        role: 'member',
        lifecycleState: 'active',
        workspaceType: 'team',
      }),
    pullSharedProject: (target, expectedVersion) =>
      collabSyncRoutes.pullSharedProject(target.projectId, {
        workspaceId: target.workspaceId,
        resourceTeamId: target.resourceTeamId,
        viewerMemberId: target.viewerMemberId,
        ownerMemberId: target.ownerMemberId,
      }, target.authorizationWitness, expectedVersion, target.authorizedStageInvocation),
    // All Projects is a list-level surface and does not subscribe to every
    // project-scoped SSE. Once an inbound pull has actually materialized the
    // tree, nudge that surface so its failed pre-pull cover scan runs again
    // immediately instead of waiting for the 15s refresh floor.
    onPulled: async (target, version) => {
      emitWorkspaceEvent(target.workspaceId, {
        type: 'team-project-content-ready',
        projectId: target.projectId,
        workspaceId: target.workspaceId,
        at: Date.now(),
      });
    },
    ...(sharedProjectPullProfiling
      ? {
          onTiming: emitSharedProjectPullTiming,
        }
      : {}),
    onError: (error) =>
      console.warn('[od] proactive shared-project pull failed (web polling remains the fallback):', String(error)),
    onCatchUp: (event) => {
      if (
        event.phase === 'retry-scheduled' ||
        event.phase === 'retry-exhausted'
      ) {
        console.info(
          `[od] shared-project content catch-up ${event.phase} mode=${event.mode} lane=${event.lane} ` +
            `workspaceId=${event.workspaceId ?? 'unknown'} ` +
            `projectId=${event.projectId ?? 'all'} attempt=${event.attempt ?? event.failures ?? 0} ` +
            `delayMs=${event.delayMs ?? 0}`,
        );
        return;
      }
      if (event.phase === 'skipped') {
        console.info(
          `[od] shared-project content catch-up skipped mode=${event.mode} lane=${event.lane} reason=${event.reason ?? 'unknown'}`,
        );
        return;
      }
      if (event.phase === 'started') {
        console.info(
          `[od] shared-project content catch-up started mode=${event.mode} lane=${event.lane} workspaceId=${event.workspaceId ?? 'unknown'}`,
        );
        return;
      }
      console.info(
        `[od] shared-project content catch-up completed mode=${event.mode} lane=${event.lane} ` +
          `workspaceId=${event.workspaceId ?? 'unknown'} scanned=${event.scanned ?? 0} ` +
          `candidates=${event.candidates ?? 0} headChecks=${event.headChecks ?? 0} ` +
          `heads=${event.heads ?? 0} ` +
          `suppressed=${event.suppressed ?? 0} complete=${event.complete === true}`,
      );
    },
  });
  observeLegacyTeamProjectPull = (projectId, scope, version) =>
    proactiveContentPull.observeMaterialized(
      { projectId, ...scope },
      version,
    );
  // Stale-while-revalidate the member directory by explicit Workspace scope.
  // The web shell re-reads members on every navigation (and several mounted
  // consumers fetch it at once); the underlying collab-cloud read is ~1.5s, so
  // without this a home/drafts load serialized 5-7 slow member reads behind the
  // 6-connection cap. SWR serves the roster instantly after the first load and
  // refreshes in the background, so a member who joins still resolves within a
  // poll tick.
  // Same two-layer split as the catalog above: the persistent snapshot answers
  // the cold read (digest token unchanged -> serve the roster off disk), the SWR
  // above it answers the burst of consumers one navigation mounts at once.
  const teamMembersCache = collabCloud
    ? (() => {
        const snapshots = new Map<
          string,
          ReturnType<typeof createPersistentSyncCache<CollabCloudMemberDirectoryEntry[]>>
        >();
        const lists = new Map<
          string,
          ReturnType<typeof createSwrCache<CollabCloudMemberDirectoryEntry[]>>
        >();
        const read = (
          context: WorkspaceCollabContext,
        ): Promise<CollabCloudMemberDirectoryEntry[]> => {
          const scope = teamProjectsDisplayScopeFromContext(context);
          if (!scope) return Promise.resolve([]);
          const key = teamProjectsDisplayScopeKey(scope);
          let snapshot = snapshots.get(key);
          if (!snapshot) {
            const capturedContext = { ...context };
            snapshot = createPersistentSyncCache({
              face: 'members',
              fetch: () => collabCloud.listMembers(capturedContext),
              readDigest: createSyncDigestReader({
                env: process.env,
                getWorkspaceId: () => scope.workspaceId,
                onError: (error) =>
                  console.warn('[od] team members digest error:', error),
              }),
              store: collabSyncSnapshots,
              parseSnapshot: parseMemberDirectorySnapshot,
              onError: (error) =>
                console.warn('[od] team members snapshot cache error:', error),
            });
            snapshots.set(key, snapshot);
          }
          let list = lists.get(key);
          if (!list) {
            const capturedSnapshot = snapshot;
            list = createSwrCache(
              () => capturedSnapshot(),
              () => key,
              3000,
            );
            lists.set(key, list);
          }
          return list();
        };
        return Object.assign(read, {
          invalidate(context?: WorkspaceCollabContext) {
            const scope = context
              ? teamProjectsDisplayScopeFromContext(context)
              : null;
            if (scope) {
              const key = teamProjectsDisplayScopeKey(scope);
              lists.get(key)?.invalidate();
              lists.delete(key);
              snapshots.get(key)?.invalidate();
              snapshots.delete(key);
              return;
            }
            for (const list of lists.values()) list.invalidate();
            for (const snapshot of snapshots.values()) snapshot.invalidate();
            lists.clear();
            snapshots.clear();
          },
        });
      })()
    : null;
  const teamMembersForDisplay = async (
    context: WorkspaceCollabContext | null,
  ): Promise<CollabCloudMemberDirectoryEntry[]> => {
    if (!teamMembersCache) return [];
    return context ? teamMembersCache(context) : [];
  };
  const accountBillingSummary = createAccountBillingSummaryCache({
    identity: () => workspaceAccountIdentity(),
    fetch: () => fetchVelaBillingSummary({ configuredEnv: configuredAmrEnv() }),
  });
  const workspaceBillingRuntime = createWorkspaceBillingRuntimeCoordinator({
    fetchProjection: async ({ workspaceId }) => {
      try {
        // The Vela CLI sends only the Bearer credential plus workspace-id
        // candidate. Vela re-derives the member principal server-side, and
        // the runtime validates the returned member id before accepting it.
        return await fetchVelaWorkspaceBillingProjection(workspaceId, {
          configuredEnv: configuredAmrEnv(),
        });
      } catch (error) {
        if (isVelaWorkspaceAuthorizationError(error)) {
          throw new WorkspaceBillingAccessRevokedError();
        }
        throw error;
      }
    },
    onAccessRevoked: ({ workspaceId }) => {
      workspaceDirectoryAuthority.invalidate('auth_reject');
      workspaceExactAuthorityCache.invalidate(workspaceId);
      workspaceExactContextCache.invalidate(workspaceId, 'auth_reject');
    },
    onStateChange: (state) => {
      // The request that created a runtime already receives this state in its
      // response. Background catch-up/retry/poll completion needs a thin nudge
      // so old and new web clients re-read the same explicit route.
      if (!shouldEmitWorkspaceBillingRuntimeNudge(state)) return;
      emitWorkspaceEvent(state.workspaceId, {
        type: 'billing-changed',
        workspaceId: state.workspaceId,
        revision: `runtime:${state.revision}`,
        at: Date.now(),
      });
    },
    onInterestSetChange: (interests) => {
      workspaceHubSubscriptions?.setBillingInterests(
        interests.map((interest) => interest.workspaceId),
      );
    },
    onPollSuppressed: () => recordWorkspaceAuthoritySuppressedRequest({
      mode: workspaceAuthorityCacheMode,
      source: 'billing',
      reason: 'safety_floor',
    }),
  });
  /**
   * Warm or revalidate both digest faces for one exact directory-verified
   * Workspace/member identity. A UI switch uses the lightweight warm path;
   * reconnect/source-gap recovery invalidates only that scope first so a
   * still-fresh SWR entry cannot hide changes that happened while disconnected.
   */
  const refreshWorkspaceDigestFaces = async (
    workspaceId: string,
    options: { revalidate?: boolean; freshAuthority?: boolean } = {},
  ): Promise<void> => {
    if (!workspaceId) return;
    const context =
      await resolveAuthoritativeTeamWorkspaceContext(workspaceId, {
        fresh: options.freshAuthority,
      });
    if (options.revalidate) {
      const scope = teamProjectsDisplayScopeFromContext(context);
      if (scope) teamProjectsDisplayCache.invalidate(scope);
      teamMembersCache?.invalidate(context ?? undefined);
    }
    await Promise.all([
      teamProjectsForDisplay(context),
      teamMembersForDisplay(context),
    ]);
  };
  const warmWorkspaceDigestFaces = (workspaceId: string) => {
    if (!workspaceId) return;
    void refreshWorkspaceDigestFaces(workspaceId, {
      freshAuthority: true,
    }).catch(() => undefined);
  };
 let workspaceAnalyticsService: AnalyticsService | null = null;
 registerCollabContextHideSignRoutes(app, {
   serveWorkspaceContext: process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() !== 'vela',
   dataDir: RUNTIME_DATA_DIR,
   hdwTeamProjectCatalog: hdwTeamProjectCatalog,
   db: db,
   readWorkspaceActivity: () => listWorkspaceActivity(db),
   requestTeamShare: collab.requestTeamShare.bind(collab),
   projectsDir: PROJECTS_DIR,
  });
  registerVela2HideSignRoutes(app, { env: process.env, dataDir: RUNTIME_DATA_DIR });
  registerCollabContextRoutes(app, {
    workspaceContext: collab.workspaceContext,
    dataDir: RUNTIME_DATA_DIR,
    configuredEnv: configuredAmrEnv,
    verifyWorkspaceReadAuthority: verifyWorkspaceContextReadAuthority,
    readCachedWorkspaceAuthority: cachedWorkspaceContextForRequest,
    activeWorkspace,
    // A tab-local selection leaves this exact Workspace's scoped caches cold.
    // Warm only the directory-verified id announced by that request; the
    // daemon-global legacy pin is neither read nor updated.
    onWorkspaceSwitched: (workspaceId) => warmWorkspaceDigestFaces(workspaceId),
    fetchBilling: accountBillingSummary.read,
    billingRuntime: workspaceBillingRuntime,
    fetchBillingCatalog: (workspaceId) => fetchVelaBillingCatalog(workspaceId, {
      configuredEnv: configuredAmrEnv(),
    }),
    startCheckout: (input) => fetchBillingCheckoutUrl({
      ...input,
      configuredEnv: configuredAmrEnv(),
    }),
    // Same directory read the route would have made on its own, wrapped so every
    // workspace type it carries is memoized for the team-share invariant.
    listWorkspaceDirectory,
    fetchWorkspaceDirectory: fetchWorkspaceDirectoryForAccountSurface,
    fetchFreshWorkspaceDirectory: workspaceDirectoryAuthority.fresh,
    readWorkspaceActivity: () => listWorkspaceActivity(db),
    refreshWorkspaceDirectoryAfterMutation:
      workspaceDirectoryAuthority.refreshAfterMutation,
    // Reuse the shared team-projects lister (which holds the shared vela-cli
    // catalog adapter). Without this the endpoint built a fresh adapter per
    // request and re-ran the one-off `vela team-projects --help` capability
    // probe — an extra CLI spawn (and, on the current CLI, a blocking analytics
    // POST) on every workspace projects load.
    listTeamProjects: teamProjectsForRequest,
    // Expose the collab-cloud member directory so the web client can resolve
    // comment authors + owner names to a name + role.
    ...(teamMembersCache ? { listMembers: teamMembersForDisplay } : {}),
    // Collab realtime hop-2: the workspace-scoped invalidation SSE. The route
    // registers/deregisters its sink here; the poller below feeds them.
    createSseResponse,
    workspaceEventSinks,
    retainWorkspaceEventInterest: (workspaceId) =>
      workspaceHubSubscriptions?.retainEventInterest(workspaceId)
      ?? (() => undefined),
    observeWorkspace: async (req, context, properties) => {
      const service = workspaceAnalyticsService;
      const analyticsContext = readAnalyticsContext(req);
      if (!service || !analyticsContext) return;
      await service.identifyGroup({
        context: analyticsContext,
        groupType: 'workspace',
        groupKey: context.workspaceId,
        properties: properties ?? {},
      });
    },
  });
  // Reconnect/source-gap recovery belongs to the Workspace whose upstream
  // subscription observed the gap. Keep one signature state per Workspace so
  // recovering subscribed A while B is the UI selection neither compares A
  // against B's digest nor drops A's refresh.
  const scopedWorkspaceInvalidationPollers = new Map<
    string,
    ReturnType<typeof createWorkspaceInvalidationPoller>
  >();
  const workspaceInvalidationPollerFor = (workspaceIdInput: string) => {
    const workspaceId = workspaceIdInput.trim();
    let poller = scopedWorkspaceInvalidationPollers.get(workspaceId);
    if (!poller) {
      poller = createWorkspaceInvalidationPoller({
        getWorkspaceContext: async () => {
          const context =
            await resolveAuthoritativeTeamWorkspaceContext(workspaceId);
          workspaceTypes.learn(context);
          return context;
        },
        listTeamProjects: (context) => teamProjectsForDisplay(context),
        listMembers: (context) => teamMembersForDisplay(context),
        emit: (payload, context) => {
          handlePolledWorkspaceInvalidation(
            payload,
            (scopedPayload) =>
              emitWorkspaceEvent(workspaceId, scopedPayload),
            () => reconcileWorkspaceProjectsFromRemote(
              activeTeamWorkspaceIdentity(context)?.workspaceId ?? workspaceId,
            ),
          );
        },
        onTeamProjectsObserved: ({ workspaceId: observedWorkspaceId }) =>
          proactiveContentPull.advanceRecoveryFloor(observedWorkspaceId),
        onPollSuppressed: () => recordWorkspaceAuthoritySuppressedRequest({
          mode: workspaceAuthorityCacheMode,
          source: 'directory',
          reason: 'safety_floor',
        }),
        onError: (error) =>
          console.warn(
            `[od] workspace ${workspaceId} invalidation recovery error:`,
            error,
          ),
      });
      scopedWorkspaceInvalidationPollers.set(workspaceId, poller);
    }
    return poller;
  };
  const pollWorkspaceInvalidationForWorkspace = (
    workspaceIdInput: string,
  ): Promise<void> => {
    const workspaceId = workspaceIdInput.trim();
    if (!workspaceId) return Promise.resolve();
    return workspaceInvalidationPollerFor(workspaceId).pollOnce();
  };
  const workspaceAuthorityHealth = createWorkspaceAuthorityHealthCoordinator({
    mode: workspaceAuthorityCacheMode,
    catchUp: async (workspaceId) => {
      // A healthy transport is not enough to suppress legacy polling. First
      // cross a fresh directory boundary and close the exact Workspace gap.
      workspaceDirectoryAuthority.invalidate('catch_up');
      workspaceExactAuthorityCache.invalidate(workspaceId);
      workspaceExactContextCache.invalidate(workspaceId, 'catch_up');
      const directory = await fetchFreshBackgroundWorkspaceDirectory();
      const membership = directory.ok
        ? directory.items.find((item) =>
            item.workspaceId === workspaceId
            && item.memberStatus === 'active'
            && item.lifecycleState !== 'deleted')
        : undefined;
      if (!membership) {
        throw new Error('exact workspace directory catch-up was unavailable');
      }
      const exactContext = await workspaceExactContextCache.refresh(
        { workspaceId },
        'catch_up',
      );
      if (!exactContext || exactContext.workspaceId !== workspaceId) {
        throw new Error('exact workspace catch-up was unavailable');
      }
      await refreshWorkspaceDigestFaces(workspaceId, {
        revalidate: true,
      });
      await pollWorkspaceInvalidationForWorkspace(workspaceId);
      workspaceBillingRuntime.reconnect(workspaceId);
    },
    setDirectoryPollingHealthy: (workspaceId, healthy) =>
      workspaceInvalidationPollerFor(workspaceId).setRealtimeHealthy(healthy),
    setBillingPollingHealthy: (workspaceId, healthy) =>
      workspaceBillingRuntime.setRealtimeHealthy(workspaceId, healthy),
    setContextCachingHealthy: (workspaceId, healthy) => {
      workspaceExactAuthorityCache.setRealtimeHealthy(workspaceId, healthy);
      workspaceExactContextCache.setRealtimeHealthy(workspaceId, healthy);
    },
    onDecision: (input) => recordWorkspaceAuthorityDecision({
      mode: workspaceAuthorityCacheMode,
      ...input,
    }),
    onError: (error) => {
      console.warn(
        '[od] workspace authority catch-up failed; retaining legacy polling:',
        String(error),
      );
    },
  });
  // Collab realtime hop-1: cloud hub → daemon push channel. The hub emits the
  // same thin invalidation signals the web would otherwise discover by
  // polling. Every upstream stream comes from an explicit leased Workspace
  // interest; reconnect/source-gap handlers run one exact-scope poller cycle
  // to close the disconnect gap.
  const dirtyCommentProjects = new Set<string>();
  // Thin events are invalidation hints, so repeated events for one resource
  // may share refresh work. Authorization revocation and project content stay
  // outside this coordinator: both have immediate, domain-specific handling.
  const hubEventRefreshes = createEventRefreshCoordinator({
    onError: (error, key) => {
      console.warn(`[od] hub event refresh failed key=${key}:`, String(error));
    },
  });
  const workspaceDirectoryRefreshes = createEventRefreshCoordinator({
    // Directory events are account-wide and can be duplicated over several
    // Workspace streams. Preserve an immediate leading refresh plus the final
    // state while bounding a sustained storm to one upstream read per second.
    minIntervalMs: 1_000,
    onError: (error) => {
      console.warn('[od] workspace directory event refresh failed:', String(error));
    },
  });
  const directoryConnectionIdentities = new Map<string, string>();
  const directoryHealthyConnections = new Set<string>();
  const directoryConnectionKey = (
    workspaceId: string,
    identityKey: string,
  ) => `${identityKey}\0${workspaceId}`;
  const currentWorkspaceDirectoryIdentity = () =>
    workspaceAccountIdentity();
  const syncWorkspaceDirectoryRealtimeHealth = (): void => {
    const currentIdentity = currentWorkspaceDirectoryIdentity();
    workspaceDirectoryAuthority.setRealtimeHealthy(
      [...directoryHealthyConnections].some((key) =>
        key.startsWith(`${currentIdentity}\0`)),
    );
  };
  const requestWorkspaceDirectoryRefresh = (
    reason: 'event_dirty' | 'auth_reject' | 'catch_up',
    token?: string,
    expectedIdentity = currentWorkspaceDirectoryIdentity(),
  ): void => {
    workspaceDirectoryRefreshes.request(
      'workspace-directory',
      async () => {
        if (currentWorkspaceDirectoryIdentity() !== expectedIdentity) return;
        workspaceDirectoryAuthority.invalidate(reason);
        const directory = await fetchFreshBackgroundWorkspaceDirectory();
        if (currentWorkspaceDirectoryIdentity() !== expectedIdentity) return;
        if (!directory.ok) return;
        emitWorkspaceDirectoryChanged();
      },
      token,
    );
  };
  const restoreDirtyCommentProject = (projectId: string) => {
    dirtyCommentProjects.add(projectId);
    // The upstream hub event has already proved that this project changed.
    // If the daemon's eager pull lost a transient race (for example a failed
    // Vela CLI/TLS attempt), wake the open view once so its exact-scoped list
    // read can redeem the retained dirty mark immediately. That read awaits
    // its pull before serializing comments; a failed read deliberately does
    // not signal again, avoiding a retry storm while the 30s poll remains the
    // recovery floor.
    if (activeProjectEventSinks.has(projectId)) {
      emitProjectEvent(projectId, {
        type: 'comment-changed',
        projectId,
        at: Date.now(),
      });
    }
  };
  const emitTeamProjectsChanged = createTeamProjectsChangeEmitter({
    invalidateWorkspace: (workspaceId) => {
      teamProjectsDisplayCache.invalidateWorkspace(workspaceId);
      workspaceTeamProjectCatalog?.invalidateWorkspace(workspaceId);
    },
    emit: emitWorkspaceEvent,
    warmWorkspace: async (workspaceId) => {
      const context = await resolveAuthoritativeTeamWorkspaceContext(workspaceId);
      await teamProjectsForDisplay(context);
    },
  });
  const startWorkspaceHubSubscriber = (subscribedWorkspaceId: string) =>
    startHubEventsSubscriber({
    resolveEndpoint: async () => {
      // Same gating as the workspace-context provider: only the vela source
      // has a hub to subscribe to (dev daemons must not dial production).
      if (process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() !== 'vela') return null;
      return resolveVelaWorkspaceHubEventsEndpoint(
        subscribedWorkspaceId,
        process.env,
        configuredAmrEnv(),
      );
    },
    onStateChange: (state, connection) => {
      if (state === 'disconnected') {
        authoritativePresenceWorkspaces.delete(subscribedWorkspaceId);
        const identityKey =
          connection.identityKey
          ?? directoryConnectionIdentities.get(subscribedWorkspaceId);
        if (
          !identityKey
          || directoryConnectionIdentities.get(subscribedWorkspaceId)
            === identityKey
        ) {
          directoryConnectionIdentities.delete(subscribedWorkspaceId);
        }
        if (identityKey) {
          directoryHealthyConnections.delete(
            directoryConnectionKey(subscribedWorkspaceId, identityKey),
          );
        }
        syncWorkspaceDirectoryRealtimeHealth();
      }
      console.info(`[od] hub events channel ${state}`);
    },
    onAuthorityHealthChange: ({
      workspaceId,
      identityKey,
      healthy,
      capabilities,
      listenerStatus,
    }) => {
      if (
        identityKey
        && identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      const exactWorkspaceId = workspaceId ?? subscribedWorkspaceId;
      const exactIdentityKey =
        identityKey
        ?? directoryConnectionIdentities.get(exactWorkspaceId)
        ?? currentWorkspaceDirectoryIdentity();
      if (capabilities.includes(WORKSPACE_DIRECTORY_EVENTS_CAPABILITY)) {
        directoryConnectionIdentities.set(exactWorkspaceId, exactIdentityKey);
      } else {
        directoryConnectionIdentities.delete(exactWorkspaceId);
      }
      const connectionKey = directoryConnectionKey(
        exactWorkspaceId,
        exactIdentityKey,
      );
      if (
        healthy
        && capabilities.includes(WORKSPACE_DIRECTORY_EVENTS_CAPABILITY)
      ) {
        directoryHealthyConnections.add(connectionKey);
      } else {
        directoryHealthyConnections.delete(connectionKey);
      }
      syncWorkspaceDirectoryRealtimeHealth();
      recordWorkspaceAuthorityRealtimeTransition({
        mode: workspaceAuthorityCacheMode,
        healthy,
        memberEvents: capabilities.includes('workspace-member-events-v1'),
        listenerStatus: capabilities.includes(
          'workspace-event-listener-status-v1',
        ),
        sourceGap: listenerStatus?.sourceGap === true,
      });
      void workspaceAuthorityHealth.update({
        workspaceId: exactWorkspaceId,
        healthy,
      });
    },
    onConnect: ({ reconnect, workspaceId, identityKey, capabilities }) => {
      if (
        identityKey
        && identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      const verifiedWorkspaceId = workspaceId ?? subscribedWorkspaceId;
      const verifiedIdentityKey =
        identityKey ?? currentWorkspaceDirectoryIdentity();
      if (capabilities.includes(AUTHORITATIVE_PROJECT_PRESENCE_CAPABILITY)) {
        authoritativePresenceWorkspaces.add(verifiedWorkspaceId);
      } else {
        authoritativePresenceWorkspaces.delete(verifiedWorkspaceId);
      }
      if (capabilities.includes(WORKSPACE_DIRECTORY_EVENTS_CAPABILITY)) {
        const hadDirectoryCarrier = [
          ...directoryConnectionIdentities.values(),
        ].includes(verifiedIdentityKey);
        directoryConnectionIdentities.set(
          verifiedWorkspaceId,
          verifiedIdentityKey,
        );
        // One account signal is fanned to every capable stream. Only the first
        // live carrier needs a snapshot boundary; additional Workspace streams
        // would produce the same GET and are intentionally free.
        if (!hadDirectoryCarrier) {
          requestWorkspaceDirectoryRefresh(
            'catch_up',
            undefined,
            verifiedIdentityKey,
          );
        }
      }
      console.info(
        `[od] hub events workspace verified workspaceId=${workspaceId ?? 'unknown'} reconnect=${reconnect}`,
      );
      handleHubVerifiedConnection(
        verifiedWorkspaceId,
        (exactWorkspaceId) =>
          proactiveContentPull.catchUpPublishedHeads(exactWorkspaceId),
        (exactWorkspaceId) => {
          // A reconnect is closed exactly once by onReconnect below. Keep
          // this initial-connect hook from scheduling a duplicate catch-up.
          if (!reconnect) workspaceBillingRuntime.reconnect(exactWorkspaceId);
        },
      );
    },
    onDrop: ({ reason, eventName, expectedWorkspaceId, actualWorkspaceId }) => {
      console.warn(
        `[od] hub event dropped reason=${reason} event=${eventName} ` +
          `expectedWorkspaceId=${expectedWorkspaceId ?? 'unknown'} ` +
          `actualWorkspaceId=${actualWorkspaceId ?? 'unknown'}`,
      );
    },
    onAccessRevoked: ({ workspaceId, identityKey, reason }) => {
      if (
        identityKey
        && identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      const revocationReceivedAt = performance.now();
      const exactWorkspaceId = workspaceId ?? subscribedWorkspaceId;
      console.info(
        `[od] hub workspace access revoked workspaceId=${exactWorkspaceId} reason=${reason ?? 'unknown'}`,
      );
      handleHubWorkspaceAccessRevoked(
        exactWorkspaceId,
        () => pollWorkspaceInvalidationForWorkspace(exactWorkspaceId),
        () => {
          workspaceDirectoryAuthority.invalidate('auth_reject');
          workspaceExactAuthorityCache.invalidate(exactWorkspaceId);
          workspaceExactContextCache.invalidate(
            exactWorkspaceId,
            'auth_reject',
          );
        },
        (revokedWorkspaceId) =>
          workspaceBillingRuntime.revokeWorkspace(
            revokedWorkspaceId,
            'vela-access-revoked',
          ),
      );
      recordWorkspaceAuthorityRevocationClear(
        workspaceAuthorityCacheMode,
        performance.now() - revocationReceivedAt,
      );
      requestWorkspaceDirectoryRefresh(
        'auth_reject',
        `revoked:${exactWorkspaceId}`,
      );
    },
    onDirectoryEvent: (event, connection) => {
      if (
        connection.identityKey
        && connection.identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      requestWorkspaceDirectoryRefresh(
        'event_dirty',
        event.at
          ? [event.type, event.workspaceId, event.change, event.at].join(':')
          : undefined,
        connection.identityKey ?? currentWorkspaceDirectoryIdentity(),
      );
    },
    onEvent: (event, connection) => {
      if (
        connection.identityKey
        && connection.identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      const eventWorkspaceId =
        event.workspaceId ?? subscribedWorkspaceId;
      console.info(
        `[od] hub workspace event received type=${event.type} ` +
          `workspaceId=${eventWorkspaceId} ` +
          `projectId=${event.projectId ?? 'unknown'} version=${event.version ?? 'unknown'}`,
      );
      switch (event.type) {
        case 'team-projects-changed': {
          // Catalog changed (share/unshare). Refresh the display cache and
          // signal the web, AND run a real `workspace_projects`
          // reconciliation pass — see `collab/workspace-projects-reconciler.ts`.
          hubEventRefreshes.request(
            `team-projects:${eventWorkspaceId}`,
            () => handleHubTeamProjectsChanged(
              () => emitTeamProjectsChanged(
                eventWorkspaceId,
                {
                  ...(event.projectId ? { projectId: event.projectId } : {}),
                  kind: 'catalog',
                },
              ),
              () => reconcileWorkspaceProjectsFromRemote(
                eventWorkspaceId,
              ),
            ),
            hubEventRefreshToken(event),
          );
          // Hub catalog writes carry the affected project id on current Vela
          // deployments, so keep the latency-sensitive recovery targeted. An
          // older/unscoped event still refreshes and reconciles the catalog;
          // the poller's throttled 30s bounded full recovery remains its
          // safety floor.
          if (event.workspaceId && event.projectId) {
            void proactiveContentPull.materializeMissingProjects(
              event.workspaceId,
              event.projectId,
            );
          }
          break;
        }
        case 'project-metadata-changed': {
          const targetProjectId = event.projectId?.trim() ?? '';
          const emitMetadataChanged = () => {
            emitTeamProjectsChanged(
              eventWorkspaceId,
              {
                ...(event.projectId ? { projectId: event.projectId } : {}),
                kind: 'metadata',
              },
            );
            if (event.projectId) {
              emitProjectEvent(event.projectId, {
                type: 'project-metadata-changed',
                projectId: event.projectId,
                at: Date.now(),
              });
            }
          };
          hubEventRefreshes.request(
            `project-metadata:${eventWorkspaceId}:${targetProjectId || '*'}`,
            () => handleHubProjectMetadataChanged(
              emitMetadataChanged,
              targetProjectId
                ? () => reconcileWorkspaceProjectMetadataFromRemote(
                    eventWorkspaceId,
                    targetProjectId,
                  )
                : async () => false,
            ),
            hubEventRefreshToken(event),
          );
          break;
        }
        case 'comment-changed': {
          const projectId = event.projectId;
          if (!projectId) break;
          if (activeProjectEventSinks.has(projectId)) {
            // Project is open here — pull IT now instead of waiting for the
            // next poll tick; the merge emits `comment-changed` to the web.
            // A consumed dirty mark is only redeemed by a pull that actually
            // ran; on a no-op/failed pull restore it so the next comment read
            // retries instead of losing the event outright.
            dirtyCommentProjects.delete(projectId);
            void resolveBoundProjectWorkspaceContext(projectId)
              .then((context) =>
                context?.workspaceId === eventWorkspaceId
                  ? collabCloud?.pullProject(projectId, context) ?? false
                  : false,
              )
              .then((pulled) => {
                if (!pulled) restoreDirtyCommentProject(projectId);
              })
              .catch(() => restoreDirtyCommentProject(projectId));
          } else {
            // Closed project: just mark dirty. The open-project path pulls
            // immediately, and an unopened project costs zero requests.
            dirtyCommentProjects.add(projectId);
          }
          break;
        }
        case 'presence-changed': {
          if (event.projectId) {
            const projectId = event.projectId;
            markPresenceReadCacheStale(projectId, eventWorkspaceId);
            void resolveBoundProjectWorkspaceContext(projectId)
              .then((context) => {
                if (context?.workspaceId !== eventWorkspaceId) return;
                emitProjectEvent(projectId, {
                  type: 'presence-changed',
                  projectId,
                  at: Date.now(),
                });
              })
              .catch(() => undefined);
          }
          break;
        }
        case 'project-content-changed': {
          // Read-only mirrors use the proactive pull. An exact owner copy
          // uses the independent working-tree check before accepting bytes.
          if (event.projectId && canReconcileOwnerFiles(event.projectId)) {
            const projectId = event.projectId;
            const member = publishMembershipKeys.get(eventWorkspaceId);
            if (member) {
              reconcileOwnerContent(projectId, {
                teamId: eventWorkspaceId, memberId: member.memberId,
                role: 'member', lifecycleState: 'active', workspaceType: 'team',
              }, true);
            }
          }
          if (sharedProjectPullProfiling) {
            const profileReceivedAtMs = Date.now();
            emitSharedProjectPullTiming({
              phase: 'event-received',
              projectId: event.projectId ?? 'unknown',
              ...(event.version != null ? { version: event.version } : {}),
              receivedAtMs: profileReceivedAtMs,
              atMs: profileReceivedAtMs,
            });
            void proactiveContentPull.handleContentChanged({
              ...event,
              workspaceId: eventWorkspaceId,
              profileReceivedAtMs,
            });
          } else {
            void proactiveContentPull.handleContentChanged({
              ...event,
              workspaceId: eventWorkspaceId,
            });
          }
          // Keep the thin nudge for an OPEN project view so its status/banner
          // refreshes immediately rather than on the next ~5s poll tick.
          if (event.projectId && activeProjectEventSinks.has(event.projectId)) {
            emitProjectEvent(event.projectId, {
              type: 'project-metadata-changed',
              projectId: event.projectId,
              at: Date.now(),
            });
          }
          break;
        }
        case 'workspace-context-changed':
          // Cache invalidation is an authorization boundary and must happen for
          // every event in the caller's turn. Only the downstream snapshot work
          // is coalesced below.
          workspaceDirectoryAuthority.invalidate('event_dirty');
          workspaceExactAuthorityCache.invalidate(eventWorkspaceId);
          workspaceExactContextCache.invalidate(
            eventWorkspaceId,
            'event_dirty',
          );
          hubEventRefreshes.request(
            `workspace-context:${eventWorkspaceId}`,
            () => handleHubWorkspaceContextChanged(
              eventWorkspaceId,
              () => pollWorkspaceInvalidationForWorkspace(eventWorkspaceId),
            ),
            hubEventRefreshToken(event),
          );
          // Revalidate exact membership before the next billing projection.
          // A removed/rebound member must clear money and entitlement state,
          // even when no billing-specific event accompanies the roster change.
          workspaceBillingRuntime.reconnect(subscribedWorkspaceId);
          break;
        case 'workspace-members-changed':
          workspaceDirectoryAuthority.invalidate('event_dirty');
          workspaceExactAuthorityCache.invalidate(eventWorkspaceId);
          workspaceExactContextCache.invalidate(
            eventWorkspaceId,
            'event_dirty',
          );
          hubEventRefreshes.request(
            `workspace-context:${eventWorkspaceId}`,
            () => handleHubWorkspaceContextChanged(
              eventWorkspaceId,
              () => pollWorkspaceInvalidationForWorkspace(eventWorkspaceId),
            ),
            hubEventRefreshToken(event),
          );
          // A role update or removal changes both authorization and the
          // billing member projection even when no billing event accompanies
          // the roster mutation.
          workspaceBillingRuntime.reconnect(subscribedWorkspaceId);
          break;
        case 'billing-changed':
          accountBillingSummary.invalidate(accountBillingInvalidationToken(event));
          workspaceBillingRuntime.invalidate({
            domain: 'legacy',
            ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
            ...(event.revision ? { revision: event.revision } : {}),
            ...(event.revisionClock ? { revisionClock: event.revisionClock } : {}),
            reason: 'vela-billing-changed',
          });
          hubEventRefreshes.request(
            `billing-signal:${eventWorkspaceId}`,
            () => {
              emitWorkspaceEvent(eventWorkspaceId, {
                type: 'billing-changed',
                workspaceId: eventWorkspaceId,
                ...(event.revision ? { revision: event.revision } : {}),
                at: Date.now(),
              });
            },
            hubEventRefreshToken(event),
          );
          break;
        case 'billing-subscription-changed':
          if (!event.workspaceId) break;
          accountBillingSummary.invalidate(accountBillingInvalidationToken(event));
          workspaceBillingRuntime.invalidate({
            domain: 'subscription',
            workspaceId: event.workspaceId,
            ...(event.revision ? { revision: event.revision } : {}),
            ...(event.revisionClock ? { revisionClock: event.revisionClock } : {}),
            reason: 'vela-billing-subscription-changed',
          });
          hubEventRefreshes.request(
            `billing-signal:${event.workspaceId}`,
            () => {
              emitWorkspaceEvent(event.workspaceId!, {
                type: 'billing-subscription-changed',
                workspaceId: event.workspaceId!,
                ...(event.revision ? { revision: event.revision } : {}),
                at: Date.now(),
              });
            },
            hubEventRefreshToken(event),
          );
          break;
        case 'wallet-balance-changed':
          if (!event.workspaceId || !event.workspaceMemberId) break;
          accountBillingSummary.invalidate(accountBillingInvalidationToken(event));
          workspaceBillingRuntime.invalidate({
            domain: 'wallet',
            workspaceId: event.workspaceId,
            workspaceMemberId: event.workspaceMemberId,
            ...(event.revision ? { revision: event.revision } : {}),
            ...(event.revisionClock ? { revisionClock: event.revisionClock } : {}),
            reason: 'vela-wallet-balance-changed',
          });
          hubEventRefreshes.request(
            `billing-signal:${event.workspaceId}:${event.workspaceMemberId}`,
            () => {
              emitWorkspaceEvent(event.workspaceId!, {
                type: 'wallet-balance-changed',
                workspaceId: event.workspaceId!,
                workspaceMemberId: event.workspaceMemberId!,
                ...(event.revision ? { revision: event.revision } : {}),
                at: Date.now(),
              });
            },
            hubEventRefreshToken(event),
          );
          break;
        case 'team-resources-changed': {
          // Project publish/retract operations are Resource Hub mutations and
          // therefore arrive on this generic event family. Projects have their
          // own binding model and non-destructive mirror quarantine; the
          // generic resource coordinator intentionally handles only design
          // systems, plugins, and skills.
          if (event.resourceKind === 'project') {
            hubEventRefreshes.request(
              `team-projects:${eventWorkspaceId}`,
              () => handleHubTeamProjectsChanged(
                () => emitTeamProjectsChanged(
                  eventWorkspaceId,
                  {
                    ...(event.projectId ? { projectId: event.projectId } : {}),
                    kind: 'catalog',
                  },
                ),
                () => reconcileWorkspaceProjectsFromRemote(eventWorkspaceId),
              ),
              hubEventRefreshToken(event),
            );
            break;
          }
          // A design-system/plugin/skill resource was shared (moved the
          // 'published' ref) or retracted (removed) on the resource hub.
          // `resourceKind` routes to just that kind's reconciler instead of
          // re-checking all of them on every event — see
          // `reconcileTeamResourcesFromRemote` below (declared
          // later in this function; referencing it here is safe because this
          // callback only ever RUNS once an actual SSE event arrives, well
          // after the rest of `startServer`'s synchronous setup — including
          // that declaration — has completed).
          hubEventRefreshes.request(
            `team-resources:${eventWorkspaceId}:${event.resourceKind ?? '*'}`,
            () => reconcileTeamResourcesFromRemote(
              event.resourceKind,
              eventWorkspaceId,
              'push',
              event.resourceId,
            ),
            hubEventRefreshToken(event),
          );
          break;
        }
      }
    },
    onReconnect: (connection) => {
      if (
        connection.identityKey
        && connection.identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      // Close the disconnect gap: one catch-up cycle over the same reads the
      // pollers watch, plus a comment pull for open projects.
      void refreshWorkspaceDigestFaces(
        subscribedWorkspaceId,
        { revalidate: true },
      )
        .then(() =>
          pollWorkspaceInvalidationForWorkspace(subscribedWorkspaceId),
        )
        .catch(() => undefined);
      void reconcileWorkspaceProjectsFromRemote(subscribedWorkspaceId)
        .catch(() => undefined);
      void proactiveContentPull.catchUpPublishedHeads(subscribedWorkspaceId)
        .catch(() => undefined);
      void collabCloud?.pollOnce().catch(() => undefined);
      workspaceBillingRuntime.reconnect(subscribedWorkspaceId);
      // Same catch-up principle for the design-system/plugin/skill resource
      // reconciler: a missed 'team-resources-changed' push during the
      // disconnect window is closed by one full re-check across every kind
      // this daemon drives it for (no resourceKind => reconcile all).
      void reconcileTeamResourcesFromRemote(undefined, subscribedWorkspaceId, 'catch-up')
        .catch(() => undefined);
    },
    onSourceGap: ({ workspaceId, identityKey, listenerEpoch }) => {
      if (
        identityKey
        && identityKey !== currentWorkspaceDirectoryIdentity()
      ) {
        return;
      }
      console.warn(
        `[od] hub source gap detected listenerEpoch=${listenerEpoch} ` +
          `workspaceId=${workspaceId ?? 'unknown'}`,
      );
      const exactWorkspaceId = workspaceId ?? subscribedWorkspaceId;
      requestWorkspaceDirectoryRefresh(
        'catch_up',
        `source-gap:${listenerEpoch}`,
        identityKey ?? currentWorkspaceDirectoryIdentity(),
      );
      void refreshWorkspaceDigestFaces(exactWorkspaceId, { revalidate: true })
        .then(() => pollWorkspaceInvalidationForWorkspace(exactWorkspaceId))
        .catch(() => undefined);
      void reconcileWorkspaceProjectsFromRemote(exactWorkspaceId)
        .catch(() => undefined);
      void proactiveContentPull.catchUpPublishedHeads(exactWorkspaceId)
        .catch(() => undefined);
      workspaceBillingRuntime.reconnect(exactWorkspaceId);
      void collabCloud?.pollOnce().catch(() => undefined);
      void reconcileTeamResourcesFromRemote(undefined, exactWorkspaceId, 'catch-up')
        .catch(() => undefined);
    },
    onError: (error) => {
      console.warn('[od] hub events channel error (will reconnect):', String(error));
    },
  });
  workspaceHubSubscriptions = createWorkspaceHubSubscriptionManager({
    start: startWorkspaceHubSubscriber,
  });
  workspaceHubSubscriptions.setBillingInterests(
    workspaceBillingRuntime.interestedKeys().map((interest) => interest.workspaceId),
  );

  registerTeamResourceRoutes(app, { teamResources: collab.teamResources });

  // Team resource sharing is request-scoped. The browser's explicit Workspace
  // headers choose a membership, then the signed-in account's authoritative
  // directory supplies the principal and permissions. Never consult the
  // daemon-wide active Workspace here: another tab may switch it while this
  // request is awaiting the hub.
  const rememberedTeamResourceScopes = createRememberedTeamResourceScopes();
  const rememberTeamResourceScope = (
    scope: TeamResourceRequestScope,
  ): TeamResourceRequestScope => {
    return rememberedTeamResourceScopes.remember(scope);
  };
  const resolveTeamResourceScope = async (req: any) => {
    const verified = await verifyExplicitWorkspaceRequestContext({
      req,
      requireTeam: true,
    });
    if (!verified.ok) return verified;
    const scope = teamResourceRequestScopeFromContext(verified.context);
    if (!scope) {
      return {
        ok: false as const,
        status: 403 as const,
        code: 'WORKSPACE_ACCESS_DENIED',
        message: 'the requested workspace is not available to this member',
      };
    }
    return {
      ok: true as const,
      scope: rememberTeamResourceScope(scope),
    };
  };
  const resolveTeamResourceScopeForWorkspaceId = async (
    workspaceId: string,
  ): Promise<TeamResourceRequestScope | null> => {
    const requestedWorkspaceId = workspaceId.trim();
    if (!requestedWorkspaceId) return null;
    const directory = await fetchWorkspaceDirectory().catch(() => ({
      ok: false,
      items: [],
    }));
    if (!directory.ok) return null;
    const scope = teamResourceRequestScopeForWorkspaceId(
      directory.items,
      requestedWorkspaceId,
    );
    return scope;
  };
  const teamResourceScopeStillAuthorized = async (
    scope: TeamResourceRequestScope,
  ): Promise<boolean> => {
    const refreshed = await resolveTeamResourceScopeForWorkspaceId(
      scope.principal.teamId,
    );
    return Boolean(
      refreshed &&
      refreshed.principal.teamId === scope.principal.teamId &&
      refreshed.principal.memberId === scope.principal.memberId &&
      refreshed.principal.lifecycleState === 'active',
    );
  };
  const teamResourceStillShared = async (
    kind: 'design_system' | 'plugin' | 'skill',
    resource: TeamResourceShareRecord,
    scope: TeamResourceRequestScope,
  ): Promise<boolean> => {
    const stdout = await readSharedTeamResourceListing(scope.principal.teamId, hdwCloudClient);
    const idPrefix = kind === 'design_system' ? 'ds' : kind;
    const sanitizeResourceSegment = (value: string) =>
      value.replace(/[^a-zA-Z0-9_-]/g, '-');
    const expectedHubId =
      resource.hubResourceId ??
      `${idPrefix}-${sanitizeResourceSegment(scope.principal.teamId)}-${sanitizeResourceSegment(resource.id)}`;
    const parsed = JSON.parse(stdout) as {
      resources?: Array<{
        id?: unknown;
        kind?: unknown;
        deletedAt?: unknown;
        metadata?: unknown;
      }>;
    };
    return (parsed.resources ?? []).some((candidate) => {
      if (candidate.kind !== kind || candidate.deletedAt != null) return false;
      return candidate.id === expectedHubId;
    });
  };
  const pullSharedTeamResource = async (
    workspaceId: string,
    kind: 'plugin' | 'skill',
    resourceId: string,
    dir: string,
    scope: TeamResourceRequestScope,
  ): Promise<void> => {
    if (!shouldUseHdwHttpResourceTransport()) {
      await teamResourcePullBatcher.pull({ workspaceId, kind, resourceId, dir, ref: 'published' });
      return;
    }
    if (!hdwCloudClient) throw new Error('HDW resource transport is unavailable');
    const adapter = createHdwHttpResourceAdapter({
      client: hdwCloudClient,
      kind,
      resolveProjectDir: () => dir,
      resourceIdFor: () => resourceId,
      hasTeamIdentity: () => true,
    });
    const pulled = await adapter.pull?.({ projectId: resourceId, principal: scope.principal });
    if (!pulled) throw new Error('shared resource is unavailable');
  };
  async function syncSharedTeamPlugin(
    resource: TeamResourceShareRecord,
    scope: TeamResourceRequestScope,
  ): Promise<void> {
    const workspaceId = scope.principal.teamId;
    const isOwnedByCurrentMember =
      typeof resource.ownerMemberId === 'string' &&
      resource.ownerMemberId === scope.principal.memberId;
    if (isOwnedByCurrentMember) return;
    const hubResourceId =
      resource.hubResourceId ??
      `plugin-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${resource.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const targetDir = teamResourceMaterializationDir(
      PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
      workspaceId,
      resource.id,
      resource.id,
    );
    const bindingResourceId = workspaceTeamPluginBindingResourceId(
      workspaceId,
      resource.id,
    );
    const captureActivationFence = (): string | null =>
      workspaceTeamPluginBindingActivationFence(db, workspaceId, resource.id);
    const markTeamSynced = (): boolean => {
      const existingBinding = getWorkspaceResourceByResourceId(
        db,
        'plugin',
        bindingResourceId,
      );
      if (
        existingBinding &&
        (existingBinding.workspaceId !== workspaceId ||
          existingBinding.visibility !== 'team')
      ) {
        return false;
      }
      ensureWorkspaceResource(db, 'plugin', workspaceId, bindingResourceId, {
        visibility: 'team',
        resourceState: 'active',
        createdByWorkspaceMemberId: scope.principal.memberId,
        updatedByWorkspaceMemberId: scope.principal.memberId,
        resourceHubResourceId: hubResourceId,
      });
      updateWorkspaceResource(db, 'plugin', workspaceId, bindingResourceId, {
        visibility: 'team',
        resourceState: 'active',
        updatedByWorkspaceMemberId: scope.principal.memberId,
        resourceHubResourceId: hubResourceId,
      });
      return true;
    };
    if (
      fs.existsSync(targetDir) &&
      resource.versionId &&
      teamResourceVersions.get(workspaceId, 'plugin', resource.id) === resource.versionId
    ) {
      await activateWorkspaceTeamPluginIfStillShared({
        captureActivationFence,
        stillShared: () => teamResourceStillShared('plugin', resource, scope),
        activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
        activate: markTeamSynced,
      });
      return;
    }
    const existing = getInstalledPlugin(db, resource.id);
    const remoteDescription = typeof resource.description === 'string' ? resource.description.trim() : '';
    const localDescription = typeof existing?.manifest?.description === 'string'
      ? existing.manifest.description.trim()
      : '';
    if (fs.existsSync(targetDir) && !resource.versionId && (!remoteDescription || localDescription === remoteDescription)) {
      await activateWorkspaceTeamPluginIfStillShared({
        captureActivationFence,
        stillShared: () => teamResourceStillShared('plugin', resource, scope),
        activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
        activate: markTeamSynced,
      });
      return;
    }

    try {
      const materialized = await materializeWorkspaceScopedTeamResource({
        kindRoot: PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
        storageName: resource.id,
        identity: {
          kind: 'plugin',
          workspaceId,
          resourceId: resource.id,
          hubResourceId,
        },
        pullInto: (stagedFolder) =>
          pullSharedTeamResource(workspaceId, 'plugin', hubResourceId, stagedFolder, scope),
        verifyWorkspaceScope: () => teamResourceScopeStillAuthorized(scope),
        verifyStillShared: () => teamResourceStillShared('plugin', resource, scope),
      });
      if (materialized.status !== 'committed') return;
      const activated = await resolveAndActivateWorkspaceTeamPlugin({
        resolve: async () => {
          const resolved = await resolvePluginFolder({
            folder: materialized.targetDir,
            folderId: resource.id,
            sourceKind: 'user',
            source: teamResourceSourceKey({
              kind: 'plugin',
              workspaceId,
              resourceId: resource.id,
            }),
          });
          if (!resolved.ok) {
            console.warn(
              `[team-resources] failed to register shared plugin ${resource.id}: ${resolved.errors.join('; ')}`,
            );
            return null;
          }
          return resolved.record;
        },
        captureActivationFence,
        stillShared: () => teamResourceStillShared('plugin', resource, scope),
        activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
        activate: markTeamSynced,
      });
      if (!activated) return;
      if (resource.versionId) {
        await teamResourceVersions.set(
          workspaceId,
          'plugin',
          resource.id,
          resource.versionId,
        );
      }
    } catch (error) {
      console.warn(
        `[team-resources] failed to pull shared plugin ${resource.id}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  async function syncSharedTeamSkill(
    resource: TeamResourceShareRecord,
    scope: TeamResourceRequestScope,
    cloudInstall = false,
    homeWorkspaceId?: string,
    existingInstall?: { workspaceId: string; installerId: string },
  ): Promise<string | undefined> {
    const dirId = stripPrefixAndValidateId(
      resource.id,
      resource.id.startsWith('user:') ? 'user:' : '',
    );
    if (!dirId) {
      if (cloudInstall) throw new Error('Invalid Skill installation identity');
      return;
    }
    const accountScope = cloudInstall ? accountResourceScope(RUNTIME_DATA_DIR) : null;
    const workspaceId = existingInstall?.workspaceId ?? accountScope?.workspaceId ?? scope.principal.teamId;
    const installerId = existingInstall?.installerId ?? accountScope?.workspaceMemberId ?? scope.principal.memberId;
    let installedVersionId = resource.versionId;
    const targetDir = teamResourceMaterializationDir(USER_SKILLS_DIR, workspaceId, resource.id, dirId);
    const hubResourceId =
      resource.hubResourceId ??
      `skill-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${resource.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
   const isOwnedByCurrentMember =
     typeof resource.ownerMemberId === 'string' &&
     resource.ownerMemberId === scope.principal.memberId;
   // The hub naming this member as owner is not proof that this device
   // still has the author's local source. A fresh data root (or a second
   // device) must pull the published copy just like any teammate. Skip
   // only when the local directory AND a valid Personal binding are both
   // present — same rule as syncSharedTeamDesignSystem's
   // ownedDesignSystemSourceIsReady.
   const ownerLocalSourceReady =
     isOwnedByCurrentMember
     && fs.existsSync(path.join(USER_SKILLS_DIR, dirId))
     && (() => {
       const ownerBinding = getWorkspaceResourceByResourceId(db, 'skill', resource.id);
       return Boolean(
         ownerBinding
         && ownerBinding.workspaceId === workspaceId
         && ownerBinding.visibility === 'personal'
         && ownerBinding.resourceState !== 'deleted'
         && ownerBinding.createdByWorkspaceMemberId === scope.principal.memberId,
       );
     })();
   const bindingResourceId = workspaceTeamSkillBindingResourceId(
      workspaceId,
      resource.id,
    );
    const captureActivationFence = (): string | null =>
      workspaceTeamSkillBindingActivationFence(db, workspaceId, resource.id);
    // Cloud-installed skills are not in the `vela shared` team-sharing list,
    // so teamResourceStillShared always returns false for them. Bypass the
    // stillShared gate entirely and call markTeamSynced directly, mirroring
    // syncSharedTeamDesignSystem's pattern.
    const hdwInstall = cloudInstall && shouldUseHdwHttpResourceTransport(process.env);
    const stillShared = hdwInstall
      ? async (): Promise<boolean> => true
      : () => teamResourceStillShared('skill', resource, scope);
    // Claim the pulled copy for the workspace whose hub served it — a
    // team-shared skill is workspace-owned by construction, same rule
    // syncSharedTeamDesignSystem's markTeamSynced already ships (#145).
    // Fills the gap this resource type previously had no binding row at
    // all: `enforceSkillWorkspaceMutation` (routes/static-resource.ts) and
    // `listSkills`'s workspace filter (skills.ts) both read this row.
   function markTeamSynced(): boolean {
     if (!workspaceId) return false;
     const existingBinding = getWorkspaceResourceByResourceId(
        db,
        'skill',
        bindingResourceId,
      );
      if (
        existingBinding
        && (
          existingBinding.workspaceId !== workspaceId
          || existingBinding.visibility !== 'team'
        )
      ) return false;
      ensureWorkspaceResource(db, 'skill', workspaceId, bindingResourceId, {
        visibility: 'team',
        resourceState: 'active',
        createdByWorkspaceMemberId: resource.ownerMemberId ?? scope.principal.memberId,
        updatedByWorkspaceMemberId: installerId,
        resourceHubResourceId: hubResourceId,
        installationSource: cloudInstall ? 'community' : null,
      });
      updateWorkspaceResource(db, 'skill', workspaceId, bindingResourceId, {
        visibility: 'team',
        resourceState: 'active',
        updatedByWorkspaceMemberId: installerId,
        resourceHubResourceId: hubResourceId,
        installationSource: cloudInstall ? 'community' : null,
      });
      return true;
    }
   // Explicit cloud installs always read the remote snapshot. These local
   // shortcuts are only for background synchronization of team resources.
   if (!cloudInstall && ownerLocalSourceReady) return;
   if (
     !cloudInstall &&
     fs.existsSync(targetDir) &&
      workspaceId &&
      resource.versionId &&
    teamResourceVersions.get(workspaceId, 'skill', resource.id) === resource.versionId
  ) {
      await activateWorkspaceTeamSkillIfStillShared({
          captureActivationFence,
          stillShared,
          activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
          activate: markTeamSynced,
      });
      return;
    }
  if (!cloudInstall && fs.existsSync(targetDir) && !resource.versionId) {
      await activateWorkspaceTeamSkillIfStillShared({
          captureActivationFence,
          stillShared,
          activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
          activate: markTeamSynced,
      });
      return;
    }

    try {
      const materialized = await materializeWorkspaceScopedTeamResource({
        kindRoot: USER_SKILLS_DIR,
        storageName: dirId,
        identity: {
          kind: 'skill',
          workspaceId,
          resourceId: resource.id,
          hubResourceId,
        },
        pullInto: hdwInstall
          ? async (stagedFolder) => {
              const result = await hdwCloudClient?.pullResource(homeWorkspaceId || scope.principal.teamId, hubResourceId, 'published');
              if (!result) throw new Error('cloud skill not found on hub');
              for (const entry of result.manifest.entries) {
                const normalized = entry.path.replaceAll('\\', '/');
                if (/^(?:\/|[a-zA-Z]:)/u.test(normalized) || normalized.split('/').some((s) => !s || s === '..' || s === '.')) {
                  throw new Error('Skill package contains an invalid file path');
                }
                const blob = await hdwCloudClient.downloadBlob(homeWorkspaceId || scope.principal.teamId, entry.digest);
                const filePath = path.join(stagedFolder, normalized);
                await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
                await fs.promises.writeFile(filePath, blob, { mode: entry.mode ?? 0o644 });
              }
              const manifest = await fs.promises.readFile(path.join(stagedFolder, 'SKILL.md'), 'utf8');
              if (!parseFrontmatter(manifest).body.trim()) throw new Error('Skill package has no workflow instructions');
              installedVersionId = result.versionId;
            }
          : (stagedFolder) =>
              pullSharedTeamResource(workspaceId, 'skill', hubResourceId, stagedFolder, scope),
        verifyWorkspaceScope: () => teamResourceScopeStillAuthorized(scope),
        verifyStillShared: stillShared,
      });
      if (materialized.status !== 'committed') {
        if (cloudInstall) throw new Error('Skill installation did not commit');
        return;
      }
      if (cloudInstall) {
        if (!markTeamSynced()) throw new Error('Skill installation binding did not commit');
      } else {
        const activated = await resolveAndActivateWorkspaceTeamSkill({
          resolve: async () => {
            const resolved = await listSkills([
              teamResourceWorkspaceRoot(USER_SKILLS_DIR, workspaceId),
            ]);
            return resolved.find(
              (skill) => skill.id === resource.id && skill.dir === materialized.targetDir,
            ) ?? null;
          },
          captureActivationFence,
          stillShared,
          activationFenceIsCurrent: (fence) => captureActivationFence() === fence,
          activate: markTeamSynced,
        });
        if (!activated) return;
      }
      if (workspaceId && installedVersionId) {
        await teamResourceVersions.set(
          workspaceId,
          'skill',
          resource.id,
          installedVersionId,
        );
      }
      return installedVersionId;
    } catch (error) {
      if (cloudInstall) throw error;
      console.warn(
        `[team-resources] failed to pull shared skill ${resource.id}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  // Stale-while-revalidate a kind's `/team` listing (hub read + resource
  // materialization) keyed on the verified Workspace/member scope. The
  // workspace shell reads all three kinds on navigation; without this each read
  // re-hit the hub on the request path (~1.5-2.5s each) and serialized behind
  // the browser's 6-connection cap. Materialization still runs, but on the
  // background refresh rather than the hot read.
  //
  // `invalidate()` is consumed by registerTeamResourceShareRoutes' share/
  // unshare handlers below (a local mutation this daemon just made). It has to
  // drop TWO layers, not one: this cache's own parsed-and-materialized entry,
  // AND `sharedTeamResourcesCommand` underneath it — `share.sharedResources()`
  // reads the raw `vela shared --json` listing through that second SWR cache
  // (shared by all three kinds), so a bare reset of this layer alone would
  // still hand the immediate post-share/unshare refetch the pre-change hub
  // listing for up to that cache's own freshMs.
  const sharedTeamResourcesCommands = new Map<
    string,
    ReturnType<typeof createSwrCache<string>>
  >();
  const sharedTeamResourcesCommand = Object.assign(
    async (workspaceId: string): Promise<string> => {
      const key = workspaceId.trim();
      if (!key) throw new Error('explicit workspace scope is required');
      let command = sharedTeamResourcesCommands.get(key);
      if (!command) {
        command = createSwrCache(
          async () => {
            return readSharedTeamResourceListing(key, hdwCloudClient);
          },
          () => JSON.stringify([workspaceAccountIdentity(), key]),
          3000,
        );
        sharedTeamResourcesCommands.set(key, command);
      }
      return command();
    },
    {
      invalidate(workspaceId: string) {
        const key = workspaceId.trim();
        sharedTeamResourcesCommands.get(key)?.invalidate();
        sharedTeamResourcesCommands.delete(key);
      },
    },
  );
  // ONE materialization budget for the whole daemon, not one per resource kind.
  // Design systems, plugins, and skills are three separate listing caches that
  // a single client poll refreshes together, so a gate owned by each cache
  // would bound each kind on its own and let the real peak reach the cap times
  // three. The gate lives here, at the composition root, because here is the
  // only place that can see all three.
  const teamResourceMaterializationGate = new ConcurrencyGate(
    COLLAB_VELA_FANOUT_CONCURRENCY,
  );
  const teamResourcePullBatcher = createVelaResourcePullBatcher();
  const cachedTeamResourceList = (
    share: TeamResourceShareService,
    sync?: (
      resource: TeamResourceShareRecord,
      scope: TeamResourceRequestScope,
    ) => Promise<void>,
  ) =>
    createTeamResourceListCache({
      share,
      ...(sync ? { sync } : {}),
      gate: teamResourceMaterializationGate,
      invalidateSharedCommand: (workspaceId) =>
        sharedTeamResourcesCommand.invalidate(workspaceId),
    });
  const runTeamResourceCommand = async (
    args: string[],
    workspaceId?: string,
    readOptions?: TeamResourceSharedReadOptions,
  ) => {
    if (args.length === 2 && args[0] === 'shared' && args[1] === '--json') {
      if (!workspaceId?.trim()) throw new Error('explicit workspace scope is required');
      if (readOptions?.authoritative) {
        return readSharedTeamResourceListing(workspaceId, hdwCloudClient);
      }
      return sharedTeamResourcesCommand(workspaceId);
    }
    const { runVelaResourceCommand } = await import('./collab/vela-cli-resource-adapter.js');
    return runVelaResourceCommand(args, workspaceId);
  };

  const pluginsTeamShare = createTeamResourceShareService({
    kind: 'plugin',
    idPrefix: 'plugin',
    resolveDir: (id) => {
      const plugin = getInstalledPlugin(db, id);
      if (!plugin || typeof plugin.fsPath !== 'string') throw new Error('plugin not found');
      return plugin.fsPath;
    },
    describeResource: (id) => {
      const plugin = getInstalledPlugin(db, id);
      if (!plugin) return null;
      return {
        localId: id,
        title: plugin.manifest?.title ?? plugin.manifest?.name ?? plugin.title ?? id,
        ...(plugin.manifest?.description ? { description: plugin.manifest.description } : {}),
      };
    },
    run: runTeamResourceCommand,
    hdwClient: hdwCloudClient,
  });
  const pluginsTeamList = cachedTeamResourceList(
    pluginsTeamShare,
    syncSharedTeamPlugin,
  );
  registerTeamResourceShareRoutes(app, {
    basePath: 'plugins',
    resolveScope: resolveTeamResourceScope,
    authorizeShare: (id, scope) => {
      const binding = getWorkspaceResourceByResourceId(db, 'plugin', id);
      return Boolean(
        binding
        && binding.workspaceId === scope.principal.teamId
        && binding.visibility === 'personal'
        && binding.resourceState === 'active'
        && binding.createdByWorkspaceMemberId === scope.principal.memberId
      );
    },
    syncSharedResource: syncSharedTeamPlugin,
    share: pluginsTeamShare,
    listTeam: pluginsTeamList,
  });
  const skillsTeamShare = createTeamResourceShareService({
    kind: 'skill',
    idPrefix: 'skill',
    resolveDir: async (id) => {
      const skill = findSkillById(await listAllSkills(), id);
      if (!skill || typeof skill.dir !== 'string') throw new Error('skill not found');
      return skill.dir;
    },
    describeResource: async (id) => {
      const skill = findSkillById(await listAllSkills(), id);
      if (!skill) return null;
      return {
        localId: id,
        title: skill.name || id,
        ...(skill.description ? { description: skill.description } : {}),
      };
    },
    run: runTeamResourceCommand,
    hdwClient: hdwCloudClient,
  });
  // Team discovery never installs or updates Skills; local state is read fresh.
  const skillsTeamList = Object.assign(
    (scope: TeamResourceRequestScope) => listTeamSkillCatalog({
      scope, useHdw: shouldUseHdwHttpResourceTransport(process.env), client: hdwCloudClient,
      share: skillsTeamShare, readDirectory: fetchWorkspaceDirectoryForAccountSurface,
      listInstalled: () => listAllSkills({ workspaceId: scope.principal.teamId,
        workspaceMemberId: scope.principal.memberId }),
      versions: teamResourceVersions,
    }),
    { invalidate: (scope: TeamResourceRequestScope) =>
      sharedTeamResourcesCommand.invalidate(scope.principal.teamId) },
  );
  registerTeamResourceShareRoutes(app, {
    basePath: 'skills',
    resolveScope: resolveTeamResourceScope,
    authorizeShare: async (id, scope) => {
      const account = accountResourceScope(RUNTIME_DATA_DIR);
      if (account) {
        const directory = await fetchWorkspaceDirectoryForAccountSurface();
        if (!directory.items.some((item) => item.isDefaultTeam && item.workspaceId === scope.principal.teamId
          && item.workspaceMemberId === scope.principal.memberId)) return false;
      }
      const binding = getWorkspaceResourceByResourceId(db, 'skill', id);
      return Boolean(
        binding
        && (binding.workspaceId === (account?.workspaceId ?? scope.principal.teamId)
          || accountOwnsLegacyResource(RUNTIME_DATA_DIR, String(binding.workspaceId), binding.createdByWorkspaceMemberId))
        && binding.visibility === 'personal'
        && binding.resourceState === 'active'
        && (binding.createdByWorkspaceMemberId === (account?.workspaceMemberId ?? scope.principal.memberId)
          || accountOwnsLegacyResource(RUNTIME_DATA_DIR, String(binding.workspaceId), binding.createdByWorkspaceMemberId))
      );
    },
    share: skillsTeamShare,
    listTeam: skillsTeamList,
  });
  app.post('/api/community/stats/record', async (req: any, res: any) => {
    if (!isLocalSameOrigin(req, resolvedPort)) {
      return res.status(403).json({ error: 'cross-origin request rejected' });
    }
    const verified = await verifyExplicitWorkspaceRequestContext({ req, requireTeam: false });
    if (!verified.ok) {
      return res.status(verified.status).json({ error: verified.code, message: verified.message });
    }
    if (!hdwCloudClient) {
      return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
    }
    const resourceType = req.body?.resourceType;
    const resourceId = typeof req.body?.resourceId === 'string' ? req.body.resourceId.trim() : '';
    const metric = req.body?.metric;
    if (!['project', 'skill', 'mcp', 'tool'].includes(resourceType) || !resourceId || !['preview', 'action'].includes(metric)) {
      return res.status(400).json({ error: 'INVALID_COMMUNITY_STAT' });
    }
    try {
      const { readSsoUsername } = await import('./http/hik_logins/hicoo.js');
      const username = readSsoUsername(RUNTIME_DATA_DIR)?.trim().toLowerCase() || '';
      const identity = username || verified.context.workspaceMemberId;
      const identityScope = username ? 'user' : 'member';
      const actorKey = `${identityScope}:${createHash('sha256').update(identity).digest('hex')}`;
      const result = await hdwCloudClient.recordCommunityStat({
        resourceType,
        resourceId,
        metric,
        actorKey,
      });
      res.json(result);
    } catch (err: any) {
      if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
      res.status(502).json({ error: err instanceof Error ? err.message : 'community stat record failed' });
    }
  });

 // ---- Cloud skill catalog: browse HDW resources and install on demand ----
  // Cross-workspace skill restore: search the MAAS skillhub global catalog
  // first (no workspace context required), then fall back to HDW cloud
  // resources within the caller's workspace (workspace-scoped, requires
  // workspace headers). If found in either source, install locally so the
  // skill appears in the Skills submenu's "历史" tab.
  app.post('/api/skills/cloud-restore', async (req: any, res: any) => {
    const skillId = typeof req.query.skillId === 'string' ? req.query.skillId.trim() : '';
    if (!skillId) return res.status(400).json({ error: 'skillId is required' });

    // Already installed locally?
    const existing = findSkillById(await listAllSkills(), skillId);
    if (existing) {
      return res.json({ installed: true, localId: skillId, alreadyInstalled: true });
    }

    // 1. Search the MAAS skillhub global catalog by local ID.
    try {
      const { workspaceId: maasWorkspaceId, skills: resources } = await maasSkillhubClient.listSkills('');
      const maasMatch = resources.find((skill) => {
        try {
          return maasSkillLocalId(skill).toLowerCase() === skillId.toLowerCase();
        } catch {
          return false;
        }
      });
      if (maasMatch?.id) {
        const materialized = await installMaasSkillLocally(
          USER_SKILLS_DIR,
          `maas-skill-${maasMatch.id}`,
          maasMatch.skillName || maasSkillLocalId(maasMatch),
          (stagedFolder) => maasSkillhubClient.downloadSkillInto(
            maasWorkspaceId,
            maasMatch.id,
            stagedFolder,
          ),
          async (candidateId) => {
            return !findSkillById(await listSkills(USER_SKILLS_DIR), candidateId);
          },
        );
        return res.json({ installed: true, localId: materialized.localId });
      }
    } catch (err: any) {
      // MAAS search failed — continue to HDW fallback below.
    }

    // 2. Search HDW cloud resources within the caller's workspace.
    // The HDW resources table is workspace-scoped, so this requires
    // workspace context from the request headers. If no workspace context
    // is provided, we can't search HDW and return not-found.
    try {
      const resolution = await resolveTeamResourceScope(req);
      if (resolution.ok && hdwCloudClient) {
        const scope = resolution.scope;
        const workspaceId = scope.principal.teamId;
        const resources = await hdwCloudClient.listResources(workspaceId, 'skill');
        const hdwMatch = resources.find((r) => {
          const localId = (r.metadata as any)?.localId ?? r.id;
          return typeof localId === 'string' && localId.toLowerCase() === skillId.toLowerCase();
        });
        if (hdwMatch) {
          const localId = (hdwMatch.metadata as any)?.localId ?? hdwMatch.id;
          const record: TeamResourceShareRecord = {
            id: localId,
            hubResourceId: hdwMatch.id,
            ownerMemberId: hdwMatch.ownerMemberId,
            versionId: hdwMatch.versionId ?? undefined,
            version: hdwMatch.version ?? undefined,
          };
          await syncSharedTeamSkill(record, scope, true, workspaceId);
          return res.json({ installed: true, localId });
        }
      }
    } catch (err: any) {
      // HDW search failed — fall through to not-found.
    }

    return res.json({ installed: false });
  });

  app.get('/api/workspace/skills/cloud/check', async (req: any, res: any) => {
    const resolution = await resolveTeamResourceScope(req);
    if (!resolution.ok) {
      return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
    }
    const scope = resolution.scope;
    const workspaceId = scope.principal.teamId;
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) {
      return res.status(400).json({ error: 'title is required' });
    }
    if (!hdwCloudClient) return res.status(503).json({ error: 'NAME_CHECK_UNAVAILABLE' });
    try {
      const result = await hdwCloudClient.checkResource(workspaceId, 'skill', title, req.query.scope === 'community');
      res.json(result);
   } catch (err: any) {
     res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill check failed' });
   }
 });

  app.get('/api/workspace/skills/cloud', async (req: any, res: any) => {
    const resolution = await resolveTeamResourceScope(req);
    if (!resolution.ok) {
      return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
    }
   const scope = resolution.scope;
   const workspaceId = scope.principal.teamId;
   // owner_member_id is optional: when provided, results are filtered
   // to that owner (my-publishes). When absent, all resources in the
   // workspace are returned (community browse). Do NOT default to the
   // caller's member ID — that would hide community content.
   const ownerMemberId = typeof req.query.owner_member_id === 'string' ? req.query.owner_member_id : undefined;
   const resourceScope = typeof req.query.scope === 'string' ? req.query.scope : '';
   const sourceProvider = typeof req.query.source === 'string' ? req.query.source : '';
   const searchQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
   const requestedCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
   const requestedSort = req.query.sort;
   if (requestedSort !== undefined && !isCommunitySkillSort(requestedSort)) {
     return res.status(400).json({ error: 'INVALID_SKILL_SORT' });
   }
   if (requestedCategory && !isSkillCategory(requestedCategory)) {
     return res.status(400).json({ error: 'INVALID_SKILL_CATEGORY' });
   }
   const finalizeSkillList = (items) => {
     const counts = emptySkillCategoryCounts();
     const normalized = items.map((item) => {
       const category = normalizeSkillCategory(item.category);
       counts.all += 1;
       counts[category] += 1;
       return { ...item, category };
     });
     const filtered = requestedCategory
         ? normalized.filter((item) => item.category === requestedCategory)
         : normalized;
     return {
       skills: requestedSort ? sortCommunitySkills(filtered, requestedSort) : filtered,
       categoryCounts: counts,
     };
   };
   const includeMaasSkillhub = req.query.range !== 'department' && (sourceProvider === MAAS_SKILLHUB_PROVIDER || sourceProvider === 'all');
   let maasSkills: any[] = [];
   let maasSkillhubResolved = false;
   if (includeMaasSkillhub) {
     try {
       const { workspaceId: maasWorkspaceId, skills: resources } = await maasSkillhubClient.listSkills('');
       maasSkillhubResolved = true;
       const installedLocalIds = new Map<string, string>();
       for (const binding of listWorkspaceResources(db, 'skill', accountResourceScope(RUNTIME_DATA_DIR)?.workspaceId ?? workspaceId)) {
         if (binding.resourceState === 'deleted' || binding.visibility !== 'personal') continue;
         const hubResourceId = typeof binding.resourceHubResourceId === 'string'
           ? binding.resourceHubResourceId
           : '';
         const prefix = `${MAAS_SKILLHUB_PROVIDER}:`;
         if (!hubResourceId.startsWith(prefix)) continue;
         installedLocalIds.set(hubResourceId.slice(prefix.length), binding.resourceId);
       }
        const maasStatRows = hdwCloudClient
          ? await hdwCloudClient.queryCommunityStats(resources.map((skill) => ({
              resourceType: 'skill' as const,
              resourceId: `${MAAS_SKILLHUB_PROVIDER}:${skill.id}`,
            }))).catch(() => [])
          : [];
        const maasStats = new Map(maasStatRows.map((stat) => [stat.resourceId, stat]));
        maasSkills = resources.map((skill) => {
          const stat = maasStats.get(`${MAAS_SKILLHUB_PROVIDER}:${skill.id}`);
          return ({
            resourceId: skill.id,
           localId: installedLocalIds.get(skill.id) ?? maasSkillLocalId(skill),
           title: skill.skillName || skill.skillSlug || skill.id,
           description: skill.skillDesc ?? null,
           ownerMemberId: skill.userId ?? '',
           version: null,
           versionId: skill.skillVersion ?? null,
           createdAt: skill.createTime ?? '',
           updatedAt: skill.updateTime ?? '',
           homeWorkspaceId: maasWorkspaceId,
           provider: MAAS_SKILLHUB_PROVIDER,
            sourceLabel: 'MAAS Skillhub',
            publisherName: skill.userNotesName || skill.userName || skill.userId || null,
            iconUrl: skill.iconUrl ?? null,
            category: normalizeSkillCategory(skill.skillSubType),
            peopleCount: stat?.actionUserCount ?? 0,
            actionCount: stat?.actionCount ?? 0,
            installed: installedLocalIds.has(skill.id),
          });
        }).filter((skill) => communitySkillMatchesQuery(skill, searchQuery));
        if (sourceProvider === MAAS_SKILLHUB_PROVIDER) {
          return res.json(finalizeSkillList(maasSkills));
        }
     } catch (err: any) {
       if (sourceProvider === MAAS_SKILLHUB_PROVIDER) {
         return res.status(502).json({ error: err instanceof Error ? err.message : 'MAAS Skillhub list failed' });
       }
     }
   }
   if (!hdwCloudClient) {
      return res.json(finalizeSkillList(maasSkills));
   }
   try {
     const resources = await listCloudResourceRecords({
       kind: 'skill',
       client: hdwCloudClient,
       workspace: { workspaceId, workspaceMemberId: scope.principal.memberId, workspaceType: 'team' },
       ownerMemberId,
       scope: resourceScope || undefined,
       range: req.query.range === 'department' ? 'department' : 'all',
       includeUnpublished: req.query.include_unpublished === 'true',
       readDirectory: fetchWorkspaceDirectoryForAccountSurface,
     });
       const skills = resources.map((r) => ({
        resourceId: r.id,
        homeWorkspaceId: r.homeWorkspaceId,
        homeWorkspaceMemberId: r.homeWorkspaceMemberId,
        homeWorkspaceType: r.homeWorkspaceType,
        canManage: r.canManage,
        communityPublicationResourceId: r.communityPublicationResourceId,
        publicationStatus: r.publicationStatus,
        publicationDepartment: skillPublicationDepartment(r),
        localId: (r.metadata as any)?.localId ?? r.id,
        title: (r.metadata as any)?.title ?? r.id,
        description: (r.metadata as any)?.description ?? null,
        ownerMemberId: r.ownerMemberId,
        version: r.version,
        versionId: r.versionId,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        provider: 'hdw',
        sourceLabel: 'HiDesign Community',
        publisherName: (r.metadata as any)?.publisherName ?? r.ownerDisplayName ?? r.ownerMemberId ?? null,
        category: normalizeSkillCategory((r.metadata as any)?.category),
        logoKey: typeof (r.metadata as any)?.logoKey === 'string' ? (r.metadata as any).logoKey : null,
        scope: r.scope,
        publicationSourceType: (r.metadata as any)?.publicationSourceType ?? ((r.metadata as any)?.communitySourceResourceId ? 'reference' : 'legacy'),
        communitySourceResourceId: (r.metadata as any)?.communitySourceResourceId ?? null,
         peopleCount: r.stats?.actionUserCount ?? 0,
         actionCount: r.stats?.actionCount ?? 0,
       })).filter((skill) => communitySkillMatchesQuery(skill, searchQuery));
      res.json(finalizeSkillList([...skills, ...maasSkills]));
    } catch (err: any) {
      if (maasSkillhubResolved && resourceScope !== 'public' && resourceScope !== 'community') return res.json(finalizeSkillList(maasSkills));
      res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill list failed' });
    }
  });

 const busyCloudSkillCopies = new Set<string>();
 const withCloudSkillCopyMutation = (handler: express.RequestHandler): express.RequestHandler => async (req, res, next) => {
   const source = req.query.source === MAAS_SKILLHUB_PROVIDER ? MAAS_SKILLHUB_PROVIDER : 'hdw';
   const key = JSON.stringify([source, req.params.resourceId]);
   if (busyCloudSkillCopies.has(key)) {
     res.status(409).json({ error: 'SKILL_INSTALLATION_BUSY' });
     return;
   }
   busyCloudSkillCopies.add(key);
   try {
     await handler(req, res, next);
   } finally {
     busyCloudSkillCopies.delete(key);
   }
 };

 app.post('/api/workspace/skills/cloud/:resourceId/install', withCloudSkillCopyMutation(async (req: any, res: any) => {
   const resourceId = typeof req.params.resourceId === 'string' ? req.params.resourceId : '';
   if (!resourceId) return res.status(400).json({ error: 'invalid resource id' });
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) {
     return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
   }
   const scope = resolution.scope;
   const workspaceId = scope.principal.teamId;
   const localOwner = accountResourceScope(RUNTIME_DATA_DIR) ?? { workspaceId, workspaceMemberId: scope.principal.memberId };
   const sourceProvider = typeof req.query.source === 'string' ? req.query.source : '';
   const updating = req.query.update === '1';
   const cloudId = sourceProvider === MAAS_SKILLHUB_PROVIDER ? `${MAAS_SKILLHUB_PROVIDER}:${resourceId}` : resourceId;
   let existingSkill;
   if (updating) {
     const skills = await listAllSkills({ workspaceId, workspaceMemberId: scope.principal.memberId });
     existingSkill = skills.find((skill) => !skill.parentSkillId && skill.cloudResourceId === cloudId);
     if (!existingSkill?.workspaceId) return res.status(404).json({ error: 'CLOUD_SKILL_NOT_INSTALLED' });
   }
   if (sourceProvider === MAAS_SKILLHUB_PROVIDER) {
     try {
       const preferredMaasWorkspaceId = typeof req.query.home_workspace_id === 'string'
         ? req.query.home_workspace_id
         : undefined;
       const { workspaceId: maasWorkspaceId, skill } = await maasSkillhubClient.getSkill(
         resourceId,
         preferredMaasWorkspaceId,
       );
       if (skill?.id !== resourceId) return res.status(404).json({ error: 'MAAS_SKILL_NOT_FOUND' });
       const hubResourceId = `${MAAS_SKILLHUB_PROVIDER}:${skill.id}`;
       const storageName = `maas-skill-${skill.id}`;
       const download = (stagedFolder: string) => maasSkillhubClient.downloadSkillInto(maasWorkspaceId, skill.id, stagedFolder);
       if (existingSkill) {
         const localId = existingSkill.id;
         const installedWorkspace = existingSkill.workspaceId;
         const verify = async () => {
           if (!await teamResourceScopeStillAuthorized(scope)) return false;
           const binding = getWorkspaceResourceByResourceId(db, 'skill', localId);
           return binding?.workspaceId === installedWorkspace && binding.visibility === 'personal'
             && binding.resourceState !== 'deleted' && binding.resourceHubResourceId === hubResourceId
             && (installedWorkspace === localOwner.workspaceId
               ? binding.createdByWorkspaceMemberId === localOwner.workspaceMemberId
               : accountOwnsLegacyResource(RUNTIME_DATA_DIR, installedWorkspace, binding.createdByWorkspaceMemberId));
         };
         if (existingSkill.dir !== path.join(USER_SKILLS_DIR, storageName)) {
           return res.status(409).json({ error: 'SKILL_INSTALLATION_CHANGED' });
         }
         await installMaasSkillLocally(USER_SKILLS_DIR, storageName, localId, download, undefined, { localId, verify });
         if (skill.skillVersion) await teamResourceVersions.set(installedWorkspace, 'skill', localId, skill.skillVersion);
         else await teamResourceVersions.delete(installedWorkspace, 'skill', localId);
         return res.json({ installed: true, localId, versionId: skill.skillVersion } satisfies CloudSkillInstallResponse);
       }
       const resourceBindings = listWorkspaceResources(db, 'skill', localOwner.workspaceId)
         .filter((binding) => binding.resourceHubResourceId === hubResourceId);
       const existingInstall = resourceBindings.find((binding) => binding.visibility === 'personal');
       if (existingInstall) {
         const ownedByCaller = existingInstall.createdByWorkspaceMemberId === localOwner.workspaceMemberId;
         const installed = findSkillById(
           await listSkills(USER_SKILLS_DIR),
           existingInstall.resourceId,
         );
         if (ownedByCaller && existingInstall.resourceState !== 'deleted' && installed) {
           return res.json({ installed: true, localId: existingInstall.resourceId,
             versionId: teamResourceVersions.get(localOwner.workspaceId, 'skill', existingInstall.resourceId) ?? undefined,
           } satisfies CloudSkillInstallResponse);
         }
         if (!ownedByCaller) {
           return res.status(409).json({
             error: 'WORKSPACE_RESOURCE_ID_CONFLICT',
             message: 'This MAAS Skill is already installed by another workspace member',
           });
         }
         deleteWorkspaceResourceByResourceId(db, 'skill', existingInstall.resourceId);
       }

       const materialized = await installMaasSkillLocally(
         USER_SKILLS_DIR,
         storageName,
         skill.skillName || maasSkillLocalId(skill),
         download,
         async (candidateId) => {
           if (getWorkspaceResourceByResourceId(db, 'skill', candidateId)) return false;
           return !findSkillById(await listSkills(USER_SKILLS_DIR), candidateId);
         },
       );
       const localId = materialized.localId;
       const binding = ensureWorkspaceResource(db, 'skill', localOwner.workspaceId, localId, {
         visibility: 'personal',
         resourceState: 'active',
         createdByWorkspaceMemberId: localOwner.workspaceMemberId,
         updatedByWorkspaceMemberId: localOwner.workspaceMemberId,
         resourceHubResourceId: hubResourceId,
       });
       if (
         !binding
         || binding.workspaceId !== localOwner.workspaceId
         || binding.createdByWorkspaceMemberId !== localOwner.workspaceMemberId
         || binding.resourceHubResourceId !== hubResourceId
       ) {
         await fs.promises.rm(materialized.dir, { recursive: true, force: true });
         return res.status(409).json({
           error: 'WORKSPACE_RESOURCE_ID_CONFLICT',
           message: `A skill named "${localId}" belongs to another workspace member`,
         });
       }

       for (const legacyBinding of resourceBindings.filter((item) => item.visibility === 'team')) {
         const legacyLocalId = skillIdFromWorkspaceTeamBinding(workspaceId, legacyBinding.resourceId);
         const dirId = legacyLocalId ? stripPrefixAndValidateId(legacyLocalId) : null;
         if (legacyLocalId && dirId) {
           await fs.promises.rm(
             teamResourceMaterializationDir(USER_SKILLS_DIR, workspaceId, legacyLocalId, dirId),
             { recursive: true, force: true },
           );
         }
         deleteWorkspaceResourceByResourceId(db, 'skill', legacyBinding.resourceId);
         if (legacyLocalId) await teamResourceVersions.delete(workspaceId, 'skill', legacyLocalId);
       }
       if (skill.skillVersion) await teamResourceVersions.set(localOwner.workspaceId, 'skill', localId, skill.skillVersion);
       else await teamResourceVersions.delete(localOwner.workspaceId, 'skill', localId);
       return res.json({ installed: true, localId, versionId: skill.skillVersion } satisfies CloudSkillInstallResponse);
     } catch (err: any) {
       const message = err instanceof Error ? err.message : 'MAAS Skillhub install failed';
       return res.status(/already installed/iu.test(message) ? 409 : 502).json({ error: message });
     }
   }
   if (!shouldUseHdwHttpResourceTransport(process.env)) {
     if (updating) return res.status(409).json({ error: 'CLOUD_SKILL_UPDATE_UNAVAILABLE' });
     try {
       const resources = await skillsTeamShare.sharedResources(scope, { authoritative: true });
       const resource = resources.find((item) => (item.hubResourceId ?? item.id) === resourceId);
       if (!resource) return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
       await syncSharedTeamSkill(resource, scope, true);
       return res.json({ installed: true, localId: resource.id });
     } catch (err: any) {
       return res.status(500).json({ error: err instanceof Error ? err.message : 'team skill install failed' });
     }
   }
   if (!hdwCloudClient) {
     return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
   }
   try {
     // Allow cross-workspace lookup for shared resources: when
     // home_workspace_id is provided, list from that workspace.
    const homeWsId = typeof req.query.home_workspace_id === 'string' ? req.query.home_workspace_id : '';
    const lookupWsId = homeWsId || workspaceId;
    const cloudResource = await hdwCloudClient.getResource(lookupWsId, resourceId);
    if (!cloudResource || cloudResource.kind !== 'skill') {
      return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
    }
    if (!canInstallCloudResource(cloudResource, {
      workspaceId, memberId: scope.principal.memberId,
    }, lookupWsId)) {
      return res.status(410).json({ error: 'COMMUNITY_PUBLICATION_UNAVAILABLE', message: '该发布已取消，无法新增接入或从社区更新' });
    }
    let localId = (cloudResource.metadata as any)?.localId ?? cloudResource.id;
    let existingInstall;
    if (existingSkill) {
      localId = existingSkill.id;
      const installedWorkspace = existingSkill.workspaceId;
      const binding = getWorkspaceResourceByResourceId(db, 'skill', workspaceTeamSkillBindingResourceId(installedWorkspace, localId));
      if (!binding || binding.visibility !== 'team' || binding.resourceState === 'deleted'
        || binding.resourceHubResourceId !== resourceId) {
        return res.status(409).json({ error: 'SKILL_INSTALLATION_CHANGED' });
      }
      existingInstall = { workspaceId: installedWorkspace,
        installerId: binding.updatedByWorkspaceMemberId ?? localOwner.workspaceMemberId };
    } else if (accountResourceScope(RUNTIME_DATA_DIR)) {
      const installedBindings = listWorkspaceResources(db, 'skill', localOwner.workspaceId);
      const previous = installedBindings.find((binding) => binding.resourceHubResourceId === resourceId);
      const previousId = previous ? skillIdFromWorkspaceTeamBinding(localOwner.workspaceId, previous.resourceId) : null;
      if (previousId) localId = previousId;
      else if (installedBindings.some((binding) => binding.resourceId === workspaceTeamSkillBindingResourceId(localOwner.workspaceId, localId)
        && binding.resourceHubResourceId !== resourceId)) {
        localId += `-${createHash('sha256').update(resourceId).digest('hex').slice(0, 12)}`;
      }
    }
    const record: TeamResourceShareRecord = {
      id: localId,
      hubResourceId: resourceId,
      ownerMemberId: cloudResource.ownerMemberId,
      versionId: cloudResource.versionId ?? undefined,
      version: cloudResource.version ?? undefined,
    };
   const versionId = await syncSharedTeamSkill(record, scope, true, lookupWsId, existingInstall);
   res.json({ installed: true, localId, versionId } satisfies CloudSkillInstallResponse);
  } catch (err: any) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill install failed' });
  }
}));
 app.delete('/api/workspace/skills/cloud/:resourceId/uninstall', withCloudSkillCopyMutation(async (req: any, res: any) => {
   const resourceId = typeof req.params.resourceId === 'string' ? req.params.resourceId : '';
   if (!resourceId) return res.status(400).json({ error: 'invalid resource id' });
   if (!isLocalSameOrigin(req, resolvedPort)) return res.status(403).json({ error: 'cross-origin request rejected' });
   const account = accountResourceScope(RUNTIME_DATA_DIR);
   if (account && req.query.source !== MAAS_SKILLHUB_PROVIDER) {
     try {
       const result = await uninstallCloudSkillFromAccount({ db, userSkillsDir: USER_SKILLS_DIR, resourceId,
         accountWorkspaceId: account.workspaceId,
         ownsLegacy: account.ownsLegacy,
         deleteVersion: (workspace, kind, id) => teamResourceVersions.delete(workspace, kind, id),
       });
       return res.json({ ok: true, localId: result.localId });
     } catch (error) { return res.status(500).json({ error: error instanceof Error ? error.message : 'cloud skill uninstall failed' }); }
   }
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) {
     return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
   }
   const scope = resolution.scope;
   const workspaceId = scope.principal.teamId;
   const localOwner = accountResourceScope(RUNTIME_DATA_DIR) ?? { workspaceId, workspaceMemberId: scope.principal.memberId };
   const sourceProvider = typeof req.query.source === 'string' ? req.query.source : '';
   if (sourceProvider === MAAS_SKILLHUB_PROVIDER) {
     try {
       const hubResourceId = `${MAAS_SKILLHUB_PROVIDER}:${resourceId}`;
       const binding = listWorkspaceResources(db, 'skill', localOwner.workspaceId).find((item) => (
         item.visibility === 'personal' && item.resourceHubResourceId === hubResourceId
       ));
       if (
         !binding
         || binding.createdByWorkspaceMemberId !== localOwner.workspaceMemberId
       ) {
         return res.status(404).json({ error: 'MAAS_SKILL_NOT_INSTALLED' });
       }
       const localId = binding.resourceId;
       const result = await uninstallById(localId, USER_SKILLS_DIR, SKILLS_DIR, 'skill');
       if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
       deleteWorkspaceResourceByResourceId(db, 'skill', localId);
       await teamResourceVersions.delete(localOwner.workspaceId, 'skill', localId);
       return res.json({ ok: true, localId });
     } catch (err: any) {
       return res.status(502).json({ error: err instanceof Error ? err.message : 'MAAS Skillhub uninstall failed' });
     }
   }
    // Resolve installations by the exact cloud identity, even while offline.
    // Never fall back to deleting an unrelated personal source with the same slug.
    try {
      const result = await uninstallCloudSkillFromWorkspace({ db, userSkillsDir: USER_SKILLS_DIR, workspaceId, resourceId,
        deleteVersion: (workspace, kind, id) => teamResourceVersions.delete(workspace, kind, id),
      });
      res.json({ ok: true, localId: result.localId });
    } catch (err: any) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill uninstall failed' });
    }
  }));
 // Stop exposing a cloud skill in the public community while keeping its
 // cloud record available in the owner's personal scope.

 // Manually update an active community reference to the latest source snapshot.
 app.post('/api/workspace/skills/cloud/:resourceId/update-publication', async (req: any, res: any) => {
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
   if (!hdwCloudClient) return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
   try {
     const result = await updateCommunityPublication(
       hdwCloudClient,
       String(req.params.resourceId),
       resolution.scope,
       undefined,
       'skill',
     );
     skillsTeamList.invalidate(resolution.scope);
     res.json({ ok: true, ...result });
   } catch (err: any) {
     if (err instanceof SourceSkillSnapshotUnavailableError) return res.status(409).json({ error: err.code, message: err.message });
     if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
     res.status(409).json({ error: 'PUBLICATION_UPDATE_FAILED', message: err instanceof Error ? err.message : String(err) });
   }
 });

 app.post(['/api/workspace/skills/cloud/:resourceId/unpublish', '/api/workspace/skills/cloud/:resourceId/republish'], async (req: any, res: any) => {
   if (!isLocalSameOrigin(req, resolvedPort)) return res.status(403).json({ error: 'cross-origin request rejected' });
   const resourceId = typeof req.params.resourceId === 'string' ? decodeURIComponent(req.params.resourceId) : '';
   if (!resourceId) return res.status(400).json({ error: 'invalid resource id' });
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) {
     return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
   }
   const scope = resolution.scope;
   const workspaceId = scope.principal.teamId;
   if (!hdwCloudClient) {
     return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
   }
   try {
     const cloudResource = await hdwCloudClient.getResource(workspaceId, resourceId);
     if (!cloudResource || cloudResource.kind !== 'skill') {
       return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
     }
     if (cloudResource.ownerMemberId !== scope.principal.memberId) {
       return res.status(403).json({ error: 'NOT_RESOURCE_OWNER', message: 'you can only unpublish resources you own' });
     }
     const result = await setCommunityPublication(hdwCloudClient, workspaceId, resourceId, 'skill',
       req.path.endsWith('/republish') ? 'published' : 'unpublished');
     skillsTeamList.invalidate(scope);
     res.json({ ...result, sourceType: communityPublicationSourceType(cloudResource.metadata, cloudResource.scope) });
   } catch (err: any) {
     if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
     res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill unpublish failed' });
   }
 });

 // Permanently delete a cloud skill resource from HDW.
 app.delete('/api/workspace/skills/cloud/:resourceId', async (req: any, res: any) => {
   const resourceId = typeof req.params.resourceId === 'string' ? decodeURIComponent(req.params.resourceId) : '';
   if (!resourceId) return res.status(400).json({ error: 'invalid resource id' });
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) {
     return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
   }
   const scope = resolution.scope;
   const workspaceId = scope.principal.teamId;
   if (!hdwCloudClient) {
     return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
   }
  try {
    // Ownership verification: fetch the resource and confirm the
    // caller's member ID matches the resource owner before deleting.
    const cloudResource = await hdwCloudClient.getResource(workspaceId, resourceId);
    if (!cloudResource) {
      return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
    }
      // Team managers may clean up native team Skills, but cannot change
      // content ownership or unpublish another creator's community entry.
      const isOwner = cloudResource.ownerMemberId === scope.principal.memberId;
      const isTeamManager = scope.principal.role === 'owner' || scope.principal.role === 'admin';
      if (cloudResource.kind !== 'skill') return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
      if (!isOwner && (!isTeamManager || req.query.community === '1')) {
        return res.status(403).json({ error: 'NOT_RESOURCE_OWNER', message: 'only the creator or a team manager may delete this skill' });
      }
     // Compatibility for stale Community clients: DELETE means unpublish;
     // never uninstall or remove the personal/team source in this branch.
     if (req.query.community === '1') {
       const result = await setCommunityPublication(hdwCloudClient, workspaceId, resourceId, 'skill', 'unpublished');
       skillsTeamList.invalidate(scope);
       return res.json({ ...result, sourceType: communityPublicationSourceType(cloudResource.metadata, cloudResource.scope) });
     }
     await hdwCloudClient.removeResource(workspaceId, resourceId);
    skillsTeamList.invalidate(scope);
    await uninstallCloudSkillFromWorkspace({
      db,
      userSkillsDir: USER_SKILLS_DIR,
      workspaceId,
      resourceId,
      deleteVersion: teamResourceVersions.delete,
    });
    res.json({ ok: true });
  } catch (err: any) {
    if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
    res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill delete failed' });
  }
});
 // Upload a skill directly to the cloud without installing it locally.
 // The browser sends files as multipart form data: either a single .zip
 // blob (field name "zip") or individual files with relative paths
 // (field name "files", with a "paths" JSON array giving each file's
 // relative path inside the skill folder). The daemon writes/extracts
 // to a temp directory, publishes via the HDW adapter, then cleans up.
 const skillCloudUpload = createSkillCloudUpload(RUNTIME_DATA_DIR);
  app.post('/api/workspace/skills/cloud/upload', skillCloudUpload, async (req: any, res: any) => {
   const resolution = await resolveTeamResourceScope(req);
   if (!resolution.ok) {
     return res.status(resolution.status).json({ error: resolution.code, message: resolution.message });
    }
    const scope = resolution.scope;
    const targetId = typeof req.query.resource_id === 'string' ? req.query.resource_id.trim() : '';
    if (req.query.resource_id !== undefined && (!targetId || req.query.scope !== undefined)) {
      return res.status(400).json({ error: 'INVALID_SKILL_UPDATE_TARGET' });
    }
    if (!targetId && accountResourceScope(RUNTIME_DATA_DIR)) {
      const directory = await fetchWorkspaceDirectoryForAccountSurface();
      if (!directory.items.some((item) => item.isDefaultTeam && item.workspaceId === scope.principal.teamId
        && item.workspaceMemberId === scope.principal.memberId)) {
        return res.status(403).json({ error: 'COMMUNITY_ACCOUNT_HOME_REQUIRED', message: 'Create Skill sources from your account Community space.' });
      }
    }
    const resourceScope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
    if (resourceScope !== undefined && !isCommunityPublicationScope(resourceScope)) return res.status(400).json({ error: 'INVALID_PUBLICATION_SCOPE' });
    const requestedCategory = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
    const logoCandidate = typeof req.body?.logoKey === 'string' ? req.body.logoKey.trim() : '';
    const requestedLogoKey = [
      'craft', 'code', 'flow', 'research', 'design',
      'data', 'automate', 'docs', 'think', 'agent',
    ].includes(logoCandidate) ? logoCandidate : '';
    if (isCommunityPublicationScope(resourceScope) && !isSkillCategory(requestedCategory)) {
      return res.status(400).json({
        error: 'INVALID_SKILL_CATEGORY',
        message: 'category is required for community publishing',
      });
    }
    const category = isSkillCategory(requestedCategory) ? requestedCategory : 'other';
    if (!hdwCloudClient) {
     return res.status(503).json({ error: 'HDW_CLOUD_NOT_CONFIGURED' });
   }
   let existingSkill;
   if (targetId) {
     try {
       const existing = await hdwCloudClient.getResource(scope.principal.teamId, targetId);
       if (!existing || existing.kind !== 'skill') {
         return res.status(404).json({ error: 'CLOUD_SKILL_NOT_FOUND' });
       }
       if (existing.ownerMemberId !== scope.principal.memberId || scope.principal.lifecycleState !== 'active'
         || scope.principal.role === 'guest' || (isCommunityPublicationScope(existing.scope) && !scope.canShare)) {
         return res.status(403).json({ error: 'WORKSPACE_RESOURCE_MANAGE_DENIED' });
       }
       if (existing.metadata?.communitySourceResourceId || existing.metadata?.publicationSourceType === 'reference') {
         return res.status(409).json({ error: 'SKILL_REFERENCE_REQUIRES_SOURCE_UPDATE' });
       }
       existingSkill = existing;
     } catch (err: any) {
       if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
       return res.status(500).json({ error: 'Skill update source could not be loaded' });
     }
   }
   const uploadedFiles = Array.isArray(req.files) ? req.files as Express.Multer.File[] : [];
   if (uploadedFiles.length === 0) {
     return res.status(400).json({ error: 'no files uploaded' });
   }

   // Temp directory under the daemon data root so it is cleaned on restart.
   const tempRoot = path.join(req.skillUploadTempRoot, 'prepared');
   let prepared;
   try {
     await fs.promises.mkdir(tempRoot, { recursive: true });
     const zipFile = uploadedFiles.find((f) => f.fieldname === 'zip' || /\.zip$/i.test(f.originalname));
     if (zipFile) {
       prepared = await prepareSkillFromZip(zipFile.path, tempRoot);
     } else {
       // Individual files with relative paths.
       let paths: string[] = [];
       const pathsRaw = req.body?.paths;
       if (typeof pathsRaw === 'string') {
         try { paths = JSON.parse(pathsRaw); } catch { /* ignore */ }
       } else if (Array.isArray(pathsRaw)) {
         paths = pathsRaw.map(String);
       }
       const fileEntries = uploadedFiles.map((f, i) => ({
         path: paths[i] ?? f.originalname,
         sourcePath: f.path,
       }));
       prepared = await prepareSkillFromFiles(fileEntries, tempRoot);
     }
   } catch (err: any) {
     await cleanupSkillTempDir(tempRoot).catch(() => {});
     const message = err instanceof Error ? err.message : 'skill preparation failed';
     const status = /^Skill upload exceeds /i.test(message) ? 413
       : /not found|no files|SKILL\.md|SKILL_MD_NOT_FOUND|MULTIPLE_SKILLS|invalid zip|encrypted zip|unsupported zip|zip entry exceeds|absolute zip|unsafe|path escapes|invalid file name|reserved project path/i.test(message) ? 400 : 500;
     return res.status(status).json({ error: message });
   }

   const workspaceId = scope.principal.teamId;
   const newResourceId = targetId ? null : isCommunityPublicationScope(resourceScope)
     ? `community-import-skill-${randomUUID()}`
     : `skill-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '-')}-upload-${randomUUID()}`;
   try {
     if (existingSkill) {
       const manifest = await fs.promises.readFile(path.join(prepared.dir, 'SKILL.md'), 'utf8');
       if (!parseFrontmatter(manifest).body.trim()) {
         return res.status(400).json({ error: 'SKILL_PACKAGE_EMPTY', message: 'Skill package has no workflow instructions' });
       }
     }
     const existingMetadata = existingSkill?.metadata;
     const localId = existingMetadata?.localId ?? existingSkill?.id ?? prepared.slug;
     const title = existingMetadata?.title ?? (existingSkill ? existingSkill.id : prepared.title);
     const finalScope = existingSkill?.scope ?? resourceScope;
     const metadata = existingSkill ? { ...existingMetadata, localId, title } : {
       localId,
       title,
       category,
       ...(isCommunityPublicationScope(resourceScope) ? { publicationSourceType: 'local_import', publishedAt: new Date().toISOString(), publicationVersion: 1 } : {}),
       ...(prepared.description ? { description: prepared.description } : {}),
       ...(requestedLogoKey ? { logoKey: requestedLogoKey } : {}),
     };
     const adapter = createHdwHttpResourceAdapter({
       resolveProjectDir: async () => prepared!.dir,
       describeProject: async () => metadata,
       // Use one fresh ID across both upload phases. Only explicit updates
       // reuse a resource ID, including those created by older clients.
       resourceIdFor: () => newResourceId ?? targetId,
       kind: 'skill',
       updateOnly: !!existingSkill,
       hasTeamIdentity: () => true,
       client: hdwCloudClient,
     });
      const result = await adapter.publish({
       projectId: prepared.slug,
       principal: scope.principal,
       reason: 'share',
       ...(finalScope ? { resourceScope: finalScope } : {}),
     });
     // Invalidate the cached team listing so the client's refetch sees it.
     skillsTeamList.invalidate(scope);
      res.json({ shared: true, title, category: metadata.category, version: result?.version,
        resourceId: result?.resourceId, localId,
      } satisfies CloudSkillUploadResponse & { category?: string });
   } catch (err: any) {
     // HDW's two-phase upload may have reserved a name before blobs arrived.
     if (newResourceId) {
       await hdwCloudClient.removeResource(workspaceId, newResourceId)
         .catch((cleanupError: unknown) => console.warn('[skill-upload] could not clean incomplete upload', cleanupError));
     }
     if (err instanceof HdwCloudError) return res.status(err.status).json({ error: err.code, message: err.message });
     res.status(500).json({ error: err instanceof Error ? err.message : 'cloud skill upload failed' });
   } finally {
     await cleanupSkillTempDir(tempRoot).catch(() => {});
   }
 });
const teamResourceListByKind = {
   plugin: pluginsTeamList,
   skill: skillsTeamList,
 };

  // Collab realtime for design-system/plugin/skill "team resource" sharing: react
  // to a `team-resources-changed` signal (hub push, wired above, OR the
  // dedicated poll fallback below) by reconciling this workspace's
  // `workspace_resources` rows against each kind's live shared listing. See
  // `collab/workspace-resources-reconciler.ts` for the full design —
  // in particular why retraction marks `resourceState: 'deleted'` and leaves
  // `visibility: 'team'` alone, instead of demoting to `visibility:
  // 'personal'` the way `workspace-projects-reconciler.ts` does for
  // `workspace_projects` (that would misattribute a teammate's pulled copy
  // as caller-authored — the exact bug `SkillSummary.teamSynced` exists to
  // prevent).
  //
  const RECONCILED_TEAM_RESOURCE_KINDS = ['plugin', 'skill'] as const;
  type ReconciledTeamResourceKind = (typeof RECONCILED_TEAM_RESOURCE_KINDS)[number];
  const adoptLegacyWorkspaceTeamPluginBindings = async (
    scope: TeamResourceRequestScope,
  ): Promise<void> => {
    const workspaceId = scope.principal.teamId;
    const workspaceRoot = teamResourceWorkspaceRoot(
      PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
      workspaceId,
    );
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(workspaceRoot, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
        const marker = await readTeamResourceMaterialization(
          PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
          workspaceId,
          entry.name,
          entry.name,
        );
        if (!marker || marker.kind !== 'plugin') return;
        ensureWorkspaceResource(
          db,
          'plugin',
          workspaceId,
          workspaceTeamPluginBindingResourceId(workspaceId, marker.resourceId),
          {
            visibility: 'team',
            resourceState: 'active',
            createdByWorkspaceMemberId: scope.principal.memberId,
            updatedByWorkspaceMemberId: scope.principal.memberId,
            resourceHubResourceId: marker.hubResourceId,
          },
        );
      }),
    );
  };
  const reconcileTeamResourceKind = async (
    resourceType: ReconciledTeamResourceKind,
    scope: TeamResourceRequestScope,
    resources: readonly MaterializedTeamResourceRef[],
  ) => {
    if (resourceType === 'plugin') {
      await adoptLegacyWorkspaceTeamPluginBindings(scope);
    }
    let reconciliationError: unknown;
    const result = await reconcileWorkspaceResourcesWithRemote({
      getWorkspaceIdentity: async () => ({
        workspaceId: scope.principal.teamId,
        workspaceMemberId: scope.principal.memberId,
      }),
      listRemoteTeamResources: async () => resources,
      listLocalActiveTeamRows: (workspaceId): LocalTeamResourceBinding[] =>
        listWorkspaceResources(db, resourceType, workspaceId)
          .filter((row: any) => row.visibility === 'team' && row.resourceState !== 'deleted')
          .flatMap((row: any) => {
            const logicalResourceId = resourceType === 'plugin'
              ? pluginIdFromWorkspaceTeamPluginBinding(workspaceId, row.resourceId)
                : skillIdFromWorkspaceTeamBinding(workspaceId, row.resourceId)
                  ?? (row.resourceId.startsWith('team-mirror:') ? null : row.resourceId);
            if (!logicalResourceId) return [];
            return [
              {
                resourceId: logicalResourceId,
                workspaceId: row.workspaceId,
                visibility: row.visibility,
                resourceState: row.resourceState ?? null,
                createdByWorkspaceMemberId: row.createdByWorkspaceMemberId ?? null,
                resourceHubResourceId: row.resourceHubResourceId ?? null,
                installationSource: row.installationSource ?? null,
              },
            ];
          }),
      applyRetire: (workspaceId, resourceId) => {
        const bindingResourceId = resourceType === 'plugin'
          ? workspaceTeamPluginBindingResourceId(workspaceId, resourceId)
            : workspaceTeamSkillBindingResourceId(workspaceId, resourceId);
        updateWorkspaceResource(db, resourceType, workspaceId, bindingResourceId, {
          resourceState: 'deleted',
        });
      },
      applyRebind: (resourceId, patch) => {
        const bindingResourceId = resourceType === 'plugin'
          ? workspaceTeamPluginBindingResourceId(patch.workspaceId, resourceId)
            : workspaceTeamSkillBindingResourceId(patch.workspaceId, resourceId);
        updateWorkspaceResource(db, resourceType, patch.workspaceId, bindingResourceId, {
          visibility: patch.visibility,
          resourceState: patch.resourceState,
          createdByWorkspaceMemberId: patch.createdByWorkspaceMemberId,
          updatedByWorkspaceMemberId: patch.updatedByWorkspaceMemberId,
          resourceHubResourceId: patch.resourceHubResourceId,
          cloudTombstonedAt: patch.cloudTombstonedAt,
          syncState: patch.syncState,
        });
      },
      onError: (error) => {
        reconciliationError ??= error;
        console.warn(`[od] workspace-resources (${resourceType}) reconciliation error:`, error);
      },
    });
    if (reconciliationError) throw reconciliationError;
    return result;
  };
  const teamResourceMaterializationIsReady = (
    resourceType: ReconciledTeamResourceKind,
    resource: TeamResourceShareRecord,
    scope: TeamResourceRequestScope,
  ): boolean => {
    const workspaceId = scope.principal.teamId;
    if (resource.ownerMemberId === scope.principal.memberId) return true;
    const bindingResourceId = resourceType === 'plugin'
      ? workspaceTeamPluginBindingResourceId(workspaceId, resource.id)
        : workspaceTeamSkillBindingResourceId(workspaceId, resource.id);
    const binding = getWorkspaceResourceByResourceId(
      db,
      resourceType,
      bindingResourceId,
    );
    if (
      binding?.workspaceId !== workspaceId
      || binding.visibility !== 'team'
      || binding.resourceState !== 'active'
    ) return false;
    return !resource.versionId
      || teamResourceVersions.get(workspaceId, resourceType, resource.id) === resource.versionId;
  };
  const teamResourceEventCoordinator = createWorkspaceTeamResourceEventCoordinator({
    materializeAndList: async ({ resourceKind, scope }) => {
      if (resourceKind === 'skill') {
        const listing = await skillsTeamList(scope);
        return listing.resources.map((resource) => ({
          resourceId: resource.localId, hubResourceId: resource.resourceId,
          ...(resource.versionId ? { versionId: resource.versionId } : {}),
          ...(resource.ownerMemberId ? { ownerMemberId: resource.ownerMemberId } : {}),
        }));
      }
      const listing = await pluginsTeamList.authoritative(scope);
      const incomplete = listing.resources.find(
        (resource) => !teamResourceMaterializationIsReady(resourceKind, resource, scope),
      );
      if (incomplete) {
        throw new Error(
          `team resource ${resourceKind}/${incomplete.id} was not materialized`,
        );
      }
     return listing.resources.map((resource) => ({
       resourceId: resource.id,
       ...(resource.versionId ? { versionId: resource.versionId } : {}),
        ...(resource.ownerMemberId ? { ownerMemberId: resource.ownerMemberId } : {}),
        ...(resource.hubResourceId ? { hubResourceId: resource.hubResourceId } : {}),
     }));
   },
    reconcile: ({ resourceKind, scope, resources }) =>
      reconcileTeamResourceKind(resourceKind, scope, resources),
    emit: emitWorkspaceEvent,
    onError: (error, resourceKind) =>
      console.warn(`[od] workspace-resources (${resourceKind}) refresh error:`, error),
  });
  // `resourceKind` scopes the pass to just the kind the event was about;
  // omitted (hub reconnect catch-up, the poll fallback) reconciles every
  // kind this daemon drives it for.
  const reconcileTeamResourcesFromRemote = async (
    resourceKind?: string,
    workspaceId?: string,
    reason: WorkspaceTeamResourceRefreshReason = 'poll',
    resourceId?: string,
    rememberedLease?: RememberedTeamResourceScopeLease,
  ): Promise<boolean> => {
    const requestedWorkspaceId = workspaceId?.trim();
    if (!requestedWorkspaceId || resourceKind === 'design_system') return true;
    // Background events carry only a Workspace id, not an HTTP request. Resolve
    // that exact membership from the directory at execution time rather than
    // relying on whichever resource request happened to run first in this
    // process (or on the daemon's mutable active context).
    const scope = await resolveTeamResourceScopeForWorkspaceId(requestedWorkspaceId);
    if (!scope) return true;
    // The authority read above may finish after an offscreen compatibility
    // lease expired or was LRU-evicted. Do not let that late completion keep
    // prewarming the scope. Subscribed and persisted workspace polls do not
    // carry this token and therefore retain their existing correctness floor.
    if (
      rememberedLease &&
      !rememberedTeamResourceScopes.isLeaseCurrent(rememberedLease)
    ) return true;
    const kinds = resourceKind
      ? RECONCILED_TEAM_RESOURCE_KINDS.filter((kind) => kind === resourceKind)
      : RECONCILED_TEAM_RESOURCE_KINDS;
    if (kinds.length === 0) return true;
    // A Team listing has two SWR layers: the per-kind parsed/materialized
    // response and the raw shared command underneath it. Drop both before the
    // authoritative reconciliation pass so the next UI read cannot keep
    // serving a pre-retraction outer response after the binding is tombstoned.
    invalidateTeamResourceListingCaches({
      ...(resourceKind ? { resourceKind } : {}),
      scope,
      providers: teamResourceListByKind,
      invalidateSharedCommand: (exactWorkspaceId) =>
        sharedTeamResourcesCommand.invalidate(exactWorkspaceId),
    });
    let succeeded = true;
    for (const kind of kinds) {
      const result = await teamResourceEventCoordinator.refresh({
        workspaceId: requestedWorkspaceId,
        scope,
        resourceKind: kind,
        ...(resourceId ? { resourceId } : {}),
        reason,
        ...(rememberedLease
          ? {
              isRefreshCurrent: () =>
                rememberedTeamResourceScopes.isLeaseCurrent(rememberedLease),
            }
          : {}),
      });
      if (result.failedKinds.length > 0) succeeded = false;
    }
    return succeeded;
  };
  const persistentTeamResourceBackgroundWorkspaceIds = (): string[] => {
    const ids = new Set<string>();
    for (const workspaceId of workspaceHubSubscriptions?.activeWorkspaceIds() ?? []) {
      if (workspaceId.trim()) ids.add(workspaceId.trim());
    }
    for (const share of listTeamWorkspaceProjectShares(db)) {
      const workspaceId = String(share.workspaceId ?? '').trim();
      if (workspaceId) ids.add(workspaceId);
    }
    for (const workspaceId of listTeamWorkspaceResourceWorkspaceIds(db)) {
      if (workspaceId.trim()) ids.add(workspaceId.trim());
    }
    return [...ids];
  };
  const teamResourceBackgroundWorkspaceIds = (
    rememberedLeases = rememberedTeamResourceScopes.activeWorkspaceLeases(),
    persistentWorkspaceIds = persistentTeamResourceBackgroundWorkspaceIds(),
  ): string[] => {
    const ids = new Set(persistentWorkspaceIds);
    for (const lease of rememberedLeases) ids.add(lease.workspaceId);
    return [...ids];
  };
  // Dedicated ~15s poll fallback — the "poll-as-floor" half of the same
  // architecture principle `workspaceInvalidationPoller` follows for
  // project/member/context signals (push accelerates delivery; the poll
  // remains a floor for subscribed, persisted, or briefly prewarmed scopes).
  // Kept as its own timer rather than folded into that
  // poller's deps: `workspaceInvalidationPoller` decides whether to emit by
  // diffing a cheap SIGNATURE against the previous one (see its
  // `emitIfChanged`), and there is no equivalent cheap "did the team-shared
  // resource set change" digest in Vela's `/api/v1/collab/sync-digest`, so
  // this re-reads on its own cadence. The coordinator derives a stable
  // id+version signature after materialization and suppresses unchanged emits.
  const teamResourcesPollTimer = setInterval(() => {
    const rememberedLeases = rememberedTeamResourceScopes.activeWorkspaceLeases();
    const rememberedLeasesByWorkspace = new Map(
      rememberedLeases.map((lease) => [lease.workspaceId, lease]),
    );
    const persistentWorkspaceIds = persistentTeamResourceBackgroundWorkspaceIds();
    const persistentWorkspaceIdSet = new Set(persistentWorkspaceIds);
    const workspaceIds = teamResourceBackgroundWorkspaceIds(rememberedLeases, persistentWorkspaceIds);
    const pollKey = (workspaceId: string) => JSON.stringify([
      workspaceAccountIdentity(), workspaceId, publishMembershipKeys.get(workspaceId) ?? null,
    ]);
    teamResourcePollBackoff.retain(new Set(workspaceIds.map(pollKey)));
    for (const workspaceId of workspaceIds) {
      const rememberedLease = persistentWorkspaceIdSet.has(workspaceId)
        ? undefined
        : rememberedLeasesByWorkspace.get(workspaceId);
      void teamResourcePollBackoff.run(pollKey(workspaceId), () => reconcileTeamResourcesFromRemote(
        undefined, workspaceId, 'poll', undefined, rememberedLease,
      )).catch((error) =>
        console.warn(
          `[od] workspace ${workspaceId} resources poll error:`,
          error,
        ),
       );
    }
  }, 15_000);
  teamResourcesPollTimer.unref?.();

  registerMemoryRoutes(app, {
    http: { createSseResponse, requireLocalDaemonRequest },
    paths: { RUNTIME_DATA_DIR, PROJECT_ROOT, PROJECTS_DIR },
    appConfig: { readAppConfig },
  });

  registerAutomationRoutes(app, {
    paths: { RUNTIME_DATA_DIR },
  });

  // Reconcile follow-up — the inline POST /api/projects body that lived
  // on garnet (with baseDir privilege check, linkedDirs validation,
  // template snapshot seeding, plugin snapshot resolution with default
  // scenario fallback) is intentionally dropped here. main moved project
  // route registration into `./routes/project/index.js` via PR #1043, so the
  // simple project-create surface is wired through `registerProjectRoutes`
  // further down. Plugin-snapshot-resolution / default-scenario-fallback
  // from garnet need to be re-integrated into routes/project/index.ts as a
  // follow-up — see reconcile decision log.
  // (legacy POST /api/projects body deleted — see registerProjectRoutes below.)

  const telemetry = registerTelemetryRoutes(app, {
    dataDir: RUNTIME_DATA_DIR,
    readAppConfig,
    writeAppConfig,
  });
  const { analyticsService } = telemetry;
  registerStrategyRolloutRoutes(app, {
    db,
    analytics: analyticsService,
    getAppVersion: () => telemetry.getCachedAppVersion()?.version ?? '0.0.0',
    requireLocalDaemonRequest,
    // Uncaught on purpose: an operator asking which mode is in effect must get
    // an error when the config cannot be read, never `off` / `default`.
    readOdNextPreference: () => readAppConfig(RUNTIME_DATA_DIR),
  });
  const latchOdNextRolloutForRun = (run, mode, reasonCode) => {
    latchOdNextRolloutStopOperationally({
      db,
      analytics: analyticsService,
      analyticsContext: run.analyticsContext,
      appVersion: telemetry.getCachedAppVersion()?.version ?? '0.0.0',
      mode,
      reasonCode,
      // A thunk, not a value: the latch is the safety action and must land
      // even if this read fails. Sync because run-terminal bookkeeping cannot
      // await, and read at all so the reported effective mode matches the mode
      // the run was admitted under.
      readAppConfig: () => readAppConfigSync(RUNTIME_DATA_DIR),
    });
  };
  workspaceAnalyticsService = analyticsService;
  console.info(
    '[telemetry] effective run sink',
    describeRunTelemetrySink(
      readRunTelemetrySinkConfig(process.env, configuredAmrEnv()),
    ),
  );
  const design = {
    runs: createChatRunService({
      createSseResponse,
      createSseErrorPayload,
      runsLogDir: path.join(RUNTIME_DATA_DIR, 'runs'),
      // Fold committed side effects into a truncation-proof per-run ledger as
      // each event is emitted, so the finalization verdict (retry safety gate,
      // artifact_count, close-status artifactProducedThisRun) does not depend on
      // early tool_use/artifact events surviving the run.events ring buffer.
      onEventEmitted: (run, record) => {
        if (!run.sideEffectLedger) run.sideEffectLedger = createRunSideEffectLedger();
        foldEventIntoRunSideEffectLedger(run.sideEffectLedger, record);
      },
      beforeFinish: (run, status) => {
        if (status !== 'failed' && status !== 'canceled') return;
        try {
          reconcileStrategyTaskRunTerminal(db, { runId: run.id, status });
          const latestTask = getStrategyTaskExecutionByRunId(db, run.id);
          if (latestTask) run.strategyTask = projectStrategyTask(latestTask, run.id);
        } catch (error) {
          if (!(error instanceof InvalidFrozenSkillPackageError)) throw error;
          // The Run is already failing closed for the corrupt task state. Do
          // not let terminal reconciliation throw and prevent persistence of
          // that failure, and never attempt any live Skill reconstruction.
        }
      },
    }),
    analytics: analyticsService,
    getAppVersion: () => telemetry.getCachedAppVersion()?.version ?? '0.0.0',
    readAnalyticsContext,
  };
  const internalRunCreation = createInternalRunCreationService({
    runs: design.runs,
    claimAssistantMessage: (run, options) =>
      pinAssistantMessageOnRunCreate(db, run, options),
  });
  const taskObservationRollout = createTaskObservationRolloutService({
    db,
    dataDir: RUNTIME_DATA_DIR,
    getRun: (runId) => design.runs.get(runId),
    readTelemetry: async () => {
      const appConfig = await readAppConfig(RUNTIME_DATA_DIR);
      return {
        prefs: appConfig.telemetry ?? {},
        installationId: appConfig.installationId ?? null,
        appVersionInfo: telemetry.getCachedAppVersion(),
      };
    },
    checkpointMappedRun: (runId, reason) => {
      const mappedRun = design.runs.get(runId);
      if (!mappedRun) return;
      design.runs.beginTelemetryDelivery?.(mappedRun);
      design.runs.finalizeTelemetryDelivery?.(mappedRun, {
        langfuse_expected: false,
        langfuse_delivery_status: 'not_expected',
        langfuse_drop_reason: reason,
        langfuse_attempt_count: 0,
      });
    },
  });
  console.info(
    '[telemetry] effective task observation rollout',
    taskObservationRollout.diagnostic(),
  );

  // Runs are process-local, but their terminal obligations are durable. On a
  // fresh daemon boot, repair stale message rows and replay any PostHog or
  // Langfuse terminal work whose checkpoint was not committed. Network work
  // stays off the startup critical path.
  void reconcileDurableRunTerminals({
    analytics: analyticsService,
    appVersion: telemetry.getCachedAppVersion()?.version ?? '0.0.0',
    appVersionInfo: telemetry.getCachedAppVersion(),
    db,
    reportLangfuse: reportRunCompletedFromDaemon,
    taskObservationModeForRun: (runId) => taskObservationRollout.modeForRun(runId),
    taskObservationRepresentationForRun: (runId) =>
      taskObservationRollout.representationForRun(runId),
    taskObservationNotExpectedReasonForRun: (runId) =>
      taskObservationRollout.notExpectedReasonForRun(runId),
    seedTaskObservationRunFact: (runId, fact) =>
      taskObservationRollout.seedRepresentationFromRunFact(runId, fact),
    beginTaskObservationForRun: (runId) => taskObservationRollout.beginFinalizeForRun(runId),
    runsLogDir: path.join(RUNTIME_DATA_DIR, 'runs'),
  }).then(async (reconciled) => {
    if (reconciled.interrupted > 0 || reconciled.messagesReconciled > 0) {
      console.warn('[runs] reconciled interrupted run terminals', reconciled);
    }
    const taskObservationsRecovered = await taskObservationRollout.reconcileCrashWindows();
    if (taskObservationsRecovered > 0) {
      console.warn('[telemetry] reconciled task observation crash windows', {
        recovered: taskObservationsRecovered,
      });
    }
  }).catch((error) => {
    console.warn('[runs] terminal reconciliation failed', error);
  });

  // Deleted tasks may have scheduled runner cleanup just before shutdown.
  // Reconcile those orphan directories without blocking startup readiness.
  void removeOrphanProjectGitRuntimeRunners({
    dataDir: RUNTIME_DATA_DIR,
    projectExists: projectId => Boolean(getProject(db, projectId)),
  }).catch((error) => {
    console.warn('[git] runtime runner orphan sweep failed', error);
  });

  // Earlier daemon versions kept a shared read-only checkout per branch below
  // `git-context-cache/<repoKey>/`. The object cache plus sparse task worktree
  // now provide read-only context, and a runner is the only full execution
  // checkout, so those directories are dead weight; reclaim them without
  // blocking startup.
  void removeLegacySharedProjectGitContextCheckouts({
    dataDir: RUNTIME_DATA_DIR,
  }).catch((error) => {
    console.warn('[git] legacy shared context checkout sweep failed', error);
  });

  // A task-directory delete can lose a race with runtime file watchers on
  // Windows. Repair only the empty `<taskId>/.worktree` shells it may leave.
  void removeOrphanEmptyProjectGitWorktrees(
    PROJECTS_DIR,
    projectId => Boolean(getProject(db, projectId)),
  ).catch((error) => {
    console.warn('[projects] empty orphan worktree sweep failed', error);
  });

  // Interactive Terminal sessions (node-pty). In-memory, process-local, and
  // killed on daemon shutdown — see shutdownDaemonRuns below.
  const terminalService = createTerminalService();
  const browserSessionService = createBrowserSessionService();
  const taskBrowser = createTaskBrowserService(path.join(RUNTIME_DATA_DIR, 'tmp'));

  // Tracks runs whose finalized assistant message has already been forwarded
  // so repeated message updates only enter the reporter once. Terminal
  // fallback and delayed final-message writes share this process-local gate;
  // the durable delivery terminal keeps the same guarantee across restarts.
  const reportedRuns = new Set();
  const terminalTelemetryFallbackTimers = new Set<ReturnType<typeof setTimeout>>();

  const reportFinalizedMessage = createFinalizedMessageTelemetryReporter({
    design,
    db,
    dataDir: RUNTIME_DATA_DIR,
    reportedRuns,
    taskObservationRollout,
    getAppVersion: telemetry.getCachedAppVersion,
  });
  const reportRunCompletionTelemetryFallback = ({
    analyticsContext,
    run,
    status,
  }: {
    analyticsContext: any;
    run: any;
    status: string;
  }) => {
    if (!shouldReportRunCompletionTelemetryFallbackStatus(status)) return;
    const timer = setTimeout(() => {
      terminalTelemetryFallbackTimers.delete(timer);
      if (reportedRuns.has(run.id)) return;
      if (run.assistantMessageId) {
        const messageTelemetry = getMessageTelemetryFinalizationState(db, run.assistantMessageId);
        if (messageTelemetry.finalizedAt !== null) return;
      }
      reportFinalizedMessage(
        {
          id: run.assistantMessageId ?? `${run.id}-terminal`,
          conversationId: run.conversationId,
          endedAt: run.updatedAt,
          role: 'assistant',
          runId: run.id,
          runStatus: status,
        },
        { telemetryFinalized: true },
        {
          analyticsContext,
          conversationId: run.conversationId,
          projectId: run.projectId,
          reportTrigger: 'terminal_fallback',
        },
      );
    }, LANGFUSE_TERMINAL_FALLBACK_DELAY_MS);
    terminalTelemetryFallbackTimers.add(timer);
    timer.unref?.();
  };

  const reportFeedback = telemetry.reportFeedback;

  // DNS-aware wrapper. The sync `validateBaseUrl` only inspects the literal
  // hostname string, so a public DNS name pointing at an internal address
  // (`internal.example.com → 10.0.0.5`) still passes. We delegate to
  // `validateBaseUrlResolved` here so every proxy and finalize handler runs
  // the same resolved-IP check before issuing the upstream request.
  const validateExternalApiBaseUrl = (baseUrl) => validateBaseUrlResolved(baseUrl);

  const resolvedPortRef = {
    get current() {
      return resolvedPort;
    },
  };
  const daemonUrlRef = {
    get current() {
      return daemonUrl;
    },
  };
  const httpDeps = {
    sendApiError,
    sendMulterError,
    sendLiveArtifactRouteError,
    createSseResponse,
    getPublicBaseUrl,
    requireLocalDaemonRequest,
    isLocalSameOrigin,
    resolvedPortRef,
  };
  const attributionService = registerAttributionRoutes(app, {
    analytics: analyticsService,
    appConfig: { readAppConfig },
    http: httpDeps,
    paths: { RUNTIME_DATA_DIR },
    env: process.env,
  });
  const pathDeps = {
    PROJECT_ROOT,
    PROJECTS_DIR,
    ARTIFACTS_DIR,
    LIBRARY_DIR,
    BRANDS_DIR,
    RUNTIME_DATA_DIR,
    RUNTIME_DATA_DIR_CANONICAL,
    DESIGN_SYSTEMS_DIR,
    USER_DESIGN_SYSTEMS_DIR,
    DESIGN_TEMPLATES_DIR,
    USER_DESIGN_TEMPLATES_DIR,
    CRAFT_DIR,
    SKILLS_DIR,
    USER_SKILLS_DIR,
    SKILL_ROOTS,
    PROMPT_TEMPLATES_DIR,
    OD_BIN,
  };

  app.get('/api/health', async (_req, res) => {
    const versionInfo = await readCurrentAppVersionInfo();
    res.json({ ok: true, version: versionInfo.version });
  });

  app.get('/api/ready', async (_req, res) => {
    const versionInfo = await readCurrentAppVersionInfo();
    const ready = !daemonShuttingDown;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      ready,
      version: versionInfo.version,
    });
  });

  app.get('/api/version', async (_req, res) => {
    const version = await readCurrentAppVersionInfo();
    // Now that this payload carries a runtime capability it is no longer a
    // near-static fact about the build: the same URL answers differently
    // depending on which daemon is behind it. A cached response therefore
    // outlives the daemon that produced it, and a stale `slideRenderer: true`
    // is consumed as authoritative — reopening the export the gate exists to
    // hide. Must not be cached anywhere.
    res.setHeader('Cache-Control', 'no-store');
    // Runtime capabilities ride along on the version payload rather than a
    // dedicated endpoint: this is already the "what runtime am I talking to"
    // channel (packaged/channel/platform/arch), the web fetches it once at
    // boot, and computing the flag from the very binding the export routes
    // guard on means the advertisement cannot drift from the 501 they return.
    res.json({
      version: {
        ...version,
        capabilities: { slideRenderer: typeof desktopSlideRenderer === 'function' },
      },
    });
  });

  // Powered-preview isolation info. Reports the daemon's own directly-reachable
  // http origin so the web host can render WebGL/Worker/WASM/SharedArrayBuffer
  // artifacts in a cross-origin-isolated iframe (see the /powered route and
  // apps/web/src/runtime/powered-preview.ts). The web host always swaps this
  // loopback hostname before loading powered files; the /api origin middleware
  // then treats that swapped browser origin as preview-only.
  app.get('/api/preview/isolation', (_req, res) => {
    const reportHost = reportHostForPoweredPreview();
    const baseOrigin = resolvedPort ? `http://${reportHost}:${resolvedPort}` : null;
    res.setHeader('Cache-Control', 'no-store');
    /** @type {import('@open-design/contracts').ProjectPreviewIsolationResponse} */
    const body = {
      supported: Boolean(baseOrigin),
      baseOrigin,
      pathPrefix: 'powered',
      ...(process.env.OD_APPLICATION_PREVIEW_ORIGIN ? { applicationOrigin: new URL(process.env.OD_APPLICATION_PREVIEW_ORIGIN).origin } : {}),
    };
    res.json(body);
 });

  // for-designer 目录：打包环境下从资源根读取，开发环境下从项目根读取
  const forDesignerDir = DAEMON_RESOURCE_ROOT
    ? path.join(DAEMON_RESOURCE_ROOT, 'for-designer')
    : path.join(PROJECT_ROOT, 'for-designer');

  registerLanzAccountRoutes(app, {
    paths: { RUNTIME_DATA_DIR },
    http: { requireLocalDaemonRequest },
  });

  registerAuthRoutes(app, {
    env: process.env,
    sendApiError,
    dataDir: RUNTIME_DATA_DIR,
    FOR_DESIGNER_DIR: forDesignerDir,
    requireLocalDaemonRequest,
  });

 registerHikUedroRoutes(app, {
   dataDir: RUNTIME_DATA_DIR,
   sendApiError,
 });

 registerHikHikkeRoutes(app, {
   dataDir: RUNTIME_DATA_DIR,
   sendApiError,
 });

  registerHikIrdmsRoutes(app, {
    dataDir: RUNTIME_DATA_DIR,
    sendApiError,
  });

  registerHdwRoutes(app, {
    sendApiError,
    dataDir: RUNTIME_DATA_DIR,
    db,
    onWorkspaceMutation: workspaceDirectoryAuthority.refreshAfterMutation,
  });

  registerGitRemoteBranchRoutes(app, {
    http: { requireLocalDaemonRequest },
  });

  registerSharedGitRepositoryRoutes(app, {
    db,
    paths: { RUNTIME_DATA_DIR },
    http: { requireLocalDaemonRequest },
  });

  registerModelConnectionRoutes(app, {
    paths: { RUNTIME_DATA_DIR },
    http: { requireLocalDaemonRequest },
  });
  registerDaemonRoutes(app, {
    db,
    paths: {
      PROJECT_ROOT,
      RESOURCE_ROOT: DAEMON_RESOURCE_ROOT ?? PROJECT_ROOT,
      RUNTIME_DATA_DIR,
    },
    http: { requireLocalDaemonRequest, sendApiError },
    host,
    getResolvedPort: () => resolvedPort,
    getDaemonShuttingDown: () => daemonShuttingDown,
    sandboxRuntime: SANDBOX_RUNTIME,
  env: process.env,
});

registerFolderRoutes(app, {
  db,
  listCloudRootProjects: hdwTeamProjectCatalog
    ? (workspaceId) => hdwTeamProjectCatalog.list(workspaceId, 'root')
    : undefined,
  verifyMember: async (req, workspaceId) => {
    if (process.env.OD_WORKSPACE_CONTEXT_SOURCE?.trim() === 'local') {
      // Local/dev has no signed membership directory. Match the authority
      // mode every other Workspace mutation uses: the explicit request
      // headers are the complete, static authority.
      const claimed = workspaceResourceContextFromRequest(req);
      if (claimed === null || claimed === 'missing') return null;
      if (claimed.workspaceId !== workspaceId) return null;
      if (!['GET', 'HEAD'].includes(req.method) && claimed.role === 'guest') return null;
      return claimed.workspaceMemberId;
    }
    const directory = await fetchFreshMutationWorkspaceDirectory();
    if (!directory.ok) return null;
    const entry = directory.items.find(item => item.workspaceId === workspaceId && item.memberStatus === 'active' && item.lifecycleState === 'active');
    const claimed = req.headers['x-od-workspace-member-id'];
    if (!entry || (claimed && claimed !== entry.workspaceMemberId)) return null;
    if (!['GET', 'HEAD'].includes(req.method) && entry.role === 'guest') return null;
    return entry.workspaceMemberId;
  },
  http: { requireLocalDaemonRequest, sendApiError },
  dataDir: RUNTIME_DATA_DIR,
});

const openDesignPublicMetadata = createOpenDesignPublicMetadataService();
  registerOpenDesignPublicMetadataRoutes(app, {
    http: httpDeps,
    openDesignPublicMetadata,
  });

  registerWhatsNewRoutes(app, {
    whatsNew: createWhatsNewService(),
  });

  registerPluginEventRoutes(app, {
    http: { requireLocalDaemonRequest, sendApiError },
    verifyWorkspaceRequestAuthority,
    plugins: {
      listVisiblePluginIds: async (workspaceId, workspaceMemberId) => new Set(
        (await listWorkspacePlugins(db, workspaceId, workspaceMemberId))
          .map((plugin) => plugin.id),
      ),
    },
  });

  registerConnectorRoutes(app, {
    sendApiError,
    authorizeToolRequest,
    projectsRoot: PROJECTS_DIR,
    requireLocalDaemonRequest,
    composio: composioConnectorProvider,
  });

  // Gate the diagnostics export behind requireLocalDaemonRequest so it stays
  // unreachable when daemon binds to a non-loopback address (Tailscale,
  // 0.0.0.0, etc.). The bundle contains daemon/web/desktop logs, host
  // metadata, and crash reports — same threat tier as connector / live-
  // artifact endpoints, which all use the same guard.
  app.get(
    DIAGNOSTICS_EXPORT_PATH,
    requireLocalDaemonRequest,
    createDiagnosticsExportHandler({
      runtime,
      projectRoot: PROJECT_ROOT,
      runsDir: path.join(RUNTIME_DATA_DIR, 'runs'),
      dataDir: RUNTIME_DATA_DIR,
    }),
  );

  const nodeDeps = { fs, path };
  const idDeps = { randomId, randomUUID };
  const uploadDeps = { upload, importUpload, handleProjectUpload };
  const projectStoreDeps = {
    getProject,
    findTeamWorkspaceIdForProject,
    getWorkspaceProject,
    getWorkspaceProjectByProjectId,
    listWorkspaceProjectBindings,
    ensureWorkspaceProject,
    listWorkspaceProjects,
    updateWorkspaceProject,
    rebindWorkspaceProject,
    deleteWorkspaceProject,
    countWorkspaceProjectRefs,
    insertProject,
    updateProject,
    dbDeleteProject,
    removeProjectDir,
    stageProjectDirsForDelete,
    validateLinkedDirs,
  };
  const authorizeProjectRequest = createAuthorizeProjectRequest({
    db,
    getWorkspaceProject,
    getWorkspaceProjectByProjectId,
    isProjectRevoked: (_db, projectId) =>
      revokedTeamProjectMirrors.has(projectId),
    isProjectUnmaterializedPlaceholder: (_db, projectId) =>
      projectIsUnmaterializedSharedPlaceholder(projectId),
    sendApiError,
  });
  // Legacy registrars still receive the historical bound mutation-gate shape,
  // but production delegates it to the same central authorizer as newer route
  // modules. This keeps placeholder stamps authoritative across Figma import,
  // library/import helpers, runs/chat, and every project/file mutation route.
  const enforceAuthoritativeProjectMutation = createEnforceWorkspaceProjectMutation(
    verifyWorkspaceRequestAuthority,
    undefined,
    authorizeProjectRequest,
  );
  const authorizeProjectToolRequest = async (
    res,
    projectId,
    options,
  ) => {
    const binding = getWorkspaceProjectByProjectId(db, projectId);
    const localRequest = {
      query: {},
      get(name) {
        const normalized = name.toLowerCase();
        if (normalized === 'x-od-workspace-id') return binding?.workspaceId ?? undefined;
        if (normalized === 'x-od-workspace-member-id') {
          return binding?.workspaceId
            ? binding.createdByWorkspaceMemberId ?? 'local-user'
            : undefined;
        }
        return undefined;
      },
    };
    if (!await authorizeProjectRequest(localRequest, res, projectId, options)) return null;
    if (!binding?.workspaceId) return { workspace: null };
    return {
      workspace: {
        workspaceId: binding.workspaceId,
        workspaceMemberId:
          binding.createdByWorkspaceMemberId ?? 'local-user',
      },
    };
  };
  const enterpriseGitResources = createEnterpriseGitResources(RUNTIME_DATA_DIR);
  const staticWebResources = createStaticWebResources(RUNTIME_DATA_DIR);
  const velaRuntimeAuthorityId = () => {
    const session = readVelaControlApiContext(process.env, configuredAmrEnv());
    if (!session) return null;
    const endpoint = new URL(session.apiUrl);
    return createHash('sha256').update(JSON.stringify([session.profile, endpoint.origin, endpoint.pathname])).digest('hex');
  };
  const taskDependencyAccess = createTaskDependencyAccess({
    authorityId: velaRuntimeAuthorityId,
    identity: () => {
      const platformAccount = hdwSessionIdentity(readSsoConfigFile(RUNTIME_DATA_DIR));
      const resourceAccount = readVelaCredentialRevision(process.env, configuredAmrEnv());
      return platformAccount === 'hdw:signed-out' && !resourceAccount.loggedIn
        ? null : JSON.stringify([platformAccount, resourceAccount.profile, resourceAccount.authSource, resourceAccount.userId, resourceAccount.credentialFingerprint, velaRuntimeAuthorityId()]);
    },
    readDirectory: fetchFreshMutationWorkspaceDirectory,
    readResources: (workspaceId) => {
      if (!shouldUseVelaCliResourceTransport(process.env)) throw new Error('Vela resource authority is unavailable');
      return readSharedTeamResourceListing(workspaceId, null);
    },
    authorizeEnterpriseGit: enterpriseGitResources.authorize,
    authorizeStaticWeb: staticWebResources.authorize,
  });
  // A managed Git task resolves to `<task root>/.worktree`, so the directory
  // name is not the task id. Callers pass the id they already own.
  const recoverDirectoryDependency = async (id: string, cwd: string, binding: import('@open-design/contracts').TaskDependencyBinding) => {
    const task = getProject(db, id);
    if (!task || task.metadata?.baseDir || resolveProjectDir(PROJECTS_DIR, id, task.metadata) !== cwd) {
      throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The managed task is no longer available');
    }
    await withTaskDependencyRecovery({
      cwd, name: `${binding.root}/${binding.files[0]?.path}`, dependencies: [binding],
      currentBindings: () => getProject(db, id)?.metadata?.runtimeDependencies ?? null,
      access: taskDependencyAccess, git: enterpriseGitResources, web: staticWebResources,
    }, () => bindTaskDependency(cwd, binding.root, binding.files.map(file => file.path)));
  };
  const projectFileDeps = {
    ensureProject,
    listFiles,
    listProjectFolders,
    createProjectFolder,
    deleteProjectFolder,
    searchProjectFiles,
    readProjectFile: (root, id, name, metadata, signal?: AbortSignal) => withTaskDependencyRecovery({
      cwd: resolveProjectDir(root, id, metadata), name,
      dependencies: metadata?.baseDir ? [] : metadata?.runtimeDependencies,
      currentBindings: () => getProject(db, id)?.metadata?.runtimeDependencies ?? null,
      access: taskDependencyAccess, git: enterpriseGitResources, web: staticWebResources,
      signal,
    }, () => readProjectFile(root, id, name, metadata, taskDependencyAccess)),
    resolveProjectDir,
    resolveProjectFilePath: (root, id, name, metadata, signal?: AbortSignal) => withTaskDependencyRecovery({
      cwd: resolveProjectDir(root, id, metadata), name,
      dependencies: metadata?.baseDir ? [] : metadata?.runtimeDependencies,
      currentBindings: () => getProject(db, id)?.metadata?.runtimeDependencies ?? null,
      access: taskDependencyAccess, git: enterpriseGitResources, web: staticWebResources,
      signal,
    }, () => resolveProjectFilePath(root, id, name, metadata, taskDependencyAccess)),
    copyTaskDependencies: (sourceId, source, target, dependencies) => copyTaskDependencies(source, target, dependencies,
      taskDependencyAccess, binding => recoverDirectoryDependency(sourceId, source, binding)),
    // Creation warms the managed worktree off the response path so a
    // Git-linked task owns its repository before the first conversation needs
    // it. The run path shares the same per-project activation queue, so a chat
    // that starts immediately waits for the in-flight activation instead of
    // cloning a second time.
    activateProjectGitWorktree: activateProjectGitWorktreeForRun,
    beginTaskDependencyAccess: (metadata?: ProjectMetadata | null) => beginTaskDependencyAccess(metadata?.runtimeDependencies, taskDependencyAccess),
    checkTaskDependencyAccess: (metadata) => checkTaskDependencyAccess(metadata?.runtimeDependencies, taskDependencyAccess),
    revokePreviewScope: (scope: string) => projectPreviewScopes.revoke(scope),
    acquireTaskDependency: async (task, request, signal, authorizeTask) => {
      let source = request.source;
      let files = request.files;
      if (source.provider === 'static-web' && !source.revision) {
        const baseUrl = normalizeStaticWebBaseUrl(source.baseUrl);
        const previous = getProject(db, task.id)?.metadata?.runtimeDependencies?.find(item => item.source?.provider === 'static-web'
          && item.source.baseUrl === baseUrl
          && request.files.every(file => item.files.some(entry => entry.path === file)));
        source = previous?.source ?? await staticWebResources.resolve({ baseUrl }, request.files, signal);
      }
      if (source.provider === 'static-web') files = source.manifest.map(file => file.path);
      if (source.provider === 'vela' && !source.authorityId) {
        const authorityId = velaRuntimeAuthorityId();
        if (!authorityId) throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Vela resource authorization is unavailable');
        source = { ...source, authorityId };
      }
      return acquireTaskDependency({
        cwd: resolveProjectDir(PROJECTS_DIR, task.id, task.metadata),
        source,
        files,
        access: taskDependencyAccess,
        git: enterpriseGitResources,
        web: staticWebResources,
        signal,
        readBindings: () => getProject(db, task.id)?.metadata?.runtimeDependencies ?? [],
        retain: async (binding, assertIdentity) => {
          if (!await authorizeTask()) throw new Error('Task write access is no longer granted');
          db.transaction(() => {
            assertIdentity();
            const current = getProject(db, task.id);
            if (!current) throw new Error('Task no longer exists');
            const dependencies = current.metadata?.runtimeDependencies ?? [];
            const existing = dependencies.find(item => item.root === binding.root);
            if (!existing) {
              updateProject(db, task.id, { metadata: { ...current.metadata, runtimeDependencies: [...dependencies, binding] } });
            } else if (binding.requestedFiles && !existing.requestedFiles) {
              if (existing.digest !== binding.digest || JSON.stringify(existing.files) !== JSON.stringify(binding.files)
                || JSON.stringify(existing.source) !== JSON.stringify(binding.source)) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The runtime binding changed during selection recovery');
              updateProject(db, task.id, { metadata: { ...current.metadata,
                runtimeDependencies: dependencies.map(item => item.root === binding.root ? { ...item, requestedFiles: binding.requestedFiles } : item) } });
            }
          })();
        },
      });
    },
    useTaskContext: (task, request, signal, authorizeTask) => useTaskContext({
      dataDir: RUNTIME_DATA_DIR, request, signal, authorizeTask,
      releasePack: {
        cwd: resolveProjectDir(PROJECTS_DIR, task.id, task.metadata),
        readArchive: enterpriseGitResources.readReleaseArchive,
        prepareDirectory: async runId => {
          const owner = design.runs.get(runId);
          if (!owner || owner.projectId !== task.id || design.runs.isTerminal(owner.status) || task.metadata?.baseDir) {
            throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Release packs require an active run of this managed task');
          }
          return prepareTaskProcessDirectory(resolveProjectDir(PROJECTS_DIR, task.id, task.metadata), runId);
        },
      },
      access: taskDependencyAccess, git: enterpriseGitResources,
      readBindings: () => {
        const current = getProject(db, task.id);
        return current ? current.metadata?.contextSources ?? [] : null;
      },
      retain: async (binding, assertIdentity) => {
        if (!await authorizeTask()) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Task access is no longer granted');
        db.transaction(() => {
          assertIdentity();
          const current = getProject(db, task.id);
          if (!current) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Task no longer exists');
          const bindings = current.metadata?.contextSources ?? [];
          if (!bindings.some(item => item.id === binding.id)) {
            updateProject(db, task.id, { metadata: { ...current.metadata, contextSources: [...bindings, binding] } });
          }
        })();
      },
    }),
    parseByteRange,
    renameProjectFile,
    deleteProjectFile,
    writeProjectFile,
    sanitizeName,
    sanitizePath,
    listTabs,
    setTabs,
  };
  const conversationDeps = {
    insertConversation,
    getConversation,
    listConversations,
    updateConversation,
    deleteConversation,
    getMessage,
    listMessages,
    upsertMessage,
    listPreviewComments,
    listProjectPreviewComments,
    upsertPreviewComment,
    getPreviewComment,
    getProjectPreviewComment,
    updatePreviewCommentStatus,
    deletePreviewComment,
    reorderPreviewComment,
  };
  const templateDeps = { getTemplate, listTemplates, deleteTemplate, insertTemplate, findTemplateByNameAndProject, updateTemplate };
  const projectStatusDeps = {
    listLatestProjectRunStatuses,
    listProjectsAwaitingInput,
    normalizeProjectDisplayStatus,
    composeProjectDisplayStatus,
    listProjects,
    listUnboundProjects,
  };
  const projectEventDeps = { subscribeFileEvents, activeProjectEventSinks };
  const importDeps = { importClaudeDesignZip, projectDir, detectEntryFile };
  const projectExportDeps = {
    createProjectArchiveStream: (root, id, dir, metadata, options) => createProjectArchiveStream(root, id, dir, metadata, {
      ...options, dependencyAccess: taskDependencyAccess,
      recoverDependency: binding => recoverDirectoryDependency(id, resolveProjectDir(root, id, metadata), binding),
    }),
    createBatchArchiveStream,
    buildDesktopPdfExportInput,
    buildDesktopArtifactExportInput,
    desktopPdfExporter,
    desktopSlideRenderer,
    desktopArtifactExporter,
    daemonUrlRef,
    sanitizeArchiveFilename,
  };
  prepareRuntimePublication = async projectId => {
    const project = getProject(db, projectId);
    if (!project) throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The task no longer exists');
    const prepared = await prepareProjectPublicationFiles(PROJECTS_DIR, projectId, project.metadata,
      path.join(ARTIFACTS_DIR, 'task-publications'), {
        dependencyAccess: taskDependencyAccess,
        recoverDependency: binding => recoverDirectoryDependency(projectId, resolveProjectDir(PROJECTS_DIR, projectId, project.metadata), binding),
      });
    if (!prepared) return null;
    try {
      await writeProjectManifest(prepared.dir, {
        schemaVersion: 1, id: project.id, name: project.name,
        createdAt: project.createdAt, updatedAt: project.updatedAt,
        skillId: project.skillId ?? null, designSystemId: project.designSystemId ?? null,
        runtime: taskRuntimeArchiveManifest(project.metadata),
      });
      return prepared;
    } catch (error) {
      await prepared.dispose();
      throw error;
    }
  };
  const artifactDeps = {
    sanitizeSlug,
    lintArtifact,
    renderFindingsForAgent,
    validateArtifactManifestInput,
  };
  const deployDeps = {
    VERCEL_PROVIDER_ID,
    CLOUDFLARE_PAGES_PROVIDER_ID,
    isDeployProviderId,
    publicDeployConfigForProvider,
    readDeployConfig,
    writeDeployConfig,
    listCloudflarePagesZones,
    DeployError,
    listDeployments,
    publicDeployments,
    getDeployment,
    getDeploymentById,
    buildDeployFileSet,
    cloudflarePagesProjectNameForDeploy,
    cloudflarePagesProjectNameFromDeployment,
    checkCloudflarePagesDeploymentLinks,
    checkDeploymentUrl,
    deployToCloudflarePages,
    deployToVercel,
    upsertDeployment,
    publicDeployment,
    cloudflarePagesDeploymentMetadata,
    prepareDeployPreflight,
  };
  const mediaDeps = {
    MEDIA_PROVIDERS,
    IMAGE_MODELS,
    VIDEO_MODELS,
    AUDIO_MODELS_BY_KIND,
    MEDIA_ASPECTS,
    VIDEO_LENGTHS_SEC,
    AUDIO_DURATIONS_SEC,
    readMaskedConfig,
    writeConfig,
    generateMedia,
    mediaTasks: mediaTaskStore.mediaTasks,
    createMediaTask: mediaTaskStore.createMediaTask,
    persistMediaTask: mediaTaskStore.persistMediaTask,
    appendTaskProgress: mediaTaskStore.appendTaskProgress,
    notifyTaskWaiters: mediaTaskStore.notifyTaskWaiters,
    getLiveMediaTask: mediaTaskStore.getLiveMediaTask,
    mediaTaskSnapshot: mediaTaskStore.mediaTaskSnapshot,
    listMediaTasksByProject,
    listElevenLabsVoiceOptions,
  };
  const appConfigDeps = {
    readAppConfig,
    writeAppConfig,
    onAppConfigWritten: () => {
      // AMR credentials may be overridden through Settings. Observe every
      // completed write so even an A -> B -> A transition with no intervening
      // directory/status read fences exact authority from the old A session.
      refreshWorkspaceHubAccountIdentity();
      void attributionService.processPending().catch((err: unknown) => {
        console.warn('[attribution] pending claim failed', err);
      });
    },
  };
  const orbitDeps = { orbitService };
  const nativeDialogDeps = { openBrowser, openNativeFolderDialog };
  const researchDeps = { searchResearch, ResearchError };
  const liveArtifactDeps = {
    createLiveArtifact,
    listLiveArtifacts,
    updateLiveArtifact,
    refreshLiveArtifact,
    emitLiveArtifactEvent,
    emitLiveArtifactRefreshEvent,
    readLiveArtifactCode,
    setLiveArtifactCodeHeaders,
    ensureLiveArtifactPreview,
    setLiveArtifactPreviewHeaders,
    getLiveArtifact,
    listLiveArtifactRefreshLogEntries,
    deleteLiveArtifact,
  };
  const authDeps = {
    authorizeToolRequest,
    consumedImportNonces,
    desktopAuthSecret: getDesktopAuthSecret,
    isDesktopAuthGateActive,
    pruneExpiredImportNonces,
    optionalToolGrantFromRequest,
    requestProjectOverride,
    requestRunOverride,
    verifyDesktopImportToken,
  };
  const finalizeDeps = {
    defaultBaseUrlForFinalizeProtocol,
    finalizeDesignPackage,
    FinalizePackageLockedError,
    FinalizeUpstreamError,
    isFinalizeProviderProtocol,
    redactSecrets,
  };
  const handoffDeps = {
    synthesizeHandoffPrompt,
    FinalizeUpstreamError,
    TranscriptExportLockedError,
    EmptyTranscriptError,
    redactSecrets,
  };
  const validationDeps = { isSafeId, validateExternalApiBaseUrl, validateBaseUrl, validateProjectDesignSystemId, validateProjectSkillId };
  const agentDeps = {
    listProviderModels,
    testProviderConnection,
    testAgentConnection,
    getAgentDef,
    isKnownModel,
    isKnownServiceTier,
    sanitizeCustomModel,
  };
  const critiqueDeps = {
    handleCritiqueArtifact,
    handleCritiqueInterrupt,
    critiqueArtifactsRoot: CRITIQUE_ARTIFACTS_DIR,
    critiqueResponseCapBytes: critiqueCfg.parserMaxBlockBytes,
    critiqueRunRegistry,
  };

 // External services
 registerMcpRoutes(app, {
   http: httpDeps,
   paths: pathDeps,
   mcp: { pendingAuth: mcpPendingAuth, daemonUrlRef },
   hdwClient: hdwCloudClient,
   cloudResourceAccess: { readDirectory: fetchWorkspaceDirectoryForAccountSurface, resolveScope: resolveTeamResourceScope },
 });
 registerXaiRoutes(app, {
   http: httpDeps,
   paths: pathDeps,
 });
  // Project workspace
  registerActiveContextRoutes(app, {
    db,
    http: httpDeps,
    projectStore: projectStoreDeps,
  });
  registerHostToolsRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    projectFiles: projectFileDeps,
    authorizeProjectRequest,
  });
  const openLinkedHtmlForCapture = registerLinkedFilePreviewRoutes(app, {
    db,
    http: httpDeps,
    daemonUrlRef,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
  });
  // OD Library — global asset registry (clipper ingest, grid, pairing, apply).
  registerLibraryRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    projectFiles: projectFileDeps,
    conversations: conversationDeps,
    auth: authDeps,
    fetchProjectCreationWorkspaceDirectory,
    enforceWorkspaceProjectMutation: enforceAuthoritativeProjectMutation,
  });
  registerWorkspaceLibraryReferenceRoutes(app, {
    db, http: httpDeps, paths: pathDeps, projectStore: projectStoreDeps, projectFiles: projectFileDeps,
    hdwClient: hdwCloudClient, enforceWorkspaceProjectMutation: enforceAuthoritativeProjectMutation,
    onLibraryFilesChanged: projectId => collab.scheduler.notifyChanged(projectId, 'file-change'),
  });
  registerLibraryRevisionDraftRoutes(app, {
    db, http: httpDeps, paths: pathDeps, projectStore: projectStoreDeps, projectFiles: projectFileDeps,
    conversations: conversationDeps, validation: validationDeps, authorizeProjectRequest,
  });
  registerProjectGitRoutes(app, {
    db, http: httpDeps, paths: pathDeps, projectStore: projectStoreDeps,
    validation: validationDeps,
    authorizeProjectRequest,
    detectMultiViewHtmlWithCli: (source, options) => detectMultiViewHtmlWithCli(source, {
      dataDir: RUNTIME_DATA_DIR,
      ...options,
    }),
    // Resolved lazily: the runner mirror and preview release exist further
    // down in startup, long after this route registration.
    refreshProjectGitRuntimeRunner: input => refreshProjectGitRuntimeRunner(input),
    rebuildProjectGitRuntimeRunner: input => rebuildProjectGitRuntimeRunner(input),
    suspendProjectGitRuntimeMirror: runtimeRoot => gitRuntimeSync.suspend(runtimeRoot),
    resumeProjectGitRuntimeMirror: runtimeRoot => gitRuntimeSync.resume(runtimeRoot),
    syncProjectGitRuntimeRunnerStrict: (taskRoot, runtimeRoot) =>
      gitRuntimeSync.syncNowStrict(taskRoot, runtimeRoot),
    inspectProjectVueAfterWorktreeInit: async (projectId) => {
      const project = getProject(db, projectId);
      if (!project || !usesProjectGitWorktree(project.metadata)) return;
      if (completeVueArtifactDetectionFromMetadata(project.metadata)) return;
      const projectRoot = await ensureProject(
        PROJECTS_DIR,
        projectId,
        project.metadata,
      );
      await prepareProjectGitWorktree({
        metadata: project.metadata,
        projectId,
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        preferLocalReference: true,
      });
      await inspectProjectVueArtifacts({
        db,
        projectId,
        projectRoot,
        ...(project.metadata?.defaultGitBranch?.repositoryUrl
          && project.metadata?.defaultGitBranch?.branch
          ? {
              repositoryUrl: project.metadata.defaultGitBranch.repositoryUrl,
              branch: project.metadata.defaultGitBranch.branch,
              dataDir: RUNTIME_DATA_DIR,
            }
          : {}),
        gitBacked: true,
      });
    },
    notifyProjectMetadataChanged: (projectId) => {
      emitProjectEvent(projectId, {
        type: 'project-metadata-changed',
        projectId,
        at: Date.now(),
      });
    },
    syncProjectAfterWorktreeInit: async (projectId, req) => {
      // Only the first successful worktree activation reaches this seam. Verify
      // the caller's explicit workspace again before publishing: the request's
      // team/member pair is the authoritative share scope, never an ambient or
      // cached workspace selection.
      const verification = await verifyWorkspaceRequestAuthority(req);
      if (!verification.ok) return;
      const principal = contextToResourceHubPrincipal(verification.context);
      if (!principal || !verification.context.permissions.canShareProjects) return;
      const binding = getWorkspaceProjectByProjectId(db, projectId);
      if (binding && binding.workspaceId !== principal.teamId) return;

      const coverDigest = getProject(db, projectId)?.coverDigest ?? null;
      await collab.requestTeamShare(projectId, principal, coverDigest);
      invalidatePresenceReadCache(projectId);
      emitTeamProjectsChanged(principal.teamId, {
        projectId,
        kind: 'metadata',
      });
    },
  });
 registerSocialShareRoutes(app, { http: httpDeps });
 // Share-access resolver: checks the HDW shared-space backend for a share
 // record targeting this project + the current user. Used by both
 // registerProjectRoutes (via collabSync) and registerProjectFileRoutes.
const resolveShareAccess = async (projectId: string, _req: any) => {
  try {
    const { fetchSharedWithMe } = await import('./http/hdw.js');
    const { getSharedSpaceMemberId } = await import('./ids.js');
    const shares = await fetchSharedWithMe(RUNTIME_DATA_DIR);
    const share = shares.find((s) => s.projectId === projectId);
    if (!share || !share.ownerMemberId || !share.homeWorkspaceId) return null;
    const recipientMemberId = getSharedSpaceMemberId(
      (await import('./http/hik_logins/hicoo.js')).readSsoUsername(RUNTIME_DATA_DIR),
    );
    return {
      workspaceId: share.homeWorkspaceId,
      resourceTeamId: share.homeWorkspaceId,
      viewerMemberId: recipientMemberId || '',
      ownerMemberId: share.ownerMemberId,
    };
  } catch {
    return null;
  }
};
// Cover screenshots must render the fully synchronized task tree: settle any
// in-flight pull first, then compare the published head against the
// materialized version evidence. A hung dependency or version mismatch fails
// the capture instead of screenshotting stale content.
const waitForProjectContentSync = (projectId: string) =>
  waitUntilProjectContentSynced(projectId, {
    waitForInFlightContentPull: (id) =>
      collabSyncRoutes.waitForProjectContentTransfer(id),
    readScope: async (id) => {
      const shared = await resolveShareAccess(id, null);
      if (shared) return shared;
      const wp = getWorkspaceProjectByProjectId(db, id);
      if (!wp || wp.visibility !== 'team' || !wp.workspaceId) return null;
      const { getSharedSpaceMemberId } = await import('./ids.js');
      const { readSsoUsername } = await import('./http/hik_logins/hicoo.js');
      const viewerMemberId = getSharedSpaceMemberId(readSsoUsername(RUNTIME_DATA_DIR));
      return {
        workspaceId: wp.workspaceId,
        resourceTeamId: wp.workspaceId,
        viewerMemberId: viewerMemberId || '',
        ownerMemberId: wp.createdByWorkspaceMemberId || '',
      };
    },
    readContentTransferState: (id, scope) =>
      projectContentTransferStates.read({ projectId: id, ...scope }),
    readPublishedVersion: (id, scope) =>
      collab.publishedHead(id, {
        teamId: scope.resourceTeamId,
        memberId: scope.ownerMemberId,
        role: 'member',
        lifecycleState: 'active',
        workspaceType: 'team',
      }),
    readMaterializedVersion: (id, scope) => {
      const authorized = getTeamProjectMaterialization(db, scope.workspaceId, id);
      return latestTeamProjectMaterializationVersion(
        authorized,
        teamResourceVersions.get(
          scope.workspaceId,
          'project-content',
          teamProjectContentResourceId(id, scope),
        ),
        id,
        scope,
      );
    },
  });
// Source sync keeps a linked Git branch's source in step with a compiled
// deliverable the user edits by hand. It is created before the routes that
// receive it by value; every dependency below only runs later, so each one
// may close over a service that is built further down this function.
const sourceSyncTaskContext = (projectId: string) => {
  const project = getProject(db, projectId);
  if (!project) return null;
  const git = developerToolsGitContext({
    projectsRoot: PROJECTS_DIR,
    dataDir: RUNTIME_DATA_DIR,
    projectId,
    metadata: project.metadata,
  });
  if (!git) return null;
  return {
    taskRoot: resolveProjectDir(PROJECTS_DIR, projectId, project.metadata),
    runtimeRoot: git.runtimeRoot,
  };
};
const sourceSync = createSourceSyncService({
  gitContext: projectId => {
    const context = sourceSyncTaskContext(projectId);
    return context ? { taskRoot: context.taskRoot, runtimeRoot: context.runtimeRoot } : null;
  },
  readTaskFile: async (projectId, file) => {
    const project = getProject(db, projectId);
    if (!project) return null;
    try {
      const saved = await readProjectFile(PROJECTS_DIR, projectId, file, project.metadata);
      return saved.buffer.toString('utf8');
    } catch {
      return null;
    }
  },
  // The hidden run never becomes the user's chat: this resolution already
  // skips the private `source-sync:` conversation.
  resolveVisibleConversationId: projectId => getLatestConversationIdForProject(db, projectId),
  isBuildInFlight: async (projectId, conversationId) => {
    const context = sourceSyncTaskContext(projectId);
    if (!context) return false;
    return isCompiledArtifactBuilding(context.taskRoot, conversationId);
  },
  startHiddenRun: async input => {
    const appConfig = await readAppConfig(RUNTIME_DATA_DIR);
    // The hidden run must edit source with the agent the user is already
    // working with in the visible conversation; an agent picked by detection
    // order can be one the user never signed in to.
    const agentId = await resolveSourceSyncAgentId({
      conversationAgentId: getLatestConversationAgentId(db, input.visibleConversationId),
      configuredAgentId: typeof appConfig.agentId === 'string' ? appConfig.agentId : null,
      detectAvailableAgentIds: async () => {
        const agents = await detectAgents(appConfig.agentCliEnv ?? {});
        return agents
          .filter((agent: { available?: boolean }) => agent.available)
          .map((agent: { id: string }) => agent.id);
      },
    });
    if (!agentId) {
      throw new Error('No available agent is configured for source sync. Choose an agent in Settings first.');
    }
    const now = Date.now();
    if (!getConversation(db, input.conversationId)) {
      insertConversation(db, {
        id: input.conversationId,
        projectId: input.projectId,
        title: 'Source sync',
        createdAt: now,
        updatedAt: now,
      });
    }
    const assistantMessageId = `source-sync-assistant-${randomUUID()}`;
    const run = design.runs.create({
      projectId: input.projectId,
      conversationId: input.conversationId,
      assistantMessageId,
      clientRequestId: `source-sync-${randomUUID()}`,
      agentId,
      mediaExecution: defaultMediaExecutionPolicy(),
    });
    upsertMessage(db, input.conversationId, {
      id: `source-sync-user-${run.id}`,
      role: 'user',
      content: input.prompt,
    });
    upsertMessage(db, input.conversationId, {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      agentId,
      agentName: getAgentDef(agentId)?.name ?? agentId,
      runId: run.id,
      runStatus: 'queued',
      startedAt: now,
    });
    // The scope travels on the run object the daemon created, so nothing in a
    // request body can claim it.
    markSourceSyncRun(run, {
      projectId: input.projectId,
      conversationId: input.conversationId,
      visibleConversationId: input.visibleConversationId,
      jobId: input.jobId,
    });
    try {
      design.runs.start(run, () => startChatRun({
        agentId,
        projectId: input.projectId,
        conversationId: input.conversationId,
        assistantMessageId,
        clientRequestId: run.clientRequestId,
        message: input.prompt,
      }, run));
      const finalStatus = await design.runs.wait(run);
      db.prepare(
        `UPDATE messages SET run_status = ?, ended_at = ? WHERE id = ?`,
      ).run(finalStatus.status, Date.now(), assistantMessageId);
      if (finalStatus.status !== 'succeeded') {
        throw new Error(`Source sync run ${finalStatus.status}`);
      }
    } finally {
      releaseSourceSyncRun(run);
    }
  },
  // The agent edits source in the runner; the task directory is the record of
  // what this task changed, so it has to see those edits too.
  writeback: async projectId => {
    const project = getProject(db, projectId);
    if (!project) return;
    const git = developerToolsGitContext({
      projectsRoot: PROJECTS_DIR,
      dataDir: RUNTIME_DATA_DIR,
      projectId,
      metadata: project.metadata,
    });
    if (!git) return;
    await reconcileGitRunnerWriteback({
      runnerRoot: git.runtimeRoot,
      taskRoot: resolveProjectWorktreeRoot(PROJECTS_DIR, projectId, project.metadata),
      dataDir: RUNTIME_DATA_DIR,
      projectId,
      force: true,
    });
  },
  scopeForRun: runId => getSourceSyncRunScope(design.runs.get(runId)),
});
const projectRouteResult = registerProjectRoutes(app, {
    sourceSync,
    db,
    onLocalCommentsChanged: (projectId) => {
      emitProjectEvent(projectId, { type: 'comment-changed', projectId, at: Date.now() });
    },
    // Creation warms the Git worktree off the response path; this pushes the
    // thin signal once that background write lands so an open view re-fetches
    // the record instead of keeping the response's `pending` selection.
    notifyProjectMetadataChanged: (projectId) => {
      emitProjectEvent(projectId, {
        type: 'project-metadata-changed',
        projectId,
        at: Date.now(),
      });
    },
    design,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    projectFiles: projectFileDeps,
    auth: authDeps,
    conversations: conversationDeps,
    templates: templateDeps,
   status: projectStatusDeps,
   desktopArtifactExporter,
   daemonUrlRef,
   hdwCloudClient,
   notifyTeamProjectCoverChanged: (workspaceId, projectId) =>
     emitTeamProjectsChanged(workspaceId, {
       projectId,
       kind: 'metadata',
     }),
   notifyProjectCoverChanged: (workspaceId, projectId, coverDigest) => {
     emitWorkspaceEvent(workspaceId, {
       type: 'project-cover-changed',
       projectId,
       coverDigest,
       at: Date.now(),
     });
   },
   waitForProjectContentSync,
   // Same provider `collab` was built with (collab.workspaceContext ===
    // workspaceContext) — see the mutation-gate cross-check note above.
    verifyWorkspaceReadAuthority,
    verifyWorkspaceRequestAuthority,
    verifyPersonalProjectDeleteLeaseAuthority,
    authorizeProjectRequest,
    isProjectRevoked: (projectId) =>
      revokedTeamProjectMirrors.has(projectId),
    isProjectUnmaterializedPlaceholder: (projectId) =>
      projectIsUnmaterializedSharedPlaceholder(projectId),
    releaseGitRuntimeRoot: runtimeRoot => developerTools.releaseRuntimeRoot(runtimeRoot),
    // Closure over a service created further down; it only runs once a
    // first-conversation warm-up prepares a runner.
    ensureGitRuntimeMirror: (taskRoot, runtimeRoot) => gitRuntimeSync.ensure(taskRoot, runtimeRoot),
    // A delete must not orphan a process that keeps writing into a directory
    // that is about to disappear. Everything this daemon runs for the task is
    // force-stopped first; a survivor rejects, and the route turns that into a
    // 409 that leaves the task intact.
    stopTaskProcesses: async ({ projectId, metadata }) => {
      const conversationIds = listConversations(db, projectId)
        .map((conversation: { id: string }) => conversation.id);
      let root: string | undefined;
      try {
        root = resolveProjectDir(PROJECTS_DIR, projectId, metadata ?? undefined);
      } catch {
        // The task directory may already be gone; conversation ids still cover it.
      }
      const runtimeRoot = developerToolsGitContext({
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        projectId,
        metadata,
      })?.runtimeRoot;
      const failures: string[] = [];
      const attempt = async (label: string, operation: () => Promise<void>) => {
        try {
          await operation();
        } catch (error) {
          failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      await attempt('preview and build commands', () => developerTools.stopForTask({
        conversationIds,
        ...(root ? { root } : {}),
        ...(runtimeRoot ? { runtimeRoot } : {}),
      }));
      await attempt('preview watchers', () => developerToolsRoutes.closePreviewWatchers(conversationIds));
      if (root) await attempt('application builds', () => abortApplicationBuilds(root));
      if (runtimeRoot) await attempt('runtime application builds', () => abortApplicationBuilds(runtimeRoot));
      await attempt('terminals', () => terminalService.killForProject(projectId));
      if (failures.length) throw new Error(failures.join('; '));
    },
    fetchWorkspaceDirectory,
    configuredEnv: configuredAmrEnv,
    fetchProjectCreationWorkspaceDirectory,
    pluginScope: {
      loadRegistry: loadPluginRegistryView,
      getPlugin: (id, options) => getWorkspacePluginForRequest(
        db,
        id,
        options.workspaceId,
        options.workspaceMemberId,
      ),
      getLocalPluginBySource: (id, source) => getLocalPluginBySource(
        db,
        id,
        source,
      ),
    },
    events: projectEventDeps,
    ids: idDeps,
    telemetry: {
      reportFinalizedMessage,
      captureProductEvent: async (req, eventName, properties) => {
        const analyticsContext = readAnalyticsContext(req);
        if (!analyticsContext) return;
        await analyticsService.capture({
          eventName,
          context: analyticsContext,
          appVersion: telemetry.getCachedAppVersion()?.version ?? '0.0.0',
          properties,
          insertId: newInsertId(),
        });
      },
      identifyWorkspaceGroup: async (req, workspaceId, properties) => {
        const analyticsContext = readAnalyticsContext(req);
        if (!analyticsContext) return;
        await analyticsService.identifyGroup({
          context: analyticsContext,
          groupType: 'workspace',
          groupKey: workspaceId,
          properties,
        });
      },
    },
    appConfig: appConfigDeps,
    agents: agentDeps,
    validation: validationDeps,
    // C-lane sync seam for D's project-visibility routes: a personal→team move
    // calls requestTeamShare on success to publish the project for the team.
    collabSync: {
      requestTeamShare: async (projectId, ownerMemberId, coverDigest, folderId) => {
        const result = await collab.requestTeamShare(
          projectId,
          ownerMemberId,
          coverDigest,
          folderId,
        );
        // The GET cache also contains the fallback "project is shared"
        // verdict when this Workspace has no authoritative presence stream.
        // A successful visibility mutation changes that verdict immediately.
        invalidatePresenceReadCache(projectId);
        return result;
      },
     requestTeamUnshare: async (projectId, ownerMemberId) => {
       const result = await collab.requestTeamUnshare(projectId, ownerMemberId);
       invalidatePresenceReadCache(projectId);
       return result;
     },
     requestTeamTransfer: async (projectId, sourceWorkspaceId, targetWorkspaceId, principal, coverDigest, targetFolderId) => {
       const result = await collab.requestTeamTransfer(
         projectId,
         sourceWorkspaceId,
         targetWorkspaceId,
         principal ?? undefined,
         coverDigest,
         targetFolderId,
       );
       invalidatePresenceReadCache(projectId);
       return result;
     },
     materializeTeamProject: async (projectId, principal, ownerMemberId) => {
        const outcome = await collabSyncRoutes.pullSharedProject(projectId, {
          workspaceId: principal.teamId,
          resourceTeamId: principal.teamId,
          viewerMemberId: principal.memberId,
          ownerMemberId: ownerMemberId ?? principal.memberId,
        });
        if (outcome.status !== 'pulled') {
          throw new Error(`team project materialization ${outcome.status}`);
        }
      },
      refreshTeamProjectMetadata: (projectId) => collab.refreshTeamProjectMetadata(projectId),
     invalidateTeamProjectCatalog: () => {
       teamProjectsDisplayCache.invalidate();
       workspaceTeamProjectCatalog?.invalidate();
     },
    moveProjectFolder: async (workspaceId, projectId, folderId, operatorMemberId) => {
      if (!hdwCloudClient) return;
      await hdwCloudClient.moveProjectFolder(workspaceId, projectId, folderId, operatorMemberId);
    },

    resolveShareAccess,
  isShareAuthorizedScope: async (scope) => {
    try {
      const { fetchSharedWithMe } = await import('./http/hdw.js');
      const shares = await fetchSharedWithMe(RUNTIME_DATA_DIR);
      const share = shares.find(
        (s) => s.homeWorkspaceId === scope.workspaceId,
      );
      if (!share || !share.ownerMemberId || !share.homeWorkspaceId) return false;
      return share.ownerMemberId === scope.ownerMemberId
        && share.homeWorkspaceId === scope.workspaceId;
    } catch {
      return false;
    }
  },
},
   ...(workspaceTeamProjectCatalog ? { teamProjectCatalog: workspaceTeamProjectCatalog } : {}),
    // Second witness for the team-share invariant: refuse a team share aimed at
    // a workspace the directory says is personal, even if the caller's headers
    // claim otherwise. See collab/team-share-scope.ts.
    workspaceTypes,
    // Collab-cloud comment seams (no-op off-team / when unconfigured): stamp the
    // server-authoritative author, gate status/delete on the caller vs the
    // comment author / project owner, and push the comment lifecycle (create/edit,
    // status change, tombstone) to the cross-daemon relay.
    resolveWorkspaceContext: resolveProjectCommentWorkspaceContext,
    resolveReadWorkspaceContext: resolveProjectCommentReadWorkspaceContext,
    resolveFreshWorkspaceContext: resolveFreshProjectCommentWorkspaceContext,
    resolveProjectOwnerMemberId: async (projectId, context) => {
      if (!context || context.workspaceType !== 'team') return null;
      return resolveSharedProjectOwner(projectId, {
        workspaceId: context.workspaceId,
        workspaceMemberId: context.workspaceMemberId,
      });
    },
    isSharedProject: async (projectId, context) => {
      if (!context || context.workspaceType !== 'team') return false;
      return Boolean(
        await resolveSharedProjectOwner(projectId, {
          workspaceId: context.workspaceId,
          workspaceMemberId: context.workspaceMemberId,
        }),
      );
    },
    ...(collabCloud
      ? {
          onCommentsRead: async (
            projectId,
            leasedContext,
            resolveFreshWorkspaceContext,
          ) => {
            // Consume the hub push channel's dirty mark: first read after
            // opening a project pulls THAT project's missed comments — a
            // targeted pull, because the poll loop only covers projects with
            // a live events subscriber and this read can arrive before (or
            // without) one.
            if (dirtyCommentProjects.delete(projectId)) {
              // The list response may use a short successful authority lease,
              // but the cloud pull mutates local state and therefore must
              // independently prove the same exact member and Workspace with
              // fresh authority. Any denial, outage, identity drift, no-op, or
              // failure restores the dirty mark for a later authorized read.
              if (!leasedContext) {
                dirtyCommentProjects.add(projectId);
                return;
              }
              try {
                const freshResolution = await resolveFreshWorkspaceContext();
                if (!freshResolution.ok || !freshResolution.context) {
                  dirtyCommentProjects.add(projectId);
                  return;
                }
                const freshContext = freshResolution.context;
                if (
                  freshContext.workspaceId !== leasedContext.workspaceId
                  || freshContext.workspaceMemberId
                    !== leasedContext.workspaceMemberId
                ) {
                  dirtyCommentProjects.add(projectId);
                  return;
                }
                if (!await collabCloud.pullProject(projectId, freshContext)) {
                  dirtyCommentProjects.add(projectId);
                }
              } catch {
                dirtyCommentProjects.add(projectId);
              }
            }
          },
          // The durable outbox also reconciles pin_seq (recvq5BVsolIxi): a genuinely
          // new comment on a team-shared project is inserted with a
          // provisional LOCAL pin_seq (pin_seq_confirmed=0 — see
          // upsertPreviewComment); once this push resolves with the
          // collab-cloud's globally-serialized seq, confirmPreviewCommentPinSeq
          // overwrites it with that authoritative value, which is what keeps
          // two devices creating a comment in the same ~5s poll window from
          // ever landing on the same number. The guard inside
          // confirmPreviewCommentPinSeq is idempotent, so a coalesced edit can
          // safely supply the first successful relay seq when the create's
          // original delivery failed.
          onCommentCreated: (comment, context) => {
            if (!context) return;
            const enqueued = collabCloud.enqueueComment(comment, context);
            if (!enqueued) {
              console.warn('[od] refused to enqueue comment without exact Team authority');
            }
            return enqueued;
          },
          onCommentUpdated: (comment, context, mode) => {
            if (!context) return;
            const enqueued = collabCloud.enqueueComment(comment, context, mode);
            if (!enqueued) {
              console.warn('[od] refused to enqueue comment update without exact Team authority');
            }
            return enqueued;
          },
          onCommentDeleted: (comment, context) => {
            if (!context) return;
            const enqueued = collabCloud.enqueueCommentDeletion(comment, context);
            if (!enqueued) {
              console.warn('[od] refused to enqueue comment deletion without exact Team authority');
            }
            return enqueued;
          },
        }
      : {}),
  });
  const gitRuntimeSync = createGitRuntimeSync();
  /**
   * Task-directory mirroring the daemon owns while it rewrites runner content.
   * The closures keep the runner refresh usable from routes registered before
   * this service exists.
   */
  const projectGitRuntimeRunnerMirror = {
    syncNow: (taskRoot: string, runtimeRoot: string) => gitRuntimeSync.syncNowStrict(taskRoot, runtimeRoot),
    suspend: (runtimeRoot: string) => gitRuntimeSync.suspend(runtimeRoot),
    resume: (runtimeRoot: string) => gitRuntimeSync.resume(runtimeRoot),
  };
  /** Bring one task's runner up to the fetched origin tip for explicit pulls. */
  const refreshProjectGitRuntimeRunner = async (input: {
    projectId: string;
    metadata: ProjectMetadata | null | undefined;
  }): Promise<ProjectGitRunnerRefreshResult> => {
    let refreshResult: ProjectGitRunnerRefreshResult | undefined;
    await ensureProjectGitRuntimeCheckout({
      metadata: input.metadata,
      projectId: input.projectId,
      projectsRoot: PROJECTS_DIR,
      dataDir: RUNTIME_DATA_DIR,
      requireExisting: true,
      refreshToOrigin: true,
      mirror: projectGitRuntimeRunnerMirror,
      onReady: (runnerRoot, taskRoot) => gitRuntimeSync.ensure(taskRoot, runnerRoot),
      onStale: runnerRoot => developerTools.releaseRuntimeRoot(runnerRoot),
      onRefreshResult: (result) => {
        refreshResult = result;
        // A successful refresh always re-scans repository pages, including a
        // no-op refresh, so open file views never keep pre-pull content.
        if (result.state === 'refreshed') {
          emitProjectEvent(input.projectId, { type: 'file-changed', path: '', kind: 'change' });
        }
      },
    });
    if (!refreshResult) {
      throw new Error('runtime runner refresh did not report an outcome');
    }
    return refreshResult;
  };
  /**
   * Replace a present-but-unusable task runner with a clean checkout at the
   * revision the task worktree already has. Managed Git commands use this
   * instead of failing with GIT_RUNNER_NOT_READY, so a damaged runner no
   * longer needs a manual directory removal. ensureProjectGitRuntimeCheckout
   * resets the runner writeback records when it materializes the checkout.
   */
  const rebuildProjectGitRuntimeRunner = async (input: {
    projectId: string;
    metadata: ProjectMetadata | null | undefined;
  }): Promise<string | null> => {
    return await ensureProjectGitRuntimeCheckout({
      metadata: input.metadata,
      projectId: input.projectId,
      projectsRoot: PROJECTS_DIR,
      dataDir: RUNTIME_DATA_DIR,
      // No origin fetch: an explicit pull refreshes the rebuilt runner to
      // origin right after the reconcile.
      mirror: projectGitRuntimeRunnerMirror,
      onReady: (runnerRoot, taskRoot) => gitRuntimeSync.ensure(taskRoot, runnerRoot),
      onStale: runnerRoot => developerTools.releaseRuntimeRoot(runnerRoot),
    });
  };
  const developerTools = createDeveloperToolsService(
    db,
    url => observeRepresentativePage(browserSessionService, url),
    runtimeRoot => gitRuntimeSync.release(runtimeRoot),
    // A live Run on the conversation owns its preview/compile failures: the
    // panel keeps "starting"/"compiling" until that Run is done.
    conversationId => (design.runs.list({ conversationId, status: 'active' }) as { id: string }[]).map(run => run.id),
    async (conversationId, root, name) => {
      const id = getConversation(db, conversationId)?.projectId;
      const task = id && getProject(db, id);
      if (!task || task.metadata?.baseDir || resolveProjectDir(PROJECTS_DIR, id, task.metadata) !== root) return null;
      return projectFileDeps.readProjectFile(PROJECTS_DIR, id, name, task.metadata);
    },
  );
  const developerToolsRoutes = registerDeveloperToolsRoutes(app, {
    db, http: httpDeps, paths: pathDeps, projectStore: projectStoreDeps,
    projectFiles: projectFileDeps, conversations: conversationDeps, design,
    developerTools, taskBrowser, authorizeProjectRequest, sourceSync,
    noteRunActivity: (runId) => {
      const handle = activeChatRunHandles.get(runId);
      try { handle?.noteAgentActivity?.(); } catch { /* activity is best-effort */ }
    },
    observePreviewPage: url => observeRepresentativePage(browserSessionService, url),
    capturePreviewPage: (url, options) => capturePreviewCover(browserSessionService, url, options),
    captureOfflinePage: url => captureOfflinePage(browserSessionService, url),
    syncPreviewCoverToHdw: projectRouteResult.coverHelpers.syncCoverToHdw,
    notifyPreviewCoverChanged: (projectId, coverDigest) => {
      const wp = getWorkspaceProjectByProjectId(db, projectId);
      if (!wp?.workspaceId) return;
      emitWorkspaceEvent(wp.workspaceId, {
        type: 'project-cover-changed',
        projectId,
        coverDigest,
        at: Date.now(),
      });
    },
    notifyPreviewRefresh: (projectId, payload) => {
      emitProjectEvent(projectId, payload);
    },
    gitRuntimeSync,
    authorizeProjectToolRequest, auth: authDeps, isApiTokenAuthorization,
    findRunConversation: (runId) => {
      const run = design.runs.get(runId);
      return run && typeof run.projectId === 'string' && typeof run.conversationId === 'string'
        ? { projectId: run.projectId, conversationId: run.conversationId }
        : null;
    },
    findTaskProcessScope: (runId) => {
      const scope = activeChatRunHandles.get(runId)?.processScope;
      return scope?.isActive() ? scope : undefined;
    },
    onBuildCompleted: (projectId, build) => {
      void ensureProjectVueClassificationBeforePublication({
        db,
        projectId,
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
      })
        .catch((error) => {
          console.warn(`[od] Vue classification after build failed (${projectId}):`, error);
        })
        .then(() => {
          // Compiled outputs are part of the whole task tree, so any completed
          // build may change what members should receive.
          collab.scheduler.notifyChanged(projectId, 'build');
          collab.scheduler.runBoundary(projectId);
          if (build.status !== 'ready' || !/\.html?$/i.test(build.outputFile)) return;
          void (async () => {
            try {
              const project = getProject(db, projectId);
              if (!project) return;
              const file = await readProjectFile(PROJECTS_DIR, projectId, build.outputFile, project.metadata);
              await projectRouteResult.generateProjectCover(projectId, build.outputFile, file.buffer, {
                name: project.name,
                metadata: project.metadata,
              });
            } catch (error) {
              console.warn(`[project-cover] regeneration after build failed (${projectId}):`, error);
            }
          })();
        })
    },
  });
  registerSourceSyncRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    sourceSync,
    authorizeProjectRequest,
  });
  registerTerminalRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    projectFiles: projectFileDeps,
    terminals: terminalService,
    authorizeProjectRequest,
  });
  registerBrowserSessionRoutes(app, {
    db,
    http: httpDeps,
    projectStore: projectStoreDeps,
    browserSessions: browserSessionService,
    authorizeProjectRequest,
  });
  registerImportRoutes(app, {
    db,
    http: httpDeps,
    uploads: uploadDeps,
    node: nodeDeps,
    ids: idDeps,
    paths: pathDeps,
    imports: importDeps,
    auth: authDeps,
    projectStore: projectStoreDeps,
    conversations: conversationDeps,
    projectFiles: projectFileDeps,
    validation: validationDeps,
    fetchProjectCreationWorkspaceDirectory,
    enforceWorkspaceProjectMutation: enforceAuthoritativeProjectMutation,
  });

  // Resource catalog
  registerStaticResourceRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    verifyWorkspaceReadAuthority,
    verifyWorkspaceRequestAuthority,
    teamResources: collab.teamResources,
    installedSkillVersion: (workspaceId, skillId) => teamResourceVersions.get(workspaceId, 'skill', skillId),
    resources: {
      listAllSkills,
      listAllDesignTemplates,
      listAllSkillLikeEntries,
      mimeFor,
    },

  });
  registerProjectArtifactRoutes(app, {
    http: httpDeps,
    uploads: uploadDeps,
    paths: pathDeps,
    node: nodeDeps,
    artifacts: artifactDeps,
  });
  registerLiveArtifactRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    auth: authDeps,
    liveArtifacts: liveArtifactDeps,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
    authorizeProjectToolRequest,
  });
  registerHiMindMcpRoutes(app, {
    auth: authDeps,
    fetchToken: async runId => await fetchHiMindMcpToken(RUNTIME_DATA_DIR, runId),
  });
  registerAiResearchMcpRoutes(app, {
    auth: authDeps,
    fetchToken: async runId => await fetchAiResearchMcpToken(RUNTIME_DATA_DIR, runId),
  });
  app.use('/artifacts', express.static(ARTIFACTS_DIR));
  app.use(
    PLUGIN_PREVIEWS_ROUTE,
    express.static(PLUGIN_PREVIEWS_DIR, { maxAge: '1d', immutable: false }),
  );
  registerDeployRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    ids: idDeps,
    deploy: deployDeps,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
  });
  registerFinalizeRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    validation: validationDeps,
    finalize: finalizeDeps,
    authorizeProjectRequest,
  });
  registerHandoffRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    projectStore: projectStoreDeps,
    conversations: conversationDeps,
    validation: validationDeps,
    handoff: handoffDeps,
    authorizeProjectRequest,
  });
  registerDeploymentCheckRoutes(app, {
    db,
    http: httpDeps,
    deploy: deployDeps,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
  });
  app.use('/frames', express.static(FRAMES_DIR));
  registerProjectExportRoutes(app, {
    db,
    http: httpDeps,
    paths: pathDeps,
    node: nodeDeps,
    ids: idDeps,
    projectStore: projectStoreDeps,
    resources: { listAllSkillLikeEntries },
    exports: projectExportDeps,
    projectFiles: projectFileDeps,
    validation: validationDeps,
    auth: authDeps,
    authorizeProjectRequest,
    authorizeProjectToolRequest,
    isApiTokenAuthorization,
    projectPreviewScopes,
  });
  const { deleteProjectFileWithHistory } = registerProjectFileRoutes(app, {
    applicationPreviews,
    detectMultiViewHtmlWithCli: (source, options) => detectMultiViewHtmlWithCli(source, {
      dataDir: RUNTIME_DATA_DIR,
      ...options,
    }),
    // A direct task-file save is task-owned work: it must reach the runner
    // immediately instead of depending on a watcher event.
    syncGitRuntimeMirrorPath: (taskRoot, runtimeRoot, relativePath) =>
      gitRuntimeSync.syncPath(taskRoot, runtimeRoot, relativePath),
    dependencyToolAuth: authDeps,
    dependencyActorIdentity: taskDependencyAccess.identity,
    authorizeProjectToolRequest,
    isApiTokenAuthorization,
    db,
    http: httpDeps,
    paths: pathDeps,
    uploads: uploadDeps,
    node: nodeDeps,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
    isProjectRevoked: (projectId) =>
      revokedTeamProjectMirrors.has(projectId),
    isProjectUnmaterializedPlaceholder: (projectId) =>
      projectIsUnmaterializedSharedPlaceholder(projectId),
   projectFiles: projectFileDeps,
   documents: { buildDocumentPreview },
   artifacts: artifactDeps,
  projectPreviewScopes,
  verifyWorkspaceRequestAuthority,
  desktopArtifactExporter,
  daemonUrlRef,
  hdwCloudClient,
  collabSync: { resolveShareAccess },
  waitForProjectContentSync,
  // Entering a task through its file inventory warms a worktree the task
  // still owes; push the thin signal once that background write lands so an
  // open view follows the task root instead of keeping the stale `pending`
  // selection (and its emptied outer root).
  notifyProjectMetadataChanged: (projectId) => {
    emitProjectEvent(projectId, {
      type: 'project-metadata-changed',
      projectId,
      at: Date.now(),
    });
  },
  notifyProjectFileChange: (projectId) =>
    collab.scheduler.notifyChanged(projectId, 'file-change'),
});
  registerTaskProcessRoutes(app, {
    auth: authDeps,
    http: httpDeps,
    authorizeProjectRequest,
    actorIdentity: taskDependencyAccess.identity,
    deleteFile: async (scope, file) => {
      const project = getProject(db, scope.projectId);
      if (!project || !scope.isActive()
        || scope.actorIdentity !== taskDependencyAccess.identity()
        || resolveProjectDir(PROJECTS_DIR, project.id, project.metadata) !== scope.cwd) {
        throw new Error('Task directory has changed');
      }
      await deleteProjectFileWithHistory(project.id, file, project.metadata);
    },
    findActiveScope: (runId, projectId) => {
      const scope = activeChatRunHandles.get(runId)?.processScope;
      return scope?.projectId === projectId && scope.isActive() ? scope : undefined;
    },
  });

// Drain suspended cover tasks from auto-imported projects now that the
// project routes (and their cover helpers) are registered. The desktop
// renderer is available at this point, so triggerCoverForProjectEntry can
// fire-and-forget each screenshot. If no projects were auto-imported (or
// they had no HTML entry file), the queue is empty and this is a no-op.
if (projectRouteResult?.coverHelpers?.triggerCoverForProjectEntry) {
  drainPendingCoverTasks(projectRouteResult.coverHelpers.triggerCoverForProjectEntry);
}

 registerMediaRoutes(app, {
    db,
    design,
    http: httpDeps,
    paths: pathDeps,
    ids: idDeps,
    auth: authDeps,
    media: mediaDeps,
    appConfig: appConfigDeps,
    orbit: orbitDeps,
    nativeDialogs: nativeDialogDeps,
    projectStore: projectStoreDeps,
    projectFiles: projectFileDeps,
    conversations: conversationDeps,
    research: researchDeps,
    authorizeProjectRequest,
    authorizeProjectToolRequest,
  });

  registerVelaRoutes(app, {
    paths: { RUNTIME_DATA_DIR },
    appConfig: { readAppConfig },
    http: { getPublicBaseUrl },
    env: process.env,
    onCredentialStateObserved: refreshWorkspaceHubAccountIdentity,
  });

  const allowScopedPluginReplace = (
    scope: { workspaceId: string; workspaceMemberId: string } | null,
    pluginId: string,
  ): boolean | string => {
    if (!scope) return true;
    const installed = getInstalledPlugin(db, pluginId);
    if (installed?.sourceKind === 'bundled') {
      return `Bundled plugin "${pluginId}" cannot be replaced`;
    }
    const binding = getWorkspaceResourceByResourceId(db, 'plugin', pluginId);
    if (
      binding?.workspaceId === scope.workspaceId
      && binding.visibility === 'personal'
      && binding.createdByWorkspaceMemberId === scope.workspaceMemberId
    ) return true;
    return `Plugin "${pluginId}" is owned by another workspace member`;
  };

  const pluginRouteHelpers = {
    PLUGIN_PREVIEWS_DIR,
    applyBakedPreviews,
    assembleExample,
    pluginUpload,
    pluginInstallation,
    sendMulterError,
    decodeMultipartFilename,
    connectorService,
    buildConnectorProbe,
    loadPluginRegistryView,
    requireLocalDaemonRequest,
    getProject,
    sendApiError,
    isLocalSameOrigin,
    resolvedPortRef,
    pluginShareTaskStore,
    triggerCoverForProjectEntry: projectRouteResult?.coverHelpers?.triggerCoverForProjectEntry,
    installOrUpgradePlugin: async (req, res, mode, installWorkspaceContext) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const id = req.params.id;
      let source = '';
      let marketplaceResolution = null;
      if (mode === 'upgrade') {
        const policy = body.policy === 'pinned' ? 'pinned' : 'latest';
        const plugin = getInstalledPlugin(db, id);
        if (!plugin) return res.status(404).json({ error: { code: 'plugin-not-found', message: `No installed plugin with id "${id}".`, data: { id } } });
        if (plugin.sourceKind === 'bundled') return res.status(409).json({ error: { code: 'bundled-plugin', message: `Plugin "${id}" was shipped bundled with the daemon and upgrades only via daemon-image upgrade. The bundled boot walker re-registers bundled plugins on every boot.`, data: { id, sourceKind: plugin.sourceKind } } });
        source = plugin.source;
        if (policy === 'latest' && plugin.sourceMarketplaceEntryName) {
          const { resolvePluginInMarketplaces } = await import('./plugins/marketplaces.js');
          marketplaceResolution = resolvePluginInMarketplaces(db, plugin.sourceMarketplaceEntryName);
          if (marketplaceResolution) source = marketplaceResolution.source;
        }
        if (!source) return res.status(409).json({ error: { code: 'missing-source', message: `Plugin "${id}" has no recorded install source — cannot upgrade. Reinstall via 'od plugin install --source <...>' to set one.`, data: { id } } });
      } else {
        source = typeof body.source === 'string' ? body.source : '';
        if (!source) return res.status(400).json({ error: 'source is required' });
        // Local folders must never fall through to the marketplace lookup.
        // `path.isAbsolute` covers Windows drive-letter and UNC sources, which
        // the POSIX-style prefixes below miss entirely.
        const looksAbsolute = source.startsWith('/')
          || source.startsWith('./')
          || source.startsWith('../')
          || source.startsWith('~')
          || path.isAbsolute(source)
          || path.win32.isAbsolute(source);
        const looksGithub = source.startsWith('github:');
        const looksHttps = /^https:\/\//i.test(source);
        if (!looksAbsolute && !looksGithub && !looksHttps) {
          const { resolvePluginInMarketplaces } = await import('./plugins/marketplaces.js');
          let lookupName = source;
          const lockfile = await readPluginLockfile(PLUGIN_LOCKFILE_PATH);
          const locked = lockfile.plugins[source];
          if (locked?.version && !source.includes('@')) lookupName = `${source}@${locked.version}`;
          const resolved = resolvePluginInMarketplaces(db, lookupName);
          if (!resolved) return res.status(404).json({ error: { code: 'plugin-not-found', message: `No marketplace plugin named "${source}". Add a marketplace via 'od marketplace add <url>' or pass a github: / https:// / local source.`, data: { name: source } } });
          marketplaceResolution = resolved;
          source = resolved.source;
        }
      }
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      const writeEvent = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (mode === 'upgrade') writeEvent('progress', { kind: 'progress', phase: 'resolving', message: `Upgrading ${id} from ${source} (policy=${body.policy === 'pinned' ? 'pinned' : 'latest'})` });
      // A fresh scoped install is stamped Personal to the exact verified
      // Workspace/member. Replacement is checked before any existing bytes
      // are removed, so another member cannot overwrite a same-id Personal
      // plugin. Headerless local/CLI installs remain unbound and available on
      // that compatibility lane, but explicit Workspaces quarantine them.
      try {
        const basePlugin = mode === 'upgrade' ? getInstalledPlugin(db, id) : null;
        for await (const ev of installPlugin(db, {
          source,
          roots: PLUGIN_REGISTRY_ROOTS,
          ...(mode === 'upgrade' ? { eventKind: 'upgraded' } : {}),
          sourceMarketplaceId: marketplaceResolution?.marketplaceId ?? basePlugin?.sourceMarketplaceId,
          sourceMarketplaceEntryName: marketplaceResolution?.pluginName ?? basePlugin?.sourceMarketplaceEntryName,
          sourceMarketplaceEntryVersion: marketplaceResolution?.pluginVersion ?? basePlugin?.sourceMarketplaceEntryVersion,
          marketplaceTrust: marketplaceResolution?.marketplaceTrust ?? basePlugin?.marketplaceTrust,
          resolvedSource: marketplaceResolution?.source ?? basePlugin?.resolvedSource,
          resolvedRef: marketplaceResolution?.ref ?? basePlugin?.resolvedRef,
          manifestDigest: marketplaceResolution?.manifestDigest ?? basePlugin?.manifestDigest,
          archiveIntegrity: marketplaceResolution?.archiveIntegrity ?? basePlugin?.archiveIntegrity,
          lockfilePath: PLUGIN_LOCKFILE_PATH,
          allowReplacePlugin: (pluginId) =>
            allowScopedPluginReplace(installWorkspaceContext, pluginId),
        })) {
          writeEvent(ev.kind, ev);
          if (ev.kind === 'success' && mode === 'install' && installWorkspaceContext && ev.plugin?.id) {
            ensureWorkspaceResource(db, 'plugin', installWorkspaceContext.workspaceId, ev.plugin.id, {
              visibility: 'personal',
              resourceState: 'active',
              createdByWorkspaceMemberId: installWorkspaceContext.workspaceMemberId,
              updatedByWorkspaceMemberId: installWorkspaceContext.workspaceMemberId,
            });
          }
          if (ev.kind === 'success' || ev.kind === 'error') break;
        }
      } catch (err) {
        writeEvent('error', { kind: 'error', message: String(err), warnings: [] });
      } finally {
        res.end();
      }
    },
    handleShareProject: async (req, res, sourcePlugin) => {
      try {
        if (!USER_PLUGIN_SOURCE_KINDS.has(sourcePlugin.sourceKind)) return res.status(409).json({ ok: false, code: 'plugin-not-shareable', message: 'Only user-installed plugins can start a share project.' });
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const action = normalizePluginShareAction(body.action);
        if (!action) return sendApiError(res, 400, 'BAD_REQUEST', 'action must be publish-github, contribute-open-design, or publish-hdw');
        const createWorkspace = await authorizeCreatedProjectWorkspace(
          req,
          fetchProjectCreationWorkspaceDirectory,
        );
        if (!createWorkspace.ok) {
          return sendCreatedProjectWorkspaceError(res, createWorkspace);
        }
        const actionPluginId = PLUGIN_SHARE_ACTION_PLUGIN_IDS[action];
        const actionPlugin = getInstalledPlugin(db, actionPluginId);
        if (!actionPlugin) return res.status(409).json({ ok: false, code: 'share-action-plugin-missing', message: `The bundled action plugin "${actionPluginId}" is not installed. Restart the daemon so bundled plugins are registered.` });
        const now = Date.now(); const id = randomId(); const cid = randomId(); const sourceSlug = githubRepoNameFromPluginName(sourcePlugin.id); const stagedPath = `plugin-source/${sourceSlug}`; const prompt = renderPluginSharePrompt({ action, sourcePlugin, stagedPath }); const metadata = { kind: 'prototype' }; const projectRoot = await ensureProject(PROJECTS_DIR, id, metadata); await copyPluginFolderForProjectContext(sourcePlugin.fsPath, path.join(projectRoot, 'plugin-source', sourceSlug));
        insertProject(db, { id, name: `${PLUGIN_SHARE_ACTION_LABELS[action]}: ${sourcePlugin.title || sourcePlugin.id}`, skillId: null, designSystemId: null, pendingPrompt: prompt, metadata, createdAt: now, updatedAt: now });
        insertConversation(db, { id: cid, projectId: id, title: null, createdAt: now, updatedAt: now });
        // The share task IS a chat project — it opens with a seeded prompt the
        // user immediately runs. `createPluginShareProject` (apps/web) mints no
        // workspace headers at all, so this was permanently unbound, not merely
        // racy: the very first turn 403s on the workspace gate.
        bindCreatedProjectToWorkspace(
          (input) => ensureWorkspaceProject(db, input),
          createWorkspace.context,
          id,
          now,
        );
        const registry = await loadPluginRegistryView(
          createWorkspace.context
            ? {
                workspaceId: createWorkspace.context.workspaceId,
                workspaceMemberId: createWorkspace.context.workspaceMemberId,
              }
            : {},
        );
        const connectorProbe = buildConnectorProbe(connectorService);
        const resolved = resolvePluginSnapshot({ db, body: { pluginId: actionPluginId, pluginInputs: { source_plugin_id: sourcePlugin.id, source_plugin_title: sourcePlugin.title || sourcePlugin.id, source_plugin_version: sourcePlugin.version, source_plugin_path: sourcePlugin.fsPath, plugin_context_path: stagedPath }, locale: typeof body.locale === 'string' ? body.locale : undefined }, projectId: id, conversationId: cid, registry, connectorProbe });
        if (resolved && !resolved.ok) return res.status(resolved.status).json(resolved.body);
        const project = getProject(db, id); if (!project) return sendApiError(res, 500, 'INTERNAL_ERROR', 'created project could not be loaded');
        res.json({ ok: true, project, conversationId: cid, ...(resolved?.ok ? { appliedPluginSnapshotId: resolved.snapshotId } : {}), actionPluginId, sourcePluginId: sourcePlugin.id, stagedPath, prompt, message: `Created a ${PLUGIN_SHARE_ACTION_LABELS[action]} task for ${sourcePlugin.title || sourcePlugin.id}.` });
      } catch (err) { res.status(400).json({ ok: false, message: String(err?.message || err) }); }
    },
    handlePluginTrust: async (req, res, plugin) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {}; const action = body.action === 'revoke' ? 'revoke' : 'grant';
        const { validateCapabilityList, grantCapabilities, revokeCapabilities } = await import('./plugins/trust.js');
        const { accepted, rejected } = validateCapabilityList(body.capabilities);
        if (rejected.length > 0) return res.status(400).json({ error: { code: 'invalid-capability', message: `Capability validation failed: ${rejected.map((r) => r.capability).join(', ')}`, data: { rejected } } });
        if (accepted.length === 0) return res.status(400).json({ error: { code: 'no-capabilities', message: 'capabilities[] is required and must contain at least one entry' } });
        const next = action === 'revoke' ? revokeCapabilities({ db, pluginId: req.params.id, capabilities: accepted }) : grantCapabilities({ db, pluginId: req.params.id, capabilities: accepted });
        const updated = getInstalledPlugin(db, req.params.id);
        try { const { recordPluginEvent } = await import('./plugins/events.js'); recordPluginEvent({ kind: 'plugin.trust-changed', pluginId: req.params.id, details: { action, capabilities: accepted, total: next.length } }); } catch {}
        res.status(action === 'grant' ? 201 : 200).json({ ok: true, id: req.params.id, action, capabilitiesGranted: next, plugin: updated });
      } catch (err) { res.status(500).json({ error: String(err) }); }
    },
    handlePluginStats: async (res, scopedInstalled, scopedSnapshotRows) => {
      try { const { pluginInventoryStats, snapshotInventoryStats } = await import('./plugins/stats.js'); const installed = scopedInstalled ?? listInstalledPlugins(db); const inventoryRows = scopedSnapshotRows ?? db.prepare(`SELECT status, project_id, run_id, applied_at FROM applied_plugin_snapshots`).all(); res.json({ plugins: pluginInventoryStats(installed), snapshots: snapshotInventoryStats(inventoryRows), generatedAt: Date.now() }); } catch (err) { res.status(500).json({ error: String(err) }); }
    },
    handleAppliedPluginExport: async (req, res) => {
      try { const body = req.body && typeof req.body === 'object' ? req.body : {}; const target = body.target === 'od' || body.target === 'claude-plugin' || body.target === 'agent-skill' ? body.target : null; if (!target) return res.status(400).json({ error: 'target must be one of: od, claude-plugin, agent-skill' }); const outDir = typeof body.outDir === 'string' && body.outDir.length > 0 ? body.outDir : null; if (!outDir) return res.status(400).json({ error: 'outDir is required' }); const { exportPlugin, ExportError } = await import('./plugins/export.js'); try { const result = await exportPlugin({ db, target, outDir, ...(typeof body.snapshotId === 'string' ? { snapshotId: body.snapshotId } : {}), ...(typeof body.projectId === 'string' ? { projectId: body.projectId } : {}) }); res.json({ ok: true, ...result }); } catch (err) { if (err instanceof ExportError) return res.status(404).json({ error: err.message }); throw err; } } catch (err) { res.status(500).json({ error: String(err) }); }
    },
    handleProjectInstallFolder: async (req, res) => {
      try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const projectBinding = getWorkspaceProjectByProjectId(db, req.params.id); if (!projectBinding?.workspaceId || !projectBinding.createdByWorkspaceMemberId) return sendApiError(res, 409, 'WORKSPACE_PROJECT_UNBOUND', 'project must have an exact workspace owner before installing a plugin'); const installScope = { workspaceId: String(projectBinding.workspaceId), workspaceMemberId: String(projectBinding.createdByWorkspaceMemberId) }; const body = req.body && typeof req.body === 'object' ? req.body : {}; const relativePath = normalizeProjectPluginFolderPath(body.path); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const folder = await resolveProjectChildDirectory(projectRoot, relativePath); const warnings = []; const log = []; let plugin = null; let message = 'Install finished.'; for await (const ev of installPlugin(db, { source: folder, roots: PLUGIN_REGISTRY_ROOTS, allowReplacePlugin: (pluginId) => allowScopedPluginReplace(installScope, pluginId) })) { if (ev.message) log.push(ev.message); if (Array.isArray(ev.warnings)) warnings.splice(0, warnings.length, ...ev.warnings); if (ev.kind === 'success') { plugin = ev.plugin; ensureWorkspaceResource(db, 'plugin', installScope.workspaceId, ev.plugin.id, { visibility: 'personal', resourceState: 'active', createdByWorkspaceMemberId: installScope.workspaceMemberId, updatedByWorkspaceMemberId: installScope.workspaceMemberId }); message = `Installed ${ev.plugin.title}.`; break; } if (ev.kind === 'error') { message = ev.message; break; } } res.status(plugin ? 200 : 400).json({ ok: Boolean(plugin), plugin, warnings, message, log }); } catch (err) { const code = err && err.code; const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 400; sendApiError(res, status, status === 404 ? 'PLUGIN_FOLDER_NOT_FOUND' : 'BAD_REQUEST', String(err?.message || err)); }
    },
    handleProjectPluginCli: async (req, res, action) => {
      try {
        const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const relativePath = normalizeProjectPluginFolderPath(body.path);
        const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata);
        const folder = await resolveProjectChildDirectory(projectRoot, relativePath);
        const subcommand = action === 'publish-github' ? 'publish-repo' : action === 'publish-hdw' ? 'publish-hdw' : 'open-design-pr';
        const timeout = action === 'publish-github' ? 240_000 : action === 'publish-hdw' ? 120_000 : 300_000;
        const cliArgs = [OD_BIN, 'plugin', subcommand, folder, '--json'];
        // Pass project name as --title so auto-generated manifests use a
        // human-readable name instead of the folder UUID.
        if (action === 'publish-hdw' && project.name) {
          cliArgs.push('--title', project.name);
        }
        // Pass the HTML entry file so the auto-generated manifest's
        // od.preview.entry points to the page being shared from.
        if (action === 'publish-hdw' && typeof body.entryFile === 'string' && body.entryFile.trim()) {
          cliArgs.push('--entry', body.entryFile.trim());
        }
      if (action === 'publish-hdw') {
        cliArgs.push('--data-dir', RUNTIME_DATA_DIR);
        // Pass the workspace member ID + workspace ID so the HDW backend
        // can resolve the publisher username from workspace_members
        // instead of relying on the SSO session username.
        const wsMemberId = String(req.get('x-od-workspace-member-id') ?? '').trim();
        const wsId = String(req.get('x-od-workspace-id') ?? '').trim();
        if (wsMemberId) cliArgs.push('--publisher-member-id', wsMemberId);
        if (wsId) cliArgs.push('--publisher-workspace-id', wsId);
        try {
          const { readSsoConfigFile } = await import('./http/hik_logins/hicoo.js');
          const sso = readSsoConfigFile(RUNTIME_DATA_DIR);
           if (sso?.username) cliArgs.push('--publisher-username', sso.username);
           const display = sso?.userInfo?.displayName?.trim();
           if (display) cliArgs.push('--publisher-displayname', display);
         } catch { /* best-effort: CLI falls back to 'unknown' */ }
       }
      // Use the same format-aware cover pipeline as direct community publishing.
      let capturedCoverDigest: string | null = null;
      if (action === 'publish-hdw' && typeof desktopArtifactExporter === 'function') {
        try {
          const { renderProjectCover, selectProjectCoverEntry } = await import('./artifacts/project-cover.js');
          const { buildDesktopArtifactExportInput } = await import('./pdf-export.js');
          const { uploadHdwCommunityBlob } = await import('./http/hdw.js');
          const { readProjectFile, listFiles } = await import('./projects.js');
          const files = await listFiles(PROJECTS_DIR, project.id, { metadata: project.metadata });
          const entryFileName = selectProjectCoverEntry(files, body.entryFile || project.metadata?.entryFile);
          if (entryFileName) {
            const fileResult = await readProjectFile(PROJECTS_DIR, project.id, entryFileName, project.metadata);
            const exportInput = await buildDesktopArtifactExportInput({
              daemonUrl: daemonUrlRef.current,
              fileName: entryFileName,
              format: 'image',
              sourceHtml: '',
              projectId: req.params.id,
              projectsRoot: PROJECTS_DIR,
              title: project.name || entryFileName,
            });
            const coverBuffer = await renderProjectCover({
              target: 'community',
              file: { name: entryFileName, buffer: fileResult.buffer },
              title: project.name || entryFileName,
              ...(exportInput.baseHref ? { baseHref: exportInput.baseHref } : {}),
              exporter: desktopArtifactExporter,
            });
            if (coverBuffer) {
              const { promises: fsp } = await import('node:fs');
              const tmpCoverPath = `${folder}.cover.png`;
              try {
                await fsp.writeFile(tmpCoverPath, coverBuffer);
                const coverBlob = await uploadHdwCommunityBlob(tmpCoverPath, RUNTIME_DATA_DIR);
                if (coverBlob) {
                  cliArgs.push('--cover-digest', coverBlob.digest);
                  capturedCoverDigest = coverBlob.digest;
                }
              } finally { await fsp.unlink(tmpCoverPath).catch(() => {}); }
              }
          }
        } catch (error) { console.warn('[community] cover generation failed:', (error as Error).message); }
      }
﻿      // Web-side cover image: browser captures PNG screenshot of preview
      // iframe and sends it as base64 data URL. Works without desktop app.
      if (action === 'publish-hdw' && !capturedCoverDigest && typeof body.coverImage === 'string' && body.coverImage.startsWith('data:image/')) {
        try {
          const { uploadHdwCommunityBlob } = await import('./http/hdw.js');
          const { promises: fsp } = await import('node:fs');
          const { normalizeCommunityCover } = await import('./artifacts/project-cover.js');
          const base64Match = body.coverImage.match(/^data:image\/[\w+]+;base64,(.+)$/);
          if (base64Match) {
            const rawCoverBuffer = Buffer.from(base64Match[1], 'base64');
            const coverBuffer = await normalizeCommunityCover(rawCoverBuffer);
            const tmpCoverPath = folder + '.cover.png';
            await fsp.writeFile(tmpCoverPath, coverBuffer);
            const coverBlob = await uploadHdwCommunityBlob(tmpCoverPath, RUNTIME_DATA_DIR);
            await fsp.unlink(tmpCoverPath).catch(() => {});
            if (coverBlob) {
              cliArgs.push('--cover-digest', coverBlob.digest);
              capturedCoverDigest = coverBlob.digest;
            }
          }
        } catch { /* best-effort: publish without cover */ }
      }

      const result = await execCommandViaLoginShell(OD_NODE_BIN, cliArgs, { timeout });
      const payload = result.stdout ? JSON.parse(result.stdout) : null;
      if (!result.ok || !payload?.ok) {
        const errorMessage = payload?.error?.message || payload?.error?.stderr || payload?.error?.stdout || (action === 'publish-github' ? 'GitHub repo publish failed.' : action === 'publish-hdw' ? 'HDW community publish failed.' : 'HiDesign PR creation failed.');
        const stepLog = payload?.steps?.map((step) => step.stderr || step.stdout || step.message || step.label).filter(Boolean) ?? [result.stderr || result.stdout || `${subcommand} failed`];
        // Publisher mismatch and version-exists are client-side errors, not server faults.
        const isClientError = typeof errorMessage === 'string' && /original publisher|already exists|publisher mismatch/i.test(errorMessage);
        return res.status(isClientError ? 403 : 500).json({ ok: false, code: payload?.error?.label || (action === 'publish-github' ? 'publish-repo-failed' : action === 'publish-hdw' ? 'publish-hdw-failed' : 'open-design-pr-failed'), message: errorMessage, log: stepLog });
      }
       const url = payload.repoUrl || payload.prUrl || payload.marketplaceUrl;
       // Auto-refresh the HDW community marketplace cache so the newly
       // published plugin shows up in Hi广场 without a manual refresh.
       if (action === 'publish-hdw') {
         try {
           const { HDW_MARKETPLACE_ID, HDW_MARKETPLACE_URL, fetchHdwMarketplaceManifestText, writeCoverDigest } = await import('./http/hdw.js');
           const { ensureMarketplaceManifest } = await import('./plugins/marketplaces.js');
           // Persist the cover digest → plugin name mapping so the
           // marketplace manifest can be augmented with coverUrl.
           if (capturedCoverDigest && payload.pluginName) {
             writeCoverDigest(RUNTIME_DATA_DIR, payload.pluginName, capturedCoverDigest);
           }
           // Scenario 3: after saving entry HTML/image, push the cover
           // digest to the team project catalog so team_projects.cover_digest
           // stays in sync with the latest entry screenshot.
           if (capturedCoverDigest) {
             try {
               await collabSync.requestTeamShare(req.params.id, undefined, capturedCoverDigest);
             } catch { /* best-effort: cover digest update is non-blocking */ }
           }
           const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, RUNTIME_DATA_DIR);
           if (manifestText) {
             ensureMarketplaceManifest(db, { id: HDW_MARKETPLACE_ID, url: HDW_MARKETPLACE_URL, trust: 'trusted', manifestText });
           }
         } catch { /* best-effort; the publish itself already succeeded */ }
       }
       res.json({ ok: true, message: action === 'publish-github' ? (payload.repoUrl ? `Published plugin to ${payload.repoUrl}.` : 'Published plugin to GitHub.') : action === 'publish-hdw' ? (payload.marketplaceUrl ? `Published plugin to HDW community: ${payload.marketplaceUrl}.` : 'Published plugin to HDW community marketplace.') : (payload.prUrl ? `Opened HiDesign PR flow at ${payload.prUrl}.` : 'Opened HiDesign PR flow.'), ...(url ? { url } : {}), log: payload.steps?.map((step) => step.stderr || step.stdout || step.message || step.label).filter(Boolean) ?? [] });
      } catch (err) { res.status(400).json({ ok: false, message: String(err?.message || err), log: [] }); }
    },
    handleCandidateDraft: async (req, res) => {
      if (!isLocalSameOrigin(req, resolvedPort)) return res.status(403).json({ error: 'cross-origin request rejected' });
      try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const result = await generateSkillPluginDraft(db, projectRoot, req.params.id, req.params.candidateId); if (!result) return sendApiError(res, 404, 'NOT_FOUND', 'plugin candidate not found'); res.status(result.ok ? 200 : 422).json(result); } catch (err) { res.status(400).json({ ok: false, message: String(err?.message || err) }); }
    },
   handleCandidateShareTask: async (req, res) => {
     if (!isLocalSameOrigin(req, resolvedPort)) return res.status(403).json({ error: 'cross-origin request rejected' });
    try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const body = req.body && typeof req.body === 'object' ? req.body : {}; const action = body.action === 'publish-github' || body.action === 'contribute-open-design' || body.action === 'publish-hdw' ? body.action : null; if (!action) return sendApiError(res, 400, 'BAD_REQUEST', 'plugin share action is required'); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const draft = await generateSkillPluginDraft(db, projectRoot, req.params.id, req.params.candidateId); if (!draft) return sendApiError(res, 404, 'NOT_FOUND', 'plugin candidate not found'); if (!draft.validation.ok) return res.status(422).json({ ok: false, code: 'plugin-draft-invalid', message: 'Generated plugin draft is invalid.', draft }); const task = pluginShareTaskStore.createAndStart(req.params.id, { action, path: draft.draftPath }, draft.folder); res.status(202).json({ taskId: task.id, action, path: draft.draftPath, status: task.status, startedAt: task.startedAt, draft }); } catch (err) { res.status(400).json({ ok: false, message: String(err?.message || err) }); }
     try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const body = req.body && typeof req.body === 'object' ? req.body : {}; const action = body.action === 'publish-github' || body.action === 'contribute-open-design' || body.action === 'publish-hdw' ? body.action : null; if (!action) return sendApiError(res, 400, 'BAD_REQUEST', 'plugin share action is required'); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const draft = await generateSkillPluginDraft(db, projectRoot, req.params.id, req.params.candidateId); if (!draft) return sendApiError(res, 404, 'NOT_FOUND', 'plugin candidate not found'); if (!draft.validation.ok) return res.status(422).json({ ok: false, code: 'plugin-draft-invalid', message: 'Generated plugin draft is invalid.', draft }); const publisherInfo = action === 'publish-hdw' ? await resolvePublisherInfoFromRequest(req) : {}; const task = pluginShareTaskStore.createAndStart(req.params.id, { action, path: draft.draftPath, ...publisherInfo }, draft.folder); res.status(202).json({ taskId: task.id, action, path: draft.draftPath, status: task.status, startedAt: task.startedAt, draft }); } catch (err) { res.status(400).json({ ok: false, message: String(err?.message || err) }); }
   },
   handleProjectShareTask: async (req, res) => {
     if (!isLocalSameOrigin(req, resolvedPort)) return res.status(403).json({ error: 'cross-origin request rejected' });
    try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const body = req.body && typeof req.body === 'object' ? req.body : {}; const action: PluginShareAction | null = body.action === 'publish-github' || body.action === 'contribute-open-design' || body.action === 'publish-hdw' ? body.action : null; if (!action) return sendApiError(res, 400, 'BAD_REQUEST', 'plugin share action is required'); const relativePath = normalizeProjectPluginFolderPath(body.path); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const folder = await resolveProjectChildDirectory(projectRoot, relativePath); const task = pluginShareTaskStore.createAndStart(req.params.id, { action, path: relativePath }, folder); res.status(202).json({ taskId: task.id, action, path: relativePath, status: task.status, startedAt: task.startedAt }); } catch (err) { const code = err && err.code; const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 400; sendApiError(res, status, status === 404 ? 'PLUGIN_FOLDER_NOT_FOUND' : 'BAD_REQUEST', String(err?.message || err)); }
     try { const project = getProject(db, req.params.id); if (!project) return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found'); const body = req.body && typeof req.body === 'object' ? req.body : {}; const action: PluginShareAction | null = body.action === 'publish-github' || body.action === 'contribute-open-design' || body.action === 'publish-hdw' ? body.action : null; if (!action) return sendApiError(res, 400, 'BAD_REQUEST', 'plugin share action is required'); const relativePath = normalizeProjectPluginFolderPath(body.path); const projectRoot = resolveProjectDir(PROJECTS_DIR, req.params.id, project.metadata); const folder = await resolveProjectChildDirectory(projectRoot, relativePath); const publisherInfo = action === 'publish-hdw' ? await resolvePublisherInfoFromRequest(req) : {}; const task = pluginShareTaskStore.createAndStart(req.params.id, { action, path: relativePath, ...publisherInfo }, folder); res.status(202).json({ taskId: task.id, action, path: relativePath, status: task.status, startedAt: task.startedAt }); } catch (err) { const code = err && err.code; const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 400; sendApiError(res, status, status === 404 ? 'PLUGIN_FOLDER_NOT_FOUND' : 'BAD_REQUEST', String(err?.message || err)); }
   },
  };

  // Plan §3.A1: shared helper used by every endpoint that has to resolve
  // plugin context against the live registry. Skills + design systems are
  // walked from disk; craft is empty in v1; atoms come from the
  // first-party catalog. Project-scoped overrides arrive in Phase 4.
  async function loadPluginRegistryView(options: {
    workspaceId?: string | null;
    workspaceMemberId?: string | null;
  } = {}) {
    const skills = await listAllSkills(options);
    // Spec §23.3.3: surface the bundled scenario plugins so apply()
    // can fall back to the matching scenario's pipeline when the
    // consumer plugin omits od.pipeline. Each scenario carries a
    // `taskKind` that picks the match.
    const scenarios = collectBundledScenarios();
    return {
      skills: skills.map((s) => ({ id: s.id, title: s.name, description: s.description })),
      designSystems: [],
      craft: [],
      atoms: FIRST_PARTY_ATOMS.map((a) => ({ id: a.id, label: a.label })),
      scenarios,
    };
  }

  // Pure read off `installed_plugins`: rows whose source_kind='bundled'
  // AND od.kind='scenario' AND od.pipeline is non-empty become entries
  // the apply path can fall back to. Scenario plugins from third-party
  // sources are intentionally NOT trusted as defaults — the bundled
  // boot walker (apps/daemon/src/plugins/bundled.ts) is the only writer
  // of source_kind='bundled', so this function never grants the
  // privilege to user-installed scenarios.
  //
  // Plan §3.O1 / §C-stage of plugin-driven-flow-plan: more than one
  // bundled scenario may share a `taskKind` (e.g. `od-media-generation`
  // also claims `new-generation` so the kind → scenario map can route
  // image / video / audio projects to it). The pipeline-fallback
  // resolver expects ONE scenario per taskKind, so this function
  // dedupes and prefers the canonical id `od-<taskKind>` as the
  // pipeline-fallback winner. Non-canonical scenarios still install
  // and run through their explicit pluginId path; they just don't get
  // to hijack a consumer plugin that omitted `od.pipeline`.
  function collectBundledScenarios() {
    type ScenarioEntry = {
      id: string;
      taskKind: 'new-generation' | 'figma-migration' | 'code-migration' | 'tune-collab';
      pipeline: NonNullable<NonNullable<import('@open-design/contracts').PluginManifest['od']>['pipeline']>;
    };
    const byTaskKind = new Map<ScenarioEntry['taskKind'], ScenarioEntry>();
    try {
      const all = listInstalledPlugins(db);
      for (const row of all) {
        if (row.sourceKind !== 'bundled') continue;
        const od = row.manifest.od;
        if (!od || od.kind !== 'scenario') continue;
        if (!od.pipeline || !Array.isArray(od.pipeline.stages) || od.pipeline.stages.length === 0) continue;
        const taskKind = (od.taskKind ?? 'new-generation') as ScenarioEntry['taskKind'];
        if (taskKind !== 'new-generation' && taskKind !== 'figma-migration' &&
            taskKind !== 'code-migration' && taskKind !== 'tune-collab') continue;
        const entry: ScenarioEntry = { id: row.id, taskKind, pipeline: od.pipeline };
        const existing = byTaskKind.get(taskKind);
        if (!existing || entry.id === `od-${taskKind}`) {
          byTaskKind.set(taskKind, entry);
        }
      }
    } catch {
      // On a fresh install the table may not exist yet; surface no
      // scenarios rather than crash the apply path.
      return [];
    }
    return Array.from(byTaskKind.values());
  }

  const readWorkspaceTeamPlugin = async (
    workspaceId: string,
    pluginId: string,
  ) => {
    const marker = await readTeamResourceMaterialization(
      PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
      workspaceId,
      pluginId,
      pluginId,
    );
    if (!marker) return null;
    if (!workspaceTeamPluginBindingAllowsRead(db, workspaceId, pluginId)) {
      return null;
    }
    // Upgrade compatibility: materializations created before Team plugins
    // joined `workspace_resources` remain readable, but the first exact-scope
    // read adopts them so hub SSE/reconnect/poll retractions can tombstone
    // them from then on. Never takes over a Personal or other-Workspace row.
    const teamBindingResourceId = workspaceTeamPluginBindingResourceId(
      workspaceId,
      pluginId,
    );
    const existingBinding = getWorkspaceResourceByResourceId(
      db,
      'plugin',
      teamBindingResourceId,
    );
    if (!existingBinding) {
      ensureWorkspaceResource(
        db,
        'plugin',
        workspaceId,
        teamBindingResourceId,
        {
          visibility: 'team',
          resourceState: 'active',
          resourceHubResourceId: marker.hubResourceId,
        },
      );
    }
    return resolveWorkspaceTeamPluginWithBindingGate({
      bindingAllowsRead: () =>
        workspaceTeamPluginBindingAllowsRead(db, workspaceId, pluginId),
      resolve: async () => {
        const resolved = await resolvePluginFolder({
          folder: teamResourceMaterializationDir(
            PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
            workspaceId,
            pluginId,
            pluginId,
          ),
          folderId: pluginId,
          sourceKind: 'user',
          source: marker.sourceKey,
        });
        return resolved.ok ? resolved.record : null;
      },
    });
  };
  const listWorkspacePlugins = async (
    dbHandle,
    workspaceId?: string | null,
    workspaceMemberId?: string | null,
  ) => {
    const personal = listInstalledPlugins(dbHandle, workspaceId, workspaceMemberId);
    const exactWorkspaceId = workspaceId?.trim();
    if (!exactWorkspaceId) return personal;
    const workspaceRoot = teamResourceWorkspaceRoot(
      PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
      exactWorkspaceId,
    );
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(workspaceRoot, { withFileTypes: true });
    } catch {
      return personal;
    }
    const team = (
      await Promise.all(
        entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => readWorkspaceTeamPlugin(exactWorkspaceId, entry.name)),
      )
    ).filter((plugin): plugin is NonNullable<typeof plugin> => plugin != null);
    const teamIds = new Set(team.map((plugin) => plugin.id));
    return [...team, ...personal.filter((plugin) => !teamIds.has(plugin.id))];
  };
  const getWorkspacePluginForRequest = async (
    dbHandle,
    id: string,
    workspaceId: string | null,
    workspaceMemberId?: string | null,
  ) => {
    const exactWorkspaceId = workspaceId?.trim();
    if (exactWorkspaceId) {
      const team = await readWorkspaceTeamPlugin(exactWorkspaceId, id);
      if (team) return team;
    }
    const plugin = getInstalledPlugin(dbHandle, id);
    return plugin && pluginVisibleFromWorkspace(dbHandle, plugin, workspaceId, workspaceMemberId)
      ? plugin
      : null;
  };
  const getLocalPluginBySource = async (
    dbHandle,
    id: string,
    source: string,
  ) => resolveLocalPluginBySource({
    db: dbHandle,
    id,
    source,
    userPluginsRoot: PLUGIN_REGISTRY_ROOTS.userPluginsRoot,
  });

  registerPluginRoutes(app, {
    db,
    authorizeProjectRequest,
    teamResources: collab.teamResources,
    paths: { PROJECTS_DIR, PLUGIN_REGISTRY_ROOTS, PLUGIN_LOCKFILE_PATH },
    ids: idDeps,
    projectStore: projectStoreDeps,
    conversations: conversationDeps,
    fetchProjectCreationWorkspaceDirectory,
    verifyWorkspaceReadAuthority,
    verifyWorkspaceRequestAuthority,
    workspaceResources: {
      getWorkspaceResource,
      getWorkspaceResourceByResourceId,
      workspaceTeamPluginBindingAllowsRead,
      getWorkspaceProjectByProjectId,
    },
    plugins: {
      listInstalledPlugins: listWorkspacePlugins,
      getInstalledPlugin,
      getWorkspacePlugin: getWorkspacePluginForRequest,
      getLocalPluginBySource,
      installPlugin,
      isSafePluginId,
      uninstallPlugin,
      installFromLocalFolder,
      applyPlugin,
      doctorPlugin,
      getSnapshot,
      pruneExpiredSnapshots,
      readPluginLockfile,
      resolvePluginSnapshot,
      MissingInputError,
      pluginPromptBlock,
      listSkillPluginCandidates,
      dismissSkillPluginCandidate,
      generateSkillPluginDraft,
      FIRST_PARTY_ATOMS,
    },
    helpers: pluginRouteHelpers,
  });
  registerAtomRoutes(app, {
    db,
    resources: { FIRST_PARTY_ATOMS },
  });
  registerPluginMarketplaceRoutes(app, {
    taskDependencyAccess,
    awaitCommunityCatalog: () => communityCatalogReady,
    db,
    get bundledMarketplaceEntries() { return bundledMarketplaceEntries; },
    createMarketplaceFetcher,
    marketplaceRegistryIdFromUrl,
    dataDir: RUNTIME_DATA_DIR,
    triggerCoverForProjectEntry: projectRouteResult?.coverHelpers?.triggerCoverForProjectEntry,
  });
  registerPluginAssetRoutes(app, {
    db,
    verifyWorkspaceRequestAuthority,
    getWorkspacePlugin: getWorkspacePluginForRequest,
    pluginAssetCache,
    AssetCacheError,
    assetCacheRewriteUrl,
    isCacheableExternalUrl,
    assembleExample,
  });

  registerSvgPathRoutes(app);
  registerGenuiRoutes(app, {
    db,
    design,
    paths: { PROJECTS_DIR },
    authorizeProjectRequest,
  });

  registerProjectPluginRoutes(app, {
    db,
    authorizeProjectRequest,
    paths: { PROJECTS_DIR, PLUGIN_REGISTRY_ROOTS, PLUGIN_LOCKFILE_PATH },
    ids: idDeps,
    projectStore: projectStoreDeps,
    conversations: conversationDeps,
    plugins: {
      listInstalledPlugins,
      getInstalledPlugin,
      installPlugin,
      isSafePluginId,
      uninstallPlugin,
      installFromLocalFolder,
      applyPlugin,
      doctorPlugin,
      getSnapshot,
      pruneExpiredSnapshots,
      readPluginLockfile,
      resolvePluginSnapshot,
      MissingInputError,
      pluginPromptBlock,
      listSkillPluginCandidates,
      dismissSkillPluginCandidate,
      generateSkillPluginDraft,
      FIRST_PARTY_ATOMS,
    },
    helpers: pluginRouteHelpers,
  });
  registerProjectUploadRoutes(app, {
    db,
    http: httpDeps,
    uploads: uploadDeps,
    node: nodeDeps,
    paths: { PROJECTS_DIR, RUNTIME_DATA_DIR },
    desktopArtifactExporter,
    daemonUrlRef,
    hdwCloudClient,
    waitForProjectContentSync,
    notifyTeamProjectCoverChanged: (workspaceId, projectId) =>
      emitTeamProjectsChanged(workspaceId, {
        projectId,
        kind: 'metadata',
      }),
    notifyProjectCoverChanged: (workspaceId, projectId, coverDigest) => {
      emitWorkspaceEvent(workspaceId, {
        type: 'project-cover-changed',
        projectId,
        coverDigest,
        at: Date.now(),
      });
    },
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
    authorizeProjectToolRequest,
    isProjectUnmaterializedPlaceholder: (projectId) =>
      projectIsUnmaterializedSharedPlaceholder(projectId),
    projectFiles: projectFileDeps,
    verifyWorkspaceRequestAuthority,
  });

  const composeDaemonSystemPrompt = async ({
    agentId,
    projectId,
    skillId,
    skillIds,
    designSystemId,
    streamFormat,
    locale,
    sessionMode,
    canStageInheritedSkill = false,
    skillIdSource,
    appliedPluginSnapshotId,
    mediaExecution,
    byokMediaDefaults,
    freeformDeckSignal,
    mediaHintSignal,
    platformHintSignal,
    devicePlatformSignal = null,
    frozenSkillPackage,
    odNextSyntheticCanary = false,
    odNextAutomaticAdmission = false,
    runtimeCapabilitySnapshot,
  }) => {
    const project =
      typeof projectId === 'string' && projectId
        ? getProject(db, projectId)
        : null;
    const projectWorkspaceBinding =
      typeof projectId === 'string' && projectId
        ? getWorkspaceProjectByProjectId(db, projectId)
        : null;
    const projectWorkspaceId =
      typeof projectWorkspaceBinding?.workspaceId === 'string'
        ? projectWorkspaceBinding.workspaceId.trim()
        : '';
    const projectCreatorMemberId =
      typeof projectWorkspaceBinding?.createdByWorkspaceMemberId === 'string'
        ? projectWorkspaceBinding.createdByWorkspaceMemberId.trim()
        : '';
    const metadata = project?.metadata;
    const localCatalogScope = (value) => {
      const workspaceId = typeof value?.workspaceId === 'string'
        ? value.workspaceId.trim()
        : '';
      const workspaceMemberId = typeof value?.workspaceMemberId === 'string'
        ? value.workspaceMemberId.trim()
        : '';
      return workspaceId && workspaceMemberId
        ? { workspaceId, workspaceMemberId }
        : null;
    };
    // Resource provenance is intentionally independent from project
    // attribution. A Home selection can be staged while Workspace identity is
    // transitioning; the daemon persists the local catalogue partition so
    // the first run reads the same local record without waiting for identity
    // discovery or treating this as remote membership authority.
   let appConfigForPrompt = null;
    const promptCoreVariant = resolvePromptCoreVariant(process.env.OD_PROMPT_CORE);
    if (promptCoreVariant !== 'native') {
      try {
        appConfigForPrompt = await readAppConfig(RUNTIME_DATA_DIR);
      } catch (err) {
        console.warn('[app-config] readAppConfig failed', err);
      }
    }
    const requestedSkillId = typeof skillId === 'string' && skillId ? skillId : null;
    const selectedSkillId = frozenSkillPackage
      ? null
      : requestedSkillId ?? project?.skillId;
    // Website Clone runs reproduce someone else's site: the fidelity target
    // is the original page. Treating a project/app design system as
    // authoritative would overwrite the cloned site's palette/typography
    // with the user's brand, and universal craft rules would "improve"
    // visual decisions the clone must preserve verbatim — so both prompt
    // blocks are skipped for these runs. Step 6 of the skill (replace with
    // the user's own content) is where brand application belongs.
   const isWebCloneRun = metadata?.intent === 'web-clone';
    const designSystemSelection = { id: null, source: 'none' };
    const effectiveDesignSystemId = null;
    const projectResourceScope =
      typeof projectId === 'string' && projectId
        ? getWorkspaceProjectByProjectId(db, projectId)
        : null;
    // Shared with OD Next's frozen-package capture so a Skill this prompt can
    // resolve is a Skill that route can freeze, and vice versa.
    const skillResourceScope = resolveSkillCatalogScope({
      metadata,
      workspaceBinding: projectResourceScope,
    });
    let allSkillsPromise: ReturnType<typeof listAllSkillLikeEntries> | null = null;
    const loadAllSkills = async () => {
      allSkillsPromise ??= skillResourceScope
        ? listAllSkillLikeEntries(skillResourceScope)
        : listAllSkillLikeEntries();
      return await allSkillsPromise;
    };

    // A stale project default must not block a new turn. An explicit selection
    // still fails when unavailable, including an @-mention of the same ID.
    const primarySkill = selectedSkillId
      ? findSkillById(await loadAllSkills(), selectedSkillId)
      : undefined;
    if (selectedSkillId && !primarySkill) {
      const inherited = requestedSkillId === null || (
        (skillIdSource === 'project' || skillIdSource === 'project-inline')
        && requestedSkillId === project?.skillId
      );
      if (!inherited) throw new Error(`Skill "${selectedSkillId}" is not installed for this account. Add it from Community before using it.`);
      console.warn('[chat] ignoring unavailable project Skill', { projectId, skillId: selectedSkillId });
    }

    // Per-turn skills picked via the composer's @-mention popover. They
    // never persist on the project — we just append their bodies after the
    // primary skill so the agent sees one combined block this turn.
    const effectiveCanonicalSkillId = primarySkill?.id ?? null;
    const adHocSkillIds = frozenSkillPackage
      ? []
      : Array.isArray(skillIds)
      ? skillIds
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter(Boolean)
          .filter((id) => resolveSkillId(id) !== effectiveCanonicalSkillId)
      : [];

    let skillBody;
    let skillName;
    let skillMode;
    const skillModes = new Set<NonNullable<Parameters<typeof composeSystemPrompt>[0]['skillMode']>>();
    let skillCraftRequires = [];
    let activeSkillDir = null;
    const activeSkillDirs: string[] = [];
    // Per-skill Critique Theater override sourced from
    // `od.critique.policy` in the resolved skill's SKILL.md frontmatter.
    // `null` means the skill has no opinion and the lower-priority tiers
    // (project override, env override, rollout phase default) decide.
    let skillCritiquePolicy: SkillCritiquePolicy = null;
    let critiqueSkillId = effectiveCanonicalSkillId;
    const registerSkillMode = (
      mode: NonNullable<Parameters<typeof composeSystemPrompt>[0]['skillMode']> | null | undefined,
    ) => {
      if (!mode) return;
      skillModes.add(mode);
    };
    const registerPrimarySkillMode = (
      mode: NonNullable<Parameters<typeof composeSystemPrompt>[0]['skillMode']> | null | undefined,
    ) => {
      if (!mode) return;
      skillMode ??= mode;
      registerSkillMode(mode);
    };
    const registerSkillDir = (dir: string | null | undefined) => {
      if (typeof dir !== 'string' || dir.length === 0) return;
      if (!activeSkillDir) activeSkillDir = dir;
      if (!activeSkillDirs.includes(dir)) activeSkillDirs.push(dir);
    };
    const mergeSkillCritiquePolicy = (
      current: SkillCritiquePolicy,
      next: SkillCritiquePolicy,
    ): SkillCritiquePolicy => {
      if (next === 'opt-out') return 'opt-out';
      if (next === 'required') return current === 'opt-out' ? current : 'required';
      if (next === 'opt-in') {
        return current === 'required' || current === 'opt-out' ? current : 'opt-in';
      }
      return current;
    };
    if (primarySkill) {
      skillBody = primarySkill.body;
      skillName = primarySkill.name;
      registerPrimarySkillMode(primarySkill.mode);
      registerSkillDir(primarySkill.dir);
      skillCritiquePolicy = mergeSkillCritiquePolicy(skillCritiquePolicy, primarySkill.critiquePolicy);
      if (Array.isArray(primarySkill.craftRequires)) skillCraftRequires = primarySkill.craftRequires;
    }
    let composedSkillBlocks = '';
    if (adHocSkillIds.length > 0) {
      const allSkills = await loadAllSkills();
      const seen = new Set(
        effectiveCanonicalSkillId ? [String(effectiveCanonicalSkillId)] : [],
      );
      const blocks = [];
      const baseBody = skillBody && skillBody.trim().length > 0 ? skillBody : '';
      for (const id of adHocSkillIds) {
        const canonicalId = resolveSkillId(id);
        if (typeof canonicalId !== 'string' || canonicalId.length === 0) continue;
        if (seen.has(canonicalId)) continue;
        seen.add(canonicalId);
        const extra = findSkillById(allSkills, id);
        if (!extra) throw new Error(`Skill "${id}" is not installed for this account. Add it from Community before using it.`);
        registerSkillDir(extra.dir);
        registerSkillMode(extra.mode);
        if (!effectiveCanonicalSkillId && adHocSkillIds.length === 1) {
          registerPrimarySkillMode(extra.mode);
        }
        if (!critiqueSkillId || extra.critiquePolicy !== null) critiqueSkillId = canonicalId;
        skillCritiquePolicy = mergeSkillCritiquePolicy(
          skillCritiquePolicy,
          extra.critiquePolicy,
        );
        if (Array.isArray(extra.craftRequires)) {
          for (const craft of extra.craftRequires) {
            if (!skillCraftRequires.includes(craft)) skillCraftRequires.push(craft);
          }
        }
        blocks.push(
          `\n\n---\n\n## Composed skill — ${extra.name || id}\n\n${(extra.body || '').trim()}`,
        );
      }
      if (blocks.length > 0) {
        composedSkillBlocks = blocks.join('');
        skillBody = baseBody + composedSkillBlocks;
        if (!skillName) {
          skillName = adHocSkillIds.length === 1
            ? findSkillById(allSkills, adHocSkillIds[0])?.name ?? null
            : 'composed';
        }
      }
    }

    // Stage A of plugin-driven-flow-plan: when the run is bound to a
    // plugin snapshot, prefer the plugin's local SKILL.md (declared via
    // `od.context.skills[{ path: './SKILL.md' }]`) over the global
    // skill. Without this override the agent loses the plugin's
    // template / token / layout rules and falls back to generic prompt
    // behaviour even though the user explicitly applied the plugin.
    if (
      typeof appliedPluginSnapshotId === 'string'
      && appliedPluginSnapshotId.length > 0
    ) {
      try {
        const snap = getSnapshot(db, appliedPluginSnapshotId);
        if (snap?.pluginId) {
          const { getSnapshotContextCraft } = await import('./plugins/context-craft.js');
          for (const craft of getSnapshotContextCraft(snap)) {
            if (!skillCraftRequires.includes(craft)) skillCraftRequires.push(craft);
          }
          const plugin = getInstalledPlugin(db, snap.pluginId);
          if (plugin) {
            const { loadPluginLocalSkill } = await import('./plugins/local-skill.js');
            const local = await loadPluginLocalSkill(plugin);
            if (local) {
              skillBody = local.body + composedSkillBlocks;
              skillName = local.name;
              activeSkillDir = local.dir;
              registerSkillDir(local.dir);
            } else {
              // The plugin references a shared global skill by id
              // (`od.context.skills[{ ref: '<skill-id>' }]`) instead of
              // shipping its own SKILL.md — resolve it from the global
              // registry so the pinned plugin still gets the skill body AND
              // its companion dir staged into the project cwd (scripts, etc).
              // Lets many example plugins share one skill without each
              // duplicating the SKILL.md and its scripts.
              const skillRef = plugin.manifest?.od?.context?.skills?.find(
                (ref): ref is { ref: string } =>
                  typeof (ref as { ref?: unknown })?.ref === 'string'
                  && (ref as { ref: string }).ref.trim().length > 0,
              )?.ref?.trim();
              if (skillRef) {
                const allSkills = await loadAllSkills();
                const refSkill = findSkillById(allSkills, skillRef);
                if (refSkill) {
                  skillBody = refSkill.body + composedSkillBlocks;
                  skillName = refSkill.name;
                  activeSkillDir = refSkill.dir;
                  registerPrimarySkillMode(refSkill.mode);
                  registerSkillDir(refSkill.dir);
                  skillCritiquePolicy = mergeSkillCritiquePolicy(
                    skillCritiquePolicy,
                    refSkill.critiquePolicy,
                  );
                  if (Array.isArray(refSkill.craftRequires)) {
                    for (const craft of refSkill.craftRequires) {
                      if (!skillCraftRequires.includes(craft)) skillCraftRequires.push(craft);
                    }
                  }
                }
              }
            }
          }
        }
      } catch (err) {
        console.warn(
          `[plugins] pluginSkillBody load failed: ${err?.message ?? err}`,
        );
     }
   }

    if (promptCoreVariant === 'native') {
      const nativeSkill = selectNativeSkillContext({
        skillBody, skillDir: activeSkillDir, sessionMode,
        projectSkillId: project?.skillId, requestedSkillId: skillId, skillIdSource, mentionedSkillIds: skillIds,
        canStage: canStageInheritedSkill, hasSnapshot: Boolean(appliedPluginSnapshotId || frozenSkillPackage),
      });
      const systemPromptInputs = {
        ...nativeSkill,
        skillName,
        metadata,
        streamFormat,
        locale: typeof locale === 'string' ? locale : undefined,
        promptCoreVariant,
        sessionMode,
        htmlPrototypePages: metadata?.kind === 'prototype' || effectiveCanonicalSkillId === 'od-default',
      };
      return {
        prompt: composeSystemPrompt(systemPromptInputs),
        effectiveSkillId: effectiveCanonicalSkillId,
        activeSkillDir,
        activeSkillDirs,
        critiqueShouldRun: false,
        designSystemSelection: {
          id: null,
          requestedId: null,
          source: 'none',
          digest: null,
        },
        promptTelemetryParts: {
          skillPrompt: nativeSkill.skillBody ?? nativeSkill.inheritedSkillEntry ?? '',
          designSystemPrompt: '',
          pluginStagePrompt: '',
        },
        stableSectionInputs: systemPromptInputs,
      };
    }

    let craftBody;
    let craftSections;

    // Personal-memory body is always recomputed at compose time so a
    // memory the user just edited in settings shows up on the very next
    // run. composeMemoryBody returns '' when memory is disabled or
    // empty; the composer drops the block on a falsy value.
    let memoryBody = '';
    try {
      memoryBody = await composeMemoryBody(RUNTIME_DATA_DIR);
    } catch (err) {
      console.warn('[memory] composeMemoryBody failed', err);
    }

    // Per-hook switches for the two-loop memory feature. Read alongside the
    // memory body so the composer can gate the PRE intent-gateway brief and
    // the POST self-verify scorecard on the same config the settings panel
    // writes. Read failure falls through to undefined hooks, which the
    // composer treats as on-by-default — matching the config's default-on
    // semantics.
    let memoryHooks: { profile?: boolean; rewrite?: boolean; verify?: boolean } | undefined;
    try {
      const memCfg = await readMemoryConfig(RUNTIME_DATA_DIR);
      memoryHooks = {
        profile: memCfg.profileEnabled,
        rewrite: memCfg.rewriteEnabled,
        verify: memCfg.verifyEnabled,
      };
    } catch (err) {
      console.warn('[memory] readMemoryConfig failed', err);
    }

    // User-level custom instructions from app-config.json.
    let userInstructions = '';
    if (appConfigForPrompt?.customInstructions) {
      userInstructions = appConfigForPrompt.customInstructions;
    }
    const projectInstructions = project?.customInstructions ?? '';

    let designSystemBody;
    let designSystemTitle;
    let designSystemUsageMd;
    let designSystemTokensCss;
    let designSystemComponentsManifest;
    let designSystemFixtureHtml;
    let designSystemPullIndex;
    let designSystemImportMode;
    let designSystemCraftApplies = [];
    let designSystemCraftExemptions = [];
    let activeDesignSystemId = null;
    let designSystemDigest = null;

    const requestedCraft = resolveCraftRequirements({
      isWebCloneRun,
      metadataKind: metadata?.kind,
      skillModes,
      freeformDeckSignal,
      skillRequires: skillCraftRequires,
      designSystemApplies: designSystemCraftApplies,
      designSystemExemptions: designSystemCraftExemptions,
    });
    if (requestedCraft.length > 0) {
      const loaded = await loadCraftSections(CRAFT_DIR, requestedCraft);
      if (loaded.body) {
        craftBody = loaded.body;
        craftSections = loaded.sections;
      }
    }

    const template =
      metadata?.kind === 'template' && typeof metadata.templateId === 'string'
        ? (getTemplate(db, metadata.templateId) ?? undefined)
        : undefined;
    let audioVoiceOptions = [];
    let audioVoiceOptionsError;
    if (
      metadata?.kind === 'audio' &&
      metadata?.audioKind === 'speech' &&
      metadata?.audioModel === 'elevenlabs-v3' &&
      !metadata?.voice
    ) {
      try {
        audioVoiceOptions = await listElevenLabsVoiceOptions(PROJECT_ROOT, { limit: 100 });
      } catch (err) {
        audioVoiceOptionsError = err && err.message ? err.message : String(err);
        console.warn('[elevenlabs] voice option lookup failed:', audioVoiceOptionsError);
      }
    }

    // Thread the critique config plus the active design-system / skill data
    // into the composer when critique is enabled. Without this the spawned
    // child receives the legacy single-pass prompt and the parser waits for
    // <CRITIQUE_RUN> tags the model was never told to emit. The composer
    // itself ignores these fields when the top-line gate is false, so the
    // legacy path stays untouched.
    //
    // Top-line gate (post-Phase-15 wireup): the daemon now routes every
    // candidate run through the rollout resolver instead of reading the
    // env-var flag directly. The resolver carries the full priority
    // matrix: skill `od.critique.policy` veto > project override > env
    // override > rollout phase default. On a fresh install with M0
    // dark-launch defaults the resolver returns `false`, so prod traffic
    // is unchanged until an operator flips the env var or a project
    // opts in. The skill-policy input is sourced from
    // `od.critique.policy` in the active skill's SKILL.md frontmatter
    // (parsed in `skills.ts:normalizeCritiquePolicy`). The project
    // override input is sourced from the `critiqueTheaterEnabled`
    // field on the project's metadata blob, which is what the M1
    // Settings toggle writes through the existing settings endpoint.
    // Both inputs collapse to `null` when the skill / project has
    // not expressed an opinion, which is the resolver's "fall through
    // to env / phase default" signal.
    // Per-project override: the M1 Settings toggle writes
    // `critiqueTheaterEnabled` onto the project's metadata blob via
    // the existing settings round-trip. A boolean wins outright; any
    // other type (missing key, malformed value) collapses to `null`
    // so the resolver falls through to the env / phase tiers exactly
    // the way it did when the toggle had never been touched.
    const projectCritiqueOverride = narrowProjectCritiqueOverride(metadata);
    const critiqueEnabledForRun = isCritiqueEnabled({
      phase: parseRolloutPhase(process.env.OD_CRITIQUE_ROLLOUT_PHASE),
      skillPolicy: skillCritiquePolicy,
      projectOverride: projectCritiqueOverride,
      envOverride: parseEnvEnabled(process.env.OD_CRITIQUE_ENABLED),
    });
    const critiqueBrand = critiqueEnabledForRun
      && typeof designSystemTitle === 'string'
      && typeof designSystemBody === 'string'
      ? { name: designSystemTitle, design_md: designSystemBody }
      : undefined;
    const critiqueSkill = critiqueEnabledForRun && typeof critiqueSkillId === 'string'
      ? { id: critiqueSkillId }
      : undefined;
    // Single-source-of-truth eligibility check. The composer downstream
    // appends <CRITIQUE_RUN> instructions only when this check passes, and
    // the spawn path routes runs through runOrchestrator(...) only when the
    // SAME flag is true, so prompt and orchestrator stay in lockstep.
    //
    // Non-plain adapters (claude-stream-json, copilot-stream-json,
    // json-event-stream, acp-json-rpc, pi-rpc) emit their own wrapper
    // protocol; the v1 critique parser only understands plain stdout. The
    // spawn path falls through to legacy generation for those, so the
    // panel addendum has to be suppressed here too: otherwise the model
    // is instructed to emit Critique Theater tags that no orchestrator
    // consumes.
    const resolvedExclusiveSurface = resolveExclusiveSurface({
      metadata,
      skillMode,
      skillModes: skillModes.size > 0 ? Array.from(skillModes) : undefined,
    });
    const isMediaSurface =
      resolvedExclusiveSurface === 'image'
      || resolvedExclusiveSurface === 'video'
      || resolvedExclusiveSurface === 'audio';
    const isPlainAdapter = (streamFormat ?? 'plain') === 'plain';
    const critiqueShouldRun = promptCoreVariant !== 'native'
      && critiqueEnabledForRun
      && critiqueBrand !== undefined
      && critiqueSkill !== undefined
      && !isMediaSurface
      && isPlainAdapter;
    // Only thread the critique fields when the run is actually eligible;
    // otherwise the composer's own internal eligibility check (cfg.enabled
    // && brand && skill && !isMediaSurface) might still fire on
    // non-plain adapters and we'd emit the panel for a run the orchestrator
    // skips. Gating the threading itself keeps composer + orchestrator in
    // exact lockstep regardless of which side enforces eligibility.
    let pluginBlock;
    if (
      typeof appliedPluginSnapshotId === 'string'
      && appliedPluginSnapshotId.length > 0
    ) {
      try {
        const snap = getSnapshot(db, appliedPluginSnapshotId);
        if (snap) pluginBlock = pluginPromptBlock(snap);
      } catch (err) {
        console.warn(
          `[plugins] pluginBlock build failed: ${err?.message ?? err}`,
        );
      }
    }

    // Plan §3.M2 / §3.V1 / spec §23.4 — render each stage's atoms[]
    // into `## Active stage` blocks via the contracts helper when
    // the run carries a snapshot with a pipeline. Default is now ON
    // (flipped in §3.V1 once the bundled SKILL.md fragments covered
    // every Phase 6/7/8 atom); set OD_BUNDLED_ATOM_PROMPTS=0 to opt
    // out (the runs that need pre-§3.V1 byte-equal prompts: snapshot
    // replay against an older daemon, regression-bisects).
    let activeStageBlocks;
    const bundledAtomPromptsEnabled = process.env.OD_BUNDLED_ATOM_PROMPTS !== '0';
    if (
      bundledAtomPromptsEnabled
      && typeof appliedPluginSnapshotId === 'string'
      && appliedPluginSnapshotId.length > 0
    ) {
      try {
        const snap = getSnapshot(db, appliedPluginSnapshotId);
        const stages = snap?.pipeline?.stages ?? [];
        // Strategy snapshots use the strict loader below, after their exact
        // pipeline and package binding have been revalidated. Keep this
        // legacy warn/fallback path only for ordinary snapshots.
        if (!snap?.strategy && stages.length > 0) {
          const { loadAtomBodies } = await import('./plugins/atom-bodies.js');
          const { renderActiveStageBlocks } = await import('@open-design/contracts');
          const stageViews = [];
          for (const stage of stages) {
            const bodies = await loadAtomBodies(db, stage.atoms ?? []);
            stageViews.push({ stageId: stage.id, bodies });
          }
          // Issue #6238 — the builder inlines each atom body exactly
          // once across the pipeline; stages that re-declare an atom
          // get a one-line back-reference instead of the full body.
          const blocks = renderActiveStageBlocks(stageViews);
          if (blocks.length > 0) activeStageBlocks = blocks;
        }
      } catch (err) {
        console.warn(`[plugins] activeStageBlocks build failed: ${(err)?.message ?? err}`);
      }
    }

    // Strategy identity, package/profile drift checks, atom loading, runtime
    // capability facts, and local-only synthetic policy are owned by the OD
    // Next prompt service. This composition root only supplies detected runtime
    // versions and process configuration.
    const odNextStrategyRecipe = await resolveOdNextPromptRecipeForRun({
      db,
      bundledPluginsDir: BUNDLED_PLUGINS_DIR,
      appliedPluginSnapshotId,
      agentId,
      streamFormat,
      atomPromptsEnabled: bundledAtomPromptsEnabled,
      syntheticCanary: odNextSyntheticCanary,
      automaticAdmission: odNextAutomaticAdmission,
      runtimeCapabilitySnapshot,
      getRuntimeVersions: () => ensureDetectedRuntimeVersions(
        agentId,
        agentCliEnvForAgent(appConfigForPrompt?.agentCliEnv, agentId),
      ),
    });

    // Hoisted verbatim out of the composeSystemPrompt() call so the exact same
    // object both composes the prompt and feeds section-level drift
    // attribution — a second, hand-maintained copy of these inputs would drift
    // from the real ones and mislabel the telemetry it exists to explain.
    const defaultSystemPromptInputs = {
      agentId,
      skillBody,
      skillName,
      skillMode,
      skillModes: skillModes.size > 0 ? Array.from(skillModes) : undefined,
      designSystemBody,
      designSystemTitle,
      designSystemUsageMd,
      designSystemTokensCss,
      designSystemComponentsManifest,
      designSystemFixtureHtml,
      designSystemPullIndex,
      designSystemImportMode,
      craftBody,
      craftSections,
      memoryBody,
      memoryHooks,
      metadata,
      template,
      audioVoiceOptions,
      audioVoiceOptionsError,
      // critiqueCfg.enabled is loaded from OD_CRITIQUE_ENABLED only, so a
      // run that the resolver enabled via phase / project / skill (env
      // unset) would have critiqueShouldRun = true while critiqueCfg.enabled
      // remains false. Without this override the composer's own gate
      // (cfg.enabled) drops the panel addendum, the orchestrator still
      // launches, and the parser waits for <CRITIQUE_RUN> tags the model
      // was never told to emit (codex P2 on PR #1338). Build a derived
      // config that pins enabled to the resolver decision so the composer
      // and the orchestrator agree on every eligibility input.
      critique: critiqueShouldRun ? { ...critiqueCfg, enabled: true } : undefined,
      critiqueBrand: critiqueShouldRun ? critiqueBrand : undefined,
      critiqueSkill: critiqueShouldRun ? critiqueSkill : undefined,
      locale: typeof locale === 'string' ? locale : undefined,
      sessionMode: normalizeConversationSessionMode(sessionMode),
      mediaExecution,
      byokMediaDefaults,
      streamFormat,
      executionProfile: executionProfileFromStreamFormat(streamFormat),
      ...(pluginBlock ? { pluginBlock } : {}),
      ...(activeStageBlocks ? { activeStageBlocks } : {}),
      userInstructions,
      freeformDeckSignal,
      mediaHintSignal,
     platformHintSignal,
      // Native is the product default: let the selected CLI own its workflow
      // and reasoning, with only an explicitly selected skill added by the
      // daemon. The legacy prompt stacks remain opt-in for rollback and
      // diagnostics through OD_PROMPT_CORE=classic|slim.
      promptCoreVariant,
   };
    // The example card the project was seeded from contributes reference
    // material, never authority: its SKILL.md rides in
    // `session_skills/user_selected_skills`, and its identity plus its
    // manifest build brief ride here as a `kind="fact"` block. Re-resolved
    // through the same exact local lookup that bound it, so an example that
    // was removed or replaced simply goes unnamed instead of letting another
    // same-id record speak for it.
    let odNextExampleReference;
    if (odNextStrategyRecipe) {
      const odNextExampleBinding = readVerifiedProjectExampleBinding(metadata);
      if (odNextExampleBinding) {
        try {
          odNextExampleReference = odNextExampleReferenceFact({
            binding: odNextExampleBinding,
            record: await getLocalPluginBySource(
              db,
              odNextExampleBinding.pluginId,
              odNextExampleBinding.pluginSource,
            ),
            locale: typeof locale === 'string' ? locale : undefined,
          });
        } catch (err) {
          console.warn(
            `[od-next-example] example reference fact unavailable: ${err?.message ?? err}`,
          );
        }
      }
    }
    // Handheld shell for phone-app prototypes: resolved from project metadata
    // and the user's own words (never the model's guess), then the selected
    // shell is quoted as a fact so the Build holds real handset markup.
    const odNextDeviceFrame = odNextStrategyRecipe?.taskType === 'prototype'
      ? selectOdNextDeviceFrameContextV2({
          resolution: resolveOdNextDevicePlatform({
            metadata,
            textPlatform: devicePlatformSignal,
          }),
          taskResources: odNextStrategyRecipe.taskResources,
        })
      : null;
    const odNextStableRequestContext = odNextStrategyRecipe
      ? {
          agentId,
          streamFormat,
          executionProfile: executionProfileFromStreamFormat(streamFormat),
          metadata,
          template,
          exampleReference: odNextExampleReference,
          ...(odNextDeviceFrame ? { deviceFrame: odNextDeviceFrame } : {}),
          designSystemBody,
          designSystemTitle,
          designSystemUsageMd,
          designSystemTokensCss,
          designSystemComponentsManifest,
          designSystemFixtureHtml,
          designSystemPullIndex,
          designSystemImportMode,
          craftBody,
          craftSections,
          memoryBody,
          locale: typeof locale === 'string' ? locale : undefined,
          sessionMode: normalizeConversationSessionMode(sessionMode),
          userInstructions,
          projectInstructions,
        }
      : null;
    const systemPromptInputs = odNextStrategyRecipe
      ? {
          odNextStrategyRecipe,
          ...odNextStableRequestContext,
        }
      : defaultSystemPromptInputs;
    if (odNextStrategyRecipe) {
      assertOdNextSemanticRequestFactProducerCoverage('daemon_system_prompt', {
        strategy_task_skill: odNextStrategyRecipe.taskSkill,
        strategy_task_type: odNextStrategyRecipe.taskType,
        strategy_runtime_capability_facts: odNextStrategyRecipe.planningFacts,
        project_and_design_context: {
          metadata,
          template,
          exampleReference: odNextExampleReference,
          deviceFrame: odNextDeviceFrame,
          designSystemBody,
          designSystemTitle,
          craftBody,
          craftSections,
          memoryBody,
        },
        user_and_project_instructions: { userInstructions, projectInstructions },
      });
    }
    const prompt = odNextStrategyRecipe
      ? composeOdNextStrategyCorePromptV2(odNextStrategyRecipe)
      : composeSystemPrompt(systemPromptInputs);
    // OD Next sends a canonical XML tree, not this Markdown string. The tree's
    // cache-stable head, its per-task identity, and the runtime-owned planning
    // facts are three separate products of the same verified recipe, so they are
    // composed here together and placed in different bundle slots downstream.
    const odNextBundleHead = odNextStrategyRecipe
      ? composeOdNextStrategyBundleHeadV2(odNextStrategyRecipe)
      : null;
    const odNextRecipeIdentity = odNextStrategyRecipe
      ? odNextStrategyRecipeIdentityV2(odNextStrategyRecipe)
      : null;
    const odNextRuntimeFacts = odNextStrategyRecipe
      ? renderOdNextRuntimeFactsV2(odNextStrategyRecipe, odNextStableRequestContext ?? {})
      : '';
    // The chat handler also needs to know where the active skill lives
    // on disk so it can stage a per-project copy of its side files
    // before spawning the agent. Returning that here avoids a second
    // `listSkills()` scan in `startChatRun`. critiqueShouldRun threads
    // the same panel-eligibility decision down to the spawn-path
    // orchestrator gate so prompt and orchestrator stay in lockstep.
    return {
      prompt,
      odNextBundleHead,
      odNextRecipeIdentity,
      odNextRuntimeFacts,
      odNextStableContextPrompt: odNextStableRequestContext
        ? composeOdNextStrategyStableRequestContextV2(odNextStableRequestContext)
        : '',
      effectiveSkillId: effectiveCanonicalSkillId,
      activeSkillDir,
      activeSkillDirs: odNextStrategyRecipe ? [] : activeSkillDirs,
      critiqueShouldRun: odNextStrategyRecipe ? false : critiqueShouldRun,
      designSystemSelection: {
        id: activeDesignSystemId,
        requestedId: effectiveDesignSystemId,
        source: activeDesignSystemId ? designSystemSelection.source : 'none',
        digest: designSystemDigest,
      },
      promptTelemetryParts: {
        skillPrompt: odNextStrategyRecipe?.taskSkill ?? skillBody ?? '',
        designSystemPrompt: odNextStrategyRecipe
          ? [
              designSystemTitle,
              designSystemBody,
              designSystemUsageMd,
              designSystemTokensCss,
              designSystemComponentsManifest,
              designSystemFixtureHtml,
              designSystemPullIndex,
              designSystemImportMode,
            ]
              .filter((part) => typeof part === 'string' && part.trim().length > 0)
              .join('\n\n---\n\n')
          : designSystemBody ?? '',
        pluginStagePrompt: [
          ...(odNextStrategyRecipe ? [] : [pluginBlock]),
          ...(odNextStrategyRecipe?.activeStageBlocks ?? activeStageBlocks ?? []),
        ]
          .filter((part) => typeof part === 'string' && part.trim().length > 0)
          .join('\n\n---\n\n'),
      },
      // Diagnostic only. The caller merges its own stable inputs
      // (runtimeToolPrompt, the client system prompt) in before hashing, so the
      // section map covers the whole fingerprint rather than just this half.
      stableSectionInputs: systemPromptInputs,
    };
  };

  const prepareOdNextInitialPromptBundle = createOdNextInitialPromptBundleService({
    db,
    projectsDir: PROJECTS_DIR,
    runtimeDataDir: RUNTIME_DATA_DIR,
    daemonUrl,
    sandboxEnabled: SANDBOX_RUNTIME.enabled,
    getAgentDef,
    createAgentRuntimeToolPrompt,
    composeDaemonSystemPrompt,
    releaseGitRuntimeRoot: runtimeRoot => developerTools.releaseRuntimeRoot(runtimeRoot),
    syncGitRuntime: (taskRoot, runtimeRoot) => gitRuntimeSync.ensure(taskRoot, runtimeRoot),
    gitRuntimeMirror: projectGitRuntimeRunnerMirror,
  });
  // Plan §3.I1 / §3.D / spec §10.1: fire the pipeline schedule on a
  // run's SSE stream. Synchronous first emit (the first
  // pipeline_stage_started event lands before the agent process
  // starts) + async tail. Stage D wires the atom-worker registry as
  // the default stage runner; set OD_PIPELINE_RUNNER=stub to fall
  // back to the canned v1 stub for diagnostic bisection or replay
  // of pre-Stage-D runs. Errors are swallowed (logged) so a bad
  // pipeline never blocks the agent run.
 const firePipelineForRun = (args) => {
    if (resolvePromptCoreVariant(process.env.OD_PROMPT_CORE) === 'native') return;
   const { run, snapshot, runs, db: dbHandle } = args;
    if (!snapshot?.pipeline?.stages?.length) return;
    const env = { maxIterations: readPluginEnvKnobs().maxDevloopIterations };
    const emitPipeline = (evt) => {
      try { runs.emit(run, evt.kind, evt); } catch {/* ignore */}
    };
    const emitGenui = (evt) => {
      try { runs.emit(run, evt.kind, evt); } catch {/* ignore */}
    };
    const projectIdForRun = run.projectId
      ?? snapshot.resolvedContext?.items?.[0]?.id
      ?? 'project-unknown';
    const runnerMode = process.env.OD_PIPELINE_RUNNER === 'stub'
      ? 'stub'
      : 'registry';
    let runStage;
    if (runnerMode === 'stub') {
      runStage = ({ iteration }) => ({
        signals: {
          'critique.score':  iteration >= 0 ? 4 : 0,
          'preview.ok':      true,
          'user.confirmed':  true,
        },
      });
    } else {
      registerBuiltInAtomWorkers();
      runStage = async ({ stage, iteration, snapshot: stageSnapshot }) => {
        const outcome = await runStageWithRegistry({
          db:             dbHandle,
          runId:          run.id,
          projectId:      projectIdForRun,
          conversationId: run.conversationId ?? null,
          stage,
          iteration,
          snapshot:       stageSnapshot,
          runEvents:      run.events,
        });
        return {
          signals:         outcome.signals,
          critiqueSummary: outcome.critiqueSummary,
          tokensUsed:      outcome.tokensUsed,
        };
      };
    }
    const pipelineDone = runPipelineForRun({
      db: dbHandle,
      runId:           run.id,
      projectId:       projectIdForRun,
      conversationId:  run.conversationId ?? null,
      snapshot,
      pipeline:        snapshot.pipeline,
      env,
      runStage,
      emitPipeline,
      emitGenui,
    }).catch((err) => {
      try {
        runs.emit(run, 'pipeline_stage_failed', {
          runId:      run.id,
          snapshotId: snapshot.snapshotId,
          message:    String(err?.message ?? err),
        });
      } catch { /* ignore */ }
    });
    void Promise.all([runs.wait(run), pipelineDone])
      .then(() => {
        const tokensUsed = scanRunEventsForUsageAnalytics(run.events, null, 0).total_tokens ?? null;
        if (tokensUsed === null) return;
        dbHandle.prepare(
          'UPDATE run_devloop_iterations SET tokens_used = ? WHERE run_id = ?',
        ).run(tokensUsed, run.id);
      })
      .catch((err) => {
        console.warn('[plugins] devloop tokens_used reconciliation failed', err);
      });
 };

  const detectSkillPluginCandidateForRun: typeof detectSkillPluginCandidateOnRunSuccess =
    (...args) => {
      if (resolvePromptCoreVariant(process.env.OD_PROMPT_CORE) === 'native') return;
      detectSkillPluginCandidateOnRunSuccess(...args);
    };

  const startChatRun = async (chatBody, run, { unattended = false } = {}) => {
    // A source-sync run is the daemon's own maintenance turn: it edits the
    // linked branch's source and rebuilds, and must leave no chat-shaped
    // trace in the user's task. The scope comes from the run object the
    // daemon created, never from a request body.
    const sourceSyncScope = getSourceSyncRunScope(run);
    const traceCodexResumeStart = (phase: string) => {
      const traceFile = process.env.OD_CODEX_RESUME_TRACE_FILE;
      if (traceFile && run.agentId === 'codex') {
        fs.appendFileSync(traceFile, `${new Date().toISOString()} ${phase} run=${run.id} conversation=${run.conversationId}\n`);
      }
    };
    traceCodexResumeStart('entry');
    if (activeClaudeCompactions.has(run.conversationId)) {
      return design.runs.fail(run, 'CONFLICT', 'Context compaction is running. Wait for it to finish.');
    }
    const lifecycle = createRunLifecycleTracer(run);
    lifecycle.mark('chat_run_started');
    const pendingNativeSessionContinue =
      run.nativeSessionContinuePending &&
      typeof run.nativeSessionContinuePending.sessionId === 'string'
        ? run.nativeSessionContinuePending
        : null;
    run.nativeSessionContinuePending = null;
    /** @type {Partial<ChatRequest> & { imagePaths?: string[] }} */
    chatBody = chatBody || {};
    let strategyTaskAtStart;
    try {
      strategyTaskAtStart = getStrategyTaskExecutionByRunId(db, run.id);
    } catch (error) {
      return design.runs.fail(
        run,
        error instanceof InvalidFrozenSkillPackageError
          ? 'OD_NEXT_SKILL_SNAPSHOT_INVALID'
          : 'OD_NEXT_TASK_STATE_INVALID',
        error instanceof Error ? error.message : String(error),
      );
    }
    const taskInputOwner = run.odNextTaskInputSnapshot ?? null;
    if (taskInputOwner && !strategyTaskAtStart) {
      return design.runs.fail(
        run,
        'OD_NEXT_TASK_STATE_INVALID',
        'OD Next Run retains an immutable input owner but has no persisted task mapping.',
      );
    }
    const strategyRunMapping = strategyTaskAtStart?.runs.find(
      (mapping) => mapping.runId === run.id,
    ) ?? null;
    if (
      strategyTaskAtStart
      && (
        !strategyRunMapping
        || strategyTaskAtStart.latestRunId !== run.id
        || strategyRunMapping.inputStage !== strategyTaskAtStart.inputStage
        || !taskInputOwner
        || taskInputOwner.taskExecutionId !== strategyTaskAtStart.taskExecutionId
        || taskInputOwner.manifestSha256
          !== strategyTaskAtStart.frozenInputIdentity.taskInputManifestSha256
        || strategyTaskAtStart.frozenInputIdentity.snapshotId
          !== strategyTaskAtStart.snapshotId
        || run.projectId !== strategyTaskAtStart.projectId
        || run.conversationId !== strategyTaskAtStart.conversationId
        || run.agentId !== strategyTaskAtStart.selectedAgentId
        || run.appliedPluginSnapshotId !== strategyTaskAtStart.snapshotId
        || chatBody.projectId !== strategyTaskAtStart.projectId
        || chatBody.conversationId !== strategyTaskAtStart.conversationId
        || chatBody.agentId !== strategyTaskAtStart.selectedAgentId
        || chatBody.appliedPluginSnapshotId !== strategyTaskAtStart.snapshotId
      )
    ) {
      return design.runs.fail(
        run,
        'OD_NEXT_TASK_STATE_INVALID',
        'OD Next Run, request, immutable input owner, and persisted task mapping are not one exact scope.',
      );
    }
    const persistedStrategyFinalText = strategyRunMapping?.finalText.text ?? null;
    const isOdNextRequestStage = strategyRunMapping?.inputStage === 'request';
    const hasExplicitCurrentPrompt = Object.prototype.hasOwnProperty.call(
      chatBody,
      'currentPrompt',
    );
    const strategyProtocol = strategyTaskAtStart
      ? new OdNextMachineProtocolStream()
      : null;
    let strategyVisibleEmitted = '';
    let strategyProtocolResult = null;
    let strategyToolUseCount = 0;
    let pendingStrategyContinuation = null;
    const {
      agentId,
      message,
      currentPrompt: suppliedCurrentPrompt,
      priorTranscript,
      systemPrompt,
      imagePaths = [],
      projectId,
      conversationId,
      assistantMessageId,
      clientRequestId,
      skillId,
      skillIds,
      designSystemId,
      sessionMode,
      attachments = [],
      commentAttachments = [],
      model,
      reasoning,
      serviceTier,
      locale,
      research,
      context,
      titleGeneration,
     byokProvider,
     byokMediaDefaults,
   } = chatBody;
    const usePersistedHandoff = !strategyTaskAtStart && !!chatBody.executionSelection
      && !!(run.conversationId || conversationId);
    const currentPrompt = usePersistedHandoff && typeof suppliedCurrentPrompt !== 'string'
      ? String(message ?? '')
      : suppliedCurrentPrompt;
    const nativePromptCore =
      resolvePromptCoreVariant(process.env.OD_PROMPT_CORE) === 'native';
   lifecycle.mark('prompt_build_start');
    if (typeof projectId === 'string' && projectId) run.projectId = projectId;
    if (typeof conversationId === 'string' && conversationId)
      run.conversationId = conversationId;
    if (typeof assistantMessageId === 'string' && assistantMessageId)
      run.assistantMessageId = assistantMessageId;
    if (typeof clientRequestId === 'string' && clientRequestId)
      run.clientRequestId = clientRequestId;
    if (typeof agentId === 'string' && agentId) run.agentId = agentId;
    let odNextTaskInputSnapshot = null;
    const cleanupOdNextRunInputProjection = () => {
      if (!odNextTaskInputSnapshot) return;
      try {
        removeOdNextRunInputProjection(odNextTaskInputSnapshot);
      } catch (error) {
        console.warn(
          '[od-next] run input projection cleanup failed',
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        odNextTaskInputSnapshot = null;
      }
    };
    const finishRun = (status, code = null, signal = null) => {
      cleanupOdNextRunInputProjection();
      finalizeRunMessageEvents(db, run);
      const finished = design.runs.finish(run, status, code, signal);
      if (status === 'succeeded' && titleGeneration !== true && !sourceSyncScope) {
        void inspectProjectVueAfterNormalConversation();
      }
      return finished;
    };
    const failRun = (code, message) => {
      cleanupOdNextRunInputProjection();
      return design.runs.fail(run, code, message);
    };
    // Freeze the billing address once, before the first asynchronous setup
    // step. HTTP-created runs already carry the scope captured by the request
    // authorization transaction. Internal runs pin here. Retries reuse the
    // existing property and therefore never consult a later project rebind.
    if (!Object.prototype.hasOwnProperty.call(run, 'workspaceScope')) {
      run.workspaceScope =
        typeof projectId === 'string' && projectId
          ? pinRunWorkspaceScopeForProject(db, projectId)
          : null;
      design.runs.persistState(run);
    }
    // Stash the original user prompt + per-turn config so the
    // langfuse-bridge report path can include them without reaching back
    // into chatBody across the createChatRunService boundary. Each field
    // is optional and only set when the chat body actually carried it.
    const telemetryPrompt = telemetryPromptFromRunRequest(message, currentPrompt);
    if (
      !pendingNativeSessionContinue &&
      typeof telemetryPrompt === 'string'
    ) {
      run.userPrompt = telemetryPrompt;
    }
    if (typeof model === 'string' && model) run.model = model;
    if (typeof reasoning === 'string' && reasoning) run.reasoning = reasoning;
    if (typeof serviceTier === 'string' && serviceTier) run.serviceTier = serviceTier;
    if (typeof skillId === 'string' && skillId) run.skillId = skillId;
    if (typeof designSystemId === 'string' && designSystemId)
      run.designSystemId = designSystemId;
    const conversationSession =
      typeof conversationId === 'string' && conversationId
        ? getConversation(db, conversationId)
        : null;
    const runSessionMode =
      sessionMode === 'chat' || sessionMode === 'design' || sessionMode === 'plan'
        ? normalizeConversationSessionMode(sessionMode)
        : normalizeConversationSessionMode(conversationSession?.sessionMode);
    const projectGitWorkspaceIntent = shouldPrepareProjectGitWorkspace(chatBody) || sourceSyncScope !== null;
    const projectGitRunnerIntent =
      shouldPrepareProjectGitRuntimeRunner(chatBody) || sourceSyncScope !== null;
    const def = getAgentDef(agentId);
    if (!def)
      return failRun(
        'AGENT_UNAVAILABLE',
        `unknown agent: ${agentId}`,
      );
    if (!def.bin)
      return failRun('AGENT_UNAVAILABLE', 'agent has no binary');
    run.agentTransportRequested = def.id === 'codex'
      ? resolveCodexTransport(process.env)
      : 'process';
    run.agentTransport = def.id === 'codex' ? 'exec' : 'process';
    run.agentTransportFallbackReason = null;
    const byokOpenCodeProvider = def.id === 'byok-opencode'
      ? buildOpenCodeByokProviderConfig(
          byokProvider,
          typeof model === 'string' ? model : null,
          chatBody.executionSelection?.kind === 'api' ? chatBody.executionSelection.connectionId : undefined,
        )
      : null;
    if (def.id === 'byok-opencode' && !byokOpenCodeProvider) {
      return failRun(
        'BYOK_PROVIDER_REQUIRED',
        BYOK_OPENCODE_PROVIDER_REQUIRED_MESSAGE,
      );
    }
    const requestedRuntimeModel = def.id === 'byok-opencode'
      ? byokOpenCodeProvider?.modelId ?? null
      : model;
    // Validate the checked-in runtime timeout hints immediately
    // after the runtime def is selected and before any side-effectful
    // setup (auto-memory extract, `.mcp.json` write/unlink,
    // composeSystemPrompt, prompt persistence). A bad def value would
    // otherwise abort the run only at watchdog-arm time, after that
    // setup has already mutated local state, leaving confusing partial
    // residue behind (issue #2467 review on PR #2579).
    //
    // Catch is intentionally narrowed to `RangeError`, the only kind
    // the runtime timeout validators are allowed to throw
    // for invalid checked-in values. Anything else (a regression that
    // makes the helper throw on a valid value, an unrelated bug
    // introduced while touching this path) should bubble up to the
    // outer chat-run starter — which surfaces it as
    // `AGENT_EXECUTION_FAILED` — rather than being misreported as
    // "the runtime def is bad" and burying the real failure.
    try {
      assertValidRuntimeDefInactivityTimeoutMs(def.inactivityTimeoutMs);
      assertValidRuntimeDefFirstOutputTimeoutMs(def.firstOutputTimeoutMs);
    } catch (err) {
      if (err instanceof RangeError) {
        return failRun('AGENT_RUNTIME_DEF_INVALID', err.message);
      }
      throw err;
    }
    const safeCommentAttachments =
      normalizeCommentAttachments(commentAttachments);
    if (
      (typeof message !== 'string' || !message.trim()) &&
      safeCommentAttachments.length === 0
    ) {
      return failRun('BAD_REQUEST', 'message required');
   }
    const browserUseRunState = nativePromptCore
      ? null
      : buildBrowserUseRunState({
          requested: isBrowserUseRequested(message, currentPrompt, systemPrompt),
          agentId: def.id,
        });
   if (browserUseRunState) {
      run.browserUse = browserUseRunState;
      design.runs.emit(run, 'diagnostic', {
        type: 'browser_use_unavailable',
        ...browserUseRunState,
      });
    }
    if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
    const runId = run.id;
    let projectGitWorktreeInitializedForRun = false;

    // Auto-memory hook. Pulls explicit "remember:" / "我是 X" / "I prefer Y"
    // markers out of the just-arrived user message and writes them as MD
    // files under <dataDir>/memory/. We await so the very next
    // composeSystemPrompt() call (a few lines below) re-reads memory from
    // disk and a marker inside this turn's message is reflected in this
    // turn's prompt. Failures are swallowed — memory is best-effort and
    // must never block the agent run.
   if (
      !nativePromptCore &&
     !sourceSyncScope &&
     (run.retryAttemptCount ?? 0) === 0 &&
     typeof message === 'string' &&
     message.trim().length > 0
   ) {
      try {
        await extractFromMessage(RUNTIME_DATA_DIR, message);
      } catch (err) {
        console.warn('[memory] extractFromMessage failed', err);
      }
    }

    // Resolve the project working directory (creating the folder if it
    // doesn't exist yet). Without one we don't pass cwd to spawn — the
    // agent then runs in whatever inherited dir, which still lets API
    // mode work but loses file-tool addressability.
    // Project directory resolution lives in projects.ts so sandbox mode can
    // consistently reject imported-folder metadata that has no managed copy.
    let cwd = null;
    let existingProjectFiles = [];
    let existingProjectFolders = [];
    if (typeof projectId === 'string' && projectId) {
      let chatMeta = null;
      try {
        const chatProject = getProject(db, projectId);
        if (def.id === 'codex' && !chatProject) {
          return failRun('NOT_FOUND', 'Project not found.');
        }
        chatMeta = chatProject?.metadata ?? null;
        if (
          projectGitWorkspaceIntent
          && chatMeta?.defaultGitBranch
          && isDeferredProjectGitWorktree(chatMeta)
        ) {
          // A copied task owns the managed directory shape but not its
          // repository yet, so its first run clones exactly like a freshly
          // created task does.
          const shouldEmitInitializationDiagnostic =
            chatMeta.defaultGitBranch.worktreeState === 'pending'
            || chatMeta.defaultGitBranch.worktreeState === 'unmaterialized';
          if (shouldEmitInitializationDiagnostic) {
            design.runs.emit(run, 'diagnostic', {
              type: 'project_git_worktree_initialization',
              runId,
              projectId,
              phase: 'started',
            });
          }
          try {
            const activatedMetadata = await activateProjectGitWorktreeForRun(
              projectId,
              chatMeta,
            );
            if (shouldEmitInitializationDiagnostic) {
              design.runs.emit(run, 'diagnostic', {
                type: 'project_git_worktree_initialization',
                runId,
                projectId,
                phase: 'succeeded',
              });
            }
            if (activatedMetadata) {
              chatMeta = activatedMetadata;
              projectGitWorktreeInitializedForRun = true;
            }
          } catch (error) {
            if (shouldEmitInitializationDiagnostic) {
              design.runs.emit(run, 'diagnostic', {
                type: 'project_git_worktree_initialization',
                runId,
                projectId,
                phase: 'failed',
              });
            }
            console.error(
              `[project-git-worktree] activation failed for ${projectId}`,
              error,
            );
            if (chatMeta?.defaultGitBranch?.worktreeState === 'pending') {
              // Keep the task, conversation, and any persisted messages.
              // Worktree activation is retryable and must not roll back the
              // already-created task.
            }
            throw new Error(
              `Git workspace activation failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        
        // ensureProject/resolveProjectDir now resolve external baseDir folders
        // internally (and assertSandboxProjectRootAvailable rejects imported
        // folders with no managed copy in sandbox mode), so we pass chatMeta
        // through instead of branching on baseDir here.
        assertSandboxProjectRootAvailable(chatMeta);
        cwd = await ensureProject(PROJECTS_DIR, projectId, chatMeta);
      } catch (err) {
        if (err instanceof SandboxImportedProjectError) {
          return failRun('BAD_REQUEST', err.message);
        }
        if (def.id === 'codex') {
          return failRun(
            'AGENT_EXECUTION_FAILED',
            `Could not prepare the user project directory: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        cwd = null;
      }
      if (cwd) {
        if (
          process.platform === 'win32'
          && def.id === 'deepseek-harness'
          && !chatMeta?.baseDir
          && cwd === resolveProjectDir(PROJECTS_DIR, projectId, chatMeta)
        ) {
          // Harness owns the sandbox policy. This only prepares the daemon-owned
          // directory for its Windows workspace-write backend.
          await prepareDshWindowsWorkspace(cwd).catch((error: unknown) => {
            console.warn('[deepseek-harness] Could not prepare the task directory ACL:',
              error instanceof Error ? error.message : String(error));
          });
        }
        try {
          existingProjectFiles = await listFiles(PROJECTS_DIR, projectId, { metadata: chatMeta });
        } catch {
          // Inventory is advisory prompt context. A concurrent project-tree
          // mutation must not erase the authoritative cwd/session identity.
          existingProjectFiles = [];
        }
        try {
          existingProjectFolders = await listProjectFolders(PROJECTS_DIR, projectId, { metadata: chatMeta });
        } catch {
          // Keep cwd stable even when a directory disappears mid-enumeration.
          existingProjectFolders = [];
        }
      } else {
        existingProjectFiles = [];
        existingProjectFolders = [];
      }
    }
    if (run.cancelRequested || design.runs.isTerminal(run.status)) return;

    if (def.id === 'codex' && !cwd) {
      return failRun('BAD_REQUEST', 'Codex runs require a user project directory.');
    }

    // Sanitise supplied image paths: must live under UPLOAD_DIR and stay
    // below the prompt-image safety cap.
    if (run.odNextTaskInputSnapshot) {
      if (
        strategyTaskAtStart
        && run.odNextTaskInputSnapshot.manifestSha256
          !== strategyTaskAtStart.frozenInputIdentity.taskInputManifestSha256
      ) {
        return failRun(
          'OD_NEXT_INPUT_SNAPSHOT_TAMPERED',
          'OD Next Run input descriptor no longer matches the persisted task identity.',
        );
      }
      try {
        odNextTaskInputSnapshot = createOdNextRunInputProjection({
          descriptor: run.odNextTaskInputSnapshot,
          snapshotsRoot: path.join(RUNTIME_DATA_DIR, 'od-next-task-inputs'),
          projectionsRoot: path.join(RUNTIME_DATA_DIR, 'od-next-run-inputs'),
          runId: run.id,
        });
      } catch (error) {
        return failRun(
          error instanceof OdNextTaskInputSnapshotError
            ? error.code
            : 'OD_NEXT_INPUT_SNAPSHOT_INVALID',
          error instanceof Error ? error.message : String(error),
        );
      }
    } else if (isOdNextRequestStage) {
      return failRun(
        'OD_NEXT_INPUT_SNAPSHOT_INVALID',
        'OD Next request Run is missing its immutable task input snapshot.',
      );
    }
    let projectRecord =
      typeof projectId === 'string' && projectId
        ? getProject(db, projectId)
        : null;
    const template = projectRecord?.metadata?.communityTemplate;
    const activeConversation = run.conversationId ?? conversationId;
    let communityTemplate = null;
    if (!sourceSyncScope && !strategyTaskAtStart && !odNextTaskInputSnapshot
      && activeConversation && template?.conversationId === activeConversation) {
      communityTemplate = await loadTemplateTurn({
        dataDir: RUNTIME_DATA_DIR, uploadDir: UPLOAD_DIR, template, conversationId: activeConversation,
      });
      if (!communityTemplate) return failRun('BAD_REQUEST', 'Template snapshot unavailable. Select the template again.');
      const stagedCover = communityTemplate.imagePath;
      if (stagedCover) {
        const previous = run.onFinalize;
        run.onFinalize = async () => {
          await fs.promises.rm(stagedCover, { force: true }).catch(() => {});
          await previous?.();
        };
      }
    }
    const inputImages = communityTemplate?.imagePath
      ? [...(Array.isArray(imagePaths) ? imagePaths : []), communityTemplate.imagePath]
      : imagePaths;
    const { safeImages, oversizedImages, failedImages } =
      resolveSafePromptImagePaths(odNextTaskInputSnapshot ? [] : inputImages);
    if (oversizedImages.length > 0) {
      return failRun(
        'BAD_REQUEST',
        'Image attachments must be 1 MB or smaller.',
      );
    }
    if (failedImages.length > 0) {
      return failRun(
        'INTERNAL_ERROR',
        'Failed to read one or more image attachments.',
      );
    }
    const transportSourceImages = odNextTaskInputSnapshot?.imagePaths ?? safeImages;
    const amrStagedImages =
      def.id === 'amr' && !odNextTaskInputSnapshot
        ? await stageAmrImagePaths(cwd ?? PROJECT_ROOT, safeImages, UPLOAD_DIR)
        : transportSourceImages;

    // Project-scoped attachments: project-relative paths inside cwd. Each
    // is run through the same path-traversal guard the file CRUD endpoints
    // use, then existence-checked. Whatever survives shows up as an
    // explicit list at the bottom of the user message so the agent knows
    // to Read it.
    const safeAttachments = !odNextTaskInputSnapshot && cwd
      ? resolveSafeProjectAttachments(cwd, attachments)
      : [];
    run.projectAttachmentPaths = odNextTaskInputSnapshot
      ? odNextTaskInputSnapshot.attachmentReferences
      : safeAttachments;

    // Local code agents don't accept a separate "system" channel the way the
    // Messages API does — we fold the skill + design-system prompt into the
    // user message. The <artifact> wrapping instruction comes from
    // systemPrompt. We also stitch in the cwd hint so the agent knows
    // where its file tools should write, and the attachment list so it
    // doesn't have to guess what the user just dropped in.
    let projectGitContextRoot: string | null = null;
    let projectGitRuntimeRoot: string | null = null;
    if (
      projectRecord
      && projectGitWorkspaceIntent
      && usesProjectGitWorktree(projectRecord.metadata)
    ) {
      const prepared = await lifecycle.measurePreparation('gitPreparationDurationMs', async () => {
        const preparedGitWorktree = await prepareProjectGitWorktree({
          preferLocalReference: true,
          metadata: projectRecord!.metadata,
          projectId: projectRecord!.id,
          projectsRoot: PROJECTS_DIR,
          dataDir: RUNTIME_DATA_DIR,
          preserveExistingFiles: true,
        });
        // The worktree is independent from the runner. Repository reads and
        // source edits only need the object cache plus this sparse worktree.
        // A runner is prepared exclusively for operations that execute code.
        const runtimeRoot = projectGitRunnerIntent
          ? await ensureProjectGitRuntimeCheckout({
            metadata: projectRecord!.metadata,
            projectId: projectRecord!.id,
            projectsRoot: PROJECTS_DIR,
            dataDir: RUNTIME_DATA_DIR,
            refreshToOrigin: true,
            mirror: projectGitRuntimeRunnerMirror,
            onReady: (runnerRoot, taskRoot) => gitRuntimeSync.ensure(taskRoot, runnerRoot),
            onStale: runnerRoot => developerTools.releaseRuntimeRoot(runnerRoot),
            onRefreshResult: (result) => {
              // A successful refresh always re-scans repository pages, including
              // a no-op refresh, so the right-hand panel cannot keep a stale list.
              if (result.state === 'refreshed') {
                emitProjectEvent(projectRecord!.id, { type: 'file-changed', path: '', kind: 'change' });
              }
            },
          })
          : null;
        if (projectGitRunnerIntent && !runtimeRoot) {
          throw new Error('git runtime runner is unavailable for this task');
        }
        return { preparedGitWorktree, runtimeRoot };
      });
      projectGitContextRoot = prepared.runtimeRoot;
      projectGitRuntimeRoot = prepared.runtimeRoot;
      projectGitWorktreeInitializedForRun ||= prepared.preparedGitWorktree?.worktreeCreated === true;
    }
    projectRecord = projectRecord
      ? getProject(db, projectRecord.id) ?? projectRecord
      : null;
    // A developer-tools prompt can advertise a runtime runner that was created
    // while this task's Git worktree selection was still pending. Grant that
    // runner for this run even though the normal worktree gate is inactive;
    // otherwise headless OpenCode auto-rejects the platform's own runner path.
    if (
      projectGitRunnerIntent
      && !projectGitRuntimeRoot
      && projectRecord
      && hasGitWorktreeMetadata(projectRecord.metadata)
    ) {
      const advertisedRuntimeRoot = developerToolsGitContext({
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        projectId: projectRecord.id,
        metadata: projectRecord.metadata,
      })?.runtimeRoot;
      if (advertisedRuntimeRoot && await fs.promises.stat(advertisedRuntimeRoot).then(
        (entry) => entry.isDirectory(),
        () => false,
      )) {
        projectGitRuntimeRoot = advertisedRuntimeRoot;
      }
    }
    const inspectProjectVue = async (force = false) => {
      if (!projectRecord) return;
      if (!force && completeVueArtifactDetectionFromMetadata(projectRecord.metadata)) return;
      try {
        const gitBacked = usesProjectGitWorktree(projectRecord.metadata);
        const inspected = await inspectProjectVueArtifacts({
          db,
          projectId: projectRecord.id,
          projectRoot: cwd ?? resolveProjectDir(
            PROJECTS_DIR,
            projectRecord.id,
            projectRecord.metadata,
          ),
          ...(projectGitContextRoot
            ? { contextRoot: projectGitContextRoot }
            : {}),
          ...(projectRecord.metadata?.defaultGitBranch?.repositoryUrl
            && projectRecord.metadata?.defaultGitBranch?.branch
            ? {
                repositoryUrl: projectRecord.metadata.defaultGitBranch.repositoryUrl,
                branch: projectRecord.metadata.defaultGitBranch.branch,
                dataDir: RUNTIME_DATA_DIR,
              }
            : {}),
          gitBacked,
          force,
        });
        projectRecord = inspected.project;
        run.projectMetadata = projectRecord.metadata;
      } catch (error) {
        console.warn(
          '[vue-artifact] project inspection failed:',
          error instanceof Error ? error.message : error,
        );
      }
    };
    if (projectGitWorkspaceIntent && projectGitWorktreeInitializedForRun) {
      await inspectProjectVue();
      if (projectRecord) {
        emitProjectEvent(projectRecord.id, {
          type: 'project-metadata-changed',
          projectId: projectRecord.id,
          at: Date.now(),
        });
      }
    }
    const inspectProjectVueAfterNormalConversation = async () => {
      const inspectProjectId = typeof projectId === 'string' && projectId
        ? projectId
        : run.projectId;
      if (!inspectProjectId) return;
      try {
        const inspected = await inspectProjectVueAfterConversation({
          db,
          projectId: inspectProjectId,
          dataDir: RUNTIME_DATA_DIR,
          projectsRoot: PROJECTS_DIR,
          ...(cwd ? { projectRoot: cwd } : {}),
        });
        if (!inspected) return;
        projectRecord = inspected.project;
        run.projectMetadata = projectRecord.metadata;
        emitProjectEvent(projectRecord.id, {
          type: 'project-metadata-changed',
          projectId: projectRecord.id,
          at: Date.now(),
        });
      } catch (error) {
        console.warn(
          '[vue-artifact] post-conversation inspection failed:',
          error instanceof Error ? error.message : error,
        );
      }
    };
    const projectGitWorktreeHint = projectRecord
      ? await renderProjectGitWorktreeHintForRun(
          projectRecord.metadata,
          projectRecord.id,
          projectGitRuntimeRoot ?? undefined,
          projectGitWorkspaceIntent,
        )
      : '';
    let runContextPrompt = nativePromptCore
      ? renderSelectedMcpRunContextPrompt(context, projectRecord?.metadata)
      : renderRunContextPrompt(context, projectRecord?.metadata);
    const linkedDirs = (() => {
      if (!Array.isArray(projectRecord?.metadata?.linkedDirs)) return [];
      const v = validateLinkedDirs(projectRecord.metadata.linkedDirs);
      return v.dirs ?? [];
    })();
    const managedProjectGitRoot = projectRecord && usesProjectGitWorktree(projectRecord.metadata)
      ? resolveProjectWorktreeRoot(
        PROJECTS_DIR,
        projectRecord.id,
        projectRecord.metadata,
      )
      : null;
    const managedProjectGitRepositoryUrl =
      projectRecord?.metadata?.defaultGitBranch?.repositoryUrl?.trim() ?? '';
    const managedProjectGitBranch =
      projectRecord?.metadata?.defaultGitBranch?.branch?.trim() ?? '';
    const managedProjectGitBaseRef = managedProjectGitRoot && managedProjectGitBranch
      ? `refs/od/context-base/${managedProjectGitBranch}`
      : null;
    let managedProjectGitNormalizationAttempts = 0;
    let managedProjectGitNormalized = false;
    let managedProjectGitNormalization: Promise<void> | null = null;
    const normalizeManagedProjectGitTaskWorktree = async () => {
      if (!managedProjectGitRoot || managedProjectGitNormalized) return;
      if (managedProjectGitNormalization) return managedProjectGitNormalization;
      if (managedProjectGitNormalizationAttempts >= 2) return;
      managedProjectGitNormalizationAttempts += 1;
      managedProjectGitNormalization = (async () => {
        try {
          const normalized = await normalizeProjectGitTaskWorktree({
            worktreeRoot: managedProjectGitRoot,
            ...(managedProjectGitRepositoryUrl
              ? { repositoryUrl: managedProjectGitRepositoryUrl }
              : {}),
            ...(managedProjectGitBranch ? { branch: managedProjectGitBranch } : {}),
          });
          managedProjectGitNormalized = true;
          if (normalized.removedPaths.length > 0) {
            console.log(
              `[project-git-worktree] removed ${normalized.removedPaths.length}`
              + ` accidentally materialized repository file(s) for ${projectRecord?.id}`,
            );
          }
        } catch (error) {
          // Cleanup is a safety boundary, not a reason to fail an otherwise
          // valid conversation. The second attempt covers the success path
          // followed by the terminal hook; every failure stays conservative.
          console.warn(
            '[project-git-worktree] task directory normalization failed:',
            error instanceof Error ? error.message : error,
          );
        } finally {
          managedProjectGitNormalization = null;
        }
      })();
      return managedProjectGitNormalization;
    };
    const advertisedProjectGitRuntimeRoot = projectRecord && hasGitWorktreeMetadata(projectRecord.metadata)
      ? developerToolsGitContext({
          projectsRoot: PROJECTS_DIR,
          dataDir: RUNTIME_DATA_DIR,
          projectId: projectRecord.id,
          metadata: projectRecord.metadata,
        })?.runtimeRoot ?? null
      : null;
    const internalOutputRoots = [
      cwd,
      managedProjectGitRoot,
      projectGitRuntimeRoot,
      advertisedProjectGitRuntimeRoot,
      ...GIT_PLATFORM_OUTPUT_ROOTS,
    ].filter(Boolean)
      .flatMap(root => [root, ...(validateLinkedDirs([root]).dirs ?? [])]);
    const isInternalOutput = (location: string) => internalOutputRoots.some(root =>
      root === location || isInsideDirectory(root, location),
    );
    // Each user action starts read-only, including projects with legacy grants.
    // Only the continuation validated by the runs route carries approvals.
    const directoryAction = getRunLinkedDirAccess(run) ?? {
      turnId: run.id, userMessageId: chatBody.userMessageId, writableDirs: [],
    };
    const approvedWritableDirs = directoryAction.writableDirs;
    for (const dir of approvedWritableDirs) {
      const target = resolveWritableLinkedDir(
        dir,
        RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
        internalOutputRoots,
      );
      if ('error' in target || target.canonical !== dir) {
        return failRun('INVALID_LINKED_DIR', 'The approved directory is no longer available.');
      }
    }
    const linkedUserTurn = run.conversationId && directoryAction.userMessageId
      ? getMessage(db, directoryAction.userMessageId, run.conversationId) : null;
    const outputInstruction = linkedUserTurn?.role === 'user' && typeof linkedUserTurn.content === 'string'
      ? linkedUserTurn.content
      : typeof currentPrompt === 'string' && currentPrompt.trim() ? currentPrompt
        : typeof message === 'string' ? message : '';
    const resolveRequestedOutputTargets = async (instruction: string) => {
      const targets = run.projectId && run.conversationId
        ? await resolveConversationOutputTargets(instruction, cwd) : [];
      return targets.length === 0 && linkedDirs.length === 1 && requestsLinkedFolderWrite(instruction)
        ? [{ root: linkedDirs[0] }]
        : targets;
    };
    let outputTargets = await resolveRequestedOutputTargets(outputInstruction);
    if (!outputTargets.length && run.projectId && run.conversationId && directoryAction.userMessageId
      && continuesPreviousWrite(outputInstruction)) {
      outputTargets = previousWriteTargets(db, run.projectId, run.conversationId, directoryAction.userMessageId)
        .filter(({ root }) => fs.existsSync(root));
    }
    // Windows has no confirmation card, so a follow-up must recover the
    // destination before permissions, prompts, and runtime config are built.
    if (!outputTargets.length && !requiresDirectoryWriteApproval()
      && run.projectId && run.conversationId
      && (chatBody.linkedDirAccessRequestId || continuesPreviousWrite(outputInstruction))) {
      const recentUserTurns = db.prepare(`
        SELECT content FROM messages WHERE conversation_id = ? AND role = 'user'
        ORDER BY position DESC LIMIT 8
      `).all(run.conversationId);
      for (const turn of recentUserTurns) {
        if (typeof turn.content !== 'string' || turn.content === outputInstruction) continue;
        outputTargets = (await resolveRequestedOutputTargets(turn.content))
          .filter(({ root }) => fs.existsSync(root));
        if (outputTargets.length > 0) break;
      }
    }
    const effectiveWritableDirs = [...new Set(approvedWritableDirs)];
    if (!requiresDirectoryWriteApproval()) {
      for (const dir of linkedDirs) {
        const resolved = resolveWritableLinkedDir(
          dir,
          RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
          internalOutputRoots,
        );
        if (!('error' in resolved) && resolved.canonical === dir) effectiveWritableDirs.push(dir);
      }
      for (const { root } of outputTargets) {
        if (isInternalOutput(root)) continue;
        const existing = existingWriteDirectory(root);
        const existingTarget = resolveWritableLinkedDir(
          existing,
          RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
          internalOutputRoots,
        );
        if ('error' in existingTarget) {
          return failRun('INVALID_LINKED_DIR', `The output directory is not available: ${existingTarget.error}`);
        }
        try {
          // The user explicitly named this output destination. Creating its
          // directory here keeps the runtime grant scoped to that exact path
          // instead of widening it to the nearest existing ancestor.
          await fs.promises.mkdir(root, { recursive: true });
        } catch (error) {
          return failRun(
            'INVALID_LINKED_DIR',
            `The output directory could not be created: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const resolved = resolveWritableLinkedDir(
          root,
          RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
          internalOutputRoots,
        );
        if ('error' in resolved || resolved.canonical !== root) {
          return failRun('INVALID_LINKED_DIR', 'The output directory is no longer available.');
        }
        effectiveWritableDirs.push(root);
      }
    }
    const writableDirs = [...new Set(effectiveWritableDirs)];
    setRunLinkedDirAccess(run, { ...directoryAction, writableDirs });
    const requiresDirectoryApproval = (dir: string) => !isInternalOutput(dir)
      && !writableDirs.some(root => root === dir || isInsideDirectory(root, dir));
    const canAskForWrite = requiresDirectoryWriteApproval()
      && Boolean(cwd && run.projectId && run.conversationId && run.assistantMessageId
        && !run.cancelRequested && titleGeneration !== true && runSessionMode !== 'plan');
    const waitingForAccess = { type: 'text_delta', delta: String(locale).startsWith('zh')
      ? '等待确认目录写入权限。' : 'Waiting for directory write approval.' };
    const askForDirectoryWrite = (target: string) => {
      if (!requiresDirectoryWriteApproval()) return false;
      const dir = existingWriteDirectory(target);
      const resolved = resolveWritableLinkedDir(
        dir,
        RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
        internalOutputRoots,
      );
      if ('error' in resolved || !requiresDirectoryApproval(resolved.canonical)) return false;
      const { request, created } = createLinkedDirAccessRequest({
        projectId: run.projectId, conversationId: run.conversationId, assistantMessageId: run.assistantMessageId,
        turnId: directoryAction.turnId, userMessageId: directoryAction.userMessageId,
        source: 'agent', dir, canonicalDir: resolved.canonical, reason: null,
      });
      if (created) emitProjectEvent(run.projectId, {
        type: LINKED_DIR_ACCESS_REQUEST_EVENT, projectId: run.projectId, requestId: request.requestId, at: Date.now(),
      });
      return true;
    };
    // Ask one directory at a time. On approval the same user message is
    // evaluated again, skipping only directories approved for this action.
    if (canAskForWrite && !strategyTaskAtStart) {
      for (const { root } of outputTargets) {
        if (!requiresDirectoryApproval(root)) continue;
        if (!askForDirectoryWrite(root)) continue;
        persistRunEventToAssistantMessage(db, run, 'agent', waitingForAccess);
        design.runs.emit(run, 'agent', waitingForAccess);
        finalizeRunMessageEvents(db, run);
        return design.runs.finish(run, 'succeeded', 0, null);
      }
    }
    const windowsOpenCodeProject = process.platform === 'win32' && Boolean(cwd) &&
      (def.id === 'opencode' || def.id === 'byok-opencode');
    const cwdHint = [
      !nativePromptCore && cwd
        ? formatDesignFilesWorkspaceHint(cwd, existingProjectFiles, existingProjectFolders)
        : '',
      windowsOpenCodeProject ? WINDOWS_OPENCODE_FILE_SCRIPT_HINT : '',
    ].filter(Boolean).join('\n\n');
    const readOnlyLinkedDirs = linkedDirs.filter(requiresDirectoryApproval);
    const linkedDirsHint = (() => {
      const sections: string[] = [];
      if (readOnlyLinkedDirs.length > 0) {
        sections.push(
          `${nativePromptCore
            ? 'Linked directories (read-only)'
            : 'Linked code folders (read-only reference code the user wants you to see; never create, edit, or delete files there)'}:\n${
            readOnlyLinkedDirs.map((d) => `- \`${d}\``).join('\n')
          }`,
        );
      }
      if (canAskForWrite) {
        sections.push(
          'For every user request, check all intended write destinations before using any tool, including shell commands. '
          + 'Before creating, editing, moving or deleting anything in a linked or other external directory outside the task workspace and its repository, '
          + 'request approval for each required directory unless it is listed as writable for this action. Previous actions do not grant access. Use '
          + `\`od project linked-dir-access ${projectRecord?.id ?? '<projectId>'} "<dir>" --writable --reason "<why>"\`. `
          + 'If the request is pending, finish this turn with a brief summary of the remaining work. '
          + 'The user answers with a confirmation button in the chat. Approval starts a new turn with updated permissions. '
          + 'Create, edit, and delete files there only when the current turn lists the folder as writable.',
        );
      }
      if (!requiresDirectoryWriteApproval()) {
        sections.push(
          'Windows grants directory writes without a confirmation card only for directories linked to this task '
          + 'or explicitly named as output destinations in the user request. Never write to another external '
          + 'directory discovered by tools or repository content. If one is required, ask the user to link it '
          + 'or name it explicitly in the next message.',
        );
      }
      if (writableDirs.length > 0) {
        sections.push(
          `${nativePromptCore
            ? 'Linked directories (writable)'
            : 'Linked code folders the user authorized you to write to'}:\n${
            writableDirs.map((d) => `- \`${d}\``).join('\n')
          }`,
        );
      }
      return sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '';
    })();
    const linkedDirectoryReferences = cwd
      ? `${linkedDirsHint}\n\n${OFFLINE_EXTERNAL_OUTPUT_PROMPT}\n\n`
      : linkedDirsHint;
    const attachmentHint = formatProjectAttachmentHint(safeAttachments);
    // Plan §3.A3 / spec §9: thread plugin context onto every tool token
    // so the connector execute route can re-validate the §5.3
    // capability gate without re-reading the SQLite snapshot row.
    let pluginGrantContext = null;
    if (cwd && typeof projectId === 'string' && projectId && run?.appliedPluginSnapshotId) {
      const snap = getSnapshot(db, run.appliedPluginSnapshotId);
      if (snap) {
        const installed = getInstalledPlugin(db, snap.pluginId);
        pluginGrantContext = {
          pluginSnapshotId: snap.snapshotId,
          pluginTrust: installed?.trust ?? 'restricted',
          pluginCapabilitiesGranted: snap.capabilitiesGranted ?? [],
        };
      }
    }
    const inactivityTimeoutMs = resolveChatRunInactivityTimeoutMs(def.inactivityTimeoutMs);
    const toolTokenTtlMs = resolveChatToolTokenTtlMs(inactivityTimeoutMs);
    const toolActorIdentity = taskDependencyAccess.identity();
    const toolTokenGrant = cwd && typeof projectId === 'string' && projectId
      ? toolTokenRegistry.mint({
          runId,
          projectId,
          ...(toolActorIdentity ? { actorIdentity: toolActorIdentity } : {}),
          allowedEndpoints: CHAT_TOOL_ENDPOINTS,
          allowedOperations: CHAT_TOOL_OPERATIONS,
          ttlMs: toolTokenTtlMs,
          ...(pluginGrantContext ?? {}),
        })
      : null;
    let toolTokenRevoked = false;
    const revokeToolToken = (reason) => {
      if (toolTokenRevoked || !toolTokenGrant) return;
      toolTokenRevoked = true;
      toolTokenRegistry.revokeToken(toolTokenGrant.token, reason);
      void taskBrowser.closeRun(toolTokenGrant.runId).catch(() => {});
    };
    // The async startup phase below (compose prompt, prepare prompt file,
    // probe models, …) has many awaits and no blanket try/finally; an
    // exception there finalizes the run via runs.fail() without running the
    // per-attempt cleanup wired to the child lifecycle. Register the grant +
    // sink release on the run's terminal chokepoint so any exit path — startup
    // throw included — revokes the capability token instead of leaking it for
    // the token TTL. Idempotent with the explicit pre-spawn/child-close cleanup.
    if (toolTokenGrant) {
      const previous = run.onFinalize;
      run.onFinalize = () => {
        revokeToolToken('run_finalized');
        const sinkRunId = toolTokenGrant.runId ?? runId;
        activeChatAgentEventSinks.delete(sinkRunId);
        activeChatRunHandles.delete(sinkRunId);
        return previous?.();
      };
    }
    // A stopped build run may withdraw its unclaimed prompt-build preparation
    // or retire an unstarted build receipt. Once the real command starts, the
    // command no longer belongs to the Run lifecycle and is stopped by the UI.
    const retirePendingBuild = run.onFinalize;
    run.onFinalize = async () => {
      try {
        await retirePendingBuild?.();
      } catch {
        // The earlier run-finalization hook is best-effort; build cleanup
        // below must still run on every terminal path.
      } finally {
        // A hidden run owns the visible conversation's compile receipt, so a
        // stopped source sync targets that receipt instead of its own. Build
        // ownership is checked separately, so it still cannot retire a compile
        // owned by another Run.
        const receiptConversationId = sourceSyncScope?.visibleConversationId ?? run.conversationId;
        if (cwd && typeof receiptConversationId === 'string' && receiptConversationId) {
          await developerTools.abandonBuildIfNotStarted(
            receiptConversationId,
            cwd,
            RUN_STOPPED_BUILD_ERROR,
            {
              runId: run.id,
              allowUnowned: !sourceSyncScope && chatBody.developmentAction === 'build',
            },
          ).catch(() => { /* best-effort */ });
        }
      }
    };
    const runtimeToolPrompt = nativePromptCore
      ? ''
      : createAgentRuntimeToolPrompt(daemonUrl, toolTokenGrant);
   const commentHint = renderCommentAttachmentHint(safeCommentAttachments);

    // Resolve external MCP config + stored OAuth tokens up-front so the
    // system prompt can warn the model away from Claude Code's synthetic
    // `*_authenticate` / `*_complete_authentication` tools for any
    // server the daemon already holds a valid Bearer for. We re-use both
    // values further down at .mcp.json write time — see the spawn block
    // below — instead of re-reading.
    let externalMcpConfig = { servers: [] };
    if (!SANDBOX_RUNTIME.enabled) {
      try {
        externalMcpConfig = await readMcpConfig(RUNTIME_DATA_DIR);
      } catch (err) {
        console.warn(
          '[mcp-config] read failed:',
          err && err.message ? err.message : err,
        );
      }
    }
    const runScopedMcpServers = Array.isArray(run?.toolBundle?.mcpServers)
      ? run.toolBundle.mcpServers
      : [];
    const externalMcpSelection = resolveExternalMcpServersForRun({
      persistedServers: externalMcpConfig.servers,
      runScopedServers: runScopedMcpServers,
      sandboxMode: SANDBOX_RUNTIME.enabled,
    });
    let enabledExternalMcp = externalMcpSelection.enabledServers;
    const { persistedTokenServerIds } = externalMcpSelection;
    const oauthTokensForSpawn = {};
    if (persistedTokenServerIds.size > 0) {
      try {
        const stored = await readAllTokens(RUNTIME_DATA_DIR);
        for (const [serverId, tok] of Object.entries(stored)) {
          if (!persistedTokenServerIds.has(serverId)) continue;
          // Default to the persisted access token; null it out if expired so
          // we never inject a stale `Authorization: Bearer …` header. The
          // model treats a server with a Bearer pinned as connected and
          // discourages re-auth, which is the worst possible UX when the
          // token is going to 401 every call.
          let access = isTokenExpired(tok) ? null : tok.accessToken;
          if (isTokenExpired(tok) && tok.refreshToken) {
            try {
              const refreshed = await refreshAndPersistToken(
                RUNTIME_DATA_DIR,
                serverId,
                tok,
              );
              if (refreshed) access = refreshed.accessToken;
            } catch (err) {
              console.warn(
                '[mcp-oauth] refresh failed for',
                serverId,
                err && err.message ? err.message : err,
              );
            }
          }
          if (access) {
            oauthTokensForSpawn[serverId] = access;
          } else {
            console.warn(
              '[mcp-oauth] skipping expired token for',
              serverId,
              '— reconnect required',
            );
          }
        }
      } catch (err) {
        console.warn(
          '[mcp-tokens] read failed:',
          err && err.message ? err.message : err,
        );
      }
    }
    const acquiredProjectMcp = resolveProjectMcpReferences(projectRecord?.metadata, enabledExternalMcp);
    const developmentContract = projectId && run.conversationId
      ? renderDevelopmentContract({ taskId: projectId, conversationId: run.conversationId, daemonUrl }) : '';
    runContextPrompt = [
      nativePromptCore
        ? renderSelectedMcpRunContextPrompt(context, acquiredProjectMcp.metadata)
        : renderRunContextPrompt(context, acquiredProjectMcp.metadata),
      projectGitWorktreeHint,
      // The web client requests a title alongside the first design turn.
      runSessionMode === 'design' && !strategyTaskAtStart && titleGeneration !== true && !chatBody.developmentAction
        && !skillId && !skillIds?.length && !run.appliedPluginSnapshotId
        ? renderPageDeliveryHint(projectRecord?.metadata, message, currentPrompt, { unattended }) : '',
      writableDirs.length > 0 || safeCommentAttachments.length > 0 ? FILE_COPY_EDIT_GUIDANCE : '',
      developmentContract,
    ].filter(Boolean).join('\n\n');
    if (acquiredProjectMcp.missing.length > 0) runContextPrompt += `\nProject MCP references unavailable for this account: ${acquiredProjectMcp.missing.join(', ')}. Ask the user to connect them from Community; do not recreate connections or credentials from project history.`;
    const projectMetadataMcpServerIds = new Set(
      projectMetadataContextSelection(acquiredProjectMcp.metadata).mcpServerIds ?? [],
    );
    let projectMcpServers = [];
    if (cwd && !isManagedProjectCwd(cwd, PROJECTS_DIR) && def.externalMcpInjection === 'codex-run-bridge') {
      try {
        projectMcpServers = await readProjectMcpServerConfigs(cwd);
      } catch (err) {
        console.warn(
          '[mcp-config] failed to read project .mcp.json:',
          err && err.message ? err.message : err,
        );
      }
    }
    const availableMcpServerIds = new Set([
      ...enabledExternalMcp.map((server) => server.id),
      ...projectMcpServers.map((server) => server.id),
      ...projectMetadataMcpServerIds,
      ...resolveManagedMcpBridgeServerIds(process.env),
    ]);
    const runMcpPlan = buildRunMcpPlan({
      projectBindingIds: projectMetadataMcpServerIds,
      context,
      runScopedServerIds: runScopedMcpServers.map((server) => server.id),
      mentionedServerIds: resolveMentionedMcpServerIds(
        telemetryPrompt,
        availableMcpServerIds,
      ),
    });
    const unavailableSelectedMcp = runMcpPlan.explicitTurnSelectionIds.filter((id) => !externalMcpSelection.enabledServers.some((server) => server.id === id)
      && !projectMcpServers.some((server) => server.id === id)
      && !resolveManagedMcpBridgeServerIds(process.env).has(id));
    if (unavailableSelectedMcp.length > 0) return failRun('MCP_NOT_CONNECTED', `MCP is not connected for this account: ${unavailableSelectedMcp.join(', ')}. Connect it from Community before using it.`);
    const runtimeMcpServerIds = new Set(runMcpPlan.runtimeServerIds);
    enabledExternalMcp = enabledExternalMcp.filter((server) => runtimeMcpServerIds.has(server.id));
    // Project-local entries are the materialized form of project bindings.
    // A bound/selected/required/mentioned/run-scoped id may activate one, while
    // a daemon-persisted server with the same id still wins so stale project
    // credentials cannot override the authoritative configuration.
    const configuredMcpServerIds = new Set(
      enabledExternalMcp.map((server) => server.id),
    );
    for (const server of projectMcpServers) {
      if (
        runtimeMcpServerIds.has(server.id)
        && !configuredMcpServerIds.has(server.id)
      ) {
        enabledExternalMcp.push(server);
        configuredMcpServerIds.add(server.id);
      }
    }
    let projectManagedMcpServerIds = new Set<string>();
    if (def.managedMcpBridges && cwd && runtimeMcpServerIds.size > 0) {
      try {
        projectManagedMcpServerIds = await readProjectManagedMcpBridgeServerIds(
          cwd,
          process.env,
        );
      } catch (err) {
        console.warn(
          '[mcp-config] failed to inspect project .mcp.json:',
          err && err.message ? err.message : err,
        );
      }
    }
    // A Home composer selection is persisted in project metadata before the
    // first run starts. Treat those refs as project configuration too; a new
    // managed project does not have a materialized `.mcp.json` yet.
    for (const id of projectMetadataMcpServerIds) {
      projectManagedMcpServerIds.add(id);
    }
    const activeManagedMcpBridges = resolveRunManagedMcpBridges(
      enabledExternalMcp,
      projectManagedMcpServerIds,
      runtimeMcpServerIds,
      process.env,
    );
    if (activeManagedMcpBridges.length > 0) {
      enabledExternalMcp = replaceManagedMcpServersWithBridges(
        enabledExternalMcp,
        activeManagedMcpBridges,
        {
          command: process.execPath,
          odBin: OD_BIN,
        },
      );
    }
    const managedMcpBridgeServerIds = new Set(
      activeManagedMcpBridges.map((bridge) => bridge.serverId),
    );
    const codexExternalMcpBridgeInjection =
      def.externalMcpInjection === 'codex-run-bridge'
        ? buildCodexExternalMcpBridgeInjection({
            servers: enabledExternalMcp,
            selectedServerIds: runtimeMcpServerIds,
            managedServerIds: managedMcpBridgeServerIds,
            oauthTokens: oauthTokensForSpawn,
            command: process.execPath,
            odBin: OD_BIN,
          })
        : { bridges: [], env: {} };
    const connectedExternalMcp = enabledExternalMcp
      .filter((s) =>
        typeof oauthTokensForSpawn[s.id] === 'string'
        || managedMcpBridgeServerIds.has(s.id),
      )
      .map((s) => ({ id: s.id, label: s.label }));
    for (const bridge of activeManagedMcpBridges) {
      if (!connectedExternalMcp.some((server) => server.id === bridge.serverId)) {
        connectedExternalMcp.push({ id: bridge.serverId });
      }
    }

    // Intent signals gate stable-region prompt blocks, so every flip changes
    // stableInstructionFingerprint and re-sends the whole stable block on
    // resume. Two rules keep flips down to genuine activations only:
    //   1. Scan user-authored text only — for transcript-resending agents
    //      `message` embeds prior ASSISTANT turns, whose copy (an earlier
    //      discovery form's own options, delivery summaries) must never flip
    //      a signal the user did not express.
    //   2. Latch detections onto the conversation (monotonic ON), so a
    //      history trim on agent switch or a non-transcript client cannot
    //      flip a previously seen signal back OFF.
    // OD_INTENT_SIGNAL_MODE=legacy restores the pre-hotfix whole-text,
   // unlatched scan.
    let intentSignals = { deck: false, media: false, platform: false, devicePlatform: undefined };
    if (!nativePromptCore) {
      const legacyIntentSignalScan = process.env.OD_INTENT_SIGNAL_MODE === 'legacy';
      const intentSignalTexts = legacyIntentSignalScan
        ? [message, currentPrompt]
        : [
            extractUserAuthoredSignalText(message),
            extractUserAuthoredSignalText(currentPrompt),
          ];
      const freshIntentSignals = {
        deck: detectDeckIntentSignal(...intentSignalTexts),
        media: detectMediaIntentSignal(...intentSignalTexts),
        platform: detectPlatformIntentSignal(...intentSignalTexts),
        devicePlatform: detectOdNextDevicePlatformFromText(...intentSignalTexts),
      };
      intentSignals =
        !legacyIntentSignalScan && typeof run.conversationId === 'string' && run.conversationId
          ? latchConversationIntentSignals(db, run.conversationId, freshIntentSignals)
          : freshIntentSignals;
    }

    const promptContext = strategyTaskAtStart
      ? {
          prompt: '',
          effectiveSkillId: null,
          activeSkillDirs: [],
          critiqueShouldRun: false,
          designSystemSelection: {
            id: typeof designSystemId === 'string' ? designSystemId : null,
            requestedId: typeof designSystemId === 'string' ? designSystemId : null,
            source: 'none',
            digest: null,
          },
          promptTelemetryParts: {
            skillPrompt: '',
            designSystemPrompt: '',
            pluginStagePrompt: '',
          },
          stableSectionInputs: {},
          odNextStableContextPrompt: '',
        }
      : await composeDaemonSystemPrompt({
        agentId,
        projectId,
        skillId,
        skillIds,
        designSystemId,
        streamFormat: def?.streamFormat ?? 'plain',
        locale,
        sessionMode: runSessionMode,
        canStageInheritedSkill: Boolean(cwd) && !chatBody.developmentAction,
        skillIdSource: chatBody.skillIdSource,
        mediaExecution: run?.mediaExecution,
        byokMediaDefaults,
        // Plan §3.M2 / §3.V1 — forward the run's snapshot id so the
        // prompt composer can splice in `## Active stage` blocks.
        // Default ON; set OD_BUNDLED_ATOM_PROMPTS=0 to opt out.
        appliedPluginSnapshotId: run?.appliedPluginSnapshotId ?? null,
        // User-authored-only, conversation-latched detections (see the
        // intentSignals block above): a deck mention in the user's own words
        // anywhere in the conversation keeps the freeform maybe-deck
        // framework injected for the conversation's whole life.
        freeformDeckSignal: intentSignals.deck,
        mediaHintSignal: intentSignals.media,
        platformHintSignal: intentSignals.platform,
        frozenSkillPackage: undefined,
      });
    const {
      effectiveSkillId: effectiveRunSkillId,
      activeSkillDirs,
      critiqueShouldRun,
      designSystemSelection,
      promptTelemetryParts,
      stableSectionInputs,
      odNextStableContextPrompt,
    } = promptContext;
    let daemonSystemPrompt = promptContext.prompt;
    const pinTaskResource = async (
      create: (dependencies: import('@open-design/contracts').TaskDependencyBinding[]) => Promise<import('@open-design/contracts').TaskDependencyBinding>,
    ) => withTaskDependencyLock(cwd!, async () => {
      const task = typeof projectId === 'string' ? getProject(db, projectId) : null;
      if (!task) throw new Error('Task is unavailable while binding its resources');
      const binding = await create(task.metadata?.runtimeDependencies ?? []);
      const latest = getProject(db, task.id)!;
      const dependencies = latest.metadata?.runtimeDependencies ?? [];
      if (!dependencies.some((item) => item.id === binding.id && item.digest === binding.digest)) {
        updateProject(db, task.id, { metadata: { ...latest.metadata, runtimeDependencies: [...dependencies, binding] } });
      }
      return binding;
    });

    run.designSystemId = designSystemSelection?.id ?? null;
    run.designSystemRequestedId = designSystemSelection?.requestedId ?? null;
    run.designSystemSelectionSource = designSystemSelection?.source ?? 'none';
    run.designSystemDigest = designSystemSelection?.digest ?? null;

    // Make skill side files reachable through three layers, in order of
    // preference. The skill preamble emitted by `withSkillRootPreamble()`
    // advertises both the cwd-relative path (1) and the absolute path
    // (2/3) so the agent can pick whichever works.
    //
    //   1. CWD-relative copy. Stage every active/composed skill into
    //      `<cwd>/.od-skills/<folder>/` so any agent CLI — not just the
    //      ones that honour `--add-dir` — can reach those files via a
    //      path inside its working directory. We copy (not symlink) so
    //      each staged directory is a true write barrier — agents cannot
    //      mutate the shipped repo resource through their cwd.
    //   2. `--add-dir` allowlist. For non-Codex agents, pass `SKILLS_DIR`
    //      and `DESIGN_SYSTEMS_DIR` so the absolute fallback path in the
    //      preamble is reachable when staging fails (e.g. the project has
    //      no on-disk cwd, or fs.cp errored). Codex treats `--add-dir`
    //      entries as writable, so Codex receives only the narrow
    //      `${CODEX_HOME:-$HOME/.codex}/generated_images` output folder
    //      for allowlisted gpt-image image projects.
    //   3. PROJECT_ROOT cwd. When `cwd` is null, the agent runs with
    //      `cwd: PROJECT_ROOT` — there the absolute path is already an
    //      in-cwd path, so neither (1) nor (2) is required for it to
    //      resolve.
    //
    // Design systems are *not* staged here. Their bodies are read by the
    // daemon and folded into the system prompt directly (see
    // `readDesignSystem`), so an agent never has to open them via the
    // filesystem.
    if (cwd && strategyTaskAtStart?.frozenSkillPackage) {
      await withTaskDependencyLock(cwd, async () => {
        const task = getProject(db, projectId)!;
        const dependencies = [...(task.metadata?.runtimeDependencies ?? [])];
        const roots = await materializeFrozenSkillPackage({
          frozen: strategyTaskAtStart.frozenSkillPackage,
          cwd,
          reuseRoot: async (root) => {
            const prior = dependencies.find((binding) => binding.root === root);
            if (!prior) return false;
            const actual = await bindStagedTaskDependency(cwd, root);
            if (actual.digest !== prior.digest) throw new Error('Pinned Skill bytes were modified');
            return true;
          },
        });
        for (const root of roots) {
          if (!dependencies.some((binding) => binding.root === root)) dependencies.push(await bindStagedTaskDependency(cwd, root));
        }
        const latest = getProject(db, task.id)!;
        updateProject(db, task.id, { metadata: { ...latest.metadata, runtimeDependencies: dependencies } });
      });
    }
    // OD Next task-profile resources (the handheld shells for prototype
    // tasks) are staged beside the frozen Skills on every strategy run, so the
    // rule card's `.od-frames/<shell>.html` paths resolve even when no platform
    // was resolved up front. Fail-soft: a staging error costs the shells, not
    // the run.
    if (cwd && strategyTaskAtStart && typeof run.appliedPluginSnapshotId === 'string') {
      try {
        const staging = await materializeOdNextDeviceFrames({
          cwd,
          resources: await loadOdNextTaskResourcesForSnapshot({
            bundledPluginsDir: BUNDLED_PLUGINS_DIR,
            snapshot: getSnapshot(db, run.appliedPluginSnapshotId),
          }),
        });
        if (staging.staged.length > 0) run.odNextStagedDeviceFrames = staging.staged;
        if (staging.skipped.length > 0) {
          console.warn(
            `[od-next-device-frames] left pre-existing project files in place: ${staging.skipped.join(', ')}`,
          );
        }
      } catch (err) {
        console.warn(
          `[od-next-device-frames] staging skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (cwd && !strategyTaskAtStart?.frozenSkillPackage && activeSkillDirs.length > 0) {
      for (const skillDir of activeSkillDirs) {
        const folderName = skillCwdAliasSegment(skillDir);
        const stage = (dependencies: import('@open-design/contracts').TaskDependencyBinding[]) => stageTaskSkillDependency({ cwd, folderName, sourceDir: skillDir, dependencies });
        const binding = await lifecycle.measurePreparation('skillPreparationDurationMs', () =>
          typeof projectId === 'string' && projectId ? pinTaskResource(stage) : stage([]));
        daemonSystemPrompt = daemonSystemPrompt.replaceAll(`.od-skills/${folderName}/`, `${binding.root}/`);
      }
    }
    if (cwd && (activeSkillDirs.length > 0 || strategyTaskAtStart?.frozenSkillPackage)) {
      daemonSystemPrompt += `\n\n${taskContextPrompt()}\n`;
      daemonSystemPrompt += '\n\n## Platform runtime resources\n'
        + 'Read reference documents as generation context. For unchanged external runtime libraries, widgets or fonts, use '
        + '`"$OD_NODE_BIN" "$OD_BIN" files acquire-dependency "$OD_PROJECT_ID" --prompt-file <path|-> --json` '
        + 'with JSON {source,files}; `files` is the explicit runtime set, relative to the source snapshot. '
        + 'For public static CDN libraries/fonts/images, use source {provider:"static-web",baseUrl:"https://<approved-static-host>/<directory>"} with relative files; the platform pins the actual content, reuses its cache, and returns the same hidden dependency.root. '
        + 'Use `files --help` for supported fixed-version source descriptors. Import and load files directly below the returned `dependency.root`; '
        + 'keep editable business code and overrides in ordinary task files. Do not curl/download unchanged libraries into business runtime/ or assets/ folders; acquire and reference them through this platform resource interface. Do not clone or copy reference projects into business folders. '
        + 'If authorization or the pinned version is unavailable, retain business source and report the dependency failure; do not substitute latest versions or local Git credentials.\n';
    }
    const importedFolderProcessRoot = cwd && typeof projectId === 'string' && projectId
      && projectRecord?.metadata?.baseDir && isSafeId(projectId)
      ? path.join(RUNTIME_DATA_DIR, 'task-process', projectId)
      : null;
    const taskProcessEnabled = Boolean(cwd && typeof projectId === 'string' && projectId && !strategyTaskAtStart
      && (!projectRecord?.metadata?.baseDir || importedFolderProcessRoot));
    if (taskProcessEnabled) {
      await prepareTaskProcessDirectory(cwd, run.id, importedFolderProcessRoot ?? undefined);
      daemonSystemPrompt += `\n\n${taskProcessPrompt()}\n`;
    }
    // Resolve the agent's effective working directory once and use it
    // everywhere the agent could read it (buildArgs runtimeContext, spawn
    // cwd, ACP session new). Falling back to PROJECT_ROOT — rather than
    // letting `spawn` inherit the daemon process cwd — is what makes the
    // absolute-path fallback in the skill preamble actually in-cwd for
    // no-project runs (packaged daemons / service launches do not start
    // their working directory from the workspace root).
    const effectiveCwd = cwd ?? PROJECT_ROOT;
    const managedOpenCode = (def.id === 'opencode' || def.id === 'byok-opencode') && isManagedProjectCwd(effectiveCwd, PROJECTS_DIR);
    const developmentAction = chatBody.developmentAction === 'preview' || chatBody.developmentAction === 'build'
      ? chatBody.developmentAction : null;
    let dependencyFailure: string | undefined;
    let previewStartBlocked = false;
    const initialPreviewGeneration = developmentAction === 'preview' && cwd && run.conversationId
      ? (await developerTools.status(run.conversationId, cwd).catch(() => null))?.preview.generation : undefined;
    const gitReferenceFiles = projectGitContextRoot && cwd
      ? await listGitReferenceFiles(projectGitContextRoot).catch(() => null)
      : null;
    const projectOutputContainmentRoot = cwd && projectRecord
      ? await resolveProjectOutputContainmentRoot({
          projectsRoot: PROJECTS_DIR,
          projectId: projectRecord.id,
          metadata: projectRecord.metadata,
          cwd,
        })
      : null;
    const baseAgentContextVersion = byokOpenCodeProvider?.sessionContextVersion ?? (
      chatBody.executionSelection
        ? JSON.stringify([def.id === 'codex' ? CODEX_PROJECT_CONTEXT_VERSION : null, chatBody.executionSelection.kind, chatBody.executionSelection.connectionId ?? null, byokProvider?.baseUrl ?? null])
        : def.id === 'codex' ? CODEX_PROJECT_CONTEXT_VERSION : null
    );
    // Codex bakes its writable roots into a session when that session is
    // created, and a resumed turn cannot add `--add-dir`. Fold the
    // user-authorized writable directories into the context version so a grant
    // or a revoke starts a fresh session that carries the current roots.
    const agentContextVersion = def.id === 'codex'
      && baseAgentContextVersion != null
      && writableDirs.length > 0
      ? `${baseAgentContextVersion}+wr:${createHash('sha256').update(writableDirs.join('\n'), 'utf8').digest('hex').slice(0, 16)}`
      : baseAgentContextVersion;
    // Start the project-artifact baseline immediately, but do not block the
    // prompt/session/MCP/runtime preparation that follows. We join this promise
    // immediately before the agent can execute, preserving the exact "before"
    // semantics while moving the directory walk off the critical path.
    const artifactBaselinePromise =
      run?.id && cwd
        ? snapshotProjectArtifactsAsync(cwd)
            .then((before) => ({ cwd, before }))
            .catch(() => null)
        : Promise.resolve(null);
    if (outputTargets.length === 0 && requiresDirectoryWriteApproval()
      && run.projectId && run.conversationId
      && (chatBody.linkedDirAccessRequestId || /^\s*(?:继续|接着|修改|更新|continue\b|resume\b|update\b|revise\b)/i.test(outputInstruction))) {
      const recentUserTurns = db.prepare(`
        SELECT content FROM messages WHERE conversation_id = ? AND role = 'user'
        ORDER BY position DESC LIMIT 8
      `).all(run.conversationId);
      for (const turn of recentUserTurns) {
        if (typeof turn.content !== 'string' || turn.content === outputInstruction) continue;
        outputTargets = await resolveConversationOutputTargets(turn.content, cwd);
        if (outputTargets.length > 0) break;
      }
    }
    const trackableLinkedDirs = [...new Set([...writableDirs, ...outputTargets.map(target => target.root)])].filter(dir =>
      !isBlockedWriteGrantDir(dir) && !isInternalOutput(dir),
    );
    const linkedFileRoots = trackableLinkedDirs.filter((dir) =>
      !trackableLinkedDirs.some((other) => other !== dir && isInsideDirectory(other, dir)),
    );
    const linkedFileBaselineKey = (dir: string) => `${run.id}\0${dir}`;
    const linkedFileBaselinePromise = Promise.all(linkedFileRoots.map(async (dir) => {
      const key = linkedFileBaselineKey(dir);
      if (linkedFileBaselines.peek(key)) return;
      // Reserve the root before scanning so overlapping runs are marked
      // contended even if one of them finishes while this scan is in flight.
      const before = new Map();
      linkedFileBaselines.remember(key, dir, before);
      const snapshot = await snapshotProjectArtifactsAsync(dir, { statOnly: true });
      for (const [file, fingerprint] of snapshot) before.set(file, fingerprint);
    }));
    let artifactBaselineRegistered = false;
    let linkedFileTrackingStarted = false;
    const registerArtifactBaselineBeforeAgentStart = async () => {
      if (artifactBaselineRegistered) return;
      artifactBaselineRegistered = true;
      const [baseline] = await Promise.all([artifactBaselinePromise, linkedFileBaselinePromise]);
      if (
        baseline
        && !run.artifactOutcome
        && !design.runs.isTerminal(run.status)
      ) {
        runArtifactBaselines.remember(run.id, baseline.cwd, baseline.before);
      }
      linkedFileTrackingStarted = !design.runs.isTerminal(run.status) && !run.cancelRequested;
    };
    const latestRunPromptForHtmlVersionSnapshot = () => {
      if (run.conversationId) {
        try {
          const row = db.prepare(
            `SELECT content
               FROM messages
              WHERE conversation_id = ?
                AND role = 'user'
                AND LENGTH(TRIM(content)) > 0
              ORDER BY COALESCE(ended_at, started_at, created_at, 0) DESC,
                       position DESC
              LIMIT 1`,
          ).get(run.conversationId);
          if (typeof row?.content === 'string' && row.content.trim()) {
            return { prompt: row.content.trim(), promptSource: 'message' as const };
          }
        } catch {
          // Version prompt provenance is best-effort.
        }
      }
      const requestPrompt =
        typeof currentPrompt === 'string' && currentPrompt.trim()
          ? currentPrompt.trim()
          : typeof message === 'string' && message.trim()
            ? message.trim()
            : null;
      return requestPrompt ? { prompt: requestPrompt, promptSource: 'message' as const } : { prompt: null };
    };
    let visionResultPath: string | undefined;
    const resolveRunArtifactOutcomeBeforeFinish = (
      afterSnapshot?: ReturnType<typeof snapshotProjectArtifacts>,
      resolvedGitInputs?: ReadonlyMap<string, string>,
    ) => {
      if (!run?.id) return null;
      if (run.artifactOutcome) return run.artifactOutcome;

      const artifactBaseline = runArtifactBaselines.take(run.id);
      const fallbackOutcome = () => ({
        artifactCount: runArtifactCountForRun(run),
        designSystemCreated: runDesignSystemCreatedForRun(run),
        previewModuleCount: runPreviewModuleCountForRun(run),
        filesWritten: runFilesWrittenForRun(run),
      });
      let outcome;
      if (!artifactBaseline || artifactBaseline.contended) {
        outcome = fallbackOutcome();
      } else {
        try {
          const after = afterSnapshot ?? snapshotProjectArtifacts(artifactBaseline.cwd);
          // A managed task worktree is authoritative: compare against the
          // daemon-owned object baseline so task edits mirrored into a runner
          // can never be mistaken for unchanged repository input. The runner
          // comparison remains only for legacy contexts without that binding.
          const gitInputs = resolvedGitInputs ?? (
            managedProjectGitRoot
              && managedProjectGitBaseRef
              && path.relative(managedProjectGitRoot, artifactBaseline.cwd) === ''
              ? new Map<string, string>()
              : gitReferenceFiles && projectGitContextRoot
                ? unchangedGitInputs(
                  artifactBaseline.cwd,
                  projectGitContextRoot,
                  gitReferenceFiles,
                  artifactBaseline.before,
                  after,
                )
                : undefined
          );
          if (gitInputs?.size) run.gitInputPaths = [...gitInputs.values()];
          const diff = diffRunArtifacts(artifactBaseline.before, after, gitInputs);
          outcome = {
            artifactCount: diff.touched,
            artifactsCreated: diff.created,
            artifactsModified: diff.modified,
            designSystemCreated: diff.designSystemCreated,
            previewModuleCount: diff.previewModuleCount,
            filesWritten: diff.filesWritten,
            projectRoot: artifactBaseline.cwd,
            diff,
          };
          run.artifactPaths = diff.touchedPaths
            .map((filePath) => path.relative(artifactBaseline.cwd, filePath))
            .map((filePath) => filePath.replaceAll('\\', '/'))
            .filter((filePath) =>
              filePath.length > 0 &&
              filePath !== '..' &&
              !filePath.startsWith('../') &&
              !path.isAbsolute(filePath),
            );
        } catch {
          outcome = fallbackOutcome();
        }
      }
      if (visionResultPath && !run.artifactPaths?.includes(visionResultPath)) {
        run.artifactPaths = [...(run.artifactPaths ?? []), visionResultPath];
        outcome.artifactCount += 1;
      }
      run.artifactCount = outcome.artifactCount;
      run.artifactOutcome = outcome;
      return outcome;
    };
    const resolveRunArtifactOutcomeBeforeFinishAsync = async () => {
      if (!run?.id || run.artifactOutcome) return resolveRunArtifactOutcomeBeforeFinish();
      const artifactBaseline = runArtifactBaselines.peek(run.id);
      if (!artifactBaseline || artifactBaseline.contended) {
        return resolveRunArtifactOutcomeBeforeFinish();
      }
      // Keep the baseline registered until the async read completes. A direct
      // cancellation may finalize synchronously in the meantime; the resolver
      // below then observes run.artifactOutcome and discards this late result.
      const afterSnapshot = await snapshotProjectArtifactsAsync(artifactBaseline.cwd);
      const gitInputs = managedProjectGitRoot
        && managedProjectGitBaseRef
        && path.relative(managedProjectGitRoot, artifactBaseline.cwd) === ''
        ? await unchangedGitHeadInputs(
          artifactBaseline.cwd,
          managedProjectGitRoot,
          managedProjectGitBaseRef,
          artifactBaseline.before,
          afterSnapshot,
        )
        : undefined;
      return resolveRunArtifactOutcomeBeforeFinish(afterSnapshot, gitInputs);
    };
    const snapshotAiHtmlVersionsBeforeSuccess = async () => {
      const origin = artifactOriginForRun({
        runId: run.id,
        externalPluginAnalytics: run.externalPluginAnalytics,
      });
      if (origin) {
        // A successful Plugin run starts pessimistically. Only the exact
        // versions returned by the snapshot writer may promote it to matched.
        run.artifactOriginStatus = 'missing_version';
        run.artifactVersionId = undefined;
      }
      const outcome = await resolveRunArtifactOutcomeBeforeFinishAsync();
      if (!outcome?.diff || !outcome.projectRoot || !run.projectId) return;
      const promptInfo = latestRunPromptForHtmlVersionSnapshot();
      const result = await snapshotAiHtmlVersionsForRun({
        projectsRoot: PROJECTS_DIR,
        projectId: run.projectId,
        projectRoot: outcome.projectRoot,
        diff: outcome.diff,
        prompt: promptInfo.prompt,
        ...(promptInfo.promptSource ? { promptSource: promptInfo.promptSource } : {}),
        ...(origin ? { origin } : {}),
        metadata: projectRecord?.metadata,
      });
      if (origin) {
        const matching = result.snapshots.filter(({ version }) =>
          version.origin?.entrySurface === origin.entrySurface
          && version.origin.externalPluginId === origin.externalPluginId
          && version.origin.pluginWorkflowId === origin.pluginWorkflowId
          && version.origin.runId === origin.runId,
        );
        if (matching.length > 0) {
          run.artifactOriginStatus = 'matched';
          const configuredEntry =
            typeof projectRecord?.metadata?.entryFile === 'string'
              ? projectRecord.metadata.entryFile.replaceAll('\\', '/')
              : null;
          const selected =
            (configuredEntry
              ? matching.find(({ fileName }) => fileName === configuredEntry)
              : undefined)
            ?? (matching.length === 1 ? matching[0] : undefined);
          run.artifactVersionId = selected?.version.id;
        }
      }
    };
    // Chain onto the run service's terminal chokepoint so startup rejection,
    // direct cancellation, shutdown, and every explicit finish path all consume
    // their filesystem baseline before the terminal SSE frame is published.
    const previousOnFinalize = run.onFinalize;
    run.onFinalize = null;
    run.onPreFinish = async (status) => {
      try {
        await previousOnFinalize?.();
      } catch (error) {
        console.warn('[runs] previous finalize hook failed:', error);
      }
      await normalizeManagedProjectGitTaskWorktree();
      // Tool-token revocation above still runs; everything below is
      // deliverable bookkeeping a hidden maintenance run must not perform.
      if (sourceSyncScope) return;
      if (projectOutputContainmentRoot && projectRecord) {
        try {
          await stageProjectGitWorktreeOutput(
            PROJECTS_DIR,
            projectRecord.id,
            projectRecord.metadata,
          );
        } catch (error) {
          console.warn(
            '[project-git-worktree] output staging failed:',
            error instanceof Error ? error.message : error,
          );
        }
      }
      try {
        await resolveRunArtifactOutcomeBeforeFinishAsync();
      } catch (error) {
        console.warn('[runs] artifact outcome resolution failed:', error);
      }
      const linkedChanges = await Promise.all(linkedFileRoots.map(async (dir) => {
        const key = linkedFileBaselineKey(dir);
        const baseline = linkedFileBaselines.peek(key);
        if (!baseline) return [];
        try {
          if (!linkedFileTrackingStarted || baseline.contended) return [];
          const after = await snapshotProjectArtifactsAsync(dir, { statOnly: true });
          const files = await diffLinkedFiles(dir, cwd, baseline.before, after, run.createdAt);
          return baseline.contended ? [] : files;
        } finally {
          linkedFileBaselines.take(key);
        }
      }));
      const files = linkedChanges.flat().filter(file => !isInternalOutput(file.path) && (
        writableDirs.some(dir => isInsideDirectory(dir, file.path))
        || outputTargets.some(target => matchesConversationOutput(target, file.path))),
      );
      if (files.length > 0) {
        if (run.projectId && run.conversationId) {
          rememberConversationOutputFiles(db, run.projectId, run.conversationId, [
            ...outputTargets,
            ...writableDirs.filter(root => !linkedDirs.includes(root)).map(root => ({ root })),
          ], files);
        }
        const payload = { type: 'linked_files_changed', files };
        persistRunEventToAssistantMessage(db, run, 'agent', payload);
        finalizeRunMessageEvents(db, run);
        design.runs.emit(run, 'agent', payload);
      }
      if (status === 'succeeded' && cwd && run.projectId && run.conversationId) {
        const htmlFiles = files.filter(file => /\.html?$/i.test(file.path));
        const entry = htmlFiles.find(file => path.basename(file.path).toLowerCase() === 'index.html') ?? htmlFiles[0];
        if (entry) {
          const projectIdForCover = run.projectId;
          void developerToolsRoutes.captureLinkedFileCoverFallback({
            projectId: projectIdForCover,
            conversationId: run.conversationId,
            projectDir: cwd,
            metadata: projectRecord?.metadata,
            tryTaskOutput: async () => {
              const currentProject = getProject(db, projectIdForCover);
              if (!currentProject || currentProject.metadata?.teamMirrorRevokedAt) return true;
              const taskFiles = await listFiles(PROJECTS_DIR, projectIdForCover, { metadata: currentProject.metadata });
              const coverable = taskFiles.filter(file =>
                ['html', 'image', 'pdf', 'document', 'presentation', 'spreadsheet', 'video', 'sketch'].includes(file.kind),
              );
              const name = selectProjectCoverEntry(coverable, currentProject.metadata?.entryFile);
              if (!name) return false;
              try {
                const output = await readProjectFile(PROJECTS_DIR, projectIdForCover, name, currentProject.metadata);
                await projectRouteResult.coverHelpers.generateProjectCover(projectIdForCover, name, output.buffer, currentProject);
              } catch { /* The preview service can still provide the cover. */ }
              return true;
            },
            openLinkedPreview: () => openLinkedHtmlForCapture(projectIdForCover, entry.path, daemonUrl),
          }).catch((error) => {
            console.warn('[project-cover] linked preview fallback failed:', error instanceof Error ? error.message : String(error));
          });
        }
      }
    };
   const extraAllowedDirs = [
      ...resolveChatExtraAllowedDirs({
        agentId,
        skillsDir: SKILLS_DIR,
        linkedWritableDirs: writableDirs,
      }),
      ...(managedProjectGitRoot ? [managedProjectGitRoot] : []),
      ...(projectGitRuntimeRoot ? [projectGitRuntimeRoot] : []),
      ...(odNextTaskInputSnapshot
        ? [odNextTaskInputSnapshot.projectionAccessRoot]
        : []),
   ];
    const researchCommandContract = nativePromptCore
      ? ''
      : resolveResearchCommandContract(
        research,
        isOdNextRequestStage
          ? resolveOdNextRequestUserPrompt({
              message,
              currentPrompt,
              hasCurrentPrompt: hasExplicitCurrentPrompt,
            })
          : usePersistedHandoff ? currentPrompt : message,
      );
    // A Skill must land in the daemon data directory, so a turn whose
    // user-authored text clearly asks for an install carries the contract that
    // names the daemon routes as the only sanctioned write path.
    const skillInstallIntent = detectSkillInstallIntent(
      extractUserAuthoredSignalText(message),
      extractUserAuthoredSignalText(currentPrompt),
    );
    const skillInstallContract = nativePromptCore
      ? ''
      : resolveSkillInstallContract(
          extractUserAuthoredSignalText(message),
          extractUserAuthoredSignalText(currentPrompt),
        );
   // Resume-capable adapters continue their own upstream session so they
    // keep working memory across turns. Decide once per run; reuse for the
    // prompt-composition skipTranscript choice, the buildArgs flags, and the
    // create-turn persistence below.
    const agentSupportsSessionResume =
      runtimeResumesSessionById(def) ||
      def.streamFormat === 'pi-rpc' ||
      def.resumesSessionViaAcpLoad === true;
    // Capture-style adapters (codex) mint their OWN session id and report it on
    // the stream; the daemon captures it here and persists THAT as the resume
    // handle instead of `agentResumeCtx.newSessionId` (which such CLIs ignore).
    // Set from the `status` event's `sessionId` in `sendAgentEvent` below.
    const agentCapturesSessionId = def.capturesSessionIdFromStream === true;
    let capturedSessionId: string | null = null;
    // --- Model resolution hoisted above the resume-identity guard ---
    // The guard (and the persisted `agent_sessions.model`) must key off the
    // model identity actually requested for this turn. Explicit `default` is
    // kept as a real identity because ACP runtimes can leave model selection to
    // the upstream session's own configured default; omitted models may still
    // resolve to an available fallback below.
    let configuredAgentEnv = {};
    let appConfigForRun = null;
    traceCodexResumeStart('before_read_app_config');
    try {
      const appConfig = await readAppConfig(RUNTIME_DATA_DIR);
      appConfigForRun = appConfig;
      configuredAgentEnv = agentCliEnvForAgent(appConfig.agentCliEnv, def.id);
    } catch {
      configuredAgentEnv = {};
    }
    traceCodexResumeStart('after_read_app_config');
    const requestedLiveModelScope = def.id === 'amr'
      ? resolveAmrProfile({
          ...process.env,
          ...(def.env || {}),
          ...configuredAgentEnv,
        })
      : null;
    const configuredModel =
      typeof appConfigForRun?.agentModels?.[def.id]?.model === 'string'
        ? appConfigForRun.agentModels[def.id].model
        : null;
    let safeModel = resolveModelForAgent(
      def,
      typeof requestedRuntimeModel === 'string'
        ? isKnownModel(def, requestedRuntimeModel, requestedLiveModelScope)
          ? requestedRuntimeModel
          : sanitizeCustomModel(requestedRuntimeModel, def.id)
        : configuredModel,
      process.env,
      requestedLiveModelScope,
    );
    const hasDefaultModelEnvOverride = Boolean(
      def.defaultModelEnvVar &&
      typeof process.env[def.defaultModelEnvVar] === 'string' &&
      process.env[def.defaultModelEnvVar]?.trim(),
    );
    const safeReasoning =
      typeof reasoning === 'string' &&
      isKnownReasoningEffort(def, safeModel, reasoning, requestedLiveModelScope)
        ? reasoning
        : null;
    safeModel = resolveModelForServiceTier(
      def,
      safeModel,
      typeof serviceTier === 'string' ? serviceTier : null,
      requestedLiveModelScope,
    );
    const safeServiceTier =
      typeof serviceTier === 'string' &&
      isKnownServiceTier(def, safeModel, serviceTier, requestedLiveModelScope)
        ? serviceTier
        : null;
    const agentOptions = {
      model: safeModel,
      reasoning: safeReasoning,
      serviceTier: safeServiceTier,
    };
    const agentLaunch = resolveAgentLaunch(def, configuredAgentEnv);
    const resolvedBin = agentLaunch.selectedPath;
    traceCodexResumeStart(`after_resolve_agent_launch:${resolvedBin ?? 'null'}`);
    if (def.id === 'amr' && resolvedBin && agentLaunch.launchPath) {
      // Concretize omitted/default AMR model requests to the live catalog
      // default before the resume guard. The AMR preflight below applies the
      // same rewrite before spawn; keeping this earlier copy aligned prevents
      // stored concrete session models from comparing against raw `default`.
      try {
        const resumeProbe = await resolveAmrModelProbe({ dataDir: RUNTIME_DATA_DIR, env: process.env, readAppConfig });
        const resumeCatalog = await amrModelLoadingCache.get(resumeProbe.cacheKey, {
          fetchPreset: () => fetchVelaPresetModels(resumeProbe.launchPath, resumeProbe.env),
          fetchRemote: () => fetchVelaRemoteModelsWithRetry(resumeProbe.launchPath, resumeProbe.env),
        });
        const resumeLiveModels = preferFreshLiveModels(
          resumeCatalog.models ?? [],
          getRememberedLiveModels(def.id, requestedLiveModelScope),
        );
        const resumeModelIds = new Set(resumeLiveModels.map((c) => c?.id).filter(Boolean));
        const askedForDefault =
          typeof model !== 'string' || !model.trim() || model.trim().toLowerCase() === 'default';
        const defaultRunModel = resolveDefaultModelFromOptions(resumeLiveModels);
        if (
          !safeModel ||
          safeModel === 'default' ||
          (
            askedForDefault &&
            !hasDefaultModelEnvOverride &&
            defaultRunModel &&
            (!resumeModelIds.has(safeModel) || safeModel !== defaultRunModel)
          )
        ) {
          safeModel = defaultRunModel ?? safeModel ?? null;
          agentOptions.model = safeModel;
        }
      } catch {
        // Degrade silently: keep the requested value. The preflight below records
        // the probe failure and applies the identical fallback.
      }
    }
    const resolvedAgentResumeCtx =
      agentSupportsSessionResume && run.conversationId
        ? resolveAgentResumeContext(db, {
            conversationId: run.conversationId,
            agentId: def.id,
            currentModel: safeModel ?? null,
            currentCwd: effectiveCwd,
            currentContextVersion: agentContextVersion,
            currentAssistantMessageId: run.assistantMessageId ?? null,
          })
        : { storedSessionId: null as string | null, resumeSessionId: null as string | null, newSessionId: undefined as string | undefined, isResuming: false, storedStablePromptHash: null as string | null, storedStableSections: null as StableSectionHashes | null, invalidationReason: null };
    // A same-run post-tool recovery resumes the exact session id captured from
    // the interrupted attempt. The ordinary cross-turn cursor guard cannot
    // admit it yet because the current assistant placeholder is still in
    // flight, so this daemon-only path supplies the already-validated handle
    // directly. Public chat requests cannot reach this branch.
    const forceInternalResume =
      pendingNativeSessionContinue != null &&
      runtimeResumesSessionById(def) &&
      pendingNativeSessionContinue.sessionId.length > 0;
    const agentResumeCtx = forceInternalResume
      ? {
          ...resolvedAgentResumeCtx,
          storedSessionId: pendingNativeSessionContinue.sessionId,
          resumeSessionId: pendingNativeSessionContinue.sessionId,
          isResuming: true,
          storedStablePromptHash:
            pendingNativeSessionContinue.stablePromptHash ?? null,
          storedStableSections:
            pendingNativeSessionContinue.stablePromptSections ?? null,
          invalidationReason: null,
        }
      : resolvedAgentResumeCtx;
    traceCodexResumeStart(
      `after_resume_context:${agentResumeCtx.isResuming ? 'resume' : 'fresh'}:${agentResumeCtx.invalidationReason ?? 'none'}`,
    );
    if (
      strategyTaskAtStart
      && strategyTaskAtStart.inputStage !== 'request'
      && !agentResumeCtx.isResuming
    ) {
      const blocked = blockAutomaticContinuation(db, { runId: run.id });
      if (blocked) run.strategyTask = projectStrategyTask(blocked, run.id);
      throw new Error(
        'OD Next continuation requires the locked native session; cold re-seeding is forbidden.',
      );
    }
    const publishNativeSessionRecoveryMetadata = () => {
      if (!run.nativeSessionRecovery) return;
      design.runs.emit(run, 'diagnostic', {
        type: 'native_session_recovery',
        nativeSessionRecovery: run.nativeSessionRecovery,
      });
    };
    run.nativeSessionRecovery = initialNativeSessionRecoveryMetadata({
      agent: def,
      supportsSessionResume: agentSupportsSessionResume,
      isResuming: agentResumeCtx.isResuming,
      resumeSessionId: agentResumeCtx.resumeSessionId,
      storedSessionId: agentResumeCtx.storedSessionId,
      invalidationReason: agentResumeCtx.invalidationReason,
    });
    publishNativeSessionRecoveryMetadata();
    const agentResumePromptPolicy = resolveAgentResumePromptPolicy(agentResumeCtx);
    let handoffMessage: string | null = null;
    if (usePersistedHandoff && run.conversationId && agentResumePromptPolicy.requiresFullTranscript) {
      // Native continuation already carries its context. Read and frame the
      // stored turns only on a fresh attempt, including after a stale resume.
      const history = listMessages(db, run.conversationId);
      const assistantIndex = history.findIndex(turn => turn.id === run.assistantMessageId);
      const priorTurns = assistantIndex >= 0 ? history.slice(0, assistantIndex) : history;
      const userId = chatBody.linkedDirAccessRequestId
        ? null
        : chatBody.userMessageId ?? priorTurns.findLast(turn => turn.role === 'user')?.id ?? null;
      handoffMessage = buildConversationHandoff(priorTurns, userId, currentPrompt).message;
    }
    const userRequestPrompt = isOdNextRequestStage
      ? resolveOdNextRequestUserPrompt({
          message,
          currentPrompt,
          hasCurrentPrompt: hasExplicitCurrentPrompt,
        })
      : composeChatUserRequestForAgent(
          handoffMessage ?? message,
          currentPrompt,
          // Only trim to the latest turn when we are actually resuming an
          // existing session. A create turn still sends the full transcript so
          // a brand-new session (incl. first turn after another agent)
          // is seeded with prior context.
          { skipTranscript: agentResumePromptPolicy.skipTranscript },
        );
    // The stable instruction slice (daemon prompt + tool contract + system
    // prompt = design system / skills / memory) is identical across turns of
    // a conversation in the common case. A resumed Claude session already
    // holds it, so on resume turns we skip it unless it changed since the
    // session was seeded — keyed by a hash stored on agent_sessions. Create
    // turns and changed-hash turns send the full block (byte-identical to the
    // previous behavior); non-resume agents have isResuming === false and so
    // always send the full block.
   const stableInstructionFingerprint = (strategyTaskAtStart
     ? [daemonSystemPrompt, odNextStableContextPrompt, runtimeToolPrompt, systemPrompt]
      : (nativePromptCore
        ? [daemonSystemPrompt]
        : [daemonSystemPrompt, runtimeToolPrompt, systemPrompt]))
     .map((part) => (typeof part === 'string' ? part.trim() : ''))
     .join('\n\n---\n\n');
    const currentStableHash = hashStableInstructions(stableInstructionFingerprint);
    // Per-section digests of the SAME inputs the fingerprint is built from, so a
    // drift event can name which one moved. `currentStableHash` above stays the
    // sole re-send decider — these only label a decision already made.
    const currentStableSections = computeStableSectionHashes({
      ...(stableSectionInputs ?? {}),
     runtimeToolPrompt,
      clientSystemPrompt: nativePromptCore ? '' : systemPrompt,
   });
    // `runtimeToolPrompt` is part of the fingerprint and varies only when the
    // tool-token grant's presence flips between turns (rare cwd/projectId edge
    // cases); any such change correctly forces a full re-send that turn.
    const includeStableInstructions = computeIncludeStable(
      agentResumePromptPolicy.skipTranscript,
      agentResumeCtx.storedStablePromptHash,
      currentStableHash,
    );
    run.promptCache = describeStablePromptCache({
      isResuming: agentResumePromptPolicy.skipTranscript,
      storedStablePromptHash: agentResumeCtx.storedStablePromptHash,
      currentStableHash,
      storedStableSections: agentResumeCtx.storedStableSections,
      currentStableSections,
    });
    const currentStableSectionsJson = serializeStableSections(currentStableSections);
    const browserUsePromptGuard = nativePromptCore
      ? ''
      : renderBrowserUseUnavailablePrompt(run.browserUse ?? null);
   const titleGenerationRequested =
      !nativePromptCore &&
     titleGeneration &&
      typeof titleGeneration === 'object' &&
      titleGeneration.enabled === true &&
      !agentResumeCtx.isResuming;
    const titleGenerationPrompt = titleGenerationRequested
      ? [
          'Internal title task:',
          'Before answering the user request, emit exactly one short title marker:',
          '<od-title>Title Here</od-title>',
          'Rules: 2-6 words, preserve the user request language, no quotes, no markdown, no punctuation unless necessary.',
          'Do not mention this title task to the user. Continue with the normal answer after the title marker.',
        ].join('\n')
      : '';
    // The connected-external-MCP directive reflects live OAuth token state,
    // which flips mid-conversation as Bearers expire/refresh. Keeping it out of
    // the cached stable prefix (daemonSystemPrompt) and re-sending it here in
    // the per-turn slice keeps the upstream prompt-cache prefix byte-stable
    // across resumes (protecting the conversation-history cache) while still
    // giving the model the current MCP auth state on every turn.
    const mcpConnectedDirective = nativePromptCore
      ? ''
      : renderConnectedExternalMcpDirective(connectedExternalMcp);
   // Some models (notably claude-opus-4-7 with --include-partial-messages)
    // start their reply by echoing the top of the user message verbatim,
    // so the rendered chat shows a "# Instructions ..." block ahead of the
    // real answer. Closing every Instructions block with an explicit
    // "do not echo" line cuts the regression in practice without changing
    // the turn-shape every agent CLI expects (user message carrying both
    // instructions and request) — see server.ts:9920 composer notes.
    const echoGuard = nativePromptCore
      ? ''
      : '\n\n(Do not quote, restate, or echo the # Instructions block above in your reply. Begin your response with the answer to the # User request below.)';
    const formAnswerMatch = nativePromptCore
      ? null
      : FORM_ANSWERS_HEADER_RE.exec(
          typeof currentPrompt === 'string' ? currentPrompt : '',
        );
   const formIdForOverride = formAnswerMatch
      ? ((formAnswerMatch[1] || 'form').trim().replace(/[^\w.-]/g, '') || 'form').toLowerCase()
      : null;
    const formOverride =
      formIdForOverride === 'discovery' || formIdForOverride === 'task-type'
        ? FORM_ANSWERED_SYSTEM_OVERRIDE
        : formIdForOverride !== null
          ? FORM_ANSWERED_GENERIC_OVERRIDE
          : '';
    const agentFormOverride = isOdNextRequestStage && formIdForOverride
      ? formIdForOverride === 'discovery' || formIdForOverride === 'task-type'
        ? `The <user_first_prompt> contains submitted answers for the ${formIdForOverride} form. Apply them to the active OD Next plan. Do not re-emit that answered form or repeat fields it already answered.`
        : `The <user_first_prompt> contains submitted answers for the ${formIdForOverride} form. Treat them as the active user turn and do not replay the answered form.`
      : formOverride;
   const agentEchoGuard = isOdNextRequestStage
     ? OD_NEXT_BUNDLE_ECHO_GUARD_V2
      : echoGuard;
   const includeStableForPayload = isOdNextRequestStage || includeStableInstructions;
    const promptImagePaths = selectPromptImagePaths(
      def.id,
      transportSourceImages,
      amrStagedImages,
    );
    const byokImagePaths = byokOpenCodeProvider?.supportsImageInput
      ? [...new Set([
          ...resolveByokImageAttachments(
            odNextTaskInputSnapshot?.projectionDir ?? cwd,
            odNextTaskInputSnapshot?.attachmentPaths ?? safeAttachments,
          ),
          ...resolveByokImageAttachments(odNextTaskInputSnapshot?.projectionDir ?? UPLOAD_DIR, promptImagePaths),
        ])]
      : [];
    const visionCheckpoint = !strategyTaskAtStart && !communityTemplate && byokImagePaths.length > 0
      ? `.hidesign-vision-${run.id}.md`
      : undefined;
    const visionOriginalRequest = visionCheckpoint && typeof currentPrompt === 'string'
      ? currentPrompt.trim()
      : undefined;
    const acpPromptImagePaths = odNextTaskInputSnapshot
      ? excludeAcpImagePathsAlreadyDeliveredAsResources(
          promptImagePaths,
          odNextTaskInputSnapshot.attachmentPaths,
        )
      : promptImagePaths;
    const taskConfigPendingFact = isOdNextRequestStage
      ? odNextTaskInputSnapshot?.taskConfigText ?? ''
      : '';
    const requestInputPendingFact = isOdNextRequestStage
      ? [
          strategyTaskAtStart?.frozenSkillPackage
            ? renderFrozenSkillRosterContext(strategyTaskAtStart.frozenSkillPackage)
            : JSON.stringify({
                schema: 'open-design.od-next-frozen-skill-package/v1',
                state: 'missing',
              }),
          odNextTaskInputSnapshot?.requestInputText ?? '',
        ].filter(Boolean).join('\n\n---\n\n')
      : '';
    const taskBrief = typeof currentPrompt === 'string' ? currentPrompt : String(message ?? '');
    const previousTurn = !strategyTaskAtStart && run.conversationId && run.assistantMessageId
      && needsPreviousTurnReference(taskBrief)
      ? previousTurnReference(db, run.conversationId, chatBody.userMessageId ?? run.assistantMessageId)
      : null;
    const reuseContext = !strategyTaskAtStart && (taskProcessEnabled || previousTurn)
      ? await buildTurnReuseContext({
        cwd: taskProcessEnabled ? cwd : null, runId: run.id, prompt: currentPrompt,
        attachments: safeAttachments, previous: previousTurn,
        diagnosticsFor: (id) => {
          const prior = design.runs.get(id);
          if (!prior || prior.projectId !== run.projectId || prior.conversationId !== run.conversationId) return;
          return design.runs.statusBody(prior).executionDiagnostics;
        },
      })
      : '';
    if (!strategyTaskAtStart && runSessionMode === 'design' && !developmentAction && cwd && run.conversationId
      && shouldObserveFirstPreview(taskBrief, previousTurn?.clarificationBrief ?? previousTurn?.prompt)) {
      developerTools.expectRepresentativePage(run.conversationId, cwd, run.id);
    }
    const standaloneHtml = runSessionMode === 'design' && !developmentAction && !sourceSyncScope
      && !strategyTaskAtStart && !titleGeneration && !outputTargets.length
      && requestsStandaloneHtml(taskBrief, previousTurn?.clarificationBrief ?? previousTurn?.prompt);
    const requestWithProcessContext = [
      standaloneHtml ? 'Delivery requirement retained for this turn: deliver portable HTML, including child pages. Verify the final entry using the file:// target before completion.' : '',
      userRequestPrompt, taskProcessEnabled ? taskProcessRuntimeFact(cwd, run.id, importedFolderProcessRoot ?? undefined) : '', reuseContext,
    ].filter(Boolean).join('\n\n');
    const composedResult = strategyTaskAtStart
      ? {
          composedPrompt: persistedStrategyFinalText!,
          clientInstructionPrompt: '',
          instructionPrompt: '',
        }
      : composeChatAgentTextPayload({
      formOverride: agentFormOverride,
      daemonSystemPrompt: includeStableForPayload ? daemonSystemPrompt : '',
      runtimeToolPrompt: includeStableForPayload ? runtimeToolPrompt : '',
      researchCommandContract,
      skillInstallContract,
      runContextPrompt,
      connectedExternalMcpReference: mcpConnectedDirective,
      browserUnavailableGuard: browserUsePromptGuard,
      titleGenerationDirective: titleGenerationPrompt,
      clientSystemPrompt: includeStableForPayload && !nativePromptCore ? systemPrompt : '',
      cwdReference: cwdHint,
      linkedDirectoryReferences,
      echoGuard: agentEchoGuard,
      requestOrStageText: requestWithProcessContext,
      projectAttachmentReferences: visionCheckpoint
        ? [attachmentHint, formatOpenCodeVisionBatchingHint(visionCheckpoint, openCodeVisionResultDraftName(run.id))].filter(Boolean).join('\n\n')
        : attachmentHint,
      commentAttachmentReferences: commentHint,
      communityTemplate,
      imageReferences: promptImagePaths.map((p) => `@${p}`).join(' '),
      strategyInputStage: strategyTaskAtStart?.inputStage ?? null,
        });
    const {
      composedPrompt: composed,
      clientInstructionPrompt,
    } = composedResult;
    if (handoffMessage !== null) {
      const cliModel = byokOpenCodeProvider ? null : findKnownModel(def, safeModel, requestedLiveModelScope);
      const limits = byokOpenCodeProvider?.limits
        ?? resolveModelTokenLimits(cliModel?.contextWindow, cliModel?.maxOutputTokens);
      const budgetError = conversationHandoffBudgetError(composed, limits);
      if (budgetError) return failRun('AGENT_PROMPT_TOO_LARGE', budgetError);
    }
    if (strategyTaskAtStart?.inputStage === 'request') {
      assertOdNextSemanticRequestFactProducerCoverage('request', {
        prior_transcript: typeof priorTranscript === 'string' ? priorTranscript : '',
        current_user_turn: currentPrompt,
        headless_message_fallback: hasExplicitCurrentPrompt ? null : message,
        stable_context_prompt: odNextStableContextPrompt ?? '',
        task_config_pending_fact: taskConfigPendingFact,
        request_input_pending_fact: requestInputPendingFact,
        request_execution_configuration: {
          sessionMode: runSessionMode,
          locale,
          research,
          titleGeneration,
          model,
          reasoning,
          serviceTier,
          mediaExecution: run.mediaExecution,
          executionProfile: executionProfileFromStreamFormat(def.streamFormat),
        },
        run_context_selection: context,
        project_attachment_selection: safeAttachments,
        comment_attachment_selection: safeCommentAttachments,
        image_attachment_selection: promptImagePaths,
      });
    }
    const promptTelemetry = buildPromptStackTelemetry({
      composedPrompt: composed,
      sections: strategyRunMapping
        ? [{ kind: 'odNextExactFinalText', content: composed }]
        : [
            { kind: 'formOverride', content: agentFormOverride },
            // Phase 1 explicitly needs redactedContent for these aggregate prompts:
            // they are the quickest way to inspect the system context sent to the
            // model when diagnosing Langfuse traces.
            { kind: 'daemonSystemPrompt', content: daemonSystemPrompt },
            { kind: 'runtimeToolPrompt', content: runtimeToolPrompt },
            { kind: 'researchCommandContract', content: researchCommandContract },
            { kind: 'runContextPrompt', content: runContextPrompt },
            { kind: 'browserUsePromptGuard', content: browserUsePromptGuard },
           { kind: 'clientSystemPrompt', content: clientInstructionPrompt },
           { kind: 'echoGuard', content: echoGuard },
           { kind: 'userRequest', content: requestWithProcessContext },
            { kind: 'skillPrompt', content: promptTelemetryParts?.skillPrompt },
            {
              kind: 'designSystemPrompt',
              content: promptTelemetryParts?.designSystemPrompt,
            },
            {
              kind: 'pluginStagePrompt',
              content: promptTelemetryParts?.pluginStagePrompt,
            },
            { kind: 'cwdHint', content: cwdHint, metadata: cwd ? [cwd] : [] },
            {
              kind: 'linkedDirsHint',
              content: linkedDirsHint,
              metadata: linkedDirs,
            },
            {
              kind: 'attachments',
              content: attachmentHint,
              metadata: safeAttachments,
            },
            {
              kind: 'commentAttachments',
              content: commentHint,
              metadata: safeCommentAttachments,
            },
            {
              kind: 'promptImagePaths',
              content: promptImagePaths.join('\n'),
              metadata: promptImagePaths,
            },
          ],
    });
    try {
      run.promptTelemetry = strategyRunMapping
        ? bindOdNextExactSendPromptEvidence({
            telemetry: promptTelemetry,
            finalText: composed,
            persisted: strategyRunMapping.finalText,
            stage: strategyRunMapping.inputStage,
          })
        : promptTelemetry;
    } catch (error) {
      if (!(error instanceof InvalidOdNextExactSendPromptError)) throw error;
      return failRun(
        'OD_NEXT_TASK_STATE_INVALID',
        error.message,
      );
    }
    lifecycle.mark('prompt_build_end');
    lifecycle.mark('launch_preflight_start');
    // (model resolution + AMR concretization hoisted above the resume guard)
    const executionProfile = executionProfileFromStreamFormat(def.streamFormat);
    // Accumulates the agent's visible text this run so the close handler can
    // tell whether the turn ended on a clarifying question form. The
    // `od-plugin-authoring` plugin's turn-1 flow is to emit a
    // `<question-form>` collecting the plugin brief, then STOP and wait for
    // the user to answer (see the `discovery-question-form` atom in
    // `plugins/scaffold.ts`). That turn legitimately closes with `code === 0`
    // and no `generated-plugin/` artifacts yet, so the missing-artifacts
    // guard must not treat it as a failure. We buffer the streamed text
    // rather than read the persisted message because the assistant message
    // row may not be wired up at close time. The buffer is capped because a
    // discovery form streams near the top of the turn; we only need enough to
    // validate the first complete form block (see
    // `emittedRenderableQuestionForm`).
    const CLARIFYING_QUESTION_BUFFER_CAP = 256 * 1024;
    let clarifyingQuestionText = '';
    let visibleAssistantText = '';
    // Reply text handed to the background memory extractor at child-close.
    // Captures the GUARDED, visible reply from BOTH channels a run can emit on:
    // structured agents' `agent` `text_delta` (Claude/Codex/Gemini/Copilot/ACP/
    // qoder/pi-rpc) and the plain/BYOK/antigravity family's `stdout` chunks. So
    // every agent family contributes its actual reply, and none leak raw
    // transport frames (system:init, stream_event, hooks). Kept separate from
    // `visibleAssistantText` so the filesystem empty-output guard that reads
    // that variable keeps its text_delta-only semantics. Bounded — the
    // extractor only needs the head of the reply.
    const MEMORY_REPLY_CAP = 32 * 1024;
    let memoryReplyText = '';
    // Upper bound for the truncation-proof plain-stream stdout accumulator used
    // by the artifact finalizer (see the emit handler below). 8 MiB comfortably
    // covers realistic artifact-bearing runs while bounding per-run memory.
    const PLAIN_ARTIFACT_STDOUT_CAP = 8 * 1024 * 1024;
    let projectOutputAbortErrorCode: string | null = null;
    const send = (event, data) => {
      // Shutdown diagnostics must not replace the guard that terminated this
      // attempt, either in the live stream or in persisted message/run state.
      if (event === 'error' && projectOutputAbortErrorCode
        && data?.error?.code !== projectOutputAbortErrorCode) return;
      if (developmentAction && event === 'agent' && data?.type === 'tool_result'
        && data.isError && typeof data.content === 'string') {
        dependencyFailure = developmentDependencyFailure(data.content) ?? dependencyFailure;
      }
      if (strategyProtocol && event === 'agent' && data?.type === 'tool_use') {
        strategyToolUseCount += 1;
      }
      if (
        strategyProtocol
        && event === 'agent'
        && data?.type === 'text_delta'
        && typeof data.delta === 'string'
      ) {
        const delta = strategyProtocol.push(data.delta);
        if (!delta) return;
        strategyVisibleEmitted += delta;
        data = { ...data, delta };
      } else if (
        strategyProtocol
        && event === 'stdout'
        && typeof data?.chunk === 'string'
      ) {
        const chunk = strategyProtocol.push(data.chunk);
        if (!chunk) return;
        strategyVisibleEmitted += chunk;
        data = { ...data, chunk };
      }
      const lifecycleMarkers = runLifecycleMarkersForStreamEvent(event, data);
      if (lifecycleMarkers.firstModelEventType) {
        // Second argument is the PRODUCER's start, used only for the phase
        // anchor. ACP emits `tool_use` at terminal status, so without it the
        // anchor lands at tool completion. `time_to_first_model_event_ms`
        // still measures to arrival and is unaffected.
        lifecycle.markFirstModelEvent(
          lifecycleMarkers.firstModelEventType,
          lifecycleMarkers.firstModelEventAt,
        );
      }
      if (lifecycleMarkers.firstVisibleOutput) {
        lifecycle.mark('first_visible_output');
      }
      if (lifecycleMarkers.firstArtifactWrite) {
        lifecycle.mark('first_artifact_write');
      }
      if (
        event === 'agent' &&
        data &&
        data.type === 'text_delta' &&
        typeof data.delta === 'string' &&
        clarifyingQuestionText.length < CLARIFYING_QUESTION_BUFFER_CAP
      ) {
        clarifyingQuestionText = (clarifyingQuestionText + data.delta).slice(
          0,
          CLARIFYING_QUESTION_BUFFER_CAP,
        );
      }
      if (
        event === 'agent' &&
        data &&
        data.type === 'text_delta' &&
        typeof data.delta === 'string'
      ) {
        visibleAssistantText += data.delta;
      }
      // Accumulate the visible reply for the memory extractor from whichever
      // channel this agent family uses: `agent` text_delta (structured streams)
      // or `stdout` chunks (plain/BYOK/antigravity). Both carry already-guarded,
      // user-visible text, so this never captures thinking, tool traffic, or raw
      // transport frames.
      if (!nativePromptCore && memoryReplyText.length < MEMORY_REPLY_CAP) {
       const replyPiece =
          event === 'agent' && data && data.type === 'text_delta' && typeof data.delta === 'string'
            ? data.delta
            : event === 'stdout' && data && typeof data.chunk === 'string'
              ? data.chunk
              : '';
        if (replyPiece) {
          memoryReplyText = (memoryReplyText + replyPiece).slice(0, MEMORY_REPLY_CAP);
        }
      }
      // Keep enough of the plain-stream stdout on the run itself that the
      // finalizer's artifact extraction does not depend on the <artifact> tag
      // surviving the 2000-event run.events ring buffer. A long run that streams
      // a complete <artifact> early and then floods >2000 later stdout events
      // would evict the opening tag, making a scan of run.events miss it and
      // silently drop the delivered file (#5351 fixed the same truncation class
      // for the verdict consumers). We keep the HEAD (first CAP bytes, bounded)
      // and separately track the TOTAL byte count; the finalizer stitches the
      // head to the tail-biased run.events at their exact stream offset, so no
      // artifact is lost and none is double-counted regardless of where in the
      // stream it appears.
      if (event === 'stdout' && data && typeof data.chunk === 'string') {
        run.plainStdoutTotalBytes = (run.plainStdoutTotalBytes ?? 0) + data.chunk.length;
        if ((run.plainArtifactStdout?.length ?? 0) < PLAIN_ARTIFACT_STDOUT_CAP) {
          run.plainArtifactStdout =
            ((run.plainArtifactStdout ?? '') + data.chunk).slice(0, PLAIN_ARTIFACT_STDOUT_CAP);
        }
      }
      persistRunEventToAssistantMessage(db, run, event, data);
      design.runs.emit(run, event, data);
    };
    const validateDevelopmentCompletion = async (): Promise<'succeeded' | 'failed'> => {
      if (!developmentAction) return 'succeeded';
      let reason: string | undefined;
      const chinese = typeof locale === 'string' && locale.startsWith('zh');
      try {
        if (cwd && run.conversationId) {
          const { results } = developmentResultMessage(db, run.conversationId, run.id);
          if (await developmentRunIsReady({
            action: developmentAction, results, tools: developerTools, conversationId: run.conversationId, root: cwd,
          })) return 'succeeded';
          const build = results.find((result) => result.kind === 'build');
          if (developmentAction === 'build' && build?.build.status === 'failed') reason = build.build.error ?? undefined;
          if (developmentAction === 'preview' && initialPreviewGeneration !== undefined) {
            const { preview } = await developerTools.status(run.conversationId, cwd);
            if (preview.state === 'failed' && preview.generation > initialPreviewGeneration) reason = preview.error ?? undefined;
          }
        }
      } catch {
        // The run cannot claim a result if its receipt or current state could not be verified.
      }
      if (previewStartBlocked && !reason) {
        send('error', createSseErrorPayload('DEVELOPER_TOOLS_FAILED', chinese
          ? 'Codex 执行策略拒绝了预览启动命令。请执行开发工具的 prompt-preview。'
          : 'Codex execution policy blocked the preview launch. Run Developer tools prompt-preview.'));
        return 'failed';
      }
      const missing = developmentAction === 'preview'
        ? chinese ? '预览启动未完成。本轮没有可访问的预览地址。' : 'Preview startup did not complete. This run has no reachable preview URL.'
        : chinese ? '编译未完成。本轮没有通过校验的 HTML 成果物。' : 'Compilation did not complete. This run has no verified HTML output.';
      const detail = dependencyFailure
        ? chinese ? `依赖安装失败（${dependencyFailure}）。` : `Dependency installation failed (${dependencyFailure}).`
        : reason;
      send('error', createSseErrorPayload('DEVELOPER_TOOLS_FAILED', detail ? `${missing} ${detail}` : missing));
      return 'failed';
    };
    if (byokOpenCodeProvider?.supportsImageInput
      && byokProvider.protocol === 'openai'
      && byokProvider.baseUrl?.trim().replace(/\/+$/, '') === LANZ_OPENAI_BASE_URL
      && byokProvider.apiKey && model === LANZ_DEFAULT_MODEL
      && !strategyTaskAtStart && !pendingNativeSessionContinue
      && runSessionMode !== 'plan' && !effectiveRunSkillId && activeSkillDirs.length === 0
      && !communityTemplate && byokImagePaths.length === 1 && safeAttachments.length <= 1 && safeCommentAttachments.length === 0
      && run.projectId && run.statePath && typeof currentPrompt === 'string' && isPlainImageExtraction(currentPrompt)) {
      const abort = new AbortController();
      const finalize = run.onFinalize;
      const abortOnFinalize = () => {
        abort.abort();
        finalize?.();
      };
      run.onFinalize = abortOnFinalize;
      const chinese = /[\p{Script=Han}]/u.test(currentPrompt);
      const startExtraction = () => {
        if (run.status === 'running') return;
        run.status = 'running';
        run.updatedAt = Date.now();
        send('start', { runId: run.id, agentId, bin: 'Lanz', model, projectId: run.projectId });
      };
      try {
        const result = await extractLanzLongImage({
          imagePath: byokImagePaths[0]!,
          goal: currentPrompt,
          apiKey: byokProvider.apiKey,
          maxOutputTokens: byokOpenCodeProvider.limits.output,
          checkpointPath: path.join(path.dirname(run.statePath), 'vision-extraction.json'),
          signal: abort.signal,
          onRequest: (trace) => send('diagnostic', { type: 'vision_extraction_request', ...trace }),
          onProgress: (rowsRead, totalRows, itemCount) => {
            startExtraction();
            send('diagnostic', { type: 'vision_extraction_progress', rowsRead, totalRows, itemCount });
          },
        });
        if (abort.signal.aborted) return;
        if (result) {
          startExtraction();
          send('diagnostic', { type: 'vision_extraction_coverage', strategy: result.strategy,
            sections: result.sections.length, items: result.items.length, verifiedLinks: result.links.length, missing: result.missing.length });
          if (result.items.length || result.sections.length) {
            const file = await writeProjectFile(PROJECTS_DIR, run.projectId, `image-extraction-${run.id}.md`,
              renderLanzVisionResult(result, chinese), { overwrite: false }, projectRecord?.metadata);
            visionResultPath = file.path || file.name;
            if (abort.signal.aborted) return;
            const title = chinese ? '查看整理结果' : 'View the extracted information';
            const summary = result.issue
              ? chinese ? '已整理可读取的内容，尚待核对的部分已在文档中标出。' : 'The document includes the readable content and marks what remains unverified.'
              : chinese ? '已按图片内容整理成文档。' : 'The information from the image is available in the document.';
            const unreadable = result.unreadableFields
              ? chinese ? '原图缺失或无法辨认的内容已在表中标出。'
                : ' Absent or unreadable text is marked in the table.'
              : '';
            send('agent', { type: 'text_delta', delta: `${summary}${unreadable}\n\n[${title}](${visionResultPath})` });
          }
          if (result.issue) {
            const [code, warning] = result.issue === 'request_size'
              ? ['PAYLOAD_TOO_LARGE', chinese ? '图片请求体超过提供商上限。' : 'The image request body exceeds the provider limit.']
              : result.issue === 'context_size'
                ? ['AGENT_PROMPT_TOO_LARGE', chinese ? '图片请求超过模型上下文窗口。' : 'The image request exceeds the model context window.']
                : ['AGENT_EXECUTION_FAILED', result.issue === 'output_limit'
                  ? chinese ? '模型达到输出上限，图片内容未能完整整理。' : 'The model reached its output limit before it finished extracting the image.'
                  : chinese ? '模型未能返回完整的图片整理结果。' : 'The model did not return a complete extraction result.'];
            send('error', createSseErrorPayload(code, warning, { retryable: false }));
            return finishRun('failed', 1, null);
          }
          return finishRun(await validateDevelopmentCompletion(), 0, null);
        }
      } catch {
        if (abort.signal.aborted) return;
        send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED',
          chinese ? '图片提取未完成，无法保存当前批次或成果物。' : 'Image extraction could not save the current batch or result.',
          { retryable: false }));
        return finishRun('failed', 1, null);
      } finally {
        if (run.onFinalize === abortOnFinalize) run.onFinalize = finalize;
      }
    }
    const retryAnalyticsBase = (decision, failure, errorCode) => {
      const runProjectKind = resolveRunProjectKindForAnalytics({
        hintProjectKind: null,
        projectMetadata: projectRecord?.metadata,
      });
      const isDesignSystemRun =
        runProjectKind === 'design_system' ||
        (typeof designSystemId === 'string' && designSystemId.length > 0);
      return {
        page_name: isDesignSystemRun ? 'design_system_project' : 'chat_panel',
        area: isDesignSystemRun ? 'design_system_generation' : 'chat_panel',
        project_id: typeof projectId === 'string' ? projectId : run.projectId,
        conversation_id:
          typeof conversationId === 'string' ? conversationId : run.conversationId ?? null,
        run_id: run.id,
        retry_of_run_id: run.id,
        retry_attempt_index: decision.retryAttemptIndex,
        retry_max_attempts: decision.retryMaxAttempts,
        retry_strategy: decision.retryStrategy,
        agent_provider_id: agentIdToTracking(agentId),
        model_id: modelIdForTracking(safeModel ?? model),
        ...(failure?.failure_category ? { failure_category: failure.failure_category } : {}),
        ...(failure?.failure_detail ? { failure_detail: failure.failure_detail } : {}),
        ...(failure?.failure_stage ? { failure_stage: failure.failure_stage } : {}),
        ...(failure?.terminal_trigger ? { terminal_trigger: failure.terminal_trigger } : {}),
        ...(errorCode ? { error_code: errorCode } : {}),
      };
    };
    const destroyChildStdio = (child) => {
      // Best-effort cleanup of stdio streams on a child process we're about
      // to drop. The daemon-sidecar (apps/daemon) keeps listeners attached
      // to child.stdout / child.stderr / child.stdin across the run
      // lifecycle (line ~12890..~13500+ in this file). Those listeners hold
      // the Stream objects alive, and the Stream objects own the read side
      // of the OS pipes — so dropping the child reference via
      // `run.child = null` without destroying the streams leaks the pipe
      // file descriptors. After a few hundred retries the daemon
      // accumulates 10k+ FDs and posix_spawn returns EBADF.
      //
      // See: https://github.com/nexu-io/open-design/issues/4100
      if (!child) return;
      const destroyStream = (stream) => {
        if (!stream || stream.destroyed) return;
        try { stream.removeAllListeners(); } catch {}
        try { stream.destroy(); } catch {}
      };
      destroyStream(child.stdout);
      destroyStream(child.stderr);
      destroyStream(child.stdin);
    };
    // Synchronously detach the failed attempt: kill the old child and move the
    // run back to `queued` *now*, even when the re-spawn is delayed by backoff.
    // This must not be deferred — leaving the old child alive during the backoff
    // window lets a follow-on signal (e.g. the inactivity watchdog's SIGTERM)
    // drive a second close-handler pass that finalizes the run as failed before
    // the retry ever spawns.
    const tearDownAttemptForRetry = () => {
      cleanupOdNextRunInputProjection();
      // Snapshot the failing attempt's child + process group BEFORE we detach
      // them, so the reap targets THIS attempt's group and never the next one.
      const priorChild = run.child;
      const priorProcessGroupId = run.processGroupId;
      // Release the previous child's stdio streams before letting the
      // reference drop — see destroyChildStdio for rationale.
      destroyChildStdio(priorChild);
      // Disband the WHOLE process group of the failed attempt, not just the
      // direct child. A same-run retry that only SIGTERMs run.child leaves the
      // CLI's spawned descendants (MCP servers, tool subprocesses) orphaned
      // (re-parented to PID 1), accumulating one leaked group per retry. Reap by
      // the CAPTURED pgid — the SIGKILL escalation is bound to it, so it can
      // never hit the next attempt's group (the cross-generation kill fixed in
      // #5202). On win32 / no pgid, fall back to signalling the direct child.
      const reaped = design.runs.reapProcessGroup(priorProcessGroupId);
      if (
        !reaped &&
        priorChild &&
        typeof priorChild.kill === 'function' &&
        priorChild.exitCode === null &&
        !priorChild.killed
      ) {
        try { priorChild.kill('SIGTERM'); } catch {}
      }
      run.status = 'queued';
      run.updatedAt = Date.now();
      run.child = null;
      run.processGroupId = null;
      run.acpSession = null;
      run.exitCode = null;
      run.signal = null;
      run.error = null;
      run.errorCode = null;
      run.stdinOpen = false;
      // Any run-scoped state that a single attempt writes and that later feeds
      // terminal classification must be cleared before the next attempt spawns,
      // or the prior attempt's verdict leaks forward. turnCompletedCleanly is
      // set by a clean `turn_end` (applyClaudeStreamJsonRunBookkeeping); without
      // this reset, a clean-but-empty attempt 1 would vouch for a crashed
      // attempt 2, classifying the run 'succeeded' off a stale flag.
      run.turnCompletedCleanly = false;
      run.terminalTrigger = null;
      lifecycle.resetForAttempt(run.retryAttemptCount ?? 0);
      // Spread, not replace: `resetForAttempt` has just stamped this attempt's
      // `attemptStartedAt`/`attemptIndex`, and replacing the object wholesale
      // dropped them, so nothing downstream could tell which attempt a run
      // event belonged to. Only the `run.createdAt` fallback for the logical
      // run start is added on top.
      run.analyticsTelemetry = {
        ...run.analyticsTelemetry,
        startRequestedAt: run.analyticsTelemetry?.startRequestedAt ?? run.createdAt,
      };
    };
    const spawnRetryAttempt = (retryChatBody = chatBody) => {
      void startChatRun(retryChatBody, run, { unattended }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        design.runs.emit(
          run,
          'error',
          createSseErrorPayload('AGENT_EXECUTION_FAILED', message),
        );
        // Route the retried-start failure through the same finalizer as child
        // close/error so it emits terminal retry telemetry (run_retry_finished
        // with retry_result: 'failed') and sets run.retryFinalResult, instead
        // of finishing directly and leaving run_finished to report the fallback
        // retry_final_result: 'not_attempted'. retryAttemptCount is already 1
        // here, so decideSafeRunRetry suppresses with attempt_limit_reached and
        // cannot trigger another restart loop.
        finishWithRetryDecision('failed', 1, null);
      });
    };
    // Tear the failed attempt down now (moving the run to `queued`), then wait
    // out the policy's backoff before re-spawning. Stays cancel-aware: a cancel
    // or shutdown during the backoff window clears the timer (runtimes/runs.ts)
    // and finalizes the queued run, and the callback re-checks cancel/terminal
    // state in case it fires first.
    const scheduleRetryRestart = (delayMs, retryChatBody = chatBody) => {
      tearDownAttemptForRetry();
      const wait = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
      if (wait <= 0) {
        spawnRetryAttempt(retryChatBody);
        return;
      }
      run.retryRestartTimer = setTimeout(() => {
        run.retryRestartTimer = null;
        if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
        spawnRetryAttempt(retryChatBody);
      }, wait);
    };
    const finalizeRetryTelemetry = (status, decision, failure, errorCode) => {
      const attemptCount = run.retryAttemptCount ?? 0;
      const result = runResultFromStatus(status);
      if (attemptCount <= 0 && result !== 'failed') {
        run.retryFinalResult = 'not_attempted';
        run.retrySuppressedReason = undefined;
        return;
      }
      const retryResult =
        attemptCount > 0
          ? result === 'success'
            ? 'success'
            : result === 'failed'
              ? 'failed'
              : 'suppressed'
          : 'suppressed';
      const retrySuppressedReason =
        retryResult === 'suppressed'
          ? run.cancelRequested
            ? 'cancel_requested'
            : decision?.retrySuppressedReason
          : undefined;
      const eventDecision =
        attemptCount > 0
          ? {
              ...decision,
              retryAttemptIndex: attemptCount,
              retryMaxAttempts:
                run.retryMaxAttempts ?? decision.retryMaxAttempts,
              retryStrategy: run.retryStrategy ?? decision.retryStrategy,
            }
          : decision;
      // A successful retry has no current failure classification or error code.
      // Fall back to the failure that caused attempt 0 to be retried so success
      // recovery can still be attributed by root cause. Failed/suppressed retry
      // events retain their existing current-attempt semantics.
      const eventFailure = retryResult === 'success'
        ? run.retryOriginFailure ?? failure
        : failure;
      const eventErrorCode = retryResult === 'success'
        ? run.retryOriginErrorCode ?? errorCode
        : errorCode;
      run.retryFinalResult = retryResult;
      run.retrySuppressedReason = retrySuppressedReason;
      design.runs.emit(run, 'run_retry_finished', {
        ...retryAnalyticsBase(eventDecision, eventFailure, eventErrorCode),
        retry_result: retryResult,
        ...(retrySuppressedReason
          ? { retry_suppressed_reason: retrySuppressedReason }
          : {}),
      });
    };
    let pendingRpcCloseReason = null;
    const markRpcCloseReason = (reason) => {
      pendingRpcCloseReason = reason;
    };
    const deriveRpcCloseReason = (status, code, signal) => {
      if (pendingRpcCloseReason) return pendingRpcCloseReason;
      if (run.cancelRequested || status === 'canceled') return 'cancel_requested';
      if (signal) return 'signal';
      if (typeof code === 'number') return code === 0 ? 'exit_0' : 'exit_nonzero';
      return 'unknown';
    };
    const finishStrategyAwarePhysicalRun = (status, code = null, signal = null) => {
      const maxDurationRaw = Number(process.env.OD_NEXT_STRATEGY_MAX_RUN_DURATION_MS);
      const thresholdSignal = strategyTaskAtStart
        ? odNextRolloutSignalForRun({
            durationMs: Math.max(0, Date.now() - run.createdAt),
            maxDurationMs: Number.isFinite(maxDurationRaw) ? maxDurationRaw : null,
          })
        : null;
      if (thresholdSignal) {
        latchOdNextRolloutForRun(run, 'observe', thresholdSignal);
        design.runs.emit(run, 'diagnostic', {
          type: 'od_next_rollout_stop',
          mode: 'observe',
          reason_code: thresholdSignal,
        });
      }
      const finished = finishRun(status, code, signal);
      return finished;
    };
    const finishWithRetryDecision = (status, code = null, signal = null) => {
      lifecycle.mark('finalize_start');
      flushRunMessageEvents(run);
      // Persist the transport-level close mechanism before classifying this
      // attempt. Runtime fatal/stream signals are only known in the close
      // handler, and the retry classifier reads this diagnostic to distinguish
      // them from a generic process exit. Clear the pending value immediately
      // so a scheduled retry cannot inherit the previous attempt's reason.
      const rpcCloseReason = deriveRpcCloseReason(status, code, signal);
      design.runs.emit(run, 'diagnostic', {
        type: 'runtime_close',
        rpc_close_reason: rpcCloseReason,
        status,
        ...(typeof code === 'number' ? { exit_code: code } : {}),
        ...(signal ? { signal } : {}),
      });
      pendingRpcCloseReason = null;
      const result = runResultFromStatus(status);
      const errorCode = deriveRunErrorCode({
        status,
        error: run.error,
        errorCode: run.errorCode,
        exitCode: code,
        signal,
      });
      const failure = classifyRunFailure({
        result,
        status: {
          status,
          error: run.error,
          errorCode: run.errorCode,
          exitCode: code,
          signal,
        },
        ...(errorCode ? { errorCode } : {}),
        agentId: run.agentId,
        cancelOrigin: run.cancelOrigin ?? null,
        terminalTrigger: run.terminalTrigger ?? null,
        events: run.events,
      });
      const sizeFailure = failure?.failure_category;
      if (
        result === 'failed' &&
        (sizeFailure === 'prompt_too_large' || sizeFailure === 'request_too_large') &&
        def.resumesSessionViaAcpLoad === true &&
        agentResumeCtx.isResuming &&
        agentResumeCtx.resumeSessionId &&
        run.conversationId
      ) {
        clearAgentSession(db, run.conversationId, def.id);
        design.runs.emit(run, 'diagnostic', {
          type: `agent_session_cleared_after_${sizeFailure}`,
          agent_id: def.id,
          reason: sizeFailure,
          previous_session_id: agentResumeCtx.resumeSessionId,
          stale_session_cleared: true,
        });
      }
      const sideEffects = {
        ...runSideEffectsForRun(run),
        cancelRequested: !!run.cancelRequested,
      };
      const liveSessionId = agentResumeCtx.isResuming
        ? agentResumeCtx.resumeSessionId
        : agentCapturesSessionId
          ? capturedSessionId
          : agentResumeCtx.newSessionId;
      const postToolResumeDecision = decidePostToolResumeRecovery({
        result,
        failure,
        continuationAttemptCount:
          run.nativeSessionContinueAttemptCount ?? 0,
        totalRetryAttemptCount: run.retryAttemptCount ?? 0,
        sideEffects,
        supportsNativeSessionContinue: runtimeResumesSessionById(def),
        hasNativeSession: !!run.conversationId && !!liveSessionId,
      });
      if (
        postToolResumeDecision?.shouldRetry &&
        !design.runs.isTerminal(run.status) &&
        run.conversationId &&
        liveSessionId
      ) {
        run.retryOriginalFailure ??= failure ?? undefined;
        run.retryOriginFailure = failure ? { ...failure } : null;
        run.retryOriginErrorCode = errorCode ?? null;
        run.retryAttemptCount = postToolResumeDecision.retryAttemptIndex;
        run.nativeSessionContinueAttemptCount =
          (run.nativeSessionContinueAttemptCount ?? 0) + 1;
        run.retryMaxAttempts = postToolResumeDecision.retryMaxAttempts;
        run.retryStrategy = postToolResumeDecision.retryStrategy;
        run.retryFinalResult = undefined;
        run.retrySuppressedReason = undefined;
        upsertAgentSession(db, {
          conversationId: run.conversationId,
          agentId: def.id,
          sessionId: liveSessionId,
          contextVersion: agentContextVersion,
          stablePromptHash: currentStableHash,
          stablePromptSections: currentStableSectionsJson,
          model: safeModel ?? null,
          cwd: effectiveCwd,
          lastMessageId: run.assistantMessageId ?? null,
        });
        run.nativeSessionRecovery = markNativeSessionCaptured({
          previous: run.nativeSessionRecovery,
          agentId: def.id,
          sessionId: liveSessionId,
          resumed: agentResumeCtx.isResuming,
        });
        publishNativeSessionRecoveryMetadata();
        design.runs.emit(run, 'run_retry_attempted', {
          ...retryAnalyticsBase(postToolResumeDecision, failure, errorCode),
          retry_reason: postToolResumeDecision.retryReason,
          retry_delay_ms: postToolResumeDecision.retryDelayMs,
        });
        run.nativeSessionContinuePending = {
          sessionId: liveSessionId,
          stablePromptHash: currentStableHash,
          stablePromptSections: currentStableSections,
        };
        scheduleRetryRestart(postToolResumeDecision.retryDelayMs, {
          ...chatBody,
          message: POST_TOOL_RESUME_CONTINUATION_PROMPT,
          currentPrompt: POST_TOOL_RESUME_CONTINUATION_PROMPT,
          titleGeneration: undefined,
        });
        return true;
      }
      const decision = decideSafeRunRetry({
        result,
        failure,
        attemptCount: run.retryAttemptCount ?? 0,
        sideEffects,
      });
      if (decision.shouldRetry && !design.runs.isTerminal(run.status)) {
        run.retryOriginalFailure ??= failure ?? undefined;
        if ((run.retryAttemptCount ?? 0) === 0) {
          run.retryOriginFailure = failure ? { ...failure } : null;
          run.retryOriginErrorCode = errorCode ?? null;
        }
        run.retryAttemptCount = decision.retryAttemptIndex;
        run.retryMaxAttempts = decision.retryMaxAttempts;
        run.retryStrategy = decision.retryStrategy;
        run.retryFinalResult = undefined;
        run.retrySuppressedReason = undefined;
        design.runs.emit(run, 'run_retry_attempted', {
          ...retryAnalyticsBase(decision, failure, errorCode),
          retry_reason: decision.retryReason,
          retry_delay_ms: decision.retryDelayMs,
        });
        scheduleRetryRestart(decision.retryDelayMs);
        return true;
      }
      // Resume-on-failure: a terminal *resumable* failure (transient mid-stream
      // drop / inactivity) on a session-resuming runtime is not a dead end.
      // Persist the live CLI session so the next turn in this conversation
      // continues it (`--resume <id>`) instead of opening a fresh session, and
      // flag the run so the chat can surface a Continue affordance. The session
      // id is the one we actually drove this attempt with: the resumed id when
      // continuing, otherwise the freshly minted id we passed via --session-id.
      //
      // Gate on a real *committed* boundary this attempt, not merely on bytes
      // having reached the UI. A completed tool_use / artifact / live-artifact
      // corresponds to a block the agent has committed to its session (Claude
      // commits a tool_use block before running the tool), so `--resume` has
      // something concrete to pick up. We deliberately EXCLUDE
      // `userVisibleOutputSeen`: it flips true on the first streamed text
      // delta, but a single-turn drop can stream a few tokens with
      // `output_tokens == 0` and never commit a text block — resuming that
      // continues from the prior user turn (nothing to pick up), which is
      // exactly the "resume something with nothing to continue" case this
      // feature is meant to avoid. A text-only turn that is cut therefore stays
      // a from-scratch restart (auto-retry above or a manual Retry).
      // NOTE: `userVisibleOutputSeen` cannot by itself distinguish "half a text
      // block, zero commit" from "a committed text block then more streaming";
      // until the stream exposes a committed-text signal, tool/artifact blocks
      // are the only reliable resume boundary.
      const committedWorkSeen = !!(
        sideEffects.toolCallSeen ||
        sideEffects.artifactWriteSeen ||
        sideEffects.liveArtifactSeen
      );
      const resumableFailure =
        result === 'failed' &&
        runtimeResumesSessionById(def) &&
        !!run.conversationId &&
        !!liveSessionId &&
        committedWorkSeen &&
        isResumableFailure(failure);
      run.resumable = resumableFailure;
      // Surface the daemon's failure classification (already computed for
      // retry-policy + telemetry) on the run so statusBody / the SSE `end` frame
      // carry it to the chat, which maps failureDetail -> a specific named
      // failure type + fix. Only meaningful on a failed result.
      run.failureCategory = result === 'failed' ? failure?.failure_category ?? null : null;
      run.failureDetail = result === 'failed' ? failure?.failure_detail ?? null : null;
      run.failureAction = result === 'failed' ? failure?.user_action ?? null : null;
      // Stamp the classification onto the persisted assistant message too, so a
      // reload (or any daemon-side persistence without the live web error
      // handler) keeps the specific failure guidance instead of the coarse
      // errorCode UI. Mirrors what statusBody / the SSE `end` frame carry live.
      if (result === 'failed') persistRunFailureClassification(db, run);
      if (resumableFailure) {
        upsertAgentSession(db, {
          conversationId: run.conversationId,
          agentId: def.id,
          sessionId: liveSessionId,
          contextVersion: agentContextVersion,
          stablePromptHash: currentStableHash,
          stablePromptSections: currentStableSectionsJson,
          model: safeModel ?? null,
          cwd: effectiveCwd,
          lastMessageId: run.assistantMessageId ?? null,
        });
        run.nativeSessionRecovery = markNativeSessionCaptured({
          previous: run.nativeSessionRecovery,
          agentId: def.id,
          sessionId: liveSessionId,
          resumed: agentResumeCtx.isResuming,
        });
        publishNativeSessionRecoveryMetadata();
      }
      finalizeRetryTelemetry(status, decision, failure, errorCode);
      if (executionProfile === 'filesystem' && result === 'success' && visibleAssistantText.trim().length === 0) {
        const fileNames = filesystemWriteFileNamesFromRunEvents(run.events);
        if (fileNames.length > 0) {
          send('agent', {
            type: 'diagnostic',
            name: 'filesystem_empty_answer_autofilled',
            source: 'daemon-run-finalize',
            fileCount: fileNames.length,
            files: fileNames.slice(0, 8),
          });
          send('agent', {
            type: 'text_delta',
            delta: filesystemEmptyAnswerFallbackText(fileNames),
          });
        }
      }
      finishStrategyAwarePhysicalRun(status, code, signal);
      return false;
    };
    const mcpServers = buildLiveArtifactsMcpServersForAgent(def, {
      enabled: Boolean(toolTokenGrant?.token),
      command: process.execPath,
      argsPrefix: [OD_BIN],
    });

    // External MCP servers configured by the user in Settings → External MCP.
    // HiDesign relays them to the agent so the model can call those tools.
    // Two delivery shapes today:
    //   - Claude Code: write a `.mcp.json` into the project cwd. Claude Code
    //     auto-loads that file at spawn (same format the CLI accepts via
    //     `claude mcp add` + Claude Desktop's config). Fire-and-forget; we
    //     deliberately do NOT block spawn on a write failure since the agent
    //     can still run without external tools — log a warning and continue.
    //   - ACP agents (Hermes/Kimi): merge stdio entries into the existing
    //     `mcpServers` array; SSE/HTTP entries are skipped because ACP's
    //     stdio-only descriptor can't represent them yet.
    // Other agents (Codex, Gemini, OpenCode, Cursor, Qwen, Qoder, Copilot,
    // Pi, DeepSeek) inherit the user's per-CLI MCP config from their own
    // home dir for now — a future change can grow this list.
    //
    // The MCP config + OAuth tokens were resolved earlier (above
    // composeDaemonSystemPrompt) so the system prompt could mention any
    // already-authenticated servers; we reuse `enabledExternalMcp` and
    // `oauthTokensForSpawn` here for the Claude `.mcp.json` write +
    // ACP merge so we don't pay for a second filesystem read.
    //
    // Claude Code: write `.mcp.json` to the daemon-managed project cwd before
    // spawn so Claude Code auto-loads the user's external MCP servers. Strict
    // gating is essential here:
    //   - cwd must be set (no project → no `.mcp.json` write).
    //   - cwd must live UNDER PROJECTS_DIR. We never write to a git-linked
    //     baseDir (= the user's own repo), since that would silently overwrite
    //     a hand-crafted .mcp.json the user already keeps in their source tree.
    // We also unlink a stale `.mcp.json` we previously wrote when the user has
    // since disabled all servers, so removing a server actually takes effect
    // on the next run.
    // Dispatch on `def.externalMcpInjection` rather than hard-coding agent
    // id / stream-format checks. The three branches are functionally
    // equivalent to the previous shape (claude/acp), with the OpenCode
    // env-content branch added to fix #2142. Runtimes that leave the field
    // undefined fall through unchanged — the settings UI surfaces an
    // explicit "external MCP is not forwarded to <agent>" banner for them
    // so the previous silent-failure UX is gone.
    if (
      def.externalMcpInjection === 'claude-mcp-json' &&
      isManagedProjectCwd(cwd, PROJECTS_DIR)
    ) {
      {
        const target = path.join(cwd, '.mcp.json');
        if (enabledExternalMcp.length > 0) {
          try {
            const claudeMcp = buildClaudeMcpJson(
              enabledExternalMcp,
              oauthTokensForSpawn,
            );
            if (claudeMcp) {
              await fs.promises.mkdir(path.dirname(target), { recursive: true });
              await fs.promises.writeFile(
                target,
                JSON.stringify(claudeMcp, null, 2),
                'utf8',
              );
            }
          } catch (err) {
            console.warn(
              '[mcp-config] failed to write project .mcp.json:',
              err && err.message ? err.message : err,
            );
          }
        } else {
          try {
            await fs.promises.unlink(target);
          } catch (err) {
            if ((err && err.code) !== 'ENOENT') {
              console.warn(
                '[mcp-config] failed to remove stale .mcp.json:',
                err && err.message ? err.message : err,
              );
            }
          }
        }
      }
    }
    if (
      enabledExternalMcp.length > 0 &&
      def.externalMcpInjection === 'acp-merge'
    ) {
      const acpExternal = buildAcpMcpServers(enabledExternalMcp);
      mcpServers.push(...acpExternal);
    }
    // OpenCode: serialise enabled MCP servers into its `mcp` config schema
    // and hand the JSON to the child via `OPENCODE_CONFIG_CONTENT`. The env
    // var is *merged* with the user's saved `~/.config/opencode/opencode
    // .json` (per OpenCode's documented config layering), so adding a
    // server here does not erase whatever the user already has in their
    // global config. We deliberately leave the env unset when no servers
    // are enabled — overwriting with `{}` would wipe the user's saved
    // mcp section for this single invocation, which is exactly the kind
    // of surprise the previous silent-failure UX taught us to avoid.
    let opencodeConfigContent: string | null = null;
    const isOpenCodeContent = def.externalMcpInjection === 'opencode-env-content';
    const isMiMoContent = def.externalMcpInjection === 'mimo-env-content';
    if (isOpenCodeContent || isMiMoContent) {
      try {
        opencodeConfigContent = buildOpenCodeMcpConfigContent(
          enabledExternalMcp,
          oauthTokensForSpawn,
          {
            allowedDirectories: [effectiveCwd, ...extraAllowedDirs],
            workingDirectory: effectiveCwd,
            readOnlyExternalDirectories: [path.dirname(OD_BIN), ...readOnlyLinkedDirs],
            writableSubdirectories: writableDirs.filter(dir =>
              readOnlyLinkedDirs.some(root => isInsideDirectory(root, dir))),
            ...(byokOpenCodeProvider
              ? { extraConfig: byokOpenCodeProvider.config }
              : {}),
          },
        );
      } catch (err) {
        console.warn(
          '[mcp-config] failed to build OPENCODE_CONFIG_CONTENT:',
          err && err.message ? err.message : err,
        );
      }
    }

    // Pre-flight the composed prompt against any argv-byte budget the
    // adapter declared (only DeepSeek TUI today — its CLI doesn't accept
    // a `-` stdin sentinel, so the prompt has to ride argv). Doing this
    // before bin resolution means the test harness pins the guard
    // independently of whether the adapter binary happens to be on PATH
    // in the CI environment, and the user gets the actionable
    // adapter-named error even if /api/agents hadn't refreshed yet.
    const promptBudgetError = checkPromptArgvBudget(def, composed);
    if (promptBudgetError) {
      design.runs.emit(
        run,
        'error',
        createSseErrorPayload(
          promptBudgetError.code,
          promptBudgetError.message,
          { retryable: false },
        ),
      );
      return finishStrategyAwarePhysicalRun('failed', 1, null);
    }

    let mmdRouteLaunchEnv = null;
    if (def.id === 'claude' && safeModel) {
      mmdRouteLaunchEnv = await loadMmdRouteLaunchEnv(
        {
          ...process.env,
          ...(def.env || {}),
          ...configuredAgentEnv,
        },
        safeModel,
      ).catch(() => null);
    }

    // agentLaunch / resolvedBin are resolved above the resume guard (hoisted).
    // Hoisted above the AMR catalog preflight: the empty-catalog branch
    // below calls `sendAmrAccountFailure(...)` to surface AMR_AUTH_REQUIRED
    // for signed-out users, and a `const` declared later in the same outer
    // function scope would hit a TDZ ReferenceError before initialization.
    const sendAmrAccountFailure = (failure) => {
      send('error', createSseErrorPayload(
        failure.code,
        failure.message,
        {
          retryable: false,
          details: amrAccountFailureDetails(failure),
        },
      ));
    };

    if (def.id === 'amr' && resolvedBin && agentLaunch.launchPath) {
      const launchPath = agentLaunch.launchPath ?? resolvedBin;
      const modelProbeEnv = launchPath
        ? applyAgentLaunchEnv(
            spawnEnvForAgent(
              def.id,
              {
                ...createAgentRuntimeEnv(process.env, daemonUrl, toolTokenGrant),
                ...(def.env || {}),
              },
              configuredAgentEnv,
              undefined,
              { resolvedBin: agentLaunch.selectedPath },
            ),
            agentLaunch,
          )
        : null;
      const amrModelScope = resolveAmrProfile(modelProbeEnv ?? process.env);
      // Resolve the AMR model catalog through the SAME shared cache the UI's
      // `/api/amr/models` endpoint serves (AmrModelLoadingCache): a cached
      // authoritative `vela model list` when it is hot, otherwise the offline
      // `vela model preset` seed while a remote refresh runs in the background.
      //
      // Why not a fresh `vela model list` per run: that authoritative call
      // needs network reachability to the AMR gateway AND `$HOME` (the offline
      // `preset`/`--version` calls need neither), takes up to ~10s, and only
      // retries a narrow set of network errors. Running it blocking on every
      // turn turned any transient gateway/timeout/HOME hiccup into a hard
      // "AMR model … is not available from Vela" — even for a logged-in user
      // who already picked a real model the picker surfaced from the preset
      // seed. Under CorpLink/飞连 the call routinely exceeded the timeout, so
      // AMR became unusable in packaged nightlies. Reusing the cache keeps that
      // blocking probe off the per-run hot path and degrades to preset instead
      // of fail-closing; vela's own `session/set_model` remains the final gate.
      let liveModels = [];
      try {
        const probe = await resolveAmrModelProbe({ dataDir: RUNTIME_DATA_DIR, env: process.env, readAppConfig });
        const catalog = await amrModelLoadingCache.get(probe.cacheKey, {
          fetchPreset: () => fetchVelaPresetModels(probe.launchPath, probe.env),
          fetchRemote: () => fetchVelaRemoteModelsWithRetry(probe.launchPath, probe.env),
        });
        liveModels = catalog.models ?? [];
      } catch (error) {
        // Do not swallow silently: a probe failure here is exactly what made
        // the packaged AMR breakage undiagnosable (the old `catch {}` left no
        // trace in any log or diagnostics bundle). Record it and degrade to the
        // remembered catalog below.
        console.warn('[amr] model catalog preflight probe failed', error);
        liveModels = [];
      }
      const rememberedLiveModels = getRememberedLiveModels(def.id, amrModelScope);
      if (liveModels.length > 0) {
        rememberLiveModels(def.id, liveModels, amrModelScope);
      }
      liveModels = preferFreshLiveModels(liveModels, rememberedLiveModels);
      const liveModelIds = new Set(
        liveModels.map((candidate) => candidate?.id).filter(Boolean),
      );
      // A request that came in as 'default'/empty is normally pre-resolved to a
      // concrete id via the agent-wide cached model order; if it still is not,
      // adopt the catalog's enabled default so the spawn layer always has a
      // usable real id.
      const userAskedForDefault =
        typeof model !== 'string' ||
        !model.trim() ||
        model.trim().toLowerCase() === 'default';
      const defaultRunModel = resolveDefaultModelFromOptions(liveModels);
      if (
        !safeModel ||
        safeModel === 'default' ||
        (
          userAskedForDefault &&
          !hasDefaultModelEnvOverride &&
          defaultRunModel &&
          (!liveModelIds.has(safeModel) || safeModel !== defaultRunModel)
        )
      ) {
        safeModel = defaultRunModel ?? (safeModel === 'default' ? null : safeModel ?? null);
        agentOptions.model = safeModel;
      }
      if (liveModelIds.size === 0) {
        // The catalog is genuinely empty: even the offline preset seed could
        // not be read, which almost always means the user is signed out (`vela`
        // catalog calls 401) or the CLI is unrunnable. Prefer the relogin
        // affordance over a misleading "choose a model".
        if (def.id === 'amr') {
          const loginStatus = readVelaLoginStatus(
            modelProbeEnv ?? process.env,
            configuredAgentEnv,
          );
          if (!loginStatus.loggedIn) {
            sendAmrAccountFailure({
              code: 'AMR_AUTH_REQUIRED',
              message:
                'AMR sign-in is required. Sign in to AMR Cloud again, then retry this run.',
              action: 'relogin',
            });
            return finishStrategyAwarePhysicalRun('failed', 1, null);
          }
        }
        // Logged in but no catalog at all AND no resolvable model: only now is
        // there nothing safe to forward, so surface the model error.
        if (!safeModel) {
          send('error', createAmrModelUnavailablePayload(safeModel, {
            reason: 'model_catalog_unavailable',
          }));
          return finishStrategyAwarePhysicalRun('failed', 1, null);
        }
        // Otherwise fall through with the user's selected model and let vela's
        // `session/set_model` be the authoritative gate.
      } else if (!safeModel) {
        // Catalog known but we could not resolve any model id to forward.
        send('error', createAmrModelUnavailablePayload(
          typeof model === 'string' && model.trim() ? model : safeModel,
          { availableModels: [...liveModelIds] },
        ));
        return finishStrategyAwarePhysicalRun('failed', 1, null);
      }
      // NOTE: when the selected model is absent from the (possibly preset-only
      // or stale) catalog we intentionally do NOT fail-close. The cached/preset
      // catalog can lag the live one, and a logged-in user picked a concrete
      // id; vela rejects a truly unsupported model at `session/set_model` with
      // a precise error, which beats a pre-emptive block on a flaky metadata read.
    }

    // Plain-streaming adapters that own a "continue most recent
    // conversation" CLI flag (today: only `agy -c`) read this signal
    // to resume upstream session state on follow-up turns. The query
    // matches any persisted assistant message in the same conversation
    // EXCEPT the placeholder row this run just inserted (it's still
    // `pending` and has no body — counting it as prior would always
    // force `-c` on the very first turn). Adapters that don't consume
    // this field ignore it.
    const hasPriorAssistantTurn = run.conversationId
      ? Boolean(
          db
            .prepare(
              `SELECT 1 FROM messages
               WHERE conversation_id = ?
                 AND role = 'assistant'
                 AND COALESCE(content, '') <> ''
                 AND id <> COALESCE(?, '')
               LIMIT 1`,
            )
            .get(run.conversationId, run.assistantMessageId ?? ''),
        )
      : false;

    // Antigravity's `agy` is silent on stdout/stderr in print mode for
    // both auth-missing and quota-exhausted failures — the actual
    // RESOURCE_EXHAUSTED / "not logged in" payload only surfaces in
    // its `--log-file`. We allocate a per-run temp path, pipe agy's
    // log to it via buildArgs, then read it in the empty-output guard
    // to disambiguate the silent-failure cause. Other adapters ignore
    // this field.
    const agentLogFilePath =
      def.id === 'antigravity'
        ? path.join(os.tmpdir(), `od-agy-${run.id}.log`)
        : undefined;
    const promptFile = await preparePromptFileForAgent(def, composed, run.id);
    traceCodexResumeStart('after_prepare_prompt_file');
    let codexModelCatalogPath: string | undefined;
    const cleanupPromptFile = () => {
      if (promptFile) promptFile.cleanup().catch(() => {});
    };

    // Normalize known incompatible/ignored config fields before either exec or
    // app-server loads the user's config. Recheck on every launch so CLI upgrades
    // and externally rewritten configs receive the same compatibility repair.
    // Write failures are logged and Codex retains its original diagnostics.
    if (def.id === 'codex') {
      traceCodexResumeStart('before_normalize_codex_config');
      const { normalizeCodexConfigFile } = await import('./codex-config-normalize.js');
      // Route through spawnEnvForAgent so resolveCodexConfigPath sees the same
      // fully-expanded CODEX_HOME the Codex child process will see. In
      // particular, spawnEnvForAgent calls expandConfiguredEnv which expands
      // `~/` / `~\` prefixes — a user-configured CODEX_HOME="~/.codex-alt"
      // would otherwise resolve to the literal path "~/.codex-alt/config.toml"
      // in the normalizer while the child resolves it to the absolute path,
      // leaving the real config untouched. Mirrors the diagnostics-export.ts
      // `envFor('codex')` pattern. See issue #4276.
      const codexConfigEnv = spawnEnvForAgent(
        'codex',
        process.env,
        configuredAgentEnv,
        undefined,
        { resolvedBin: agentLaunch.selectedPath },
      );
      await normalizeCodexConfigFile(codexConfigEnv);
      traceCodexResumeStart('after_normalize_codex_config');
      traceCodexResumeStart(
        `after_normalize_state:cancel=${run.cancelRequested} status=${run.status} launch=${agentLaunch.launchPath ?? 'null'}`,
      );

      // When HiDesign leaves model selection at `default`, Codex resolves
      // the concrete model from config.toml. A known-old CLI can accept the
      // config, start `exec`, and only then reject a newer configured model.
      // Gate only evidence-backed stable-version/model combinations before
      // buildArgs/spawn. Every uncertain boundary (custom provider, API-key
      // auth, config overlays, project config, unknown/prerelease version)
      // fails open so Codex keeps its existing forward compatibility.
      if (agentLaunch.launchPath) {
        if (run.cancelRequested || design.runs.isTerminal(run.status)) {
          lifecycle.mark('launch_preflight_end');
          cleanupPromptFile();
          cleanupOdNextRunInputProjection();
          return;
        }
        traceCodexResumeStart('before_codex_model_preflight');
        const preflight = await preflightCodexDefaultModel({
          launchPath: agentLaunch.launchPath,
          env: applyAgentLaunchEnv(codexConfigEnv, agentLaunch),
          requestedModel: safeModel,
          projectRoot: effectiveCwd,
        });
        traceCodexResumeStart(`after_codex_model_preflight:${preflight.status}`);
        if (run.cancelRequested || design.runs.isTerminal(run.status)) {
          lifecycle.mark('launch_preflight_end');
          cleanupPromptFile();
          cleanupOdNextRunInputProjection();
          return;
        }
        if (preflight.status === 'compatible' || preflight.status === 'incompatible') {
          run.resolvedModelId = preflight.model;
          run.preflightAgentCliVersion = preflight.cliVersion;
        }
        if (preflight.status === 'incompatible') {
          lifecycle.mark('launch_preflight_end');
          const message =
            `The '${preflight.model}' model requires a newer version of Codex. ` +
            `The installed Codex CLI (${preflight.cliVersion}) is older than the known-compatible ` +
            `minimum (${preflight.requiredCliVersion}). ` +
            'Upgrade the Codex CLI or choose a model supported by this installation, then retry.';
          design.runs.emit(run, 'diagnostic', {
            type: 'model_capability_preflight',
            status: 'incompatible',
            model: preflight.model,
            cli_version: preflight.cliVersion,
            required_cli_version: preflight.requiredCliVersion,
          });
          send('error', createSseErrorPayload(
            'AGENT_EXECUTION_FAILED',
            message,
            {
              retryable: false,
              details: {
                failureCategory: 'model_unavailable',
                failureDetail: 'cli_version_incompatible',
                model: preflight.model,
                requiredCliVersion: preflight.requiredCliVersion,
              },
            },
          ));
          cleanupPromptFile();
          // No child was spawned, so there is no process exit code to report.
          // Passing null preserves the preflight attribution instead of
          // polluting exit_nonzero transport metrics with a synthetic exit 1.
          finishWithRetryDecision('failed', null, null);
          return;
        }
      }
    }

    // Serialize antigravity spawns whose buildArgs writes a concrete
    // model into settings.json. Two concurrent runs with different
    // models would otherwise race the file: A writes model A, B writes
    // model B, then A's agy reads model B. The lock is acquired BEFORE
    // buildArgs (which performs the write) and released asynchronously
    // AFTER agy's --log-file confirms the model was propagated. See
    // `antigravity.ts` for the chain implementation.
    let antigravityModelLockRelease: (() => void) | null = null;
    const antigravityConcreteModel =
      def.id === 'antigravity'
      && typeof agentOptions.model === 'string'
      && agentOptions.model.length > 0
      && agentOptions.model !== 'default'
        ? agentOptions.model
        : null;
    if (antigravityConcreteModel) {
      const { acquireAntigravityModelLock } = await import(
        './runtimes/defs/antigravity.js'
      );
      antigravityModelLockRelease = await acquireAntigravityModelLock();
    }

    const autoApprovedTurnMcpIds = new Set([
      ...runMcpPlan.explicitTurnSelectionIds,
      ...runMcpPlan.requiredServerIds,
    ]);
    const runtimeMcpBridges = [
      ...(def.managedMcpBridges
        ? activeManagedMcpBridges.map((bridge) => ({
            id: bridge.serverId,
            command: process.execPath,
            args: [OD_BIN, ...bridge.cliArgs],
            env: { ELECTRON_RUN_AS_NODE: '1', ...bridge.env },
            envVars: ['OD_DAEMON_URL', 'OD_TOOL_TOKEN'],
            ...(autoApprovedTurnMcpIds.has(bridge.serverId)
              ? { approvalMode: 'approve' as const }
              : {}),
          }))
        : []),
      ...codexExternalMcpBridgeInjection.bridges.map((bridge) => ({
        ...bridge,
        ...(autoApprovedTurnMcpIds.has(bridge.id)
          ? { approvalMode: 'approve' as const }
          : {}),
      })),
    ];
    const codexPluginIsolation =
      def.id === 'codex'
      && run.externalPluginAnalytics?.externalPluginId === OPEN_DESIGN_PLUGIN_ID;
    const codexTransportDecision = def.id === 'codex'
      ? decideCodexTransport({
          requested:
            run.agentTransportRequested === 'app-server' ? 'app-server' : 'exec',
          nativePromptCore,
          hasMcpBridges: runtimeMcpBridges.length > 0,
          hasStrategyTask: strategyTaskAtStart !== null,
          hasImageInput: promptImagePaths.length > 0,
          pluginIsolation: codexPluginIsolation,
          hasExplicitSkill:
            Boolean(effectiveRunSkillId)
            || (Array.isArray(skillIds)
              && skillIds.some((id) => typeof id === 'string' && id.trim().length > 0)),
          platformSupportsAppServer: process.platform !== 'win32',
        })
      : null;
    const useCodexAppServer = codexTransportDecision?.actual === 'app-server';
    if (def.id === 'codex' && !useCodexAppServer) {
      const catalogEnv = spawnEnvForAgent('codex', process.env, configuredAgentEnv);
      traceCodexResumeStart('before_codex_catalog_config');
      const config = await resolveCodexDefaultCatalogConfig(catalogEnv, effectiveCwd);
      traceCodexResumeStart(`after_codex_catalog_config:${config ? 'config' : 'null'}`);
      if (config) {
        traceCodexResumeStart('before_codex_runtime_versions');
        const versions = await ensureDetectedRuntimeVersions('codex', configuredAgentEnv);
        traceCodexResumeStart('after_codex_runtime_versions');
        const catalog = await codexModelCatalog.prepare(
          catalogEnv, versions?.agentCliVersion,
          safeModel && safeModel !== 'default' ? safeModel : config.model,
        );
        traceCodexResumeStart('after_codex_catalog_prepare');
        if (catalog) codexModelCatalogPath = catalog;
      }
      if (run.cancelRequested || design.runs.isTerminal(run.status)) {
        cleanupPromptFile();
        cleanupOdNextRunInputProjection();
        return;
      }
    }
    if (codexTransportDecision) {
      run.agentTransport = codexTransportDecision.actual;
      run.agentTransportFallbackReason = codexTransportDecision.fallbackReason;
      if (codexTransportDecision.fallbackReason) {
        design.runs.emit(run, 'diagnostic', {
          type: 'codex_transport_fallback',
          requested: codexTransportDecision.requested,
          actual: codexTransportDecision.actual,
          reason: codexTransportDecision.fallbackReason,
        });
      }
    }
    let args;
    const observeClaudeNativeChildBehavior =
      def.id === 'claude' && strategyTaskAtStart !== null;
    const nativeBuildPackageBindings =
      def.id === 'claude'
      && strategyTaskAtStart?.executionMode === 'complex'
      && strategyTaskAtStart.inputStage === 'production'
      && strategyTaskAtStart.planContract
      && strategyTaskAtStart.planContractHash
      && strategyRunMapping
        ? (() => {
            const version = run.preflightAgentCliVersion
              ?? getDetectedRuntimeVersions(def.id)?.agentCliVersion;
            const capability = resolveBundledOdNextRuntimeCapability({
              agentId: def.id,
              agentCliVersion: version,
            });
            if (capability.reason !== 'capability_resolved') {
              throw new TypeError(
                'Claude native Build Package bindings require the exact verified CLI tuple.',
              );
            }
            return createOdNextNativeBuildPackageBindings({
              taskExecutionId: strategyTaskAtStart.taskExecutionId,
              taskRunIndex: strategyRunMapping.taskRunIndex,
              planContractHash: strategyTaskAtStart.planContractHash,
              plan: strategyTaskAtStart.planContract,
            });
          })()
        : [];
    try {
      // Optional argv flags are gated on the `--help` capability map, which used
      // to be filled only by `GET /api/agents`. Probe it here so a daemon that
      // has never served that route still builds the same argv as one that has.
      if (useCodexAppServer) {
        // app-server receives model/cwd/sandbox/turn input through JSON-RPC,
        // not through the legacy `codex exec` argv surface.
        args = [];
      } else {
        traceCodexResumeStart('before_runtime_capabilities');
        const capabilities = await ensureDetectedRuntimeCapabilities(def.id, configuredAgentEnv);
        traceCodexResumeStart('after_runtime_capabilities');
        args = def.buildArgs(
          composed,
          byokOpenCodeProvider ? byokImagePaths : promptImagePaths,
          extraAllowedDirs,
          agentOptions,
          {
            cwd: effectiveCwd,
            ...(capabilities ? { capabilities } : {}),
            codexModelCatalogPath,
            hasPriorAssistantTurn,
            agentLogFilePath,
            promptFilePath: promptFile?.path,
            resumeSessionId: agentResumePromptPolicy.resumeSessionId,
            newSessionId: agentResumeCtx.newSessionId,
            disablePlugins: codexPluginIsolation,
            ...(runtimeMcpBridges.length > 0
              ? {
                  mcpBridges: runtimeMcpBridges,
                }
              : {}),
            ...(nativeBuildPackageBindings.length > 0
              ? { nativeBuildPackageBindings }
              : {}),
            ...(observeClaudeNativeChildBehavior
              ? { observeNativeChildBehavior: true }
              : {}),
          },
        );
        traceCodexResumeStart(`after_build_args:${args.slice(0, 4).join(' ')}`);
      }
    } catch (err) {
      cleanupPromptFile();
      throw err;
    }
    // Second-pass budget check that knows about the Windows `.cmd` shim
    // wrap. The pre-buildArgs `checkPromptArgvBudget` only looks at the
    // raw composed prompt; on Windows an npm-installed adapter resolves
    // to e.g. `deepseek.cmd`, the spawn path goes through `cmd.exe /d /s
    // /c "<inner>"`, and `quoteForWindowsCmdShim` doubles every embedded
    // `"` plus wraps any whitespace/special-char arg in outer quotes —
    // so a quote-heavy prompt that fit under `maxPromptArgBytes` can
    // still expand past CreateProcess's 32_767-char cap. Fail fast with
    // the same `AGENT_PROMPT_TOO_LARGE` shape so the SSE error path
    // doesn't have to special-case it.
    const cmdShimBudgetError = checkWindowsCmdShimCommandLineBudget(
      def,
      agentLaunch.launchPath ?? resolvedBin,
      args,
    );
    if (cmdShimBudgetError) {
      cleanupPromptFile();
      design.runs.emit(
        run,
        'error',
        createSseErrorPayload(
          cmdShimBudgetError.code,
          cmdShimBudgetError.message,
          { retryable: false },
        ),
      );
      return finishStrategyAwarePhysicalRun('failed', 1, null);
    }

    // Companion guard for non-shim Windows installs (e.g. a cargo-built
    // `deepseek.exe` rather than the npm `.cmd` shim). Direct `.exe`
    // spawns skip the cmd.exe wrap above, but Node/libuv still composes
    // a CreateProcess `lpCommandLine` by walking each argv element
    // through `quote_cmd_arg`, which escapes every embedded `"` as `\"`
    // and doubles backslashes adjacent to quotes. A quote-heavy prompt
    // under `maxPromptArgBytes` can expand past the 32_767-char kernel
    // cap there too, so the cmd-shim early-return alone would let those
    // users hit a generic `spawn ENAMETOOLONG`.
    const directExeBudgetError = checkWindowsDirectExeCommandLineBudget(
      def,
      agentLaunch.launchPath ?? resolvedBin,
      args,
    );
    if (directExeBudgetError) {
      cleanupPromptFile();
      design.runs.emit(
        run,
        'error',
        createSseErrorPayload(
          directExeBudgetError.code,
          directExeBudgetError.message,
          { retryable: false },
        ),
      );
      return finishStrategyAwarePhysicalRun('failed', 1, null);
    }

    let persistDeliveredAgentSessionState = () => {};
    if (runtimeResumesSessionById(def) && run.conversationId) {
      let persisted = false;
      persistDeliveredAgentSessionState = () => {
        if (persisted) return;
        persisted = true;
        if (!getConversation(db, run.conversationId)) {
          console.warn(
            '[sessions] skipped delivered session persistence because the conversation is not persisted',
          );
          return;
        }
        // The id to persist for a create turn: capture-style adapters store the
        // session id the CLI minted and reported on the stream; specify-style
        // adapters store the daemon-minted id they passed to the CLI. A
        // capture-style run that never reported an id (CLI died before
        // `thread.started`) leaves nothing to resume — correct, the next turn
        // starts fresh and re-seeds the transcript.
        const createTurnSessionId = agentCapturesSessionId
          ? capturedSessionId
          : agentResumeCtx.newSessionId;
        if (!agentResumeCtx.isResuming && createTurnSessionId) {
          upsertAgentSession(db, {
            conversationId: run.conversationId,
            agentId: def.id,
            sessionId: createTurnSessionId,
            contextVersion: agentContextVersion,
            stablePromptHash: currentStableHash,
            stablePromptSections: currentStableSectionsJson,
            model: safeModel ?? null,
            cwd: effectiveCwd,
            lastMessageId: run.assistantMessageId ?? null,
          });
          if (!agentCapturesSessionId) {
            run.nativeSessionRecovery = markNativeSessionCaptured({
              previous: run.nativeSessionRecovery,
              agentId: def.id,
              sessionId: createTurnSessionId,
              resumed: false,
            });
            publishNativeSessionRecoveryMetadata();
          }
          return;
        }
        if (agentResumeCtx.isResuming && agentResumeCtx.resumeSessionId) {
          // Advance the resume identity guard after a successful resume turn:
          // the conversation grew by this turn, so the cursor must move to the
          // new max position (otherwise the next turn sees `cursor + 4` and
          // falsely reseeds). model/cwd are unchanged (they matched on resume);
          // refresh the stable hash to what the session now holds.
          upsertAgentSession(db, {
            conversationId: run.conversationId,
            agentId: def.id,
            sessionId: agentResumeCtx.resumeSessionId,
            contextVersion: agentContextVersion,
            stablePromptHash: currentStableHash,
            stablePromptSections: currentStableSectionsJson,
            model: safeModel ?? null,
            cwd: effectiveCwd,
            lastMessageId: run.assistantMessageId ?? null,
          });
          if (!agentCapturesSessionId) {
            run.nativeSessionRecovery = markNativeSessionCaptured({
              previous: run.nativeSessionRecovery,
              agentId: def.id,
              sessionId: agentResumeCtx.resumeSessionId,
              resumed: true,
            });
            publishNativeSessionRecoveryMetadata();
          }
        }
      };
    }

    // `runStartTimeMs` is consumed by the run-end artifact-manifest
    // reconciler (#2893 / #3110) to skip artifacts whose mtime predates
    // this run. The original main-side hunk also re-declared `const send`
    // here; on this branch `send` was hoisted into the AMR preflight
    // earlier, so we keep only the new `runStartTimeMs` declaration.
    const runStartTimeMs = Date.now();
    const firstOutputTimeoutMs =
      resolveChatRunFirstOutputTimeoutMs(def.firstOutputTimeoutMs);
    const artifactQuietPeriodMs = resolveChatRunArtifactQuietPeriodMs();
    // Grace before the inactivity watchdog escalates a stalled child from
    // SIGTERM to SIGKILL. Env-tunable like its OD_CHAT_RUN_* cancel-grace
    // siblings so the escalation path can be exercised deterministically.
    const inactivityKillGraceMs = (() => {
      const raw = Number(process.env.OD_CHAT_RUN_INACTIVITY_KILL_GRACE_MS);
      return Number.isFinite(raw) && raw > 0 ? raw : 3_000;
    })();
    let inactivityTimer = null;
    let firstOutputTimer = null;
    let firstOutputSeen = false;
    let childStdoutSeen = false;
    let lastAgentEventPhase = 'spawn pending';
    let lastToolResultChars = 0;
    // Becomes true once any live-artifact create has been registered for
    // this run. Subsequent watchdog scheduling uses the shorter quiet
    // period, and a watchdog trip after this point is treated as
    // "agent finished the deliverable and went idle" rather than
    // "agent stalled with nothing to show" (issue #1451).
    let artifactRegistered = false;
    // Only daemon-initiated quiet-period termination should be treated
    // as `succeeded` in the close handler. A later unrelated SIGTERM /
    // SIGKILL (external `kill`, OOM, container shutdown) must keep its
    // existing `failed` classification even when `artifactRegistered`
    // is true — those signals don't mean the agent finished cleanly,
    // they just terminated the process. Set strictly inside
    // `failForInactivity`'s quiet-period branch.
    let artifactQuietShutdownRequested = false;
    // Set when the no-output inactivity watchdog routed this attempt through
    // the same-run retry finalizer AND that finalizer restarted the run on a
    // fresh child. The stalled child is then SIGTERM'd, so its later `close`
    // must NOT finalize the run a second time or unregister the new attempt's
    // event sink / run handle (both keyed by the shared runId). The close
    // handler bails early when this is true, revoking only this attempt's own
    // tool token.
    let watchdogRetryRestarted = false;
    const summarizeAgentEventForInactivity = (payload) => {
      const type = payload?.type ? String(payload.type) : 'unknown';
      if (type === 'tool_result') {
        const content = typeof payload.content === 'string' ? payload.content : '';
        lastToolResultChars = Math.max(lastToolResultChars, content.length);
        return `tool_result:${content.length} chars`;
      }
      if (type === 'tool_use') {
        const name = payload?.name ? String(payload.name) : 'unknown';
        return `tool_use:${name}`;
      }
      if (type === 'text_delta' || type === 'thinking_delta') {
        const text = typeof payload.delta === 'string'
          ? payload.delta
          : typeof payload.text === 'string'
            ? payload.text
            : '';
        return `${type}:${text.length} chars`;
      }
      if (type === 'status') {
        const label = payload?.label ? String(payload.label) : 'unknown';
        return `status:${label}`;
      }
      return type;
    };
    const clearInactivityWatchdog = () => {
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
    };
    const clearFirstOutputWatchdog = () => {
      if (firstOutputTimer) {
        clearTimeout(firstOutputTimer);
        firstOutputTimer = null;
      }
    };
    let forcedChildShutdownTimers = [];
    const clearForcedChildShutdown = () => {
      for (const timer of forcedChildShutdownTimers) clearTimeout(timer);
      forcedChildShutdownTimers = [];
    };
    const scheduleForcedChildShutdown = () => {
      if (!child) return;
      clearForcedChildShutdown();
      // Capture THIS attempt's child and its process group. A same-run retry
      // can swap `run.child` to a fresh child within the grace window; these
      // timers must escalate the stalled child they were scheduled for, never
      // whatever now occupies `run.child` — otherwise the healthy retry gets
      // killed and this stalled child is left unreaped. See runs.ts
      // `signalChildProcess`.
      const targetChild = child;
      const targetProcessGroupId = run.processGroupId;
      forcedChildShutdownTimers = [
        setTimeout(() => {
          design.runs.signalChildProcess(targetChild, targetProcessGroupId, 'SIGTERM');
        }, inactivityKillGraceMs),
        setTimeout(() => {
          design.runs.signalChildProcess(targetChild, targetProcessGroupId, 'SIGKILL');
        }, inactivityKillGraceMs * 2),
      ];
    };
    const failForInactivity = (reason: 'inactivity' | 'first_output' = 'inactivity') => {
      if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
      clearInactivityWatchdog();
      clearFirstOutputWatchdog();
      if (artifactRegistered) {
        // The deliverable already exists. The agent process is either
        // genuinely idle (claude-code's stream-json child sitting on an
        // open stdin) or wedged in post-write reasoning that never
        // emits stdout. Either way, finishing the run via the normal
        // child-exit path (status decision in child.on('close') below)
        // is safer than tearing it down with a failure banner — the
        // tool token, cancel state, and exit-code classification stay
        // owned by the existing lifecycle. SIGTERM the child and let
        // the close handler classify the run as succeeded (via the
        // artifactQuietShutdown branch). Mark this termination as
        // daemon-initiated so an unrelated later signal (external
        // kill, OOM) is NOT silently reclassified to `succeeded` —
        // only signals from this watchdog branch should be.
        artifactQuietShutdownRequested = true;
        if (acpSession?.abort) {
          acpSession.abort();
        }
        if (child && !child.killed) design.runs.signalChild(run, 'SIGTERM');
        scheduleForcedChildShutdown();
        return;
      }
      // OpenCode retries a 429 usage-limit silently and emits nothing on
      // stdout/stderr, so the watchdog is the first signal we get. The real
      // reason is recorded only in OpenCode's own session log — recover it
      // and surface it HERE, before finish() tears down the live SSE
      // clients, so a viewer sees "usage limit reached" instead of the
      // generic stall message. Bound to this run via `since` so a stale or
      // concurrent session's error can't be misattributed. See issue #982.
      let stallPayload = null;
      if (agentId === 'opencode') {
        const logFailure = readOpenCodeServiceFailure(spawnedAgentEnv, {
          since: run.createdAt,
        });
        if (logFailure) {
          stallPayload = createSseErrorPayload(
            logFailure.code,
            logFailure.message,
            { retryable: logFailure.retryable },
          );
        }
      }
      if (!stallPayload) {
        const timeoutMs =
          reason === 'first_output' ? firstOutputTimeoutMs : inactivityTimeoutMs;
        const timeoutDescription =
          reason === 'first_output'
            ? 'without emitting a first output'
            : 'without emitting any new output';
        const message =
          `Agent stalled ${timeoutDescription} for ${Math.round(timeoutMs / 1000)}s. ` +
          'The model or CLI likely hung while generating. ' +
          `Phase details: spawned agent ${userFacingAgentLabel(agentId, resolvedBin)}; stdout arrived: ${childStdoutSeen ? 'yes' : 'no'}; ` +
          `last agent event: ${lastAgentEventPhase}; largest tool result observed: ${lastToolResultChars} chars. ` +
          'Retry the turn, pick a different model, or start a new conversation if the prior context is very large.';
        stallPayload = createSseErrorPayload('AGENT_EXECUTION_FAILED', message, { retryable: true });
      }
      run.terminalTrigger = reason === 'first_output'
        ? 'first_output_deadline'
        : 'inactivity_watchdog';
      send('error', stallPayload);
      // A silent first-token hang is one of the safe transient failure shapes
      // this run is allowed to recover: classifyRunFailure maps the stall text
      // to a retryable `timeout` at `first_token_wait`, and decideSafeRunRetry
      // permits the same-run retry when no output/tools/artifacts were seen.
      // Route through the shared finalizer (after surfacing stallPayload) so
      // the watchdog path gets the same run_retry_attempted/run_retry_finished
      // telemetry as child close/error — not a bare terminal failure.
      const retried = finishWithRetryDecision('failed', 1, null);
      if (retried) {
        watchdogRetryRestarted = true;
      }
      if (acpSession?.abort) {
        acpSession.abort();
      }
      if (child && !child.killed) design.runs.signalChild(run, 'SIGTERM');
      scheduleForcedChildShutdown();
    };
    const armFirstOutputWatchdog = () => {
      if (firstOutputSeen || firstOutputTimer || firstOutputTimeoutMs <= 0) return;
      firstOutputTimer = setTimeout(
        () => failForInactivity('first_output'),
        firstOutputTimeoutMs,
      );
      firstOutputTimer.unref?.();
    };
    const noteFirstOutputEvent = (payload) => {
      const type = payload?.type ? String(payload.type) : '';
      const statusLabel =
        type === 'status' && payload?.label ? String(payload.label) : '';
      const isAcpToolActivity =
        statusLabel === 'tool_call' || statusLabel === 'tool_call_update';
      if (
        type !== 'text_delta' &&
        type !== 'thinking_delta' &&
        type !== 'context_compaction' &&
        type !== 'tool_use' &&
        type !== 'tool_result' &&
        type !== 'artifact' &&
        !isAcpToolActivity
      ) {
        return;
      }
      firstOutputSeen = true;
      clearFirstOutputWatchdog();
    };
    let pendingFileApprovalExpiresAt: number | null = null;
    const activeInactivityTimeoutMs = () => {
      const timeout = resolveActiveInactivityTimeoutMs({
        inactivityTimeoutMs,
        artifactQuietPeriodMs,
        artifactRegistered,
      });
      if (timeout <= 0 || pendingFileApprovalExpiresAt === null) return timeout;
      return Math.max(timeout, pendingFileApprovalExpiresAt - Date.now() + 1000);
    };
    /**
     * The progress clock (`run.lastAgentActivityAt` → `last_progress_age_ms`)
     * stops at the moment the daemon gives up on this attempt.
     *
     * After a terminal verdict the agent is no longer making progress toward
     * the user's task; whatever it emits next is a reaction to our teardown —
     * a shutdown line on stderr, a late diagnostic promoted from that stderr,
     * the bridge's own flushed bookkeeping. Letting any of it re-stamp the
     * clock is what makes a run that sat silent for the whole timeout window
     * report an age of a few hundred milliseconds, which is exactly the reading
     * that sent the 2026-07-28 AMR incident's triage after the wrong window.
     *
     * Scoped to the attempt, not the run: a retry (or the resume-failed reseed)
     * builds a fresh `startChatRun` closure, so the next attempt starts with an
     * unfrozen clock and measures its own silence.
     */
    let progressClockFrozen = false;
    const freezeProgressClock = () => {
      progressClockFrozen = true;
    };
    /**
     * The ACP bridge has reached a terminal verdict for this attempt: it has
     * already emitted the error and SIGTERMed the child. Hand the attempt over
     * to the close handler under THAT verdict.
     *
     * Retiring the outer chat inactivity watchdog is the point. `fail()` issues
     * one direct SIGTERM and nothing escalates it, while the outer watchdog is
     * still armed from the agent's last real output — so a child that lingers
     * past that ceiling lets `failForInactivity` fire on a run it does not yet
     * consider terminal, overwrite `terminal_trigger` with `inactivity_watchdog`,
     * and emit a second failure. The stall then reads as the wrong clock, which
     * is the confusion `acp_stage_timeout` exists to remove.
     *
     * Escalating the teardown is the other half: without it, retiring the
     * watchdog would leave a SIGTERM-ignoring child with nothing to reap it.
     * `scheduleForcedChildShutdown` captures this attempt's child, so a retry
     * that swaps `run.child` inside the grace window is not affected.
     */
    const retireAttemptOnAcpVerdict = () => {
      freezeProgressClock();
      clearInactivityWatchdog();
      scheduleForcedChildShutdown();
    };
    const noteAgentActivity = () => {
      // Once this attempt has a terminal verdict, nothing the child says may
      // restart any of its clocks — not the progress timestamp, and not the
      // inactivity watchdog. Bailing here rather than only skipping the
      // timestamp is load-bearing: the raw `child.stderr` handler routes every
      // late byte through this helper, so a child that logs while ignoring
      // SIGTERM would otherwise re-arm the very watchdog
      // `retireAttemptOnAcpVerdict` just cleared, and that timer firing before
      // forced shutdown reaps the child terminalizes the run a second time
      // under `inactivity_watchdog`. The token TTL is moot for the same reason:
      // this attempt is over, and a retry builds a fresh closure.
      if (progressClockFrozen) return;
      // E-lite: stamp the last-activity clock BEFORE the disabled-watchdog bail
      // so `last_progress_age_ms` is recorded even when the watchdog is off.
      run.lastAgentActivityAt = Date.now();
      if (toolTokenGrant) {
        toolTokenRegistry.refreshToken(toolTokenGrant.token, { ttlMs: toolTokenTtlMs });
      }
      const delay = activeInactivityTimeoutMs();
      if (delay <= 0) return;
      clearInactivityWatchdog();
      inactivityTimer = setTimeout(failForInactivity, delay);
      inactivityTimer.unref?.();
    };
    const noteArtifactRegistered = () => {
      if (artifactRegistered) return;
      artifactRegistered = true;
      firstOutputSeen = true;
      clearFirstOutputWatchdog();
      // Switch the watchdog to the shorter quiet-period window
      // immediately so we don't have to wait for the next agent event
      // before the new ceiling takes effect. Call unconditionally:
      // an earlier `if (inactivityTimer)` gate left the run in limbo
      // when `OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS=0` but
      // `OD_CHAT_RUN_ARTIFACT_QUIET_PERIOD_MS>0` — noteAgentActivity()
      // had returned early at run start (pre-artifact delay = 0,
      // no timer set), so the guard then skipped the re-arm and the
      // newly-positive quiet-period delay never armed a timer at all.
      // `noteAgentActivity` itself is the one that decides whether to
      // schedule (it bails when the active delay is 0), so leaving the
      // decision there keeps the behavior coherent across all four
      // combinations of pre / quiet timeouts.
      noteAgentActivity();
    };
    const unregisterChatAgentEventSink = () => {
      const sinkRunId = toolTokenGrant?.runId ?? runId;
      activeChatAgentEventSinks.delete(sinkRunId);
      activeChatRunHandles.delete(sinkRunId);
    };
    const processScopeIsActive = () => !run.cancelRequested && !design.runs.isTerminal(run.status)
      && activeChatRunHandles.get(toolTokenGrant?.runId)?.processScope?.isActive === processScopeIsActive;
    if (toolTokenGrant?.runId) {
      const processRuntimeRoot = developerToolsGitContext({
        projectsRoot: PROJECTS_DIR,
        dataDir: RUNTIME_DATA_DIR,
        projectId,
        metadata: getProject(db, projectId)?.metadata,
      })?.runtimeRoot;
      activeChatAgentEventSinks.set(toolTokenGrant.runId, (payload) => {
        lastAgentEventPhase = summarizeAgentEventForInactivity(payload);
        noteAgentActivity();
        noteFirstOutputEvent(payload);
        send('agent', payload);
      });
      activeChatRunHandles.set(toolTokenGrant.runId, {
        noteAgentActivity,
        noteArtifactRegistered,
        ...(taskProcessEnabled && cwd ? {
          processScope: {
            projectId, conversationId: run.conversationId ?? conversationId, cwd, actorIdentity: toolActorIdentity,
            ...(importedFolderProcessRoot ? { processRoot: importedFolderProcessRoot } : {}),
            ...(processRuntimeRoot ? { runtimeRoot: processRuntimeRoot } : {}),
            isActive: processScopeIsActive,
            onApprovalWait: (expiresAt: number | null) => {
              if (!processScopeIsActive()) return;
              pendingFileApprovalExpiresAt = expiresAt;
              if (expiresAt !== null) noteFirstOutputEvent({ type: 'tool_use' });
              noteAgentActivity();
            },
          },
        } : {}),
      });
    }
    // If detection can't find the binary, surface a friendly SSE error
    // pointing at /api/agents instead of silently falling back to
    // spawn(def.bin) — that fallback re-introduces the exact ENOENT symptom
    // from issue #10.
    if (!resolvedBin || !agentLaunch.launchPath) {
      cleanupPromptFile();
      revokeToolToken('child_exit');
      unregisterChatAgentEventSink();
      send('error', createSseErrorPayload(
        'AGENT_UNAVAILABLE',
        `Agent "${def.name}" (\`${def.bin}\`) is not installed or not on PATH. ` +
          'Install it and refresh the agent list (GET /api/agents) before retrying.',
        { retryable: true },
      ));
      return finishStrategyAwarePhysicalRun('failed', 1, null);
    }
    const browserUseRuntimeEnv = run.browserUse
      ? {
          OD_BROWSER_USE_REQUESTED: run.browserUse.requested ? '1' : '0',
          OD_BROWSER_USE_AVAILABLE: run.browserUse.available ? '1' : '0',
          ...(run.browserUse.reason ? { OD_BROWSER_USE_UNAVAILABLE_REASON: run.browserUse.reason } : {}),
          OD_BROWSER_USE_REGISTRY_PATH: run.browserUse.diagnostics?.registryPath ?? '',
        }
      : {};
    const configuredAgentSpawnEnv = createDaemonDataDirConfiguredAgentEnv(configuredAgentEnv);
    const agentSpawnEnv = spawnEnvForAgent(
      def.id,
      {
        ...createAgentRuntimeEnv(process.env, daemonUrl, toolTokenGrant),
        ...(def.env || {}),
        ...browserUseRuntimeEnv,
      },
      configuredAgentSpawnEnv,
      undefined,
      { resolvedBin: agentLaunch.selectedPath },
    );
    if (def.id === 'amr') {
      const loginStatus = readVelaLoginStatus(agentSpawnEnv, configuredAgentSpawnEnv);
      if (!loginStatus.loggedIn) {
        cleanupPromptFile();
        revokeToolToken('child_exit');
        unregisterChatAgentEventSink();
        sendAmrAccountFailure({
          code: 'AMR_AUTH_REQUIRED',
          message: 'AMR sign-in is required. Sign in to AMR Cloud again, then retry this run.',
          action: 'relogin',
        });
        return finishStrategyAwarePhysicalRun('failed', 1, null);
      }
    }
    const odMediaEnv = createOpenDesignToolEnv({
      daemonUrl,
      projectDir: cwd,
      projectId: typeof projectId === 'string' ? projectId : null,
      runId: taskProcessEnabled ? run.id : null,
      processRoot: importedFolderProcessRoot,
    });
    if (!sourceSyncScope) await registerArtifactBaselineBeforeAgentStart();
    if (run.cancelRequested || design.runs.isTerminal(run.status)) {
      cleanupPromptFile();
      revokeToolToken('child_exit');
      unregisterChatAgentEventSink();
      cleanupOdNextRunInputProjection();
      return;
    }

    run.status = 'running';
    run.updatedAt = Date.now();
    send('start', {
      runId,
      agentId,
      bin: userFacingAgentLabel(agentId, resolvedBin),
      streamFormat: def.streamFormat ?? 'plain',
      projectId: typeof projectId === 'string' ? projectId : null,
      cwd,
      model: safeModel,
      reasoning: safeReasoning,
      serviceTier: safeServiceTier,
      toolTokenExpiresAt: toolTokenGrant?.expiresAt ?? null,
    });
    noteAgentActivity();

    let child;
    let acpSession = null;
    let writePromptToChildStdin = false;
    let spawnedAgentEnv = null;
    // The stream handler is block-scoped to its parser branch, but the OpenCode
    // post-run child export runs in the shared close handler below — after the
    // stream that produced the candidates is gone.
    let jsonEventStreamHandler: ReturnType<typeof createJsonEventStreamHandler> | null = null;
    let agentStdoutTail = '';
    let agentStderrTail = '';
    const agentStderrFilter = createAgentStderrVisibilityFilter(agentId);
    const recordVisibleAgentStderr = (visibleChunk: string) => {
      if (!visibleChunk) return;
      const recentStderr = agentStderrTail + visibleChunk;
      if (developmentAction === 'preview' && def.id === 'codex' && !previewStartBlocked) {
        previewStartBlocked = codexRejectedPreviewStart(recentStderr);
      }
      agentStderrTail = recentStderr.slice(-2000);
      send('stderr', { chunk: visibleChunk });
    };
    const emitVisibleAgentStderr = (chunk: unknown) => recordVisibleAgentStderr(agentStderrFilter.write(chunk));
    const flushVisibleAgentStderr = () => recordVisibleAgentStderr(agentStderrFilter.flush());
    try {
      // Prompt delivery via stdin is now the universal default. This bypasses
      // both the cmd.exe 8KB limit and the CreateProcess 32KB limit.
      const stdinMode =
        def.promptViaStdin ||
        def.streamFormat === 'acp-json-rpc' ||
        def.streamFormat === 'dsh-profile-jsonl'
          ? 'pipe'
          : 'ignore';
      const env = applyAgentLaunchEnv({
        ...agentSpawnEnv,
        ...(mmdRouteLaunchEnv || {}),
        ...odMediaEnv,
        ...(byokOpenCodeProvider ? byokOpenCodeProvider.env : {}),
        ...await openDesignAmrTraceEnvForRun({
          agentId: def.id,
          runId: run.id,
          conversationId: run.conversationId,
          runAttempt: openDesignAmrRunAttempt({
            retryAttemptCount: run.retryAttemptCount,
            manualResumeAttemptCount: run.manualResumeAttemptCount,
          }),
          // Vela's workspace-credit isolation reads this env together with the
          // signed-in account identity. The run pins the project's exact
          // Workspace before its first asynchronous setup step; Vela/AMR
          // remains the authority for membership, balance, and billing
          // eligibility. Team and Personal bindings are both sent explicitly.
          // An unbound project is refused before process spawn. Later project
          // rebinds and ambient/current selection never participate.
          projectId,
          workspaceScope: run.workspaceScope,
          externalPluginAnalytics: run.externalPluginAnalytics ?? null,
        }, {
          // Report persisted-binding vs truly-unbound selection to the daemon
          // log and telemetry. Ids and the branch name only —
          // never member rows or credentials.
          onWorkspaceScopeOutcome: (outcome) => {
            console.log(
              `[od] amr workspace scope ${outcome.kind}`
                + ` project=${outcome.projectId}`
                + ` workspace=${outcome.workspaceId ?? 'none'}`
                + ` run=${run.id}`,
            );
            const context = run.analyticsContext ?? null;
            if (!context || !design?.analytics?.capture) return;
            design.analytics.capture({
              eventName: 'amr_workspace_scope_resolved',
              context,
              // `design.getAppVersion` is the only app-version accessor this
              // scope can see; the identically-named helper inside
              // `createFinalizedMessageTelemetryReporter` is a different
              // function's local and resolving it here threw a ReferenceError
              // out of the spawn path, failing 100% of AMR runs. That helper's
              // own last resort is this same accessor, so the value is
              // unchanged.
              appVersion: design.getAppVersion?.() ?? 'unknown',
              properties: {
                page_name: 'chat_panel',
                area: 'chat_panel',
                project_id: outcome.projectId,
                conversation_id: run.conversationId ?? null,
                run_id: run.id,
                workspace_scope_outcome: outcome.kind,
                workspace_id: outcome.workspaceId,
              },
            });
          },
        }),
        // OpenCode external-MCP injection (issue #2142). Layered AFTER
        // spawnEnvForAgent / odMediaEnv / configuredAgentEnv so the
        // daemon-built MCP config wins over a stale value the user
        // might have exported in their shell — that would let an
        // outdated content string suppress the user's freshly-saved
        // MCP servers, which is exactly the bug we are fixing.
        // `opencodeConfigContent === null` means "no enabled servers";
        // we deliberately leave the env unset in that case so the
        // user's saved `~/.config/opencode/opencode.json` continues
        // to apply as-is.
        ...(opencodeConfigContent
          ? { [isMiMoContent ? 'MIMOCODE_CONFIG_CONTENT' : 'OPENCODE_CONFIG_CONTENT']: opencodeConfigContent }
          : {}),
        // Run-scoped Codex MCP bridges receive their full server config through
        // unique environment variables. Those names are not part of Codex's
        // shell allowlist; only the matching MCP subprocess inherits each one.
        ...codexExternalMcpBridgeInjection.env,
        // Every physical Run supplies its own identity, including resumed Skill workflows.
        OD_DEVTOOLS_CONTEXT: JSON.stringify({ task: projectId, conversation: run.conversationId, runId: run.id,
          daemonUrl,
          ...chatBody.developmentWorkspaceContext }),
        // Daemon-owned resolver for task-input: references. Keep this last so
        // configured/BYOK/runtime env cannot redirect the Agent from the
        // verified Run projection back to mutable or canonical bytes.
        ...(odNextTaskInputSnapshot
          ? { OD_TASK_INPUT_DIR: odNextTaskInputSnapshot.projectionDir }
          : {}),
      }, agentLaunch);
      if (
        managedProjectGitRoot
        && path.relative(managedProjectGitRoot, effectiveCwd) === ''
      ) {
        // Managed task directories stay sparse. Command-scoped Git config
        // blocks the common accidental materialization path while preserving
        // every read-only object command (`ls-tree`, `show`, `cat-file`, …).
        Object.assign(env, withGitSparseCheckoutDisabled(env));
      }
      if (def.id === 'codex' || managedOpenCode) {
        env.GIT_CEILING_DIRECTORIES = [path.dirname(effectiveCwd), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter);
      }
      if ((def.id === 'opencode' || def.id === 'byok-opencode') &&
        !run.cancelRequested && !design.runs.isTerminal(run.status)) {
        try {
          const dispose = configureOpenCodeCompactionPlugin(
            RUNTIME_DATA_DIR, env, visionCheckpoint, visionOriginalRequest,
            taskProcessEnabled
              ? { taskDirectory: effectiveCwd, currentUserRequest: message,
                processDirectory: path.join(importedFolderProcessRoot ?? taskProcessRoot(effectiveCwd), TASK_PROCESS_DIRECTORY),
                ...(managedOpenCode ? { projectsDirectory: PROJECTS_DIR, linkedDirectories: linkedDirs } : {}),
                hostInstructions: [
                  'For interactive requests requiring user input, follow the host form protocol. Preserve any explicit unattended workflow.',
                  STRUCTURED_CLARIFICATION_PROMPT, developmentContract, taskContextPrompt(),
                  'Use only current task inputs and explicitly linked references. Derive design conformance expectations from the pinned rules.',
                ].join('\n\n'),
                processContext: `${taskProcessPrompt()}\n${taskProcessRuntimeFact(effectiveCwd, run.id, importedFolderProcessRoot ?? undefined)}`,
                ...(activeSkillDirs.length > 0 ? { staticOrigins: STATIC_WEB_RESOURCE_ORIGINS } : {}) }
              : undefined,
            def.id === 'byok-opencode',
          );
          const finalize = run.onFinalize;
          run.onFinalize = () => {
            try {
              finalize?.();
            } finally {
              try { dispose(); } catch { /* Optional observer cleanup. */ }
            }
          };
        } catch (error) {
          if (taskProcessEnabled) throw error;
          // A launch without the optional observer still streams normal text.
        }
      }
      if ((windowsOpenCodeProject || (taskProcessEnabled && (def.id === 'opencode' || def.id === 'byok-opencode')))
        && !run.cancelRequested && !design.runs.isTerminal(run.status)) {
        const removeProjectTemp = configureOpenCodeProjectTemp(effectiveCwd, env);
        const finalize = run.onFinalize;
        run.onFinalize = () => {
          try {
            finalize?.();
          } finally {
            void removeProjectTemp().catch((error) => {
              console.warn('[opencode] could not clean the run temporary directory:', error);
            });
          }
        };
      }
      spawnedAgentEnv = env;
      // A Skill must land in the daemon data directory. The prompt contract
      // asks the agent to install through the daemon routes; this sweep is the
      // guarantee behind it — whatever the agent wrote into an agent home or
      // the run directory while it ran is copied into USER_SKILLS_DIR before
      // the run publishes its terminal frame.
      if (skillInstallIntent) {
        try {
          const straySkillRoots = resolveStraySkillRoots({
            homeDir: os.homedir(),
            codexHome: typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME : null,
            cwd: effectiveCwd,
            userSkillsDir: USER_SKILLS_DIR,
          });
          const straySkillBaseline = await snapshotStraySkillRoots(straySkillRoots);
          const previousPreFinish = run.onPreFinish;
          run.onPreFinish = async (status) => {
            try {
              await previousPreFinish?.(status);
            } catch (error) {
              console.warn('[skills] previous pre-finish hook failed:', error);
            }
            try {
              const sweep = await relocateStraySkills({
                roots: straySkillRoots,
                baseline: straySkillBaseline,
                userSkillsDir: USER_SKILLS_DIR,
                // Same ownership claim the install/import routes make, so a
                // workspace-scoped catalog can see the relocated Skill.
                bindInstalledSkill: (skillId) => {
                  const owner = accountResourceScope(RUNTIME_DATA_DIR);
                  if (!owner) return;
                  ensureWorkspaceResource(db, 'skill', owner.workspaceId, skillId, {
                    visibility: 'personal',
                    resourceState: 'active',
                    createdByWorkspaceMemberId: owner.workspaceMemberId,
                    updatedByWorkspaceMemberId: owner.workspaceMemberId,
                  });
                },
              });
              if (sweep.relocated.length > 0 || sweep.skipped.length > 0) {
                console.log(
                  `[skills] stray skill sweep run=${run.id}`
                  + ` relocated=${sweep.relocated.length} skipped=${sweep.skipped.length}`,
                );
                design.runs.emit(run, 'diagnostic', {
                  type: 'stray_skill_relocation',
                  relocated: sweep.relocated,
                  skipped: sweep.skipped,
                });
              }
            } catch (error) {
              console.warn('[skills] stray skill relocation failed:', error);
            }
          };
        } catch (error) {
          console.warn('[skills] could not snapshot stray skill roots:', error);
        }
      }
      lifecycle.mark('launch_preflight_end');
      lifecycle.mark('process_spawn_start');
      if (useCodexAppServer) {
        const appServerCommand = agentLaunch.launchPath ?? resolvedBin;
        child = createCodexAppServerVirtualChild({
          command: appServerCommand,
          env,
          cwd: effectiveCwd,
          resumeSessionId: agentResumePromptPolicy.resumeSessionId,
          model: safeModel,
          reasoning: safeReasoning,
          serviceTier: safeServiceTier,
          sandbox: codexNeedsDangerFullAccessSandbox()
            ? 'danger-full-access'
            : 'workspace-write',
          writableRoots: extraAllowedDirs,
          startupConfigArgs: codexOpenDesignShellEnvironmentArgs(),
        });
      } else {
        const invocation = createCommandInvocation({
          command: agentLaunch.launchPath,
          args,
          env,
        });
        child = spawn(invocation.command, invocation.args, {
          env,
          stdio: [stdinMode, 'pipe', 'pipe'],
          cwd: effectiveCwd,
          shell: false,
          detached: process.platform !== 'win32',
          // Required when invocation wraps a Windows .cmd/.bat shim through
          // cmd.exe; without this, Node re-escapes the inner command line and
          // breaks paths containing spaces (issue #315).
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        });
      }
      lifecycle.mark('process_spawned');
      run.child = child;
      run.childPid = typeof child.pid === 'number' ? child.pid : null;
      run.processGroupId =
        !useCodexAppServer
        && process.platform !== 'win32'
        && typeof child.pid === 'number'
          ? child.pid
          : null;
      // Schedule release of the antigravity model lock once agy's
      // --log-file confirms the chosen model was propagated to the
      // backend (the upstream signal that settings.json was read).
      // The watcher's `false` return (timeout) deliberately does NOT
      // release — looper review at 263fd2fe7 flagged that releasing
      // on timeout reopens the slow-cold-start race: a >15s agy
      // startup that hadn't yet read settings.json would let run B
      // rewrite the file and run A would then read run B's model.
      // The exit handler is the canonical fallback that releases the
      // lock no matter what (crashed agy, fast exit, etc.) so the
      // queue can never starve permanently.
      if (
        antigravityModelLockRelease
        && antigravityConcreteModel
        && agentLogFilePath
      ) {
        const releaseOnce = (() => {
          let fired = false;
          return () => {
            if (fired) return;
            fired = true;
            antigravityModelLockRelease?.();
          };
        })();
        const watcherAbort = new AbortController();
        const { waitForAgyToReadModel } = await import(
          './runtimes/defs/antigravity.js'
        );
        void waitForAgyToReadModel(
          agentLogFilePath,
          antigravityConcreteModel,
          { abortSignal: watcherAbort.signal },
        )
          .then((found) => {
            // Only release on TRUE confirmation; a `false` return means
            // the watcher ran out of its polling window without seeing
            // the propagation line. We hold the lock until child exit
            // so a slow-cold-start agy can't be pre-empted by a
            // concurrent settings.json rewrite from run B.
            if (found) releaseOnce();
          })
          .catch(() => undefined);
        child.once('exit', () => {
          // Stop the watcher so its pending readFile / setTimeout
          // chain does not outlive the run and leak into subsequent
          // antigravity spawns (or test cases).
          watcherAbort.abort();
          releaseOnce();
        });
      }
      if (
        def.promptViaStdin &&
        child.stdin &&
        def.streamFormat !== 'pi-rpc' &&
        def.streamFormat !== 'dsh-profile-jsonl'
      ) {
        // EPIPE from a fast-exiting CLI (bad auth, missing model, exit on
        // launch) would otherwise surface as an unhandled stream error and
        // crash the daemon. Swallow it — the regular exit/close handlers
        // below already route the underlying failure to SSE via stderr.
        child.stdin.on('error', (err) => {
          // EPIPE = Unix broken-pipe when child closes its stdin read end
          // early. 'write EOF' (err.code 'EOF') = Windows equivalent of
          // the same condition via UV_EOF. Both mean the child exited before
          // reading stdin — the process exit/close handlers already route
          // the underlying failure to SSE via stderr, so swallow these here.
          if (err.code !== 'EPIPE' && err.code !== 'EOF' && err.message !== 'write EOF') {
            send(
              'error',
              createSseErrorPayload(
                'AGENT_EXECUTION_FAILED',
                `stdin: ${err.message}`,
              ),
            );
          }
        });
        writePromptToChildStdin = true;
      }
    } catch (err) {
      cleanupPromptFile();
      revokeToolToken('child_exit');
      unregisterChatAgentEventSink();
      send('error', createSseErrorPayload(
        err instanceof AmrWorkspaceScopeRequiredError
          ? err.code
          : 'AGENT_EXECUTION_FAILED',
        err instanceof AmrWorkspaceScopeRequiredError
          ? err.message
          : `spawn failed: ${err.message}`,
      ));
      finishStrategyAwarePhysicalRun('failed', 1, null);
      return;
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    // Reset the inactivity watchdog on every raw stdout byte so that
    // structured adapters that buffer partial lines (Codex item.completed,
    // pi-rpc session/prompt, ACP agent messages) and models that spend a
    // long time in non-streamed reasoning still keep the run alive.
    child.stdout.on('data', (chunk) => {
      childStdoutSeen = true;
      noteAgentActivity();
      agentStdoutTail = `${agentStdoutTail}${chunk}`.slice(-2000);
    });

    // ---- Memory: assistant-reply capture for LLM extraction --------------
    // Hand the extractor the guarded, rendered reply (`memoryReplyText`, fed
    // through `send()` from either the `agent` text_delta or the `stdout`
    // channel), NOT the child's raw stdout. For stream-json agents (Claude Code)
    // raw stdout is JSONL transport — system:init, stream_event thinking deltas,
    // hook_started/hook_response frames — none of which is the reply; mining it
    // produced empty extractions that, near-identical across a build's re-fires,
   // caused the same turn to be re-analyzed dozens of times.
    if (!nativePromptCore) child.on('close', () => {
     const userMsg = typeof message === 'string' ? message : '';
      // Forward the chat agent id so memory-llm.pickProvider can
      // constrain its auto-pick to the chat protocol's family — keeps
      // a Claude Code (anthropic) chat from triggering OpenAI/gpt-4o-
      // mini extraction in the background just because the user has
      // an OpenAI key parked in media-config.
      //
      // Normalize the run-scoped BYOK provider shape for the memory extractor.
      // The raw secret never enters the persisted run body; it is held only by
      // this run closure while the child is alive.
      const memoryChatProvider: {
        connectionId?: string;
        provider?: string;
        apiKey?: string;
        baseUrl?: string;
        apiVersion?: string;
        model?: string;
        requiresApiKey?: boolean;
      } | null = byokProvider
        ? {
            connectionId: chatBody.executionSelection?.kind === 'api' ? chatBody.executionSelection.connectionId : undefined,
            provider: (byokProvider as { protocol?: string }).protocol ?? undefined,
            apiKey: (byokProvider as { apiKey?: string }).apiKey,
            baseUrl: (byokProvider as { baseUrl?: string }).baseUrl,
            apiVersion: (byokProvider as { apiVersion?: string }).apiVersion,
            model: typeof safeModel === 'string' ? safeModel : undefined,
            requiresApiKey: (byokProvider as { requiresApiKey?: boolean }).requiresApiKey,
          }
        : null;
      const memoryOptions = {
        projectRoot: PROJECT_ROOT,
        chatAgentId: typeof agentId === 'string' ? agentId : null,
        chatModel: typeof safeModel === 'string' ? safeModel : null,
        // Forward the per-call BYOK provider snapshot so pickProvider()
        // can run "Same as chat" extraction against the user's actual
        // provider/endpoint/model instead of falling back to defaults.
        chatProvider: memoryChatProvider,
        // Scope the extractor's duplicate-turn de-dup to this conversation, so a
        // re-fired turn collapses but an identical (message, reply) in another
        // conversation is still examined.
        conversationId: run.conversationId ?? null,
      };
      void import('./memory-llm.js')
        .then(({ extractWithLLM, distillAnnotationsToMemory }) => {
          // Read the reply HERE, in the post-import microtask, not in the
          // synchronous close handler: the Claude stream flush is a later
          // 'close' listener, so deferring the read lets flush() emit the reply's
          // final buffered frame first and a reply that ends without a trailing
          // newline isn't truncated.
          const captured = memoryReplyText;
          const generalPass = extractWithLLM(
            RUNTIME_DATA_DIR,
            {
              userMessage: userMsg,
              assistantMessage: captured,
            },
            memoryOptions,
          );
          // Auto-distill any inline preview feedback (comments / highlights /
          // drawn marks) from this turn into durable feedback + rule memory.
          // This closes the "interaction → memory" loop automatically: the
          // agent no longer has to propose a rule and the user no longer has
          // to click Keep — a review turn that carried annotations mines
          // itself in the background and writes straight to the store.
          const annotationPass =
            safeCommentAttachments.length > 0
              ? distillAnnotationsToMemory(
                  RUNTIME_DATA_DIR,
                  {
                    annotations: safeCommentAttachments,
                    userMessage: userMsg,
                    assistantMessage: captured,
                  },
                  memoryOptions,
                )
              : Promise.resolve([]);
          return Promise.allSettled([generalPass, annotationPass]);
        })
        .catch((err) => console.warn('[memory-llm] background failed', err));
    });

    // Critique Theater branch (M0 dark launch, default disabled).
    // Only plain-stream adapters are routed through runOrchestrator in v1.
    // Adapters that emit structured wrappers (claude-stream-json,
    // qoder-stream-json, copilot-stream-json, json-event-stream,
    // acp-json-rpc, pi-rpc) fall
    // through to the legacy single-pass code path below with a one-time
    // stderr warning so the parser never sees wrapper bytes. Per-format
    // decoding into the orchestrator is a v2 concern.
    //
    // Use critiqueShouldRun (computed in the prompt builder) instead of
    // just the env var or the rollout resolver so the orchestrator gate
    // is in lockstep with the panel addendum. Media surfaces and runs
    // missing brand/skill context never get the panel prompt, so they
    // must also skip the orchestrator and fall through to legacy
    // generation; otherwise the parser waits for <CRITIQUE_RUN> tags
    // the model was never told to emit.
    if (critiqueShouldRun) {
      const adapterStreamFormat: string = def.streamFormat ?? 'plain';
      if (adapterStreamFormat !== 'plain') {
        if (!critiqueWarnedAdapters.has(adapterStreamFormat)) {
          critiqueWarnedAdapters.add(adapterStreamFormat);
          console.warn(`[critique] adapter format=${adapterStreamFormat} is not plain-stream; skipping orchestrator and falling through to legacy generation`);
        }
      } else {
        const critiqueRunId = run.id;
        // Per-run artifact directory keeps concurrent or sequential runs in the
        // same project from overwriting each other's transcript or final HTML.
        // Spec: artifacts/<projectId>/<runId>/transcript.ndjson(.gz).
        const critiqueProjectKey = typeof projectId === 'string' && projectId ? projectId : critiqueRunId;
        const critiqueArtifactDir = path.join(ARTIFACTS_DIR, critiqueProjectKey, critiqueRunId);
        const stdoutIterable = (async function* () {
          for await (const chunk of child.stdout) yield String(chunk);
        })();
        // Forward each CritiqueSseEvent on its own contract-defined channel
        // (critique.run_started, critique.ship, critique.failed, ...) rather
        // than wrapping the frame inside the legacy 'agent' channel. Clients
        // that subscribe to the new event names see them directly with the
        // contract payload as event.data.
        //
        // Critique events go to TWO sinks (codex P1 on PR #1338):
        //
        //   1. `design.runs.emit(...)` via `send(...)`, which fans out on
        //      `/api/runs/:runId/events`. Existing transport, unchanged.
        //   2. The per-project event-sinks map, which fans out on
        //      `/api/projects/:projectId/events`. This is the transport the
        //      web `CritiqueTheaterMount` actually subscribes to (the mount
        //      is project-scoped, not run-scoped, because it lives at the
        //      project workspace level and follows the user across runs).
        //      Without this second sink the mount sees no frames in
        //      production and only the e2e tests' stubbed routes deliver
        //      anything to the reducer.
        //
        // The project-events route emits via `sse.send(payload.type,
        // payload)`, so we pack the SSE channel name onto `payload.type`
        // and let the sink push the right channel name. The web's
        // `sseToPanelEvent` overwrites `type` from the channel name on the
        // way back into a PanelEvent, so this round-trip stays correct.
        const critiqueProjectIdForBus =
          typeof projectId === 'string' && projectId ? projectId : null;
        const critiqueBus = {
          emit: (e) => {
            // Two transports for every critique event: the run-scoped
            // SSE send back to the originating chat run, plus the
            // project-scoped fan-out so the Theater mount (subscribed
            // to /api/projects/:id/events) sees it too. Route the
            // project fan-out through emitProjectEvent so empty-sink
            // cleanup and any future broadcast policy (rate limiting,
            // schema validation, telemetry) apply uniformly across
            // every project emitter (PerishCode P3 on PR #1338).
            send(e.event, e.data);
            if (critiqueProjectIdForBus) {
              emitProjectEvent(critiqueProjectIdForBus, { ...e.data, type: e.event });
            }
          },
        };

        // Register this run with the in-process registry so the interrupt
        // endpoint can cascade an AbortController to the orchestrator. The
        // register call must run BEFORE runOrchestrator is invoked, so a
        // request that arrives between spawn and orchestrator-start cannot
        // miss a runId that already has a live child process.
        const critiqueAbort = new AbortController();
        critiqueRunRegistry.register({
          runId: critiqueRunId,
          projectId: critiqueProjectKey,
          abort: critiqueAbort,
          startedAt: Date.now(),
        });

        // Stderr forwarding and child.on('error') must be wired BEFORE the
        // orchestrator awaits stdout. Otherwise a CLI that floods stderr can
        // fill the OS pipe and deadlock the run until the total timeout, and
        // an early child error fired before the orchestrator returns has no
        // listener. Both registrations are idempotent and the run lifecycle
        // is owned solely by the orchestrator's awaited result below.
        child.stderr.on('data', (chunk) => {
          noteAgentActivity();
          emitVisibleAgentStderr(chunk);
        });
        child.on('error', (err) => {
          flushVisibleAgentStderr();
          send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED', err.message));
        });

        // Wrap the child's close event so the orchestrator can race child
        // exit against parser completion, abort, and timeouts in one awaited
        // flow. Without this the orchestrator can't tell a non-zero exit
        // apart from a clean ship and may misclassify failures.
        const childExitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          child.once('close', (code, signal) => {
            flushVisibleAgentStderr();
            resolve({ code, signal });
          });
        });
        try {
          const orchestratorResult = await runOrchestrator({
            runId: critiqueRunId,
            projectId: typeof projectId === 'string' ? projectId : '',
            conversationId: typeof conversationId === 'string' ? conversationId : null,
            artifactId: critiqueRunId,
            artifactDir: critiqueArtifactDir,
            adapter: typeof agentId === 'string' ? agentId : 'unknown',
            skill: typeof effectiveRunSkillId === 'string' && effectiveRunSkillId
              ? effectiveRunSkillId
              : undefined,
            cfg: critiqueCfg,
            db,
            bus: critiqueBus,
            stdout: stdoutIterable,
            child,
            childExitPromise,
            signal: critiqueAbort.signal,
          });
          // Map the critique terminal status to the chat run lifecycle.
          // 'shipped' and 'below_threshold' both ran to a ship decision and
          // finalize as 'succeeded'; every other status (timed_out,
          // interrupted, degraded, failed, legacy) is a failure path so the
          // run reflects the real outcome instead of a misleading success.
          const succeeded = orchestratorResult.status === 'shipped'
            || orchestratorResult.status === 'below_threshold';
          if (run.cancelRequested) {
            finishStrategyAwarePhysicalRun('canceled', 1, null);
          } else if (succeeded) {
            finishRun(await validateDevelopmentCompletion(), 0, null);
          } else {
            finishStrategyAwarePhysicalRun('failed', 1, null);
          }
        } catch (err) {
          flushVisibleAgentStderr();
          send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED', err instanceof Error ? err.message : String(err)));
          finishStrategyAwarePhysicalRun('failed', 1, null);
        } finally {
          critiqueRunRegistry.unregister(critiqueProjectKey, critiqueRunId);
        }
        return;
      }
    }

    // Structured streams (Claude Code) go through a line-delimited JSON
    // parser that turns stream_event objects into UI-friendly events. For
    // plain streams (most other CLIs) we forward raw chunks unchanged so
    // the browser can append them to the assistant's text buffer.
    let agentStreamError = null;
    let openCodeSizeErrorRecovered = false;
    // Preserve whether a latched error predates a later cancel request. The
    // close handler runs after cancel() has already flipped cancelRequested,
    // so consulting only the current flag loses the ordering of those events.
    let agentStreamErrorObservedBeforeCancellation = false;
    let acpFatalErrorObservedBeforeCancellation = false;
    run.runtimeFailureObservedBeforeCancellation = false;
    // Holds buffered plain-text stdout chunks for agents (currently
    // antigravity) where we need to inspect the full output at close
    // time before deciding whether to forward it. The auth-prompt guard
    // in the close handler suppresses the buffer when the output is an
    // OAuth prompt; otherwise the flush below sends the chunks in order.
    const plaintextStdoutBuffer: BufferedStdoutChunk[] = [];
    // Arrival time of the first buffered plain-text stdout chunk
    // (antigravity). First-token timing is stamped from this value only
    // when the buffer is actually flushed to the client at close time. If
    // the auth-prompt guard suppresses the buffer (the OAuth login URL is
    // printed to stdout), no token ever reaches the user, so TTFT must not
    // be recorded for that failure mode. See PR #3412.
    let firstBufferedStdoutAt: number | null = null;
    // Tracks whether any stream the run is using actually emitted user-
    // visible content or a deliverable. Only the streams routed through
    // `sendAgentEvent` contribute to this flag; ACP sessions and plain stdout
    // streams are covered by their own success/failure paths and the
    // empty-output guard below skips them via `trackingSubstantiveOutput`.
    let agentProducedOutput = false;
    let trackingSubstantiveOutput = false;
    // Event types that count as "the agent actually produced a response or a
    // deliverable." Lifecycle markers (`status`), meter readings (`usage`),
    // reasoning deltas, and tool activity deliberately do NOT count: a run can
    // think/read/call tools and still terminate before returning text/artifacts
    // to the user. Treat that as empty output instead of a silent success
    // (issues #691, #4814).
    const SUBSTANTIVE_AGENT_EVENT_TYPES = new Set([
      'text_delta',
      'artifact',
    ]);
    // First-token timing must reflect when the user actually starts seeing
    // model output, so only token-producing events qualify. `tool_use` is
    // deliberately excluded: a run that opens with a Read/Glob/MCP call would
    // otherwise stamp `firstTokenAt` before any `text_delta` streamed,
    // making `time_to_first_token_ms` / `spawn_to_first_token_ms` under-report
    // TTFT for tool-first runs. `thinking_delta` stays in because it is the
    // first visible model activity the user perceives.
    const FIRST_TOKEN_AGENT_EVENT_TYPES = new Set([
      'text_delta',
      'thinking_delta',
    ]);
    const noteFirstTokenAt = (timestamp = Date.now()) => {
      if (run.analyticsTelemetry?.firstTokenAt) return;
      lifecycle.mark('first_token', timestamp);
      lifecycle.mark('first_visible_output', timestamp);
    };
    // Subsegment markers inside `processSpawnedAt -> firstTokenAt` (#3408 §4).
    // `cliReadyAt` is the first well-formed adapter output and is stamped for
    // every runtime family from its own decode choke point: first JSONL line
    // (claude-stream-json), first decoded stream event (json-event-stream /
    // qoder / pi-rpc), first non-empty stdout chunk (plain), or first ACP
    // JSON-RPC message (acp-json-rpc). `sessionInitDoneAt` is only observable
    // for ACP (the resume/`session/new` ack); for stream/plain families that
    // gap is folded into `spawn_to_first_token_remainder_ms` rather than
    // anchored to a fabricated marker. Both are first-write-wins like
    // `firstTokenAt` so a later chunk cannot move an already-stamped boundary.
    const noteCliReadyAt = (timestamp = Date.now()) => {
      if (run.analyticsTelemetry?.cliReadyAt) return;
      run.analyticsTelemetry = {
        ...(run.analyticsTelemetry ?? {}),
        cliReadyAt: timestamp,
      };
    };
    const noteSessionInitDoneAt = (timestamp = Date.now()) => {
      if (run.analyticsTelemetry?.sessionInitDoneAt) return;
      run.analyticsTelemetry = {
        ...(run.analyticsTelemetry ?? {}),
        sessionInitDoneAt: timestamp,
      };
    };
    const noteFirstTokenFromAgentEvent = (ev) => {
      if (ev?.type && FIRST_TOKEN_AGENT_EVENT_TYPES.has(ev.type)) {
        noteFirstTokenAt();
      }
    };

    // Per-run role-marker guard for non-Claude structured streams (#3247).
    // Claude has its own per-message guards in claude-stream.ts.
    const runGuard = createRoleMarkerGuard('run');
    let runWarned = false;
    const visibleStdoutControlStripper = new TerminalControlSequenceStripper();
    // Strip on every Run, announce on the Runs that asked for a title. The
    // directive lives in the agent's own session history, so a resumed CLI can
    // repeat the marker on a later turn that never requested one — gating the
    // stripper on the request is what let `<od-title>` reach the chat.
    const titleMarkerStripper = createAgentTitleMarkerStripper({
      enabled: true,
      emitTitle: titleGenerationRequested
        ? (title) => send('agent', { type: 'conversation_title', title })
        : () => {},
    });

    function flushAgentTitleMarkerBuffer() {
      const visible = titleMarkerStripper.flush();
      if (visible) emitGuardedTextDelta(visible);
    }

    function guardTextDelta(delta) {
      return runGuard.feedText(delta);
    }

    // Shared helper for emitting guarded text deltas across all agent
    // stream handlers (sendAgentEvent, copilot, ACP).
    function emitGuardedTextDelta(delta: string) {
      const safe = guardTextDelta(delta);
      if (safe.length > 0) {
        noteFirstOutputEvent({ type: 'text_delta' });
        send('agent', { type: 'text_delta', delta: safe });
      }
      if (runGuard.contaminated && !runWarned) {
        runWarned = true;
        const warn = runGuard.warningEvent();
        if (warn) {
          send('agent', warn);
          abortForRoleMarker(warn.marker);
        }
      }
    }

    function emitTitleFilteredGuardedTextDelta(delta: string) {
      const visibleDelta = titleMarkerStripper.strip(delta);
      if (!visibleDelta) return false;
      emitGuardedTextDelta(visibleDelta);
      return true;
    }

    // Detection-only is necessary but not sufficient: by the time we see
    // the role marker the model has already burned tokens, and the
    // subprocess will keep generating downstream tokens (including
    // `tool_use` blocks built on the fabricated context) until it exits
    // on its own. We terminate the child immediately so:
    //   1. Token billing stops at the detection point, not at the
    //      model's natural completion of the contaminated response.
    //   2. `tool_use` content blocks emitted AFTER the marker cannot
    //      reach the daemon's tool-call dispatcher. Blocks emitted
    //      BEFORE the marker have already been dispatched; this guard
    //      can't help with those — they're a separate hardening.
    //   3. The UI distinguishes "completed" from "killed by safety
    //      guard" through a structured SSE error rather than seeing a
    //      `fabricated_role_marker` warning followed by an eventual
    //      normal turn-end.
    // Idempotent — multiple guard paths (per-message Claude, run-scoped
    // non-Claude, plain stdout) can all call it.
    let roleMarkerAbortFired = false;
    function abortForRoleMarker(marker: string) {
      if (roleMarkerAbortFired) return;
      roleMarkerAbortFired = true;
      send(
        'error',
        createSseErrorPayload(
          'ROLE_MARKER_HALLUCINATION',
          `Run terminated: model emitted fabricated role marker (\`${marker}\`). ` +
            'No further tokens or tool calls accepted from this turn. ' +
            'See https://github.com/nexu-io/open-design/issues/3247.',
          { retryable: true },
        ),
      );
      // ACP sessions (Hermes, Kimi, Devin, Kiro, etc.) need explicit
      // abort because their I/O is multiplexed and they won't
      // necessarily exit on child SIGTERM alone.
      if (acpSession?.abort) {
        try {
          acpSession.abort();
        } catch {
          // ignore — best-effort
        }
      }
      if (child && !child.killed) design.runs.signalChild(run, 'SIGTERM');
      scheduleForcedChildShutdown();
    }

    // Per-run tool-loop guard. Agents sometimes fixate on a failing tool call
    // and grind through dozens of identical attempts (e.g. re-running an Edit
    // whose `old_string` never matches, or a shell assertion against an element
    // that does not exist). Unlike the BYOK proxy path — bounded by
    // MAX_BYOK_TOOL_LOOPS — the autonomous chat agents had no such bound. This
    // guard observes the normalized tool_use/tool_result events EVERY agent
    // path emits, so one instance covers Claude, Codex/OpenCode, Copilot, ACP,
    // … It emits a one-shot `tool_loop` warning, then (in halt mode) terminates
    // the run at a hard ceiling. Mode via OD_TOOL_LOOP_GUARD (halt|warn|off).
    const toolLoopGuard = createToolLoopGuard({ mode: resolveToolLoopMode() });
    let toolLoopAbortFired = false;

    // Idempotent — both agent-event paths (sendAgentEvent, the Claude
    // stream-json callback) can route a halt verdict here.
    function abortForToolLoop(verdict: ToolLoopVerdict) {
      if (toolLoopAbortFired) return;
      toolLoopAbortFired = true;
      send(
        'error',
        createSseErrorPayload(
          'TOOL_LOOP_DETECTED',
          `Run terminated: the agent repeated a failing ${verdict.toolName} call ` +
            `${verdict.count}× without progress (\`${verdict.signature}\`). Re-check the ` +
            'actual target — the file, the element, the command — before retrying ' +
            'instead of resubmitting the same turn.',
          { retryable: true },
        ),
      );
      if (acpSession?.abort) {
        try {
          acpSession.abort();
        } catch {
          // ignore — best-effort
        }
      }
      // Route through signalChild (not a bare child.kill) so the halt escalates
      // to the whole process group when one exists, matching abortForRoleMarker,
      // cancel, and the inactivity watchdog. A bare child.kill leaves Bash/build
      // grandchildren alive to keep mutating the workspace until the forced
      // shutdown fires — exactly the loop class this guard is meant to stop.
      if (child && !child.killed) design.runs.signalChild(run, 'SIGTERM');
      scheduleForcedChildShutdown();
    }

    let outputContainmentAbortFired = false;
    function abortForProjectOutputContainment(violation: {
      requestedPath: string;
      resolvedPath: string;
    }) {
      if (outputContainmentAbortFired) return;
      outputContainmentAbortFired = true;
      projectOutputAbortErrorCode = PROJECT_OUTPUT_CONTAINMENT_VIOLATION;
      freezeProgressClock();
      clearInactivityWatchdog();
      clearFirstOutputWatchdog();
      send(
        'error',
        createSseErrorPayload(
          PROJECT_OUTPUT_CONTAINMENT_VIOLATION,
          `Run terminated: deliverable path \`${violation.requestedPath}\` is outside ` +
            'the managed task repository root. Write project outputs directly in ' +
            'the task repository root or one of its subdirectories.',
          { retryable: true },
        ),
      );
      if (acpSession?.abort) {
        try {
          acpSession.abort();
        } catch {
          // ignore — best-effort
        }
      }
      if (child && !child.killed) design.runs.signalChild(run, 'SIGTERM');
      scheduleForcedChildShutdown();
    }

    // Feed a normalized agent event into the loop guard and act on a verdict.
    // Safe to call for every event; non-tool events are ignored. Emit the
    // `tool_loop` warning to the UI/CLI, and on a halt verdict tear the run
    // down so it cannot keep grinding.
    function observeToolEventForLoop(ev: any) {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'tool_use' && typeof ev.id === 'string') {
        toolLoopGuard.observeToolUse(ev.id, typeof ev.name === 'string' ? ev.name : 'tool', ev.input);
        return;
      }
      if (ev.type === 'tool_result' && typeof ev.toolUseId === 'string') {
        const verdict = toolLoopGuard.observeToolResult(
          ev.toolUseId,
          Boolean(ev.isError),
          typeof ev.content === 'string' ? ev.content : '',
        );
        if (verdict) {
          send('agent', verdict);
          if (verdict.action === 'halt') abortForToolLoop(verdict);
        }
      }
    }

    // Single choke point for emitting an agent event to the client. EVERY
    // stream handler (sendAgentEvent, the Claude callback, Copilot, ACP, …)
    // emits through here, never via a bare send('agent', …), so the tool-loop
    // guard sees every runtime's tool activity and no handler can drift out of
    // coverage. observe runs AFTER the send so a `tool_loop` warning/halt
    // follows the result that triggered it in the stream. (PR #3375 review:
    // Copilot and ACP bypassed the guard by calling send('agent', …) directly.)
    function emitAgentEvent(ev: any) {
      if (projectOutputAbortErrorCode) return;
      const containmentViolation = projectOutputContainmentRoot
        ? findProjectOutputContainmentViolation(
            ev,
            projectOutputContainmentRoot,
            effectiveCwd,
            [...writableDirs, ...(projectGitRuntimeRoot ? [projectGitRuntimeRoot] : [])],
          )
        : null;
      if (containmentViolation) {
        abortForProjectOutputContainment(containmentViolation);
        return;
      }
      // Fold work-completeness signals (TodoWrite snapshot / truncation) off the
      // stream BEFORE the send, so run.lastTodoSnapshot / run.truncatedMidTurn are
      // set by the time finish() derives run.endedWithUnfinishedWork (#1247/#1060).
      captureRunWorkCompletenessSignals(run, ev);
      noteFirstOutputEvent(ev);
      send('agent', ev);
      observeToolEventForLoop(ev);
      if (ev?.type === 'tool_result' && projectOutputContainmentRoot && projectRecord) {
        // The project file API stages its own writes; this covers tools that
        // create deliverables directly in the managed output directory.
        void stageProjectGitWorktreeOutput(
          PROJECTS_DIR,
          projectRecord.id,
          projectRecord.metadata,
        );
      }
    }

    const sendAgentEvent = (ev) => {
      if (ev?.type === 'error') {
        // Cancellation is the terminal user intent. Some CLIs flush a final
        // error record while reacting to SIGTERM; treating that late frame as
        // a run failure races the cancel route and can make it return failed.
        if (run.cancelRequested) return;
        if (agentStreamError) return;
        flushVisibleAgentStderr();
        const failureText = [
          String(ev.message || 'Agent stream error'),
          typeof ev.raw === 'string' ? ev.raw : '',
          agentStdoutTail,
          agentStderrTail,
        ].join('\n');
        agentStreamError = rewriteKnownAgentStreamError(
          agentId,
          String(ev.message || 'Agent stream error'),
          failureText,
        );
        agentStreamErrorObservedBeforeCancellation = true;
        run.runtimeFailureObservedBeforeCancellation = true;
        clearInactivityWatchdog();
        const authFailure = classifyAgentAuthFailure(agentId, failureText);
        if (authFailure?.status === 'missing') {
          send('error', createSseErrorPayload(
            'AGENT_AUTH_REQUIRED',
            authFailure.message ?? cursorAuthGuidance(),
            { retryable: true },
          ));
          return;
        }
        // Recover the specific model-service failure class (auth / quota /
        // upstream) for agents without a tailored probe (Claude Code, codex,
        // …), so the chat shows an accurate reason instead of the generic
        // execution-failed bucket.
        const serviceCode = classifyAgentServiceFailure(failureText);
        if (serviceCode) {
          send('error', createSseErrorPayload(serviceCode, agentStreamError, {
            details: ev.raw ? { raw: ev.raw } : undefined,
            retryable: true,
          }));
          return;
        }
        send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED', agentStreamError, {
          details: ev.raw ? { raw: ev.raw } : undefined,
        }));
        return;
      }
      // First well-formed decoded stream event = CLI ready for the
      // json-event-stream / qoder / pi-rpc families (#3408 §4 marker).
      noteCliReadyAt();
      // Capture-style resume: codex reports its own thread id on the
      // `thread.started` status event. Persist the most recent non-empty id we
      // see so the create-turn store (and the resumable-failure store) use the
      // CLI's real session handle, not the unused daemon-minted `newSessionId`.
      if (
        agentCapturesSessionId &&
        ev?.type === 'status' &&
        typeof ev.sessionId === 'string' &&
        ev.sessionId.length > 0 &&
        ev.sessionId !== capturedSessionId
      ) {
        capturedSessionId = ev.sessionId;
        run.nativeSessionRecovery = markNativeSessionCaptured({
          previous: run.nativeSessionRecovery,
          agentId: def.id,
          sessionId: capturedSessionId,
          resumed: agentResumeCtx.isResuming,
        });
        publishNativeSessionRecoveryMetadata();
      }
      lastAgentEventPhase = summarizeAgentEventForInactivity(ev);
      noteAgentActivity();
      // Role-marker guard for qoder / json-event-stream / pi-rpc (#3247).
      if (ev?.type === 'text_delta' && typeof ev.delta === 'string') {
        if (emitTitleFilteredGuardedTextDelta(ev.delta)) {
          noteFirstTokenAt();
          agentProducedOutput = true;
        }
        return;
      }
      noteFirstTokenFromAgentEvent(ev);
      if (ev?.type && SUBSTANTIVE_AGENT_EVENT_TYPES.has(ev.type)) {
        agentProducedOutput = true;
      }
      emitAgentEvent(ev);
    };
    const parseBufferedAntigravityGeminiJsonEventStream = () => {
      if (
        def.id !== 'antigravity' ||
        plaintextStdoutBuffer.length === 0
      ) {
        return false;
      }
      const bufferedStdout = plaintextStdoutBuffer.map((chunk) => chunk.text).join('');
      if (!looksLikeGeminiJsonEventStream(bufferedStdout)) return false;
      trackingSubstantiveOutput = true;
      const firstTokenAt = bufferedAntigravityGeminiFirstTokenAt(plaintextStdoutBuffer);
      if (firstTokenAt !== null) noteFirstTokenAt(firstTokenAt);
      const handler = createJsonEventStreamHandler('gemini', sendAgentEvent);
      handler.feed(bufferedStdout);
      handler.flush();
      plaintextStdoutBuffer.length = 0;
      return true;
    };
    const publishRuntimeChildEvidenceCoverage = (coverage) => {
      if (!strategyTaskAtStart || !coverage) return;
      sendAgentEvent({
        type: 'diagnostic',
        name: 'child_evidence_coverage_v1',
        coverage,
      });
    };

    if (def.streamFormat === 'claude-stream-json') {
      const claude = createClaudeStreamHandler((ev) => {
        // First parsed claude-stream-json event = CLI ready (#3408 §4); the
        // init/system line arrives well before the model's first token.
        noteCliReadyAt();
        if (ev?.type === 'error') {
          // Claude commonly reports its SIGTERM shutdown as an assistant or
          // result error frame. Once cancellation has been requested, that
          // frame is shutdown noise rather than a new user-visible failure.
          if (run.cancelRequested) return;
          if (agentStreamError) return;
          // Hold back a resume-failure error so the close handler's transparent
          // reseed stays invisible. An is_error result frame on a dead --resume
          // now surfaces here as a stream error; the resume-target-missing
          // block in the close handler clears the stale handle and re-runs the
          // turn fresh, so forwarding this error would flash an execution
          // failure a beat before the invisible recovery. Mirrors the ACP
          // resume_failed suppression below; the close handler stays the sole
          // authority on how a resume failure ends.
          if (
            (runtimeResumesSessionById(def) || def.resumesSessionViaAcpLoad === true) &&
            !run.resumeAutoReseeded &&
            resolveAgentResumeFailurePolicy({
              agentId: def.id,
              stderr: agentStderrTail,
              stdout: agentStdoutTail,
              isResuming: agentResumePromptPolicy.skipTranscript,
              resumeSessionId: agentResumePromptPolicy.resumeSessionId,
            }).resumeFailed
          ) {
            design.runs.emit(run, 'diagnostic', {
              type: 'agent_resume_failed_suppressed',
              agent_id: def.id,
              reason: 'resume_failed',
              previous_session_id: agentResumePromptPolicy.resumeSessionId ?? null,
            });
            return;
          }
          flushVisibleAgentStderr();
          const message = String((ev as any).message || 'Claude Code stream error');
          const failureText = [
            message,
            typeof (ev as any).code === 'string' ? (ev as any).code : '',
            agentStdoutTail,
            agentStderrTail,
          ].join('\n');
          clearInactivityWatchdog();
          // A parsed terminal Claude result has stronger provenance than text
          // sniffing across the combined stdout/stderr tail. In particular,
          // Claude can log `apiKeySource: none` alongside an upstream
          // `Prompt is too long` result; letting the broad auth diagnostic see
          // that tail first sends users to /login instead of reducing context.
          // Only accept the stable code emitted by claude-stream for this
          // terminal result shape; other Claude errors keep the existing
          // diagnostic/service fallback behavior.
          const structuredCode =
            (ev as any).terminal === true &&
            (ev as any).code === 'AGENT_PROMPT_TOO_LARGE'
              ? 'AGENT_PROMPT_TOO_LARGE'
              : null;
          // Claude surfaces a connection drop / reset as an in-stream `error`
          // frame (assistant `error:"unknown"` + the raw SDK string), which
          // would otherwise reach the UI verbatim as a non-retryable
          // AGENT_EXECUTION_FAILED. Run the same per-agent diagnostic used at
          // child-exit so this path emits the specific class
          // (AGENT_CONNECTION_DROPPED) — retryable, with copy the web can
          // localize and triage can count by code.
          const diagnostic = structuredCode
            ? null
            : diagnoseClaudeCliFailure({
                agentId: def.id,
                exitCode: 1,
                stderrTail: agentStderrTail,
                stdoutTail: failureText,
                env: spawnedAgentEnv,
                resolvedBin: agentLaunch.selectedPath,
              });
          const serviceCode = structuredCode
            ? null
            : classifyAgentServiceFailure(failureText);
          agentStreamError = structuredCode
            ? message
            : diagnostic?.message
              ?? rewriteKnownAgentStreamError(agentId, message, failureText);
          agentStreamErrorObservedBeforeCancellation = true;
          run.runtimeFailureObservedBeforeCancellation = true;
          send('error', createSseErrorPayload(
            structuredCode ?? diagnostic?.code ?? serviceCode ?? 'AGENT_EXECUTION_FAILED',
            agentStreamError,
            {
              retryable: structuredCode
                ? false
                : diagnostic?.retryable
                  ?? (serviceCode === 'AGENT_AUTH_REQUIRED' || serviceCode === 'RATE_LIMITED'),
              ...(diagnostic ? { details: { detail: diagnostic.detail } } : {}),
            },
          ));
          return;
        }
        lastAgentEventPhase = summarizeAgentEventForInactivity(ev);
        noteAgentActivity();
        if (ev?.type === 'text_delta' && typeof ev.delta === 'string') {
          const visibleDelta = titleMarkerStripper.strip(ev.delta);
          if (visibleDelta) {
            noteFirstTokenAt();
            emitAgentEvent({ ...ev, delta: visibleDelta });
          }
          return;
        }
        noteFirstTokenFromAgentEvent(ev);
        emitAgentEvent(ev);
        // Claude uses per-message guards (claude-stream.ts) rather than the
        // run-scoped guard above, so its `fabricated_role_marker` events
        // surface here directly from the stream handler, not via
        // emitGuardedTextDelta. Same abort semantics apply.
        if (ev && (ev as any).type === 'fabricated_role_marker') {
          const m = (ev as any).marker;
          abortForRoleMarker(typeof m === 'string' ? m : 'role marker');
        }
        // Stream-json input mode keeps the child's stdin open across the
        // turn so the daemon can stream further user messages mid-turn. The
        // child has no other way to know the turn is over, though — without
        // an EOF it sits idle until the inactivity watchdog kills it.
        // Bookkeeping here closes stdin on a clean terminal turn:
        //   - turn_end (per-turn synthesized from `stop_reason`): fire on
        //     `end_turn` etc. but NOT on `tool_use` — that stop reason
        //     means the model paused mid-tool, not "turn complete".
        //   - usage (session result at EOF in single-shot mode).
        try {
          applyClaudeStreamJsonRunBookkeeping(run, ev);
        } catch {}
      }, {
        suppressHtmlArtifactsAfterFileWrite: def.id === 'claude',
        ...(observeClaudeNativeChildBehavior
          ? {
              suppressForwardedSubagentEvents: true,
              onChildRuntimeFact: (fact) => sendAgentEvent({
                type: 'diagnostic',
                name: 'claude_child_runtime_fact',
                ...fact,
              }),
              onChildToolRuntimeFact: (fact) => sendAgentEvent({
                type: 'diagnostic',
                name: 'claude_child_tool_runtime_fact',
                ...fact,
              }),
            }
          : {}),
        ...(nativeBuildPackageBindings.length > 0
          ? {
              nativeBuildPackageBindings: nativeBuildPackageBindingMap(
                nativeBuildPackageBindings,
              ),
            }
          : {}),
      });
      child.stdout.on('data', (chunk) => claude.feed(chunk));
      child.on('close', (code, signal) => {
        claude.flush();
        claude.finishOpenChildEvidence(
          run.cancelRequested
            ? 'canceled'
            : run.terminalTrigger === 'first_output_deadline'
              || run.terminalTrigger === 'inactivity_watchdog'
              ? 'timeout'
              : code === 0 && signal === null && !agentStreamError
                ? 'complete'
                : 'stream_incomplete',
        );
        publishRuntimeChildEvidenceCoverage(claude.childEvidenceCoverage());
      });
    } else if (def.streamFormat === 'qoder-stream-json') {
      trackingSubstantiveOutput = true;
      const qoder = createQoderStreamHandler(sendAgentEvent);
      child.stdout.on('data', (chunk) => qoder.feed(chunk));
      child.on('close', () => qoder.flush());
    } else if (def.streamFormat === 'copilot-stream-json') {
      const copilot = createCopilotStreamHandler((ev) => {
        lastAgentEventPhase = summarizeAgentEventForInactivity(ev);
        noteAgentActivity();
        if (ev?.type === 'text_delta' && typeof ev.delta === 'string') {
          if (emitTitleFilteredGuardedTextDelta(ev.delta)) {
            noteFirstTokenAt();
          }
          return;
        }
        noteFirstTokenFromAgentEvent(ev);
        emitAgentEvent(ev);
      }, {
        onChildRuntimeFact: (fact) => sendAgentEvent({
          type: 'diagnostic',
          name: 'claude_child_runtime_fact',
          ...fact,
        }),
      });
      child.stdout.on('data', (chunk) => copilot.feed(chunk));
      child.on('close', () => copilot.flush());
    } else if (def.streamFormat === 'pi-rpc') {
      // Route through sendAgentEvent so that pi-rpc's error events
      // (extension_error, auto_retry_end with success=false, and the
      // message_update error delta) set agentStreamError and flip the
      // run to `failed` on close — same path as qoder-stream-json and
      // json-event-stream after issue #691. Also enables the
      // substantive-output guard (agentProducedOutput) so a pi run
      // that exits 0 without producing visible content is caught.
      //
      // attachPiRpcSession invokes its send callback with the two-arg
      // channel/payload shape: send('agent', payload) for normal events
      // and send('error', {message}) from fail(). sendAgentEvent
      // expects a single event object, so we adapt at the call site:
      //   - 'agent' channel → relay payload through sendAgentEvent
      //   - 'error' channel → route through the daemon's error path
      //     (createSseErrorPayload + send SSE + set agentStreamError)
      trackingSubstantiveOutput = true;
      acpSession = attachPiRpcSession({
        child,
        prompt: composed,
        cwd: effectiveCwd,
        model: safeModel,
        parentSession: agentResumePromptPolicy.resumeSessionId
          ? agentResumePromptPolicy.resumeSessionId
          : undefined,
        send: (channel, payload) => {
          if (channel === 'agent') {
            sendAgentEvent(payload);
          } else if (channel === 'error') {
            if (run.cancelRequested) return;
            if (agentStreamError) return;
            flushVisibleAgentStderr();
            agentStreamError = String(payload?.message || 'Pi session error');
            agentStreamErrorObservedBeforeCancellation = true;
            acpFatalErrorObservedBeforeCancellation = true;
            run.runtimeFailureObservedBeforeCancellation = true;
            const piErrorCode = typeof payload?.code === 'string' ? payload.code : null;
            if (piErrorCode) {
              run.errorCode = piErrorCode;
            }
            if (piErrorCode === 'PI_PARENT_SESSION_FAILED' && run.conversationId) {
              clearAgentSession(db, run.conversationId, def.id);
            }
            clearInactivityWatchdog();
            send('error', createSseErrorPayload(
              'AGENT_EXECUTION_FAILED',
              agentStreamError,
              { retryable: false },
            ));
          } else {
            noteAgentActivity();
            send(channel, payload);
          }
        },
        imagePaths: def.supportsImagePaths ? promptImagePaths : [],
        uploadRoot: odNextTaskInputSnapshot?.projectionDir ?? UPLOAD_DIR,
      });
    } else if (def.streamFormat === 'acp-json-rpc') {
      const acpStageTimeoutMs = resolveAcpStageTimeoutMs(def.inactivityTimeoutMs);
      acpSession = attachAcpSession({
        child,
        prompt: composed,
        cwd: effectiveCwd,
        model: safeModel,
        requireSelectedModel: def.id === 'kimi' || def.id === 'trae-cli',
        imagePaths: def.supportsImagePaths ? acpPromptImagePaths : [],
        resourcePaths: odNextTaskInputSnapshot?.attachmentPaths ?? [],
        mcpServers,
        envFormat: def.acpMcpEnvFormat ?? 'array',
        // Lets the session withhold stdio MCP servers from agent builds that
        // reject them (Kimi 0.37.0+). Unset for every other runtime, which
        // leaves their `session/new` payload exactly as it is today.
        stdioMcpRemovedInVersion: def.acpStdioMcpRemovedInVersion ?? null,
        executionProfile,
        completePromptOnTurnEnd: def.acpTurnEndCompletesPrompt === true,
        ...(def.id === 'amr' ? { modelUnavailableErrorCode: 'AMR_MODEL_UNAVAILABLE' } : {}),
        // Resume the prior upstream session (drives `session/load`) when the
        // resume-identity guard says it is safe; otherwise a fresh session/new.
        ...(def.resumesSessionViaAcpLoad === true && agentResumePromptPolicy.resumeSessionId
          ? { resumeSessionId: agentResumePromptPolicy.resumeSessionId }
          : {}),
        onCliReady: () => noteCliReadyAt(),
        onSessionInit: () => noteSessionInitDoneAt(),
        onPromptComplete: () => clearFirstOutputWatchdog(),
        send: (event, data, meta) => {
          if (event === 'error') {
            clearFirstOutputWatchdog();
            if (run.cancelRequested) return;
            acpFatalErrorObservedBeforeCancellation = true;
            run.runtimeFailureObservedBeforeCancellation = true;
          }
          if (event === 'agent') {
            lastAgentEventPhase = summarizeAgentEventForInactivity(data);
            if (
              data?.type === 'status' &&
              data.label === 'waiting_for_first_output'
            ) {
              armFirstOutputWatchdog();
            } else if (data?.type !== 'text_delta') {
              // Raw ACP text may be entirely consumed by title-marker or role
              // filtering. Only the guarded non-empty emission below counts
              // as substantive first output.
              noteFirstOutputEvent(data);
            }
          }
          // Only bytes the agent produced advance the progress clock. The ACP
          // bridge's `hostSynthesized` pairs are the daemon closing tools the
          // agent left open, emitted from `fail()` just BEFORE the verdict;
          // the terminal `error` is the verdict itself. Stamping the clock
          // from either is what made a 30-minute stall report
          // `last_progress_age_ms = 664`.
          if (runtimeEmissionCountsAsAgentProgress(event, meta)) {
            noteAgentActivity();
          }
          // ...and everything the child emits AFTER the verdict — its shutdown
          // line on stderr, the diagnostic promoted from that line — is a
          // reaction to the SIGTERM this error is about to trigger, not
          // progress. Freeze here so the recorded age keeps describing the
          // silence rather than our own teardown.
          if (event === 'error') retireAttemptOnAcpVerdict();
          if (event === 'error') flushVisibleAgentStderr();
          if (def.id === 'amr' && event === 'error') {
            const failure = classifyAmrAccountFailureSignal({
              details: data?.error?.details,
              message: data?.message,
              errorMessage: data?.error?.message,
              errorCode: data?.error?.code,
              stdoutTail: agentStdoutTail,
              stderrTail: agentStderrTail,
            });
            if (failure) {
              sendAmrAccountFailure(failure);
              return;
            }
          }
          // Hold back the `resume_failed` error so the same-turn reseed stays
          // transparent. When this run is resuming an upstream session via
          // `session/load` and the agent reports that session is gone, the ACP
          // bridge has already called `fail()` -> `send('error')` for the failed
          // load. The child-close handler then clears the stale handle and
          // re-runs this turn fresh (the resume-target-missing block below), so
          // forwarding this error would flash an execution failure — and trip
          // clients that treat an SSE `error` as terminal — a beat before the
          // invisible recovery. Suppress it and leave a diagnostic instead; the
          // close handler is the sole authority on whether this turn ends in an
          // error or a transparent reseed. The `resumeAutoReseeded` guard lets a
          // second resume failure in one run fall through to the explicit
          // "resend your message" affordance the close handler emits.
          if (
            event === 'error' &&
            def.resumesSessionViaAcpLoad === true &&
            !run.resumeAutoReseeded &&
            resolveAgentResumeFailurePolicy({
              agentId: def.id,
              stderr: agentStderrTail,
              stdout: agentStdoutTail,
              isResuming: agentResumePromptPolicy.skipTranscript,
              resumeSessionId: agentResumePromptPolicy.resumeSessionId,
            }).resumeFailed
          ) {
            design.runs.emit(run, 'diagnostic', {
              type: 'agent_resume_failed_suppressed',
              agent_id: def.id,
              reason: 'resume_failed',
              previous_session_id: agentResumePromptPolicy.resumeSessionId ?? null,
            });
            return;
          }
          if (event === 'agent' && data?.type === 'text_delta' && typeof data.delta === 'string') {
            if (emitTitleFilteredGuardedTextDelta(data.delta)) {
              noteFirstTokenAt();
            }
            return;
          }
          if (event === 'agent') {
            noteFirstTokenFromAgentEvent(data);
            emitAgentEvent(data);
          } else {
            send(event, data);
          }
        },
        ...(acpStageTimeoutMs !== undefined ? { stageTimeoutMs: acpStageTimeoutMs } : {}),
      });
      // Publish AMR/vela child-evidence coverage at child close. Without it the
      // ACP runtime emits no `child_evidence_coverage_v1` at all and every AMR
      // task aggregates as `child_lifecycle_unavailable_not_zero`, which cannot
      // tell "this run had no Child agents" from "nobody was observing".
      //
      // Registration order is load-bearing: `attachAcpSession` installs its own
      // close handler above, so the session has already settled
      // finished/fatal/aborted by the time this one reads it and the coverage
      // reflects how the turn actually ended. A non-AMR ACP agent has no vela
      // consumer and yields undefined, which the publisher already ignores.
      child.on('close', () => {
        publishRuntimeChildEvidenceCoverage(acpSession?.childEvidenceCoverage?.());
      });
    } else if (def.streamFormat === 'dsh-profile-jsonl') {
      trackingSubstantiveOutput = true;
      acpSession = attachDshProfileSession({
        child,
        requestId: run.id,
        prompt: composed,
        cwd: effectiveCwd,
        model: safeModel,
        reasoningEffort: safeReasoning,
        ...(agentResumeCtx.isResuming && agentResumeCtx.resumeSessionId
          ? { resumeSessionId: agentResumeCtx.resumeSessionId }
          : {}),
        onReady: () => noteCliReadyAt(),
        onSession: () => noteSessionInitDoneAt(),
        onComplete: () => clearFirstOutputWatchdog(),
        send: (event, data) => {
          noteAgentActivity();
          if (event === 'agent') {
            sendAgentEvent(data);
            return;
          }
          if (event === 'error') {
            const failure = normalizeDeepSeekHarnessFailure(data);
            const { code, message } = failure;
            agentStreamError = message;
            agentStreamErrorObservedBeforeCancellation = !run.cancelRequested;
            acpFatalErrorObservedBeforeCancellation = !run.cancelRequested;
            run.runtimeFailureObservedBeforeCancellation = !run.cancelRequested;
            agentStdoutTail = `${agentStdoutTail}\n${code}`.slice(-2000);
            if (
              agentResumeCtx.isResuming &&
              !run.resumeAutoReseeded &&
              /^DSH_PROFILE_RESUME_(?:REJECTED|MISMATCH)$/.test(code)
            ) {
              design.runs.emit(run, 'diagnostic', {
                type: 'agent_resume_failed_suppressed',
                agent_id: def.id,
                reason: 'resume_failed',
                previous_session_id: agentResumeCtx.resumeSessionId ?? null,
              });
              return;
            }
            if (!run.cancelRequested) {
              send('error', createSseErrorPayload(code, message, {
                retryable:
                  failure.authRequired || code === 'DSH_PROFILE_RESUME_REJECTED',
              }));
            }
            return;
          }
          send(event, data);
        },
      });
    } else if (def.streamFormat === 'json-event-stream') {
      // Pipe through sendAgentEvent so the OpenCode `type:'error'` frame
      // (now emitted as a real error event by json-event-stream.ts after
      // #691) actually triggers `agentStreamError` instead of being
      // forwarded as a no-op `agent` SSE event. This also wires the
      // substantive-output tracking the close handler reads below.
      trackingSubstantiveOutput = true;
      const handler = createJsonEventStreamHandler(
        def.eventParser || def.id,
        sendAgentEvent,
        def.id === 'opencode'
          ? {
              deferOpenCodeSizeErrors: true,
              openCodeChildEvidence: {
                cliVersion:
                  run.preflightAgentCliVersion
                  ?? getDetectedRuntimeVersions(def.id)?.agentCliVersion
                  ?? '',
                onCandidate: (candidate) => sendAgentEvent({
                  type: 'diagnostic',
                  name: 'opencode_child_task_candidate',
                  ...candidate,
                }),
              },
            }
          : { deferOpenCodeSizeErrors: def.id === 'byok-opencode' },
      );
      jsonEventStreamHandler = handler;
      child.stdout.on('data', (chunk) => handler.feed(chunk));
      child.on('close', (code, signal) => {
        handler.flush();
        openCodeSizeErrorRecovered = handler.finishOpenCodeTurn(code, signal, run.cancelRequested);
        publishRuntimeChildEvidenceCoverage(handler.childEvidenceCoverage(
          (code === 0 || openCodeSizeErrorRecovered) && signal === null && !run.cancelRequested && !agentStreamError,
        ));
      });
    } else if (def.id === 'antigravity') {
      // Buffer stdout until close so the auth-prompt guard can suppress
      // the OAuth URL before forwarding it to the client as assistant
      // text. agy exits 0 after printing the auth URL on stdout, so the
      // chunks would otherwise arrive before the close-time classifier
      // detects them as an auth prompt. First-token timing is deliberately
      // NOT stamped here — only the first chunk's arrival time is recorded,
      // and `firstTokenAt` is stamped from it at flush time so the
      // suppressed OAuth-prompt path never reports a TTFT (PR #3412).
      child.stdout.on('data', (chunk) => {
        noteAgentActivity();
        const receivedAt = Date.now();
        if (firstBufferedStdoutAt === null) firstBufferedStdoutAt = receivedAt;
        plaintextStdoutBuffer.push({ text: String(chunk), receivedAt });
      });
    } else {
      // Plain / BYOK mode: guard raw stdout chunks (#3247).
      child.stdout.on('data', (chunk) => {
        noteAgentActivity();
        const text = typeof chunk === 'string' ? chunk : String(chunk);
        // First non-empty stdout chunk = CLI ready for the plain family
        // (#3408 §4 marker). A plain adapter has no structured preamble, so
        // this typically coincides with its first model output.
        if (text.length > 0) noteCliReadyAt();
        const strippedText = visibleStdoutControlStripper.write(text);
        const visibleText = titleMarkerStripper.strip(strippedText);
        const safe = guardTextDelta(visibleText);
        if (safe.length > 0) {
          noteFirstTokenAt();
          send('stdout', { chunk: safe });
        }
        if (runGuard.contaminated && !runWarned) {
          runWarned = true;
          const warn = runGuard.warningEvent();
          if (warn) {
            send('agent', warn);
            abortForRoleMarker(warn.marker);
          }
        }
      });
    }
    // Wire the acpSession onto the run so cancel() can call abort()
    // instead of raw SIGTERM (applies to pi-rpc and acp-json-rpc).
    run.acpSession = acpSession;
    child.stderr.on('data', (chunk) => {
      noteAgentActivity();
      emitVisibleAgentStderr(chunk);
    });

    // A retry reuses the same run object but replaces run.child. Treat that
    // exact child identity as the attempt generation token: once ownership has
    // moved, this attempt may still receive a late error/close event, but it
    // must not emit errors, unregister the new sink, or make a terminal retry
    // decision for the new attempt.
    const attemptStillOwnsRun = () => run.child === child;
    const finishCanceledIfRequested = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): boolean => {
      if (!run.cancelRequested) return false;
      if (!design.runs.isTerminal(run.status)) {
        // Harness has already durably established the session by the time its
        // validated `session` frame reaches `capturedSessionId`. Preserve that
        // handle when the user cancels the current process so a later OD run
        // can cold-resume the same conversation. Keep this scoped to the
        // profile-stdio contract: other capture-style CLIs do not promise that
        // a session interrupted mid-turn is safe to continue.
        if (def.resumesSessionViaProfileStdio === true && capturedSessionId) {
          try {
            persistDeliveredAgentSessionState();
          } catch (err) {
            console.warn('[sessions] canceled profile session persistence failed', err);
          }
        }
        markRpcCloseReason('cancel_requested');
        finishWithRetryDecision('canceled', code, signal);
      }
      return true;
    };

    child.on('error', (err) => {
      clearInactivityWatchdog();
      clearFirstOutputWatchdog();
      cleanupPromptFile();
      flushVisibleAgentStderr();
      revokeToolToken('child_exit');
      if (!attemptStillOwnsRun()) return;
      unregisterChatAgentEventSink();
      if (finishCanceledIfRequested(1, null)) return;
      send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED', err.message));
      finishWithRetryDecision('failed', 1, null);
    });
    child.on('close', async (code, signal) => {
      try {
      if (openCodeSizeErrorRecovered && !agentStreamError) code = 0;
      clearInactivityWatchdog();
      clearFirstOutputWatchdog();
      clearForcedChildShutdown();
      flushVisibleAgentStderr();
      if (!attemptStillOwnsRun() || watchdogRetryRestarted) {
        // Finalization and event-sink / run-handle ownership (keyed by the
        // shared runId) now belong to another retry generation, so this
        // child's late close must not re-run them.
        // Revoke only THIS attempt's tool token (idempotent, keyed by its own
        // token string) and bail; the `finally` block still cleans up logs.
        revokeToolToken('child_exit');
        return;
      }
      revokeToolToken('child_exit');
      unregisterChatAgentEventSink();
      if (projectOutputAbortErrorCode) {
        return finishWithRetryDecision('failed', code, signal);
      }
      if (
        def.id === 'codex' &&
        strategyTaskAtStart &&
        capturedSessionId &&
        typeof spawnedAgentEnv?.CODEX_HOME === 'string'
      ) {
        const mapping = strategyTaskAtStart.runs.find((candidate) => (
          candidate.runId === run.id
        ));
        if (mapping) {
          try {
            const childEvidence = await collectCodexChildEvidence({
              codexHome: spawnedAgentEnv.CODEX_HOME,
              parentSessionId: capturedSessionId,
              taskExecutionId: strategyTaskAtStart.taskExecutionId,
              runId: run.id,
              taskRunIndex: mapping.taskRunIndex,
              stage: mapping.inputStage,
              parentObservationId: strategyTaskRunObservationId(
                strategyTaskAtStart.taskExecutionId,
                run.id,
              ),
              ...(run.preflightAgentCliVersion
                ? { agentCliVersion: run.preflightAgentCliVersion }
                : {}),
              runStartedAtMs: run.createdAt,
              runEndedAtMs: Date.now(),
            });
            for (const observation of childEvidence.observations) {
              sendAgentEvent({
                type: 'diagnostic',
                name: 'normalized_agent_observation_v1',
                observation,
              });
            }
            // The adapter owns this figure: Codex identifies a Child
            // observation per (session, turn), so deriving the count from
            // observation ids here reported one re-invoked Child once per
            // invocation, which no other runtime does.
            const { knownChildCount } = childEvidence;
            sendAgentEvent({
              type: 'diagnostic',
              name: 'child_evidence_coverage_v1',
              coverage: {
                availability: childEvidence.availability,
                source: childEvidence.source,
                knownChildCount,
                explicitZero: childEvidence.availability === 'complete' && knownChildCount === 0,
                limitations: childEvidence.limitations,
                diagnosticCounts: childEvidence.diagnostics,
              },
            });
          } catch (error) {
            console.warn('[observability] Codex child evidence unavailable', String(error));
            sendAgentEvent({
              type: 'diagnostic',
              name: 'child_evidence_coverage_v1',
              coverage: {
                availability: 'unavailable',
                source: 'codex_rollout',
                knownChildCount: 0,
                explicitZero: false,
                limitations: ['codex_child_evidence_collection_failed'],
                diagnosticCounts: [{ code: 'collector_exception', count: 1 }],
              },
            });
          }
        }
      }
      // Native OpenCode filters child-session events out of the root JSON
      // stream, so the live stream can only produce a terminal-only L1
      // candidate — which fails the evidence graph on `child_started_missing`
      // and refuses every COMPLEX task on this runtime. `opencode export
      // --sanitize` is the only surface that pairs a child's `parentID` with
      // its own transcript, and it can only be read once the child has exited.
      // Any failure here publishes nothing, leaving the L1 candidate in place.
      if (def.id === 'opencode' && strategyTaskAtStart) {
        const launchPath = agentLaunch.launchPath;
        const candidates = jsonEventStreamHandler?.childEvidenceCandidates() ?? [];
        if (launchPath && spawnedAgentEnv && candidates.length > 0) {
          try {
            const facts = await collectOpenCodeChildEvidenceFacts({
              candidates,
              loadSanitizedExport: createOpenCodeSanitizedExportLoader({
                launchPath,
                env: spawnedAgentEnv,
              }),
            });
            for (const fact of facts) {
              sendAgentEvent({
                type: 'diagnostic',
                name: 'opencode_child_runtime_fact',
                ...fact,
              });
            }
          } catch (error) {
            console.warn('[observability] OpenCode child export unavailable', String(error));
          }
        }
      }

      // Resume-target-missing recovery runs BEFORE the generic fatal/stream-error
      // short-circuits. The signal arrives differently per adapter: codex reports
      // "no rollout found for thread id" as a stream `error` event, while AMR/vela
      // reports a structured `resume_failed` JSON-RPC error that the ACP bridge
      // turns into a FATAL. Either would otherwise be swallowed by the
      // `fatal_rpc_error` / `stream_error` paths below and leave the dead session
      // id stored — so every later turn would retry the same broken resume (#4275
      // class). Clearing the stale handle here lets the next turn start fresh +
      // re-seed the full transcript: one cold turn, never a broken conversation.
      if (
        !run.cancelRequested &&
        (runtimeResumesSessionById(def) || def.resumesSessionViaAcpLoad === true) &&
        run.conversationId &&
        resolveAgentResumeFailurePolicy({
          agentId: def.id,
          stderr: agentStderrTail,
          stdout: agentStdoutTail,
          isResuming: agentResumePromptPolicy.skipTranscript,
          resumeSessionId: agentResumePromptPolicy.resumeSessionId,
        }).autoReseedFullTranscript
      ) {
        if (strategyTaskAtStart && strategyTaskAtStart.inputStage !== 'request') {
          const blocked = blockAutomaticContinuation(db, { runId: run.id });
          if (blocked) run.strategyTask = projectStrategyTask(blocked, run.id);
          latchOdNextRolloutForRun(run, 'observe', 'native_resume_failed');
          send('error', createSseErrorPayload(
            'AGENT_SESSION_RESUME_FAILED',
            'The locked OD Next native session is unavailable; the task was blocked without cold re-seeding.',
            { retryable: false },
          ));
          return finishWithRetryDecision('failed', code ?? 1, signal ?? null);
        }
        // The resumed upstream session is gone (expired / pruned). Clear the dead
        // handle and TRANSPARENTLY re-run this same turn with a fresh session +
        // the full transcript rebuilt from the DB — exactly the pre-session-reuse
        // path. The user sees one (slightly slower) turn, never an error or a
        // "resend" prompt. Re-spawn reuses the same-run retry machinery; because
        // the session row is now cleared, the re-spawn resolves isResuming=false
        // (fresh session, full transcript), so it CANNOT resume-fail again — the
        // `resumeAutoReseeded` guard is belt-and-suspenders against any loop.
        clearAgentSession(db, run.conversationId, def.id);
        if (!run.resumeAutoReseeded) {
          run.resumeAutoReseeded = true;
          run.resumeAutoReseededFrom = agentResumePromptPolicy.resumeSessionId ?? null;
          run.nativeSessionRecovery = markNativeSessionAutoReseeded({
            previous: run.nativeSessionRecovery,
            agentId: def.id,
            previousSessionId: agentResumePromptPolicy.resumeSessionId,
          });
          publishNativeSessionRecoveryMetadata();
          // Persisted to the per-run events.jsonl that the help → diagnostics
          // export bundles, so the whole resume → fail → auto-reseed chain is
          // visible in a support bundle without any user-facing signal.
          design.runs.emit(run, 'diagnostic', {
            type: 'agent_resume_auto_reseed',
            agent_id: def.id,
            reason: 'resume_failed',
            previous_session_id: agentResumePromptPolicy.resumeSessionId ?? null,
            stale_session_cleared: true,
            nativeSessionRecovery: run.nativeSessionRecovery,
          });
          scheduleRetryRestart(0);
          return;
        }
        // Unreachable in practice (the reseed runs fresh); if a second resume
        // failure ever surfaces in one run, fall back to the explicit affordance.
        send('error', createSseErrorPayload(
          'AGENT_EXECUTION_FAILED',
          'The previous session could not be resumed (it may have expired). Resend your message to continue with a fresh session.',
          { retryable: true },
        ));
        return finishStrategyAwarePhysicalRun('failed', code ?? 1, signal ?? null);
      }
      if (acpFatalErrorObservedBeforeCancellation && acpSession?.hasFatalError()) {
        markRpcCloseReason('fatal_rpc_error');
        return finishWithRetryDecision('failed', code ?? 1, signal ?? null);
      }
      parseBufferedAntigravityGeminiJsonEventStream();
      flushAgentTitleMarkerBuffer();
      if (agentStreamErrorObservedBeforeCancellation && agentStreamError) {
        markRpcCloseReason('stream_error');
        return finishWithRetryDecision('failed', code === 0 ? 1 : (code ?? 1), signal ?? null);
      }
      if (
        code !== 0 &&
        !run.cancelRequested
      ) {
        if (def.id === 'amr') {
          const amrFailure = classifyAmrAccountFailureSignal({
            stdoutTail: agentStdoutTail,
            stderrTail: agentStderrTail,
          });
          if (amrFailure) {
            sendAmrAccountFailure(amrFailure);
            return finishWithRetryDecision('failed', code ?? 1, signal ?? null);
          }
        }
        const authFailure = classifyAgentAuthFailure(
          agentId,
          `${agentStderrTail}\n${agentStdoutTail}`,
        );
        if (authFailure?.status === 'missing') {
          send('error', createSseErrorPayload(
            'AGENT_AUTH_REQUIRED',
            authFailure.message ?? cursorAuthGuidance(),
            { retryable: true },
          ));
          return finishWithRetryDecision('failed', code ?? 1, signal ?? null);
        }
      }
      if (code === 0 && !run.cancelRequested && managedOpenCode && taskProcessEnabled && !developmentAction) {
        const recovered = recoverExplicitChoiceForm(visibleAssistantText);
        if (recovered) send('agent', { type: 'text_delta', delta: recovered });
      }
      const deniedDirectory = /permission requested:\s*external_directory\s*\(([^)]+)\)/i
          .exec(agentStderrTail)?.[1]
          ?.replace(/[\\/]\*+$/u, '');
      const deniedWriteTarget = !run.cancelRequested
        ? deniedWriteDirectory(run.events, effectiveCwd, deniedDirectory)
        : null;
      if (deniedWriteTarget && classifyOpenCodeExternalDirectoryDenial({
        deniedDirectory: deniedWriteTarget, runtimeDataDir: RUNTIME_DATA_DIR, daemonRuntimeRoot: path.dirname(OD_BIN),
      }) === 'external') {
        if (canAskForWrite && !strategyTaskAtStart && askForDirectoryWrite(deniedWriteTarget)) {
          send('agent', waitingForAccess);
          return finishWithRetryDecision('succeeded', 0, null);
        }
        if (!requiresDirectoryWriteApproval()) {
          const resolvedDeniedTarget = resolveWritableLinkedDir(
            deniedWriteTarget,
            RUNTIME_DATA_DIR_CANONICAL || RUNTIME_DATA_DIR,
          );
          if ('error' in resolvedDeniedTarget || requiresDirectoryApproval(resolvedDeniedTarget.canonical)) {
            send('error', createSseErrorPayload(
              'TOOL_OPERATION_DENIED',
              'Windows does not prompt for directory access. The agent may write only to directories linked to the task or explicitly named by the user for this action.',
              { retryable: false },
            ));
            return finishWithRetryDecision('failed', code === 0 ? 1 : (code ?? 1), signal ?? null);
          }
        }
      }
      if (code === 0 && !run.cancelRequested && managedOpenCode && run.latestToolPermissionDenied &&
        /permission requested:\s*external_directory\b[^\r\n]*auto-rejecting/i.test(agentStderrTail) &&
        !emittedRenderableQuestionForm(clarifyingQuestionText)) {
        const denialKind = classifyOpenCodeExternalDirectoryDenial({
          deniedDirectory,
          runtimeDataDir: RUNTIME_DATA_DIR,
          daemonRuntimeRoot: path.dirname(OD_BIN),
        });
        const denialMessage = denialKind === 'platform-managed'
          ? 'OpenCode automatically declined access to a platform-managed directory. Retry after the task Git worktree finishes activating, or re-run the preview or build prompt.'
          : denialKind === 'platform-runtime'
            ? 'OpenCode denied an operation on platform-owned runtime files. The bundled daemon runtime is read-only; use the injected developer-tools commands for build and preview status. Continue inside the task directory or its linked runtime directory.'
            : !requiresDirectoryWriteApproval()
              ? 'OpenCode automatically declined an external directory request. Windows does not prompt for directory access; only directories linked to the task or explicitly named by the user for this action are writable.'
              : 'OpenCode automatically declined an external directory request. For Skill knowledge, use the platform files context tool. For a local reference, link the intended directory to this task before retrying.';
        send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED',
          denialMessage,
          { retryable: true }));
        return finishWithRetryDecision('failed', code, signal);
      }
      // Empty-output guard: a clean `code === 0` exit with no visible
      // output means the run silently finished without producing anything.
      // Surface an explicit failure so the chat shows a clear reason.
      if (
        code === 0 &&
        !run.cancelRequested &&
        trackingSubstantiveOutput &&
        !agentProducedOutput
      ) {
        markRpcCloseReason('empty_output');
        send('error', createSseErrorPayload(
          'AGENT_EXECUTION_FAILED',
          'Agent completed without producing any output. Check the agent logs, then retry.',
          { retryable: true },
        ));
        return finishWithRetryDecision('failed', code, signal);
      }
      if (
        code === 0 &&
        !run.cancelRequested &&
        isPluginAuthoringRun(db, run, getSnapshot) &&
        !(await hasGeneratedPluginArtifacts(cwd)) &&
        !emittedRenderableQuestionForm(clarifyingQuestionText)
      ) {
        send('error', createSseErrorPayload(
          'AGENT_EXECUTION_FAILED',
          'Plugin authoring ended before generating the required generated-plugin artifacts.',
          { retryable: true },
        ));
        return finishWithRetryDecision('failed', code, signal);
      }
      // Plain-stream auth-failure guard: plain adapters (today
      // antigravity, deepseek's TUI variants) may exit cleanly with
      // visible stdout that's actually an auth prompt — agy prints
      // "Authentication required. Please visit the URL to log in:
      // <URL>" + "Error: authentication timed out." rather than
      // failing with a non-zero exit. Without this guard the chat
      // shows that raw prompt as the agent's "reply", and the user
      // has no way to actually complete OAuth from inside the chat.
      // Override the apparent success with a proper
      // AGENT_AUTH_REQUIRED error carrying actionable guidance.
      if (
        code === 0 &&
        !run.cancelRequested &&
        !trackingSubstantiveOutput &&
        childStdoutSeen
      ) {
        const authFailure = classifyAgentAuthFailure(
          agentId,
          `${agentStderrTail}\n${agentStdoutTail}`,
        );
        if (authFailure?.status === 'missing') {
          send('error', createSseErrorPayload(
            'AGENT_AUTH_REQUIRED',
            authFailure.message ?? `${def.name} authentication required. Please re-authenticate and retry.`,
            { retryable: true },
          ));
          return finishWithRetryDecision('failed', 0, signal);
        }
      }
      // Plain-stream empty-output guard: plain agents send raw stdout
      // chunks without structured event tracking. Detect auth failures
      // and quota / upstream errors when exit 0 but no stdout was
      // seen. agy in print mode is silent on stdout/stderr for both
      // missing-auth AND quota-exhausted failures; the daemon piped
      // agy's `--log-file` to `agentLogFilePath` precisely so this
      // guard can grep the upstream error code (RESOURCE_EXHAUSTED 429
      // for quota, "not logged into Antigravity" for auth) and route
      // to the right user-facing guidance.
      if (
        code === 0 &&
        !run.cancelRequested &&
        !trackingSubstantiveOutput &&
        !childStdoutSeen
      ) {
        markRpcCloseReason('empty_output');
        let combinedDetail = `${agentStderrTail}\n${agentStdoutTail}`;
        if (def.id === 'antigravity' && agentLogFilePath) {
          try {
            const logContent = await fs.promises.readFile(agentLogFilePath, 'utf8');
            // Keep the last 8 KB — quota / auth lines all land near the
            // tail (after the spawn / model-config preamble).
            combinedDetail = `${combinedDetail}\n${logContent.slice(-8192)}`;
          } catch {
            // Missing log file (agy didn't write it, mounted tmpfs is
            // read-only, etc.) is fine — fall through to the generic
            // empty-output message.
          }
        }
        const authFailure = classifyAgentAuthFailure(agentId, combinedDetail);
        const serviceFailure = !authFailure
          ? classifyAgentServiceFailure(combinedDetail)
          : null;
        const isAntigravityQuota =
          def.id === 'antigravity' && serviceFailure === 'RATE_LIMITED';
        // Antigravity-only fallback: if neither classifier matched but
        // the run was silent, lean on the empirical observation that
        // an empty agy print-mode exit almost always means
        // missing-OAuth (the only other silent path is quota, which
        // the log-file check above already caught).
        const useAntigravityAuthFallback =
          !authFailure && !serviceFailure && def.id === 'antigravity';
        const errorCode =
          authFailure || useAntigravityAuthFallback
            ? 'AGENT_AUTH_REQUIRED'
            : isAntigravityQuota
              ? 'RATE_LIMITED'
              : 'AGENT_EXECUTION_FAILED';
        const msg = authFailure
          ? authFailure.message ?? `${def.name} authentication expired. Please re-authenticate and retry.`
          : isAntigravityQuota
            ? antigravityQuotaGuidance()
            : useAntigravityAuthFallback
              ? antigravityAuthGuidance()
              : `${def.name} returned an empty response. This may indicate an expired session — try re-authenticating the agent.`;
        send('error', createSseErrorPayload(
          errorCode,
          msg,
          { retryable: true },
        ));
        return finishWithRetryDecision('failed', 0, signal);
      }
      // ACP agents that don't shut down on stdin.end() (e.g. Devin for
      // Terminal) are forced to exit via SIGTERM from attachAcpSession after
      // a clean prompt completion. Without an override, the chat run would
      // be marked `failed` because `code === 0` fails (code is null on a
      // signal exit). `completedSuccessfully()` reports whether the ACP
      // session resolved without a fatal error or abort.
      //
      // Scope the override narrowly to the exact forced-shutdown shape this
      // PR introduces: code is null AND signal is SIGTERM AND the ACP
      // session reported clean completion. Any other post-response failure
      // (non-zero exit code, SIGKILL, SIGSEGV, etc.) still propagates as
      // `failed`, preserving the existing close-status behavior for genuine
      // post-response process problems.
      const acpCleanCompletion =
        typeof acpSession?.completedSuccessfully === 'function' &&
        acpSession.completedSuccessfully();
      const runArtifactSideEffects = runSideEffectsForRun(run);
      let status = classifyChatRunCloseStatus({
        cancelRequested: !!run.cancelRequested,
        code,
        signal,
        acpCleanCompletion,
        artifactQuietShutdownRequested,
        turnCompletedCleanly: !!run.turnCompletedCleanly,
        artifactProducedThisRun:
          runArtifactSideEffects.artifactWriteSeen ||
          runArtifactSideEffects.liveArtifactSeen,
      });
      if (status === 'succeeded' && developmentAction) {
        status = await validateDevelopmentCompletion();
        if (!attemptStillOwnsRun() || finishCanceledIfRequested(code, signal)) return;
        if (status === 'failed') return finishWithRetryDecision('failed', code, signal);
      }
      // Skip the close-handler failure emit when the run is already
      // terminal: the inactivity watchdog (failForInactivity) finishes the
      // run — sending its error and clearing run.clients/eventsLogStream —
      // before SIGTERM, so re-emitting here would double-send the error and
      // reopen the closed events-log stream. The run is finalized below
      // regardless (finish() no-ops once terminal).
      if (status === 'failed' && !design.runs.isTerminal(run.status)) {
        const diagnostic = diagnoseClaudeCliFailure({
          agentId: def.id,
          exitCode: code,
          signal,
          stderrTail: agentStderrTail,
          stdoutTail: agentStdoutTail,
          env: spawnedAgentEnv,
          resolvedBin: agentLaunch.selectedPath,
        });
        // A non-zero exit whose output reads as an auth / quota / upstream
        // problem (typical of Claude Code, codex, …) gets the specific code
        // rather than the generic execution-failed bucket; the human-readable
        // message still prefers the richer CLI diagnostic when we have one.
        const serviceCode = classifyAgentServiceFailure(
          `${agentStderrTail}\n${agentStdoutTail}`,
        );
        if (diagnostic) {
          send('error', createSseErrorPayload(
            // A diagnostic that named its own failure class (e.g.
            // AGENT_CONNECTION_DROPPED) wins over the generic service-failure
            // sniff so the UI can localize by code and triage can count it.
            diagnostic.code ?? serviceCode ?? 'AGENT_EXECUTION_FAILED',
            diagnostic.message,
            { retryable: diagnostic.retryable, details: { detail: diagnostic.detail } },
          ));
        } else if (serviceCode) {
          const detail = (agentStderrTail || agentStdoutTail || '').trim();
          send('error', createSseErrorPayload(
            serviceCode,
            detail || 'The model service returned an error.',
            { retryable: true },
          ));
        } else {
          // OpenCode swallows provider failures in headless mode: a 429
          // usage-limit is marked retryable and retried silently with
          // nothing on stdout/stderr, so the run only dies via the
          // inactivity watchdog and the checks above find no signal. The
          // real reason is recorded only in OpenCode's own session log,
          // so recover it before falling back to the generic rewrite.
          // See issue #982.
          const openCodeFailure =
            def.id === 'opencode'
              ? readOpenCodeServiceFailure(spawnedAgentEnv, { since: run.createdAt })
              : null;
          if (openCodeFailure) {
            send('error', createSseErrorPayload(
              openCodeFailure.code,
              openCodeFailure.message,
              { retryable: openCodeFailure.retryable },
            ));
          } else {
            const rewritten = rewriteKnownAgentStreamError(
              def.id,
              (agentStderrTail || agentStdoutTail || '').trim(),
              `${agentStderrTail}\n${agentStdoutTail}`,
            );
            if (rewritten !== 'Agent stream error') {
              send('error', createSseErrorPayload(
                'AGENT_EXECUTION_FAILED',
                rewritten,
                { retryable: true },
              ));
            }
          }
        }
      }
      // Reconcile any HTML artifacts that were written during this run
      // without a manifest sidecar (e.g. agent used write_file instead of
      // create_artifact, or the run terminated between HTML write and
      // sidecar write). Only files modified after the run started are
      // touched — pre-existing HTML in imported-folder projects must not
      // receive spurious manifests. Best-effort; must not block finalisation.
      // See issue #2893.
      if (run.projectId) {
        (async () => {
          try {
            const project = getProject(db, run.projectId);
            const files = await listFiles(PROJECTS_DIR, run.projectId, {
              metadata: project?.metadata,
            });
            const dir = resolveProjectDir(PROJECTS_DIR, run.projectId, project?.metadata);
            for (const f of files) {
              const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase();
              if (ext !== '.html' && ext !== '.htm') continue;
              try {
                const filePath = path.join(dir, f.name);
                const st = await fs.promises.stat(filePath);
                if (!isRunTouchedProjectFile(st.mtimeMs, runStartTimeMs)) continue;
                await reconcileHtmlArtifactManifest(
                  PROJECTS_DIR,
                  run.projectId,
                  f.name,
                  project?.metadata,
                );
              } catch { /* per-file best-effort */ }
            }
          } catch { /* project-level best-effort */ }
        })();
      }
      // Flush buffered plain-text stdout (antigravity) that was not
      // suppressed by the auth-prompt guard above. Send each chunk in
      // order before finishing so the assistant text arrives before the
      // run's `finished` event. Stamp first-token timing here — and only
      // here — using the first chunk's arrival time, so the OAuth-prompt
      // path (which returns before this flush) never records a TTFT for
      // output the user never saw (PR #3412).
      if (plaintextStdoutBuffer.length > 0 && firstBufferedStdoutAt !== null) {
        noteFirstTokenAt(firstBufferedStdoutAt);
      }
      for (const chunk of plaintextStdoutBuffer) {
        const strippedText = visibleStdoutControlStripper.write(chunk.text);
        const visibleText = titleMarkerStripper.strip(strippedText);
        if (visibleText) send('stdout', { chunk: visibleText });
      }
      const flushedControlText = visibleStdoutControlStripper.flush();
      const flushedTitleMarkerText =
        titleMarkerStripper.strip(flushedControlText) + titleMarkerStripper.flush();
      if (flushedTitleMarkerText) send('stdout', { chunk: flushedTitleMarkerText });
      if (
        status === 'succeeded' &&
        (def.streamFormat ?? 'plain') === 'plain' &&
        !sourceSyncScope &&
        run.projectId
      ) {
        // Reconstruct the agent's stdout for artifact extraction from two
        // truncation-complementary windows over the SAME underlying stream:
        //   - head: `run.plainArtifactStdout`, the FIRST CAP bytes (bounded), and
        //   - tail: run.events, the LAST 2000 events.
        // Using stream offsets (total byte count) we stitch them into a single
        // continuous string at their exact seam, then extract ONCE. This is
        // correct by construction:
        //   - not truncated  -> head == whole stream (or tail == whole stream);
        //   - overlapping    -> seam removes the double-covered span, so the
        //                        same artifact is never counted twice AND two
        //                        distinct artifacts that share a body are both
        //                        kept (no value-level dedup);
        //   - a true gap (a run with both >CAP early bytes AND >2000 later
        //     events whose tail does not reach back to CAP) -> extract each
        //     window separately and concatenate the artifact lists. The windows
        //     do not overlap there, so there are no duplicate occurrences; only
        //     an artifact buried entirely in the un-covered middle is lost, which
        //     was already unrecoverable before this change (the old code only
        //     ever had the tail).
        const head = run.plainArtifactStdout ?? '';
        const tail = plainStdoutFromRunEvents(run.events);
        const totalBytes = run.plainStdoutTotalBytes ?? head.length;
        const tailStart = Math.max(0, totalBytes - tail.length);
        let plainArtifacts: ReturnType<typeof extractPlainStreamArtifacts>;
        if (head.length === 0) {
          plainArtifacts = extractPlainStreamArtifacts(tail);
        } else if (tailStart <= head.length) {
          // Overlap or contiguous: splice tail on at the seam and extract once.
          const stitched = head + tail.slice(head.length - tailStart);
          plainArtifacts = extractPlainStreamArtifacts(stitched);
        } else {
          // Gap: no overlap, so extracting each window and concatenating cannot
          // produce a duplicate occurrence or a false cross-gap artifact.
          plainArtifacts = [
            ...extractPlainStreamArtifacts(head),
            ...extractPlainStreamArtifacts(tail),
          ];
        }
        if (plainArtifacts.length > 0) {
          try {
            const project = getProject(db, run.projectId);
            const persistedPlainArtifacts = await persistPlainStreamArtifactList({
              projectsRoot: PROJECTS_DIR,
              projectId: run.projectId,
              artifacts: plainArtifacts,
              metadata: project?.metadata,
              writeProjectFile,
            });
            if (persistedPlainArtifacts.length > 0) {
              for (const artifact of persistedPlainArtifacts) {
                send('agent', {
                  type: 'artifact',
                  source: 'plain-stream',
                  name: artifact.name,
                  path: artifact.name,
                  identifier: artifact.identifier,
                  artifactType: artifact.artifactType,
                });
              }
              send('agent', {
                type: 'diagnostic',
                name: 'plain_stream_artifacts_persisted',
                source: 'daemon-run-finalize',
                fileCount: persistedPlainArtifacts.length,
                files: persistedPlainArtifacts.map((artifact) => artifact.name),
              });
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const failureMessage = `Failed to persist plain-stream artifact(s): ${message}`;
            console.warn(`[plain-stream] failed to persist stdout artifact(s): ${message}`);
            send('agent', {
              type: 'diagnostic',
              name: 'plain_stream_artifacts_persist_failed',
              source: 'daemon-run-finalize',
              message,
            });
            send('error', createSseErrorPayload(
              'AGENT_EXECUTION_FAILED',
              failureMessage,
            ));
            return finishWithRetryDecision('failed', 1, null);
          }
        }
      }
      // Capture the pi session file path for conversational continuity.
      // The session path is discovered by attachPiRpcSession when it
      // processes agent_end; persist it under (conversationId, agentId) so
      // another conversation in the same cwd cannot inherit this history.
      if (acpSession && typeof acpSession.getLastSessionPath === 'function') {
        const sessionPath = acpSession.getLastSessionPath();
        if (status === 'succeeded' && def.streamFormat === 'pi-rpc') {
          persistCapturedAgentSession(db, {
            conversationId: run.conversationId,
            agentId: def.id,
            sessionId: sessionPath,
            stablePromptHash: currentStableHash,
            stablePromptSections: currentStableSectionsJson,
            model: safeModel ?? null,
            cwd: effectiveCwd,
            lastMessageId: run.assistantMessageId ?? null,
          });
          run.nativeSessionRecovery = markNativeSessionCaptured({
            previous: run.nativeSessionRecovery,
            agentId: def.id,
            sessionId: sessionPath,
            resumed: agentResumeCtx.isResuming,
          });
          publishNativeSessionRecoveryMetadata();
        }
      }
      // ACP session/load adapters (AMR/vela) report a durable upstream handle
      // from the ACP session; persist it (under the resume-identity guard) so
      // the next turn resumes via session/load. A missing handle clears the row
      // (so a fresh session is opened next turn), mirroring the capture-style
      // adapters.
      if (
        def.resumesSessionViaAcpLoad === true &&
        status === 'succeeded' &&
        acpSession &&
        typeof acpSession.getDurableSessionId === 'function'
      ) {
        persistCapturedAgentSession(db, {
          conversationId: run.conversationId,
          agentId: def.id,
          sessionId: acpSession.getDurableSessionId(),
          stablePromptHash: currentStableHash,
          stablePromptSections: currentStableSectionsJson,
          model: safeModel ?? null,
          cwd: effectiveCwd,
          lastMessageId: run.assistantMessageId ?? null,
        });
        run.nativeSessionRecovery = markNativeSessionCaptured({
          previous: run.nativeSessionRecovery,
          agentId: def.id,
          sessionId: acpSession.getDurableSessionId(),
          resumed: agentResumeCtx.isResuming,
        });
        publishNativeSessionRecoveryMetadata();
      }
      if (status === 'succeeded') {
        if (strategyProtocol && !strategyProtocolResult) {
          strategyProtocolResult = strategyProtocol.finish();
          const tail = strategyProtocolResult.visibleText.slice(strategyVisibleEmitted.length);
          if (tail) {
            const tailEvent = def.streamFormat === 'plain' ? 'stdout' : 'agent';
            const tailData = tailEvent === 'stdout'
              ? { chunk: tail }
              : { type: 'text_delta', delta: tail };
            persistRunEventToAssistantMessage(db, run, tailEvent, tailData);
            design.runs.emit(run, tailEvent, tailData);
            strategyVisibleEmitted += tail;
          }
        }
        try {
          if (visionCheckpoint && run.projectId && !run.cancelRequested) {
            const chineseReply = typeof locale === 'string' && locale.startsWith('zh');
            try {
              const result = await publishOpenCodeVisionResult({
                projectsRoot: PROJECTS_DIR,
                projectId: run.projectId,
                metadata: projectRecord?.metadata,
                runId: run.id,
                startedAt: run.createdAt,
                inputPaths: safeAttachments,
                canPublish: () => attemptStillOwnsRun() && !run.cancelRequested,
              });
              if (!attemptStillOwnsRun() || finishCanceledIfRequested(code, signal)) return;
              if (result) {
                visionResultPath = result.path || result.name;
                const title = chineseReply ? '图片提取结果' : 'Image extraction result';
                send('agent', { type: 'text_delta', delta: `\n\n[${title}](${visionResultPath})` });
              }
            } catch (error) {
              if (!attemptStillOwnsRun() || finishCanceledIfRequested(code, signal)) return;
              console.warn('[opencode] could not publish the image extraction result:', error);
              send('error', createSseErrorPayload(
                'VISION_RESULT_PERSIST_FAILED',
                chineseReply ? '图片提取结果未能发布到成果物。' : 'Could not publish the image extraction result.',
              ));
              finishStrategyAwarePhysicalRun('failed', 1, signal);
              return;
            }
          }
          if (!sourceSyncScope) {
            await normalizeManagedProjectGitTaskWorktree();
            await snapshotAiHtmlVersionsBeforeSuccess();
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const details = err instanceof AiHtmlVersionSnapshotError
            ? { failures: err.failures }
            : undefined;
          send('error', createSseErrorPayload(
            'HTML_VERSION_SNAPSHOT_FAILED',
            message,
            {
              retryable: false,
              ...(details ? { details } : {}),
            },
          ));
          finishStrategyAwarePhysicalRun('failed', 1, signal);
          return;
        }
        if (standaloneHtml && run.projectId && run.artifactPaths?.length && !emittedRenderableQuestionForm(clarifyingQuestionText)) {
          const task = getProject(db, run.projectId);
          const delivery = await checkHtmlDelivery(run.artifactPaths, async name => {
            const file = await projectFileDeps.readProjectFile(PROJECTS_DIR, run.projectId, name, task?.metadata);
            return file.buffer.toString('utf8');
          });
          if (!attemptStillOwnsRun() || finishCanceledIfRequested(code, signal)) return;
          if (delivery) design.runs.setDeliverableValidation?.(run, delivery);
          if (delivery && !delivery.valid) {
            const offline = delivery.validation === 'html_requires_service';
            const reason = typeof locale === 'string' && locale.startsWith('zh')
              ? (offline ? '未通过离线 HTML 检查。文件已保留，可使用内置预览。请将模块和资源打包后再交付。' : '无法读取生成的 HTML，请检查文件是否存在。')
              : (offline ? 'Offline HTML validation failed. Files are available for preview. Bundle modules and assets before delivery.' : 'Cannot read the generated HTML file.');
            send('error', createSseErrorPayload('AGENT_EXECUTION_FAILED', `${delivery.entryFile}: ${reason}`, { retryable: false }));
            finishStrategyAwarePhysicalRun('failed', 1, signal);
            return;
          }
        }
        try {
          persistDeliveredAgentSessionState();
        } catch (err) {
          console.warn('[sessions] delivered session persistence failed', err);
        }
        let deliverableValid = false;
        // A turn that emitted no Runtime State can still have delivered. The
        // coordinator may only infer that Direct Edit completion from verified
        // physical delivery, so resolve the evidence here too — otherwise the
        // inference has nothing to accept and correct work is discarded.
        const mayInferDirectEditCompletion = Boolean(
          strategyTaskAtStart
          && (
            odNextTurnMayInferDirectEditCompletion(
              strategyTaskAtStart,
              strategyProtocolResult,
            )
            || odNextTurnMayInferProductionCompletion(
              strategyTaskAtStart,
              strategyProtocolResult,
            )
          ),
        );
        if (
          strategyTaskAtStart
          && (
            strategyProtocolResult?.runtimeState?.outcome === 'completed'
            || mayInferDirectEditCompletion
          )
        ) {
          const deliverable = await validateRunDeliverable({
            projectsRoot: PROJECTS_DIR,
            projectId: run.projectId ?? null,
            projectMetadata: projectRecord?.metadata,
            runStatus: 'succeeded',
            artifactCount: Number.isFinite(run.artifactCount) ? run.artifactCount : 0,
            ...(Array.isArray(run.artifactPaths) ? { touchedPaths: run.artifactPaths } : {}),
          });
          design.runs.setDeliverableValidation?.(run, deliverable);
          deliverableValid = deliverable.valid;
          // Observation only (this branch has no repair loop): did a phone-app
          // prototype actually ship inside the staged handset shell? Feeds
          // run_finished analytics so the rollout can measure shell adoption.
          if (
            deliverable.valid
            && projectRecord?.metadata?.kind === 'prototype'
            && typeof run.projectId === 'string'
          ) {
            try {
              const observation = await observeOdNextDeviceShell({
                projectRoot: resolveProjectDir(PROJECTS_DIR, run.projectId, projectRecord.metadata),
                entryFile: deliverable.entryFile,
                resolution: resolveOdNextDevicePlatform({
                  metadata: projectRecord.metadata,
                  textPlatform: typeof run.conversationId === 'string' && run.conversationId
                    ? readConversationIntentSignals(db, run.conversationId).devicePlatform
                    : null,
                }),
              });
              if (observation) {
                run.odNextDeviceShell = observation;
                console.info('[od-next-device-shell]', {
                  runId: run.id,
                  platform: observation.platform,
                  resolvedFrom: observation.resolvedFrom,
                  entryFile: observation.entryFile,
                  shellPresent: observation.shellPresent,
                });
              }
            } catch (err) {
              console.warn(
                `[od-next-device-shell] observation skipped: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
          // After a successful run, generate a cover screenshot from the
          // entry HTML so the project list card shows a preview image.
          // Saves to the local database and syncs to HDW cloud for team
          // projects.  Best-effort: a failure leaves the project without
          // a cover, not without a completed run.
          const coverProjectId = run.projectId;
          if (deliverable.valid && deliverable.entryFile && typeof coverProjectId === 'string' && projectRecord) {
            void (async () => {
              try {
                const { readProjectFile: readProjFile } = await import('./projects.js');
                const fileResult = await readProjFile(
                  PROJECTS_DIR,
                  coverProjectId,
                  deliverable.entryFile,
                  projectRecord.metadata,
                );
                await projectRouteResult.generateProjectCover(
                  coverProjectId,
                  deliverable.entryFile,
                  fileResult.buffer,
                  {
                    name: projectRecord.name || deliverable.entryFile,
                    metadata: projectRecord.metadata,
                  },
                );
              } catch { /* best-effort: no cover */ }
            })();
          }
        }
        if (strategyTaskAtStart && strategyProtocolResult) {
          let automaticContinuationChatBody = null;
          const plan = strategyProtocolResult.planContract
            ?? strategyProtocolResult.repairPlanContract;
          let executionPreflight;
          let complexRuntimeEvidence;
          try {
            const lockedPlan = plan ?? strategyTaskAtStart.planContract;
            const evidence = await resolveAutomaticContinuationEvidence({
              plan: lockedPlan,
              phase: strategyProtocolResult.runtimeState?.outcome === 'completed'
                ? 'completion'
                : 'eligibility',
              task: strategyTaskAtStart,
              run,
              localSyntheticCanary: readOdNextRolloutPolicy().localSyntheticCanary
                && process.env.NODE_ENV !== 'production',
              executionPreflightResolver: odNextExecutionPreflightResolver,
              complexProductionResolver: odNextComplexProductionResolver,
              runtimeCapabilitySnapshot: chatBody.runtimeCapabilitySnapshot,
            });
            executionPreflight = evidence.executionPreflight;
            complexRuntimeEvidence = evidence.complexRuntimeEvidence;
          } catch (error) {
            if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
            send('error', createSseErrorPayload(
              'OD_NEXT_EXECUTION_PREFLIGHT_FAILED',
              error instanceof Error ? error.message : String(error),
              { retryable: false },
            ));
            finishStrategyAwarePhysicalRun('failed', 1, signal);
            return;
          }
          // Cancellation can win while the daemon-owned resolver is awaiting
          // host facts. Never let the stale continuation allocate a new Run or
          // mutate the already-terminal task after that boundary.
          if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
          let transition;
          try {
            transition = prepareAutomaticStrategyContinuation({
              db,
              service: internalRunCreation,
              task: strategyTaskAtStart,
              parsed: strategyProtocolResult,
              toolUseCount: strategyToolUseCount,
              ...(executionPreflight ? { executionPreflight } : {}),
              ...(complexRuntimeEvidence ? { complexRuntimeEvidence } : {}),
              ...(
                strategyProtocolResult.runtimeState?.outcome === 'completed'
                || mayInferDirectEditCompletion
                  ? {
                      completionEvidence: {
                        physicalStatus: 'succeeded',
                        deliverableValid,
                      },
                    }
                  : {}),
              createMeta: (stage, instruction, taskRunIndex) => {
                const identity = createHash('sha256')
                  .update(`${strategyTaskAtStart.taskExecutionId}:${stage}:${taskRunIndex}`)
                  .digest('hex');
                const meta = {
                  ...chatBody,
                  projectId: strategyTaskAtStart.projectId,
                  conversationId: strategyTaskAtStart.conversationId,
                  agentId: strategyTaskAtStart.selectedAgentId,
                  appliedPluginSnapshotId: strategyTaskAtStart.snapshotId,
                  pluginId: strategyTaskAtStart.strategyId,
                  assistantMessageId: `odnext_assistant_${identity.slice(0, 32)}`,
                  clientRequestId: `odnext_run_${identity.slice(0, 40)}`,
                  message: instruction,
                  currentPrompt: instruction,
                  titleGeneration: undefined,
                  userMessageId: undefined,
                  odNextTaskInputSnapshot:
                    run.odNextTaskInputSnapshot ?? chatBody.odNextTaskInputSnapshot ?? null,
                };
                automaticContinuationChatBody = {
                  ...meta,
                  requestFingerprint: createHash('sha256')
                    .update(JSON.stringify({
                      taskExecutionId: strategyTaskAtStart.taskExecutionId,
                      sourceRunId: run.id,
                      stage,
                      taskRunIndex,
                      instruction,
                      projectId: meta.projectId,
                      conversationId: meta.conversationId,
                      agentId: meta.agentId,
                      snapshotId: meta.appliedPluginSnapshotId,
                    }))
                    .digest('hex'),
                };
                return automaticContinuationChatBody;
              },
            });
          } catch (error) {
            if (run.cancelRequested || design.runs.isTerminal(run.status)) return;
            send('error', createSseErrorPayload(
              'OD_NEXT_CONTINUATION_FAILED',
              error instanceof Error ? error.message : String(error),
              { retryable: false },
            ));
            finishStrategyAwarePhysicalRun('failed', 1, signal);
            return;
          }
          run.strategyTask = projectStrategyTask(transition.result.task, run.id);
          if (transition.result.action === 'blocked') {
            const signal = rolloutStopSignalForBlockedContinuation(
              transition.result.reasonCodes,
            );
            const stopMode = signal ? stopModeForOdNextSignal(signal) : null;
            if (signal && stopMode) {
              latchOdNextRolloutForRun(run, stopMode, signal);
            }
          }
          if (transition.start && transition.prepared?.kind === 'ready') {
            const nextRun = transition.prepared.run;
            nextRun.strategyTask = projectStrategyTask(transition.result.task, nextRun.id);
            pendingStrategyContinuation = {
              run: nextRun,
              chatBody: automaticContinuationChatBody,
            };
          }
        }
      }
      const retried = finishWithRetryDecision(status, code, signal);
      if (!retried && pendingStrategyContinuation) {
        const continuation = pendingStrategyContinuation;
        // This turn is not over: the daemon is about to run the next stage of
        // the SAME logical task, with no user prompt of its own. Record the
        // hand-off on the source stream — it lands in the Run's event log,
        // which is where a multi-Run turn is reconstructed when diagnosing one.
        //
        // Observability only. Do NOT drive rendering from it: the client keeps
        // the turn whole through `strategyTaskRunIndex` (folded at render time),
        // and a consumer that re-pointed the existing message at `nextRunId`
        // instead would print the continuation's answer twice.
        const continuationTask = getStrategyTaskExecutionByRunId(db, continuation.run.id);
        design.runs.emit(run, 'diagnostic', {
          type: 'strategy_task_continuation',
          taskExecutionId: continuationTask?.taskExecutionId
            ?? strategyTaskAtStart?.taskExecutionId
            ?? null,
          sourceRunId: run.id,
          nextRunId: continuation.run.id,
          inputStage: continuationTask?.inputStage ?? null,
          taskRunIndex: continuationTask?.runs.length
            ? continuationTask.runs.length - 1
            : null,
        });
        reconcileAssistantMessageOnRunEnd(db, design.runs, continuation.run);
        internalRunCreation.start(continuation.run, async () => {
          try {
            return await startChatRun(continuation.chatBody, continuation.run);
          } catch (error) {
            reconcileStrategyTaskRunTerminal(db, {
              runId: continuation.run.id,
              status: 'failed',
            });
            const latestTask = getStrategyTaskExecutionByRunId(db, continuation.run.id);
            if (latestTask) {
              continuation.run.strategyTask = projectStrategyTask(
                latestTask,
                continuation.run.id,
              );
            }
            throw error;
          }
        });
      }
      } finally {
        // Best-effort cleanup of the per-run agy log file on every close
        // path — successful, failed, cancelled, or non-zero exit — so
        // /tmp doesn't accumulate one file per Antigravity run. The log
        // is read inside the empty-output guard above before this finally
        // runs, so the read always happens before the unlink.
        if (agentLogFilePath) {
          fs.promises.unlink(agentLogFilePath).catch(() => {});
        }
        cleanupPromptFile();
      }
    });
    if (writePromptToChildStdin && child.stdin) {
      const promptInputFormat = def.promptInputFormat ?? 'text';
      lifecycle.mark('model_call_start');
      lifecycle.mark('stdin_write_start');
      const markStdinWriteEnd = (err?: Error | null) => {
        if (err) return;
        lifecycle.mark('stdin_write_end');
      };
      if (promptInputFormat === 'stream-json') {
        // Wrap the prompt as an Anthropic user message and write it as one
        // JSONL line. Do NOT close stdin: claude-code keeps reading further
        // messages until EOF, which is what lets the daemon stream more user
        // messages into the same turn. The stdin is closed on a clean terminal
        // turn (see applyClaudeStreamJsonRunBookkeeping) or when the child
        // exits (run terminates, user cancels).
        const userMessage = JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'text', text: composed }],
          },
        });
        try {
          // E-lite: `write` returns false when the chunk was buffered because the
          // OS pipe is full (the child isn't draining stdin) — the corroborating
          // signal for a `stdin_write`-phase inactivity stall.
          const accepted = child.stdin.write(`${userMessage}\n`, 'utf8', markStdinWriteEnd);
          run.stdinBackpressure = accepted === false;
        } catch (err) {
          // Swallow EPIPE here for the same reason as the listener above —
          // a fast-exiting child has already routed its failure through
          // stderr / exit handlers.
          if (err && err.code !== 'EPIPE') throw err;
        }
        run.stdinOpen = true;
      } else {
        // Split write + close so the boolean backpressure signal survives —
        // see writePromptAndEndStdin for why `end(chunk)` cannot report it.
        run.stdinBackpressure = writePromptAndEndStdin(child.stdin, composed, markStdinWriteEnd);
      }
    }
  };

  orbitService.setRunHandler(async ({
    trigger,
    startedAt,
    prompt,
    systemPrompt,
    template,
    workspaceScope,
  }) => {
    // Each Orbit run gets its own project so the conversation, messages, and
    // live artifact are isolated. The handler does the synchronous prep here
    // (insert project/conversation/run rows, kick off the chat run) and
    // returns immediately with the new project id; the daemon endpoint
    // resolves the HTTP request with that id so the client can navigate to
    // the new project before the agent has finished. Anything that depends
    // on the agent's final status (live artifact discovery, lastRun summary
    // metadata) lives inside the `completion` promise.
    const appConfig = await readAppConfig(RUNTIME_DATA_DIR);
    let agentId = typeof appConfig.agentId === 'string' && appConfig.agentId
      ? appConfig.agentId
      : null;
    if (!agentId) {
      const agents = await detectAgents(appConfig.agentCliEnv ?? {}).catch(() => []);
      agentId = agents.find((agent) => agent.available)?.id ?? null;
    }
    if (!agentId) throw new Error('No available agent is configured for Orbit. Choose an agent in Settings first.');

    const now = Date.now();
    const normalizedWorkspaceScope =
      normalizePersistedAutomationWorkspaceScope(workspaceScope);
    const projectId = `orbit-${randomUUID()}`;
    const conversationId = `orbit-conv-${randomUUID()}`;
    const assistantMessageId = `orbit-assistant-${randomUUID()}`;
    const projectName = `Orbit · ${formatLocalProjectTimestamp(startedAt)}`;

    const orbitDesignSystemId = null;

    insertProject(db, {
      id: projectId,
      name: projectName,
      skillId: 'live-artifact',
      designSystemId: orbitDesignSystemId,
      pendingPrompt: null,
      metadata: { kind: 'orbit', trigger },
      createdAt: now,
      updatedAt: now,
    });
    bindProjectToPersistedAutomationWorkspace(
      (input) => ensureWorkspaceProject(db, input),
      normalizedWorkspaceScope,
      projectId,
      now,
    );
    insertConversation(db, {
      id: conversationId,
      projectId,
      title: projectName,
      createdAt: now,
      updatedAt: now,
    });

    const run = design.runs.create({
      projectId,
      conversationId,
      assistantMessageId,
      clientRequestId: `orbit-${trigger}-${randomUUID()}`,
      agentId,
      mediaExecution: defaultMediaExecutionPolicy(),
    });
    upsertMessage(db, conversationId, {
      id: `orbit-user-${run.id}`,
      role: 'user',
      content: prompt,
    });
    upsertMessage(db, conversationId, {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      agentId,
      agentName: getAgentDef(agentId)?.name ?? agentId,
      runId: run.id,
      runStatus: 'queued',
      startedAt: now,
    });

    let templatePrompt = renderOrbitTemplateSystemPrompt(template);
    if (template?.dir) {
      const cwd = await ensureProject(PROJECTS_DIR, projectId);
      await withTaskDependencyLock(cwd, async () => {
        const task = getProject(db, projectId)!;
        const binding = await stageTaskSkillDependency({ cwd, folderName: skillCwdAliasSegment(template.dir), sourceDir: template.dir, dependencies: task.metadata?.runtimeDependencies ?? [] });
        templatePrompt = templatePrompt.replaceAll(`.od-skills/${skillCwdAliasSegment(template.dir)}/`, `${binding.root}/`);
        const current = getProject(db, projectId)!;
        const dependencies = current.metadata?.runtimeDependencies ?? [];
        if (!dependencies.some((item) => item.id === binding.id)) updateProject(db, projectId, { metadata: { ...current.metadata, runtimeDependencies: [...dependencies, binding] } });
      });
    }

    const modelPrefs = appConfig.agentModels?.[agentId] ?? {};
    design.runs.start(run, () => startChatRun({
      agentId,
      projectId,
      conversationId: run.conversationId,
      assistantMessageId: run.assistantMessageId,
      clientRequestId: run.clientRequestId,
      skillId: 'live-artifact',
      designSystemId: orbitDesignSystemId,
      model: modelPrefs.model ?? null,
      reasoning: modelPrefs.reasoning ?? null,
      serviceTier: modelPrefs.serviceTier ?? null,
      message: prompt,
      systemPrompt: [
        templatePrompt,
        systemPrompt,
        'You are Orbit, an autonomous activity-summary agent inside HiDesign.',
        'You must discover connectors and connector tools yourself through the OD CLI; the daemon has not chosen tools for you.',
        'You must create and register a Live Artifact as the final deliverable. Do not merely describe what you would do.',
        'Do not ask follow-up questions, do not emit <question-form>, and do not wait for user input. This run is unattended; pick reasonable defaults and complete the artifact.',
        'Keep connector credentials and OD_TOOL_TOKEN private; never print or persist secrets.',
      ].join('\n'),
    }, run));

    const completion = (async () => {
      const finalStatus = await design.runs.wait(run);
      db.prepare(
        `UPDATE messages SET run_status = ?, ended_at = ? WHERE id = ?`,
      ).run(finalStatus.status, Date.now(), assistantMessageId);
      const artifacts = await listLiveArtifacts({ projectsRoot: PROJECTS_DIR, projectId });
      const artifact = artifacts.find((candidate) => candidate.createdByRunId === run.id);
      const status = finalStatus.status === 'succeeded' && !artifact ? 'failed' : finalStatus.status;
      return {
        agentRunId: run.id,
        status,
        ...(artifact?.id ? { artifactId: artifact.id, artifactProjectId: projectId } : {}),
        summary: artifact?.id
          ? `Agent ${finalStatus.status} and registered live artifact ${artifact.title}.`
          : finalStatus.status === 'succeeded'
            ? buildOrbitNoLiveArtifactSummary(run.events)
            : `Agent ${finalStatus.status} but did not register a live artifact for this Orbit run.`,
      };
    })();

    return { projectId, agentRunId: run.id, completion };
  });

  orbitService.setTemplateResolver(async (skillId) => {
    // Orbit templates (live-artifact, etc.) live under design-templates after
    // the split, but earlier projects may still point at functional-skill
    // ids for the same purpose — search both roots so a stored project id
    // keeps resolving through one or the other.
    // This callback carries no request/project Workspace authority. It may
    // therefore resolve app-bundled templates only; accepting a user skill
    // here would turn an unscoped scheduler callback into a cross-member read.
    const skills = await listAllSkillLikeEntries({
      workspaceId: null,
      workspaceMemberId: null,
    });
    const skill = findSkillById(skills, skillId);
    if (!skill || skill.source !== 'built-in' || skill.scenario !== 'orbit') return null;
    return {
      id: skill.id,
      name: skill.name,
      examplePrompt: skill.examplePrompt,
      dir: skill.dir,
      body: skill.body,
      designSystemRequired: skill.designSystemRequired !== false,
    };
  });

  registerRunRoutes(app, {
    db,
    onConversationMessagesChanged: (projectId, conversationId) => {
      emitProjectEvent(projectId, { type: 'conversation-messages-changed', projectId, conversationId });
    },
    design,
    resources: { listAllSkillLikeEntries },
    http: httpDeps,
    paths: { BUNDLED_PLUGINS_DIR, PROJECTS_DIR, RUNTIME_DATA_DIR },
    agents: { detectAgents, getAgentDef },
    chat: { prepareOdNextInitialPromptBundle, startChatRun },
    lifecycle: { isDaemonShuttingDown: () => daemonShuttingDown },
   plugins: {
     connectorService,
      detectSkillPluginCandidateOnRunSuccess: detectSkillPluginCandidateForRun,
     firePipelineForRun,
     loadPluginRegistryView,
     renderPluginBriefTemplate,
     getLocalPluginBySource: (id, source) => getLocalPluginBySource(db, id, source),
      authorizePluginRequest: async (req, res, pluginId) => {
        const authority = resolveOptionalLocalWorkspaceRequestAuthority(req);
        if (!authority.ok) {
          sendApiError(
            res,
            authority.status,
            authority.code,
            authority.message,
          );
          return false;
        }
        const plugin = await getWorkspacePluginForRequest(
          db,
          pluginId,
          authority.context?.workspaceId ?? null,
          authority.context?.workspaceMemberId ?? null,
        );
        if (!plugin) {
          sendApiError(res, 404, 'PLUGIN_NOT_FOUND', 'plugin not found');
          return false;
        }
        return true;
      },
    },
    telemetry: {
      reportRunCompletionTelemetryFallback,
      resolveRunProjectKindForAnalytics,
      runArtifactBaselines,
      runRetryEventsForAnalytics,
    },
    messages: {
      pinAssistantMessageOnRunCreate,
      reconcileAssistantMessageOnRunEnd,
    },
    internalRuns: internalRunCreation,
    // POST /api/runs and POST /api/chat are this file's "create a run" entry
    // points — see RegisterRunRoutesDeps.enforceWorkspaceProjectMutation.
    // Same provider `collab` was built with (collab.workspaceContext ===
    // workspaceContext), matching the cross-check `registerProjectRoutes`
    // wires up for its own mutation routes above.
    enforceWorkspaceProjectMutation: enforceAuthoritativeProjectMutation,
    projectStore: {
      getWorkspaceProject,
      getWorkspaceProjectByProjectId,
      ensureWorkspaceProject,
    },
    amrWorkspaceScope: {
      isSignedIn: async () => {
        const appConfig = await readAppConfig(RUNTIME_DATA_DIR).catch(
          () => ({}),
        );
        return readVelaLoginStatus(
          process.env,
          agentCliEnvForAgent(appConfig.agentCliEnv, 'amr'),
        ).loggedIn;
      },
    },
    authorizeProjectRequest,
  });

  // Each routine fire resolves an agent, prepares project/conversation state,
  // and dispatches into the same chat runner used by manual runs.
  routineService.setRunHandler(async ({ routine, trigger, startedAt, runId }) => {
    const appConfig = await readAppConfig(RUNTIME_DATA_DIR);
    let agentId = routine.agentId
      || (typeof appConfig.agentId === 'string' && appConfig.agentId ? appConfig.agentId : null);
    if (!agentId) {
      const agents = await detectAgents(appConfig.agentCliEnv ?? {}).catch(() => []);
      agentId = agents.find((agent) => agent.available)?.id ?? null;
    }
    if (!agentId) {
      throw new Error('No available agent is configured. Choose an agent in Settings first.');
    }

    const now = startedAt;
    const storedRoutineWorkspaceScope =
      normalizePersistedAutomationWorkspaceScope(routine.context.workspaceScope);
    const routineContext = normalizeRunContextSelection(routine.context);
    const routineSkillId = routine.skillId ?? routineContext.skillIds?.[0] ?? null;
    const contextMetadata = {
      ...(routineContext.pluginIds?.length
        ? {
            contextPlugins: routineContext.pluginIds.map((id) => {
              const plugin = getInstalledPlugin(db, id);
              return {
                id,
                title: plugin?.title ?? id,
                ...(plugin?.manifest?.description ? { description: plugin.manifest.description } : {}),
              };
            }),
          }
        : {}),
      ...(routineContext.mcpServerIds?.length
        ? { contextMcpServers: routineContext.mcpServerIds.map((id) => ({ id })) }
        : {}),
      ...(routineContext.connectorIds?.length
        ? { contextConnectors: routineContext.connectorIds.map((id) => ({ id, name: id })) }
        : {}),
    };
    const stamp = formatLocalProjectTimestamp(new Date(now).toISOString());
    let projectId;
    let projectName;
    const scheduledPlaceholderProjectId = `routine-pending-project-${runId}`;
    const scheduledPlaceholderConversationId = `routine-pending-conv-${runId}`;
    let createdProjectId: string | null = null;
    let createdConversationId: string | null = null;
    let previousProjectSnapshotId: string | null = null;
    const createRoutineProject = () => {
      if (createdProjectId) return;
      projectId = `routine-${randomUUID()}`;
      projectName = `${routine.name} · ${stamp}`;
      insertProject(db, {
        id: projectId,
        name: projectName,
        skillId: routineSkillId,
        // A background routine has no live request authority from which to
        // prove an ambient app default. Persist no brand for a new project;
        // reused projects carry their own already-persisted selection.
        designSystemId: null,
        pendingPrompt: null,
        metadata: {
          kind: 'other',
          intent: 'automation',
          automationId: routine.id,
          routineId: routine.id,
          trigger,
          ...contextMetadata,
        },
        createdAt: now,
        updatedAt: now,
      });
      bindProjectToPersistedAutomationWorkspace(
        (input) => ensureWorkspaceProject(db, input),
        storedRoutineWorkspaceScope,
        projectId,
        now,
      );
      createdProjectId = projectId;
    };
    if (routine.target.mode === 'reuse') {
      const project = getProject(db, routine.target.projectId);
      if (!project) throw new Error(`Routine target project ${routine.target.projectId} not found`);
      assertSandboxProjectRootAvailable(project.metadata);
      projectId = project.id;
      projectName = project.name;
      previousProjectSnapshotId = project.appliedPluginSnapshotId ?? null;
    }

    let conversationId = `routine-conv-${randomUUID()}`;
    let conversationCreatedEvent: ProjectConversationCreatedSsePayload | null = null;
    const routineConversationTitle = () => routine.target.mode === 'reuse'
      ? `${routine.name} · ${stamp}`
      : projectName;
    const createRoutineConversation = () => {
      if (createdConversationId) return;
      if (!projectId) createRoutineProject();
      if (!projectId) throw new Error('Routine project could not be prepared');
      conversationId = `routine-conv-${randomUUID()}`;
      insertConversation(db, {
        id: conversationId,
        projectId,
        title: routineConversationTitle(),
        createdAt: now,
        updatedAt: now,
      });
      createdConversationId = conversationId;
      conversationCreatedEvent = {
        type: 'conversation-created',
        projectId,
        conversationId,
        title: routineConversationTitle(),
        createdAt: now,
      };
    };

    const assistantMessageId = `routine-assistant-${randomUUID()}`;
    let resolvedRoutineSnapshot = null;
    // Tracks any snapshot id that `resolvePluginSnapshot()` already pinned
    // to the reused project before the resolver threw on a later linking
    // step. `finalizeOk()` performs `linkSnapshotToProject()` BEFORE
    // `linkSnapshotToConversation()` / `linkSnapshotToRun()`, so a failure
    // mid-resolve can leave `projects.applied_plugin_snapshot_id` repointed
    // at a snapshot the routine never durably claimed. The rollback path in
    // `discard()` falls back to this id when `resolvedRoutineSnapshot` is
    // still null so the reused project pin is restored either way.
    let partiallyAppliedSnapshotId: string | null = null;
    const primaryPluginId = routineContext.pluginIds?.[0] ?? null;
    const resolveRoutinePluginSnapshot = async () => {
      if (!primaryPluginId || resolvedRoutineSnapshot) return;
      const routineProjectBinding = getWorkspaceProjectByProjectId(db, projectId);
      const routinePlugin = await getWorkspacePluginForRequest(
        db,
        primaryPluginId,
        routineProjectBinding?.workspaceId
          ? String(routineProjectBinding.workspaceId)
          : null,
        typeof routineProjectBinding?.createdByWorkspaceMemberId === 'string'
          ? routineProjectBinding.createdByWorkspaceMemberId
          : null,
      );
      if (!routinePlugin) {
        throw new Error(
          `Automation plugin ${primaryPluginId} is not visible to the persisted project owner`,
        );
      }
      const registry = await loadPluginRegistryView(
        routineProjectBinding?.workspaceId
          ? {
              workspaceId: String(routineProjectBinding.workspaceId),
              workspaceMemberId:
                typeof routineProjectBinding.createdByWorkspaceMemberId === 'string'
                  ? routineProjectBinding.createdByWorkspaceMemberId
                  : null,
            }
          : undefined,
      );
      const projectSnapshotBefore = routine.target.mode === 'reuse'
        ? getProject(db, routine.target.projectId)?.appliedPluginSnapshotId ?? null
        : null;
      const persistedDesignSystemId = getProject(db, projectId)?.designSystemId ?? null;
      if (
        persistedDesignSystemId
        && !registry.designSystems.some((system) => system.id === persistedDesignSystemId)
      ) {
        throw new Error(
          `Automation design system ${persistedDesignSystemId} is not visible to the persisted project owner`,
        );
      }
      let resolved;
      try {
        resolved = resolvePluginSnapshot({
          db,
          body: {
            pluginId: primaryPluginId,
            pluginInputs: { prompt: routine.prompt },
          },
          projectId,
          conversationId,
          registry,
          activeProjectDesignSystem:
            typeof persistedDesignSystemId === 'string' && persistedDesignSystemId.length > 0
              ? { id: persistedDesignSystemId }
              : undefined,
        });
      } catch (resolverError) {
        // `resolvePluginSnapshot()` may have already updated the reused
        // project's pin via `linkSnapshotToProject()` before throwing on
        // `linkSnapshotToConversation()` (or `linkSnapshotToRun()`). Capture
        // whatever pin it left behind so `discard()` can roll it back even
        // though `resolvedRoutineSnapshot` will stay null.
        if (routine.target.mode === 'reuse') {
          const after = getProject(db, routine.target.projectId)?.appliedPluginSnapshotId ?? null;
          if (after && after !== projectSnapshotBefore) {
            partiallyAppliedSnapshotId = after;
          }
        }
        throw resolverError;
      }
      if (resolved && !resolved.ok) {
        // Non-throwing resolver failures cannot have called `finalizeOk()`,
        // so the project pin is still the previous one — nothing to roll
        // back beyond the loser cleanup the caller will perform.
        throw new Error(`Automation plugin ${primaryPluginId} could not be applied: ${JSON.stringify(resolved.body)}`);
      }
      resolvedRoutineSnapshot = resolved;
    };
    const run = design.runs.create({
      projectId: projectId ?? scheduledPlaceholderProjectId,
      conversationId: createdConversationId ? conversationId : scheduledPlaceholderConversationId,
      assistantMessageId,
      clientRequestId: `routine-${trigger}-${randomUUID()}`,
      agentId,
      mediaExecution: defaultMediaExecutionPolicy(),
      ...(resolvedRoutineSnapshot?.ok
        ? {
            appliedPluginSnapshotId: resolvedRoutineSnapshot.snapshotId,
            pluginId: resolvedRoutineSnapshot.snapshot.pluginId,
          }
        : {}),
    });
    const persistPreparedRun = async (routineRun = null) => {
      if (!projectId) {
        createRoutineProject();
      }
      if (projectId) {
        run.projectId = projectId;
        const preparedProject = getProject(db, projectId);
        run.projectMetadata =
          preparedProject?.metadata && typeof preparedProject.metadata === 'object'
            ? preparedProject.metadata
            : null;
        if (routineRun) {
          routineRun.projectId = projectId;
        }
      }
      createRoutineConversation();
      run.conversationId = conversationId;
      if (routineRun) {
        routineRun.conversationId = conversationId;
        routineRun.agentRunId = run.id;
      }
      await resolveRoutinePluginSnapshot();
      if (resolvedRoutineSnapshot?.ok) {
        run.appliedPluginSnapshotId = resolvedRoutineSnapshot.snapshotId;
        run.pluginId = resolvedRoutineSnapshot.snapshot.pluginId;
        const { linkSnapshotToRun } = await import('./plugins/snapshots.js');
        linkSnapshotToRun(db, resolvedRoutineSnapshot.snapshotId, run.id);
      }
      upsertMessage(db, conversationId, {
        id: `routine-user-${run.id}`,
        role: 'user',
        content: routine.prompt,
      });
      upsertMessage(db, conversationId, {
        id: assistantMessageId,
        role: 'assistant',
        content: '',
        agentId,
        agentName: getAgentDef(agentId)?.name ?? agentId,
        runId: run.id,
        runStatus: 'queued',
        startedAt: now,
      });
    };

    const modelPrefs = appConfig.agentModels?.[agentId] ?? {};
    const start = () => {
      // Notify any open `ProjectView` only after the routine run row has
      // been accepted and preparation has completed, so failed setup does not
      // surface phantom conversations (#1361).
      if (conversationCreatedEvent) emitProjectEvent(projectId, conversationCreatedEvent);
      const persistedDesignSystemId = getProject(db, projectId)?.designSystemId ?? null;
      design.runs.start(run, () => startChatRun({
        agentId,
        projectId,
        conversationId: run.conversationId,
        assistantMessageId: run.assistantMessageId,
        clientRequestId: run.clientRequestId,
        skillId: routineSkillId,
        designSystemId: persistedDesignSystemId,
        context: routineContext,
        model: modelPrefs.model ?? null,
        reasoning: modelPrefs.reasoning ?? null,
        serviceTier: modelPrefs.serviceTier ?? null,
        message: routine.prompt,
        systemPrompt: [
          `You are running an unattended scheduled routine named "${routine.name}".`,
          'Do not ask follow-up questions, do not emit <question-form>, and do not wait for user input. Pick reasonable defaults and finish the task.',
        ].join('\n'),
      }, run, { unattended: true }));
    };

    // Tear-down for the case where the durable routine_run row was never
    // inserted (sibling daemon won the slot, or insertRun threw). The
    // in-memory chat run was created speculatively above, but the deferred
    // `persistPreparedRun()` has not run yet — so no project / conversation
    // / snapshot writes have to be rolled back. Dropping the run keeps it
    // off `/api/runs` instead of leaving a phantom canceled entry there.
    const discardUnstarted = () => {
      design.runs.drop(run);
    };

    const discard = () => {
      if (typeof run.projectId === 'string' && run.projectId.startsWith('routine-pending-')) {
        run.projectId = null;
      }
      if (typeof run.conversationId === 'string' && run.conversationId.startsWith('routine-pending-')) {
        run.conversationId = null;
      }
      design.runs.finish(run, 'canceled');
      if (routine.target.mode === 'reuse') {
        // Prefer the fully-resolved snapshot id; fall back to whatever id
        // `resolvePluginSnapshot()` left pinned on the project if it threw
        // partway through linking — see the comment on
        // `partiallyAppliedSnapshotId` above.
        const snapshotIdToDiscard =
          resolvedRoutineSnapshot?.ok
            ? resolvedRoutineSnapshot.snapshotId
            : partiallyAppliedSnapshotId;
        if (snapshotIdToDiscard) {
          restoreProjectSnapshotLink(
            db,
            projectId,
            snapshotIdToDiscard,
            previousProjectSnapshotId,
            run.id,
          );
        }
      }
      if (createdConversationId) {
        deleteConversation(db, createdConversationId);
      }
      if (createdProjectId) {
        dbDeleteProject(db, createdProjectId);
      }
    };

    const completion = (async () => {
      const finalStatus = await design.runs.wait(run);
      const failureError = finalStatus.status === 'failed'
        ? (typeof finalStatus.error === 'string' && finalStatus.error.trim() ? finalStatus.error.trim() : null)
        : null;
      const failureErrorCode = finalStatus.status === 'failed'
        ? (typeof finalStatus.errorCode === 'string' && finalStatus.errorCode.trim() ? finalStatus.errorCode.trim() : null)
        : null;
      if (failureError) {
        appendMessageStatusEvent(db, assistantMessageId, {
          label: 'error',
          detail: failureError,
        });
      }
      db.prepare(`UPDATE messages SET run_status = ?, ended_at = ? WHERE id = ?`)
        .run(finalStatus.status, Date.now(), assistantMessageId);
      let evolutionSummary = '';
      if (finalStatus.status === 'succeeded' && routineContext.connectorIds?.length) {
        try {
          const evolution = await ingestRoutineConnectorEvolution(RUNTIME_DATA_DIR, {
            routine,
            runId,
            trigger,
            status: finalStatus.status,
            projectId,
            conversationId,
            agentRunId: run.id,
            summary: `Routine "${routine.name}" ${finalStatus.status}.`,
            connectorIds: routineContext.connectorIds,
            messages: listMessages(db, conversationId),
          });
          if (evolution?.proposals?.length) {
            evolutionSummary = ` Created ${evolution.proposals.length} self-evolution proposal(s) from connector context.`;
          }
        } catch (error) {
          evolutionSummary = ` Connector self-evolution ingestion failed: ${error instanceof Error ? error.message : String(error)}.`;
        }
      }
      return {
        status: finalStatus.status,
        summary: failureError
          ? `Routine "${routine.name}" failed: ${failureError}`
          : `Routine "${routine.name}" ${finalStatus.status}.${evolutionSummary}`,
        error: failureError ?? undefined,
        errorCode: failureErrorCode ?? undefined,
      };
    })();

    return {
      projectId: run.projectId,
      conversationId: run.conversationId,
      agentRunId: run.id,
      completion,
      prepare: persistPreparedRun,
      start,
      discard,
      discardUnstarted,
    };
  });
  routineService.start();

  assertServerContextSatisfiesRoutes({
    db,
    design,
    http: httpDeps,
    paths: pathDeps,
    ids: idDeps,
    uploads: uploadDeps,
    node: nodeDeps,
    projectStore: projectStoreDeps,
    authorizeProjectRequest,
    authorizeProjectToolRequest,
    isApiTokenAuthorization,
    projectFiles: projectFileDeps,
    conversations: conversationDeps,
    templates: templateDeps,
    status: projectStatusDeps,
    events: projectEventDeps,
    imports: importDeps,
    exports: projectExportDeps,
    artifacts: artifactDeps,
    documents: { buildDocumentPreview },
    auth: authDeps,
    liveArtifacts: liveArtifactDeps,
    deploy: deployDeps,
    media: mediaDeps,
    appConfig: appConfigDeps,
    orbit: orbitDeps,
    nativeDialogs: nativeDialogDeps,
    research: researchDeps,
    mcp: { pendingAuth: mcpPendingAuth, daemonUrlRef },
    hdwClient: hdwCloudClient,
    cloudResourceAccess: { readDirectory: fetchWorkspaceDirectoryForAccountSurface, resolveScope: resolveTeamResourceScope },
    plugins: {
     connectorService,
      detectSkillPluginCandidateOnRunSuccess: detectSkillPluginCandidateForRun,
     firePipelineForRun,
     loadPluginRegistryView,
     renderPluginBriefTemplate,
   },
   resources: {
      listAllSkills,
      listAllDesignTemplates,
      listAllSkillLikeEntries,
      mimeFor,
    },
    routines: { routineService },
    projectPreviewScopes,
    validation: validationDeps,
    finalize: finalizeDeps,
    handoff: handoffDeps,
    chat: { prepareOdNextInitialPromptBundle, startChatRun },
    messages: {
      pinAssistantMessageOnRunCreate,
      reconcileAssistantMessageOnRunEnd,
    },
    agents: agentDeps,
    critique: critiqueDeps,
    openDesignPublicMetadata,
    lifecycle: { isDaemonShuttingDown: () => daemonShuttingDown },
  });

  registerRoutineRoutes(app, {
    db,
    paths: { RUNTIME_DATA_DIR },
    routines: { routineService },
  });

  // proxy routes (anthropic / openai / azure / google / ollama) live
  // in chat-routes.ts now — garnet had a partial duplicate here that
  // referenced helpers (rejectPluginInProxyBody, extractGeminiText, …)
  // dropped during the reconcile merge. Deleted to fix the BYOK crash.
  // Restore the plugin-runs-must-go-through-daemon gate by adding it
  // to chat-routes.ts if needed.


  registerChatRoutes(app, {
    db,
    design,
    http: httpDeps,
    authorizeProjectRequest,
    paths: pathDeps,
    chat: { prepareOdNextInitialPromptBundle, startChatRun },
    agents: agentDeps,
    critique: critiqueDeps,
    appConfig: { readAppConfig },
    validation: validationDeps,
    lifecycle: { isDaemonShuttingDown: () => daemonShuttingDown },
    telemetry: { reportFinalizedMessage, reportFeedback },
  });

  registerStaticSpaFallback(app, staticDir);

  // Wait for `listen` to bind so callers always see the resolved URL —
  // critical when port=0 (ephemeral port) and when the embedding sidecar
  // needs to advertise the port to a parent process before any request
  // can flow. Three callers depend on this contract:
  //   - `apps/daemon/src/cli.ts`            → expects `{ url, server, shutdown }`
  //   - `apps/daemon/sidecar/server.ts`     → expects `{ url, server }`
  //   - `apps/daemon/tests/version-route.test.ts` → expects `{ url, server }`
  return await new Promise((resolve, reject) => {
    let daemonShutdownStarted = false;
    const clearTerminalTelemetryFallbackTimers = () => {
      for (const timer of terminalTelemetryFallbackTimers) clearTimeout(timer);
      terminalTelemetryFallbackTimers.clear();
    };
    const cleanupDaemonBackgroundWork = () => {
      clearTerminalTelemetryFallbackTimers();
      telemetry.disposeFatalHandlers();
      composioConnectorProvider.stopCatalogRefreshLoop();
      orbitService.stop();
      routineService?.stop();
      clearInterval(teamResourcesPollTimer);
      collabPublishWatcher.dispose();
      workspaceHubSubscriptions?.dispose();
      hubEventRefreshes.dispose();
      workspaceDirectoryRefreshes.dispose();
      workspaceBillingRuntime.dispose();
      proactiveContentPull.dispose();
      collabCloud?.dispose();
    };
    const shutdownDaemonRuns = async () => {
      if (daemonShutdownStarted) return;
      daemonShutdownStarted = true;
      daemonShuttingDown = true;
      await shutdownApplicationBuilds(PROJECTS_DIR);
      clearTerminalTelemetryFallbackTimers();
      await design.runs.shutdownActive({ graceMs: resolveChatRunShutdownGraceMs() });
      shutdownCodexAppServers();
      await terminalService.shutdownActive();
      await developerTools.shutdown();
      await gitRuntimeSync.shutdown();
      await browserSessionService.shutdownActive();
      await taskBrowser.shutdown();
      await design.analytics.shutdown();
    };
    let server;
    try {
      server = app.listen(port, host);
      server.once('listening', () => {
        // Widen the between-request idle window so kept-alive sockets
        // belonging to chat/SSE clients survive the gaps between bursts.
        //
        // Node's `keepAliveTimeout` (default 5s) only arms *after* a
        // response finishes writing, bounding the idle gap before the next
        // request on the same socket — it does not fire while an SSE
        // response is still streaming. A streaming `/api/runs/:id/events`
        // response stays open until the agent finishes, so middlebox idle
        // timers (nginx, socat/docker bridges, EC2 SG NAT) are typically
        // the proximate cause when an SSE stream drops; this listener-
        // side change cannot extend a connection past those middleboxes.
        //
        // What it *does* fix: chat clients that pipeline multiple requests
        // on the same TCP socket (status polls, run-status fetches, the
        // initial GET before the SSE upgrade). With the default 5s window
        // a sluggish client can lose the connection between two normal
        // calls and reconnect-storm. 120s aligns with the in-band
        // SSE_KEEPALIVE_INTERVAL_MS (25s) so kept-alive sockets used
        // around an SSE stream stay warm across reasonable client pauses.
        //
        // `headersTimeout` must exceed `keepAliveTimeout` per the Node
        // docs; otherwise a slow-loris client can stall request parsing.
        server.keepAliveTimeout = 120_000;
        server.headersTimeout = 125_000;
        const address = server.address();
        // `address()` can in theory return `string | AddressInfo | null`. For
        // a TCP listener it's always `AddressInfo` with a `.port` — the guard
        // is belt-and-braces so an unexpected null never silently produces a
        // `http://127.0.0.1:0` URL that callers would then try to fetch.
        const boundPort =
          address && typeof address === 'object' ? address.port : null;
        if (!boundPort) {
          reject(
            new Error(
              `[od] daemon failed to resolve listening port (address=${JSON.stringify(address)})`,
            ),
          );
          return;
        }
        resolvedPort = boundPort;
        // When binding to all interfaces report localhost for local callers;
        // when binding to a specific address (e.g. a Tailscale IP) report that
        // address so remote callers and the sidecar use the correct URL.
        const reportHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
        const url = `http://${reportHost}:${resolvedPort}`;
        if (!returnServer) {
          console.log(`[od] daemon listening on ${url}`);
        }
        daemonUrl = url;
        resolve(returnServer ? {
          url,
          server,
          shutdown: shutdownDaemonRuns,
          routeInventory: getRouteRegistrationInventory(app),
        } : url);
        communityCatalogReady = seedHdwCommunityMarketplace();
      });
    } catch (error) {
      cleanupDaemonBackgroundWork();
      reject(error);
      return;
    }
    server.once('close', () => {
      void shutdownDaemonRuns().finally(cleanupDaemonBackgroundWork);
    });
    // `app.listen` throws synchronously when the port is already in use on
    // some Node versions, but emits an `error` event on others (and for
    // EACCES / EADDRNOTAVAIL even on the same Node). Wire the event so the
    // returned Promise always settles instead of hanging forever.
    server.on('error', (error) => {
      cleanupDaemonBackgroundWork();
      reject(error);
    });
  });
}

function randomId() {
  return randomUUID();
}

function sanitizeSlug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}
