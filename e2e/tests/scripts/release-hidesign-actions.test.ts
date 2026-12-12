import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  assertConfirmedVersion,
  defaultConfigPath,
  parseCommandLine,
  resolveSmokeModes,
  suggestNextVersion,
  readConfig,
} from "../../../scripts/release-hidesign-actions.ts";

describe("Hi Design release dispatcher CLI", () => {
  it("prefers the ignored project-local .config.json", () => {
    const projectRoot = mkdtempSync(path.join(tmpdir(), "hi-design-release-config-"));
    const configPath = path.join(projectRoot, ".config.json");
    writeFileSync(configPath, "{}", "utf8");

    try {
      expect(defaultConfigPath(projectRoot)).toBe(configPath);
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("refuses dispatching without the required project-local .config.json", () => {
    const projectRoot = mkdtempSync(path.join(tmpdir(), "hi-design-release-missing-"));

    try {
      expect(() => defaultConfigPath(projectRoot)).toThrow("missing required release config");
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("parses both separated and inline option values", () => {
    const parsed = parseCommandLine([
      "run",
      "--channel=beta",
      "--version",
      "0.20.4-beta.1",
      "--ref",
      "release/candidate",
      "--mac-smoke",
      "full",
      "--json",
      "--yes",
    ]);

    expect(parsed.command).toBe("run");
    expect(parsed.options).toMatchObject({
      channel: "beta",
      json: true,
      macSmoke: "full",
      ref: "release/candidate",
      version: "0.20.4-beta.1",
      yes: true,
    });
  });

  it("loads a token through tokenPath without storing it in project config", async () => {
    const projectRoot = mkdtempSync(path.join(tmpdir(), "hi-design-release-token-"));
    const tokenPath = path.join(projectRoot, "token-source.json");
    const configPath = path.join(projectRoot, ".config.json");
    await writeFile(tokenPath, JSON.stringify({ token: "test-token" }), "utf8");
    await writeFile(configPath, JSON.stringify({ repo: "bogodvichi/hi-design", tokenPath: "token-source.json" }), "utf8");

    try {
      const config = await readConfig(configPath);
      expect(config.repo).toBe("bogodvichi/hi-design");
      expect(config.token).toBe("test-token");
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("rejects empty commands, unknown options, and missing option values", () => {
    expect(() => parseCommandLine([""])).toThrow("expected command plan or run");
    expect(() => parseCommandLine(["plan", "--unexpected"])).toThrow("unknown option: --unexpected");
    expect(() => parseCommandLine(["plan", "--channel"])).toThrow("--channel requires a value");
  });

  it("allows --yes only when a version was explicitly supplied", () => {
    expect(() => assertConfirmedVersion({ version: "0.20.4-beta.1", yes: true })).not.toThrow();
    expect(() => assertConfirmedVersion({ version: "0.20.4-beta.1", yes: false })).not.toThrow();
    expect(() => assertConfirmedVersion({ yes: true }))
      .toThrow("--yes requires --version");
    expect(() => assertConfirmedVersion({ yes: false })).not.toThrow();
  });

  it("uses beta smoke inputs with config fallbacks and rejects them for stable", () => {
    const config = { macSmoke: "core" as const, winSmoke: "skip" as const };

    expect(resolveSmokeModes("beta", {}, config)).toEqual({ macSmoke: "core", winSmoke: "skip" });
    expect(resolveSmokeModes("beta", { macSmoke: "full", winSmoke: "core" }, config))
      .toEqual({ macSmoke: "full", winSmoke: "core" });
    expect(() => resolveSmokeModes("beta", { macSmoke: "rapid" }, config)).toThrow("invalid smoke mode");
    expect(() => resolveSmokeModes("stable", { macSmoke: "core" }, config))
      .toThrow("release-stable does not accept smoke mode inputs");
  });
});

describe("Hi Design release version suggestion", () => {
  it("starts a new beta series from the remote package version", () => {
    expect(suggestNextVersion({
      betaLatest: "0.20.2-beta.3",
      channel: "beta",
      packageVersion: "0.20.3",
      stableLatest: "0.20.2",
    })).toBe("0.20.3-beta.1");
  });

  it("continues an existing beta series when it already targets the package version", () => {
    expect(suggestNextVersion({
      betaLatest: "0.20.3-beta.2",
      channel: "beta",
      packageVersion: "0.20.3",
      stableLatest: "0.20.2",
    })).toBe("0.20.3-beta.3");
  });

  it("falls back to releases when no package version is available", () => {
    expect(suggestNextVersion({
      betaLatest: null,
      channel: "beta",
      packageVersion: null,
      stableLatest: "0.20.2",
    })).toBe("0.20.3-beta.1");
    expect(suggestNextVersion({
      betaLatest: "0.20.3-beta.4",
      channel: "beta",
      packageVersion: null,
      stableLatest: "0.20.2",
    })).toBe("0.20.3-beta.5");
  });

  it("promotes the package or beta branch to stable and patches an equal stable", () => {
    expect(suggestNextVersion({
      betaLatest: "0.20.3-beta.1",
      channel: "stable",
      packageVersion: "0.20.3",
      stableLatest: "0.20.2",
    })).toBe("0.20.3");
    expect(suggestNextVersion({
      betaLatest: "0.20.4-beta.1",
      channel: "stable",
      packageVersion: "0.20.3",
      stableLatest: "0.20.2",
    })).toBe("0.20.4");
    expect(suggestNextVersion({
      betaLatest: "0.20.3-beta.1",
      channel: "stable",
      packageVersion: "0.20.3",
      stableLatest: "0.20.3",
    })).toBe("0.20.4");
    expect(suggestNextVersion({
      betaLatest: null,
      channel: "stable",
      packageVersion: null,
      stableLatest: null,
    })).toBeNull();
  });
});
