import type { EnterpriseGitTaskDependencySource } from './task-dependencies.js';

/** Generation-only knowledge, never a runtime file or an absolute local path. */
export interface TaskContextBinding {
  id: string;
  source: EnterpriseGitTaskDependencySource;
  requestedRef?: string;
}

export type TaskContextPageRequest =
  | { operation: 'list'; path?: string; page?: number }
  | { operation: 'read'; path: string; startLine?: number; lineCount?: number };

export type TaskContextRequest =
  | { operation: 'release-pack'; id?: string; path: string; runId: string }
  | { operation: 'acquire'; source: Omit<EnterpriseGitTaskDependencySource, 'revision'> & { revision?: string; ref?: string } }
  | { operation: 'batch'; id?: string; items: TaskContextPageRequest[] }
  | (TaskContextPageRequest & { id?: string });

export type TaskContextPageResult =
  | { operation: 'list'; entries: { path: string; kind: 'file' | 'directory' }[]; nextPage: number | null }
  | { operation: 'read'; path: string; content: string; startLine: number; nextLine: number | null; totalLines: number; sha256: string };

/** Results use request order. Only the top-level binding identifies the source. */
export type TaskContextBatchItemResult =
  | (TaskContextPageResult & { path: string })
  | { operation: 'error'; code: string; message: string };

export type TaskContextResponse =
  | { operation: 'release-pack'; context: TaskContextBinding; manifestPath: string; sha256: string }
  | { operation: 'acquire'; context: TaskContextBinding }
  | { operation: 'batch'; context: TaskContextBinding; results: TaskContextBatchItemResult[] }
  | (TaskContextPageResult & { context: TaskContextBinding });
