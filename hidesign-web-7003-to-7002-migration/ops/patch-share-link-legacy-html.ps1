param(
  [string]$Target = 'D:\platform\hidesign-web\app\controller\api\share_link.js',
  [string]$BackupSuffix = '.bak-legacy-html-20261223'
)

# Adds the HDW_SHARE_KEEP_LEGACY_HTML switch to share_link.js.
# The switch is off unless the env var is set, so 7002 behaviour is unchanged.
# Byte-safe: the file is pure ASCII with LF endings, so it is read and written
# as UTF-8 without BOM and the line endings are preserved.

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Target)) { throw ("target not found: " + $Target) }

$backup = $Target + $BackupSuffix
if (-not (Test-Path -LiteralPath $backup)) {
  Copy-Item -LiteralPath $Target -Destination $backup -Force
  Write-Output ('BACKUP created: ' + $backup)
} else {
  Write-Output ('BACKUP kept: ' + $backup)
}

$beforeMd5 = (Get-FileHash -LiteralPath $Target -Algorithm MD5).Hash.ToLower()
$beforeLen = (Get-Item -LiteralPath $Target).Length
Write-Output ('BEFORE md5=' + $beforeMd5 + ' bytes=' + $beforeLen)

$text = [IO.File]::ReadAllText($Target, [Text.Encoding]::UTF8)

# 1. view(): gate the live re-render on the new helper.
$oldCall = 'if (preview) sourceHtml = await this._livePreview('
$newCall = 'if (preview && this._shouldLiveRender(preview)) sourceHtml = await this._livePreview('
if ($text.Contains($newCall)) {
  Write-Output 'SKIP call: already patched'
} else {
  $hits = ([regex]::Matches($text, [regex]::Escape($oldCall))).Count
  if ($hits -ne 1) { throw ("expected exactly 1 view() dispatch, found " + $hits) }
  $text = $text.Replace($oldCall, $newCall)
  Write-Output 'PATCHED call'
}

# 2. Insert the helper right above _livePreview.
$anchor = "  async _livePreview({ files, comments = [], overview, title = '' }) {"
$helper = @'
  // Legacy generate() blobs only carry inline `content`; the new generate() also
  // writes a static `url`. With HDW_SHARE_KEEP_LEGACY_HTML=1, historical shares are
  // served with their original template; only re-shared links render live.
  _shouldLiveRender(preview) {
    const keepLegacy = String(process.env.HDW_SHARE_KEEP_LEGACY_HTML || '').toLowerCase() === '1';
    if (!keepLegacy) return true;
    const files = Array.isArray(preview && preview.files) ? preview.files : [];
    return files.length > 0 && files.every(file => typeof (file && file.url) === 'string' && file.url.length > 0);
  }


'@
$helper = $helper -replace "`r`n", "`n"

if ($text.Contains('_shouldLiveRender(preview) {')) {
  Write-Output 'SKIP helper: already present'
} else {
  $hits = ([regex]::Matches($text, [regex]::Escape($anchor))).Count
  if ($hits -ne 1) { throw ("expected exactly 1 _livePreview anchor, found " + $hits) }
  $text = $text.Replace($anchor, ($helper + $anchor))
  Write-Output 'PATCHED helper'
}

# 3. Atomic replace: write a temp file next to the target, then rename over it.
$tmp = $Target + '.tmp-patch'
[IO.File]::WriteAllText($tmp, $text, (New-Object System.Text.UTF8Encoding($false)))
Move-Item -LiteralPath $tmp -Destination $Target -Force

$afterMd5 = (Get-FileHash -LiteralPath $Target -Algorithm MD5).Hash.ToLower()
$afterLen = (Get-Item -LiteralPath $Target).Length
Write-Output ('AFTER md5=' + $afterMd5 + ' bytes=' + $afterLen)

# 4. Self-check: the patched file must still parse as JavaScript.
$node = 'C:\nvm4w\nodejs\node.exe'
if (Test-Path -LiteralPath $node) {
  & $node --check $Target
  if ($LASTEXITCODE -ne 0) { throw 'node --check failed on the patched file' }
  Write-Output 'SYNTAX OK'
} else {
  Write-Output 'SYNTAX CHECK SKIPPED (node not found)'
}
