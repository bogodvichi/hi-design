import type { OkResponse } from '../common.js';
import type { ArtifactKind, ArtifactManifest } from './artifacts.js';
import { z } from 'zod';

/** Hash the UTF-8 decoded text; offsets/counts are UTF-16 indices in that base revision. */
export const projectFileTextPatchSchema = z.object({
  baseDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  edits: z.array(z.object({
    start: z.number().int().nonnegative(),
    deleteCount: z.number().int().nonnegative(),
    insert: z.string(),
  }).strict()).max(10000),
}).strict();

export type ProjectFileTextPatch = z.infer<typeof projectFileTextPatchSchema>;

export interface PatchProjectTextFileRequest {
  name: string;
  patch: ProjectFileTextPatch;
  artifactManifest?: ArtifactManifest;
  versionSource?: ProjectFileVersionSource;
  versionLabel?: string;
  parentVersionId?: string;
}

export function applyProjectFileTextEdits(source: string, edits: ProjectFileTextPatch['edits']): string {
  let cursor = 0;
  const parts: string[] = [];
  for (const edit of edits) {
    if (!Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.deleteCount)
      || edit.start < cursor || edit.deleteCount < 0 || edit.start + edit.deleteCount > source.length) {
      throw new Error('Invalid or overlapping text edit range');
    }
    parts.push(source.slice(cursor, edit.start), edit.insert);
    cursor = edit.start + edit.deleteCount;
  }
  parts.push(source.slice(cursor));
  return parts.join('');
}

export type ProjectFileKind =
  | 'html'
  | 'vue'
  | 'image'
  | 'video'
  | 'audio'
  | 'sketch'
  | 'text'
  | 'code'
  | 'pdf'
  | 'document'
  | 'presentation'
  | 'spreadsheet'
  | 'binary';

// Surfaced when the daemon's stub-guard runs in `warn` mode and detects a
// likely regression (the agent emitted a placeholder body that is much
// smaller than a prior artifact sharing the same `metadata.identifier`).
// In `reject` mode the daemon returns `422 ARTIFACT_REGRESSION` instead and
// no `ProjectFile` is produced.
export interface ProjectFileStubGuardWarning {
  code: 'ARTIFACT_REGRESSION';
  message: string;
  identifier: string;
  newSize: number;
  priorSize: number;
  priorName: string;
}

export interface ProjectFile {
  name: string;
  path?: string;
  localPath?: string;
  type?: 'file' | 'dir';
  size: number;
  mtime: number;
  kind: ProjectFileKind;
  mime: string;
  artifactKind?: ArtifactKind;
  artifactManifest?: ArtifactManifest;
  /**
   * Static offline-preview result for HTML task files. Missing means an older
   * daemon did not classify the file, so compatible clients keep it visible.
   */
  offlinePreviewable?: boolean;
  stubGuardWarning?: ProjectFileStubGuardWarning;
  traceObjectReason?: 'new' | 'modified' | 'recovered';
}

export interface ProjectFolder {
  name: string;
  path: string;
  type: 'dir';
  size: 0;
  mtime: number;
}

export interface ProjectFilesResponse {
  files: ProjectFile[];
}

/**
 * On-demand static classification for HTML preview cards. Keys are the exact
 * paths the caller asked about. A path the daemon omits stays visible, so an
 * older daemon or an unreadable file never hides a page by accident.
 */
export interface ProjectHtmlPreviewStatusResponse {
  /** First missing project-relative script, stylesheet or frame for a single-page check. */
  missingAsset?: Record<string, string>;
  status: Record<string, boolean>;
  /**
   * True when the page explicitly contains `<script type="module">`. This is
   * separate from `status` so a static check failure can still remain visible
   * while module pages are hidden from preview.
   */
  moduleHtml?: Record<string, boolean>;
  /**
   * True when one HTML document acts as an application shell that switches
   * between page-level views through full-page navigation, view visibility
   * toggles, or hash/history/pathname routing. In-page anchors, ordinary tabs
   * and standalone detail overlays are not page-level navigation.
   */
  multiViewHtml?: Record<string, boolean>;
}

/**
 * One HTML page that lives in the task's Git repository context instead of
 * the task directory. Committed pages come from the shared object cache; an
 * existing task runner only contributes untracked context and compiled
 * output. Entries stay virtual until an edit materializes a task-owned file.
 */
export interface ProjectGitContextFile {
  /** Repository-relative path, always `/`-separated. */
  relativePath: string;
  /** Base name of the file. */
  name: string;
  size: number;
  mtime: number;
  /**
   * True when this task changed the path: the runner holds a modification
   * against the branch tip, or the file is new there. A page inside a `src` or
   * `source` directory is never listed through repository context.
   *
   * Optional for compatibility with daemons that predate the flag; a missing
   * value means the daemon reported no change.
   */
  changed?: boolean;
  /**
   * Static offline-preview result for this repository HTML page. Missing means
   * an older daemon did not classify the page, so compatible clients keep it
   * visible.
   */
  offlinePreviewable?: boolean;
}

/**
 * `ready` — repository context is readable from the object cache and/or an
 * existing task runner.
 * `pending` — a compatible daemon is still preparing repository context;
 * poll again.
 * `unavailable` — the task has no readable Git repository context.
 */
export type ProjectGitContextFilesState = 'ready' | 'pending' | 'unavailable';

export interface ProjectGitContextFilesResponse {
  state: ProjectGitContextFilesState;
  files: ProjectGitContextFile[];
  /**
   * Every repository-context path exposed by the object cache and optional
   * task runner, including linked stylesheets, scripts, images, and other
   * non-HTML resources. Paths are `/`-separated and exclude ignored and
   * daemon-reserved entries.
   *
   * Optional for compatibility with daemons that predate repository-resource
   * discovery; callers must treat a missing value as an empty list.
   */
  assetPaths?: string[];
  /**
   * Whether the daemon resolves paths case-insensitively. The panel uses this
   * instead of guessing from the browser platform so task files shadow
   * repository pages exactly as the daemon filesystem does.
   */
  caseInsensitivePaths?: boolean;
}

export interface ProjectGitContextFileWriteRequest {
  content: string;
  /**
   * Revision returned by the latest raw read. When it no longer matches the
   * current repository-context bytes, the daemon rejects the write. Older
   * clients may omit it and keep the legacy unconditional-write shape.
   */
  expectedRevision?: string;
  /**
   * Records that replacing the current repository-context content is
   * intentional. It does not disable revision checking: callers must first
   * re-read the latest revision and submit that value, so an update that
   * races this write is still reported as a conflict.
   */
  overwrite?: boolean;
}

export interface ProjectGitContextFileWriteResponse {
  relativePath: string;
  size: number;
  mtime: number;
  /** SHA-256 revision of the bytes now stored in the task-owned file. */
  revision: string;
}

export interface SpreadsheetPreviewBorder {
  color: string;
  width: number;
  line: 'solid' | 'dashed' | 'dotted' | 'double';
}

export interface SpreadsheetPreviewCellStyle {
  color?: string;
  fill?: string;
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  horizontal?: 'left' | 'center' | 'right' | 'justify';
  vertical?: 'top' | 'middle' | 'bottom';
  wrap?: boolean;
  borders?: Partial<Record<'top' | 'right' | 'bottom' | 'left', SpreadsheetPreviewBorder>>;
}

export interface SpreadsheetPreviewRange {
  firstRow: number;
  firstColumn: number;
  lastRow: number;
  lastColumn: number;
}

export interface SpreadsheetPreviewLayout {
  defaultRowHeight: number;
  defaultColumnWidth: number;
  showGridLines: boolean;
  rows: { row: number; height?: number; style?: number }[];
  columns: { first: number; last: number; width?: number; style?: number }[];
  merges: SpreadsheetPreviewRange[];
  styles: Record<number, SpreadsheetPreviewCellStyle>;
}

export interface SpreadsheetPreviewGrid {
  rowCount: number;
  columnCount: number;
  /** Populated or styled cells. Row and column numbers start at 1. */
  cells: { row: number; column: number; value: string; displayValue?: string; style?: number; numeric?: boolean }[];
  /** Dimensions are expressed in CSS pixels. */
  layout?: SpreadsheetPreviewLayout;
}

export interface ProjectFilePreviewSection {
  title: string;
  lines: string[];
  worksheet?: SpreadsheetPreviewGrid;
}

export interface ProjectFilePreview {
  kind: Extract<ProjectFileKind, 'pdf' | 'document' | 'presentation' | 'spreadsheet'>;
  title: string;
  sections: ProjectFilePreviewSection[];
}

/** Checks and successful browser handoffs return 204 without a preview descriptor. */
export type LinkedFilePreviewRequest =
  | { filePath: string; checkOnly?: true }
  | { filePath: string; openInBrowser: true }
  | { fileUrl: string; checkOnly: true };

export type LinkedFilePreviewResponse =
  | { kind: 'document'; name: string; preview: ProjectFilePreview }
  | { kind: 'html' | 'image' | 'video' | 'audio' | 'text'; name: string; url: string };

export type ProjectFileVersionSource = 'ai' | 'manual' | 'restore';
export type ProjectFileVersionPromptSource = 'message' | 'project' | 'manual' | 'restore';

export type ArtifactOriginEntrySurface =
  | 'open_design_ui'
  | 'od_cli'
  | 'external_mcp'
  | 'unknown';

/**
 * Bounded provenance for the content lineage of an HTML file version.
 *
 * This is deliberately distinct from `ProjectFileVersion.source`: `source`
 * records how this checkpoint was created, while `origin` records where the
 * content lineage began. Prompts, file paths, account data, and credentials
 * must never be stored here.
 */
export interface ArtifactOrigin {
  entrySurface: ArtifactOriginEntrySurface;
  externalPluginId?: string;
  pluginWorkflowId?: string;
  runId?: string;
}

export type ArtifactOriginStatus =
  | 'matched'
  | 'missing_version'
  | 'digest_mismatch'
  | 'invalid_origin'
  | 'unknown';

export interface ProjectFileVersion {
  id: string;
  fileName: string;
  version: number;
  label: string;
  createdAt: number;
  source: ProjectFileVersionSource;
  prompt: string | null;
  promptSource?: ProjectFileVersionPromptSource;
  restoreFromVersionId?: string;
  size: number;
  mime: string;
  kind: ProjectFileKind;
  current: boolean;
  contentDigest?: string;
  parentVersionId?: string;
  origin?: ArtifactOrigin;
}

export interface ProjectFileVersionsResponse {
  file: ProjectFile;
  versions: ProjectFileVersion[];
}

export interface ProjectFileVersionResponse {
  version: ProjectFileVersion;
  content: string;
}

export interface CreateProjectFileVersionRequest {
  prompt?: string | null;
  label?: string | null;
  source?: ProjectFileVersionSource;
  parentVersionId?: string;
}

export interface CreateProjectFileVersionResponse {
  version: ProjectFileVersion;
}

export interface RestoreProjectFileVersionRequest {
  prompt?: string | null;
}

export interface ProjectFileVersionWarning {
  code: 'PROJECT_FILE_VERSION_CAPTURE_FAILED';
  message: string;
}

export interface RestoreProjectFileVersionResponse {
  file: ProjectFile;
  version: ProjectFileVersion | null;
  versionWarning?: ProjectFileVersionWarning;
}

export interface ProjectFoldersResponse {
  folders: ProjectFolder[];
}

export type ProjectExportManifestFileRole =
  | 'entry'
  | 'artifact'
  | 'supporting'
  | 'asset'
  | 'source'
  | 'other';

export interface ProjectExportManifestFile extends ProjectFile {
  included: boolean;
  role: ProjectExportManifestFileRole;
  reasons: string[];
}

export interface ProjectExportManifestArtifact {
  file: string;
  title: string;
  kind: ArtifactKind | null;
  renderer: string | null;
  status: string | null;
  exports: string[];
  supportingFiles: string[];
  updatedAt: string | null;
}

export const PROJECT_EXPORT_MANIFEST_SCHEMA = 'open-design.project-export-manifest.v1' as const;

export interface ProjectExportManifestResponse {
  schema: typeof PROJECT_EXPORT_MANIFEST_SCHEMA;
  projectId: string;
  projectName: string | null;
  generatedAt: string;
  entryFile: string | null;
  files: ProjectExportManifestFile[];
  artifacts: ProjectExportManifestArtifact[];
}

export interface HtmlThumbnailsResponse {
  /** Only successfully rendered entries, keyed by task-relative HTML path. */
  thumbnails: Record<string, string>;
}

export interface ProjectPreviewUrlResponse {
  url: string;
  file: string;
  csp: string;
  iframeSandbox: string;
  opaqueOrigin: true;
  /** Unix epoch milliseconds when the bearer scope stops authorizing assets. */
  expiresAt: number;
  /** Local entry revision verified against a published read-only snapshot. */
  publishedEntryRevision?: { mtime: number; size: number };
  /** Small verified published HTML, requested with document=source. */
  publishedSource?: string;
  /** Scoped URLs for static runtime imports of an authored module entry. */
  modulePreloadDependencies?: { module: string; imports: string[] }[];
  /** Task-isolated transport for runtime=application or read-only runtime=thumbnail. */
  application?: {
    url: string;
    baseHref: string;
    documentUrl: string;
    transport?: 'document-url';
  };
}

export interface ProjectPreviewScopeRenewResponse {
  /** Unix epoch milliseconds after the authenticated host renewed the scope. */
  expiresAt: number;
}

/**
 * Runtime info the web host needs to render a "powered preview" — an HTML
 * artifact that requires real Web Workers, Web Storage, WASM, or (via
 * cross-origin isolation) SharedArrayBuffer, which the default opaque-origin
 * preview sandbox cannot provide.
 *
 * `baseOrigin` is the daemon's own directly-reachable http origin. The web
 * host loads the powered iframe from a host-swapped loopback variant of it.
 * That reserved browser origin is cross-origin to the app shell and is allowed
 * to read `/powered/` file bytes, but the daemon rejects its browser requests
 * to normal `/api/*` routes. `null` when the daemon cannot resolve a usable
 * origin (powered mode is then unavailable and previews stay on the opaque
 * sandbox).
 */
export interface ProjectPreviewIsolationResponse {
  supported: boolean;
  baseOrigin: string | null;
  /** Platform-provisioned isolated wildcard domain; never a browser-local fallback for remote clients. */
  applicationOrigin?: string;
  /** URL path segment for the powered file route (`.../:id/<pathPrefix>/<file>`). */
  pathPrefix: string;
}

export interface ProjectFileResponse {
  file: ProjectFile;
  version?: ProjectFileVersion | null;
  versionWarning?: ProjectFileVersionWarning;
}

export interface ProjectFileTextPreviewResponse {
  text: string;
  truncated: boolean;
  size: number;
  limit: number;
  mime: string;
  kind: ProjectFileKind;
  /** A dynamically assigned child document was detected during the bounded HTML scan. */
  hasNestedSrcdoc?: boolean;
  poweredPreview: {
    required: boolean;
    scannedBytes: number;
    complete: boolean;
  };
}

export interface ProjectFolderResponse {
  folder: ProjectFolder;
}

export interface UploadProjectFilesResponse extends ProjectFilesResponse {}

export interface DeleteProjectFileResponse extends OkResponse {}

export interface DeleteProjectFolderResponse extends OkResponse {}

export interface RenameProjectFileRequest {
  from: string;
  to: string;
}

export interface RenameProjectFileResponse {
  file: ProjectFile;
  oldName: string;
  newName: string;
}

export function buildProjectRawFileUrl(
  baseUrl: string,
  projectId: string,
  filePath: unknown,
): string | null {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  const segments = filePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join('/');
  if (segments.length === 0) return null;

  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  return `${normalizedBaseUrl}/api/projects/${encodeURIComponent(projectId)}/raw/${segments}`;
}

/**
 * URL of a directory inside the task's Git repository context, always ending
 * in `/` so a browser resolves a page's relative assets against that context
 * instead of the hosting document. An empty `relativeDir` addresses its root.
 */
export function buildProjectGitContextDirUrl(
  baseUrl: string,
  projectId: string,
  relativeDir: unknown,
): string {
  const segments = typeof relativeDir === 'string'
    ? relativeDir
        .split('/')
        .filter((segment) => segment.length > 0)
        .map(encodeURIComponent)
        .join('/')
    : '';
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const suffix = segments ? `${segments}/` : '';
  return `${normalizedBaseUrl}/api/projects/${encodeURIComponent(projectId)}/git-context/raw/${suffix}`;
}

/**
 * URL of a repository page. It serves the pinned object-cache blob (or an
 * existing runner's bytes) and never copies them into the task directory.
 */
export function buildProjectGitContextRawUrl(
  baseUrl: string,
  projectId: string,
  relativePath: unknown,
): string | null {
  return buildProjectGitContextPath(baseUrl, projectId, 'raw', relativePath);
}

/**
 * URL used to write an edited repository page. The daemon materializes a
 * task-directory file at the same relative path and, when this task already
 * has a runner, keeps the runner copy identical.
 */
export function buildProjectGitContextFileUrl(
  baseUrl: string,
  projectId: string,
  relativePath: unknown,
): string | null {
  return buildProjectGitContextPath(baseUrl, projectId, 'files', relativePath);
}

function buildProjectGitContextPath(
  baseUrl: string,
  projectId: string,
  kind: 'raw' | 'files',
  relativePath: unknown,
): string | null {
  if (typeof relativePath !== 'string' || relativePath.length === 0) return null;
  const segments = relativePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join('/');
  if (segments.length === 0) return null;

  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  return `${normalizedBaseUrl}/api/projects/${encodeURIComponent(projectId)}/git-context/${kind}/${segments}`;
}

/**
 * Build an absolute powered-preview URL. Same shape as buildProjectRawFileUrl
 * but targets the `/powered/` route (cross-origin-isolation headers) and is
 * meant to be joined against the host-swapped preview origin derived from
 * ProjectPreviewIsolationResponse — NOT a relative path — so the iframe runs
 * at an origin isolated from the app shell and from normal daemon APIs.
 */
export function buildProjectPoweredFileUrl(
  baseOrigin: string,
  projectId: string,
  filePath: unknown,
): string | null {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  const segments = filePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join('/');
  if (segments.length === 0) return null;

  const normalizedBaseUrl = baseOrigin.replace(/\/+$/, '');
  return `${normalizedBaseUrl}/api/projects/${encodeURIComponent(projectId)}/powered/${segments}`;
}
