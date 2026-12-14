import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  createSessionId,
  type ModelEvent,
  type ModelRequest,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../../adapters/src/storage/session-store/sqlite-session-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import {
  createTestModelFactory,
  type TestModelExecutionObservation,
} from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";

describe("Goal completion verifier streaming transport and retry cap", () => {
  it("consumes streamText internally when modelStreaming is on without emitting assistant streaming deltas", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-verifier-stream-on-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const eventStore = createTestSessionEventStore();
    const sessionId = createSessionId("verifier-stream-on");
    let generateCalls = 0;
    let streamCalls = 0;
    const verifierObservations: TestModelExecutionObservation[] = [];

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        modelStreaming: "on",
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore,
        sessionStore: store,
        modelFactory: createTestModelFactory({
          async generateText() {
            generateCalls += 1;
            throw new Error("generateText should not be called when modelStreaming is on");
          },
          async *streamText(
            request: ModelRequest,
            observation: TestModelExecutionObservation,
          ): AsyncIterable<ModelEvent> {
            streamCalls += 1;
            if (request.tools?.length === 0) {
              verifierObservations.push(observation);
              yield { id: "r1", type: "reasoning_start" };
              yield { id: "r1", type: "reasoning_delta", text: "Checking build & test evidence..." };
              yield { id: "r1", type: "reasoning_end" };
              yield { id: "t1", type: "text_start" };
              yield { id: "t1", type: "text_delta", text: '{"passed": true, ' };
              yield { id: "t1", type: "text_delta", text: '"reason": "All checks passed."}' };
              yield { id: "t1", type: "text_end" };
              yield {
                type: "finish",
                finishReason: "stop",
                usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
              };
              return;
            }
            yield { id: "m1", type: "text_start" };
            yield { id: "m1", type: "text_delta", text: "Implemented and verified." };
            yield { id: "m1", type: "text_end" };
            yield {
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
            };
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Verify streaming");
      await store.setTarget({ sessionID: sessionId, objective: "Verify streaming completion" });
      await runtime.executeTurn("work done");
      const continuation = await runtime.continueActiveTargetIfIdle({
        verifyBeforeContinue: true,
      });

      expect(continuation).toBeNull();
      expect(generateCalls).toBe(0);
      expect(streamCalls).toBe(2);
      expect(verifierObservations).toHaveLength(1);
      expect(verifierObservations[0]?.invocationContext?.modelRetryMaxAttemptsCap).toBe(3);
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("complete");

      const events = await eventStore.getEvents(sessionId);
      const streamEvents = events.filter(
        (event) => event.type === SessionEventType.ModelStreaming,
      );
      expect(JSON.stringify(streamEvents)).not.toContain("Checking build & test evidence");
      expect(JSON.stringify(streamEvents)).not.toContain("All checks passed.");
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails open without looping when verifier stream ends before finish or errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-verifier-stream-eof-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const eventStore = createTestSessionEventStore();
    const sessionId = createSessionId("verifier-stream-eof");

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        modelStreaming: "on",
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore,
        sessionStore: store,
        modelFactory: createTestModelFactory({
          async *streamText(request: ModelRequest): AsyncIterable<ModelEvent> {
            if (request.tools?.length === 0) {
              yield { id: "r1", type: "reasoning_delta", text: "still thinking" };
              // 模拟流异常提前结束且没有 finish 事件
              return;
            }
            yield { id: "m1", type: "text_delta", text: "done" };
            yield {
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            };
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Verify stream EOF fail-open");
      await store.setTarget({ sessionID: sessionId, objective: "Verify stream EOF" });
      await runtime.executeTurn("work done");
      const continuation = await runtime.continueActiveTargetIfIdle({
        verifyBeforeContinue: true,
      });

      expect(continuation).toBeNull();
      // fail-open：裁判流异常提前结束时按既有 failOpenGoalCompletionVerification 放行，避免无限续跑
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("complete");
      const events = await eventStore.getEvents(sessionId);
      const failedVerification = events.find(
        (event) =>
          event.type === SessionEventType.TargetCompletionVerification &&
          (event.payload as { status?: string }).status === "failed_closed",
      );
      expect(failedVerification?.payload).toMatchObject({
        status: "failed_closed",
        verification: {
          passed: true,
          reason: expect.stringContaining("ended before finish"),
        },
      });
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stays on generateText with retry cap when modelStreaming is off", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-verifier-stream-off-"));
    const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const sessionId = createSessionId("verifier-stream-off");
    let verifierCap: number | undefined;

    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        modelStreaming: "off",
        titleGeneration: { enabled: false },
        workspacePath: root,
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: store,
        modelFactory: createTestModelFactory({
          async generateText(request: ModelRequest, observation: TestModelExecutionObservation) {
            if (request.tools?.length === 0) {
              verifierCap = observation.invocationContext?.modelRetryMaxAttemptsCap;
              return {
                text: JSON.stringify({ passed: true, reason: "Verified offline." }),
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              };
            }
            return {
              text: "work done",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            };
          },
          async *streamText() {
            throw new Error("streamText should not be called when modelStreaming is off");
          },
        }),
      },
    );

    try {
      await runtime.ensureSessionPersistedForExternalActivity("/goal Verify non-streaming");
      await store.setTarget({ sessionID: sessionId, objective: "Verify non-streaming" });
      await runtime.executeTurn("work done");
      const continuation = await runtime.continueActiveTargetIfIdle({
        verifyBeforeContinue: true,
      });

      expect(continuation).toBeNull();
      expect(verifierCap).toBe(3);
      expect((await store.readTarget({ sessionID: sessionId }))?.status).toBe("complete");
    } finally {
      await runtime.closeBrowserSession();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
