import {
  SessionEventType,
  type GoalCompletionVerificationOutput,
  type SessionEvent,
} from "../deps.js";
import {
  telemetryInputOrigin,
  TELEMETRY_INPUT_ORIGIN_ATTRIBUTE,
} from "./input-intent-persistence.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ContinueActiveTargetLoopOptions, TurnResult } from "../types.js";
import { createRuntimeCommandId } from "../command-queue.js";
import type { TargetContinuationLoopRuntimeCommand } from "../command-queue.js";
import { executeTargetContinuationCommand, pauseActiveTargetForGuardrail } from "./target.js";
import { enqueueCancellableRuntimeCommand } from "./runtime-command-submit.js";

const DEFAULT_GOAL_MAX_CONSECUTIVE_NO_PROGRESS_ITERATIONS = 3;
const ENV_GOAL_MAX_ITERATIONS = "ZCODE_GOAL_MAX_ITERATIONS";
const WORKSPACE_WRITE_TOOL_NAMES = new Set(["Write", "Edit", "ApplyPatch", "NotebookEdit"]);

interface RunActiveTargetContinuationLoopOptions extends ContinueActiveTargetLoopOptions {
  yieldBeforeFirstContinue?: boolean;
}

export async function continueActiveTargetLoop(
  this: AgentRuntimeInternal,
  options: ContinueActiveTargetLoopOptions,
): Promise<TurnResult | null> {
  const traceContext = options.traceContext ?? this.rootTraceContext;

  return await enqueueCancellableRuntimeCommand<
    TurnResult | null,
    TargetContinuationLoopRuntimeCommand
  >(this, {
    abortSignal: options.abortSignal,
    createCommand: ({ reject, resolve }) => ({
      createdAt: new Date(),
      id: createRuntimeCommandId(),
      mode: "target-continuation-loop",
      options: {
        ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
        ...(options.inputId !== undefined ? { inputId: options.inputId } : {}),
        ...(options.intent ? { intent: options.intent } : {}),
        traceContext,
        trigger: options.trigger,
        ...(options.verifyBeforeFirstContinue !== undefined
          ? { verifyBeforeFirstContinue: options.verifyBeforeFirstContinue }
          : {}),
      },
      priority: "next",
      reject,
      resolve,
      traceContext,
    }),
  });
}

export async function runActiveTargetContinuationLoop(
  this: AgentRuntimeInternal,
  options: RunActiveTargetContinuationLoopOptions,
): Promise<TurnResult | null> {
  const originalTrace = options.traceContext ?? this.rootTraceContext;
  const inputOrigin = telemetryInputOrigin(options.intent, originalTrace.attributes);
  // continuationIntent 只在第一轮保留，来源则必须沿整个自动续跑的因果链传递。
  const traceContext = inputOrigin
    ? {
        ...originalTrace,
        attributes: {
          ...originalTrace.attributes,
          [TELEMETRY_INPUT_ORIGIN_ATTRIBUTE]: inputOrigin,
        },
      }
    : originalTrace;
  let verifyBeforeContinue = options.verifyBeforeFirstContinue === true;
  let lastResult: TurnResult | null = null;
  let yieldToPendingCommands = options.yieldBeforeFirstContinue !== false;
  let continuationIntent = options.intent;
  let completedIterations = 0;
  let lastBlocker: NormalizedGoalBlocker | null = null;
  let consecutiveNoProgress = 0;
  let lastTurnHadFileProgress = false;

  const noProgressThreshold = resolveNoProgressThreshold(
    this.config.targetCompletionVerification?.maxConsecutiveNoProgressIterations,
  );
  const maxGoalIterations = resolveMaxGoalIterations(
    this.config.targetCompletionVerification?.maxGoalIterations,
  );

  while (!options.abortSignal?.aborted) {
    if (yieldToPendingCommands && this.runtimeCommandQueue.hasPending()) {
      return lastResult;
    }

    if (
      options.trigger === "task-notification" &&
      verifyBeforeContinue &&
      this.config.targetCompletionVerification?.enabled === false
    ) {
      return lastResult;
    }

    if (maxGoalIterations !== undefined && completedIterations >= maxGoalIterations) {
      await pauseActiveTargetForGuardrail.call(this, {
        details: { completedIterations, maxGoalIterations },
        eventName: "target.continuation.paused_max_iterations",
        goalIteration: completedIterations,
        reason: `Reached configured maxGoalIterations (${maxGoalIterations}) without completion.`,
        traceContext,
        userMessage:
          `Goal automatically paused after reaching the configured maximum continuation iterations ` +
          `(${completedIterations}/${maxGoalIterations}). Review current progress and send /goal resume to continue.`,
      });
      return lastResult;
    }

    const result = await executeTargetContinuationCommand.call(this, {
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
      ...(options.inputId !== undefined ? { inputId: options.inputId } : {}),
      ...(continuationIntent ? { intent: continuationIntent } : {}),
      shouldStopBeforeContinuation: async (verification) => {
        if (noProgressThreshold <= 0) return false;
        const blocker = normalizeGoalBlocker(verification);
        // 上一轮有实质文件变更时清零无进展计数；仅在连续多轮无文件变更且重复同一卡点时触发停跑。
        if (lastTurnHadFileProgress) {
          consecutiveNoProgress = 1;
          lastBlocker = blocker;
          return false;
        }
        if (lastBlocker && isSameGoalBlocker(lastBlocker, blocker)) {
          consecutiveNoProgress += 1;
        } else {
          consecutiveNoProgress = 1;
          lastBlocker = blocker;
        }
        if (consecutiveNoProgress < noProgressThreshold) {
          return false;
        }
        await pauseActiveTargetForGuardrail.call(this, {
          details: {
            blockerNextAction: verification.nextAction,
            blockerReason: verification.reason,
            completedIterations,
            consecutiveNoProgress,
            noProgressThreshold,
          },
          eventName: "target.continuation.paused_no_progress",
          goalIteration: completedIterations + 1,
          nextAction: verification.nextAction ?? null,
          reason:
            `Paused goal after ${consecutiveNoProgress} consecutive iterations with no workspace file progress ` +
            `on the same blocker: ${verification.reason}`,
          traceContext,
          userMessage:
            `Goal automatically paused after ${consecutiveNoProgress} consecutive iterations with no workspace progress ` +
            `on the same blocker: ${verification.reason}` +
            (verification.nextAction ? ` Suggested next action: ${verification.nextAction}` : "") +
            " Resolve the blocker or send /goal resume to continue.",
        });
        return true;
      },
      traceContext,
      verifyBeforeContinue,
    });
    if (!result) return lastResult;

    lastResult = result;
    completedIterations += 1;
    lastTurnHadFileProgress = await didTurnProduceWorkspaceFileProgress.call(this, result);
    // 第一次 continuation 应用并持久化本次 Submission；后续自动轮次读取新的
    // Session Selection，从而沿用上一轮，也允许中间插入的用户 Turn 成为新权威。
    continuationIntent = undefined;
    verifyBeforeContinue = true;
    yieldToPendingCommands = true;
  }

  return lastResult;
}

interface NormalizedGoalBlocker {
  nextAction: string;
  reason: string;
}

function normalizeBlockerText(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeGoalBlocker(
  verification: GoalCompletionVerificationOutput,
): NormalizedGoalBlocker {
  return {
    nextAction: normalizeBlockerText(verification.nextAction),
    reason: normalizeBlockerText(verification.reason),
  };
}

function isSameGoalBlocker(a: NormalizedGoalBlocker, b: NormalizedGoalBlocker): boolean {
  if (a.reason.length > 0 && a.reason === b.reason) return true;
  if (a.nextAction.length > 0 && a.nextAction === b.nextAction) return true;
  return false;
}

async function didTurnProduceWorkspaceFileProgress(
  this: AgentRuntimeInternal,
  result: TurnResult,
): Promise<boolean> {
  if (hasWorkspaceFileProgressInEvents(result.events)) {
    return true;
  }
  // TurnResult.events 不包含工具执行器直接写入 eventStore 的 ToolCallStarted/ToolCallResult；
  // 当本轮未产出 checkpoint/fileChanges 摘要时，按 turnId 回查 eventStore 识别成功的工作区写入工具。
  if (!this.eventStore) return false;
  try {
    const sessionEvents = await this.eventStore.getEvents(this.sessionId);
    const turnEvents = sessionEvents.filter((event) => event.turnId === result.turnId);
    return hasWorkspaceFileProgressInEvents(turnEvents);
  } catch {
    return false;
  }
}

function hasWorkspaceFileProgressInEvents(
  events: readonly SessionEvent[] | undefined,
): boolean {
  if (!Array.isArray(events) || events.length === 0) {
    return false;
  }
  const mutatingToolCallIds = new Set<string>();
  for (const event of events) {
    if (event.type === SessionEventType.CheckpointCreated) {
      const payload = event.payload as { files?: unknown[]; fileCount?: number } | undefined;
      if (
        (Array.isArray(payload?.files) && payload.files.length > 0) ||
        (payload?.fileCount ?? 0) > 0
      ) {
        return true;
      }
      continue;
    }
    if (event.type === SessionEventType.ModelComplete) {
      const payload = event.payload as { fileChanges?: { files?: number } } | undefined;
      if ((payload?.fileChanges?.files ?? 0) > 0) {
        return true;
      }
      continue;
    }
    if (event.type === SessionEventType.ToolCallStarted) {
      const payload = event.payload as
        | {
            toolCallId?: string;
            toolName?: string;
            readOnly?: boolean;
            sideEffectScope?: string;
          }
        | undefined;
      if (!payload?.toolCallId) continue;
      if (
        (payload.toolName && WORKSPACE_WRITE_TOOL_NAMES.has(payload.toolName)) ||
        (payload.readOnly === false && payload.sideEffectScope === "workspace")
      ) {
        mutatingToolCallIds.add(payload.toolCallId);
      }
      continue;
    }
    if (event.type === SessionEventType.ToolCallResult) {
      const payload = event.payload as
        | { toolCallId?: string; result?: { success?: boolean } }
        | undefined;
      if (
        payload?.toolCallId &&
        mutatingToolCallIds.has(payload.toolCallId) &&
        payload.result?.success === true
      ) {
        return true;
      }
    }
  }
  return false;
}

function resolveNoProgressThreshold(configured: number | undefined): number {
  if (configured === undefined) return DEFAULT_GOAL_MAX_CONSECUTIVE_NO_PROGRESS_ITERATIONS;
  if (!Number.isFinite(configured) || configured <= 0) return 0;
  return Math.floor(configured);
}

function resolveMaxGoalIterations(configured: number | undefined): number | undefined {
  if (configured !== undefined && Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  const raw = process.env[ENV_GOAL_MAX_ITERATIONS]?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}
