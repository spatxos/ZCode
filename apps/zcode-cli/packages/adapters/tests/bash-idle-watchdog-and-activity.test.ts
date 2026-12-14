import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutionRequest } from "@zcode/contracts";
import { NodeExecutionAdapter } from "../src/exec/node-execution-adapter.js";
import type { ProcessProbeSample } from "../src/device/process-probe-shared.js";

function bashRequest(
  cwd: string,
  command: string,
  extra: Partial<ExecutionRequest> = {},
): ExecutionRequest {
  return {
    command: {
      mode: "shell",
      command,
      shellProfile: "posix-bash",
    },
    cwd,
    timeoutMs: 10_000,
    ...extra,
  };
}

describe("Bash foreground idle fallback watchdog & background bashActivity", () => {
  it("does not kill a foreground command that keeps producing output beyond idleTimeoutMs", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-idle-active-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 30,
      outputRootDir: join(root, "out"),
    });
    try {
      const cmd = `node -e "let i=0; const t=setInterval(()=>{ console.log('tick-'+(++i)); if(i>=5){ clearInterval(t); } }, 80)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        bashRequest(root, cmd, { idleTimeoutMs: 600, timeoutMs: 10_000 }),
        { mode: "auto_on_timeout" },
      );

      expect(outcome.kind).toBe("foreground");
      if (outcome.kind === "foreground") {
        expect(outcome.result.status).toBe("completed");
        expect(outcome.result.timedOut).toBe(false);
        expect(outcome.result.idleTimedOut).toBeUndefined();
        expect(outcome.result.stdout.text).toContain("tick-5");
      }
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("terminates a stalled foreground command on idleTimeoutMs without moving it to the background", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-idle-hang-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 25,
      outputRootDir: join(root, "out"),
      processProbe: {
        treeScope: "process_tree",
        async sampleProcessTrees(rootPids) {
          const map = new Map<number, readonly ProcessProbeSample[]>();
          for (const pid of rootPids) {
            map.set(pid, [
              { pid, rssKb: 12_288, cpuTimeMs: 42 },
              { pid: pid + 1, rssKb: 8_192, cpuTimeMs: 18 },
            ]);
          }
          return map;
        },
      },
    });
    try {
      const cmd = `node -e "console.log('boot-ready'); setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        bashRequest(root, cmd, { idleTimeoutMs: 250, timeoutMs: 10_000 }),
        { mode: "auto_on_timeout" },
      );

      expect(outcome.kind).toBe("foreground");
      if (outcome.kind === "foreground") {
        expect(outcome.result.status).toBe("timed_out");
        expect(outcome.result.timedOut).toBe(true);
        expect(outcome.result.idleTimedOut).toBe(true);
        expect(outcome.result.exitCode).toBe(143);
        expect(outcome.result.stdout.text).toContain("boot-ready");
        expect(outcome.result.error?.message).toContain("produced no new output");
        expect(outcome.result.error?.message).toContain("without moving to the background");
        expect(outcome.result.error?.message).toContain("alive_processes=2");
        expect(outcome.result.error?.message).toContain("cpu_ms=60");
      }
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never idle-kills an explicit background command and reports live bashActivity with CPU delta", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-bg-activity-"));
    let cpuMs = 100;
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 25,
      outputRootDir: join(root, "out"),
      processProbe: {
        treeScope: "process_tree",
        async sampleProcessTrees(rootPids) {
          cpuMs += 150;
          const map = new Map<number, readonly ProcessProbeSample[]>();
          for (const pid of rootPids) {
            map.set(pid, [{ pid, rssKb: 24_576, cpuTimeMs: cpuMs }]);
          }
          return map;
        },
      },
    });
    try {
      const cmd = `node -e "console.log('bg-alive'); setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        bashRequest(root, cmd, { idleTimeoutMs: 100, timeoutMs: 10_000 }),
        { mode: "explicit" },
      );

      expect(outcome.kind).toBe("backgrounded");
      if (outcome.kind !== "backgrounded") return;

      // 等待超过传入的 idleTimeoutMs（100ms），显式后台命令仍必须活着。
      await new Promise((resolve) => setTimeout(resolve, 350));

      const first = await adapter.getBackgroundTask(outcome.task.taskId);
      expect(first?.status).toBe("running");
      expect(first?.bashActivity).toBeDefined();
      expect(first?.bashActivity?.outputBytes).toBeGreaterThan(0);
      expect(first?.bashActivity?.processCount).toBe(1);
      expect(first?.bashActivity?.treeRssKb).toBe(24_576);
      expect(first?.bashActivity?.treeCpuTimeMs).toBe(250);
      expect(first?.bashActivity?.cpuDeltaMs).toBeUndefined();
      expect(first?.bashActivity?.treeScope).toBe("process_tree");

      const second = await adapter.getBackgroundTask(outcome.task.taskId);
      expect(second?.status).toBe("running");
      expect(second?.bashActivity?.treeCpuTimeMs).toBe(400);
      expect(second?.bashActivity?.cpuDeltaMs).toBe(150);

      await adapter.cancelBackgroundTask(outcome.task.taskId);
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("disarms the foreground idle watchdog once auto_on_timeout moves a slow command to the background", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-bg-disarm-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 25,
      outputRootDir: join(root, "out"),
    });
    try {
      const cmd = `node -e "setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        // 前台 timeoutMs (120ms) 早于 idleTimeoutMs (400ms) 触发自动转后台；
        // 转后台后即使再静默超过 400ms 也不得被前台静默看门狗误杀。
        bashRequest(root, cmd, { idleTimeoutMs: 400, timeoutMs: 120 }),
        { mode: "auto_on_timeout" },
      );

      expect(outcome.kind).toBe("backgrounded");
      if (outcome.kind !== "backgrounded") return;

      await new Promise((resolve) => setTimeout(resolve, 600));
      const snap = await adapter.getBackgroundTask(outcome.task.taskId);
      expect(snap?.status).toBe("running");

      await adapter.cancelBackgroundTask(outcome.task.taskId);
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
