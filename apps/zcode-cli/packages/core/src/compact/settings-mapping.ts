// ============================================================
// Compact Settings Mapping - 设置块 contextCompaction → Runtime compact 配置
// 规格见 docs/design/v2/compact/antigravity-style-compaction.md 7.3。
// ============================================================

import type { AutoCompactPolicyConfig } from "./policy.js";

/**
 * 设置块 `contextCompaction` 里参与映射的字段。按结构声明：Schema、默认值与「是否全默认」的判定
 * 归 `@zcode/shared`，本模块不依赖它，由 bootstrap 把 Host 下发的解析结果原样传入。
 */
export interface ContextCompactionSettingsInput {
  autoCompactEnabled?: boolean;
  autoCompactThresholdMode?: "default" | "percent" | "tokens";
  autoCompactThresholdPercent?: number;
  autoCompactThresholdTokens?: number;
  microcompactEnabled?: boolean;
  /** 缺省时运行时按 0.9；只有显式配置才写进 Runtime 配置。 */
  microcompactThresholdRatio?: number;
  microcompactKeepRecentToolResults?: number;
  archiveTranscriptOnCompact?: boolean;
  customCompactInstructions?: string;
}

/**
 * 把设置映射成 Runtime 的 `compact` 配置（规格 7.3）。
 * 设置缺席（旧 Host）、或映射结果为空（全为默认值）时返回 undefined，调用方不写 `compact` 这个键，
 * Runtime 配置与改动前一致。范围在 Schema 层校验；越界值在这里原样透传，由策略函数视为未配置。
 */
export function resolveCompactPolicyConfig(
  settings: ContextCompactionSettingsInput | undefined,
): AutoCompactPolicyConfig | undefined {
  if (!settings) return undefined;
  const instructions = settings.customCompactInstructions?.trim();
  const config: AutoCompactPolicyConfig = {
    // 只在关闭时写：开启就是运行时默认，不产生覆盖项。
    ...(settings.autoCompactEnabled === false ? { enabled: false } : {}),
    // 三种阈值模式各映射到一个覆盖项；default 模式两个都不写，百分比与固定 token 的取值此时不参与。
    ...(settings.autoCompactThresholdMode === "percent"
      ? { thresholdPercentOverride: settings.autoCompactThresholdPercent }
      : {}),
    ...(settings.autoCompactThresholdMode === "tokens"
      ? { thresholdTokensOverride: settings.autoCompactThresholdTokens }
      : {}),
    // 比例与保留条数只在微压缩开启时才有意义。
    ...(settings.microcompactEnabled === true
      ? {
          microcompact: {
            enabled: true,
            ...(settings.microcompactKeepRecentToolResults === undefined
              ? {}
              : { keepRecentToolResults: settings.microcompactKeepRecentToolResults }),
            ...(settings.microcompactThresholdRatio === undefined
              ? {}
              : { thresholdRatio: settings.microcompactThresholdRatio }),
          },
        }
      : {}),
    ...(settings.archiveTranscriptOnCompact === false ? { archiveTranscript: false } : {}),
    // 去掉首尾空白后非空才映射。
    ...(instructions ? { customInstructions: instructions } : {}),
  };
  return Object.keys(config).length > 0 ? config : undefined;
}
