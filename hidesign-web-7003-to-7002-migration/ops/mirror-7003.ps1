param(
  [string]$Src = 'D:\platform\hidesign-web',
  [string]$Dst = 'E:\platform\hidesign-web-offical'
)

# Mirrors the 25 app files that differ between the 7002 mirror source and the
# 7003 migration target, then the built-in packages/ and assets/ trees.
# 7002 is read-only here; 7002 .bak files are never copied.
$ErrorActionPreference = 'Stop'

$files = @(
  'app\router.js'
  'app\utils\workspace-access.js'
  'app\controller\api\team.js'
  'app\controller\api\share_link.js'
  'app\controller\api\comment.js'
  'app\controller\api\resource.js'
  'app\controller\api\team_project.js'
  'app\controller\api\community.js'
  'app\controller\api\himind_sso.js'
  'app\controller\api\community_resources.js'
  'app\utils\community-resource-migration.js'
  'app\utils\share-review-oa.js'
  'app\utils\share-assets.ts'
  'app\utils\share-preview-comments.ts'
  'app\utils\preview-template.ts'
  'app\utils\workspace-library.ts'
  'app\utils\workspace-library-text.ts'
  'app\utils\workspace-overview.ts'
  'app\utils\workspace-overview-share.ts'
  'app\utils\workspace-overview-review-archive.ts'
  'app\utils\workspace-overview-review-external.ts'
  'app\utils\workspace-overview-review-manuscript.ts'
  'app\utils\workspace-overview-review-navigation.ts'
  'app\utils\workspace-task-files.ts'
  'app\data\preview_template.html'
)

function Get-Md5([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm MD5).Hash.ToLower() }

'=== STAGE 1: app files'
$bad = 0
foreach ($f in $files) {
  $s = Join-Path $Src $f
  $d = Join-Path $Dst $f
  if (-not (Test-Path -LiteralPath $s)) { 'SRC_MISSING ' + $f; $bad++; continue }
  $dir = Split-Path -Parent $d
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Copy-Item -LiteralPath $s -Destination $d -Force
  $hs = Get-Md5 $s
  $hd = Get-Md5 $d
  if ($hs -ne $hd) { 'MD5_MISMATCH ' + $f; $bad++ } else { 'OK ' + $hd + '  ' + $f }
}
'STAGE1 files=' + $files.Count + ' bad=' + $bad

'=== STAGE 2: recheck app files'
$bad2 = 0
foreach ($f in $files) {
  if ((Get-Md5 (Join-Path $Src $f)) -ne (Get-Md5 (Join-Path $Dst $f))) { 'RECHECK_DIFF ' + $f; $bad2++ }
}
'STAGE2 files=' + $files.Count + ' diffs=' + $bad2

'=== STAGE 3: packages + assets'
foreach ($top in @('packages', 'assets')) {
  $s = Join-Path $Src $top
  $d = Join-Path $Dst $top
  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
  robocopy $s $d /E /NFL /NDL /NJH /NJS /NP | Out-Null
  'robocopy ' + $top + ' exit=' + $LASTEXITCODE
}

$res = @()
foreach ($top in @('packages', 'assets')) {
  $res += Get-ChildItem -LiteralPath (Join-Path $Src $top) -Recurse -File
}
$bad3 = 0
foreach ($f in $res) {
  $rel = $f.FullName.Substring($Src.Length + 1)
  $t = Join-Path $Dst $rel
  if (-not (Test-Path -LiteralPath $t)) { 'RES_MISSING ' + $rel; $bad3++; continue }
  if ((Get-Md5 $f.FullName) -ne (Get-Md5 $t)) { 'RES_DIFF ' + $rel; $bad3++ }
}
'STAGE3 files=' + $res.Count + ' diffs=' + $bad3

'=== SUMMARY bad1=' + $bad + ' bad2=' + $bad2 + ' bad3=' + $bad3
