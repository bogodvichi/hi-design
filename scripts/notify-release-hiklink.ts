#!/usr/bin/env node
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import process from "node:process";

import {
  buildReleaseNotificationMessage,
  parseReleaseNotificationOptions,
  type ReleaseNotificationConfig,
  type ReleaseNotificationOptions,
} from "./lib/release-notifications.ts";

type HiklinkResult = { ok: boolean; status: number };
type ReleaseLinkConfig = ReleaseNotificationConfig & {
  recipients: string[];
  token: string;
};

const { sendHiklinkMessage } = createRequire(import.meta.url)(
  "../hidesign-web/app/utils/hiklink.js",
) as { sendHiklinkMessage: (content: string, username: string) => Promise<HiklinkResult> };

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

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
  const token = typeof raw.token === "string" ? raw.token.trim() : "";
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

  return { repo, urlBase, recipients, token };
}

function releaseTag(version: string): string {
  return `v${version.replace(/^v/, "")}`;
}

function githubReleaseUrl(repo: string, version: string): string {
  return `https://github.com/${repo}/releases/tag/${releaseTag(version)}`;
}

function serverDownloadUrl(urlBase: string, channel: ReleaseNotificationOptions["channel"], version: string): string {
  return `${urlBase}/${channel}/versions/${releaseTag(version)}/index.html`;
}

type RemoteRelease = {
  published_at?: string;
};

async function readReleasePublishedAt(
  config: Pick<ReleaseLinkConfig, "repo" | "token">,
  version: string,
): Promise<string> {
  const tag = releaseTag(version);
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "hi-design-release-notification",
  };
  if (config.token) headers.Authorization = `Bearer ${config.token}`;

  const response = await fetch(`https://api.github.com/repos/${config.repo}/releases/tags/${encodeURIComponent(tag)}`, { headers });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub release lookup failed for ${tag}: HTTP ${response.status} ${body.slice(0, 300)}`);
  }
  const release = await response.json() as RemoteRelease;
  if (!release.published_at) {
    throw new Error(`GitHub release ${tag} does not have a published time`);
  }
  return release.published_at;
}

function buildMessage(
  options: Pick<
    ReleaseNotificationOptions,
    "channel" | "step" | "deploymentMode" | "version" | "previewSend"
  > & {
    builder: string;
    timestamp?: string;
  },
  config: Pick<ReleaseLinkConfig, "repo" | "urlBase">,
) {
  return buildReleaseNotificationMessage(options, config);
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

async function notify(options: ReleaseNotificationOptions): Promise<void> {
  const config = await readReleaseLinkConfig(options.configPath);
  const timestamp = options.step === 1
    ? await readReleasePublishedAt(config, options.version.replace(/^v/, ""))
    : new Date().toISOString();
  const message = buildMessage({
    ...options,
    builder: userInfo().username,
    timestamp,
  }, config);

  if (options.dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      previewSend: options.previewSend,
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
  await notify(parseReleaseNotificationOptions(
    process.argv.slice(2),
    process.env.HIDESIGN_RELEASE_CONFIG
      ?? path.resolve(import.meta.dirname, "..", ".config.json"),
  ));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
