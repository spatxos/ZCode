import { describe, expect, it } from "vitest";
import {
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type BackgroundExecutionSnapshot,
  type ExecutionPort,
  type ExecutionRequest,
} from "@zcode/contracts";
import {
  InMemoryRuntimeTaskRegistry,
  type RuntimeTaskSnapshot,
} from "../src/runtime-task/registry.js";
import { resolveBashTimeoutPolicy } from "../src/tool/bash-timeout-policy.js";
import { createBashToolEntry } from "../src/tool/handlers/bash.js";
import { formatBashModelContent } from "../src/tool/handlers/bash-model-content.js";
import {
  formatTaskOutputModelContent,
  taskOutputToolEntry,
} from "../src/tool/handlers/task-output.js";
import type { ToolExecutionContext } from "../src/tool/types.js";

function makeContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  const sessionId = createSessionId("bash-idle-core");
  const turnId = createTurnId("turn-1");
  return {
    sessionId,
    turnId,
    toolCallId: createToolCallId("call-1"),
    traceId: createRootTraceContext().traceId,
    traceContext: createRootTraceContext(),
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    mode: "build",
    ...overrides,
  };
}

describe("Bash idle timeout policy & TaskOutput local_bash diagnostics", () => {
  it("parses BASH_IDLE_TIMEOUT_MS only for positive integers and disables it by default", () => {
    expect(resolveBashTimeoutPolicy({}).idleTimeoutMs).toBeUndefined();
    expect(resolveBashTimeoutPolicy({ BASH_IDLE_TIMEOUT_MS: "0" }).idleTimeoutMs).toBeUndefined();
    expect(resolveBashTimeoutPolicy({ BASH_IDLE_TIMEOUT_MS: "-50" }).idleTimeoutMs).toBeUndefined();
    expect(resolveBashTimeoutPolicy({ BASH_IDLE_TIMEOUT_MS: "abc" }).idleTimeoutMs).toBeUndefined();
    expect(resolveBashTimeoutPolicy({ BASH_IDLE_TIMEOUT_MS: "300000" }).idleTimeoutMs).toBe(
      300_000,
    );
  });

  it("forwards idleTimeoutMs only for foreground commands and preserves idle diagnostic message", async () => {
    const seenRequests: ExecutionRequest[] = [];
    const executionPort: ExecutionPort = {
      async run(request) {
        seenRequests.push(request);
        const now = new Date();
        return {
          status: "timed_out",
          exitCode: 143,
          stdout: { text: "starting test host...\n", bytes: 22, truncated: false },
          stderr: { text: "", bytes: 0, truncated: false },
          durationMs: 300_050,
          timedOut: true,
          idleTimedOut: true,
          cancelled: false,
          startedAt: new Date(now.getTime() - 300_050),
          completedAt: now,
          error: {
            type: "timeout",
            message:
              "Command produced no new output for 5m 0s (idle fallback threshold 5m 0s; output=22B, pid=4242) and was terminated without moving to the background.",
          },
        };
      },
    };

    const entry = createBashToolEntry({
      bashTimeoutPolicy: {
        defaultTimeoutMs: 120_000,
        maxTimeoutMs: 600_000,
        idleTimeoutMs: 300_000,
      },
    });
    const output = await entry.handler(
      { command: "dotnet test", timeout: 600_000 },
      makeContext({ executionPort }),
    );

    expect(seenRequests[0]?.idleTimeoutMs).toBe(300_000);
    const modelText = formatBashModelContent(output);
    expect(modelText).toContain("Exit code 143");
    expect(modelText).toContain("Command produced no new output for 5m 0s");
    expect(modelText).toContain("starting test host...");
    expect(modelText).not.toContain("Command timed out after 10m 0s");

    // 显式后台命令不得附带 idleTimeoutMs
    const bgRequests: ExecutionRequest[] = [];
    const bgPort = {
      async run() {
        throw new Error("not used");
      },
      async runBashWithBackgroundLifecycle(request: ExecutionRequest) {
        bgRequests.push(request);
        return {
          kind: "backgrounded" as const,
          task: {
            taskId: "bg_1",
            status: "running" as const,
            startedAt: new Date(),
            outputPath: "/tmp/bg_1.log",
          },
        };
      },
    } as unknown as ExecutionPort;
    await entry.handler(
      { command: "npm run dev", run_in_background: true },
      makeContext({ executionPort: bgPort }),
    );
    expect(bgRequests[0]?.idleTimeoutMs).toBeUndefined();
  });

  it("projects bash_activity for running local_bash tasks and emits stall hint only when idle without CPU growth", async () => {
    const registry = new InMemoryRuntimeTaskRegistry();
    const startedAt = new Date(Date.now() - 120_000);
    const taskSnapshot: RuntimeTaskSnapshot = {
      taskId: "exec_bash_diag_1",
      type: "local_bash",
      taskType: "local_bash",
      agentType: "local_bash",
      status: "running",
      description: "dotnet test",
      startedAt,
      notified: false,
    };
    registry.register(taskSnapshot);

    const stalledLastOutput = new Date(Date.now() - 95_000);
    let currentSnapshot: BackgroundExecutionSnapshot = {
      taskId: "exec_bash_diag_1",
      status: "running",
      startedAt,
      pid: 9001,
      stdoutTail: "Running tests...",
      bashActivity: {
        lastOutputAt: stalledLastOutput,
        noOutputForMs: 95_000,
        outputBytes: 128,
        pid: 9001,
        processCount: 2,
        treeRssKb: 64_000,
        treeCpuTimeMs: 500,
        cpuDeltaMs: 0,
        treeScope: "process_tree",
      },
    };
    const executionPort: ExecutionPort = {
      async run() {
        throw new Error("not used");
      },
      async getBackgroundTask() {
        return currentSnapshot;
      },
    };

    const stalledOutput = await taskOutputToolEntry.handler(
      { task_id: "exec_bash_diag_1", block: false },
      makeContext({ executionPort, runtimeTaskRegistry: registry }),
    );
    const stalledText = formatTaskOutputModelContent(stalledOutput);
    expect(stalledText).toContain("<bash_activity>");
    expect(stalledText).toContain("<no_output_for_ms>95000</no_output_for_ms>");
    expect(stalledText).toContain("<output_bytes>128</output_bytes>");
    expect(stalledText).toContain("<process_count>2</process_count>");
    expect(stalledText).toContain("<cpu_delta_ms>0</cpu_delta_ms>");
    expect(stalledText).toContain("<hint>No new output has been written for over 60s");

    // 当 CPU 持续正向增长时（例如安静编译/长单测），不输出卡死提示，避免诱导误杀。
    currentSnapshot = {
      ...currentSnapshot,
      bashActivity: {
        ...currentSnapshot.bashActivity!,
        treeCpuTimeMs: 2_500,
        cpuDeltaMs: 2_000,
      },
    };
    const activeOutput = await taskOutputToolEntry.handler(
      { task_id: "exec_bash_diag_1", block: false },
      makeContext({ executionPort, runtimeTaskRegistry: registry }),
    );
    const activeText = formatTaskOutputModelContent(activeOutput);
    expect(activeText).toContain("<cpu_delta_ms>2000</cpu_delta_ms>");
    expect(activeText).not.toContain("<hint>");

    // Windows 等不提供 CPU 时间的平台：cpu_delta_ms 缺席时提示必须如实说明不可观测，并引导先核查而非直接停止。
    currentSnapshot = {
      ...currentSnapshot,
      bashActivity: {
        lastOutputAt: stalledLastOutput,
        noOutputForMs: 95_000,
        outputBytes: 128,
        pid: 9001,
        processCount: 1,
        treeRssKb: 64_000,
        treeScope: "direct_process",
      },
    };
    const unknownCpuOutput = await taskOutputToolEntry.handler(
      { task_id: "exec_bash_diag_1", block: false },
      makeContext({ executionPort, runtimeTaskRegistry: registry }),
    );
    const unknownCpuText = formatTaskOutputModelContent(unknownCpuOutput);
    expect(unknownCpuText).toContain("<tree_scope>direct_process</tree_scope>");
    expect(unknownCpuText).not.toContain("<cpu_delta_ms>");
    expect(unknownCpuText).toContain("<hint>No new output has been written for over 60s");
    expect(unknownCpuText).toContain("CPU activity is not observable on this platform");
    expect(unknownCpuText).toContain("only stop it with TaskStop once you confirm it is stuck");
    expect(unknownCpuText).not.toContain("consider stopping it with TaskStop");
  });
});
