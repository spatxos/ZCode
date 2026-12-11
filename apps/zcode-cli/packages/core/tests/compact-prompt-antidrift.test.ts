import { describe, expect, it } from "vitest";
import {
  CompactTrigger,
  ModelErrorCode,
  SessionEventType,
  createSessionId,
  type CompactBoundaryPayload,
  type ModelRequest,
  type ModelResult,
} from "@zcode/contracts";
import {
  buildCompactPrompt,
  mergeCompactInstructions,
  type AutoCompactPolicyConfig,
} from "../src/compact/index.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

const REMINDER =
  "REMINDER: Do NOT call any tools. Respond with plain text only — an <analysis> block followed by a <summary> block. Tool calls will be rejected and you will fail the task.";
const CONFIGURED = "Keep the verified interface signatures.";
const MANUAL = "Focus on the failing tests.";
/** 带这句话的请求让模型报超窗，溢出恢复用例用它当第三轮的输入。 */
const OVERFLOW_INPUT = "trigger provider overflow";

/** 取 `from` 与 `to` 之间的文本；任一标记找不到时返回空串，对应的断言会直接失败。 */
function sliceBetween(text: string, from: string, to: string): string {
  const start = text.indexOf(from);
  if (start < 0) return "";
  const end = text.indexOf(to, start + from.length);
  return end < 0 ? "" : text.slice(start + from.length, end);
}

/** 顶格的编号条目（`2. Pending Tasks: …`），整行保留。 */
function numberedItems(text: string): string[] {
  return [...text.matchAll(/^(\d+)\. (.*)$/gm)].map((match) => `${match[1]}. ${match[2]}`);
}

/** 「Your summary should include the following sections」之后，以 `heading` 开头的那一行。 */
function sectionLine(prompt: string, heading: string): string {
  const sections = sliceBetween(
    prompt,
    "Your summary should include the following sections:",
    "Here's an example of how your output should be structured:",
  );
  const start = sections.indexOf(`\n${heading}`);
  if (start < 0) return "";
  const end = sections.indexOf("\n", start + 1);
  return end < 0 ? sections.slice(start + 1) : sections.slice(start + 1, end);
}

function messageText(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

function contextExceededError(): Error & { code: string } {
  return Object.assign(new Error("provider context window exceeded"), {
    code: ModelErrorCode.ModelContextExceeded,
  });
}

let sessionCount = 0;

/** 两轮对话后触发一次 Full Compact，返回摘要请求的 prompt、落库的压缩边界和第三轮的回复。 */
async function runCompact(input: {
  compact?: AutoCompactPolicyConfig;
  /** 第三轮的输入：手动压缩传 `/compact` 或 `/compact <指令>`。 */
  thirdTurn: string;
  /** 第三轮的普通请求第一次报超窗，走溢出恢复压缩。 */
  overflow?: boolean;
}): Promise<{ boundary?: CompactBoundaryPayload; prompt?: string; response: string }> {
  const sessionId = createSessionId(`compact-custom-instructions-${++sessionCount}`);
  const eventStore = createTestSessionEventStore();
  let normalResponseCount = 0;
  let overflowThrown = false;
  let prompt: string | undefined;
  /** 模型对一次请求的应答：摘要请求返回摘要，普通请求返回固定回复，超窗场景抛错。 */
  const respond = async (request: ModelRequest): Promise<ModelResult> => {
    const lastContent = messageText(request.messages.at(-1)?.content);
    if (lastContent.includes("create a detailed summary")) {
      prompt = lastContent;
      return {
        finishReason: "stop",
        text: "<summary>The summary keeps the latest request.</summary>",
        usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
      };
    }
    // 只在带触发语句的那次请求上抛：不加这个条件，第一轮 setup 就会先报超窗，那时没有可压缩的历史。
    if (input.overflow && lastContent.includes(OVERFLOW_INPUT) && !overflowThrown) {
      overflowThrown = true;
      throw contextExceededError();
    }
    // 第二轮上报的输入 token 越过 16_000，第三轮请求前才会触发自动压缩。
    normalResponseCount++;
    const inputTokens = normalResponseCount === 2 ? 16_500 : 3;
    return {
      finishReason: "stop",
      text: `normal response ${normalResponseCount}`,
      usage: { inputTokens, outputTokens: 1, totalTokens: inputTokens + 1 },
    };
  };
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      ...(input.compact ? { compact: input.compact } : {}),
      systemPrompt: "You are a compact custom instructions test agent.",
    },
    {
      eventStore,
      modelFactory: createTestModelFactory({ generateText: respond }),
    },
  );

  await runtime.executeTurn("first setup");
  await runtime.executeTurn("second setup");
  const result = await runtime.executeTurn(input.thirdTurn);
  const events = await eventStore.getEvents(sessionId);
  const boundary = events.find((event) => event.type === SessionEventType.CompactBoundary)
    ?.payload as CompactBoundaryPayload | undefined;

  return { boundary, prompt, response: result.response };
}

describe("compact prompt template", () => {
  const prompt = buildCompactPrompt(undefined);

  it("lists the seven sections in the example summary", () => {
    const example = sliceBetween(prompt, "<example>", "</example>");
    const summary = sliceBetween(example, "<summary>", "</summary>");

    expect(numberedItems(summary)).toEqual([
      "1. Task Overview:",
      "2. Progress:",
      "3. Key Findings & Verified Interfaces:",
      "4. Errors & Fixes:",
      "5. Active Context:",
      "6. Next Steps:",
      "7. Commitments & Hard Constraints:",
    ]);
  });

  it.each([
    { heading: "1. Task Overview:", details: ["core goal", "what counts as done"] },
    {
      heading: "2. Progress:",
      details: ["Commits already made", "uncommitted changes still in the working tree"],
    },
    {
      heading: "3. Key Findings & Verified Interfaces:",
      details: [
        "File paths that were verified",
        "interface or method signatures",
        "rules that must stay consistent across files",
      ],
    },
    { heading: "4. Errors & Fixes:", details: ["root cause", "fix that was verified"] },
    {
      heading: "5. Active Context:",
      details: [
        "files being worked on",
        "current branch",
        "uncommitted dirty files in the working tree that must be kept",
      ],
    },
    { heading: "6. Next Steps:", details: ["directly continue the current task"] },
    {
      heading: "7. Commitments & Hard Constraints:",
      details: [
        "explicitly required or forbade",
        "deployment boundaries",
        "how it is verified",
        "Carry these over from an earlier summary",
        "do not re-transcribe global rules from the system prompt or AGENTS.md-style instruction files",
        "reference such files by name at most",
      ],
    },
  ])("requires $heading to cover its content", ({ heading, details }) => {
    const line = sectionLine(prompt, heading);

    expect(line.startsWith(heading)).toBe(true);
    for (const detail of details) expect(line).toContain(detail);
  });

  it("tells the model to carry an earlier summary forward instead of dropping it silently", () => {
    expect(prompt).toContain("Carry earlier summaries forward.");
    expect(prompt).toContain(
      "keep every constraint that has not been cancelled or superseded, every interface that was already verified, and the list of uncommitted files that must be kept.",
    );
    expect(prompt).toContain("Never drop one of them silently.");
    expect(prompt).toContain(
      "only when the messages after that summary show it is no longer true, and say so.",
    );
  });

  it("tells the model not to paste source code into the summary", () => {
    expect(prompt).toContain(
      "Keep the summary compact: do not paste full code snippets or long file contents into it — give a code location as the file path plus the symbol name or line range.",
    );
  });

  // 2026-12-11 压测发现：模型把每轮常驻注入的整篇全局 AGENTS.md 逐字抄进第 7 段，
  // 摘要多出约 2,000 token 的纯重复；这条指示只允许按文件名引用常驻规则（票 11）。
  it("keeps resident instruction files out of the commitments section", () => {
    expect(prompt).toContain(
      "Only include commitments the user stated in this conversation or that an earlier summary carried over",
    );
    expect(prompt).toContain(
      "do not re-transcribe global rules from the system prompt or AGENTS.md-style instruction files, which are re-injected every turn",
    );
    expect(prompt).toContain("reference such files by name at most");
  });

  it("keeps the nine analysis steps and the fragments the existing prompt test pins", () => {
    const checklist = sliceBetween(
      prompt,
      "In your analysis process:",
      "Your summary should include the following sections:",
    );
    // 每一条取到第一个冒号或句号为止，即条目标题。
    const headings = [...checklist.matchAll(/^(\d+)\. ([^:\n]+?)[:.]/gm)].map(
      (match) => `${match[1]}. ${match[2]}`,
    );

    expect(headings).toEqual([
      "1. Chronologically analyze each message and section of the conversation",
      "2. Carry earlier summaries forward",
      "3. Task Overview and Progress",
      "4. Key Findings & Verified Interfaces, and Errors & Fixes",
      "5. Active Context and Current Work",
      "6. All user messages",
      "7. Pending Tasks",
      "8. Optional Next Step",
      "9. Double-check for technical accuracy and completeness, addressing each required element thoroughly",
    ]);
    expect(prompt).toContain(
      "Chronologically analyze each message and section of the conversation.",
    );
    expect(prompt).toContain("Preserve any security-relevant instructions or constraints verbatim");
    // 用户消息归属说明在第 6 条末尾，后面必须紧跟第 7 条。
    expect(prompt).toContain("approval, or confirmation.\n7. Pending Tasks:");
    expect(prompt).toContain("Current Work");
    expect(prompt).toContain("Optional Next Step");
    expect(prompt).toContain("full code snippets");
    expect(prompt).toContain("Here's an example of how your output should be structured:");
    expect(prompt).toContain(
      "There may be additional summarization instructions provided in the included context.",
    );
  });

  it("keeps the text-only frame and the analysis-then-summary contract", () => {
    expect(prompt.startsWith("CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.")).toBe(
      true,
    );
    expect(prompt).toContain("Tool calls will be REJECTED and will waste your only turn");
    expect(prompt.endsWith(`</example>\n\n\n${REMINDER}`)).toBe(true);

    const example = sliceBetween(prompt, "<example>", "</example>");
    expect(example.indexOf("<analysis>")).toBe(1);
    expect(example).toContain("\n</analysis>\n\n<summary>\n");
  });
});

describe("mergeCompactInstructions", () => {
  it("returns undefined when both sources are missing or blank", () => {
    expect(mergeCompactInstructions(undefined, undefined)).toBeUndefined();
    expect(mergeCompactInstructions("", "  \n ")).toBeUndefined();
  });

  it("builds no instruction block when neither source has instructions", () => {
    const merged = buildCompactPrompt(mergeCompactInstructions(undefined, undefined));

    expect(merged).toBe(buildCompactPrompt(undefined));
    expect(merged).not.toContain("Additional Instructions:");
  });

  it("treats a blank source as absent and keeps the other one as it is", () => {
    expect(mergeCompactInstructions("  \n ", MANUAL)).toBe(MANUAL);
    expect(mergeCompactInstructions(CONFIGURED, "\t")).toBe(CONFIGURED);
  });

  it("keeps the manual-only prompt byte-identical to the prompt built without a merge", () => {
    expect(buildCompactPrompt(mergeCompactInstructions(undefined, MANUAL))).toBe(
      buildCompactPrompt(MANUAL),
    );
  });

  it("puts the configured instructions first and the manual ones after a blank line", () => {
    expect(mergeCompactInstructions(`  ${CONFIGURED}  `, `\n${MANUAL}\n`)).toBe(
      `${CONFIGURED}\n\n${MANUAL}`,
    );

    const prompt = buildCompactPrompt(mergeCompactInstructions(CONFIGURED, MANUAL));
    expect(
      prompt.endsWith(`\n\nAdditional Instructions:\n${CONFIGURED}\n\n${MANUAL}\n\n${REMINDER}`),
    ).toBe(true);
    expect(prompt.match(/Additional Instructions:/g)).toHaveLength(1);
  });
});

describe("custom instructions in the runtime", () => {
  it("injects the configured instructions into the auto compact prompt", async () => {
    const { boundary, prompt, response } = await runCompact({
      compact: { customInstructions: CONFIGURED, thresholdTokensOverride: 16_000 },
      thirdTurn: "continue",
    });

    expect(response).toBe("normal response 3");
    expect(prompt?.endsWith(`\n\nAdditional Instructions:\n${CONFIGURED}\n\n${REMINDER}`)).toBe(
      true,
    );
    expect(boundary).toMatchObject({ customInstructions: true, trigger: CompactTrigger.Auto });
  });

  it("injects the configured instructions into the reactive compact prompt", async () => {
    const { boundary, prompt, response } = await runCompact({
      compact: { customInstructions: CONFIGURED },
      overflow: true,
      thirdTurn: OVERFLOW_INPUT,
    });

    expect(response).toBe("normal response 3");
    expect(prompt?.endsWith(`\n\nAdditional Instructions:\n${CONFIGURED}\n\n${REMINDER}`)).toBe(
      true,
    );
    expect(boundary).toMatchObject({
      customInstructions: true,
      trigger: CompactTrigger.Reactive,
    });
  });

  it("puts the configured instructions before the manual /compact instructions", async () => {
    const { boundary, prompt } = await runCompact({
      compact: { customInstructions: `  ${CONFIGURED}  ` },
      thirdTurn: `/compact ${MANUAL}`,
    });

    expect(
      prompt?.endsWith(`\n\nAdditional Instructions:\n${CONFIGURED}\n\n${MANUAL}\n\n${REMINDER}`),
    ).toBe(true);
    expect(prompt?.match(/Additional Instructions:/g)).toHaveLength(1);
    expect(boundary).toMatchObject({ customInstructions: true, trigger: CompactTrigger.Manual });
  });

  it("keeps the manual /compact prompt unchanged when no instructions are configured", async () => {
    const { boundary, prompt } = await runCompact({ thirdTurn: `/compact ${MANUAL}` });

    expect(prompt).toBe(buildCompactPrompt(MANUAL));
    expect(boundary).toMatchObject({ customInstructions: true, trigger: CompactTrigger.Manual });
  });

  it.each([
    { name: "manual /compact", thirdTurn: "/compact" },
    { name: "auto compact", compact: { thresholdTokensOverride: 16_000 }, thirdTurn: "continue" },
    { name: "reactive compact", overflow: true, thirdTurn: "trigger provider overflow" },
  ])(
    "emits no instruction block on $name when neither source has instructions",
    async ({ compact, overflow, thirdTurn }) => {
      const { boundary, prompt } = await runCompact({ compact, overflow, thirdTurn });

      expect(prompt).toBe(buildCompactPrompt(undefined));
      expect(boundary).toMatchObject({ customInstructions: false });
    },
  );

  it("gives each runtime only its own configured instructions", async () => {
    const first = await runCompact({
      compact: { customInstructions: "Keep the first runtime's notes." },
      thirdTurn: "/compact",
    });
    const second = await runCompact({
      compact: { customInstructions: "Keep the second runtime's notes." },
      thirdTurn: "/compact",
    });

    expect(
      first.prompt?.endsWith(
        `\n\nAdditional Instructions:\nKeep the first runtime's notes.\n\n${REMINDER}`,
      ),
    ).toBe(true);
    expect(first.prompt).not.toContain("second runtime");
    expect(
      second.prompt?.endsWith(
        `\n\nAdditional Instructions:\nKeep the second runtime's notes.\n\n${REMINDER}`,
      ),
    ).toBe(true);
    expect(second.prompt).not.toContain("first runtime");
  });
});
