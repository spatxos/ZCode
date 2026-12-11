/**
 * 会话水位提醒（apps/zcode-cli/docs/design/v2/agent-guardrails.md 第 4 节）。
 *
 * 推进逻辑是纯 reducer，会话对象只包一层计数与生命周期：
 *   1. 每档每会话提醒一次；连续 Bash 的档位随「调用非 Bash 工具」清零重计，累计档不清；
 *   2. token 水位软、硬各提醒一次，一次读数直接越过硬档时只发硬提醒；
 *   3. 提醒经本次调用的结算函数追加到结果，排在已有 Hook 上下文之后；销毁后不再提醒；
 *   4. 两个会话对象各记各的：阈值与 token 读数都不同时，谁在第几次收到哪条提醒互不影响。
 */

import { describe, expect, it } from "vitest";
import { createToolCallId } from "@zcode/contracts";
import { DEFAULT_AGENT_GUARDRAILS, type AgentGuardrailsSettings } from "@zcode/shared";
import type {
  AgentGuardrailAdmission,
  AgentGuardrailSessionPorts,
} from "../src/tool/guardrails/session.js";
import {
  createAgentGuardrailSession,
  createAgentGuardrailSessionIfEnabled,
} from "../src/tool/guardrails/session.js";
import type { AgentGuardrailWatermarkState } from "../src/tool/guardrails/watermarks.js";
import {
  advanceAgentGuardrailWatermarks,
  createAgentGuardrailWatermarkState,
} from "../src/tool/guardrails/watermarks.js";
import type { ToolExecutionResult } from "../src/tool/types.js";

interface WatermarkOverrides {
  consecutive?: number[];
  total?: number[];
  tokens?: { soft: number; hard: number };
}

/** 没给出的水位保持关闭，给出的按给定阈值开启。 */
function guardrails(overrides: WatermarkOverrides = {}): AgentGuardrailsSettings {
  return {
    ...DEFAULT_AGENT_GUARDRAILS,
    consecutiveBashWarning: {
      enabled: overrides.consecutive !== undefined,
      thresholds:
        overrides.consecutive ?? DEFAULT_AGENT_GUARDRAILS.consecutiveBashWarning.thresholds,
    },
    totalToolCallsWarning: {
      enabled: overrides.total !== undefined,
      thresholds: overrides.total ?? DEFAULT_AGENT_GUARDRAILS.totalToolCallsWarning.thresholds,
    },
    contextTokensWarning: {
      enabled: overrides.tokens !== undefined,
      softThreshold:
        overrides.tokens?.soft ?? DEFAULT_AGENT_GUARDRAILS.contextTokensWarning.softThreshold,
      hardThreshold:
        overrides.tokens?.hard ?? DEFAULT_AGENT_GUARDRAILS.contextTokensWarning.hardThreshold,
    },
  };
}

function advance(
  state: AgentGuardrailWatermarkState,
  config: AgentGuardrailsSettings,
  toolName: string,
  contextTokens = 0,
) {
  return advanceAgentGuardrailWatermarks({ state, config, toolName, contextTokens });
}

function emptyResult(hookAdditionalContexts?: string[]): ToolExecutionResult {
  return {
    toolCallId: createToolCallId("settled"),
    toolName: "Read",
    success: true,
    output: null,
    ...(hookAdditionalContexts ? { hookAdditionalContexts } : {}),
    durationMs: 0,
    startedAt: new Date(0),
    completedAt: new Date(0),
  };
}

function admitted(admission: AgentGuardrailAdmission) {
  if (admission.kind !== "admitted") {
    throw new Error(`expected the call to be admitted, got ${admission.kind}`);
  }
  return admission;
}

/** 一次已准入调用的全部模型可见附加上下文（提醒为空时结果原样返回，所以是 undefined）。 */
function settledContexts(admission: AgentGuardrailAdmission): string[] | undefined {
  return admitted(admission).settle(emptyResult()).hookAdditionalContexts;
}

describe("advanceAgentGuardrailWatermarks", () => {
  it("reminds once per tier on the default consecutive-Bash thresholds", () => {
    const config = guardrails({ consecutive: [6, 12, 20] });
    let state = createAgentGuardrailWatermarkState();
    const remindedAt: number[] = [];
    const reminders: string[] = [];

    for (let call = 1; call <= 25; call += 1) {
      const next = advance(state, config, "Bash");
      if (next.reminders.length > 0) remindedAt.push(call);
      reminders.push(...next.reminders);
      state = next.state;
    }

    expect(remindedAt).toEqual([6, 12, 20]);
    expect(reminders).toHaveLength(3);
    expect(reminders[0]).toContain("6 Bash calls in a row (threshold 6)");
    expect(reminders[2]).toContain("20 Bash calls in a row (threshold 20)");
  });

  it("resets the consecutive run on a non-Bash call but never the session total", () => {
    const config = guardrails({ consecutive: [3], total: [4] });
    let state = createAgentGuardrailWatermarkState();
    for (let call = 0; call < 3; call += 1) state = advance(state, config, "Bash").state;
    expect(state.consecutiveBashReminded).toEqual([3]);

    const read = advance(state, config, "Read");

    expect(read.reminders).toHaveLength(1);
    expect(read.reminders[0]).toContain("4 tool calls (threshold 4)");
    expect(read.state.consecutiveBash).toBe(0);
    expect(read.state.consecutiveBashReminded).toEqual([]);

    // 连续档随清零重计：又是 3 次连续 Bash 就再提醒一次；累计档已经提醒过，不再重复。
    const reminders: string[] = [];
    state = read.state;
    for (let call = 0; call < 3; call += 1) {
      const next = advance(state, config, "Bash");
      reminders.push(...next.reminders);
      state = next.state;
    }

    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toContain("3 Bash calls in a row (threshold 3)");
    expect(state.totalToolCalls).toBe(7);
  });

  it("reminds once per session for each total-tool-call tier, whatever the tool", () => {
    const config = guardrails({ total: [3, 5] });
    let state = createAgentGuardrailWatermarkState();
    const remindedAt: number[] = [];
    const tools = ["Read", "Bash", "Grep", "Edit", "Write", "Read"];

    for (const [index, toolName] of tools.entries()) {
      const next = advance(state, config, toolName);
      if (next.reminders.length > 0) remindedAt.push(index + 1);
      state = next.state;
    }

    expect(remindedAt).toEqual([3, 5]);
  });

  it("stacks the reminders of one call in a stable order", () => {
    const config = guardrails({ consecutive: [3], total: [3], tokens: { soft: 100, hard: 200 } });
    let state = createAgentGuardrailWatermarkState();
    state = advance(state, config, "Bash", 50).state;
    state = advance(state, config, "Bash", 50).state;

    const third = advance(state, config, "Bash", 250);

    expect(third.reminders).toHaveLength(3);
    expect(third.reminders[0]).toContain("3 Bash calls in a row");
    expect(third.reminders[1]).toContain("3 tool calls");
    expect(third.reminders[2]).toContain("hard threshold 200");
  });

  it("observes the context-token watermark only when a reading exists, once per tier", () => {
    const config = guardrails({ tokens: { soft: 100_000, hard: 150_000 } });
    let state = createAgentGuardrailWatermarkState();

    // 尚无已提交 usage（读数为 0）时本次不观测。
    state = advance(state, config, "Read", 0).state;
    state = advance(state, config, "Read", 99_999).state;
    expect(state.contextTokensSoftReminded).toBe(false);

    const soft = advance(state, config, "Read", 120_000);

    expect(soft.reminders).toHaveLength(1);
    expect(soft.reminders[0]).toContain("about 120000 tokens (soft threshold 100000)");
    state = soft.state;
    expect(advance(state, config, "Read", 140_000).reminders).toEqual([]);

    const hard = advance(state, config, "Read", 150_000);

    expect(hard.reminders).toHaveLength(1);
    expect(hard.reminders[0]).toContain("(hard threshold 150000)");
    state = hard.state;
    expect(advance(state, config, "Read", 400_000).reminders).toEqual([]);
  });

  it("sends only the hard reminder when a reading jumps past both tiers", () => {
    const config = guardrails({ tokens: { soft: 100, hard: 200 } });

    const first = advance(createAgentGuardrailWatermarkState(), config, "Read", 500);

    expect(first.reminders).toHaveLength(1);
    expect(first.reminders[0]).toContain("hard threshold 200");
    expect(first.state.contextTokensSoftReminded).toBe(true);
    expect(first.state.contextTokensHardReminded).toBe(true);
  });

  it("does not mutate the state it was given", () => {
    const config = guardrails({ consecutive: [1], total: [1], tokens: { soft: 100, hard: 200 } });
    const state = createAgentGuardrailWatermarkState();
    const snapshot = structuredClone(state);

    advance(state, config, "Bash", 250);

    expect(state).toEqual(snapshot);
  });

  it("still counts but stays silent for watermarks that are switched off", () => {
    const config = guardrails();
    let state = createAgentGuardrailWatermarkState();
    const reminders: string[] = [];

    for (let call = 0; call < 30; call += 1) {
      const next = advance(state, config, "Bash", 900_000);
      reminders.push(...next.reminders);
      state = next.state;
    }

    expect(reminders).toEqual([]);
    expect(state.consecutiveBash).toBe(30);
    expect(state.totalToolCalls).toBe(30);
    expect(state.contextTokensSoftReminded).toBe(false);
    expect(state.contextTokensHardReminded).toBe(false);
  });

  it("marks every reminder as advice, never as a block", () => {
    const config = guardrails({ consecutive: [1], total: [1], tokens: { soft: 1, hard: 1 } });

    const first = advance(createAgentGuardrailWatermarkState(), config, "Bash", 5);

    expect(first.reminders).toHaveLength(3);
    for (const reminder of first.reminders) {
      expect(reminder).toContain("This is advice only; the call was not blocked.");
    }

    // 上面读数 5 直接越过硬档，只发硬档提醒，测不到软档文案；读数落在软、硬两档之间才轮到软档。
    const soft = advance(
      createAgentGuardrailWatermarkState(),
      guardrails({ tokens: { soft: 100, hard: 200 } }),
      "Read",
      150,
    );

    expect(soft.reminders).toHaveLength(1);
    expect(soft.reminders[0]).toContain("(soft threshold 100)");
    expect(soft.reminders[0]).toContain("This is advice only; the call was not blocked.");
  });
});

describe("createAgentGuardrailSession", () => {
  it("appends the reminder behind the hook contexts already on the result", () => {
    const session = createAgentGuardrailSession(guardrails({ total: [1] }), {});
    const admission = admitted(session.admit("Read", {}));

    const settled = admission.settle(emptyResult(["from PostToolUse hook"]));

    expect(settled.hookAdditionalContexts?.slice(0, -1)).toEqual(["from PostToolUse hook"]);
    expect(settled.hookAdditionalContexts?.at(-1)).toContain("1 tool calls (threshold 1)");
    // 结算一次即清：同一份提醒不会被重复追加。
    expect(admission.settle(emptyResult()).hookAdditionalContexts).toBeUndefined();
  });

  it("returns the very same result object when nothing is pending", () => {
    const session = createAgentGuardrailSession(guardrails({ total: [5] }), {});
    const admission = admitted(session.admit("Read", {}));
    const result = emptyResult(["from PostToolUse hook"]);

    expect(admission.settle(result)).toBe(result);
  });

  it("stops reminding after dispose while hard guardrails stay in force", () => {
    const session = createAgentGuardrailSession(
      { ...guardrails({ total: [1] }), blockSubagents: true },
      {},
    );
    const pending = admitted(session.admit("Read", {}));
    session.dispose();

    // 销毁前已产生、尚未结算的提醒不再送达；销毁后准入的调用不再计数。
    expect(pending.settle(emptyResult()).hookAdditionalContexts).toBeUndefined();
    expect(settledContexts(session.admit("Read", {}))).toBeUndefined();
    expect(settledContexts(session.admit("Read", {}))).toBeUndefined();

    // 硬护栏是纯判定，不依赖这份状态，照常生效。
    expect(session.admit("Agent", {})).toMatchObject({
      kind: "blocked",
      guardrail: "blockSubagents",
    });
  });

  it("keeps two sessions' counters and token readings apart", () => {
    const ports = (contextTokens: number): AgentGuardrailSessionPorts => ({
      getContextTokens: () => contextTokens,
    });
    const quick = createAgentGuardrailSession(
      guardrails({ consecutive: [2], tokens: { soft: 1_000, hard: 2_000 } }),
      ports(900),
    );
    const slow = createAgentGuardrailSession(
      guardrails({ consecutive: [4], tokens: { soft: 5_000, hard: 9_000 } }),
      ports(10_000),
    );

    // 会话 A：连续档 2 命中在第 2 次，token 读数 900 始终低于软档。
    expect(settledContexts(quick.admit("Bash", {}))).toBeUndefined();
    expect(settledContexts(quick.admit("Bash", {}))).toEqual([
      expect.stringContaining("2 Bash calls in a row (threshold 2)"),
    ]);
    expect(settledContexts(quick.admit("Bash", {}))).toBeUndefined();
    expect(settledContexts(quick.admit("Bash", {}))).toBeUndefined();

    // 会话 B：token 读数 10000 越过硬档 9000，第 1 次就提醒；连续档 4 命中在第 4 次。
    expect(settledContexts(slow.admit("Bash", {}))).toEqual([
      expect.stringContaining("about 10000 tokens (hard threshold 9000)"),
    ]);
    expect(settledContexts(slow.admit("Bash", {}))).toBeUndefined();
    expect(settledContexts(slow.admit("Bash", {}))).toBeUndefined();
    expect(settledContexts(slow.admit("Bash", {}))).toEqual([
      expect.stringContaining("4 Bash calls in a row (threshold 4)"),
    ]);
  });

  it("creates nothing unless one of the five switches is on", () => {
    expect(createAgentGuardrailSessionIfEnabled(undefined, {})).toBeUndefined();
    expect(createAgentGuardrailSessionIfEnabled(DEFAULT_AGENT_GUARDRAILS, {})).toBeUndefined();
    expect(createAgentGuardrailSessionIfEnabled(guardrails({ total: [1] }), {})).toBeDefined();
    expect(
      createAgentGuardrailSessionIfEnabled(
        { ...DEFAULT_AGENT_GUARDRAILS, blockSubagents: true },
        {},
      ),
    ).toBeDefined();
  });
});
