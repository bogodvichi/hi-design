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
  serverKeyPassphrase: string;
  serverKeyPath: string;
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
  fresh: boolean;
  retryDelaySeconds: number;
  successMarker: string;
  timeoutMinutes: number;
  version: string;
};

type AskpassExecutable = {
  cleanup: () => Promise<void>;
  path: string;
};

type RemotePowerShellFile = {
  name: string;
  bodyBase64: string;
};

type RemoteReleaseAsset = {
  browser_download_url: string;
  name: string;
  size: number;
};

type RemoteRelease = {
  assets: RemoteReleaseAsset[];
  created_at: string;
  prerelease: boolean;
  published_at?: string;
  tag_name: string;
};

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
    fresh: false,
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
    if (argument === "--fresh") {
      options.fresh = true;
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
  const rawServerKeyPath = typeof raw.serverKeyPath === "string" ? raw.serverKeyPath.trim() : "";
  const serverKeyPath = rawServerKeyPath.length > 0
    ? path.isAbsolute(rawServerKeyPath)
      ? rawServerKeyPath
      : path.resolve(path.dirname(resolvedPath), rawServerKeyPath)
    : "";
  const serverKeyPassphrase = typeof raw.serverKeyPassphrase === "string"
    && raw.serverKeyPassphrase.length > 0
    ? raw.serverKeyPassphrase
    : "";

  if (serverIp.length === 0) throw new Error(`release config serverIp is required: ${resolvedPath}`);
  if (serverUser.length === 0) throw new Error(`release config serverUser is required: ${resolvedPath}`);
  if (serverPwd.length === 0 && serverKeyPath.length === 0) {
    throw new Error(`release config requires either serverKeyPath or serverPwd: ${resolvedPath}`);
  }
  if (/[\r\n]/.test(serverPwd)) throw new Error(`release config serverPwd must be one line: ${resolvedPath}`);
  if (/[\r\n]/.test(serverKeyPath)) {
    throw new Error(`release config serverKeyPath must be one line: ${resolvedPath}`);
  }
  if (serverKeyPassphrase.length > 0 && serverKeyPath.length === 0) {
    throw new Error(`release config serverKeyPassphrase requires serverKeyPath: ${resolvedPath}`);
  }
  if (/[\r\n]/.test(serverKeyPassphrase)) {
    throw new Error(`release config serverKeyPassphrase must be one line: ${resolvedPath}`);
  }
  if (serverKeyPath.length > 0 && !existsSync(serverKeyPath)) {
    throw new Error(`release config serverKeyPath does not exist: ${serverKeyPath}`);
  }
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
    serverKeyPassphrase,
    serverKeyPath,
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

async function readRemoteRelease(
  config: ServerDeployConfig,
  channel: "beta" | "stable",
  version: string,
): Promise<RemoteRelease> {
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

  const release = await response.json() as RemoteRelease & { draft?: boolean };
  if (release.draft) throw new Error(`GitHub release ${tag} is still a draft`);
  const releaseChannel = release.prerelease ? "beta" : "stable";
  if (releaseChannel !== channel) {
    throw new Error(`GitHub release ${tag} is a ${releaseChannel} release; expected ${channel}`);
  }
  if (!Array.isArray(release.assets) || release.assets.length === 0) {
    throw new Error(`GitHub release ${tag} has no downloadable release assets`);
  }
  return {
    assets: release.assets,
    created_at: release.created_at,
    prerelease: release.prerelease,
    ...(release.published_at ? { published_at: release.published_at } : {}),
    tag_name: release.tag_name,
  };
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
  fresh?: boolean;
  scriptFileName: string;
  files: RemotePowerShellFile[];
  release?: RemoteRelease;
  releaseTag?: string;
};

function buildRemoteConfig(
  config: ServerDeployConfig,
  releaseTag?: string,
  channel?: "beta" | "stable",
  release?: RemoteRelease,
  fresh?: boolean,
): string {
  return Buffer.from(JSON.stringify({
    downloadBase: config.downloadBase,
    downloader: config.downloader,
    cleanExistingVersion: fresh === true,
    ...(releaseTag ? { releaseTag } : {}),
    ...(channel ? { channel } : {}),
    repo: config.repo,
    token: config.token,
    urlBase: config.urlBase,
    ...(release ? { release } : {}),
  }), "utf8").toString("base64");
}

function buildRemotePowerShellRunnerScript(
  { channel, config, files, fresh, release, releaseTag, scriptFileName }: RemotePowerShellRunnerOptions,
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
  `  $encodedConfig = ${quotePowerShellString(buildRemoteConfig(config, releaseTag, channel, release, fresh))}`,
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
  fresh: boolean,
): Promise<string> {
  const scriptName = getDeploymentScriptName(mode);
  const release = await readRemoteRelease(config, channel, version);
  const body = await readRemoteScriptBody(scriptName);
  return buildRemotePowerShellRunnerScript({
    channel,
    config,
    files: [{ bodyBase64: encodePowerShellFile(body), name: "deploy.ps1" }],
    release,
    releaseTag: releaseTag(version),
    scriptFileName: "deploy.ps1",
    fresh,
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
  return [config.serverPwd, config.serverKeyPassphrase, config.token]
    .filter(secret => secret.length > 0)
    .reduce((output, secret) => output.split(secret).join("[REDACTED]"), value);
}

function hasFailureMarker(output: string): boolean {
  const normalized = output.toLowerCase();
  if (/[1-9]\d*\s+download\(s\) failed\./i.test(normalized)) return true;
  return FAILURE_MARKERS
    .filter(marker => marker !== "download(s) failed.")
    .some(marker => normalized.includes(marker.toLowerCase()));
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
    "    var passphrase = Environment.GetEnvironmentVariable(\"HIDESIGN_SSH_KEY_PASSPHRASE\");",
    "    if (!string.IsNullOrEmpty(passphrase)) {",
    "      Console.Write(passphrase);",
    "      return;",
    "    }",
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

function buildSshArguments(
  config: ServerDeployConfig,
  encodedCommand: string,
): Array<string> {
  const authenticationArguments = config.serverKeyPath.length > 0
    ? [
      "-i", config.serverKeyPath,
      "-o", "IdentitiesOnly=yes",
      "-o", `PreferredAuthentications=${config.serverPwd.length > 0 ? "publickey,password" : "publickey"}`,
    ]
    : [];

  return [
    ...authenticationArguments,
    "-o", "BatchMode=no",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=4",
    `${config.serverUser}@${config.serverIp}`,
    "powershell.exe", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedCommand,
  ];
}

async function spawnRemoteCommand(
  config: ServerDeployConfig,
  command: string,
  timeoutMinutes: number,
  askpass: AskpassExecutable,
  input?: string,
): Promise<RemoteRunResult> {
  const encodedCommand = Buffer.from(command, "utf16le").toString("base64");
  const child = spawn("ssh", buildSshArguments(config, encodedCommand), {
    env: {
      ...process.env,
      DISPLAY: ":0",
      HIDESIGN_SERVER_PASSWORD: config.serverPwd,
      HIDESIGN_SSH_KEY_PASSPHRASE: config.serverKeyPassphrase,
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
  if (input != null) child.stdin?.end(`${input}\n`, "ascii");
  else child.stdin?.end();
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

async function spawnLocalScp(
  config: ServerDeployConfig,
  localScriptPath: string,
  remoteScriptPath: string,
  timeoutMinutes: number,
  askpass: AskpassExecutable,
): Promise<RemoteRunResult> {
  const scpArguments = [
    ...(config.serverKeyPath.length > 0
      ? [
        "-i", config.serverKeyPath,
        "-o", "IdentitiesOnly=yes",
        "-o", `PreferredAuthentications=${config.serverPwd.length > 0 ? "publickey,password" : "publickey"}`,
      ]
      : []),
    "-o", "BatchMode=no",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=4",
    // A Windows local path's drive colon can be parsed as a remote host separator.
    path.basename(localScriptPath),
    `${config.serverUser}@${config.serverIp}:${remoteScriptPath}`,
  ];
  const child = spawn("scp", scpArguments, {
    env: {
      ...process.env,
      DISPLAY: ":0",
      HIDESIGN_SERVER_PASSWORD: config.serverPwd,
      HIDESIGN_SSH_KEY_PASSPHRASE: config.serverKeyPassphrase,
      SSH_ASKPASS: askpass.path,
      SSH_ASKPASS_REQUIRE: "force",
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    cwd: path.dirname(localScriptPath),
  });

  const stdoutChunks: Array<Buffer> = [];
  const stderrChunks: Array<Buffer> = [];
  child.stdout?.on("data", chunk => stdoutChunks.push(chunk as Buffer));
  child.stderr?.on("data", chunk => stderrChunks.push(chunk as Buffer));
  child.stdin?.end();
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

async function runRemoteCommand(
  config: ServerDeployConfig,
  remoteScript: string,
  timeoutMinutes: number,
  askpass: AskpassExecutable,
): Promise<RemoteRunResult> {
  const localDirectory = await mkdtemp(path.join(os.tmpdir(), "hidesign-release-upload-"));
  const localScriptPath = path.join(localDirectory, "remote-command.ps1");

  try {
    await writeFile(localScriptPath, `\uFEFF${remoteScript}`, "utf8");
    const createDirectoryCommand = [
      "$directory = Join-Path $HOME ('hidesign-release-' + [Guid]::NewGuid().ToString('N'))",
      "New-Item -ItemType Directory -Force -Path $directory | Out-Null",
      "Write-Output ('REMOTE_TEMP_DIRECTORY: ' + $directory)",
    ].join("\n");
    const directoryResult = await spawnRemoteCommand(config, createDirectoryCommand, 1, askpass);
    const directoryOutput = sanitizeOutput(directoryResult.output, config);
    const remoteDirectory = /REMOTE_TEMP_DIRECTORY: (.+)/.exec(directoryOutput)?.[1]?.trim();
    if (directoryResult.status !== 0 || !remoteDirectory) {
      return {
        status: directoryResult.status || 255,
        output: `Could not create remote upload directory.\n${directoryOutput}`,
      };
    }

    const remoteScpPath = `/${remoteDirectory.replaceAll("\\", "/")}/remote-command.ps1`;
    const scpResult = await spawnLocalScp(
      config,
      localScriptPath,
      remoteScpPath,
      timeoutMinutes,
      askpass,
    );
    if (scpResult.status !== 0) {
      return {
        status: scpResult.status,
        output: `Could not upload remote command.\n${scpResult.output}`,
      };
    }

    const executeCommand = [
      "$ErrorActionPreference = 'Stop'",
      `$remoteScript = Join-Path ${quotePowerShellString(remoteDirectory)} 'remote-command.ps1'`,
      "$exitCode = 1",
      "try {",
      "  $output = & powershell.exe -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -File $remoteScript",
      "  $exitCode = if ($null -eq $LASTEXITCODE) { 0 } else { $LASTEXITCODE }",
      "  if ($output) { Write-Output $output }",
      "} catch {",
      `  Write-Output ('${DEPLOYMENT_SETUP_FAILURE_MARKER} {0}' -f $_.Exception.Message)`,
      "} finally {",
      "  if (Test-Path -LiteralPath $remoteScript) {",
      "    Remove-Item -LiteralPath (Split-Path -Parent $remoteScript) -Recurse -Force -ErrorAction SilentlyContinue",
      "  }",
      "}",
      "exit $exitCode",
    ].join("\n");
    return await spawnRemoteCommand(config, executeCommand, timeoutMinutes, askpass);
  } finally {
    await rm(localDirectory, { force: true, recursive: true });
  }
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
      fresh: options.fresh,
      optionalStage2UpdateScript: runsStage2Update ? OPTIONAL_STAGE_2_UPDATE_SCRIPT : null,
      releaseDirectory,
      runsStage2Update,
      serverAuth: config.serverKeyPath.length > 0 ? "key" : "password",
      server: config.serverIp,
      successMarker: options.successMarker,
      timeoutMinutes: options.timeoutMinutes,
      user: config.serverUser,
    }, null, 2));
    return;
  }

  const freshDeploymentScript = await buildDeploymentRemoteScript(
    config,
    options.channel,
    options.deploymentMode,
    options.version,
    options.fresh,
  );
  const retryDeploymentScript = await buildDeploymentRemoteScript(
    config,
    options.channel,
    options.deploymentMode,
    options.version,
    false,
  );
  const askpass = await createAskpassExecutable();

  try {
    for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
      console.log(`Deploying ${options.deploymentMode} release on attempt ${attempt}.`);
      const remoteDeploymentScript = attempt === 1 ? freshDeploymentScript : retryDeploymentScript;
      const result = await runRemoteCommand(config, remoteDeploymentScript, options.timeoutMinutes, askpass);
      const output = sanitizeOutput(result.output, config);
      if (output.trim().length > 0) console.log(output.trimEnd());

      if (
        result.status === 0
        && !hasFailureMarker(output)
        && output.includes(options.successMarker)
      ) {
        console.log(`Server deployment completed successfully on attempt ${attempt}.`);
        if (runsStage2Update) await runStage2Update(config, options.timeoutMinutes, askpass);
        return;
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
