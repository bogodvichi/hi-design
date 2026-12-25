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
      version: "0.22.0",
      previewSend: false,
    }, config)).toBe(
      "【Hi Design发布通知】1/2 GitHub 构建成功：Stable 0.22.0\n"
        + "https://github.com/bogodvichi/hi-design/releases/tag/v0.22.0",
    );
  });

  it("builds the formal second-stage notification", () => {
    expect(buildReleaseNotificationMessage({
      channel: "stable",
      step: 2,
      version: "0.22.0",
      previewSend: false,
    }, config)).toBe(
      "【Hi Design发布通知】2/2 服务器同步成功：Stable 0.22.0\n"
        + "https://example.test/hi-design/stable/versions/v0.22.0/index.html",
    );
  });

  it("marks preview sends for either stage without changing the formal body", () => {
    for (const step of [1, 2] as const) {
      const formal = buildReleaseNotificationMessage({
        channel: "stable",
        step,
        version: "0.22.0",
        previewSend: false,
      }, config);
      expect(buildReleaseNotificationMessage({
        channel: "stable",
        step,
        version: "0.22.0",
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
      configPath: "release.json",
      dryRun: true,
      previewSend: true,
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
