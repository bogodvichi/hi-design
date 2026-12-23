param(
  [string]$Root = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
$rootPath = (Resolve-Path -LiteralPath $Root).Path
$files = Get-ChildItem -LiteralPath (Join-Path $rootPath 'app') -Recurse -File |
  Where-Object { $_.Extension -in @('.js', '.ts') }

$ok = 0
$miss = 0
$ext = 0
$re = [regex]'(?:\.\./)+(?:packages|assets)/[A-Za-z0-9._/-]+'

foreach ($f in $files) {
  $text = [IO.File]::ReadAllText($f.FullName)
  foreach ($m in $re.Matches($text)) {
    $abs = [IO.Path]::GetFullPath((Join-Path $f.DirectoryName $m.Value))
    $inside = $abs.StartsWith($rootPath + '\', [StringComparison]::OrdinalIgnoreCase)
    if (-not (Test-Path -LiteralPath $abs)) {
      $miss++
      'MISS ' + $f.FullName + ' -> ' + $m.Value
    } elseif (-not $inside) {
      $ext++
      'EXT ' + $f.FullName + ' -> ' + $m.Value
    } else {
      $ok++
    }
  }
}

'RESULT root=' + $rootPath + ' ok ' + $ok + ' miss ' + $miss + ' ext ' + $ext + ' files ' + $files.Count
