import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CompactTrigger,
  SessionEventType,
  createRootTraceContext,
  createSessionId,
  type CompactTranscriptPort,
  type CompactTranscriptRecord,
  type Logger,
  type ModelMessageContent,
  type ModelRequest,
  type SessionId,
} from "@zcode/contracts";
import { buildCompactSummaryMessage, formatCompactSummary } from "../src/compact/index.js";
import {
  MessageHistoryImpl,
  countContextPrefixMessages,
  legacySyntheticRuntimeMetadata,
  realUserRuntimeMetadata,
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
  type RuntimeMessageMessageEntry,
  type RuntimeMessageSource,
} from "../src/agent/message-history.js";
import {
  archiveCompactTranscript,
  buildCompactTranscriptRecords,
} from "../src/runtime/helpers/compact-transcript-archive.js";
import type { AgentRuntimeConfig } from "../src/runtime/types.js";
import { compactActiveConversation } from "../src/runtime/methods/compact-active.js";
import type { AgentRuntime } from "../src/runtime.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import {
  createRecordingMessageStore,
  registerReadOnlyTool,
  stopResult,
} from "./runtime-output-token-continuation-test-helpers.js";

const SUMMARY_OPENING =
  "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.";
/** 模型对摘要请求的回复；七段式摘要的形状不影响本文件。 */
const MODEL_SUMMARY =
  "<summary>\n1. Task Overview:\n   - earlier work\n2. Progress:\n   - nothing committed\n</summary>";
/** 没有自带 time 的条目用本次归档时间。 */
const ARCHIVED_AT_MS = Date.UTC(2026, 11, 10, 8, 1, 0);
const ARCHIVED_AT = "2026-12-10T08:01:00.000Z";
const ARTIFACT_PATH = "C:\\data\\session\\output.txt";
/** 与 tool/executor/result-serialization.ts 追加的格式相同：提示独占最后一行，`artifactPath=<路径>, ` 只在带落盘路径时出现。 */
const TOOL_RESULT_MARKER = `\n\n[Tool output truncated by resultBudget: artifactPath=${ARTIFACT_PATH}, originalBytes=48213, maxModelBytes=2000, strategy=truncate]`;

function realUser(content: ModelMessageContent, time?: number): RuntimeMessageEntry {
  return {
    message: { role: "user", content },
    metadata: realUserRuntimeMetadata(),
    ...(time !== undefined ? { time } : {}),
  };
}

function syntheticUser(content: string, source: RuntimeMessageSource): RuntimeMessageEntry {
  return { message: { role: "user", content }, metadata: { source } };
}

function assistant(content: string, toolCalls?: ModelToolCallLike[]): RuntimeMessageEntry {
  return {
    message: { role: "assistant", content, ...(toolCalls ? { toolCalls } : {}) },
  };
}

function toolResult(toolCallId: string, content: string, toolName?: string): RuntimeMessageEntry {
  return {
    message: { role: "tool", content, toolCallId, ...(toolName ? { toolName } : {}) },
  };
}

/** 上一条压缩摘要消息：live 与冷恢复读回的形态相同。 */
function previousSummary(content: string): RuntimeMessageEntry {
  return {
    message: { role: "user", content },
    metadata: {
      ...legacySyntheticRuntimeMetadata(),
      compactBoundary: { boundaryId: "boundary-1" },
    },
  };
}

/** 记录 warn 调用的 Logger；其余级别丢弃。 */
function createRecordingLogger() {
  const warn = vi.fn();
  const logger: Logger = {
    child: () => logger,
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn,
  };
  return { logger, warn };
}

interface ModelToolCallLike {
  id: string;
  name: string;
  input: unknown;
}

function build(entries: readonly RuntimeMessageEntry[]): CompactTranscriptRecord[] {
  return buildCompactTranscriptRecords(entries, { archivedAtMs: ARCHIVED_AT_MS });
}

function historyEntries(runtime: AgentRuntime): RuntimeMessageEntry[] {
  return (
    runtime as unknown as { messageHistory: MessageHistoryImpl }
  ).messageHistory.toRuntimeEntries();
}

function messageEntries(runtime: AgentRuntime): RuntimeMessageMessageEntry[] {
  return historyEntries(runtime).filter(
    (entry): entry is RuntimeMessageMessageEntry => "message" in entry,
  );
}

/** Runtime 历史里的压缩摘要消息正文，按先后顺序。 */
function summaryMessages(runtime: AgentRuntime): string[] {
  return messageEntries(runtime).flatMap((entry) => {
    const content = entry.message.content;
    return typeof content === "string" && content.startsWith(SUMMARY_OPENING) ? [content] : [];
  });
}

function pointerOf(path: string, turns: number): string {
  return `A transcript of the earlier conversation is archived at: ${path} (${turns} turns archived so far, one JSON object per line).`;
}

function messageText(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

/**
 * 假宿主：每个会话一个 JSONL 文件，turnIndex 从 1 起按 startsTurn 累加。
 * 只用来验证 core 交过来的记录与行格式；落盘细节与尾部去重在宿主实现（规格 4.6），不在本票。
 */
function createTranscriptHost() {
  const sessions = new Map<string, { path: string; turnIndex: number }>();
  const calls: Array<{ sessionId: string; records: readonly CompactTranscriptRecord[] }> = [];
  let directory: string | undefined;
  const port: CompactTranscriptPort = {
    async appendCompactTranscript(input) {
      calls.push(input);
      directory ??= await mkdtemp(join(tmpdir(), "zcode-compact-transcript-"));
      const state = sessions.get(input.sessionId) ?? {
        path: join(directory, `${input.sessionId}.jsonl`),
        turnIndex: 0,
      };
      const lines: string[] = [];
      for (const record of input.records) {
        if (record.startsTurn) state.turnIndex += 1;
        lines.push(JSON.stringify({ turnIndex: state.turnIndex, ...record }));
      }
      sessions.set(input.sessionId, state);
      await appendFile(state.path, `${lines.join("\n")}\n`);
      return { path: state.path, archivedTurnCount: state.turnIndex };
    },
  };
  return {
    port,
    calls,
    pathOf: (sessionId: SessionId) => sessions.get(sessionId)?.path,
    async lines(sessionId: SessionId): Promise<Array<Record<string, unknown>>> {
      const state = sessions.get(sessionId);
      if (!state) return [];
      return (await readFile(state.path, "utf8"))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    async cleanup() {
      if (directory !== undefined) await rm(directory, { recursive: true, force: true });
    },
  };
}

const hosts: Array<ReturnType<typeof createTranscriptHost>> = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.cleanup()));
});

interface NormalStep {
  text: string;
  /** 给出时这一步回复一次工具调用。 */
  toolCall?: ModelToolCallLike;
}

/**
 * 一个绑定了记录型会话存储的 Runtime：摘要请求返回固定摘要，普通请求按脚本依次回复。
 * 脚本用完后重复最后一步；没有脚本时回复 "normal response"。
 */
function createTranscriptRuntime(
  sessionId: SessionId,
  options: {
    compactTranscript?: CompactTranscriptPort;
    logger?: Logger;
    config?: Partial<AgentRuntimeConfig>;
    steps?: NormalStep[];
  } = {},
) {
  const steps = options.steps ?? [];
  const toolNames = [
    ...new Set(steps.flatMap((step) => (step.toolCall ? [step.toolCall.name] : []))),
  ];
  const toolRegistry = createToolRegistry();
  for (const name of toolNames) registerReadOnlyTool(toolRegistry, name, `${name} result`);
  const eventStore = createTestSessionEventStore();
  // 执行工具前会经会话存储加载项目权限规则；记录型存储没有这一项，补上空的规则集。
  const store = {
    ...createRecordingMessageStore(),
    getProjectPermission: async () => null,
  };
  let normalRequests = 0;
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      systemPrompt: "You are a compact transcript test agent.",
      titleGeneration: { enabled: false },
      modelStreaming: "off",
      ...(toolNames.length > 0 ? { mode: "yolo" as const } : {}),
      ...options.config,
    },
    {
      sessionStore: store as never,
      eventStore,
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
      ...(options.compactTranscript ? { compactTranscript: options.compactTranscript } : {}),
      ...(toolNames.length > 0 ? { toolRegistry } : {}),
      modelFactory: createTestModelFactory({
        generateText: async (request: ModelRequest) => {
          if (messageText(request.messages.at(-1)?.content).includes("create a detailed summary")) {
            return stopResult(MODEL_SUMMARY, 10);
          }
          const step = steps[Math.min(normalRequests, steps.length - 1)];
          normalRequests += 1;
          if (!step) return stopResult("normal response", 10);
          if (!step.toolCall) return stopResult(step.text, 10);
          return {
            finishReason: "tool-calls",
            providerMetadata: undefined,
            text: step.text,
            toolCalls: [step.toolCall],
            usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
          };
        },
      }),
    },
  );
  return { runtime, eventStore, store };
}

describe("buildCompactTranscriptRecords", () => {
  it("maps runtime entries to transcript roles and skips attachments", () => {
    const entries = [
      realUser("first request", Date.UTC(2026, 11, 10, 8, 1, 2)),
      systemReminderAttachmentEntry("todo_reminder", "remembered request"),
      assistant("on it", [{ id: "call-1", name: "Read", input: { file_path: "a.ts" } }]),
      toolResult("call-1", "file body"),
      syntheticUser("Continue output", "output_token_continuation"),
      assistant("second reply"),
      previousSummary("This session is being continued…"),
    ];

    expect(build(entries)).toEqual([
      {
        startsTurn: true,
        timestamp: "2026-12-10T08:01:02.000Z",
        role: "user",
        text: "first request",
      },
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "assistant",
        text: "on it",
        toolCalls: [{ id: "call-1", name: "Read", input: '{"file_path":"a.ts"}' }],
      },
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "tool",
        text: "file body",
        toolCallId: "call-1",
        toolName: "Read",
      },
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "system",
        text: "Continue output",
      },
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "assistant",
        text: "second reply",
      },
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "system",
        text: "This session is being continued…",
      },
    ]);
  });

  it("keeps a system message that reaches the summarized range as a system record", () => {
    expect(build([{ message: { role: "system", content: "prefix" } }])).toEqual([
      { startsTurn: false, timestamp: ARCHIVED_AT, role: "system", text: "prefix" },
    ]);
  });

  it("uses the archive time when the entry time is not a usable number", () => {
    expect(
      build([
        realUser("restored row", Number.NaN),
        realUser("restored row too", Number.POSITIVE_INFINITY),
      ]).map((record) => record.timestamp),
    ).toEqual([ARCHIVED_AT, ARCHIVED_AT]);
  });

  it("joins the text blocks with a newline and leaves reasoning and other blocks out", () => {
    const records = build([
      {
        message: {
          role: "user",
          content: [
            { type: "text", text: "first line" },
            { type: "reasoning", text: "thinking" },
            { type: "text", text: "second line" },
            { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
            { type: "file", mediaType: "text/plain", name: "notes.txt", text: "file text" },
          ],
        },
        metadata: realUserRuntimeMetadata(),
      },
      {
        message: {
          role: "assistant",
          content: [
            { type: "reasoning", text: "thinking" },
            { type: "text", text: "visible reply" },
          ],
        },
      },
    ]);

    expect(records.map((record) => record.text)).toEqual([
      "first line\nsecond line",
      "visible reply",
    ]);
  });

  it("reads the tool name from the tool call of the same id when the result carries none", () => {
    const records = build([
      realUser("x"),
      assistant("", [{ id: "call-1", name: "Read", input: {} }]),
      toolResult("call-1", "unnamed result"),
      toolResult("call-1", "named result", "Grep"),
      toolResult("call-404", "unknown id"),
      { message: { role: "tool", content: "no id on the message" } },
    ]);

    expect(
      records
        .filter((record) => record.role === "tool")
        .map(({ toolCallId, toolName }) => ({ toolCallId, toolName })),
    ).toEqual([
      { toolCallId: "call-1", toolName: "Read" },
      { toolCallId: "call-1", toolName: "Grep" },
      { toolCallId: "call-404", toolName: undefined },
      { toolCallId: undefined, toolName: undefined },
    ]);
  });

  it("removes injected system reminders from user messages and keeps an emptied message as a turn start", () => {
    expect(
      build([
        realUser("<system-reminder>date</system-reminder>real question"),
        realUser("<system-reminder>only this</system-reminder>"),
        realUser(
          "before<system-reminder>a</system-reminder>\n<system-reminder>b</system-reminder>after",
        ),
      ]).map((record) => [record.startsTurn, record.text]),
    ).toEqual([
      [true, "real question"],
      [true, ""],
      [true, "before\nafter"],
    ]);
  });

  it("serializes the tool input as JSON and truncates it at 1000 characters", () => {
    const atLimit = '{"q":"' + "y".repeat(992) + '"}';
    const overLimit = '{"q":"' + "x".repeat(993) + '"}';
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const records = build([
      assistant("", [
        { id: "call-1", name: "Read", input: JSON.parse(atLimit) },
        { id: "call-2", name: "Read", input: JSON.parse(overLimit) },
        { id: "call-3", name: "Read", input: undefined },
        { id: "call-4", name: "Read", input: circular },
      ]),
    ]);

    expect(records[0]?.toolCalls).toEqual([
      { id: "call-1", name: "Read", input: atLimit },
      { id: "call-2", name: "Read", input: `${overLimit.slice(0, 1_000)}…[truncated]` },
      { id: "call-3", name: "Read", input: "" },
      { id: "call-4", name: "Read", input: "[object Object]" },
    ]);
  });
});

describe("buildCompactTranscriptRecords truncation", () => {
  it("never truncates a user message", () => {
    const text = "问".repeat(9_000);

    expect(build([realUser(text)])).toEqual([
      { startsTurn: true, timestamp: ARCHIVED_AT, role: "user", text },
    ]);
  });

  it.each(["system", "assistant"] as const)(
    "keeps the first 4000 characters of a %s message",
    (role) => {
      const entry = (text: string): RuntimeMessageEntry =>
        role === "system"
          ? syntheticUser(text, "legacy_synthetic")
          : { message: { role: "assistant", content: text } };
      const atLimit = "a".repeat(4_000);
      const overLimit = `${atLimit}tail`;

      expect(build([entry(atLimit), entry(overLimit)])).toEqual([
        { startsTurn: false, timestamp: ARCHIVED_AT, role, text: atLimit },
        {
          startsTurn: false,
          timestamp: ARCHIVED_AT,
          role,
          text: `${atLimit}\n…[truncated: showing 4000 of 4004 characters]`,
          truncated: true,
          originalChars: 4004,
        },
      ]);
    },
  );

  it("keeps the first 2000 characters of a tool result", () => {
    const overLimit = "0123456789abcdef".repeat(200);

    expect(build([toolResult("call-1", overLimit)])).toEqual([
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "tool",
        text: `${overLimit.slice(0, 2_000)}\n…[truncated: showing 2000 of 3200 characters]`,
        toolCallId: "call-1",
        truncated: true,
        originalChars: 3200,
      },
    ]);
  });

  it("keeps the result-budget marker whole at the end of a truncated tool result and records its path", () => {
    const body = "0123456789abcdef".repeat(400);
    const text = body + TOOL_RESULT_MARKER;
    const head = body.slice(0, 2_000 - TOOL_RESULT_MARKER.length);

    expect(build([toolResult("call-1", text)])).toEqual([
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "tool",
        text: `${head}${TOOL_RESULT_MARKER}\n…[truncated: showing ${head.length} of ${text.length} characters]`,
        toolCallId: "call-1",
        truncated: true,
        originalChars: text.length,
        artifactPath: ARTIFACT_PATH,
      },
    ]);
  });

  it("leaves artifactPath out when the marker carries no path", () => {
    const body = "0123456789abcdef".repeat(400);
    const marker =
      "\n\n[Tool output truncated by resultBudget: originalBytes=48213, maxModelBytes=2000, strategy=truncate]";
    const text = body + marker;
    const head = body.slice(0, 2_000 - marker.length);

    expect(build([toolResult("call-1", text)])).toEqual([
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "tool",
        text: `${head}${marker}\n…[truncated: showing ${head.length} of ${text.length} characters]`,
        toolCallId: "call-1",
        truncated: true,
        originalChars: text.length,
      },
    ]);
  });

  it("keeps a short tool result with a marker as it is and still records its path", () => {
    const text = `short body${TOOL_RESULT_MARKER}`;

    expect(build([toolResult("call-1", text)])).toEqual([
      {
        startsTurn: false,
        timestamp: ARCHIVED_AT,
        role: "tool",
        text,
        toolCallId: "call-1",
        artifactPath: ARTIFACT_PATH,
      },
    ]);
  });

  it("does not split a surrogate pair at the cut", () => {
    // 工具结果在 2000 处截断，assistant 在 4000 处截断：两处都落在 😀 的两个码元之间。
    const toolText = `${"a".repeat(1_999)}😀${"b".repeat(2_000)}`;
    const assistantText = `${"a".repeat(3_999)}😀${"b".repeat(2_000)}`;
    const cut = (kept: number, total: number) =>
      `\n…[truncated: showing ${kept} of ${total} characters]`;

    expect(build([toolResult("call-1", toolText)])?.[0]?.text).toBe(
      `${"a".repeat(1_999)}${cut(1_999, 4_001)}`,
    );
    expect(build([{ message: { role: "assistant", content: assistantText } }])?.[0]?.text).toBe(
      `${"a".repeat(3_999)}${cut(3_999, 6_001)}`,
    );
    // 不落在码元之间时代理对完整保留。
    expect(
      build([toolResult("call-2", `${"a".repeat(1_998)}😀${"b".repeat(2_000)}`)])?.[0]?.text,
    ).toBe(`${"a".repeat(1_998)}😀${cut(2_000, 4_000)}`);
  });
});

describe("archiveCompactTranscript", () => {
  it("does not call the port when the batch has no archivable record", async () => {
    const appendCompactTranscript = vi.fn();
    const sessionId = createSessionId("transcript-empty-batch");

    await expect(
      archiveCompactTranscript(
        {
          compactTranscript: { appendCompactTranscript },
          config: {},
          sessionId,
        } as never,
        {
          entries: [systemReminderAttachmentEntry("todo_reminder", "only a reminder")],
          nowMs: ARCHIVED_AT_MS,
          traceContext: createRootTraceContext({ sessionId }),
        },
      ),
    ).resolves.toBeUndefined();
    expect(appendCompactTranscript).not.toHaveBeenCalled();
  });

  it("degrades to a warn instead of throwing when building the records fails", async () => {
    // 序列化与 String() 都会触发 get 陷阱：这样的工具入参两条序列化路径都走不通。
    const hostileInput = new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
      },
    );
    const appendCompactTranscript = vi.fn();
    const { logger, warn } = createRecordingLogger();
    const sessionId = createSessionId("transcript-build-failure");

    await expect(
      archiveCompactTranscript(
        {
          compactTranscript: { appendCompactTranscript },
          config: {},
          logger,
          sessionId,
        } as never,
        {
          entries: [
            realUser("x"),
            {
              message: {
                role: "assistant",
                content: "",
                toolCalls: [{ id: "call-1", name: "Read", input: hostileInput }],
              },
            },
          ],
          nowMs: ARCHIVED_AT_MS,
          traceContext: createRootTraceContext({ sessionId }),
        },
      ),
    ).resolves.toBeUndefined();
    expect(appendCompactTranscript).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      event: "compact.transcript.archive_failed",
      error: "boom",
      recordCount: 0,
      sessionId,
    });
  });
});

describe("buildCompactSummaryMessage transcript pointer", () => {
  const summary = formatCompactSummary(MODEL_SUMMARY);
  const pointer =
    "A transcript of the earlier conversation is archived at: C:\\data\\session\\transcript.jsonl (12 turns archived so far, one JSON object per line). If you need to confirm an early interface definition, a file name, a constraint, or the user's exact words, Read or search that file instead of guessing from the summary.";

  it("places the pointer after the summary body and before the continuation note", () => {
    const message = buildCompactSummaryMessage(summary, {
      suppressFollowup: true,
      transcript: { path: "C:\\data\\session\\transcript.jsonl", archivedTurnCount: 12 },
    });

    expect(message).toContain(pointer);
    expect(message.indexOf(pointer)).toBeGreaterThan(message.indexOf("Summary:"));
    expect(message.indexOf(pointer)).toBeLessThan(message.indexOf("Continue the conversation"));
    expect(message.replace(`\n\n${pointer}`, "")).toBe(
      buildCompactSummaryMessage(summary, { suppressFollowup: true }),
    );
  });

  it("leaves the message byte-identical when no transcript is passed", () => {
    const options = { preservedMessagesKept: true, replStateCleared: true, suppressFollowup: true };

    expect(buildCompactSummaryMessage(summary, { ...options, transcript: undefined })).toBe(
      buildCompactSummaryMessage(summary, options),
    );
  });

  it("keeps the older transcriptPath option working on its own", () => {
    const message = buildCompactSummaryMessage(summary, { transcriptPath: "/tmp/session.jsonl" });

    expect(message).toContain("read the full transcript at: /tmp/session.jsonl");
    expect(message).not.toContain("turns archived so far");
  });
});

describe("transcript archive in the runtime", () => {
  it("appends the summarized turns as JSON lines and points the summary message at the file", async () => {
    const host = createTranscriptHost();
    hosts.push(host);
    const sessionId = createSessionId("transcript-tool-round");
    const { runtime, store } = createTranscriptRuntime(sessionId, {
      compactTranscript: host.port,
      steps: [
        {
          text: "",
          toolCall: { id: "call-1", name: "Lookup", input: { key: "alpha" } },
        },
        { text: "the value is alpha" },
        { text: "second response" },
      ],
    });
    await runtime.executeTurn("look up alpha");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");

    const records = await host.lines(sessionId);
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]?.sessionId).toBe(sessionId);
    expect(records.map(({ timestamp, ...record }) => record)).toEqual([
      { turnIndex: 1, startsTurn: true, role: "user", text: "look up alpha" },
      {
        turnIndex: 1,
        startsTurn: false,
        role: "assistant",
        text: "",
        toolCalls: [{ id: "call-1", name: "Lookup", input: '{"key":"alpha"}' }],
      },
      {
        turnIndex: 1,
        startsTurn: false,
        role: "tool",
        text: "Lookup result",
        toolCallId: "call-1",
        toolName: "Lookup",
      },
      { turnIndex: 1, startsTurn: false, role: "assistant", text: "the value is alpha" },
      { turnIndex: 2, startsTurn: true, role: "user", text: "second request" },
      { turnIndex: 2, startsTurn: false, role: "assistant", text: "second response" },
    ]);
    for (const record of records) {
      expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }

    const [summaryMessage] = summaryMessages(runtime);
    const path = host.pathOf(sessionId)!;
    expect(summaryMessage).toContain(pointerOf(path, 2));

    // 指针随摘要消息的文本 part 一起持久化，冷恢复读回的是同一份；UI 展示用的摘要正文里没有指针。
    const [record] = (await store.messages()).filter((message) =>
      message.parts.some((part) => part.type === "compaction" && part.compactBoundary),
    );
    expect(record.info.summary.body).toBe(formatCompactSummary(MODEL_SUMMARY));
    expect(record.parts.find((part) => part.type === "text").text).toBe(summaryMessage);
  });

  it("appends to the same file on a later compact and counts the new turns", async () => {
    const host = createTranscriptHost();
    hosts.push(host);
    const sessionId = createSessionId("transcript-second-compact");
    const { runtime } = createTranscriptRuntime(sessionId, {
      compactTranscript: host.port,
    });
    await runtime.executeTurn("first request");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");
    const firstLines = await host.lines(sessionId);
    const firstSummary = summaryMessages(runtime).at(-1);

    await runtime.executeTurn("third request");
    await runtime.executeTurn("fourth request");
    await runtime.executeTurn("/compact");

    const secondLines = await host.lines(sessionId);
    const path = host.pathOf(sessionId)!;
    expect(host.calls).toHaveLength(2);
    expect(firstLines.length).toBeGreaterThan(0);
    expect(secondLines.slice(0, firstLines.length)).toEqual(firstLines);
    expect(
      secondLines
        .slice(firstLines.length)
        .filter((record) => record.role === "user" && record.startsTurn === true)
        .map((record) => [record.turnIndex, record.text]),
    ).toEqual([
      [3, "third request"],
      [4, "fourth request"],
    ]);
    expect(firstSummary).toContain(pointerOf(path, 2));
    expect(summaryMessages(runtime).at(-1)).toContain(pointerOf(path, 4));
  });

  it("archives an over-budget tool result as a preview that keeps the persisted-output marker", async () => {
    const host = createTranscriptHost();
    hosts.push(host);
    const sessionId = createSessionId("transcript-large-tool-result");
    const { runtime } = createTranscriptRuntime(sessionId, {
      compactTranscript: host.port,
    });
    await runtime.executeTurn("seed turn");
    const history = (runtime as unknown as { messageHistory: MessageHistoryImpl }).messageHistory;
    const prefixCount = countContextPrefixMessages(history.toRuntimeEntries());
    const body = "0123456789abcdef".repeat(400);
    history.replaceMessages([
      ...history.toRuntimeEntries().slice(0, prefixCount),
      realUser("read the big file"),
      assistant("", [{ id: "call-big", name: "Read", input: { file_path: "big.txt" } }]),
      // 结果消息上没有 toolName：归档时回看同一个 toolCallId 的工具调用。
      toolResult("call-big", body + TOOL_RESULT_MARKER),
      assistant("done reading"),
      realUser("thanks"),
      assistant("you are welcome"),
    ]);

    await compactActiveConversation.call(
      runtime as never,
      undefined,
      createRootTraceContext({ sessionId }),
      [],
      { trigger: CompactTrigger.Manual },
    );

    const records = await host.lines(sessionId);
    const { timestamp, ...toolRecord } = records.find((record) => record.role === "tool")!;
    const head = body.slice(0, 2_000 - TOOL_RESULT_MARKER.length);
    expect(records.map((record) => [record.turnIndex, record.role])).toEqual([
      [1, "user"],
      [1, "assistant"],
      [1, "tool"],
      [1, "assistant"],
      [2, "user"],
      [2, "assistant"],
    ]);
    expect(toolRecord).toEqual({
      turnIndex: 1,
      startsTurn: false,
      role: "tool",
      text: `${head}${TOOL_RESULT_MARKER}\n…[truncated: showing ${head.length} of ${body.length + TOOL_RESULT_MARKER.length} characters]`,
      toolCallId: "call-big",
      toolName: "Read",
      truncated: true,
      originalChars: body.length + TOOL_RESULT_MARKER.length,
      artifactPath: ARTIFACT_PATH,
    });
    expect(summaryMessages(runtime).at(-1)).toContain(pointerOf(host.pathOf(sessionId)!, 2));
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("disk full");
      },
    ],
    [
      "rejects",
      async () => {
        throw new Error("disk full");
      },
    ],
  ])(
    "finishes the compact without a transcript pointer when the port %s",
    async (_kind, append) => {
      const appendCompactTranscript = vi.fn(append);
      const { logger, warn } = createRecordingLogger();
      const sessionId = createSessionId(`transcript-port-${_kind}`);
      const { runtime } = createTranscriptRuntime(sessionId, {
        compactTranscript: { appendCompactTranscript },
        logger,
      });
      await runtime.executeTurn("first request");
      await runtime.executeTurn("second request");
      await runtime.executeTurn("/compact");

      const [summaryMessage] = summaryMessages(runtime);
      expect(summaryMessage).toContain("Summary:");
      expect(summaryMessage).not.toContain("archived at:");
      expect(appendCompactTranscript).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[1]).toMatchObject({
        event: "compact.transcript.archive_failed",
        error: "disk full",
        module: "core.runtime",
        recordCount: 4,
        sessionId,
      });
    },
  );

  it("compacts without a transcript pointer when no port is injected", async () => {
    const { runtime } = createTranscriptRuntime(createSessionId("transcript-no-port"));
    await runtime.executeTurn("first request");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");

    const [summaryMessage] = summaryMessages(runtime);
    expect(summaryMessage).toContain("Summary:");
    expect(summaryMessage).not.toContain("archived at:");
  });

  it("leaves the port alone when compact.archiveTranscript is false", async () => {
    const appendCompactTranscript = vi.fn();
    const { runtime } = createTranscriptRuntime(createSessionId("transcript-disabled"), {
      compactTranscript: { appendCompactTranscript },
      config: { compact: { archiveTranscript: false } },
    });
    await runtime.executeTurn("first request");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");

    const [summaryMessage] = summaryMessages(runtime);
    expect(summaryMessage).toContain("Summary:");
    expect(summaryMessage).not.toContain("archived at:");
    expect(appendCompactTranscript).not.toHaveBeenCalled();
  });

  it("does not archive when the compact is skipped for lack of history", async () => {
    const host = createTranscriptHost();
    hosts.push(host);
    const sessionId = createSessionId("transcript-skipped-compact");
    const { runtime } = createTranscriptRuntime(sessionId, {
      compactTranscript: host.port,
    });
    await runtime.executeTurn("/compact");

    expect(summaryMessages(runtime)).toEqual([]);
    expect(host.calls).toEqual([]);
    expect(await host.lines(sessionId)).toEqual([]);
  });

  it("leaves the transcript alone when only a microcompact runs", async () => {
    const appendCompactTranscript = vi.fn();
    const sessionId = createSessionId("transcript-microcompact");
    const eventStore = createTestSessionEventStore();
    const toolRegistry = createToolRegistry();
    const oldToolOutput = "old-tool-result-token ".repeat(120);
    const latestToolOutput = "latest-tool-result-token ".repeat(80);
    let normalRequestCount = 0;

    // 两个只读工具各返回一大段结果：先调旧的、再调新的，Microcompact 只清较早的那条。
    registerReadOnlyTool(toolRegistry, "LargeReadOld", oldToolOutput);
    registerReadOnlyTool(toolRegistry, "LargeReadLatest", latestToolOutput);

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        compact: {
          bufferTokens: 1_000,
          contextWindow: 10_000,
          microcompact: {
            compactableToolNames: ["LargeReadOld", "LargeReadLatest"],
            enabled: true,
            keepRecentToolResults: 1,
            minTokenSavings: 1,
            thresholdTokens: 1,
          },
          summaryReserveTokens: 0,
        },
        maxOutputTokens: 1,
        mode: "yolo",
        modelStreaming: "off",
        systemPrompt: "You are a local microcompact test agent.",
        titleGeneration: { enabled: false },
      },
      {
        compactTranscript: { appendCompactTranscript },
        eventStore,
        modelFactory: createTestModelFactory({
          generateText: async () => {
            normalRequestCount += 1;
            if (normalRequestCount === 1) {
              return {
                finishReason: "tool-calls",
                providerMetadata: undefined,
                text: "",
                toolCalls: [{ id: "large-read-old", name: "LargeReadOld", input: { slot: "old" } }],
                usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
              };
            }
            if (normalRequestCount === 2) {
              return {
                finishReason: "tool-calls",
                providerMetadata: undefined,
                text: "",
                toolCalls: [
                  { id: "large-read-latest", name: "LargeReadLatest", input: { slot: "latest" } },
                ],
                usage: { inputTokens: 12, outputTokens: 1, totalTokens: 13 },
              };
            }
            return stopResult("done after local microcompact", 4, 4);
          },
        }),
        toolRegistry,
      },
    );

    const result = await runtime.executeTurn("read two large files");

    const events = await eventStore.getEvents(sessionId);
    expect(result.response).toBe("done after local microcompact");
    expect(events.some((event) => event.type === SessionEventType.MicrocompactBoundary)).toBe(true);
    expect(events.some((event) => event.type === SessionEventType.CompactBoundary)).toBe(false);
    expect(appendCompactTranscript).not.toHaveBeenCalled();
  });

  it("gives each runtime its own transcript file and its own turn count", async () => {
    const host = createTranscriptHost();
    hosts.push(host);
    const firstId = createSessionId("transcript-isolation-first");
    const secondId = createSessionId("transcript-isolation-second");
    const first = createTranscriptRuntime(firstId, { compactTranscript: host.port });
    const second = createTranscriptRuntime(secondId, { compactTranscript: host.port });
    for (const [runtime, name] of [
      [first.runtime, "first"],
      [second.runtime, "second"],
    ] as const) {
      await runtime.executeTurn(`${name} request one`);
      await runtime.executeTurn(`${name} request two`);
      await runtime.executeTurn("/compact");
    }

    const firstLines = await host.lines(firstId);
    const secondLines = await host.lines(secondId);
    expect(host.calls.map((call) => call.sessionId)).toEqual([firstId, secondId]);
    expect(firstLines.map((record) => [record.turnIndex, record.role, record.text])).toEqual([
      [1, "user", "first request one"],
      [1, "assistant", "normal response"],
      [2, "user", "first request two"],
      [2, "assistant", "normal response"],
    ]);
    expect(secondLines.map((record) => [record.turnIndex, record.role, record.text])).toEqual([
      [1, "user", "second request one"],
      [1, "assistant", "normal response"],
      [2, "user", "second request two"],
      [2, "assistant", "normal response"],
    ]);
    expect(summaryMessages(first.runtime).at(-1)).toContain(pointerOf(host.pathOf(firstId)!, 2));
    expect(summaryMessages(second.runtime).at(-1)).toContain(pointerOf(host.pathOf(secondId)!, 2));
    expect(summaryMessages(first.runtime).at(-1)).not.toContain(host.pathOf(secondId)!);
    expect(summaryMessages(second.runtime).at(-1)).not.toContain(host.pathOf(firstId)!);
  });
});
