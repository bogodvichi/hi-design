/** Project conclusions, independent of the global asset registry and task folders. */
export const WORKSPACE_LIBRARY_MAX_BYTES = 100 * 1024 * 1024;
export const WORKSPACE_LIBRARY_NAME_MAX_LENGTH = 200;
export const WORKSPACE_LIBRARY_REVISION_MAX_CHARS = 2000;
export type WorkspaceLibraryKind = 'folder' | 'document' | 'image' | 'website' | 'archive' | 'other';
export interface WorkspaceLibraryTaskFile { taskId: string; path: string }
export interface WorkspaceLibraryPermissions {
  download: boolean;
  reference: boolean;
  rename: boolean;
  move: boolean;
  delete: boolean;
}
export interface WorkspaceLibraryMaterial {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  kind: WorkspaceLibraryKind;
  ownerId: string;
  updatedBy: string;
  updatedAt: number;
  size: number;
  mime?: string;
  digest?: string;
  indexStatus?: 'ready' | 'unsupported' | 'failed';
  url?: string;
  pinned?: boolean;
  matchesQuery?: boolean;
  taskFile?: WorkspaceLibraryTaskFile & { updatedAt?: number; unavailable?: true };
  permissions: WorkspaceLibraryPermissions;
}
export interface WorkspaceLibraryListResponse { items: WorkspaceLibraryMaterial[] }
export interface WorkspaceLibraryRevisionRequest { content: string; taskId?: string }
export interface WorkspaceLibraryRevisionResponse { item: WorkspaceLibraryMaterial }
export interface WorkspaceLibraryRevisionDraftRequest { workspaceId: string; conversationId: string }
export interface WorkspaceLibraryRevisionDraftResponse { content: string }

export function formatWorkspaceLibraryRevisionTime(value: string | number | Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value instanceof Date ? value.getTime() : value));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}
export type WorkspaceLibraryOperation =
  | { action: 'create'; id: string; parentId: string | null; name: string; kind: 'folder' | 'file' | 'link'; text?: string; url?: string; fileKey?: string }
  | { action: 'create'; id: string; parentId: string | null; name: string; kind: 'reference'; taskFile: WorkspaceLibraryTaskFile; text?: never; fileKey?: never; url?: never }
  | { action: 'rename'; id: string; name: string }
  | { action: 'move'; id: string; parentId: string | null }
  | { action: 'delete'; id: string };
export type WorkspaceLibraryErrorCode = 'INVALID_NAME' | 'DUPLICATE_NAME' | 'DUPLICATE_SOURCE' | 'INVALID_PARENT' | 'INVALID_MOVE' | 'INVALID_URL' | 'FORBIDDEN' | 'NOT_FOUND' | 'SIZE_LIMIT' | 'INVALID_REQUEST' | 'UNAVAILABLE' | 'SOURCE_UNAVAILABLE';
export interface WorkspaceLibraryOperationResult { id: string; ok: boolean; error?: WorkspaceLibraryErrorCode }
export interface WorkspaceLibraryBatchResponse { results: WorkspaceLibraryOperationResult[]; items: WorkspaceLibraryMaterial[] }
export interface WorkspaceLibraryReference { workspaceId: string; materialId: string; digest?: string; name: string; path: string }
export interface WorkspaceLibraryReferenceRequest { workspaceId: string; itemIds: string[] }
export interface WorkspaceLibraryReferenceResponse { references: WorkspaceLibraryReference[]; results: WorkspaceLibraryOperationResult[] }

export function workspaceLibraryFilenameParts(item: Pick<WorkspaceLibraryMaterial, 'name' | 'kind' | 'url'>) {
  const dot = item.name.lastIndexOf('.');
  const hasExtension = item.kind !== 'folder' && !item.url && dot > 0 && dot < item.name.length - 1;
  return { baseName: hasExtension ? item.name.slice(0, dot) : item.name, extension: hasExtension ? item.name.slice(dot) : '' };
}

export function workspaceLibraryRenameName(item: Pick<WorkspaceLibraryMaterial, 'name' | 'kind' | 'url'>, name: string): string {
  const value = name.trim();
  if (!validWorkspaceLibraryName(value)) return value;
  const { extension } = workspaceLibraryFilenameParts(item);
  if (!extension) return value;
  const baseName = value.toLowerCase().endsWith(extension.toLowerCase()) ? value.slice(0, -extension.length) : value;
  return `${baseName}${extension}`;
}

export function workspaceLibraryKind(name: string): WorkspaceLibraryKind {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(extension)) return 'image';
  if (['html', 'htm'].includes(extension)) return 'website';
  if (['zip', 'rar', '7z'].includes(extension)) return 'archive';
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'csv', 'json'].includes(extension)) return 'document';
  return 'other';
}
export function validWorkspaceLibraryName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= WORKSPACE_LIBRARY_NAME_MAX_LENGTH
    && !['.', '..'].includes(trimmed) && !/[/\\\x00-\x1f\x7f]/u.test(name);
}

export function workspaceLibraryNameKey(name: string): string {
  return name.trim().toLowerCase();
}
