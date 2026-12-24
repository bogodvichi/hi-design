import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, open, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { hashPath } from "../cache/index.js";
import { toolsPackRoot, winResources } from "./index.js";

const execFileAsync = promisify(execFile);
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Base URL of the official Node distribution. nodejs.org mirrors that expose
 * the same `v<version>/<archive>` layout (npmmirror, an internal mirror) can
 * be substituted for builds that cannot reach nodejs.org directly.
 */
export const NODE_RUNTIME_DIST_BASE_ENV = "OD_TOOLS_PACK_NODE_DIST_BASE";
/** Pre-downloaded official archive; still verified against the pinned SHA-256. */
export const NODE_RUNTIME_ARCHIVE_ENV = "OD_TOOLS_PACK_NODE_ARCHIVE";
/**
 * Test/development escape hatch: a directory holding an already extracted
 * `node`/`node.exe`. Release builds must leave it unset so the packaged
 * runtime is always the verified official build.
 */
export const NODE_RUNTIME_DIR_ENV = "OD_TOOLS_PACK_NODE_RUNTIME_DIR";

export const NODE_RUNTIME_LOCK_PATH = join(toolsPackRoot, "resources", "node-runtime-lock.json");
const DEFAULT_DIST_BASE = "https://nodejs.org/dist";

export type NodeRuntimeTarget = "win32-x64" | "darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64";

export type NodeRuntimeLock = {
  schemaVersion: number;
  version: string;
  targets: Record<NodeRuntimeTarget, { archive: string; mediaType: string; sha256: string }>;
};

export type ResolvedNodeRuntime = {
  target: NodeRuntimeTarget;
  /** Pinned official Node version, or null for the directory override. */
  version: string | null;
  source:
    | { kind: "directory"; binaryPath: string }
    | { kind: "download"; archive: string; sha256: string; url: string; archivePath: string | null };
};

function nodeBinaryName(target: NodeRuntimeTarget): string {
  return target.startsWith("win32-") ? "node.exe" : "node";
}

/** Official Node distribution archive naming (`win-x64`, not `win32-x64`). */
export function nodeRuntimeArchiveName(target: NodeRuntimeTarget, version: string): string {
  const platform = target.replace(/^win32-/u, "win-");
  return `node-v${version}-${platform}.${target.startsWith("win32-") ? "zip" : "tar.gz"}`;
}

export function resolveNodeRuntimeTarget({
  platform = process.platform,
  arch = process.arch,
}: { platform?: NodeJS.Platform; arch?: string } = {}): NodeRuntimeTarget {
  // The Windows package is x64-only (electron-builder `arch: ["x64"]`), so the
  // child runtime must match that Electron even when the build host is ARM64.
  const normalizedArch = platform === "win32" ? "x64" : arch;
  const target = `${platform}-${normalizedArch}` as NodeRuntimeTarget;
  switch (target) {
    case "win32-x64":
    case "darwin-arm64":
    case "darwin-x64":
    case "linux-x64":
    case "linux-arm64":
      return target;
    default:
      throw new Error(`tools-pack: no official Node runtime target for ${platform}-${arch}`);
  }
}

export async function readNodeRuntimeLock(): Promise<NodeRuntimeLock> {
  const lock = JSON.parse(await readFile(NODE_RUNTIME_LOCK_PATH, "utf8")) as NodeRuntimeLock;
  if (lock.schemaVersion !== 1 || typeof lock.version !== "string" || !/^\d+\.\d+\.\d+$/u.test(lock.version)) {
    throw new Error("tools-pack: invalid official Node runtime lock");
  }
  for (const target of Object.keys(lock.targets) as NodeRuntimeTarget[]) {
    const entry = lock.targets[target];
    if (
      !entry
      || entry.archive !== nodeRuntimeArchiveName(target, lock.version)
      || !/^[0-9a-f]{64}$/u.test(entry.sha256)
    ) {
      throw new Error(`tools-pack: invalid official Node runtime lock entry for ${target}`);
    }
  }
  return lock;
}

export async function resolveNodeRuntime({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
}: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
} = {}): Promise<ResolvedNodeRuntime> {
  const target = resolveNodeRuntimeTarget({ platform, arch });
  const directoryOverride = env[NODE_RUNTIME_DIR_ENV]?.trim();
  if (directoryOverride) {
    return {
      target,
      version: null,
      source: { kind: "directory", binaryPath: join(directoryOverride, nodeBinaryName(target)) },
    };
  }

  const lock = await readNodeRuntimeLock();
  const entry = lock.targets[target];
  const distBase = (env[NODE_RUNTIME_DIST_BASE_ENV]?.trim() || DEFAULT_DIST_BASE).replace(/[/\\]+$/, "");
  const archivePath = env[NODE_RUNTIME_ARCHIVE_ENV]?.trim() || null;
  return {
    target,
    version: lock.version,
    source: {
      kind: "download",
      archive: entry.archive,
      sha256: entry.sha256,
      url: `${distBase}/v${lock.version}/${entry.archive}`,
      archivePath,
    },
  };
}

/** Everything about the runtime that determines the resource-tree output. */
export async function nodeRuntimeCacheIdentity(runtime: ResolvedNodeRuntime): Promise<unknown> {
  if (runtime.source.kind === "directory") {
    return { kind: "directory", target: runtime.target, binary: await hashPath(runtime.source.binaryPath) };
  }
  return {
    kind: "download",
    target: runtime.target,
    version: runtime.version,
    sha256: runtime.source.sha256,
  };
}

function log(message: string): void {
  process.stderr.write(`[tools-pack node-runtime] ${message}\n`);
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function fetchArchive(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || response.body == null) {
    throw new Error(`tools-pack: downloading official Node from ${url} failed with HTTP ${response.status}`);
  }
  const handle = await open(destination, "wx");
  try {
    for await (const chunk of response.body) {
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
}

type ObtainedArchive = {
  archivePath: string;
  cleanup: () => Promise<void>;
};

/**
 * Returns a verified archive path. Downloads land in a shared cache so a
 * resource-tree rebuild (for example a design-template change) does not fetch
 * the runtime again; a corrupt or partial cache entry is re-downloaded.
 */
async function obtainArchive(
  source: Extract<ResolvedNodeRuntime["source"], { kind: "download" }>,
  cacheDir: string | null,
): Promise<ObtainedArchive> {
  if (source.archivePath) {
    const actual = await sha256File(source.archivePath);
    if (actual !== source.sha256) {
      throw new Error(
        `tools-pack: ${NODE_RUNTIME_ARCHIVE_ENV} archive ${source.archivePath} does not match the pinned ${source.archive} SHA-256`,
      );
    }
    return { archivePath: source.archivePath, cleanup: async () => undefined };
  }

  const cacheRoot = cacheDir == null ? null : join(cacheDir, "node-runtime");
  const cached = cacheRoot == null ? null : join(cacheRoot, source.archive);
  if (cached != null) {
    try {
      if (await sha256File(cached) === source.sha256) {
        log(`using cached ${source.archive}`);
        return { archivePath: cached, cleanup: async () => undefined };
      }
      await rm(cached, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  const temporaryRoot = await mkdtemp(join(tmpdir(), "tools-pack-node-runtime-"));
  const temporaryArchive = join(temporaryRoot, source.archive);
  try {
    log(`downloading ${source.url}`);
    await fetchArchive(source.url, temporaryArchive);
    const actual = await sha256File(temporaryArchive);
    if (actual !== source.sha256) {
      throw new Error(`tools-pack: downloaded ${source.archive} SHA-256 ${actual} does not match the pinned ${source.sha256}`);
    }
    if (cached == null) {
      return { archivePath: temporaryArchive, cleanup: () => rm(temporaryRoot, { force: true, recursive: true }) };
    }
    await mkdir(cacheRoot!, { recursive: true });
    await moveAcrossDevices(temporaryArchive, cached);
    return { archivePath: cached, cleanup: async () => undefined };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

/** Extracts only the Node binary from a verified official archive. */
async function extractNodeBinary(
  archivePath: string,
  source: Extract<ResolvedNodeRuntime["source"], { kind: "download" }>,
  target: NodeRuntimeTarget,
  extractionRoot: string,
): Promise<string> {
  const archiveRoot = source.archive.replace(/\.(?:zip|tar\.gz)$/u, "");
  const binaryName = nodeBinaryName(target);
  if (target.startsWith("win32-")) {
    await execFileAsync(
      winResources.sevenZipExe,
      ["e", "-y", `-o${extractionRoot}`, archivePath, `${archiveRoot}/${binaryName}`],
      { windowsHide: true },
    );
    return join(extractionRoot, binaryName);
  }
  await execFileAsync("tar", ["-xzf", archivePath, "-C", extractionRoot, `${archiveRoot}/bin/${binaryName}`], {});
  return join(extractionRoot, archiveRoot, "bin", binaryName);
}

async function moveIntoPlace(source: string, destination: string): Promise<void> {
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  await copyFile(source, temporary);
  try {
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * `rename` fails with EXDEV when the system temp directory and the cache live
 * on different volumes (common on Windows: %TEMP% on C:, the workspace on
 * another drive). Copy next to the destination first so the final swap stays
 * atomic for readers.
 */
async function moveAcrossDevices(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  await copyFile(source, temporary);
  try {
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Installs the official Node binary under `<resourceRoot>/bin` so packaged
 * daemons can run Vite/build toolchains on a runtime that handles long
 * Windows paths instead of Electron's embedded Node.
 */
export async function installNodeRuntime({
  resourceRoot,
  runtime,
  cacheDir = null,
}: {
  resourceRoot: string;
  runtime: ResolvedNodeRuntime;
  cacheDir?: string | null;
}): Promise<{ binaryPath: string; target: NodeRuntimeTarget; version: string | null }> {
  const binDir = join(resourceRoot, "bin");
  await mkdir(binDir, { recursive: true });
  const destination = join(binDir, nodeBinaryName(runtime.target));

  if (runtime.source.kind === "directory") {
    const metadata = await stat(runtime.source.binaryPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          `tools-pack: ${NODE_RUNTIME_DIR_ENV} must point at a directory containing ${nodeBinaryName(runtime.target)}`,
        );
      }
      throw error;
    });
    if (!metadata.isFile()) {
      throw new Error(`tools-pack: ${NODE_RUNTIME_DIR_ENV} must point at a directory containing ${nodeBinaryName(runtime.target)}`);
    }
    await moveIntoPlace(runtime.source.binaryPath, destination);
  } else {
    const archive = await obtainArchive(runtime.source, cacheDir);
    const extractionRoot = await mkdtemp(join(tmpdir(), "tools-pack-node-runtime-extract-"));
    try {
      const extracted = await extractNodeBinary(archive.archivePath, runtime.source, runtime.target, extractionRoot);
      const metadata = await stat(extracted);
      if (!metadata.isFile()) {
        throw new Error(`tools-pack: ${runtime.source.archive} did not contain a regular ${nodeBinaryName(runtime.target)}`);
      }
      await moveIntoPlace(extracted, destination);
    } finally {
      await rm(extractionRoot, { force: true, recursive: true });
      await archive.cleanup();
    }
  }

  if (!runtime.target.startsWith("win32-")) await chmod(destination, 0o755);
  return { binaryPath: destination, target: runtime.target, version: runtime.version };
}
