import {
  DEFAULT_RELEASE_DEPLOYMENT_MODE,
  parseReleaseDeploymentMode,
  type ReleaseDeploymentMode,
} from "./release-shortcut.ts";

export type ReleaseChannel = "beta" | "stable";

export type ReleaseNotificationConfig = {
  repo: string;
  urlBase: string;
};

export type ReleaseNotificationOptions = {
  channel: ReleaseChannel;
  version: string;
  step: 1 | 2;
  deploymentMode: ReleaseDeploymentMode;
  configPath: string;
  dryRun: boolean;
  previewSend: boolean;
};

const VALUE_FLAGS = new Set(["--channel", "--config", "--version", "--step", "--mode"]);

export function parseReleaseNotificationOptions(
  argv: string[],
  defaultConfigPath: string,
): ReleaseNotificationOptions {
  const options: Omit<ReleaseNotificationOptions, "step"> & { step: 0 | 1 | 2 } = {
    channel: "beta",
    version: "",
    step: 0,
    deploymentMode: DEFAULT_RELEASE_DEPLOYMENT_MODE,
    configPath: defaultConfigPath,
    dryRun: false,
    previewSend: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) {
      throw new Error("invalid arguments");
    }

    const [name, inlineValue] = argument.includes("=")
      ? [argument.slice(0, argument.indexOf("=")), argument.slice(argument.indexOf("=") + 1)]
      : [argument, ""];

    if (name === "--dry-run" || name === "--preview-send") {
      if (inlineValue) {
        throw new Error(`${name} does not accept a value`);
      }
      options[name === "--dry-run" ? "dryRun" : "previewSend"] = true;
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
      case "--mode":
        options.deploymentMode = parseReleaseDeploymentMode(value);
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

export function buildReleaseNotificationMessage(
  options: Pick<
    ReleaseNotificationOptions,
    "channel" | "step" | "deploymentMode" | "version" | "previewSend"
  > & {
    builder: string;
    timestamp?: string;
  },
  config: ReleaseNotificationConfig,
): string {
  const channelLabel = options.channel === "beta" ? "Beta" : "Stable";
  const releaseVersion = options.version.replace(/^v/, "");
  const releaseTag = `v${releaseVersion}`;
  const stage = options.step === 1
    ? "GitHub 构建成功"
    : `内网服务器同步成功（${options.deploymentMode === "latest" ? "推送到端" : "不推送"}）`;
  const timeLabel = options.step === 1 ? "构建时间" : "同步时间";
  const timeValue = options.timestamp
    ? `${new Date(options.timestamp).toLocaleString("sv-SE", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })} (UTC+8)`
    : "未知";
  const link = options.step === 1
    ? `https://github.com/${config.repo}/releases/tag/${releaseTag}`
    : `${config.urlBase.replace(/\/+$/, "")}/${options.channel}/versions/${releaseTag}/index.html`;
  const lines = [];

  if (options.previewSend) {
    lines.push("【模拟发送预览｜非正式通知】");
  }
  lines.push(
    `🚀【Hi Design 发布通知 ${options.step}/2】`,
    `✅ ${stage}`,
    `📦 版本：${channelLabel} ${releaseVersion}`,
    `👤 构建人：${options.builder}`,
    `🕒 ${timeLabel}：${timeValue}`,
    `🔗 ${options.step === 1 ? "GitHub Release" : "下载地址"}：${link}`,
  );
  return lines.join("\n");
}
