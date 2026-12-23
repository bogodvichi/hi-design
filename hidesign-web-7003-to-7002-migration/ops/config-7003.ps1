param(
  [string]$Root = 'E:\platform\hidesign-web-offical'
)

# Stage 5 of the 7003 migration: the three configuration changes that must NOT
# come from the 7002 mirror (review origin port, review key, launcher env).
$ErrorActionPreference = 'Stop'

function Has-Bom([string]$p) {
  $b = [IO.File]::ReadAllBytes($p)
  return ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF)
}

function Write-Text([string]$p, [string]$text, [bool]$bom) {
  $tmp = $p + '.tmp-cfg'
  [IO.File]::WriteAllText($tmp, $text, (New-Object System.Text.UTF8Encoding($bom)))
  Move-Item -LiteralPath $tmp -Destination $p -Force
}

function Md5([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm MD5).Hash.ToLower() }

'=== A: comment.js review origin'
$commentPath = Join-Path $Root 'app\controller\api\comment.js'
$cbak = $commentPath + '.bak-port-20261223'
if (-not (Test-Path -LiteralPath $cbak)) {
  Copy-Item -LiteralPath $commentPath -Destination $cbak -Force
  'BACKUP ' + $cbak
}
$bom = Has-Bom $commentPath
$text = [IO.File]::ReadAllText($commentPath, [Text.Encoding]::UTF8)
$old = 'http://127.0.0.1:7002'
$new = 'http://127.0.0.1:7003'
if ($text.Contains($new) -and -not $text.Contains($old)) {
  'SKIP comment.js already points at 7003'
} else {
  $hits = ([regex]::Matches($text, [regex]::Escape($old))).Count
  if ($hits -ne 1) { throw ('expected exactly 1 occurrence of ' + $old + ', found ' + $hits) }
  Write-Text $commentPath $text.Replace($old, $new) $bom
  'PATCHED comment.js'
}
'comment.js md5=' + (Md5 $commentPath)

'=== B: review key'
$keyPath = Join-Path $Root 'config\.hdw-share-review-key'
if (Test-Path -LiteralPath $keyPath) {
  'KEY already exists, keeping it'
} else {
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  $bytes = New-Object byte[] 48
  $rng.GetBytes($bytes)
  [IO.File]::WriteAllText($keyPath, [Convert]::ToBase64String($bytes), [Text.Encoding]::ASCII)
  'KEY created'
}
$keyLen = (Get-Item -LiteralPath $keyPath).Length
'KEY bytes=' + $keyLen
icacls $keyPath /inheritance:r /grant:r 'HIK\pubSPDD004:(F)' 'NT AUTHORITY\SYSTEM:(F)' | Out-Null
'ACL exit=' + $LASTEXITCODE

'=== C: launcher env'
$startPath = Join-Path $Root 'start-hidesign-web.cmd'
$sbak = $startPath + '.bak-review-env-20261223'
if (-not (Test-Path -LiteralPath $sbak)) {
  Copy-Item -LiteralPath $startPath -Destination $sbak -Force
  'BACKUP ' + $sbak
}
$bom2 = Has-Bom $startPath
$text2 = [IO.File]::ReadAllText($startPath, [Text.Encoding]::UTF8)
if ($text2.Contains('HDW_SHARE_REVIEW_SECRET')) {
  'SKIP launcher already patched'
} else {
  $nl = if ($text2.Contains("`r`n")) { "`r`n" } else { "`n" }
  $anchor = 'call C:\nvm4w\nodejs\npm.cmd run start'
  $hits2 = ([regex]::Matches($text2, [regex]::Escape($anchor))).Count
  if ($hits2 -ne 1) { throw ('expected exactly 1 npm start anchor, found ' + $hits2) }
  $lines = @(
    'set "HDW_SHARE_REVIEW_SECRET="',
    'set /p "HDW_SHARE_REVIEW_SECRET=" < "%~dp0config\.hdw-share-review-key"',
    'if not defined HDW_SHARE_REVIEW_SECRET exit /b 45',
    'set "HDW_SHARE_ACCOUNT_LOGIN_ENABLED=true"',
    'set "HDW_SHARE_KEEP_LEGACY_HTML=1"'
  )
  $block = ($lines -join $nl) + $nl
  Write-Text $startPath $text2.Replace($anchor, ($block + $anchor)) $bom2
  'PATCHED start-hidesign-web.cmd'
}
'start md5=' + (Md5 $startPath)

'=== D: verify'
$i = 0
$all = [IO.File]::ReadAllLines($startPath)
foreach ($l in $all) { $i++; if ($i -ge ($all.Count - 7)) { '{0}: {1}' -f $i, $l } }
$j = 0
foreach ($l in [IO.File]::ReadAllLines($commentPath)) { $j++; if ($l -like '*LOCAL_REVIEW_ORIGIN =*') { 'comment.js {0}: {1}' -f $j, $l } }
'KEY len check (bytes)=' + $keyLen + ' expected>=32'
