import { Button, FilterChip, FilterChipCount } from '@open-design/components';
import batchStyles from './DesignFilesBatchActions.module.css';
import { FileViewerActionBar } from './FileViewerActionBar';
import toolbarStyles from './FileViewerToolbar.module.css';
import imageStyles from './design-files/ImageCard.module.css';
import mediaStyles from './design-files/MediaThumbnail.module.css';
import previewStyles from './design-files/HtmlPagePreview.module.css';
import { ServicePageThumbnail, StoppedServiceCover } from './design-files/ServicePageThumbnail';
import { useServiceThumbnails, type ServiceThumbnails } from './design-files/service-thumbnails';
import { useThumbnailVisibility } from './design-files/useThumbnailVisibility';
import { SketchPreview, type SketchPreviewSource } from './SketchPreview';
import gitContextStyles from './design-files/GitContextPage.module.css';
import { notifyToast } from './toast-context';
import { userFacingError } from '../utils/userFacingError';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useAnalytics } from '../analytics/provider';
import { trackFileManagerClick } from '../analytics/events';
import { useT } from '../i18n';
import { useWorkspaceLibraryCapture } from './useWorkspaceLibraryCapture';
import type { Dict } from '../i18n/types';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import {
  liveArtifactPreviewUrl,
  fetchProjectGitContextHtmlPreviewStatus,
  fetchProjectHtmlPreviewStatus,
  projectFileUrl,
  projectGitContextRawUrl,
  projectRawUrl,
  type ProjectHtmlPreviewStatusResult,
} from '../providers/registry';
import {
  appendResourceQuery,
  workspaceProjectHeaders,
} from '../collab/workspace-identity';
import { useProjectCollabContext } from '../collab/collab-context';
import type { LiveArtifactWorkspaceEntry, ProjectFile, ProjectFileKind, ProjectFolder } from '../types';
import {
  createFileSystemReadError,
  FILE_SYSTEM_READ_ERROR_MESSAGE,
  isFileSystemReadError,
} from '../utils/fileSystemErrors';
import { isVisualStabilityMode } from '../utils/visualStability';
import {
  categoryLabel, fileCategory, fileSection, fileSubtypeGroups, isCodeCategory, SECTION_ORDER, sectionLabel, subtypeLabel,
  type FileCategory, type FileSection, type FileSubtype,
} from './design-files/fileSection';
import { FileSectionIcon } from './design-files/FileSectionIcon';
import { designFileNameParts } from './design-files/fileName';
import { isGitContextFile } from './design-files/gitContextFiles';
import { useHtmlPagePreview } from './design-files/useHtmlPagePreview';
import { isProjectHtmlFile } from './project-file-html';
import {
  buildArtifactOutputVisibility,
  isHiddenArtifactOutputDir,
} from './design-files/artifactOutputVisibility';
import type { PluginFolderAgentAction } from './design-files/pluginFolderActions';
import { getPluginFolderCandidates, type PluginFolderCandidate } from './design-files/pluginFolders';
import { FileSyncBadge } from '../collab/FileSyncBadge';
import { Icon } from './Icon';
import {
  localProjectCoverUrl,
  useProjectCoverRefresh,
} from '../lib/project-cover-refresh';
import {
  ImageProjectCover,
  projectFallbackVisual,
} from './project-cover';

type TranslateFn = (key: keyof Dict, vars?: Record<string, string | number>) => string;

type HtmlPreviewStatus = {
  ok: boolean;
  moduleHtml: boolean;
};

export interface DesignFilesNavState {
  kindFilter: Set<ProjectFileKind>;
  currentDir: string;
  page: number;
  pageSize: number | 'all';
}

/** Live preview-service state behind the "local preview service" card. */
export interface PreviewServiceCardState {
  /** Live preview URL while the service runs; null falls back to the cover. */
  url: string | null;
  /** Changes on every start/restart, so the frame reloads by itself. */
  instanceKey: string;
}

interface Props {
  projectId: string;
  pageThumbnails?: ServiceThumbnails;
  conversationId?: string | null | undefined;
  filesRefreshKey?: number;
  /** Preview-service card state; null/undefined hides the card. */
  previewService?: PreviewServiceCardState | null;
  /** Opens the current preview in the workspace browser tab. */
  onOpenPreviewService?: (url: string) => void;
  /** Force-captures a fresh service cover without opening a network request window. */
  onCapturePreviewCover?: () => void;
  /** Reports the service instance whose live frame finished loading. */
  onPreviewServiceFrameReady?: (instanceKey: string) => void;
  /** Read-only viewer of a team-shared project: disables project mutations. */
  viewerOnly?: boolean;
  /** Dynamic fail-closed mutation gate; does not alter the stable visual structure. */
  mutationBlocked?: boolean;
  /**
   * True while a non-owner member's local mirror has not yet caught up to the
   * project's published head. Existing files belong to the last complete
   * local materialization and remain useful while the next version downloads;
   * only an empty local result swaps the creation CTAs for a syncing notice.
   */
  downloadPending?: boolean;
  // Basename of the project's working directory when the user has chosen a
  // real folder (e.g. "openclaw"). Shown as the breadcrumb root instead of
  // the generic "project" label. Undefined for default-storage projects.
  rootDirName?: string;
  /** Project display name used by the service card's initial-only fallback. */
  projectName?: string;
  // True while the host is reindexing a freshly replaced working dir. Drives
  // a loading overlay so the panel doesn't sit silently on the stale tree.
  reloading?: boolean;
  // True while the chat agent is generating. The footer swaps its idle
  // drop/upload hint for the typewriter "tip" line while a run is in flight.
  running?: boolean;
  files: ProjectFile[];
  sketches?: Readonly<Record<string, SketchPreviewSource>>;
  // Persisted folders from `/api/projects/:id/folders`, including empty ones
  // that no file lives under. Without these, a folder only appears once a file
  // with a matching path prefix exists, so empty (user-created or imported)
  // folders would vanish from the tree.
  folders?: ProjectFolder[];
  liveArtifacts: LiveArtifactWorkspaceEntry[];
  onRefreshFiles: () => Promise<void> | void;
  onOpenFile: (name: string) => void;
  onOpenLiveArtifact: (tabId: LiveArtifactWorkspaceEntry['tabId']) => void;
  onRenameFile: (from: string, to: string) => Promise<ProjectFile | null> | ProjectFile | null;
  onDeleteFile: (name: string) => void;
  onDeleteFiles: (names: string[]) => Promise<void> | void;
  onUpload: () => void;
  onUploadFiles: (files: File[]) => void;
  onPaste: () => void;
  onNewSketch: () => void;
  onOpenBrowser?: () => void;
  onCreateDesignSystemFromProject?: () => void;
  createDesignSystemFromProjectBusy?: boolean;
  onDuplicateProject?: () => void;
  duplicateProjectBusy?: boolean;
  /** Opens the "Select from library" picker to pull registry assets in. */
  // Reports the folder the panel is currently viewing so the parent can create
  // new files (upload / paste / new sketch / dropped files) under it instead
  // of the project root. Fires whenever the user navigates folders.
  onCurrentDirChange?: (dir: string) => void;
  uploadError?: string | null;
  onClearUploadError?: () => void;
  onPluginFolderAgentAction?: (
    relativePath: string,
    action: PluginFolderAgentAction,
  ) => Promise<{ message?: string; url?: string } | void> | { message?: string; url?: string } | void;
  activePluginActionPaths?: Set<string>;
  hiddenPluginActionPaths?: Set<string>;
  navState?: DesignFilesNavState;
  onNavStateChange?: (state: DesignFilesNavState) => void;
}

interface ActionNotice {
  message: string;
  url?: string;
}

const PLUGIN_ACTIONS = [
  ['install', 'designFiles.pluginInstall'],
  ['publish', 'designFiles.pluginPublish'],
  ['contribute', 'designFiles.pluginContribute'],
  ['publish-hdw', 'designFiles.pluginShare'],
] as const;
const PAGE_CARD_NAME_LIMIT = 32;
const pageCardNameSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function truncatePageCardName(name: string): string {
  if (name.length <= PAGE_CARD_NAME_LIMIT) return name;
  const characters = Array.from(pageCardNameSegmenter.segment(name), ({ segment }) => segment);
  return characters.length > PAGE_CARD_NAME_LIMIT
    ? `${characters.slice(0, PAGE_CARD_NAME_LIMIT - 1).join('')}…`
    : name;
}

// Incremental grid rendering: the page-card grid and the image masonry start
// with this many entries and reveal the next batch when the invisible
// end-of-grid sentinel nears the viewport. Root views intentionally list every
// nested file (see dirsAtCurrentDir), so a web-clone project can put 4000+
// HTML files in one section — rendering them all at once froze the client.
const GRID_RENDER_BATCH = 48;
const HTML_PREVIEW_STATUS_TIMEOUT_MS = 8000;
// An iframe that never reports (blocked or unreachable) must not keep its
// cover skeleton shimmering forever; give up and show whatever is there.
const HTML_COVER_SKELETON_TIMEOUT_MS = 8000;

type FileSystemEntryWithReader = FileSystemEntry & {
  createReader?: () => FileSystemDirectoryReader;
};
type FileSystemFileEntryWithFile = FileSystemFileEntry & {
  file: (
    successCallback: (file: File) => void,
    errorCallback?: (error: DOMException) => void,
  ) => void;
};
type DataTransferItemWithEntry = DataTransferItem & {
  webkitGetAsEntry?: () => FileSystemEntry | null;
};

function buildActionNotice(message: string, url?: string): ActionNotice {
  const trimmedMessage = message.trim();
  const trimmedUrl = url?.trim();
  if (!trimmedUrl) return { message: trimmedMessage };
  const normalizedMessage = trimmedMessage.replace(new RegExp(`\\s*${escapeRegExp(trimmedUrl)}\\s*$`), '');
  return { message: normalizedMessage.trim() || trimmedUrl, url: trimmedUrl };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ActionNoticeView({ notice }: { notice: ActionNotice | null }) {
  if (!notice) return null;
  return (
    <>
      <span>{notice.message}</span>
      {notice.url ? (
        <>
          {' '}
          <a href={notice.url} target="_blank" rel="noreferrer">
            {notice.url}
          </a>
        </>
      ) : null}
    </>
  );
}

function DesignFileImageThumb({
  src,
  title,
  onOpen,
}: {
  src: string;
  title: string;
  onOpen: () => void;
}) {
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [settled, setSettled] = useState<{
    src: string;
    status: 'loaded' | 'error';
  } | null>(null);
  const status = settled?.src === src ? settled.status : 'loading';

  useEffect(() => {
    const image = imageRef.current;
    if (!image?.complete) return;
    setSettled({
      src,
      status: image.naturalWidth > 0 ? 'loaded' : 'error',
    });
  }, [src]);

  return (
    <button
      type="button"
      className="df-card-thumb"
      data-image-status={status}
      onClick={onOpen}
      title={title}
      aria-label={title}
    >
      {status === 'loading' ? <span className="df-image-skeleton" aria-hidden /> : null}
      {status === 'error' ? (
        <span className="df-image-error" aria-hidden>
          <Icon name="image" size={24} />
        </span>
      ) : null}
      <img
        ref={imageRef}
        src={src}
        alt=""
        loading="lazy"
        data-loaded={status === 'loaded' ? 'true' : 'false'}
        onLoad={() => setSettled({ src, status: 'loaded' })}
        onError={() => setSettled({ src, status: 'error' })}
      />
    </button>
  );
}

// Useful-info tips that rotate one at a time in the panel footer, ordered as
// a loose journey: file basics → feeding context → generating → iterating →
// exporting/sharing → community. A tip with a `url` renders its typed line as
// a link to that destination.
const USEFUL_TIPS: ReadonlyArray<{ key: keyof Dict; url?: string }> = [
  { key: 'designFiles.usefulInfoTip' },
  { key: 'designFiles.usefulInfoTip2' },
  { key: 'designFiles.usefulInfoTip9' },
  { key: 'designFiles.usefulInfoTip10' },
  { key: 'designFiles.usefulInfoTip4' },
  { key: 'designFiles.usefulInfoTip11' },
  { key: 'designFiles.usefulInfoTip12' },
  { key: 'designFiles.usefulInfoTip13' },
  { key: 'designFiles.usefulInfoTip14' },
  { key: 'designFiles.usefulInfoTip15' },
  { key: 'designFiles.usefulInfoTip5' },
  { key: 'designFiles.usefulInfoTip6', url: 'https://discord.gg/mHAjSMV6gz' },
  { key: 'designFiles.usefulInfoTip7', url: 'https://github.com/nexu-io/open-design' },
  { key: 'designFiles.usefulInfoTip8', url: 'https://x.com/HiDesignHQ' },
  { key: 'designFiles.usefulInfoTip16', url: 'https://www.threads.com/@HiDesign.ai' },
  { key: 'designFiles.usefulInfoTip17', url: 'https://www.instagram.com/HiDesign.ai/' },
  { key: 'designFiles.usefulInfoTip18', url: 'https://www.youtube.com/@Open-Design-ai' },
  { key: 'designFiles.usefulInfoTip19', url: 'https://www.linkedin.com/company/open-design-ai/' },
  {
    key: 'designFiles.usefulInfoTip20',
    url: 'https://www.xiaohongshu.com/user/profile/691effad000000003002978f',
  },
];
const TIP_TYPE_MS = 32; // per-character typing speed
const TIP_HOLD_MS = 3800; // pause on a fully-typed tip before advancing

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// Footer "tip" line that types out one tip at a time (typewriter), holds, then
// advances to the next — mirroring Claude Design's empty-state hint. It is
// intentionally auxiliary while a run is active; the preview status bar owns
// progress and recovery feedback. Under prefers-reduced-motion the full tip is
// shown immediately and just cycles.
function RotatingTip({ auxiliary = false }: { auxiliary?: boolean }) {
  const t = useT();
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState('');
  // Resolve tips each render but read them through a ref so the typing effect
  // depends only on `index` — depending on the (re-created) array would reset
  // the typewriter on every render and never advance.
  const tipsRef = useRef<string[]>([]);
  tipsRef.current = USEFUL_TIPS.map(({ key }) => t(key));

  useEffect(() => {
    const tips = tipsRef.current;
    const full = tips[index] ?? '';
    if (isVisualStabilityMode()) {
      setIndex(0);
      setTyped(tips[0] ?? '');
      return;
    }
    if (prefersReducedMotion()) {
      setTyped(full);
      if (tips.length < 2) return;
      const hold = window.setTimeout(
        () => setIndex((i) => (i + 1) % tips.length),
        TIP_HOLD_MS,
      );
      return () => window.clearTimeout(hold);
    }
    setTyped('');
    let i = 0;
    let holdTimer = 0;
    const typeTimer = window.setInterval(() => {
      i += 1;
      setTyped(full.slice(0, i));
      if (i >= full.length) {
        window.clearInterval(typeTimer);
        if (tips.length < 2) return;
        holdTimer = window.setTimeout(
          () => setIndex((p) => (p + 1) % tips.length),
          TIP_HOLD_MS,
        );
      }
    }, TIP_TYPE_MS);
    return () => {
      window.clearInterval(typeTimer);
      window.clearTimeout(holdTimer);
    };
  }, [index]);

  return (
    <div className={`df-useful-info${auxiliary ? ' df-useful-info-auxiliary' : ''}`}>
      <div className="df-useful-info-head">
        <Icon name="sparkles" size={12} />
        <span className="df-useful-info-label">{t('designFiles.usefulInfoLabel')}</span>
      </div>
      <span className="df-useful-info-tip">
        {USEFUL_TIPS[index]?.url ? (
          <a className="df-tip-link" href={USEFUL_TIPS[index].url} target="_blank" rel="noreferrer">
            {typed}
          </a>
        ) : (
          typed
        )}
        <span className="df-tip-caret" aria-hidden />
      </span>
    </div>
  );
}

/**
 * Full-panel browser for a project's `.od/projects/<id>/` folder. Mirrors
 * Claude Design's "Design Files" surface: a single-line toolbar (up / refresh
 * / breadcrumbs + actions), semantic sections (Folders, Stylesheets, Scripts,
 * Documents, Images …), hover-revealed row checkbox + menu, and a static
 * "useful info" footer. Triggered as a sticky first tab in FileWorkspace.
 *
 * Service-dependent pages open in the conversation's preview browser.
 * Other files keep their ordinary workspace tabs.
 */
export function DesignFilesPanel({
  projectId,
  pageThumbnails,
  conversationId,
  previewService,
  onOpenPreviewService,
  onCapturePreviewCover,
  onPreviewServiceFrameReady,
  viewerOnly = false,
  mutationBlocked = viewerOnly,
  downloadPending = false,
  rootDirName,
  reloading,
  running = false,
  files,
  sketches,
  projectName,
  folders,
  liveArtifacts,
  onOpenFile: openFile,
  onOpenLiveArtifact,
  onRenameFile,
  onDeleteFile,
  onDeleteFiles,
  onUpload,
  onUploadFiles,
  onPaste,
  onNewSketch,
  onOpenBrowser,
  onCreateDesignSystemFromProject,
  createDesignSystemFromProjectBusy = false,
  onDuplicateProject,
  duplicateProjectBusy = false,
  uploadError = null,
  onClearUploadError,
  onCurrentDirChange,
  onRefreshFiles,
  onPluginFolderAgentAction,
  activePluginActionPaths = new Set(),
  hiddenPluginActionPaths = new Set(),
  navState,
  onNavStateChange,
}: Props) {
  const { workspaceContext, taskVisibility } = useProjectCollabContext();
  const libraryCapture = useWorkspaceLibraryCapture(workspaceContext, taskVisibility);
  const t = useT();
  useProjectCoverRefresh();
  const analytics = useAnalytics();

  // HTML cards are classified on demand. Only the pages currently listed are
  // sent for a static offline-preview check, and the daemon caches each
  // answer by size + mtime, so a large task directory never pays for a full
  // scan and revisiting a folder does not repeat the work.
  // An absent result is already pending on the first render. Don't mount
  // raw iframes only to tear them down once the classification effect runs.
  const [htmlPreviewStatus, setHtmlPreviewStatus] = useState<Partial<Record<string, HtmlPreviewStatus>>>({});
  const thumbnails = useServiceThumbnails(projectId, conversationId, workspaceContext, files, pageThumbnails);
  const pagePreview = useHtmlPagePreview({
    projectId, conversationId, workspaceContext, mutationBlocked,
    serviceUrl: previewService?.url, onOpen: onOpenPreviewService,
  });
  function onOpenFile(name: string) {
    if (htmlPreviewStatus[name]?.ok === false && onOpenPreviewService && conversationId) {
      void pagePreview.open(name);
    } else {
      openFile(name);
    }
  }
  const htmlPreviewStatusRequestRef = useRef(0);
  const htmlPreviewWorkspaceRef = useRef(workspaceContext);
  htmlPreviewWorkspaceRef.current = workspaceContext;
  useEffect(() => {
    const htmlFiles = files.filter((file) => file.type !== 'dir' && isProjectHtmlFile(file));
    const taskPaths = htmlFiles.filter((file) => !isGitContextFile(file)).map((file) => file.name);
    const gitPaths = htmlFiles.filter(isGitContextFile).map((file) => file.name);
    if (taskPaths.length === 0 && gitPaths.length === 0) {
      setHtmlPreviewStatus({});
      return;
    }
    const controller = new AbortController();
    const requestId = ++htmlPreviewStatusRequestRef.current;
    const requestedPaths = [...taskPaths, ...gitPaths];
    // Preserve known results on timeout or failed refresh, and accept late answers.
    function applyStatus({ status, moduleHtml }: ProjectHtmlPreviewStatusResult) {
      if (controller.signal.aborted || requestId !== htmlPreviewStatusRequestRef.current) return;
      setHtmlPreviewStatus((prev) => {
        const next: Record<string, HtmlPreviewStatus> = {};
        for (const name of requestedPaths) {
          next[name] = {
            ok: status[name] ?? prev[name]?.ok ?? true,
            moduleHtml: moduleHtml[name] ?? prev[name]?.moduleHtml ?? false,
          };
        }
        return next;
      });
    }
    const timeoutId = setTimeout(() => applyStatus({ status: {}, moduleHtml: {} }), HTML_PREVIEW_STATUS_TIMEOUT_MS);
    const options = { signal: controller.signal, workspaceContext: htmlPreviewWorkspaceRef.current };
    void Promise.all([
      fetchProjectHtmlPreviewStatus(projectId, taskPaths, options),
      fetchProjectGitContextHtmlPreviewStatus(projectId, gitPaths, options),
    ]).then(([taskStatus, gitStatus]) => {
      clearTimeout(timeoutId);
      applyStatus({
        status: { ...taskStatus.status, ...gitStatus.status },
        moduleHtml: { ...taskStatus.moduleHtml, ...gitStatus.moduleHtml },
      });
    });
    return () => {
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [files, projectId]);
  // A registered HTML deliverable can itself be a module entry. Hide loose
  // module sources, but keep the exact completed entry available for preview.
  const displayFiles = useMemo(
    () => files.filter((file) => (
      file.type === 'dir'
      || !isProjectHtmlFile(file)
      || htmlPreviewStatus[file.name]?.moduleHtml !== true
      || (!/(?:^|\/)(?:src|source)\//i.test(file.name)
        && file.artifactManifest?.kind === 'html' && file.artifactManifest.status === 'complete'
        && file.artifactManifest.entry === file.name && !isGitContextFile(file))
    )),
    [files, htmlPreviewStatus],
  );
  function previewCardLabel(file: ProjectFile, category: FileCategory) {
    return category === 'html' && htmlPreviewStatus[file.name]?.ok === false
      ? t('designFiles.requiresPreviewService')
      : categoryLabel(category, t);
  }
  const htmlPreviewPending = useMemo(
    () => files.some((file) => file.type !== 'dir'
      && isProjectHtmlFile(file)
      && !htmlPreviewStatus[file.name]),
    [files, htmlPreviewStatus],
  );
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [dropReadError, setDropReadError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const [hover, setHover] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ name: string; top: number; left: number } | null>(null);
  const MENU_ESTIMATED_HEIGHT = 180;
  const MENU_SAFE_PADDING = 8;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [installingFolder, setInstallingFolder] = useState<string | null>(null);
  const [sharingFolder, setSharingFolder] = useState<string | null>(null);
  const [installNotice, setInstallNotice] = useState<ActionNotice | null>(null);
  const [renaming, setRenaming] = useState<{ name: string; draft: string; saving: boolean } | null>(null);
  const [copiedLocalPath, setCopiedLocalPath] = useState<string | null>(null);
  const [currentDir, setCurrentDir] = useState<string>(() => navState?.currentDir ?? '');
  // Pages still waiting for the daemon's offline-preview answer. They keep the
  // Pages tab mounted and render as skeleton cards in the grid until their
  // answer arrives, instead of hiding the tab until the first page passes.
  const pendingHtmlPages = useMemo(() => {
    const prefix = currentDir === '' ? '' : `${currentDir}/`;
    return files.filter((file) => file.type !== 'dir'
      && isProjectHtmlFile(file)
      && file.name.startsWith(prefix)
      && !htmlPreviewStatus[file.name]);
  }, [files, currentDir, htmlPreviewStatus]);

  // Output directories only ever surface deliverable pages: non-HTML files
  // under them stay hidden, and a directory without any HTML beneath it is
  // hidden entirely.
  const { visibleFiles, visibleOutputDirs } = useMemo(
    () => buildArtifactOutputVisibility(displayFiles),
    [displayFiles],
  );

  // Keep the parent's create-target in sync with the folder being viewed, so
  // uploads / pastes / new sketches / dropped files land in the open folder
  // rather than the project root.
  useEffect(() => {
    onCurrentDirChange?.(currentDir);
  }, [currentDir, onCurrentDirChange]);

  useEffect(() => {
    onNavStateChange?.({
      kindFilter: navState?.kindFilter ?? new Set(),
      currentDir,
      page: 0,
      pageSize: 30,
    });
  }, [currentDir, navState?.kindFilter, onNavStateChange]);

  // Derive immediate subdirectories and files at the current directory level
  // from the flat files list. Files with names like "a/b/c.html" contribute
  // "a" as a directory when currentDir is '' and "b" when currentDir is "a".
  const { dirsAtCurrentDir, filesAtCurrentDir } = useMemo(() => {
    const prefix = currentDir === '' ? '' : `${currentDir}/`;
    const dirs = new Set<string>();
    const localFiles: ProjectFile[] = [];
    for (const f of visibleFiles) {
      if (!f.name.startsWith(prefix)) continue;
      const remainder = f.name.slice(prefix.length);
      const slashIdx = remainder.indexOf('/');
      if (slashIdx === -1) {
        localFiles.push(f);
      } else {
        dirs.add(remainder.slice(0, slashIdx));
        if (currentDir === '') localFiles.push(f);
      }
    }
    // Also surface persisted folders (including empty ones with no files under
    // them) as immediate children of the current directory.
    for (const folder of folders ?? []) {
      if (!folder.path.startsWith(prefix)) continue;
      const remainder = folder.path.slice(prefix.length);
      if (!remainder) continue; // the current directory itself
      const slashIdx = remainder.indexOf('/');
      const dir = slashIdx === -1 ? remainder : remainder.slice(0, slashIdx);
      const dirPath = currentDir === '' ? dir : `${currentDir}/${dir}`;
      if (isHiddenArtifactOutputDir(dirPath, visibleOutputDirs)) continue;
      dirs.add(dir);
    }
    return {
      dirsAtCurrentDir: [...dirs].sort((a, b) => a.localeCompare(b)),
      filesAtCurrentDir: localFiles,
    };
  }, [visibleFiles, folders, currentDir, visibleOutputDirs]);

  // Pages shown in the grid while some answers are still pending: passed
  // pages plus one skeleton slot per pending page, newest first, so cards
  // settle into place as the answers arrive.
  const htmlGridEntries = useMemo(() => {
    if (pendingHtmlPages.length === 0) return null;
    const shown = filesAtCurrentDir.filter((file) => fileSection(file) === 'html');
    const byName = new Map(shown.map((file) => [file.name, file]));
    for (const file of pendingHtmlPages) byName.set(file.name, file);
    return [...byName.values()].sort((a, b) => b.mtime - a.mtime);
  }, [filesAtCurrentDir, pendingHtmlPages]);

  // Group files at the current level into semantic sections, ordered by
  // SECTION_ORDER. Files within a section sort most-recently-modified first.
  const extraPageCount = currentDir ? 0 : liveArtifacts.length + (previewService ? 1 : 0);
  const sections = useMemo(() => {
    const grouped = new Map<FileSection, ProjectFile[]>();
    if (extraPageCount || pendingHtmlPages.length > 0) grouped.set('html', []);
    for (const f of filesAtCurrentDir) {
      const category = fileSection(f);
      const bucket = grouped.get(category) ?? [];
      bucket.push(f);
      grouped.set(category, bucket);
    }
    for (const bucket of grouped.values()) {
      bucket.sort((a, b) => b.mtime - a.mtime);
    }
    return SECTION_ORDER.filter((category) => grouped.has(category)).map(
      (category) => [category, grouped.get(category)!] as const,
    );
  }, [filesAtCurrentDir, extraPageCount, pendingHtmlPages.length]);

  // Active category tab (null = default). Declared before the reset effect
  // below that clears it on directory change.
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [subFilter, setSubFilter] = useState<FileSubtype | 'all'>('all');

  // Reset selection, renaming, and the picked tab when the user navigates
  // into or out of a directory — each level has its own set of groups.
  useEffect(() => {
    setSelected(new Set());
    setRenaming(null);
    setActiveTab(null);
    setSubFilter('all');
  }, [currentDir]);

  // Navigate up to the nearest ancestor that still exists when the current
  // directory disappears (e.g. after deleting the last file in a subfolder).
  // A directory "exists" if it has files under it OR is a persisted folder
  // (possibly empty) — otherwise navigating into an empty folder would bounce
  // straight back to the root.
  useEffect(() => {
    if (currentDir === '') return;
    const dirExists = (dir: string) =>
      !isHiddenArtifactOutputDir(dir, visibleOutputDirs) && (
        visibleFiles.some((f) => f.name.startsWith(`${dir}/`)) ||
        (folders ?? []).some((fo) => fo.path === dir || fo.path.startsWith(`${dir}/`))
      );
    if (dirExists(currentDir)) return;
    const parts = currentDir.split('/');
    for (let i = parts.length - 1; i > 0; i--) {
      const ancestor = parts.slice(0, i).join('/');
      if (dirExists(ancestor)) {
        setCurrentDir(ancestor);
        return;
      }
    }
    setCurrentDir('');
  }, [visibleFiles, folders, currentDir, visibleOutputDirs]);

  const pluginFolders = useMemo(() => {
    const candidates = currentDir ? [] : getPluginFolderCandidates(visibleFiles);
    return new Map(candidates.map((folder) => [folder.path, folder]));
  }, [currentDir, visibleFiles]);

  // Category tabs: the panel shows one group at a time behind a tab bar
  // instead of stacking every section into one long list. A tab exists only
  // when its group has content at the current level, so an empty category
  // simply has no tab.
  const availableTabs = useMemo(() => {
    // The count stays hidden while pages are still being checked: the final
    // total is only known once every pending page has an answer.
    const tabs: Array<{ id: string; label: string; count?: number }> = [];
    if (dirsAtCurrentDir.length > 0) {
      tabs.push({
        id: 'folders',
        label: t('designFiles.sectionFolders'),
        count: dirsAtCurrentDir.length,
      });
    }
    for (const [category, sectionFiles] of sections) {
      tabs.push({
        id: `cat:${category}`,
        label: sectionLabel(category, t),
        count: category === 'html' && pendingHtmlPages.length > 0
          ? undefined
          : sectionFiles.length + (category === 'html' ? extraPageCount : 0),
      });
    }
    return tabs;
  }, [extraPageCount, dirsAtCurrentDir, sections, pendingHtmlPages.length, t]);
  const resolvedTab = useMemo(() => {
    if (activeTab && availableTabs.some((tab) => tab.id === activeTab)) return activeTab;
    const pages = availableTabs.find((tab) => tab.id === 'cat:html');
    return (pages ?? availableTabs[0])?.id ?? null;
  }, [activeTab, availableTabs]);

  const subtypes = useMemo(() => {
    const section = resolvedTab === 'cat:image' ? 'image' : resolvedTab === 'cat:code' ? 'code' : null;
    if (!section) return [];
    const files = sections.find(([category]) => category === section)?.[1] ?? [];
    return fileSubtypeGroups(section, files);
  }, [resolvedTab, sections]);
  const selectedSubtype = subtypes.length > 1 ? subtypes.find(group => group.type === subFilter) : undefined;
  useEffect(() => {
    if (!selectedSubtype) setSubFilter('all');
  }, [selectedSubtype, currentDir]);

  function renderSubtypeFilters(category: FileSection, total: number) {
    if (subtypes.length < 2) return null;
    return (
      <div className="df-tabs" role="group" aria-label={sectionLabel(category, t)}>
        <FilterChip size="compact" aria-pressed={!selectedSubtype} onClick={() => setSubFilter('all')}>
          {t('designFiles.all')}<FilterChipCount>{total}</FilterChipCount>
        </FilterChip>
        {subtypes.map(({ type, files }) => (
          <FilterChip key={type} size="compact" aria-pressed={selectedSubtype?.type === type}
            onClick={() => setSubFilter(type)}>
            {subtypeLabel(type, t)}
            <FilterChipCount>{files.length}</FilterChipCount>
          </FilterChip>
        ))}
      </div>
    );
  }

  // Incremental grid rendering (see GRID_RENDER_BATCH). Only one card grid is
  // on screen at a time (one active tab), so a single revealed-count state
  // serves both the page-card grid and the image masonry. Environments
  // without IntersectionObserver (jsdom) render every entry at once, matching
  // the previous behavior.
  const canLazyRenderGrids = typeof IntersectionObserver !== 'undefined';
  const [gridRenderLimit, setGridRenderLimit] = useState(GRID_RENDER_BATCH);
  const gridScopeKey = `${currentDir}\u0000${resolvedTab ?? ''}\u0000${subFilter}`;
  const [gridScope, setGridScope] = useState(gridScopeKey);
  if (gridScope !== gridScopeKey) {
    // Adjust-during-render reset: navigating directories or switching tabs
    // must drop the revealed count back to the initial batch BEFORE the new
    // list paints, or one throwaway frame would render it at the old count.
    setGridScope(gridScopeKey);
    setGridRenderLimit(GRID_RENDER_BATCH);
  }
  const revealNextGridBatch = useCallback(() => {
    setGridRenderLimit((limit) => limit + GRID_RENDER_BATCH);
  }, []);
  const limitGridEntries = (sectionFiles: ProjectFile[]): ProjectFile[] =>
    canLazyRenderGrids ? sectionFiles.slice(0, gridRenderLimit) : sectionFiles;
  const renderGridSentinel = (sectionFiles: ProjectFile[]) =>
    canLazyRenderGrids && sectionFiles.length > gridRenderLimit ? (
      <GridRenderSentinel
        // Keyed by the revealed count so each batch re-observes from scratch:
        // a fresh observation always reports the current intersection state,
        // so a sentinel still inside the extended viewport after a batch
        // keeps revealing until it leaves it or the list is exhausted.
        key={`grid-sentinel:${gridRenderLimit}`}
        onReveal={revealNextGridBatch}
      />
    ) : null;

  // One pass over the full file list replaces renderDirRow's previous
  // per-directory `files.filter(...)`. The visible count is unchanged, but a
  // directory-heavy project now costs O(files + directories), not
  // O(files * directories), on every panel render.
  const descendantFileCountByDir = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of visibleFiles) {
      const parts = file.name.split('/');
      let dir = '';
      for (let index = 0; index < parts.length - 1; index += 1) {
        dir = dir ? `${dir}/${parts[index]}` : parts[index]!;
        counts.set(dir, (counts.get(dir) ?? 0) + 1);
      }
    }
    return counts;
  }, [visibleFiles]);

  // Persisted folders survive a task whose only files are hidden build
  // resources, so the empty-state gate has to look at what is actually shown.
  const hasVisibleFolder = useMemo(
    () => (folders ?? []).some((folder) => !isHiddenArtifactOutputDir(folder.path, visibleOutputDirs)),
    [folders, visibleOutputDirs],
  );

  // Prune selections that no longer exist in the current file list
  // (e.g. after a refresh or delete within the same project).
  // Cross-project leaks are handled by the parent remounting this
  // component via key={projectId}.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const names = new Set(files.map((f) => f.name));
      const next = new Set(prev);
      let changed = false;
      for (const n of next) {
        if (!names.has(n)) {
          next.delete(n);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [files]);

  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuPos]);

  useEffect(() => {
    const onClipboardPaste = (event: ClipboardEvent) => {
      if (shouldIgnoreClipboardFilePaste(event.target)) return;
      const pastedFiles = filesFromClipboardData(event.clipboardData);
      if (pastedFiles.length === 0) return;
      event.preventDefault();
      setDropReadError(null);
      onClearUploadError?.();
      onUploadFiles(pastedFiles);
    };
    window.addEventListener('paste', onClipboardPaste);
    return () => window.removeEventListener('paste', onClipboardPaste);
  }, [onClearUploadError, onUploadFiles]);

  function toggleSelect(name: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
  }

  function openMenuFor(name: string, el: HTMLElement) {
    if (mutationBlocked) return;
    const rect = el.closest('.df-row-menu')?.getBoundingClientRect();
    if (!rect) return;

    const viewportHeight = window.innerHeight;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;

    let top: number;
    if (spaceBelow >= MENU_ESTIMATED_HEIGHT + MENU_SAFE_PADDING) {
      top = rect.bottom + 4;
    } else if (spaceAbove >= MENU_ESTIMATED_HEIGHT + MENU_SAFE_PADDING) {
      top = rect.top - MENU_ESTIMATED_HEIGHT - 4;
    } else {
      top = Math.max(
        MENU_SAFE_PADDING,
        viewportHeight - MENU_ESTIMATED_HEIGHT - MENU_SAFE_PADDING,
      );
    }

    const left = Math.max(MENU_SAFE_PADDING, rect.right - 160);

    setMenuPos({ name, top, left });
  }

  async function copyLocalPath(fileName: string) {
    const localPath = files.find((file) => file.name === fileName)?.localPath;
    if (!localPath) return;
    const copied = await copyToClipboard(localPath);
    if (copied) {
      setCopiedLocalPath(fileName);
      window.setTimeout(() => {
        setCopiedLocalPath((current) => (current === fileName ? null : current));
      }, 1600);
    }
  }

  function startRename(name: string) {
    if (mutationBlocked) return;
    setMenuPos(null);
    setRenaming({ name, draft: designFileNameParts(name).baseName, saving: false });
  }

  async function commitRename(name: string, draft: string) {
    if (mutationBlocked) {
      setRenaming(null);
      return;
    }
    const { directory, baseName, extension } = designFileNameParts(name);
    const value = draft.trim();
    const nextBasename = extension && value !== baseName && value.toLowerCase().endsWith(extension.toLowerCase())
      ? value.slice(0, -extension.length).trimEnd()
      : value;
    if (!nextBasename || nextBasename === baseName) {
      setRenaming(null);
      return;
    }
    const nextName = `${directory}${nextBasename}${extension}`;
    setRenaming({ name, draft, saving: true });
    try {
      const renamed = await onRenameFile(name, nextName);
      if (!renamed) throw new Error('Rename failed');
      notifyToast({ message: t('feedback.renamed'), tone: 'success' });
      setSelected((prev) => {
        if (!prev.has(name)) return prev;
        const next = new Set(prev);
        next.delete(name);
        next.add(renamed.name);
        return next;
      });
      setRenaming(null);
    } catch (err) {
      notifyToast({ message: userFacingError(err, t, 'feedback.renameFailed', t('feedback.objectFile')), tone: 'error' });
      setRenaming({ name, draft, saving: false });
    }
  }

  function renderRenameInput(state: NonNullable<typeof renaming>) {
    return (
      <input
        autoFocus
        aria-label={t('common.rename')}
        className="df-rename-input"
        value={state.draft}
        disabled={state.saving}
        onChange={(e) => setRenaming({ ...state, draft: e.target.value })}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onBlur={(e) => {
          if (e.currentTarget.dataset.skipRenameCommit === '1') return;
          void commitRename(state.name, state.draft);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.dataset.skipRenameCommit = '1';
            void commitRename(state.name, state.draft);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.currentTarget.dataset.skipRenameCommit = '1';
            setRenaming(null);
          }
        }}
      />
    );
  }

  async function handleBatchDelete() {
    if (mutationBlocked) return;
    if (deleting) return;
    const fileList = [...selected];
    if (fileList.length === 0) return;
    setDeleting(true);
    try {
      await onDeleteFiles(fileList);
      // Don't clear `selected` here: confirm-cancel and all-fail paths
      // should leave the user's selection intact for retry. The
      // `useEffect` above prunes successfully-deleted names automatically
      // once `files` refreshes.
    } finally {
      setDeleting(false);
    }
  }

  function renderFileCheckbox(name: string, checked: boolean) {
    if (viewerOnly) return null;
    return (
      <button
        type="button"
        className="df-file-check"
        role="checkbox"
        aria-label={name}
        aria-checked={checked}
        disabled={mutationBlocked}
        onClick={() => toggleSelect(name)}
      >
        {checked && <Icon name="check" size={14} />}
      </button>
    );
  }

  function renderFileRow(f: ProjectFile, category: FileCategory) {
    const isSelected = selected.has(f.name);
    const isHovered = hover === f.name;
    const renameState = renaming?.name === f.name ? renaming : null;
    const { directory, baseName } = designFileNameParts(f.name);
    const displayName = currentDir ? baseName : `${directory}${baseName}`;
    return (
      <div
        key={f.name}
        data-testid={`design-file-row-${f.name}`}
        className="df-row df-file-row"
        onMouseEnter={() => setHover(f.name)}
        onMouseLeave={() => setHover((c) => (c === f.name ? null : c))}
      >
        {renderFileCheckbox(f.name, isSelected) ?? <span aria-hidden />}
        <span
          className="df-row-icon df-row-openable"
          data-kind={category}
          aria-hidden
          onClick={() => onOpenFile(f.name)}
        >
          {isCodeCategory(category) ? <FileSectionIcon section={category} /> : categoryGlyph(category)}
        </span>
        <div className="df-row-name-wrap">
          {renameState ? renderRenameInput(renameState) : (
            <button
              type="button"
              className="df-row-name-btn"
              onClick={() => onOpenFile(f.name)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenFile(f.name);
                }
              }}
            >
              <span className="df-row-name-wrap">
                <span
                  className="df-row-name"
                  title={currentDir === '' ? f.name : f.name.slice(currentDir.length + 1)}
                >
                  {displayName}
                </span>
                <span className="df-row-sub">{categoryLabel(category, t)}</span>
              </span>
            </button>
          )}
        </div>
        <span
          className="df-row-size df-row-openable"
          onClick={() => onOpenFile(f.name)}
        >
          {humanBytes(f.size)}
        </span>
        <span
          className="df-row-time df-row-openable"
          onClick={() => onOpenFile(f.name)}
        >
          {relativeTime(f.mtime, t)}
        </span>
        {viewerOnly ? (
          // Read-only viewer: the row menu (rename / delete / move) is a mutation
          // entry point, so render an inert placeholder that keeps row layout.
          <span className="df-row-menu df-row-menu-placeholder" aria-hidden />
        ) : (
          <span
            data-testid={`design-file-menu-${f.name}`}
            className="df-row-menu"
            style={isHovered ? { opacity: 1 } : undefined}
            role="button"
            tabIndex={0}
            aria-label={t('designFiles.rowMenu')}
            onClick={(e) => {
              e.stopPropagation();
              openMenuFor(f.name, e.target as HTMLElement);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                openMenuFor(f.name, e.currentTarget as HTMLElement);
              }
            }}
          >
            ⋯
          </span>
        )}
      </div>
    );
  }

  // HTML pages render as thumbnail cards (live page preview + meta strip)
  // instead of compact list rows — the #5517 reference card grid. The grid IS
  // the preview surface, so a single click on the thumb opens the page in a
  // workspace tab; the name button is the inline-rename entry point for
  // editors (read-only viewers open instead), and the ⋯ menu carries
  // open / rename / copy-path / download / delete.
  // A repository page served from the object cache or this task's existing
  // runner. It uses the exact same card anatomy and ordinary workspace viewer
  // as a task-directory page. The only difference is the Git badge;
  // repository entries deliberately expose no task-directory mutation
  // controls before the first edit materializes one.
  function renderGitContextPageCard(f: ProjectFile, category: FileCategory) {
    const { directory, baseName } = designFileNameParts(f.name);
    const displayName = currentDir ? baseName : `${directory}${baseName}`;
    const cardName = truncatePageCardName(displayName);
    const openLabel = `${t('designFiles.gitContext.open')} ${f.name}`;
    const openPage = () => onOpenFile(f.name);
    return (
      <div
        key={`git:${f.name}`}
        data-testid={`design-file-row-${f.name}`}
        data-source="git"
        className="df-card df-card--git-context"
      >
        <button
          type="button"
          className="df-card-thumb"
          onClick={openPage}
          title={openLabel}
          aria-label={openLabel}
        >
          <HtmlCardThumbnail
            projectId={projectId}
            file={f}
            requiresService={htmlPreviewStatus[f.name]?.ok === false}
            thumbnails={thumbnails}
            gitContext
          />
          <span className={gitContextStyles.badge} title={t('designFiles.gitContext.badge')}>
            <Icon name="fork" size={14} />
          </span>
        </button>
        <div className="df-page-card-meta">
          <div className="df-card-title-row">
            <button
              type="button"
              className="df-card-name-btn"
              title={openLabel}
              aria-label={displayName}
              onClick={(e) => {
                e.stopPropagation();
                openPage();
              }}
            >
              <span
                className="df-card-name"
                title={currentDir ? f.name.slice(currentDir.length + 1) : f.name}
              >
                {cardName}
              </span>
            </button>
          </div>
          <span className="df-card-sub">
            {previewCardLabel(f, category)} · {relativeTime(f.mtime, t)}
          </span>
        </div>
      </div>
    );
  }

  function renderPreviewCard(f: ProjectFile, category: 'html' | 'video' | 'sketch') {
    if (isGitContextFile(f)) return renderGitContextPageCard(f, category);
    const isSelected = selected.has(f.name);
    const renameState = renaming?.name === f.name ? renaming : null;
    const { directory, baseName } = designFileNameParts(f.name);
    const displayName = currentDir ? baseName : `${directory}${baseName}`;
    const cardName = truncatePageCardName(displayName);
    const openLabel = `${t('designFiles.previewOpen')} ${f.name}`;
    const menuOpen = menuPos?.name === f.name;
    return (
      <div
        key={f.name}
        data-testid={`design-file-row-${f.name}`}
        className={`df-card ${isSelected ? 'selected' : ''}`}
      >
        {renderFileCheckbox(f.name, isSelected)}
        <button
          type="button"
          className="df-card-thumb"
          onClick={() => onOpenFile(f.name)}
          title={openLabel}
          aria-label={openLabel}
        >
          {category === 'html' ? (
            <HtmlCardThumbnail projectId={projectId} file={f} thumbnails={thumbnails} requiresService={htmlPreviewStatus[f.name]?.ok === false} />
          ) : (
            <MediaThumbnail
              projectId={projectId}
              file={f}
              sketch={sketches ? sketches[f.name] ?? null : undefined}
            />
          )}
        </button>
        <div className="df-page-card-meta">
          <div className="df-card-title-row">
            {renameState ? renderRenameInput(renameState) : (
              <button
                type="button"
                className={`df-card-name-btn ${viewerOnly ? '' : 'is-renamable'}`}
                title={viewerOnly ? openLabel : t('common.rename')}
                aria-label={displayName}
                onClick={(e) => {
                  e.stopPropagation();
                  // Read-only viewers have no rename entry point, so the name
                  // stays a plain open target for them.
                  if (mutationBlocked) {
                    onOpenFile(f.name);
                    return;
                  }
                  startRename(f.name);
                }}
              >
                <span className="df-card-name" title={currentDir ? f.name.slice(currentDir.length + 1) : f.name}>{cardName}</span>
              </button>
            )}
            {viewerOnly ? null : (
              <div className={`df-card-menu-trigger ${toolbarStyles.toolbar} ${toolbarStyles.inlineActions}`}>
                <button
                  type="button"
                  data-testid={`design-file-menu-${f.name}`}
                  className={`df-row-menu viewer-action viewer-action-icon${menuOpen ? ' active' : ''}`}
                  aria-label={t('designFiles.rowMenu')}
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    openMenuFor(f.name, e.currentTarget);
                  }}
                >
                  <Icon name="more-circle" size={16} />
                </button>
              </div>
            )}
          </div>
          <span className="df-card-sub">
            {previewCardLabel(f, category)} · {relativeTime(f.mtime, t)}
          </span>
        </div>
      </div>
    );
  }

  function renderLivePageCard(artifact: LiveArtifactWorkspaceEntry) {
    const title = t('designFiles.livePageName', { title: artifact.title });
    const url = liveArtifactPreviewUrl(projectId, artifact.artifactId, 'rendered', workspaceContext);
    return (
      <div key={artifact.tabId} className="df-card" data-testid={`design-file-row-${artifact.tabId}`}>
        <button
          type="button"
          className="df-card-thumb"
          aria-label={title}
          title={title}
          onClick={() => onOpenLiveArtifact(artifact.tabId)}
        >
          <LivePageThumbnail url={appendResourceQuery(url, `v=${encodeURIComponent(artifact.updatedAt)}`)} />
        </button>
        <div className="df-page-card-meta">
          <div className="df-card-title-row">
            <span className="df-card-name" title={title}>{title}</span>
          </div>
          <span className="df-card-sub">{relativeTime(Date.parse(artifact.updatedAt), t)}</span>
        </div>
      </div>
    );
  }

  function renderPendingPageCard(f: ProjectFile) {
    return (
      <div
        key={f.name}
        className="df-card df-card--pending"
        data-testid={`design-file-skeleton-${f.name}`}
        aria-hidden="true"
      >
        <div className="df-card-thumb">
          <span className="df-image-skeleton" />
        </div>
        <div className="df-page-card-meta">
          <div className="df-card-title-row">
            <span className="df-card-skeleton-line df-card-skeleton-line--name" />
          </div>
          <span className="df-card-skeleton-line df-card-skeleton-line--sub" />
        </div>
      </div>
    );
  }

  function renderPreviewServiceCard(service: PreviewServiceCardState) {
    const url = service.url;
    const title = t('designFiles.previewServiceTitle');
    const openLabel = url ? `${t('designFiles.previewOpen')} ${url}` : title;
    const coverUrl = localProjectCoverUrl(projectId);
    const fallback = projectFallbackVisual(projectId, projectName || title);
    const cover = (
      <ImageProjectCover
        key={coverUrl}
        src={coverUrl}
        imgClassName="df-preview-service-cover"
        glyphClassName="df-preview-service-fallback"
        glyphStyle={fallback.style}
        initial={fallback.initial}
        diagnostic={title}
      />
    );
    // While the service runs, the cover position shimmers until the live
    // frame has loaded; the project cover only stands in for a stopped
    // service or a frame that failed to load. A start or restart remounts
    // the frame, so the card reloads itself.
    const thumb = url ? (
      <PreviewServiceFrame
        key={`${service.instanceKey}|${url}`}
        url={url}
        onReady={() => onPreviewServiceFrameReady?.(service.instanceKey)}
        fallback={cover}
      />
    ) : htmlPreviewStatus['index.html']?.ok === false && displayFiles.some(f => f.name === 'index.html' && !isGitContextFile(f))
      ? <StoppedServiceCover thumbnails={thumbnails} fallback={cover} />
      : cover;
    return (
      <div className="df-card df-card--preview-service" data-testid="design-files-preview-service-card">
        {url ? (
          <button
            type="button"
            className="df-card-thumb"
            onClick={() => {
              onOpenPreviewService?.(url);
              onCapturePreviewCover?.();
            }}
            title={openLabel}
            aria-label={openLabel}
          >
            {thumb}
          </button>
        ) : (
          <div className="df-card-thumb" data-preview-service-state="stopped">
            {thumb}
          </div>
        )}
        <div className="df-page-card-meta">
          <div className="df-card-title-row">
            <span className="df-card-name">{title}</span>
          </div>
          <span className="df-card-sub" title={url ?? undefined}>
            {url ?? t('designFiles.previewServiceStopped')}
          </span>
        </div>
      </div>
    );
  }

  function renderImageCard(f: ProjectFile) {
    const isSelected = selected.has(f.name);
    const menuOpen = menuPos?.name === f.name;
    const { baseName, extension } = designFileNameParts(f.name);
    const renameState = renaming?.name === f.name ? renaming : null;
    const openLabel = `${t('designFiles.previewOpen')} ${f.name}`;
    const src = appendResourceQuery(
      projectRawUrl(projectId, f.name, workspaceContext),
      `v=${Math.round(f.mtime)}`,
    );
    return (
      <div
        key={f.name}
        data-testid={`design-file-row-${f.name}`}
        className={`df-card df-card--image ${imageStyles.card} ${isSelected ? 'selected' : ''}`}
        data-menu-open={menuOpen}
        data-renaming={Boolean(renameState)}
      >
        {renderFileCheckbox(f.name, isSelected)}
        <DesignFileImageThumb
          src={src}
          title={openLabel}
          onOpen={() => onOpenFile(f.name)}
        />
        <div className={imageStyles.overlay} data-testid="design-image-overlay">
          {renameState ? renderRenameInput(renameState) : (
            <span className={imageStyles.filename} aria-hidden="true">
              <span className={imageStyles.stem}>{baseName}</span>
              <span>{extension}</span>
            </span>
          )}
          {!viewerOnly && !renameState && (
            <button
              type="button"
              data-testid={`design-file-menu-${f.name}`}
              className={`df-row-menu ${imageStyles.menu}`}
              aria-label={t('designFiles.rowMenu')}
              aria-expanded={menuOpen}
              disabled={mutationBlocked}
              onClick={(e) => {
                e.stopPropagation();
                openMenuFor(f.name, e.currentTarget);
              }}
            >
              <Icon name="more-circle" size={16} />
            </button>
          )}
        </div>
      </div>
    );
  }

  function renderPluginFolder(folder: PluginFolderCandidate) {
    const actionBusy = activePluginActionPaths.has(folder.path);
    return (
      <div
        key={folder.path}
        className="df-row df-row-plugin-folder"
        data-testid={`design-plugin-folder-${folder.path}`}
      >
        <button
          type="button"
          className="df-row-folder-main"
          aria-label={folder.path}
          onClick={() => setCurrentDir(folder.path)}
        >
          <span className="df-row-icon" data-kind="folder" aria-hidden>
            <Icon name="folder" size={14} />
          </span>
          <span className="df-row-name-wrap">
            <span className="df-row-name">{folder.path}</span>
            <span className="df-row-sub">
              {t('designFiles.folderCount', { n: folder.fileCount })}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="df-plugin-install"
          onClick={() => onOpenFile(folder.manifestPath)}
        >
          open-design.json
        </button>
        {onPluginFolderAgentAction ? (
          <div className="df-plugin-actions">
            {PLUGIN_ACTIONS.map(([action, label]) => {
              const sending = action === 'install'
                ? installingFolder === folder.path
                : sharingFolder === `${action}:${folder.path}`;
              return (
                <button
                  key={action}
                  type="button"
                  className="df-plugin-install"
                  data-testid={`design-plugin-folder-${action}-${folder.path}`}
                  disabled={mutationBlocked || actionBusy || installingFolder !== null || sharingFolder !== null}
                  onClick={() => void handlePluginFolderAgentAction(folder.path, action)}
                >
                  {t(sending ? 'designFiles.pluginSending' : label)}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  }

  function renderDirRow(dirName: string) {
    const fullPath = currentDir === '' ? dirName : `${currentDir}/${dirName}`;
    const count = descendantFileCountByDir.get(fullPath) ?? 0;
    return (
      <div key={`dir:${fullPath}`} className="df-row df-dir-row" onClick={() => setCurrentDir(fullPath)}>
        <span aria-hidden />
        <span className="df-row-icon" data-kind="folder" aria-hidden>
          <Icon name="folder" size={14} />
        </span>
        <div className="df-row-name-wrap">
          <button type="button" className="df-row-name-btn" onClick={() => setCurrentDir(fullPath)}>
            <span className="df-row-name-wrap">
              <span className="df-row-name" title={dirName}>{dirName}</span>
              <span className="df-row-sub">{t('designFiles.folderCount', { n: count })}</span>
            </span>
          </button>
        </div>
        <span className="df-row-size" />
        <span className="df-row-time" />
        <span className="df-row-menu df-row-menu-placeholder" aria-hidden />
      </div>
    );
  }

  async function handleBatchDownload() {
    const fileList = [...selected];
    if (fileList.length === 0) return;
    try {
      const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}/archive/batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(workspaceContext
            ? workspaceProjectHeaders(workspaceContext)
            : {}),
        },
        body: JSON.stringify({ files: fileList }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        throw new Error(err?.message || `request failed (${resp.status})`);
      }
      const blob = await resp.blob();
      const header = resp.headers.get('content-disposition') || '';
      const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
      let filename = 'project.zip';
      if (star && star[1]) {
        try {
          filename = decodeURIComponent(star[1]);
        } catch {
          filename = star[1];
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      console.warn('[batchDownload] failed:', err);
    }
  }

  async function handleDrop(ev: React.DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    // Read-only viewer of a shared project: dropping files is a mutation, so
    // ignore the drop entirely (the drag affordance is also suppressed below).
    if (mutationBlocked) return;
    setDropReadError(null);
    try {
      const dropped = await filesFromDataTransfer(ev.dataTransfer);
      if (dropped.length > 0) onUploadFiles(dropped);
    } catch (error) {
      if (!isFileSystemReadError(error)) throw error;
      setDropReadError(FILE_SYSTEM_READ_ERROR_MESSAGE);
    }
  }

  async function handlePluginFolderAgentAction(
    relativePath: string,
    action: PluginFolderAgentAction,
  ) {
    if (mutationBlocked || !onPluginFolderAgentAction || installingFolder || sharingFolder) return;
    setInstallNotice(null);
    if (action === 'install') {
      setInstallingFolder(relativePath);
    } else {
      setSharingFolder(`${action}:${relativePath}`);
    }
    try {
      const outcome = await onPluginFolderAgentAction(relativePath, action);
      const url = outcome && typeof outcome === 'object' && typeof outcome.url === 'string'
        ? outcome.url
        : '';
      const message = outcome && typeof outcome === 'object' && typeof outcome.message === 'string'
        ? outcome.message
        : '';
      if (message || url) setInstallNotice(buildActionNotice(message || url, url));
    } catch (err) {
      setInstallNotice({ message: userFacingError(err, t, 'feedback.installFailed') });
    } finally {
      setInstallingFolder(null);
      setSharingFolder(null);
    }
  }

  const fileActions = viewerOnly ? null : (
    <div className="df-actions">
      {onCreateDesignSystemFromProject || onDuplicateProject ? (
        <div className={`${toolbarStyles.toolbar} ${toolbarStyles.inlineActions}`}>
          <FileViewerActionBar moreLabel={t('designFiles.projectMenu')} groups={[[
            ...(onCreateDesignSystemFromProject ? [{
              id: 'create-design-system',
              label: t('designFiles.createDesignSystemFromProject'),
              disabled: createDesignSystemFromProjectBusy,
              icon: <Icon name={createDesignSystemFromProjectBusy ? 'spinner' : 'blocks'} size={16} />,
              onSelect: () => {
                trackFileManagerClick(analytics.track, {
                  page_name: 'file_manager',
                  area: 'file_manager',
                  element: 'create_design_system_from_project',
                });
                onCreateDesignSystemFromProject();
              },
            }] : []),
            ...(onDuplicateProject ? [{
              id: 'duplicate-project',
              label: t('designFiles.duplicateProject'),
              disabled: duplicateProjectBusy,
              icon: <Icon name={duplicateProjectBusy ? 'spinner' : 'copy'} size={16} />,
              onSelect: () => {
                trackFileManagerClick(analytics.track, {
                  page_name: 'file_manager',
                  area: 'file_manager',
                  element: 'duplicate_project',
                });
                onDuplicateProject();
              },
            }] : []),
          ]]} />
        </div>
      ) : null}
    </div>
  );

  const breadcrumbs = (
    <nav className="df-breadcrumbs" aria-label={t('designFiles.crumbs')}>
      {currentDir === '' ? (
        <span className="df-breadcrumb-current">
          {rootDirName ?? t('designFiles.crumbs')}
        </span>
      ) : (
        <button
          type="button"
          className="df-breadcrumb-btn"
          onClick={() => setCurrentDir('')}
        >
          {rootDirName ?? t('designFiles.crumbs')}
        </button>
      )}
      {currentDir.split('/').filter(Boolean).map((segment, idx, parts) => {
        const path = parts.slice(0, idx + 1).join('/');
        const isLast = idx === parts.length - 1;
        return (
          <span key={path} className="df-breadcrumb-segment">
            <span className="df-breadcrumb-sep" aria-hidden>/</span>
            {isLast ? (
              <span className="df-breadcrumb-current">{segment}</span>
            ) : (
              <button
                type="button"
                className="df-breadcrumb-btn"
                onClick={() => setCurrentDir(path)}
              >
                {segment}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );

  const visibleUploadError = uploadError ?? dropReadError;
  const hasSelection = selected.size > 0;

  return (
    <div className={`df-panel ${hasSelection ? 'has-selection' : ''}`}>
      {reloading ? (
        <div className="df-reloading-overlay" data-testid="design-files-reloading">
          <span className="loading-spinner">
            <Icon name="spinner" size={16} />
            <span className="loading-spinner-label">{t('common.loading')}</span>
          </span>
        </div>
      ) : null}
      <div className="df-main">
        {pagePreview.pending && (
          <div role="status" className={previewStyles.banner}>
            <Icon name="spinner" size={16} />
            <span>{t('designFiles.startingPreview', { file: pagePreview.pending })}</span>
          </div>
        )}
        {pagePreview.failed && (
          <div role="alert" className={`${previewStyles.banner} ${previewStyles.error}`} data-testid="html-preview-error">
            <span title={pagePreview.failed}>{t('designFiles.previewStartFailed', { file: pagePreview.failed })}</span>
            <Button className={previewStyles.retry} variant="ghost" onClick={pagePreview.retry}>{t('preview.retry')}</Button>
          </div>
        )}
        {!draggingFiles?<div className="df-topbar">
          <div className="df-topbar-left">{breadcrumbs}</div>
          <div className="df-topbar-right">{fileActions}</div>
        </div>:null}
        <div
          className="df-body"
          onDragEnter={(ev) => {
            ev.preventDefault();
            if (mutationBlocked) return; // no upload affordance while mutation authority is pending
            dragDepthRef.current += 1;
            setDraggingFiles(true);
          }}
          onDragOver={(ev) => {
            ev.preventDefault();
            ev.dataTransfer.dropEffect = 'copy';
          }}
          onDragLeave={(ev) => {
            if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
              dragDepthRef.current = 0;
              setDraggingFiles(false);
              return;
            }
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
            if (dragDepthRef.current === 0) setDraggingFiles(false);
          }}
          onDrop={handleDrop}
        >
          {visibleUploadError ? (
            <div className="df-upload-banner" data-testid="upload-error-banner">
              <span>{visibleUploadError}</span>
              {onClearUploadError || dropReadError ? (
                <button
                  type="button"
                  data-testid="upload-error-dismiss"
                  onClick={() => {
                    setDropReadError(null);
                    onClearUploadError?.();
                  }}
                >
                  Dismiss
                </button>
              ) : null}
            </div>
          ) : null}
          {hasSelection ? (
            <div className="df-batch-bar" data-testid="design-files-batch-bar">
              <span className="df-batch-count">
                {t('designFiles.selectedCount', { n: selected.size })}
              </span>
              <div className={batchStyles.actions}>
                {libraryCapture.available ? (
                  <Button variant="ghost" disabled={libraryCapture.importing} onClick={() => void libraryCapture.importTaskFiles(projectId, [...selected])}>
                    <Icon name="link" size={16} />
                    <span>{t('workspaceLibrary.saveToLibrary')}</span>
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  onClick={() => {
                    trackFileManagerClick(analytics.track, {
                      page_name: 'file_manager',
                      area: 'file_manager',
                      element: 'download_as_zip',
                    });
                    void handleBatchDownload();
                  }}
                  title={t('designFiles.downloadSelected', { n: selected.size })}
                >
                  <Icon name="download" size={16} />
                  <span>{t('designFiles.download')}</span>
                </Button>
                {viewerOnly ? null : (
                  <Button
                    variant="ghost"
                    data-testid="design-files-batch-delete"
                    disabled={deleting}
                    onClick={() => void handleBatchDelete()}
                    title={t('designFiles.deleteSelected', { n: selected.size })}
                  >
                    <Icon name="trash" size={16} />
                    <span>{t('designFiles.delete')}</span>
                  </Button>
                )}
                <Button variant="ghost" onClick={clearSelection}>
                  <Icon name="close" size={16} />
                  <span>{t('designFiles.clearSelection')}</span>
                </Button>
              </div>
            </div>
          ) : null}
          {visibleFiles.length === 0 && liveArtifacts.length === 0 && !hasVisibleFolder && !previewService && !htmlPreviewPending ? (
            downloadPending ? (
              // A shared project whose local mirror has not caught up yet
              // reads as EXACTLY the same zero-files result as a genuinely
              // empty project (this list is a plain local-disk read — see
              // `downloadPending`'s doc comment). Without this branch the two
              // are indistinguishable and the CTAs below (which create NEW
              // content) actively mislead a viewer whose project is about to
              // have real files. Swap them for a syncing notice instead.
              <div className="df-empty df-empty-syncing" data-testid="design-files-syncing">
                <div className="df-empty-pill">
                  <FileSyncBadge state="downloading" size={20} />
                  <span className="df-empty-title">
                    {t('designFiles.syncing')}
                  </span>
                </div>
              </div>
            ) : (
              <div className="df-empty" data-testid="design-files-empty">
                <div className="df-empty-pill">
                  <span className="df-empty-title">
                    {t('designFiles.empty')}
                  </span>
                  {/* Keep starter actions discoverable in shared read-only
                      projects, but disable every project mutation in place. */}
                  <div className="df-empty-actions">
                    <button
                      type="button"
                      className="df-empty-cta df-empty-cta-primary"
                      data-testid="design-files-empty-new-sketch"
                      disabled={mutationBlocked}
                      onClick={onNewSketch}
                      title={mutationBlocked
                        ? t('fileViewer.readonlySharedNoExport')
                        : t('designFiles.newSketch')}
                    >
                      <Icon name="pencil" size={14} />
                      <span>{t('designFiles.newSketch')}</span>
                    </button>
                    {/* `onPaste` is a historical prop name — the action creates
                        a new blank Markdown document. */}
                    <button
                      type="button"
                      className="df-empty-cta df-empty-cta-doc"
                      data-testid="design-files-empty-new-document"
                      disabled={mutationBlocked}
                      onClick={onPaste}
                      title={mutationBlocked
                        ? t('fileViewer.readonlySharedNoExport')
                        : t('designFiles.newDocumentTitle')}
                    >
                      <Icon name="file" size={14} />
                      <span>{t('designFiles.newDocument')}</span>
                    </button>
                    <button
                      type="button"
                      className="df-empty-cta df-empty-cta-upload"
                      data-testid="design-files-upload-trigger"
                      disabled={mutationBlocked}
                      onClick={onUpload}
                      title={mutationBlocked
                        ? t('fileViewer.readonlySharedNoExport')
                        : t('designFiles.upload.title')}
                    >
                      <Icon name="upload" size={14} />
                      <span>{t('designFiles.upload.label')}</span>
                    </button>
                    {onOpenBrowser ? (
                      <button
                        type="button"
                        className="df-empty-cta df-empty-cta-secondary"
                        data-testid="design-files-empty-open-browser"
                        onClick={onOpenBrowser}
                        aria-label={t('workspace.newBrowserDescription')}
                        title={t('workspace.newBrowserDescription')}
                      >
                        <Icon name="globe" size={14} />
                        <span>{t('workspace.newBrowser')}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            )
          ) : (
            <>
              {availableTabs.length > 0 ? (
                <div className="df-tabs" role="tablist" data-testid="design-files-tabs">
                  {availableTabs.map((tab) => (
                    <FilterChip selected={resolvedTab === tab.id}
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={resolvedTab === tab.id}
                      className={`df-tab ${resolvedTab === tab.id ? 'active' : ''}`}
                      data-testid={`design-files-tab-${tab.id}`}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      {tab.label}
                      {tab.count !== undefined ? <FilterChipCount>{tab.count}</FilterChipCount> : null}
                    </FilterChip>
                  ))}
                </div>
              ) : null}
              {resolvedTab === 'folders' ? (
                <div className="df-section" key="folders">
                  {installNotice ? (
                    <div className="df-inline-notice" role="status">
                      <ActionNoticeView notice={installNotice} />
                    </div>
                  ) : null}
                  {dirsAtCurrentDir.map((dir) => {
                    const folder = pluginFolders.get(dir);
                    return folder && !hiddenPluginActionPaths.has(folder.path)
                      ? renderPluginFolder(folder)
                      : renderDirRow(dir);
                  })}
                </div>
              ) : null}
              {sections.map(([category, sectionFiles]) =>
                resolvedTab === `cat:${category}` ? (
                  <div className="df-section" key={`cat:${category}`}>
                    {renderSubtypeFilters(category, sectionFiles.length)}
                    {category === 'html' || category === 'sketch' || category === 'video' ? (
                      <div className="df-card-grid">
                        {category === 'html' && !currentDir && previewService ? renderPreviewServiceCard(previewService) : null}
                        {category === 'html' && !currentDir && liveArtifacts.map(renderLivePageCard)}
                        {limitGridEntries(htmlGridEntries ?? sectionFiles).map((f) =>
                          category === 'html' && !htmlPreviewStatus[f.name]
                            ? renderPendingPageCard(f)
                            : renderPreviewCard(f, category),
                        )}
                        {renderGridSentinel(htmlGridEntries ?? sectionFiles)}
                      </div>
                    ) : category === 'image' ? (
                      <div className="df-image-masonry" data-testid="design-files-image-masonry">
                        {limitGridEntries(selectedSubtype?.files ?? sectionFiles).map(renderImageCard)}
                        {renderGridSentinel(selectedSubtype?.files ?? sectionFiles)}
                      </div>
                    ) : (
                      (selectedSubtype?.files ?? sectionFiles).map((f) => renderFileRow(f, fileCategory(f)))
                    )}
                  </div>
                ) : null,
              )}
            </>
          )}
          {/* #5517 drops the always-on footer drop-hint strip — drag & drop
              still works through the df-drop-overlay below. */}
        </div>
        {draggingFiles ? (
          <div className="df-drop-overlay" aria-hidden>
            <div className="df-drop-overlay-card">
              <Icon name="upload" size={22} />
              <span className="label">{t('designFiles.dropTitle')}</span>
              <span className="desc">{t('designFiles.dropDesc')}</span>
            </div>
          </div>
        ) : null}
      </div>
      {libraryCapture.dialog}
      {menuPos ? (
        <div
          data-testid="design-file-menu-popover"
          className="df-row-popover"
          style={{ top: menuPos.top, left: menuPos.left }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const name = menuPos.name;
              setMenuPos(null);
              onOpenFile(name);
            }}
          >
            {t('designFiles.openInTab')}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              startRename(menuPos.name);
            }}
          >
            {t('common.rename')}
          </button>
          <button
            type="button"
            disabled={!files.some((file) => file.name === menuPos.name && file.localPath)}
            onClick={(e) => {
              e.stopPropagation();
              const name = menuPos.name;
              setMenuPos(null);
              void copyLocalPath(name);
            }}
          >
            {copiedLocalPath === menuPos.name
              ? t('designFiles.copiedLocalPath')
              : t('designFiles.copyLocalPath')}
          </button>
          {libraryCapture.available ? (
            <button type="button" disabled={libraryCapture.importing} onClick={() => {
              const name = menuPos.name;
              setMenuPos(null);
              void libraryCapture.importTaskFiles(projectId, [name]);
            }}>
              {t('workspaceLibrary.saveToLibrary')}
            </button>
          ) : null}
          <a
            href={projectFileUrl(projectId, menuPos.name, workspaceContext)}
            download={menuPos.name}
            style={{ textDecoration: 'none' }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenuPos(null);
              }}
            >
              {t('designFiles.download')}
            </button>
          </a>
          <button
            type="button"
            data-testid={`design-file-delete-${menuPos.name}`}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              const name = menuPos.name;
              setMenuPos(null);
              onDeleteFile(name);
            }}
          >
            {t('designFiles.delete')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Invisible end-of-grid marker that reveals the next render batch when it
// nears the viewport. Deliberately renders no visible UI — no button, no
// loading copy — so an incrementally rendered grid reads exactly like a fully
// rendered one. The 1200px bottom rootMargin reveals the next batch well
// before the user reaches the end of the rendered cards.
function GridRenderSentinel({ onReveal }: { onReveal: () => void }) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = sentinelRef.current;
    // The parent only renders the sentinel when IntersectionObserver exists
    // (environments without it fall back to rendering the full grid), so this
    // guard is for safety, not a jsdom fallback path.
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            onReveal();
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '0px 0px 1200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [onReveal]);

  return (
    <div
      ref={sentinelRef}
      data-testid="design-files-grid-sentinel"
      aria-hidden
      // Spans the card grid's full row (gridColumn) and avoids splitting
      // across masonry columns (breakInside) while staying visually absent.
      style={{
        gridColumn: '1 / -1',
        breakInside: 'avoid',
        blockSize: 1,
        margin: 0,
        padding: 0,
        border: 0,
      }}
    />
  );
}

// Pages are laid out at a desktop-ish width and scaled down to the card, so
// the thumbnail reads as a zoomed-out page preview instead of the page's
// narrow mobile layout cropped to the card's top-left corner.
const PAGE_THUMB_LAYOUT_WIDTH = 1200;
// Matches the card thumb's 16/9 aspect-ratio box.
const PAGE_THUMB_LAYOUT_HEIGHT = Math.round(PAGE_THUMB_LAYOUT_WIDTH * (9 / 16));

// Keep the ordinary and compiled HTML path URL-loaded. Only service-dependent
// pages need a task-isolated origin and a content check before becoming visible.
function HtmlCardThumbnail({
  projectId,
  file,
  requiresService,
  thumbnails,
  gitContext = false,
}: {
  projectId: string;
  file: ProjectFile;
  requiresService: boolean;
  thumbnails: ServiceThumbnails;
  /** Render the task's Git repository-context bytes instead of task files. */
  gitContext?: boolean;
}) {
  const { workspaceContext } = useProjectCollabContext();
  const url = gitContext
    ? (projectGitContextRawUrl(projectId, file.name, workspaceContext) ?? '')
    : projectFileUrl(projectId, file.name, workspaceContext);
  const { hostRef, scale } = usePageThumbnailScale();
  const src = !requiresService && url
    ? appendResourceQuery(
        url,
        `v=${Math.round(file.mtime)}&odPreviewBridge=base`,
      )
    : undefined;
  // The cover shimmers like an image thumbnail until the iframe has loaded;
  // the answer is keyed by src so a rebuilt page (new mtime) waits again.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const waiting = Boolean(src) && loadedSrc !== src;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLoadedSrc(src ?? null), HTML_COVER_SKELETON_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waiting, src]);

  if (requiresService) {
    return (
      <div ref={hostRef} className="df-thumb-scale-host">
        <ServicePageThumbnail
          key={`${url}:${file.mtime}`}
          projectId={projectId}
          file={file.name}
          enabled={!gitContext}
          thumbnails={thumbnails}
          hostRef={hostRef}
          width={PAGE_THUMB_LAYOUT_WIDTH}
          height={PAGE_THUMB_LAYOUT_HEIGHT}
          scale={scale}
        />
      </div>
    );
  }
  return (
    <div ref={hostRef} className="df-thumb-scale-host">
      <iframe
        className="df-html-card-frame"
        data-ready={waiting ? undefined : 'true'}
        title={file.name}
        src={src}
        sandbox="allow-scripts allow-downloads"
        loading="lazy"
        onLoad={() => setLoadedSrc(src ?? null)}
        style={{
          width: PAGE_THUMB_LAYOUT_WIDTH,
          height: PAGE_THUMB_LAYOUT_HEIGHT,
          ...(scale
            ? {
                transform: `scale(${scale})`,
                transformOrigin: '0 0',
              }
            : {}),
        }}
      />
      {waiting ? <span className="df-image-skeleton" aria-hidden /> : null}
    </div>
  );
}

function MediaThumbnail({ projectId, file, sketch }: {
  projectId: string;
  file: ProjectFile;
  sketch?: SketchPreviewSource | null;
}) {
  const { workspaceContext } = useProjectCollabContext();
  const hostRef = useRef<HTMLDivElement>(null);
  const visible = useThumbnailVisibility(hostRef);
  const [failedUrl, setFailedUrl] = useState<string>();
  const videoUrl = file.kind === 'video'
    ? appendResourceQuery(projectFileUrl(projectId, file.name, workspaceContext), `v=${Math.round(file.mtime)}`)
    : null;
  return (
    <div ref={hostRef} className="df-thumb-scale-host" aria-hidden>
      {visible && (videoUrl ? (
        <>
          {failedUrl !== videoUrl && (
            <video
              className={mediaStyles.video}
              src={`${videoUrl}#t=0.1`}
              muted
              playsInline
              preload="metadata"
              onError={() => setFailedUrl(videoUrl)}
            />
          )}
          <span className={mediaStyles.play}><Icon name="play" size={18} /></span>
        </>
      ) : (
        <SketchPreview projectId={projectId} file={file} workspaceContext={workspaceContext} source={sketch} />
      ))}
    </div>
  );
}

function usePageThumbnailScale() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number | null>(null);

  // Track the host width before paint so the iframe's first rendered viewport
  // is the fixed desktop layout, then only its outer transform follows the
  // card. This prevents responsive decks from fitting once to the card-sized
  // iframe and then being scaled a second time after ResizeObserver runs.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const update = () => {
      const width = host.clientWidth;
      if (width > 0) setScale(width / PAGE_THUMB_LAYOUT_WIDTH);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  return { hostRef, scale };
}

function LivePageThumbnail({ url }: { url: string }) {
  const { hostRef, scale } = usePageThumbnailScale();
  return (
    <div ref={hostRef} className="df-thumb-scale-host" aria-hidden>
      <iframe
        src={url}
        title=""
        loading="lazy"
        sandbox="allow-scripts"
        tabIndex={-1}
        style={{
          width: PAGE_THUMB_LAYOUT_WIDTH,
          height: PAGE_THUMB_LAYOUT_HEIGHT,
          transform: scale ? `scale(${scale})` : undefined,
          transformOrigin: '0 0',
        }}
      />
    </div>
  );
}

/**
 * Live frame of the running preview service. The cover underneath stays
 * visible until the frame reports its first load, and a frame that cannot
 * load is dropped so the cover keeps standing in for it.
 */
function PreviewServiceFrame({
  url,
  onReady,
  fallback,
}: {
  url: string;
  onReady?: () => void;
  /** Shown in the cover position when the frame fails to load. */
  fallback?: ReactNode;
}) {
  const { hostRef, scale } = usePageThumbnailScale();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <>{fallback ?? null}</>;
  return (
    <div ref={hostRef} className="df-thumb-scale-host" aria-hidden>
      <iframe
        className="df-preview-service-frame"
        data-ready={ready ? 'true' : undefined}
        src={url}
        title=""
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        referrerPolicy="no-referrer"
        tabIndex={-1}
        style={{
          width: PAGE_THUMB_LAYOUT_WIDTH,
          height: PAGE_THUMB_LAYOUT_HEIGHT,
          transform: scale ? `scale(${scale})` : undefined,
          transformOrigin: '0 0',
        }}
        onLoad={() => {
          setReady(true);
          // The page really rendered, which is the moment a fresh cover is
          // worth capturing for this service instance.
          onReady?.();
        }}
        // React only attaches a direct `error` listener to img/link, and a
        // non-bubbling iframe `error` never reaches the bubble-phase handler,
        // so the capture-phase handler is the one that actually fires.
        onErrorCapture={() => setFailed(true)}
      />
      {ready ? null : <span className="df-image-skeleton" aria-hidden />}
    </div>
  );
}

function fileExtensionLabel(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toUpperCase();
}

function categoryGlyph(category: FileCategory): string {
  if (category === 'json') return '{}';
  if (category === 'stylesheet') return '#';
  return kindGlyph(category);
}

function filesFromClipboardData(clipboardData: DataTransfer | null): File[] {
  const files = Array.from(clipboardData?.files ?? []);
  if (files.length > 0) return files.map(normalizePastedFile);
  const items = Array.from(clipboardData?.items ?? []);
  return items
    .filter((item) => item.kind === 'file')
    .flatMap((item) => {
      const file = item.getAsFile();
      return file ? [normalizePastedFile(file)] : [];
    });
}

function normalizePastedFile(file: File): File {
  if (file.name.trim()) return file;
  const extension = extensionForMimeType(file.type);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return new File([file], `pasted-${stamp}${extension}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

function extensionForMimeType(mimeType: string): string {
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/jpeg') return '.jpg';
  if (mimeType === 'image/gif') return '.gif';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/svg+xml') return '.svg';
  if (mimeType === 'text/html') return '.html';
  if (mimeType === 'text/plain') return '.txt';
  return '';
}

function shouldIgnoreClipboardFilePaste(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[contenteditable="true"]')) return true;
  const tagName = target.tagName.toLowerCase();
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select';
}

async function filesFromDataTransfer(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const fallbackFiles = Array.from(dataTransfer.files ?? []);
  if (items.length === 0) return fallbackFiles;

  const results = await Promise.allSettled(items.map(filesFromDataTransferItem));
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (rejected) {
    if (fallbackFiles.length > 0) return fallbackFiles;
    throw rejected.reason;
  }
  const files = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  return files.length > 0 ? files : fallbackFiles;
}

async function filesFromDataTransferItem(item: DataTransferItem): Promise<File[]> {
  const entry = (item as DataTransferItemWithEntry).webkitGetAsEntry?.();
  if (!entry) {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    return file ? [file] : [];
  }
  return filesFromFileSystemEntry(entry);
}

async function filesFromFileSystemEntry(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) return [await fileFromEntry(entry as FileSystemFileEntryWithFile)];
  if (!entry.isDirectory) return [];

  const reader = (entry as FileSystemEntryWithReader).createReader?.();
  if (!reader) return [];

  const files: File[] = [];
  for (;;) {
    const entries = await readEntryBatch(reader);
    if (entries.length === 0) break;
    const nested = await Promise.all(entries.map(filesFromFileSystemEntry));
    files.push(...nested.flat());
  }
  return files;
}

function fileFromEntry(entry: FileSystemFileEntryWithFile): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, (error) => {
      reject(createFileSystemReadError('Could not read dropped file', error));
    });
  });
}

function readEntryBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, (error) => {
      reject(createFileSystemReadError('Could not read dropped folder', error));
    });
  });
}

function kindGlyph(kind: ProjectFileKind): string {
  if (kind === 'html') return '⟨⟩';
  if (kind === 'image') return '▣';
  if (kind === 'sketch') return '✎';
  if (kind === 'audio') return '♫';
  if (kind === 'text') return '¶';
  if (kind === 'code') return '{}';
  if (kind === 'vue') return 'V';
  if (kind === 'pdf') return 'PDF';
  if (kind === 'document') return 'DOC';
  if (kind === 'presentation') return 'PPT';
  if (kind === 'spreadsheet') return 'XLS';
  return '·';
}

function relativeTime(ts: number, t: TranslateFn): string {
  const diff = Date.now() - ts;
  const min = 60_000;
  const hr = 60 * min;
  const day = 24 * hr;
  if (diff < min) return t('common.justNow');
  if (diff < hr) return t('common.minutesAgo', { n: Math.floor(diff / min) });
  if (diff < day) return t('common.hoursAgo', { n: Math.floor(diff / hr) });
  if (diff < 7 * day) return t('common.daysAgo', { n: Math.floor(diff / day) });
  if (diff < 30 * day)
    return t('designFiles.weeksAgo', { n: Math.floor(diff / (7 * day)) });
  return new Date(ts).toLocaleDateString();
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
