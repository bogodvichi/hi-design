export interface TaskDependencyFile {
  path: string;
  size: number;
  sha256: string;
}

/** A task-owned lock on an existing staged resource directory. No source bytes are duplicated. */
export interface TaskDependencyBinding {
  id: string;
  root: string;
  digest: string;
  files: TaskDependencyFile[];
  boundAt: string;
  sourceKey?: string;
}

export interface TaskDependenciesResponse {
  taskId: string;
  dependencies: TaskDependencyBinding[];
  stagedRoots: string[];
}

export interface BindTaskDependencyRequest {
  root: string;
}
