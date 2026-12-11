import { describe, expect, it } from "vitest";
import {
  MicrocompactStrategy,
  MicrocompactTrigger,
  SessionEventType,
  createSessionId,
  type Logger,
  type MicrocompactBoundaryPayload,
  type ModelRequest,
  type ModelResult,
} from "@zcode/contracts";
import {
  buildDefaultMicrocompactThreshold,
  estimateMessageTokens,
  maybeLocalMicrocompactMessages,
  type AutoCompactPolicyConfig,
  type LocalMicrocompactMessage,
  type LocalMicrocompactPolicyConfig,
} from "../src/compact/index.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

// 全量阈值 166_000（200K 窗口的基础阈值）；149_400 是默认比例 0.9 推出的微压缩阈值。
const FULL_COMPACT_THRESHOLD = 166_000;
const DEFAULT_RATIO_THRESHOLD = 149_400;

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `read-${index}`);
}

/** 每组一次工具调用加一条结果；一次调用批量的结果算一组。 */
function toolResultGroups(
  count: number,
  result: (index: number) => string,
): LocalMicrocompactMessage[] {
  return Array.from({ length: count }, (_, index) => [
    {
      content: "",
      role: "assistant",
      toolCalls: [{ id: `read-${index}`, input: {}, name: "Read" }],
    },
    { content: result(index), role: "tool", toolCallId: `read-${index}`, toolName: "Read" },
  ]).flat();
}

function run(messages: LocalMicrocompactMessage[], config: LocalMicrocompactPolicyConfig) {
  return maybeLocalMicrocompactMessages({
    config: { enabled: true, minTokenSavings: 1, ...config },
    messages,
  });
}

describe("microcompact threshold ratio", () => {
  it.each([
    { ratio: 0.3, threshold: 49_800 },
    { ratio: 0.65, threshold: 107_900 },
    { ratio: 0.95, threshold: 157_700 },
  ])("derives a $threshold threshold from ratio $ratio", ({ ratio, threshold }) => {
    expect(buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD, ratio)).toBe(threshold);
  });

  it("matches the previous fixed 0.9 ratio when no ratio is configured", () => {
    expect(buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD)).toBe(DEFAULT_RATIO_THRESHOLD);
    expect(buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD, 0.9)).toBe(
      DEFAULT_RATIO_THRESHOLD,
    );
  });

  it.each([0.29, 0.96, 0, -1, 1, Number.NaN, Number.POSITIVE_INFINITY])(
    "falls back to 0.9 for out-of-range ratio %s",
    (ratio) => {
      expect(buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD, ratio)).toBe(
        DEFAULT_RATIO_THRESHOLD,
      );
    },
  );

  it("keeps the 2000-token buffer below the full compact threshold", () => {
    // 0.95 × 20_000 是 19_000，仍被 20_000 − 2000 压到 18_000。
    expect(buildDefaultMicrocompactThreshold(20_000, 0.95)).toBe(18_000);
    expect(buildDefaultMicrocompactThreshold(1_000, 0.3)).toBe(0);
  });

  it("triggers earlier than the default ratio and keeps three groups with ratio 0.65", () => {
    // 第一组约 125K token：高于 0.65 的阈值 107_900，低于默认 0.9 的阈值 149_400。
    const messages = toolResultGroups(6, (index) =>
      index === 0 ? "old-read-token ".repeat(25_000) : "small result",
    );
    const ratioThreshold = buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD, 0.65);
    const estimated = estimateMessageTokens(messages);

    expect(estimated).toBeGreaterThanOrEqual(ratioThreshold);
    expect(estimated).toBeLessThan(DEFAULT_RATIO_THRESHOLD);
    expect(
      run(messages, { keepRecentToolResults: 3, thresholdTokens: ratioThreshold }).payload,
    ).toMatchObject({
      clearedToolCallIds: ["read-0", "read-1", "read-2"],
      keptToolCallIds: ["read-3", "read-4", "read-5"],
      trigger: MicrocompactTrigger.TokenPressure,
    });
    // 对照：同一段对话，默认比例的阈值下不触发。
    expect(
      run(messages, {
        keepRecentToolResults: 3,
        thresholdTokens: buildDefaultMicrocompactThreshold(FULL_COMPACT_THRESHOLD),
      }).decision.reason,
    ).toBe("not_triggered");
  });

  it.each([
    {
      cleared: ["read-0", "read-1", "read-2", "read-3", "read-4"],
      keepRecentToolResults: 1,
      kept: ["read-5"],
    },
    {
      cleared: ["read-0", "read-1", "read-2"],
      keepRecentToolResults: 3,
      kept: ["read-3", "read-4", "read-5"],
    },
    {
      cleared: ["read-0"],
      keepRecentToolResults: 5,
      kept: ["read-1", "read-2", "read-3", "read-4", "read-5"],
    },
    { cleared: [], keepRecentToolResults: 6, kept: ids(6) },
  ])(
    "keeps the $keepRecentToolResults most recent groups",
    ({ cleared, keepRecentToolResults, kept }) => {
      const messages = toolResultGroups(6, () => "old-read-token ".repeat(120));
      const result = run(messages, { keepRecentToolResults, thresholdTokens: 1 });

      if (cleared.length === 0) {
        expect(result.decision.reason).toBe("nothing_to_clear");
        expect(result.payload).toBeUndefined();
        return;
      }
      expect(result.payload).toMatchObject({ clearedToolCallIds: cleared, keptToolCallIds: kept });
    },
  );

  it("counts one tool-call batch as one group", () => {
    const result = run(
      [
        {
          content: "",
          role: "assistant",
          toolCalls: [
            { id: "batch-a-1", input: {}, name: "Read" },
            { id: "batch-a-2", input: {}, name: "Read" },
            { id: "batch-a-3", input: {}, name: "Read" },
          ],
        },
        {
          content: "old-read-token ".repeat(120),
          role: "tool",
          toolCallId: "batch-a-1",
          toolName: "Read",
        },
        {
          content: "old-read-token ".repeat(120),
          role: "tool",
          toolCallId: "batch-a-2",
          toolName: "Read",
        },
        {
          content: "old-read-token ".repeat(120),
          role: "tool",
          toolCallId: "batch-a-3",
          toolName: "Read",
        },
        {
          content: "",
          role: "assistant",
          toolCalls: [
            { id: "batch-b-1", input: {}, name: "Read" },
            { id: "batch-b-2", input: {}, name: "Read" },
          ],
        },
        {
          content: "latest-a-token ".repeat(40),
          role: "tool",
          toolCallId: "batch-b-1",
          toolName: "Read",
        },
        {
          content: "latest-b-token ".repeat(40),
          role: "tool",
          toolCallId: "batch-b-2",
          toolName: "Read",
        },
      ],
      { keepRecentToolResults: 1, thresholdTokens: 1 },
    );

    expect(result.payload).toMatchObject({
      clearedMessageCount: 3,
      clearedToolCallIds: ["batch-a-1", "batch-a-2", "batch-a-3"],
      keptToolCallIds: ["batch-b-1", "batch-b-2"],
    });
  });

  it("keeps up to the 20 most recent groups", () => {
    const messages = toolResultGroups(21, () => "old-read-token ".repeat(120));
    const result = run(messages, { keepRecentToolResults: 20, thresholdTokens: 1 });

    expect(result.payload).toMatchObject({
      clearedToolCallIds: ["read-0"],
      keptToolCallIds: ids(21).slice(1),
    });
  });

  it("keeps five groups when keepRecentToolResults is not configured", () => {
    const messages = toolResultGroups(6, () => "old-read-token ".repeat(120));

    expect(run(messages, { thresholdTokens: 1 }).payload).toMatchObject({
      clearedToolCallIds: ["read-0"],
      keptToolCallIds: ["read-1", "read-2", "read-3", "read-4", "read-5"],
    });
  });

  it.each([0, 21, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "falls back to 5 for out-of-range keepRecentToolResults %s",
    (keepRecentToolResults) => {
      const messages = toolResultGroups(6, () => "old-read-token ".repeat(120));

      expect(run(messages, { keepRecentToolResults, thresholdTokens: 1 }).payload).toMatchObject({
        clearedToolCallIds: ["read-0"],
        keptToolCallIds: ["read-1", "read-2", "read-3", "read-4", "read-5"],
      });
    },
  );
});

describe("microcompact threshold ratio in the runtime", () => {
  // 输出上限 1、缓冲 0：全量阈值正好是 16_000。
  const COMPACT_BASE = { bufferTokens: 0, contextWindow: 16_001, summaryReserveTokens: 0 };
  const MICROCOMPACT_BASE = {
    compactableToolNames: ["LargeRead"],
    enabled: true,
    minTokenSavings: 1,
  };

  function createRecordingLogger() {
    const records: Array<{ context: Record<string, unknown> | undefined; message: string }> = [];
    const record = (message: string, context?: Record<string, unknown>) => {
      records.push({ context, message });
    };
    const logger: Logger = {
      child: () => logger,
      debug: record,
      error: (message, _error, context) => record(message, context),
      info: record,
      warn: record,
    };
    return { logger, records };
  }

  /** 跑一轮：模型先连续调用 LargeRead，再正常收尾。 */
  async function runTurn(input: {
    compact: AutoCompactPolicyConfig;
    toolCallCount: number;
    toolResult: string;
  }): Promise<{
    boundary: MicrocompactBoundaryPayload | undefined;
    /** 每个没触发的检查点估算出的上下文 token 数。 */
    estimates: number[];
    loggedThresholds: unknown[];
  }> {
    const sessionId = createSessionId("runtime-microcompact-threshold-ratio");
    const eventStore = createTestSessionEventStore();
    const { logger, records } = createRecordingLogger();
    const toolRegistry = createToolRegistry();
    toolRegistry.register({
      inputSchema: {},
      metadata: {
        concurrentSafe: true,
        destructive: false,
        name: "LargeRead",
        needsApproval: false,
        readOnly: true,
        riskLevel: "low",
        sideEffectScope: "none",
      },
      handler: async () => input.toolResult,
    });
    let requestCount = 0;
    const generate = async (_request: ModelRequest): Promise<ModelResult> => {
      requestCount++;
      if (requestCount <= input.toolCallCount) {
        return {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [{ id: `large-read-${requestCount}`, input: {}, name: "LargeRead" }],
          usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
        };
      }
      return {
        finishReason: "stop",
        text: "done",
        usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
      };
    };
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        compact: input.compact,
        maxOutputTokens: 1,
        mode: "yolo",
        systemPrompt: "You are a microcompact threshold ratio test agent.",
      },
      {
        eventStore,
        logger,
        modelFactory: createTestModelFactory({
          generateText: generate,
          // 默认的 streamText 不产生 tool_call 事件，工具调用要自己喂给运行时。
          async *streamText(request) {
            const result = await generate(request);
            for (const toolCall of result.toolCalls ?? []) yield { toolCall, type: "tool_call" };
            yield { finishReason: result.finishReason, type: "finish", usage: result.usage };
          },
        }),
        toolRegistry,
      },
    );

    await runtime.executeTurn("read large files");

    const events = await eventStore.getEvents(sessionId);
    const skipped = records.filter((record) => record.context?.event === "compact.micro.skipped");
    return {
      boundary: events.find((event) => event.type === SessionEventType.MicrocompactBoundary)
        ?.payload as MicrocompactBoundaryPayload | undefined,
      estimates: skipped.map((record) => record.context?.estimatedTokenCount as number),
      loggedThresholds: skipped.map((record) => record.context?.thresholdTokens),
    };
  }

  it("microcompacts earlier with ratio 0.65 and keeps the three most recent tool results", async () => {
    // 每条结果 2_800 token，加上运行时自带的前缀，四条之后约 12K token。
    const toolResult = `${"x".repeat(29)}\n`.repeat(280);
    const toolCallCount = 4;
    const configured = await runTurn({
      compact: {
        ...COMPACT_BASE,
        microcompact: { ...MICROCOMPACT_BASE, keepRecentToolResults: 3, thresholdRatio: 0.65 },
      },
      toolCallCount,
      toolResult,
    });
    // 对照：只少一个比例，其余配置相同。
    const control = await runTurn({
      compact: {
        ...COMPACT_BASE,
        microcompact: { ...MICROCOMPACT_BASE, keepRecentToolResults: 3 },
      },
      toolCallCount,
      toolResult,
    });
    const controlPeak = Math.max(...control.estimates);

    // 同一段对话：估算高于 0.65 的阈值 10_400，所以配置组触发；低于默认 0.9 的阈值 14_000，所以对照组不触发。
    expect(controlPeak).toBeGreaterThanOrEqual(10_400);
    expect(controlPeak).toBeLessThan(14_000);
    expect(configured.boundary).toMatchObject({
      clearedMessageCount: 1,
      clearedToolCallIds: ["large-read-1"],
      keptToolCallIds: ["large-read-2", "large-read-3", "large-read-4"],
      strategy: MicrocompactStrategy.LocalToolResultClear,
      trigger: MicrocompactTrigger.TokenPressure,
    });
    expect(control.boundary).toBeUndefined();
  });

  it.each([
    { microcompact: { thresholdRatio: 0.65 }, ratio: "0.65", thresholdTokens: 10_400 },
    {
      microcompact: { thresholdRatio: 0.96 },
      ratio: "0.96 (out of range)",
      thresholdTokens: 14_000,
    },
    { microcompact: {}, ratio: "not configured", thresholdTokens: 14_000 },
    {
      microcompact: { thresholdRatio: 0.65, thresholdTokens: 123 },
      ratio: "0.65 with an explicit thresholdTokens",
      thresholdTokens: 123,
    },
  ])(
    "derives the runtime threshold from ratio $ratio",
    async ({ microcompact, thresholdTokens }) => {
      // 结果很小，每个检查点都不触发，跳过日志里记下的是本次推导出的阈值。
      const { loggedThresholds } = await runTurn({
        compact: { ...COMPACT_BASE, microcompact: { ...MICROCOMPACT_BASE, ...microcompact } },
        toolCallCount: 1,
        toolResult: "small result",
      });

      expect(loggedThresholds.length).toBeGreaterThan(0);
      expect([...new Set(loggedThresholds)]).toEqual([thresholdTokens]);
    },
  );

  it("follows a lowered full compact threshold", async () => {
    // 全量阈值降到 30%（4_800）后，默认比例的阈值是 min(4_320, 4_800 − 2000) = 2_800。
    const { loggedThresholds } = await runTurn({
      compact: { ...COMPACT_BASE, microcompact: MICROCOMPACT_BASE, thresholdPercentOverride: 30 },
      toolCallCount: 1,
      toolResult: "small result",
    });

    expect([...new Set(loggedThresholds)]).toEqual([2_800]);
  });
});
