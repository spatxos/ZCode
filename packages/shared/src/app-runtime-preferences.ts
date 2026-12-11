import { z } from "zod";

export const appToolSearchModeSchema = z.enum(["auto", "local", "off"]);
export type AppToolSearchMode = z.infer<typeof appToolSearchModeSchema>;
/**
 * App 设置缺省的 ToolSearch 模式：设置 schema、Host 偏好响应与设置页初始显示都读这一处。
 * 独立 CLI 不读 App 设置，默认值另行定义；旧 Host 协议响应缺字段时仍按 off 解析。
 */
export const DEFAULT_APP_TOOL_SEARCH_MODE: AppToolSearchMode = "off";

export const APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL = "settings:app-runtime-preferences";
export const ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV = "ZCODE_E2E_ASK_USER_QUESTION_CLOCK_SCALE";

export const appRuntimePreferencesChangedBroadcastPayloadSchema = z
  .object({
    askUserQuestionAutoResolutionEnabled: z.boolean(),
    modelIoFullRetentionEnabled: z.boolean().default(false),
    pluginAutoRecommendationEnabled: z.boolean().default(false),
  })
  .strict();

export type AppRuntimePreferencesChangedBroadcastPayload = z.infer<
  typeof appRuntimePreferencesChangedBroadcastPayloadSchema
>;

/**
 * 计数型水位提醒的档位列表：逐个严格递增的正整数。上限 8 条，避免把提醒配成每步一响。
 * 连续 Bash 与累计工具调用两项共用这条约束。
 */
const agentGuardrailsThresholdsSchema = z
  .array(z.number().int().min(1))
  .min(1)
  .max(8)
  .refine(
    (values) => values.every((value, index) => index === 0 || value > (values[index - 1] ?? 0)),
    {
      message: "thresholds must be strictly ascending",
    },
  );

// 缺省值一律用工厂返回：zod 的 default 不会克隆，直接写字面量会让所有解析结果共享同一个数组。
// 三个子对象各自带 default：zod 只在子对象本身出现时才补它内部的默认值，整块缺席的子对象必须能单独补齐，
// 否则 Host 只下发部分子对象（例如仅打开硬护栏）或设置文件缺字段时会整块校验失败。
const agentGuardrailsSettingsObject = {
  blockSubagents: z.boolean().default(false),
  blockChatterShellSearch: z.boolean().default(false),
  consecutiveBashWarning: z
    .object({
      enabled: z.boolean().default(false),
      thresholds: agentGuardrailsThresholdsSchema.default(() => [6, 12, 20]),
    })
    .strict()
    .default(() => ({ enabled: false, thresholds: [6, 12, 20] })),
  totalToolCallsWarning: z
    .object({
      enabled: z.boolean().default(false),
      thresholds: agentGuardrailsThresholdsSchema.default(() => [60, 120, 180]),
    })
    .strict()
    .default(() => ({ enabled: false, thresholds: [60, 120, 180] })),
  contextTokensWarning: z
    .object({
      enabled: z.boolean().default(false),
      softThreshold: z.number().int().min(1).default(200_000),
      hardThreshold: z.number().int().min(1).default(280_000),
    })
    .strict()
    .default(() => ({ enabled: false, softThreshold: 200_000, hardThreshold: 280_000 })),
};

/**
 * Agent 执行硬护栏与会话水位提醒（apps/zcode-cli/docs/design/v2/agent-guardrails.md）。
 * 全部默认关闭。整块读写：设置页提交的一定是完整对象，不做字段级合并；子对象 strict，未知字段整体拒绝。
 */
export const agentGuardrailsSettingsSchema = z
  .object(agentGuardrailsSettingsObject)
  .strict()
  .refine(
    (value) => value.contextTokensWarning.hardThreshold > value.contextTokensWarning.softThreshold,
    {
      message: "hardThreshold must be greater than softThreshold",
      path: ["contextTokensWarning", "hardThreshold"],
    },
  );
export type AgentGuardrailsSettings = z.output<typeof agentGuardrailsSettingsSchema>;

export const DEFAULT_AGENT_GUARDRAILS: AgentGuardrailsSettings = {
  blockSubagents: false,
  blockChatterShellSearch: false,
  consecutiveBashWarning: { enabled: false, thresholds: [6, 12, 20] },
  totalToolCallsWarning: { enabled: false, thresholds: [60, 120, 180] },
  contextTokensWarning: { enabled: false, softThreshold: 200_000, hardThreshold: 280_000 },
};

/**
 * 字段缺席或五个开关全关时为真。Host 据此决定是否下发字段、CLI 据此决定是否创建护栏会话对象，
 * 保证默认配置下协议字节与 executor 行为都不变。
 */
export function isAgentGuardrailsDisabled(config: AgentGuardrailsSettings | undefined): boolean {
  if (!config) return true;
  return (
    !config.blockSubagents &&
    !config.blockChatterShellSearch &&
    !config.consecutiveBashWarning.enabled &&
    !config.totalToolCallsWarning.enabled &&
    !config.contextTokensWarning.enabled
  );
}
