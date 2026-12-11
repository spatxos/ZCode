import type { AgentGuardrailsSettings } from "@zcode/shared";
import { agentGuardrailToolAdvice, isBashToolName } from "./rules.js";

/**
 * 每会话水位状态（agent-guardrails.md 4.1）。只有计数和「已提醒」标记，不持久化；
 * 冷恢复、fork、新会话都从 0 起算。
 */
export interface AgentGuardrailWatermarkState {
  /** 连续 Bash 调用次数；调用非 Bash 工具时归零。 */
  consecutiveBash: number;
  /** 本轮连续里已提醒过的档位，随连续计数一起清空。 */
  consecutiveBashReminded: number[];
  /** 累计工具调用次数，整个会话只增不减。 */
  totalToolCalls: number;
  /** 已提醒过的累计档位，每档每会话一次。 */
  totalToolCallsReminded: number[];
  contextTokensSoftReminded: boolean;
  contextTokensHardReminded: boolean;
}

export function createAgentGuardrailWatermarkState(): AgentGuardrailWatermarkState {
  return {
    consecutiveBash: 0,
    consecutiveBashReminded: [],
    totalToolCalls: 0,
    totalToolCallsReminded: [],
    contextTokensSoftReminded: false,
    contextTokensHardReminded: false,
  };
}

export interface AgentGuardrailWatermarkInput {
  state: AgentGuardrailWatermarkState;
  config: AgentGuardrailsSettings;
  toolName: string;
  /** 最近一次模型请求的输入 token；尚无已提交 usage 时为 0，表示本次不观测。 */
  contextTokens: number;
  hasTool?: (toolName: string) => boolean;
}

export interface AgentGuardrailWatermarkResult {
  state: AgentGuardrailWatermarkState;
  /** 本次越过水位的提醒文本，按触发顺序排列；未达阈值为空数组。 */
  reminders: string[];
}

/**
 * 一次已准入的工具调用之后的水位推进（agent-guardrails.md 4.2–4.3）。纯 reducer：
 * 不改入参，返回新状态。调用方只对通过入参校验、且未被硬护栏拦截的调用调用它。
 */
export function advanceAgentGuardrailWatermarks(
  input: AgentGuardrailWatermarkInput,
): AgentGuardrailWatermarkResult {
  const { config, toolName, contextTokens } = input;
  const isBash = isBashToolName(toolName);
  const state: AgentGuardrailWatermarkState = {
    ...input.state,
    consecutiveBash: isBash ? input.state.consecutiveBash + 1 : 0,
    consecutiveBashReminded: isBash ? [...input.state.consecutiveBashReminded] : [],
    totalToolCalls: input.state.totalToolCalls + 1,
    totalToolCallsReminded: [...input.state.totalToolCallsReminded],
  };
  const reminders: string[] = [];

  if (config.consecutiveBashWarning.enabled && isBash) {
    const tier = takeNewTier(
      config.consecutiveBashWarning.thresholds,
      state.consecutiveBash,
      state.consecutiveBashReminded,
    );
    if (tier !== undefined) {
      reminders.push(
        `Agent guardrail reminder: ${state.consecutiveBash} Bash calls in a row (threshold ${tier}). ` +
          `${agentGuardrailToolAdvice(input.hasTool)}. This is advice only; the call was not blocked.`,
      );
    }
  }

  if (config.totalToolCallsWarning.enabled) {
    const tier = takeNewTier(
      config.totalToolCallsWarning.thresholds,
      state.totalToolCalls,
      state.totalToolCallsReminded,
    );
    if (tier !== undefined) {
      reminders.push(
        `Agent guardrail reminder: this session has made ${state.totalToolCalls} tool calls ` +
          `(threshold ${tier}). Keep each step purposeful, wrap up the current task, and hand off ` +
          `with a summary instead of starting new work. This is advice only; the call was not blocked.`,
      );
    }
  }

  const tokenWarning = config.contextTokensWarning;
  if (tokenWarning.enabled && contextTokens > 0) {
    // 一次观测同时越过软、硬两档时只发硬提醒：更紧急的那条已经包含了软提醒的要求。
    if (contextTokens >= tokenWarning.hardThreshold) {
      if (!state.contextTokensHardReminded) {
        state.contextTokensHardReminded = true;
        state.contextTokensSoftReminded = true;
        reminders.push(
          `Agent guardrail reminder: context is at about ${contextTokens} tokens (hard threshold ` +
            `${tokenWarning.hardThreshold}). Stop and wrap up now: write a handoff summary, and do not ` +
            `start new tasks or long tool chains in this session. This is advice only; the call was ` +
            `not blocked.`,
        );
      }
    } else if (contextTokens >= tokenWarning.softThreshold && !state.contextTokensSoftReminded) {
      state.contextTokensSoftReminded = true;
      reminders.push(
        `Agent guardrail reminder: context is at about ${contextTokens} tokens (soft threshold ` +
          `${tokenWarning.softThreshold}). Finish the current task, then hand off; do not start a ` +
          `new task in this session. This is advice only; the call was not blocked.`,
      );
    }
  }

  return { state, reminders };
}

/**
 * 取本次新越过的最高档位并记为已提醒；没有新档位时返回 undefined。
 * 计数每次只加一，一次至多越过一个档位，按「全部未提醒的已越档」处理只为稳妥。
 */
function takeNewTier(
  thresholds: readonly number[],
  count: number,
  reminded: number[],
): number | undefined {
  const crossed = thresholds.filter(
    (threshold) => threshold <= count && !reminded.includes(threshold),
  );
  if (crossed.length === 0) return undefined;
  reminded.push(...crossed);
  return crossed[crossed.length - 1];
}
