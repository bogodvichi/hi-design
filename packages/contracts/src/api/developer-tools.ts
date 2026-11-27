/** Conversation-scoped development tools. Processes are owned by the local daemon. */
export interface PreviewLaunchConfig {
  /** Executable and argv, never a shell command line. Use {port} for the allocated port. */
  command: string;
  args: string[];
  /** Directory relative to the task directory. */
  cwd?: string;
  /** Initial route within the local development server. */
  path?: string;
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
}

export interface DeveloperToolsStatus {
  preview: {
    state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
    url: string | null;
    pid: number | null;
    error: string | null;
    /** Bounded tail of the managed process output for diagnostics. */
    output: string;
    canRestart: boolean;
    generation: number;
  };
  build: CompiledArtifactBuild | null;
}

export type DeveloperToolsAction =
  | { action: 'prompt-preview' | 'prompt-build' }
  | { action: 'start'; config: PreviewLaunchConfig }
  | { action: 'stop' | 'restart' }
  | { action: 'build-complete'; file: string; buildId: string; sourceFile?: string }
  | { action: 'build-failed'; buildId: string; error: string };

export interface DeveloperToolsResponse {
  status: DeveloperToolsStatus;
  /** AI preparation actions return a prompt to submit through the current conversation. */
  prompt?: string;
}

export function developerToolsApiPath(taskId: string, conversationId: string): string {
  return `/api/projects/${encodeURIComponent(taskId)}/conversations/${encodeURIComponent(conversationId)}/developer-tools`;
}
