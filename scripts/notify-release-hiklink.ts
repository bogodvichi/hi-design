#!/usr/bin/env node
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

type HiklinkResult = { ok: boolean; status: number };
type ReleaseChannel = "beta" | "stable";
type ReleaseLinkConfig = {
  repo: string;
  urlBase: string;
  recipients: string[];
};
type ParseOptions = {
  channel: ReleaseChannel;
  version: string;
  step: 1 | 2;
  configPath: string;
  dryRun: boolean;
};

const { sendHiklinkMessage } = createRequire(import.meta.url)(
  "../hidesign-web/app/utils/hiklink.js",
) as { sendHiklinkMessage: (content: string, username: string) => Promise<HiklinkResult> };

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const VALUE_FLAGS = new Set(["--channel", "--config", "--version", "--step"]);

async function readReleaseLinkConfig(configPath: string): Promise<ReleaseLinkConfig> {
  const resolvedPath = path.resolve(configPath);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(resolvedPath, "utf8")) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`could not read release config ${resolvedPath}: ${reason}`);
  }

  const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
  const urlBase = typeof raw.urlBase === "string" ? raw.urlBase.trim().replace(/\/+$/, "") : "";
  const rawRecipients = raw.nofityUsers;
  const recipients = Array.isArray(rawRecipients)
    ? rawRecipients.filter((recipient): recipient is string => typeof recipient === "string")
    : typeof rawRecipients === "string"
      ? [rawRecipients]
      : [];
  const normalizedRecipients = [...new Set(recipients.map(recipient => recipient.trim().toLowerCase()))]
    .filter(recipient => recipient.length > 0);
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`release config repo must be owner/name: ${resolvedPath}`);
  }
  if (!/^https:\/\//.test(urlBase)) {
    throw new Error(`release config urlBase must be an https URL: ${resolvedPath}`);
  }
  if (normalizedRecipients.length === 0) {
    throw new Error(`release config nofityUsers must contain at least one recipient: ${resolvedPath}`);
  }

  return { repo, urlBase, recipients };
}

function parseOptions(argv: string[]): ParseOptions {
  const options: Omit<ParseOptions, "step"> & { step: 0 | 1 | 2 } = {
    channel: "beta",
    version: "",
    step: 0,
    configPath: process.env.HIDESIGN_RELEASE_CONFIG
      ?? path.resolve(import.meta.dirname, "..", ".config.json"),
    dryRun: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) {
      throw new Error("invalid arguments");
    }

    const [name, inlineValue] = argument.includes("=")
      ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)]
      : [argument, ""];

    if (name === "--dry-run") {
      if (inlineValue) {
        throw new Error("--dry-run does not accept a value");
      }
      options.dryRun = true;
      continue;
    }

    if (!VALUE_FLAGS.has(name)) {
      throw new Error(`unknown option: ${name}`);
    }

    const value = inlineValue || argv[++index];
    if (value == null || value.length === 0) {
      throw new Error(`${name} requires a value`);
    }

    switch (name) {
      case "--channel":
        if (value !== "beta" && value !== "stable") {
          throw new Error(`unsupported channel: ${value}`);
        }
        options.channel = value;
        break;
      case "--version":
        options.version = value.trim();
        if (!options.version || /[\r\n]/.test(options.version)) {
          throw new Error("version must be one non-empty line");
        }
        break;
      case "--config":
        options.configPath = value;
        break;
      case "--step":
        if (value !== "1" && value !== "2") {
          throw new Error(`unsupported step: ${value}; expected 1 or 2`);
        }
        options.step = Number(value) as 1 | 2;
        break;
      default:
        throw new Error(`unsupported value for ${name}`);
    }
  }

  if (!options.version) {
    throw new Error("--version is required");
  }
  if (options.step !== 1 && options.step !== 2) {
    throw new Error("--step is required and must be 1 or 2");
  }

  return { ...options, step: options.step as 1 | 2 };
}

function releaseTag(version: string): string {
  return `v${version.replace(/^v/, "")}`;
}

function githubReleaseUrl(repo: string, version: string): string {
  return `https://github.com/${repo}/releases/tag/${releaseTag(version)}`;
}

function serverDownloadUrl(urlBase: string, channel: ReleaseChannel, version: string): string {
  return `${urlBase}/${channel}/versions/${releaseTag(version)}/index.html`;
}

function buildMessage(
  { channel, step, version }: Pick<ParseOptions, "channel" | "step" | "version">,
  config: Pick<ReleaseLinkConfig, "repo" | "urlBase">,
) {
  const channelLabel = channel === "beta" ? "Beta" : "Stable";
  const releaseVersion = version.replace(/^v/, "");
  const stage = step === 1 ? "GitHub 构建成功" : "服务器同步成功";
  const link = step === 1
    ? githubReleaseUrl(config.repo, releaseVersion)
    : serverDownloadUrl(config.urlBase, channel, releaseVersion);

  return [
    `【Hi Design发布通知】${step}/2 ${stage}：${channelLabel} ${releaseVersion}`,
    link,
  ].join("\n");
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as Error & { status?: unknown }).status;
  if (typeof status === "number") return RETRYABLE_STATUSES.has(status);
  return error.cause != null;
}

async function notifyRecipient(
  message: string,
  recipient: string,
): Promise<void> {
  let lastError: Error & { status?: number } = new Error("Hiklink notification failed");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const result = await sendHiklinkMessage(message, recipient);
      if (result.ok) {
        console.log(`Hiklink notification sent to ${recipient} (HTTP ${result.status}).`);
        return;
      }

      lastError = Object.assign(new Error(`Hiklink returned HTTP ${result.status}`), {
        status: result.status,
      });
      lastError.status = result.status;
      console.error(`Hiklink notification attempt ${attempt} failed for ${recipient}: HTTP ${result.status}`);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      console.error(`Hiklink notification attempt ${attempt} failed for ${recipient}: ${lastError.message}`);
    }

    if (attempt === MAX_ATTEMPTS || !isRetryable(lastError)) {
      break;
    }
    await sleep(attempt * 1000);
  }

  throw lastError;
}

async function notify(options: ParseOptions): Promise<void> {
  const config = await readReleaseLinkConfig(options.configPath);
  const message = buildMessage(options, config);

  if (options.dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      recipients: config.recipients,
      message,
      githubReleaseUrl: githubReleaseUrl(config.repo, options.version.replace(/^v/, "")),
      serverDownloadUrl: serverDownloadUrl(config.urlBase, options.channel, options.version.replace(/^v/, "")),
    }, null, 2));
    return;
  }

  const failures: string[] = [];
  for (const recipient of config.recipients) {
    try {
      await notifyRecipient(message, recipient);
    } catch (error) {
      failures.push(`${recipient}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`Hiklink notification failed: ${failures.join("; ")}`);
  }
}

try {
  await notify(parseOptions(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
