import { DEFAULT_ZCODE_MODEL_CONTEXT_BUDGET_STRATEGY as DEFAULT_BUDGET_STRATEGY } from "@zcode/shared";
import type { CompactModelMessage } from "./manual.js";
import { estimateMessageTokens, hasEnoughMessagesToCompact } from "./manual.js";
import type { LocalMicrocompactPolicyConfig } from "./microcompact.js";

export const DEFAULT_COMPACT_CONTEXT_WINDOW = 200_000;
// 正常请求默认输出已收敛到 32K，auto compact 必须预留同一目标；
// 否则请求预算和压缩窗口会继续按两套常量计算。
export const DEFAULT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS = 32_000;
export const PREFLIGHT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS = 21_000;
export const AUTOCOMPACT_OUTPUT_RESERVE_CONTEXT_WINDOW_RATIO = 0.08;
export const AUTOCOMPACT_BUFFER_TOKENS = 13_000;
export const DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT = 100;
export const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3;
// 阈值覆盖项的合法范围；范围外、NaN、Infinity 一律视为未配置。
const MIN_AUTOCOMPACT_THRESHOLD_PERCENT_OVERRIDE = 30;
const MAX_AUTOCOMPACT_THRESHOLD_PERCENT_OVERRIDE = 100;
const MIN_AUTOCOMPACT_THRESHOLD_TOKENS_OVERRIDE = 16_000;
const MAX_AUTOCOMPACT_THRESHOLD_TOKENS_OVERRIDE = 1_000_000;

export interface AutoCompactPolicyConfig {
  enabled?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  modelContextBudgetStrategy?: "legacy" | "preflight-v1";
  summaryReserveTokens?: number;
  bufferTokens?: number;
  /** 基础阈值的百分比，取值 30～100；越界视为未配置。 */
  thresholdPercentOverride?: number;
  /** 固定 token 阈值，取值 16_000～1_000_000；与基础阈值取小，越界视为未配置。 */
  thresholdTokensOverride?: number;
  maxConsecutiveFailures?: number;
  microcompact?: LocalMicrocompactPolicyConfig;
  /** 自定义保留指令，由 Full Compact 合并进摘要请求（合并规则见 antigravity-style-compaction.md 6.5）。 */
  customInstructions?: string;
  /** false 时 Full Compact 不归档轨迹；缺省即开启（见 antigravity-style-compaction.md 4.5）。 */
  archiveTranscript?: boolean;
}

export type AutoCompactTokenSource = "estimate" | "provider_usage";

export interface AutoCompactTokenOverride {
  baseTokenCount?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextUsageTokenCount?: number;
  incrementalTokenCount?: number;
  outputTokens?: number;
  source: Extract<AutoCompactTokenSource, "provider_usage">;
  tokenCount: number;
}

export interface AutoCompactDecision {
  shouldCompact: boolean;
  tokenCount: number;
  tokenSource: AutoCompactTokenSource;
  estimatedTokenCount: number;
  providerCacheReadTokens?: number;
  providerCacheWriteTokens?: number;
  providerBaseTokenCount?: number;
  providerContextUsageTokenCount?: number;
  providerIncrementalTokenCount?: number;
  providerOutputTokens?: number;
  threshold: number;
  contextWindow: number;
  effectiveContextWindow: number;
  maxOutputTokens?: number;
  modelContextBudgetStrategy: "legacy" | "preflight-v1";
  outputReserveTokens: number;
  thresholdPercent: number;
  reason:
    | "disabled"
    | "not_enough_messages"
    | "circuit_breaker"
    | "below_threshold"
    | "above_threshold";
}

export function getEffectiveContextWindowSize(config: AutoCompactPolicyConfig = {}): number {
  const contextWindow = positiveInt(config.contextWindow) ?? DEFAULT_COMPACT_CONTEXT_WINDOW;
  // provider 的 context window 是 input + output 共享窗口；自动压缩只能让出输入侧，
  // 因此阈值分母必须先扣掉当前模型允许的 output token，而不是继续吃完整 contextWindow。
  const reserve = Math.min(getAutoCompactOutputReserveTokens(config), contextWindow);
  return Math.max(0, contextWindow - reserve);
}

export function getAutoCompactOutputReserveTokens(config: AutoCompactPolicyConfig = {}): number {
  const maxOutputTokens = positiveInt(config.maxOutputTokens);
  const contextWindow = positiveInt(config.contextWindow) ?? DEFAULT_COMPACT_CONTEXT_WINDOW;
  // 旧 legacy 分支为完整模型输出预留窗口，既过早压缩又要求远端选择；现在至少保留 21K。
  // 修复原因：reserve 曾固定 21K、摘要固定封顶 20K，1M 窗口模型在约 96 万输入时才压缩，
  // 推理和摘要挤在 20K 里常被 length 截断。摘要上限现在等于 reserve，所以大窗口按窗口
  // 比例加大 reserve；不超过 262.5K 的窗口仍是 21K。
  const windowReserve = Math.max(
    PREFLIGHT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS,
    Math.floor(contextWindow * AUTOCOMPACT_OUTPUT_RESERVE_CONTEXT_WINDOW_RATIO),
  );
  return Math.min(maxOutputTokens ?? DEFAULT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS, windowReserve);
}

export function getAutoCompactThreshold(config: AutoCompactPolicyConfig = {}): number {
  return applyAutoCompactThresholdOverrides(getAutoCompactBaseThreshold(config), config);
}

/** 不含覆盖项的基础阈值：有效上下文窗口减去 buffer。 */
function getAutoCompactBaseThreshold(config: AutoCompactPolicyConfig): number {
  const effectiveContextWindow = getEffectiveContextWindowSize(config);
  const buffer = positiveInt(config.bufferTokens) ?? AUTOCOMPACT_BUFFER_TOKENS;
  return Math.max(0, effectiveContextWindow - buffer);
}

// 修复原因：thresholdPercentOverride 此前只声明不生效，固定 token 阈值也没有入口。自动压缩判定、
// 微压缩阈值推导和遥测都读这个函数，所以两个覆盖项统一在这里生效，拿到的才是同一个有效阈值。
function applyAutoCompactThresholdOverrides(base: number, config: AutoCompactPolicyConfig): number {
  const percent = boundedOverride(
    config.thresholdPercentOverride,
    MIN_AUTOCOMPACT_THRESHOLD_PERCENT_OVERRIDE,
    MAX_AUTOCOMPACT_THRESHOLD_PERCENT_OVERRIDE,
  );
  const tokens = boundedOverride(
    config.thresholdTokensOverride,
    MIN_AUTOCOMPACT_THRESHOLD_TOKENS_OVERRIDE,
    MAX_AUTOCOMPACT_THRESHOLD_TOKENS_OVERRIDE,
  );
  // 两个覆盖项各自都不超过 base，有效阈值因此不会突破模型的有效窗口。
  return Math.min(
    base,
    ...(percent === undefined ? [] : [Math.floor((base * percent) / 100)]),
    ...(tokens === undefined ? [] : [tokens]),
  );
}

export function shouldAutoCompact(input: {
  messages: readonly CompactModelMessage[];
  config?: AutoCompactPolicyConfig;
  consecutiveFailures?: number;
  tokenOverride?: AutoCompactTokenOverride;
  /** 调用方按存储的条目判断历史是否够压缩；不传时按 messages 判断。 */
  hasEnoughHistory?: boolean;
}): AutoCompactDecision {
  const config = input.config ?? {};
  const contextWindow = positiveInt(config.contextWindow) ?? DEFAULT_COMPACT_CONTEXT_WINDOW;
  const effectiveContextWindow = getEffectiveContextWindowSize(config);
  const outputReserveTokens = Math.min(getAutoCompactOutputReserveTokens(config), contextWindow);
  const base = getAutoCompactBaseThreshold(config);
  const threshold = applyAutoCompactThresholdOverrides(base, config);
  const thresholdPercent = effectiveThresholdPercent(base, threshold);
  const estimatedTokenCount = estimateMessageTokens(input.messages);
  const tokenCount = input.tokenOverride?.tokenCount ?? estimatedTokenCount;
  const tokenSource = input.tokenOverride?.source ?? "estimate";
  const common = {
    contextWindow,
    effectiveContextWindow,
    estimatedTokenCount,
    providerCacheReadTokens: input.tokenOverride?.cacheReadTokens,
    providerCacheWriteTokens: input.tokenOverride?.cacheWriteTokens,
    maxOutputTokens: positiveInt(config.maxOutputTokens),
    modelContextBudgetStrategy: DEFAULT_BUDGET_STRATEGY,
    outputReserveTokens,
    providerBaseTokenCount: input.tokenOverride?.baseTokenCount,
    providerContextUsageTokenCount: input.tokenOverride?.contextUsageTokenCount,
    providerIncrementalTokenCount: input.tokenOverride?.incrementalTokenCount,
    providerOutputTokens: input.tokenOverride?.outputTokens,
    threshold,
    thresholdPercent,
    tokenCount,
    tokenSource,
  } satisfies Omit<AutoCompactDecision, "reason" | "shouldCompact">;

  if (config.enabled === false) {
    return { ...common, shouldCompact: false, reason: "disabled" };
  }

  if (!(input.hasEnoughHistory ?? hasEnoughMessagesToCompact(input.messages))) {
    return {
      ...common,
      shouldCompact: false,
      reason: "not_enough_messages",
    };
  }

  const maxFailures =
    positiveInt(config.maxConsecutiveFailures) ?? MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES;
  if ((input.consecutiveFailures ?? 0) >= maxFailures) {
    return {
      ...common,
      shouldCompact: false,
      reason: "circuit_breaker",
    };
  }

  if (tokenCount < threshold) {
    return {
      ...common,
      shouldCompact: false,
      reason: "below_threshold",
    };
  }

  return { ...common, shouldCompact: true, reason: "above_threshold" };
}

/** 实际生效的百分比：有效阈值相对基础阈值的占比，四舍五入到 0～100；基础阈值为 0 时取 100。 */
function effectiveThresholdPercent(base: number, threshold: number): number {
  if (base <= 0) return DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT;
  return Math.min(100, Math.max(0, Math.round((threshold / base) * 100)));
}

/** 范围内的有限数向下取整后返回；其余视为未配置。 */
function boundedOverride(value: number | undefined, min: number, max: number): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const floored = Math.floor(value);
  return floored >= min && floored <= max ? floored : undefined;
}

function positiveInt(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}
