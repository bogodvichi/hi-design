@echo off
chcp 65001 >nul 2>&1
title GitHub Release Sync - Hi.Design
set "SCRIPT_DIR=%~dp0"
set "SYNC_ONLY="
if /i "%~1"=="--sync-only" set "SYNC_ONLY=1"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$m='PS'+'_BODY'; $c=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8); $c=$c -replace ('(?s)^.*?'+$m),''; Invoke-Expression $c"

echo.
pause
goto :EOF
::PS_BODY

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

try {

# --- Helper: sync metadata files from version dir to latest dir ---
# Cleans latest dir first, copies json metadata and index.html for quick
# browser access.
function Sync-LatestDir {
    param($VersionDir, $LatestDir)
    if (-not (Test-Path -LiteralPath $LatestDir)) {
        New-Item -ItemType Directory -Force -Path $LatestDir | Out-Null
    } else {
        Get-ChildItem -LiteralPath $LatestDir -File | Remove-Item -Force
    }
    $copied = 0
    # Copy json metadata files to latest
    Get-ChildItem -LiteralPath $VersionDir -File | Where-Object {
        $_.Extension -eq '.json'
    } | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $LatestDir $_.Name) -Force
        Write-Host "  $($_.Name) -> $LatestDir" -ForegroundColor Gray
        $copied++
    }
    # Copy the version directory's index.html directly to latest.
    $versionIndex = Join-Path $VersionDir 'index.html'
    if (Test-Path -LiteralPath $versionIndex) {
        Copy-Item -LiteralPath $versionIndex -Destination (Join-Path $LatestDir 'index.html') -Force
        Write-Host "  index.html -> $LatestDir" -ForegroundColor Gray
        $copied++
    }
    return $copied
}

function Test-InstallerOrPayloadAsset {
    param([string]$Name)
    if ($Name -like '*.sha256') { return $false }
    $Name -like '*.dmg' -or
        $Name -like '*.exe' -or
        $Name -like '*.msi' -or
        $Name -like '*.pkg' -or
        $Name -match '(?i)(^|[._-])payload([._-]|$)'
}

function Test-PayloadAsset {
    param([string]$Name)
    if ($Name -like '*.sha256') { return $false }
    return $Name -match '(?i)(^|[._-])payload([._-]|$)'
}

function Test-AssetDownloaded {
    param($Asset, $Directory)
    return (Get-AssetState -Asset $Asset -Directory $Directory) -eq 'ok'
}

# --- Helpers: retry / verification ---
function Test-TransientError {
    param([string]$Message)
    if ([string]::IsNullOrWhiteSpace($Message)) { return $false }
    return ($Message -match '(?i)HTTP\s+(408|425|429|500|502|503|504)\b') -or
        ($Message -match '(?i)returned an error:\s*\((408|425|429|500|502|503|504)\)') -or
        ($Message -match '(?i)timed?\s?out|timeout') -or
        ($Message -match '(?i)connection (was )?(reset|refused|aborted)') -or
        ($Message -match '(?i)error connecting to|unable to connect') -or
        ($Message -match '(?i)temporarily unavailable') -or
        ($Message -match '(?i)rate limit') -or
        ($Message -match '(?i)forcibly closed|closed by the remote|broken pipe') -or
        ($Message -match '(?i)secure channel|SSL')
}

# The message text is not a reliable signal: Invoke-RestMethod puts the response
# body in ErrorDetails, and a GitHub 5xx body carries no status code at all.
function Test-TransientStatus {
    param([int]$StatusCode)
    return $StatusCode -in @(408, 425, 429, 500, 502, 503, 504)
}

function Get-RetryDelaySeconds {
    param([int]$Attempt)
    $base = [Math]::Min(30, 3 * [Math]::Pow(2, $Attempt - 1))
    return [int]$base + (Get-Random -Minimum 0 -Maximum 3)
}

function Invoke-GitHubApi {
    param(
        [string]$Uri,
        [hashtable]$Headers,
        [int]$MaxAttempts = 0
    )
    if ($MaxAttempts -le 0) { $MaxAttempts = 5 }
    $lastError = $null
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        try {
            return Invoke-RestMethod -Uri $Uri -Headers $Headers -TimeoutSec 30
        } catch {
            $detail = $_.Exception.Message
            if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $detail = $_.ErrorDetails.Message }
            $lastError = $detail
            $status = 0
            $ex = $_.Exception
            if ($ex.PSObject.Properties['StatusCode'] -and $ex.StatusCode) {
                $status = [int]$ex.StatusCode
            } elseif ($ex.Response -and $ex.Response.StatusCode) {
                $status = [int]$ex.Response.StatusCode
            }
            $transient = (Test-TransientError -Message $detail) -or (Test-TransientStatus -StatusCode $status)
            if ($attempt -ge $MaxAttempts -or -not $transient) { throw }
            $delay = Get-RetryDelaySeconds -Attempt $attempt
            $shown = ($detail -replace '\s+', ' ').Trim()
            if ($status -gt 0) { $shown = "HTTP $status - $shown" }
            Write-Host "  GitHub API attempt $attempt/$MaxAttempts failed: $shown" -ForegroundColor Yellow
            Write-Host "  Retrying in $delay s..." -ForegroundColor DarkYellow
            Start-Sleep -Seconds $delay
        }
    }
    throw "GitHub API request failed: $lastError"
}

function Remove-PartialFile {
    param([string]$Path)
    foreach ($p in @($Path, "$Path.aria2")) {
        if (Test-Path -LiteralPath $p) {
            Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
        }
    }
}

# Companion "<asset>.sha256" files ship with the release. Their file name part
# is unreliable, so only the hash token is used.
function Get-GitHubAssetSha256 {
    param($Asset)
    $digestProperty = $Asset.PSObject.Properties['digest']
    if ($null -eq $digestProperty) {
        throw "GitHub asset $($Asset.name) has no SHA256 digest"
    }
    $digest = "$($digestProperty.Value)".ToLowerInvariant()
    if ($digest -match '^sha256:([0-9a-f]{64})$') {
        return $matches[1]
    }
    throw "GitHub asset $($Asset.name) has no valid SHA256 digest"
}

 # Get-FileHash comes from Microsoft.PowerShell.Utility, which is not resolvable
 # when a PowerShell 7 PSModulePath leaks into Windows PowerShell. Hashing via
 # .NET keeps verification working no matter how the script was launched.
 function Get-Sha256Hex {
     param([string]$Path)
     $sha = $null
     $stream = $null
     try {
         $sha = [System.Security.Cryptography.SHA256]::Create()
         $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
         $bytes = $sha.ComputeHash($stream)
         return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
     } finally {
         if ($stream) { $stream.Dispose() }
         if ($sha) { $sha.Dispose() }
     }
 }

function Test-DownloadedFile {
    param(
        [string]$Path,
        [int64]$ExpectedSize = 0,
        [string]$ExpectedSha256 = ''
    )
    if (-not (Test-Path -LiteralPath $Path)) {
        return [pscustomobject]@{ Ok = $false; SizeOk = $false; Reason = 'file missing' }
    }
    $actual = (Get-Item -LiteralPath $Path).Length
    if ($ExpectedSize -gt 0 -and $actual -ne $ExpectedSize) {
        return [pscustomobject]@{ Ok = $false; SizeOk = $false; Reason = "size mismatch ($actual != $ExpectedSize)" }
    }
    if ($ExpectedSha256) {
        try {
            $hash = Get-Sha256Hex -Path $Path
        } catch {
            return [pscustomobject]@{ Ok = $false; SizeOk = $true; Reason = "could not hash file ($($_.Exception.Message))" }
        }
        if ($hash -ne $ExpectedSha256) {
            return [pscustomobject]@{ Ok = $false; SizeOk = $true; Reason = "sha256 mismatch ($hash)" }
        }
    }
    return [pscustomobject]@{ Ok = $true; SizeOk = $true; Reason = '' }
}

# Existence alone is not enough: a truncated file or an error page saved by an
# older run must be re-downloaded instead of being treated as done forever.
function Get-AssetState {
    param($Asset, [string]$Directory)
    $path = Join-Path $Directory $Asset.name
    if (-not (Test-Path -LiteralPath $path)) { return 'missing' }
    $expected = 0
    if ($null -ne $Asset.size) { $expected = [int64]$Asset.size }
    if ($expected -gt 0 -and (Get-Item -LiteralPath $path).Length -ne $expected) { return 'size-mismatch' }
    return 'ok'
}

# --- Configuration (from config.json next to this script) ---
$configPath = Join-Path $env:SCRIPT_DIR 'config.json'
if (-not (Test-Path -LiteralPath $configPath)) { throw "Config file not found: $configPath" }
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
$Repo        = $config.repo
$Channel     = $config.channel
$downloadBase = $config.downloadBase
$token        = $config.token
$downloader  = $config.downloader
if (-not $downloader) { $downloader = 'auto' }

# --- Optional knobs (all default to the previous behaviour plus retry) ---
$MaxAttempts = 5
if ($config.maxAttempts) { $MaxAttempts = [int]$config.maxAttempts }
if ($MaxAttempts -lt 1) { $MaxAttempts = 1 }
$aria2cConnections = 16
if ($config.aria2cConnections) { $aria2cConnections = [int]$config.aria2cConnections }
$apiBase = 'https://api.github.com'
if ($config.apiBase) { $apiBase = "$($config.apiBase)".TrimEnd('/') }
if (-not $config.releaseTag -and $env:SYNC_ONLY -ne '1') { throw 'releaseTag is required for deployment.' }
if ($env:SYNC_ONLY -ne '1') {
    if ($Channel -ne 'beta' -and $Channel -ne 'stable') { throw 'channel must be beta or stable.' }
}
if ($config.releaseTag) {
    $ApiUrl = "$apiBase/repos/$Repo/releases/tags/$([Uri]::EscapeDataString($config.releaseTag))"
}

# --- Sync-only mode: skip API call, just refresh latest dir from existing files ---
$syncOnly = $env:SYNC_ONLY -eq '1'
if ($syncOnly) {
    Write-Host ''
    Write-Host '============================================' -ForegroundColor Cyan
    Write-Host '  Sync Latest Dir Only (no API call)'       -ForegroundColor Cyan
    Write-Host '============================================' -ForegroundColor Cyan
    Write-Host ''

    $anySynced = $false
    foreach ($ch in @('beta', 'stable')) {
        $vDir = Join-Path $downloadBase "$ch\versions"
        $lDir = Join-Path $downloadBase "$ch\latest"
        if (-not (Test-Path -LiteralPath $vDir)) { continue }

        $versionDirs = Get-ChildItem -LiteralPath $vDir -Directory | Sort-Object Name -Descending
        if (-not $versionDirs -or $versionDirs.Count -eq 0) { continue }

        $recentDir = $versionDirs[0]
        $verName   = $recentDir.Name

        $dirFiles = Get-ChildItem -LiteralPath $recentDir.FullName -File
        if (-not $dirFiles -or $dirFiles.Count -eq 0) { continue }

        Write-Host "Channel: $ch | Version: $verName" -ForegroundColor Magenta
        Write-Host "  Source: $($recentDir.FullName)" -ForegroundColor Gray

        $copied = Sync-LatestDir -VersionDir $recentDir.FullName -LatestDir $lDir
        Write-Host "  Synced $copied file(s) to $lDir" -ForegroundColor Green
        Write-Host ''
        $anySynced = $true
    }

    if (-not $anySynced) {
        Write-Host 'No version directories with content found.' -ForegroundColor Yellow
        Write-Host ''
    }

    Write-Host '============================================' -ForegroundColor Cyan
    Write-Host '  Sync complete (no downloads needed)'       -ForegroundColor Green
    Write-Host '============================================' -ForegroundColor Cyan
    return
}

# --- Detect aria2c (multi-thread CLI downloader) ---
$aria2cExe = $null
$cmd = Get-Command aria2c -ErrorAction SilentlyContinue
if ($cmd) { $aria2cExe = $cmd.Source }

# --- If not in PATH, check known install location ---
if (-not $aria2cExe) {
    $installDir = Join-Path $env:LOCALAPPDATA 'bin'
    $candidate = Join-Path $installDir 'aria2c.exe'
    if (Test-Path -LiteralPath $candidate) {
        $aria2cExe = $candidate
        $env:PATH = "$env:PATH;$installDir"
    }
}

# --- Auto-install aria2c if still not found (and not forced to curl) ---
if (-not $aria2cExe -and $downloader -ne 'curl') {
    Write-Host 'aria2c not found. Auto-installing...' -ForegroundColor Yellow
    try {
        $installDir  = Join-Path $env:LOCALAPPDATA 'bin'
        $aria2cUrl   = 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip'
        $zipPath     = Join-Path $env:TEMP 'aria2-install.zip'
        $extractDir  = Join-Path $env:TEMP 'aria2-extract'

        $p = Start-Process -FilePath 'curl.exe' -ArgumentList "-L --fail --retry 3 --progress-bar -o `"$zipPath`" `"$aria2cUrl`"" -NoNewWindow -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw "Download failed (exit $($p.ExitCode))" }

        if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force }
        Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

        $exe = Get-ChildItem $extractDir -Recurse -Filter 'aria2c.exe' | Select-Object -First 1
        if (-not $exe) { throw 'aria2c.exe not found in archive' }

        if (-not (Test-Path $installDir)) { New-Item -ItemType Directory -Force -Path $installDir | Out-Null }
        Copy-Item -LiteralPath $exe.FullName -Destination (Join-Path $installDir 'aria2c.exe') -Force
        $aria2cExe = Join-Path $installDir 'aria2c.exe'
        $env:PATH = "$env:PATH;$installDir"

        $userPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
        if (-not ($userPath.Split(';') -contains $installDir)) {
            $newPath = if ($userPath) { "$userPath;$installDir" } else { $installDir }
            [Environment]::SetEnvironmentVariable('PATH', $newPath, 'User')
        }

        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Remove-Item $extractDir -Recurse -Force -ErrorAction SilentlyContinue

        Write-Host "aria2c installed: $aria2cExe" -ForegroundColor Green
    } catch {
        Write-Host "Auto-install failed: $($_.Exception.Message)" -ForegroundColor Yellow
        Write-Host 'Falling back to curl.' -ForegroundColor Yellow
    }
}

# --- Determine downloader mode ---
# auto:  aria2c > curl
# aria2c / curl: force that mode
if ($downloader -eq 'auto') {
    if ($aria2cExe) { $dlMode = 'aria2c' } else { $dlMode = 'curl' }
} elseif ($downloader -eq 'aria2c') {
    if ($aria2cExe) { $dlMode = 'aria2c' }
   else { Write-Host 'aria2c not found, using curl.' -ForegroundColor Yellow; $dlMode = 'curl' }
} else {
    $dlMode = 'curl'
}

if ($dlMode -eq 'aria2c') {
    Write-Host "Downloader: aria2c ($aria2cConnections-thread, resume + retry) -> $aria2cExe" -ForegroundColor Green
} else {
    Write-Host 'Downloader: curl (resume + retry)' -ForegroundColor Green
}
Write-Host ''

# --- Step 1: Fetch the exact release ---
Write-Host ''
Write-Host '============================================' -ForegroundColor Cyan
Write-Host '  GitHub Release Sync - Hi.Design'           -ForegroundColor Cyan
Write-Host '============================================' -ForegroundColor Cyan
Write-Host ''
Write-Host 'Tip: --sync-only to refresh latest dir without API call' -ForegroundColor DarkGray
Write-Host ''
Write-Host "Repository: $Repo" -ForegroundColor Gray
Write-Host 'Fetching exact release from GitHub...'        -ForegroundColor Gray
Write-Host ''

$headers = @{
    'User-Agent' = 'od-release-sync'
    'Accept'     = 'application/vnd.github+json'
}
if ($token) { $headers['Authorization'] = "Bearer $token" }

try {
    $releaseList = Invoke-GitHubApi -Uri $ApiUrl -Headers $headers -MaxAttempts $MaxAttempts
    if (-not $releaseList) { throw 'No releases found for this repository.' }
    $release = $releaseList
    if ($release.draft) { throw "Release $($release.tag_name) is still a draft." }
} catch {
    $detail = $_.Exception.Message
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
        $detail = $_.ErrorDetails.Message
    }
    throw "GitHub API error: $detail"
}

$tagName = $release.tag_name
if (-not $tagName) { throw 'Could not determine release tag name.' }
if ($release.prerelease) { $releaseChannel = 'beta' } else { $releaseChannel = 'stable' }
if ($releaseChannel -ne $Channel) { throw "Release channel mismatch: $tagName is $releaseChannel, expected $Channel." }

if (-not $release.assets) { throw 'Latest release has no assets.' }
$assets = @($release.assets)

Write-Host "Release:       $tagName" -ForegroundColor Green
Write-Host "Total assets:   $($assets.Count)" -ForegroundColor Gray
Write-Host ''

$channel = $Channel
$versionsDir = Join-Path $downloadBase "$channel\versions"
$latestDir   = Join-Path $downloadBase "$channel\latest"
Write-Host "Channel:       $channel" -ForegroundColor Magenta
Write-Host "Versions dir:  $versionsDir" -ForegroundColor Gray
Write-Host "Latest dir:    $latestDir" -ForegroundColor Gray
Write-Host ''

# --- Set up URLs and version directory (file generation deferred until after download) ---
$urlBase = $config.urlBase
if (-not $urlBase) {
    Write-Host 'WARNING: urlBase not set in config.json; skipping announcement.' -ForegroundColor Yellow
} else {
    New-Item -ItemType Directory -Force -Path $versionsDir | Out-Null
    $versionDir = Join-Path $versionsDir $tagName
    New-Item -ItemType Directory -Force -Path $versionDir | Out-Null
    $dlUrlBase = "$urlBase/$channel/versions/$tagName"
    $pubDate = if ($release.published_at) { $release.published_at } else { $release.created_at }
    $platforms = @(
        @{ Label = 'Mac (Apple Silicon arm64)'; Match = 'mac-arm64' },
        @{ Label = 'Mac (Intel x64)';           Match = 'mac-x64' },
        @{ Label = 'Windows (x64)';              Match = 'win-x64' }
    )
}
Write-Host ''


# --- Split assets so small files are prepared before installers/payloads ---
$nonBinaryAssets = @($assets | Where-Object {
    -not (Test-InstallerOrPayloadAsset $_.name)
})
$smallAssets = @(
    @($nonBinaryAssets | Where-Object { $_.name -eq 'metadata.json' }) +
    @($nonBinaryAssets | Where-Object { $_.name -ne 'metadata.json' })
)
$largeWinInstallerAssets = @($assets | Where-Object {
    (Test-InstallerOrPayloadAsset $_.name) -and
    -not (Test-PayloadAsset $_.name) -and
    $_.name -match '(?i)win'
})
$largeWinPayloadAssets = @($assets | Where-Object {
    (Test-PayloadAsset $_.name) -and $_.name -match '(?i)win'
})
$largeMacInstallerAssets = @($assets | Where-Object {
    (Test-InstallerOrPayloadAsset $_.name) -and
    -not (Test-PayloadAsset $_.name) -and
    $_.name -match '(?i)mac'
})
$largeMacPayloadAssets = @($assets | Where-Object {
    (Test-PayloadAsset $_.name) -and $_.name -match '(?i)mac'
})
$largeOtherAssets = @($assets | Where-Object {
    (Test-InstallerOrPayloadAsset $_.name) -and
    $_.name -notmatch '(?i)win|mac'
})
$largeAssets = @(
    $largeWinInstallerAssets +
    $largeMacInstallerAssets +
    $largeWinPayloadAssets +
    $largeMacPayloadAssets +
    $largeOtherAssets
)

# --- Step 2: Prepare directories ---
$versionDir = Join-Path $versionsDir $tagName
New-Item -ItemType Directory -Force -Path $versionDir | Out-Null
New-Item -ItemType Directory -Force -Path $latestDir  | Out-Null

# --- Step 2b: Skip anything already stored on disk ---
# A file only counts as present when its size and GitHub-provided SHA256 match,
# so a truncated or error-page file is retried.
$assetStates = @{}
foreach ($a in $assets) {
    $assetStates[$a.name] = Get-AssetState -Asset $a -Directory $versionDir
}
foreach ($a in $assets) {
    if ($assetStates[$a.name] -ne 'ok') { continue }
    $sum = Get-GitHubAssetSha256 -Asset $a
    Write-Host "  Verifying $($a.name) against GitHub SHA256 ..." -ForegroundColor DarkGray
    $check = Test-DownloadedFile -Path (Join-Path $versionDir $a.name) -ExpectedSha256 $sum
    if (-not $check.Ok) { $assetStates[$a.name] = 'hash-mismatch' }
}
$missingSmall = @($smallAssets | Where-Object { $assetStates[$_.name] -ne 'ok' })
$missingLarge = @($largeAssets | Where-Object { $assetStates[$_.name] -ne 'ok' })
$existingSmall = @($smallAssets | Where-Object { $assetStates[$_.name] -eq 'ok' })
$existingLarge = @($largeAssets | Where-Object { $assetStates[$_.name] -eq 'ok' })

$mismatched = @($assets | Where-Object {
    $assetStates[$_.name] -ne 'ok' -and $assetStates[$_.name] -ne 'missing'
})
if ($mismatched.Count -gt 0) {
    Write-Host "$($mismatched.Count) local file(s) do not match GitHub -> will re-download:" -ForegroundColor Yellow
    foreach ($a in $mismatched) { Write-Host "  - $($a.name) ($($assetStates[$a.name]))" -ForegroundColor DarkGray }
    Write-Host ''
}

if ($existingSmall.Count -gt 0) {
    Write-Host "$($existingSmall.Count) small file(s) already present -> skipping download:" -ForegroundColor Green
    foreach ($a in $existingSmall) { Write-Host "  - $($a.name)" -ForegroundColor DarkGray }
    Write-Host ''
}
if ($existingLarge.Count -gt 0) {
    Write-Host "$($existingLarge.Count) installer/payload file(s) already present -> skipping download:" -ForegroundColor Green
    foreach ($a in $existingLarge) { Write-Host "  - $($a.name)" -ForegroundColor DarkGray }
    Write-Host ''
}
if ($missingSmall.Count -gt 0) {
    Write-Host "Missing $($missingSmall.Count) small file(s) -> download first:" -ForegroundColor Yellow
    foreach ($a in $missingSmall) { Write-Host "  - $($a.name)" -ForegroundColor DarkGray }
    Write-Host ''
}
# Installers and payloads are downloaded after metadata/checksums.
if ($missingLarge.Count -gt 0) {
    Write-Host "Missing $($missingLarge.Count) installer/payload file(s) -> will download:" -ForegroundColor Yellow
    foreach ($a in $missingLarge) { Write-Host "  - $($a.name)" -ForegroundColor DarkGray }
    Write-Host ''
}

# Temp buffer: each completed download is copied to the target immediately.
$tempDir = Join-Path $env:TEMP "hi-design-sync\$tagName"
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

Write-Host 'Output directories (created if missing):' -ForegroundColor Gray
Write-Host "  Assets:        $versionDir" -ForegroundColor Gray
Write-Host "  metadata.json: $latestDir" -ForegroundColor Gray
Write-Host "  Temp (buffer): $tempDir" -ForegroundColor DarkGray
Write-Host ''

$toFetch = $missingSmall.Count + $missingLarge.Count
Write-Host "Files to download: $toFetch (only missing ones)" -ForegroundColor Cyan
Write-Host "(existing files are skipped; each finished file is copied immediately)" -ForegroundColor DarkGray
Write-Host ''
Write-Host '--------------------------------------------' -ForegroundColor DarkGray
Write-Host ''

# --- Helper: download one file ---
function Invoke-Download {
    param(
        [string]$Url,
        [string]$DestPath,
        [int64]$ExpectedSize = 0,
        [string]$ExpectedSha256 = ''
    )
    $dir  = Split-Path -Parent $DestPath
    $file = Split-Path -Leaf $DestPath
    $lastError = 'unknown error'

    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        $needDownload = $true
        if (Test-Path -LiteralPath $DestPath) {
            $have = (Get-Item -LiteralPath $DestPath).Length
            if ($ExpectedSize -gt 0 -and $have -gt $ExpectedSize) {
                Write-Host "  Local file is larger than expected ($have > $ExpectedSize); restarting" -ForegroundColor Yellow
                Remove-PartialFile -Path $DestPath
            } elseif ($ExpectedSize -gt 0 -and $have -eq $ExpectedSize) {
                # A previous run finished it but the copy to the target failed.
                $needDownload = $false
            } elseif ($attempt -eq 1 -and -not $ExpectedSha256) {
                # Nothing can prove these bytes are the real asset: an older run
                # may have left an error page here, and resuming would keep it.
                Write-Host "  Unverified leftover partial ($have bytes); restarting from scratch" -ForegroundColor Yellow
                Remove-PartialFile -Path $DestPath
            }
        }

        if ($needDownload) {
            if ($attempt -gt 1) {
                Write-Host "  Attempt $attempt/$MaxAttempts (resuming)" -ForegroundColor Yellow
            }
            if ($dlMode -eq 'aria2c') {
                # -c resumes a partial file. --allow-overwrite=false is required:
                # with true, aria2c restarts from scratch when no control file exists.
                $dlArgs = '-c -x {3} -s {3} -k 1M --auto-file-renaming=false --allow-overwrite=false --file-allocation=none --max-tries=5 --retry-wait=3 --connect-timeout=30 --timeout=60 --lowest-speed-limit=1K -d "{0}" -o "{1}" "{2}"' -f $dir, $file, $Url, $aria2cConnections
                $p = Start-Process -FilePath $aria2cExe -ArgumentList $dlArgs -NoNewWindow -Wait -PassThru
            } else {
                # --fail turns an HTTP error page into a failure instead of a
                # "successful" garbage file; -C - resumes from the partial bytes.
                $dlArgs = '-L --fail --show-error -C - --connect-timeout 30 --speed-limit 1024 --speed-time 120 --progress-bar -o "{0}" "{1}"' -f $DestPath, $Url
                $p = Start-Process -FilePath 'curl.exe' -ArgumentList $dlArgs -NoNewWindow -Wait -PassThru
            }

            if ($p.ExitCode -ne 0) {
                $lastError = "exit code $($p.ExitCode)"
                Write-Host "  FAILED ($lastError)" -ForegroundColor Red
                if ($p.ExitCode -eq 33) {
                    # curl: server refused the resume range, start over.
                    Remove-PartialFile -Path $DestPath
                }
                if ($attempt -lt $MaxAttempts) {
                    $delay = Get-RetryDelaySeconds -Attempt $attempt
                    Write-Host "  Retrying in $delay s..." -ForegroundColor DarkYellow
                    Start-Sleep -Seconds $delay
                }
                continue
            }
        }

        $check = Test-DownloadedFile -Path $DestPath -ExpectedSize $ExpectedSize -ExpectedSha256 $ExpectedSha256
        if ($check.Ok) {
            Write-Host '  OK' -ForegroundColor Green
            return $true
        }

        $lastError = $check.Reason
        Write-Host "  VERIFY FAILED: $lastError" -ForegroundColor Red
        if ($check.SizeOk) {
            # Wrong content, not a truncation: resuming would keep the bad bytes.
            Remove-PartialFile -Path $DestPath
        }
        if ($attempt -lt $MaxAttempts) {
            $delay = Get-RetryDelaySeconds -Attempt $attempt
            Write-Host "  Retrying in $delay s..." -ForegroundColor DarkYellow
            Start-Sleep -Seconds $delay
        }
    }

    Write-Host "  GAVE UP after $MaxAttempts attempt(s): $lastError" -ForegroundColor Red
    return $false
}

# --- Step 4: Download small files first, then each installer/payload ---
$successCount = 0
$failCount    = 0
$idx          = 0
$failedNames  = @()

foreach ($asset in $missingSmall) {
    $idx++
    $url    = $asset.browser_download_url
    $sizeMB = [math]::Round($asset.size / 1MB, 1)

    Write-Host "[$idx/$toFetch] $($asset.name)  ($sizeMB MB)" -ForegroundColor Yellow

    $dlPath = Join-Path $tempDir $asset.name
    $expectedSha = Get-GitHubAssetSha256 -Asset $asset
    $ok = Invoke-Download -Url $url -DestPath $dlPath -ExpectedSize ([int64]$asset.size) -ExpectedSha256 $expectedSha
    if ($ok) {
        try {
            $dst = Join-Path $versionDir $asset.name
            Copy-Item -LiteralPath $dlPath -Destination $dst -Force
            Write-Host "  Copied -> $dst" -ForegroundColor Gray
            $successCount++
        } catch {
            Write-Host "  COPY FAILED: $($_.Exception.Message)" -ForegroundColor Red
            $failCount++
            $failedNames += $asset.name
        }
    } else {
        $failCount++
        $failedNames += $asset.name
    }
    Write-Host ''
}

# --- Step 6: Generate index.html before long installer/payload downloads ---
if ($failCount -eq 0) {
    # --- Generate download page after small files and metadata are present ---
    if ($urlBase) {
        $metadataPath = Join-Path $versionDir 'metadata.json'
        if (Test-Path -LiteralPath $metadataPath) {
            try {
                $metadata = Get-Content -Raw -LiteralPath $metadataPath | ConvertFrom-Json
                if ($metadata.releaseDate) { $pubDate = $metadata.releaseDate }
            } catch {
                Write-Host "WARNING: Could not read metadata.json; using GitHub release date." -ForegroundColor Yellow
            }
        }

        # --- Generate download page HTML (with OS auto-detection) ---
        $noteText = if ($channel -eq 'beta') {
            '如果本地已安装 Hi.Design beta 版本，打开应用后直接升级即可。'
        } else {
            '如果本地已安装 Hi.Design，打开应用后检查更新即可升级。'
        }

        # Build platform download links and JS DOWNLOADS object
        $platformHtml = @()
        $jsUrls = @()
        foreach ($p in $platforms) {
            $pa = @($assets | Where-Object {
                $_.name -match $p.Match -and ($_.name -like '*.dmg' -or $_.name -like '*.exe')
            })
            if ($pa.Count -eq 0) { continue }
            $platformHtml += "      <h3>$($p.Label)</h3>"
            $platformHtml += '      <ul>'
            foreach ($a in $pa) {
                $sizeStr = if ($a.size -ge 1MB) { "{0:N1} MB" -f ($a.size / 1MB) }
                           elseif ($a.size -ge 1KB) { "{0:N1} KB" -f ($a.size / 1KB) }
                           else { "$($a.size) B" }
                $url = "$dlUrlBase/$($a.name)"
                $platformHtml += "        <li><a href=`"$url`">$($a.name)</a> <small>$sizeStr</small></li>"
            }
            $platformHtml += '      </ul>'
            # First asset per platform goes into JS DOWNLOADS
            $a0 = $pa[0]
            $url0 = "$dlUrlBase/$($a0.name)"
            if ($p.Match -eq 'mac-arm64') { $jsUrls += "      macArm: '$url0'" }
            elseif ($p.Match -eq 'mac-x64') { $jsUrls += "      macX64: '$url0'" }
            elseif ($p.Match -eq 'win-x64') { $jsUrls += "      win: '$url0'" }
        }
        $jsDownloadsBlock = $jsUrls -join ",`n"

        $jsCode = @'
    (function(){
      var VERSION = '__VERSION__';
      var DOWNLOADS = {
__DOWNLOADS__
      };
      function detectMacArch() {
        var ua = navigator.userAgent;
        if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
          return navigator.userAgentData.getHighEntropyValues(['architecture','bitness'])
            .then(function(hints) {
              if (hints.architecture === 'arm') return { arch:'arm64', label:'Apple Silicon' };
              return { arch:'x64', label:'Intel' };
            })
            .catch(function() {
              var w = detectMacArchViaWebGL();
              return w || detectMacArchFallback(ua);
            });
        }
        var w = detectMacArchViaWebGL();
        if (w) return Promise.resolve(w);
        return Promise.resolve(detectMacArchFallback(ua));
      }
      function detectMacArchViaWebGL() {
        try {
          var c = document.createElement('canvas');
          var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
          if (!gl) return null;
          var ext = gl.getExtension('WEBGL_debug_renderer_info');
          if (!ext) return null;
          var r = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
          if (/Apple\s*M\d/i.test(r)) return { arch:'arm64', label:'Apple Silicon' };
          if (/Intel|AMD|Radeon/i.test(r)) return { arch:'x64', label:'Intel' };
          return null;
        } catch(e) { return null; }
      }
      function detectMacArchFallback(ua) {
        if (/\barm(?:64)?\b|\baarch64\b/i.test(ua)) return { arch:'arm64', label:'Apple Silicon' };
        return { arch:'arm64', label:'Apple Silicon' };
      }
      function getDownloadInfoAsync() {
        var ua = navigator.userAgent;
        var platform = navigator.platform || '';
        if (/Mac/i.test(platform) || /Macintosh/i.test(ua)) {
          return detectMacArch().then(function(result) {
            return {
              url: result.arch === 'arm64' ? DOWNLOADS.macArm : DOWNLOADS.macX64,
              label: result.label,
              fallback: result.arch === 'arm64' ? DOWNLOADS.macX64 : DOWNLOADS.macArm
            };
          });
        }
        if (/Win/i.test(platform) || /Windows/i.test(ua)) {
          return Promise.resolve({ url: DOWNLOADS.win, label:'Windows', fallback:null });
        }
        return Promise.resolve({ url: DOWNLOADS.macArm, label:'Apple Silicon', fallback:DOWNLOADS.macX64 });
      }
      getDownloadInfoAsync().then(function(info){
        var btn = document.getElementById('downloadBtn');
        var text = document.getElementById('downloadText');
        var meta = document.getElementById('downloadMeta');
        if (btn) { btn.href = info.url; }
        if (text) { text.textContent = '\u4e0b\u8f7d\u684c\u9762\u7aef'; }
        if (meta) { meta.textContent = '\u00b7 ' + info.label + ' \u00b7 ' + VERSION; }
      });
    })();
'@
        $jsCode = $jsCode.Replace('__VERSION__', $tagName).Replace('__DOWNLOADS__', $jsDownloadsBlock)

        $htmlLines = @(
            '<!DOCTYPE html>'
            '<html lang="zh-CN">'
            '<head>'
            '<meta charset="UTF-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
            "<title>Hi.Design $tagName ($channel) - download</title>"
            '<style>'
            ':root{--ink:#262626;--ink-mute:#595959;--ink-faint:#8c8c8c;--paper:#fafafa;--green:#63fe13;--line-soft:#f0f0f0;--sans:"Albert Sans","PingFang SC","Microsoft YaHei",sans-serif;--ease:cubic-bezier(.23,1,.32,1)}'
            '*{box-sizing:border-box}'
            'body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:16px;line-height:1.55;-webkit-font-smoothing:antialiased}'
            'a{color:inherit;text-decoration:none}'
            '.wrap{max-width:640px;margin:0 auto;padding:64px 32px}'
            'h1{font-size:1.8rem;margin:0 0 .2rem}'
            '.meta{color:var(--ink-faint);font-size:.9rem;margin-bottom:2rem}'
            '.btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:52px;padding:14px 28px;border:1px solid transparent;border-radius:999px;font-size:14px;font-weight:500;transition:transform .18s,box-shadow .18s,background .18s}'
            '.btn:hover{transform:translateY(-2px)}'
            '.btn-primary{position:relative;background:var(--ink);color:#fff;box-shadow:0 14px 26px -16px rgba(38,38,38,.42)}'
            '.btn-primary:hover{background:#111;box-shadow:0 18px 32px -16px rgba(38,38,38,.55)}'
            '.btn-primary::after{content:"";position:absolute;top:1px;right:3px;width:12px;height:12px;border:2px solid #fff;border-radius:50%;background:#ff3b30;transform:translate(45%,-45%);animation:pulse 1.8s var(--ease) infinite}'
            '@keyframes pulse{50%{box-shadow:0 0 0 7px rgba(255,59,48,0)}}'
            '.btn-meta{color:#bdbdbd}'
            '.note{color:var(--ink-mute);font-size:.9rem;margin:1.5rem 0 2rem}'
            '.platforms{margin-top:2rem}'
            '.platforms h3{font-size:1rem;margin:1.2rem 0 .4rem}'
            '.platforms ul{list-style:none;padding:0}'
            '.platforms li{padding:.4rem 0;border-bottom:1px solid var(--line-soft)}'
            '.platforms a{color:#06c;font-size:1rem}'
            '.platforms a:hover{text-decoration:underline}'
            '.platforms small{color:var(--ink-faint);margin-left:.5rem}'
            '@media(max-width:600px){.wrap{padding:32px 16px}.btn{width:100%}}'
            '</style>'
            '</head>'
            '<body>'
            '<div class="wrap">'
            "<h1>Hi.Design $tagName</h1>"
            "<div class=`"meta`">Channel: $channel | Release Date: $pubDate</div>"
            '<a class="btn btn-primary" id="downloadBtn" href="#" download>'
            '<span id="downloadText">download</span> '
            '<span class="btn-meta" id="downloadMeta"> </span>'
            '</a>'
            "<p class=`"note`">$noteText</p>"
            '<div class="platforms">'
        )
        $htmlLines += $platformHtml
        $htmlLines += @(
            '</div>'
            '</div>'
            '<script>'
            $jsCode
            '</script>'
            '</body>'
            '</html>'
        )
        $htmlPath = Join-Path $versionDir 'index.html'
        [System.IO.File]::WriteAllText($htmlPath, ($htmlLines -join [char]10) + [char]10, (New-Object System.Text.UTF8Encoding $false))
        Write-Host "Download page: $htmlPath" -ForegroundColor Green

        $legacyPage = Join-Path $versionDir "$tagName.html"
        $legacyMd = Join-Path $versionDir "$tagName.md"
        foreach ($legacyFile in @($legacyPage, $legacyMd)) {
            if (Test-Path -LiteralPath $legacyFile) {
                Remove-Item -LiteralPath $legacyFile -Force
                Write-Host "Removed legacy file: $legacyFile" -ForegroundColor DarkGray
            }
        }
    }

}

# --- Step 6b: installers and payloads ---
# Always attempted, even if a small file failed: one flaky checksum must not
# block the whole release. Publishing is still gated on $failCount -eq 0.
foreach ($asset in $missingLarge) {
    $idx++
    $url    = $asset.browser_download_url
    $sizeMB = [math]::Round($asset.size / 1MB, 1)

    Write-Host "[$idx/$toFetch] $($asset.name)  ($sizeMB MB)" -ForegroundColor Yellow

    $dlPath = Join-Path $tempDir $asset.name
    $expectedSha = Get-GitHubAssetSha256 -Asset $asset
    $ok = Invoke-Download -Url $url -DestPath $dlPath -ExpectedSize ([int64]$asset.size) -ExpectedSha256 $expectedSha
    if ($ok) {
        try {
            $dst = Join-Path $versionDir $asset.name
            Copy-Item -LiteralPath $dlPath -Destination $dst -Force
            Write-Host "  Copied -> $dst" -ForegroundColor Gray
            $successCount++
        } catch {
            Write-Host "  COPY FAILED: $($_.Exception.Message)" -ForegroundColor Red
            $failCount++
            $failedNames += $asset.name
        }
    } else {
        $failCount++
        $failedNames += $asset.name
    }
    Write-Host ''
}

# --- Step 7: Publish latest only after all requested downloads succeed ---
if ($failCount -eq 0) {
    # Sync metadata and index.html from version dir to latest dir.
    Write-Host '  --- Syncing to latest dir ---' -ForegroundColor DarkGray
    Sync-LatestDir -VersionDir $versionDir -LatestDir $latestDir
    Write-Host ''
    Write-Host 'All files copied to target directories.' -ForegroundColor Green
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
} else {
    Write-Host "$failCount download(s) failed." -ForegroundColor Yellow
    Write-Host 'Completed files remain in target directories.' -ForegroundColor Yellow
    Write-Host "Partial downloads kept in temp: $tempDir" -ForegroundColor DarkGray
    Write-Host 'Re-run the script to resume the missing files.' -ForegroundColor DarkGray
}


# --- Summary ---
Write-Host '--------------------------------------------' -ForegroundColor DarkGray
Write-Host '============================================' -ForegroundColor Cyan
if ($failCount -eq 0) {
    Write-Host "  All requested files present: $successCount downloaded, $($existingSmall.Count + $existingLarge.Count) already existed" -ForegroundColor Green
} else {
    Write-Host "  Finished: $successCount succeeded, $failCount failed" -ForegroundColor Yellow
    foreach ($n in $failedNames) { Write-Host "    failed: $n" -ForegroundColor Yellow }
}
Write-Host "  Version: $tagName" -ForegroundColor Gray
Write-Host "  Downloader: $dlMode" -ForegroundColor Gray
Write-Host '============================================' -ForegroundColor Cyan

} catch {
    Write-Host ''
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ''
}
