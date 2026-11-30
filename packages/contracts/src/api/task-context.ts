import type { EnterpriseGitTaskDependencySource } from './task-dependencies.js';

/** Generation-only knowledge, never a runtime file or an absolute local path. */
export interface TaskContextBinding {
  id: string;
  source: EnterpriseGitTaskDependencySource;
  requestedRef?: string;
}

export type TaskContextRequest =
  | { operation: 'acquire'; source: Omit<EnterpriseGitTaskDependencySource, 'revision'> & { revision?: string; ref?: string } }
  | { operation: 'list'; id?: string; path?: string; page?: number }
  | { operation: 'read'; id?: string; path: string; startLine?: number; lineCount?: number };

export type TaskContextResponse =
  | { operation: 'acquire'; context: TaskContextBinding }
  | { operation: 'list'; context: TaskContextBinding; entries: { path: string; kind: 'file' | 'directory' }[]; nextPage: number | null }
  | { operation: 'read'; context: TaskContextBinding; path: string; content: string; startLine: number; nextLine: number | null; totalLines: number; sha256: string };
