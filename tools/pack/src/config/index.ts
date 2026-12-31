import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  OPEN_DESIGN_PRODUCT_NAME,
  OPEN_DESIGN_DISPLAY_NAME,
  OPEN_DESIGN_SIDECAR_CONTRACT,
  SIDECAR_DEFAULTS,
} from "@open-design/sidecar-proto";
import { resolveNamespace } from "@open-design/sidecar";
import {
  releaseChannelFromNamespace,
  releaseChannelFromVersion,
  releaseInstallIdentity,
  releaseNamespace,
  type ReleaseChannel,
} from "@open-design/release";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveToolPackRoot(startDir: string): string {
  let candidate = startDir;
  while (true) {
    const packageJsonPath = join(candidate, "package.json");
    if (existsSync(packageJsonPath)) {
      const require = createRequire(packageJsonPath);
      const packageJson = require(packageJsonPath) as { name?: string };
      if (packageJson.name === "@open-design/tools-pack") return candidate;
    }

    const parent = path.dirname(candidate);
    if (parent === candidate) {
      throw new Error(`could not locate @open-design/tools-pack package from ${startDir}`);
    }
    candidate = parent;
  }
}

export const WORKSPACE_ROOT = resolve(resolveToolPackRoot(__dirname), "../..");

export const PACKAGED_CONFIG_FILE_NAME = "hi-design-team-config.json";
export const PACKAGED_RESOURCE_DIR_NAME = "hi-design-team";
export const WEB_STANDALONE_RESOURCE_DIR_NAME = "hi-design-team-web-standalone";

function toNpmName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// Electron's requestSingleInstanceLock() is keyed by app.name, which comes from
// the packaged bundle's package.json `name`. The personal "Hi Design" product
// and the "Hi Design Team" product must be able to run side by side, but two
// installs of the same product line must still collapse to one instance. We
// therefore derive the lock name from the internal Hi Design Team identity
// (not the visible shortcut name) plus the namespace, so release channels and
// ad-hoc namespaces coexist while same-channel/same-namespace second instances
// focus the running window.
export function resolvePackagedAppName(
  config: Pick<ToolPackConfig, "namespace" | "productName">,
): string {
  const base = toNpmName(config.productName);
  if (config.namespace === SIDECAR_DEFAULTS.namespace) return base;
  return `${base}-${toNpmName(config.namespace)}`;
}

export type ToolPackPlatform = "mac" | "win";
export type ToolPackBuildOutput = "all" | "app" | "dir" | "dmg" | "nsis" | "zip";
export type ToolPackMacCompression = "store" | "normal" | "maximum";
export type ToolPackWebOutputMode = "server" | "standalone";
export type ToolPackAmrProfile = "prod" | "test" | "feature-test" | "local";
export type ToolPackVelaWebUrls = Partial<Record<ToolPackAmrProfile, string>>;

export type ToolPackCliOptions = {
  appVersion?: string;
  cacheDir?: string;
  dir?: string;
  diagnoseAttempts?: string | number;
  expectedVersion?: string;
  expr?: string;
  json?: boolean;
  macCompression?: string;
  notarize?: boolean;
  namespace?: string;
  path?: string;
  payloadPath?: string;
  portable?: boolean;
  removeCache?: boolean;
  removeData?: boolean;
  removeLogs?: boolean;
  removeProductUserData?: boolean;
  removeSidecars?: boolean;
  requireVelaCli?: boolean;
  signed?: boolean;
  silent?: boolean;
  statusPollCount?: string | number;
  statusPollIntervalMs?: string | number;
  to?: string;
  updateAction?: string;
};

export type ToolPackRoots = {
  output: {
    appBuilderRoot: string;
    namespaceRoot: string;
    platformRoot: string;
    root: string;
  };
  runtime: {
    namespaceBaseRoot: string;
    namespaceRoot: string;
  };
  cacheRoot: string;
  toolPackRoot: string;
};

export type ToolPackConfig = {
  appVersion?: string;
  electronBuilderCliPath: string;
  electronDistPath: string;
  electronVersion: string;
  macCompression: ToolPackMacCompression;
  macNotarize?: boolean;
  namespace: string;
  releaseChannel: ReleaseChannel | null;
  platform: ToolPackPlatform;
  portable: boolean;
  removeCache?: boolean;
  removeData: boolean;
  removeLogs: boolean;
  removeProductUserData: boolean;
  removeSidecars: boolean;
  requireVelaCli: boolean;
  roots: ToolPackRoots;
  silent: boolean;
  signed: boolean;
  productName: string;
  displayName: string;
  preferredDataRoot?: string;
  amrProfile?: ToolPackAmrProfile;
  telemetryRelayUrl?: string;
  /**
   * PostHog product-analytics ingest key, sourced from process.env.POSTHOG_KEY
   * at packaging time. Baked into open-design-config.json so the packaged
   * daemon can read it as POSTHOG_KEY env at launch — only official Open
   * Design builds (CI with the secret set) ship with this; forks compiling
   * locally produce binaries that omit the key and the integration
   * short-circuits cleanly. Apache-2.0 keeps the bundle public, but `phc_`
   * keys are write-only event ingest keys (cannot read your project data),
   * so embedding them in the binary is the PostHog-recommended pattern.
   */
  posthogKey?: string;
  posthogHost?: string;
  /**
   * Origin of the vela web console this build's AMR backend serves, sourced
   * from `OD_VELA_WEB_URL` at packaging time. Baked into
   * open-design-config.json so the packaged runtime can forward it to the
   * daemon as `OD_VELA_WEB_URL`, which is what turns the workspace-team
   * transports on and what the workspace settings / members / dashboard
   * console links are derived from.
   *
   * Deliberately injected rather than checked in: the non-prod AMR
   * environments are internal deployments, and this repository is public.
   * Official builds get it from a per-profile CI secret; fork and local builds
   * simply omit it, which leaves workspace-team dormant.
   */
  velaWebUrl?: string;
  /**
   * Optional per-profile origins used by the runtime profile switcher. Read
   * from `OD_VELA_WEB_URL_PROD`, `_TEST`, `_FEATURE_TEST`, and `_LOCAL` so an
   * official or local build can enable cross-profile links without checking
   * deployment-specific hostnames into source.
   */
  velaWebUrls?: ToolPackVelaWebUrls;
  /**
   * Personal API key (`phx_...`) used by the @posthog/cli sourcemap helper to
   * upload browser sourcemaps to PostHog after `next build` and before the
   * web bundle is copied into the Electron package. Sourced from
   * `POSTHOG_CLI_API_KEY` (or the legacy `POSTHOG_PERSONAL_API_KEY` alias)
   * in CI; when missing (local packaging by a contributor, fork builds, PRs)
   * the helper still strips the .map files so source never leaks into the
   * shipped installer — it just skips the upload step.
   */
  posthogCliApiKey?: string;
  /**
   * PostHog project ID (e.g. `420348` for the official Hi Design project)
   * used by `@posthog/cli sourcemap upload`. Sourced from
   * `POSTHOG_CLI_PROJECT_ID` (or the alias `POSTHOG_PROJECT_ID`) in CI.
   * Required for upload to be attempted; missing → strip-only path.
   */
  /**
   * HDW backend path prefix override, sourced from `OD_HDW_PATH_PREFIX` at
   * packaging time. Baked into `open-design-config.json` so the packaged
   * runtime can forward it to the daemon as `OD_HDW_PATH_PREFIX`, where
   * `resolveHdwAddress` uses it instead of the hardcoded
   * `PROD_HDW_PATH_PREFIX` constant. Absent for builds that want the
   * default constant.
   */
  hdwPathPrefix?: string;
  /**
   * HDW backend origin override, sourced from `OD_HDW_BASE_URL` at
   * packaging time. Baked into `open-design-config.json` so the packaged
   * runtime can forward it to the daemon as `OD_HDW_BASE_URL`, where
   * `resolveHdwAddress` uses it instead of the hardcoded
   * `PROD_HDW_BASE_URL` constant. Absent for builds that want the
   * default constant.
   */
  hdwBaseUrl?: string;
  posthogCliProjectId?: string;
  updateMetadataUrl?: string;
  /**
   * PostHog **management** host used by `@posthog/cli sourcemap upload`. This
   * is the regional app host (e.g. `https://us.posthog.com`) — distinct from
   * `posthogHost` above, which is the **ingest** host (`us.i.posthog.com`)
   * used by the runtime SDK and accepts `/capture/` traffic only. Sourced
   * from `POSTHOG_CLI_HOST`; when missing, the CLI defaults to the US Cloud
   * app host on its own, which is correct for the official project.
   */
  posthogCliHost?: string;
  to: ToolPackBuildOutput;
  webOutputMode: ToolPackWebOutputMode;
  workspaceRoot: string;
};

function resolveToolPackBuildOutput(platform: ToolPackPlatform, value: string | undefined): ToolPackBuildOutput {
  if (value == null || value.length === 0) return platform === "win" ? "nsis" : "all";
  if (platform === "mac" && (value === "all" || value === "app" || value === "dmg" || value === "zip")) return value;
  if (platform === "win" && (value === "all" || value === "dir" || value === "nsis" || value === "zip")) return value;
  throw new Error(`unsupported ${platform} --to target: ${value}`);
}

function resolveToolPackMacCompression(value: string | undefined): ToolPackMacCompression {
  if (value == null || value.length === 0) return "normal";
  if (value === "store" || value === "normal" || value === "maximum") return value;
  throw new Error(`unsupported mac --mac-compression value: ${value}`);
}

function resolveToolPackAppVersion(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) throw new Error("--app-version must not be empty");
  if (/\s/.test(normalized)) throw new Error(`--app-version must not contain whitespace: ${value}`);
  return normalized;
}

function defaultNamespaceForAppVersion(platform: ToolPackPlatform, appVersion: string | undefined): string {
  const channel = releaseChannelFromVersion(appVersion);
  if (channel == null) return SIDECAR_DEFAULTS.namespace;

  return releaseNamespace(channel, platform);
}

function resolveToolPackWebOutputMode(value: string | undefined): ToolPackWebOutputMode {
  if (value == null || value.length === 0) return "standalone";
  if (value === "server" || value === "standalone") return value;
  throw new Error(`unsupported OD_WEB_OUTPUT_MODE value: ${value}`);
}

function resolveToolPackAmrProfile(value: string | undefined): ToolPackAmrProfile | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  if (normalized === "prod" || normalized === "test" || normalized === "feature-test" || normalized === "local") {
    return normalized;
  }
  throw new Error(`OPEN_DESIGN_AMR_PROFILE must be prod, test, feature-test, or local: ${value}`);
}

function resolveToolPackPosthogKey(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  // PostHog public keys start with `phc_`. We don't hard-fail on other
  // shapes — third-party PostHog deployments may use different prefixes —
  // but flag obviously-wrong values (whitespace, control chars) so a
  // misconfigured CI secret doesn't silently bake garbage into the bundle.
  if (/[\s\x00-\x1f]/.test(normalized)) {
    throw new Error(`POSTHOG_KEY contains whitespace or control chars: ${value}`);
  }
  return normalized;
}

function resolveToolPackPosthogHost(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`POSTHOG_HOST must be an absolute URL: ${value}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`POSTHOG_HOST must be http(s): ${value}`);
  }
  return normalized.replace(/\/+$/, "");
}

/**
 * The vela web console origin to bake into the bundle, or undefined when this
 * build was given none. Rejects anything that is not an absolute http(s) URL so
 * a misconfigured CI secret fails the build instead of shipping a bundle whose
 * console links are silently broken.
 */
function resolveToolPackVelaWebUrl(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`OD_VELA_WEB_URL must be an absolute URL: ${value}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`OD_VELA_WEB_URL must be http(s): ${value}`);
  }
  return normalized.replace(/\/+$/, "");
}

function resolveToolPackVelaWebUrls(env: NodeJS.ProcessEnv): ToolPackVelaWebUrls | undefined {
  const candidates: ReadonlyArray<[ToolPackAmrProfile, string | undefined]> = [
    ['prod', env.OD_VELA_WEB_URL_PROD],
    ['test', env.OD_VELA_WEB_URL_TEST],
    ['feature-test', env.OD_VELA_WEB_URL_FEATURE_TEST],
    ['local', env.OD_VELA_WEB_URL_LOCAL],
  ];
  const result: ToolPackVelaWebUrls = {};
  for (const [profile, value] of candidates) {
    const origin = resolveToolPackVelaWebUrl(value);
    if (origin) result[profile] = origin;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * HDW path prefix override. Must start with `/` and contain no whitespace.
 * An empty or absent value means "use the default constant".
 */
function resolveToolPackHdwPathPrefix(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  if (!normalized.startsWith('/')) {
    throw new Error(`OD_HDW_PATH_PREFIX must start with '/': ${value}`);
  }
  if (/[\s\x00-\x1f]/.test(normalized)) {
    throw new Error(`OD_HDW_PATH_PREFIX contains whitespace or control chars: ${value}`);
  }
  return normalized.replace(/\/+$/, '');
}

/**
 * HDW backend origin override. Must be a bare absolute http(s) origin: no
 * path, query, or fragment, because tools/pack separately bakes the mount
 * path via OD_HDW_PATH_PREFIX and the daemon composes both. An empty or
 * absent value means "use the default constant".
 */
function resolveToolPackHdwBaseUrl(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  if (/[\s\x00-\x1f]/.test(normalized)) {
    throw new Error(`OD_HDW_BASE_URL contains whitespace or control chars: ${value}`);
  }
  const withoutTrailingSlashes = normalized.replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(withoutTrailingSlashes);
  } catch {
    throw new Error(`OD_HDW_BASE_URL must be an absolute URL: ${value}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`OD_HDW_BASE_URL must be http(s): ${value}`);
  }
  if (
    parsed.pathname !== "/"
    || parsed.search !== ""
    || parsed.hash !== ""
  ) {
    throw new Error(`OD_HDW_BASE_URL must be a bare origin without a path, query, or fragment: ${value}`);
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function resolveToolPackPosthogCliApiKey(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  // Personal API keys start with `phx_`. As with POSTHOG_KEY, third-party
  // PostHog deployments may use different prefixes; only flag obviously-wrong
  // values (whitespace, control chars) so a misconfigured CI secret doesn't
  // silently corrupt the upload step.
  if (/[\s\x00-\x1f]/.test(normalized)) {
    throw new Error(`POSTHOG_CLI_API_KEY contains whitespace or control chars`);
  }
  return normalized;
}

function resolveToolPackPosthogCliProjectId(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  if (!/^[0-9]+$/.test(normalized)) {
    throw new Error(`POSTHOG_CLI_PROJECT_ID must be a numeric project id: ${value}`);
  }
  return normalized;
}

function resolveToolPackPosthogCliHost(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`POSTHOG_CLI_HOST must be an absolute URL: ${value}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`POSTHOG_CLI_HOST must be http(s): ${value}`);
  }
  return normalized.replace(/\/+$/, "");
}

function resolveToolPackTelemetryRelayUrl(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`OPEN_DESIGN_TELEMETRY_RELAY_URL must be an absolute https URL: ${value}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`OPEN_DESIGN_TELEMETRY_RELAY_URL must use https: ${value}`);
  }
  return normalized.replace(/\/+$/, "");
}

function resolveToolPackUpdateMetadataUrl(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`OD_UPDATE_METADATA_URL must be an absolute URL: ${value}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`OD_UPDATE_METADATA_URL must use http(s): ${value}`);
  }
  return normalized;
}

function resolveWinPreferredDataRoot(platform: ToolPackPlatform, namespace: string): string | undefined {
  if (platform !== "win") return undefined;
  if (namespace === "release-stable-win") return "D:\\Hi Design Team Data";
  if (namespace === "release-beta-win") return "D:\\Hi Design Team Beta Data";
  return undefined;
}

function resolveElectronVersion(workspaceRoot: string): string {
  const require = createRequire(join(workspaceRoot, "apps/desktop/package.json"));
  const desktopPackage = require(join(workspaceRoot, "apps/desktop/package.json")) as {
    devDependencies?: Record<string, string>;
  };
  const version = desktopPackage.devDependencies?.electron;
  if (version == null || version.length === 0) {
    throw new Error("apps/desktop/package.json must declare electron");
  }
  return version;
}

function resolveElectronDistPath(workspaceRoot: string): string {
  const require = createRequire(join(workspaceRoot, "apps/desktop/package.json"));
  const electronEntry = require.resolve("electron");
  return join(path.dirname(electronEntry), "dist");
}

function resolveElectronBuilderCliPath(): string {
  const require = createRequire(import.meta.url);
  return require.resolve("electron-builder/out/cli/cli.js");
}

export function resolveToolPackConfig(
  platform: ToolPackPlatform,
  options: ToolPackCliOptions = {},
): ToolPackConfig {
  const appVersion = resolveToolPackAppVersion(options.appVersion);
  const namespace = resolveNamespace({
    contract: OPEN_DESIGN_SIDECAR_CONTRACT,
    env: process.env,
    namespace: options.namespace ?? defaultNamespaceForAppVersion(platform, appVersion),
  });
  const releaseChannel = releaseChannelFromVersion(appVersion)
    ?? releaseChannelFromNamespace(namespace, SIDECAR_DEFAULTS.namespace);
  const releaseIdentity = releaseChannel == null ? null : releaseInstallIdentity(releaseChannel);
  const defaultToolPackRoot = join(WORKSPACE_ROOT, ".tmp", "tools-pack");
  const toolPackRoot = resolve(options.dir ?? defaultToolPackRoot);
  const cacheRoot = resolve(options.cacheDir ?? join(defaultToolPackRoot, "cache"));
  const outputRoot = join(toolPackRoot, "out");
  const outputPlatformRoot = join(outputRoot, platform);
  const outputNamespaceRoot = join(outputPlatformRoot, "namespaces", namespace);
  const runtimeNamespaceBaseRoot = join(toolPackRoot, "runtime", platform, "namespaces");

  return {
    appVersion,
    electronBuilderCliPath: resolveElectronBuilderCliPath(),
    electronDistPath: resolveElectronDistPath(WORKSPACE_ROOT),
    electronVersion: resolveElectronVersion(WORKSPACE_ROOT),
    macCompression: resolveToolPackMacCompression(options.macCompression),
    macNotarize: options.notarize === true,
    namespace,
    releaseChannel,
    platform,
    portable: options.portable === true,
    roots: {
      output: {
        appBuilderRoot: join(outputNamespaceRoot, "builder"),
        namespaceRoot: outputNamespaceRoot,
        platformRoot: outputPlatformRoot,
        root: outputRoot,
      },
      runtime: {
        namespaceBaseRoot: runtimeNamespaceBaseRoot,
        namespaceRoot: join(runtimeNamespaceBaseRoot, namespace),
      },
      cacheRoot,
      toolPackRoot,
    },
    removeCache: options.removeCache === true,
    removeData: options.removeData === true,
    removeLogs: options.removeLogs === true,
    removeProductUserData: options.removeProductUserData === true,
    removeSidecars: options.removeSidecars === true,
    requireVelaCli: options.requireVelaCli === true,
    silent: options.silent !== false,
    signed: options.signed === true,
    productName: releaseIdentity?.productName ?? process.env.OD_PRODUCT_NAME ?? OPEN_DESIGN_PRODUCT_NAME,
    displayName: releaseIdentity?.displayName ?? OPEN_DESIGN_DISPLAY_NAME,
    preferredDataRoot: resolveWinPreferredDataRoot(platform, namespace),
   amrProfile: resolveToolPackAmrProfile(process.env.OPEN_DESIGN_AMR_PROFILE),
    telemetryRelayUrl: resolveToolPackTelemetryRelayUrl(process.env.OPEN_DESIGN_TELEMETRY_RELAY_URL),
    updateMetadataUrl: resolveToolPackUpdateMetadataUrl(process.env.OD_UPDATE_METADATA_URL),
    posthogKey: resolveToolPackPosthogKey(process.env.POSTHOG_KEY),
    posthogHost: resolveToolPackPosthogHost(process.env.POSTHOG_HOST),
    velaWebUrl: resolveToolPackVelaWebUrl(process.env.OD_VELA_WEB_URL),
    velaWebUrls: resolveToolPackVelaWebUrls(process.env),
    hdwPathPrefix: resolveToolPackHdwPathPrefix(process.env.OD_HDW_PATH_PREFIX),
    hdwBaseUrl: resolveToolPackHdwBaseUrl(process.env.OD_HDW_BASE_URL),
    posthogCliApiKey: resolveToolPackPosthogCliApiKey(
      process.env.POSTHOG_CLI_API_KEY ?? process.env.POSTHOG_PERSONAL_API_KEY,
    ),
    posthogCliProjectId: resolveToolPackPosthogCliProjectId(
      process.env.POSTHOG_CLI_PROJECT_ID ?? process.env.POSTHOG_PROJECT_ID,
    ),
    posthogCliHost: resolveToolPackPosthogCliHost(process.env.POSTHOG_CLI_HOST),
    to: resolveToolPackBuildOutput(platform, options.to),
    webOutputMode: resolveToolPackWebOutputMode(process.env.OD_WEB_OUTPUT_MODE),
    workspaceRoot: WORKSPACE_ROOT,
  };
}
