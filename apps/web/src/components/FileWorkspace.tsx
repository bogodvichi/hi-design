import type { HtmlDeliveryActions } from './HtmlDeliveryPreview';
import { userFacingError } from '../utils/userFacingError';
import { notifyToast } from './toast-context';
import { memo, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type CSSProperties, type ReactNode } from 'react';
import { Button, FileTabsViewport } from '@open-design/components';
import { FileTabNavigation } from './workspace/file-tab-navigation';
import { useGitConnection } from './workspace/useGitConnection';
import fileTabStyles from './FileTab.module.css';
import workspaceStyles from './FileWorkspace.module.css';
import panelControls from './WorkspacePanelControls.module.css';
import { WorkspaceFullViewToggle } from './WorkspaceFullViewToggle';
import { createPortal } from 'react-dom';
import type { DesignSystemEditClickProps, TrackingArtifactKind, TrackingProjectKind } from '@open-design/contracts/analytics';
import type { ProjectGitContextFile } from '@open-design/contracts';
import { useAnalytics } from '../analytics/provider';
import {
  trackFileManagerClick,
  trackDesignSystemEditClick,
  trackFileUploadResult,
  trackPageView,
  trackTabLauncherClick,
  trackSketchSaveResult,
  trackSketchExportResult,
} from '../analytics/events';
import { deriveUploadCohort } from '../analytics/upload-tracking';
import { useI18n, useT } from '../i18n';
import { artifactRendererRegistry } from '../artifacts/renderer-registry';
import { useStableHandler } from '../lib/use-stable-handler';
import { useModalConfirmation } from './useModalConfirmation';
import { isMacPlatform } from '../utils/platform';
import { checkOfflinePreviewFileExists, deleteProjectFile, fetchProjectFileText, fetchProjectFolders, fetchProjectGitContextFiles, fetchProjectGitContextHtmlPreviewStatus, fetchProjectHtmlPreviewStatus, projectFileUrl, projectRawUrl, createProjectFolder, deleteProjectFolder, renameProjectFile, startDesignSystemTokenContractRebuildJob, updateDesignSystemDraft, type ProjectHtmlPreviewStatusResult, type UploadProjectFilesResult, uploadProjectFiles, writeProjectBase64File, writeProjectTextFile } from '../providers/registry';
import type { Dict } from '../i18n/types';
import { STAGE_ATTACHMENT_EVENT, type StageAttachmentEventDetail } from './ChatComposer';
import { registerNavigationGuard } from '../router';
import { downloadDesignSystemArchive, downloadProjectArchive } from '../runtime/exports';
import { finalizeBrandProject } from '../runtime/brands';
import { deriveFileOps, type FileOpEntry } from '../runtime/file-ops';
import { parseDesignMd } from '../runtime/design-md-parse';
import { deleteBrandImage, deleteBrandLogo, readDesignMd, replaceDesignMdColorAtIndex } from '../runtime/kit-edit';
import { latestTodosFromEvents, type TodoItem } from '../runtime/todos';
import { deliverableSlideNavForActiveFile, isSlideNavDeliverableNow } from '../runtime/slide-nav';
import { buildSrcdoc } from '../runtime/srcdoc';
import { useDesignKit, hostnameOf, type KitColor } from '../runtime/design-kit';
import { useKitModuleUpload } from '../runtime/kit-upload';
import {
  appendResourceQuery,
  workspaceIdentityCacheKey,
} from '../collab/workspace-identity';
import {
  DesignKitView,
  type DesignKitActionFeedbackTone,
  type HeaderMenuAction,
} from './DesignKitView';
import {
  type AgentEvent,
  type AgentInfo,
  type AppConfig,
  type ChatAttachment,
  type ChatCommentAttachment,
  type Conversation,
  conversationIdFromSideChatTabId,
  isSideChatTabId,
  isTerminalTabId,
  terminalIdFromTabId,
  liveArtifactSummaryToWorkspaceEntry,
  type LiveArtifactSummary,
  type LiveArtifactEventItem,
  type LiveArtifactWorkspaceEntry,
  type OpenTabsState,
  type ProjectBrowserWorkspaceTab,
 type PreviewComment,
 type PreviewCommentTarget,
 type PreviewCommentStatus,
 type DesignSystemSummary,
  type ProjectMetadata,
  type ProjectFile,
  type ProjectFolder,
} from '../types';
import { type DevelopmentAction, type WorkspaceCollabContext, type WorkspaceContextItem } from '@open-design/contracts';
import {
  notifyTeamProjectsChanged,
  TEAM_PROJECTS_CHANGED_EVENT,
} from '../collab/useWorkspaceContext';
import { useProjectCollabContext } from '../collab/collab-context';
import { useServiceThumbnails } from './design-files/service-thumbnails';
import { createTerminal, killTerminal, moveWorkspaceProject } from '../state/projects';
import { MoveToTeamConfirmDialog, moveConfirmSkipped } from './MoveToTeamConfirmDialog';
import { MoveToTeamTreeDialog, type TeamTreeSelection } from './MoveToTeamTreeDialog';
import {
  DesignFilesPanel,
  type DesignFilesNavState,
  type PreviewServiceCardState,
} from './DesignFilesPanel';
import {
  DesignBrowserPanel,
  labelFromUrl,
  normalizeBrowserAddress,
  type BrowserPageSnapshotToastEvent,
  type BrowserPageInfo,
} from './DesignBrowserPanel';
import { DEVELOPMENT_PREVIEW_TAB_ID, type DevelopmentPreviewEditing } from './design-browser-tools';
import { fileTabLabels } from './design-files/fileName';
import { fileDisplayType, sectionLabel, type FileDisplayType } from './design-files/fileSection';
import { FileSectionIcon } from './design-files/FileSectionIcon';
import { isProjectHtmlFile } from './project-file-html';
import { isHiddenCompiledArtifactReceiptPath } from './design-files/artifactOutputVisibility';
import {
  isGitContextFile,
  mergeGitContextFiles,
  workspaceFileSourceKey,
} from './design-files/gitContextFiles';
import type { PluginFolderAgentAction } from './design-files/pluginFolderActions';
import { designSystemGithubEvidenceState, repoConnectCopy } from './design-system-github-evidence';
import { APP_CHROME_FILE_ACTIONS_ID } from './AppChromeHeader';
import {
  FileViewer,
  LiveArtifactViewer,
  type PreviewCommentActivationRequest,
} from './FileViewer';
import { useIframeKeepAlivePool } from './IframeKeepAlivePool';
import { PUBLISHED_READONLY_PREVIEW_KEY } from './published-readonly-preview';
import { Icon, type IconName } from './Icon';
import { RemixIcon } from './RemixIcon';
import { projectIsSharedWithWorkspace } from '../collab/project-shared-status';
import { FileSyncBadge, type FileSyncBadgeState } from '../collab/FileSyncBadge';
import { Toast } from './Toast';
import { TabLauncherMenu } from './workspace/TabLauncherMenu';
import { buildLauncherActions, type LauncherContext } from './workspace/tab-launcher';
import { SideChatTab, type ActiveConversationChatState } from './workspace/SideChatTab';
import { TerminalViewer } from './workspace/TerminalViewer';
import { localizePluginDescription } from './plugins-home/localization';
import { LiveArtifactBadges } from './LiveArtifactBadges';
import { MissingBrandFontsBanner } from './MissingBrandFontsBanner';
import {
  emptySketchScene,
  isSketchJsonFileName,
  parseSketchWorkspaceDocument,
  serializeExcalidrawSketchScene,
  type ExcalidrawSketchScene,
  type SketchItem,
} from './sketch-model';
import type { ChatMessage } from '../types';
import type { CommentSendResult } from './comment-send-result';

const SketchEditor = lazy(() => import('./SketchEditor').then(module => ({ default: module.SketchEditor })));

const EMPTY_HTML_PREVIEW_STATUS: ProjectHtmlPreviewStatusResult = {
  status: {},
  moduleHtml: {},
  multiViewHtml: {},
};

type TranslateFn = (key: keyof Dict, vars?: Record<string, string | number>) => string;

function syncInertAttribute(element: HTMLElement | null, inert: boolean): void {
  if (!element) return;
  // React 18 treats `inert` as an unknown string attribute while React 19
  // treats it as boolean. Updating the standard DOM attribute directly keeps
  // retained viewers accessible in both runtimes without either warning.
  element.toggleAttribute('inert', inert);
}

export interface FileRefreshResult {
  acceptedGeneration: number | null;
}

export async function settleManualEditExit(
  exit: () => Promise<boolean>,
): Promise<boolean> {
  try {
    return await exit();
  } catch {
    return false;
  }
}

export async function settleManualEditFiles(
  fileNames: Iterable<string>,
  settle: (fileName: string) => Promise<boolean>,
): Promise<boolean> {
  const results = await Promise.all([...new Set(fileNames)].map((fileName) => settle(fileName)));
  return results.every(Boolean);
}

export function projectFileDeletePath(files: readonly ProjectFile[], requestedName: string): string {
  const byName = files.find((file) => file.name === requestedName);
  if (byName) return byName.path?.trim() || byName.name;
  const byPath = files.find((file) => file.path === requestedName);
  return byPath?.path?.trim() || requestedName;
}

interface Props {
  projectId: string;
  projectKind: TrackingProjectKind;
  projectName?: string;
  irdmsProjectName?: string;
  projectFramework?: 'vue' | 'other' | null;
  gitBranch?: ProjectMetadata['defaultGitBranch'];
  // Basename of the project's chosen working directory (e.g. "openclaw").
  // Threaded to DesignFilesPanel as the breadcrumb root label. Undefined for
  // default-storage projects.
  rootDirName?: string;
  /** Current daemon preview URL; null/undefined means the service is unavailable. */
  previewServiceUrl?: string | null;
  /** Preview-service card state threaded to DesignFilesPanel. */
  previewService?: PreviewServiceCardState | null;
  /** Opens the current preview in the workspace browser tab. */
  onOpenPreviewService?: (url: string) => void;
  /** Force-captures a fresh service cover when the card is opened. */
  onCapturePreviewCover?: () => void;
  /** Reports the service instance whose live frame finished loading. */
  onPreviewServiceFrameReady?: (instanceKey: string) => void;
  // True while a working-dir replace is reindexing; shows a loading state.
  reloading?: boolean;
  /** Absolute on-disk project directory (from GET /api/projects/:id). Used by
   * the Design Files panel's "copy absolute path" action. */
  resolvedDir?: string | null;
  files: ProjectFile[];
  /** File list accepted for the current workspace authority, including unlisted preview assets. */
  previewProjectFiles?: readonly ProjectFile[];
  liveArtifacts: LiveArtifactSummary[];
  filesRefreshKey?: number;
  filesGeneration?: number;
  onRefreshFiles: (
    options?: { fresh?: boolean },
  ) => Promise<FileRefreshResult | void> | FileRefreshResult | void;
  isDeck: boolean;
  streaming?: boolean;
  previewRunActive?: boolean;
  commentQueueOnSend?: boolean;
  commentSendDisabled?: boolean;
  openRequest?: WorkspaceOpenRequest | null;
  browserOpenRequest?: BrowserOpenRequest | null;
  browserCloseRequest?: BrowserCloseRequest | null;
  // Browser tab whose <webview> must stay mounted even while another workspace
  // tab is active. Set for programmatic brand extraction: the chat "Continue
  // extraction" handler reads the live, post-wall DOM out of this tab's webview,
  // so tearing it down on a tab switch (or a refresh-driven remount) would
  // silently drop the read back to a re-walled server fetch.
  pinnedBrowserTabId?: string | null;
  // Open the named file AND surface its Share/Export menu. Drives the chat-side
  // "Share" next-step action without a dedicated share backend.
  shareRequest?: { name: string; nonce: number } | null;
  // Open the named file AND surface its Download/Export menu. Drives the
  // chat-side "Download" next-step action.
  downloadRequest?: { name: string; nonce: number } | null;
  // Flip a deck preview to a given slide when a queued chat send starts. Mirrors
  // `shareRequest`: the named file is activated (if open) and the matching
  // FileViewer consumes the nonce to navigate.
  slideNavRequest?: { name: string; slideIndex: number; nonce: number } | null;
  liveArtifactEvents?: LiveArtifactEventItem[];
  designSystemActivityEvents?: AgentEvent[];
  // Persisted set of open tabs + active tab. Owned by ProjectView so the
  // daemon's SQLite store can hold the source of truth and survive reloads.
  tabsState: OpenTabsState;
  onTabsStateChange: (next: OpenTabsState) => void;
  previewComments?: PreviewComment[];
  onSavePreviewComment?: (target: PreviewCommentTarget, note: string, attachAfterSave: boolean, commentId?: string, parentId?: string) => Promise<PreviewComment | null>;
  onReplyPreviewComment?: (comment: PreviewComment, replyText: string) => Promise<PreviewComment | null> | Promise<void> | void;
  onRemovePreviewComment?: (commentId: string) => Promise<boolean>;
  onChangeCommentStatus?: (commentId: string, status: PreviewCommentStatus) => void | Promise<void>;
  onReorderPreviewComment?: (commentId: string, sortKey: number) => Promise<void>;
  onSendBoardCommentAttachments?: (attachments: ChatCommentAttachment[]) => Promise<CommentSendResult> | CommentSendResult;
  onBrandExtractionStopRequest?: () => void;
  onRequestBrowserUsePrompt?: (prompt: string) => void;
  htmlDelivery?: HtmlDeliveryActions;
  onAppendEditPrompt?: (prompt: string) => void;
  onDevelopmentPrompt?: (
    prompt: string,
    action: DevelopmentAction,
  ) => Promise<unknown> | unknown;
  onDevelopmentError?: (message: string) => void;
  developmentPreviewEditing?: DevelopmentPreviewEditing;
  onPluginFolderAgentAction?: (
    relativePath: string,
    action: PluginFolderAgentAction,
  ) => Promise<{ message?: string; url?: string } | void> | { message?: string; url?: string } | void;
  activePluginActionPaths?: Set<string>;
  hiddenPluginActionPaths?: Set<string>;
  collapsed?: boolean;
  designFilesControl?: ReactNode;
  focusMode?: boolean;
  onFocusModeChange?: (next: boolean) => void;
  /** In personal-project focus mode, keep the return action available
   * and expose chat expansion from its hover menu. */
  personalProject?: boolean;
  designSystemProject?: DesignSystemSummary | null;
  designSystemBrandId?: string | null;
  /**
   * False while a brand-extraction design system is still running, OR
   * (recvqb6mfyqXLD) the caller may not manage a team-synced design system
   * (`designSystemProject.canMutate === false`) — gates the Publish toggle,
   * DESIGN.md save, delete, and asset edit affordances below.
   */
  designSystemEditable?: boolean;
  /**
   * True only while a brand extraction is genuinely still generating —
   * distinct from `designSystemEditable` above, which also folds in
   * ownership. Drives the "Extracting design system…" status pill, which
   * must not read as "still extracting" over a finished, published design
   * system just because the viewer cannot manage it.
   */
  designSystemExtractionInProgress?: boolean;
  defaultDesignSystemId?: string | null;
  onSetDefaultDesignSystem?: (id: string | null) => Promise<void> | void;
  onDesignSystemsRefresh?: () => Promise<void> | void;
  onCreateDesignSystemFromProject?: () => void;
  createDesignSystemFromProjectBusy?: boolean;
  onDuplicateProject?: () => void;
  duplicateProjectBusy?: boolean;
  // Delete the backing project (and navigate away) for the design-system project
  // tab's "..." menu. Resolves to handleDeleteProject in App.
  onDesignSystemNeedsWork?: (
    sectionTitle: string,
    feedback: string,
    files: string[],
  ) => DesignSystemReviewAgentTask | void;
  designSystemReview?: ProjectMetadata['designSystemReview'];
  onDesignSystemReviewDecision?: (
    sectionTitle: string,
    decision: DesignSystemReviewDecision,
    details?: DesignSystemReviewDetails,
  ) => void;
  onUseDesignSystem?: (id: string, title: string) => Promise<void> | void;
  onConnectRepo?: () => void;
  githubConnected?: boolean;
  commentPortalId?: string;
  onCommentModeChange?: (active: boolean) => void;
  // Side Chat (`chat:<conversationId>` tab) wiring. Threaded from ProjectView
  // so a secondary ChatPane can render an already-open conversation tab without
  // FileWorkspace owning any chat state. All optional: a workspace mounted
  // without these simply does not render restored side-chat tabs. There is no
  // launcher affordance to create new side chats — only persisted `chat:` tabs
  // are restored.
  chatConfig?: AppConfig;
  chatAgentsById?: Map<string, AgentInfo>;
  handoffAgents?: AgentInfo[];
  handoffArtifactId?: string;
  handoffArtifactKind?: TrackingArtifactKind;
  metricsConsent?: boolean;
  installationId?: string | null;
  chatLocale?: string;
  conversations?: Conversation[];
  /** The primary chat's active conversation. */
  activeConversationId?: string | null;
  onSelectConversation?: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => Promise<boolean>;
  unreadConversationIds?: ReadonlySet<string>;
  onNewConversation?: () => void;
  activeConversationChat?: ActiveConversationChatState;
  onActiveContextChange?: (context: WorkspaceContextItem | null) => void;
  onFileContextActivate?: (path: string) => void;
  onWorkspaceContextsChange?: (contexts: WorkspaceContextItem[]) => void;
  messages?: ChatMessage[];
  artifactHtml?: string | null;
  conversationError?: string | null;
  // Contextual failure recovery, mirrored from the chat error card so the
  // preview surface can offer the same one-click fix (AMR authorize, terminal
  // sign-in) instead of a bare retry.
  onAuthorizeAndRetry?: (message: ChatMessage) => void;
  onLaunchTerminalAuth?: () => void;
  // Conversation id for the AMR promotion-card telemetry payload.
  conversationId?: string | null;
  // Project-level actions (settings, handoff, avatar menu) rendered at the
  // right end of the Design Files tab row. The former standalone chrome header
  // row was removed; these moved here alongside the FileViewer present/Share
  // portal that targets the same actions container.
  fileActionsBefore?: ReactNode;
  headerActions?: ReactNode;
  /**
   * Read-only view of a team-shared project. A member who received a project
   * shared to the team sees it single-writer/read-only (they can view and
   * comment but not edit files or drive artifact changes through chat). When
   * true, edit affordances are withheld and a notice explains why.
   */
  viewerOnly?: boolean;
  /** Dynamic fail-closed mutation gate. Defaults to viewerOnly for legacy callers. */
  mutationBlocked?: boolean;
  /** First-open placeholder: do not mount cached/write-capable workspace tabs. */
  materializationPending?: boolean;
  /** Optional override for the read-only notice text. */
  readonlyNotice?: string;
  downloadFailed?: boolean;
  onRetryDownload?: () => void;
  /**
   * Team-share file-sync state for the project. It is rendered on the Design
   * Files root tab and open design-file tabs (never terminal / side-chat /
   * browser tabs). `downloading` — a non-owner member's local copy has not
   * caught up to the published head. `uploading` — the owner's local edits
   * have not yet been published. Null once caught up / not a shared project.
   */
  fileSyncBadge?: FileSyncBadgeState | null;
  collabFileSyncBadge?: FileSyncBadgeState | null;
}

function noop(): void {}

function rejectRenameWhileMaterializing(): null {
  return null;
}

interface SketchState {
  version: number;
  rawItems: unknown[];
  discardRawItemsOnSave: boolean;
  items: SketchItem[];
  scene: ExcalidrawSketchScene;
  sourceKey?: string;
  dirty: boolean;
  persisted: boolean;
  loaded: boolean;
  saving: boolean;
  savedAt?: number;
}

function defaultSketchState(name: string, scene: ExcalidrawSketchScene = emptySketchScene(name)): SketchState {
  return {
    version: 2,
    rawItems: [],
    discardRawItemsOnSave: false,
    items: [],
    scene,
    dirty: false,
    persisted: false,
    loaded: true,
    saving: false,
  };
}

function loadedSketchStateFromDocument(
  doc: ReturnType<typeof parseSketchWorkspaceDocument>,
  sourceKey: string,
): SketchState {
  return {
    version: doc.version,
    rawItems: doc.rawItems,
    discardRawItemsOnSave: false,
    items: doc.items,
    scene: doc.scene,
    sourceKey,
    dirty: false,
    persisted: true,
    loaded: true,
    saving: false,
  };
}

function sketchFileSourceKey(projectId: string, file: Pick<ProjectFile, 'name' | 'path' | 'size' | 'mtime'>): string {
  return `${projectId}:${file.path ?? file.name}:${file.size}:${file.mtime}`;
}

function shouldKeepCurrentSketchState(
  current: SketchState | undefined,
  name: string,
  sourceKey: string,
  saveInFlight: Set<string>,
): boolean {
  if (!current) return false;
  if (!current.persisted) return true;
  if (current.dirty || current.saving || saveInFlight.has(name)) return true;
  return current.loaded && current.sourceKey === sourceKey;
}

export const DESIGN_FILES_TAB = '__design_files__';
export const DESIGN_SYSTEM_TAB = '__design_system__';

// Module-level default so a caller that omits `previewComments` doesn't mint
// a fresh [] every render — that identity feeds the memoized FileViewer.
const NO_PREVIEW_COMMENTS: PreviewComment[] = [];
const BROWSER_TAB_PREFIX = '__browser__:';
// Keep at most this many embedded-browser `<webview>`s mounted at once. Each is
// a full out-of-process Chromium guest (timers, JS, network, a GPU surface), so
// mounting every open browser tab made memory/CPU grow linearly with tab count.
// We keep an LRU of the most-recently-activated browser tabs live and unmount
// the rest; switching back to an evicted tab remounts (reloads) it.
const BROWSER_KEEPALIVE_CAP = 3;
// Keep a small LRU of already-opened HTML viewers mounted. Moving an iframe
// between a visible host and the global parking pool makes Chromium navigate
// it again even when `src` is byte-identical, so tab A -> tab B -> tab A used
// to refetch both artifacts and briefly return to a blank/loading preview.
const HTML_VIEWER_KEEPALIVE_CAP = 3;
const RETAINED_VIEWER_INACTIVE_STYLE = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  overflow: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} satisfies CSSProperties;
const SKETCH_AUTOSAVE_DELAY_MS = 800;

// Stable empty folder list so the render-phase project-switch reset is
// idempotent (passing a fresh `[]` each render would re-trigger the reset).
const EMPTY_PROJECT_FOLDERS: ProjectFolder[] = [];
const GIT_CONTEXT_POLL_INTERVAL_MS = 2_000;

/**
 * Compatibility fallback for daemons that predate `caseInsensitivePaths`.
 * New daemons report their own filesystem semantics and always take priority.
 */
function browserPathsAreCaseInsensitive(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as Navigator & {
    userAgentData?: { platform?: string };
  }).userAgentData?.platform || navigator.platform || '';
  return /win/i.test(platform);
}
type TabDropEdge = 'before' | 'after';
type BrowserWorkspaceTab = ProjectBrowserWorkspaceTab;
export interface WorkspaceOpenRequest {
  name: string;
  nonce: number;
  focusOnly?: boolean;
}
export interface BrowserOpenRequest {
  tabId?: string;
  url: string;
  nonce: number;
  /** Request a transient in-tab affordance after opening/focusing. */
  attentionAction?: 'download-page';
  /** Only foreground an EXISTING browser tab — do not navigate it. Used to wake
   *  a background-throttled webview before reading its DOM (brand browser
   *  assist) WITHOUT reloading the page and re-triggering an anti-bot wall. */
  focusOnly?: boolean;
  /** Refresh fallback: reload an already-open tab in place and foreground it,
   *  and open the tab when it is closed, so the latest source is on screen
   *  without the user having to click. A tab the user pointed at another
   *  origin is left untouched. */
  refreshIfOpen?: boolean;
}
export interface BrowserAttentionRequest {
  action: 'download-page';
  nonce: number;
}
/** Programmatically closes an already-open browser tab. Unlike a manual close,
 *  the tab is NOT pushed onto the "reopen closed tab" stack: the request is
 *  issued because the page behind it is gone (a stopped local preview), so
 *  reopening it would only restore a dead address. */
export interface BrowserCloseRequest {
  tabId: string;
  nonce: number;
}
/** Same origin, so an in-place reload can never navigate the tab elsewhere. */
function sameBrowserOrigin(left: string | undefined, right: string): boolean {
  const a = URL.parse(left ?? '');
  const b = URL.parse(right);
  return Boolean(a && b && a.origin === b.origin && a.origin !== 'null');
}
type WorkspaceOrderedTab =
  | { id: string; kind: 'browser'; browserTab: BrowserWorkspaceTab }
  | { id: string; kind: 'file'; name: string };
type DesignSystemReviewDecision =
  NonNullable<ProjectMetadata['designSystemReview']>[string]['decision'];
type DesignSystemReviewEntry = NonNullable<ProjectMetadata['designSystemReview']>[string];
type DesignSystemReviewAgentTask = NonNullable<DesignSystemReviewEntry['agentTask']>;
interface DesignSystemReviewDetails {
  feedback?: string;
  files?: string[];
  agentTask?: DesignSystemReviewAgentTask;
}
type DesignSystemSectionStatus =
  | 'missing'
  | 'planned'
  | 'running'
  | 'needs-review'
  | 'approved'
  | 'needs-work'
  | 'updated';
type DesignSystemReviewCategory = 'Type' | 'Colors' | 'Spacing' | 'Components' | 'Brand';
interface DesignSystemProjectSection {
  title: string;
  subtitle: string;
  files: string[];
  category: DesignSystemReviewCategory;
  requiredFile?: string;
}

interface SaveSketchOptions {
  activate?: boolean;
  refreshFiles?: boolean;
  showSaving?: boolean;
}

interface PendingSketchSave {
  scene: ExcalidrawSketchScene;
  revision: number;
  options: SaveSketchOptions;
  resolvers: Array<(value: boolean | undefined) => void>;
}

interface QueuedSketchAutosave {
  scene: ExcalidrawSketchScene;
  revision: number;
  options: SaveSketchOptions;
}

function mergeSketchSaveOptions(a: SaveSketchOptions, b: SaveSketchOptions): SaveSketchOptions {
  return {
    activate: a.activate !== false || b.activate !== false,
    refreshFiles: a.refreshFiles !== false || b.refreshFiles !== false,
    showSaving: a.showSaving !== false || b.showSaving !== false,
  };
}

function consumeFileWorkspaceTabShortcut(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

type DesignSystemSectionActivityPhase =
  | 'idle'
  | 'planned'
  | 'reading'
  | 'writing'
  | 'updated'
  | 'error';
interface DesignSystemSectionActivity {
  running: boolean;
  mutated: boolean;
  errored: boolean;
  phase: DesignSystemSectionActivityPhase;
  touchedFiles: string[];
  todoText?: string;
  todoStatus?: TodoItem['status'];
}

function formatBrowserTabUrl(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!path || path === '/') return host || url;
    return `${host}${path}`;
  } catch {
    return url;
  }
}

function joinDisplayPath(root: string, child: string): string {
  const cleanRoot = root.replace(/[\\/]+$/u, '');
  const cleanChild = child.replace(/^[\\/]+/u, '');
  return cleanChild ? `${cleanRoot}/${cleanChild}` : cleanRoot;
}

function createDefaultDesignFilesNavState(): DesignFilesNavState {
  return {
    kindFilter: new Set(),
    currentDir: '',
    page: 0,
    pageSize: 30,
  };
}

interface DesignSystemProjectSectionReview {
  section: DesignSystemProjectSection;
  previewFile: ProjectFile | null;
  previewDisplay: DesignSystemReviewPreviewDisplay;
  reviewEntry: DesignSystemReviewEntry | undefined;
  sectionActivity: DesignSystemSectionActivity;
  changedAfterFeedback: boolean;
  sectionStatus: DesignSystemSectionStatus;
  sectionStatusLabel: string;
  reviewTimeLabel: string | null;
}
type DesignSystemReviewPreviewDisplay = 'specimen' | 'ui-kit' | 'asset';
interface DesignSystemCardManifestEntry {
  path: string;
  group?: string;
  name?: string;
  subtitle?: string;
  viewport?: string;
}
type DesignSystemCardManifestMap = Map<string, DesignSystemCardManifestEntry>;
const DESIGN_SYSTEM_CARD_MANIFEST_OPTIONAL_STRING_FIELDS = ['group', 'name', 'subtitle', 'viewport'] as const;
type DesignSystemGenerationStepStatus = 'pending' | 'running' | 'succeeded';
interface DesignSystemGenerationStep {
  id: string;
  title: string;
  detail: string;
  status: DesignSystemGenerationStepStatus;
}
const DESIGN_SYSTEM_GUIDANCE_FILES = new Set([
  'design.md',
  'readme.md',
  'readme-print.md',
  'skill.md',
]);
const DESIGN_SYSTEM_IMAGE_OR_FONT_EXTENSIONS = /\.(svg|png|jpe?g|gif|webp|avif|ico|otf|ttf|woff2?)$/i;

type WorkspaceToastTone = 'default' | 'success' | 'error' | 'loading';

interface WorkspaceActionToast {
  actionLabel?: string | null;
  className?: string;
  details?: string | null;
  message: string;
  onAction?: () => void;
  role?: 'status' | 'alert';
  tone?: WorkspaceToastTone;
  ttlMs?: number;
}

export function FileWorkspace({
  projectId,
  projectKind,
  projectName,
  irdmsProjectName,
  projectFramework,
  gitBranch,
  rootDirName,
  previewServiceUrl,
  previewService,
  reloading,
  resolvedDir,
  files,
  previewProjectFiles,
  liveArtifacts,
  filesRefreshKey = 0,
  filesGeneration,
  onRefreshFiles,
  isDeck,
  streaming,
  onOpenPreviewService,
  onCapturePreviewCover,
  onPreviewServiceFrameReady,
  previewRunActive,
  commentQueueOnSend = false,
  commentSendDisabled = false,
  openRequest,
  browserOpenRequest,
  browserCloseRequest,
  pinnedBrowserTabId,
  shareRequest,
  downloadRequest,
  slideNavRequest,
  liveArtifactEvents = [],
  designSystemActivityEvents = [],
  tabsState,
  onTabsStateChange,
  previewComments = NO_PREVIEW_COMMENTS,
  onSavePreviewComment,
  onReplyPreviewComment,
  onRemovePreviewComment,
  onChangeCommentStatus,
  onReorderPreviewComment,
  onSendBoardCommentAttachments,
  onBrandExtractionStopRequest,
  onRequestBrowserUsePrompt,
  htmlDelivery,
  onAppendEditPrompt,
  onDevelopmentPrompt,
  onDevelopmentError,
  developmentPreviewEditing,
  onPluginFolderAgentAction,
  activePluginActionPaths,
  hiddenPluginActionPaths,
  collapsed = false,
  designFilesControl,
  focusMode = false,
  onFocusModeChange,
  personalProject = false,
  designSystemProject = null,
  designSystemBrandId = null,
  designSystemEditable = true,
  designSystemExtractionInProgress = false,
  defaultDesignSystemId = null,
  onSetDefaultDesignSystem,
  onDesignSystemsRefresh,
  onCreateDesignSystemFromProject,
  createDesignSystemFromProjectBusy = false,
  onDuplicateProject,
  duplicateProjectBusy = false,
  onDesignSystemNeedsWork,
  designSystemReview,
  onDesignSystemReviewDecision,
  onUseDesignSystem,
  onConnectRepo,
  githubConnected,
  commentPortalId,
  onCommentModeChange,
  chatConfig,
  chatAgentsById,
  handoffAgents,
  handoffArtifactId,
  handoffArtifactKind,
  metricsConsent,
  installationId,
  chatLocale,
  conversations = [],
  activeConversationId = null,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  unreadConversationIds,
  onNewConversation,
  activeConversationChat,
  onActiveContextChange,
  onFileContextActivate,
  onWorkspaceContextsChange,
  messages = [],
  conversationId,
  fileActionsBefore,
  headerActions,
  viewerOnly = false,
  mutationBlocked = viewerOnly,
  materializationPending = false,
  readonlyNotice,
  downloadFailed = false,
  onRetryDownload,
  fileSyncBadge: requestedSyncBadge = null,
  collabFileSyncBadge = null,
}: Props) {
  const refreshFilesWithoutResult = useCallback(async () => {
    await onRefreshFiles();
  }, [onRefreshFiles]);
  const { locale, t } = useI18n();
  const { workspaceContext } = useProjectCollabContext();
  const gitContextEnabled = Boolean(gitBranch);
  const gitConnection = useGitConnection(projectId, gitBranch, workspaceContext);
  const gitNotice = gitConnection.message ? t(gitConnection.message) : null;
  const gitWarning = gitConnection.state === 'warning' || gitConnection.state === 'failed';
  const fileSyncBadge = gitNotice && gitConnection.state !== 'connected' ? collabFileSyncBadge : requestedSyncBadge;
  const iframeKeepAlivePool = useIframeKeepAlivePool();
  const analytics = useAnalytics();
  // P1 page_view page_name=file_manager — once per project the user lands
  // inside the workspace. Re-fire when the projectId changes so a
  // project-switch session shows up as a fresh view rather than reusing
  // the previous one.
  const fileManagerViewedProjectRef = useRef<string | null>(null);
  useEffect(() => {
    if (fileManagerViewedProjectRef.current === projectId) return;
    fileManagerViewedProjectRef.current = projectId;
    trackPageView(analytics.track, { page_name: 'file_manager' });
  }, [projectId, analytics.track]);
  const defaultRootTab = designSystemProject ? DESIGN_SYSTEM_TAB : DESIGN_FILES_TAB;
  // Persisted tabs come from the parent. Active tab can transiently point
  // at a pending sketch — pending sketches are not in tabsState.tabs.
  const persistedTabs = tabsState.tabs;
  // Launcher "create" actions (New Terminal / Side Chat) resolve
  // asynchronously; keep the latest committed tab state out of render
  // closures so opening the new tab appends to the freshest list instead of
  // replaying a stale closure and dropping tabs added in the meantime.
  const tabsStateRef = useRef(tabsState);
  const lastTabsStatePropRef = useRef(tabsState);
  if (lastTabsStatePropRef.current !== tabsState) {
    tabsStateRef.current = tabsState;
    lastTabsStatePropRef.current = tabsState;
  }
  const [activeTab, setActiveTab] = useState<string>(
    tabsState.active ?? defaultRootTab,
  );
  // `materializationPending` can briefly become true again while the router
  // commits a file-tab URL. Once this project has rendered real workspace
  // content, that transient revalidation must not tear down retained viewers:
  // doing so destroys iframe browsing contexts, edit sessions, and toolbar
  // portals for a single frame. A genuinely new project still gets the
  // first-materialization loading surface because its id has not been marked
  // ready in this component instance.
  const materializedProjectRef = useRef<string | null>(
    materializationPending ? null : projectId,
  );
  if (!materializationPending) materializedProjectRef.current = projectId;
  const initialMaterializationPending =
    materializationPending && materializedProjectRef.current !== projectId;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const fileSyncBadgeLabel = fileSyncBadge
    ? fileSyncBadge === 'downloading'
      ? t('workspace.fileSyncDownloading')
      : t('workspace.fileSyncUploading')
    : null;
  const designFilesTabLabel = t('workspace.designFiles');
  const designFilesTabTitle = fileSyncBadgeLabel
    ? `${designFilesTabLabel} · ${fileSyncBadgeLabel}`
    : designFilesTabLabel;

  const { requestConfirmation, confirmationModal } = useModalConfirmation();
  const [uploadError, setUploadError] = useState<string | null>(null);
  // The folder the Design Files panel is currently viewing (synced via
  // onCurrentDirChange). New files — uploads, pastes, sketches, dropped files —
  // are created under this folder instead of the project root.
  const [uploadDir, setUploadDir] = useState<string>('');
  const [sketches, setSketches] = useState<Record<string, SketchState>>({});
  const sketchesRef = useRef<Record<string, SketchState>>({});
  sketchesRef.current = sketches;
  const activeProjectIdRef = useRef(projectId);
  activeProjectIdRef.current = projectId;
  const sketchAutosaveTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const sketchAutosaveDraftsRef = useRef<Map<string, QueuedSketchAutosave>>(new Map());
  const sketchSceneRevisionRef = useRef<Map<string, number>>(new Map());
  const sketchSaveInFlightRef = useRef<Set<string>>(new Set());
  const pendingSketchSavesRef = useRef<Map<string, PendingSketchSave>>(new Map());
  const flushPendingSketchAutosavesRef = useRef<() => void>(() => {});
  const sketchPreloadInFlightRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const [projectFolders, setProjectFolders] = useState<ProjectFolder[]>(EMPTY_PROJECT_FOLDERS);
  // Repository pages are listed from the shared object cache plus this task's
  // optional runner. They stay virtual workspace entries until an edit
  // materializes a task-directory copy, so this state must never be folded
  // into task mutation helpers.
  const [gitContextFiles, setGitContextFiles] = useState<ProjectGitContextFile[]>([]);
  const [gitContextAssetPaths, setGitContextAssetPaths] = useState<string[]>([]);
  const [gitContextCaseInsensitivePaths, setGitContextCaseInsensitivePaths] = useState<
    boolean | undefined
  >(undefined);
  const [gitContextRefreshKey, setGitContextRefreshKey] = useState(0);
  const workspaceContextRef = useRef(workspaceContext);
  workspaceContextRef.current = workspaceContext;
  const workspaceScopeKey = workspaceIdentityCacheKey(workspaceContext);
  // A deep-linked module page can race its async classification: the parent
  // opens it from the URL, this workspace deletes it, and a later open request
  // for the same route adds it back. Remember rejected paths for this scope
  // until the same file changes classification again.
  const moduleHtmlTabScopeKey = `${projectId}\0${workspaceScopeKey}`;
  const rejectedModuleHtmlTabsRef = useRef<{ key: string; names: Set<string> }>({
    key: '',
    names: new Set(),
  });
  if (rejectedModuleHtmlTabsRef.current.key !== moduleHtmlTabScopeKey) {
    rejectedModuleHtmlTabsRef.current = {
      key: moduleHtmlTabScopeKey,
      names: new Set(),
    };
  }
  const gitContextProjectIdRef = useRef(projectId);
  if (gitContextProjectIdRef.current !== projectId) {
    gitContextProjectIdRef.current = projectId;
    setGitContextFiles([]);
    setGitContextAssetPaths([]);
    setGitContextCaseInsensitivePaths(undefined);
  }

  const refreshWorkspaceFiles = useCallback(async () => {
    try {
      await onRefreshFiles();
    } finally {
      // A repository-page save materializes a task file. Re-list both sources
      // even when the task refresh fails so a transient task-list error cannot
      // leave a stale repository card (or a missing Git badge) on screen.
      if (gitContextEnabled) setGitContextRefreshKey((key) => key + 1);
    }
  }, [gitContextEnabled, onRefreshFiles]);

  useEffect(() => {
    if (!gitContextEnabled) {
      setGitContextFiles([]);
      setGitContextAssetPaths([]);
      setGitContextCaseInsensitivePaths(undefined);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetchProjectGitContextFiles(projectId, {
          signal: controller.signal,
          workspaceContext: workspaceContextRef.current,
        });
        if (cancelled) return;
        setGitContextFiles(response.files);
        // Older daemons omit repository-resource discovery. Treat that
        // exactly like an empty asset list so a repository page still opens
        // through the ordinary viewer instead of crashing the workspace.
        setGitContextAssetPaths(response.assetPaths ?? []);
        setGitContextCaseInsensitivePaths(response.caseInsensitivePaths);
        // Compatible daemons may prepare repository context asynchronously.
        // Keep the ordinary file surface usable and poll only while the daemon
        // explicitly reports pending.
        if (response.state === 'pending') {
          timer = setTimeout(() => { void load(); }, GIT_CONTEXT_POLL_INTERVAL_MS);
        }
      } catch {
        // Aborted by cleanup. A non-abort failure is normalized by the
        // provider to `unavailable`, which intentionally clears the list.
      }
    };
    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [gitContextEnabled, projectId, filesRefreshKey, gitContextRefreshKey, workspaceScopeKey]);
  // Reset the folder list during render — NOT in an effect — when the project
  // changes. DesignFilesPanel is keyed by `projectId`, so an effect-based reset
  // would let the new panel mount once with the previous project's folders and
  // briefly suppress the new project's empty state (the exact regression this
  // fix removes). Adjusting state during render discards this render before the
  // child commits, so the new panel never sees stale folders. Mirrors the
  // designFilesNav ref reset above. The stable empty constant keeps this
  // idempotent (no re-entrant render loop).
  const projectFoldersProjectIdRef = useRef(projectId);
  if (projectFoldersProjectIdRef.current !== projectId) {
    projectFoldersProjectIdRef.current = projectId;
    setProjectFolders(EMPTY_PROJECT_FOLDERS);
  }
  const [browserTabs, setBrowserTabs] = useState<BrowserWorkspaceTab[]>(
    () => browserTabsFromState(tabsState.browserTabs),
  );
  const [browserNavigateRequests, setBrowserNavigateRequests] = useState<
    Record<string, { url: string; nonce: number; reload?: boolean }>
  >({});
  const [browserAttentionRequests, setBrowserAttentionRequests] = useState<
    Record<string, BrowserAttentionRequest>
  >({});
  // "+" launcher (file search + registry-driven create-new actions:
  // Side Chat, Terminal, Browser).
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [projectShareMenuOpen, setProjectShareMenuOpen] = useState(false);
  const [projectShareAccess, setProjectShareAccess] = useState<'private' | 'workspace'>('private');
  const [projectShareAccessMenuOpen, setProjectShareAccessMenuOpen] = useState(false);
  const [projectShareConfirm, setProjectShareConfirm] = useState<'private' | 'workspace' | null>(null);
  const [projectShareBusy, setProjectShareBusy] = useState(false);
  // Transient feedback when a launcher "create" action (e.g. New Terminal)
  // fails on the daemon side, so the click is never a silent no-op.
  const [launcherToast, setLauncherToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const [browserSnapshotToast, setBrowserSnapshotToast] = useState<WorkspaceActionToast | null>(null);
  const tabNavigationRef = useRef({ projectId, navigation: new FileTabNavigation() });
  const closedTabsRef = useRef<Array<{ id: string; index: number; browser?: BrowserWorkspaceTab }>>([]);
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  if (tabNavigationRef.current.projectId !== projectId) {
    tabNavigationRef.current = { projectId, navigation: new FileTabNavigation() };
    closedTabsRef.current = [];
  }
  const [draggedTabName, setDraggedTabName] = useState<string | null>(null);
  const [dragOverTab, setDragOverTab] = useState<{
    name: string;
    edge: TabDropEdge;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const launcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const projectShareRef = useRef<HTMLDivElement | null>(null);
  const tabsBarRef = useRef<HTMLDivElement | null>(null);
  // Focus-mode dock element. Previously registered a workspace tab dock;
  // now the tab strip stays in the chrome row, so this is a plain ref.
  const focusTabsDockRef = useRef<HTMLDivElement>(null);
  const draggedTabNameRef = useRef<string | null>(null);
  const browserTabSequenceRef = useRef(0);
  const openFileRef = useRef<(name: string) => void>(() => {});
  const designFilesNavProjectIdRef = useRef(projectId);
  const designFilesNavRef = useRef<DesignFilesNavState>(createDefaultDesignFilesNavState());
  if (designFilesNavProjectIdRef.current !== projectId) {
    designFilesNavProjectIdRef.current = projectId;
    designFilesNavRef.current = createDefaultDesignFilesNavState();
  }
  const onDesignFilesNavStateChange = useCallback((state: DesignFilesNavState) => {
    designFilesNavRef.current = state;
  }, []);

  // Maps a terminal tab's original session id (the `terminal:<id>` suffix) to
  // the PTY session it is CURRENTLY bound to. Restart rebinds the surface to a
  // fresh session while the tab id stays constant, and the surface is unmounted
  // whenever its tab isn't active — so this ref (which survives the child's
  // unmount) is the only place that knows which PTY to kill on an explicit
  // Close. `<TerminalViewer onSessionIdChange>` keeps it current.
  const terminalLiveSessionsRef = useRef<Map<string, string>>(new Map());
  const handleTerminalSessionChange = useCallback(
    (originalId: string, sessionId: string) => {
      terminalLiveSessionsRef.current.set(originalId, sessionId);
    },
    [],
  );

  // LRU of browser tab ids whose `<webview>` is currently mounted (most-recent
  // first). A browser tab is mounted only after it has been activated; we cap
  // the live set at BROWSER_KEEPALIVE_CAP and unmount the rest.
  const [liveBrowserTabIds, setLiveBrowserTabIds] = useState<string[]>([]);
  const [liveHtmlViewerFileNames, setLiveHtmlViewerFileNames] = useState<string[]>([]);
  const [protectedHtmlViewerFileNames, setProtectedHtmlViewerFileNames] = useState<Set<string>>(
    () => new Set(),
  );
  const protectedHtmlViewerFileNamesRef = useRef(protectedHtmlViewerFileNames);
  protectedHtmlViewerFileNamesRef.current = protectedHtmlViewerFileNames;
  const manualEditExitHandlersRef = useRef<Map<string, () => Promise<boolean>>>(new Map());
  const manualEditExitInFlightRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const requestedActivationSequenceRef = useRef(0);
  const handleHtmlViewerRetainActivityChange = useCallback((fileName: string, retain: boolean) => {
    setProtectedHtmlViewerFileNames((current) => {
      if (current.has(fileName) === retain) return current;
      const next = new Set(current);
      if (retain) next.add(fileName);
      else next.delete(fileName);
      return next;
    });
  }, []);
  const handleManualEditExitHandlerChange = useCallback((
    fileName: string,
    handler: (() => Promise<boolean>) | null,
  ) => {
    if (handler) manualEditExitHandlersRef.current.set(fileName, handler);
    else manualEditExitHandlersRef.current.delete(fileName);
  }, []);
  const settleManualEdit = useCallback((fileName: string): Promise<boolean> => {
    const exit = manualEditExitHandlersRef.current.get(fileName);
    if (!exit) return Promise.resolve(true);
    const existing = manualEditExitInFlightRef.current.get(fileName);
    if (existing) return existing;

    const result = settleManualEditExit(exit);
    const pending = result.finally(() => {
      if (manualEditExitInFlightRef.current.get(fileName) === pending) {
        manualEditExitInFlightRef.current.delete(fileName);
      }
    });
    manualEditExitInFlightRef.current.set(fileName, pending);
    return pending;
  }, []);
  const settleProtectedManualEdits = useCallback((): Promise<boolean> => {
    // A viewer can remain mounted offscreen while its async safe-exit is still
    // pending. The active tab is therefore not an authority witness for which
    // edit must settle before project teardown/navigation.
    const fileNames = new Set([
      ...protectedHtmlViewerFileNamesRef.current,
      ...manualEditExitHandlersRef.current.keys(),
      ...manualEditExitInFlightRef.current.keys(),
    ]);
    return settleManualEditFiles(fileNames, settleManualEdit);
  }, [settleManualEdit]);
  useEffect(() => () => {
    void settleProtectedManualEdits();
  }, [settleProtectedManualEdits]);
  useEffect(() => {
    if (protectedHtmlViewerFileNames.size === 0) return;

    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const unregisterNavigationGuard = registerNavigationGuard(async (intent) => {
      const saved = await settleProtectedManualEdits();
      // React may not have committed the edit-mode exit when Electron reloads.
      // Only release this workspace's own guard after its saves have succeeded.
      if (saved && intent === 'reload') window.removeEventListener('beforeunload', warnBeforeUnload);
      return saved;
    });
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => {
      unregisterNavigationGuard();
      window.removeEventListener('beforeunload', warnBeforeUnload);
    };
  }, [protectedHtmlViewerFileNames.size, settleProtectedManualEdits]);

  function afterActiveManualEditSettles(action: () => void) {
    const sourceTab = activeTabRef.current;
    const exit = manualEditExitHandlersRef.current.get(sourceTab);
    if (!exit) {
      action();
      return;
    }
    const sequence = ++requestedActivationSequenceRef.current;
    const pending = settleManualEdit(sourceTab);
    void pending.then((ok) => {
      if (
        ok
        && sequence === requestedActivationSequenceRef.current
        && activeTabRef.current === sourceTab
      ) action();
    });
  }

  // The set actually rendered. The activation LRU governs ad-hoc browser tabs,
  // but a pinned brand-extraction tab must stay mounted even when it was never
  // activated this session (a refresh can remount the workspace with brand.html
  // active and the LRU empty). Keeping its <webview> alive is what lets the chat
  // "Continue extraction" handler read the live, post-wall DOM instead of
  // silently degrading to a re-walled server fetch.
  const mountedBrowserTabIds = useMemo(() => {
    const ids = new Set(liveBrowserTabIds);
    if (pinnedBrowserTabId && browserTabs.some((tab) => tab.id === pinnedBrowserTabId)) {
      ids.add(pinnedBrowserTabId);
    }
    return ids;
  }, [liveBrowserTabIds, pinnedBrowserTabId, browserTabs]);

  const visibleFiles = useMemo(
    () => files.filter(
      (file) => !isLiveArtifactImplementationPath(file.name)
        && !isHiddenCompiledArtifactReceiptPath(file.name),
    ),
    [files],
  );
  // The workspace surface merges virtual repository pages after task files.
  // Task-only operations continue to use `visibleFiles` so they can never
  // mutate a path that exists only in repository context.
  const workspaceFiles = useMemo(
    () => mergeGitContextFiles(visibleFiles, gitContextFiles, {
      caseInsensitivePaths: gitContextCaseInsensitivePaths
        ?? browserPathsAreCaseInsensitive(),
    }),
    [gitContextCaseInsensitivePaths, gitContextFiles, visibleFiles],
  );
  const pageThumbnails = useServiceThumbnails(projectId, conversationId, workspaceContext, workspaceFiles);
  const moduleHtmlTabCandidates = useMemo(() => {
    return persistedTabs.flatMap((name) => {
      const file = workspaceFiles.find(candidate => candidate.name === name && candidate.type !== 'dir');
      if (!file || !isProjectHtmlFile(file)) return [];
      return [{
        name,
        gitContext: isGitContextFile(file),
        size: file.size,
        mtime: file.mtime,
      }];
    });
  }, [persistedTabs, workspaceFiles]);
  const moduleHtmlTabCandidatesRef = useRef(moduleHtmlTabCandidates);
  moduleHtmlTabCandidatesRef.current = moduleHtmlTabCandidates;
  const moduleHtmlTabCandidatesKey = moduleHtmlTabCandidates.map(({
    name, gitContext, size, mtime,
  }) => `${name}\0${gitContext ? '1' : '0'}\0${size}\0${mtime}`).join('\x01');
  const commentPagePaths = useMemo(() => {
    const paths = new Set<string>();
    for (const file of workspaceFiles) {
      if (file.type === 'dir') continue;
      const renderer = artifactRendererRegistry.resolve({ file, isDeckHint: Boolean(isDeck) })?.renderer.id;
      if (renderer === 'html' || renderer === 'deck-html') paths.add(file.name);
    }
    return paths;
  }, [workspaceFiles, isDeck]);

  // A restored `.html` tab can outlive its page after the page is re-classified
  // as a compiled `.ts` module entry. Ask the daemon only for persisted HTML
  // tabs, then drop exactly the tabs whose `moduleHtml` answer is true.
  useEffect(() => {
    const candidates = moduleHtmlTabCandidatesRef.current;
    if (candidates.length === 0) return;
    const taskPaths = candidates.filter(candidate => !candidate.gitContext).map(({ name }) => name);
    const gitPaths = candidates.filter(candidate => candidate.gitContext).map(({ name }) => name);
    const controller = new AbortController();
    const options = { signal: controller.signal, workspaceContext: workspaceContextRef.current };
    void Promise.allSettled([
      taskPaths.length > 0
        ? fetchProjectHtmlPreviewStatus(projectId, taskPaths, options)
        : Promise.resolve(EMPTY_HTML_PREVIEW_STATUS),
      gitPaths.length > 0
        ? fetchProjectGitContextHtmlPreviewStatus(projectId, gitPaths, options)
        : Promise.resolve(EMPTY_HTML_PREVIEW_STATUS),
    ]).then(([taskResult, gitResult]) => {
      if (controller.signal.aborted
        || activeProjectIdRef.current !== projectId
        || workspaceIdentityCacheKey(workspaceContextRef.current) !== workspaceScopeKey) return;
      const moduleHtml = new Set(candidates
        .filter(({ name }) => (
          taskResult.status === 'fulfilled' && taskResult.value.moduleHtml[name] === true
        ) || (
          gitResult.status === 'fulfilled' && gitResult.value.moduleHtml[name] === true
        ))
        .map(({ name }) => name));
      const nonModuleHtml = new Set(candidates
        .filter(({ gitContext, name }) => {
          const result = gitContext ? gitResult : taskResult;
          return result.status === 'fulfilled' && result.value.moduleHtml[name] === false;
        })
        .map(({ name }) => name));
      for (const name of moduleHtml) rejectedModuleHtmlTabsRef.current.names.add(name);
      for (const name of nonModuleHtml) rejectedModuleHtmlTabsRef.current.names.delete(name);
      if (moduleHtml.size === 0) return;
      const current = tabsStateRef.current;
      const nextTabs = current.tabs.filter(name => !moduleHtml.has(name));
      if (nextTabs.length === current.tabs.length) return;
      const closingActive = activeTabRef.current !== null && moduleHtml.has(activeTabRef.current);
      const nextActive = closingActive
        ? nextTabs[nextTabs.length - 1] ?? null
        : current.active !== null && moduleHtml.has(current.active) ? null : current.active;
      commitTabsState(workspaceTabsState(nextTabs, nextActive));
      if (closingActive) setActiveTab(nextActive ?? defaultRootTab);
    });
    return () => controller.abort();
  }, [defaultRootTab, moduleHtmlTabCandidatesKey, projectId, workspaceScopeKey]);

  // Known-file set for the side chat's file-link routing — same shape
  // ProjectView feeds its primary ChatPane.
  const sideChatFileNames = useMemo(
    () => new Set(visibleFiles.map((file) => file.name)),
    [visibleFiles],
  );

  const sketchFiles = useMemo(
    () => visibleFiles.filter((file) => isSketchName(file.name)),
    [visibleFiles],
  );

  const loadSketchFile = useCallback((file: ProjectFile): Promise<boolean> => {
    const sourceKey = sketchFileSourceKey(projectId, file);
    const startedRevision = sketchSceneRevisionRef.current.get(file.name) ?? 0;
    const current = sketchesRef.current[file.name];
    if (shouldKeepCurrentSketchState(current, file.name, sourceKey, sketchSaveInFlightRef.current)) {
      return Promise.resolve(true);
    }
    const existing = sketchPreloadInFlightRef.current.get(sourceKey);
    if (existing) return existing;

    const inFlight = { promise: null as Promise<boolean> | null };
    const promise = (async () => {
      try {
        const text = workspaceContext
          ? await fetchProjectFileText(projectId, file.name, { workspaceContext })
          : await fetchProjectFileText(projectId, file.name);
        const doc = parseSketchWorkspaceDocument(text);
        if (activeProjectIdRef.current !== projectId) return false;
        setSketches((curr) => {
          const activeRevision = sketchSceneRevisionRef.current.get(file.name) ?? 0;
          if (activeRevision !== startedRevision) return curr;
          const existingState = curr[file.name];
          if (shouldKeepCurrentSketchState(existingState, file.name, sourceKey, sketchSaveInFlightRef.current)) {
            return curr;
          }
          sketchSceneRevisionRef.current.set(file.name, 0);
          return {
            ...curr,
            [file.name]: loadedSketchStateFromDocument(doc, sourceKey),
          };
        });
        return true;
      } catch (err) {
        console.warn('[FileWorkspace] sketch load failed', file.name, err);
        return false;
      } finally {
        if (sketchPreloadInFlightRef.current.get(sourceKey) === inFlight.promise) {
          sketchPreloadInFlightRef.current.delete(sourceKey);
        }
      }
    })();
    inFlight.promise = promise;
    sketchPreloadInFlightRef.current.set(sourceKey, promise);
    return promise;
  }, [projectId, workspaceContext]);

  const liveArtifactEntries = useMemo(
    () => liveArtifacts.map(liveArtifactSummaryToWorkspaceEntry),
    [liveArtifacts],
  );

  const refreshProjectFolders = useCallback(async (): Promise<ProjectFolder[]> => {
    const next = await fetchProjectFolders(projectId, workspaceContext);
    setProjectFolders(next);
    return next;
  }, [projectId, workspaceContext]);

  useEffect(() => {
    let cancelled = false;
    // The synchronous clear happens during render (see projectFoldersProjectIdRef
    // above); here we only fetch the new project's folders.
    void fetchProjectFolders(projectId, workspaceContext).then((next) => {
      if (!cancelled) setProjectFolders(next);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, workspaceContext]);

  // True when the Design Files tab has nothing to attach: no files, no live
  // artifacts, no folders. Mirrors DesignFilesPanel's own empty-state gate so
  // the "Design files" composer context and the empty placeholder agree on
  // when the tab is actually empty. Reused below to suppress the auto-attached
  // workspace context for a brand-new/empty project.
  const designFilesTabIsEmpty =
    workspaceFiles.length === 0
    && liveArtifactEntries.length === 0
    && projectFolders.length === 0;

  // Pull the persisted active tab in when the parent's hydration completes
  // (or on project switch). Fall back to the Design Files browser so a
  // fresh project lands in a useful place.
  useEffect(() => {
    const nextActive = tabsState.active ?? defaultRootTab;
    if (nextActive === activeTabRef.current) return;
    afterActiveManualEditSettles(() => setActiveTab(nextActive));
    // afterActiveManualEditSettles reads post-commit refs and intentionally
    // remains stable across this externally-driven hydration transition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabsState.active, defaultRootTab]);

  useEffect(() => {
    setBrowserTabs([]);
    setBrowserNavigateRequests({});
    browserTabSequenceRef.current = 0;
    setLauncherOpen(false);
    sketchPreloadInFlightRef.current.clear();
  }, [projectId]);

  useEffect(() => {
    return () => {
      flushPendingSketchAutosavesRef.current();
      sketchSceneRevisionRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const flush = () => flushPendingSketchAutosavesRef.current();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const file of sketchFiles) {
        if (cancelled) return;
        await loadSketchFile(file);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSketchFile, sketchFiles]);

  useEffect(() => {
    const nextBrowserTabs = browserTabsFromState(tabsState.browserTabs);
    setBrowserTabs(nextBrowserTabs);
    browserTabSequenceRef.current = maxBrowserTabSequence(nextBrowserTabs);
  }, [tabsState.browserTabs]);

  function workspaceTabsState(
    tabs: string[],
    active: string | null,
    nextBrowserTabs = browserTabs,
  ): OpenTabsState {
    const state: OpenTabsState = { tabs, active };
    if (nextBrowserTabs.length > 0) state.browserTabs = nextBrowserTabs;
    return state;
  }

  // Single entry point for committing tab state: mirror it into the ref so
  // async launcher actions read the freshest tabs, then notify the parent.
  function commitTabsState(next: OpenTabsState) {
    const previous = tabsStateRef.current;
    const previousIds = new Set([...previous.tabs, ...(previous.browserTabs ?? []).map(tab => tab.id)]);
    const opener = activeTabRef.current;
    for (const id of [...next.tabs, ...(next.browserTabs ?? []).map(tab => tab.id)]) {
      if (!previousIds.has(id)) tabNavigationRef.current.navigation.opened(id, previousIds.has(opener) ? opener : null);
    }
    if (next.active) tabNavigationRef.current.navigation.selectedTab(next.active);
    tabsStateRef.current = next;
    onTabsStateChange(next);
  }

  function setPersistedActive(name: string | null) {
    const nextActive = name ?? defaultRootTab;
    if (nextActive === activeTab) return;
    afterActiveManualEditSettles(() => {
      setActiveTab(nextActive);
      commitTabsState(workspaceTabsState(persistedTabs, name));
    });
  }

  function openRequestedBrowserTab(request: BrowserOpenRequest) {
    afterActiveManualEditSettles(() => commitRequestedBrowserTab(request));
  }

  function commitRequestedBrowserTab(request: BrowserOpenRequest) {
    const requestedTabId = request.tabId?.trim();
    const normalizedUrl = normalizeBrowserAddress(request.url);
    const tabId =
      requestedTabId && isBrowserTabId(requestedTabId)
        ? requestedTabId
        : `${BROWSER_TAB_PREFIX}${browserTabSequenceRef.current + 1}`;
    const requestedIndex = browserTabIndex(tabId);
    if (requestedIndex > 0) {
      browserTabSequenceRef.current = Math.max(browserTabSequenceRef.current, requestedIndex);
    }
    // Focus-only: the tab already exists and is parked on the (cleared) page —
    // just foreground it so its webview un-throttles, without issuing a navigate
    // request that would reload and re-trigger the anti-bot wall.
    if (request.focusOnly && browserTabs.some((tab) => tab.id === tabId)) {
      setUploadError(null);
      setActiveTab(tabId);
      const attentionAction = request.attentionAction;
      if (attentionAction) {
        setBrowserAttentionRequests((current) => ({
          ...current,
          [tabId]: { action: attentionAction, nonce: request.nonce },
        }));
      }
      commitTabsState(workspaceTabsState(persistedTabs, tabId, browserTabs));
      return;
    }
    // Refresh fallback (files behind a running preview changed): reload the
    // open tab in place and foreground it, so the change is on screen without
    // a click. It never navigates a tab the user pointed somewhere else, and
    // never persists a navigation nobody asked for.
    const existingTab = browserTabs.find((tab) => tab.id === tabId);
    if (request.refreshIfOpen && existingTab) {
      if (!sameBrowserOrigin(existingTab.url, normalizedUrl)) return;
      setUploadError(null);
      setBrowserNavigateRequests((current) => ({
        ...current,
        [tabId]: { url: normalizedUrl, nonce: request.nonce, reload: true },
      }));
      setActiveTab(tabId);
      commitTabsState(workspaceTabsState(persistedTabs, tabId, browserTabs));
      return;
    }
    const browserTitle = normalizedUrl && normalizedUrl !== 'about:blank'
      ? labelFromUrl(normalizedUrl)
      : undefined;
    let found = false;
    const nextTabs = browserTabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      found = true;
      return {
        ...tab,
        ...(browserTitle ? { title: browserTitle, url: normalizedUrl } : {}),
      };
    });
    if (!found) {
      const anchor = lastWorkspaceTabId(orderedWorkspaceTabs) ?? activeTab;
      const label = requestedIndex > 1 ? `Browser ${requestedIndex}` : 'Browser';
      nextTabs.push({
        id: tabId,
        insertAfter: anchor,
        label,
        ...(browserTitle ? { title: browserTitle, url: normalizedUrl } : {}),
      });
    }
    setUploadError(null);
    setBrowserTabs(nextTabs);
    setBrowserNavigateRequests((current) => ({
      ...current,
      [tabId]: { url: normalizedUrl, nonce: request.nonce },
    }));
    const attentionAction = request.attentionAction;
    if (attentionAction) {
      setBrowserAttentionRequests((current) => ({
        ...current,
        [tabId]: { action: attentionAction, nonce: request.nonce },
      }));
    }
    setActiveTab(tabId);
    commitTabsState(workspaceTabsState(persistedTabs, tabId, nextTabs));
  }

  function openBrowserTab() {
    afterActiveManualEditSettles(() => {
      setUploadError(null);
      const nextIndex = browserTabSequenceRef.current + 1;
      browserTabSequenceRef.current = nextIndex;
      const anchor = lastWorkspaceTabId(orderedWorkspaceTabs) ?? activeTabRef.current;
      const nextTab: BrowserWorkspaceTab = {
        id: `${BROWSER_TAB_PREFIX}${nextIndex}`,
        insertAfter: anchor,
        label: nextIndex === 1 ? 'Browser' : `Browser ${nextIndex}`,
      };
      const nextTabs = [...browserTabs, nextTab];
      setBrowserTabs(nextTabs);
      setActiveTab(nextTab.id);
      commitTabsState(workspaceTabsState(persistedTabs, nextTab.id, nextTabs));
    });
  }

  async function closeBrowserTab(tabId: string, options?: { remember?: boolean }) {
    if (manualEditExitHandlersRef.current.has(tabId) && !await settleManualEdit(tabId)) return false;
    if (activeProjectIdRef.current !== projectId) return false;
    const current = tabsStateRef.current;
    const browsers = browserTabsFromState(current.browserTabs);
    const closing = browsers.find(tab => tab.id === tabId);
    const nextTabs = browsers.filter((tab) => tab.id !== tabId);
    if (closing && options?.remember !== false) rememberClosedTab(tabId, closing);
    setBrowserTabs(nextTabs);
    const nextActive = activeTabRef.current === tabId ? nextTabAfterClose(tabId) : activeTabRef.current;
    tabNavigationRef.current.navigation.closed(tabId);
    setActiveTab(nextActive);
    commitTabsState(workspaceTabsState(current.tabs, nextActive, nextTabs));
    restoreClosedTabFocus(tabId);
    return true;
  }

  const updateBrowserTabInfo = useCallback((tabId: string, info: BrowserPageInfo) => {
    const nextUrl = info.url.trim();
    const nextIconUrl = info.iconUrl?.trim() ?? '';
    let changed = false;
    const nextTabs = browserTabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      const nextTitle = nextUrl
        ? info.title.trim() || labelFromUrl(nextUrl)
        : tab.label;
      const normalizedUrl = nextUrl === 'about:blank' ? '' : nextUrl;
      if (
        tab.title === nextTitle
        && (tab.url ?? '') === normalizedUrl
        && (tab.iconUrl ?? '') === nextIconUrl
      ) {
        return tab;
      }
      changed = true;
      const nextTab: BrowserWorkspaceTab = {
        ...tab,
        title: nextTitle,
        url: normalizedUrl,
      };
      if (nextIconUrl) {
        nextTab.iconUrl = nextIconUrl;
      } else {
        delete nextTab.iconUrl;
      }
      return nextTab;
    });
    if (!changed) return;
    setBrowserTabs(nextTabs);
    onTabsStateChange(workspaceTabsState(persistedTabs, activeTab, nextTabs));
  }, [activeTab, browserTabs, onTabsStateChange, persistedTabs]);

  function activatePending(name: string) {
    // Pending sketches are not in tabsState.tabs — flip the local
    // activeTab without round-tripping through the parent.
    afterActiveManualEditSettles(() => setActiveTab(name));
  }

  // Promote the active browser tab to the front of the keep-alive LRU (and cap
  // it). Activating a browser tab is the only thing that mounts its webview.
  useEffect(() => {
    if (!isBrowserTabId(activeTab)) return;
    setLiveBrowserTabIds((prev) => {
      if (prev[0] === activeTab) return prev;
      return [activeTab, ...prev.filter((id) => id !== activeTab)].slice(0, BROWSER_KEEPALIVE_CAP);
    });
  }, [activeTab]);

  // Drop closed browser tabs from the live set so their webview unmounts.
  useEffect(() => {
    setLiveBrowserTabIds((prev) => {
      const existing = new Set(browserTabs.map((tab) => tab.id));
      const next = prev.filter((id) => existing.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [browserTabs]);

  // When the persisted tab list changes and the active tab is gone, fall
  // back to the last remaining tab. Skip transient activeTab values
  // (DESIGN_FILES_TAB, pending sketches) since those aren't in persistedTabs.
  useEffect(() => {
    const latestPersistedTabs = tabsStateRef.current.tabs;
    if (
      activeTab === DESIGN_FILES_TAB
      || activeTab === DESIGN_SYSTEM_TAB
    ) return;
    if (isBrowserTabId(activeTab)) {
      if (!browserTabs.some((tab) => tab.id === activeTab)) {
        setActiveTab(DESIGN_FILES_TAB);
      }
      return;
    }
    if (sketches[activeTab] && !sketches[activeTab]!.persisted) return;
    if (!latestPersistedTabs.includes(activeTab)) {
      setPersistedActive(latestPersistedTabs[latestPersistedTabs.length - 1] ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistedTabs, activeTab]);

  // External open requests from chat (tool cards, produced-file chips,
  // deep-linked URL, or the parent's auto-open after an agent Write) —
  // add the file to the open-tabs set and focus it.
  useEffect(() => {
    if (!openRequest) return;
    const name = openRequest.name;
    if (!name) return;
    if (rejectedModuleHtmlTabsRef.current.names.has(name)) return;
    if (openRequest.focusOnly) {
      afterActiveManualEditSettles(() => {
        const current = tabsStateRef.current;
        if (name === activeTabRef.current) return;
        if (!current.tabs.includes(name) && !current.browserTabs?.some(tab => tab.id === name)) return;
        setUploadError(null);
        setActiveTab(name);
        commitTabsState({ ...current, active: name });
      });
      return;
    }
    if (name === DESIGN_FILES_TAB || name === DESIGN_SYSTEM_TAB) {
      const nextActive =
        name === DESIGN_SYSTEM_TAB && !designSystemProject
          ? DESIGN_FILES_TAB
          : name;
      setPersistedActive(nextActive);
      return;
    }
    if (isBrowserTabId(name) && browserTabs.some((tab) => tab.id === name)) {
      setPersistedActive(name);
      return;
    }
    openFile(name, { forcePersist: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  useEffect(() => {
    if (!browserOpenRequest) return;
    openRequestedBrowserTab(browserOpenRequest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browserOpenRequest]);

  // Programmatic close (e.g. the local preview service stopped, so its tab
  // points at a dead address). No-ops when the tab is not open so a request
  // that outlives a workspace remount cannot close an unrelated later tab.
  useEffect(() => {
    if (!browserCloseRequest) return;
    const { tabId } = browserCloseRequest;
    if (!browserTabsFromState(tabsStateRef.current.browserTabs).some(tab => tab.id === tabId)) return;
    void closeBrowserTab(tabId, { remember: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browserCloseRequest]);

  // Share request: ensure the target file is open + active so the FileViewer
  // below receives the matching `shareRequest` and opens its Share menu.
  useEffect(() => {
    if (!shareRequest) return;
    const name = shareRequest.name;
    if (!name) return;
    afterActiveManualEditSettles(() => {
      const currentTabs = tabsStateRef.current.tabs;
      commitTabsState(workspaceTabsState(
        currentTabs.includes(name) ? currentTabs : [...currentTabs, name],
        name,
      ));
      setActiveTab(name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareRequest]);

  // Download request: same as shareRequest, but the FileViewer opens its
  // Download/Export menu. Without this, Download did nothing whenever the target
  // artifact was not already the active tab (it forwards only on a name match).
  useEffect(() => {
    if (!downloadRequest) return;
    const name = downloadRequest.name;
    if (!name) return;
    afterActiveManualEditSettles(() => {
      const currentTabs = tabsStateRef.current.tabs;
      commitTabsState(workspaceTabsState(
        currentTabs.includes(name) ? currentTabs : [...currentTabs, name],
        name,
      ));
      setActiveTab(name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloadRequest]);

  // Slide-nav request: decide deliverability once, at fire time. Only if the
  // named deck is already an open tab do we mark this nonce deliverable and
  // bring it forward so the matching FileViewer is mounted and flips. We never
  // open a closed file — auto-flipping is a follow-along, not a reason to yank
  // the user into a tab they never opened. Recording the deliverable nonce in
  // state (not a ref) also means a request for a closed deck stays undeliverable
  // forever: opening that file later matches the name but not the nonce, so the
  // stale request can't resurface and jump the preview.
  const [slideNavDeliverableNonce, setSlideNavDeliverableNonce] = useState<number | null>(null);
  const [previewCommentActivationRequest, setPreviewCommentActivationRequest] =
    useState<PreviewCommentActivationRequest | null>(null);
  const previewCommentActivationNonceRef = useRef(0);
  useEffect(() => {
    if (!isSlideNavDeliverableNow(slideNavRequest, persistedTabs)) return;
    afterActiveManualEditSettles(() => {
      setSlideNavDeliverableNonce(slideNavRequest!.nonce);
      setActiveTab(slideNavRequest!.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slideNavRequest]);

  function openFile(name: string, options?: { forcePersist?: boolean }) {
    if (rejectedModuleHtmlTabsRef.current.names.has(name)) return;
    if (name === activeTab) return;
    afterActiveManualEditSettles(() => {
      setUploadError(null);
      // Read from the ref after the async edit flush so a concurrent tab update
      // cannot be overwritten by the activation that was waiting on it.
      const currentTabs = tabsStateRef.current.tabs;
      const shouldPersistTab =
        options?.forcePersist === true || isPrimaryWorkspaceTab(name, workspaceFiles, liveArtifactEntries, sketches);
      const isNewTab = shouldPersistTab && !currentTabs.includes(name);
      const nextBrowserTabs = isNewTab
        ? reanchorBrowserTabsToCurrentOrder(orderedWorkspaceTabs, browserTabs)
        : browserTabs;
      const nextTabs = shouldPersistTab && !currentTabs.includes(name)
        ? [...currentTabs, name]
        : currentTabs;
      if (nextBrowserTabs !== browserTabs) setBrowserTabs(nextBrowserTabs);
      commitTabsState(workspaceTabsState(nextTabs, name, nextBrowserTabs));
      setActiveTab(name);
    });
  }
  openFileRef.current = openFile;

  const handleBrowserPageSnapshotToast = useCallback((event: BrowserPageSnapshotToastEvent) => {
    const details = event.elapsedSeconds == null
      ? null
      : `${t('homeHero.footer.duration')}: ${formatWorkspaceSnapshotElapsed(event.elapsedSeconds)}`;
    const tone: WorkspaceToastTone =
      event.status === 'loading'
        ? 'loading'
        : event.status === 'success'
          ? 'success'
          : event.status === 'error'
            ? 'error'
            : 'default';
    const actionLabel = event.status === 'loading'
      ? t('common.cancel')
      : event.actionLabel;
    const onAction = event.status === 'loading'
      ? event.onCancel
      : event.actionTarget === 'design-files'
        ? () => {
            setPersistedActive(DESIGN_FILES_TAB);
            setBrowserSnapshotToast(null);
          }
        : event.actionFileName
          ? () => {
              openFileRef.current(event.actionFileName!);
              setBrowserSnapshotToast(null);
            }
          : undefined;
    setBrowserSnapshotToast({
      actionLabel,
      details,
      className: 'od-toast-browser-snapshot',
      message: event.message,
      onAction,
      role: event.status === 'error' ? 'alert' : 'status',
      tone,
      ttlMs: event.ttlMs,
    });
  }, [t]);

  function focusWorkspaceTab(tabId: string) {
    setUploadError(null);
    if (tabId === DESIGN_SYSTEM_TAB) {
      setPersistedActive(designSystemProject ? DESIGN_SYSTEM_TAB : DESIGN_FILES_TAB);
      return;
    }
    if (tabId === DESIGN_FILES_TAB) {
      setPersistedActive(DESIGN_FILES_TAB);
      return;
    }
    if (isBrowserTabId(tabId)) {
      if (!browserTabs.some((tab) => tab.id === tabId)) return;
      setPersistedActive(tabId);
      return;
    }
    openFile(tabId);
  }

  function activateWorkspaceTab(tabId: string) {
    const file = workspaceFiles.find(file => file.name === tabId);
    if (file) onFileContextActivate?.(file.path ?? file.name);
    const sketchEntry = sketches[tabId];
    if (sketchEntry && !sketchEntry.persisted) {
      setUploadError(null);
      activatePending(tabId);
      return;
    }
    focusWorkspaceTab(tabId);
  }

  function activateWorkspaceTabByOffset(offset: number) {
    if (workspaceTabIds.length === 0) return;
    const activeIndex = workspaceTabIds.indexOf(activeTab);
    const startIndex = activeIndex >= 0 ? activeIndex : 0;
    const targetIndex =
      (startIndex + offset + workspaceTabIds.length) % workspaceTabIds.length;
    activateWorkspaceTab(workspaceTabIds[targetIndex]!);
  }

  function activateWorkspaceTabByIndex(index: number) {
    if (index < 0 || index >= workspaceTabIds.length) return;
    activateWorkspaceTab(workspaceTabIds[index]!);
  }

  function openWorkspaceTabLauncher() {
    setLauncherOpen(true);
    launcherBtnRef.current?.focus();
  }

  function closeActiveWorkspaceTab() {
    if (!workspaceTabIds.includes(activeTab)) return;
    if (activeTab === DESIGN_FILES_TAB || activeTab === DESIGN_SYSTEM_TAB) return;
    if (isBrowserTabId(activeTab)) {
      closeBrowserTab(activeTab);
      return;
    }
    closeTab(activeTab);
  }

  const closeMissingOfflineTabs = useStableHandler((missing: Map<string, string>) => {
    const current = tabsStateRef.current;
    const browsers = browserTabsFromState(current.browserTabs);
    const closing = new Set(browsers.filter(tab => missing.get(tab.id) === tab.url && missing.has(tab.id)).map(tab => tab.id));
    if (closing.size === 0) return;
    const remaining = browsers.filter(tab => !closing.has(tab.id));
    const active = activeTabRef.current;
    const order = currentOrderedTabIds().filter(id => id === active || !closing.has(id));
    const nextActive = closing.has(active)
      ? tabNavigationRef.current.navigation.afterClose(order, active, DESIGN_FILES_TAB)
      : active;
    for (const id of closing) tabNavigationRef.current.navigation.closed(id);
    setBrowserTabs(remaining);
    if (closing.has(active)) setActiveTab(nextActive);
    commitTabsState(workspaceTabsState(current.tabs, nextActive, remaining));
    if (closing.has(active)) restoreClosedTabFocus(active);
  });

  const offlineTabsKey = JSON.stringify(browserTabs.flatMap(tab =>
    tab.url && /^file:\/\//i.test(tab.url) ? [[tab.id, tab.url]] : [],
  ));
  const activeOfflineTab = browserTabs.some(tab =>
    tab.id === activeTab && tab.url && /^file:\/\//i.test(tab.url),
  ) ? activeTab : null;
  useEffect(() => {
    if (initialMaterializationPending || offlineTabsKey === '[]') return;
    const candidates: [string, string][] = JSON.parse(offlineTabsKey);
    const controller = new AbortController();
    void Promise.allSettled(candidates.map(([, url]) =>
      checkOfflinePreviewFileExists(projectId, url, workspaceContextRef.current, controller.signal),
    )).then(results => {
      if (controller.signal.aborted || activeProjectIdRef.current !== projectId || workspaceIdentityCacheKey(workspaceContextRef.current) !== workspaceScopeKey) return;
      const missing = candidates.filter((_, index) => {
        const result = results[index];
        return result?.status === 'fulfilled' && !result.value;
      });
      if (missing.length > 0) closeMissingOfflineTabs(new Map(missing));
    });
    return () => controller.abort();
  }, [activeOfflineTab, browserOpenRequest?.nonce, closeMissingOfflineTabs, initialMaterializationPending, offlineTabsKey, projectId, workspaceScopeKey]);

  // Open `openName` (focusing it) and close `closeName` in a single tab-state
  // update. Used by the React module pointer (issue #2744): once the user
  // jumps to the HTML entry that renders a module, the dead-end module tab is
  // dropped. Done atomically because calling openFile() then closeTab() would
  // each read the same stale `persistedTabs` prop and the second would clobber
  // the first.
  function openFileReplacing(openName: string, closeName: string, present = false) {
    afterActiveManualEditSettles(() => {
      setUploadError(null);
      const currentTabs = tabsStateRef.current.tabs;
      const withoutClosed = currentTabs.filter((tabName) => tabName !== closeName);
      const nextTabs = withoutClosed.includes(openName)
        ? withoutClosed
        : [...withoutClosed, openName];
      commitTabsState(workspaceTabsState(nextTabs, openName));
      if (present) setPresentedFile((current) => current && { ...current, name: openName });
      setActiveTab(openName);
    });
  }

  function openFileForPreviewComment(name: string, commentId: string, present?: boolean) {
    previewCommentActivationNonceRef.current += 1;
    setPreviewCommentActivationRequest({
      commentId,
      nonce: previewCommentActivationNonceRef.current,
      present,
    });
    openFile(name);
  }

  async function closeTab(name: string) {
    const taskAtRequest = projectId;
    if (manualEditExitHandlersRef.current.has(name) && !await settleManualEdit(name)) return false;
    if (activeProjectIdRef.current !== taskAtRequest) return false;
    const sketchEntry = sketchesRef.current[name];
    if (sketchEntry && (sketchEntry.dirty || !sketchEntry.persisted)) {
      const label = t('sketch.close');
      if (!await requestConfirmation({ title: label, description: t('sketch.closeConfirm'), confirmLabel: label })) return false;
    }
    if (activeProjectIdRef.current !== taskAtRequest) return false;
    return performCloseTab(name);
  }

  function performCloseTab(name: string) {
    const sketchEntry = sketchesRef.current[name];
    const isPending = sketchEntry && !sketchEntry.persisted;
    const current = tabsStateRef.current;
    const nextActive = activeTabRef.current === name ? nextTabAfterClose(name) : activeTabRef.current;
    // Terminal tabs own a daemon PTY that now outlives unmount (so tab switches
    // reattach cheaply). An explicit Close is the one place we terminate it —
    // kill the LIVE session (which may differ from the tab's original id after
    // a Restart), falling back to the tab id when the surface never reported.
    if (isTerminalTabId(name)) {
      const originalId = terminalIdFromTabId(name);
      const liveId = terminalLiveSessionsRef.current.get(originalId) ?? originalId;
      void killTerminal(projectId, liveId, {
        keepalive: true,
        workspaceContext,
      });
      terminalLiveSessionsRef.current.delete(originalId);
    }
    if (!isPending) rememberClosedTab(name);
    tabNavigationRef.current.navigation.closed(name);
    if (isPending) {
      setSketches((curr) => {
        const next = { ...curr };
        clearSketchAutosave(name);
        sketchSceneRevisionRef.current.delete(name);
        delete next[name];
        return next;
      });
      setActiveTab(nextActive);
      commitTabsState(workspaceTabsState(current.tabs, nextActive));
      restoreClosedTabFocus(name);
      return true;
    }
    const nextTabs = current.tabs.filter((n) => n !== name);
    commitTabsState(workspaceTabsState(nextTabs, nextActive));
    setActiveTab(nextActive);
    setSketches((curr) => {
      const next = { ...curr };
      const entry = next[name];
      if (entry && !entry.persisted) {
        clearSketchAutosave(name);
        delete next[name];
      }
      return next;
    });
    restoreClosedTabFocus(name);
    return true;
  }

  function restoreClosedTabFocus(closedId: string) {
    const previousFocus = document.activeElement;
    const tabOwnedFocus = previousFocus instanceof HTMLElement
      && previousFocus.closest<HTMLElement>('[data-file-tab-id]')?.dataset.fileTabId === closedId;
    if (!tabOwnedFocus) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement?.isConnected) return;
      Array.from(tabsBarRef.current?.querySelectorAll<HTMLElement>('[data-file-tab-id]') ?? [])
        .find(tab => tab.dataset.fileTabId === activeTabRef.current)?.focus({ preventScroll: true });
    });
  }

  function currentOrderedTabIds() {
    const state = tabsStateRef.current;
    const pending = Object.keys(sketchesRef.current).filter(id => !sketchesRef.current[id]?.persisted && !state.tabs.includes(id));
    return orderWorkspaceTabs([...state.tabs, ...pending], browserTabsFromState(state.browserTabs)).map(tab => tab.id);
  }

  function nextTabAfterClose(id: string) {
    return tabNavigationRef.current.navigation.afterClose(currentOrderedTabIds(), id, DESIGN_FILES_TAB);
  }

  function rememberClosedTab(id: string, browser?: BrowserWorkspaceTab) {
    closedTabsRef.current.push({ id, browser, index: currentOrderedTabIds().indexOf(id) });
    if (closedTabsRef.current.length > 25) closedTabsRef.current.shift();
  }

  function reopenClosedTab() {
    afterActiveManualEditSettles(() => {
      const closed = closedTabsRef.current.pop();
      if (!closed) return;
      if (closed.browser) {
        const nextBrowsers = [...browserTabsFromState(tabsStateRef.current.browserTabs), closed.browser];
        setBrowserTabs(nextBrowsers);
        commitTabsState(workspaceTabsState(tabsStateRef.current.tabs, closed.id, nextBrowsers));
        setActiveTab(closed.id);
      } else if (isTerminalTabId(closed.id)) {
        const task = projectId;
        void createTerminal(projectId, undefined, workspaceContext).then(terminal => {
          if (terminal && activeProjectIdRef.current === task) openFileRef.current(`terminal:${terminal.id}`);
          else if (terminal) void killTerminal(task, terminal.id, { workspaceContext });
          else if (activeProjectIdRef.current === task) {
            closedTabsRef.current.push(closed);
            setLauncherToast({ message: t('workspace.terminalStartFailed'), tone: 'error' });
          }
        }).catch(error => {
          if (activeProjectIdRef.current !== task) return;
          closedTabsRef.current.push(closed);
          setLauncherToast({ message: userFacingError(error, t, 'workspace.terminalStartFailed'), tone: 'error' });
        });
      } else {
        const current = tabsStateRef.current.tabs;
        const next = current.includes(closed.id) ? current : [...current.slice(0, closed.index), closed.id, ...current.slice(closed.index)];
        commitTabsState(workspaceTabsState(next, closed.id));
        setActiveTab(closed.id);
        const file = workspaceFiles.find(file => file.name === closed.id);
        if (file) onFileContextActivate?.(file.path ?? file.name);
      }
    });
  }

  async function closeWorkspaceTabGroup(ids: string[]) {
    const task = projectId;
    for (const id of ids) {
      if (activeProjectIdRef.current !== task) return;
      if (!await (isBrowserTabId(id) ? closeBrowserTab(id) : closeTab(id))) break;
    }
  }

  function reorderPersistedTab(
    draggedName: string,
    targetName: string,
    edge: TabDropEdge,
  ) {
    if (draggedName === targetName) return;
    const current = tabsStateRef.current;
    const ordered = orderWorkspaceTabs(current.tabs, browserTabsFromState(current.browserTabs));
    if (!ordered.some(tab => tab.id === draggedName)) return;
    const nextOrder = ordered.filter(tab => tab.id !== draggedName);
    const targetIndex = nextOrder.findIndex(tab => tab.id === targetName);
    if (targetIndex === -1) return;
    nextOrder.splice(edge === 'after' ? targetIndex + 1 : targetIndex, 0, ordered.find(tab => tab.id === draggedName)!);
    const nextTabs = nextOrder.filter(tab => tab.kind === 'file').map(tab => tab.id);
    const nextBrowsers = reanchorBrowserTabsToCurrentOrder(nextOrder, browserTabsFromState(current.browserTabs))
      .sort((a, b) => nextOrder.findIndex(tab => tab.id === a.id) - nextOrder.findIndex(tab => tab.id === b.id));
    if (arraysEqual(nextOrder.map(tab => tab.id), ordered.map(tab => tab.id))) return;
    tabNavigationRef.current.navigation.moved();
    setBrowserTabs(nextBrowsers);
    commitTabsState(workspaceTabsState(nextTabs, current.active, nextBrowsers));
  }

  function clearTabDragState() {
    draggedTabNameRef.current = null;
    setDraggedTabName(null);
    setDragOverTab(null);
  }

  async function handleFilePicked(ev: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(ev.target.files ?? []);
    ev.target.value = '';
    await uploadFiles(picked);
  }

  async function uploadFiles(picked: File[]) {
    if (picked.length === 0) return;

    setUploadError(null);
    // Cohort math is shared across all three upload surfaces; see
    // `analytics/upload-tracking.ts` for the per-file → batch reduction.
    const cohort = deriveUploadCohort(picked);
    let result: UploadProjectFilesResult;
    try {
      result = await uploadProjectFiles(projectId, picked, uploadDir, workspaceContext);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      notifyToast({ message: userFacingError(err, t, 'feedback.uploadFailed'), tone: 'error' });
      trackFileUploadResult(analytics.track, {
        page_name: 'file_manager',
        area: 'file_manager',
        project_id: projectId,
        ...cohort,
        result: 'failed',
        error_code: detail,
      });
      return;
    }
    if (result.uploaded.length > 0) {
      await onRefreshFiles();
      const lastUploaded = result.uploaded[result.uploaded.length - 1];
      if (lastUploaded?.path) openFile(lastUploaded.path, { forcePersist: true });
    }

    if (result.failed.length > 0) {
      notifyToast({ message: t('feedback.uploadSummary', { succeeded: result.uploaded.length, failed: result.failed.length }), tone: 'error' });
      console.warn('Project upload had failures', result.failed);
      trackFileUploadResult(analytics.track, {
        page_name: 'file_manager',
        area: 'file_manager',
        project_id: projectId,
        ...cohort,
        result: 'failed',
        ...(result.error ? { error_code: result.error } : {}),
      });
    } else if (result.uploaded.length > 0) {
      notifyToast({ message: t('feedback.uploadSummary', { succeeded: result.uploaded.length, failed: 0 }), tone: 'success' });
      trackFileUploadResult(analytics.track, {
        page_name: 'file_manager',
        area: 'file_manager',
        project_id: projectId,
        ...cohort,
        result: 'success',
      });
    }
  }

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const isAllowedDropTarget = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      return Boolean(target.closest('.df-panel, .composer'));
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e) || isAllowedDropTarget(e.target)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e) || isAllowedDropTarget(e.target)) return;
      e.preventDefault();
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // Browser-style shortcuts for the high-frequency Design Files workspace
  // tabs. Capture phase prevents the host browser/Electron shell from opening
  // or closing its own top-level tab before the workspace handles the command.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const key = e.key;
      const lowerKey = key.toLowerCase();
      const primaryModifier = (e.metaKey || e.ctrlKey) && !e.altKey;
      const ctrlWithoutPlatformModifiers = e.ctrlKey && !e.metaKey && !e.altKey;
      const commandOption = e.metaKey && e.altKey && !e.ctrlKey;

      if (primaryModifier && e.shiftKey && lowerKey === 't') {
        consumeFileWorkspaceTabShortcut(e);
        reopenClosedTab();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && lowerKey === 'w') {
        consumeFileWorkspaceTabShortcut(e);
        void closeWorkspaceTabGroup(currentOrderedTabIds().filter(id => id !== activeTabRef.current).reverse());
        return;
      }

      if (primaryModifier && !e.shiftKey && lowerKey === 't') {
        consumeFileWorkspaceTabShortcut(e);
        openWorkspaceTabLauncher();
        return;
      }

      if (primaryModifier && !e.shiftKey && lowerKey === 'w') {
        consumeFileWorkspaceTabShortcut(e);
        closeActiveWorkspaceTab();
        return;
      }

      if (ctrlWithoutPlatformModifiers && key === 'Tab') {
        consumeFileWorkspaceTabShortcut(e);
        activateWorkspaceTabByOffset(e.shiftKey ? -1 : 1);
        return;
      }

      if (
        (ctrlWithoutPlatformModifiers && !e.shiftKey && key === 'PageDown')
        || (commandOption && !e.shiftKey && key === 'ArrowRight')
      ) {
        consumeFileWorkspaceTabShortcut(e);
        activateWorkspaceTabByOffset(1);
        return;
      }

      if (
        (ctrlWithoutPlatformModifiers && !e.shiftKey && key === 'PageUp')
        || (commandOption && !e.shiftKey && key === 'ArrowLeft')
      ) {
        consumeFileWorkspaceTabShortcut(e);
        activateWorkspaceTabByOffset(-1);
        return;
      }

      if (primaryModifier && !e.shiftKey && /^[1-9]$/u.test(key)) {
        consumeFileWorkspaceTabShortcut(e);
        const index = key === '9' ? workspaceTabIds.length - 1 : Number(key) - 1;
        activateWorkspaceTabByIndex(index);
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  });

  async function handleDelete(name: string) {
    if (mutationBlocked) return; // fail-closed project mutation gate
    const label = t('common.delete');
    if (!await requestConfirmation({ title: label, description: t('workspace.deleteFileConfirm', { name }), confirmLabel: label })) return;
    if (activeProjectIdRef.current !== projectId) return;
    const deletePath = projectFileDeletePath(files, name);
    const ok = await deleteProjectFile(projectId, deletePath, workspaceContext);
    if (ok) {
      notifyToast({ message: t('feedback.deleted'), tone: 'success' });
      await onRefreshFiles();
      const nextTabs = persistedTabs.filter((n) => n !== name);
      if (activeTab === name) {
        // User is viewing the file being deleted: fall back to another
        // open tab (or the Design Files panel if none remain).
        const nextActive = nextTabs[nextTabs.length - 1] ?? null;
        onTabsStateChange(workspaceTabsState(nextTabs, nextActive));
        setActiveTab(nextActive ?? DESIGN_FILES_TAB);
      } else {
        // Deletion was triggered from the Design Files panel (or another
        // tab). We preserve `activeTab` because the user is viewing a
        // different context (Design Files or another tab) and shouldn't
        // be navigated away. Only clear the persisted active reference
        // when it points at the deleted file so we don't leave a dangling
        // pointer behind.
        const nextActive = tabsState.active === name ? null : tabsState.active;
        onTabsStateChange(workspaceTabsState(nextTabs, nextActive));
      }
      setSketches((curr) => {
        const next = { ...curr };
        clearSketchAutosave(name);
        delete next[name];
        return next;
      });
    } else {
      notifyToast({ message: t('feedback.deleteFailed'), tone: 'error' });
    }
  }

  async function handleDeleteMany(names: string[]) {
    if (mutationBlocked) return; // fail-closed project mutation gate
    if (names.length === 0) return;
    const label = t('common.delete');
    if (!await requestConfirmation({ title: label, description: t('workspace.deleteSelectedFilesConfirm', { n: names.length }), confirmLabel: label })) return;
    if (activeProjectIdRef.current !== projectId) return;
    const deleted: string[] = [];
    const failed: string[] = [];
    for (const name of names) {
      const deletePath = projectFileDeletePath(files, name);
      const ok = await deleteProjectFile(projectId, deletePath, workspaceContext);
      if (ok) deleted.push(name);
      else failed.push(name);
    }
    if (deleted.length > 0) {
      await onRefreshFiles();
      const deletedSet = new Set(deleted);
      const nextTabs = persistedTabs.filter((n) => !deletedSet.has(n));
      if (activeTab && deletedSet.has(activeTab)) {
        const nextActive = nextTabs[nextTabs.length - 1] ?? null;
        onTabsStateChange(workspaceTabsState(nextTabs, nextActive));
        setActiveTab(nextActive ?? DESIGN_FILES_TAB);
      } else {
        const nextActive =
          tabsState.active && deletedSet.has(tabsState.active) ? null : tabsState.active;
        onTabsStateChange(workspaceTabsState(nextTabs, nextActive));
      }
      setSketches((curr) => {
        const next = { ...curr };
        for (const name of deleted) {
          clearSketchAutosave(name);
          sketchSceneRevisionRef.current.delete(name);
          delete next[name];
        }
        return next;
      });
    }
    notifyToast({ message: t('feedback.deleteSummary', { succeeded: deleted.length, failed: failed.length }), tone: failed.length ? 'error' : 'success' });
  }

  async function handleRename(oldName: string, nextName: string): Promise<ProjectFile | null> {
    if (mutationBlocked) return null; // fail-closed project mutation gate
    const hasPendingSketchConflict = Object.entries(sketches).some(
      ([name, sketch]) => !sketch.persisted && sameFileName(name, nextName),
    );
    if (nextName !== oldName && hasPendingSketchConflict) {
      throw new Error(
        `A pending sketch named "${nextName}" is already open. Save or close it before renaming.`,
      );
    }

    const result = await renameProjectFile(projectId, oldName, nextName, workspaceContext);
    const renamed = result.file;
    await onRefreshFiles();
    await refreshProjectFolders();

    const nextTabs = persistedTabs.map((name) => (name === oldName ? renamed.name : name));
    const nextActive = tabsState.active === oldName ? renamed.name : tabsState.active;
    onTabsStateChange(workspaceTabsState(nextTabs, nextActive));
    if (activeTab === oldName) setActiveTab(renamed.name);

    setSketches((curr) => {
      const entry = curr[oldName];
      if (!entry) return curr;
      const next = { ...curr };
      clearSketchAutosave(oldName);
      const revision = sketchSceneRevisionRef.current.get(oldName);
      sketchSceneRevisionRef.current.delete(oldName);
      if (revision !== undefined) sketchSceneRevisionRef.current.set(renamed.name, revision);
      delete next[oldName];
      next[renamed.name] = isSketchName(renamed.name)
        ? { ...entry, sourceKey: sketchFileSourceKey(projectId, renamed) }
        : entry;
      return next;
    });

    return renamed;
  }

  async function startNewSketch() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const base = `sketch-${stamp}.sketch.json`;
    // Create under the folder currently being viewed, if any. The slash-joined
    // name flows through as the sketch's tab id and save path; the daemon's
    // sanitizePath turns it into a real subdirectory on save.
    const name = uploadDir ? `${uploadDir}/${base}` : base;
    const scene = emptySketchScene(name);
    sketchSceneRevisionRef.current.set(name, 0);
    setSketches((curr) => ({
      ...curr,
      [name]: {
        version: 1,
        rawItems: [],
        discardRawItemsOnSave: false,
        items: [],
        scene,
        dirty: false,
        persisted: false,
        loaded: true,
        saving: true,
      },
    }));
    activatePending(name);
    const ok = await saveSketch(name, scene, {
      activate: true,
      refreshFiles: true,
      showSaving: false,
    });
    if (ok === false) {
      setSketches((curr) => ({
        ...curr,
        [name]: {
          ...(curr[name] ?? defaultSketchState(name, scene)),
          dirty: true,
          persisted: false,
          saving: false,
        },
      }));
    }
  }

  async function createMarkdownDocument() {
    const target = nextMarkdownDocumentPath(files, uploadDir);
    const file = await writeProjectTextFile(
      projectId,
      target,
      initialMarkdownDocument(target, projectKind, t),
      undefined,
      workspaceContext,
    );
    if (!file) {
      notifyToast({ message: t('feedback.saveFailed'), tone: 'error' });
      return;
    }
    notifyToast({ message: t('feedback.created'), tone: 'success' });
    await onRefreshFiles();
    await refreshProjectFolders();
    openFile(file.name, { forcePersist: true });
  }

  const activeSketchFile = useMemo(() => {
    if (!isSketchName(activeTab)) return null;
    return visibleFiles.find((file) => file.name === activeTab) ?? null;
  }, [activeTab, visibleFiles]);
  const activeSketchSourceKey = activeSketchFile ? sketchFileSourceKey(projectId, activeSketchFile) : null;
  const activeSketchEntry = isSketchName(activeTab) ? sketches[activeTab] : undefined;
  const activeSketchLoaded = Boolean(
    activeSketchEntry?.loaded
    && (
      !activeSketchEntry.persisted
      || (activeSketchSourceKey !== null && activeSketchEntry.sourceKey === activeSketchSourceKey)
    ),
  );

  // When the active tab is a sketch we don't have items for yet, load from
  // disk. Pending sketches start with loaded=true and skip this path.
  useEffect(() => {
    if (activeTab === DESIGN_FILES_TAB) return;
    if (!isSketchName(activeTab)) return;
    if (activeSketchLoaded) return;
    if (!activeSketchFile) return;
    void loadSketchFile(activeSketchFile);
  }, [activeSketchFile, activeSketchLoaded, activeTab, loadSketchFile]);

  function setSketchScene(
    name: string,
    scene: ExcalidrawSketchScene,
    options: { markDirty?: boolean; discardLegacyItems?: boolean } = {},
  ) {
    sketchSceneRevisionRef.current.set(name, (sketchSceneRevisionRef.current.get(name) ?? 0) + 1);
    setSketches((curr) => ({
      ...curr,
      [name]: {
        ...(curr[name] ?? {
          version: 1,
          rawItems: [],
          discardRawItemsOnSave: false,
          items: [],
          scene: emptySketchScene(name),
          persisted: false,
          loaded: true,
          saving: false,
        }),
        scene,
        items: options.discardLegacyItems ? [] : (curr[name]?.items ?? []),
        dirty: options.markDirty === false ? (curr[name]?.dirty ?? false) : true,
        discardRawItemsOnSave: options.discardLegacyItems ?? curr[name]?.discardRawItemsOnSave ?? false,
      } as SketchState,
    }));
    if (options.markDirty !== false) {
      queueSketchAutosave(name, scene);
    }
  }

  function clearSketch(name: string) {
    const scene = emptySketchScene(name);
    sketchSceneRevisionRef.current.set(name, (sketchSceneRevisionRef.current.get(name) ?? 0) + 1);
    setSketches((curr) => ({
      ...curr,
      [name]: {
        ...(curr[name] ?? {
          version: 1,
          rawItems: [],
          discardRawItemsOnSave: false,
          items: [],
          scene: emptySketchScene(name),
          persisted: false,
          loaded: true,
          saving: false,
        }),
        items: [],
        scene,
        dirty: true,
        discardRawItemsOnSave: true,
      } as SketchState,
    }));
    queueSketchAutosave(name, scene);
  }

  async function saveSketch(
    name: string,
    sceneOverride?: ExcalidrawSketchScene,
    options: SaveSketchOptions = {},
    revisionOverride?: number,
  ): Promise<boolean | undefined> {
    const entry = sketches[name] ?? (sceneOverride ? defaultSketchState(name, sceneOverride) : null);
    if (!entry) return;
    const scene = sceneOverride ?? entry.scene;
    const currentRevision = sketchSceneRevisionRef.current.get(name) ?? 0;
    const revision = revisionOverride ?? currentRevision;
    if (revision === currentRevision) clearSketchAutosave(name);
    if (sketchSaveInFlightRef.current.has(name)) {
      if (options.showSaving !== false) {
        setSketches((curr) => ({
          ...curr,
          [name]: {
            ...(curr[name] ?? entry),
            saving: true,
          },
        }));
      }
      return new Promise((resolve) => {
        const pending = pendingSketchSavesRef.current.get(name);
        pendingSketchSavesRef.current.set(name, {
          scene,
          revision,
          options: pending ? mergeSketchSaveOptions(pending.options, options) : options,
          resolvers: [...(pending?.resolvers ?? []), resolve],
        });
      });
    }
    return runSketchSave(name, entry, scene, options, revision);
  }

  async function runSketchSave(
    name: string,
    entry: SketchState,
    scene: ExcalidrawSketchScene,
    options: SaveSketchOptions,
    revision: number,
  ): Promise<boolean | undefined> {
    sketchSaveInFlightRef.current.add(name);
    const showSaving = options.showSaving !== false;
    if (showSaving) {
      setSketches((curr) => ({
        ...curr,
        [name]: {
          ...(curr[name] ?? entry),
          saving: true,
        },
      }));
    }
    const text = serializeExcalidrawSketchScene(scene, name);
    const startedAt = Date.now();
    let result: boolean | undefined;
    try {
      const file = await writeProjectTextFile(projectId, name, text, undefined, workspaceContext);
      const elapsed = Date.now() - startedAt;
      // Ensures saving UI shows so the button does not flicker
      if (showSaving && elapsed < 500) await new Promise((resolve) => setTimeout(resolve, 500 - elapsed));
      if (file) {
        const savedSourceKey = sketchFileSourceKey(projectId, file);
        const hasPendingSave = pendingSketchSavesRef.current.has(name);
        const savedRevisionIsCurrent = revision === (sketchSceneRevisionRef.current.get(name) ?? 0);
        const savedAt = Date.now();
        setSketches((curr) => {
          const current = curr[name] ?? entry;
          return {
            ...curr,
            [name]: hasPendingSave || !savedRevisionIsCurrent
              ? {
                ...current,
                sourceKey: savedSourceKey,
                persisted: true,
                loaded: true,
                saving: hasPendingSave,
              }
              : {
                ...current,
                version: 2,
                rawItems: [],
                items: [],
                scene,
                sourceKey: savedSourceKey,
                discardRawItemsOnSave: false,
                dirty: false,
                persisted: true,
                saving: false,
                savedAt,
              },
          };
        });
        if (!hasPendingSave) {
          // Promote the previously-pending sketch into the persisted tab list.
          const currentTabs = tabsStateRef.current.tabs;
          if (options.activate !== false || !currentTabs.includes(name)) {
            const nextTabs = currentTabs.includes(name) ? currentTabs : [...currentTabs, name];
            const nextActive = options.activate === false ? (tabsStateRef.current.active ?? null) : name;
            commitTabsState(workspaceTabsState(nextTabs, nextActive));
          }
          if (options.activate !== false) setActiveTab(name);
          if (options.refreshFiles !== false) {
            await onRefreshFiles();
            await refreshProjectFolders();
          }
        }
        result = true;
      } else {
        const hasPendingSave = pendingSketchSavesRef.current.has(name);
        setSketches((curr) => ({
          ...curr,
          [name]: {
            ...(curr[name] ?? entry),
            saving: hasPendingSave,
          },
        }));
        result = false;
      }
    } finally {
      sketchSaveInFlightRef.current.delete(name);
    }

    const pending = pendingSketchSavesRef.current.get(name);
    if (pending) {
      pendingSketchSavesRef.current.delete(name);
      const pendingResult = await saveSketch(name, pending.scene, pending.options, pending.revision);
      for (const resolve of pending.resolvers) resolve(pendingResult);
      return pendingResult;
    }

    return result;
  }

  function queueSketchAutosave(name: string, scene: ExcalidrawSketchScene) {
    clearSketchAutosave(name);
    const revision = sketchSceneRevisionRef.current.get(name) ?? 0;
    const options: SaveSketchOptions = {
      activate: false,
      refreshFiles: false,
      showSaving: false,
    };
    if (sketchSaveInFlightRef.current.has(name)) {
      const pending = pendingSketchSavesRef.current.get(name);
      pendingSketchSavesRef.current.set(name, {
        scene,
        revision,
        options: pending ? mergeSketchSaveOptions(pending.options, options) : options,
        resolvers: pending?.resolvers ?? [],
      });
      return;
    }
    sketchAutosaveDraftsRef.current.set(name, { scene, revision, options });
    const timer = setTimeout(() => {
      sketchAutosaveTimersRef.current.delete(name);
      sketchAutosaveDraftsRef.current.delete(name);
      void saveSketch(name, scene, options, revision);
    }, SKETCH_AUTOSAVE_DELAY_MS);
    sketchAutosaveTimersRef.current.set(name, timer);
  }

  function clearSketchAutosave(name: string) {
    const timer = sketchAutosaveTimersRef.current.get(name);
    if (timer) clearTimeout(timer);
    sketchAutosaveTimersRef.current.delete(name);
    sketchAutosaveDraftsRef.current.delete(name);
  }

  function flushPendingSketchAutosaves() {
    const queued = Array.from(sketchAutosaveDraftsRef.current.entries());
    if (queued.length === 0) return;
    for (const [name, draft] of queued) {
      const timer = sketchAutosaveTimersRef.current.get(name);
      if (timer) clearTimeout(timer);
      sketchAutosaveTimersRef.current.delete(name);
      sketchAutosaveDraftsRef.current.delete(name);
      void saveSketch(name, draft.scene, draft.options, draft.revision);
    }
  }
  flushPendingSketchAutosavesRef.current = flushPendingSketchAutosaves;

  async function exportSketchImage(
    sketchName: string,
    base64: string,
    imageFileName: string,
  ): Promise<{ fileName: string } | false> {
    const targetDir = parentDirForProjectFile(sketchName);
    const targetName = targetDir ? `${targetDir}/${imageFileName}` : imageFileName;
    const file = await writeProjectBase64File(projectId, targetName, base64, workspaceContext);
    if (!file) {
      setUploadError(t('common.exportImageFailed'));
      return false;
    }
    setUploadError(null);
    await onRefreshFiles();
    await refreshProjectFolders();
    return { fileName: file.name };
  }

  const activeFile = useMemo<ProjectFile | null>(() => {
    if (
      activeTab === DESIGN_FILES_TAB
      || activeTab === DESIGN_SYSTEM_TAB
      || isBrowserTabId(activeTab)
    ) return null;
    const onDisk = workspaceFiles.find((f) => f.name === activeTab);
    if (onDisk) return onDisk;
    const activeSketch = sketches[activeTab];
    if (isSketchName(activeTab) && activeSketch && !activeSketch.persisted) {
      return {
        name: activeTab,
        path: activeTab,
        type: 'file',
        size: 0,
        mtime: Date.now(),
        kind: 'sketch',
        mime: 'application/json',
      };
    }
    return null;
  }, [activeTab, workspaceFiles, sketches]);
  const activeViewerFile =
    activeFile && !(activeFile.kind === 'sketch' && isSketchName(activeFile.name))
      ? activeFile
      : null;
  const activeHtmlViewerFile = activeViewerFile?.kind === 'html' ? activeViewerFile : null;
  const [presentationHost, setPresentationHost] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    // The fullscreen target must outlive the file viewer mounted inside it.
    const host = document.createElement('div');
    document.body.append(host);
    setPresentationHost(host);
    return () => host.remove();
  }, []);
  const [presentedFile, setPresentedFile] = useState<{ projectId: string; name: string; pageMenuOpen: boolean } | null>(null);
  const presentedName = !collapsed && presentedFile?.projectId === projectId
    && presentedFile.name === activeHtmlViewerFile?.name ? presentedFile.name : null;
  useEffect(() => {
    if (!presentedFile || presentedName) return;
    setPresentedFile(null);
    if (presentationHost && document.fullscreenElement === presentationHost) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }, [presentationHost, presentedFile, presentedName]);
  const presentationFiles = useMemo(
    () => workspaceFiles.filter((file) => file.kind === 'html' && file.type !== 'dir'),
    [workspaceFiles],
  );
  const htmlViewerFileSnapshotsRef = useRef<{
    projectId: string;
    files: Map<string, ProjectFile>;
  }>({ projectId, files: new Map() });
  if (htmlViewerFileSnapshotsRef.current.projectId !== projectId) {
    htmlViewerFileSnapshotsRef.current = { projectId, files: new Map() };
  }
  const htmlViewerFileSnapshots = htmlViewerFileSnapshotsRef.current.files;
  for (const candidate of workspaceFiles) {
    if (candidate.kind !== 'html') continue;
    // Retained viewers stay mounted at the real viewport size, so let them
    // consume file revisions while inactive. They can finish the one required
    // navigation behind the active tab; activation then remains a pure
    // visibility swap instead of combining resize + navigation in one frame.
    htmlViewerFileSnapshots.set(candidate.name, candidate);
  }
  useEffect(() => {
    setLiveHtmlViewerFileNames([]);
    setProtectedHtmlViewerFileNames(new Set());
  }, [projectId]);
  useEffect(() => {
    if (!activeHtmlViewerFile) return;
    setLiveHtmlViewerFileNames((current) => [
      activeHtmlViewerFile.name,
      ...current.filter((name) => name !== activeHtmlViewerFile.name),
    ].slice(0, HTML_VIEWER_KEEPALIVE_CAP));
  }, [activeHtmlViewerFile?.name, projectId]);
  useEffect(() => {
    setLiveHtmlViewerFileNames((current) => {
      const openHtmlNames = new Set(persistedTabs);
      const next = current.filter((name) => openHtmlNames.has(name));
      return next.length === current.length ? current : next;
    });
    setProtectedHtmlViewerFileNames((current) => {
      const openNames = new Set(persistedTabs);
      const next = new Set([...current].filter((name) => openNames.has(name)));
      return next.size === current.size ? current : next;
    });
    for (const name of htmlViewerFileSnapshots.keys()) {
      if (!persistedTabs.includes(name)) htmlViewerFileSnapshots.delete(name);
    }
  }, [persistedTabs]);
  const committedHtmlFileNames = useMemo(
    () => new Set(workspaceFiles.filter((file) => file.kind === 'html').map((file) => file.name)),
    [workspaceFiles],
  );
  const effectiveFilesGeneration = filesGeneration ?? 0;
  const pendingDeletedManualEditRef = useRef<Map<string, {
    projectId: string;
    witnessGeneration: number;
    status: 'settling' | 'revalidating' | 'accepted' | 'failed';
    acceptedGeneration?: number;
    failedWitnessGeneration?: number;
  }>>(new Map());
  const effectiveFilesGenerationRef = useRef(effectiveFilesGeneration);
  effectiveFilesGenerationRef.current = effectiveFilesGeneration;
  const [pendingDeletedManualEditRevision, setPendingDeletedManualEditRevision] = useState(0);
  useEffect(() => {
    for (const name of committedHtmlFileNames) {
      const pendingDecision = pendingDeletedManualEditRef.current.get(name);
      // A successful manual save can trigger its ordinary (cached) file-list
      // refresh before safeExit resolves. Do not let that intermediate response
      // cancel the mandatory fresh R2 revalidation while R1 is still settling.
      if (
        !pendingDecision
        || pendingDecision.projectId !== projectId
        || (
          pendingDecision.status === 'failed'
          && pendingDecision.failedWitnessGeneration != null
          && effectiveFilesGeneration > pendingDecision.failedWitnessGeneration
        )
        || (
          pendingDecision.status === 'accepted'
          && pendingDecision.acceptedGeneration != null
          && effectiveFilesGeneration >= pendingDecision.acceptedGeneration
        )
      ) {
        pendingDeletedManualEditRef.current.delete(name);
      }
    }

    const missingNames = [...htmlViewerFileSnapshots.keys()].filter(
      (name) => !committedHtmlFileNames.has(name),
    );
    const purgeNames = (names: string[]) => {
      if (names.length === 0) return;
      const removed = new Set(names);
      setLiveHtmlViewerFileNames((current) => current.filter((name) => !removed.has(name)));
      setProtectedHtmlViewerFileNames((current) => new Set(
        [...current].filter((name) => !removed.has(name)),
      ));
      for (const name of names) {
        htmlViewerFileSnapshots.delete(name);
        pendingDeletedManualEditRef.current.delete(name);
      }
      iframeKeepAlivePool.evictMatching(
        (entry) => entry.projectId === projectId && names.some(
          (name) => entry.fileName === name || entry.fileName.startsWith(`${name}:`),
        ),
      );
    };

    for (const name of missingNames) {
      // Some parent transitions can temporarily render an empty list without
      // committing a new file-list observation. In that state an open tab is
      // still the stronger witness: only a supplied, advanced generation may
      // prove that the file is actually gone. Explicit tab removal is handled
      // by the persisted-tabs cleanup effect above.
      if (filesGeneration == null && persistedTabs.includes(name)) continue;
      const pendingDecision = pendingDeletedManualEditRef.current.get(name);
      if (pendingDecision) {
        if (
          pendingDecision.projectId === projectId
          && pendingDecision.status === 'accepted'
          && pendingDecision.acceptedGeneration != null
          && effectiveFilesGeneration >= pendingDecision.acceptedGeneration
        ) {
          purgeNames([name]);
        } else if (
          pendingDecision.projectId === projectId
          && pendingDecision.status === 'failed'
          && pendingDecision.failedWitnessGeneration != null
          && effectiveFilesGeneration > pendingDecision.failedWitnessGeneration
        ) {
          purgeNames([name]);
        }
        continue;
      }
      if (!protectedHtmlViewerFileNames.has(name)) {
        purgeNames([name]);
        continue;
      }
      if (!manualEditExitHandlersRef.current.has(name)) {
        purgeNames([name]);
        continue;
      }
      const decision = {
        projectId,
        witnessGeneration: effectiveFilesGeneration,
        status: 'settling' as const,
      };
      pendingDeletedManualEditRef.current.set(name, decision);
      void settleManualEdit(name).then((ok) => {
        if (pendingDeletedManualEditRef.current.get(name) !== decision) return;
        if (!ok) {
          pendingDeletedManualEditRef.current.delete(name);
          return;
        }
        const revalidatingDecision = { ...decision, status: 'revalidating' as const };
        pendingDeletedManualEditRef.current.set(name, revalidatingDecision);
        // The fallback witness starts when R2 starts, after safeExit has awaited
        // any ordinary save-triggered refresh. That already-accepted response
        // must not immediately count as the later authority after R2 fails.
        const failedWitnessGeneration = effectiveFilesGenerationRef.current;
        // The save may recreate a file that the R1 list observed as missing.
        // Force an uncached R2 observation and bind the deletion decision to
        // that exact accepted generation. An ordinary save-triggered refresh
        // may finish first (or a later refresh may overtake R2); neither is
        // evidence that R2 still observed the file as missing.
        void (async () => {
          const markRevalidationFailed = () => {
            if (pendingDeletedManualEditRef.current.get(name) !== revalidatingDecision) return;
            pendingDeletedManualEditRef.current.set(name, {
              ...revalidatingDecision,
              status: 'failed',
              failedWitnessGeneration,
            });
            setPendingDeletedManualEditRevision((current) => current + 1);
          };
          try {
            const result = await onRefreshFiles({ fresh: true });
            if (pendingDeletedManualEditRef.current.get(name) !== revalidatingDecision) return;
            const acceptedGeneration = result?.acceptedGeneration;
            if (acceptedGeneration == null) {
              markRevalidationFailed();
              return;
            }
            pendingDeletedManualEditRef.current.set(name, {
              ...revalidatingDecision,
              status: 'accepted',
              acceptedGeneration,
            });
            setPendingDeletedManualEditRevision((current) => current + 1);
          } catch {
            // A failed revalidation is not proof of deletion. Keep the viewer
            // until a later accepted generation can decide.
            markRevalidationFailed();
          }
        })();
      });
    }
  }, [committedHtmlFileNames, effectiveFilesGeneration, filesGeneration, iframeKeepAlivePool, onRefreshFiles, pendingDeletedManualEditRevision, persistedTabs, projectId, protectedHtmlViewerFileNames, settleManualEdit]);
  const mountedHtmlViewerFiles = useMemo(() => {
    const candidates = activeHtmlViewerFile
        ? [
            activeHtmlViewerFile.name,
            ...protectedHtmlViewerFileNames,
            ...liveHtmlViewerFileNames.filter((name) => name !== activeHtmlViewerFile.name),
          ]
        : [...protectedHtmlViewerFileNames, ...liveHtmlViewerFileNames];
    // Manual Edit is exited (and pending edits flushed) before activation can
    // leave a tab. Protected viewers are prioritized but never bypass the hard
    // cap, so a regression cannot create an unbounded iframe population.
    const retainedNames = new Set([...new Set(candidates)].slice(0, HTML_VIEWER_KEEPALIVE_CAP));
    // LRU order is eviction metadata, not DOM order. Reordering an iframe's
    // connected ancestor makes Chromium navigate the frame again, so render
    // retained viewers in the stable persisted-tab order while switching.
    return persistedTabs
      .filter((name) => retainedNames.has(name))
      .map((name) => htmlViewerFileSnapshots.get(name))
      .filter((file): file is ProjectFile => file != null);
  }, [activeHtmlViewerFile, liveHtmlViewerFileNames, persistedTabs, protectedHtmlViewerFileNames, workspaceFiles]);
  const mountedHtmlViewerNames = mountedHtmlViewerFiles.map((file) => file.name);
  const previousMountedHtmlViewersRef = useRef({ projectId, names: new Set<string>() });
  useEffect(() => {
    const next = new Set(mountedHtmlViewerNames);
    const previous = previousMountedHtmlViewersRef.current;
    if (previous.projectId !== projectId) {
      iframeKeepAlivePool.evictProject(previous.projectId);
    } else {
      for (const name of previous.names) {
        if (next.has(name)) continue;
        const explicitlyClosed = !persistedTabs.includes(name)
          && committedHtmlFileNames.has(name)
          && closedTabsRef.current.some(tab => tab.id === name);
        iframeKeepAlivePool.evictMatching(
          (entry) => {
            if (entry.projectId !== projectId || !(entry.fileName === name || entry.fileName.startsWith(`${name}:`))) {
              return false;
            }
            // A loaded published srcDoc can reattach under the same verified
            // scope and file revision. Leave it in the bounded iframe pool.
            return !(explicitlyClosed
              && entry.fileName.startsWith(`${name}${PUBLISHED_READONLY_PREVIEW_KEY}`)
              && entry.fileName.endsWith(':srcdoc')
              && entry.element.dataset.odLoadedPreviewEpoch === entry.key);
          },
        );
      }
    }
    previousMountedHtmlViewersRef.current = { projectId, names: next };
  }, [committedHtmlFileNames, iframeKeepAlivePool, mountedHtmlViewerNames.join('\0'), persistedTabs, projectId]);
  const retainedNonHtmlViewerFileRef = useRef<{ projectId: string; fileName: string } | null>(null);
  if (activeViewerFile && activeViewerFile.kind !== 'html') {
    retainedNonHtmlViewerFileRef.current = { projectId, fileName: activeViewerFile.name };
  }
  const retainedNonHtmlViewerFile =
    activeTab === DESIGN_FILES_TAB && retainedNonHtmlViewerFileRef.current?.projectId === projectId
      ? workspaceFiles.find((file) => file.name === retainedNonHtmlViewerFileRef.current?.fileName) ?? null
      : null;
  const viewerFile = activeViewerFile?.kind === 'html'
    ? null
    : activeViewerFile ?? retainedNonHtmlViewerFile;
  const viewerFileActive = activeViewerFile !== null;

  const activeLiveArtifact = useMemo<LiveArtifactWorkspaceEntry | null>(() => {
    if (
      activeTab === DESIGN_FILES_TAB
      || activeTab === DESIGN_SYSTEM_TAB
      || isBrowserTabId(activeTab)
    ) return null;
    return liveArtifactEntries.find((entry) => entry.tabId === activeTab) ?? null;
  }, [activeTab, liveArtifactEntries]);

  const activeTabHasRenderableSurface =
    (activeTab === DESIGN_SYSTEM_TAB && Boolean(designSystemProject))
    || (isBrowserTabId(activeTab) && browserTabs.some((tab) => tab.id === activeTab))
    || isTerminalTabId(activeTab)
    || (isSideChatTabId(activeTab) && Boolean(chatConfig) && Boolean(chatAgentsById))
    || activeLiveArtifact !== null
    || activeFile !== null;
  // A persisted file tab can outlive its file. The tab strip hides that stale
  // entry, so keeping it as the visual active target would leave the fixed
  // Design Files tab as the only visible tab while the body tells the user to
  // open Design Files. Treat the root as the display fallback without erasing
  // persisted state: an in-flight file refresh may still restore the target.
  const designFilesTabActive =
    activeTab === DESIGN_FILES_TAB || !activeTabHasRenderableSurface;

  // Identity-stable props for the memoized FileViewer. Without these, every
  // FileWorkspace state change (closing an adjacent tab, drag hover, launcher
  // toggles) would hand FileViewer fresh object/function identities and drag
  // the whole viewer subtree — live iframes included — through a re-render.
 const activeFileShareRequest = useMemo(
    () => (shareRequest ? { name: shareRequest.name, request: { nonce: shareRequest.nonce } } : null),
    [shareRequest],
  );
  const activeFileDownloadRequest = useMemo(
    () => (downloadRequest ? { name: downloadRequest.name, request: { nonce: downloadRequest.nonce } } : null),
    [downloadRequest],
  );
  const activeFileSlideNavRequest = useMemo(
    () => ({
      name: activeViewerFile?.name ?? null,
      request: deliverableSlideNavForActiveFile(
        slideNavRequest,
        activeViewerFile?.name,
        slideNavDeliverableNonce,
      ),
    }),
    [slideNavRequest, activeViewerFile?.name, slideNavDeliverableNonce],
  );
  const stableOpenFileReplacing = useStableHandler(openFileReplacing);
  const stableOpenFileForPreviewComment = useStableHandler(openFileForPreviewComment);
  const stableClearPreviewCommentActivation = useStableHandler(() => {
    setPreviewCommentActivationRequest(null);
  });
  const renderFileViewer = (file: ProjectFile, workspaceActive: boolean) => (
    <FileViewer
      projectId={projectId}
      projectKind={projectKind}
      file={file}
      gitContextAssetPaths={gitContextAssetPaths}
      gitContextCaseInsensitivePaths={
        gitContextCaseInsensitivePaths ?? browserPathsAreCaseInsensitive()
      }
      previewProjectFiles={previewProjectFiles}
      previewConversationId={conversationId}
      htmlDelivery={htmlDelivery}
      onAppendEditPrompt={onAppendEditPrompt}
      filesRefreshKey={filesRefreshKey}
      isDeck={isDeck}
      streaming={streaming}
      previewRunActive={previewRunActive}
     commentQueueOnSend={commentQueueOnSend}
     commentSendDisabled={commentSendDisabled}
      previewComments={previewComments}
      commentPagePaths={commentPagePaths}
      onSavePreviewComment={onSavePreviewComment}
      onReplyPreviewComment={onReplyPreviewComment}
      onRemovePreviewComment={onRemovePreviewComment}
      onChangeCommentStatus={onChangeCommentStatus}
      onReorderPreviewComment={onReorderPreviewComment}
      onSendBoardCommentAttachments={onSendBoardCommentAttachments}
      onBrandExtractionStopRequest={
        file.name === 'brand.html' ? onBrandExtractionStopRequest : undefined
      }
      onFileSaved={refreshWorkspaceFiles}
      onOpenFile={stableOpenFileForPreviewComment}
      onOpenFileReplacing={stableOpenFileReplacing}
      presentation={presentationHost && file.kind === 'html' ? {
        host: presentationHost,
        active: presentedName === file.name,
        files: presentationFiles,
        onChange: (open) => setPresentedFile(open ? { projectId, name: file.name, pageMenuOpen: false } : null),
        pageMenuOpen: presentedName === file.name && presentedFile?.pageMenuOpen === true,
        onTogglePageMenu: () => setPresentedFile((current) => ({
          projectId,
          name: file.name,
          pageMenuOpen: !(current?.projectId === projectId && current.name === file.name && current.pageMenuOpen),
        })),
        onNavigate: (name) => {
          if (name !== file.name && presentationFiles.some((candidate) => candidate.name === name)) {
            openFileReplacing(name, file.name, true);
          }
        },
      } : undefined}
      commentActivationRequest={
        previewCommentActivationRequest?.commentId
        && previewComments.some((comment) => (
          comment.id === previewCommentActivationRequest.commentId
          && comment.filePath === file.name
        ))
          ? previewCommentActivationRequest
          : null
      }
      onCommentActivationConsumed={stableClearPreviewCommentActivation}
      commentPortalId={workspaceActive ? commentPortalId : undefined}
      onCommentModeChange={workspaceActive ? onCommentModeChange : undefined}
      shareRequest={
        mutationBlocked || activeFileShareRequest?.name !== file.name
          ? null
          : activeFileShareRequest.request
      }
      downloadRequest={
        mutationBlocked || activeFileDownloadRequest?.name !== file.name
          ? null
          : activeFileDownloadRequest.request
      }
      viewerOnly={viewerOnly}
      mutationBlocked={mutationBlocked}
      slideNavRequest={
        activeFileSlideNavRequest.name === file.name
          ? activeFileSlideNavRequest.request
          : null
      }
      projectName={projectName}
      projectDir={resolvedDir}
      agents={handoffAgents}
      artifactId={handoffArtifactId}
      artifactKind={handoffArtifactKind}
      metricsConsent={metricsConsent}
      installationId={installationId}
      workspaceActive={workspaceActive && !collapsed}
      onRetainActivityChange={handleHtmlViewerRetainActivityChange}
      onManualEditExitHandlerChange={handleManualEditExitHandlerChange}
      manualEditEntryAllowed={
        protectedHtmlViewerFileNames.size === 0 || protectedHtmlViewerFileNames.has(file.name)
      }
    />
  );

  const activeWorkspaceContext = useMemo<WorkspaceContextItem | null>(() => {
    if (activeTab === DESIGN_SYSTEM_TAB && designSystemProject) {
      return {
        id: 'workspace:design-system',
        kind: 'design-system',
        label: t('dsManager.tabDesignSystem'),
        tabId: activeTab,
      };
    }
    if (designFilesTabActive) {
      // Nothing to reference yet — don't auto-stage an empty "Design files" chip.
      if (designFilesTabIsEmpty) return null;
      const trimmedDir = uploadDir.trim();
      const label = trimmedDir.split('/').filter(Boolean).pop() || t('workspace.designFiles');
      return {
        id: trimmedDir ? `folder:${trimmedDir}` : 'workspace:design-files',
        kind: trimmedDir ? 'folder' : 'design-files',
        label,
        tabId: DESIGN_FILES_TAB,
        ...(trimmedDir ? { path: trimmedDir } : {}),
        ...(resolvedDir ? { absolutePath: joinDisplayPath(resolvedDir, trimmedDir) } : {}),
      };
    }
    if (isBrowserTabId(activeTab)) {
      const tab = browserTabs.find((candidate) => candidate.id === activeTab);
      if (!tab) return null;
      const url = tab.url?.trim() ?? '';
      const label = url ? tab.title?.trim() || labelFromUrl(url) : tab.label;
      return {
        id: `browser:${tab.id}`,
        kind: 'browser',
        label,
        tabId: tab.id,
        ...(tab.title ? { title: tab.title } : {}),
        ...(url ? { url } : {}),
      };
    }
    if (isTerminalTabId(activeTab)) {
      const terminalId = terminalIdFromTabId(activeTab);
      return {
        id: `terminal:${terminalId}`,
        kind: 'terminal',
        label: t('workspace.newTerminal'),
        tabId: activeTab,
      };
    }
    if (isSideChatTabId(activeTab)) {
      const conversationId = conversationIdFromSideChatTabId(activeTab);
      const conversation = conversations.find((item) => item.id === conversationId);
      return {
        id: `side-chat:${conversationId}`,
        kind: 'side-chat',
        label: conversation?.title?.trim() || t('workspace.sideChatDefaultTitle'),
        tabId: activeTab,
      };
    }
    if (activeLiveArtifact) {
      return {
        id: `live-artifact:${activeLiveArtifact.artifactId}`,
        kind: 'live-artifact',
        label: activeLiveArtifact.title,
        tabId: activeLiveArtifact.tabId,
        path: activeLiveArtifact.slug,
      };
    }
    if (activeFile) {
      const filePath = activeFile.path ?? activeFile.name;
      return {
        id: `file:${filePath}`,
        kind: 'file',
        label: filePath.split('/').filter(Boolean).pop() || filePath,
        tabId: activeTab,
        path: filePath,
        ...(resolvedDir ? { absolutePath: joinDisplayPath(resolvedDir, filePath) } : {}),
      };
    }
    return null;
  }, [
    activeFile,
    activeLiveArtifact,
    activeTab,
    browserTabs,
    conversations,
    designFilesTabIsEmpty,
    designFilesTabActive,
    designSystemProject,
    resolvedDir,
    t,
    uploadDir,
  ]);

  useEffect(() => {
    onActiveContextChange?.(activeWorkspaceContext);
  }, [activeWorkspaceContext, onActiveContextChange]);

  // Tabs rendered are persisted tabs plus any pending (un-saved) sketches.
  const tabNames = useMemo(() => {
    const seen = new Set(persistedTabs);
    const extras: string[] = [];
    for (const name of Object.keys(sketches)) {
      if (!sketches[name]?.persisted && !seen.has(name)) {
        extras.push(name);
        seen.add(name);
      }
    }
    return [...persistedTabs, ...extras];
  }, [persistedTabs, sketches]);

  const orderedWorkspaceTabs = useMemo(
    () => orderWorkspaceTabs(tabNames, browserTabs),
    [browserTabs, tabNames],
  );

  const visibleOrderedWorkspaceTabs = useMemo(
    () =>
      orderedWorkspaceTabs.filter((entry) => {
        if (entry.kind === 'browser') return true;
        return isPrimaryWorkspaceTab(entry.name, workspaceFiles, liveArtifactEntries, sketches);
      }),
    [liveArtifactEntries, orderedWorkspaceTabs, sketches, workspaceFiles],
  );

  const tabLabels = useMemo(() => fileTabLabels(
    visibleOrderedWorkspaceTabs.flatMap(entry =>
      entry.kind === 'file' && !isTerminalTabId(entry.name) && !isSideChatTabId(entry.name)
        && !liveArtifactEntries.some(live => live.tabId === entry.name) ? [entry.name] : []),
  ), [visibleOrderedWorkspaceTabs, liveArtifactEntries]);

  const workspaceTabIds = useMemo(() => {
    const ids: string[] = [];
    if (designSystemProject) ids.push(DESIGN_SYSTEM_TAB);
    ids.push(DESIGN_FILES_TAB);
    for (const entry of visibleOrderedWorkspaceTabs) {
      ids.push(entry.kind === 'browser' ? entry.browserTab.id : entry.name);
    }
    return ids;
  }, [designSystemProject, visibleOrderedWorkspaceTabs]);

  // Per-tab handler sets with stable identities. Tab is memoized; the inline
  // closures the strip map used to create handed every Tab fresh props on
  // each FileWorkspace render, turning the memo into a no-op. Handlers
  // delegate through a post-commit ref (see useStableHandler for the timing
  // contract) so they always execute against the latest committed state.
  const tabItemActions = {
    activate(key: string) {
      const file = workspaceFiles.find(file => file.name === key);
      if (file) onFileContextActivate?.(file.path ?? file.name);
      if (isBrowserTabId(key)) {
        setPersistedActive(key);
        return;
      }
      const sketchEntry = sketches[key];
      if (sketchEntry && !sketchEntry.persisted) activatePending(key);
      else setPersistedActive(key);
    },
    close(key: string) {
      if (isBrowserTabId(key)) closeBrowserTab(key);
      else closeTab(key);
    },
    dragStart(key: string, event: ReactDragEvent<HTMLDivElement>) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', key);
      draggedTabNameRef.current = key;
      setDraggedTabName(key);
    },
    dragOver(key: string, event: ReactDragEvent<HTMLDivElement>) {
      const currentDraggedName = draggedTabNameRef.current ?? draggedTabName;
      if (!currentDraggedName || currentDraggedName === key) return;
      if (!persistedTabs.includes(currentDraggedName) && !isBrowserTabId(currentDraggedName)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const edge = tabDropEdgeFromEvent(event);
      setDragOverTab((current) =>
        current?.name === key && current.edge === edge
          ? current
          : { name: key, edge },
      );
    },
    dragLeave(key: string) {
      setDragOverTab((current) => (current?.name === key ? null : current));
    },
    drop(key: string, event: ReactDragEvent<HTMLDivElement>) {
      event.preventDefault();
      const draggedName = draggedTabNameRef.current || draggedTabName;
      if (draggedName) {
        reorderPersistedTab(draggedName, key, tabDropEdgeFromEvent(event));
      }
      clearTabDragState();
    },
    dragEnd() {
      clearTabDragState();
    },
  };
  const tabItemActionsRef = useRef(tabItemActions);
  useEffect(() => {
    tabItemActionsRef.current = tabItemActions;
  });
  const tabHandlersByKeyRef = useRef(new Map<string, WorkspaceTabItemHandlers>());
  function tabHandlersFor(key: string): WorkspaceTabItemHandlers {
    const map = tabHandlersByKeyRef.current;
    let handlers = map.get(key);
    if (!handlers) {
      handlers = {
        onActivate: () => tabItemActionsRef.current.activate(key),
        onClose: () => tabItemActionsRef.current.close(key),
        onDragStart: (event) => tabItemActionsRef.current.dragStart(key, event),
        onDragOver: (event) => tabItemActionsRef.current.dragOver(key, event),
        onDragLeave: () => tabItemActionsRef.current.dragLeave(key),
        onDrop: (event) => tabItemActionsRef.current.drop(key, event),
        onDragEnd: () => tabItemActionsRef.current.dragEnd(),
      };
      map.set(key, handlers);
    }
    return handlers;
  }
  useEffect(() => {
    const alive = new Set(workspaceTabIds);
    const map = tabHandlersByKeyRef.current;
    for (const key of [...map.keys()]) {
      if (!alive.has(key)) map.delete(key);
    }
  }, [workspaceTabIds]);

  const workspaceContexts = useMemo<WorkspaceContextItem[]>(() => {
    const out: WorkspaceContextItem[] = [];
    const seen = new Set<string>();
    const push = (item: WorkspaceContextItem | null | undefined) => {
      if (!item) return;
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };

    if (designSystemProject) {
      push({
        id: 'workspace:design-system',
        kind: 'design-system',
        label: t('dsManager.tabDesignSystem'),
        tabId: DESIGN_SYSTEM_TAB,
      });
    }

    const trimmedDir = uploadDir.trim();
    const designFilesLabel = trimmedDir.split('/').filter(Boolean).pop() || t('workspace.designFiles');
    push({
      id: trimmedDir ? `folder:${trimmedDir}` : 'workspace:design-files',
      kind: trimmedDir ? 'folder' : 'design-files',
      label: designFilesLabel,
      tabId: DESIGN_FILES_TAB,
      ...(trimmedDir ? { path: trimmedDir } : {}),
      ...(resolvedDir ? { absolutePath: joinDisplayPath(resolvedDir, trimmedDir) } : {}),
    });

    const filesByName = new Map(workspaceFiles.map((file) => [file.name, file] as const));
    const liveByTabId = new Map(liveArtifactEntries.map((entry) => [entry.tabId, entry] as const));
    const terminalTabNames = tabNames.filter(isTerminalTabId);

    for (const entry of orderedWorkspaceTabs) {
      if (entry.kind === 'browser') {
        const tab = entry.browserTab;
        const url = tab.url?.trim() ?? '';
        const label = url ? tab.title?.trim() || labelFromUrl(url) : tab.label;
        push({
          id: `browser:${tab.id}`,
          kind: 'browser',
          label,
          tabId: tab.id,
          ...(tab.title ? { title: tab.title } : {}),
          ...(url ? { url } : {}),
        });
        continue;
      }

      const name = entry.name;
      if (isTerminalTabId(name)) {
        const terminalId = terminalIdFromTabId(name);
        const ordinal = terminalTabNames.indexOf(name) + 1;
        push({
          id: `terminal:${terminalId}`,
          kind: 'terminal',
          label: ordinal > 1 ? `${t('workspace.newTerminal')} ${ordinal}` : t('workspace.newTerminal'),
          tabId: name,
        });
        continue;
      }

      if (isSideChatTabId(name)) {
        const conversationId = conversationIdFromSideChatTabId(name);
        const conversation = conversations.find((item) => item.id === conversationId);
        push({
          id: `side-chat:${conversationId}`,
          kind: 'side-chat',
          label: conversation?.title?.trim() || t('workspace.sideChatDefaultTitle'),
          tabId: name,
        });
        continue;
      }

      const liveArtifact = liveByTabId.get(name as LiveArtifactWorkspaceEntry['tabId']);
      if (liveArtifact) {
        push({
          id: `live-artifact:${liveArtifact.artifactId}`,
          kind: 'live-artifact',
          label: liveArtifact.title,
          tabId: liveArtifact.tabId,
          path: liveArtifact.slug,
        });
        continue;
      }

      const file = filesByName.get(name);
      if (file || (isSketchName(name) && sketches[name])) {
        const filePath = file?.path ?? file?.name ?? name;
        push({
          id: `file:${filePath}`,
          kind: 'file',
          label: filePath.split('/').filter(Boolean).pop() || filePath,
          tabId: name,
          path: filePath,
          ...(resolvedDir && file && !isGitContextFile(file)
            ? { absolutePath: joinDisplayPath(resolvedDir, filePath) }
            : {}),
        });
      }
    }

    return out;
  }, [
    browserTabs,
    conversations,
    designSystemProject,
    liveArtifactEntries,
    orderedWorkspaceTabs,
    resolvedDir,
    sketches,
    t,
    tabNames,
    uploadDir,
    workspaceFiles,
  ]);

  useEffect(() => {
    onWorkspaceContextsChange?.(workspaceContexts);
  }, [onWorkspaceContextsChange, workspaceContexts]);

  useEffect(() => {
    setTabMenu(null);
  }, [projectId]);

  useEffect(() => {
    if (!tabMenu) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-workspace-tab-menu]')) setTabMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setTabMenu(null); }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [tabMenu]);

  useEffect(() => {
    if (!projectShareMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (!projectShareRef.current) return;
      if (!projectShareRef.current.contains(event.target as Node)) {
        setProjectShareMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProjectShareMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [projectShareMenuOpen]);

  useEffect(() => {
    let cancelled = false;
    const refreshShareAccess = () => void projectIsSharedWithWorkspace(projectId, workspaceContext).then((shared) => {
      if (!cancelled) setProjectShareAccess(shared ? 'workspace' : 'private');
    });
    refreshShareAccess();
    window.addEventListener(TEAM_PROJECTS_CHANGED_EVENT, refreshShareAccess);
    return () => {
      cancelled = true;
      window.removeEventListener(TEAM_PROJECTS_CHANGED_EVENT, refreshShareAccess);
    };
  }, [projectId, projectShareMenuOpen, workspaceContext]);

  useEffect(() => {
    if (!projectShareMenuOpen) setProjectShareAccessMenuOpen(false);
  }, [projectShareMenuOpen]);

  const isActiveSketch = activeFile?.kind === 'sketch' && isSketchName(activeFile.name);
  const activeSketch = activeFile && isActiveSketch ? sketches[activeFile.name] : null;
  // The "+" launcher's create-new actions come from the registry. `openTab`
  // reuses the same tab-state path as opening a file so a new terminal:<id>
  // tab is focused; `createBrowser` opens an embedded browser tab.
  // Built fresh each render (not memoized): `createBrowser` closes over
  // `openBrowserTab`, which reads the live `browserTabs` state — memoizing it
  // would capture a stale closure and make every "New Browser" click overwrite
  // the same single tab. The terminal action routes through `openFile`
  // (ref-based), so freshness here is cheap and only matters while the launcher
  // is open.
  const launcherContext: LauncherContext = {
    projectId,
    openTab: openFile,
    // Browser is owned by this branch's DesignBrowserPanel: spin up a browser
    // tab synchronously (no daemon round-trip) and let the launcher close.
    createBrowser: () => openBrowserTab(),
    createSketch: () => void startNewSketch(),
    createDocument: () => void createMarkdownDocument(),
    uploadDesignFiles: () => fileInputRef.current?.click(),
    // Terminal needs only the project id — spawn the PTY here and hand the
    // resulting session id back so the launcher opens a terminal:<id> tab.
    // Surface a toast when the daemon can't start one (e.g. node-pty not
    // compiled) instead of silently no-opping the launcher action.
    createTerminal: async () => {
      const term = await createTerminal(projectId, undefined, workspaceContext);
      if (!term) {
        setLauncherToast({ message: t('workspace.terminalStartFailed'), tone: 'error' });
        return null;
      }
      return term.id;
    },
  };
  // A read-only viewer gets no launcher edit actions (new file, import, etc.).
  const launcherActions = viewerOnly ? [] : buildLauncherActions(launcherContext);
 // Crossing the team-space boundary routes through the shared 转入/移出
 // 团队空间 confirmation (same dialog + 不再提示 skip key as the project
 // grid) instead of silently moving the project.
 function setProjectWorkspaceShareAccess(nextAccess: 'private' | 'workspace') {
   setProjectShareAccessMenuOpen(false);
   if (nextAccess === projectShareAccess || projectShareBusy || viewerOnly) return;
   // "to-team" always opens the tree selector so the user can pick the
   // destination team/folder; "to-personal" keeps the confirmation dialog.
   if (nextAccess === 'workspace') {
     setProjectShareConfirm('workspace');
     return;
   }
   if (moveConfirmSkipped()) {
     void commitProjectWorkspaceShareAccess(nextAccess);
     return;
   }
   setProjectShareConfirm(nextAccess);
 }

 async function commitProjectWorkspaceShareAccess(nextAccess: 'private' | 'workspace') {
    if (projectShareBusy) return;
    setProjectShareBusy(true);
    try {
      await moveWorkspaceProject({
        projectId,
        visibility: nextAccess === 'workspace' ? 'team' : 'personal',
        workspaceContext,
      });
      setProjectShareAccess(nextAccess);
      notifyTeamProjectsChanged();
      setLauncherToast({
        message:
          nextAccess === 'workspace'
            ? t('fileViewer.workspaceShareSuccess')
            : t('fileViewer.workspaceUnshareSuccess'),
        tone: 'success',
      });
    } catch (error) {
      console.warn('[FileWorkspace] failed to update workspace project sharing', error);
      setLauncherToast({
        message:
          nextAccess === 'workspace'
            ? t('fileViewer.workspaceShareFailed')
            : t('fileViewer.workspaceUnshareFailed'),
        tone: 'error',
      });
   } finally {
     setProjectShareBusy(false);
   }
 }

 async function commitMoveToTeam(selection: TeamTreeSelection) {
   if (projectShareBusy) return;
   setProjectShareBusy(true);
   try {
     await moveWorkspaceProject({
       projectId,
       visibility: 'team',
       workspaceContext,
       targetWorkspaceId: selection.workspaceId,
       targetFolderId: selection.folderId,
     });
     setProjectShareAccess('workspace');
     notifyTeamProjectsChanged();
     setLauncherToast({
       message: t('fileViewer.workspaceShareSuccess'),
       tone: 'success',
     });
   } catch (error) {
     console.warn('[FileWorkspace] failed to move project to team space', error);
     setLauncherToast({
       message: t('fileViewer.workspaceShareFailed'),
       tone: 'error',
     });
   } finally {
     setProjectShareBusy(false);
   }
 }

 return (
    <div
      className={[
        'workspace',
        collapsed ? workspaceStyles.collapsed : '',
        designSystemProject ? 'has-design-system-tab' : '',
        browserSnapshotToast ? 'has-browser-snapshot-toast' : '',
      ].filter(Boolean).join(' ')}
      aria-hidden={collapsed || undefined}
      data-testid="file-workspace"
    >
    {tabMenu && createPortal(
      <WorkspaceTabMenu
        x={tabMenu.x} y={tabMenu.y}
        closable={tabMenu.id !== DESIGN_FILES_TAB && tabMenu.id !== DESIGN_SYSTEM_TAB}
        hasOthers={currentOrderedTabIds().some(id => id !== tabMenu.id)}
        hasRight={currentOrderedTabIds().indexOf(tabMenu.id) < currentOrderedTabIds().length - 1}
        canReopen={closedTabsRef.current.length > 0}
        onAction={action => {
          const id = tabMenu.id;
          setTabMenu(null);
          const ids = currentOrderedTabIds();
          if (action === 'reopen') reopenClosedTab();
          else if (action === 'close') { if (isBrowserTabId(id)) closeBrowserTab(id); else void closeTab(id); }
          else void closeWorkspaceTabGroup((action === 'others' ? ids.filter(item => item !== id)
            : action === 'right' ? ids.slice(ids.indexOf(id) + 1) : ids).reverse());
        }}
      />, document.body,
    )}
    {projectShareConfirm ? (
      projectShareConfirm === 'workspace' ? (
        <MoveToTeamTreeDialog
          onConfirm={(selection) => {
            setProjectShareConfirm(null);
            void commitMoveToTeam(selection);
          }}
          onCancel={() => setProjectShareConfirm(null)}
          busy={projectShareBusy}
        />
      ) : (
        <MoveToTeamConfirmDialog
          action="to-personal"
          onCancel={() => setProjectShareConfirm(null)}
          onConfirm={() => {
            setProjectShareConfirm(null);
            void commitProjectWorkspaceShareAccess('private');
          }}
        />
      )
    ) : null}
      <div className={`ws-tabs-shell ${workspaceStyles.tabsShell}`}>
        {/* Focus mode keeps the project tab strip on this same row (the chat
            column — its usual dock — is collapsed): the strip portals in here,
            before the file tabs, so the chrome row above stays Home + account
            only. See workspaceTabsDock.ts. */}
        {focusMode ? (
          <div
            className="ws-tabs-project-dock"
            data-testid="workspace-tabs-dock-focus"
            ref={focusTabsDockRef}
          />
        ) : null}
        <FileTabsViewport
          key={projectId}
          scrollRef={tabsBarRef}
          activeTabId={activeTab}
          previousLabel={t('workspace.tabsPrevious')}
          nextLabel={t('workspace.tabsNext')}
          className="ws-tabs-bar"
          role="tablist"
          aria-label={t('workspace.pages')}
          scrollPosition={readWorkspaceTabScroll(projectId)}
          onScrollPositionChange={position => {
            try { sessionStorage.setItem(`workspace-tab-scroll:${projectId}`, String(position)); } catch { /* Storage may be disabled. */ }
          }}
          onContextMenu={event => {
            const tab = (event.target as Element).closest<HTMLElement>('[data-file-tab-id]');
            if (!tab) return;
            event.preventDefault();
            setTabMenu({ id: tab.dataset.fileTabId!, x: event.clientX, y: event.clientY });
          }}
          onKeyDown={event => {
            const target = event.target as HTMLElement;
            if (target.getAttribute('role') !== 'tab' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            let index = workspaceTabIds.indexOf(target.dataset.fileTabId!);
            if (event.key === 'Delete' && index >= 0) {
              event.preventDefault();
              const id = workspaceTabIds[index]!;
              if (id !== DESIGN_FILES_TAB && id !== DESIGN_SYSTEM_TAB) {
                if (isBrowserTabId(id)) closeBrowserTab(id); else void closeTab(id);
              }
              return;
            }
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            index = event.key === 'Home' ? 0 : event.key === 'End' ? workspaceTabIds.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + workspaceTabIds.length) % workspaceTabIds.length;
            event.preventDefault();
            activateWorkspaceTabByIndex(index);
            const id = workspaceTabIds[index];
            Array.from(tabsBarRef.current?.querySelectorAll<HTMLElement>('[data-file-tab-id]') ?? []).find(tab => tab.dataset.fileTabId === id)?.focus({ preventScroll: true });
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragOverTab(null);
          }}
          onDrop={(event) => {
            if (event.target !== event.currentTarget) return;
            clearTabDragState();
          }}
        >
          {!initialMaterializationPending && designSystemProject ? (
            <button
              type="button"
              className={`ws-tab ${fileTabStyles.tab} design-system-tab ${activeTab === DESIGN_SYSTEM_TAB ? 'active' : ''}`}
              data-file-tab-id={DESIGN_SYSTEM_TAB}
              data-file-tab-fixed-width={110}
              role="tab"
              aria-selected={activeTab === DESIGN_SYSTEM_TAB}
              tabIndex={activeTab === DESIGN_SYSTEM_TAB ? 0 : -1}
              data-testid="design-system-project-tab"
              onClick={() => setPersistedActive(DESIGN_SYSTEM_TAB)}
              title={t('dsManager.tabDesignSystem')}
            >
              <span className="tab-icon" aria-hidden>
                <Icon name="blocks" size={16} />
              </span>
              <span className="ws-tab-label">{t('dsManager.tabDesignSystem')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className={`ws-tab ${fileTabStyles.tab} design-files-tab ${initialMaterializationPending || designFilesTabActive ? 'active' : ''}`}
            data-file-tab-id={DESIGN_FILES_TAB}
            data-file-tab-fixed-width={95}
            role="tab"
            aria-selected={initialMaterializationPending || designFilesTabActive}
            aria-label={designFilesTabTitle}
            tabIndex={initialMaterializationPending || designFilesTabActive ? 0 : -1}
            data-testid="design-files-tab"
            onClick={() => setPersistedActive(DESIGN_FILES_TAB)}
            title={designFilesTabTitle}
          >
            <span className="tab-icon" aria-hidden>
              {fileSyncBadge ? (
                <FileSyncBadge state={fileSyncBadge} size={14} />
              ) : (
                <Icon name="grid" size={16} />
              )}
            </span>
            <span className="ws-tab-label">{designFilesTabLabel}</span>
          </button>
          {!initialMaterializationPending ? visibleOrderedWorkspaceTabs.map((entry) => {
            if (entry.kind === 'browser') {
              const browserTab = entry.browserTab;
              const browserUrl = browserTab.url?.trim() ?? '';
              const browserTitle = browserUrl
                ? browserTab.title?.trim() || labelFromUrl(browserUrl)
                : browserTab.label;
              const browserHandlers = tabHandlersFor(browserTab.id);
              return (
                <Tab
                  key={browserTab.id}
                  id={browserTab.id}
                  label={browserTitle}
                  title={browserUrl ? `${browserTitle}\n${browserUrl}` : browserTitle}
                  active={activeTab === browserTab.id}
                  onActivate={browserHandlers.onActivate}
                  onClose={browserHandlers.onClose}
                  kind="browser"
                  draggable
                  dragging={draggedTabName === browserTab.id}
                  dragOverEdge={dragOverTab?.name === browserTab.id ? dragOverTab.edge : null}
                  onDragStart={browserHandlers.onDragStart}
                  onDragOver={browserHandlers.onDragOver}
                  onDragLeave={browserHandlers.onDragLeave}
                  onDrop={browserHandlers.onDrop}
                  onDragEnd={browserHandlers.onDragEnd}
                />
              );
            }
            const name = entry.name;
            const sketchEntry = sketches[name];
            const dirtyMark =
              sketchEntry && (sketchEntry.dirty || !sketchEntry.persisted) ? ' •' : '';
            const onDisk = workspaceFiles.find((f) => f.name === name);
            const liveArtifact = liveArtifactEntries.find((entry) => entry.tabId === name);
            const section = onDisk ? fileDisplayType(onDisk) : isSketchName(name) ? 'sketch' : 'html';
            const isTerminal = isTerminalTabId(name);
            const isSideChat = isSideChatTabId(name);
            const fileName = !isTerminal && !isSideChat && !liveArtifact ? name : undefined;
            // Terminal and side-chat tabs are not files: give them a friendly
            // label + glyph instead of the raw `terminal:<id>` / `chat:<id>` id.
            let label: string;
            if (isTerminal) {
              // Number multiple terminals so the tabs stay distinguishable.
              const ordinal = tabNames.filter(isTerminalTabId).indexOf(name) + 1;
              label =
                ordinal > 1
                  ? `${t('workspace.newTerminal')} ${ordinal}`
                  : t('workspace.newTerminal');
            } else if (isSideChat) {
              const conv = conversations.find(
                (c) => c.id === conversationIdFromSideChatTabId(name),
              );
              label = conv?.title?.trim() || t('workspace.sideChatDefaultTitle');
            } else if (fileName) {
              label = `${tabLabels.get(fileName) ?? fileName}${dirtyMark}`;
            } else {
              label = `${liveArtifact?.title ?? name}${dirtyMark}`;
            }
            const iconNameOverride: IconName | undefined = isTerminal
              ? 'terminal'
              : isSideChat
                ? 'comment'
                : undefined;
            const handlers = tabHandlersFor(name);
            // The sync badge only makes sense on a real design-file tab: a
            // terminal / side-chat tab has no on-disk content to sync, and a
            // live artifact is baked output, not the source file being pulled
            // or published.
            const tabSyncBadge =
              fileSyncBadge && !isTerminal && !isSideChat && !liveArtifact
                ? fileSyncBadge
                : null;
            return (
              <Tab
                key={name}
                id={name}
                label={label}
                title={fileName ? `${fileName}${dirtyMark}` : undefined}
                ariaLabel={fileName}
                iconNameOverride={iconNameOverride}
                syncBadge={tabSyncBadge}
                active={activeTab === name}
                onActivate={handlers.onActivate}
                onClose={handlers.onClose}
                kind={liveArtifact ? 'live-artifact' : section}
                liveArtifact={liveArtifact}
                draggable={persistedTabs.includes(name)}
                dragging={draggedTabName === name}
                dragOverEdge={
                  dragOverTab?.name === name && draggedTabName !== name
                    ? dragOverTab.edge
                    : null
                }
                onDragStart={handlers.onDragStart}
                onDragOver={handlers.onDragOver}
                onDragLeave={handlers.onDragLeave}
                onDrop={handlers.onDrop}
                onDragEnd={handlers.onDragEnd}
              />
            );
          }) : null}
        </FileTabsViewport>
        {!initialMaterializationPending ? <div className={`ws-add-tab ${workspaceStyles.addTab}`}>
          <Button
            ref={launcherBtnRef}
            variant="ghost"
            size="icon"
            className={`${panelControls.button} od-tooltip`}
            data-testid="workspace-add-tab"
            aria-haspopup="dialog"
            aria-expanded={launcherOpen}
            title={t('workspace.newTab')}
            data-tooltip={t('workspace.newTab')}
            data-tooltip-placement="bottom"
            aria-label={t('workspace.newTab')}
            onClick={() => setLauncherOpen((v) => !v)}
          >
            <Icon name="plus" size={16} />
          </Button>
        </div> : null}
        {/* Pinned to the right for project/file actions; the tab launcher sits
            next to the file tabs so its spatial relationship stays clear. */}
        <div className="ws-tabs-actions">
          {gitNotice && gitConnection.dismissed ? (
            <Button variant="ghost" size="icon" className={panelControls.button} aria-label={gitNotice} title={gitNotice}
              onClick={() => gitConnection.setDismissed(false)}>
              <Icon name="alert-triangle" size={16} className={workspaceStyles.gitWarningIcon} />
            </Button>
          ) : null}
          {!initialMaterializationPending && fileActionsBefore ? (
            <div className="ws-tabs-file-actions-before">{fileActionsBefore}</div>
          ) : null}
          {/* Pure portal host. Whatever file is open owns these actions and
              portals them in; with no file open there is nothing to act on, so
              the slot stays empty rather than rendering a permanently-disabled
              "Version history" and a project-level Share that duplicates the
              one on the project card. */}
          <div
            id={APP_CHROME_FILE_ACTIONS_ID}
            className="ws-tabs-file-actions"
            data-app-chrome-file-actions="true"
            hidden={!viewerFileActive}
          />
          {!initialMaterializationPending && headerActions ? (
            <div className="ws-tabs-project-actions">{headerActions}</div>
          ) : null}
          {designFilesControl}
          {focusMode && !viewerOnly && onFocusModeChange ? (
            <WorkspaceFullViewToggle active onToggle={() => onFocusModeChange(false)} />
          ) : null}
        </div>
      </div>
      {!collapsed && !initialMaterializationPending && launcherOpen ? (
        <TabLauncherMenu
          anchor={launcherBtnRef.current}
          files={workspaceFiles}
          openTabNames={tabNames}
          actions={launcherActions}
          launcherContext={launcherContext}
          onOpenFile={activateWorkspaceTab}
          onTrack={(input) =>
            trackTabLauncherClick(analytics.track, {
              page_name: 'file_manager',
              area: 'tab_launcher',
              ...(projectId ? { project_id: projectId } : {}),
              ...input,
            })
          }
          onClose={() => setLauncherOpen(false)}
        />
      ) : null}
      {/* Workspace-owned toasts anchor to this pane's top-center instead of
          the viewport's: a bare fixed .od-toast centers across the whole
          window and drifts over the chat pane in split view. */}
      {browserSnapshotToast ? (
        <div className="workspace-toast-anchor">
          <Toast
            message={browserSnapshotToast.message}
            details={browserSnapshotToast.details}
            actionLabel={browserSnapshotToast.actionLabel}
            className={browserSnapshotToast.className}
            onAction={browserSnapshotToast.onAction}
            role={browserSnapshotToast.role}
            tone={browserSnapshotToast.tone}
            ttlMs={browserSnapshotToast.ttlMs}
            onDismiss={() => setBrowserSnapshotToast(null)}
          />
        </div>
      ) : launcherToast ? (
        <div className="workspace-toast-anchor">
          <Toast
            message={launcherToast.message}
            tone={launcherToast.tone}
            role={launcherToast.tone === 'error' ? 'alert' : 'status'}
            ttlMs={40000}
            onDismiss={() => setLauncherToast(null)}
          />
        </div>
      ) : null}
      {downloadFailed ? (
        <div className={workspaceStyles.syncError} role="alert">
          <Icon name="alert-triangle" size={14} />
          <span>{t('workspace.fileSyncFailed')}</span>
          <Button variant="ghost" className="compact" onClick={onRetryDownload}>
            {t('promptTemplates.retry')}
          </Button>
        </div>
      ) : null}
      {readonlyNotice && !initialMaterializationPending ? (
        <div className="workspace-readonly-notice" role="status">
          <Icon name="lock" size={16} />
          <span>{readonlyNotice}</span>
        </div>
      ) : null}
      {gitNotice && !gitConnection.dismissed ? (
        <div className={`${workspaceStyles.syncError} ${workspaceStyles.gitWarning}`}
          data-state={gitConnection.state} role={gitWarning ? 'alert' : 'status'}>
          {gitConnection.state === 'connected' ? (
            <RemixIcon name="checkbox-circle-line" size={16} className={workspaceStyles.gitWarningIcon} />
          ) : (
            <Icon name={gitConnection.state === 'connecting' ? 'spinner' : 'alert-triangle'} size={16} className={workspaceStyles.gitWarningIcon} />
          )}
          <span>
            {gitConnection.state === 'failed' ? <strong>{t('workspace.gitConnectionFailed')}</strong> : null}
            {gitNotice}{' '}
            {gitWarning ? (
              <Button variant="link-text" underline disabled={gitConnection.checking} onClick={gitConnection.reconnect}>
                {t(gitConnection.message === 'workspace.gitAuthentication' ? 'workspace.gitReauthenticate' : 'workspace.gitReconnect')}
              </Button>
            ) : null}
          </span>
          {gitConnection.state !== 'connecting' ? (
            <Button variant="ghost" size="icon" aria-label={t('common.close')}
              onClick={() => gitConnection.setDismissed(true)}>
              <Icon name="close" size={16} />
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="ws-body">
        {/* Banner moved into DesignFilesPanel for the Design Files tab so
            single-click preview (which keeps activeTab on DESIGN_FILES_TAB)
            no longer leaves a stale banner mounted above the preview.
            Keep a fallback here that fires only when activeTab is not the
            Design Files tab, which preserves visibility for the
            partial-upload case where the last successful file auto-opens
            into a viewer surface. */}
        {uploadError && activeTab !== DESIGN_FILES_TAB ? (
          <div className="df-upload-banner" data-testid="upload-error-banner">
            <span>{uploadError}</span>
            <button
              type="button"
              data-testid="upload-error-dismiss"
              onClick={() => setUploadError(null)}
            >
              Dismiss
            </button>
          </div>
        ) : null}
        {!initialMaterializationPending ? browserTabs.filter((browserTab) => mountedBrowserTabIds.has(browserTab.id)).map((browserTab) => (
          <div
            key={`${projectId}:${browserTab.id}`}
            className={`ws-browser-panel ${activeTab === browserTab.id ? 'active' : ''}`}
            aria-hidden={activeTab === browserTab.id ? undefined : true}
          >
            <DesignBrowserPanel
              projectId={projectId}
              projectName={projectName}
              projectFramework={projectFramework}
              activeConversationId={activeConversationId}
              developmentCompileDisabled={Boolean(streaming)}
              onDevelopmentPrompt={onDevelopmentPrompt}
              onDevelopmentError={onDevelopmentError}
              browserTabId={browserTab.id}
              resolvedDir={resolvedDir}
              initialIconUrl={browserTab.iconUrl}
              initialTitle={browserTab.title}
              initialUrl={browserTab.url}
              previewServiceUrl={browserTab.id === DEVELOPMENT_PREVIEW_TAB_ID ? previewServiceUrl ?? null : undefined}
              navigateRequest={browserNavigateRequests[browserTab.id]}
              attentionRequest={browserAttentionRequests[browserTab.id]}
              sendDisabled={Boolean(streaming)}
              previewComments={previewComments}
              onSavePreviewComment={onSavePreviewComment}
              onChangeCommentStatus={onChangeCommentStatus}
              onRemovePreviewComment={onRemovePreviewComment}
              onSendBoardCommentAttachments={onSendBoardCommentAttachments}
              onRequestBrowserUsePrompt={onRequestBrowserUsePrompt}
              browserActive={activeTab === browserTab.id}
              developmentPreviewEditing={browserTab.id === DEVELOPMENT_PREVIEW_TAB_ID
                ? developmentPreviewEditing : undefined}
              onPageSnapshotToast={handleBrowserPageSnapshotToast}
              onRefreshFiles={refreshFilesWithoutResult}
              onOpenDesignFiles={() => setPersistedActive(DESIGN_FILES_TAB)}
              onOpenFile={openFile}
              onPageInfoChange={(info) => updateBrowserTabInfo(browserTab.id, info)}
              onAddImageToChat={(attachment) => {
                // The panel already wrote the capture into the project; hand
                // the ready ChatAttachment to the composer's staging listener.
                window.dispatchEvent(
                  new CustomEvent<StageAttachmentEventDetail>(STAGE_ATTACHMENT_EVENT, {
                    detail: { attachments: [attachment] },
                  }),
                );
              }}
            />
          </div>
        )) : null}
        {initialMaterializationPending ? (
          <DesignFilesPanel
            projectId={projectId}
            projectName={projectName}
            previewService={previewService}
            viewerOnly
            mutationBlocked
            downloadPending
            files={[]}
            folders={[]}
            liveArtifacts={[]}
            onRefreshFiles={noop}
            onOpenFile={noop}
            onOpenLiveArtifact={noop}
            onRenameFile={rejectRenameWhileMaterializing}
            onDeleteFile={noop}
            onDeleteFiles={noop}
            onUpload={noop}
            onUploadFiles={noop}
            onPaste={noop}
            onNewSketch={noop}
            onOpenPreviewService={onOpenPreviewService}
            onCapturePreviewCover={onCapturePreviewCover}
            onPreviewServiceFrameReady={onPreviewServiceFrameReady}
          />
        ) : activeTab === DESIGN_SYSTEM_TAB && designSystemProject ? (
          <DesignSystemProjectPanel
            projectId={projectId}
            system={designSystemProject}
            brandId={designSystemBrandId}
            editable={designSystemEditable}
            extractionInProgress={designSystemExtractionInProgress}
            files={visibleFiles}
            streaming={Boolean(streaming)}
            activityEvents={designSystemActivityEvents}
            onOpenFile={openFile}
            onUploadAssets={() => fileInputRef.current?.click()}
            onRefreshFiles={refreshFilesWithoutResult}
            defaultDesignSystemId={defaultDesignSystemId}
            onSetDefaultDesignSystem={onSetDefaultDesignSystem}
            onDesignSystemsRefresh={onDesignSystemsRefresh}
            onNeedsWork={onDesignSystemNeedsWork}
            designSystemReview={designSystemReview}
            onReviewDecision={onDesignSystemReviewDecision}
            onUseDesignSystem={onUseDesignSystem}
            onConnectRepo={onConnectRepo}
            githubConnected={githubConnected}
          />
        ) : designFilesTabActive ? (
          <DesignFilesPanel
            pageThumbnails={pageThumbnails}
            key={projectId}
            projectId={projectId}
            conversationId={conversationId}
            projectName={projectName}
            previewService={previewService}
            filesRefreshKey={filesRefreshKey}
            viewerOnly={viewerOnly}
            mutationBlocked={mutationBlocked}
            downloadPending={fileSyncBadge === 'downloading'}
            rootDirName={rootDirName}
            reloading={reloading}
            running={Boolean(streaming)}
            files={workspaceFiles}
            sketches={sketches}
            folders={projectFolders}
            liveArtifacts={liveArtifactEntries}
            onRefreshFiles={refreshWorkspaceFiles}
            onCurrentDirChange={setUploadDir}
            navState={designFilesNavRef.current}
            onNavStateChange={onDesignFilesNavStateChange}
            onOpenFile={(name) => {
              // Re-engagement entry: opening an existing sketch from the file
              // list (new_sketch already covers fresh creation).
              if (isSketchName(name)) {
                trackFileManagerClick(analytics.track, {
                  page_name: 'file_manager',
                  area: 'file_manager',
                  element: 'open_sketch',
                });
              }
              activateWorkspaceTab(name);
            }}
            onOpenLiveArtifact={(tabId) => openFile(tabId)}
            onRenameFile={handleRename}
            onDeleteFile={(name) => {
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'delete',
              });
              void handleDelete(name);
            }}
            onDeleteFiles={(names) => {
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'delete',
              });
              return handleDeleteMany(names);
            }}
            onUpload={() => {
              if (mutationBlocked) return;
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'upload',
              });
              fileInputRef.current?.click();
            }}
            onUploadFiles={(picked) => {
              if (mutationBlocked) return;
              void uploadFiles(picked);
            }}
            onPaste={() => {
              if (mutationBlocked) return;
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'paste',
              });
              void createMarkdownDocument();
            }}
            onNewSketch={() => {
              if (mutationBlocked) return;
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'new_sketch',
              });
              void startNewSketch();
            }}
            onOpenBrowser={() => {
              trackFileManagerClick(analytics.track, {
                page_name: 'file_manager',
                area: 'file_manager',
                element: 'new_browser',
              });
              openBrowserTab();
            }}
            onOpenPreviewService={onOpenPreviewService}
            onCapturePreviewCover={onCapturePreviewCover}
            onPreviewServiceFrameReady={onPreviewServiceFrameReady}
            onCreateDesignSystemFromProject={onCreateDesignSystemFromProject}
            createDesignSystemFromProjectBusy={createDesignSystemFromProjectBusy}
            onDuplicateProject={onDuplicateProject}
            duplicateProjectBusy={duplicateProjectBusy}
            uploadError={uploadError}
            onClearUploadError={() => setUploadError(null)}
            onPluginFolderAgentAction={onPluginFolderAgentAction}
            activePluginActionPaths={activePluginActionPaths}
            hiddenPluginActionPaths={hiddenPluginActionPaths}
          />
        ) : isBrowserTabId(activeTab) ? (
          null
        ) : isActiveSketch && activeFile ? (
          activeSketch?.loaded ? (
            <Suspense fallback={<div className="viewer-empty">{t('workspace.loadingSketch')}</div>}>
            <SketchEditor
              fileName={activeFile.name}
              scene={activeSketch.scene}
              legacyItems={activeSketch.items}
              hasPreservedRawItems={
                !activeSketch.discardRawItemsOnSave && activeSketch.rawItems.length > activeSketch.items.length
              }
              onSceneChange={(scene, options) => setSketchScene(activeFile.name, scene, options)}
              onClear={() => clearSketch(activeFile.name)}
              onSave={async (scene) => {
                // Fires only on the explicit "Save" button — background
                // autosave calls saveSketch() directly and is not tracked.
                const result = await saveSketch(activeFile.name, scene);
                trackSketchSaveResult(analytics.track, {
                  page_name: 'file_manager',
                  area: 'sketch_editor',
                  result: result === false ? 'failed' : 'success',
                  project_id: projectId,
                });
                return result;
              }}
              onExportImage={async (base64, fileName) => {
                const result = await exportSketchImage(activeFile.name, base64, fileName);
                trackSketchExportResult(analytics.track, {
                  page_name: 'file_manager',
                  area: 'sketch_editor',
                  result: result === false ? 'failed' : 'success',
                  project_id: projectId,
                });
                return result;
              }}
              onOpenExportedImage={openFile}
              saving={activeSketch.saving}
              dirty={activeSketch.dirty || !activeSketch.persisted}
              savedAt={activeSketch.savedAt}
            />
            </Suspense>
          ) : (
            <div className="viewer-empty">{t('workspace.loadingSketch')}</div>
          )
        ) : isSideChatTabId(activeTab) && chatConfig && chatAgentsById ? (
          <SideChatTab
            taskName={projectName}
            irdmsProjectName={irdmsProjectName}
            key={`${projectId}:${activeTab}`}
            projectId={projectId}
            conversationId={conversationIdFromSideChatTabId(activeTab)}
            config={chatConfig}
            agentsById={chatAgentsById}
            locale={chatLocale ?? 'en'}
            workspaceContext={workspaceContext}
            projectFiles={visibleFiles}
            projectFileNames={sideChatFileNames}
            projectResolvedDir={resolvedDir}
            conversations={conversations}
            onSelectConversation={onSelectConversation ?? (() => {})}
            onDeleteConversation={onDeleteConversation}
            onRenameConversation={onRenameConversation}
            unreadConversationIds={unreadConversationIds}
            onNewConversation={onNewConversation}
            activeConversationChat={activeConversationChat}
            onRequestOpenFile={openFile}
          />
        ) : isTerminalTabId(activeTab) ? (
          <TerminalViewer
            key={activeTab}
            projectId={projectId}
            terminalId={terminalIdFromTabId(activeTab)}
            workspaceContext={workspaceContext}
            onClose={() => closeTab(activeTab)}
            onSessionIdChange={handleTerminalSessionChange}
          />
        ) : activeLiveArtifact ? (
          <LiveArtifactViewer
            projectId={projectId}
            liveArtifact={activeLiveArtifact}
            liveArtifactEvents={liveArtifactEvents}
            onRefreshArtifacts={refreshFilesWithoutResult}
          />
        ) : activeFile ? (
          null
        ) : (
          <div className="viewer-empty">
            {t('workspace.openFromDesignFiles')}{' '}
            <a
              className="link"
              href="#"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab(DESIGN_FILES_TAB);
              }}
            >
              {t('workspace.designFiles')}
            </a>
            .
          </div>
        )}
        {!initialMaterializationPending ? mountedHtmlViewerFiles.map((file) => {
          const workspaceActive = activeHtmlViewerFile?.name === file.name;
          return (
            <div
              key={`${projectId}:${workspaceFileSourceKey(file)}`}
              ref={(element) => {
                syncInertAttribute(element, !workspaceActive);
              }}
              data-testid="retained-file-viewer"
              data-file-name={file.name}
              aria-hidden={workspaceActive ? undefined : true}
              style={{
                display: 'flex',
                flex: workspaceActive ? '1 1 auto' : undefined,
                flexDirection: 'column',
                minHeight: 0,
                ...(workspaceActive
                  ? {}
                  : RETAINED_VIEWER_INACTIVE_STYLE),
              }}
            >
              {renderFileViewer(file, workspaceActive)}
            </div>
          );
        }) : null}
        {!initialMaterializationPending && viewerFile ? (
          <div
            key={`${projectId}:${workspaceFileSourceKey(viewerFile)}`}
            ref={(element) => {
              syncInertAttribute(element, !viewerFileActive);
            }}
            data-testid="retained-file-viewer"
            aria-hidden={viewerFileActive ? undefined : true}
            style={{
              display: 'flex',
              flex: viewerFileActive ? '1 1 auto' : undefined,
              flexDirection: 'column',
              minHeight: 0,
              ...(viewerFileActive
                ? {}
                : RETAINED_VIEWER_INACTIVE_STYLE),
            }}
          >
            {renderFileViewer(viewerFile, viewerFileActive)}
          </div>
        ) : null}
      </div>
      {!initialMaterializationPending ? <input
        ref={fileInputRef}
        type="file"
        multiple
        data-testid="design-files-upload-input"
        style={{ display: 'none' }}
        onChange={handleFilePicked}
      /> : null}
      {confirmationModal}
    </div>
  );
}

function DesignSystemProjectPanel({
  projectId,
  system,
  brandId,
  editable,
  extractionInProgress,
  files,
  streaming,
  activityEvents,
  onOpenFile,
  onUploadAssets,
  onRefreshFiles,
  defaultDesignSystemId,
  onSetDefaultDesignSystem,
  onDesignSystemsRefresh,
  onNeedsWork,
  designSystemReview,
  onReviewDecision,
  onUseDesignSystem,
  onConnectRepo,
  githubConnected,
}: {
  projectId: string;
  system: DesignSystemSummary;
  brandId?: string | null;
  editable: boolean;
  extractionInProgress?: boolean;
  files: ProjectFile[];
  streaming: boolean;
  activityEvents: AgentEvent[];
  onOpenFile: (name: string) => void;
  onUploadAssets: () => void;
  onRefreshFiles: () => Promise<void> | void;
  defaultDesignSystemId?: string | null;
  onSetDefaultDesignSystem?: (id: string | null) => Promise<void> | void;
  onDesignSystemsRefresh?: () => Promise<void> | void;
  onNeedsWork?: (
    sectionTitle: string,
    feedback: string,
    files: string[],
  ) => DesignSystemReviewAgentTask | void;
  designSystemReview?: ProjectMetadata['designSystemReview'];
  onReviewDecision?: (
    sectionTitle: string,
    decision: DesignSystemReviewDecision,
    details?: DesignSystemReviewDetails,
  ) => void;
  onUseDesignSystem?: (id: string, title: string) => Promise<void> | void;
  onConnectRepo?: () => void;
  githubConnected?: boolean;
}) {
  const t = useT();
  const analytics = useAnalytics();
  const { workspaceContext } = useProjectCollabContext();
  // Match the exact fields sent by workspaceProjectHeaders. Billing-only
  // refreshes must not blank and reload the kit, while a role, membership, or
  // permission change must discard every prior identity's source snapshot.
  const workspaceIdentity = workspaceIdentityCacheKey(workspaceContext);
  const [reviewDecisions, setReviewDecisions] = useState<Record<string, DesignSystemReviewDecision>>({});
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [feedbackSection, setFeedbackSection] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState('');
  const [status, setStatus] = useState(system.status ?? 'draft');
  const [statusBusy, setStatusBusy] = useState(false);
  const [defaultBusy, setDefaultBusy] = useState(false);
  const [cardManifest, setCardManifest] = useState<DesignSystemCardManifestMap>(() => new Map());
  const [cardManifestError, setCardManifestError] = useState<string | null>(null);
  useEffect(() => {
    setStatus(system.status ?? 'draft');
  }, [system.status]);
  useEffect(() => {
    const next: Record<string, DesignSystemReviewDecision> = {};
    for (const [sectionTitle, entry] of Object.entries(designSystemReview ?? {})) {
      next[sectionTitle] = entry.decision;
    }
    setReviewDecisions(next);
  }, [designSystemReview]);

  // brand.html-style kit for this design system. brand.json keeps rich assets,
  // while DESIGN.md is the editable text/token contract rendered on top.
  const [designMdBody, setDesignMdBody] = useState('');
  const [savingDesignMd, setSavingDesignMd] = useState(false);
  const [kitActionBusy, setKitActionBusy] = useState<string | null>(null);
  // Transient feedback for kit edits (upload / refresh / reset / delete) so an
  // action that previously fired-and-forgot now reports success or failure.
  const [kitToast, setKitToast] = useState<{ message: string; tone: DesignKitActionFeedbackTone } | null>(null);
  const notifyKit = useCallback(
    (tone: DesignKitActionFeedbackTone, message: string) => setKitToast({ tone, message }),
    [],
  );
  const notifyKitLoading = useCallback(
    (label: string) => notifyKit('loading', label.endsWith('…') || label.endsWith('...') ? label : `${label}...`),
    [notifyKit],
  );
  const [kitReloadKey, setKitReloadKey] = useState(0);
  const initialDesignMdRef = useRef<string | null>(null);
  const initialBrandJsonRef = useRef<string | null>(null);
  const initialBrandJsonLoadedRef = useRef(false);
  useEffect(() => {
    setDesignMdBody('');
    initialDesignMdRef.current = null;
    initialBrandJsonRef.current = null;
    initialBrandJsonLoadedRef.current = false;
  }, [projectId, workspaceIdentity]);
  function emitDesignSystemProjectEditClick(
    element: DesignSystemEditClickProps['element'],
    module: DesignSystemEditClickProps['module'],
  ) {
    trackDesignSystemEditClick(analytics.track, {
      page_name: 'design_system_project',
      area: 'design_system_edit',
      element,
      module,
      edit_surface: 'direct_module',
      artifact_kind: 'design_system',
      design_system_id: system.id,
      project_id: projectId,
    });
  }

  const refreshKitDependencies = useCallback(async (options?: { finalizeBrand?: boolean }) => {
    if (options?.finalizeBrand && brandId) {
      const outcome = await finalizeBrandProject(brandId, projectId, workspaceContext);
      if (!outcome.ok) throw new Error(outcome.error);
    }
    setKitReloadKey((k) => k + 1);
    await Promise.all([
      Promise.resolve(onRefreshFiles()),
      Promise.resolve(onDesignSystemsRefresh?.()),
    ]);
  }, [brandId, onDesignSystemsRefresh, onRefreshFiles, projectId, workspaceContext]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      readDesignMd(projectId, workspaceContext),
      fetchProjectFileText(projectId, 'brand.json', {
        cache: 'no-store',
        workspaceContext,
      }),
    ]).then(([designMd, brandJson]) => {
      if (cancelled) return;
      setDesignMdBody(designMd);
      if (initialDesignMdRef.current === null) initialDesignMdRef.current = designMd;
      if (!initialBrandJsonLoadedRef.current) {
        initialBrandJsonRef.current = brandJson;
        initialBrandJsonLoadedRef.current = true;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, kitReloadKey, workspaceIdentity]);
  const kitHost = system.provenance?.sourceUrls?.[0]
    ? hostnameOf(system.provenance.sourceUrls[0])
    : undefined;
  const { uploading: kitUploading, uploadModule: kitUploadModule } = useKitModuleUpload({
    projectId,
    title: system.title,
    workspaceContext,
    onUploaded: (module) => {
      setKitActionBusy(`upload:${module}`);
      notifyKit('loading', t('ds.uploading'));
      void refreshKitDependencies({ finalizeBrand: true })
        .then(() => notifyKit('success', t('ds.uploadDone')))
        .catch(() => notifyKit('error', t('ds.actionFailed')))
        .finally(() => setKitActionBusy(null));
    },
    onError: () => {
      setKitActionBusy(null);
      notifyKit('error', t('ds.uploadFailed'));
    },
  });
  const { kit } = useDesignKit({
    designSystemId: system.id,
    title: system.title,
    projectId,
    swatches: system.swatches,
    body: designMdBody,
    editable,
    host: kitHost,
    reloadKey: kitReloadKey,
    workspaceContext,
  });
  async function persistDesignMd(nextBody: string) {
    const updated = await updateDesignSystemDraft(
      system.id,
      { body: nextBody },
      workspaceContext,
    );
    if (!updated) throw new Error(t('ds.actionFailed'));
    const file = await writeProjectTextFile(projectId, 'DESIGN.md', nextBody, undefined, workspaceContext);
    if (!file) throw new Error(t('ds.actionFailed'));
    setDesignMdBody(nextBody);
    await refreshKitDependencies();
  }

  async function refreshKit() {
    if (kitActionBusy) return;
    setKitActionBusy('refresh');
    notifyKitLoading(t('ds.refresh'));
    try {
      if (brandId) {
        await refreshKitDependencies({ finalizeBrand: true });
      } else {
        const job = await startDesignSystemTokenContractRebuildJob(
          system.id,
          { force: true },
          workspaceContext,
        );
        if (!job) throw new Error(t('ds.actionFailed'));
        await refreshKitDependencies();
      }
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setKitActionBusy(null);
    }
  }

  async function downloadKit() {
    if (kitActionBusy) return;
    setKitActionBusy('download');
    notifyKitLoading(t('ds.download'));
    try {
      await refreshKitDependencies({ finalizeBrand: true });
      const ok =
        await downloadProjectArchive({
          projectId,
          fallbackTitle: system.title,
          workspaceContext,
        }) ||
        await downloadDesignSystemArchive({
          designSystemId: system.id,
          fallbackTitle: system.title,
          workspaceContext,
        });
      if (!ok) throw new Error(t('ds.actionFailed'));
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setKitActionBusy(null);
    }
  }

  async function removeKitLogo(index: number) {
    if (kitActionBusy) return;
    setKitActionBusy(`delete-logo:${index}`);
    notifyKitLoading(t('ds.deleteLogo'));
    try {
      const ok = await deleteBrandLogo(projectId, index, workspaceContext);
      if (!ok) throw new Error(t('ds.actionFailed'));
      await refreshKitDependencies({ finalizeBrand: true });
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setKitActionBusy(null);
    }
  }

  async function removeKitImage(index: number) {
    if (kitActionBusy) return;
    setKitActionBusy(`delete-image:${index}`);
    notifyKitLoading(t('ds.deleteImage', { caption: '' }).trim());
    try {
      const ok = await deleteBrandImage(projectId, index, workspaceContext);
      if (!ok) throw new Error(t('ds.actionFailed'));
      await refreshKitDependencies({ finalizeBrand: true });
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setKitActionBusy(null);
    }
  }

  const allFileNames = files.map((file) => file.name);
  const fileByName = new Map(files.map((file) => [file.name, file]));
  const manifestFile = files.find((file) => normalizeDesignSystemPath(file.name) === '_ds_manifest.json');
  const manifestFileName = manifestFile?.name ?? null;
  const manifestCacheBustKey = manifestFile ? Math.round(manifestFile.mtime) : null;
  const manifestReadFailedLabel = t('ds.manifestReadFailed');
  useEffect(() => {
    if (!system.id || !manifestFileName || manifestCacheBustKey === null) {
      setCardManifest((current) => (current.size === 0 ? current : new Map()));
      setCardManifestError((current) => (current === null ? current : null));
      return undefined;
    }
    let cancelled = false;
    void fetchProjectFileText(projectId, manifestFileName, {
      cache: 'no-store',
      workspaceContext,
      cacheBustKey: manifestCacheBustKey,
    }).then((text) => {
      if (cancelled) return;
      setCardManifest(parseDesignSystemCardManifest(text));
      setCardManifestError(null);
    }).catch((err: unknown) => {
      if (cancelled) return;
      setCardManifest(new Map());
      setCardManifestError(err instanceof Error ? err.message : manifestReadFailedLabel);
    });
    return () => {
      cancelled = true;
    };
  }, [manifestCacheBustKey, manifestFileName, manifestReadFailedLabel, projectId, system.id]);
  const fontFiles = allFileNames.filter((name) =>
    /\.(otf|ttf|woff|woff2)$/i.test(name) || name.toLowerCase().includes('/fonts/'),
  );
  const githubEvidence = designSystemGithubEvidenceState(system, allFileNames);
  const sections = buildDesignSystemReviewSections(allFileNames, fileByName, cardManifest);
  const published = status === 'published';
  const isDefault = published && defaultDesignSystemId === system.id;
  // Strip a trailing "design system" from the title so the heading
  // "Review <name> design system" does not read redundantly when a system is
  // already named e.g. "Acme Design System".
  const systemDisplayName = system.title.replace(/\s*design system$/i, '').trim() || system.title;
  const activityFileOps = useMemo(() => deriveFileOps(activityEvents), [activityEvents]);
  const activityTodos = useMemo(() => latestTodosFromEvents(activityEvents), [activityEvents]);
  const sectionReviews: DesignSystemProjectSectionReview[] = sections.map((section) => {
    const previewFile = designSystemSectionPreviewFile(section.files, fileByName);
    const reviewEntry = designSystemReview?.[section.title];
    const reviewDecision = reviewDecisions[section.title] ?? reviewEntry?.decision;
    const sectionActivity = designSystemSectionActivity(section, activityFileOps, activityTodos);
    const changedAfterFeedback = designSystemSectionChangedAfterReview(
      section.files,
      fileByName,
      reviewEntry,
    );
    const sectionStatus = designSystemSectionStatus(
      section,
      reviewDecision,
      changedAfterFeedback,
      sectionActivity,
    );
    return {
      section,
      previewFile,
      previewDisplay: designSystemReviewPreviewDisplay(section, previewFile),
      reviewEntry,
      sectionActivity,
      changedAfterFeedback,
      sectionStatus,
      sectionStatusLabel: designSystemSectionStatusLabel(t, section, sectionStatus, sectionActivity),
      reviewTimeLabel: reviewEntry?.updatedAt
        ? designSystemReviewTimeLabel(t, reviewEntry.updatedAt)
        : null,
    };
  });
  const generationReviewHasStarted = published || designSystemGenerationReviewHasStarted(sectionReviews);
  const visibleSectionReviews = streaming && !published && generationReviewHasStarted
    ? sectionReviews.filter((item) => designSystemSectionVisibleDuringGeneration(item))
    : sectionReviews;
  const groupedSectionReviews = designSystemReviewGroups(visibleSectionReviews);
  const reviewTocGroups = groupedSectionReviews
    .map((group) => ({
      title: group.title,
      items: group.items.map((item) => ({
        id: `design-system-section-${slugForTestId(`${group.title}:${item.section.title}`)}`,
        label: item.section.title,
        statusClass: designSystemSectionStatusClass(item.sectionStatus),
        statusLabel: item.sectionStatusLabel,
      })),
    }))
    .filter((group) => group.items.length > 0);
  const creatingInitialDraft = streaming && !published && !brandId;
  const generationSteps = designSystemInitialGenerationSteps({
    files,
    sectionReviews,
    system,
    t,
  });
  const generationProgress = designSystemGenerationProgress(generationSteps);

  async function togglePublished(nextPublished: boolean) {
    if (!editable) return;
    if (nextPublished && !githubEvidence.ready) return;
    setStatusBusy(true);
    notifyKitLoading(publishActionLabel);
    try {
      const nextStatus = nextPublished ? 'published' : 'draft';
      const updated = await updateDesignSystemDraft(
        system.id,
        { status: nextStatus },
        workspaceContext,
      );
      if (!updated) throw new Error(t('ds.actionFailed'));
      setStatus(updated.status ?? nextStatus);
      await onDesignSystemsRefresh?.();
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setStatusBusy(false);
    }
  }

  async function toggleDefault(nextDefault: boolean) {
    if (!editable) return;
    if (!onSetDefaultDesignSystem) return;
    setDefaultBusy(true);
    notifyKitLoading(nextDefault ? t('dsManager.makeDefault') : t('dsManager.badgeDefault'));
    try {
      await onSetDefaultDesignSystem(nextDefault ? system.id : null);
      notifyKit('success', t('ds.actionDone'));
    } catch {
      notifyKit('error', t('ds.actionFailed'));
    } finally {
      setDefaultBusy(false);
    }
  }

  function markSectionReview(
    sectionTitle: string,
    decision: DesignSystemReviewDecision,
    details?: DesignSystemReviewDetails,
  ) {
    setReviewDecisions((current) => ({ ...current, [sectionTitle]: decision }));
    onReviewDecision?.(sectionTitle, decision, details);
    if (decision === 'looks-good' && feedbackSection === sectionTitle) {
      setFeedbackSection(null);
      setFeedbackText('');
    }
  }

  function toggleSection(sectionTitle: string) {
    setExpandedSections((current) => ({
      ...current,
      [sectionTitle]: !(current[sectionTitle] ?? false),
    }));
  }

  function openNeedsWorkFeedback(sectionTitle: string, expansionKey: string) {
    if (!editable) return;
    setReviewDecisions((current) => ({ ...current, [sectionTitle]: 'needs-work' }));
    setExpandedSections((current) => ({ ...current, [expansionKey]: true }));
    setFeedbackSection(sectionTitle);
    setFeedbackText('');
  }

  function submitNeedsWorkFeedback(sectionTitle: string, sectionFiles: string[]) {
    const feedback = feedbackText.trim();
    if (!feedback) return;
    const agentTask = onNeedsWork?.(sectionTitle, feedback, sectionFiles);
    markSectionReview(sectionTitle, 'needs-work', {
      feedback,
      files: sectionFiles,
      ...(agentTask ? { agentTask } : {}),
    });
    setFeedbackSection(null);
    setFeedbackText('');
  }

  function renderReviewCard(
    item: DesignSystemProjectSectionReview,
    instanceId: string,
    defaultExpanded: boolean,
  ) {
    const {
      section,
      previewFile,
      reviewEntry,
      sectionActivity,
      changedAfterFeedback,
      sectionStatus,
      sectionStatusLabel,
    } = item;
    const needsAttention = designSystemReviewNeedsAttention(item);
    // A section the user marked "Looks good" is validated, so collapse it by
    // default to show it is done. Gate that on the current status, not just the
    // stored decision: when a section is regenerated after approval its status
    // moves back to needs-attention, and it has to reopen so the "review again"
    // notice and regenerated preview stay visible. Without the needsAttention guard a stale "looks-good" decision
    // keeps the regenerated section collapsed and the change is easy to miss.
    // The user can still re-expand with the chevron (expandedSections[instanceId]),
    // and an active agent run forces it open.
    const reviewedGood =
      !needsAttention && (reviewDecisions[section.title] ?? reviewEntry?.decision) === 'looks-good';
    const expanded =
      (expandedSections[instanceId] ?? (defaultExpanded && !reviewedGood)) || sectionActivity.running;
    const sectionSlug = slugForTestId(instanceId);
    const sectionAnchorId = `design-system-section-${sectionSlug}`;
    const editableFile = designSystemSectionEditableFile(section, previewFile, fileByName);
    return (
      <section
        id={sectionAnchorId}
        key={instanceId}
        className={[
          'ds-project-section',
          'ds-project-review-item',
          `ds-project-review-item--${item.previewDisplay}`,
          expanded ? 'is-expanded' : 'is-collapsed',
        ].join(' ')}
      >
        <div className="ds-project-section-head">
          {/* The trigger is a stretched button covering the whole head, so the
              entire row toggles. It is a sibling of the review action buttons
              (not a parent), so there are no nested interactive elements. The
              title below is display-only (pointer-events: none) and lets clicks
              fall through to this trigger. */}
          <button
            type="button"
            className="ds-project-section-head-trigger"
            aria-expanded={expanded}
            aria-label={t(expanded ? 'ds.reviewCollapseSection' : 'ds.reviewExpandSection', { title: section.title })}
            onClick={() => toggleSection(instanceId)}
          />
          <span className="ds-project-section-title">
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
            <span>
              <strong>{section.title}</strong>
              <small>{section.subtitle}</small>
            </span>
            {!expanded ? (
              <span
                className={[
                  'ds-project-section-state',
                  'ds-project-section-dot',
                  designSystemSectionStatusClass(sectionStatus),
                ].join(' ')}
                aria-label={sectionStatusLabel}
                title={sectionStatusLabel}
              >
                {needsAttention ? t('ds.reviewNeedsReview') : t('ds.reviewLooksGood')}
              </span>
            ) : null}
          </span>
          <div className="ds-project-review-actions" aria-label={t('ds.reviewActionsLabel', { title: section.title })}>
            <button
              type="button"
              className={`ghost success ${reviewDecisions[section.title] === 'looks-good' ? 'active' : ''}`}
              data-testid={`design-system-review-good-${slugForTestId(section.title)}`}
              onClick={() => {
                markSectionReview(section.title, 'looks-good');
                // Collapse on validate, overriding any manual expand so the
                // section always tidies away once it is marked good.
                setExpandedSections((current) => ({ ...current, [instanceId]: false }));
              }}
            >
              <Icon name="check" size={14} />
              {t('ds.reviewLooksGood')}
            </button>
            <button
              type="button"
              className={`ghost danger ${reviewDecisions[section.title] === 'needs-work' ? 'active' : ''}`}
              data-testid={`design-system-review-work-${slugForTestId(section.title)}`}
              onClick={() => openNeedsWorkFeedback(section.title, instanceId)}
            >
              <Icon name="comment" size={14} />
              {t('ds.reviewNeedsWorkEllipsis')}
            </button>
            {editableFile ? (
              <button
                type="button"
                className="ghost compact"
                data-testid={`design-system-review-edit-${sectionSlug}`}
                title={t('ds.reviewEditFile', { file: editableFile.name })}
                onClick={() => onOpenFile(editableFile.name)}
              >
                <Icon name="edit" size={14} />
                {t('common.edit')}
              </button>
            ) : null}
            {feedbackSection === section.title ? (
              <form
                className="ds-project-feedback-popover"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitNeedsWorkFeedback(section.title, section.files);
                }}
              >
                <label htmlFor={`ds-feedback-${slugForTestId(section.title)}`}>
                  {t('ds.reviewFeedbackLabel')}
                </label>
                <textarea
                  id={`ds-feedback-${slugForTestId(section.title)}`}
                  value={feedbackText}
                  rows={3}
                  placeholder={t('ds.reviewFeedbackPlaceholder', { title: section.title })}
                  onChange={(event) => setFeedbackText(event.target.value)}
                  autoFocus
                />
                <div>
                  <button
                    type="button"
                    className="ghost compact"
                    onClick={() => {
                      setFeedbackSection(null);
                      setFeedbackText('');
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    className="primary compact"
                    disabled={!feedbackText.trim()}
                  >
                    {t('chat.send')}
                  </button>
                </div>
              </form>
              ) : null}
          </div>
        </div>
        {expanded ? (
          <div className="ds-project-section-body">
            {sectionActivity.running ? (
              <div className="ds-project-review-notice is-running">
                <Icon name="sparkles" size={14} />
                <span>{designSystemSectionRunningNotice(t, section, sectionActivity)}</span>
              </div>
            ) : changedAfterFeedback || sectionActivity.mutated ? (
              <div className="ds-project-review-notice">
                <Icon name="check" size={14} />
                <span>
                  {changedAfterFeedback
                    ? t('ds.reviewChangedAfterFeedback')
                    : t('ds.reviewChangedDuringRun')}
                </span>
              </div>
            ) : null}
            {reviewEntry?.decision === 'needs-work' && reviewEntry.feedback ? (
              <div className="ds-project-last-feedback">
                <Icon name="comment" size={14} />
                <span>
                  <strong>{t('ds.reviewLastFeedback')}</strong>
                  <small>{reviewEntry.feedback}</small>
                  {reviewEntry.agentTask ? (
                    <small>{designSystemReviewAgentTaskLabel(t, reviewEntry.agentTask)}</small>
                  ) : null}
                </span>
              </div>
            ) : null}
            {previewFile ? (
              <div className="ds-project-inline-preview">
                <DesignSystemInlinePreview projectId={projectId} file={previewFile} />
              </div>
            ) : (
              <div className="ds-project-preview-placeholder">
                <Icon name="sparkles" size={16} />
                <span>{t('ds.previewGenerating')}</span>
              </div>
            )}
          </div>
        ) : null}
      </section>
    );
  }

  if (creatingInitialDraft) {
    return (
      <div className="ds-project-panel ds-project-panel--generating">
        <DesignSystemProjectLoading
          kicker={t('dsManager.tabDesignSystem')}
          title={t('ds.creatingProjectTitle')}
          subtitle={t('ds.creatingProjectSubtitle')}
          progress={generationProgress}
          progressLabel={t('ds.generationProgressLabel', { progress: generationProgress })}
        />
      </div>
    );
  }

  // Scaffolding kept around the brand.html kit: publish / default controls in
  // the kit header, and the publish card + repo / font / manifest warnings above
  // the modules. The Looks-good / Needs-work review flow is intentionally gone
  // here — the kit is the single, on-brand view of the system.
  // The publish lifecycle button stays a visible primary; everything else
  // (asset refresh/download/reset and the chat-default toggle) folds into the
  // header's "More" dropdown so the sticky row reads as one clear action.
  const repoCopy = repoConnectCopy(t, githubConnected);
  const publishActionLabel = published ? t('ds.unpublishDesignSystem') : t('ds.publishDesignSystem');
  // recvqb6mfyqXLD: keyed off `extractionInProgress` (brand-extraction-only),
  // NOT `!editable` — `editable` also folds in ownership now, and a
  // non-owning member of a finished, published team-synced design system
  // must not see this pill read "still extracting".
  const extractionRunning = extractionInProgress || streaming;
  const actionsSlot = (
    <span
      className="ds-project-publish-trigger"
      title={
        !published && !githubEvidence.ready
          ? t('ds.publishRepoRequiredTitle')
          : undefined
      }
    >
      <button
        type="button"
        className={published ? 'ghost compact' : 'primary'}
        data-testid="design-system-publish"
        aria-label={publishActionLabel}
        title={publishActionLabel}
        disabled={!editable || statusBusy || (!published && !githubEvidence.ready)}
        aria-busy={statusBusy || undefined}
        onClick={() => void togglePublished(!published)}
      >
        <Icon name={statusBusy ? 'spinner' : published ? 'check' : 'arrow-up'} size={14} />
        {published ? t('ds.published') : t('ds.publish')}
      </button>
    </span>
  );

  const headerMenuActions: HeaderMenuAction[] = [
    {
      id: 'refresh',
      label: t('ds.refresh'),
      icon: 'refresh',
      onClick: () => {
        emitDesignSystemProjectEditClick('kit_refresh', 'kit');
        void refreshKit();
      },
      disabled: !editable || Boolean(kitActionBusy) || statusBusy || defaultBusy,
      loading: kitActionBusy === 'refresh',
    },
    {
      id: 'download',
      label: t('dsManager.downloadTitle'),
      icon: 'download',
      onClick: () => {
        emitDesignSystemProjectEditClick('kit_download', 'kit');
        void downloadKit();
      },
      disabled: !editable || Boolean(kitActionBusy) || statusBusy || defaultBusy,
      loading: kitActionBusy === 'download',
    },
    ...(published && onSetDefaultDesignSystem
      ? [
          {
            id: 'default',
            label: isDefault ? t('dsManager.badgeDefault') : t('dsManager.makeDefault'),
            icon: (isDefault ? 'check' : 'star') as IconName,
            onClick: () => void toggleDefault(!isDefault),
            disabled: !editable || statusBusy || defaultBusy || Boolean(kitActionBusy),
            loading: defaultBusy,
            active: isDefault,
          } satisfies HeaderMenuAction,
        ]
      : []),
  ];

  const topSlot = (
    <>
      <div
        className={`ds-project-extraction-status ${extractionRunning ? 'is-running' : 'is-complete'}`}
        role="status"
        data-testid="design-system-extraction-status"
      >
        <Icon name={extractionRunning ? 'sparkles' : 'check'} size={16} />
        <span>
          <strong>{extractionRunning ? t('ds.extractionRunningTitle') : t('ds.extractionCompleteTitle')}</strong>
          <small>
            {extractionRunning
              ? t('ds.extractionRunningBody')
              : t('ds.extractionCompleteBody')}
          </small>
        </span>
      </div>

      <div className="ds-project-publish-card ds-project-publish-card--review">
        <p>
          {published
            ? t('ds.publishCardPublished')
            : t('ds.publishCardDraft')}
       </p>
        {published && onUseDesignSystem ? (
          <div className="ds-project-use-row">
            <span>
              <strong>{t('ds.useSystemTitle')}</strong>
              <small>
                {t('ds.useSystemBody')}
              </small>
            </span>
            <Button
              variant="primary"
              onClick={() => onUseDesignSystem(system.id, system.title)}
            >
              <Icon name="plus" size={14} />
              {t('ds.createNewDesign')}
            </Button>
          </div>
        ) : null}
      </div>

      {!githubEvidence.ready ? (
        <div className="ds-project-warning-card">
          <Icon name="github" size={16} />
          <span>
            <strong>{repoCopy.bannerTitle}</strong>
            <small>{repoCopy.bannerBody}</small>
          </span>
          {onConnectRepo ? (
            <Button
              variant="ghost"
              className="compact"
              disabled={githubConnected === undefined}
              onClick={onConnectRepo}
            >
              <Icon name="github" size={14} />
              {repoCopy.buttonLabel}
            </Button>
          ) : githubEvidence.hasSourceManifest ? (
            <Button variant="ghost" className="compact" onClick={() => onOpenFile('context/source-context.md')}>
              <Icon name="file" size={14} />
              {t('ds.openSourceContext')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {editable && fontFiles.length === 0 ? (
        <MissingBrandFontsBanner projectId={projectId} onUploadAssets={onUploadAssets} />
      ) : null}

      {cardManifestError ? (
        <div
          className="ds-project-warning-card ds-project-warning-card--error"
          data-testid="design-system-manifest-error"
          role="alert"
        >
          <Icon name="alert-triangle" size={16} />
          <span>
            <strong>{t('ds.manifestNeedsAttention')}</strong>
            <small>{cardManifestError}</small>
          </span>
          {manifestFileName ? (
            <Button variant="ghost" className="compact" onClick={() => onOpenFile(manifestFileName)}>
              <Icon name="file" size={14} />
              {t('ds.openManifest')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  return (
    <div className="ds-project-panel ds-project-panel--kit" data-testid="design-system-project-tab-panel">
      {kitToast ? (
        <Toast
          message={kitToast.message}
          tone={kitToast.tone}
          ttlMs={40000}
          role={kitToast.tone === 'error' ? 'alert' : 'status'}
          onDismiss={() => setKitToast(null)}
        />
      ) : null}
      {kit ? (
        <DesignKitView
          kit={kit}
          workspaceContext={workspaceContext}
          actionsSlot={actionsSlot}
          headerMenuActions={headerMenuActions}
          topSlot={topSlot}
          stickyHeader
          designMd={{
            body: designMdBody,
            saving: savingDesignMd,
            canEdit: editable,
            ...(editable
              ? {
                  onOpenFile: () => onOpenFile('DESIGN.md'),
                }
              : {}),
          }}
          onUploadModule={editable ? kitUploadModule : undefined}
          onDeleteLogo={editable ? (index) => void removeKitLogo(index) : undefined}
          onDeleteImage={editable ? (index) => void removeKitImage(index) : undefined}
          onRefresh={editable ? () => void refreshKit() : undefined}
          onDownload={editable ? () => void downloadKit() : undefined}
          onEditClick={emitDesignSystemProjectEditClick}
          uploading={kitUploading}
          actionBusy={kitActionBusy}
          onActionFeedback={notifyKit}
          dataTestId="design-system-project-kit"
        />
      ) : (
        <DesignSystemProjectLoading
          kicker={t('dsManager.tabDesignSystem')}
          title={systemDisplayName}
          subtitle={t('ds.workspacePreparing')}
          progressLabel={t('ds.workspaceLoadingLabel')}
        />
      )}
    </div>
  );
}

function DesignSystemProjectLoading({
  kicker,
  title,
  subtitle,
  progress,
  progressLabel,
}: {
  kicker: string;
  title: string;
  subtitle: string;
  progress?: number;
  progressLabel: string;
}) {
  const hasProgress = typeof progress === 'number' && Number.isFinite(progress);
  const clampedProgress = hasProgress
    ? Math.max(0, Math.min(100, Math.round(progress)))
    : undefined;
  return (
    <div className="ds-project-loading-stage" role="status" aria-live="polite">
      <div className="ds-project-loading-emblem" aria-hidden="true">
        <span className="ds-project-loading-emblem__grid" />
        <span className="ds-project-loading-mark">
          <Icon name="blocks" size={28} />
        </span>
      </div>
      <div className="ds-project-loading-copy">
        <span className="ds-project-loading-kicker">{kicker}</span>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div
        className={`ds-project-loading-progress ${hasProgress ? 'is-determinate' : 'is-indeterminate'}`}
        role="progressbar"
        aria-label={progressLabel}
        aria-valuemin={hasProgress ? 0 : undefined}
        aria-valuemax={hasProgress ? 100 : undefined}
        aria-valuenow={clampedProgress}
      >
        <span style={hasProgress ? { width: `${clampedProgress}%` } : undefined} />
      </div>
      <div className="ds-project-loading-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

function designSystemHasSourceContext(system: DesignSystemSummary): boolean {
  const provenance = system.provenance;
  if (!provenance) return false;
  return Boolean(
    provenance.companyBlurb?.trim() ||
    provenance.githubUrls?.length ||
    provenance.localCodeFiles?.length ||
    provenance.figFiles?.length ||
    provenance.assetFiles?.length ||
    provenance.notes?.trim() ||
    provenance.sourceNotes?.trim(),
  );
}

function slugForTestId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function designSystemSectionEditableFile(
  section: DesignSystemProjectSection,
  previewFile: ProjectFile | null,
  fileByName: Map<string, ProjectFile>,
): ProjectFile | null {
  if (previewFile && (previewFile.kind === 'html' || previewFile.kind === 'sketch')) return previewFile;
  const htmlFile = section.files
    .map((name) => fileByName.get(name))
    .find((file) => file?.kind === 'html');
  if (htmlFile) return htmlFile;
  return previewFile ?? section.files.map((name) => fileByName.get(name)).find(Boolean) ?? null;
}

function designSystemSectionPreviewFile(
  names: string[],
  fileByName: Map<string, ProjectFile>,
): ProjectFile | null {
  for (const name of names) {
    const file = fileByName.get(name);
    if (!file) continue;
    if (file.kind === 'html' || file.kind === 'image' || file.kind === 'sketch') return file;
  }
  return null;
}

function buildDesignSystemReviewSections(
  names: string[],
  fileByName: Map<string, ProjectFile>,
  cardManifest: DesignSystemCardManifestMap = new Map(),
): DesignSystemProjectSection[] {
  const artifactNames = names
    .filter((name) => isDesignSystemReviewArtifactFile(name, fileByName))
    .sort(designSystemReviewArtifactSort);
  if (artifactNames.length > 0) {
    const reviewNames = preferPreviewArtifactsOverRawAssets(artifactNames);
    return reviewNames.map((name) => {
      const manifestEntry = cardManifest.get(normalizeDesignSystemPath(name));
      const title = manifestEntry?.name?.trim() || designSystemReviewTitleFromPath(name);
      const category = inferDesignSystemReviewCategory(name, title, manifestEntry);
      return {
        title,
        subtitle: manifestEntry?.subtitle?.trim() || designSystemReviewSubtitle(title, category, name),
        category,
        files: designSystemRelatedFilesForCategory(name, category, names),
      };
    });
  }
  return designSystemFallbackReviewSections(names);
}

function preferPreviewArtifactsOverRawAssets(names: string[]): string[] {
  const hasBrandPreview = names.some((name) => {
    const path = normalizeDesignSystemPath(name);
    const title = designSystemReviewTitleFromPath(name);
    return inferDesignSystemReviewCategory(name, title) === 'Brand'
      && (path.startsWith('preview/') || path.includes('/preview/') || path.endsWith('.html'));
  });
  if (!hasBrandPreview) return names;
  return names.filter((name) => {
    const path = normalizeDesignSystemPath(name);
    const title = designSystemReviewTitleFromPath(name);
    if (inferDesignSystemReviewCategory(name, title) !== 'Brand') return true;
    return path.startsWith('preview/') || path.includes('/preview/') || path.endsWith('.html');
  });
}

function isDesignSystemReviewArtifactFile(
  name: string,
  fileByName: Map<string, ProjectFile>,
): boolean {
  const path = normalizeDesignSystemPath(name);
  const file = fileByName.get(name);
  if (!file || isDesignSystemEvidenceFile(path) || path === 'metadata.json') return false;
  const isRenderable = file.kind === 'html' || file.kind === 'image' || file.kind === 'sketch';
  if (!isRenderable) return false;
  if (isDesignSystemRawAssetFile(path)) return isDesignSystemReviewableAssetArtifact(path);
  if (path === 'index.html') return true;
  if (path.startsWith('preview/') || path.includes('/preview/')) return true;
  if (isDesignSystemUiKitFile(path)) return true;
  return false;
}

function isDesignSystemRawAssetFile(path: string): boolean {
  return path.startsWith('assets/')
    || path.startsWith('src/assets/')
    || path.startsWith('public/')
    || path.includes('/assets/')
    || path.includes('/src/assets/')
    || path.includes('/fonts/')
    || path.includes('/logos/');
}

function isDesignSystemReviewableAssetArtifact(path: string): boolean {
  return /\b(brand|logo|logos|mark|wordmark|icon)\b/u.test(path);
}

function formatWorkspaceSnapshotElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${String(remainder).padStart(2, '0')}s`;
}

function designSystemReviewArtifactSort(first: string, second: string): number {
  const firstCategory = inferDesignSystemReviewCategory(first, designSystemReviewTitleFromPath(first));
  const secondCategory = inferDesignSystemReviewCategory(second, designSystemReviewTitleFromPath(second));
  return designSystemReviewCategoryRank(firstCategory) - designSystemReviewCategoryRank(secondCategory)
    || designSystemReviewTitleFromPath(first).localeCompare(designSystemReviewTitleFromPath(second));
}

function designSystemReviewTitleFromPath(name: string): string {
  const path = normalizeDesignSystemPath(name);
  const parts = path.split('/').filter(Boolean);
  let basename = parts[parts.length - 1] ?? path;
  if (/^index\.(html?|png|jpe?g|svg|webp|avif)$/iu.test(basename) && parts.length > 1) {
    basename = parts[parts.length - 2] ?? basename;
  }
  return basename
    .replace(/\.(html?|png|jpe?g|gif|webp|avif|svg|fig|pen)$/iu, '')
    .replace(/_/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'overview';
}

function inferDesignSystemReviewCategory(
  name: string,
  title: string,
  manifestEntry?: DesignSystemCardManifestEntry,
): DesignSystemReviewCategory {
  const text = `${normalizeDesignSystemPath(name)} ${title}`.toLowerCase();
  const group = manifestEntry?.group?.toLowerCase() ?? '';
  if (group.includes('ui kit')) return 'Components';
  if (/\b(type|typography|font|text)\b/u.test(text)) return 'Type';
  if (/\b(color|colors|palette|theme)\b/u.test(text)) return 'Colors';
  if (/\b(space|spacing|radius|radii|shadow|shadows|elevation|layout-grid)\b/u.test(text)) return 'Spacing';
  if (/\b(brand|logo|logos|mark|wordmark|icon|favicon)\b/u.test(text)) return 'Brand';
  if (group.includes('brand')) return 'Brand';
  return 'Components';
}

function designSystemReviewSubtitle(title: string, category: DesignSystemReviewCategory, name = ''): string {
  const path = normalizeDesignSystemPath(name);
  const titleText = title.toLowerCase();
  const text = `${title} ${path}`.toLowerCase();
  if (isDesignSystemUiKitEntryPage(path)) return 'Applied UI kit example';
  if (text.includes('typography')) return 'Text hierarchy and styles';
  if (text.includes('type-')) return 'Typography scale and font guidance';
  if (text.includes('font')) return 'Font family specimens';
  if (text.includes('node')) return 'Data type color coding system';
  if (text.includes('ui-palette') || text.includes('palette')) return 'Interface color palette';
  if (text.includes('dark')) return 'Dark theme color palette';
  if (text.includes('spacing') || text.includes('radius') || text.includes('radii') || text.includes('shadow')) return 'Spacing scale and border radius tokens';
  if (text.includes('favicon')) return 'Brand app icon and favicon';
  if (text.includes('logo') || text.includes('brand')) return 'Brand logo marks';
  if (titleText.includes('interface') || titleText.includes('ui')) return 'Interface and component patterns';
  switch (category) {
    case 'Type':
      return 'Typography scale and font guidance';
    case 'Colors':
      return 'Color palette and token specimens';
    case 'Spacing':
      return 'Spacing and radius system';
    case 'Brand':
      return 'Brand assets and identity usage';
    case 'Components':
      return 'Reusable product interface examples';
  }
}

function isDesignSystemUiKitEntryPage(path: string): boolean {
  return isDesignSystemUiKitFile(path) && /\.html?$/iu.test(path);
}

function designSystemManifestCardError(index: number, detail: string): Error {
  const separator = detail.startsWith('.') ? '' : ' ';
  return new Error(`Invalid _ds_manifest.json: cards[${index}]${separator}${detail}.`);
}

function optionalDesignSystemManifestString(
  record: Record<string, unknown>,
  field: (typeof DESIGN_SYSTEM_CARD_MANIFEST_OPTIONAL_STRING_FIELDS)[number],
  index: number,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw designSystemManifestCardError(index, `.${field} must be a string`);
  return value;
}

function parseDesignSystemCardManifestEntry(card: unknown, index: number): DesignSystemCardManifestEntry {
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw designSystemManifestCardError(index, 'must be an object');
  }
  const record = card as Record<string, unknown>;
  if (typeof record.path !== 'string' || !record.path.trim()) {
    throw designSystemManifestCardError(index, '.path must be a non-empty string');
  }
  const entry: DesignSystemCardManifestEntry = { path: normalizeDesignSystemPath(record.path) };
  for (const field of DESIGN_SYSTEM_CARD_MANIFEST_OPTIONAL_STRING_FIELDS) {
    entry[field] = optionalDesignSystemManifestString(record, field, index);
  }
  return entry;
}

function parseDesignSystemCardManifest(text: string | null): DesignSystemCardManifestMap {
  if (!text) return new Map();
  let parsed: { cards?: unknown };
  try {
    parsed = JSON.parse(text) as { cards?: unknown };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid _ds_manifest.json: ${detail}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid _ds_manifest.json: expected an object with a cards array.');
  }
  if (parsed.cards !== undefined && !Array.isArray(parsed.cards)) {
    throw new Error('Invalid _ds_manifest.json: cards must be an array.');
  }
  const cards = Array.isArray(parsed.cards) ? parsed.cards : [];
  const entries: Array<[string, DesignSystemCardManifestEntry]> = [];
  for (const [index, card] of cards.entries()) {
    const entry = parseDesignSystemCardManifestEntry(card, index);
    entries.push([entry.path, entry]);
  }
  return new Map(entries);
}

function designSystemReviewPreviewDisplay(
  section: DesignSystemProjectSection,
  previewFile: ProjectFile | null,
): DesignSystemReviewPreviewDisplay {
  if (!previewFile) return 'specimen';
  const path = normalizeDesignSystemPath(previewFile.name);
  if (path.startsWith('ui_kits/') || path.includes('/ui_kits/')) return 'ui-kit';
  if (previewFile.kind !== 'html') return 'asset';
  if (section.category === 'Components' && !path.startsWith('preview/')) return 'ui-kit';
  return 'specimen';
}

function designSystemRelatedFilesForCategory(
  artifactName: string,
  category: DesignSystemReviewCategory,
  names: string[],
): string[] {
  const related = names.filter((name) => {
    if (name === artifactName || isDesignSystemEvidenceFile(name)) return false;
    switch (category) {
      case 'Type':
      case 'Colors':
      case 'Spacing':
        return isDesignSystemTokenFile(name);
      case 'Components':
        return isDesignSystemUiKitFile(name);
      case 'Brand':
        return isDesignSystemAssetFile(name);
    }
  });
  return Array.from(new Set([artifactName, ...related])).slice(0, 12);
}

function designSystemFallbackReviewSections(names: string[]): DesignSystemProjectSection[] {
  const tokenFiles = names.filter(isDesignSystemTokenFile).slice(0, 8);
  const uiKitFiles = names.filter(isDesignSystemUiKitFile).slice(0, 8);
  const assetFiles = names.filter(isDesignSystemAssetFile).slice(0, 8);
  const sections: Array<DesignSystemProjectSection | null> = [
    tokenFiles.length > 0
      ? {
        title: 'colors-and-type',
        subtitle: 'Color, type, spacing, and token guidance',
        category: 'Colors',
        files: tokenFiles,
      }
      : null,
    uiKitFiles.length > 0
      ? {
        title: 'components',
        subtitle: 'Reusable interface examples',
        category: 'Components',
        files: uiKitFiles,
      }
      : null,
    assetFiles.length > 0
      ? {
        title: 'assets',
        subtitle: 'Brand logos, fonts, and uploaded assets',
        category: 'Brand',
        files: assetFiles,
      }
      : null,
  ];
  return sections.filter((section): section is DesignSystemProjectSection => section !== null);
}

function designSystemReviewGroups(
  reviews: DesignSystemProjectSectionReview[],
): Array<{ title: DesignSystemReviewCategory; items: DesignSystemProjectSectionReview[] }> {
  const categories: DesignSystemReviewCategory[] = ['Type', 'Colors', 'Spacing', 'Components', 'Brand'];
  return categories
    .map((title) => ({
      title,
      items: reviews.filter((review) => review.section.category === title),
    }))
    .filter((group) => group.items.length > 0);
}

function designSystemReviewCategoryRank(category: DesignSystemReviewCategory): number {
  return ['Type', 'Colors', 'Spacing', 'Components', 'Brand'].indexOf(category);
}

function designSystemReviewNeedsAttention(review: DesignSystemProjectSectionReview): boolean {
  return review.sectionStatus === 'needs-review'
    || review.sectionStatus === 'needs-work'
    || review.sectionStatus === 'updated'
    || review.sectionStatus === 'running'
    || review.sectionStatus === 'planned'
    || review.sectionStatus === 'missing';
}

function isDesignSystemEvidenceFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  return path.startsWith('context/') || path.includes('/context/');
}

function isDesignSystemGuidanceFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  if (path.includes('/')) return false;
  return DESIGN_SYSTEM_GUIDANCE_FILES.has(path);
}

function designSystemGuidanceSort(first: string, second: string): number {
  const order = ['design.md', 'readme.md', 'readme-print.md', 'skill.md'];
  const firstRank = order.indexOf(normalizeDesignSystemPath(first));
  const secondRank = order.indexOf(normalizeDesignSystemPath(second));
  return (firstRank === -1 ? order.length : firstRank)
    - (secondRank === -1 ? order.length : secondRank)
    || first.localeCompare(second);
}

function isDesignSystemTokenFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  if (isDesignSystemEvidenceFile(path)) return false;
  if (
    path.startsWith('preview/')
    || path.startsWith('ui_kits/')
    || path.startsWith('assets/')
    || path.startsWith('src/assets/')
    || path.startsWith('public/')
    || path.includes('/preview/')
    || path.includes('/ui_kits/')
    || path.includes('/assets/')
    || path.includes('/src/assets/')
    || DESIGN_SYSTEM_IMAGE_OR_FONT_EXTENSIONS.test(path)
  ) {
    return false;
  }
  const basename = designSystemBasename(path);
  if (basename.endsWith('.html')) return false;
  return basename === 'colors_and_type.css'
    || basename === 'tailwind.config.ts'
    || basename === 'tailwind.config.js'
    || basename === 'tailwind.config.mjs'
    || basename === 'theme.css'
    || basename === 'tokens.css'
    || basename === 'variables.css'
    || basename === 'design-tokens.json'
    || path.includes('/tokens/')
    || path.startsWith('src/tokens/')
    || path.startsWith('src/styles/')
    || path.startsWith('styles/')
    || /\b(color|colors|palette|typography|spacing|radius|theme|token)s?\b/u.test(path);
}

function isDesignSystemPreviewFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  if (isDesignSystemEvidenceFile(path) || path.startsWith('ui_kits/')) return false;
  const basename = designSystemBasename(path);
  return path.startsWith('preview/')
    || (path.split('/').length === 1 && basename.endsWith('.html'))
    || (basename.endsWith('.html') && /\b(index|overview|preview|showcase|styleguide)\b/u.test(path));
}

function isDesignSystemUiKitFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  if (isDesignSystemEvidenceFile(path)) return false;
  if (isDesignSystemRawAssetFile(path)) return false;
  return path.startsWith('ui_kits/')
    || path.startsWith('src/components/')
    || path.startsWith('components/')
    || path.includes('/ui_kits/')
    || path.includes('/src/components/')
    || /\b(component|components|interface|ui-kit|uikit)\b/u.test(path);
}

function isDesignSystemAssetFile(name: string): boolean {
  const path = normalizeDesignSystemPath(name);
  if (isDesignSystemEvidenceFile(path)) return false;
  return path.startsWith('assets/')
    || path.startsWith('src/assets/')
    || path.startsWith('public/')
    || path.includes('/assets/')
    || path.includes('/src/assets/')
    || path.includes('/fonts/')
    || path.includes('/icons/')
    || path.includes('/logos/')
    || DESIGN_SYSTEM_IMAGE_OR_FONT_EXTENSIONS.test(path);
}

function designSystemGenerationReviewHasStarted(
  sectionReviews: DesignSystemProjectSectionReview[],
): boolean {
  return sectionReviews.some((review) => {
    const { previewFile, section, sectionActivity } = review;
    if (previewFile) return true;
    if (section.files.length > 0 && sectionActivity.phase !== 'idle') return true;
    return sectionActivity.phase === 'writing'
      || sectionActivity.phase === 'updated'
      || sectionActivity.phase === 'planned';
  });
}

function designSystemSectionVisibleDuringGeneration(
  review: DesignSystemProjectSectionReview,
): boolean {
  const { section, reviewEntry, sectionActivity, previewFile } = review;
  if (reviewEntry) return true;
  if (previewFile) return true;
  if (sectionActivity.phase !== 'idle') return true;
  return section.files.length > 0;
}

function designSystemSectionStatus(
  section: DesignSystemProjectSection,
  decision: DesignSystemReviewDecision | undefined,
  changedAfterFeedback: boolean,
  activity: DesignSystemSectionActivity,
): DesignSystemSectionStatus {
  if (activity.running) return 'running';
  if (activity.phase === 'planned') return 'planned';
  if (changedAfterFeedback || activity.mutated) return 'updated';
  if (section.files.length === 0) return 'missing';
  if (decision === 'looks-good') return 'approved';
  if (decision === 'needs-work') return 'needs-work';
  return 'needs-review';
}

function designSystemSectionStatusLabel(
  t: TranslateFn,
  section: DesignSystemProjectSection,
  status: DesignSystemSectionStatus,
  activity: DesignSystemSectionActivity,
): string {
  switch (status) {
    case 'running':
      return designSystemSectionPhaseLabel(t, section, activity);
    case 'planned':
      return t('ds.sectionQueued');
    case 'updated':
      return t('ds.sectionReviewUpdatedFiles');
    case 'approved':
      return t('ds.reviewLooksGood');
    case 'needs-work':
      return t('ds.reviewNeedsWork');
    case 'needs-review':
      return t('ds.reviewNeedsReview');
    case 'missing':
      return section.requiredFile
        ? t('ds.sectionRequiredFileMissing', { file: section.requiredFile })
        : t('ds.sectionNoFilesYet');
  }
}

function designSystemSectionStatusClass(status: DesignSystemSectionStatus): string {
  switch (status) {
    case 'running':
      return 'is-running';
    case 'planned':
      return 'is-planned';
    case 'updated':
      return 'is-review';
    case 'approved':
      return 'is-approved';
    case 'needs-work':
      return 'is-work';
    case 'needs-review':
      return 'is-ready';
    case 'missing':
      return 'is-missing';
  }
}

function designSystemInitialGenerationSteps({
  files,
  sectionReviews,
  system,
  t,
}: {
  files: ProjectFile[];
  sectionReviews: DesignSystemProjectSectionReview[];
  system: DesignSystemSummary;
  t: TranslateFn;
}): DesignSystemGenerationStep[] {
  const hasSourceContext =
    designSystemGithubEvidenceState(system, files.map((file) => file.name)).ready
    && (
      files.some((file) => normalizeDesignSystemPath(file.name).startsWith('context/')) ||
      designSystemHasSourceContext(system)
    );
  const fileNames = files.map((file) => file.name);
  const categoryHasReview = (category: DesignSystemReviewCategory) =>
    sectionReviews.some((review) => review.section.category === category);
  const categoryIsRunning = (category: DesignSystemReviewCategory) =>
    sectionReviews.some((review) => review.section.category === category && review.sectionActivity.running);
  const guidanceRunning = sectionReviews.some((review) =>
    review.sectionActivity.running
    && review.section.files.some((name) => isDesignSystemGuidanceFile(name)),
  );
  const steps: DesignSystemGenerationStep[] = [
    {
      id: 'source-context',
      title: t('ds.generationSourceTitle'),
      detail: t('ds.generationSourceDetail'),
      status: hasSourceContext ? 'succeeded' : 'running',
    },
    {
      id: 'guidance',
      title: t('ds.generationGuidanceTitle'),
      detail: t('ds.generationGuidanceDetail'),
      status: fileNames.some(isDesignSystemGuidanceFile)
        ? 'succeeded'
        : guidanceRunning
          ? 'running'
          : 'pending',
    },
    {
      id: 'tokens',
      title: t('ds.generationTokensTitle'),
      detail: t('ds.generationTokensDetail'),
      status: fileNames.some(isDesignSystemTokenFile)
        ? 'succeeded'
        : (categoryIsRunning('Type') || categoryIsRunning('Colors') || categoryIsRunning('Spacing'))
          ? 'running'
          : 'pending',
    },
    {
      id: 'previews',
      title: t('ds.generationPreviewsTitle'),
      detail: t('ds.generationPreviewsDetail'),
      status: sectionReviews.some((review) => review.previewFile)
        ? 'succeeded'
        : (categoryIsRunning('Type') || categoryIsRunning('Colors') || categoryIsRunning('Spacing') || categoryIsRunning('Brand'))
          ? 'running'
          : 'pending',
    },
    {
      id: 'ui-kit',
      title: t('ds.generationUiKitTitle'),
      detail: t('ds.generationUiKitDetail'),
      status: categoryHasReview('Components') || fileNames.some(isDesignSystemUiKitFile)
        ? 'succeeded'
        : categoryIsRunning('Components')
          ? 'running'
          : 'pending',
    },
    {
      id: 'assets',
      title: t('ds.generationAssetsTitle'),
      detail: t('ds.generationAssetsDetail'),
      status: categoryHasReview('Brand') || fileNames.some(isDesignSystemAssetFile)
        ? 'succeeded'
        : categoryIsRunning('Brand')
          ? 'running'
          : 'pending',
    },
  ];
  if (!steps.some((step) => step.status === 'running')) {
    const firstPending = steps.find((step) => step.status === 'pending');
    if (firstPending) firstPending.status = 'running';
  }
  return steps;
}

function designSystemGenerationProgress(steps: DesignSystemGenerationStep[]): number {
  if (steps.length === 0) return 8;
  const succeeded = steps.filter((step) => step.status === 'succeeded').length;
  const running = steps.some((step) => step.status === 'running') ? 0.45 : 0;
  return Math.max(8, Math.min(92, Math.round(((succeeded + running) / steps.length) * 100)));
}

function designSystemSectionActivity(
  section: DesignSystemProjectSection,
  fileOps: FileOpEntry[],
  todos: TodoItem[],
): DesignSystemSectionActivity {
  const touched = fileOps.filter((entry) => designSystemFileOpBelongsToSection(entry, section));
  const touchedFiles = Array.from(new Set(touched.map((entry) => entry.path)));
  const todo = designSystemSectionTodo(section, todos);
  const hasRunningMutation = touched.some((entry) =>
    entry.status === 'running' && (entry.ops.includes('write') || entry.ops.includes('edit')),
  );
  const hasRunningRead = touched.some((entry) =>
    entry.status === 'running' && entry.ops.includes('read'),
  );
  const mutated = touched.some((entry) =>
    entry.status === 'done' && (entry.ops.includes('write') || entry.ops.includes('edit')),
  );
  const errored = touched.some((entry) => entry.status === 'error');
  const todoPhase = todo ? designSystemTodoActivityPhase(section, todo) : null;
  const hasRunningTodo = todo?.status === 'in_progress';
  const phase: DesignSystemSectionActivityPhase =
    errored
      ? 'error'
      : hasRunningMutation
        ? 'writing'
        : hasRunningRead
          ? 'reading'
          : hasRunningTodo && todoPhase
            ? todoPhase
            : mutated
              ? 'updated'
              : todoPhase
                ? todoPhase
                : 'idle';
  return {
    running: hasRunningMutation || hasRunningRead || hasRunningTodo,
    mutated,
    errored,
    phase,
    touchedFiles,
    todoText: todo?.content,
    todoStatus: todo?.status,
  };
}

function designSystemSectionTodo(
  section: DesignSystemProjectSection,
  todos: TodoItem[],
): TodoItem | undefined {
  return todos
    .filter((todo) => todo.status !== 'completed')
    .filter((todo) => designSystemTodoBelongsToSection(todo, section))
    .sort((first, second) => designSystemTodoRank(first) - designSystemTodoRank(second))[0];
}

function designSystemTodoRank(todo: TodoItem): number {
  if (todo.status === 'in_progress') return 0;
  if (todo.status === 'pending') return 1;
  return 2;
}

function designSystemTodoActivityPhase(
  section: DesignSystemProjectSection,
  todo: TodoItem,
): DesignSystemSectionActivityPhase {
  if (todo.status === 'pending') return 'planned';
  const text = designSystemTodoSearchText(todo);
  const isMutation = [
    'build',
    'copy',
    'create',
    'edit',
    'generate',
    'import',
    'register',
    'update',
    'write',
  ].some((keyword) => text.includes(keyword));
  if (isMutation) return 'writing';
  const isReading = [
    'analy',
    'browse',
    'explore',
    'fetch',
    'github',
    'inspect',
    'read',
    'repo',
    'search',
  ].some((keyword) => text.includes(keyword));
  if (isReading) return 'reading';
  return section.title === 'Preview' || section.title === 'UI kit' ? 'writing' : 'reading';
}

function designSystemTodoBelongsToSection(
  todo: TodoItem,
  section: DesignSystemProjectSection,
): boolean {
  const text = designSystemTodoSearchText(todo);
  if (section.files.some((name) => text.includes(designSystemReviewTitleFromPath(name)))) {
    return true;
  }
  switch (section.category) {
    case 'Type':
      return [
        'font',
        'type',
        'typography',
      ].some((keyword) => text.includes(keyword));
    case 'Colors':
      return [
        'color',
        'colors_and_type',
        'css variable',
        'palette',
        'theme',
        'token',
      ].some((keyword) => text.includes(keyword));
    case 'Spacing':
      return [
        'radius',
        'spacing',
        'space',
      ].some((keyword) => text.includes(keyword));
    case 'Components':
      return [
        'component',
        'interface',
        'prototype',
        'react',
        'ui kit',
        'ui_kit',
        'ui_kits',
      ].some((keyword) => text.includes(keyword));
    case 'Brand':
      return [
        'font',
        'icon',
        'logo',
        'brand',
        'asset',
        'upload',
      ].some((keyword) => text.includes(keyword));
  }
}

function designSystemTodoSearchText(todo: TodoItem): string {
  return `${todo.content} ${todo.activeForm ?? ''}`.toLowerCase();
}

function designSystemFileOpBelongsToSection(
  entry: FileOpEntry,
  section: DesignSystemProjectSection,
): boolean {
  const candidates = [entry.fullPath, entry.path].map(normalizeDesignSystemPath);
  const sectionFiles = [...section.files, section.requiredFile]
    .filter((name): name is string => Boolean(name))
    .map(normalizeDesignSystemPath);
  if (sectionFiles.some((name) => candidates.some((candidate) =>
    candidate === name || candidate.endsWith(`/${name}`),
  ))) {
    return true;
  }
  return candidates.some((path) => designSystemPathMatchesSection(path, section.category));
}

function designSystemPathMatchesSection(path: string, sectionTitle: string): boolean {
  const basename = designSystemBasename(path);
  switch (sectionTitle) {
    case 'Type':
      return !isDesignSystemEvidenceFile(path)
        && (isDesignSystemTokenFile(path) || DESIGN_SYSTEM_GUIDANCE_FILES.has(basename))
        && /\b(type|typography|font|text)\b/u.test(path);
    case 'Colors':
      return isDesignSystemTokenFile(path)
        && /\b(color|colors|palette|theme|token)\b/u.test(path);
    case 'Spacing':
      return isDesignSystemTokenFile(path)
        && /\b(space|spacing|radius)\b/u.test(path);
    case 'Components':
      return isDesignSystemUiKitFile(path);
    case 'Brand':
      return isDesignSystemAssetFile(path);
    default:
      return false;
  }
}

function normalizeDesignSystemPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
}

function normalizeProjectFilePath(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).join('/');
}

function joinProjectFilePath(dir: string, name: string): string {
  const normalizedDir = normalizeProjectFilePath(dir);
  return normalizedDir ? `${normalizedDir}/${name}` : name;
}

function nextMarkdownDocumentPath(files: ProjectFile[], dir: string): string {
  const existing = new Set(files.map((file) => normalizeProjectFilePath(file.name).toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? 'document.md' : `document-${index}.md`;
    const candidate = joinProjectFilePath(dir, name);
    if (!existing.has(normalizeProjectFilePath(candidate).toLowerCase())) return candidate;
  }
  return joinProjectFilePath(dir, `document-${Date.now()}.md`);
}

function initialMarkdownDocument(
  path: string,
  projectKind: TrackingProjectKind,
  t: TranslateFn,
): string {
  const title = normalizeProjectFilePath(path)
    .split('/')
    .pop()
    ?.replace(/\.mdx?$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase()) || t('designFiles.documentTemplate.titleFallback');
  return `# ${title}

## ${t('designFiles.documentTemplate.goalHeading')}

${t('designFiles.documentTemplate.goalBody')}

## ${t('designFiles.documentTemplate.capabilitiesHeading')}

- ${t('designFiles.documentTemplate.capabilityMarkdown')}
- ${t('designFiles.documentTemplate.capabilityAgent')}
- ${t('designFiles.documentTemplate.capabilityImages')}

## ${t('designFiles.documentTemplate.scenarioHeading')}

${t(documentTemplateScenarioKey(projectKind))}

## ${t('designFiles.documentTemplate.nextHeading')}

${t('designFiles.documentTemplate.nextBody')}
`;
}

function isPrimaryWorkspaceTab(
  name: string,
  files: ProjectFile[],
  liveArtifactEntries: LiveArtifactWorkspaceEntry[],
  sketches: Record<string, SketchState>,
): boolean {
  if (
    isBrowserTabId(name)
    || isTerminalTabId(name)
    || isSideChatTabId(name)
    || name === DESIGN_SYSTEM_TAB
  ) {
    return true;
  }
  if (liveArtifactEntries.some((entry) => entry.tabId === name)) return true;
  const file = files.find((candidate) => candidate.name === name);
  if (file) {
    return file.type !== 'dir';
  }
  if (/\.html?$/i.test(name)) return true;
  return Boolean(isSketchName(name) && sketches[name]);
}

function documentTemplateScenarioKey(projectKind: TrackingProjectKind): keyof Dict {
  switch (projectKind) {
    case 'prototype':
      return 'designFiles.documentTemplate.scenario.prototype';
    case 'wireframe':
      return 'designFiles.documentTemplate.scenario.wireframe';
    case 'mobile':
      return 'designFiles.documentTemplate.scenario.mobile';
    case 'slide_deck':
      return 'designFiles.documentTemplate.scenario.slideDeck';
    case 'document':
      return 'designFiles.documentTemplate.scenario.document';
    case 'image':
      return 'designFiles.documentTemplate.scenario.image';
    case 'video':
      return 'designFiles.documentTemplate.scenario.video';
    case 'hyperframes':
      return 'designFiles.documentTemplate.scenario.hyperframes';
    case 'audio':
      return 'designFiles.documentTemplate.scenario.audio';
    case 'live_artifact':
      return 'designFiles.documentTemplate.scenario.liveArtifact';
    case 'brand':
    case 'design_system':
      return 'designFiles.documentTemplate.scenario.designSystem';
    case 'template':
    default:
      return 'designFiles.documentTemplate.scenario.default';
  }
}

function designSystemBasename(path: string): string {
  const segments = normalizeDesignSystemPath(path).split('/').filter(Boolean);
  return segments[segments.length - 1] ?? normalizeDesignSystemPath(path);
}

function designSystemSectionPhaseLabel(
  t: TranslateFn,
  section: DesignSystemProjectSection,
  activity: DesignSystemSectionActivity,
): string {
  if (activity.phase === 'planned') {
    switch (section.category) {
      case 'Type':
        return t('ds.phaseQueuedTypography');
      case 'Colors':
        return t('ds.phaseQueuedTokens');
      case 'Spacing':
        return t('ds.phaseQueuedSpacing');
      case 'Components':
        return t('ds.phaseQueuedUiKit');
      case 'Brand':
        return t('ds.phaseQueuedAssets');
    }
  }
  if (activity.phase === 'reading') {
    switch (section.category) {
      case 'Type':
        return t('ds.phaseReadingTypography');
      case 'Colors':
        return t('ds.phaseReadingTokens');
      case 'Spacing':
        return t('ds.phaseReadingSpacing');
      case 'Components':
        return t('ds.phaseReadingUiKit');
      case 'Brand':
        return t('ds.phaseReadingAssets');
    }
  }
  if (activity.phase === 'writing') {
    switch (section.category) {
      case 'Type':
        return t('ds.phaseWritingTypography');
      case 'Colors':
        return t('ds.phaseWritingTokens');
      case 'Spacing':
        return t('ds.phaseWritingSpacing');
      case 'Components':
        return t('ds.phaseBuildingUiKit');
      case 'Brand':
        return t('ds.phaseUpdatingAssets');
    }
  }
  if (activity.phase === 'error') return t('ds.phaseNeedsAttention');
  if (activity.phase === 'updated') return t('ds.phaseUpdated');
  return t('ds.reviewNeedsReview');
}

function designSystemSectionActivityLabel(
  t: TranslateFn,
  section: DesignSystemProjectSection,
  activity: DesignSystemSectionActivity,
): string {
  if (activity.touchedFiles.length === 0) {
    const phaseLabel = designSystemSectionPhaseLabel(t, section, activity);
    return activity.todoText
      ? t('ds.sectionActivityFromTodo', {
          phase: phaseLabel,
          todo: truncateDesignSystemActivityText(activity.todoText),
        })
      : phaseLabel;
  }
  const label = activity.touchedFiles.slice(0, 3).join(', ');
  const suffix = activity.touchedFiles.length > 3 ? ` +${activity.touchedFiles.length - 3}` : '';
  const files = `${label}${suffix}`;
  if (activity.phase === 'idle') return t('ds.sectionActivityReadFiles', { files });
  return t('ds.sectionActivityPhaseFiles', {
    phase: designSystemSectionPhaseLabel(t, section, activity),
    files,
  });
}

function truncateDesignSystemActivityText(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function designSystemSectionRunningNotice(
  t: TranslateFn,
  section: DesignSystemProjectSection,
  activity: DesignSystemSectionActivity,
): string {
  if (activity.phase === 'reading') {
    return t('ds.sectionRunningReadingContext', { title: section.title });
  }
  return t('ds.sectionRunningNow', { phase: designSystemSectionPhaseLabel(t, section, activity) });
}

function designSystemReviewTimeLabel(t: TranslateFn, value: string): string | null {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  const formatted = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(time));
  return t('ds.reviewLastReviewed', { time: formatted });
}

function designSystemReviewAgentTaskLabel(t: TranslateFn, task: DesignSystemReviewAgentTask): string {
  switch (task.status) {
    case 'queued':
      return t('ds.agentFeedbackQueued');
    case 'sent':
      if (!task.sentAt) return t('ds.agentFeedbackSent');
      {
        const time = Date.parse(task.sentAt);
        if (!Number.isFinite(time)) return t('ds.agentFeedbackSent');
        const formatted = new Intl.DateTimeFormat(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }).format(new Date(time));
        return t('ds.agentFeedbackSentAt', { time: formatted });
      }
    case 'failed':
      return task.error
        ? t('ds.agentFeedbackFailedWithError', { error: task.error })
        : t('ds.agentFeedbackFailed');
  }
  return t('ds.agentFeedbackUnknown');
}

function designSystemSectionChangedAfterReview(
  names: string[],
  fileByName: Map<string, ProjectFile>,
  reviewEntry: DesignSystemReviewEntry | undefined,
): boolean {
  if (!reviewEntry || reviewEntry.decision !== 'needs-work') return false;
  const reviewedAt = Date.parse(reviewEntry.updatedAt);
  if (!Number.isFinite(reviewedAt)) return false;
  const trackedNames: string[] = reviewEntry.files && reviewEntry.files.length > 0
    ? reviewEntry.files
    : names;
  return trackedNames.some((name) => {
    const file = fileByName.get(name);
    return file ? file.mtime > reviewedAt : false;
  });
}

function DesignSystemInlinePreview({
  projectId,
  file,
}: {
  projectId: string;
  file: ProjectFile;
}) {
  const { workspaceContext } = useProjectCollabContext();
  const url = projectFileUrl(projectId, file.name, workspaceContext);
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [srcDocReady, setSrcDocReady] = useState(false);

  useEffect(() => {
    setSrcDoc(null);
    setSrcDocReady(false);
    if (file.kind !== 'html') return undefined;
    let cancelled = false;
    void fetchProjectFileText(projectId, file.name, {
      cache: 'no-store',
      cacheBustKey: Math.round(file.mtime),
      workspaceContext,
    }).then(async (html) => {
      if (cancelled) return;
      if (!html) {
        setSrcDocReady(true);
        return;
      }
      const inlinedHtml = await inlineDesignSystemPreviewRelativeAssets(
        html,
        projectId,
        file.name,
        workspaceContext,
      );
      if (cancelled) return;
      setSrcDoc(buildSrcdoc(inlinedHtml, {
        baseHref: projectRawUrl(
          projectId,
          baseDirForDesignSystemPreviewFile(file.name),
          workspaceContext,
        ),
      }));
      setSrcDocReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [file.kind, file.mtime, file.name, projectId, workspaceContext]);

  if (file.kind === 'html') {
    return (
      <iframe
        title={file.name}
        src={srcDocReady && srcDoc ? undefined : url}
        srcDoc={srcDoc ?? undefined}
        sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox"
      />
    );
  }
  return <img src={appendResourceQuery(url, `v=${Math.round(file.mtime)}`)} alt={file.name} />;
}

async function inlineDesignSystemPreviewRelativeAssets(
  html: string,
  projectId: string,
  ownerFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<string> {
  const replacements: Array<Promise<{ from: string; to: string } | null>> = [];
  const links = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of links) {
    const rel = readDesignSystemPreviewHtmlAttr(tag, 'rel');
    const href = readDesignSystemPreviewHtmlAttr(tag, 'href');
    if (!rel || !/\bstylesheet\b/i.test(rel) || !href) continue;
    const stylesheetPath = resolveDesignSystemPreviewRelativePath(ownerFileName, href);
    if (!stylesheetPath) continue;
    replacements.push(fetchProjectFileText(projectId, stylesheetPath, {
      cache: 'no-store',
      workspaceContext,
    }).then((css) => {
      if (css == null) return null;
      const safeCss = rewriteDesignSystemPreviewCssUrls(
        css,
        projectId,
        stylesheetPath,
        workspaceContext,
      )
        .replace(/<\/style/gi, '<\\/style');
      return {
        from: tag,
        to: [
          `<style data-od-inline-asset="${escapeDesignSystemPreviewAttr(href)}">`,
          safeCss,
          '</style>',
        ].join('\n'),
      };
    }));
  }

  const scripts = html.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi) ?? [];
  for (const tag of scripts) {
    const src = readDesignSystemPreviewHtmlAttr(tag, 'src');
    if (!src) continue;
    replacements.push(fetchDesignSystemPreviewRelativeText(
      projectId,
      ownerFileName,
      src,
      workspaceContext,
    ).then((js) => {
      if (js == null) return null;
      const open = tag.match(/^<script\b[^>]*>/i)?.[0] ?? '<script>';
      const attrs = open
        .replace(/^<script/i, '')
        .replace(/>$/i, '')
        .replace(/\ssrc\s*=\s*(['"])[\s\S]*?\1/i, '');
      return {
        from: tag,
        to: [
          `<script${attrs} data-od-inline-asset="${escapeDesignSystemPreviewAttr(src)}">`,
          js.replace(/<\/script/gi, '<\\/script'),
          '</script>',
        ].join('\n'),
      };
    }));
  }

  const resolved = (await Promise.all(replacements)).filter(
    (replacement): replacement is { from: string; to: string } => replacement !== null,
  );
  const withInlineAssets = resolved.reduce(
    (next, replacement) => next.replace(replacement.from, () => replacement.to),
    html,
  );
  const withInlineCssAssets = rewriteDesignSystemPreviewInlineCssAssetUrls(
    withInlineAssets,
    projectId,
    ownerFileName,
    workspaceContext,
  );
  return rewriteDesignSystemPreviewHtmlAssetUrls(
    withInlineCssAssets,
    projectId,
    ownerFileName,
    workspaceContext,
  );
}

async function fetchDesignSystemPreviewRelativeText(
  projectId: string,
  ownerFileName: string,
  assetRef: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<string | null> {
  const filePath = resolveDesignSystemPreviewRelativePath(ownerFileName, assetRef);
  if (!filePath) return null;
  return fetchProjectFileText(projectId, filePath, { cache: 'no-store', workspaceContext });
}

type DesignSystemPreviewAssetPath = {
  filePath: string;
  suffix: string;
};

function resolveDesignSystemPreviewRelativePath(ownerFileName: string, assetRef: string): string | null {
  return resolveDesignSystemPreviewAssetPath(ownerFileName, assetRef)?.filePath ?? null;
}

function resolveDesignSystemPreviewAssetPath(ownerFileName: string, assetRef: string): DesignSystemPreviewAssetPath | null {
  const ref = assetRef.trim();
  if (/^(?:https?:|data:|blob:|mailto:|tel:|#)/i.test(ref)) return null;
  if (isDesignSystemPreviewAppRootRef(ref)) return null;
  try {
    const url = new URL(ref, `https://od.local/${baseDirForDesignSystemPreviewFile(ownerFileName)}`);
    if (url.origin !== 'https://od.local') return null;
    return {
      filePath: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
      suffix: `${url.search}${url.hash}`,
    };
  } catch {
    return null;
  }
}

function isDesignSystemPreviewAppRootRef(ref: string): boolean {
  if (!ref.startsWith('/') || ref.startsWith('//')) return false;
  const pathOnly = ref.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  return pathOnly === '/api'
    || pathOnly.startsWith('/api/')
    || pathOnly === '/artifacts'
    || pathOnly.startsWith('/artifacts/')
    || pathOnly === '/frames'
    || pathOnly.startsWith('/frames/');
}

function designSystemPreviewAssetUrl(
  projectId: string,
  assetPath: DesignSystemPreviewAssetPath,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  const baseUrl = projectRawUrl(projectId, assetPath.filePath, workspaceContext);
  const hashIndex = assetPath.suffix.indexOf('#');
  const query = (hashIndex >= 0 ? assetPath.suffix.slice(0, hashIndex) : assetPath.suffix)
    .replace(/^\?/, '');
  const hash = hashIndex >= 0 ? assetPath.suffix.slice(hashIndex) : '';
  return `${query ? appendResourceQuery(baseUrl, query) : baseUrl}${hash}`;
}

function rewriteDesignSystemPreviewCssUrls(
  css: string,
  projectId: string,
  stylesheetFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, _quote: string, rawRef: string) => {
    const ref = rawRef.trim();
    const assetPath = resolveDesignSystemPreviewAssetPath(stylesheetFileName, ref);
    if (!assetPath) return match;
    return `url("${escapeDesignSystemPreviewCssUrl(
      designSystemPreviewAssetUrl(projectId, assetPath, workspaceContext),
    )}")`;
  });
}

function rewriteDesignSystemPreviewHtmlAssetUrls(
  html: string,
  projectId: string,
  ownerFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  const directAssetTags = new RegExp(
    '(<(?:img|source|video|audio|track|embed|object|image|use)\\b[^>]*?\\s' +
      '(?:src|poster|data|href|xlink:href)\\s*=\\s*)([\'"])([\\s\\S]*?)\\2',
    'gi',
  );
  const withDirectAssets = html.replace(directAssetTags, (match, prefix: string, quote: string, rawRef: string) => {
    const rewritten = rewriteDesignSystemPreviewHtmlAssetRef(
      rawRef,
      projectId,
      ownerFileName,
      workspaceContext,
    );
    if (rewritten === rawRef) return match;
    return `${prefix}${quote}${escapeDesignSystemPreviewAttr(rewritten)}${quote}`;
  });
  const srcsetAssetTags = new RegExp(
    '(<(?:img|source)\\b[^>]*?\\ssrcset\\s*=\\s*)([\'"])([\\s\\S]*?)\\2',
    'gi',
  );
  return withDirectAssets.replace(srcsetAssetTags, (match, prefix: string, quote: string, rawSrcset: string) => {
    const rewritten = rewriteDesignSystemPreviewSrcset(
      rawSrcset,
      projectId,
      ownerFileName,
      workspaceContext,
    );
    if (rewritten === rawSrcset) return match;
    return `${prefix}${quote}${escapeDesignSystemPreviewAttr(rewritten)}${quote}`;
  });
}

function rewriteDesignSystemPreviewInlineCssAssetUrls(
  html: string,
  projectId: string,
  ownerFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  const withStyleBlocks = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (
    match,
    attrs: string,
    css: string,
  ) => {
    const rewritten = rewriteDesignSystemPreviewCssUrls(css, projectId, ownerFileName, workspaceContext);
    if (rewritten === css) return match;
    return `<style${attrs}>${rewritten}</style>`;
  });
  return withStyleBlocks.replace(/(\sstyle\s*=\s*)(['"])([\s\S]*?)\2/gi, (
    match,
    prefix: string,
    quote: string,
    css: string,
  ) => {
    const rewritten = rewriteDesignSystemPreviewCssUrls(css, projectId, ownerFileName, workspaceContext);
    if (rewritten === css) return match;
    return `${prefix}${quote}${escapeDesignSystemPreviewAttr(rewritten)}${quote}`;
  });
}

function rewriteDesignSystemPreviewHtmlAssetRef(
  ref: string,
  projectId: string,
  ownerFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  const assetPath = resolveDesignSystemPreviewAssetPath(ownerFileName, ref.trim());
  return assetPath ? designSystemPreviewAssetUrl(projectId, assetPath, workspaceContext) : ref;
}

function rewriteDesignSystemPreviewSrcset(
  srcset: string,
  projectId: string,
  ownerFileName: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  if (/\bdata:/i.test(srcset)) return srcset;
  return srcset
    .split(',')
    .map((candidate) => {
      const match = candidate.trim().match(/^(\S+)(\s+.+)?$/);
      if (!match) return candidate;
      const rewritten = rewriteDesignSystemPreviewHtmlAssetRef(
        match[1] ?? '',
        projectId,
        ownerFileName,
        workspaceContext,
      );
      return `${rewritten}${match[2] ?? ''}`;
    })
    .join(', ');
}

function baseDirForDesignSystemPreviewFile(name: string): string {
  const index = name.lastIndexOf('/');
  return index >= 0 ? name.slice(0, index + 1) : '';
}

function readDesignSystemPreviewHtmlAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(['"])([\\s\\S]*?)\\1`, 'i'));
  return match?.[2] ?? null;
}

function escapeDesignSystemPreviewAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeDesignSystemPreviewCssUrl(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ');
}

// Stable per-key handler bundle produced by FileWorkspace's tabHandlersFor.
// Identity stability is the contract: Tab below is memoized, so these must
// not be re-created per render.
interface WorkspaceTabItemHandlers {
  onActivate: () => void;
  onClose: () => void;
  onDragStart: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}

// Memoized: the strip re-renders on every FileWorkspace state change, but an
// individual tab only changes when its own label/active/drag props do.
function readWorkspaceTabScroll(projectId: string) {
  try { return Number(sessionStorage.getItem(`workspace-tab-scroll:${projectId}`)) || 0; } catch { return 0; }
}

function WorkspaceTabMenu({ x, y, closable, hasOthers, hasRight, canReopen, onAction }: {
  x: number; y: number; closable: boolean; hasOthers: boolean; hasRight: boolean; canReopen: boolean;
  onAction: (action: 'close' | 'others' | 'right' | 'all' | 'reopen') => void;
}) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, []);
  const actions = [
    { id: 'close' as const, label: t('workspace.closeTab'), enabled: closable, shortcut: isMacPlatform() ? '⌘W' : 'Ctrl+W' },
    { id: 'others' as const, label: t('workspace.closeOtherTabs'), enabled: hasOthers },
    { id: 'right' as const, label: t('workspace.closeTabsToRight'), enabled: hasRight },
    { id: 'all' as const, label: t('workspace.closeAllTabs'), enabled: closable || hasOthers },
    { id: 'reopen' as const, label: t('workspace.reopenClosedTab'), enabled: canReopen, shortcut: isMacPlatform() ? '⇧⌘T' : 'Ctrl+Shift+T' },
  ];
  return <div ref={menuRef} role="menu" data-workspace-tab-menu className={workspaceStyles.tabMenu}
    style={{ left: Math.max(8, Math.min(x, window.innerWidth - 220)), top: Math.max(8, Math.min(y, window.innerHeight - 170)) }}
    onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }}>
    {actions.map(action => <button type="button" role="menuitem" key={action.id} disabled={!action.enabled} onClick={() => onAction(action.id)}>{action.label}{action.shortcut && <kbd>{action.shortcut}</kbd>}</button>)}
  </div>;
}

const Tab = memo(function Tab({
  id,
  label,
  meta,
  title,
  ariaLabel,
  active,
  onActivate,
  onClose,
  closable = true,
  kind,
  iconNameOverride,
  syncBadge,
  liveArtifact,
  draggable = false,
  dragging = false,
  dragOverEdge,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: {
  id: string;
  label: string;
  meta?: string;
  title?: string;
  ariaLabel?: string;
  active: boolean;
  onActivate: () => void;
  onClose?: () => void;
  closable?: boolean;
  kind: FileDisplayType | 'live-artifact' | 'browser';
  /** Force a specific icon (e.g. non-file tabs like terminal:<id> / chat:<id>). */
  iconNameOverride?: IconName;
  /** Team-share sync state for this tab's file. Replaces the file-type icon
   *  with an animated downloading/uploading badge while set. */
  syncBadge?: FileSyncBadgeState | null;
  liveArtifact?: LiveArtifactWorkspaceEntry;
  draggable?: boolean;
  dragging?: boolean;
  dragOverEdge?: TabDropEdge | null;
  onDragStart?: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragOver?: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave?: () => void;
  onDrop?: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
}) {
  const t = useT();
  const iconName = iconNameOverride ?? (kind === 'browser' ? 'globe' : null);
  const syncBadgeLabel = syncBadge
    ? syncBadge === 'downloading'
      ? t('workspace.fileSyncDownloading')
      : t('workspace.fileSyncUploading')
    : null;
  const tabTitle = title ?? (meta ? `${label} ${meta}` : label);
  const tabTooltip = syncBadgeLabel ? `${tabTitle} · ${syncBadgeLabel}` : tabTitle;
  return (
    <div
      className={[
        'ws-tab',
        fileTabStyles.tab,
        closable && onClose ? fileTabStyles.closable : '',
        'od-tooltip',
        meta ? 'has-meta' : '',
        kind === 'live-artifact' ? 'live-artifact-tab' : '',
        kind === 'browser' ? 'browser-tab' : '',
        active ? 'active' : '',
        draggable ? 'draggable' : '',
        dragging ? 'dragging' : '',
        dragOverEdge ? `drag-over-${dragOverEdge}` : '',
      ].filter(Boolean).join(' ')}
      data-file-tab-id={id}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate();
        }
      }}
      onAuxClick={event => {
        if (event.button === 1 && closable && onClose) { event.preventDefault(); event.stopPropagation(); onClose(); }
      }}
      onMouseDown={event => { if (event.button === 1 && closable) event.preventDefault(); }}
      role="tab"
      aria-label={ariaLabel && (syncBadgeLabel ? `${ariaLabel} · ${syncBadgeLabel}` : ariaLabel)}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      title={tabTooltip}
      data-tooltip={kind === 'browser' || kind === 'live-artifact' || iconNameOverride
        ? tabTooltip : `${tabTooltip} · ${sectionLabel(kind, t)}`}
      data-tooltip-placement="bottom"
      draggable={draggable}
      onDragStart={draggable ? onDragStart : undefined}
      onDragOver={draggable ? onDragOver : undefined}
      onDragLeave={draggable ? onDragLeave : undefined}
      onDrop={draggable ? onDrop : undefined}
      onDragEnd={draggable ? onDragEnd : undefined}
    >
      {syncBadge ? (
        <span className="tab-icon">
          <FileSyncBadge state={syncBadge} size={16} />
        </span>
      ) : (
        <span className="tab-icon" aria-hidden>
          {iconName ? <Icon name={iconName} size={16} />
            : <FileSectionIcon section={kind === 'live-artifact' || kind === 'browser' ? 'html' : kind} />}
        </span>
      )}
      <span className="ws-tab-text">
        <span className="ws-tab-label">{label}</span>
        {meta ? <span className="ws-tab-meta">{meta}</span> : null}
      </span>
      {liveArtifact ? (
        <span data-file-tab-actions><LiveArtifactBadges
          compact
          className="ws-live-artifact-badges"
          status={liveArtifact.status}
          refreshStatus={liveArtifact.refreshStatus}
        /></span>
      ) : null}
      {closable && onClose ? (
        <button
          type="button"
          className={`${fileTabStyles.close} od-tooltip`}
          data-file-tab-close
          tabIndex={-1}
          onPointerDown={event => event.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          title={t('workspace.closeTab')}
          data-tooltip={t('workspace.closeTab')}
          data-tooltip-placement="bottom"
          aria-label={t('workspace.closeTab')}
        >
          <Icon name="close" size={14} />
        </button>
      ) : null}
    </div>
  );
});

function tabDropEdgeFromEvent(event: ReactDragEvent<HTMLDivElement>): TabDropEdge {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientX > rect.left + rect.width / 2 ? 'after' : 'before';
}

function arraysEqual(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function isBrowserTabId(tabId: string): boolean {
  return tabId.startsWith(BROWSER_TAB_PREFIX);
}

function browserTabIndex(tabId: string): number {
  if (!isBrowserTabId(tabId)) return 0;
  const value = Number.parseInt(tabId.slice(BROWSER_TAB_PREFIX.length), 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function browserTabsFromState(value: OpenTabsState['browserTabs']): BrowserWorkspaceTab[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tabs: BrowserWorkspaceTab[] = [];
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
    if (!item.id.startsWith(BROWSER_TAB_PREFIX)) continue;
    const label = item.label?.trim() || 'Browser';
    const tab: BrowserWorkspaceTab = {
      id: item.id,
      label,
    };
    if (item.insertAfter === null) tab.insertAfter = null;
    else if (typeof item.insertAfter === 'string') tab.insertAfter = item.insertAfter;
    if (item.title?.trim()) tab.title = item.title.trim();
    if (item.url?.trim()) tab.url = item.url.trim();
    if (item.iconUrl?.trim()) tab.iconUrl = item.iconUrl.trim();
    seen.add(item.id);
    tabs.push(tab);
  }
  return tabs;
}

function maxBrowserTabSequence(tabs: BrowserWorkspaceTab[]): number {
  let max = 0;
  for (const tab of tabs) {
    const suffix = tab.id.slice(BROWSER_TAB_PREFIX.length);
    const value = Number.parseInt(suffix, 10);
    if (Number.isFinite(value)) max = Math.max(max, value);
  }
  return max;
}

function lastWorkspaceTabId(tabs: WorkspaceOrderedTab[]): string | null {
  return tabs[tabs.length - 1]?.id ?? null;
}

function reanchorBrowserTabsToCurrentOrder(
  orderedTabs: WorkspaceOrderedTab[],
  browserTabs: BrowserWorkspaceTab[],
): BrowserWorkspaceTab[] {
  if (browserTabs.length === 0) return browserTabs;
  const anchorByBrowserId = new Map<string, string | null>();
  let previousId: string | null = DESIGN_FILES_TAB;
  for (const entry of orderedTabs) {
    if (entry.kind === 'browser') {
      anchorByBrowserId.set(entry.browserTab.id, previousId);
      previousId = entry.browserTab.id;
    } else {
      previousId = entry.name;
    }
  }

  let changed = false;
  const nextTabs = browserTabs.map((tab) => {
    if (!anchorByBrowserId.has(tab.id)) return tab;
    const nextInsertAfter = anchorByBrowserId.get(tab.id) ?? null;
    const currentInsertAfter = tab.insertAfter ?? null;
    if (currentInsertAfter === nextInsertAfter) return tab;
    changed = true;
    return { ...tab, insertAfter: nextInsertAfter };
  });
  return changed ? nextTabs : browserTabs;
}

function orderWorkspaceTabs(
  fileTabNames: string[],
  browserTabs: BrowserWorkspaceTab[],
): WorkspaceOrderedTab[] {
  const ordered: WorkspaceOrderedTab[] = fileTabNames.map((name) => ({
    id: name,
    kind: 'file',
    name,
  }));
  let rootAnchorInsertIndex = 0;

  for (const browserTab of browserTabs) {
    const entry: WorkspaceOrderedTab = {
      id: browserTab.id,
      kind: 'browser',
      browserTab,
    };
    const anchor = browserTab.insertAfter;
    if (!anchor || anchor === DESIGN_FILES_TAB || anchor === DESIGN_SYSTEM_TAB) {
      ordered.splice(rootAnchorInsertIndex, 0, entry);
      rootAnchorInsertIndex += 1;
      continue;
    }
    const anchorIndex = ordered.findIndex((candidate) => candidate.id === anchor);
    if (anchorIndex === -1) {
      ordered.push(entry);
      continue;
    }
    ordered.splice(anchorIndex + 1, 0, entry);
  }

  return ordered;
}

function isSketchName(name: string): boolean {
  return isSketchJsonFileName(name);
}

function parentDirForProjectFile(name: string): string {
  const normalized = name.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : '';
}

function sameFileName(a: string, b: string): boolean {
  return a === b || a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

function isLiveArtifactImplementationPath(name: string): boolean {
  if (name === '.live-artifacts') return true;
  if (!name.startsWith('.live-artifacts/')) return false;
  // Live artifacts are exposed through virtual tree nodes only. In
  // particular, keep implementation-only snapshot and tile files hidden even
  // if a generic project-files endpoint returns them in older daemon builds.
  return true;
}
