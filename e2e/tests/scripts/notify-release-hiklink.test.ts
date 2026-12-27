import { describe, expect, it } from "vitest";

import {
  buildReleaseNotificationMessage,
  parseReleaseNotificationOptions,
} from "../../../scripts/lib/release-notifications.ts";

const config = {
  repo: "bogodvichi/hi-design",
  urlBase: "https://example.test/hi-design",
};

describe("Hiklink release notifications", () => {
  it("builds the formal first-stage notification", () => {
    expect(buildReleaseNotificationMessage({
      channel: "stable",
      step: 1,
      deploymentMode: "versions",
      version: "0.22.0",
      builder: "yebo",
      previewSend: false,
    }, config)).toBe(
      "🚀【Hi Design 发布通知 1/2】\n"
        + "✅ GitHub 构建成功\n"
        + "📦 版本：Stable 0.22.0\n"
        + "👤 构建人：yebo\n"
        + "🕒 构建时间：未知\n"
        + "🔗 GitHub Release：https://github.com/bogodvichi/hi-design/releases/tag/v0.22.0",
    );
  });

  it("labels the default second-stage notification as not pushed", () => {
    expect(buildReleaseNotificationMessage({
      channel: "stable",
      step: 2,
      deploymentMode: "versions",
      version: "0.22.0",
      builder: "yebo",
      previewSend: false,
    }, config)).toBe(
      "🚀【Hi Design 发布通知 2/2】\n"
        + "✅ 内网服务器同步成功（不推送）\n"
        + "📦 版本：Stable 0.22.0\n"
        + "👤 构建人：yebo\n"
        + "🕒 同步时间：未知\n"
        + "🔗 下载地址：https://example.test/hi-design/stable/versions/v0.22.0/index.html",
    );
  });

  it("labels the latest second-stage notification as pushed to endpoints", () => {
    expect(buildReleaseNotificationMessage({
      channel: "stable",
      step: 2,
      deploymentMode: "latest",
      version: "0.22.0",
      builder: "yebo",
      previewSend: false,
    }, config)).toBe(
      "🚀【Hi Design 发布通知 2/2】\n"
        + "✅ 内网服务器同步成功（推送到端）\n"
        + "📦 版本：Stable 0.22.0\n"
        + "👤 构建人：yebo\n"
        + "🕒 同步时间：未知\n"
        + "🔗 下载地址：https://example.test/hi-design/stable/versions/v0.22.0/index.html",
    );
  });

  it("marks preview sends for either stage without changing the formal body", () => {
    for (const step of [1, 2] as const) {
      const formal = buildReleaseNotificationMessage({
        channel: "stable",
        step,
        deploymentMode: "versions",
        version: "0.22.0",
        builder: "yebo",
        previewSend: false,
      }, config);
      expect(buildReleaseNotificationMessage({
        channel: "stable",
        step,
        deploymentMode: "versions",
        version: "0.22.0",
        builder: "yebo",
        previewSend: true,
      }, config)).toBe(`【模拟发送预览｜非正式通知】\n${formal}`);
    }
  });

  it("parses preview sends and allows combining them with dry-run", () => {
    expect(parseReleaseNotificationOptions([
      "--channel", "stable",
      "--version", "0.22.0",
      "--step", "2",
      "--preview-send",
      "--dry-run",
    ], "release.json")).toEqual({
      channel: "stable",
      version: "0.22.0",
      step: 2,
      deploymentMode: "versions",
      configPath: "release.json",
      dryRun: true,
      previewSend: true,
    });
  });

  it("parses an explicit latest deployment mode", () => {
    expect(parseReleaseNotificationOptions([
      "--channel", "beta",
      "--version", "0.22.0-beta.10",
      "--step", "2",
      "--mode", "latest",
    ], "release.json")).toMatchObject({
      deploymentMode: "latest",
    });
  });

  it("rejects unsupported notification steps", () => {
    expect(() => parseReleaseNotificationOptions([
      "--channel", "stable",
      "--version", "0.22.0",
      "--step", "3",
    ], "release.json")).toThrow("unsupported step: 3");
  });
});
