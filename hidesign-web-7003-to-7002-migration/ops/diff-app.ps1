param(
  [string]$Src = 'D:\platform\hidesign-web',
  [string]$Dst = 'E:\platform\hidesign-web-offical'
)

$ErrorActionPreference = 'Stop'

# Compare the app/ tree of the mirror source (7002) with the migration target
# (7003). app/public holds generated share bundles (tens of GB) and is skipped.
function Get-AppMap([string]$root) {
  $map = @{}
  $appDir = Join-Path $root 'app'
  Get-ChildItem -LiteralPath $appDir -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($root.Length + 1)
    $parts = $rel -split '\\'
    if ($parts.Count -gt 1 -and $parts[1] -eq 'public') { return }
    if ($parts -contains 'node_modules') { return }
    $map[$rel] = (Get-FileHash -LiteralPath $_.FullName -Algorithm MD5).Hash.ToLower()
  }
  return $map
}

$srcMap = Get-AppMap $Src
$dstMap = Get-AppMap $Dst

$missing = New-Object System.Collections.ArrayList
$diff = New-Object System.Collections.ArrayList
$same = 0
foreach ($k in $srcMap.Keys) {
  if (-not $dstMap.ContainsKey($k)) { [void]$missing.Add($k) }
  elseif ($dstMap[$k] -ne $srcMap[$k]) { [void]$diff.Add($k) }
  else { $same++ }
}

$extra = New-Object System.Collections.ArrayList
foreach ($k in $dstMap.Keys) {
  if (-not $srcMap.ContainsKey($k)) { [void]$extra.Add($k) }
}

'=== src files: ' + $srcMap.Count
'=== dst files: ' + $dstMap.Count
'=== identical: ' + $same
'=== MISSING in dst (' + $missing.Count + '):'
$missing | Sort-Object | ForEach-Object { '  M ' + $_ }
'=== DIFFERENT (' + $diff.Count + '):'
$diff | Sort-Object | ForEach-Object { '  D ' + $_ }
'=== EXTRA in dst (' + $extra.Count + '):'
$extra | Sort-Object | ForEach-Object { '  X ' + $_ }

foreach ($top in @('packages', 'assets')) {
  $s = Join-Path $Src $top
  $d = Join-Path $Dst $top
  $sc = if (Test-Path -LiteralPath $s) { (Get-ChildItem -LiteralPath $s -Recurse -File).Count } else { -1 }
  $dc = if (Test-Path -LiteralPath $d) { (Get-ChildItem -LiteralPath $d -Recurse -File).Count } else { -1 }
  '=== ' + $top + ': src=' + $sc + ' dst=' + $dc
}
