import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { prepareDshWindowsWorkspace } from '../../src/agent-protocol/dsh-profile/windows-workspace.js';

const execFileAsync = promisify(execFile);

async function runPowerShell(workspace: string, script: string): Promise<string> {
  const { stdout } = await execFileAsync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'\n${script}`,
  ], {
    env: { ...process.env, TEST_DSH_WORKSPACE: workspace },
    windowsHide: true,
    timeout: 5_000,
  });
  return stdout.trim();
}

describe.skipIf(process.platform !== 'win32')('DeepSeek Harness workspace ACL', () => {
  it('grants WRITE_OWNER only to the task directory owner and only on the root', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'dsh workspace '));
    try {
      await runPowerShell(workspace, `
$workspace = $env:TEST_DSH_WORKSPACE
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [IO.Directory]::GetAccessControl($workspace)
$acl.SetAccessRuleProtection($true, $false)
$acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $sid, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
[IO.Directory]::SetAccessControl($workspace, $acl)
`);
      const child = path.join(workspace, 'child');
      await mkdir(child);
      const readOwnerGrants = (directory: string) => runPowerShell(directory, `
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$acl = [IO.Directory]::GetAccessControl($env:TEST_DSH_WORKSPACE)
$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
    Where-Object { $_.IdentityReference.Value -eq $sid -and ($_.FileSystemRights -band 0x80000) })
$rules.Count
`);
      expect(await readOwnerGrants(workspace)).toBe('0');

      await Promise.all([prepareDshWindowsWorkspace(workspace), prepareDshWindowsWorkspace(workspace)]);
      await prepareDshWindowsWorkspace(workspace);

      expect(await readOwnerGrants(workspace)).toBe('1');
      expect(await readOwnerGrants(child)).toBe('0');
    } finally {
      await rm(workspace, { force: true, recursive: true });
    }
  }, 20_000);
});
