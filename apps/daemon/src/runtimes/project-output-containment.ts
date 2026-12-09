import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveProjectDir, resolveProjectWorktreeRoot, usesProjectGitWorktree } from '../projects.js';
import { extractToolFilePath, WRITE_OR_EDIT_TOOL_NAMES } from './run-artifacts.js';

export const PROJECT_OUTPUT_CONTAINMENT_VIOLATION = 'PROJECT_OUTPUT_CONTAINMENT_VIOLATION';
export const PROJECT_OUTPUT_DESTRUCTIVE_COMMAND_BLOCKED = 'PROJECT_OUTPUT_DESTRUCTIVE_COMMAND_BLOCKED';

export interface ProjectOutputContainmentViolation {
  requestedPath: string;
  resolvedPath: string;
}

export interface ProjectOutputDestructiveCommandViolation {
  requestedCommand: string;
  matchedOperation: string;
}

export interface ResolveProjectOutputContainmentRootInput {
  projectsRoot: string;
  projectId: string;
  metadata: unknown;
  cwd: string;
}

function isSamePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function isInsideDir(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== ''
    && !relative.startsWith('..')
    && !path.isAbsolute(relative);
}

function canonicalPathForWrite(value: string): string {
  const normalized = path.resolve(value);
  try {
    return realpathSync(normalized);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return normalized;

    // The target is usually new. Canonicalize the nearest existing ancestor,
    // including through a chain of not-yet-created directories, so a symlinked
    // ancestor cannot launder a write outside the output root.
    const missing = [path.basename(normalized)];
    let cursor = path.dirname(normalized);
    while (cursor !== path.dirname(cursor)) {
      try {
        return path.join(realpathSync(cursor), ...missing);
      } catch (ancestorError) {
        if ((ancestorError as NodeJS.ErrnoException).code !== 'ENOENT') {
          return normalized;
        }
        missing.unshift(path.basename(cursor));
        cursor = path.dirname(cursor);
      }
    }
    try {
      return path.join(realpathSync(cursor), ...missing);
    } catch {
        return normalized;
    }
  }
}

function canonicalDirPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

function extractToolCommand(input: unknown): string | null {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return null;

  const primary = (input as Record<string, unknown>).command
    ?? (input as Record<string, unknown>).cmd
    ?? (input as Record<string, unknown>).script
    ?? (input as Record<string, unknown>).code;
  if (typeof primary === 'string' && primary.trim()) return primary;
  if (Array.isArray(primary)) {
    const command = primary.filter((part): part is string => typeof part === 'string').join(' ');
    return command.trim() ? command : null;
  }
  return null;
}

function normalizedShellCommand(command: string): string {
  return command
    .replace(/\\+\r?\n/g, ' ')
    .replace(/["']?(?:git|git\.exe)["']?/gi, 'git')
    .replace(/\r?\n/g, ' ')
    .replace(/(?:&&|\|\||;|\||\(|\))/g, ' ');
}

const GIT_FLAG_CHAIN = String.raw`\bgit(?:\.exe)?(?:\s+(?:-{1,2}[^\s;&|()]+))*`;
const DESTRUCTIVE_GIT_OPERATIONS: ReadonlyArray<{
  operation: string;
  pattern: RegExp;
}> = [
  {
    operation: 'git force push',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+push(?:\\s+[^;&|()]+)*?\\s+(?:--force(?:-with-lease)?|-f)(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git force-delete branch',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+branch(?:\\s+[^;&|()]+)*?\\s+-D(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git rebase',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+rebase(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git clean',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+clean(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git reset --hard',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+reset(?:\\s+[^;&|()]+)*?\\s+--hard(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git checkout',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+checkout(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git restore',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+restore(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git rm',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+rm(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git stash',
    pattern: new RegExp(
      `${GIT_FLAG_CHAIN}\\s+stash(?:\\s+(?:push|save|pop|apply|drop|clear))?\\s*(?:$|[^;&|()])`,
      'i',
    ),
  },
  {
    operation: 'git worktree remove',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+worktree\\s+remove(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git filter-branch',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+filter-branch(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git filter-repo',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+filter-repo(?:\\s|$)`, 'i'),
  },
  {
    operation: 'git reflog expire',
    pattern: new RegExp(`${GIT_FLAG_CHAIN}\\s+reflog(?:\\s+[^;&|()]+)*?\\s+expire(?:\\s|$)`, 'i'),
  },
];

const DESTRUCTIVE_SHELL_DELETION_PATTERN = new RegExp(
  String.raw`(?<![^\s;&|(){}])(["']?)(?:rm|del|erase|unlink|Remove-Item|ri|rmdir|rd)(?:\.exe)?\1(?=$|[\s;&|(){}])`,
  'iy',
);

const DESTRUCTIVE_RUNTIME_DELETION_PATTERNS: ReadonlyArray<{
  operation: string;
  pattern: RegExp;
}> = [
  {
    operation: 'find deletion',
    pattern: /\bfind(?:\.exe)?(?:\s+[^;&|()]+)*?\s+(?:-delete|-exec\s+rm\b|-execdir\s+rm\b)/i,
  },
  {
    operation: 'xargs deletion',
    pattern: /\bxargs(?:\.exe)?(?:\s+[^;&|()]+)*?\s+rm\b/i,
  },
  {
    operation: 'Node.js deletion API',
    pattern: /\b(?:fs|node:fs)['"]?(?:\s*\.\s*)?(?:promises\s*\.\s*)?(?:rm|rmSync|unlink|unlinkSync|rimraf)\b/i,
  },
  {
    operation: 'rimraf API',
    pattern: /\brimraf(?:\.sync)?\s*\(/i,
  },
  {
    operation: 'Python deletion API',
    pattern: /\bos\s*\.\s*(?:remove|unlink|rmdir)\b|shutil\s*\.\s*rmtree\b|Path\s*\([^)]*\)\s*\.\s*unlink\b/i,
  },
];

const DESTRUCTIVE_MOVE_PATTERN = new RegExp(
  String.raw`(?:^|\s)(?:mv|move|Move-Item|mi|Rename-Item|ren|rename)(?:\.exe)?(?:\s|$)`,
  'i',
);

function hasShellOperation(
  command: string, platform: NodeJS.Platform, operation: 'delete' | 'truncate', scriptDepth = 0,
): boolean {
  // Keep literal text out of operator detection, while inspecting executable
  // substitutions inside double quotes. Use the original shell source here:
  // normalizedShellCommand removes parentheses needed to match substitutions.
  type Context =
    | { kind: 'code'; end?: ')' | '`'; depth: number }
    | { kind: 'quote'; quote: string; start: number; scriptPlatform?: NodeJS.Platform };
  const contexts: Context[] = [{ kind: 'code', depth: 0 }];
  const escape = platform === 'win32' ? '`' : '\\';
  const nullSink = platform === 'win32'
    ? /^(?:\$null|nul|"nul")(?=$|[\s;&|()<>])/i
    : /^(?:\/dev\/null|"\/dev\/null"|'\/dev\/null')(?=$|[\s;&|()<>])/;

  // A leading cat with only a quoted here-document reads literal stdin.
  // Resume scanning at its closing delimiter so later redirects still count.
  const literalInput = operation === 'truncate' && platform !== 'win32'
    ? command.match(/^[ \t]*(?:\/bin\/)?cat[ \t]+<<[ \t]*(["'])([a-zA-Z_][a-zA-Z0-9_]*)\1[ \t]*\n(?:[^\n]*\n)*?\2(?=\n|$)/)?.[0]
    : undefined;
  for (let i = literalInput?.length ?? 0; i < command.length; i += 1) {
    const context = contexts[contexts.length - 1]!;
    const char = command[i];
    if (context.kind === 'quote') {
      const single = context.quote.startsWith("'");
      const hereString = context.quote.length === 2;
      if (!single && char === escape) {
        // POSIX double quotes preserve backslashes before ordinary characters.
        if (platform === 'win32' || /[$`"\\\n]/.test(command[i + 1] ?? '')) i += 1;
        continue;
      }
      if (command.startsWith(context.quote, i) && (!hereString || command[i - 1] === '\n')) {
        if (platform === 'win32' && !hereString && single && command[i + 1] === "'") {
          i += 1; // PowerShell single-quoted strings escape a quote by doubling it.
          continue;
        }
        if (context.scriptPlatform) {
          // A quoted argument to a shell's -c/-Command is executable source,
          // unlike a quoted diagnostic or a Node/Python program string.
          let script = command.slice(context.start, i);
          if (!single) {
            script = platform === 'win32'
              ? script.replace(/`(.)/gs, '$1')
              : script.replace(/\\([$`"\\\n])/g, '$1');
          } else if (platform === 'win32') {
            script = script.replace(/''/g, "'");
          }
          if (scriptDepth >= 8 || hasShellOperation(script, context.scriptPlatform, operation, scriptDepth + 1)) return true;
        }
        contexts.pop();
        i += context.quote.length - 1;
      } else if (!single && char === '$' && command[i + 1] === '(') {
        contexts.push({ kind: 'code', end: ')', depth: 1 });
        i += 1;
      } else if (!single && platform !== 'win32' && char === '`') {
        contexts.push({ kind: 'code', end: '`', depth: 0 });
      }
      continue;
    }

    if (operation === 'delete') {
      DESTRUCTIVE_SHELL_DELETION_PATTERN.lastIndex = i;
      const quoted = char === '"' || char === "'";
      if (DESTRUCTIVE_SHELL_DELETION_PATTERN.test(command)
        && (!quoted || /(?:^|[\n;&|(){}])\s*$/.test(command.slice(0, i)))) return true;
    }
    if (context.end === '`' && char === '`') {
      contexts.pop();
    } else if (char === escape) {
      i += 1;
    } else if (char === '"' || char === "'") {
      const shellScript = command.slice(0, i).match(
        /(?:^|[\n;&|(){}])\s*(?:&\s*)?(?:env\s+)?["']?(?:[\w./\\:-]*[/\\])?(?:(bash|sh|zsh|dash|ksh|pwsh|powershell)(?:\.exe)?["']?\s+(?:-\S+\s+)*-(?:[a-z]*c|command)|cmd(?:\.exe)?["']?\s+(?:\/\S+\s+)*\/c)\s*$/i,
      );
      contexts.push({
        kind: 'quote', quote: char, start: i + 1,
        ...(shellScript ? {
          scriptPlatform: !shellScript[1] || /^(?:pwsh|powershell)$/i.test(shellScript[1]) ? 'win32' : 'linux',
        } : {}),
      });
    } else if (platform === 'win32' && char === '@' && /["']/.test(command[i + 1] ?? '')
      && /^[\t ]*\r?\n/.test(command.slice(i + 2))) {
      contexts.push({ kind: 'quote', quote: command[i + 1] + '@', start: i + 2 });
      i += 1;
    } else if (char === '$' && command[i + 1] === '(') {
      contexts.push({ kind: 'code', end: ')', depth: 1 });
      i += 1;
    } else if (platform !== 'win32' && char === '`') {
      contexts.push({ kind: 'code', end: '`', depth: 0 });
    } else if (context.end === ')' && char === '(') {
      context.depth += 1;
    } else if (context.end === ')' && char === ')') {
      if (--context.depth === 0) contexts.pop();
    } else if (operation === 'truncate' && char === '>') {
      if (command[i + 1] === '>') {
        i += 1; // Append redirection does not truncate an existing deliverable.
        continue;
      }
      const target = command.slice(i + 1).trimStart();
      if (!/^&(?:\d+|-)(?=$|[\s;&|()<>])/.test(target) && !nullSink.test(target)) return true;
    }
  }
  return false;
}

/**
 * Managed workspaces contain only the task's deliverables plus daemon-owned Git
 * metadata. A destructive cleanup can delete the task deliverables, regardless
 * of any linked-branch operation. Runtimes may report the command after
 * execution has started. File-deletion approval happens before deletion.
 */
export function findProjectOutputDestructiveCommandViolation(
  event: unknown,
  platform: NodeJS.Platform = process.platform,
): ProjectOutputDestructiveCommandViolation | null {
  const data = event as { type?: unknown; input?: unknown } | null | undefined;
  if (data?.type !== 'tool_use') return null;

  const requestedCommand = extractToolCommand(data.input);
  if (!requestedCommand) return null;
  const command = normalizedShellCommand(requestedCommand);

  for (const { operation, pattern } of DESTRUCTIVE_GIT_OPERATIONS) {
    if (pattern.test(command)) {
      return { requestedCommand, matchedOperation: operation };
    }
  }

  if (hasShellOperation(requestedCommand, platform, 'delete')) {
    return { requestedCommand, matchedOperation: 'shell deletion inside the managed output directory' };
  }

  for (const { operation, pattern } of DESTRUCTIVE_RUNTIME_DELETION_PATTERNS) {
    if (pattern.test(command)) {
      return { requestedCommand, matchedOperation: operation };
    }
  }

  if (DESTRUCTIVE_MOVE_PATTERN.test(command)) {
    return { requestedCommand, matchedOperation: 'shell move or rename inside the managed output directory' };
  }

  if (hasShellOperation(requestedCommand, platform, 'truncate')) {
    return { requestedCommand, matchedOperation: 'shell output truncation inside the managed output directory' };
  }

  return null;
}

/**
 * Managed Git workspaces use the task repository root as the deliverable root.
 * A plain project keeps using its normal project directory.
 */
export async function resolveProjectOutputContainmentRoot({
  projectsRoot,
  projectId,
  metadata,
  cwd,
}: ResolveProjectOutputContainmentRootInput): Promise<string | null> {
  if (!usesProjectGitWorktree(metadata as never)) return null;

  const outputRoot = resolveProjectDir(projectsRoot, projectId, metadata as never);
  if (!isSamePath(cwd, outputRoot)) return null;

  const worktreeRoot = resolveProjectWorktreeRoot(projectsRoot, projectId, metadata as never);
  const [adminPath, resolvedOutputRoot] = await Promise.all([
    stat(path.join(worktreeRoot, '.git')).catch(() => null),
    stat(outputRoot).catch(() => null),
  ]);
  if (!resolvedOutputRoot?.isDirectory()) return null;
  return adminPath?.isFile() || adminPath?.isDirectory()
    ? outputRoot
    : null;
}

export function findProjectOutputContainmentViolation(
  event: unknown,
  outputRoot: string | null,
  effectiveCwd: string,
): ProjectOutputContainmentViolation | null {
  if (!outputRoot) return null;
  const data = event as { type?: unknown; name?: unknown; input?: unknown } | null | undefined;
  if (data?.type !== 'tool_use' || typeof data.name !== 'string') return null;
  if (!WRITE_OR_EDIT_TOOL_NAMES.has(data.name)) return null;

  const requestedPath = extractToolFilePath(data.input);
  if (!requestedPath) return null;

  const requested = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(effectiveCwd, requestedPath);
  const resolvedPath = canonicalPathForWrite(requested);
  const relativeOutputPath = path
    .relative(canonicalDirPath(outputRoot), resolvedPath)
    .replace(/\\/gu, '/');
  if (
    !isInsideDir(canonicalDirPath(outputRoot), resolvedPath)
    || relativeOutputPath === '.git'
    || relativeOutputPath.startsWith('.git/')
    || relativeOutputPath === '.file-versions'
    || relativeOutputPath.startsWith('.file-versions/')
  ) {
      return { requestedPath, resolvedPath };
  }
  return null;
}
