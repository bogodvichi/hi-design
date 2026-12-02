import type { CollabMemberRole } from './collab.js';
import type { ProjectFileKind } from './files.js';

/** Published alongside task files so references survive an explicit rename and edit in one version. */
export interface WorkspaceOverviewFileMove {
  id: string;
  from: string;
  to: string | null;
}

export type WorkspaceOverviewFileKind = ProjectFileKind | 'stylesheet';

interface OverviewNode {
  id: string;
  parentId: string | null;
  name: string;
}

export type WorkspaceOverviewItem = OverviewNode & (
  | { kind: 'folder'; sourceId?: never; linkedAt?: never }
  | { kind: 'reference'; sourceId: string; linkedAt: number }
);

export type WorkspaceOverviewSourceNode = OverviewNode & { kind: 'folder' | 'conversation'; taskId?: string; coverDigest?: string | null };

export interface WorkspaceOverviewSource {
  id: string;
  taskId: string;
  conversation?: string;
  name: string;
  path: string;
  fileKind: WorkspaceOverviewFileKind;
  updatedAt: number;
  updated: boolean;
  /** Current published task version, including changes to supporting files. */
  publishedVersion?: number;
  preview: 'html' | 'media' | 'text' | 'unsupported';
}

export interface WorkspaceOverviewResponse {
  revision: number;
  role: CollabMemberRole;
  canEdit: boolean;
  items: WorkspaceOverviewItem[];
  folderSequence: number;
  sources: WorkspaceOverviewSource[];
}

export interface WorkspaceOverviewSaveRequest {
  revision: number;
  requestId: string;
  items: WorkspaceOverviewItem[];
  folderSequence: number;
}

export const workspaceOverviewApiPath = (workspaceId: string) =>
  `/api/hdw/api/workspaces/${encodeURIComponent(workspaceId)}/overview`;

export function workspaceOverviewContentApiPath(workspaceId: string, referenceId: string, filePath: string): string {
  const assetPath = filePath.split('/').map(encodeURIComponent).join('/');
  return `${workspaceOverviewApiPath(workspaceId)}/references/${encodeURIComponent(referenceId)}/content/${assetPath}`;
}

export const workspaceOverviewReviewApiPath = (workspaceId: string) =>
  `/api/hik/uedro/workspaces/${encodeURIComponent(workspaceId)}/overview-review`;

/** GET the review bound to this workspace's overview. */
export interface WorkspaceOverviewReviewBinding {
  uedroReviewId: string | null;
}

/** HDW metadata for a confirmed overview submission. Older retries preserve the latest binding. */
export interface WorkspaceOverviewReviewBindingWrite {
  uedroReviewId: string;
  submittedAt: number;
}

export type WorkspaceOverviewReviewType = '1' | '2' | '3' | '4' | '11' | '12';

export function isWorkspaceOverviewReviewType(value: unknown): value is WorkspaceOverviewReviewType {
  return value === '1' || value === '2' || value === '3' || value === '4' || value === '11' || value === '12';
}

export function overviewReviewUsesSingleFile(type: WorkspaceOverviewReviewType): boolean {
  return type === '3' || type === '4' || type === '11';
}

export function overviewReviewMatchesFile(type: WorkspaceOverviewReviewType, path: string): boolean {
  switch (type) {
    case '1':
    case '12': return /\.html?$/i.test(path);
    case '2': return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path);
    case '3': return /\.(pdf|docx?)$/i.test(path);
    case '4': return /\.xlsx$/i.test(path);
    case '11': return /\.zip$/i.test(path);
  }
}

export interface WorkspaceOverviewReviewRequest {
  requestId: string;
  /** Omitted by older clients that always generate an HTML review. */
  reviewType?: WorkspaceOverviewReviewType;
  referenceId?: string;
  reviewName: string;
  description: string;
  preReviewEndTime: string;
  reviewerMain: unknown[];
  author: unknown[];
  reviewers: unknown[];
  coreReviewers: unknown[];
  copyPersons: unknown[];
  reviewModel: 1 | 2;
  projectId?: string;
  projManager?: string;
  projName?: string;
  carrierType: 'web' | 'h5';
  h5Size?: string;
}

export interface WorkspaceOverviewReviewResult {
  manuscriptId: string;
  reviewId: string;
}

/** Replace the manuscript of an existing review with the current overview. */
export interface WorkspaceOverviewReviewUpdateRequest {
  requestId: string;
  reviewId: string;
  reviewType: WorkspaceOverviewReviewType;
  referenceId?: string;
  description?: string;
}

export interface WorkspaceOverviewReviewUpdateResult extends WorkspaceOverviewReviewResult {
  latestVersionVerified: boolean;
}

export const WORKSPACE_OVERVIEW_SHARE_TARGET = 'workspace_overview';
export const WORKSPACE_OVERVIEW_SHARE_API_PATH = '/api/hdw/api/share-link';

export interface WorkspaceOverviewShareTarget {
  target_type: typeof WORKSPACE_OVERVIEW_SHARE_TARGET;
  workspace_id: string;
  public_base?: string;
}

export interface WorkspaceOverviewShareLink {
  token: string;
  url: string;
}

export const workspaceOverviewPreparedHtmlPath = (sourcePath: string) =>
  `.open-design/share-previews/${sourcePath}`;

export function validOverviewPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048
    && !/[\\\x00-\x1f\x7f]/u.test(value)
    && value.split('/').every(part => part.length > 0 && !part.startsWith('.') && part !== 'node_modules')
    && !value.endsWith('.artifact.json');
}
