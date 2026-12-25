#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import {
  DEFAULT_RELEASE_DEPLOYMENT_MODE,
  DEFAULT_SERVER_DEPLOY_ATTEMPTS,
  MAX_SERVER_DEPLOY_ATTEMPTS,
  OPTIONAL_STAGE_2_UPDATE_SCRIPT,
  isUpgradePackageAsset,
  getDeploymentScriptName,
  getDeploymentSuccessMarker,
  parseReleaseDeploymentMode,
  shouldRunStage2Update,
  type ReleaseDeploymentMode,
} from "./lib/release-shortcut.ts";

type ServerDeployConfig = {
  downloadBase: string;
  downloader: string;
  repo: string;
  serverIp: string;
  serverPwd: string;
  serverUser: string;
  token: string;
  urlBase: string;
};

type RemoteRunResult = {
  output: string;
  status: number;
};

type RunOptions = {
  attempts: number;
  channel: "beta" | "stable";
  configPath: string;
  deploymentMode: ReleaseDeploymentMode;
  dryRun: boolean;
  retryDelaySeconds: number;
  successMarker: string;
  timeoutMinutes: number;
  version: string;
};

type ExpectedAsset = {
  name: string;
  sha256: string;
  size: number;
};

type AskpassExecutable = {
  cleanup: () => Promise<void>;
  path: string;
};

type RemotePowerShellFile = {
  name: string;
  bodyBase64: string;
};

const DOWNLOAD_CHECK_FAILURE_MARKER = "DOWNLOAD_CHECK_FAILED:";
const SHA256_CLEANUP_FAILURE_MARKER = "SHA256_CLEANUP_FAILED:";
const DEPLOYMENT_SETUP_FAILURE_MARKER = "DEPLOYMENT_SETUP_FAILED:";
const DEPLOYMENT_EXIT_CODE_MARKER = "DEPLOYMENT_EXIT_CODE:";
const UPDATE_RELEASE_SUCCESS_MARKER = "Generated releases pages for";

const FAILURE_MARKERS = [
  "ERROR:",
  "COPY FAILED",
  "download(s) failed.",
  "FAILED (exit code",
  "update-release.bat failed",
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
    "--mode",
    "--attempts",
    "--retry-delay-seconds",
    "--success-marker",
    "--timeout-minutes",
    "--version",
  ]);
  const options: RunOptions = {
    attempts: DEFAULT_SERVER_DEPLOY_ATTEMPTS,
    channel: "beta",
    configPath: process.env.HIDESIGN_RELEASE_CONFIG
      ?? path.resolve(import.meta.dirname, "..", ".config.json"),
    deploymentMode: DEFAULT_RELEASE_DEPLOYMENT_MODE,
    dryRun: false,
    retryDelaySeconds: 10,
    successMarker: "",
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
    const name = separator === -1 ? argument : argument.slice(0, separator);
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
      case "--mode":
        options.deploymentMode = parseReleaseDeploymentMode(value);
        break;
      case "--attempts":
        options.attempts = parseInteger(value, name, 1, MAX_SERVER_DEPLOY_ATTEMPTS);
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

  if (!options.successMarker) options.successMarker = getDeploymentSuccessMarker(options.deploymentMode);
  if (!options.version) throw new Error("--version is required");
  return options;
}

async function readServerDeployConfig(
  configPath: string,
  deploymentMode: ReleaseDeploymentMode,
): Promise<ServerDeployConfig> {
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
  const downloader = typeof raw.downloader === "string" && raw.downloader.trim().length > 0
    ? raw.downloader.trim()
    : "auto";
  const urlBase = typeof raw.urlBase === "string" ? raw.urlBase.trim().replace(/\/+$/, "") : "";

  if (serverIp.length === 0) throw new Error(`release config serverIp is required: ${resolvedPath}`);
  if (serverUser.length === 0) throw new Error(`release config serverUser is required: ${resolvedPath}`);
  if (serverPwd.length === 0) throw new Error(`release config serverPwd is required: ${resolvedPath}`);
  if (/[\r\n]/.test(serverPwd)) throw new Error(`release config serverPwd must be one line: ${resolvedPath}`);
  if (downloadBase.length === 0 || /[\r\n]/.test(downloadBase)) {
    throw new Error(`release config downloadBase is required and must be one line: ${resolvedPath}`);
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`release config repo must be owner/name: ${resolvedPath}`);
  if (token.length === 0) throw new Error(`release config token is required: ${resolvedPath}`);
  if (deploymentMode === "latest" && !/^https:\/\//.test(urlBase)) {
    throw new Error(`release config urlBase must be an https URL for latest deployment: ${resolvedPath}`);
  }

  return {
    downloadBase,
    downloader,
    repo,
    serverIp,
    serverPwd,
    serverUser,
    token,
    urlBase,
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
  prerelease: boolean;
};

function assetDigest(asset: GitHubReleaseAsset): string | null {
  if (typeof asset.digest !== "string") return null;
  const digest = asset.digest.toLowerCase().replace(/^sha256:/, "");
  return /^[a-f0-9]{64}$/.test(digest) ? digest : null;
}

async function readExpectedReleaseAssets(
  config: ServerDeployConfig,
  channel: "beta" | "stable",
  version: string,
  deploymentMode: ReleaseDeploymentMode,
): Promise<ExpectedAsset[]> {
  const tag = releaseTag(version);
  const response = await fetch(`https://api.github.com/repos/${config.repo}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${config.token}`,
      "User-Agent": "hi-design-release-deployment",
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub release lookup failed for ${tag}: HTTP ${response.status} ${body.slice(0, 300)}`);
  }

  const release = await response.json() as GitHubRelease;
  if (release.draft) throw new Error(`GitHub release ${tag} is still a draft`);
  const releaseChannel = release.prerelease ? "beta" : "stable";
  if (releaseChannel !== channel) {
    throw new Error(
      `GitHub release ${tag} is a ${releaseChannel} release; expected ${channel}`,
    );
  }

  const expected = release.assets
    .filter(asset => asset.state === "uploaded" && !isSourceArchive(asset.name, version))
    .filter(asset => deploymentMode === "latest" || !isUpgradePackageAsset(asset.name))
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

function buildDownloadCheckScript(
  config: ServerDeployConfig,
  channel: "beta" | "stable",
  version: string,
  assets: ExpectedAsset[],
): string {
  const expectedJson = Buffer.from(JSON.stringify({ assets }), "utf8").toString("base64");
  const tag = releaseTag(version);

  return [
    "$ErrorActionPreference = 'Stop'",
    `$downloadRoot = ${quotePowerShellString(config.downloadBase)}`,
    `$releaseDirectory = Join-Path $downloadRoot (Join-Path ${quotePowerShellString(channel)} (Join-Path 'versions' ${quotePowerShellString(tag)}))`,
    "if (-not (Test-Path -LiteralPath $releaseDirectory -PathType Container)) {",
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
  config: ServerDeployConfig,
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

async function readRemoteScriptBody(scriptName: string): Promise<string> {
  const scriptPath = path.join(import.meta.dirname, "remote", scriptName);
  const script = await readFile(scriptPath, "utf8");
  const marker = "::PS_BODY";
  const markerIndex = script.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`remote deployment script has no PowerShell body: ${scriptName}`);
  }
  return script.slice(markerIndex + marker.length).replace(/^\r?\n/, "").trimEnd();
}

function encodePowerShellFile(body: string): string {
  // Windows PowerShell 5.1 needs a UTF-8 BOM to reliably decode non-ASCII strings.
  return Buffer.from(`\uFEFF${body}`, "utf8").toString("base64");
}

type RemotePowerShellRunnerOptions = {
  channel?: "beta" | "stable";
  config: ServerDeployConfig;
  scriptFileName: string;
  files: RemotePowerShellFile[];
  releaseTag?: string;
};

function buildRemoteConfig(
  config: ServerDeployConfig,
  releaseTag?: string,
  channel?: "beta" | "stable",
): string {
  return Buffer.from(JSON.stringify({
    downloadBase: config.downloadBase,
    downloader: config.downloader,
    ...(releaseTag ? { releaseTag } : {}),
    ...(channel ? { channel } : {}),
    repo: config.repo,
    token: config.token,
    urlBase: config.urlBase,
  }), "utf8").toString("base64");
}

function buildRemotePowerShellRunnerScript(
  { channel, config, files, releaseTag, scriptFileName }: RemotePowerShellRunnerOptions,
): string {
  const fileEntries = files.map(file =>
    `  ${quotePowerShellString(file.name)} = ${quotePowerShellString(file.bodyBase64)}`
  ).join("\n");

  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$tempDirectory = Join-Path ([IO.Path]::GetTempPath()) ('hidesign-release-' + [Guid]::NewGuid().ToString('N'))",
    `$scriptFileName = ${quotePowerShellString(scriptFileName)}`,
    "$exitCode = 1",
    "try {",
    "  New-Item -ItemType Directory -Force -Path $tempDirectory | Out-Null",
    "  $files = @{",
    fileEntries,
    "  }",
    "  foreach ($file in $files.GetEnumerator()) {",
    "    $filePath = Join-Path $tempDirectory $file.Key",
    "    [IO.File]::WriteAllBytes($filePath, [Convert]::FromBase64String($file.Value))",
    "  }",
    "  $configPath = Join-Path $tempDirectory 'config.json'",
  `  $encodedConfig = ${quotePowerShellString(buildRemoteConfig(config, releaseTag, channel))}`,
    "  [IO.File]::WriteAllText($configPath, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encodedConfig)))",
    "  [Environment]::SetEnvironmentVariable('SCRIPT_DIR', $tempDirectory, 'Process')",
    "  $powershellExecutable = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "  if (-not (Test-Path -LiteralPath $powershellExecutable -PathType Leaf)) {",
    `    Write-Output '${DEPLOYMENT_SETUP_FAILURE_MARKER} powershell.exe not found'`,
    "    exit 1",
    "  }",
    "  $scriptPath = Join-Path $tempDirectory $scriptFileName",
    "  $deploymentProcess = Start-Process -FilePath $powershellExecutable -ArgumentList @(",
    "    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath",
    "  ) -WorkingDirectory $tempDirectory -NoNewWindow -PassThru -Wait",
    "  $exitCode = if ($null -eq $deploymentProcess.ExitCode) { 0 } else { $deploymentProcess.ExitCode }",
    `  Write-Output ('${DEPLOYMENT_EXIT_CODE_MARKER} {0}' -f $exitCode)`,
    "} catch {",
    `  Write-Output ('${DEPLOYMENT_SETUP_FAILURE_MARKER} {0}' -f $_.Exception.Message)`,
    "} finally {",
    "  if (Test-Path -LiteralPath $tempDirectory) {",
    "    Remove-Item -LiteralPath $tempDirectory -Recurse -Force -ErrorAction SilentlyContinue",
    "  }",
    "}",
    "exit $exitCode",
    "",
  ].join("\n");
}

async function buildDeploymentRemoteScript(
  config: ServerDeployConfig,
  channel: "beta" | "stable",
  mode: ReleaseDeploymentMode,
  version: string,
): Promise<string> {
  const scriptName = getDeploymentScriptName(mode);
  const body = await readRemoteScriptBody(scriptName);
  return buildRemotePowerShellRunnerScript({
    channel,
    config,
    files: [{ bodyBase64: encodePowerShellFile(body), name: "deploy.ps1" }],
    releaseTag: releaseTag(version),
    scriptFileName: "deploy.ps1",
  });
}

async function buildUpdateRemoteScript(config: ServerDeployConfig): Promise<string> {
  const body = await readRemoteScriptBody(OPTIONAL_STAGE_2_UPDATE_SCRIPT);
  return buildRemotePowerShellRunnerScript({
    config,
    files: [{ bodyBase64: encodePowerShellFile(body), name: "update.ps1" }],
    scriptFileName: "update.ps1",
  });
}

function sanitizeOutput(value: string, config: ServerDeployConfig): string {
  return [config.serverPwd, config.token]
    .filter(secret => secret.length > 0)
    .reduce((output, secret) => output.split(secret).join("[REDACTED]"), value);
}

function hasFailureMarker(output: string): boolean {
  const normalized = output.toLowerCase();
  return FAILURE_MARKERS.some(marker => normalized.includes(marker.toLowerCase()));
}

function isRetryableResult(result: RemoteRunResult): boolean {
  if (result.output.includes(DEPLOYMENT_SETUP_FAILURE_MARKER)) return false;
  return result.status !== 0 || hasFailureMarker(result.output);
}

async function createAskpassExecutable(): Promise<AskpassExecutable> {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "hidesign-release-"));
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
  config: ServerDeployConfig,
  remoteScript: string,
  timeoutMinutes: number,
  askpass: AskpassExecutable,
): Promise<RemoteRunResult> {
  const encodedStdin = Buffer.from(remoteScript, "utf8").toString("base64");
  const stdinRunner = [
    "$encoded = [Console]::In.ReadToEnd().Trim()",
    "$script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))",
    "Invoke-Expression $script",
  ].join("; ");
  const encodedCommand = Buffer.from(stdinRunner, "utf16le").toString("base64");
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
}

async function runStage2Update(config: ServerDeployConfig, timeoutMinutes: number, askpass: AskpassExecutable): Promise<void> {
  console.log(`Running stage-2 update action: ${OPTIONAL_STAGE_2_UPDATE_SCRIPT}`);
  const remoteScript = await buildUpdateRemoteScript(config);
  const result = await runRemoteCommand(config, remoteScript, timeoutMinutes, askpass);
  const output = sanitizeOutput(result.output, config);
  if (output.trim().length > 0) console.log(output.trimEnd());

  if (
    result.status !== 0
    || hasFailureMarker(output)
    || !output.includes(UPDATE_RELEASE_SUCCESS_MARKER)
  ) {
    throw new Error("Optional stage-2 update action failed after deployment completed and verified");
  }
  console.log(`Optional stage-2 update action completed successfully: ${OPTIONAL_STAGE_2_UPDATE_SCRIPT}`);
}

async function runDeployment(options: RunOptions): Promise<void> {
  const config = await readServerDeployConfig(options.configPath, options.deploymentMode);
  const deploymentScriptName = getDeploymentScriptName(options.deploymentMode);
  const runsStage2Update = shouldRunStage2Update(options.deploymentMode);
  const downloadRoot = config.downloadBase.replace(/[\\/]+$/, "");
  const releaseDirectory = `${downloadRoot}\\${options.channel}\\versions\\${releaseTag(options.version)}`;

  if (options.dryRun) {
    console.log(JSON.stringify({
      attempts: options.attempts,
      channel: options.channel,
      configPath: path.resolve(options.configPath),
      deploymentMode: options.deploymentMode,
      deploymentScript: deploymentScriptName,
      dryRun: true,
      optionalStage2UpdateScript: runsStage2Update ? OPTIONAL_STAGE_2_UPDATE_SCRIPT : null,
      releaseDirectory,
      runsStage2Update,
      server: config.serverIp,
      successMarker: options.successMarker,
      timeoutMinutes: options.timeoutMinutes,
      user: config.serverUser,
    }, null, 2));
    return;
  }

  const expectedAssets = await readExpectedReleaseAssets(
    config,
    options.channel,
    options.version,
    options.deploymentMode,
  );
  const selectiveCleanupScript = buildSelectiveSha256CleanupScript(
    config,
    options.channel,
    options.version,
    expectedAssets,
  );
  const downloadCheckScript = buildDownloadCheckScript(
    config,
    options.channel,
    options.version,
    expectedAssets,
  );
  const remoteDeploymentScript = await buildDeploymentRemoteScript(
    config,
    options.channel,
    options.deploymentMode,
    options.version,
  );
  const askpass = await createAskpassExecutable();

  try {
    for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
      console.log(`Checking release assets before attempt ${attempt}; only SHA256-invalid files will be removed.`);
      const cleanup = await runRemoteCommand(
        config,
        selectiveCleanupScript,
        Math.max(options.timeoutMinutes, 30),
        askpass,
      );
      const cleanupOutput = sanitizeOutput(cleanup.output, config);
      if (cleanupOutput.trim().length > 0) console.log(cleanupOutput.trimEnd());
      if (
        cleanup.status !== 0
        || !cleanupOutput.includes("SHA256_CLEANUP_OK")
        || cleanupOutput.includes(SHA256_CLEANUP_FAILURE_MARKER)
      ) {
        console.error(`Selective cleanup failed before attempt ${attempt}.`);
        throw new Error(cleanupOutput.includes(SHA256_CLEANUP_FAILURE_MARKER)
          ? "Refusing to deploy because SHA256-invalid release assets could not be removed"
          : "Refusing to deploy because selective release-asset cleanup could not be verified");
      }

      console.log(`Deploying ${options.deploymentMode} release on attempt ${attempt}.`);
      const result = await runRemoteCommand(config, remoteDeploymentScript, options.timeoutMinutes, askpass);
      const output = sanitizeOutput(result.output, config);
      if (output.trim().length > 0) console.log(output.trimEnd());

      if (
        result.status === 0
        && !hasFailureMarker(output)
        && output.includes(options.successMarker)
      ) {
        const verification = await runRemoteCommand(
          config,
          downloadCheckScript,
          Math.max(options.timeoutMinutes, 30),
          askpass,
        );
        const verificationOutput = sanitizeOutput(verification.output, config);
        if (verificationOutput.trim().length > 0) console.log(verificationOutput.trimEnd());
        if (
          verification.status === 0
          && !hasFailureMarker(verificationOutput)
          && verificationOutput.includes("Download verification passed for")
        ) {
          console.log(`Server deployment completed successfully on attempt ${attempt}.`);
          if (runsStage2Update) await runStage2Update(config, options.timeoutMinutes, askpass);
          return;
        }

        console.error(`Download verification failed on attempt ${attempt}.`);
        if (attempt === options.attempts || !isRetryableResult(verification)) {
          throw new Error("Server deployment succeeded, but downloaded release assets failed verification");
        }
      } else {
        const reason = result.status !== 0 ? `exit code ${result.status}` : "success marker was not found";
        console.error(`Server deployment attempt ${attempt} failed: ${reason}`);
        if (attempt === options.attempts || !isRetryableResult(result)) {
          throw new Error(`Server deployment failed: ${reason}`);
        }
      }

      console.error(`Retrying the server deployment after attempt ${attempt} of ${options.attempts}.`);
      await sleep(options.retryDelaySeconds * 1000);
    }
  } finally {
    await askpass.cleanup();
  }
}

try {
  await runDeployment(parseOptions(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
