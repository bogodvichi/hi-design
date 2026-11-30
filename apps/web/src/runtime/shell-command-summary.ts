import type { Dict } from '../i18n/types';

type Operation = { label: keyof Dict; detail?: string | undefined };
type Shell = 'powershell' | 'posix' | 'cmd';

export type ShellCommandSummary = {
  operations: Operation[];
  scriptLabel: keyof Dict;
};

const SCRIPT_LABELS = {
  powershell: 'tool.runPowerShellScript',
  posix: 'tool.runShellScript',
  cmd: 'tool.runBatchScript',
} as const;

function executable(value: string): string {
  return value.split(/[\\/]/).at(-1)?.toLowerCase().replace(/\.(exe|cmd|bat)$/, '') ?? '';
}

// CLI transcripts can serialize one argv entry as adjacent quoted chunks
// (including shlex's single-quote escape), even when the child shell is pwsh.
function unwrapShellArgument(argument: string): string {
  if (!/^['"]/.test(argument)) return argument;
  const chunks = /'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/gys;
  let value = '';
  let length = 0;
  for (const chunk of argument.matchAll(chunks)) {
    length += chunk[0].length;
    value += chunk[1] ?? chunk[2]?.replace(/\\(["\\$])/g, '$1') ?? chunk[3] ?? '';
  }
  return length === argument.length ? value : argument;
}

function unwrapShell(command: string): { body: string; shell?: Shell } {
  const leading = /^(?:&\s+)?(?:"([^"]+)"|'([^']+)'|([a-z]:[\\/][^\r\n;|&]*?[\\/](?:pwsh|powershell|cmd|bash)\.exe)|(\S+))(?:[ \t]+|$)/i.exec(command);
  if (!leading) return { body: command };
  const program = executable(leading[1] ?? leading[2] ?? leading[3] ?? leading[4] ?? '');
  const args = command.slice(leading[0].length);
  const shell = /^(pwsh|powershell)$/.test(program) ? 'powershell'
    : /^(bash|zsh|sh)$/.test(program) ? 'posix'
      : program === 'cmd' ? 'cmd' : undefined;
  if (!shell) return { body: command };
  const commandFlag = shell === 'powershell' ? /(?:^|\s)-(?:command|c)\s+/i
    : shell === 'posix' ? /(?:^|\s)-[il]*c\s+/
      : /(?:^|\s)\/[ck]\s+/i;
  const match = commandFlag.exec(args);
  const body = match ? unwrapShellArgument(args.slice(match.index + match[0].length).trim()) : '';
  return { body, shell };
}

// Isolate shell statements for display only. Quoted arguments, comments and
// PowerShell here-strings may contain text that looks like a command.
function shellStatements(body: string, shell: Shell | undefined): string[] {
  const syntax = /@(["'])\r?\n[\s\S]*?(?:\r?\n[ \t]*\1@(?=\s|[;|&}]|$)|$)|<#(?:[^#]|#(?!>))*(?:#>|$)|'(?:''|[^'])*(?:'|$)|"(?:\x60[\s\S]|\\["\\]|[^"\x60])*(?:"|$)|[\x60\\^]\r?\n|\\['";|&]|(?<![^\s;|&{}])#[^\r\n]*|<<|[;|&\r\n]+|[{}]/g;
  const statements: string[] = [];
  let start = 0;
  for (const match of body.matchAll(syntax)) {
    const token = match[0];
    // The rest of a heredoc can contain arbitrary program text.
    if (token === '<<') return statements;
    if (shell === 'cmd' && token === ';') continue;
    const separator = /^[;|&\r\n]+$/.test(token) || (shell === 'powershell' && /^[{}]$/.test(token));
    if (!separator) continue;
    if (token === '&' && /^\s*(?:\$[\w:]+\s*=\s*)?$/.test(body.slice(start, match.index))) continue;
    statements.push(body.slice(start, match.index));
    start = match.index + token.length;
  }
  statements.push(body.slice(start));
  return statements;
}

function commandWords(statement: string): string[] {
  const words = statement.match(/'(?:''|[^'])*'|"(?:\x60[\s\S]|\\["\\]|[^"\x60])*"|[^\s,'"]+/g) ?? [];
  return words.map((word) => word.replace(/^(['"])([\s\S]*)\1$/, '$2'));
}

function pathName(value: string | undefined, allowDirectory = false): string | undefined {
  if (!value || /(?:[:][/\\]{2}|[$*?<>])/.test(value)) return undefined;
  const name = value.split(/[\\/]/).at(-1);
  if (!name || name.length > 100) return undefined;
  const pattern = allowDirectory ? /^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]*$/u : /^[\p{L}\p{N}_. ()-]*\.[\p{L}\p{N}_-]{1,16}$/u;
  return pattern.test(name) ? name : undefined;
}

function pathTarget(args: string[], allowDirectory = false): string | undefined {
  const pathOption = args.findIndex((arg) => /^-(?:literalpath|path)$/i.test(arg));
  if (pathOption >= 0) return pathName(args[pathOption + 1], allowDirectory);
  // Before a named path, only skip options whose value shape is known.
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') return pathName(args[index + 1], allowDirectory);
    if (!arg.startsWith('-')) return pathName(arg, allowDirectory);
    if (/^-(?:encoding|totalcount|tail|head|readcount|erroraction|algorithm|n)$/i.test(arg)) index++;
    else if (!/^(?:-raw|-force|-nonewline|-recurse|-file|-directory|-name|-f|-p|-e)$/i.test(arg)) return undefined;
  }
  return undefined;
}

function searchTarget(program: string, args: string[]): string | undefined {
  if (program === 'select-string') {
    const pathOption = args.findIndex((arg) => /^-(?:literalpath|path)$/i.test(arg));
    return pathOption < 0 ? undefined : pathName(args[pathOption + 1]);
  }
  if (program !== 'rg' && program !== 'grep') return undefined;
  const targets: string[] = [];
  let positionalPattern = !args.includes('--files');
  let options = true;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (options && arg === '--') {
      options = false;
    } else if (options && /^(?:-e|--regexp)$/.test(arg)) {
      index++;
      positionalPattern = false;
    } else if (options && /^(?:-g|--glob|--type|-t|--type-not|-T|-m|--max-count|--color)$/.test(arg)) {
      index++;
    } else if (options && arg.startsWith('-')) {
      if (!/^(?:-[nSiIlLwFxvHohcUuz]+|--(?:files|hidden|no-ignore|fixed-strings|line-number|ignore-case|no-heading))$/.test(arg)) return undefined;
    } else if (positionalPattern) {
      positionalPattern = false;
    } else {
      targets.push(arg);
    }
  }
  return targets.map((arg) => pathName(arg, true)).find((name) => name !== undefined);
}

function packageOperation(program: string, args: string[]): Operation | undefined {
  let target: string | undefined;
  if (/^(?:--filter|-F|--workspace|-w)$/.test(args[0] ?? '')) {
    const filter = args[1];
    if (filter && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(filter) && filter.length <= 100) target = filter;
    args = args.slice(2);
  }
  const action = /^(?:run|exec)$/.test(args[0] ?? '') ? args[1] : args[0];
  if (/^(?:test(?::[\w.-]+)?|vitest|jest|playwright)$/.test(action ?? '')) {
    return { label: 'tool.runTests', detail: target ?? program };
  }
  if (action === 'typecheck' || action === 'tsc') return { label: 'tool.checkTypes', detail: target };
  if (action === 'build') return { label: 'tool.runBuild', detail: target ?? program };
  return undefined;
}

function classifyInvocation(statement: string, shell: Shell | undefined): Operation | undefined {
  const expression = statement.trim().replace(/^\$[\w:]+\s*=\s*/, '');
  const invocation = expression.replace(/^&\s+/, '');
  if (shell === 'powershell' && invocation === expression && /^['"]/.test(invocation)) return undefined;
  const fileMethod = /^\[(?:System\.)?IO\.File\]::((?:Read|Write|Append)All(?:Text|Bytes|Lines))\s*\(([\s\S]*)/i.exec(invocation);
  if (fileMethod) {
    return {
      label: /^read/i.test(fileMethod[1]!) ? 'tool.readFile' : 'tool.writeFile',
      detail: pathName(commandWords(fileMethod[2]!)[0]),
    };
  }
  const [word = '', ...args] = commandWords(invocation);
  const program = executable(word);
  if ((program === 'rg' && args.includes('--files')) || /^(?:ls|dir|get-childitem|gci)$/.test(program)) {
    return { label: 'tool.listFiles', detail: program === 'rg' ? searchTarget(program, args) : pathTarget(args, true) };
  }
  if (/^(?:rg|grep|select-string|findstr)$/.test(program)) {
    return { label: 'tool.searchCode', detail: searchTarget(program, args) };
  }
  if (/^(?:cat|head|tail|get-content|gc|type)$/.test(program) || (program === 'sed' && args.includes('-n'))) {
    return { label: 'tool.readFile', detail: pathTarget(args) };
  }
  if (/^(?:set-content|add-content|out-file)$/.test(program)) {
    return { label: 'tool.writeFile', detail: pathTarget(args) };
  }
  if (program === 'get-filehash') return { label: 'tool.checkFileHash', detail: pathTarget(args) };
  if (/^(?:vitest|jest|pytest|playwright)$/.test(program)) return { label: 'tool.runTests', detail: program };
  if (/^(?:pnpm|npm|yarn|bun)$/.test(program)) return packageOperation(program, args);
  if (program === 'tsc') return { label: 'tool.checkTypes' };
  if (program === 'git' && /^(?:status|diff|log|show)$/.test(args[0] ?? '')) {
    return { label: 'tool.inspectGit', detail: 'git ' + args[0] };
  }
  if (program === 'node') {
    return args[0] === '--check' || args[0] === '-c'
      ? { label: 'tool.checkSyntax', detail: pathName(args[1]) }
      : { label: 'tool.runNodeScript', detail: pathName(args[0]) };
  }
  if (/^(?:python(?:3(?:\.\d+)?)?|py)$/.test(program)) {
    if (args[0] === '-m' && args[1] === 'pytest') return { label: 'tool.runTests', detail: 'pytest' };
    return { label: 'tool.runPythonScript', detail: pathName(args[0]) };
  }
  return undefined;
}

/** Summarize the operations visible in a persisted command without executing it. */
export function summarizeShellCommand(command: string): ShellCommandSummary {
  const { body, shell } = unwrapShell(command.trim());
  const scriptLabel = shell ? SCRIPT_LABELS[shell] : 'tool.runShellScript';
  const operations = new Map<string, Operation>();
  // Large generated scripts still have their complete command in details.
  if (body.length <= 16_384) {
    for (const statement of shellStatements(body, shell)) {
      const operation = classifyInvocation(statement, shell);
      if (operation) operations.set(operation.label + '\0' + (operation.detail ?? ''), operation);
    }
  }
  if (operations.size === 0) return { scriptLabel, operations: [{ label: shell ? scriptLabel : 'tool.runCommand' }] };
  return { scriptLabel, operations: [...operations.values()] };
}
