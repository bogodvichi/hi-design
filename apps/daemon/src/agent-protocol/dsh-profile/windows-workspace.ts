import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const preparing = new Map<string, Promise<void>>();

// Harness's Windows sandbox needs WRITE_OWNER to set a mandatory integrity
// label. Directory ownership alone provides WRITE_DAC, but not WRITE_OWNER.
const prepareWorkspaceAcl = `
$ErrorActionPreference = 'Stop'
$workspace = $env:OD_DSH_WINDOWS_WORKSPACE
$directory = [IO.DirectoryInfo]::new($workspace)
$reparsePoint = [IO.FileAttributes]::ReparsePoint
if (-not $directory.Exists -or ($directory.Attributes -band $reparsePoint) -or
    ($directory.Parent.Attributes -band $reparsePoint)) { return }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$acl = $directory.GetAccessControl('Access,Owner')
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { return }

$writeOwner = [Security.AccessControl.FileSystemRights]::TakeOwnership
$canWriteOwner = $false
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if (-not ($rule.FileSystemRights -band $writeOwner) -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
    if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Deny) { return }
    if ($rule.IdentityReference.Value -eq $sid.Value -or $principal.IsInRole($rule.IdentityReference)) {
        $canWriteOwner = $true
    }
}
if ($canWriteOwner) { return }

# /L addresses the named directory itself. The new ACE applies to this root only.
& ([IO.Path]::Combine($PSHOME, '..', '..', 'icacls.exe')) $workspace /L /grant ('*' + $sid.Value + ':(WO)')
exit $LASTEXITCODE
`;

export async function prepareDshWindowsWorkspace(workspace: string): Promise<void> {
  if (process.platform !== 'win32') return;
  const existing = preparing.get(workspace);
  if (existing) return existing;

  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const preparation = execFileAsync(powershell, [
    '-NoProfile', '-NonInteractive', '-Command', prepareWorkspaceAcl,
  ], {
    cwd: system32,
    env: { ...process.env, OD_DSH_WINDOWS_WORKSPACE: workspace },
    windowsHide: true,
    timeout: 10_000,
  }).then(() => undefined);
  preparing.set(workspace, preparation);
  try {
    await preparation;
  } finally {
    preparing.delete(workspace);
  }
}
