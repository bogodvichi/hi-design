import type { Dict } from '../i18n/types';

type Summary = { label: keyof Dict; detail?: string };

function basename(value: string): string {
  return value.split(/[\\/]/).at(-1) ?? '';
}

function unquote(value: string): string {
  return value.replace(/^(['"])([\s\S]*)\1$/, '$2');
}

function executable(value: string): string {
  return basename(unquote(value)).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
}

/** Summarize common commands for a collapsed tool card. Never evaluate them. */
export function summarizeShellCommand(command: string): Summary {
  let body = command.trimStart().slice(0, 4096).trimEnd();
  const leadingWord = /^(?:&\s+)?("[^"]+"|'[^']+'|[a-z]:[\\/][^\r\n;|&]*?[\\/](?:pwsh|powershell|cmd|bash)\.exe|\S+)(?:\s+|$)/i.exec(body);
  const wrapper = executable(leadingWord?.[1] ?? '');
  if (leadingWord && /^(bash|zsh|sh|powershell|pwsh|cmd)$/.test(wrapper)) {
    const wrapped = /(?:^|\s)(?:-[il]*c|-command|\/c)\s+([\s\S]+)$/i.exec(body.slice(leadingWord[0].length));
    if (wrapped?.[1]) body = unquote(wrapped[1].trim());
  }

  const tokens = body.split(/\r?\n/, 1)[0]?.match(/"[^"]*"|'[^']*'|[;|&]|[^\s;|&]+/g) ?? [];
  const boundary = tokens.findIndex(token => /^[;|&]$/.test(token));
  const argv = (boundary < 0 ? tokens : tokens.slice(0, boundary)).map(unquote);
  const program = executable(argv[0] ?? '');
  const args = argv.slice(1);
  if ((program === 'rg' && args.includes('--files')) || /^(ls|dir|get-childitem|gci)$/.test(program)) {
    return { label: 'tool.listFiles' };
  }
  if (/^(rg|grep|select-string|findstr)$/.test(program)) return { label: 'tool.searchCode' };

  if (/^(cat|head|tail|get-content|gc)$/.test(program) || (program === 'sed' && args.includes('-n'))) {
    // Only show a simple filename. Full paths, arbitrary arguments and URLs
    // stay in the expanded details.
    const file = args.find(arg => !arg.startsWith('-') && !arg.includes('://')
      && /^[\p{L}\p{N}_. -]+\.[\p{L}\p{N}_-]{1,16}$/u.test(basename(arg)));
    return { label: 'tool.readFile', ...(file ? { detail: basename(file) } : {}) };
  }

  if (/^(vitest|jest|pytest|playwright)$/.test(program)) {
    return { label: 'tool.runTests', detail: program };
  }
  if (/^(pnpm|npm|yarn)$/.test(program)) {
    const commandArgs = program === 'pnpm' && (args[0] === '--filter' || args[0] === '-F')
      ? args.slice(2)
      : args;
    const action = commandArgs[0] === 'run' ? commandArgs[1] : commandArgs[0];
    if (action === 'test') return { label: 'tool.runTests', detail: program };
    if (action === 'typecheck') return { label: 'tool.checkTypes' };
  }
  if (program === 'git' && /^(status|diff|log|show)$/.test(args[0] ?? '')) {
    return { label: 'tool.inspectGit', detail: `git ${args[0]}` };
  }
  return { label: 'tool.runCommand' };
}
