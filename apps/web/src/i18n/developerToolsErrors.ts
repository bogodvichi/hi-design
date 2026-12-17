import { OFFLINE_BUILD_NOT_AVAILABLE, OFFLINE_BUILD_OUTPUT_MISSING, RUN_STOPPED_BUILD_ERROR } from '@open-design/contracts';
import type { Dict } from './types';

type TranslateFn = (key: keyof Dict, vars?: Record<string, string | number>) => string;

const KNOWN_ERRORS: Record<string, keyof Dict> = {
  [RUN_STOPPED_BUILD_ERROR]: 'developerTools.build.stopped',
  [OFFLINE_BUILD_NOT_AVAILABLE]: 'developerTools.error.offlineBuildUnavailable',
  [OFFLINE_BUILD_OUTPUT_MISSING]: 'developerTools.error.offlineBuildMissingOutput',
  'Task not found': 'developerTools.error.taskNotFound',
  'Conversation not found in this task': 'developerTools.error.conversationNotFound',
  'Click "Compile artifact" in the client to start a build.': 'developerTools.error.manualBuildRequired',
  'No matching ready compiled artifact; verify or compile it first': 'developerTools.error.noReadyCompiledArtifact',
  'Compiled artifact receipt is missing': 'developerTools.error.receiptMissing',
  'Git runtime runner is missing; run prompt-build again before completing this build': 'developerTools.error.runnerMissing',

  'Invalid compiled-artifact receipt': 'developerTools.error.receiptInvalid',
  'Expected a task-relative path': 'developerTools.error.taskRelativePath',
  'Path must stay inside the task directory': 'developerTools.error.pathOutsideTask',
  'Build recipe cwd must be a directory': 'developerTools.error.recipeCwd',
  'Recipe config must stay inside the task directory': 'developerTools.error.recipeConfigOutsideTask',
  'Build config must be a file': 'developerTools.error.recipeConfigFile',
  'Source inventory exceeds build receipt budget': 'developerTools.error.sourceInventoryBudget',
  'Standalone HTML must inline scripts and styles, without ES modules': 'developerTools.error.standaloneScriptsStyles',
  'Standalone HTML must inline required media and CSS resources': 'developerTools.error.standaloneMediaCss',
  'Artifact inventory exceeds build receipt budget': 'developerTools.error.artifactInventoryBudget',
  'Source entry must be a regular file': 'developerTools.error.sourceEntryInvalid',
  'Compiled output must be HTML': 'developerTools.error.outputHtml',
  'Output must be a task-relative path': 'developerTools.error.outputTaskRelative',
  'Compiled output must be copied into the task directory': 'developerTools.error.outputInsideTask',
  'Compiled output must not overwrite the source entry': 'developerTools.error.outputNotOverwriteSource',
  'Expected an HTML file of at most 64 MiB': 'developerTools.error.outputHtmlTooLarge',
  'Build attempt is no longer current': 'developerTools.error.buildNotCurrent',
  'Capture inputs with begin-build before compiling or verifying this artifact': 'developerTools.error.captureInputsFirst',
  'Build inputs changed; begin a new build after preparing source and configuration': 'developerTools.error.buildInputsChanged',
  'Build environment changed; begin a new build': 'developerTools.error.buildEnvironmentChanged',
  'The build runner changed; compile the artifact again': 'developerTools.error.buildRunnerChanged',
  'Source files changed since the last compilation': 'developerTools.error.sourceFilesChanged',
  'Build changed during verification': 'developerTools.error.buildChangedDuringVerification',
  'Compiled artifact changed during delivery': 'developerTools.error.compiledChangedDuringDelivery',
  'Compiled artifact is missing; compile it before sharing or reviewing': 'developerTools.error.compiledMissing',
  'Compile the Vue artifact before sharing or reviewing': 'developerTools.error.vueNeedsCompilation',

  'Expected a small preview.config.json file': 'developerTools.error.previewConfigTooLarge',
  'Vite entry is not a file': 'developerTools.error.viteEntryMissing',
  'Vite is not installed in the preview project. Install its dependencies and retry.': 'developerTools.error.viteMissing',
  'Expected {command,args,cwd?,path?}; args must contain {port}': 'developerTools.error.invalidPreviewCommand',
  'Expected {static:true,cwd?,path?,spa?} for the built-in static preview': 'developerTools.error.invalidStaticPreviewConfig',
  'Cannot allocate preview port': 'developerTools.error.portAllocationFailed',
  'Preview processes did not stop': 'developerTools.error.previewProcessesNotStopped',
  'Preview cwd must be a directory': 'developerTools.error.previewCwdInvalid',
  'Preview path must stay on its allocated local origin': 'developerTools.error.previewPathOutsideOrigin',
  'Expected a local HTTP preview URL with an explicit port': 'developerTools.error.invalidLocalPreviewUrl',
  'Stop the managed preview before attaching another service': 'developerTools.error.stopManagedPreviewFirst',
  'Preview instance changed; refresh before controlling it': 'developerTools.error.previewInstanceChanged',
  'Preview instance changed': 'developerTools.error.previewInstanceChanged',
  'No managed preview configuration; ask AI to start preview first': 'developerTools.error.noManagedPreviewConfig',
  'Preview stopped': 'developerTools.error.previewStopped',
  'Preview restarted': 'developerTools.error.previewRestarted',
  'External preview is unavailable': 'developerTools.error.externalPreviewUnavailable',
  'Daemon is shutting down': 'developerTools.error.daemonShuttingDown',
  'Daemon stopped': 'developerTools.error.daemonStopped',
};

interface ErrorPattern {
  pattern: RegExp;
  key: keyof Dict;
  vars?: (match: RegExpMatchArray) => Record<string, string | number>;
}

const ERROR_PATTERNS: ErrorPattern[] = [
  {
    pattern: /^Offline export script failed \(exit code (-?\d+)\)\. See the build logs\.$/,
    key: 'developerTools.error.offlineBuildScriptFailed',
    vars: match => ({ code: Number(match[1]) }),
  },
  {
    pattern: /^Build completion was not registered within (\d+) minutes$/,
    key: 'developerTools.error.buildCompletionTimeout',
    vars: match => ({ minutes: Number(match[1]) }),
  },
  {
    pattern: /^Compiled artifact is (.+); compile it before sharing or reviewing$/,
    key: 'developerTools.error.compiledStatus',
    vars: match => ({ status: match[1] ?? 'unknown' }),
  },
  {
    pattern: /^Cannot start more than (\d+) static previews; stop an existing preview first$/,
    key: 'developerTools.error.tooManyPreviews',
    vars: match => ({ limit: Number(match[1] ?? 0) }),
  },
  {
    pattern: /^Preview exited \((.+)\)$/,
    key: 'developerTools.error.previewExited',
    vars: match => ({ detail: match[1] ?? 'unknown' }),
  },
  {
    pattern: /^Preview did not become HTTP-ready within (.+)$/,
    key: 'developerTools.error.previewHttpReadyTimeout',
    vars: match => ({ duration: match[1] ?? '' }),
  },
  {
    pattern: /^(?:Static )?[Pp]review is not HTTP-ready \((\d+)\)$/,
    key: 'developerTools.error.previewNotHttpReady',
    vars: match => ({ status: Number(match[1] ?? 0) }),
  },
  {
    pattern: /^Vite could not load the entry module (.+) \(HTTP (\d+)\)$/,
    key: 'developerTools.error.viteEntryModuleFailed',
    vars: match => ({ module: match[1] ?? '', status: Number(match[2] ?? 0) }),
  },
  {
    pattern: /^HTTP (\d+)$/,
    key: 'developerTools.error.requestHttp',
    vars: match => ({ status: Number(match[1] ?? 0) }),
  },
];

/** Known daemon diagnostics become localized UI copy; unknown errors stay intact for troubleshooting. */
export function localizeDeveloperToolsError(
  error: string | null | undefined,
  t: TranslateFn,
  emptyFallback: keyof Dict,
): string;
export function localizeDeveloperToolsError(
  error: string | null | undefined,
  t: TranslateFn,
  emptyFallback?: keyof Dict,
): string | null;
export function localizeDeveloperToolsError(
  error: string | null | undefined,
  t: TranslateFn,
  emptyFallback?: keyof Dict,
): string | null {
  const trimmed = error?.trim();
  if (!trimmed) return emptyFallback ? t(emptyFallback) : null;

  const known = KNOWN_ERRORS[trimmed];
  if (known) return t(known);

  for (const { pattern, key, vars } of ERROR_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match) return t(key, vars?.(match));
  }

  return trimmed;
}
