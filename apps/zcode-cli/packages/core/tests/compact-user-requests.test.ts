import { describe, expect, it } from "vitest";
import {
  CompactTrigger,
  createRootTraceContext,
  createSessionId,
  type ModelMessageContent,
  type ModelRequest,
  type SessionId,
} from "@zcode/contracts";
import {
  buildCompactSummaryMessage,
  buildCompactUserRequestsBlock,
  formatCompactSummary,
} from "../src/compact/index.js";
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
import { estimateTokens } from "../src/context/utils.js";
import { compactActiveConversation } from "../src/runtime/methods/compact-active.js";
import type { AgentRuntime } from "../src/runtime.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import {
  createRecordingMessageStore,
  stopResult,
} from "./runtime-output-token-continuation-test-helpers.js";

const TITLE = "# User Requests (Chronological)";
const SUMMARY_OPENING =
  "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.";
const TRUNCATED = "…[truncated]";
/** 模型对摘要请求的回复；七段式摘要的形状不影响本文件。 */
const MODEL_SUMMARY =
  "<summary>\n1. Task Overview:\n   - earlier work\n2. Progress:\n   - nothing committed\n</summary>";

function realUser(content: ModelMessageContent): RuntimeMessageEntry {
  return { message: { role: "user", content }, metadata: realUserRuntimeMetadata() };
}

function syntheticUser(content: string, source: RuntimeMessageSource): RuntimeMessageEntry {
  return { message: { role: "user", content }, metadata: { source } };
}

function assistant(content: string): RuntimeMessageEntry {
  return { message: { role: "assistant", content } };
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

/** 期望的区块：标题加从 1 编号的请求；多行请求的后续行缩进 3 个空格，空行写成只有空格的行。 */
function block(...requests: string[]): string {
  return [
    TITLE,
    ...requests.map((request, index) => `${index + 1}. ${request.replaceAll("\n", "\n   ")}`),
  ].join("\n");
}

/** 按规格 5.3 的解析规则从摘要正文里取出请求；摘要里没有区块时返回空数组。 */
function userRequestsOf(summaryText: string): string[] {
  const lines = summaryText.split("\n");
  const start = lines.indexOf(TITLE);
  if (start < 0) return [];
  const requests: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^(\d+)\. (.*)$/.exec(line);
    if (item) {
      requests.push(item[2]!);
      continue;
    }
    if (line.startsWith(" ") && requests.length > 0) {
      requests[requests.length - 1] += `\n${line.slice(3)}`;
      continue;
    }
    break;
  }
  return requests;
}

function messageText(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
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

/** 一个绑定了记录型会话存储的 Runtime：摘要请求返回固定摘要，普通请求返回固定回复。 */
function createCompactRuntime(sessionId: SessionId, store = createRecordingMessageStore()) {
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      systemPrompt: "You are a compact user requests test agent.",
      titleGeneration: { enabled: false },
      modelStreaming: "off",
    },
    {
      sessionStore: store as never,
      eventStore: createTestSessionEventStore(),
      modelFactory: createTestModelFactory({
        generateText: async (request: ModelRequest) =>
          stopResult(
            messageText(request.messages.at(-1)?.content).includes("create a detailed summary")
              ? MODEL_SUMMARY
              : "normal response",
            10,
          ),
      }),
    },
  );
  return { runtime, store };
}

describe("buildCompactUserRequestsBlock sources", () => {
  it("returns an empty string when no entry is a real user message", () => {
    const entries: RuntimeMessageEntry[] = [
      { message: { role: "system", content: "system prompt" } },
      assistant("a reply"),
      {
        message: {
          role: "tool",
          content: "tool output that looks like a request",
          toolCallId: "call-1",
          toolName: "Read",
          isError: false,
        },
      },
      systemReminderAttachmentEntry("relevant_memory", "remembered request"),
      syntheticUser("background notice", "legacy_synthetic"),
      syntheticUser("[Request interrupted by user]", "interrupt_marker"),
      syntheticUser("Output token limit hit. Resume directly.", "output_token_continuation"),
      syntheticUser("shared context", "shared_context"),
      { message: { role: "user", content: "old history without a source" } },
      realUser([{ type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,AAAA" }]),
      realUser("<system-reminder>\nOnly an injected reminder.\n</system-reminder>"),
      realUser(" \r\n\t "),
    ];

    expect(buildCompactUserRequestsBlock(entries)).toBe("");
    expect(buildCompactUserRequestsBlock([])).toBe("");
  });

  it("lists the real user messages in order and keeps their text verbatim", () => {
    const multiline = "first line\nsecond line\n\nfourth line\n  indented line";

    expect(
      buildCompactUserRequestsBlock([
        realUser("create a branch"),
        assistant("done"),
        realUser(multiline),
        realUser("switch to it"),
      ]),
    ).toBe(block("create a branch", multiline, "switch to it"));
  });

  it("strips injected system reminders, unifies line breaks and trims the text", () => {
    expect(
      buildCompactUserRequestsBlock([
        realUser(
          "<system-reminder>\nAttached file: notes.txt\n</system-reminder>\r\n\r\n  keep the handlers small\r\nand tested  ",
        ),
        realUser("read <system-reminder>clock\nit is late</system-reminder> the file"),
      ]),
    ).toBe(block("keep the handlers small\nand tested", "read  the file"));
  });

  it("takes only the text blocks of a user message", () => {
    expect(
      buildCompactUserRequestsBlock([
        realUser([
          { type: "text", text: "<system-reminder>\nAttached file: a.txt\n</system-reminder>" },
          { type: "text", text: "summarize the attachment" },
          { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
          { type: "file", mediaType: "text/plain", name: "notes.txt", text: "attachment body" },
        ]),
      ]),
    ).toBe(block("summarize the attachment"));
  });
});

describe("buildCompactUserRequestsBlock inheritance", () => {
  it("puts the requests inherited from the previous summary before the new ones", () => {
    expect(
      buildCompactUserRequestsBlock([
        previousSummary(
          `${SUMMARY_OPENING}\n\n${block("earlier request")}\n\nSummary:\n1. Task Overview:\n   - earlier work`,
        ),
        realUser("newer request"),
        assistant("done"),
      ]),
    ).toBe(block("earlier request", "newer request"));
  });

  it("reads the block from the last summary message only", () => {
    expect(
      buildCompactUserRequestsBlock([
        previousSummary(
          `${SUMMARY_OPENING}\n\n${block("from the first summary")}\n\nSummary:\nabc`,
        ),
        realUser("middle request"),
        previousSummary(
          `${SUMMARY_OPENING}\n\n${block("from the second summary")}\n\nSummary:\ndef`,
        ),
        realUser("latest request"),
      ]),
    ).toBe(block("from the second summary", "middle request", "latest request"));
  });

  it("does not inherit from entries that only look like a summary", () => {
    const lookAlike = `${SUMMARY_OPENING}\n\n${block("not inherited")}\n\nSummary:\nabc`;

    expect(
      buildCompactUserRequestsBlock([
        // 来源不是 legacy_synthetic。
        syntheticUser(lookAlike, "shared_context"),
        // 角色不是 user。
        {
          message: { role: "assistant", content: lookAlike },
          metadata: legacySyntheticRuntimeMetadata(),
        },
        // 正文不是以摘要消息的开场说明开头。
        syntheticUser(`Notes:\n${lookAlike}`, "legacy_synthetic"),
      ]),
    ).toBe("");
  });

  it("returns an empty string when the previous summary has no block and nothing new arrives", () => {
    expect(
      buildCompactUserRequestsBlock([
        previousSummary(`${SUMMARY_OPENING}\n\nSummary:\nabc`),
        assistant("done"),
      ]),
    ).toBe("");
  });

  it("stops at the blank line after the block", () => {
    // 摘要正文里顶格的编号行不是用户请求。
    expect(
      buildCompactUserRequestsBlock([
        previousSummary(
          `${SUMMARY_OPENING}\n\n${block("real request")}\n\nSummary:\n1. Task Overview:\n   - not a request\n2. Progress:\n   - neither is this`,
        ),
      ]),
    ).toBe(block("real request"));
  });

  it("round-trips every request through the summary message built by buildCompactSummaryMessage", () => {
    const requests = [
      "first line\nsecond line\n\nfourth line\n  indented line",
      "1. looks like a numbered line\n   and continues",
      "trailing spaces stay  \n\t tab-indented",
    ];
    const first = buildCompactUserRequestsBlock(requests.map(realUser));
    const summaryMessage = buildCompactSummaryMessage("Summary:\nabc", {
      suppressFollowup: true,
      userRequests: first,
    });

    // buildCompactSummaryMessage 的开场说明就是继承时认出上一条摘要的依据。
    expect(summaryMessage.startsWith(SUMMARY_OPENING)).toBe(true);
    expect(userRequestsOf(summaryMessage)).toEqual(requests);
    expect(
      buildCompactUserRequestsBlock([previousSummary(summaryMessage), realUser("later request")]),
    ).toBe(`${first}\n4. later request`);
  });
});

describe("buildCompactUserRequestsBlock limits", () => {
  it("merges duplicate requests at the position of their last occurrence", () => {
    expect(buildCompactUserRequestsBlock(["a", "b", "a", "c", "b"].map(realUser))).toBe(
      block("a", "c", "b"),
    );
  });

  it("moves a request the user repeats later behind the ones inherited earlier", () => {
    expect(
      buildCompactUserRequestsBlock([
        previousSummary(`${SUMMARY_OPENING}\n\n${block("repeat me", "first")}\n\nSummary:\nabc`),
        realUser("repeat me"),
      ]),
    ).toBe(block("first", "repeat me"));
  });

  it("keeps only the 20 most recent requests", () => {
    const requests = Array.from({ length: 25 }, (_, index) => `request ${index + 1}`);

    expect(buildCompactUserRequestsBlock(requests.map(realUser))).toBe(
      block(...requests.slice(-20)),
    );
  });

  it.each([
    {
      name: "ASCII",
      atLimit: "x".repeat(1_500),
      overLimit: "x".repeat(1_503),
      kept: "x".repeat(1_488),
    },
    {
      name: "Chinese",
      atLimit: "中".repeat(750),
      overLimit: "中".repeat(751),
      kept: "中".repeat(744),
    },
  ])(
    "truncates a request over 500 tokens ($name) and leaves one at the limit alone",
    ({ atLimit, overLimit, kept }) => {
      // 1500 个 ASCII 字符是 500 token；中文按两个字符计，750 个也是 500 token。
      const [atLimitRequest, truncated] = userRequestsOf(
        buildCompactUserRequestsBlock([realUser(atLimit), realUser(overLimit)]),
      );

      expect(atLimitRequest).toBe(atLimit);
      // 截断标记算在单条上限内：截断后的条目正好 500 token。
      expect(truncated).toBe(`${kept}${TRUNCATED}`);
      expect(estimateTokens(truncated!)).toBe(500);
    },
  );

  it("does not truncate an inherited request a second time", () => {
    const once = buildCompactUserRequestsBlock([realUser("x".repeat(3_000))]);
    const twice = buildCompactUserRequestsBlock([
      previousSummary(`${SUMMARY_OPENING}\n\n${once}\n\nSummary:\nabc`),
      realUser("later request"),
    ]);

    expect(twice).toBe(`${once}\n2. later request`);
    expect(twice.match(/…\[truncated\]/g)).toHaveLength(1);
  });

  it.each([
    { perRequest: 1_500, count: 5, dropped: 1 },
    { perRequest: 600, count: 12, dropped: 2 },
  ])(
    "drops the $dropped oldest of $count requests of $perRequest characters over the 2000-token total",
    ({ perRequest, count, dropped }) => {
      const requests = Array.from({ length: count }, (_, index) =>
        String.fromCharCode(97 + index).repeat(perRequest),
      );

      expect(buildCompactUserRequestsBlock(requests.map(realUser))).toBe(
        block(...requests.slice(dropped)),
      );
      const kept = userRequestsOf(buildCompactUserRequestsBlock(requests.map(realUser)));
      expect(
        kept.reduce((total, request) => total + estimateTokens(request), 0),
      ).toBeLessThanOrEqual(2_000);
    },
  );
});

describe("buildCompactSummaryMessage placement", () => {
  const formatted = formatCompactSummary(MODEL_SUMMARY);

  it("places the block after the opening sentence and before the summary", () => {
    const withoutBlock = buildCompactSummaryMessage(formatted, { suppressFollowup: true });

    expect(
      buildCompactSummaryMessage(formatted, {
        suppressFollowup: true,
        userRequests: block("first request"),
      }),
    ).toBe(
      `${SUMMARY_OPENING}\n\n${block("first request")}${withoutBlock.slice(SUMMARY_OPENING.length)}`,
    );
  });

  it("leaves the message byte-identical when no block is passed", () => {
    expect(buildCompactSummaryMessage(formatted)).toBe(`${SUMMARY_OPENING}\n\n${formatted}`);
    expect(buildCompactSummaryMessage(formatted, { userRequests: "" })).toBe(
      `${SUMMARY_OPENING}\n\n${formatted}`,
    );
    expect(
      buildCompactSummaryMessage(formatted, {
        preservedMessagesKept: true,
        replStateCleared: true,
        suppressFollowup: true,
      }),
    ).toBe(
      buildCompactSummaryMessage(formatted, {
        preservedMessagesKept: true,
        replStateCleared: true,
        suppressFollowup: true,
        userRequests: "",
      }),
    );
  });
});

describe("User Requests in the runtime", () => {
  it("lists the compacted requests in the summary message before the summary", async () => {
    const { runtime, store } = createCompactRuntime(createSessionId("user-requests-runtime"));
    await runtime.executeTurn("first request");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");

    const [summaryMessage] = summaryMessages(runtime);
    const withoutBlock = buildCompactSummaryMessage(formatCompactSummary(MODEL_SUMMARY), {
      suppressFollowup: true,
    });
    expect(summaryMessage).toBe(
      `${SUMMARY_OPENING}\n\n${block("first request", "second request")}${withoutBlock.slice(SUMMARY_OPENING.length)}`,
    );
    expect(summaryMessage!.indexOf(TITLE)).toBeGreaterThan(
      summaryMessage!.indexOf(SUMMARY_OPENING),
    );
    expect(summaryMessage!.indexOf("Summary:")).toBeGreaterThan(summaryMessage!.indexOf(TITLE));

    // UI 展示用的摘要正文没有区块；区块只在摘要记录的文本 part 里，冷恢复读回的是这一份。
    const [record] = (await store.messages()).filter((message) =>
      message.parts.some((part) => part.type === "compaction" && part.compactBoundary),
    );
    expect(record.info.summary.body).toBe(formatCompactSummary(MODEL_SUMMARY));
    expect(record.parts.find((part) => part.type === "text").text).toBe(summaryMessage);
  });

  it("keeps the first request verbatim after three consecutive full compacts", async () => {
    const { runtime } = createCompactRuntime(createSessionId("user-requests-three-compacts"));
    await runtime.executeTurn("first request");
    await runtime.executeTurn("second request");
    await runtime.executeTurn("/compact");
    await runtime.executeTurn("third request");
    await runtime.executeTurn("/compact");
    await runtime.executeTurn("fourth request");
    await runtime.executeTurn("/compact");

    expect(summaryMessages(runtime)).toHaveLength(1);
    expect(userRequestsOf(summaryMessages(runtime)[0]!)).toEqual([
      "first request",
      "second request",
      "third request",
      "fourth request",
    ]);
  });

  it("keeps the first request across a cold restore between two compacts", async () => {
    const sessionId = createSessionId("user-requests-cold-restore");
    const live = createCompactRuntime(sessionId);
    await live.runtime.executeTurn("first request");
    await live.runtime.executeTurn("second request");
    await live.runtime.executeTurn("/compact");
    await live.runtime.executeTurn("third request");

    const coldStore = createRecordingMessageStore();
    await coldStore.createSession(structuredClone(await live.store.getSession(sessionId)));
    coldStore.savedMessages.push(...structuredClone(live.store.savedMessages));
    coldStore.savedParts.push(...structuredClone(live.store.savedParts));
    const cold = createCompactRuntime(sessionId, coldStore);
    await cold.runtime.resumeFromStore();

    // 冷恢复读回的真实用户消息仍是 real_user，上一条摘要仍是 legacy_synthetic，正文原样。
    const restored = messageEntries(cold.runtime);
    expect(
      restored
        .filter((entry) => entry.metadata?.source === "real_user")
        .map((entry) => entry.message.content),
    ).toEqual(["third request"]);
    expect(
      restored
        .filter((entry) => entry.metadata?.source === "legacy_synthetic")
        .map((entry) => entry.message.content),
    ).toEqual(summaryMessages(live.runtime));

    await live.runtime.executeTurn("/compact");
    await cold.runtime.executeTurn("/compact");
    for (const runtime of [live.runtime, cold.runtime]) {
      expect(userRequestsOf(summaryMessages(runtime)[0]!)).toEqual([
        "first request",
        "second request",
        "third request",
      ]);
    }
  });

  it("keeps the summary message unchanged when the compacted history has no real user message", async () => {
    const sessionId = createSessionId("user-requests-no-user-message");
    const { runtime } = createCompactRuntime(sessionId);
    await runtime.executeTurn("seed turn");
    const history = (runtime as unknown as { messageHistory: MessageHistoryImpl }).messageHistory;
    const prefixCount = countContextPrefixMessages(history.toRuntimeEntries());
    history.replaceMessages([
      ...history.toRuntimeEntries().slice(0, prefixCount),
      syntheticUser("task notification one", "legacy_synthetic"),
      assistant("ack one"),
      syntheticUser("task notification two", "shared_context"),
      assistant("ack two"),
    ]);

    await compactActiveConversation.call(
      runtime as never,
      undefined,
      createRootTraceContext({ sessionId }),
      [],
      { trigger: CompactTrigger.Manual },
    );

    const [summaryMessage] = summaryMessages(runtime);
    expect(summaryMessage).toBe(
      buildCompactSummaryMessage(formatCompactSummary(MODEL_SUMMARY), { suppressFollowup: true }),
    );
    expect(summaryMessage).not.toContain(TITLE);
  });

  it("gives each runtime only its own requests", async () => {
    const first = createCompactRuntime(createSessionId("user-requests-first"));
    const second = createCompactRuntime(createSessionId("user-requests-second"));
    for (const [runtime, name] of [
      [first.runtime, "first"],
      [second.runtime, "second"],
    ] as const) {
      await runtime.executeTurn(`${name} runtime request one`);
      await runtime.executeTurn(`${name} runtime request two`);
      await runtime.executeTurn("/compact");
    }

    const [firstSummary] = summaryMessages(first.runtime);
    const [secondSummary] = summaryMessages(second.runtime);
    expect(userRequestsOf(firstSummary!)).toEqual([
      "first runtime request one",
      "first runtime request two",
    ]);
    expect(userRequestsOf(secondSummary!)).toEqual([
      "second runtime request one",
      "second runtime request two",
    ]);
    expect(firstSummary).not.toContain("second runtime request");
    expect(secondSummary).not.toContain("first runtime request");
  });
});
