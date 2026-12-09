/** Conversation-scoped development tools. Processes are owned by the local daemon. */
export interface PreviewLaunchConfig {
  /** Executable and argv, never a shell command line. Use {port} for the allocated port. */
  command: string;
  args: string[];
  /** Directory relative to the task directory, or to the task-private Git runtime runner for Git-backed tasks. */
  cwd?: string;
  /** Initial route within the local development server. */
  path?: string;
}

export interface BuildRecipe {
  /** Working directory relative to the task directory, or to the task-private Git runtime runner for Git-backed tasks. */
  cwd: string;
  buildCommand: string;
  verifyCommand: string;
  /** Additional export configuration files relative to cwd. */
  configFiles?: string[];
}

export interface CompiledArtifactBuild {
  id: string;
  status: 'building' | 'ready' | 'failed' | 'stale';
  sourceFile: string;
  outputFile: string;
  sourceDigest: string | null;
  outputDigest: string | null;
  startedAt: number;
  completedAt: number | null;
  error: string | null;
  /** Set only when the producer captured inputs immediately before compilation. */
  inputCaptured?: boolean;
}

export type DevelopmentAction = 'preview' | 'build';
export interface RepresentativePageObservation {
  state: 'observed' | 'empty' | 'render-error' | 'unverified';
  /** Time of this read-only first viewport sample, not an acceptance of later edits. */
  checkedAt: number;
  visibleTextChars?: number;
  visibleControls?: number;
  visibleMedia?: number;
  inspectedFrames?: number;
  unreadableFrames?: number;
  emptyFrames?: number;
  runtimeErrors?: number;
  nextCheck: string;
}
export type DevelopmentResult =
  | { kind: 'preview'; url: string; generation: number; ownership: 'managed' | 'external'; instanceId?: string }
  | { kind: 'build'; build: CompiledArtifactBuild };

export interface DeveloperToolsStatus {
  /** Present on conversation status reads. Action responses and historical results may omit discovery. */
  capabilities?: {
    preview: boolean;
    build: boolean;
    checkoutPending: boolean;
  };
  preview: {
    state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
    url: string | null;
    pid: number | null;
    error: string | null;
    /** Bounded tail of the managed process output for diagnostics. */
    output: string;
    canRestart: boolean;
    generation: number;
    ownership?: 'managed' | 'external';
    instanceId?: string;
    representativePage?: RepresentativePageObservation & { runId: string };
  };
  build: CompiledArtifactBuild | null;
  /** Whether a whitelisted compiled output exists on disk, regardless of the receipt status. */
  artifactPresent?: boolean;
}

export type DeveloperToolsAction = (
  | { action: 'prompt-preview' | 'prompt-build' }
  | { action: 'begin-build'; file: string; sourceFile: string; buildId?: string }
  | { action: 'use-build' }
  | { action: 'attach-preview'; url: string }
  | { action: 'start'; config: PreviewLaunchConfig }
  | { action: 'stop' | 'restart'; instanceId?: string }
  | { action: 'build-complete'; file: string; buildId: string; sourceFile?: string; recipe?: BuildRecipe }
  | { action: 'build-failed'; buildId: string; error: string }
) & { runId?: string };

export interface DeveloperToolsResponse {
  status: DeveloperToolsStatus;
  /** AI preparation actions return a prompt to submit through the current conversation. */
  prompt?: string;
}

/** Allocated using the calling Agent's active Run token. */
export const TASK_COMMAND_LOGS_API_PATH = '/api/tools/task-process/command-logs';
export interface TaskCommandLogScope {
  taskRoot: string;
  /** Unique, task-relative directory for this command's output. */
  logDirectory: string;
}

export function developerToolsApiPath(taskId: string, conversationId: string): string {
  return `/api/projects/${encodeURIComponent(taskId)}/conversations/${encodeURIComponent(conversationId)}/developer-tools`;
}
