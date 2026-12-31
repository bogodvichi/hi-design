import { access, lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, parse, resolve } from "node:path";

import { OPEN_DESIGN_PRODUCT_NAME, SIDECAR_DEFAULTS, normalizeNamespace } from "@open-design/sidecar-proto";
import { OPEN_DESIGN_DISPLAY_NAME } from "@open-design/sidecar-proto";

// `electron` is loaded lazily so this module can also be imported from the
// headless entry, which runs in a plain Node process without the electron
// dependency on disk. Top-level `import { app } from "electron"` would crash
// headless at module-load with ERR_MODULE_NOT_FOUND.
async function loadElectronApp() {
  const electron = await import("electron");
  return electron.app;
}

export const PACKAGED_CONFIG_PATH_ENV = "OD_PACKAGED_CONFIG_PATH";
export const PACKAGED_NAMESPACE_ENV = "OD_PACKAGED_NAMESPACE";
export const PACKAGED_NAMESPACE_BASE_ROOT_ENV = "OD_PACKAGED_NAMESPACE_BASE_ROOT";
export const PACKAGED_WEB_OUTPUT_MODE_OVERRIDE_ENV = "OD_PACKAGED_ALLOW_WEB_OUTPUT_MODE_OVERRIDE";
export const PACKAGED_WEB_STANDALONE_ROOT_ENV = "OD_WEB_STANDALONE_ROOT";
export const PACKAGED_WEB_OUTPUT_MODE_ENV = "OD_WEB_OUTPUT_MODE";

export type PackagedWebOutputMode = "server" | "standalone";
export type PackagedAmrProfile = "prod" | "test" | "feature-test" | "local";
export type PackagedVelaWebUrls = Partial<Record<PackagedAmrProfile, string>>;

export type RawPackagedConfig = {
  amrProfile?: string;
  appVersion?: string;
  daemonCliEntryRelative?: string;
  daemonSidecarEntryRelative?: string;
  namespace?: string;
  namespaceBaseRoot?: string;
  preferredDataRoot?: string;
  nodeCommandRelative?: string;
  resourceRoot?: string;
  productName?: string;
  displayName?: string;
  // Baked by tools/pack from OPEN_DESIGN_TELEMETRY_RELAY_URL and forwarded to
  // the daemon at runtime; Langfuse credentials never ship in packaged config.
  telemetryRelayUrl?: string;
  updateMetadataUrl?: string;
  // PostHog product-analytics ingest key, baked by tools/pack from
  // process.env.POSTHOG_KEY at packaging time. Forwarded to the daemon
  // sidecar's spawn env as POSTHOG_KEY. `phc_` keys are public ingest
  // tokens (write-only event capture); embedding them in the bundle is
  // the PostHog-recommended pattern. The integration short-circuits when
  // either this is absent or the user has declined Privacy → metrics.
  posthogKey?: string;
  posthogHost?: string;
  // Origin of the vela web console this build's AMR backend serves, baked by
  // tools/pack from OD_VELA_WEB_URL at packaging time. Forwarded to the daemon
  // spawn env as OD_VELA_WEB_URL, where it both gates the workspace-team
  // transports and supplies the workspace console links. Injected rather than
  // checked in because the non-prod AMR environments are internal deployments
  // and this repository is public; absent for prod and fork builds.
  velaWebUrl?: string;
  velaWebUrls?: Partial<Record<PackagedAmrProfile, string>>;
  webSidecarEntryRelative?: string;
  webStandaloneRoot?: string;
  webOutputMode?: string;
  // HDW backend path prefix override, baked by tools/pack from
  // OD_HDW_PATH_PREFIX at packaging time. Forwarded to the daemon
  // spawn env as OD_HDW_PATH_PREFIX, where resolveHdwAddress uses it
  // instead of the hardcoded PROD_HDW_PATH_PREFIX constant.
  hdwPathPrefix?: string;
  // HDW backend origin override, baked by tools/pack from
  // OD_HDW_BASE_URL at packaging time. Forwarded to the daemon
  // spawn env as OD_HDW_BASE_URL, where resolveHdwAddress uses it
  // instead of the hardcoded PROD_HDW_BASE_URL constant.
  hdwBaseUrl?: string;
};

export type PackagedConfig = {
  amrProfile: PackagedAmrProfile | null;
  appVersion: string | null;
  daemonCliEntry: string | null;
  daemonSidecarEntry: string | null;
  namespace: string;
  namespaceBaseRoot: string;
  preferredDataRoot: string | null;
  legacyDataRoot: string | null;
  nodeCommand: string | null;
  productName: string;
  displayName: string;
  resourceRoot: string;
  telemetryRelayUrl: string | null;
  updateMetadataUrl: string | null;
  posthogKey: string | null;
  posthogHost: string | null;
  velaWebUrl: string | null;
  velaWebUrls?: PackagedVelaWebUrls;
  webSidecarEntry: string | null;
  webStandaloneRoot: string | null;
  webOutputMode: PackagedWebOutputMode;
  hdwPathPrefix: string | null;
  hdwBaseUrl: string | null;
};

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonIfExists(filePath: string): Promise<RawPackagedConfig | null> {
  if (!(await pathExists(filePath))) return null;
  return JSON.parse(await readFile(filePath, "utf8")) as RawPackagedConfig;
}

function resolveDefaultConfigPath(): string {
  return join(process.resourcesPath, "hi-design-team-config.json");
}

async function readRawPackagedConfig(): Promise<RawPackagedConfig> {
  const explicit = process.env[PACKAGED_CONFIG_PATH_ENV];
  if (explicit != null && explicit.length > 0) {
    const config = await readJsonIfExists(resolve(explicit));
    if (config == null) throw new Error(`packaged config not found at ${explicit}`);
    return config;
  }

  const electronApp = await loadElectronApp();
  return (
    (await readJsonIfExists(resolveDefaultConfigPath())) ??
    (await readJsonIfExists(join(electronApp.getAppPath(), "hi-design-team-config.json"))) ??
    {}
  );
}

function resolveOptionalPath(value: string | undefined): string | undefined {
  return value == null || value.length === 0 ? undefined : resolve(value);
}

type PackagedNamespaceBaseRootOptions = {
  namespace?: string;
  preferredDataRoot?: string | null;
};

async function isRealDirectory(candidate: string): Promise<boolean> {
  try {
    const stats = await lstat(candidate);
    if (!stats.isDirectory() || stats.isSymbolicLink()) return false;
    return resolve(await realpath(candidate)) === resolve(candidate);
  } catch {
    return false;
  }
}

async function probePreferredNamespaceBaseRoot(
  preferredDataRoot: string,
  namespace: string,
): Promise<string | null> {
  const preferredRoot = resolve(preferredDataRoot);
  const namespacesRoot = join(preferredRoot, "namespaces");
  const namespaceRoot = join(namespacesRoot, namespace);
  const driveRoot = parse(preferredRoot).root;
  try {
    if (driveRoot.length === 0 || !(await isRealDirectory(driveRoot))) return null;
    for (let candidate = namespaceRoot; ; candidate = dirname(candidate)) {
      if (await pathExists(candidate)) {
        if (!(await isRealDirectory(candidate))) return null;
      }
      if (resolve(candidate) === resolve(driveRoot)) break;
      const parent = dirname(candidate);
      if (parent === candidate) break;
    }

    // Creating the namespace path is safe only after its existing ancestors
    // have been verified as plain directories.
    await mkdir(namespaceRoot, { recursive: true });
    if (!(await isRealDirectory(namespaceRoot))) return null;

    const temporaryFile = join(namespaceRoot, `.od-write-probe-${randomUUID()}`);
    await writeFile(temporaryFile, "", { flag: "wx" });
    await rm(temporaryFile, { force: true });
    return namespacesRoot;
  } catch {
    return null;
  }
}

type PackagedLegacyDataRootOptions = {
  namespace: string;
  namespaceBaseRoot: string;
  preferredDataRoot?: string | null;
  platform: NodeJS.Platform;
  userDataRoot: string;
};

export async function resolvePackagedLegacyDataRoot(
  options: PackagedLegacyDataRootOptions,
): Promise<string | null> {
  const preferredDataRoot = resolveOptionalPath(options.preferredDataRoot ?? undefined);
  if (options.platform !== "win32" || preferredDataRoot == null) return null;

  const preferredNamespacesRoot = join(preferredDataRoot, "namespaces");
  if (resolve(options.namespaceBaseRoot) !== resolve(preferredNamespacesRoot)) return null;

  const legacyDataRoot = join(options.userDataRoot, "namespaces", options.namespace, "data");
  const activeDataRoot = join(options.namespaceBaseRoot, options.namespace, "data");
  if (await pathExists(join(legacyDataRoot, "app.sqlite"))
    && !(await pathExists(join(activeDataRoot, "app.sqlite")))) {
    return legacyDataRoot;
  }
  return null;
}

export async function resolvePackagedNamespaceBaseRoot(
  rawNamespaceBaseRoot: string | undefined,
  electronUserDataRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  options: PackagedNamespaceBaseRootOptions = {},
): Promise<string> {
  const overridden = resolveOptionalPath(env[PACKAGED_NAMESPACE_BASE_ROOT_ENV])
    ?? resolveOptionalPath(rawNamespaceBaseRoot);
  if (overridden != null) return overridden;

  const preferredDataRoot = resolveOptionalPath(options.preferredDataRoot ?? undefined);
  const namespace = options.namespace == null || options.namespace.length === 0
    ? undefined
    : options.namespace;
  if (process.platform === "win32" && namespace != null && preferredDataRoot != null) {
    const preferredBaseRoot = await probePreferredNamespaceBaseRoot(preferredDataRoot, namespace);
    if (preferredBaseRoot != null) return preferredBaseRoot;
  }

  return join(electronUserDataRoot, "namespaces");
}

// Config DTOs use null for optional scalar values consumed by runtime options;
// optional paths use undefined so callers can distinguish "no path" from a resolved path string.
function cleanOptionalString(value: string | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function cleanVelaWebUrls(
  value: Partial<Record<PackagedAmrProfile, string>> | undefined,
): PackagedVelaWebUrls {
  const result: PackagedVelaWebUrls = {};
  for (const profile of ['prod', 'test', 'feature-test', 'local'] as const) {
    const origin = cleanOptionalString(value?.[profile]);
    if (origin) result[profile] = origin.replace(/\/+$/, '');
  }
  return result;
}

function resolvePackagedWebOutputMode(value: string | undefined): PackagedWebOutputMode {
  if (value == null || value.length === 0) return "server";
  if (value === "server" || value === "standalone") return value;
  throw new Error(`unsupported packaged web output mode: ${value}`);
}

export function resolvePackagedAmrProfile(value: string | undefined): PackagedAmrProfile | null {
  const cleaned = cleanOptionalString(value);
  if (cleaned == null) return null;
  if (cleaned === "prod" || cleaned === "test" || cleaned === "feature-test" || cleaned === "local") {
    return cleaned;
  }
  throw new Error(`unsupported packaged AMR profile; expected prod, test, feature-test, or local: ${value}`);
}

function isTruthyEnv(value: string | undefined): boolean {
  return value === "1" || value === "true" || value === "yes";
}

function resolvePackagedWebStandaloneRoot(
  webOutputMode: PackagedWebOutputMode,
  value: string | undefined,
): string | null {
  const configured = resolveOptionalPath(value);
  if (configured != null) return configured;
  if (webOutputMode !== "standalone") return null;
  return join(process.resourcesPath, "hi-design-team-web-standalone");
}

async function resolvePackagedRelativeEntry(value: string | undefined): Promise<string | null> {
  const cleaned = cleanOptionalString(value);
  if (cleaned == null) return null;
  const entry = join(process.resourcesPath, cleaned);
  if (!(await pathExists(entry))) {
    throw new Error(`configured packaged entry not found at ${entry}`);
  }
  return entry;
}

export async function readPackagedConfig(): Promise<PackagedConfig> {
  const raw = await readRawPackagedConfig();
  const namespace = normalizeNamespace(
    process.env[PACKAGED_NAMESPACE_ENV] ?? raw.namespace ?? SIDECAR_DEFAULTS.namespace,
  );
  const electronApp = await loadElectronApp();
  // Set the Electron app name from the baked product name BEFORE calling
  // getPath("userData"). Electron's requestSingleInstanceLock() and
  // getPath("userData") both derive from app.name, which defaults to the
  // package.json "name" field (@open-design/packaged). Without this call,
  // the app would share the same single-instance lock and userData directory
  // as any other Electron app using the default name.
  const productName = cleanOptionalString(raw.productName) ?? OPEN_DESIGN_PRODUCT_NAME;
  const displayName = cleanOptionalString(raw.displayName) ?? OPEN_DESIGN_DISPLAY_NAME;
  electronApp.setName(productName);
  // Electron caches getPath("userData") from package.json's productName
  // during app init, before setName() can take effect. Explicitly override
  // it so the namespace base root derives from the product name
  // ("Hi Design Team"), not the package.json "name" field
  // (@open-design/packaged) baked into the Electron default.
  electronApp.setPath("userData", join(electronApp.getPath("appData"), productName));
  const preferredDataRoot = cleanOptionalString(raw.preferredDataRoot);
  const namespaceBaseRoot = await resolvePackagedNamespaceBaseRoot(
    raw.namespaceBaseRoot,
    electronApp.getPath("userData"),
    process.env,
    { namespace, preferredDataRoot },
  );
  const legacyDataRoot = await resolvePackagedLegacyDataRoot({
    namespace,
    namespaceBaseRoot,
    preferredDataRoot,
    platform: process.platform,
    userDataRoot: electronApp.getPath("userData"),
  });
  const resourceRoot = resolveOptionalPath(raw.resourceRoot) ?? join(process.resourcesPath, "hi-design-team");
  const relativeNodeCommand =
    raw.nodeCommandRelative == null || raw.nodeCommandRelative.length === 0
      ? join("hi-design-team", "bin", "node")
      : raw.nodeCommandRelative;
  const nodeCommandCandidate = join(process.resourcesPath, relativeNodeCommand);
  const nodeCommand = (await pathExists(nodeCommandCandidate)) ? nodeCommandCandidate : null;
  const allowWebOutputModeOverride = isTruthyEnv(process.env[PACKAGED_WEB_OUTPUT_MODE_OVERRIDE_ENV]);
  const webOutputMode = resolvePackagedWebOutputMode(
    allowWebOutputModeOverride
      ? process.env[PACKAGED_WEB_OUTPUT_MODE_ENV] ?? raw.webOutputMode
      : raw.webOutputMode,
  );
  const webStandaloneRoot = resolvePackagedWebStandaloneRoot(
    webOutputMode,
    allowWebOutputModeOverride
      ? process.env[PACKAGED_WEB_STANDALONE_ROOT_ENV] ?? raw.webStandaloneRoot
      : raw.webStandaloneRoot,
  );
  const daemonCliEntry = await resolvePackagedRelativeEntry(raw.daemonCliEntryRelative);
  const daemonSidecarEntry = await resolvePackagedRelativeEntry(raw.daemonSidecarEntryRelative);
  const webSidecarEntry = await resolvePackagedRelativeEntry(raw.webSidecarEntryRelative);

  return {
    amrProfile: resolvePackagedAmrProfile(raw.amrProfile),
    appVersion: cleanOptionalString(raw.appVersion),
    daemonCliEntry,
    daemonSidecarEntry,
    namespace,
    namespaceBaseRoot,
    preferredDataRoot,
    legacyDataRoot,
    nodeCommand,
    productName: cleanOptionalString(raw.productName) ?? OPEN_DESIGN_PRODUCT_NAME,
    displayName: cleanOptionalString(raw.displayName) ?? OPEN_DESIGN_DISPLAY_NAME,
    resourceRoot,
    telemetryRelayUrl: cleanOptionalString(raw.telemetryRelayUrl),
    updateMetadataUrl: cleanOptionalString(raw.updateMetadataUrl),
    posthogKey: cleanOptionalString(raw.posthogKey),
    posthogHost: cleanOptionalString(raw.posthogHost),
    velaWebUrl: cleanOptionalString(raw.velaWebUrl),
    velaWebUrls: cleanVelaWebUrls(raw.velaWebUrls),
    webSidecarEntry,
    webStandaloneRoot,
    webOutputMode,
    hdwPathPrefix: cleanOptionalString(raw.hdwPathPrefix),
    hdwBaseUrl: cleanOptionalString(raw.hdwBaseUrl),
  };
}
