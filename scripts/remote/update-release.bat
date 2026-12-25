@echo off
chcp 65001 >nul 2>&1
title Update Releases Page - Hi.Design
set "SCRIPT_DIR=%~dp0"
set "NO_PAUSE="
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$m='PS'+'_BODY'; $c=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8); $c=$c -replace ('(?s)^.*?'+$m),''; Invoke-Expression $c"

if not defined NO_PAUSE (
    echo.
    pause
)
goto :EOF
::PS_BODY

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Format-ChinaDate {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $Value }
    try {
        return [DateTimeOffset]::Parse($Value).ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd HH:mm')
    } catch {
        return $Value
    }
}

try {

# --- Configuration (from config.json next to this script) ---
$configPath = Join-Path $env:SCRIPT_DIR 'config.json'
if (-not (Test-Path -LiteralPath $configPath)) { throw "Config file not found: $configPath" }
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
$Repo         = $config.repo
$downloadBase = $config.downloadBase
$token        = $config.token
$urlBase      = $config.urlBase
$ApiUrl       = "https://api.github.com/repos/$Repo/releases?per_page=100"

Write-Host ''
Write-Host '============================================' -ForegroundColor Cyan
Write-Host '  Update Releases Page - Hi.Design'           -ForegroundColor Cyan
Write-Host '============================================' -ForegroundColor Cyan
Write-Host ''
Write-Host "Repository: $Repo" -ForegroundColor Gray
Write-Host ''

if (-not $urlBase) {
    Write-Host 'WARNING: urlBase not set in config.json; cannot generate release pages.' -ForegroundColor Yellow
    return
}

# --- Fetch all releases from GitHub API (for release notes) ---
$notesMap = @{}
try {
    Write-Host 'Fetching release notes from GitHub...' -ForegroundColor Gray
    $headers = @{
        'User-Agent' = 'od-release-sync'
        'Accept'     = 'application/vnd.github+json'
    }
    if ($token) { $headers['Authorization'] = "Bearer $token" }

    $releaseList = Invoke-RestMethod -Uri $ApiUrl -Headers $headers -TimeoutSec 30
    $releaseCount = @($releaseList).Count
    foreach ($rel in @($releaseList)) {
        $tag = $rel.tag_name
        $body = $rel.body
        if (-not $body) { $body = '' }
        $notesMap[$tag] = $body
        # Also store without 'v' prefix for flexible matching
        $tagNoV = $tag -replace '^v', ''
        if ($tagNoV -ne $tag) { $notesMap[$tagNoV] = $body }
    }
    Write-Host "Fetched $releaseCount release(s) from GitHub." -ForegroundColor Green
} catch {
    $detail = $_.Exception.Message
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
        $detail = $_.ErrorDetails.Message
    }
    Write-Host "WARNING: Could not fetch release notes: $detail" -ForegroundColor Yellow
    Write-Host 'Release notes will show "暂无".' -ForegroundColor Yellow
}
Write-Host ''

# --- Process each channel ---
$channels = @('beta', 'stable')
$totalGenerated = 0

foreach ($channel in $channels) {
    $versionsDir = Join-Path $downloadBase "$channel\versions"
    if (-not (Test-Path -LiteralPath $versionsDir)) { continue }

    Write-Host "--- Channel: $channel ---" -ForegroundColor Magenta
    Write-Host "  Versions dir: $versionsDir" -ForegroundColor Gray

    $versionDirs = Get-ChildItem -LiteralPath $versionsDir -Directory | Sort-Object Name -Descending
    if (-not $versionDirs -or $versionDirs.Count -eq 0) {
        Write-Host '  No version directories found, skipping.' -ForegroundColor DarkGray
        continue
    }

    $releasesData = @()

    foreach ($vd in $versionDirs) {
        $verName = $vd.Name
        $verPath = $vd.FullName

        # Use the downloaded metadata.json as the source for release data.
        $releaseDate = ''
        $metadata = $null
        $metadataPath = Join-Path $verPath 'metadata.json'
        if (Test-Path -LiteralPath $metadataPath) {
            try {
                $metadata = Get-Content -Raw -LiteralPath $metadataPath | ConvertFrom-Json
                if ($metadata.releaseDate) { $releaseDate = Format-ChinaDate ([string]$metadata.releaseDate) }
            } catch {
                Write-Host "  WARNING: Could not read metadata.json for $verName : $($_.Exception.Message)" -ForegroundColor Yellow
            }
        }

        $version = $verName
        if ($metadata) {
            if ($metadata.version) { $version = $metadata.version }
            elseif ($metadata.stableVersion) { $version = $metadata.stableVersion }
        }

        $downloads = @()
        if ($metadata -and $metadata.platforms) {
            $platformSpecs = @(
                @{ Key = 'mac';      Label = 'Mac (Apple Silicon)'; Artifact = 'dmg' },
                @{ Key = 'macIntel'; Label = 'Mac (Intel)';         Artifact = 'dmg' },
                @{ Key = 'win';      Label = 'Windows x64';         Artifact = 'installer' }
            )

            foreach ($platformSpec in $platformSpecs) {
                $platformData = $metadata.platforms.PSObject.Properties[$platformSpec.Key].Value
                if (-not $platformData -or $platformData.enabled -eq $false) { continue }

                $artifact = $platformData.artifacts.PSObject.Properties[$platformSpec.Artifact].Value
                if (-not $artifact -or -not $artifact.url) { continue }

                $downloads += @{
                    platform = $platformSpec.Label
                    url      = $artifact.url
                    size     = ''
                }
            }
        }

        # Get release notes from API map (try exact match, then without 'v' prefix)
        $notes = ''
        if ($notesMap.ContainsKey($version)) {
            $notes = $notesMap[$version]
        }

        $releasesData += @{
            version   = $version
            date      = $releaseDate
            downloads = $downloads
            notes     = $notes
        }
    }

    # Build JSON data (embedded inline in HTML, no separate file)
    $jsonObj = @{
        channel   = $channel
        generated = (Get-Date -Format 'o')
        releases  = $releasesData
    }
    $jsonStr = $jsonObj | ConvertTo-Json -Depth 5 -Compress
    # Prevent </script> injection
    $jsonStr = $jsonStr -replace '</', '<\/'

    # Also write releases.json for external consumers
    $jsonPath = Join-Path $versionsDir 'releases.json'
    [System.IO.File]::WriteAllText($jsonPath, ($jsonObj | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding $false))
    Write-Host "  Releases data: $jsonPath" -ForegroundColor Green

    # Always regenerate releases.html (with collapsible version notes)
    $releasesPath = Join-Path $versionsDir 'releases.html'
    Write-Host "  Generating releases.html..." -ForegroundColor Cyan

    $rHtml = @()
    $rHtml += '<!DOCTYPE html>'
    $rHtml += '<html lang="zh-CN">'
    $rHtml += '<head>'
    $rHtml += '<meta charset="UTF-8">'
    $rHtml += '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
    $rHtml += '<title>Hi.Design Releases</title>'
    $rHtml += '<style>'
    $rHtml += ':root{--ink:#262626;--ink-mute:#595959;--ink-faint:#8c8c8c;--paper:#fafafa;--green:#63fe13;--line:#d9d9d9;--line-soft:#f0f0f0;--sans:"Albert Sans","PingFang SC","Microsoft YaHei",sans-serif}'
    $rHtml += '*{box-sizing:border-box}'
    $rHtml += 'body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:16px;line-height:1.55;-webkit-font-smoothing:antialiased}'
    $rHtml += 'a{color:inherit;text-decoration:none}'
    $rHtml += '.wrap{max-width:860px;margin:0 auto;padding:64px 32px}'
    $rHtml += 'h1{font-size:1.8rem;margin:0 0 .2rem}'
    $rHtml += '.meta{color:var(--ink-faint);font-size:.9rem;margin-bottom:2rem}'
    $rHtml += '.release-item{display:flex;flex-direction:column;gap:8px;padding:16px 0;border-bottom:1px solid var(--line-soft)}'
    $rHtml += '.release-top{display:flex;justify-content:space-between;align-items:center;gap:24px}'
    $rHtml += '.release-info{flex-shrink:0}'
    $rHtml += '.release-info h3{font-size:1.1rem;margin:0 0 2px}'
    $rHtml += '.release-info .date{color:var(--ink-faint);font-size:.85rem}'
    $rHtml += '.release-downloads{display:flex;gap:12px;flex-wrap:wrap}'
    $rHtml += '.dl-link{display:inline-flex;align-items:center;gap:6px;padding:8px 16px;border:1px solid var(--line);border-radius:999px;font-size:14px;font-weight:500;transition:border-color .18s,background .18s}'
    $rHtml += '.dl-link:hover{border-color:var(--green);background:rgba(99,254,19,.06)}'
    $rHtml += '.dl-link small{color:var(--ink-faint)}'
    $rHtml += '.release-notes{width:100%}'
    $rHtml += '.release-notes summary{list-style:none;cursor:pointer;color:var(--ink-mute);font-size:.85rem;user-select:none;padding:4px 0}'
    $rHtml += '.release-notes summary::-webkit-details-marker{display:none}'
    $rHtml += '.release-notes summary::before{content:"\25B6";display:inline-block;margin-right:6px;transition:transform .2s;font-size:.7em}'
    $rHtml += '.release-notes[open] summary::before{transform:rotate(90deg)}'
    $rHtml += '.release-notes[open] summary{margin-bottom:4px}'
    $rHtml += '.notes-content{padding:12px 16px;background:#fff;border:1px solid var(--line-soft);border-radius:8px;font-size:.9rem;color:var(--ink-mute);line-height:1.6;max-height:400px;overflow-y:auto}'
    $rHtml += '.notes-content h3{font-size:1rem;margin:8px 0 4px}'
    $rHtml += '.notes-content h4{font-size:.95rem;margin:8px 0 4px}'
    $rHtml += '.notes-content ul{padding-left:20px;margin:4px 0}'
    $rHtml += '.notes-content li{margin:2px 0}'
    $rHtml += '.notes-content p{margin:4px 0}'
    $rHtml += '.notes-content code{background:#f5f5f5;padding:1px 4px;border-radius:3px;font-size:.85em}'
    $rHtml += '.notes-content a{color:#06c;text-decoration:underline}'
    $rHtml += '.notes-empty{color:var(--ink-faint);font-size:.85rem}'
    $rHtml += '@media(max-width:680px){.release-top{flex-direction:column;align-items:flex-start;gap:8px}.release-downloads{flex-direction:column}}'
    $rHtml += '</style>'
    $rHtml += '</head>'
    $rHtml += '<body>'
    $rHtml += '<div class="wrap">'
    $rHtml += '<h1>Hi.Design Releases</h1>'
    $rHtml += '<div class="meta" id="meta">Loading...</div>'
    $rHtml += '<div id="releases"></div>'
    $rHtml += '</div>'
    $rHtml += '<script>'
    $jsCode = @'
var RELEASES = __RELEASES_JSON__;
(function(){
  function esc(s){
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function inline(s){
    s=esc(s);
    s=s.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
    s=s.replace(/`(.+?)`/g,'<code>$1</code>');
    s=s.replace(/\[(.+?)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank">$1</a>');
    return s;
  }
  function renderNotes(md){
    if(!md||!md.trim())return '<span class="notes-empty">暂无</span>';
    var lines=md.split('\n');
    var html='';
    var inList=false;
    for(var i=0;i<lines.length;i++){
      var line=lines[i];
      if(/^###\s+/.test(line)){
        if(inList){html+='</ul>';inList=false;}
        html+='<h4>'+inline(line.replace(/^###\s+/,''))+'</h4>';
      }else if(/^##\s+/.test(line)){
        if(inList){html+='</ul>';inList=false;}
        html+='<h3>'+inline(line.replace(/^##\s+/,''))+'</h3>';
      }else if(/^#\s+/.test(line)){
        if(inList){html+='</ul>';inList=false;}
        html+='<h3>'+inline(line.replace(/^#\s+/,''))+'</h3>';
      }else if(/^[-*]\s+/.test(line)){
        if(!inList){html+='<ul>';inList=true;}
        html+='<li>'+inline(line.replace(/^[-*]\s+/,''))+'</li>';
      }else if(line.trim()===''){
        if(inList){html+='</ul>';inList=false;}
      }else{
        if(inList){html+='</ul>';inList=false;}
        html+='<p>'+inline(line)+'</p>';
      }
    }
    if(inList)html+='</ul>';
    return html;
  }
  var data=RELEASES;
      var meta=document.getElementById('meta');
      if(meta){meta.textContent='Channel: '+data.channel;}
      var container=document.getElementById('releases');
      if(!container)return;
      data.releases.forEach(function(rel){
        var item=document.createElement('div');
        item.className='release-item';
        var top=document.createElement('div');
        top.className='release-top';
        var info=document.createElement('div');
        info.className='release-info';
        var h3=document.createElement('h3');
        h3.textContent=rel.version;
        info.appendChild(h3);
        if(rel.date){
          var date=document.createElement('span');
          date.className='date';
          date.textContent=rel.date;
          info.appendChild(date);
        }
        top.appendChild(info);
        var dlDiv=document.createElement('div');
        dlDiv.className='release-downloads';
        (rel.downloads||[]).forEach(function(dl){
          var a=document.createElement('a');
          a.className='dl-link';
          a.href=dl.url;
          a.innerHTML=dl.platform+(dl.size?' <small>'+dl.size+'</small>':'');
          dlDiv.appendChild(a);
        });
        top.appendChild(dlDiv);
        item.appendChild(top);
        var details=document.createElement('details');
        details.className='release-notes';
        var summary=document.createElement('summary');
        summary.textContent='版本说明';
        details.appendChild(summary);
        var notesDiv=document.createElement('div');
        notesDiv.className='notes-content';
        notesDiv.innerHTML=renderNotes(rel.notes);
        details.appendChild(notesDiv);
        item.appendChild(details);
        container.appendChild(item);
      });
})();
'@
    $jsCode = $jsCode.Replace('__RELEASES_JSON__', $jsonStr)
    $rHtml += $jsCode
    $rHtml += '</script>'
    $rHtml += '</body>'
    $rHtml += '</html>'

    [System.IO.File]::WriteAllText($releasesPath, ($rHtml -join [char]10) + [char]10, (New-Object System.Text.UTF8Encoding $false))
    Write-Host "  Releases page: $releasesPath" -ForegroundColor Green

    $totalGenerated++
    Write-Host ''
}

# --- Summary ---
Write-Host '============================================' -ForegroundColor Cyan
if ($totalGenerated -gt 0) {
    Write-Host "  Generated releases pages for $totalGenerated channel(s)" -ForegroundColor Green
} else {
    Write-Host '  No version directories found for any channel.' -ForegroundColor Yellow
}
Write-Host '============================================' -ForegroundColor Cyan

} catch {
    Write-Host ''
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ''
}
