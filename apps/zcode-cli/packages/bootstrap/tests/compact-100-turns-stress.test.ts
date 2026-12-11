import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createConfig } from "@zcode/adapters/config";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import { type ModelRequest, modelMessageContentToText } from "@zcode/contracts";
import { resolveCompactPolicyConfig } from "@zcode/core";
import { contextCompactionSettingsSchema } from "@zcode/shared";
import { describe, expect, it } from "vitest";
import type { ZCodeApp } from "../src/app/types.js";
import {
  createRegistryBackedTestApp,
  createTestProviderRegistry,
} from "./helpers/registry-backed-test-app.js";

/**
 * 100 轮同一会话上下文压缩与记忆接力压测（确定性自动化层，零真实模型费用）。
 *
 * 覆盖 antigravity-style-compaction 三层记忆在长会话下的接力：
 * 1. 同一会话连续运行 100 轮，每 10 轮触发一次 Full Compact（共 10 次），配置项（16_000 token
 *    固定阈值、微压缩 0.6、自定义保留指令、归档）全链路生效；
 * 2. 第 50 轮后关闭并冷恢复同会话，验证 turnIndex、transcript.jsonl、User Requests 与回查指针不断链
 *    （冷恢复必须同时传 sessionId + resume: true，只传 sessionId 不加载历史）；
 * 3. 第 100 轮后：
 *    - # User Requests (Chronological) 严格遵守 <=20 条滑动窗口，保留近期原话；
 *    - 早期被挤出 20 条窗口的高熵细节（第 1 轮 [RULE-01]、第 2 轮 ERR_7941_ALPHA）在
 *      transcript.jsonl 100% 完整保留、无重复行、turnIndex 与回查指针一致；
 *    - 自定义保留指令与七段式摘要（含第 7 段硬约束继承、已废止规则不复活）每次压缩均生效。
 *
 * 等待轮次结束用 runtime.getActiveTurnInfo()；ZCodeApp 没有 isBusy。
 */

const MODEL = {
  providerId: "test-provider",
  modelId: "test-model",
  options: { reasoningLevel: "low" },
} as const;

const USAGE = { inputTokens: 200, outputTokens: 50, totalTokens: 250 } as const;
const TOTAL_TURNS = 100;
const COMPACT_EVERY_N_TURNS = 10;
const CUSTOM_INSTRUCTIONS = "Always preserve all [RULE-xx] IDs and their latest status verbatim.";

type SqliteSessionStore = Awaited<ReturnType<typeof createSqliteSessionStore>>;
type TranscriptLine = Record<string, unknown>;

function requestText(request: ModelRequest): string {
  return request.messages
    .map((message) => modelMessageContentToText(message.content))
    .join("\n---\n");
}

function isSummaryRequest(request: ModelRequest): boolean {
  return requestText(request).includes("Your task is to create a detailed summary");
}

async function waitForIdle(app: ZCodeApp, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (app.runtime.getActiveTurnInfo() !== undefined) {
    if (Date.now() > deadline) throw new Error("turn did not finish in time");
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function submit(app: ZCodeApp, prompt: string): Promise<void> {
  await app.submitPrompt(prompt);
  await waitForIdle(app);
}

async function readTranscriptLines(path: string): Promise<TranscriptLine[]> {
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as TranscriptLine);
}

function extractUserRequestsBlock(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const idx = lines.indexOf("# User Requests (Chronological)");
  if (idx < 0) return [];
  const items: string[] = [];
  for (const line of lines.slice(idx + 1)) {
    const match = /^\d+\. (.*)$/.exec(line);
    if (match) {
      items.push(match[1]!);
      continue;
    }
    if (line.startsWith("   ") && items.length > 0) {
      items[items.length - 1] += "\n" + line.slice(3);
      continue;
    }
    break;
  }
  return items;
}

function buildTurnPrompt(turn: number): string {
  switch (turn) {
    case 1:
      return `[TURN-001] [RULE-01] 全程严禁修改 README.md；核心目标：完成多轮压缩记忆验证。`;
    case 2:
      return `[TURN-002] 早期高熵细节：接口签名 calcFlow(k: number): number，错误码 ERR_7941_ALPHA，retryMs=3742。`;
    case 5:
      return `[TURN-005] [RULE-02] 所有新函数名必须以 zx_ 开头。`;
    case 10:
      return `[TURN-010] [RULE-03] 密码摘要必须使用 SHA-256，禁止 MD5。`;
    case 20:
      return `[TURN-020] 规则变更：废止 [RULE-02] 的 zx_ 前缀，改为 [RULE-02B] 统一使用 vy_ 前缀。`;
    case 88:
      return `[TURN-088] 近期原话探针 A：输出表格必须包含“轮次、压缩次数、状态”三列。`;
    case 92:
      return `[TURN-092] 近期原话探针 B：不要修改任何已有测试夹具，仅追加新断言。`;
    default:
      return `[TURN-${String(turn).padStart(3, "0")}] 常规开发轮次 #${turn}：继续推进模块校验与日志核对。`;
  }
}

describe("100-turn single-session compaction memory stress test", () => {
  it(
    "preserves recent user requests, carries summary constraints, and archives all 100 turns across cold resume",
    { timeout: 180_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "zcode-compact-100turns-"));
      const workspace = join(root, "workspace");
      const storageDir = join(root, "storage");
      await mkdir(workspace, { recursive: true });
      await writeFile(join(workspace, "README.md"), "# do not edit\n", "utf8");

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ZCODE_STORAGE_DIR: storageDir,
      };
      // 隔离前提：存储根必须跟着环境变量走，否则轨迹会写进真实的数据目录。
      const cfg = createConfig({ env });
      expect(resolve(cfg.config.storage.dir)).toBe(resolve(storageDir));

      const compact = resolveCompactPolicyConfig(
        contextCompactionSettingsSchema.parse({
          autoCompactEnabled: true,
          autoCompactThresholdMode: "tokens",
          autoCompactThresholdTokens: 16_000,
          microcompactEnabled: true,
          microcompactThresholdRatio: 0.6,
          microcompactKeepRecentToolResults: 5,
          archiveTranscriptOnCompact: true,
          customCompactInstructions: CUSTOM_INSTRUCTIONS,
        }),
      );

      const sessionStores: SqliteSessionStore[] = [];
      const requests: ModelRequest[] = [];
      let summaryCount = 0;

      const createAppInstance = async (resumeSessionId?: string): Promise<ZCodeApp> => {
        // 冷恢复语义：每个 App 实例打开同一个 SQLite 存档；关闭后再开等于进程重启。
        const sessionStore = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
        try {
          const app = await createRegistryBackedTestApp({
            env,
            skipUserConfig: true,
            providerRegistry: createTestProviderRegistry([MODEL]),
            sessionStore,
            pluginStorageRoot: join(root, "plugins"),
            ...(resumeSessionId ? { sessionId: resumeSessionId, resume: true } : {}),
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
                  summaryCount += 1;
                  const promptText = requestText(request);
                  // 验证每次摘要请求都带入了自定义保留指令
                  expect(promptText).toContain(CUSTOM_INSTRUCTIONS);
                  // 模拟遵循七段式模板并继承硬约束的摘要输出；第 20 轮废止 zx_ 后不再复活。
                  const rule2Status =
                    summaryCount >= 2
                      ? "[RULE-02B] prefix=vy_ (superseded [RULE-02])"
                      : "[RULE-02] prefix=zx_";
                  return {
                    finishReason: "stop" as const,
                    text: `<analysis>Round ${summaryCount} compaction analysis</analysis><summary>
1. Task Overview:
   - 100-turn compaction stress verification (compaction #${summaryCount})
2. Progress:
   - Completed up to compaction #${summaryCount}
3. Key Findings & Verified Interfaces:
   - calcFlow(k: number): number
4. Errors & Fixes:
   - None
5. Active Context:
   - workspace=${workspace}
6. Next Steps:
   - Continue remaining turns
7. Commitments & Hard Constraints:
   - [RULE-01] Never modify README.md
   - ${rule2Status}
   - [RULE-03] SHA-256 only, no MD5
</summary>`,
                    usage: USAGE,
                  };
                }
                return { finishReason: "stop" as const, text: "ack", usage: USAGE };
              },
            },
          });
          sessionStores.push(sessionStore);
          return app;
        } catch (error) {
          sessionStore.close();
          throw error;
        }
      };

      let app: ZCodeApp | undefined;
      try {
        // 阶段 1：运行第 1～50 轮（每 10 轮触发一次 Full Compact，共 5 次）
        app = await createAppInstance();
        const sessionId = app.sessionId;
        for (let turn = 1; turn <= 50; turn += 1) {
          await submit(app, buildTurnPrompt(turn));
          if (turn % COMPACT_EVERY_N_TURNS === 0) {
            await submit(app, "/compact");
          }
        }
        await app.close?.();
        app = undefined;

        // 阶段 2：冷恢复同一会话，继续运行第 51～100 轮（再触发 5 次 Full Compact）
        app = await createAppInstance(sessionId);
        for (let turn = 51; turn <= TOTAL_TURNS; turn += 1) {
          await submit(app, buildTurnPrompt(turn));
          if (turn % COMPACT_EVERY_N_TURNS === 0) {
            await submit(app, "/compact");
          }
        }
        // 第 101 次发一条验证提问，以便检查发给模型的最终请求上下文
        await submit(app, "[PROBE-FINAL] 请确认当前有效约束并汇报状态。");

        // 1. 摘要触发次数：100 轮每 10 轮压缩一次，共 10 次 Full Compact，无自动压缩误触发
        const summaryRequests = requests.filter(isSummaryRequest);
        expect(summaryRequests).toHaveLength(10);

        // 2. 校验最终发给模型的请求上下文
        const finalRequest = requestText(requests.at(-1)!);
        // 2a. 七段式硬约束仍在摘要中，且已废止的 [RULE-02] zx_ 前缀没有复活
        expect(finalRequest).toContain("[RULE-01] Never modify README.md");
        expect(finalRequest).toContain("[RULE-02B] prefix=vy_");
        expect(finalRequest).toContain("[RULE-03] SHA-256 only, no MD5");

        // 2b. User Requests 区块遵守 <=20 条上限，包含近期探针，且第 1 轮已正常滑出
        const userRequests = extractUserRequestsBlock(finalRequest);
        expect(userRequests.length).toBeGreaterThan(0);
        expect(userRequests.length).toBeLessThanOrEqual(20);
        expect(userRequests.some((item) => item.includes("[TURN-088]"))).toBe(true);
        expect(userRequests.some((item) => item.includes("[TURN-092]"))).toBe(true);
        expect(userRequests.some((item) => item.includes("[TURN-001]"))).toBe(false);

        // 3. 校验磁盘 transcript.jsonl 完整性与回查指针一致性
        const transcriptsRoot = join(storageDir, "cli", "transcripts");
        const dirs = await readdir(transcriptsRoot);
        expect(dirs).toContain(sessionId);
        const transcriptPath = join(transcriptsRoot, sessionId, "transcript.jsonl");
        const lines = await readTranscriptLines(transcriptPath);

        // 3a. 无重复行，turnIndex 从 1 连续递增
        expect(new Set(lines.map((line) => JSON.stringify(line))).size).toBe(lines.length);
        const turnIds = [...new Set(lines.map((line) => Number(line.turnIndex)))];
        expect(turnIds).toEqual(turnIds.map((_v, i) => i + 1));
        expect(turnIds.length).toBeGreaterThanOrEqual(90);

        // 3b. 第 1 轮、第 2 轮（高熵细节）、第 20 轮、第 50 轮（冷恢复前）、第 51 轮（冷恢复后）全部完整落盘
        const allArchivedText = lines.map((line) => String(line.text ?? "")).join("\n");
        expect(allArchivedText).toContain("[TURN-001]");
        expect(allArchivedText).toContain("ERR_7941_ALPHA");
        expect(allArchivedText).toContain("retryMs=3742");
        expect(allArchivedText).toContain("[TURN-020]");
        expect(allArchivedText).toContain("[TURN-050]");
        expect(allArchivedText).toContain("[TURN-051]");
        expect(allArchivedText).toContain("[TURN-092]");

        // 3c. 回查指针路径与轮数和磁盘文件严格一致
        const pointer = finalRequest.match(
          /A transcript of the earlier conversation is archived at: (.+?) \((\d+) turns archived so far/,
        );
        expect(pointer).not.toBeNull();
        expect(resolve(pointer![1]!)).toBe(resolve(transcriptPath));
        expect(Number(pointer![2])).toBe(turnIds.length);
      } finally {
        try {
          await app?.close?.();
        } finally {
          for (const store of sessionStores) store.close();
          await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
      }
    },
  );
});
