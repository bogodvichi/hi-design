import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  NODE_RUNTIME_ARCHIVE_ENV,
  NODE_RUNTIME_DIST_BASE_ENV,
  NODE_RUNTIME_DIR_ENV,
  installNodeRuntime,
  nodeRuntimeArchiveName,
  nodeRuntimeCacheIdentity,
  readNodeRuntimeLock,
  resolveNodeRuntime,
  resolveNodeRuntimeTarget,
  type ResolvedNodeRuntime,
} from "@/resources/node-runtime.js";
import { winResources } from "@/resources/index.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const savedEnv = {
  archive: process.env[NODE_RUNTIME_ARCHIVE_ENV],
  distBase: process.env[NODE_RUNTIME_DIST_BASE_ENV],
  dir: process.env[NODE_RUNTIME_DIR_ENV],
};

afterEach(async () => {
  for (const [key, value] of [
    [NODE_RUNTIME_ARCHIVE_ENV, savedEnv.archive],
    [NODE_RUNTIME_DIST_BASE_ENV, savedEnv.distBase],
    [NODE_RUNTIME_DIR_ENV, savedEnv.dir],
  ] as const) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function fixtureRuntime(target: ResolvedNodeRuntime["target"], archivePath: string, sha256: string): ResolvedNodeRuntime {
  const archive = nodeRuntimeArchiveName(target, "24.22.3");
  return {
    target,
    version: "24.22.3",
    source: { kind: "download", archive, sha256, url: `https://fixtures.invalid/${archive}`, archivePath },
  };
}

async function sha256File(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

/**
 * Builds a real archive for the host platform with the official layout
 * (`node-v<version>-<target>/[bin/]node[.exe]`) so the extraction path is
 * exercised end to end: 7z on Windows, tar elsewhere.
 */
async function createHostArchiveFixture(root: string): Promise<{
  runtime: ResolvedNodeRuntime;
  binaryName: string;
}> {
  const target = resolveNodeRuntimeTarget();
  const binaryName = target.startsWith("win32-") ? "node.exe" : "node";
  const archiveRoot = nodeRuntimeArchiveName(target, "24.22.3").replace(/\.(?:zip|tar\.gz)$/u, "");
  const staging = join(root, "staging");
  const binaryDir = target.startsWith("win32-") ? join(staging, archiveRoot) : join(staging, archiveRoot, "bin");
  await mkdir(binaryDir, { recursive: true });
  await writeFile(join(binaryDir, binaryName), `fake official node for ${target}\n`, "utf8");

  const archive = join(root, nodeRuntimeArchiveName(target, "24.22.3"));
  if (target.startsWith("win32-")) {
    await execFileAsync(
      winResources.sevenZipExe,
      ["a", "-tzip", archive, archiveRoot],
      { cwd: staging, windowsHide: true },
    );
  } else {
    await execFileAsync("tar", ["-czf", archive, "-C", staging, `${archiveRoot}/bin/${binaryName}`], {});
  }
  return { runtime: fixtureRuntime(target, archive, await sha256File(archive)), binaryName };
}

describe("official Node runtime lock", () => {
  it("pins the repository Node version with well-formed archive digests", async () => {
    const lock = await readNodeRuntimeLock();
    const pinned = (await readFile(new URL("../../../../.node-version", import.meta.url), "utf8")).trim();
    expect(lock.version).toBe(pinned);
    expect(Object.keys(lock.targets).sort()).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64",
      "linux-x64",
      "win32-x64",
    ]);
    for (const [target, entry] of Object.entries(lock.targets)) {
      expect(entry.archive).toBe(nodeRuntimeArchiveName(target as ResolvedNodeRuntime["target"], lock.version));
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("maps build hosts onto supported runtime targets", () => {
    expect(resolveNodeRuntimeTarget({ platform: "win32", arch: "arm64" })).toBe("win32-x64");
    expect(resolveNodeRuntimeTarget({ platform: "darwin", arch: "arm64" })).toBe("darwin-arm64");
    expect(resolveNodeRuntimeTarget({ platform: "darwin", arch: "x64" })).toBe("darwin-x64");
    expect(resolveNodeRuntimeTarget({ platform: "linux", arch: "arm64" })).toBe("linux-arm64");
    expect(resolveNodeRuntimeTarget({ platform: "linux", arch: "x64" })).toBe("linux-x64");
    expect(() => resolveNodeRuntimeTarget({ platform: "freebsd", arch: "x64" })).toThrow(
      "no official Node runtime target for freebsd-x64",
    );
  });
});

describe("resolveNodeRuntime", () => {
  it("downloads the pinned archive from the official distribution by default", async () => {
    const runtime = await resolveNodeRuntime({ env: {}, platform: "win32", arch: "x64" });
    expect(runtime).toMatchObject({
      target: "win32-x64",
      version: "24.22.3",
      source: {
        kind: "download",
        archive: "node-v24.22.3-win-x64.zip",
        url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip",
        archivePath: null,
      },
    });
    expect(await nodeRuntimeCacheIdentity(runtime)).toEqual({
      kind: "download",
      target: "win32-x64",
      version: "24.22.3",
      sha256: "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f",
    });
  });

  it("honours the mirror, offline archive and directory overrides", async () => {
    const root = await tempRoot("tools-pack-node-runtime-overrides-");
    const localDir = join(root, "extracted-node");
    await mkdir(localDir, { recursive: true });
    await writeFile(join(localDir, "node"), "fake extracted node\n", "utf8");
    const env: NodeJS.ProcessEnv = {
      [NODE_RUNTIME_DIST_BASE_ENV]: "https://mirror.invalid/node/",
    };
    const mirrored = await resolveNodeRuntime({ env, platform: "linux", arch: "arm64" });
    expect(mirrored.source.kind === "download" && mirrored.source.url).toBe(
      "https://mirror.invalid/node/v24.22.3/node-v24.22.3-linux-arm64.tar.gz",
    );

    env[NODE_RUNTIME_ARCHIVE_ENV] = join(tmpdir(), "offline", "node-v24.22.3-linux-arm64.tar.gz");
    const offline = await resolveNodeRuntime({ env, platform: "linux", arch: "arm64" });
    expect(offline.source.kind === "download" && offline.source.archivePath).toBe(
      join(tmpdir(), "offline", "node-v24.22.3-linux-arm64.tar.gz"),
    );

    env[NODE_RUNTIME_DIR_ENV] = localDir;
    const local = await resolveNodeRuntime({ env, platform: "linux", arch: "arm64" });
    expect(local).toEqual({
      target: "linux-arm64",
      version: null,
      source: { kind: "directory", binaryPath: join(localDir, "node") },
    });
    expect(await nodeRuntimeCacheIdentity(local)).toMatchObject({ kind: "directory", target: "linux-arm64" });
  });
});

describe("installNodeRuntime", () => {
  it("caches a verified download and reuses it on the next install", async () => {
    const root = await tempRoot("tools-pack-node-runtime-cache-");
    const { runtime, binaryName } = await createHostArchiveFixture(root);
    const archiveName = runtime.source.kind === "download" ? runtime.source.archive : "";
    const archiveBytes = await readFile(
      runtime.source.kind === "download" ? runtime.source.archivePath! : "",
    );
    let downloads = 0;
    const server = createServer((_request, response) => {
      downloads += 1;
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(archiveBytes);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const cachedRuntime: ResolvedNodeRuntime = {
      ...runtime,
      source: {
        kind: "download",
        archive: archiveName,
        sha256: runtime.source.kind === "download" ? runtime.source.sha256 : "",
        url: `http://127.0.0.1:${port}/v24.22.3/${archiveName}`,
        archivePath: null,
      },
    };
    const cacheDir = join(root, "cache");
    const resourceRoot = join(root, "hi-design-team");
    try {
      const first = await installNodeRuntime({ resourceRoot, runtime: cachedRuntime, cacheDir });
      await expect(readFile(first.binaryPath, "utf8")).resolves.toBe(
        `fake official node for ${runtime.target}\n`,
      );
      expect(downloads).toBe(1);
      await expect(stat(join(cacheDir, "node-runtime", archiveName))).resolves.toBeDefined();

      const second = await installNodeRuntime({ resourceRoot, runtime: cachedRuntime, cacheDir });
      expect(second.binaryPath).toBe(join(resourceRoot, "bin", binaryName));
      expect(downloads).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("installs an extracted runtime from the directory override", async () => {
    const root = await tempRoot("tools-pack-node-runtime-dir-");
    const sourceDir = join(root, "official-node");
    const resourceRoot = join(root, "hi-design-team");
    await mkdir(sourceDir, { recursive: true });
    await mkdir(resourceRoot, { recursive: true });
    const binaryName = process.platform === "win32" ? "node.exe" : "node";
    await writeFile(join(sourceDir, binaryName), "fake official node\n", "utf8");

    const result = await installNodeRuntime({
      resourceRoot,
      runtime: await resolveNodeRuntime({
        env: { [NODE_RUNTIME_DIR_ENV]: sourceDir },
        platform: process.platform,
        arch: process.arch,
      }),
    });

    expect(result).toEqual({
      binaryPath: join(resourceRoot, "bin", binaryName),
      target: resolveNodeRuntimeTarget(),
      version: null,
    });
    await expect(readFile(result.binaryPath, "utf8")).resolves.toBe("fake official node\n");
  });

  it("rejects a directory override without the platform binary", async () => {
    const root = await tempRoot("tools-pack-node-runtime-dir-missing-");
    const resourceRoot = join(root, "hi-design-team");
    await mkdir(join(root, "empty"), { recursive: true });
    await mkdir(resourceRoot, { recursive: true });

    await expect(
      installNodeRuntime({
        resourceRoot,
        runtime: await resolveNodeRuntime({
          env: { [NODE_RUNTIME_DIR_ENV]: join(root, "empty") },
          platform: process.platform,
          arch: process.arch,
        }),
      }),
    ).rejects.toThrow(NODE_RUNTIME_DIR_ENV);
  });

  it("extracts only the Node binary from a verified official archive", async () => {
    const root = await tempRoot("tools-pack-node-runtime-archive-");
    const { runtime, binaryName } = await createHostArchiveFixture(root);
    const resourceRoot = join(root, "hi-design-team");
    await mkdir(resourceRoot, { recursive: true });

    const result = await installNodeRuntime({ resourceRoot, runtime });

    expect(result.binaryPath).toBe(join(resourceRoot, "bin", binaryName));
    expect(result.version).toBe("24.22.3");
    await expect(readFile(result.binaryPath, "utf8")).resolves.toBe(
      `fake official node for ${runtime.target}\n`,
    );
    const binEntries = await readdir(join(resourceRoot, "bin"));
    expect(binEntries).toEqual([binaryName]);
  });

  it("refuses an archive whose digest differs from the lock", async () => {
    const root = await tempRoot("tools-pack-node-runtime-tampered-");
    const { runtime } = await createHostArchiveFixture(root);
    const resourceRoot = join(root, "hi-design-team");
    await mkdir(resourceRoot, { recursive: true });
    const tampered: ResolvedNodeRuntime = {
      ...runtime,
      source:
        runtime.source.kind === "download"
          ? { ...runtime.source, sha256: "0".repeat(64) }
          : runtime.source,
    };

    await expect(installNodeRuntime({ resourceRoot, runtime: tampered })).rejects.toThrow(
      `does not match the pinned ${runtime.source.kind === "download" ? runtime.source.archive : ""} SHA-256`,
    );
  });
});
