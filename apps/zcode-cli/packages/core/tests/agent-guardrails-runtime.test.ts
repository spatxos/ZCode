/**
 * 护栏在 Runtime 装配层的接线（apps/zcode-cli/docs/design/v2/agent-guardrails.md 4.1、第 5 节）。
 *
 * 规则、水位、executor 落点各有自己的测试；这里只钉「会话对象跟着 Runtime 走」：
 *   1. 配置缺省或五个开关全关时不创建会话对象，Runtime 自己的 executor 行为与旧版一致；
 *   2. 开关打开时会话对象随 Runtime 创建，Runtime 自己的 executor 接的就是它；
 *   3. token 水位每次调用现读该 Runtime 的消息历史，最近一条带 usage 的 assistant 变了读数就变；
 *   4. beginShutdown 释放会话对象：提醒静默，硬护栏照常生效；
 *   5. 两个 Runtime 各建各的会话对象，读各自的 token，互不串台。
 *
 * 执行端口是假的：被放行的调用以「走到了端口」为准，不在磁盘上真的执行任何命令。
 */

import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CoreErrorType,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type ExecutionPort,
  type TokenUsageInfo,
} from "@zcode/contracts";
import { DEFAULT_AGENT_GUARDRAILS, type AgentGuardrailsSettings } from "@zcode/shared";
import type { AgentRuntime } from "../src/runtime.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import type {
  AgentGuardrailAdmission,
  AgentGuardrailSession,
} from "../src/tool/guardrails/session.js";
import type { ToolExecutionResult } from "../src/tool/types.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";

const PURE_SEARCH = 'cd "D:/Github/ZCode" && rg -l -i "foo|bar" | head -30';
/** 带落盘副作用的命令：不在只读搜读名单里，两条硬护栏都不拦，可以一路走到执行端口。 */
const WRITE = { command: "echo hi > out.txt" };

interface RuntimeHarness {
  runtime: AgentRuntime;
  internal: AgentRuntimeInternal;
  /** Runtime 自己的 executor 落到的执行端口；被护栏拦下的调用不该走到这里。 */
  run: ReturnType<typeof vi.fn<ExecutionPort["run"]>>;
  call(name: string, input: Record<string, unknown>, label: string): Promise<ToolExecutionResult>;
}

const runtimes: AgentRuntime[] = [];

function createHarness(label: string, agentGuardrails?: AgentGuardrailsSettings): RuntimeHarness {
  const run = vi.fn<ExecutionPort["run"]>(async () => ({
    status: "completed" as const,
    exitCode: 0,
    stdout: { text: "hi\n", bytes: 3, truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    startedAt: new Date(0),
    completedAt: new Date(1),
  }));
  const runtime = createTestAgentRuntime(
    createSessionId(label),
    {
      mode: "yolo",
      // Bash 工具要求会话工作目录是绝对路径，否则在走到执行端口之前就报配置错误。
      workingDirectory: tmpdir(),
      compact: { enabled: false },
      titleGeneration: { enabled: false },
      ...(agentGuardrails ? { agentGuardrails } : {}),
    },
    { eventStore: createTestSessionEventStore(), executionPort: { run } },
  );
  runtimes.push(runtime);
  const traceContext = createRootTraceContext({
    sessionId: createSessionId(label),
    turnId: createTurnId(label),
  });
  return {
    runtime,
    internal: runtime as unknown as AgentRuntimeInternal,
    run,
    call: async (name, input, callLabel) => {
      const result = await (runtime as unknown as AgentRuntimeInternal).executor.execute(
        { id: createToolCallId(callLabel), name, input },
        { traceContext },
      );
      // 结算点包住的是整条调用的结果，handler 失败时提醒同样送达；这里要求调用真的成功执行，
      // 免得用例只因失败路径也结算而通过。
      expect(result.success, JSON.stringify(result.error)).toBe(true);
      return result;
    },
  };
}

/** 一条已提交 assistant 的 provider usage；护栏取 input + output 作为当前窗口的上下文量。 */
function usage(input: number): TokenUsageInfo {
  return { input, output: 500, reasoning: 0, cache: { read: 0, write: 0 } };
}

function emptyResult(): ToolExecutionResult {
  return {
    toolCallId: createToolCallId("settled"),
    toolName: "Read",
    success: true,
    output: null,
    durationMs: 0,
    startedAt: new Date(0),
    completedAt: new Date(0),
  };
}

/** 直接向会话对象准入一次调用并结算，返回模型可见附加上下文（没有提醒时为 undefined）。 */
function settledContexts(admission: AgentGuardrailAdmission): string[] | undefined {
  if (admission.kind !== "admitted") {
    throw new Error(`expected the call to be admitted, got ${admission.kind}`);
  }
  return admission.settle(emptyResult()).hookAdditionalContexts;
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.beginShutdown();
});

describe("agent guardrails on the runtime", () => {
  it("creates no guardrail session unless a switch is on", async () => {
    const configs: Array<[string, AgentGuardrailsSettings | undefined]> = [
      ["runtime-without-config", undefined],
      ["runtime-all-off", DEFAULT_AGENT_GUARDRAILS],
    ];

    for (const [label, config] of configs) {
      const harness = createHarness(label, config);

      expect(harness.internal.agentGuardrail).toBeUndefined();

      // 没有会话对象就没有判定：纯搜读命令照常执行。
      await harness.call("Bash", { command: PURE_SEARCH }, "inert");
      expect(harness.run).toHaveBeenCalledTimes(1);
    }
  });

  it("wires the runtime's own executor to the session it created", async () => {
    const blocked = createHarness("runtime-block-search", {
      ...DEFAULT_AGENT_GUARDRAILS,
      blockChatterShellSearch: true,
    });

    const result = await blocked.internal.executor.execute(
      { id: createToolCallId("blocked-search"), name: "Bash", input: { command: PURE_SEARCH } },
      { traceContext: blocked.internal.rootTraceContext },
    );

    expect(result.error).toMatchObject({
      type: CoreErrorType.PermissionDenied,
      message: expect.stringContaining(
        "Blocked by the session guardrail (blockChatterShellSearch)",
      ),
    });
    expect(blocked.run).not.toHaveBeenCalled();

    const reminding = createHarness("runtime-reminders", {
      ...DEFAULT_AGENT_GUARDRAILS,
      totalToolCallsWarning: { enabled: true, thresholds: [2] },
    });

    expect((await reminding.call("Bash", WRITE, "first")).hookAdditionalContexts ?? []).toEqual([]);
    expect((await reminding.call("Bash", WRITE, "second")).hookAdditionalContexts).toEqual([
      expect.stringContaining("2 tool calls (threshold 2)"),
    ]);
    expect((await reminding.call("Bash", WRITE, "third")).hookAdditionalContexts ?? []).toEqual([]);
    expect(reminding.run).toHaveBeenCalledTimes(3);
  });

  it("reads the context-token watermark from the runtime's own message history", async () => {
    const harness = createHarness("runtime-tokens", {
      ...DEFAULT_AGENT_GUARDRAILS,
      contextTokensWarning: { enabled: true, softThreshold: 100_000, hardThreshold: 280_000 },
    });

    // 还没有带 usage 的 assistant：读数为 0，本次不观测。
    expect(
      (await harness.call("Bash", WRITE, "before-usage")).hookAdditionalContexts ?? [],
    ).toEqual([]);

    harness.internal.messageHistory.addAssistant("done", [], [], undefined, usage(120_000));

    expect((await harness.call("Bash", WRITE, "after-usage")).hookAdditionalContexts).toEqual([
      expect.stringContaining("about 120500 tokens (soft threshold 100000)"),
    ]);
    expect(harness.run).toHaveBeenCalledTimes(2);
  });

  it("disposes the session on shutdown: reminders stop, hard guardrails stay", async () => {
    const harness = createHarness("runtime-shutdown", {
      ...DEFAULT_AGENT_GUARDRAILS,
      blockSubagents: true,
      totalToolCallsWarning: { enabled: true, thresholds: [1, 2, 3] },
    });

    expect((await harness.call("Bash", WRITE, "first")).hookAdditionalContexts).toEqual([
      expect.stringContaining("1 tool calls (threshold 1)"),
    ]);
    expect((await harness.call("Bash", WRITE, "second")).hookAdditionalContexts).toEqual([
      expect.stringContaining("2 tool calls (threshold 2)"),
    ]);
    expect(harness.run).toHaveBeenCalledTimes(2);

    harness.runtime.beginShutdown();
    const session: AgentGuardrailSession | undefined = harness.internal.agentGuardrail;
    if (!session) throw new Error("expected the runtime to own a guardrail session");

    // 第 3 档还没提醒过；会话对象已随 Runtime 释放，计数不再推进，提醒不再送达。
    expect(settledContexts(session.admit("Bash", WRITE))).toBeUndefined();
    expect(settledContexts(session.admit("Bash", WRITE))).toBeUndefined();
    expect(session.admit("Agent", {})).toMatchObject({
      kind: "blocked",
      guardrail: "blockSubagents",
    });
  });

  it("keeps two runtimes' token readings apart", async () => {
    const early = createHarness("runtime-early", {
      ...DEFAULT_AGENT_GUARDRAILS,
      contextTokensWarning: { enabled: true, softThreshold: 100_000, hardThreshold: 200_000 },
    });
    const late = createHarness("runtime-late", {
      ...DEFAULT_AGENT_GUARDRAILS,
      contextTokensWarning: { enabled: true, softThreshold: 200_000, hardThreshold: 280_000 },
    });
    early.internal.messageHistory.addAssistant("done", [], [], undefined, usage(150_000));
    late.internal.messageHistory.addAssistant("done", [], [], undefined, usage(90_000));

    // 读数 150500 越过软档 100000 的 Runtime 收到提醒；另一个 Runtime 读数 90500，低于它的软档 200000。
    expect((await early.call("Bash", WRITE, "early")).hookAdditionalContexts).toEqual([
      expect.stringContaining("about 150500 tokens (soft threshold 100000)"),
    ]);
    expect((await late.call("Bash", WRITE, "late")).hookAdditionalContexts ?? []).toEqual([]);
    expect(early.run).toHaveBeenCalledTimes(1);
    expect(late.run).toHaveBeenCalledTimes(1);
  });
});
