/** Serve a static directory with the daemon's built-in preview server. */
export interface StaticPreviewLaunchConfig {
  /** Selects the built-in static server instead of a managed process. */
  static: true;
  /** Directory relative to the task directory, or to the task-private Git runtime runner for Git-backed tasks. */
  cwd?: string;
  /** Initial route within the local preview server. */
  path?: string;
  /** Serve index.html for unknown routes so history-style routing works. */
  spa?: boolean;
}

export interface ProcessPreviewLaunchConfig {
  /** Executable and argv, never a shell command line. Use {port} for the allocated port. */
  command: string;
  args: string[];
  /** Directory relative to the task directory, or to the task-private Git runtime runner for Git-backed tasks. */
  cwd?: string;
  /** Initial route within the local development server. */
  path?: string;
}

/** Conversation-scoped preview launch configuration. Processes are owned by the local daemon. */
export type PreviewLaunchConfig = ProcessPreviewLaunchConfig | StaticPreviewLaunchConfig;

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
  /** Runner identity captured at build start; old receipts may omit it. */
  environment?: {
    kind: 'runner' | 'task';
    revision?: string | null;
    dirtyDigest?: string | null;
  };
  /** Deterministic digest of all preview-dist output-tree files, or null when unknown. */
  outputTreeDigest?: string | null;
  /** Run that started this attempt through begin-build; absent for receipts predating Run binding. */
  runId?: string;
}

export type DevelopmentAction = 'preview' | 'build';

/** Only standalone commands may bypass preview confirmation. Keep quoted,
 * negative, conditional and explanatory messages in the conversation. */
export function isExplicitPreviewStartRequest(text: string): boolean {
  const request = text.trim().replace(/[。！!.]+$/, '').trim();
  if (!request || /[\r\n]/.test(request)) return false;
  if (/^(?:please +)?(?:start|launch|run) +(?:the +|a +)?(?:local(?: +(?:dev|development|preview))?|dev|development|preview) +server(?: +please)?$/i.test(request)) return true;

  const command = request.replace(/\s/g, '')
    .replace(/^(?:请|麻烦你?)?(?:帮我|给我)?(?:直接|现在)?/, '')
    .replace(/(?:吧|一下)$/, '');
  const target = /^(?:(?:这个|当前|本|此)项目的?)?(?:本地(?:开发|预览)?|开发|预览|本地dev)服务器?$/i;
  const start = /^(?:启动|开启|运行|打开)(?:一下|下)?/;
  if (start.test(command)) return target.test(command.replace(start, ''));
  const object = /^(?:把|将)?(.+?)(?:启动|开启|运行|跑)起来$/.exec(command);
  return !!object && target.test(object[1]!);
}
export type TaskBrowserTarget =
  | { kind: 'preview' }
  | { kind: 'file' | 'iframe'; file: string }
  | { kind: 'runner-file'; file: string; buildId: string };
export const TASK_BROWSER_KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'] as const;
export type TaskBrowserKey = typeof TASK_BROWSER_KEYS[number];
export type TaskBrowserRegion = { x: number; y: number; width: number; height: number };
export type TaskBrowserErrorCode =
  | 'PREVIEW_NOT_READY' | 'BROWSER_MISSING' | 'BROWSER_START_FAILED' | 'BROWSER_CLOSED' | 'BROWSER_BUSY' | 'BROWSER_NOT_OPEN'
  | 'NAVIGATION_FAILED' | 'PAGE_TIMEOUT' | 'INTERACTION_FAILED' | 'EVALUATION_FAILED' | 'SCREENSHOT_FAILED' | 'BROWSER_OPERATION_FAILED';

/** A browser for the active Run. The caller owns the order and meaning of its checks. */
export type TaskBrowserCommand =
  | { operation: 'open'; target: TaskBrowserTarget }
  | { operation: 'navigate'; path: string }
  | { operation: 'evaluate'; expression: string }
  | { operation: 'click' | 'hover'; selector: string }
  | { operation: 'fill'; selector: string; value: string }
  | { operation: 'press'; key: TaskBrowserKey }
  | { operation: 'waitFor'; selector: string; state?: 'attached' | 'visible' | 'enabled' | 'hidden'; timeoutMs?: number }
  | { operation: 'viewport'; width: number; height: number }
  | { operation: 'screenshot'; region?: TaskBrowserRegion }
  | { operation: 'logs' | 'close' };

export interface TaskBrowserResponse {
  state: 'open' | 'closed' | 'unavailable';
  url?: string;
  value?: unknown;
  logs?: Array<{ level: string; text: string }>;
  screenshot?: string;
  message?: string;
  code?: TaskBrowserErrorCode;
}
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
    /**
     * A linked Git branch can start a local service on its own (express and
     * friends). Such branches support compilation even without a build
     * pipeline: static templates are compiled directly, otherwise the running
     * preview page is captured into an offline document.
     */
    service: boolean;
    checkoutPending: boolean;
  };
  preview: {
    state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
    /** Whether the current attempt has crossed the irreversible spawn/listen boundary. */
    launchStarted?: boolean;
    /** Ownership ID of the current preview attempt. Historical results may omit it. */
    attemptId?: string;
    url: string | null;
    pid: number | null;
    error: string | null;
    /** Bounded tail of the managed preview output for diagnostics. */
    output: string;
    canRestart: boolean;
    generation: number;
    ownership?: 'managed' | 'external';
    instanceId?: string;
    representativePage?: RepresentativePageObservation & { runId: string };
  };
  build: CompiledArtifactBuild | null;
  /** Availability of the recorded output path on run-scoped status reads. */
  buildOutput?: 'ready' | 'updated' | 'stale' | 'missing';
  /** Whether preview-dist or a registered legacy output is present on disk, regardless of receipt status. */
  artifactPresent?: boolean;
  /** The compiled output entry currently on disk; the real target for a recompile prompt. */
  artifactFile?: string | null;
}

export type DeveloperToolsAction = (
  /** `attemptId` is client-owned so a Stop that arrives before the daemon has
   *  answered can still name the preview attempt it cancels. */
  | { action: 'prompt-preview'; attemptId?: string }
  | { action: 'prompt-build' }
  /**
   * `buildId` is the daemon-reported build id from the status panel. A
   * conversation or unload Stop that names a different build must leave the
   * newer build alone; the explicit Stop control instead stops the compile
   * this conversation is currently showing, even when the panel id is one
   * poll behind the daemon receipt.
   */
  | { action: 'stop-build'; buildId?: string; conversationStop?: boolean; unload?: boolean }
  | { action: 'run-logged'; command: string; args: string[]; cwd: string; scope: TaskCommandLogScope; buildId?: string }
  /**
   * `volatile` declares source-root-relative paths the compilation itself is
   * allowed to write. They are excluded from input capture and staleness
   * checks, and must stay untracked in the source repository.
   */
  | { action: 'begin-build'; file: string; sourceFile: string; buildId: string; volatile?: string[] }
  | { action: 'set-build-output'; buildId: string; file: string }
  | { action: 'use-build' }
  | { action: 'attach-preview'; url: string }
  | { action: 'browser'; command: TaskBrowserCommand }
  | { action: 'start'; config: PreviewLaunchConfig }
  | { action: 'stop'; instanceId?: string; attemptId?: string; conversationStop?: boolean; unload?: boolean }
  | { action: 'restart'; instanceId?: string }
  | { action: 'capture-cover' }
  /**
   * Convert the running preview page into a standalone offline document. Only
   * available to a linked Git branch that can start its own local service.
   */
  | { action: 'capture-offline-page'; file: string; path?: string }
  | { action: 'build-complete'; file: string; buildId: string; sourceFile?: string; recipe?: BuildRecipe }
  | { action: 'build-failed'; buildId: string; error: string }
) & { runId?: string };

export interface DeveloperToolsResponse {
  status: DeveloperToolsStatus;
  /** AI preparation actions return a prompt to submit through the current conversation. */
  prompt?: string;
  /** Result of a daemon-owned logged command. */
  run?: TaskCommandRunResult;
  /** Result of converting a running preview page into an offline document. */
  capture?: {
    file: string;
    url: string;
    bytes: number;
    /** Assets rewritten into the document as data: URLs. */
    inlined: number;
    /** Resources that could not be inlined; each entry names a skipped reference. */
    skipped: string[];
  };
}

/** Marks a build retired because its owning Run stopped. */
export const RUN_STOPPED_BUILD_ERROR = 'Run ended before the build completed';

/** Allocated using the calling Agent's active Run token. */
export const TASK_COMMAND_LOGS_API_PATH = '/api/tools/task-process/command-logs';
export interface TaskCommandLogScope {
  /** Directory that authorizes command execution. */
  taskRoot: string;
  /**
   * Platform storage root owning `.od-process`, when it is intentionally
   * outside the task directory (for example imported-folder projects).
   */
  processRoot?: string;
  /** Git-linked tasks execute builds from this repository runtime directory. */
  runtimeRoot?: string;
  /** Unique directory for this command's output, relative to `processRoot ?? taskRoot`. */
  logDirectory: string;
}

export interface TaskCommandRunResult {
  exitCode: number;
  signal: string | null;
  launchError?: string;
  stdout: TaskCommandLogStreamResult;
  stderr: TaskCommandLogStreamResult;
}

export interface TaskCommandLogStreamResult {
  /** Absolute path of the retained stream file. */
  file: string;
  bytes: number;
  tail: string;
}

export function developerToolsApiPath(taskId: string, conversationId: string): string {
  return `/api/projects/${encodeURIComponent(taskId)}/conversations/${encodeURIComponent(conversationId)}/developer-tools`;
}
