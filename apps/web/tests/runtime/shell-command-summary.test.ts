import { describe, expect, it } from 'vitest';
import { summarizeShellCommand } from '../../src/runtime/shell-command-summary';

const powerShell = (body: string) =>
  '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command ' +
  "'" + body.replaceAll("'", "'\"'\"'") + "'";

describe('summarizeShellCommand', () => {
  it('unwraps adjacent CLI-quoted arguments and keeps the operations in order', () => {
    const command = powerShell([
      "$root = 'C:\\workspace'; $text = Get-Content -Encoding UTF8 -LiteralPath 'src\\theme.css' | Select-Object -First 5",
      "rg -n 'search-secret|other' 'src\\layout.ts'",
      'pnpm --filter @open-design/web typecheck',
    ].join('\n'));

    expect(summarizeShellCommand(command)).toEqual({
      scriptLabel: 'tool.runPowerShellScript',
      operations: [
        { label: 'tool.readFile', detail: 'theme.css' },
        { label: 'tool.searchCode', detail: 'layout.ts' },
        { label: 'tool.checkTypes', detail: '@open-design/web' },
      ],
    });
  });

  it('uses visible operations while skipping PowerShell strings and comments', () => {
    const command = powerShell([
      '$snippet = @"',
      "Set-Content -Path 'pretend.ts' -Value 'text'",
      '"@',
      "# Get-Content 'ignored.ts'",
      '$description = "git diff; Get-Content hidden.ts"',
      "$line = 'Get-Content also-hidden.ts'",
      "[System.IO.File]::WriteAllText('output.html', $snippet)",
    ].join('\n'));

    expect(summarizeShellCommand(command).operations).toEqual([
      { label: 'tool.writeFile', detail: 'output.html' },
    ]);
  });

  it('extracts POSIX command targets without surfacing the search expression', () => {
    const command = '/bin/zsh -lc \'rg -n "private.key|other" "app src/main.ts" && npm run build\'';
    expect(summarizeShellCommand(command).operations).toEqual([
      { label: 'tool.searchCode', detail: 'main.ts' },
      { label: 'tool.runBuild', detail: 'npm' },
    ]);
  });

  it('handles CMD wrappers and simple package runners', () => {
    expect(summarizeShellCommand('cmd.exe /d /s /c "type src\\index.html && node --check src\\app.js"').operations).toEqual([
      { label: 'tool.readFile', detail: 'index.html' },
      { label: 'tool.checkSyntax', detail: 'app.js' },
    ]);
    expect(summarizeShellCommand('python -m pytest').operations).toEqual([
      { label: 'tool.runTests', detail: 'pytest' },
    ]);
  });

  it('keeps arbitrary scripts generic when their operation is unavailable', () => {
    expect(summarizeShellCommand('bash -lc \'cat <<EOF\nGet-Content hidden.ts\nEOF\'').operations).toEqual([
      { label: 'tool.runShellScript' },
    ]);
    expect(summarizeShellCommand(powerShell('Invoke-Custom -Key argument')).operations).toEqual([
      { label: 'tool.runPowerShellScript' },
    ]);
    expect(summarizeShellCommand('custom --key secret').operations).toEqual([
      { label: 'tool.runCommand' },
    ]);
  });
});
