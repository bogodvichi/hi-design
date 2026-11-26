export interface TaskDependencyFile {
  path: string;
  size: number;
  sha256: string;
}

/** Immutable resource version; the transport continues to own authentication and blobs. */
export interface VelaTaskDependencySource {
  provider: 'vela';
  /** Non-secret namespace of the provider endpoint/profile, independent of account credentials. */
  authorityId: string;
  workspaceId: string;
  resourceKind: 'skill' | 'design_system' | 'plugin';
  resourceId: string;
  versionId: string;
}

export interface EnterpriseGitTaskDependencySource {
  provider: 'enterprise-git';
  origin: string;
  repository: string;
  /** Full immutable commit, never a branch or mutable tag. */
  revision: string;
}

/** A public static file set pinned to its content inventory, not a mutable URL alone. */
export interface StaticWebTaskDependencySource {
  provider: 'static-web';
  baseUrl: string;
  revision: string;
  manifest: TaskDependencyFile[];
}

export type TaskDependencySource = VelaTaskDependencySource | EnterpriseGitTaskDependencySource | StaticWebTaskDependencySource;

/** A task-owned lock on an existing staged resource directory. No source bytes are duplicated. */
export interface TaskDependencyBinding {
  id: string;
  root: string;
  digest: string;
  files: TaskDependencyFile[];
  boundAt: string;
  sourceKey?: string;
  /** Explicit runtime file set, rather than a Skill's generation context. */
  kind?: 'runtime';
  source?: TaskDependencySource;
  /** Original selection used by the v1 stylesheet-closure source identity. */
  requestedFiles?: string[];
}

export interface TaskDependenciesResponse {
  taskId: string;
  dependencies: TaskDependencyBinding[];
  stagedRoots: string[];
}

export interface BindTaskDependencyRequest {
  root: string;
  /** Required for .od-resources roots. Paths are relative to the staged root. */
  files?: string[];
}

/** Used by generation tools; normal users do not prepare resource manifests. */
export interface AcquireTaskDependencyRequest {
  source: EnterpriseGitTaskDependencySource | (Omit<VelaTaskDependencySource, 'authorityId'> & { authorityId?: string })
    | StaticWebTaskDependencySource | { provider: 'static-web'; baseUrl: string };
  files: string[];
}

export interface AcquireTaskDependencyResponse {
  taskId: string;
  dependency: TaskDependencyBinding;
}

/** Portable runtime locks only; account sessions and workspace ownership are never exported. */
export const TASK_RUNTIME_ARCHIVE_PATH = '.od-runtime.json';
export interface TaskRuntimeArchiveManifest {
  schema: 'open-design.task-runtime.v1';
  applicationPreviewVersion?: 1;
  dependencies: TaskDependencyBinding[];
}
