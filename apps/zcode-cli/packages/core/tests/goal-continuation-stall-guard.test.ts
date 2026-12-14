import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  createSessionId,
  type ModelRequest,
  type TargetCompletionVerificationPayload,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../../adapters/src/storage/session-store/sqlite-session-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createToolRegistry } from "../src/tool/registry.js";

describe("Goal continuation stall detection & optional maxGoalIterations guardrail", () => {
  it("pauses active goal after 3 consecutive no-progress verifier rejections on the same blocker", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-goal-no-progress-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const eventStore = createTestSessionEventStore();
    const sessionId = createSessionId("goal-no-progress");
    const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
    let workTurns = 0;
    let verifierCalls = 0;

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        modelStreaming: "off",
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore,
        logger: {
          child() {
            return this;
          },
          debug() {},
          error() {},
          info() {},
          warn(message: string, context?: Record<string, unknown>) {
            warnings.push({ message, context });
          },
        } as never,
        sessionStore: store,
        modelFactory: createTestModelFactory({
          async generateText(request: ModelRequest) {
            if (request.tools?.length === 0) {
              verifierCalls += 1;
              return {
                text: JSON.stringify({
                  passed: false,
                  reason: "Build still fails with missing SDK v143",
                  nextAction: "Fix missing SDK v143 and rerun build",
                }),
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
              };
            }
            workTurns += 1;
            return {
              text: `Retried check #${workTurns} without modifying files.`,
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            };
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Fix SDK build");
      await store.setTarget({ sessionID: sessionId, objective: "Fix SDK build" });
      await runtime.executeTurn("initial attempt");
      await runtime.continueActiveTargetLoop({
        trigger: "post-turn",
        verifyBeforeFirstContinue: true,
      });

      // 第 1 次 verifier 失败 → 续跑 1；第 2 次相同卡点失败 → 续跑 2；第 3 次相同卡点且无文件进展 → 暂停目标并停跑。
      expect(verifierCalls).toBe(3);
      expect(workTurns).toBe(3); // 1 initial + 2 continuations
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("paused");
      expect(
        warnings.some((entry) => entry.context?.event === "target.continuation.paused_no_progress"),
      ).toBe(true);

      // 向用户呈现的卡点时间线事件（实时事件流 + SQLite 持久化 goal_verification timeline，不污染模型上下文）。
      const events = await eventStore.getEvents(sessionId);
      const pauseEvent = events.find(
        (event) =>
          event.type === SessionEventType.TargetCompletionVerification &&
          (event.payload as TargetCompletionVerificationPayload).status === "cancelled",
      );
      expect(pauseEvent).toBeDefined();
      const pausePayload = pauseEvent?.payload as TargetCompletionVerificationPayload;
      expect(pausePayload.verification?.passed).toBe(false);
      expect(pausePayload.verification?.reason).toContain("Build still fails with missing SDK v143");
      expect(pausePayload.verification?.reason).toContain("/goal resume");

      const persistedMessages = await store.messages({
        sessionID: sessionId,
        contentProfile: "full",
      });
      const pauseTimelineMessage = persistedMessages.find((msg) =>
        msg.parts.some(
          (part) =>
            part.type === "timeline" &&
            part.timelineType === "goal_verification" &&
            part.status === "cancelled",
        ),
      );
      expect(pauseTimelineMessage?.info.semantics).toMatchObject({
        kind: "timeline_event",
        providerVisibility: "hidden",
        uiVisibility: "visible",
      });
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("resets the no-progress streak when a continuation turn makes real workspace file edits", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-goal-progress-reset-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const sessionId = createSessionId("goal-progress-reset");
    const registry = createToolRegistry();
    let writeExecutions = 0;
    registry.register({
      capability: "Mock workspace writer tool for progress tracking",
      metadata: {
        name: "WriteLike",
        description: "Mock workspace writer",
        readOnly: false,
        destructive: false,
        concurrentSafe: false,
        sideEffectScope: "workspace",
        riskLevel: "low",
        needsApproval: false,
      },
      inputSchema: { type: "object", properties: { file: { type: "string" } } },
      outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      async handler() {
        writeExecutions += 1;
        return { ok: true };
      },
    });

    let verifierCalls = 0;
    let modelStep = 0;
    let editUsedInContinuation = 0;

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "yolo",
        modelStreaming: "off",
        targetCompletionVerification: {
          maxConsecutiveNoProgressIterations: 2,
        },
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: store,
        toolRegistry: registry,
        modelFactory: createTestModelFactory({
          async generateText(request: ModelRequest) {
            if (request.tools?.length === 0) {
              verifierCalls += 1;
              if (verifierCalls >= 4) {
                return {
                  text: JSON.stringify({
                    passed: true,
                    reason: "Tests now pass.",
                  }),
                  finishReason: "stop",
                  usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
                };
              }
              return {
                text: JSON.stringify({
                  passed: false,
                  reason: "Unit test still failing",
                  nextAction: "Edit code to fix unit test",
                }),
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
              };
            }
            modelStep += 1;
            // 在每个 continuation turn 首步调用 Edit，产生实质文件变更，重置无进展计数。
            if (modelStep > 1 && editUsedInContinuation < verifierCalls) {
              editUsedInContinuation += 1;
              return {
                text: "Editing source file...",
                finishReason: "tool-calls",
                toolCalls: [
                  {
                    id: `edit_${editUsedInContinuation}`,
                    name: "WriteLike",
                    input: { file: "src/app.ts" },
                  },
                ],
                usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
              };
            }
            return {
              text: "Applied edit and checked.",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            };
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Fix unit test");
      await store.setTarget({ sessionID: sessionId, objective: "Fix unit test" });
      await runtime.executeTurn("initial attempt");
      await runtime.continueActiveTargetLoop({
        trigger: "post-turn",
        verifyBeforeFirstContinue: true,
      });

      // 尽管阈值设为 2 且 verifier 连续 3 次返回相同 reason，但每轮都有写文件进展，不被误停，最终正常 complete。
      expect(writeExecutions).toBe(3);
      expect(verifierCalls).toBe(4);
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("complete");
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("enforces optional maxGoalIterations as an extreme-runaway backstop", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-goal-max-iter-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const eventStore = createTestSessionEventStore();
    const sessionId = createSessionId("goal-max-iter");
    let verifierCalls = 0;

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        modelStreaming: "off",
        targetCompletionVerification: {
          maxConsecutiveNoProgressIterations: 0,
          maxGoalIterations: 2,
        },
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore,
        sessionStore: store,
        modelFactory: createTestModelFactory({
          async generateText(request: ModelRequest) {
            if (request.tools?.length === 0) {
              verifierCalls += 1;
              return {
                text: JSON.stringify({
                  passed: false,
                  reason: `Different issue #${verifierCalls}`,
                  nextAction: `Step #${verifierCalls}`,
                }),
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
              };
            }
            return {
              text: "Working...",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            };
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Run bounded iterations");
      await store.setTarget({ sessionID: sessionId, objective: "Run bounded iterations" });
      await runtime.executeTurn("initial attempt");
      await runtime.continueActiveTargetLoop({
        trigger: "post-turn",
        verifyBeforeFirstContinue: true,
      });

      expect(verifierCalls).toBe(2);
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("paused");
      const events = await eventStore.getEvents(sessionId);
      const pauseEvent = events.find(
        (event) =>
          event.type === SessionEventType.TargetCompletionVerification &&
          (event.payload as TargetCompletionVerificationPayload).status === "cancelled",
      );
      expect(
        (pauseEvent?.payload as TargetCompletionVerificationPayload | undefined)?.verification
          ?.reason,
      ).toContain("maximum continuation iterations (2/2)");
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
