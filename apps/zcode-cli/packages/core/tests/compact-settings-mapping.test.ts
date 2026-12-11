import { describe, expect, it } from "vitest";
import {
  getAutoCompactThreshold,
  resolveCompactPolicyConfig,
  type ContextCompactionSettingsInput,
} from "../src/compact/index.js";

// 设置块 contextCompaction → Runtime compact 配置的映射（antigravity-style-compaction.md 7.3）：
// 缺席（旧 Host）与全为默认值都不产生 compact 键；三种阈值模式各落到一个覆盖项，范围由设置层校验。

const CONTEXT_WINDOW = 1_000_000;
const THRESHOLD_OVERRIDE_KEYS = ["thresholdPercentOverride", "thresholdTokensOverride"] as const;

/** 不带覆盖项时的基础阈值：有效上下文窗口减去缓冲。 */
const BASE_THRESHOLD = getAutoCompactThreshold({ contextWindow: CONTEXT_WINDOW });

/** 一个会话按设置映射出配置后，实际生效的自动压缩阈值。 */
const effectiveThreshold = (settings: ContextCompactionSettingsInput): number =>
  getAutoCompactThreshold({
    contextWindow: CONTEXT_WINDOW,
    ...resolveCompactPolicyConfig(settings),
  });

/** 逐项显式写出默认值。 */
const ALL_DEFAULTS: ContextCompactionSettingsInput = {
  autoCompactEnabled: true,
  autoCompactThresholdMode: "default",
  autoCompactThresholdPercent: 85,
  autoCompactThresholdTokens: 140_000,
  microcompactEnabled: false,
  microcompactKeepRecentToolResults: 5,
  archiveTranscriptOnCompact: true,
  customCompactInstructions: "",
};

const withMode = (
  mode: ContextCompactionSettingsInput["autoCompactThresholdMode"],
  values: Partial<ContextCompactionSettingsInput> = {},
): ContextCompactionSettingsInput => ({
  ...ALL_DEFAULTS,
  ...values,
  autoCompactThresholdMode: mode,
});

describe("resolveCompactPolicyConfig", () => {
  it("maps an absent block (old Host) and an all-default block to nothing", () => {
    expect(resolveCompactPolicyConfig(undefined)).toBeUndefined();
    expect(resolveCompactPolicyConfig({})).toBeUndefined();
    expect(resolveCompactPolicyConfig(ALL_DEFAULTS)).toBeUndefined();
    expect(BASE_THRESHOLD).toBeGreaterThan(0);
  });

  it("ignores the percent and token values while the mode is default", () => {
    const settings = withMode("default", {
      autoCompactThresholdPercent: 70,
      autoCompactThresholdTokens: 20_000,
    });

    // 阈值模式还是 default 时改了百分比，Host 会下发，但运行时没有影响。
    expect(resolveCompactPolicyConfig(settings)).toBeUndefined();
    expect(effectiveThreshold(settings)).toBe(BASE_THRESHOLD);
  });

  it("maps percent mode to thresholdPercentOverride", () => {
    const settings = withMode("percent", {
      autoCompactThresholdPercent: 60,
      autoCompactThresholdTokens: 20_000,
    });

    expect(resolveCompactPolicyConfig(settings)).toEqual({ thresholdPercentOverride: 60 });
    expect(effectiveThreshold(settings)).toBe(Math.floor((BASE_THRESHOLD * 60) / 100));
  });

  it("maps tokens mode to thresholdTokensOverride", () => {
    const settings = withMode("tokens", {
      autoCompactThresholdTokens: 90_000,
      autoCompactThresholdPercent: 60,
    });

    expect(resolveCompactPolicyConfig(settings)).toEqual({ thresholdTokensOverride: 90_000 });
    expect(effectiveThreshold(settings)).toBe(Math.min(BASE_THRESHOLD, 90_000));
  });

  it.each([
    ["percent", 30],
    ["percent", 100],
    ["tokens", 16_000],
    ["tokens", 1_000_000],
  ] as const)("keeps the %s boundary value %i in range and in effect", (mode, value) => {
    const settings = withMode(mode, {
      autoCompactThresholdPercent: value,
      autoCompactThresholdTokens: value,
    });
    const key = mode === "percent" ? "thresholdPercentOverride" : "thresholdTokensOverride";

    expect(resolveCompactPolicyConfig(settings)).toEqual({ [key]: value });
    // 上界落在基础阈值上（不超过有效窗口），下界原样生效：四个边界值都没有被当成未配置。
    const expected =
      mode === "percent"
        ? Math.min(BASE_THRESHOLD, Math.floor((BASE_THRESHOLD * value) / 100))
        : Math.min(BASE_THRESHOLD, value);
    expect(effectiveThreshold(settings)).toBe(expected);
    expect(expected).toBeGreaterThan(0);
    expect(effectiveThreshold(settings)).toBeLessThan(BASE_THRESHOLD + 1);
  });

  it.each([
    ["percent", 29],
    ["percent", 101],
    ["tokens", 15_999],
    ["tokens", 1_000_001],
  ] as const)(
    "passes an out-of-range %s value %i through, which the policy treats as not set",
    (mode, value) => {
      const settings = withMode(mode, {
        autoCompactThresholdPercent: value,
        autoCompactThresholdTokens: value,
      });
      const key = mode === "percent" ? "thresholdPercentOverride" : "thresholdTokensOverride";

      // 范围在 Schema 层拦截；万一越界值到了这里，映射不改写它，策略函数按未配置处理。
      expect(resolveCompactPolicyConfig(settings)).toEqual({ [key]: value });
      expect(effectiveThreshold(settings)).toBe(BASE_THRESHOLD);
    },
  );

  it("writes at most one threshold override, and none in default mode", () => {
    const expectedKeys = {
      default: [] as string[],
      percent: ["thresholdPercentOverride"],
      tokens: ["thresholdTokensOverride"],
    } as const;

    for (const mode of ["default", "percent", "tokens"] as const) {
      const config = resolveCompactPolicyConfig(
        withMode(mode, { autoCompactThresholdPercent: 60, autoCompactThresholdTokens: 90_000 }),
      );
      const written = THRESHOLD_OVERRIDE_KEYS.filter((key) => config?.[key] !== undefined);

      expect(written, mode).toEqual(expectedKeys[mode]);
    }
  });

  it("maps autoCompactEnabled false to enabled false", () => {
    expect(resolveCompactPolicyConfig({ ...ALL_DEFAULTS, autoCompactEnabled: false })).toEqual({
      enabled: false,
    });
  });

  it("maps the microcompact fields only while microcompact is enabled", () => {
    const enabled = resolveCompactPolicyConfig({
      ...ALL_DEFAULTS,
      microcompactEnabled: true,
      microcompactKeepRecentToolResults: 3,
      microcompactThresholdRatio: 0.65,
    });

    expect(enabled).toEqual({
      microcompact: { enabled: true, keepRecentToolResults: 3, thresholdRatio: 0.65 },
    });
    // 比例缺省时不写这个键，运行时按 0.9。
    expect(resolveCompactPolicyConfig({ ...ALL_DEFAULTS, microcompactEnabled: true })).toEqual({
      microcompact: { enabled: true, keepRecentToolResults: 5 },
    });
    expect(resolveCompactPolicyConfig({ microcompactEnabled: true })).toEqual({
      microcompact: { enabled: true },
    });
    // 微压缩关闭时，比例与保留条数不进配置。
    expect(
      resolveCompactPolicyConfig({
        ...ALL_DEFAULTS,
        microcompactKeepRecentToolResults: 3,
        microcompactThresholdRatio: 0.65,
      }),
    ).toBeUndefined();
  });

  it("maps the archive switch only when it is off", () => {
    expect(
      resolveCompactPolicyConfig({ ...ALL_DEFAULTS, archiveTranscriptOnCompact: false }),
    ).toEqual({
      archiveTranscript: false,
    });
    expect(
      resolveCompactPolicyConfig({ ...ALL_DEFAULTS, archiveTranscriptOnCompact: true }),
    ).toBeUndefined();
  });

  it("trims custom instructions and drops them when only whitespace is left", () => {
    const settings = { ...ALL_DEFAULTS, customCompactInstructions: "  保留已验证的接口签名\n" };

    expect(resolveCompactPolicyConfig(settings)).toEqual({
      customInstructions: "保留已验证的接口签名",
    });
    expect(
      resolveCompactPolicyConfig({ ...settings, customCompactInstructions: " \n\t " }),
    ).toBeUndefined();
  });

  it("maps every non-default field of a combined block", () => {
    expect(
      resolveCompactPolicyConfig({
        autoCompactEnabled: false,
        autoCompactThresholdMode: "percent",
        autoCompactThresholdPercent: 60,
        microcompactEnabled: true,
        microcompactKeepRecentToolResults: 3,
        microcompactThresholdRatio: 0.7,
        archiveTranscriptOnCompact: false,
        customCompactInstructions: "保留接口签名",
      }),
    ).toEqual({
      enabled: false,
      thresholdPercentOverride: 60,
      microcompact: { enabled: true, keepRecentToolResults: 3, thresholdRatio: 0.7 },
      archiveTranscript: false,
      customInstructions: "保留接口签名",
    });
  });

  it("gives two sessions with different settings their own config and threshold", () => {
    const byPercent = withMode("percent", {
      autoCompactThresholdPercent: 60,
      customCompactInstructions: "只给会话 A",
    });
    const byTokens = withMode("tokens", {
      autoCompactThresholdTokens: 50_000,
      archiveTranscriptOnCompact: false,
    });

    expect(resolveCompactPolicyConfig(byPercent)).toEqual({
      thresholdPercentOverride: 60,
      customInstructions: "只给会话 A",
    });
    expect(resolveCompactPolicyConfig(byTokens)).toEqual({
      thresholdTokensOverride: 50_000,
      archiveTranscript: false,
    });
    // 会话 A 按百分比、会话 B 按固定 token，各自生效，互不串用。
    expect(effectiveThreshold(byPercent)).toBe(Math.floor((BASE_THRESHOLD * 60) / 100));
    expect(effectiveThreshold(byTokens)).toBe(Math.min(BASE_THRESHOLD, 50_000));
    expect(effectiveThreshold(byPercent)).not.toBe(effectiveThreshold(byTokens));
    // 每次映射都是新对象：改一个会话的配置不会影响另一个。
    expect(resolveCompactPolicyConfig(byPercent)).not.toBe(resolveCompactPolicyConfig(byPercent));
  });
});
