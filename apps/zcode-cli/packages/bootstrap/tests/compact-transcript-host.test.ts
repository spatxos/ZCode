import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createConfig } from "@zcode/adapters/config";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import {
  type CompactTranscriptRecord,
  type ModelRequest,
  modelMessageContentToText,
} from "@zcode/contracts";
import { resolveCompactPolicyConfig } from "@zcode/core";
import { contextCompactionSettingsSchema } from "@zcode/shared";
import { describe, expect, it } from "vitest";
import { createNodeCompactTranscriptStore } from "../src/app/compact-transcript-store.js";
import type { ZCodeApp } from "../src/app/types.js";
import {
  createRegistryBackedTestApp,
  createTestProviderRegistry,
} from "./helpers/registry-backed-test-app.js";

// CompactTranscriptPort 的宿主实现（antigravity-style-compaction.md 4.1～4.8）：
// 每个会话一个 JSONL 文件，只追加；宿主补 turnIndex、做尾部去重、返回路径与已归档轮数。
// 后半部分用真实装配出来的 App 触发 Full Compact，确认端口接进了运行时。

const TIMESTAMP = "2026-12-10T08:00:00.000Z";

type Line = Record<string, unknown>;

function record(
  role: CompactTranscriptRecord["role"],
  text: string,
  extra: Partial<CompactTranscriptRecord> = {},
): CompactTranscriptRecord {
  return { startsTurn: false, timestamp: TIMESTAMP, role, text, ...extra };
}

/** 一条真实用户消息：新一轮的第一条记录。 */
const userTurn = (text: string): CompactTranscriptRecord =>
  record("user", text, { startsTurn: true });

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "zcode-compact-transcript-"));
  let failure: unknown;
  try {
    await run(root);
  } catch (error) {
    failure = error;
  }
  try {
    // Windows 上刚关掉的 SQLite 文件可能还占着：带重试删除；删不掉也不盖住用例本身的失败原因。
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    failure ??= error;
  }
  if (failure !== undefined) throw failure;
}

async function readLines(path: string): Promise<Line[]> {
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Line);
}

/** 文件里出现过的轮次，按首次出现的顺序。 */
const turnNumbers = (lines: readonly Line[]): number[] =>
  [...new Set(lines.map((line) => line.turnIndex))].map(Number);

describe("createNodeCompactTranscriptStore", () => {
  it("writes one JSON object per line under <rootDir>/<sessionId>/transcript.jsonl", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });

      const result = await store.appendCompactTranscript({
        sessionId: "sess_a",
        records: [
          userTurn("帮我把恢复预算改成动态的"),
          record("assistant", "先看一下恢复入口。", {
            toolCalls: [{ id: "call_1", name: "Read", input: '{"file_path":"a.ts"}' }],
          }),
          record("tool", "…前 2000 个字符…", {
            toolCallId: "call_1",
            toolName: "Read",
            truncated: true,
            originalChars: 48_213,
            artifactPath: "C:\\data\\artifacts\\s1\\output.txt",
          }),
        ],
      });

      expect(result).toEqual({
        path: join(root, "sess_a", "transcript.jsonl"),
        archivedTurnCount: 1,
      });
      const lines = await readLines(result.path);
      // 键的顺序与规格 4.3 的示例一致。
      expect(lines.map((line) => Object.keys(line))).toEqual([
        ["turnIndex", "timestamp", "role", "startsTurn", "text"],
        ["turnIndex", "timestamp", "role", "text", "toolCalls"],
        [
          "turnIndex",
          "timestamp",
          "role",
          "toolCallId",
          "toolName",
          "text",
          "truncated",
          "originalChars",
          "artifactPath",
        ],
      ]);
      expect(lines).toMatchObject([
        {
          turnIndex: 1,
          timestamp: TIMESTAMP,
          role: "user",
          startsTurn: true,
          text: "帮我把恢复预算改成动态的",
        },
        { turnIndex: 1, role: "assistant", text: "先看一下恢复入口。" },
        { turnIndex: 1, role: "tool", toolCallId: "call_1", toolName: "Read", truncated: true },
      ]);
      // turnIndex 每行都带；startsTurn 只在一轮的第一条出现，其余行没有这个键。
      expect(lines.map((line) => line.turnIndex)).toEqual([1, 1, 1]);
      expect(lines.slice(1).map((line) => "startsTurn" in line)).toEqual([false, false]);
    });
  });

  it("numbers turns from startsTurn and continues after the last turn in the file", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const append = (records: CompactTranscriptRecord[]) =>
        store.appendCompactTranscript({ sessionId: "sess_turns", records });

      await append([userTurn("first"), record("assistant", "reply")]);
      const second = await append([userTurn("second"), record("assistant", "reply")]);
      // 不以 startsTurn 开头的批次接在文件里最后一轮的后面。
      const continuation = await append([
        record("tool", "late result", { toolCallId: "c9", toolName: "Bash" }),
      ]);

      expect(second.archivedTurnCount).toBe(2);
      expect(continuation.archivedTurnCount).toBe(2);
      expect(second.path).toBe(continuation.path);
      const lines = await readLines(second.path);
      expect(lines.map((line) => [line.turnIndex, line.role, "startsTurn" in line])).toEqual([
        [1, "user", true],
        [1, "assistant", false],
        [2, "user", true],
        [2, "assistant", false],
        [2, "tool", false],
      ]);
    });
  });

  it("skips the part of a new batch that repeats the tail of the file", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const append = (records: CompactTranscriptRecord[]) =>
        store.appendCompactTranscript({ sessionId: "sess_overlap", records });
      const firstTurn = [userTurn("first"), record("assistant", "reply")];
      const secondTurn = [userTurn("second"), record("assistant", "reply")];
      const thirdTurn = [userTurn("third"), record("assistant", "reply")];

      await append([...firstTurn, ...secondTurn]);
      // 持久化失败后重新归档：新批次从上一轮的中间开始，重叠部分不再写第二遍，轮数也不多算。
      const retried = await append([record("assistant", "reply"), ...secondTurn, ...thirdTurn]);

      expect(retried.archivedTurnCount).toBe(3);
      const lines = await readLines(retried.path);
      expect(lines.map((line) => line.text)).toEqual([
        "first",
        "reply",
        "second",
        "reply",
        "third",
        "reply",
      ]);
    });
  });

  it("appends the whole batch when nothing overlaps", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const append = (records: CompactTranscriptRecord[]) =>
        store.appendCompactTranscript({ sessionId: "sess_fresh", records });

      await append([userTurn("first"), record("assistant", "same reply")]);
      const result = await append([userTurn("second"), record("assistant", "same reply")]);

      // 正文相同的记录只要前面有不一样的记录隔着，就不是重叠。
      expect(result.archivedTurnCount).toBe(2);
      expect((await readLines(result.path)).map((line) => line.text)).toEqual([
        "first",
        "same reply",
        "second",
        "same reply",
      ]);
    });
  });

  it("leaves the file alone for an empty batch or a batch already archived", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const append = (sessionId: string, records: CompactTranscriptRecord[]) =>
        store.appendCompactTranscript({ sessionId, records });
      const batch = [userTurn("first"), record("assistant", "reply")];

      // 从未归档过的会话：不建目录，计数为 0。
      expect(await append("sess_empty", [])).toEqual({
        path: join(root, "sess_empty", "transcript.jsonl"),
        archivedTurnCount: 0,
      });
      expect(await readdir(root)).toEqual([]);

      await append("sess_empty", batch);
      const path = join(root, "sess_empty", "transcript.jsonl");
      const before = await readFile(path, "utf8");

      expect((await append("sess_empty", [])).archivedTurnCount).toBe(1);
      // 整批都与文件尾部相同：一条都不写。
      expect((await append("sess_empty", batch)).archivedTurnCount).toBe(1);
      expect(await readFile(path, "utf8")).toBe(before);
    });
  });

  it("keeps each session in its own file with its own count", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const append = (sessionId: string, records: CompactTranscriptRecord[]) =>
        store.appendCompactTranscript({ sessionId, records });

      await append("sess_one", [userTurn("first"), record("assistant", "reply")]);
      await append("sess_two", [userTurn("first"), record("assistant", "reply")]);
      const one = await append("sess_one", [userTurn("second")]);

      expect(one).toEqual({
        path: join(root, "sess_one", "transcript.jsonl"),
        archivedTurnCount: 2,
      });
      expect((await readLines(one.path)).map((line) => line.turnIndex)).toEqual([1, 1, 2]);
      // 另一个会话的轮数不受影响。
      expect(
        (await readLines(join(root, "sess_two", "transcript.jsonl"))).map((line) => line.turnIndex),
      ).toEqual([1, 1]);
    });
  });

  it("sanitizes unsafe session ids and never writes outside the root", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const unsafe = "sess:../../outside";
      const outside = join(root, "..", "outside", "transcript.jsonl");

      const result = await store.appendCompactTranscript({
        sessionId: unsafe,
        records: [userTurn("x")],
      });
      const dotdot = await store.appendCompactTranscript({
        sessionId: "..",
        records: [userTurn("y")],
      });

      expect(result.path).toBe(join(root, "sess_.._.._outside", "transcript.jsonl"));
      expect(dotdot.path).toBe(join(root, "unknown", "transcript.jsonl"));
      expect((await readLines(result.path)).length).toBe(1);
      expect((await readLines(dotdot.path)).length).toBe(1);
      await expect(stat(outside)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("serializes concurrent appends for one session", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });

      // 六次追加同时发起：每次读到的前一轮计数都不同，说明是逐个排队而不是各读各的尾部。
      const results = await Promise.all(
        [1, 2, 3, 4, 5, 6].map((n) =>
          store.appendCompactTranscript({
            sessionId: "sess_parallel",
            records: [userTurn(`turn ${n}`)],
          }),
        ),
      );

      expect(results.map((result) => result.archivedTurnCount).sort()).toEqual([1, 2, 3, 4, 5, 6]);
      const lines = await readLines(results[0]!.path);
      expect(lines.map((line) => [line.turnIndex, line.text])).toEqual([
        [1, "turn 1"],
        [2, "turn 2"],
        [3, "turn 3"],
        [4, "turn 4"],
        [5, "turn 5"],
        [6, "turn 6"],
      ]);
    });
  });

  it("starts a new line after a file that does not end with a newline", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const first = JSON.stringify({
        turnIndex: 1,
        timestamp: TIMESTAMP,
        role: "user",
        startsTurn: true,
        text: "first",
      });

      // 写到一半中断的残行：不是完整的 JSON，也没有换行。
      const tornPath = join(root, "sess_torn", "transcript.jsonl");
      await mkdir(dirname(tornPath), { recursive: true });
      await writeFile(tornPath, `${first}\n{"turnIndex":1,"role":"assistant","text":"tor`);
      // 完整的一行但缺结尾换行。
      const barePath = join(root, "sess_bare", "transcript.jsonl");
      await mkdir(dirname(barePath), { recursive: true });
      await writeFile(barePath, first);

      const torn = await store.appendCompactTranscript({
        sessionId: "sess_torn",
        records: [userTurn("second")],
      });
      const bare = await store.appendCompactTranscript({
        sessionId: "sess_bare",
        records: [userTurn("second")],
      });

      const secondLine = JSON.stringify({
        turnIndex: 2,
        timestamp: TIMESTAMP,
        role: "user",
        startsTurn: true,
        text: "second",
      });
      // 已有的字节原样保留，只补一个换行；轮次接着文件里的 1 往下数。
      const tornText =
        first + '\n{"turnIndex":1,"role":"assistant","text":"tor\n' + secondLine + "\n";
      expect(await readFile(tornPath, "utf8")).toBe(tornText);
      expect((await readFile(barePath, "utf8")).split("\n").filter(Boolean)).toHaveLength(2);
      expect([torn.archivedTurnCount, bare.archivedTurnCount]).toEqual([2, 2]);
    });
  });

  it("still counts turns when the last record is larger than the tail window", async () => {
    await withRoot(async (root) => {
      const store = createNodeCompactTranscriptStore({ rootDir: root });
      const path = join(root, "sess_large", "transcript.jsonl");
      await mkdir(dirname(path), { recursive: true });
      // 用户消息正文不截断：一条记录可以比读取尾部用的 256 KiB 窗口还大。
      await writeFile(
        path,
        [
          JSON.stringify({
            turnIndex: 1,
            timestamp: TIMESTAMP,
            role: "user",
            startsTurn: true,
            text: "first",
          }),
          JSON.stringify({
            turnIndex: 2,
            timestamp: TIMESTAMP,
            role: "user",
            startsTurn: true,
            text: "x".repeat(300_000),
          }),
        ].join("\n") + "\n",
      );

      const result = await store.appendCompactTranscript({
        sessionId: "sess_large",
        records: [userTurn("third")],
      });

      expect(result.archivedTurnCount).toBe(3);
      expect(turnNumbers(await readLines(path))).toEqual([1, 2, 3]);
    });
  });
});

// ---------------------------------------------------------------------------
// 装配：真实 createZCodeApp 创建的 App 里，Full Compact 经端口写出轨迹文件。
// ---------------------------------------------------------------------------

const MODEL = {
  providerId: "zai",
  modelId: "glm-4.6",
  options: { reasoningLevel: "low" },
} as const;
/** 摘要请求独有的标记；回复里带 <summary> 的一段会成为压缩摘要。 */
const SUMMARY_MARKER = "CRITICAL: Respond with TEXT ONLY";
const USAGE = { inputTokens: 1, outputTokens: 1, totalTokens: 2 } as const;

function requestText(request: ModelRequest): string {
  return request.messages.map((message) => modelMessageContentToText(message.content)).join("\n");
}

const isSummaryRequest = (request: ModelRequest): boolean =>
  requestText(request).includes(SUMMARY_MARKER);

async function waitForIdle(app: ZCodeApp): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (app.runtime.getActiveTurnInfo() !== undefined) {
    if (Date.now() > deadline) throw new Error("turn did not finish in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * 真实装配的 App：存储根指到临时目录，模型由进程内的假执行器应答。
 * 每次请求都记下来，摘要请求回复一段带 <summary> 的文本。
 */
async function startApp(root: string, compact?: ReturnType<typeof resolveCompactPolicyConfig>) {
  const storageDir = join(root, "storage");
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const env = { ...process.env, ZCODE_STORAGE_DIR: storageDir };
  // 隔离前提：存储根必须跟着环境变量走，否则轨迹会写进真实的数据目录。
  expect(resolve(createConfig({ env }).config.storage.dir)).toBe(resolve(storageDir));

  const requests: ModelRequest[] = [];
  const sessionStore = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
  const app = await createRegistryBackedTestApp({
    env,
    skipUserConfig: true,
    providerRegistry: createTestProviderRegistry([MODEL]),
    sessionStore,
    pluginStorageRoot: join(root, "plugins"),
    readSubagentRuntimeConfig: async () => ({ kind: "built-in-fallback" }),
    runtimeConfig: {
      workingDirectory: workspace,
      mcp: { enabled: false },
      memory: { enabled: false },
      mode: "yolo",
      modelSelection: { ...MODEL },
      modelStreaming: "off",
      ...(compact ? { compact } : {}),
    },
    modelExecutor: {
      async generateText(request) {
        requests.push(request);
        if (isSummaryRequest(request)) {
          return {
            finishReason: "stop" as const,
            text: "<analysis>a</analysis><summary>SUMMARY_BODY</summary>",
            usage: USAGE,
          };
        }
        return { finishReason: "stop" as const, text: "reply", usage: USAGE };
      },
    },
  }).catch((error: unknown) => {
    sessionStore.close();
    throw error;
  });
  return { app, requests, storageDir, sessionStore };
}

async function submit(app: ZCodeApp, prompt: string): Promise<void> {
  await app.submitPrompt(prompt);
  await waitForIdle(app);
}

describe("compact transcript archive in an assembled app", () => {
  it(
    "writes the summarized turns when a full compact runs, and appends on the next one",
    { timeout: 120_000 },
    async () => {
      await withRoot(async (root) => {
        const { app, requests, storageDir, sessionStore } = await startApp(root);
        try {
          await submit(app, "first question");
          await submit(app, "second question");
          await submit(app, "/compact");
          await submit(app, "after compact");

          // 压缩确实发生了：恰好一次摘要请求，摘要正文进入了之后的上下文。
          expect(requests.filter(isSummaryRequest)).toHaveLength(1);
          const afterFirst = requests.at(-1)!;
          expect(requestText(afterFirst)).toContain("SUMMARY_BODY");

          // 路径约定：<storageRoot>/cli/transcripts/<sessionId>/transcript.jsonl。
          const transcriptsRoot = join(storageDir, "cli", "transcripts");
          const [sessionDir] = await readdir(transcriptsRoot);
          expect(sessionDir).toBe(app.sessionId);
          const transcriptPath = join(transcriptsRoot, sessionDir!, "transcript.jsonl");
          const firstLines = await readLines(transcriptPath);

          // 一轮从一条 startsTurn 的用户记录开始，轮次从 1 连续编号。
          const firstTurns = turnNumbers(firstLines);
          expect(firstTurns).toEqual(firstTurns.map((_turn, index) => index + 1));
          expect(firstTurns.length).toBeGreaterThanOrEqual(2);
          expect(firstLines[0]).toMatchObject({ turnIndex: 1, role: "user", startsTurn: true });
          expect(String(firstLines[0]?.text)).toContain("first question");
          for (const line of firstLines) {
            expect(["user", "assistant", "tool", "system"]).toContain(line.role);
            expect(typeof line.timestamp).toBe("string");
            if (line.startsTurn === true) expect(line.role).toBe("user");
          }

          // 压缩后的模型请求带着回查指针：路径指向磁盘上的真实文件，轮数与文件一致。
          const pointer = requestText(afterFirst).match(
            /A transcript of the earlier conversation is archived at: (.+?) \((\d+) turns archived so far/,
          );
          expect(pointer).not.toBeNull();
          expect(await readFile(pointer![1]!, "utf8")).toBe(await readFile(transcriptPath, "utf8"));
          expect(Number(pointer![2])).toBe(firstTurns.length);

          // 第二次压缩：只追加，已有的行原样保留，没有重复行。
          await submit(app, "third question");
          const before = await readFile(transcriptPath, "utf8");
          await submit(app, "/compact");
          const after = await readFile(transcriptPath, "utf8");
          expect(after.startsWith(before)).toBe(true);
          expect(requests.filter(isSummaryRequest)).toHaveLength(2);
          const secondLines = await readLines(transcriptPath);
          const secondTurns = turnNumbers(secondLines);
          expect(secondTurns).toEqual(secondTurns.map((_turn, index) => index + 1));
          expect(secondTurns.length).toBeGreaterThan(firstTurns.length);
          expect(new Set(secondLines.map((line) => JSON.stringify(line))).size).toBe(
            secondLines.length,
          );
        } finally {
          try {
            await app.close?.();
          } finally {
            sessionStore.close();
          }
        }
      });
    },
  );

  it("writes nothing while archiveTranscriptOnCompact is off", { timeout: 120_000 }, async () => {
    await withRoot(async (root) => {
      // 设置经映射进入 Runtime 配置：关掉归档只产生 archiveTranscript: false。
      const compact = resolveCompactPolicyConfig(
        contextCompactionSettingsSchema.parse({ archiveTranscriptOnCompact: false }),
      );
      expect(compact).toEqual({ archiveTranscript: false });
      const { app, requests, storageDir, sessionStore } = await startApp(root, compact);
      try {
        await submit(app, "first question");
        await submit(app, "second question");
        await submit(app, "/compact");
        await submit(app, "after compact");

        // 压缩照常完成，但没有轨迹目录，摘要消息里也没有回查指针。
        expect(requests.filter(isSummaryRequest)).toHaveLength(1);
        const afterText = requestText(requests.at(-1)!);
        expect(afterText).toContain("SUMMARY_BODY");
        expect(afterText).not.toContain("A transcript of the earlier conversation is archived at:");
        await expect(stat(join(storageDir, "cli", "transcripts"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        try {
          await app.close?.();
        } finally {
          sessionStore.close();
        }
      }
    });
  });
});
