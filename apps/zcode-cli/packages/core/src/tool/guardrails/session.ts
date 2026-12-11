import { isAgentGuardrailsDisabled, type AgentGuardrailsSettings } from "@zcode/shared";
import type { ToolExecutionResult } from "../types.js";
import { evaluateAgentGuardrails, type AgentGuardrailName } from "./rules.js";
import {
  advanceAgentGuardrailWatermarks,
  createAgentGuardrailWatermarkState,
} from "./watermarks.js";

/** 把本次调用的水位提醒并进结果；没有待发提醒时原样返回。 */
export type AgentGuardrailSettler = (result: ToolExecutionResult) => ToolExecutionResult;

export type AgentGuardrailAdmission =
  | { kind: "blocked"; guardrail: AgentGuardrailName; message: string }
  | { kind: "admitted"; settle: AgentGuardrailSettler };

/**
 * 每个 Runtime 一个的护栏会话对象（agent-guardrails.md 4.1、第 6 节）。规则与水位推进都是纯函数，
 * 这里只包一层计数与生命周期；Runtime 与 sessionId 一一对应，所以状态天然按会话隔离，没有全局表。
 */
export interface AgentGuardrailSession {
  /**
   * 工具调用准入：同步执行，先判硬护栏，再推进水位。计数放在准入而不是结算，
   * 是为了让并发批次里的提醒确定地落在「越过水位的那一次调用」上。
   */
  admit(toolName: string, input: unknown): AgentGuardrailAdmission;
  /** 会话收尾时调用：之后准入的调用不再计数、不再发提醒。 */
  dispose(): void;
}

export interface AgentGuardrailSessionPorts {
  /** 会话工具注册表探针，每次调用现查。 */
  hasTool?: (toolName: string) => boolean;
  /** 最近一次模型请求的输入 token（latestContextTokens），每次调用现取。 */
  getContextTokens?: () => number;
}

const settleNothing: AgentGuardrailSettler = (result) => result;

/** 五个开关全关（或 Host 没有下发配置）时不创建对象：executor 里没有可注入的东西，默认行为与旧版一致。 */
export function createAgentGuardrailSessionIfEnabled(
  config: AgentGuardrailsSettings | undefined,
  ports: AgentGuardrailSessionPorts,
): AgentGuardrailSession | undefined {
  // 先判存在再判开关：isAgentGuardrailsDisabled 不是类型守卫，反过来写收窄不了 config。
  if (config && !isAgentGuardrailsDisabled(config)) {
    return createAgentGuardrailSession(config, ports);
  }
  return undefined;
}

export function createAgentGuardrailSession(
  config: AgentGuardrailsSettings,
  ports: AgentGuardrailSessionPorts,
): AgentGuardrailSession {
  let state = createAgentGuardrailWatermarkState();
  let disposed = false;

  return {
    admit(toolName, input) {
      const block = evaluateAgentGuardrails(config, { toolName, input, hasTool: ports.hasTool });
      if (block) return { kind: "blocked", guardrail: block.guardrail, message: block.message };
      // 销毁后只关提醒：会话在收尾，计数不再有意义；硬护栏是纯判定，照常生效。
      if (disposed) return { kind: "admitted", settle: settleNothing };
      const advanced = advanceAgentGuardrailWatermarks({
        state,
        config,
        toolName,
        contextTokens: ports.getContextTokens?.() ?? 0,
        hasTool: ports.hasTool,
      });
      state = advanced.state;
      // 结算函数按调用各持一份提醒：并发批次里提醒跟着「越过水位的那一次调用」走，不会被先完成的别的调用带走。
      let pending = advanced.reminders;
      const settle: AgentGuardrailSettler = (result) => {
        // 结算一次即清：同一份提醒不会被重复追加。
        if (disposed || pending.length === 0) return result;
        // 追加而不是替换：Hook 上下文已经在结果里，提醒排在本批 Hook 上下文之后（agent-guardrails.md 4.4）。
        const settled = {
          ...result,
          hookAdditionalContexts: [...(result.hookAdditionalContexts ?? []), ...pending],
        };
        pending = [];
        return settled;
      };
      return { kind: "admitted", settle };
    },
    dispose() {
      disposed = true;
    },
  };
}
