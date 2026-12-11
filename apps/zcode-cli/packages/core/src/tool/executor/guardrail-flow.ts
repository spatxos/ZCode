import {
  traceContextToLogContext,
  type CollaborationMode,
  type TraceContext,
  type ToolExecutionSpanWriter,
} from "@zcode/contracts";
import type { ExecutableToolCall, ToolExecutionResult } from "../types.js";
import { createPermissionErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
import type { ToolExecutorDeps } from "./types.js";

/** 错误结果 `context.source` 的取值；UI 与日志据此区分护栏拦截和 Hook deny。 */
export const AGENT_GUARDRAIL_SOURCE = "agent_guardrail";

/**
 * 单次调用的水位结算挂点。准入通过的调用由护栏会话对象给出结算函数，外层在拿到最终结果后调用；
 * 早于护栏返回的调用没有结算函数，结果原样返回。
 */
export interface AgentGuardrailCallSlot {
  settle?: (result: ToolExecutionResult) => ToolExecutionResult;
}

/**
 * 硬护栏准入（agent-guardrails.md 3.1、第 5 节）。排在入参校验与归一化之后、外部 PreToolUse 之前：
 * 命中时不运行 Hook、权限询问与 handler，直接返回与 Hook deny 同一错误通道的结果。
 * 返回 undefined 表示放行（结算函数已放进 slot）。
 */
export async function admitAgentGuardrail(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  input: unknown,
  mode: CollaborationMode,
  traceContext: TraceContext,
  telemetry: ToolExecutionSpanWriter | undefined,
  slot: AgentGuardrailCallSlot,
): Promise<ToolExecutionResult | undefined> {
  const guardrail = deps.agentGuardrail;
  if (!guardrail) return undefined;
  const admission = guardrail.admit(toolCall.name, input);
  if (admission.kind === "admitted") {
    slot.settle = admission.settle;
    return undefined;
  }
  // 不包 plan / workflow 的 turn 控制：护栏拦截不是用户反馈，不该触发 turn 停止或后续跟进。
  const result = createPermissionErrorResult(toolCall, admission.message, {
    decision: "deny",
    mode,
    reason: admission.message,
    source: AGENT_GUARDRAIL_SOURCE,
    guardrail: admission.guardrail,
  });
  await emitToolCallError(
    deps,
    toolCall.id,
    traceContext,
    traceContext.turnId ?? deps.turnId,
    result.error,
  );
  deps.logger?.warn("Tool call blocked by agent guardrail", {
    ...traceContextToLogContext(traceContext),
    event: "tool.call.guardrail_blocked",
    guardrail: admission.guardrail,
    module: "core.tool.executor",
    status: "failed",
    toolCallId: toolCall.id,
    toolName: toolCall.name,
  });
  telemetry?.setPermissionDecision("denied");
  telemetry?.finishDenied("policy_denied");
  return result;
}
