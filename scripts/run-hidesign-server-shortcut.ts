#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import {
  DEFAULT_SERVER_SHORTCUT_ATTEMPTS,
  DEFAULT_SERVER_SHORTCUT,
  MAX_SERVER_SHORTCUT_ATTEMPTS,
  getOptionalStage2UpdateShortcut,
} from "./lib/release-shortcut.ts";

type ServerShortcutConfig = {
  configuredShortcuts: string[];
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
const SHA256_CLEANUP_FAILURE_MARKER = "SHA256_CLEANUP_FAILED:";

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
    attempts: DEFAULT_SERVER_SHORTCUT_ATTEMPTS,
    channel: "beta",
    configPath: process.env.HIDESIGN_RELEASE_CONFIG
      ?? path.resolve(import.meta.dirname, "..", ".config.json"),
    dryRun: false,
    retryDelaySeconds: 10,
    shortcutName: null,
    successMarker: DEFAULT_SUCCESS_MARKER,
    timeoutMinutes: 180,
    version: "",
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument == null) throw new Error("unexpected missing command-line argument");
    if (argument === "--dry-run") {
      options.dryRun = true;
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
        options.shortcutName = value;
        if (options.shortcutName.length === 0) throw new Error("--shortcut requires a non-empty value");
        break;
      case "--attempts":
        options.attempts = parseInteger(value, name, 1, MAX_SERVER_SHORTCUT_ATTEMPTS);
        break;
      case "--retry-delay-seconds":
        options.retryDelaySeconds = parseInteger(value, name, 0, 300);
        break;
      case "--success-marker":
        options.successMarker = value;
        break;
      case "--timeout-minutes":
        options.timeoutMinutes = parseInteger(value, name, 1, 180);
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

  return {
    configuredShortcuts,
    downloadBase,
    repo,
    serverIp,
    serverPwd,
    serverUser,
    shortcutName,
    token,
  };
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
  const expectedJson = Buffer.from(JSON.stringify({ assets }), "utf8").toString("base64");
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
    "$expected = @(($expectedJson | ConvertFrom-Json).assets)",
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

function buildSelectiveSha256CleanupScript(
  config: ServerShortcutConfig,
  channel: "beta" | "stable",
  version: string,
  assets: ExpectedAsset[],
): string {
  const expectedJson = Buffer.from(JSON.stringify({ assets }), "utf8").toString("base64");
  const tag = releaseTag(version);
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    `$downloadRoot = [IO.Path]::GetFullPath(${quotePowerShellString(config.downloadBase)})`,
    `$channelRoot = [IO.Path]::GetFullPath((Join-Path $downloadRoot ${quotePowerShellString(channel)}))`,
    `$releaseDirectory = [IO.Path]::GetFullPath((Join-Path $channelRoot (Join-Path 'versions' ${quotePowerShellString(tag)})))`,
    "$downloadPrefix = $downloadRoot.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar",
    "$channelPrefix = $channelRoot.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar",
    "if (-not $releaseDirectory.StartsWith($channelPrefix, [StringComparison]::OrdinalIgnoreCase)) {",
    `  Write-Output ('${SHA256_CLEANUP_FAILURE_MARKER} release directory is outside the channel directory: {0}' -f $releaseDirectory)`,
    "  exit 2",
    "}",
    "if (-not $channelRoot.StartsWith($downloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {",
    `  Write-Output ('${SHA256_CLEANUP_FAILURE_MARKER} channel directory is outside the download directory: {0}' -f $channelRoot)`,
    "  exit 2",
    "}",
    `$expectedJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${quotePowerShellString(expectedJson)}))`,
    "$expected = @(($expectedJson | ConvertFrom-Json).assets)",
    "$removed = @()",
    "try {",
    "  foreach ($asset in $expected) {",
    "    $assetPath = [IO.Path]::GetFullPath((Join-Path $releaseDirectory $asset.name))",
    "    if (-not $assetPath.StartsWith(($releaseDirectory.TrimEnd('\\', '/') + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) {",
    "      throw ('asset path is outside the release directory: {0}' -f $asset.name)",
    "    }",
    "    if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf)) { continue }",
    "    $sha256Mismatch = $false",
    "    try {",
    "      $actualHash = (Get-FileHash -LiteralPath $assetPath -Algorithm SHA256).Hash.ToLowerInvariant()",
    "      $sha256Mismatch = ($actualHash -ne $asset.sha256)",
    "    } catch {",
    "      $sha256Mismatch = $true",
    "    }",
    "    if (-not $sha256Mismatch) { continue }",
    "    Remove-Item -LiteralPath $assetPath -Force",
    "    if (Test-Path -LiteralPath $assetPath) { throw ('asset still exists after removal: {0}' -f $asset.name) }",
    "    $removed += $asset.name",
    "    Write-Output ('SHA256_MISMATCH_REMOVED: {0}' -f $asset.name)",
    "  }",
    "  Write-Output ('SHA256_CLEANUP_OK: removed {0} invalid asset(s)' -f $removed.Count)",
    "} catch {",
    `  Write-Output ('${SHA256_CLEANUP_FAILURE_MARKER} {0}' -f $_.Exception.Message)`,
    "  exit 2",
    "}",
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
  // powershell.exe limits the length of a command passed on its command line.
  // Keep that command tiny and send the actual script over stdin as base64.
  const encodedStdin = Buffer.from(remoteScript, "utf8").toString("base64");
  const stdinRunner = [
    "$encoded = [Console]::In.ReadToEnd().Trim()",
    "$script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))",
    "Invoke-Expression $script",
  ].join("; ");
  const encodedCommand = Buffer.from(stdinRunner, "utf16le").toString("base64");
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
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Array<Buffer> = [];
    const stderrChunks: Array<Buffer> = [];
    child.stdout?.on("data", chunk => stdoutChunks.push(chunk as Buffer));
    child.stderr?.on("data", chunk => stderrChunks.push(chunk as Buffer));
    child.stdin?.end(encodedStdin, "ascii");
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
  const optionalStage2UpdateShortcut = getOptionalStage2UpdateShortcut(config.shortcutName);
  const releaseDirectory = `${config.downloadBase}\\${options.channel}\\versions\\${releaseTag(options.version)}`;

  if (options.dryRun) {
    console.log(JSON.stringify({
      attempts: options.attempts,
      channel: options.channel,
      configPath: path.resolve(options.configPath),
      dryRun: true,
      optionalStage2UpdateShortcut,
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

  if (optionalStage2UpdateShortcut != null && !config.configuredShortcuts.includes(optionalStage2UpdateShortcut)) {
    throw new Error(`optional stage-2 update shortcut is not allowed by serverDesktopShortcuts: ${optionalStage2UpdateShortcut}`);
  }

  const expectedAssets = await readExpectedReleaseAssets(config, options.version);
  const downloadCheckScript = buildDownloadCheckScript(config, options.channel, options.version, expectedAssets);
  const selectiveCleanupScript = buildSelectiveSha256CleanupScript(config, options.channel, options.version, expectedAssets);

  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    console.log(`Checking release assets before attempt ${attempt}; only SHA256-invalid files will be removed.`);
    const cleanup = await runRemoteCommand(config, selectiveCleanupScript, Math.max(options.timeoutMinutes, 30));
    const cleanupOutput = sanitizeOutput(cleanup.output, config.serverPwd);
    if (cleanupOutput.trim().length > 0) console.log(cleanupOutput.trimEnd());
    if (cleanup.status !== 0 || !cleanupOutput.includes("SHA256_CLEANUP_OK") || cleanupOutput.includes(SHA256_CLEANUP_FAILURE_MARKER)) {
      console.error(`Selective cleanup failed before attempt ${attempt}.`);
      throw new Error(cleanupOutput.includes(SHA256_CLEANUP_FAILURE_MARKER)
        ? "Refusing to deploy because SHA256-invalid release assets could not be removed"
        : "Refusing to deploy because selective release-asset cleanup could not be verified");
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
        if (optionalStage2UpdateShortcut != null) {
          console.log(`Stage 2 deployment completed and verified; running its optional update action: ${optionalStage2UpdateShortcut}`);
          const optionalUpdateResult = await runRemoteCommand(
            config,
            buildRemoteScript(optionalStage2UpdateShortcut),
            options.timeoutMinutes,
          );
          const optionalUpdateOutput = sanitizeOutput(optionalUpdateResult.output, config.serverPwd);
          if (optionalUpdateOutput.trim().length > 0) console.log(optionalUpdateOutput.trimEnd());
          if (optionalUpdateResult.status !== 0 || hasFailureMarker(optionalUpdateOutput)) {
            throw new Error("Optional stage-2 update action failed after deployment completed and verified");
          }
          console.log(`Optional stage-2 update action completed successfully: ${optionalStage2UpdateShortcut}`);
        }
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
    console.error(`Retrying the server shortcut after attempt ${attempt} of ${options.attempts}.`);
    await sleep(options.retryDelaySeconds * 1000);
  }
}

try {
  await runShortcut(parseOptions(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
