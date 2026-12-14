import { describe, expect, it } from "vitest";
import type { ModelNetworkStatusEvent } from "@zcode/contracts";
import type { AiSdkModelRuntime } from "../src/model/runner-runtime.js";
import {
  MODEL_STREAM_IDLE_TIMEOUT_MAX_RETRY_INCREMENT_MS,
  MODEL_STREAM_IDLE_TIMEOUT_RETRY_INCREMENT_MS,
  resolveModelStreamIdleTimeoutMs,
} from "../src/model/stream-idle-timeout.js";
import { executeAdapterStreamText } from "./test-adapter-model.js";
import {
  TestAiSdkModelAdapter as AiSdkModelAdapter,
  TestProviderConfigFixture,
} from "./test-provider-config.js";

function createTestRegistry() {
  return new TestProviderConfigFixture({
    defaultProvider: "test",
    providers: {
      test: {
        apiKey: "test-key",
        baseURL: "https://example.test/v1",
        createLanguageModel: () => ({}),
        kind: "openai-compatible",
      },
    },
  });
}

describe("Stream idle timeout classification & retry increment cap", () => {
  it("caps retry increment at MODEL_STREAM_IDLE_TIMEOUT_MAX_RETRY_INCREMENT_MS", () => {
    expect(resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: 600_000, retryNumber: 0 })).toBe(
      600_000,
    );
    expect(resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: 600_000, retryNumber: 2 })).toBe(
      600_000 + 2 * MODEL_STREAM_IDLE_TIMEOUT_RETRY_INCREMENT_MS,
    );
    expect(resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: 600_000, retryNumber: 4 })).toBe(
      600_000 + MODEL_STREAM_IDLE_TIMEOUT_MAX_RETRY_INCREMENT_MS,
    );
    expect(resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: 600_000, retryNumber: 10 })).toBe(
      600_000 + MODEL_STREAM_IDLE_TIMEOUT_MAX_RETRY_INCREMENT_MS,
    );
    expect(resolveModelStreamIdleTimeoutMs({ baseTimeoutMs: 600_000, retryNumber: 50 })).toBe(
      600_000 + MODEL_STREAM_IDLE_TIMEOUT_MAX_RETRY_INCREMENT_MS,
    );
  });

  it("classifies stall before first provider event as ttft_timeout", async () => {
    const statusEvents: ModelNetworkStatusEvent[] = [];
    const loggedWarnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const runtime: AiSdkModelRuntime = {
      generateText() {
        throw new Error("not used");
      },
      streamText(options) {
        return {
          fullStream: {
            async *[Symbol.asyncIterator]() {
              await new Promise<never>((_, reject) => {
                options.abortSignal?.addEventListener(
                  "abort",
                  () => reject(options.abortSignal?.reason ?? new Error("aborted")),
                  { once: true },
                );
              });
            },
          },
        } as never;
      },
    };
    const adapter = new AiSdkModelAdapter({
      logger: {
        debug() {},
        error() {},
        info() {},
        warn(message, context) {
          loggedWarnings.push({ message, context });
        },
      } as never,
      registry: createTestRegistry(),
      retry: { baseDelayMs: 0, jitter: false, maxAttempts: 1, maxDelayMs: 0 },
      runtime,
      streamIdleTimeoutMs: 25,
    });

    await expect(
      (async () => {
        for await (const _event of executeAdapterStreamText(adapter, {
          providerId: "test" as never,
          modelId: "model-a" as never,
          messages: [{ role: "user", content: "ttft stall" }],
          statusSink: {
            publish(event) {
              statusEvents.push(event);
            },
          },
        })) {
          // drain
        }
      })(),
    ).rejects.toThrow(/Model stream stalled/);

    expect(statusEvents.find((event) => event.type === "model_stream_stalled")).toMatchObject({
      stallKind: "ttft_timeout",
      type: "model_stream_stalled",
    });
    expect(
      loggedWarnings.find((entry) => entry.context?.event === "model.stream.stalled")?.context,
    ).toMatchObject({
      stallKind: "ttft_timeout",
    });
  });

  it("classifies stall after receiving first provider event as mid_stream_stall", async () => {
    const statusEvents: ModelNetworkStatusEvent[] = [];
    const loggedWarnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const runtime: AiSdkModelRuntime = {
      generateText() {
        throw new Error("not used");
      },
      streamText(options) {
        return {
          fullStream: {
            async *[Symbol.asyncIterator]() {
              yield { type: "text-delta", id: "t1", text: "partial..." };
              await new Promise<never>((_, reject) => {
                options.abortSignal?.addEventListener(
                  "abort",
                  () => reject(options.abortSignal?.reason ?? new Error("aborted")),
                  { once: true },
                );
              });
            },
          },
        } as never;
      },
    };
    const adapter = new AiSdkModelAdapter({
      logger: {
        debug() {},
        error() {},
        info() {},
        warn(message, context) {
          loggedWarnings.push({ message, context });
        },
      } as never,
      registry: createTestRegistry(),
      retry: { baseDelayMs: 0, jitter: false, maxAttempts: 1, maxDelayMs: 0 },
      runtime,
      streamIdleTimeoutMs: 25,
    });

    const receivedEvents: unknown[] = [];
    let thrown: unknown;
    try {
      for await (const event of executeAdapterStreamText(adapter, {
        providerId: "test" as never,
        modelId: "model-a" as never,
        messages: [{ role: "user", content: "mid stream stall" }],
        statusSink: {
          publish(event) {
            statusEvents.push(event);
          },
        },
      })) {
        receivedEvents.push(event);
      }
    } catch (error) {
      thrown = error;
    }

    expect(thrown ?? receivedEvents.find((e) => (e as { type?: string }).type === "error")).toBeDefined();
    expect(statusEvents.find((event) => event.type === "model_stream_stalled")).toMatchObject({
      stallKind: "mid_stream_stall",
      type: "model_stream_stalled",
    });
    expect(
      loggedWarnings.find((entry) => entry.context?.event === "model.stream.stalled")?.context,
    ).toMatchObject({
      stallKind: "mid_stream_stall",
    });
  });
});
