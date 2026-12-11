/**
 * 护栏在工具执行链上的落点（apps/zcode-cli/docs/design/v2/agent-guardrails.md 3.1、4.4、第 5 节）。
 *
 * 落点决定四件事，这里逐条钉住：
 *   1. 命中硬护栏时不跑 Hook、不问权限、不执行 handler，模型收到的是可恢复的 PermissionDenied；
 *   2. 没有注入护栏会话对象的 executor 行为不变——默认配置零侵入；
 *   3. 水位提醒在结算点追加到 hookAdditionalContexts 末尾，排在 Hook 上下文之后，未越过水位的结果原样返回；
 *   4. 被硬护栏拦下或没过入参校验的调用不计数；两个 executor 各接各的会话对象，计数与 token 读数互不串台。
 */

import { describe, expect, it, vi } from "vitest";
import {
  CoreErrorType,
  HookEventName,
  SessionEventType,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type ExecutionPort,
  type SessionEvent,
} from "@zcode/contracts";
import { DEFAULT_AGENT_GUARDRAILS, type AgentGuardrailsSettings } from "@zcode/shared";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { bashToolEntry } from "../src/tool/handlers/bash.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { HookRunner } from "../src/hooks/index.js";
import type { ToolEntry } from "../src/tool/types.js";
import { createAgentGuardrailSession } from "../src/tool/guardrails/session.js";

const PURE_SEARCH = 'cd "D:/Github/ZCode" && rg -l -i "foo|bar" | head -30';
const HOOK_CONTEXT = "from hook";

function probeEntry(name: string, overrides: Partial<ToolEntry> = {}): ToolEntry {
  return {
    capability: "Echo the execution input back",
    metadata: {
      name,
      description: "Probe for the agent guardrail admission point",
      readOnly: false,
      destructive: false,
      concurrentSafe: true,
      timeoutMs: 1_000,
      maxOutputBytes: 10_000,
      sideEffectScope: "workspace",
      riskLevel: "low",
      needsApproval: true,
    },
    handler: async (input) => ({ seen: input }),
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    permission: {
      permission: "agentGuardrailProbe",
      reason: "The probe asks so the gate can be observed",
      riskLevel: "low",
      sideEffectScope: "workspace",
      needsApproval: true,
      patternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resultBudget: { maxInlineBytes: 10_000, maxModelBytes: 10_000, strategy: "truncate" },
    timeout: { defaultMs: 1_000, maxMs: 1_000, allowCallOverride: false },
    cancellation: { supported: false, cleanup: "none", userVisibleMessage: "n/a" },
    trace: {
      required: true,
      propagateToAdapters: false,
      recordInput: "summary",
      recordOutput: "summary",
    },
    ...overrides,
  };
}

function guardrails(overrides: Partial<AgentGuardrailsSettings>): AgentGuardrailsSettings {
  return { ...DEFAULT_AGENT_GUARDRAILS, ...overrides };
}

interface HarnessOptions {
  entries?: ToolEntry[];
  config?: AgentGuardrailsSettings;
  mode?: "build" | "yolo";
  /** 模拟 Hook 追加的上下文，只在 PostToolUse 上给，用来确认提醒排在它之后。 */
  hookContext?: string;
  contextTokens?: number;
}

interface Harness {
  traceContext: ReturnType<typeof createRootTraceContext>;
  events: SessionEvent[];
  hookEvents: string[];
  permissionRequests: unknown[];
  /** 真实 Bash 工具的执行端口；被护栏拦下的调用不该走到这里。 */
  run: ReturnType<typeof vi.fn<ExecutionPort["run"]>>;
  call(name: string, input: Record<string, unknown>, label: string): Promise<ToolCallResult>;
}

type ToolCallResult = Awaited<ReturnType<ReturnType<typeof createToolExecutor>["execute"]>>;

function createHarness(options: HarnessOptions = {}): Harness {
  const label = "agent-guardrail-probe";
  const sessionId = createSessionId(label);
  const turnId = createTurnId(label);
  const traceContext = createRootTraceContext({ sessionId, turnId });
  const events: SessionEvent[] = [];
  const hookEvents: string[] = [];
  const permissionRequests: unknown[] = [];
  const run = vi.fn<ExecutionPort["run"]>(async () => {
    throw new Error("the execution port must not be reached by a blocked call");
  });

  const hookRunner: HookRunner = {
    async run(hookInput) {
      hookEvents.push(hookInput.hookEventName);
      return {
        additionalContexts:
          hookInput.hookEventName === HookEventName.PostToolUse && options.hookContext
            ? [options.hookContext]
            : [],
      };
    },
  };

  const registry = createToolRegistry();
  for (const entry of options.entries ?? [probeEntry("Probe")]) registry.register(entry);

  const contextTokens = options.contextTokens;
  const executor = createToolExecutor({
    emitEvent: async (event) => {
      events.push(event);
    },
    hookRunner,
    mode: options.mode ?? "build",
    permissionBroker: {
      async requestPermission(input) {
        permissionRequests.push(input);
        return { decision: "allow" as const, resolvedAt: new Date() };
      },
    },
    permissionService: new PermissionService(defaultPermissionConfig),
    executionPort: { run },
    registry,
    sessionId,
    turnId,
    traceContext,
    workingDirectory: "/probe/cwd",
    workspaceRoot: "/probe/cwd",
    ...(options.config
      ? {
          agentGuardrail: createAgentGuardrailSession(options.config, {
            hasTool: (toolName) => registry.has(toolName),
            getContextTokens: contextTokens === undefined ? undefined : () => contextTokens,
          }),
        }
      : {}),
  });

  return {
    traceContext,
    events,
    hookEvents,
    permissionRequests,
    run,
    call: (name, input, callLabel) =>
      executor.execute({ id: createToolCallId(callLabel), name, input }, { traceContext }),
  };
}

/** 一次成功调用的全部模型可见附加上下文（Hook 上下文 + 水位提醒）。 */
async function contextsOf(harness: Harness, label: string): Promise<string[]> {
  const result = await harness.call("Probe", {}, label);
  expect(result.success).toBe(true);
  return result.hookAdditionalContexts ?? [];
}

describe("hard guardrails on the tool execution chain", () => {
  it("blocks a pure-search Bash call before hooks, permission and execution", async () => {
    const harness = createHarness({
      entries: [bashToolEntry],
      config: guardrails({ blockChatterShellSearch: true }),
    });
    const toolCallId = createToolCallId("blocked-search");

    const result = await harness.call("Bash", { command: PURE_SEARCH }, "blocked-search");

    expect(result).toMatchObject({
      success: false,
      error: {
        type: CoreErrorType.PermissionDenied,
        message: expect.stringContaining(
          "Blocked by the session guardrail (blockChatterShellSearch)",
        ),
      },
    });
    expect(harness.run).not.toHaveBeenCalled();
    expect(harness.permissionRequests).toEqual([]);
    expect(harness.hookEvents).toEqual([]);
    expect(
      harness.events.filter((event) => event.type === SessionEventType.ToolCallError),
    ).toMatchObject([{ payload: { toolCallId, error: { type: CoreErrorType.PermissionDenied } } }]);
    expect(
      harness.events.some((event) => event.type === SessionEventType.PermissionRequested),
    ).toBe(false);
  });

  it("lets a Bash call with a real side effect through to execution", async () => {
    const harness = createHarness({
      entries: [bashToolEntry],
      config: guardrails({ blockChatterShellSearch: true }),
      mode: "yolo",
    });

    const result = await harness.call("Bash", { command: "echo hi > out.txt" }, "allowed-write");

    expect(harness.run).toHaveBeenCalledTimes(1);
    expect(harness.hookEvents).toContain(HookEventName.PreToolUse);
    expect(result.error?.message ?? "").not.toContain("session guardrail");
  });

  it("blocks the Agent tool by name without running it", async () => {
    const handler = vi.fn(async (input: unknown) => ({ seen: input }));
    const harness = createHarness({
      entries: [probeEntry("Agent", { handler })],
      config: guardrails({ blockSubagents: true }),
    });

    const result = await harness.call("Agent", { description: "scan the repo" }, "blocked-agent");

    expect(result).toMatchObject({
      success: false,
      error: {
        type: CoreErrorType.PermissionDenied,
        message: expect.stringContaining("Blocked by the session guardrail (blockSubagents)"),
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(harness.permissionRequests).toEqual([]);
    expect(harness.hookEvents).toEqual([]);
  });

  it("is inert when no guardrail session is injected", async () => {
    const harness = createHarness({ entries: [bashToolEntry], mode: "yolo" });

    const result = await harness.call("Bash", { command: PURE_SEARCH }, "inert");

    expect(harness.run).toHaveBeenCalledTimes(1);
    expect(result.error?.message ?? "").not.toContain("session guardrail");
    expect(harness.hookEvents).toContain(HookEventName.PreToolUse);
  });

  it("does not block anything when only a reminder is switched on", async () => {
    const harness = createHarness({
      entries: [bashToolEntry],
      config: guardrails({ totalToolCallsWarning: { enabled: true, thresholds: [60] } }),
      mode: "yolo",
    });

    await harness.call("Bash", { command: PURE_SEARCH }, "reminder-only");

    expect(harness.run).toHaveBeenCalledTimes(1);
  });
});

describe("watermark reminders on the tool execution chain", () => {
  it("appends the reminder after the hook contexts on the call that crosses the tier", async () => {
    const harness = createHarness({
      config: guardrails({ totalToolCallsWarning: { enabled: true, thresholds: [2] } }),
      hookContext: HOOK_CONTEXT,
    });

    expect(await contextsOf(harness, "first")).toEqual([
      "PostToolUse:Probe hook additional context: from hook",
    ]);
    const second = await contextsOf(harness, "second");
    expect(second.slice(0, -1)).toEqual(["PostToolUse:Probe hook additional context: from hook"]);
    expect(second.at(-1)).toContain("2 tool calls (threshold 2)");
    expect(await contextsOf(harness, "third")).toEqual([
      "PostToolUse:Probe hook additional context: from hook",
    ]);
  });

  it("does not count calls that a hard guardrail blocked", async () => {
    const harness = createHarness({
      entries: [probeEntry("Agent"), probeEntry("Probe")],
      config: guardrails({
        blockSubagents: true,
        totalToolCallsWarning: { enabled: true, thresholds: [2] },
      }),
    });

    const blocked = await harness.call("Agent", {}, "blocked-agent");
    expect(blocked.success).toBe(false);
    expect(blocked.hookAdditionalContexts).toBeUndefined();

    // 被拦下的那次不占名额：提醒落在第 2 次「真正执行」的调用上。
    expect(await contextsOf(harness, "first")).toEqual([]);
    expect((await contextsOf(harness, "second")).at(-1)).toContain("2 tool calls (threshold 2)");
  });

  it("does not count calls that fail input validation", async () => {
    const harness = createHarness({
      entries: [
        probeEntry("Invalid", {
          validateInput: () => ({
            result: false,
            errorCode: 400,
            message: "invalid before the guardrail",
          }),
        }),
        probeEntry("Probe"),
      ],
      config: guardrails({ totalToolCallsWarning: { enabled: true, thresholds: [1] } }),
    });

    const invalid = await harness.call("Invalid", {}, "invalid");

    expect(invalid.error?.message).toContain("invalid before the guardrail");
    expect(invalid.hookAdditionalContexts).toBeUndefined();
    expect((await contextsOf(harness, "first")).at(-1)).toContain("1 tool calls (threshold 1)");
  });

  it("keeps two executors' watermarks apart", async () => {
    const early = createHarness({
      config: guardrails({
        totalToolCallsWarning: { enabled: true, thresholds: [2] },
        contextTokensWarning: { enabled: true, softThreshold: 1_000, hardThreshold: 2_000 },
      }),
      contextTokens: 1_500,
    });
    const late = createHarness({
      config: guardrails({
        totalToolCallsWarning: { enabled: true, thresholds: [3] },
        contextTokensWarning: { enabled: true, softThreshold: 5_000, hardThreshold: 9_000 },
      }),
      contextTokens: 900,
    });

    // 第 1 次：只有 token 读数越过软档的会话收到提醒。
    expect(await contextsOf(early, "early-1")).toEqual([
      expect.stringContaining("soft threshold 1000"),
    ]);
    expect(await contextsOf(late, "late-1")).toEqual([]);

    // 第 2 次：累计档为 2 的会话收到提醒，阈值 3 的会话仍然安静。
    expect(await contextsOf(early, "early-2")).toEqual([
      expect.stringContaining("2 tool calls (threshold 2)"),
    ]);
    expect(await contextsOf(late, "late-2")).toEqual([]);

    // 第 3 次：阈值 3 的会话这才提醒；已提醒完两档的会话不再重复。
    expect(await contextsOf(early, "early-3")).toEqual([]);
    expect(await contextsOf(late, "late-3")).toEqual([
      expect.stringContaining("3 tool calls (threshold 3)"),
    ]);
  });
});
