import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExecutionRequest } from "@zcode/contracts";
import { NodeExecutionAdapter } from "../src/exec/node-execution-adapter.js";
import type { ProcessProbeSample } from "../src/device/process-probe-shared.js";

const NODE_BIN = `"${process.execPath.replaceAll("\\", "/")}"`;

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
    timeoutMs: 15_000,
    ...extra,
  };
}

describe("Bash foreground idle fallback watchdog & background bashActivity", () => {
  it("does not kill a foreground command that keeps producing output beyond idleTimeoutMs", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-idle-active-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 50,
      outputRootDir: join(root, "out"),
    });
    try {
      const cmd = `${NODE_BIN} -e "let i=0; const t=setInterval(()=>{ console.log('tick-'+(++i)); if(i>=5){ clearInterval(t); } }, 120)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        bashRequest(root, cmd, { idleTimeoutMs: 1_500, timeoutMs: 15_000 }),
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
  }, 20_000);

  it("terminates a stalled foreground command on idleTimeoutMs without moving it to the background", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-idle-hang-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 50,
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
      const cmd = `${NODE_BIN} -e "process.stdout.write('boot-ready\\n'); setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        // 留足子进程高并发启动并落盘 boot-ready 的窗口，避免全量并发下未启动即触发静默。
        bashRequest(root, cmd, { idleTimeoutMs: 1_500, timeoutMs: 15_000 }),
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
  }, 20_000);

  it("never idle-kills an explicit background command and reports live bashActivity with CPU delta", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-bg-activity-"));
    let cpuMs = 100;
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 30,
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
      const cmd = `${NODE_BIN} -e "process.stdout.write('bg-alive\\n'); setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        bashRequest(root, cmd, { idleTimeoutMs: 150, timeoutMs: 15_000 }),
        { mode: "explicit" },
      );

      expect(outcome.kind).toBe("backgrounded");
      if (outcome.kind !== "backgrounded") return;

      // 默认轮询口径（不传 includeBashActivity）不得触发进程探针或附加 bashActivity。
      const plain = await adapter.getBackgroundTask(outcome.task.taskId);
      expect(plain?.status).toBe("running");
      expect(plain?.bashActivity).toBeUndefined();
      expect(cpuMs).toBe(100);

      // 先等子进程实际写出首批字节，再持续等待超过传入的 idleTimeoutMs（150ms），确认显式后台永不被静默强杀。
      let first = await adapter.getBackgroundTask(outcome.task.taskId, {
        includeBashActivity: true,
      });
      await vi.waitFor(
        async () => {
          first = await adapter.getBackgroundTask(outcome.task.taskId, {
            includeBashActivity: true,
          });
          expect(first?.status).toBe("running");
          expect(first?.bashActivity?.outputBytes ?? 0).toBeGreaterThan(0);
        },
        { interval: 50, timeout: 10_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 350));

      const beforeCpu = first?.bashActivity?.treeCpuTimeMs ?? 0;
      const second = await adapter.getBackgroundTask(outcome.task.taskId, {
        includeBashActivity: true,
      });
      expect(second?.status).toBe("running");
      expect(second?.bashActivity?.outputBytes).toBeGreaterThan(0);
      expect(second?.bashActivity?.processCount).toBe(1);
      expect(second?.bashActivity?.treeRssKb).toBe(24_576);
      expect(second?.bashActivity?.treeCpuTimeMs).toBe(beforeCpu + 150);
      expect(second?.bashActivity?.cpuDeltaMs).toBe(150);
      expect(second?.bashActivity?.treeScope).toBe("process_tree");

      await adapter.cancelBackgroundTask(outcome.task.taskId);
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("disarms the foreground idle watchdog once auto_on_timeout moves a slow command to the background", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bash-bg-disarm-"));
    const adapter = new NodeExecutionAdapter({
      bashOutputTempDir: join(root, "tmp"),
      idleCheckIntervalMs: 30,
      outputRootDir: join(root, "out"),
    });
    try {
      const cmd = `${NODE_BIN} -e "setInterval(()=>{}, 60_000)"`;
      const outcome = await adapter.runBashWithBackgroundLifecycle(
        // 前台 timeoutMs (200ms) 远早于 idleTimeoutMs (800ms) 触发自动转后台；
        // 转后台后即使再静默超过 1000ms 也不得被前台静默看门狗误杀。
        bashRequest(root, cmd, { idleTimeoutMs: 800, timeoutMs: 200 }),
        { mode: "auto_on_timeout" },
      );

      expect(outcome.kind).toBe("backgrounded");
      if (outcome.kind !== "backgrounded") return;

      await new Promise((resolve) => setTimeout(resolve, 1_100));
      const snap = await adapter.getBackgroundTask(outcome.task.taskId);
      expect(snap?.status).toBe("running");

      await adapter.cancelBackgroundTask(outcome.task.taskId);
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
