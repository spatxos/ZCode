import { describe, expect, it } from "vitest";
import {
  getAutoCompactThreshold,
  getEffectiveContextWindowSize,
  shouldAutoCompact,
  type AutoCompactPolicyConfig,
} from "../src/compact/index.js";

// 200K 窗口、输出上限 32K：预留 21K、缓冲 13K，基础阈值 166_000。
const BASE_CONFIG: AutoCompactPolicyConfig = { contextWindow: 200_000, maxOutputTokens: 32_000 };
const BASE_THRESHOLD = 166_000;

/** 历史条数由调用方判定，这里只看阈值：结论只取决于 token 数和配置。 */
function decide(config: AutoCompactPolicyConfig, tokenCount: number) {
  return shouldAutoCompact({
    config,
    hasEnoughHistory: true,
    messages: [],
    tokenOverride: { source: "provider_usage", tokenCount },
  });
}

describe("auto compact threshold overrides", () => {
  it("keeps the base threshold when no override is configured", () => {
    expect(getAutoCompactThreshold({})).toBe(BASE_THRESHOLD);
    expect(getAutoCompactThreshold(BASE_CONFIG)).toBe(BASE_THRESHOLD);
    expect(
      getAutoCompactThreshold({
        ...BASE_CONFIG,
        thresholdPercentOverride: undefined,
        thresholdTokensOverride: undefined,
      }),
    ).toBe(BASE_THRESHOLD);
  });

  it.each([
    { percent: 30, threshold: 49_800 },
    { percent: 85, threshold: 141_100 },
    { percent: 100, threshold: 166_000 },
  ])("scales the base threshold by thresholdPercentOverride $percent", ({ percent, threshold }) => {
    expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdPercentOverride: percent })).toBe(
      threshold,
    );
  });

  it("rounds a percent threshold down", () => {
    // 窗口 200_001 时基础阈值是 166_001，85% 是 141_100.85。
    expect(
      getAutoCompactThreshold({
        contextWindow: 200_001,
        maxOutputTokens: 32_000,
        thresholdPercentOverride: 85,
      }),
    ).toBe(141_100);
  });

  it.each([29, 101, 0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "treats thresholdPercentOverride %s as not configured",
    (percent) => {
      expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdPercentOverride: percent })).toBe(
        BASE_THRESHOLD,
      );
    },
  );

  it.each([
    { threshold: 16_000, tokens: 16_000 },
    { threshold: 140_000, tokens: 140_000 },
  ])("uses thresholdTokensOverride $tokens as the threshold", ({ threshold, tokens }) => {
    expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdTokensOverride: tokens })).toBe(
      threshold,
    );
  });

  it("never raises the threshold above the base threshold", () => {
    expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdTokensOverride: 999_999 })).toBe(
      BASE_THRESHOLD,
    );
    expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdTokensOverride: 1_000_000 })).toBe(
      BASE_THRESHOLD,
    );
  });

  it.each([15_999, 0, -16_000, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY])(
    "treats thresholdTokensOverride %s as not configured",
    (tokens) => {
      expect(getAutoCompactThreshold({ ...BASE_CONFIG, thresholdTokensOverride: tokens })).toBe(
        BASE_THRESHOLD,
      );
    },
  );

  it("takes the smaller of the two overrides", () => {
    // 85% 是 141_100，固定阈值 140_000 更小。
    expect(
      getAutoCompactThreshold({
        ...BASE_CONFIG,
        thresholdPercentOverride: 85,
        thresholdTokensOverride: 140_000,
      }),
    ).toBe(140_000);
    // 50% 是 83_000，比固定阈值小。
    expect(
      getAutoCompactThreshold({
        ...BASE_CONFIG,
        thresholdPercentOverride: 50,
        thresholdTokensOverride: 140_000,
      }),
    ).toBe(83_000);
  });

  it("keeps the valid override when the other one is out of range", () => {
    expect(
      getAutoCompactThreshold({
        ...BASE_CONFIG,
        thresholdPercentOverride: 29,
        thresholdTokensOverride: 140_000,
      }),
    ).toBe(140_000);
    expect(
      getAutoCompactThreshold({
        ...BASE_CONFIG,
        thresholdPercentOverride: 85,
        thresholdTokensOverride: 15_999,
      }),
    ).toBe(141_100);
  });

  it.each([
    // 窗口扣掉输出上限后不足 13K 缓冲，基础阈值是 0，覆盖项也抬不上去。
    {
      contextWindow: 32_000,
      maxOutputTokens: 32_000,
      percent: 100,
      threshold: 0,
      tokens: 1_000_000,
    },
    { contextWindow: 20_000, maxOutputTokens: 32_000, percent: 30, threshold: 0, tokens: 16_000 },
    {
      contextWindow: 128_000,
      maxOutputTokens: 64_000,
      percent: 100,
      threshold: 94_000,
      tokens: undefined,
    },
    {
      contextWindow: 128_000,
      maxOutputTokens: 64_000,
      percent: undefined,
      threshold: 94_000,
      tokens: 1_000_000,
    },
    {
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      percent: 100,
      threshold: 907_000,
      tokens: 1_000_000,
    },
  ])("keeps the threshold at $threshold for a $contextWindow window", (row) => {
    const config: AutoCompactPolicyConfig = {
      contextWindow: row.contextWindow,
      maxOutputTokens: row.maxOutputTokens,
      thresholdPercentOverride: row.percent,
      thresholdTokensOverride: row.tokens,
    };

    expect(getAutoCompactThreshold(config)).toBe(row.threshold);
    expect(getAutoCompactThreshold(config)).toBeLessThanOrEqual(
      getEffectiveContextWindowSize(config),
    );
  });

  it.each([
    { label: "no override", overrides: {}, percent: 100 },
    { label: "percent 85", overrides: { thresholdPercentOverride: 85 }, percent: 85 },
    { label: "percent 30", overrides: { thresholdPercentOverride: 30 }, percent: 30 },
    { label: "percent 100", overrides: { thresholdPercentOverride: 100 }, percent: 100 },
    { label: "140K tokens", overrides: { thresholdTokensOverride: 140_000 }, percent: 84 },
    { label: "16K tokens", overrides: { thresholdTokensOverride: 16_000 }, percent: 10 },
    {
      label: "999_999 tokens (capped)",
      overrides: { thresholdTokensOverride: 999_999 },
      percent: 100,
    },
    {
      label: "percent 85 with 140K tokens",
      overrides: { thresholdPercentOverride: 85, thresholdTokensOverride: 140_000 },
      percent: 84,
    },
    {
      label: "percent 50 with 140K tokens",
      overrides: { thresholdPercentOverride: 50, thresholdTokensOverride: 140_000 },
      percent: 50,
    },
    {
      label: "percent 29 (out of range)",
      overrides: { thresholdPercentOverride: 29 },
      percent: 100,
    },
    {
      label: "15_999 tokens (out of range)",
      overrides: { thresholdTokensOverride: 15_999 },
      percent: 100,
    },
  ] satisfies ReadonlyArray<{
    label: string;
    overrides: Partial<AutoCompactPolicyConfig>;
    percent: number;
  }>)("reports thresholdPercent $percent with $label", ({ overrides, percent }) => {
    const config = { ...BASE_CONFIG, ...overrides };
    const decision = decide(config, 0);

    expect(decision.thresholdPercent).toBe(percent);
    expect(decision.threshold).toBe(getAutoCompactThreshold(config));
  });

  it.each([
    { label: "percent 85", overrides: { thresholdPercentOverride: 85 }, threshold: 141_100 },
    { label: "140K tokens", overrides: { thresholdTokensOverride: 140_000 }, threshold: 140_000 },
  ] satisfies ReadonlyArray<{
    label: string;
    overrides: Partial<AutoCompactPolicyConfig>;
    threshold: number;
  }>)(
    "compacts once the token count reaches the overridden threshold ($label)",
    ({ overrides, threshold }) => {
      const config = { ...BASE_CONFIG, ...overrides };

      expect(decide(config, threshold - 1)).toMatchObject({
        reason: "below_threshold",
        shouldCompact: false,
        threshold,
      });
      expect(decide(config, threshold)).toMatchObject({
        reason: "above_threshold",
        shouldCompact: true,
        threshold,
      });
    },
  );

  it("reports 100 percent when the base threshold is zero", () => {
    expect(
      decide({ contextWindow: 20_000, maxOutputTokens: 32_000, thresholdPercentOverride: 50 }, 0),
    ).toMatchObject({ threshold: 0, thresholdPercent: 100 });
  });

  it("resolves each configuration independently of the others", () => {
    const percent30 = Object.freeze({ ...BASE_CONFIG, thresholdPercentOverride: 30 });
    const percent85 = Object.freeze({ ...BASE_CONFIG, thresholdPercentOverride: 85 });
    const tokens120k = Object.freeze({ ...BASE_CONFIG, thresholdTokensOverride: 120_000 });

    // 同样的 token 数：10 万时只有 30% 阈值（49_800）要压缩；13 万时 120K 阈值也要压缩，
    // 85% 阈值（141_100）始终不压缩。交替求值，每次的结论只取决于它自己的配置。
    expect(
      [percent30, tokens120k, percent85, percent30, percent85, tokens120k].map((config) => {
        const decision = decide(config, 100_000);
        return [
          decision.threshold,
          decision.thresholdPercent,
          decision.shouldCompact,
          decide(config, 130_000).shouldCompact,
        ];
      }),
    ).toEqual([
      [49_800, 30, true, true],
      [120_000, 72, false, true],
      [141_100, 85, false, false],
      [49_800, 30, true, true],
      [141_100, 85, false, false],
      [120_000, 72, false, true],
    ]);
  });
});
