import { describe, expect, it } from "vitest";
import {
  agentGuardrailsSettingsSchema,
  appSettingsPatchSchema,
  appSettingsSchema,
  DEFAULT_AGENT_GUARDRAILS,
  isAgentGuardrailsDisabled,
  zcodeSessionRuntimePreferencesResultSchema,
} from "@zcode/shared";

// Agent 执行硬护栏与水位提醒的配置契约（apps/zcode-cli/docs/design/v2/agent-guardrails.md 2.1–2.3）：
// 默认全部关闭，非法阈值整体拒绝，协议字段缺席即关闭。

const INVALID_THRESHOLDS: readonly [string, unknown][] = [
  ["empty", []],
  ["descending", [12, 6]],
  ["duplicated", [6, 6]],
  ["zero", [0, 6]],
  ["negative", [-1, 6]],
  ["fraction", [1.5, 6]],
  ["too many", [1, 2, 3, 4, 5, 6, 7, 8, 9]],
  ["string", "6, 12"],
  ["string items", ["6", "12"]],
];

const INVALID_CONTEXT_TOKENS: readonly [string, number, number][] = [
  ["hard below soft", 300_000, 280_000],
  ["equal", 200_000, 200_000],
  ["zero soft", 0, 280_000],
  ["negative hard", 200_000, -1],
  ["fraction soft", 100.5, 280_000],
];

describe("agentGuardrailsSettingsSchema", () => {
  it("fills defaults equal to the shipped default object", () => {
    expect(agentGuardrailsSettingsSchema.parse({})).toEqual(DEFAULT_AGENT_GUARDRAILS);
    expect(agentGuardrailsSettingsSchema.parse(DEFAULT_AGENT_GUARDRAILS)).toEqual(
      DEFAULT_AGENT_GUARDRAILS,
    );
  });

  it("returns a fresh copy per parse so a settings object cannot corrupt the shared defaults", () => {
    const first = agentGuardrailsSettingsSchema.parse({
      consecutiveBashWarning: { enabled: true },
    });
    const second = agentGuardrailsSettingsSchema.parse({
      totalToolCallsWarning: { enabled: true },
    });

    expect(first.consecutiveBashWarning.thresholds).not.toBe(
      DEFAULT_AGENT_GUARDRAILS.consecutiveBashWarning.thresholds,
    );
    expect(second.totalToolCallsWarning.thresholds).not.toBe(
      DEFAULT_AGENT_GUARDRAILS.totalToolCallsWarning.thresholds,
    );
  });

  it("treats a missing block and an all-off block as disabled", () => {
    expect(isAgentGuardrailsDisabled(undefined)).toBe(true);
    expect(isAgentGuardrailsDisabled(DEFAULT_AGENT_GUARDRAILS)).toBe(true);
    expect(isAgentGuardrailsDisabled(agentGuardrailsSettingsSchema.parse({}))).toBe(true);
  });

  it("reports enabled as soon as one of the five switches is on", () => {
    const patches: unknown[] = [
      { blockSubagents: true },
      { blockChatterShellSearch: true },
      { consecutiveBashWarning: { enabled: true } },
      { totalToolCallsWarning: { enabled: true } },
      { contextTokensWarning: { enabled: true } },
    ];

    for (const patch of patches) {
      expect(isAgentGuardrailsDisabled(agentGuardrailsSettingsSchema.parse(patch))).toBe(false);
    }
  });

  it.each(INVALID_THRESHOLDS)(
    "rejects invalid consecutive Bash thresholds: %s",
    (_label, thresholds) => {
      const result = agentGuardrailsSettingsSchema.safeParse({
        consecutiveBashWarning: { thresholds },
      });

      expect(result.success).toBe(false);
    },
  );

  it("applies the same threshold constraints to total tool calls", () => {
    const result = agentGuardrailsSettingsSchema.safeParse({
      totalToolCallsWarning: { thresholds: [120, 60] },
    });

    expect(result.success).toBe(false);
  });

  it.each(INVALID_CONTEXT_TOKENS)(
    "rejects invalid context token thresholds: %s",
    (_label, softThreshold, hardThreshold) => {
      const result = agentGuardrailsSettingsSchema.safeParse({
        contextTokensWarning: { softThreshold, hardThreshold },
      });

      expect(result.success).toBe(false);
    },
  );

  it("accepts custom thresholds that satisfy the constraints", () => {
    const parsed = agentGuardrailsSettingsSchema.parse({
      blockSubagents: true,
      consecutiveBashWarning: { enabled: true, thresholds: [3, 9] },
      totalToolCallsWarning: { thresholds: [40] },
      contextTokensWarning: { enabled: true, softThreshold: 150_000, hardThreshold: 220_000 },
    });

    expect(parsed.blockSubagents).toBe(true);
    expect(parsed.blockChatterShellSearch).toBe(false);
    expect(parsed.consecutiveBashWarning).toEqual({ enabled: true, thresholds: [3, 9] });
    expect(parsed.totalToolCallsWarning).toEqual({ enabled: false, thresholds: [40] });
    expect(parsed.contextTokensWarning).toEqual({
      enabled: true,
      softThreshold: 150_000,
      hardThreshold: 220_000,
    });
  });

  it("rejects unknown keys and non-boolean switches", () => {
    const invalid: unknown[] = [
      { blockSubagent: true },
      { blockSubagents: "true" },
      { blockChatterShellSearch: 1 },
      { consecutiveBashWarning: { enabled: true, extra: 1 } },
      { contextTokensWarning: { softThreshold: "200000", hardThreshold: 280_000 } },
      { totalToolCallsWarning: null },
    ];

    for (const patch of invalid) {
      expect(agentGuardrailsSettingsSchema.safeParse(patch).success).toBe(false);
    }
  });
});

describe("agentGuardrails on the runtime preferences response", () => {
  it("stays absent when the Host does not send it", () => {
    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
    });

    expect(parsed.agentGuardrails).toBeUndefined();
  });

  it("accepts a block the Host sends and validates it", () => {
    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
      agentGuardrails: { blockSubagents: true },
    });

    expect(parsed.agentGuardrails?.blockSubagents).toBe(true);
    expect(parsed.agentGuardrails?.consecutiveBashWarning.thresholds).toEqual([6, 12, 20]);

    const rejected = zcodeSessionRuntimePreferencesResultSchema.safeParse({
      nativeSearchEnhancementsEnabled: true,
      agentGuardrails: { blockSubagents: "yes" },
    });

    expect(rejected.success).toBe(false);
  });
});

describe("agentGuardrails on app settings", () => {
  it("fills an all-off block for settings saved before the field existed", () => {
    const parsed = appSettingsSchema.parse({});

    expect(parsed.agentGuardrails).toEqual(DEFAULT_AGENT_GUARDRAILS);
    // 每次解析返回独立副本，改写某个设置对象不会污染共享的默认值。
    expect(parsed.agentGuardrails).not.toBe(DEFAULT_AGENT_GUARDRAILS);
    expect(appSettingsSchema.parse({}).agentGuardrails).not.toBe(parsed.agentGuardrails);
  });

  it("round-trips a saved block and rejects an invalid one", () => {
    const saved = {
      blockSubagents: true,
      consecutiveBashWarning: { enabled: true, thresholds: [3, 9] },
    };

    expect(appSettingsSchema.parse({ agentGuardrails: saved }).agentGuardrails).toEqual(
      agentGuardrailsSettingsSchema.parse(saved),
    );
    expect(
      appSettingsSchema.safeParse({
        agentGuardrails: { contextTokensWarning: { softThreshold: 5, hardThreshold: 5 } },
      }).success,
    ).toBe(false);
  });

  it("lets a patch omit the block and validates it when present", () => {
    const omitted = appSettingsPatchSchema.safeParse({});

    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.data.agentGuardrails).toBeUndefined();
    expect(
      appSettingsPatchSchema.safeParse({ agentGuardrails: { blockChatterShellSearch: true } })
        .success,
    ).toBe(true);
    expect(
      appSettingsPatchSchema.safeParse({
        agentGuardrails: { blockChatterShellSearch: true, unknownKey: true },
      }).success,
    ).toBe(false);
  });
});
