/**
 * 子代理 Runtime 对护栏的继承（apps/zcode-cli/docs/design/v2/agent-guardrails.md 2.2、3.4、4.1）。
 *
 * 子 Runtime 由 createDefaultSubagentPort 在父会话的 Agent 调用里创建，外部拿不到它的实例，所以这里走完整的
 * 派生流程，从子会话自己的模型请求里读结果：
 *   1. 硬护栏随配置继承：子会话里的纯搜读命令同样在执行之前被拦，执行端口一次都不被调用；
 *   2. 提醒计数从 0 起算：父会话已经提醒过的档位，子会话到达自己的同一档位时照样提醒一次；
 *   3. 被拦下的调用不计数：子会话的提醒落在它第 2 次已准入的调用上，不是第 2 次调用上。
 *
 * 模型是脚本：父会话先做两次普通调用，再派一个前台 Explore 子代理；子会话依次发一条纯搜读命令、做两次
 * 普通调用，然后收尾。执行端口是假的，不在磁盘上执行任何命令。
 */

import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSessionId,
  modelMessageContentToText,
  type ExecutionPort,
  type ModelRequest,
} from "@zcode/contracts";
import { DEFAULT_AGENT_GUARDRAILS, type AgentGuardrailsSettings } from "@zcode/shared";
import type { AgentRuntime } from "../src/runtime.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

const PURE_SEARCH = 'cd "D:/Github/ZCode" && rg -l -i "foo|bar" | head -30';
/** 只有护栏拦截会给出的消息前缀；权限拒绝与子代理工具策略的报错都不是它。 */
const BLOCKED_BY_GUARDRAIL = "Blocked by the session guardrail (blockChatterShellSearch)";
/** 水位提醒里累计一档的固定片段，别的内容不会带它。 */
const TOTAL_REMINDER = "tool calls (threshold";

const runtimes: AgentRuntime[] = [];

function requestText(request: ModelRequest): string {
  return request.messages.map((message) => modelMessageContentToText(message.content)).join("\n");
}

/**
 * 一次请求里累计提醒出现的次数。提醒送达后留在历史里，之后的每次请求都还带着它，
 * 所以要数次数：某一档只在越过它的那次调用之后多出一条。
 */
function reminderCount(request: string): number {
  return request.split(TOTAL_REMINDER).length - 1;
}

function toolCallStep(id: string, name: string, input: Record<string, unknown>) {
  return {
    finishReason: "tool-calls",
    providerMetadata: undefined,
    text: "",
    toolCalls: [{ id, name, input }],
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  };
}

function textStep(text: string) {
  return {
    finishReason: "stop",
    providerMetadata: undefined,
    text,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  };
}

function todoStep(id: string, content: string) {
  return toolCallStep(id, "TodoWrite", {
    todos: [{ content, priority: "high", status: "in_progress" }],
  });
}

interface DelegationRun {
  /** 父会话每次模型请求的全文，按请求顺序：下标 N 是第 N+1 次请求，看得到它之前那次调用的结果。 */
  parentRequests: string[];
  childRequests: string[];
  /** 父会话的执行端口，子 Runtime 继承的是同一个。 */
  run: ReturnType<typeof vi.fn<ExecutionPort["run"]>>;
}

/**
 * 父会话：TodoWrite、TodoWrite、Agent(Explore) 三次调用后收尾。
 * 子会话：Bash(纯搜读)、TodoWrite、TodoWrite 三次调用后收尾。
 */
async function delegateToChild(
  label: string,
  agentGuardrails?: AgentGuardrailsSettings,
): Promise<DelegationRun> {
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
  const parentRequests: string[] = [];
  const childRequests: string[] = [];
  let parentCallCount = 0;
  let childCallCount = 0;
  const runtime = createTestAgentRuntime(
    createSessionId(label),
    {
      mode: "yolo",
      workingDirectory: tmpdir(),
      compact: { enabled: false },
      titleGeneration: { enabled: false },
      ...(agentGuardrails ? { agentGuardrails } : {}),
      // 前台 Agent：父 turn 等子代理跑完才返回，用例不必等后台通知。
      subagents: { alwaysBackground: false, maxTurns: 8 },
    },
    {
      eventStore: createTestSessionEventStore(),
      sessionStore: createRecordingSubagentSessionStore(),
      executionPort: { run },
      modelFactory: createTestModelFactory({
        async generateText(request) {
          // 只有父会话注册了 Agent 工具：子会话不能再派生。
          if (request.tools?.some((tool) => tool.name === "Agent")) {
            parentRequests.push(requestText(request));
            parentCallCount += 1;
            if (parentCallCount <= 2) {
              return todoStep(
                `call_parent_todo_${parentCallCount}`,
                `parent step ${parentCallCount}`,
              );
            }
            if (parentCallCount === 3) {
              return toolCallStep("call_agent", "Agent", {
                description: "Search under the guardrails",
                prompt: "Search once, then update the todo list twice.",
                subagent_type: "Explore",
              });
            }
            return textStep("parent done");
          }
          childRequests.push(requestText(request));
          childCallCount += 1;
          if (childCallCount === 1) {
            return toolCallStep("call_child_search", "Bash", { command: PURE_SEARCH });
          }
          if (childCallCount <= 3) {
            return todoStep(`call_child_todo_${childCallCount - 1}`, "child step");
          }
          return textStep("child done");
        },
      } as never),
    },
  );
  runtimes.push(runtime);
  await runtime.executeTurn("Delegate to a subagent");
  return { parentRequests, childRequests, run };
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.beginShutdown();
});

describe("agent guardrails inherited by subagent runtimes", () => {
  it("blocks the parent's hard-guardrail hits inside the child before anything executes", async () => {
    // 对照：同一份派生流程不传护栏配置时，子会话的纯搜读命令照常走到执行端口。
    const unguarded = await delegateToChild("runtime-unguarded-subagent");

    expect(unguarded.childRequests).toHaveLength(4);
    expect(unguarded.childRequests[1]).not.toContain(BLOCKED_BY_GUARDRAIL);
    expect(unguarded.run).toHaveBeenCalledTimes(1);

    const guarded = await delegateToChild("runtime-guarded-subagent", {
      ...DEFAULT_AGENT_GUARDRAILS,
      blockChatterShellSearch: true,
    });

    expect(guarded.childRequests).toHaveLength(4);
    expect(guarded.childRequests[1]).toContain(BLOCKED_BY_GUARDRAIL);
    expect(guarded.run).not.toHaveBeenCalled();
  });

  it("starts the child's reminder count at zero instead of inheriting the parent's", async () => {
    const { parentRequests, childRequests, run } = await delegateToChild(
      "runtime-guarded-subagent-counters",
      {
        ...DEFAULT_AGENT_GUARDRAILS,
        blockChatterShellSearch: true,
        totalToolCallsWarning: { enabled: true, thresholds: [2] },
      },
    );

    // 父会话：第 2 次调用越过档位 2，提醒随第 3 次请求送达；之后同一档不再提醒，第 4 次请求仍只有这一条。
    expect(parentRequests.map(reminderCount)).toEqual([0, 0, 1, 1]);

    // 子会话：父会话已经提醒过档位 2，它到达自己的第 2 次调用时照样提醒。被拦下的那条不计数，
    // 所以提醒落在第 3 次调用上（第 4 次请求才看得到），不是第 2 次。子会话的历史里也没有父会话那条提醒。
    expect(childRequests.map(reminderCount)).toEqual([0, 0, 0, 1]);
    expect(childRequests[1]).toContain(BLOCKED_BY_GUARDRAIL);
    expect(childRequests[3]).toContain("2 tool calls (threshold 2)");
    expect(childRequests[3]).toContain("This is advice only; the call was not blocked.");
    expect(run).not.toHaveBeenCalled();
  });
});
