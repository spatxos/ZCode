import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CompactTrigger,
  SessionEventType,
  createSessionId,
  type CompactBoundaryPayload,
  type ReadTextOutput,
} from "@zcode/contracts";
import type { AutoCompactPolicyConfig } from "../src/compact/index.js";
import {
  buildPostCompactFileRestore,
  resolveFileRestoreAutoCompactThreshold,
  resolvePostCompactMaxTotalTokens,
  type PostCompactFileRead,
} from "../src/runtime/helpers/compact-post-reminders.js";
import { createReadFileStatePathKey } from "../src/tool/read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "../src/tool/types.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory, createTestRuntimeModel } from "./test-runtime-model.js";

const root = "/budget-restore";
const unitFiles = {
  middle: `${root}/src/middle.ts`,
  newest: `${root}/src/newest.ts`,
  oldest: `${root}/src/oldest.ts`,
};

/** 三个同样大小的文件，最新在前；正文只有一行，token 数就是字符数除以 3。 */
async function restoreFiles(
  fileTokens: number,
  input: { autoCompactThreshold?: number; maxFileTokens?: number; maxTotalTokens?: number },
) {
  const content = "x".repeat(3 * fileTokens);
  return buildPostCompactFileRestore({
    ...input,
    readFiles: perFile(async (filePath) => textRead(filePath, content)),
    readFileState: createState([
      entry(unitFiles.oldest, { mtimeMs: 1, sourceTool: "Read" }),
      entry(unitFiles.middle, { mtimeMs: 2, sourceTool: "Read" }),
      entry(unitFiles.newest, { mtimeMs: 3, sourceTool: "Read" }),
    ]),
  });
}

function restoredPaths(restore: { readFileStateEntries: ReadFileStateEntry[] }): string[] {
  return restore.readFileStateEntries.map((entry) => entry.path);
}

describe("post-compact file restore budget", () => {
  it.each([
    { threshold: 100_000, budget: 25_000 },
    { threshold: 20_000, budget: 8_000 },
    { threshold: 32_000, budget: 8_000 },
    { threshold: 32_004, budget: 8_001 },
    { threshold: 199_999, budget: 49_999 },
    { threshold: 200_000, budget: 50_000 },
    { threshold: 400_000, budget: 50_000 },
    { threshold: undefined, budget: 50_000 },
    { threshold: 0, budget: 50_000 },
    { threshold: -1, budget: 50_000 },
    { threshold: Number.NaN, budget: 50_000 },
    { threshold: Number.POSITIVE_INFINITY, budget: 50_000 },
  ])("sets the budget to $budget for threshold $threshold", ({ threshold, budget }) => {
    expect(resolvePostCompactMaxTotalTokens(threshold)).toBe(budget);
  });

  it("keeps the default-window budget above the largest possible restore", () => {
    // 200K 窗口的基础阈值是 166_000，预算是 41_500；补回最多 5 个文件、每个 5_000 token，
    // 一共 25_000。所以不配置覆盖项时没有文件会因总预算被丢掉，与改动前写死 50_000 的结果相同。
    expect(resolvePostCompactMaxTotalTokens(166_000)).toBe(41_500);
  });

  describe("applies the budget when selecting files", () => {
    // 每个文件约 20K token（正文 20_000 加调用说明与行号）；单文件上限放宽到 25_000，正文才会被补回。
    const LARGE_FILE_TOKENS = 20_000;
    const LARGE_FILE_INPUT = { maxFileTokens: 25_000 };

    it.each([
      { budget: 8_000, label: "a 20K threshold", restored: [], threshold: 20_000 },
      {
        budget: 25_000,
        label: "a 100K threshold",
        restored: [unitFiles.newest],
        threshold: 100_000,
      },
      {
        budget: 50_000,
        label: "a 400K threshold",
        restored: [unitFiles.newest, unitFiles.middle],
        threshold: 400_000,
      },
      {
        budget: 50_000,
        label: "no threshold",
        restored: [unitFiles.newest, unitFiles.middle],
        threshold: undefined,
      },
    ])(
      "restores the same files as an explicit budget of $budget with $label",
      async ({ budget, restored, threshold }) => {
        const fromThreshold = await restoreFiles(LARGE_FILE_TOKENS, {
          ...LARGE_FILE_INPUT,
          autoCompactThreshold: threshold,
        });
        expect(restoredPaths(fromThreshold)).toEqual(restored);

        // 与显式传入这个预算时的结果逐项相同，说明生效的就是它。
        expect(fromThreshold).toEqual(
          await restoreFiles(LARGE_FILE_TOKENS, { ...LARGE_FILE_INPUT, maxTotalTokens: budget }),
        );
      },
    );

    it("caps the budget at 50_000 even for a 400K threshold", async () => {
      const capped = await restoreFiles(LARGE_FILE_TOKENS, {
        ...LARGE_FILE_INPUT,
        autoCompactThreshold: 400_000,
      });
      // 不封顶的话三个都放得下。
      const uncapped = await restoreFiles(LARGE_FILE_TOKENS, {
        ...LARGE_FILE_INPUT,
        maxTotalTokens: 100_000,
      });

      expect(capped.readFileStateEntries).toHaveLength(2);
      expect(uncapped.readFileStateEntries).toHaveLength(3);
    });

    it("raises a low threshold's budget to the 8000 floor", async () => {
      // 每个文件约 3.5K token：两个放得下，三个放不下。按 25% 裸算只有 5_000，只放得下一个。
      const restore = await restoreFiles(3_500, { autoCompactThreshold: 20_000 });

      expect(restoredPaths(restore)).toEqual([unitFiles.newest, unitFiles.middle]);
    });

    it("lets an explicit maxTotalTokens win over the derived budget", async () => {
      // 按阈值 20_000 现算是 8_000，一个都放不下；显式预算 20_200 放得下最新的一个。
      const restore = await restoreFiles(LARGE_FILE_TOKENS, {
        ...LARGE_FILE_INPUT,
        autoCompactThreshold: 20_000,
        maxTotalTokens: 20_200,
      });

      expect(restoredPaths(restore)).toEqual([unitFiles.newest]);
    });
  });
});

describe("file restore threshold resolution", () => {
  const unusedModel = () => async (): Promise<never> => {
    throw new Error("补回阈值只读模型属性，不应发起模型请求");
  };
  const model = createTestRuntimeModel({
    contextWindow: 200_000,
    generateText: unusedModel(),
  });

  it("prefers the decision threshold passed by auto compact", () => {
    // 配置里的 16_000 不参与：自动压缩已经在决策里算过阈值。
    const runtime = { config: { compact: { thresholdTokensOverride: 16_000 } } };

    expect(
      resolveFileRestoreAutoCompactThreshold(runtime, { autoCompactThreshold: 100_000, model }),
    ).toBe(100_000);
  });

  it.each([
    { compact: undefined, threshold: 166_000 },
    { compact: { thresholdPercentOverride: 50 }, threshold: 83_000 },
    { compact: { thresholdTokensOverride: 16_000 }, threshold: 16_000 },
  ])(
    "derives the threshold from the compact model and the runtime config",
    ({ compact, threshold }) => {
      // 手动 /compact 与溢出恢复不带决策阈值：按本次压缩用的模型和 Runtime 配置现算。
      expect(resolveFileRestoreAutoCompactThreshold({ config: { compact } }, { model })).toBe(
        threshold,
      );
    },
  );

  it("returns undefined when neither a threshold nor a model is available", () => {
    expect(
      resolveFileRestoreAutoCompactThreshold(
        { config: { compact: { thresholdTokensOverride: 16_000 } } },
        {},
      ),
    ).toBeUndefined();
  });

  it("passes a non-positive derived threshold through, which keeps the 50_000 budget", () => {
    // 窗口 20K、输出上限 32K：有效窗口是 0，阈值也跟着是 0。
    const tinyModel = createTestRuntimeModel({
      contextWindow: 20_000,
      generateText: unusedModel(),
    });
    const threshold = resolveFileRestoreAutoCompactThreshold({ config: {} }, { model: tinyModel });

    expect(threshold).toBe(0);
    expect(resolvePostCompactMaxTotalTokens(threshold)).toBe(50_000);
  });
});

describe("file restore budget in the runtime", () => {
  // Windows 上 /tmp/... 会被规范化成 \tmp\...，和内存文件系统的键对不上；这里用解析后的绝对路径。
  const workspace = resolve("/zcode-post-compact-restore-budget");
  const livePaths = {
    middle: join(workspace, "src", "middle.ts"),
    newest: join(workspace, "src", "newest.ts"),
    oldest: join(workspace, "src", "oldest.ts"),
  };
  type LiveFile = keyof typeof livePaths;
  // 400 行、每行 29 个字符：正文 4_000 token，低于单文件上限 5_000；补回时带行号，约 4_500 token。
  const fileBody = `${"x".repeat(29)}\n`.repeat(400);

  function messageText(content: unknown): string {
    return typeof content === "string" ? content : JSON.stringify(content ?? "");
  }

  /** 两轮正常对话后写入三条 Read 记录，再压缩一次；返回压缩边界和压缩后 live 表里的文件。 */
  async function compactAndRestore(input: {
    compact?: AutoCompactPolicyConfig;
    reportedInputTokens?: number;
    trigger: "auto" | "manual";
  }): Promise<{ boundary?: CompactBoundaryPayload; restored: string[] }> {
    const sessionId = createSessionId(`restore-budget-${input.trigger}`);
    const eventStore = createTestSessionEventStore();
    let normalResponseCount = 0;
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        ...(input.compact ? { compact: input.compact } : {}),
        mode: "yolo",
        systemPrompt: "You are a file restore budget test agent.",
        workingDirectory: workspace,
      },
      {
        eventStore,
        fileSystemPort: new MemoryFileSystem({
          [livePaths.middle]: fileBody,
          [livePaths.newest]: fileBody,
          [livePaths.oldest]: fileBody,
        }),
        modelFactory: createTestModelFactory({
          async generateText(request) {
            if (
              messageText(request.messages.at(-1)?.content).includes("create a detailed summary")
            ) {
              return {
                finishReason: "stop",
                text: "<summary>Restore budget summary.</summary>",
                usage: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
              };
            }
            normalResponseCount++;
            // 第二轮的回复上报一个很大的输入 token 数，下一轮请求前才会触发自动压缩。
            const inputTokens = normalResponseCount === 2 ? (input.reportedInputTokens ?? 3) : 3;
            return {
              finishReason: "stop",
              text: `normal response ${normalResponseCount}`,
              usage: { inputTokens, outputTokens: 1, totalTokens: inputTokens + 1 },
            };
          },
        }),
      },
    );

    const readFileState = (runtime as unknown as { readFileState: ReadFileStateMap }).readFileState;
    await runtime.executeTurn("first setup");
    await runtime.executeTurn("second setup");
    for (const [index, path] of [livePaths.oldest, livePaths.middle, livePaths.newest].entries()) {
      readFileState.set(createReadFileStatePathKey(path), {
        content: `cached view of ${path}`,
        isPartialView: false,
        mtimeMs: index + 1,
        path,
        readAt: new Date(1_000),
        sourceTool: "Read",
      });
    }
    await runtime.executeTurn(input.trigger === "manual" ? "/compact" : "continue");

    const events = await eventStore.getEvents(sessionId);
    const boundary = events.find((event) => event.type === SessionEventType.CompactBoundary)
      ?.payload as CompactBoundaryPayload | undefined;
    return { boundary, restored: [...readFileState.values()].map((entry) => entry.path) };
  }

  it.each([
    { budget: 8_000, compact: { thresholdTokensOverride: 16_000 }, names: ["newest"] },
    { budget: 10_500, compact: { thresholdTokensOverride: 42_000 }, names: ["middle", "newest"] },
    { budget: 41_500, compact: undefined, names: ["oldest", "middle", "newest"] },
  ] satisfies ReadonlyArray<{
    budget: number;
    compact: AutoCompactPolicyConfig | undefined;
    names: LiveFile[];
  }>)(
    "manual /compact restores $names with the budget derived from the runtime config",
    async ({ compact, names }) => {
      const result = await compactAndRestore({ compact, trigger: "manual" });

      expect(result.boundary).toBeDefined();
      expect(result.restored).toEqual(names.map((name) => livePaths[name]));
    },
  );

  it.each([
    {
      compact: { thresholdTokensOverride: 16_000 },
      names: ["newest"],
      reportedInputTokens: 16_500,
      threshold: 16_000,
    },
    {
      compact: { thresholdTokensOverride: 42_000 },
      names: ["middle", "newest"],
      reportedInputTokens: 42_500,
      threshold: 42_000,
    },
    {
      compact: undefined,
      names: ["oldest", "middle", "newest"],
      reportedInputTokens: 166_500,
      threshold: 166_000,
    },
  ] satisfies ReadonlyArray<{
    compact: AutoCompactPolicyConfig | undefined;
    names: LiveFile[];
    reportedInputTokens: number;
    threshold: number;
  }>)(
    "auto compact restores $names with the decision threshold",
    async ({ compact, names, reportedInputTokens, threshold }) => {
      const result = await compactAndRestore({ compact, reportedInputTokens, trigger: "auto" });

      expect(result.boundary).toMatchObject({
        autoCompactThreshold: threshold,
        trigger: CompactTrigger.Auto,
      });
      expect(result.restored).toEqual(names.map((name) => livePaths[name]));
    },
  );
});

function perFile(read: (filePath: string) => Promise<PostCompactFileRead>) {
  return (filePaths: readonly string[]) => Promise.all(filePaths.map(read));
}

function createState(entries: ReadFileStateEntry[]): ReadFileStateMap {
  const state: ReadFileStateMap = new Map();
  for (const item of entries) state.set(createReadFileStatePathKey(item.path), item);
  return state;
}

function entry(path: string, overrides: Partial<ReadFileStateEntry> = {}): ReadFileStateEntry {
  return {
    content: `cached ${path}`,
    isPartialView: false,
    path,
    readAt: new Date(1),
    ...overrides,
  };
}

function textRead(filePath: string, content: string): PostCompactFileRead {
  const lineCount = content.split("\n").length;
  const output: ReadTextOutput = {
    content,
    filePath,
    numLines: lineCount,
    startLine: 1,
    totalLines: lineCount,
    type: "text",
  };
  return {
    output,
    readFileStateEntry: {
      content,
      isPartialView: false,
      mtimeMs: 1,
      path: filePath,
      readAt: new Date(2),
      revisionId: `rev:${filePath}`,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      sourceTool: "Read",
    },
    type: "text",
  };
}
