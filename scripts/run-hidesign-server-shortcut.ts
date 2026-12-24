#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

type ServerShortcutConfig = {
  downloadBase: string;
  repo: string;
  serverIp: string;
  serverPwd: string;
  serverUser: string;
  shortcutName: string;
  token: string;
};

type RemoteRunResult = {
  output: string;
  status: number;
};

type RunOptions = {
  attempts: number;
  channel: "beta" | "stable";
  configPath: string;
  dryRun: boolean;
  retryDelaySeconds: number;
  shortcutName: string | null;
  status: boolean;
  successMarker: string;
  timeoutMinutes: number;
  version: string;
};

type ExpectedAsset = {
  name: string;
  sha256: string;
  size: number;
};

const DOWNLOAD_CHECK_FAILURE_MARKER = "DOWNLOAD_CHECK_FAILED:";
const RESET_FAILURE_MARKER = "RELEASE_DIRECTORY_RESET_FAILED:";
const DEFAULT_SERVER_SHORTCUT = "发布hidesign最新版本专用启动程序-no-metadata";

const DEFAULT_SUCCESS_MARKER = "All requested files copied to target directory.";
const SETUP_FAILURE_MARKER = "SHORTCUT_SETUP_FAILED:";
const FAILURE_MARKERS = [
  "ERROR:",
  "download(s) failed.",
  "COPY FAILED",
  "FAILED (exit code",
];

function parseInteger(value: string, name: string, minimum: number, maximum: number): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`invalid ${name}: ${value}; expected ${minimum}..${maximum}`);
  }
  return parsed;
}

function parseOptions(argv: readonly string[]): RunOptions {
  const valueFlags = new Set([
    "--channel",
    "--config",
    "--shortcut",
    "--attempts",
    "--retry-delay-seconds",
    "--success-marker",
    "--timeout-minutes",
    "--version",
  ]);
  const options: RunOptions = {
    attempts: 3,
    channel: "beta",
    configPath: process.env.HIDESIGN_RELEASE_CONFIG
      ?? path.resolve(import.meta.dirname, "..", ".config.json"),
    dryRun: false,
    retryDelaySeconds: 10,
    shortcutName: null,
    status: false,
    successMarker: DEFAULT_SUCCESS_MARKER,
    timeoutMinutes: 60,
    version: "",
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument == null) throw new Error("unexpected missing command-line argument");
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--status") {
      options.status = true;
      continue;
    }

    const separator = argument.indexOf("=");
    const name = separator === -1
      ? argument
      : argument.slice(0, separator);
    const inlineValue = separator === -1 ? "" : argument.slice(separator + 1);
    if (!valueFlags.has(name)) throw new Error(`unknown option: ${name}`);

    const value = inlineValue || argv[++index];
    if (value == null || value.length === 0) throw new Error(`${name} requires a value`);

    switch (name) {
      case "--channel":
        if (value !== "beta" && value !== "stable") {
          throw new Error(`unsupported channel: ${value}; expected beta or stable`);
        }
        options.channel = value;
        break;
      case "--config":
        options.configPath = value;
        break;
      case "--shortcut":
        options.shortcutName = value.trim();
        if (options.shortcutName.length === 0) throw new Error("--shortcut requires a non-empty value");
        break;
      case "--attempts":
        options.attempts = parseInteger(value, name, 1, 20);
        break;
      case "--retry-delay-seconds":
        options.retryDelaySeconds = parseInteger(value, name, 0, 300);
        break;
      case "--success-marker":
        options.successMarker = value;
        break;
      case "--timeout-minutes":
        options.timeoutMinutes = parseInteger(value, name, 1, 240);
        break;
      case "--version":
        options.version = value.trim();
        if (options.version.length === 0 || /[\r\n\\/]/.test(options.version)) {
          throw new Error("--version must be a non-empty version without path separators");
        }
        break;
      default:
        throw new Error(`unsupported option: ${name}`);
    }
  }

  if (!options.version) throw new Error("--version is required");
  return options;
}

async function readServerShortcutConfig(configPath: string, requestedShortcut: string | null): Promise<ServerShortcutConfig> {
  const resolvedPath = path.resolve(configPath);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(resolvedPath, "utf8")) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`could not read release config ${resolvedPath}: ${reason}`);
  }

  const serverIp = typeof raw.serverIp === "string" ? raw.serverIp.trim() : "";
  const serverUser = typeof raw.serverUser === "string" ? raw.serverUser.trim() : "";
  const downloadBase = typeof raw.downloadBase === "string" ? raw.downloadBase.trim() : "";
  const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
  const token = typeof raw.token === "string" ? raw.token.trim() : "";
  const serverPwd = typeof raw.serverPwd === "string" && raw.serverPwd.length > 0 ? raw.serverPwd : "";
  if (serverIp.length === 0) throw new Error(`release config serverIp is required: ${resolvedPath}`);
  if (serverUser.length === 0) throw new Error(`release config serverUser is required: ${resolvedPath}`);
  if (serverPwd.length === 0) throw new Error(`release config serverPwd is required: ${resolvedPath}`);
  if (/[\r\n]/.test(serverPwd)) throw new Error(`release config serverPwd must be one line: ${resolvedPath}`);
  if (downloadBase.length === 0 || /[\r\n]/.test(downloadBase)) throw new Error(`release config downloadBase is required and must be one line: ${resolvedPath}`);
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`release config repo must be owner/name: ${resolvedPath}`);
  if (token.length === 0) throw new Error(`release config token is required: ${resolvedPath}`);

  const configuredShortcuts = Array.isArray(raw.serverDesktopShortcuts)
    ? raw.serverDesktopShortcuts.filter((item): item is string => typeof item === "string")
    : typeof raw.serverDesktopShortcuts === "string"
      ? [raw.serverDesktopShortcuts]
      : [];
  const shortcutName = requestedShortcut ?? DEFAULT_SERVER_SHORTCUT;
  if (shortcutName.length === 0) {
    throw new Error(`serverDesktopShortcuts is empty: ${resolvedPath}`);
  }
  if (!configuredShortcuts.includes(shortcutName)) {
    throw new Error(`shortcut is not allowed by serverDesktopShortcuts: ${shortcutName}`);
  }

  return { downloadBase, repo, serverIp, serverPwd, serverUser, shortcutName, token };
}

function quotePowerShellString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function releaseTag(version: string): string {
  return `v${version.replace(/^v/, "")}`;
}

function isSourceArchive(assetName: string, version: string): boolean {
  const tag = releaseTag(version);
  const name = assetName.toLowerCase();
  const lowerTag = tag.toLowerCase();
  const lowerVersion = version.toLowerCase();
  return name === `${lowerTag}.zip`
    || name === `${lowerTag}.tar.gz`
    || name === `${lowerVersion}.zip`
    || name === `${lowerVersion}.tar.gz`
    || name === "source code (zip)"
    || name === "source code (tar.gz)";
}

type GitHubReleaseAsset = {
  digest?: string;
  name: string;
  size: number;
  state: string;
};

type GitHubRelease = {
  assets: GitHubReleaseAsset[];
  draft: boolean;
};

function assetDigest(asset: GitHubReleaseAsset): string | null {
  if (typeof asset.digest !== "string") return null;
  const digest = asset.digest.toLowerCase().replace(/^sha256:/, "");
  return /^[a-f0-9]{64}$/.test(digest) ? digest : null;
}

async function readExpectedReleaseAssets(config: ServerShortcutConfig, version: string): Promise<ExpectedAsset[]> {
  const tag = releaseTag(version);
  const response = await fetch(`https://api.github.com/repos/${config.repo}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${config.token}`,
      "User-Agent": "hi-design-server-shortcut",
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub release lookup failed for ${tag}: HTTP ${response.status} ${body.slice(0, 300)}`);
  }

  const release = await response.json() as GitHubRelease;
  if (release.draft) throw new Error(`GitHub release ${tag} is still a draft`);

  const expected = release.assets
    .filter(asset => asset.state === "uploaded" && !isSourceArchive(asset.name, version))
    .map(asset => {
      const sha256 = assetDigest(asset);
      if (sha256 == null) throw new Error(`GitHub asset ${asset.name} has no valid sha256 digest`);
      return { name: asset.name, sha256, size: asset.size };
    });

  if (expected.length === 0) {
    throw new Error(`GitHub release ${tag} has no downloadable release assets`);
  }
  return expected;
}

function buildDownloadCheckScript(config: ServerShortcutConfig, channel: "beta" | "stable", version: string, assets: ExpectedAsset[]): string {
  const expectedJson = Buffer.from(JSON.stringify(assets), "utf8").toString("base64");
  const tag = releaseTag(version);

  return [
    "$ErrorActionPreference = 'Stop'",
    `$downloadRoot = ${quotePowerShellString(config.downloadBase)}`,
    `$releaseDirectory = Join-Path $downloadRoot (Join-Path ${quotePowerShellString(channel)} (Join-Path 'versions' ${quotePowerShellString(tag)}))`,
    `if (-not (Test-Path -LiteralPath $releaseDirectory -PathType Container)) {`,
    `  Write-Output ('${DOWNLOAD_CHECK_FAILURE_MARKER} release directory not found: {0}' -f $releaseDirectory)`,
    "  exit 2",
    "}",
    `$expectedJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(${quotePowerShellString(expectedJson)}))`,
    "$expected = @($expectedJson | ConvertFrom-Json)",
    "$problems = @()",
    "foreach ($asset in $expected) {",
    "  $assetPath = Join-Path $releaseDirectory $asset.name",
    "  if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf)) {",
    "    $problems += ('missing: {0}' -f $asset.name)",
    "    continue",
    "  }",
    "  $item = Get-Item -LiteralPath $assetPath",
    "  if ($item.Length -ne $asset.size) {",
    "    $problems += ('size mismatch: {0} ({1} bytes, expected {2} bytes)' -f $asset.name, $item.Length, $asset.size)",
    "  }",
    "  $actualHash = (Get-FileHash -LiteralPath $assetPath -Algorithm SHA256).Hash.ToLowerInvariant()",
    "  if ($actualHash -ne $asset.sha256) {",
    "    $problems += ('sha256 mismatch: {0}' -f $asset.name)",
    "  }",
    "}",
    "if ($problems.Count -gt 0) {",
    "  foreach ($problem in $problems) {",
    `    Write-Output ('${DOWNLOAD_CHECK_FAILURE_MARKER} ' + $problem)`,
    "  }",
    "  exit 2",
    "}",
    `Write-Output ('Download verification passed for {0} assets.' -f $expected.Count)`,
    "",
  ].join("\n");
}

function buildResetReleaseDirectoryScript(
  config: ServerShortcutConfig,
  channel: "beta" | "stable",
  version: string,
): string {
  const tag = releaseTag(version);
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$downloadRoot = [IO.Path]::GetFullPath(${quotePowerShellString(config.downloadBase)})`,
    `$channelRoot = [IO.Path]::GetFullPath((Join-Path $downloadRoot ${quotePowerShellString(channel)}))`,
    `$releaseDirectory = [IO.Path]::GetFullPath((Join-Path $channelRoot (Join-Path 'versions' ${quotePowerShellString(tag)})))`,
    "$downloadPrefix = $downloadRoot.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar",
    "$channelPrefix = $channelRoot.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar",
    "if (-not $releaseDirectory.StartsWith($channelPrefix, [StringComparison]::OrdinalIgnoreCase)) {",
    `  Write-Output ('${RESET_FAILURE_MARKER} release directory is outside the channel directory: {0}' -f $releaseDirectory)`,
    "  exit 2",
    "}",
    "if (-not $channelRoot.StartsWith($downloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {",
    `  Write-Output ('${RESET_FAILURE_MARKER} channel directory is outside the download directory: {0}' -f $channelRoot)`,
    "  exit 2",
    "}",
    "try {",
    "  if (Test-Path -LiteralPath $releaseDirectory) {",
    "    Remove-Item -LiteralPath $releaseDirectory -Recurse -Force",
    "    Write-Output ('Removed existing release directory: {0}' -f $releaseDirectory)",
    "  } else {",
    "    Write-Output ('No existing release directory to remove: {0}' -f $releaseDirectory)",
    "  }",
    "  if (Test-Path -LiteralPath $releaseDirectory) {",
    "    throw 'release directory still exists after removal'",
    "  }",
    "  Write-Output 'RELEASE_DIRECTORY_RESET_OK'",
    "} catch {",
    `  Write-Output ('${RESET_FAILURE_MARKER} {0}' -f $_.Exception.Message)`,
    "  exit 2",
    "}",
    "",
  ].join("\n");
}

function buildStatusScript(config: ServerShortcutConfig, channel: "beta" | "stable", version: string, assets: ExpectedAsset[]): string {
  const tag = releaseTag(version);
  const expectedJson = Buffer.from(JSON.stringify(assets.map(asset => ({ name: asset.name, size: asset.size }))), "utf8").toString("base64");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$downloadRoot = [IO.Path]::GetFullPath(${quotePowerShellString(config.downloadBase)})`,
    `$releaseDirectory = [IO.Path]::GetFullPath((Join-Path $downloadRoot (Join-Path ${quotePowerShellString(channel)} (Join-Path 'versions' ${quotePowerShellString(tag)}))))`,
    `$tempRoot = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) (Join-Path 'hi-design-sync' ${quotePowerShellString(tag)})))`,
    `$expectedJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${quotePowerShellString(expectedJson)}))`,
    "$expected = @($expectedJson | ConvertFrom-Json)",
    "$releaseFiles = @()",
    "foreach ($asset in $expected) {",
    "  $path = Join-Path $releaseDirectory $asset.name",
    "  if (Test-Path -LiteralPath $path -PathType Leaf) {",
    "    $item = Get-Item -LiteralPath $path",
    "    $releaseFiles += [pscustomobject]@{ name = $asset.name; size = $item.Length; expectedSize = $asset.size; sizeMatches = ($item.Length -eq $asset.size) }",
    "  }",
    "}",
    "$tempFiles = @()",
    "if (Test-Path -LiteralPath $tempRoot -PathType Container) {",
    "  foreach ($item in Get-ChildItem -LiteralPath $tempRoot -File -ErrorAction SilentlyContinue) {",
    "    $tempFiles += [pscustomobject]@{ name = $item.Name; size = $item.Length; lastWriteUtc = $item.LastWriteTimeUtc.ToString('o') }",
    "  }",
    "}",
    "$activeProcesses = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'aria2c.exe' -or $_.CommandLine -like '*download-latest-release-no-metadata*' } | ForEach-Object { $_.Name } | Group-Object | ForEach-Object { [pscustomobject]@{ name = $_.Name; count = $_.Count } })",
    "$result = [pscustomobject]@{",
    "  timestampUtc = [DateTime]::UtcNow.ToString('o')",
    "  releaseDirectoryExists = (Test-Path -LiteralPath $releaseDirectory -PathType Container)",
    "  releaseFileCount = $releaseFiles.Count",
    "  expectedFileCount = $expected.Count",
    "  releaseCompleteFileCount = @($releaseFiles | Where-Object sizeMatches).Count",
    "  releaseFiles = $releaseFiles",
    "  indexHtmlPresent = (Test-Path -LiteralPath (Join-Path $releaseDirectory 'index.html') -PathType Leaf)",
    "  tempDirectoryExists = (Test-Path -LiteralPath $tempRoot -PathType Container)",
    "  tempFiles = $tempFiles",
    "  activeProcesses = $activeProcesses",
    "}",
    "$json = $result | ConvertTo-Json -Depth 6 -Compress",
    "$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))",
    "Write-Output ('DEPLOY_STATUS_JSON:' + $encoded)",
    "",
  ].join("\n");
}

function buildRemoteScript(shortcutName: string): string {
  const shortcutFile = shortcutName.toLowerCase().endsWith(".lnk")
    ? shortcutName
    : `${shortcutName}.lnk`;
  const quotedShortcutPath = quotePowerShellString(shortcutFile);

  return [
    "$ErrorActionPreference = 'Stop'",
    `$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) ${quotedShortcutPath}`,
    `if (-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)) {`,
    `  Write-Output '${SETUP_FAILURE_MARKER} shortcut not found'`,
    "  exit 1",
    "}",
    "$shell = New-Object -ComObject WScript.Shell",
    "$shortcut = $shell.CreateShortcut($shortcutPath)",
    "$targetPath = [string]$shortcut.TargetPath",
    "$workingDirectory = [string]$shortcut.WorkingDirectory",
    "if ([string]::IsNullOrWhiteSpace($targetPath)) {",
    `  Write-Output '${SETUP_FAILURE_MARKER} shortcut target is empty'`,
    "  exit 1",
    "}",
    "if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {",
    `  Write-Output '${SETUP_FAILURE_MARKER} shortcut target does not exist'`,
    "  exit 1",
    "}",
    "if ([string]::IsNullOrWhiteSpace($workingDirectory)) {",
    "  $workingDirectory = Split-Path -Parent $targetPath",
    "}",
    "if (-not (Test-Path -LiteralPath $workingDirectory -PathType Container)) {",
    `  Write-Output '${SETUP_FAILURE_MARKER} shortcut working directory does not exist'`,
    "  exit 1",
    "}",
    "Write-Output ('Shortcut: {0}' -f $shortcutPath)",
    "Write-Output ('Target: {0}' -f $targetPath)",
    "Write-Output ('WorkingDirectory: {0}' -f $workingDirectory)",
    "Set-Location -LiteralPath $workingDirectory",
    "$shortcutArguments = [string]$shortcut.Arguments",
    "$standardInputPath = Join-Path ([IO.Path]::GetTempPath()) ('hidesign-shortcut-input-' + [Guid]::NewGuid().ToString('N') + '.txt')",
    "[IO.File]::WriteAllText($standardInputPath, '')",
    "try {",
    "  if ([string]::IsNullOrWhiteSpace($shortcutArguments)) {",
    "    $process = Start-Process -FilePath $targetPath -WorkingDirectory $workingDirectory -NoNewWindow -PassThru -Wait -RedirectStandardInput $standardInputPath",
    "  } else {",
    "    $process = Start-Process -FilePath $targetPath -WorkingDirectory $workingDirectory -ArgumentList $shortcutArguments -NoNewWindow -PassThru -Wait -RedirectStandardInput $standardInputPath",
    "  }",
    "  $exitCode = if ($null -eq $process.ExitCode) { 0 } else { $process.ExitCode }",
    "} finally {",
    "  Remove-Item -LiteralPath $standardInputPath -Force -ErrorAction SilentlyContinue",
    "}",
    "Write-Output ('ExitCode: {0}' -f $exitCode)",
    "exit $exitCode",
    "",
  ].join("\n");
}

function sanitizeOutput(value: string, password: string): string {
  return password.length > 0 ? value.split(password).join("[REDACTED]") : value;
}

function hasFailureMarker(output: string): boolean {
  const normalized = output.toLowerCase();
  return [...FAILURE_MARKERS, DOWNLOAD_CHECK_FAILURE_MARKER]
    .some(marker => normalized.includes(marker.toLowerCase()));
}

async function createAskpassExecutable(): Promise<{ cleanup: () => Promise<void>; path: string }> {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "hidesign-server-shortcut-"));
  const sourcePath = path.join(temporaryDirectory, "askpass.cs");
  const executablePath = path.join(temporaryDirectory, "askpass.exe");
  const windowsDirectory = process.env.WINDIR || "C:\\Windows";
  const compilerPath = process.env.HIDESIGN_CSC_PATH
    ?? path.join(windowsDirectory, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

  if (!existsSync(compilerPath)) {
    await rm(temporaryDirectory, { force: true, recursive: true });
    throw new Error(`could not locate C# compiler for SSH askpass: ${compilerPath}`);
  }

  await writeFile(sourcePath, [
    "using System;",
    "static class AskPass {",
    "  static void Main() {",
    "    var password = Environment.GetEnvironmentVariable(\"HIDESIGN_SERVER_PASSWORD\");",
    "    if (string.IsNullOrEmpty(password)) Environment.Exit(1);",
    "    Console.Write(password);",
    "  }",
    "}",
    "",
  ].join("\n"), "utf8");
  const compile = spawnSync(compilerPath, ["-nologo", `-out:${executablePath}`, sourcePath], {
    stdio: "ignore",
    timeout: 15_000,
  });
  if (compile.error || compile.status !== 0 || !existsSync(executablePath)) {
    await rm(temporaryDirectory, { force: true, recursive: true });
    throw new Error("could not compile SSH askpass executable");
  }

  return {
    cleanup: () => rm(temporaryDirectory, { force: true, recursive: true }),
    path: executablePath,
  };
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function runRemoteCommand(
  config: ServerShortcutConfig,
  remoteScript: string,
  timeoutMinutes: number,
): Promise<RemoteRunResult> {
  const encodedCommand = Buffer.from(remoteScript, "utf16le").toString("base64");
  const askpass = await createAskpassExecutable();

  try {
    const sshArguments = [
      "-o", "BatchMode=no",
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ConnectTimeout=15",
      "-o", "ServerAliveInterval=30",
      "-o", "ServerAliveCountMax=4",
      `${config.serverUser}@${config.serverIp}`,
      "powershell.exe", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedCommand,
    ];
    const child = spawn("ssh", sshArguments, {
      env: {
        ...process.env,
        DISPLAY: ":0",
        HIDESIGN_SERVER_PASSWORD: config.serverPwd,
        SSH_ASKPASS: askpass.path,
        SSH_ASKPASS_REQUIRE: "force",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Array<Buffer> = [];
    const stderrChunks: Array<Buffer> = [];
    child.stdout?.on("data", chunk => stdoutChunks.push(chunk as Buffer));
    child.stderr?.on("data", chunk => stderrChunks.push(chunk as Buffer));
    const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMinutes * 60_000);

    return await new Promise<RemoteRunResult>((resolve, reject) => {
      child.on("error", error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timeout);
        resolve({
          output: `${Buffer.concat(stdoutChunks).toString("utf8")}\n${Buffer.concat(stderrChunks).toString("utf8")}`,
          status: code ?? (signal == null ? 1 : 124),
        });
      });
    });
  } finally {
    await askpass.cleanup();
  }
}

function isRetryableResult(result: RemoteRunResult): boolean {
  if (result.output.includes(SETUP_FAILURE_MARKER)) return false;
  return result.status !== 0 || hasFailureMarker(result.output);
}

async function runShortcut(options: RunOptions): Promise<void> {
  const config = await readServerShortcutConfig(options.configPath, options.shortcutName);
  const remoteScript = buildRemoteScript(config.shortcutName);
  const releaseDirectory = `${config.downloadBase}\\${options.channel}\\versions\\${releaseTag(options.version)}`;

  if (options.dryRun) {
    console.log(JSON.stringify({
      attempts: options.attempts,
      channel: options.channel,
      configPath: path.resolve(options.configPath),
      dryRun: true,
      releaseDirectory,
      remoteScript,
      server: config.serverIp,
      shortcut: config.shortcutName,
      successMarker: options.successMarker,
      timeoutMinutes: options.timeoutMinutes,
      user: config.serverUser,
    }, null, 2));
    return;
  }

  const expectedAssets = await readExpectedReleaseAssets(config, options.version);
  if (options.status) {
    const status = await runRemoteCommand(
      config,
      buildStatusScript(config, options.channel, options.version, expectedAssets),
      Math.max(options.timeoutMinutes, 30),
    );
    const output = sanitizeOutput(status.output, config.serverPwd);
    const encoded = output.split(/\r?\n/)
      .find(line => line.startsWith("DEPLOY_STATUS_JSON:"))
      ?.slice("DEPLOY_STATUS_JSON:".length)
      .trim();
    if (status.status !== 0 || !encoded) {
      const detail = output.replace(/\s+/g, " ").trim().slice(-800);
      throw new Error(`could not read server deployment status: ${detail || "empty response"}`);
    }
    const result = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Record<string, unknown>;
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const downloadCheckScript = buildDownloadCheckScript(config, options.channel, options.version, expectedAssets);
  const resetReleaseDirectoryScript = buildResetReleaseDirectoryScript(config, options.channel, options.version);

  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    const reset = await runRemoteCommand(config, resetReleaseDirectoryScript, Math.max(options.timeoutMinutes, 30));
    const resetOutput = sanitizeOutput(reset.output, config.serverPwd);
    if (resetOutput.trim().length > 0) console.log(resetOutput.trimEnd());
    if (reset.status !== 0 || !resetOutput.includes("RELEASE_DIRECTORY_RESET_OK")) {
      console.error(`Release directory reset failed before attempt ${attempt}.`);
      throw new Error(resetOutput.includes(RESET_FAILURE_MARKER)
        ? "Refusing to deploy because the existing release directory could not be removed"
        : "Refusing to deploy because release directory reset could not be verified");
    }

    const result = await runRemoteCommand(config, remoteScript, options.timeoutMinutes);
    const output = sanitizeOutput(result.output, config.serverPwd);
    if (output.trim().length > 0) console.log(output.trimEnd());

    if (result.status === 0 && !hasFailureMarker(output) && output.includes(options.successMarker)) {
      const verification = await runRemoteCommand(config, downloadCheckScript, Math.max(options.timeoutMinutes, 30));
      const verificationOutput = sanitizeOutput(verification.output, config.serverPwd);
      if (verificationOutput.trim().length > 0) console.log(verificationOutput.trimEnd());
      if (verification.status === 0 && !hasFailureMarker(verificationOutput) && verificationOutput.includes("Download verification passed for")) {
        console.log(`Server shortcut completed successfully on attempt ${attempt}.`);
        return;
      }
      console.error(`Download verification failed on attempt ${attempt}.`);
      if (attempt === options.attempts || !isRetryableResult(verification)) {
        throw new Error("Server shortcut succeeded, but downloaded release assets failed verification");
      }
    } else {
      const reason = result.status !== 0 ? `exit code ${result.status}` : "success marker was not found";
      console.error(`Server shortcut attempt ${attempt} failed: ${reason}`);
      if (attempt === options.attempts || !isRetryableResult(result)) throw new Error(`Server shortcut failed: ${reason}`);
    }
    await sleep(options.retryDelaySeconds * 1000);
  }
}

try {
  await runShortcut(parseOptions(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
