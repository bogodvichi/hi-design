import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

type ReleaseChannel = "beta" | "stable";
type SmokeMode = "skip" | "core" | "full";

type ReleaseToolConfig = {
  apiBaseUrl: string;
  dispatchRef: string | null;
  macSmoke: SmokeMode;
  repo: string;
  token: string | null;
  winSmoke: SmokeMode;
  workflowRef: string | null;
};

type VersionParts = {
  core: [number, number, number];
  betaNumber: number | null;
};

type ReleaseSummary = {
  draft: boolean;
  id: number;
  prerelease: boolean;
  tag: string;
  url: string | null;
};

type ReleasePlan = {
  existingRelease: ReleaseSummary | null;
  existingTag: boolean;
  channel: ReleaseChannel;
  configPath: string;
  dispatchRef: string;
  inputs: Record<string, string>;
  latest: {
    beta: string | null;
    packageVersion: string | null;
    stable: string | null;
  };
  release: ReleaseSummary | null;
  releaseVersion: string;
  repo: string;
  suggestedVersion: string | null;
  tag: string;
  tagExists: boolean;
  willDeleteExistingRelease: boolean;
  willDeleteExistingTag: boolean;
  overwriteExistingVersion: boolean;
  workflow: string;
  workflowRef: string | null;
};

type WorkflowRunSummary = {
  conclusion: string | null;
  createdAt: string;
  id: number;
  status: string | null;
  url: string;
};

type WorkflowRun = {
  conclusion: string | null;
  created_at: string;
  head_branch: string | null;
  id: number;
  status: string | null;
  url: string;
};

type WorkflowRunsResponse = {
  workflow_runs: WorkflowRun[];
};

type GitHubRelease = {
  assets: unknown[];
  draft: boolean;
  id: number;
  html_url: string | null;
  prerelease: boolean;
  tag_name: string;
};

type GitHubRef = {
  object: {
    sha: string;
  };
};

type GitHubContent = {
  content: string;
};

type CommandLineOptions = {
  channel?: string;
  config?: string;
  overwrite: boolean;
  json: boolean;
  macSmoke?: string;
  noWatch: boolean;
  ref?: string;
  timeoutMinutes: string;
  version?: string;
  winSmoke?: string;
  workflowRef?: string;
  yes: boolean;
};

const workflows: Record<ReleaseChannel, string> = {
  beta: ".github/workflows/release-beta.yml",
  stable: ".github/workflows/release-stable.yml",
};

const betaPattern = /^(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$/;
const stablePattern = /^(\d+)\.(\d+)\.(\d+)$/;
const versionTagPattern = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;
const releasePollIntervalMs = 20_000;
const releaseCheckIntervalMs = 5_000;
const releaseCheckTimeoutMs = 3 * 60_000;

export function parseCommandLine(argv: readonly string[]): { command: string; options: CommandLineOptions } {
  const [command = "", ...rest] = argv;
  const options: CommandLineOptions = {
    overwrite: false,
    json: false,
    noWatch: false,
    timeoutMinutes: "120",
    yes: false,
  };

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg == null) throw new Error("unexpected missing command-line argument");
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const separator = arg.indexOf("=");
    const name = separator === -1 ? arg.slice(2) : arg.slice(2, separator);
    const inlineValue = separator === -1 ? undefined : arg.slice(separator + 1);
    const valueNames = new Set([
      "channel",
      "config",
      "version",
      "ref",
      "workflow-ref",
      "mac-smoke",
      "win-smoke",
      "timeout-minutes",
    ]);
    if (!valueNames.has(name) && name !== "json" && name !== "yes" && name !== "no-watch" && name !== "overwrite") {
      throw new Error(`unknown option: --${name}`);
    }

    if (name === "json" || name === "yes" || name === "no-watch" || name === "overwrite") {
      if (inlineValue != null) throw new Error(`--${name} does not accept a value`);
      if (name === "json") options.json = true;
      if (name === "yes") options.yes = true;
      if (name === "no-watch") options.noWatch = true;
      if (name === "overwrite") options.overwrite = true;
      continue;
    }

    const value = inlineValue ?? rest[index + 1];
    if (inlineValue == null) index += 1;
    if (value == null || value.startsWith("--")) throw new Error(`--${name} requires a value`);

    if (name === "channel") options.channel = value;
    else if (name === "config") options.config = value;
    else if (name === "version") options.version = value;
    else if (name === "ref") options.ref = value;
    else if (name === "workflow-ref") options.workflowRef = value;
    else if (name === "mac-smoke") options.macSmoke = value;
    else if (name === "win-smoke") options.winSmoke = value;
    else if (name === "timeout-minutes") options.timeoutMinutes = value;
    else throw new Error(`unknown option: --${name}`);
  }

  if (command !== "plan" && command !== "run") {
    throw new Error(`expected command plan or run, got ${command || "<empty>"}`);
  }

  return { command, options };
}

export function assertConfirmedVersion(options: Pick<CommandLineOptions, "version" | "yes">): void {
  if (options.yes && options.version == null) {
    throw new Error("--yes requires --version; dispatch only an explicitly confirmed version");
  }
}

export function resolveOverwriteIntent(
  options: Pick<CommandLineOptions, "overwrite" | "version">,
): boolean {
  // An explicitly confirmed release version is also the override intent. The
  // dispatcher still shows the destructive plan before the confirmed run.
  return options.overwrite || options.version != null;
}

export function resolveSmokeModes(
  channel: ReleaseChannel,
  requested: Pick<CommandLineOptions, "macSmoke" | "winSmoke">,
  config: Pick<ReleaseToolConfig, "macSmoke" | "winSmoke">,
): { macSmoke: SmokeMode; winSmoke: SmokeMode } {
  if (channel === "stable" && (requested.macSmoke != null || requested.winSmoke != null)) {
    throw new Error("release-stable does not accept smoke mode inputs");
  }
  return {
    macSmoke: channel === "beta" ? parseSmokeMode(requested.macSmoke, config.macSmoke) : "core",
    winSmoke: channel === "beta" ? parseSmokeMode(requested.winSmoke, config.winSmoke) : "core",
  };
}

function parseSmokeMode(value: string | undefined, fallback: SmokeMode): SmokeMode {
  if (value == null) return fallback;
  if (value === "skip" || value === "core" || value === "full") return value;
  throw new Error(`invalid smoke mode: ${value}; expected skip, core, or full`);
}

function parseInteger(value: string, name: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`invalid ${name}: ${value}`);
  return parsed;
}

export async function readConfig(pathText: string): Promise<ReleaseToolConfig> {
  const configPath = path.resolve(pathText);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`could not read release config ${configPath}: ${reason}`);
  }

  const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`release config repo must be owner/name: ${configPath}`);

  const token = typeof raw.token === "string" && raw.token.trim().length > 0 ? raw.token.trim() : null;
  const apiBaseUrl =
    typeof raw.apiBaseUrl === "string" && raw.apiBaseUrl.trim().length > 0
      ? raw.apiBaseUrl.trim().replace(/\/$/, "")
      : "https://api.github.com";

  return {
    apiBaseUrl,
    dispatchRef: typeof raw.dispatchRef === "string" && raw.dispatchRef.trim().length > 0 ? raw.dispatchRef.trim() : null,
    macSmoke: parseSmokeMode(typeof raw.macSmoke === "string" ? raw.macSmoke : undefined, "core"),
    repo,
    token,
    winSmoke: parseSmokeMode(typeof raw.winSmoke === "string" ? raw.winSmoke : undefined, "core"),
    workflowRef:
      typeof raw.workflowRef === "string" && raw.workflowRef.trim().length > 0 ? raw.workflowRef.trim() : null,
  };
}

export function defaultConfigPath(projectRoot: string = path.resolve(import.meta.dirname, "..")): string {
  const override = process.env.HIDESIGN_RELEASE_CONFIG;
  if (override) return override;
  const projectConfigPath = path.join(projectRoot, ".config.json");
  if (!existsSync(projectConfigPath)) {
    throw new Error(`missing required release config: ${projectConfigPath}; create .config.json before dispatching`);
  }
  return projectConfigPath;
}

function requestHeaders(token: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "hi-design-release-dispatcher",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token != null) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function githubRequest<T>(
  config: Pick<ReleaseToolConfig, "apiBaseUrl" | "token">,
  endpoint: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${config.apiBaseUrl}${endpoint}`, {
    ...init,
    headers: { ...requestHeaders(config.token), ...(init.headers as Record<string, string> | undefined) },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API ${init.method ?? "GET"} ${endpoint} failed with ${response.status}: ${body}`);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function githubOptional<T>(
  config: Pick<ReleaseToolConfig, "apiBaseUrl" | "repo" | "token">,
  endpoint: string,
): Promise<T | null> {
  try {
    return await githubRequest<T>(config, endpoint);
  } catch (error) {
    if (error instanceof Error && error.message.includes(" failed with 404: ")) return null;
    throw error;
  }
}

async function currentGitBranch(): Promise<string | null> {
  try {
    const stdout = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" });
    return stdout.trim().length > 0 ? stdout.trim() : null;
  } catch {
    return null;
  }
}

function parseVersion(value: string): VersionParts | null {
  const betaMatch = betaPattern.exec(value);
  if (betaMatch != null) {
    const [major = "", minor = "", patch = "", betaNumber = ""] = betaMatch.slice(1);
    return {
      betaNumber: Number(betaNumber),
      core: [Number(major), Number(minor), Number(patch)],
    };
  }

  const stableMatch = stablePattern.exec(value);
  if (stableMatch != null) {
    const [major = "", minor = "", patch = ""] = stableMatch.slice(1);
    return { betaNumber: null, core: [Number(major), Number(minor), Number(patch)] };
  }
  return null;
}

function formatVersion(parts: VersionParts): string {
  const core = parts.core.map((number) => String(number)).join(".");
  return parts.betaNumber == null ? core : `${core}-beta.${parts.betaNumber}`;
}

function compareVersionParts(left: VersionParts, right: VersionParts): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (left.betaNumber == null && right.betaNumber == null) return 0;
  if (left.betaNumber == null) return 1;
  if (right.betaNumber == null) return -1;
  return left.betaNumber - right.betaNumber;
}

function compareVersionText(left: string, right: string): number {
  const parsedLeft = parseVersion(left);
  const parsedRight = parseVersion(right);
  if (parsedLeft == null || parsedRight == null) throw new Error(`invalid release version comparison: ${left}, ${right}`);
  return compareVersionParts(parsedLeft, parsedRight);
}

function greaterCore(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return compareVersionParts({ betaNumber: null, core: left }, { betaNumber: null, core: right }) >= 0 ? left : right;
}

function incrementPatch(core: [number, number, number]): [number, number, number] {
  return [core[0], core[1], core[2] + 1];
}

function compareReleases(left: GitHubRelease, right: GitHubRelease): number {
  const parsedLeft = parseVersion(left.tag_name.replace(/^v/, ""));
  const parsedRight = parseVersion(right.tag_name.replace(/^v/, ""));
  if (parsedLeft == null || parsedRight == null) return 0;
  return compareVersionParts(parsedRight, parsedLeft);
}

function releaseVersionFromTag(tag: string): string | null {
  const match = versionTagPattern.exec(tag);
  return match == null ? null : tag.slice(1);
}

async function readRemotePackageVersion(
  config: Pick<ReleaseToolConfig, "apiBaseUrl" | "repo" | "token">,
  ref: string,
): Promise<string | null> {
  const content = await githubOptional<GitHubContent>(
    config,
    `/repos/${config.repo}/contents/package.json?ref=${encodeURIComponent(ref)}`,
  );
  if (content == null) return null;
  const decoded = Buffer.from(content.content, "base64").toString("utf8");
  const parsed = JSON.parse(decoded) as { version?: unknown };
  return typeof parsed.version === "string" && parseVersion(parsed.version) != null ? parsed.version : null;
}

async function listReleases(
  config: Pick<ReleaseToolConfig, "apiBaseUrl" | "repo" | "token">,
): Promise<GitHubRelease[]> {
  const releases = await githubRequest<GitHubRelease[]>(
    config,
    `/repos/${config.repo}/releases?per_page=100&page=1`,
  );
  return releases;
}

function latestReleaseForChannel(releases: readonly GitHubRelease[], channel: ReleaseChannel): string | null {
  const versions = releases
    .filter((release) => !release.draft && release.prerelease === (channel === "beta"))
    .map((release) => ({ release, version: releaseVersionFromTag(release.tag_name) }))
    .filter((entry): entry is { release: GitHubRelease; version: string } => entry.version != null)
    .filter(({ version }) => {
      const parts = parseVersion(version);
      return parts != null && (channel === "beta" ? parts.betaNumber != null : parts.betaNumber == null);
    })
    .sort((left, right) => compareReleases(left.release, right.release));
  return versions[0]?.version ?? null;
}

export function suggestNextVersion(input: {
  betaLatest: string | null;
  channel: ReleaseChannel;
  packageVersion: string | null;
  stableLatest: string | null;
}): string | null {
  const betaParts = input.betaLatest == null ? null : parseVersion(input.betaLatest);
  const stableParts = input.stableLatest == null ? null : parseVersion(input.stableLatest);
  const packageParts = input.packageVersion == null ? null : parseVersion(input.packageVersion);

  if (input.channel === "beta") {
    if (betaParts?.betaNumber != null) {
      const stableCore = stableParts?.core ?? [0, 0, 0];
      const baselineCore = packageParts?.core == null
        ? greaterCore(stableCore, betaParts.core)
        : greaterCore(packageParts.core, stableCore);
      const continuing = compareVersionParts(
        { betaNumber: null, core: betaParts.core },
        { betaNumber: null, core: baselineCore },
      ) >= 0;
      return continuing
        ? formatVersion({ betaNumber: betaParts.betaNumber + 1, core: betaParts.core })
        : formatVersion({ betaNumber: 1, core: baselineCore });
    }

    if (packageParts != null) return formatVersion({ betaNumber: 1, core: packageParts.core });
    if (stableParts != null) return formatVersion({ betaNumber: 1, core: incrementPatch(stableParts.core) });
    return null;
  }

  const candidates: Array<VersionParts | null> = [betaParts, stableParts, packageParts].map((parts) => {
    if (parts == null) return null;
    return { betaNumber: null, core: parts.core };
  });
  const definedCandidates = candidates.filter((parts): parts is VersionParts => parts != null);
  if (definedCandidates.length === 0) return null;
  const firstCandidate = definedCandidates[0];
  if (firstCandidate == null) return null;
  const newestCore = definedCandidates.reduce(
    (left, right) => (compareVersionParts(left, right) >= 0 ? left : right),
    firstCandidate,
  );

  if (input.channel === "stable") {
    const stableCore = stableParts?.core ?? null;
    if (
      stableCore != null &&
      compareVersionParts({ betaNumber: null, core: stableCore }, newestCore) >= 0
    ) {
      return formatVersion({ betaNumber: null, core: incrementPatch(stableCore) });
    }
    return formatVersion(newestCore);
  }

  const betaCore = betaParts?.core ?? null;
  if (betaCore != null && compareVersionParts({ betaNumber: null, core: betaCore }, newestCore) >= 0) {
    return formatVersion({ betaNumber: (betaParts?.betaNumber ?? 0) + 1, core: betaCore });
  }
  return formatVersion({ betaNumber: 1, core: incrementPatch(newestCore.core) });
}

function toReleaseSummary(release: GitHubRelease): ReleaseSummary {
  return {
    draft: release.draft,
    id: release.id,
    prerelease: release.prerelease,
    tag: release.tag_name,
    url: release.html_url,
  };
}

async function resolveDispatchRef(config: ReleaseToolConfig, requested: string | undefined): Promise<string> {
  const candidate = requested ?? config.dispatchRef ?? (await currentGitBranch());
  if (candidate == null || candidate.trim().length === 0) {
    throw new Error("could not resolve dispatch ref; pass --ref or set dispatchRef in the release config");
  }
  return candidate.trim();
}

async function buildPlan(input: {
  channel: ReleaseChannel;
  config: ReleaseToolConfig;
  configPath: string;
  allowOverwrite: boolean;
  macSmoke: SmokeMode;
  releaseVersion: string | undefined;
  requestedDispatchRef: string | undefined;
  requestedWorkflowRef: string | undefined;
  winSmoke: SmokeMode;
}): Promise<ReleasePlan> {
  const dispatchRef = await resolveDispatchRef(input.config, input.requestedDispatchRef);
  const workflowRef = input.requestedWorkflowRef ?? input.config.workflowRef ?? dispatchRef;
  const branchRef = await githubOptional<GitHubRef>(
    input.config,
    `/repos/${input.config.repo}/git/ref/heads/${encodeURIComponent(dispatchRef)}`,
  );
  const tagRef = branchRef == null
    ? await githubOptional<GitHubRef>(
        input.config,
        `/repos/${input.config.repo}/git/ref/tags/${encodeURIComponent(dispatchRef)}`,
      )
    : null;
  if (branchRef == null && tagRef == null) {
    throw new Error(`dispatch ref does not exist on GitHub: ${dispatchRef}`);
  }

  const workflowFile = await githubOptional<GitHubContent>(
    input.config,
    `/repos/${input.config.repo}/contents/${encodeURIComponent(workflows[input.channel])}?ref=${encodeURIComponent(dispatchRef)}`,
  );
  if (workflowFile == null) {
    throw new Error(`${workflows[input.channel]} is not available at dispatch ref ${dispatchRef}`);
  }

  const [releases, packageVersion] = await Promise.all([
    listReleases(input.config),
    readRemotePackageVersion(input.config, dispatchRef),
  ]);
  const betaLatest = latestReleaseForChannel(releases, "beta");
  const stableLatest = latestReleaseForChannel(releases, "stable");
  const suggestedVersion = suggestNextVersion({ betaLatest, channel: input.channel, packageVersion, stableLatest });
  const releaseVersion = input.releaseVersion ?? suggestedVersion;
  if (releaseVersion == null) {
    throw new Error("could not determine a release version; pass --version");
  }
  const parsedVersion = parseVersion(releaseVersion);
  if (parsedVersion == null) {
    const expected = input.channel === "beta" ? "x.y.z-beta.N" : "x.y.z";
    throw new Error(`invalid ${input.channel} version ${releaseVersion}; expected ${expected}`);
  }
  if (input.channel === "beta" && parsedVersion.betaNumber == null) {
    throw new Error(`invalid beta version ${releaseVersion}; expected x.y.z-beta.N`);
  }
  if (input.channel === "stable" && parsedVersion.betaNumber != null) {
    throw new Error(`invalid stable version ${releaseVersion}; expected x.y.z`);
  }

  const channelLatest = input.channel === "beta" ? betaLatest : stableLatest;
  const tag = `v${releaseVersion}`;
  const tagExists = (await githubOptional<GitHubRef>(
    input.config,
    `/repos/${input.config.repo}/git/ref/tags/${encodeURIComponent(tag)}`,
  )) != null;
  const existingRelease = await githubOptional<GitHubRelease>(
    input.config,
    `/repos/${input.config.repo}/releases/tags/${encodeURIComponent(tag)}`,
  );
  const overwriteExistingVersion = input.allowOverwrite && (tagExists || existingRelease != null);
  if (tagExists && !overwriteExistingVersion) {
    throw new Error(`tag ${tag} already exists; choose another version or pass an explicit version to overwrite it`);
  }
  if (existingRelease != null && !overwriteExistingVersion) {
    throw new Error(`release ${tag} already exists; choose another version or pass an explicit version to overwrite it`);
  }
  if (
    !overwriteExistingVersion &&
    channelLatest != null &&
    compareVersionText(releaseVersion, channelLatest) <= 0
  ) {
    throw new Error(`${input.channel} version ${releaseVersion} is not newer than latest ${channelLatest}`);
  }
  const inputs: Record<string, string> = { release_version: releaseVersion };
  if (workflowRef !== dispatchRef) inputs.ref = workflowRef;
  if (input.channel === "beta") {
    inputs.mac_arm64_smoke_mode = input.macSmoke;
    inputs.win_x64_smoke_mode = input.winSmoke;
  }

  return {
    channel: input.channel,
    existingRelease: existingRelease == null ? null : toReleaseSummary(existingRelease),
    existingTag: tagExists,
    configPath: input.configPath,
    dispatchRef,
    inputs,
    latest: { beta: betaLatest, packageVersion, stable: stableLatest },
    release: null,
    releaseVersion,
    repo: input.config.repo,
    suggestedVersion,
    tag,
    tagExists,
    willDeleteExistingRelease: existingRelease != null,
    willDeleteExistingTag: tagExists,
    overwriteExistingVersion,
    workflow: workflows[input.channel],
    workflowRef,
  };
}

async function deleteExistingReleaseAndTag(config: ReleaseToolConfig, plan: ReleasePlan): Promise<void> {
  if (plan.existingRelease != null) {
    await githubRequest<void>(
      config,
      `/repos/${plan.repo}/releases/${plan.existingRelease.id}`,
      { method: "DELETE" },
    );
  }
  if (plan.willDeleteExistingTag) {
    await githubRequest<void>(
      config,
      `/repos/${plan.repo}/git/refs/tags/${encodeURIComponent(plan.tag)}`,
      { method: "DELETE" },
    );
  }
}

async function promptForConfirmation(plan: ReleasePlan): Promise<void> {
  if (process.stdin.isTTY !== true) {
    throw new Error("dispatch requires explicit confirmation; rerun with --version and --yes after the user confirms");
  }
  const readline = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await readline.question(
      `Dispatch ${plan.workflow} for ${plan.releaseVersion} from ${plan.dispatchRef}? [y/N] `,
    );
    if (!/^(?:y|yes)$/i.test(answer.trim())) throw new Error("dispatch cancelled by user");
  } finally {
    readline.close();
  }
}

async function dispatchWorkflow(config: ReleaseToolConfig, plan: ReleasePlan): Promise<void> {
  await githubRequest<void>(config, `/repos/${plan.repo}/actions/workflows/${encodeURIComponent(plan.workflow)}/dispatches`, {
    body: JSON.stringify({ ref: plan.dispatchRef, inputs: plan.inputs }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

async function waitForDispatchedRun(
  config: ReleaseToolConfig,
  plan: ReleasePlan,
  dispatchedAt: Date,
  noWatch: boolean,
): Promise<WorkflowRunSummary | null> {
  const deadline = Date.now() + 2 * 60_000;
  while (Date.now() < deadline) {
    const response = await githubRequest<WorkflowRunsResponse>(
      config,
      `/repos/${plan.repo}/actions/runs?event=workflow_dispatch&created=%3E%3D${encodeURIComponent(dispatchedAt.toISOString())}&per_page=30`,
    );
    const run = response.workflow_runs
      .filter((candidate) => candidate.head_branch === plan.dispatchRef && new Date(candidate.created_at) >= dispatchedAt)
      .sort((left, right) => new Date(right.created_at).getTime() - new Date(left.created_at).getTime())[0];
    if (run != null) {
      return {
        conclusion: run.conclusion,
        createdAt: run.created_at,
        id: run.id,
        status: run.status,
        url: run.url,
      };
    }
    if (noWatch) throw new Error("dispatch succeeded, but the workflow run was not visible before the no-watch lookup ended");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error("could not find the dispatched workflow run");
}

async function waitForRunCompletion(
  config: ReleaseToolConfig,
  plan: ReleasePlan,
  run: WorkflowRunSummary,
  timeoutMinutes: number,
): Promise<WorkflowRunSummary> {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  let current = run;
  while (Date.now() < deadline) {
    if (current.status === "completed") {
      if (current.conclusion === "success") return current;
      throw new Error(`release workflow failed with conclusion ${current.conclusion}: ${current.url}`);
    }
    await new Promise((resolve) => setTimeout(resolve, releasePollIntervalMs));
    const response = await githubRequest<WorkflowRun>(
      config,
      `/repos/${plan.repo}/actions/runs/${current.id}`,
    );
    current = {
      conclusion: response.conclusion,
      createdAt: response.created_at,
      id: response.id,
      status: response.status,
      url: response.url,
    };
  }
  throw new Error(`release workflow did not complete within ${timeoutMinutes} minutes: ${current.url}`);
}

async function waitForPublishedRelease(
  config: ReleaseToolConfig,
  plan: ReleasePlan,
): Promise<ReleaseSummary> {
  const deadline = Date.now() + releaseCheckTimeoutMs;
  while (Date.now() < deadline) {
    const release = await githubOptional<GitHubRelease>(
      config,
      `/repos/${plan.repo}/releases/tags/${encodeURIComponent(plan.tag)}`,
    );
    if (release != null && !release.draft && release.assets.length > 0) return toReleaseSummary(release);
    await new Promise((resolve) => setTimeout(resolve, releaseCheckIntervalMs));
  }
  throw new Error(`workflow succeeded, but release ${plan.tag} did not publish assets in time`);
}

function renderPlan(plan: ReleasePlan): string {
  const lines = [
    `Repository: ${plan.repo}`,
    `Workflow: ${plan.workflow}`,
    `Channel: ${plan.channel}`,
    `Dispatch ref: ${plan.dispatchRef}`,
    `Workflow input ref: ${plan.workflowRef}`,
    `Latest beta: ${plan.latest.beta ?? "none"}`,
    `Latest stable: ${plan.latest.stable ?? "none"}`,
    `Remote package.json version: ${plan.latest.packageVersion ?? "unknown"}`,
    `Suggested version: ${plan.suggestedVersion ?? "none"}`,
    `Selected version: ${plan.releaseVersion}`,
    `Tag: ${plan.tag}`,
    `Inputs: ${JSON.stringify(plan.inputs)}`,
  ];
  if (plan.channel === "beta") {
    lines.push("This creates a GitHub prerelease.");
  } else {
    lines.push("This creates the public GitHub stable release.");
  }
  if (plan.overwriteExistingVersion) {
    const deletions = [
      plan.willDeleteExistingRelease ? "release" : null,
      plan.willDeleteExistingTag ? "tag" : null,
    ].filter((item): item is string => item != null);
    lines.push(`Overwrite: ${plan.releaseVersion} (will delete existing ${deletions.join(" and ")})`);
  } else {
    lines.push("Overwrite: disabled");
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const { command, options } = parseCommandLine(process.argv.slice(2));
  const configPath = options.config ?? defaultConfigPath();
  const config = await readConfig(configPath);
  const channelText = options.channel ?? process.env.HIDESIGN_RELEASE_CHANNEL;
  if (channelText !== "beta" && channelText !== "stable") {
    throw new Error("--channel is required and must be beta or stable");
  }
  const channel: ReleaseChannel = channelText;
  if (command === "run") assertConfirmedVersion(options);
  const { macSmoke, winSmoke } = resolveSmokeModes(channel, options, config);

  const plan = await buildPlan({
    allowOverwrite: resolveOverwriteIntent(options),
    channel,
    config,
    configPath,
    macSmoke,
    releaseVersion: options.version,
    requestedDispatchRef: options.ref,
    requestedWorkflowRef: options.workflowRef,
    winSmoke,
  });

  if (command === "plan") {
    process.stdout.write(options.json ? `${JSON.stringify(plan, null, 2)}\n` : `${renderPlan(plan)}\n`);
    return;
  }

  if (!options.yes) await promptForConfirmation(plan);

  if (!options.json) process.stderr.write(`${renderPlan(plan)}\nDispatching...\n`);
  if (plan.overwriteExistingVersion) {
    process.stderr.write(
      `Deleting existing ${[
        plan.willDeleteExistingRelease ? "release" : null,
        plan.willDeleteExistingTag ? "tag" : null,
      ].filter(item => item != null).join(" and ")} for ${plan.tag}...\n`,
    );
    await deleteExistingReleaseAndTag(config, plan);
  }
  const dispatchedAt = new Date(Date.now() - 2_000);
  await dispatchWorkflow(config, plan);
  const run = await waitForDispatchedRun(config, plan, dispatchedAt, options.noWatch);
  if (run == null) throw new Error("workflow run lookup returned no run");

  if (!options.noWatch) {
    const timeoutMinutes = parseInteger(options.timeoutMinutes, "--timeout-minutes");
    const completed = await waitForRunCompletion(config, plan, run, timeoutMinutes);
    const release = await waitForPublishedRelease(config, plan);
    const result = { plan, release, run: completed };
    process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : `Release published: ${plan.tag}\n${release.url ?? ""}\n`);
    return;
  }

  process.stdout.write(options.json ? `${JSON.stringify({ plan, run }, null, 2)}\n` : `Dispatched: ${run.url}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
