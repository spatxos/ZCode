import { useCallback, useRef, useState } from "react";
import {
  agentGuardrailsSettingsSchema,
  DEFAULT_AGENT_GUARDRAILS,
  type AgentGuardrailsSettings,
} from "@zcode/shared";
import {
  TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_CHATTER_SHELL_SEARCH_SWITCH,
  TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_SUBAGENTS_SWITCH,
  TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_SWITCH,
  TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_THRESHOLDS_INPUT,
  TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_HARD_INPUT,
  TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SOFT_INPUT,
  TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SWITCH,
  TID_SETTINGS_AGENT_GUARDRAILS_ERROR_ALERT,
  TID_SETTINGS_AGENT_GUARDRAILS_RESET_BUTTON,
  TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_SWITCH,
  TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_THRESHOLDS_INPUT,
} from "@zcode/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserActionAsync, type UserActionTrigger } from "@/lib/userActionTelemetry.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type ThresholdsKind = "consecutiveBashWarning" | "totalToolCallsWarning";
type WatermarkKind = ThresholdsKind | "contextTokensWarning";
type GuardrailsSwitchKey = "blockChatterShellSearch" | "blockSubagents" | WatermarkKind;
type GuardrailsAction =
  | "change_agent_guardrail_thresholds"
  | "reset_agent_guardrails"
  | "toggle_agent_guardrails";
/** 校验失败分两类提示：阈值列表一类，上下文 Token 软/硬阈值一类。 */
type ValidationFailure = "contextTokens" | "thresholds";

/**
 * 把输入拆成十进制数字片段；空输入或出现非数字片段时返回 null。
 * 这里只做词法判断，范围与递增关系交给与 Runtime 共用的 Schema，避免两处规则漂移。
 */
function parseDigitGroups(text: string): number[] | null {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) return null;
  return parts.map(Number);
}

/**
 * 数值输入框：草稿只留在本地，失焦或回车时提交，未改动不提交。
 * 父级用已保存的值作为 key，保存成功后整体重建，草稿自动回到已保存值。
 */
function NumberDraftInput({
  value,
  label,
  testId,
  invalid,
  onDraftChange,
  onCommit,
}: {
  value: string;
  label: string;
  testId: string;
  invalid: boolean;
  onDraftChange: () => void;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const lastSubmitted = useRef<string | null>(null);
  const submit = () => {
    // 回车提交后紧接着的失焦不重复提交同一份文本。
    if (draft === value || lastSubmitted.current === draft) return;
    lastSubmitted.current = draft;
    onCommit(draft);
  };

  return (
    <Input
      size="lg"
      aria-label={label}
      aria-invalid={invalid || undefined}
      data-testid={testId}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        onDraftChange();
      }}
      onBlur={submit}
      onKeyDown={(event) => {
        if (event.key === "Enter") submit();
      }}
    />
  );
}

function NumberField({
  caption,
  ...inputProps
}: {
  caption: string;
  value: string;
  label: string;
  testId: string;
  invalid: boolean;
  onDraftChange: () => void;
  onCommit: (text: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-ui-sm leading-5 text-foreground-subtle">{caption}</div>
      <NumberDraftInput {...inputProps} />
    </div>
  );
}

/**
 * 设置页「Agent 执行护栏与水位提醒」（apps/zcode-cli/docs/design/v2/agent-guardrails.md 2.2）。
 * 整块读写：任何一次改动都提交完整对象，并先通过与 Runtime 共用的 Schema，
 * 非法输入只提示、不写入。
 */
export function AgentGuardrailsSettingsSection({
  agentGuardrails,
  onAgentGuardrailsChange,
}: {
  agentGuardrails?: AgentGuardrailsSettings;
  onAgentGuardrailsChange: (next: AgentGuardrailsSettings) => Promise<void>;
}) {
  const { intl } = useZCodeIntl();
  const [validationFailure, setValidationFailure] = useState<ValidationFailure | null>(null);
  const config = agentGuardrails ?? DEFAULT_AGENT_GUARDRAILS;

  const clearValidationFailure = useCallback(() => {
    setValidationFailure(null);
  }, []);

  const commit = useCallback(
    async (next: unknown, action: GuardrailsAction, trigger: UserActionTrigger) => {
      const parsed = agentGuardrailsSettingsSchema.safeParse(next);
      if (!parsed.success) {
        setValidationFailure(
          parsed.error.issues.some((issue) => issue.path[0] === "contextTokensWarning")
            ? "contextTokens"
            : "thresholds",
        );
        return;
      }
      setValidationFailure(null);
      // 保存失败（Host 报错）已由 runUserActionAsync 记录。这里不再向外抛：四个调用方都是 void commit(...)，
      // 往外抛会留下未捕获的 rejection；受控的开关和输入框会回到已保存值，也不会被误标成非法输入。
      await runUserActionAsync({
        input: { featureId: "settings.conversation", action, trigger },
        operation: () => onAgentGuardrailsChange(parsed.data),
        completed: { resultSource: "shared_settings" },
        failureStage: "settings_commit",
      }).catch(() => undefined);
    },
    [onAgentGuardrailsChange],
  );

  const toggleSwitch = (key: GuardrailsSwitchKey, enabled: boolean) => {
    // 两个硬护栏开关是布尔值，三个水位提醒是带 enabled 的子对象。
    const current = config[key];
    const next =
      typeof current === "boolean"
        ? { ...config, [key]: enabled }
        : { ...config, [key]: { ...current, enabled } };
    void commit(next, "toggle_agent_guardrails", "switch");
  };

  const commitThresholds = (kind: ThresholdsKind, text: string) => {
    const thresholds = parseDigitGroups(text);
    if (!thresholds) {
      setValidationFailure("thresholds");
      return;
    }
    void commit(
      { ...config, [kind]: { ...config[kind], thresholds } },
      "change_agent_guardrail_thresholds",
      "select",
    );
  };

  const commitContextTokens = (field: "hardThreshold" | "softThreshold", text: string) => {
    const values = parseDigitGroups(text);
    if (!values || values.length !== 1) {
      setValidationFailure("contextTokens");
      return;
    }
    void commit(
      { ...config, contextTokensWarning: { ...config.contextTokensWarning, [field]: values[0] } },
      "change_agent_guardrail_thresholds",
      "select",
    );
  };

  const contextTokens = config.contextTokensWarning;
  const thresholdsInvalid = validationFailure === "thresholds";
  const contextTokensInvalid = validationFailure === "contextTokens";

  return (
    <div className="space-y-4">
      <h3 className="text-ui-base font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.agentGuardrails" })}
      </h3>
      <div className="space-y-2">
        <h4 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.agentGuardrailsHardGuardrails" })}
        </h4>
        <SettingsGroupCard>
          <SettingsRow
            searchId="settings.agentGuardrailsBlockSubagents"
            label={intl.formatMessage({ id: "settings.agentGuardrailsBlockSubagents" })}
            description={intl.formatMessage({
              id: "settings.agentGuardrailsBlockSubagentsDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.agentGuardrailsBlockSubagents" })}
                checked={config.blockSubagents}
                data-testid={TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_SUBAGENTS_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("blockSubagents", checked)}
              />
            }
          />
          <SettingsRow
            searchId="settings.agentGuardrailsBlockChatterShellSearch"
            label={intl.formatMessage({ id: "settings.agentGuardrailsBlockChatterShellSearch" })}
            description={intl.formatMessage({
              id: "settings.agentGuardrailsBlockChatterShellSearchDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.agentGuardrailsBlockChatterShellSearch",
                })}
                checked={config.blockChatterShellSearch}
                data-testid={TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_CHATTER_SHELL_SEARCH_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("blockChatterShellSearch", checked)}
              />
            }
          />
        </SettingsGroupCard>
      </div>
      <div className="space-y-2">
        <h4 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.agentGuardrailsWatermarks" })}
        </h4>
        <p className="text-ui-base leading-6 text-foreground-subtle">
          {intl.formatMessage({ id: "settings.agentGuardrailsWatermarksDescription" })}
        </p>
        <SettingsGroupCard>
          <SettingsRow
            searchId="settings.agentGuardrailsConsecutiveBash"
            label={intl.formatMessage({ id: "settings.agentGuardrailsConsecutiveBash" })}
            description={intl.formatMessage({
              id: "settings.agentGuardrailsConsecutiveBashDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.agentGuardrailsConsecutiveBash" })}
                checked={config.consecutiveBashWarning.enabled}
                data-testid={TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("consecutiveBashWarning", checked)}
              />
            }
            detail={
              config.consecutiveBashWarning.enabled ? (
                <NumberField
                  key={config.consecutiveBashWarning.thresholds.join(", ")}
                  caption={intl.formatMessage({ id: "settings.agentGuardrailsThresholdsLabel" })}
                  value={config.consecutiveBashWarning.thresholds.join(", ")}
                  label={intl.formatMessage({ id: "settings.agentGuardrailsThresholdsLabel" })}
                  testId={TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_THRESHOLDS_INPUT}
                  invalid={thresholdsInvalid}
                  onDraftChange={clearValidationFailure}
                  onCommit={(text) => commitThresholds("consecutiveBashWarning", text)}
                />
              ) : undefined
            }
          />
          <SettingsRow
            searchId="settings.agentGuardrailsTotalToolCalls"
            label={intl.formatMessage({ id: "settings.agentGuardrailsTotalToolCalls" })}
            description={intl.formatMessage({
              id: "settings.agentGuardrailsTotalToolCallsDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.agentGuardrailsTotalToolCalls" })}
                checked={config.totalToolCallsWarning.enabled}
                data-testid={TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("totalToolCallsWarning", checked)}
              />
            }
            detail={
              config.totalToolCallsWarning.enabled ? (
                <NumberField
                  key={config.totalToolCallsWarning.thresholds.join(", ")}
                  caption={intl.formatMessage({ id: "settings.agentGuardrailsThresholdsLabel" })}
                  value={config.totalToolCallsWarning.thresholds.join(", ")}
                  label={intl.formatMessage({ id: "settings.agentGuardrailsThresholdsLabel" })}
                  testId={TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_THRESHOLDS_INPUT}
                  invalid={thresholdsInvalid}
                  onDraftChange={clearValidationFailure}
                  onCommit={(text) => commitThresholds("totalToolCallsWarning", text)}
                />
              ) : undefined
            }
          />
          <SettingsRow
            searchId="settings.agentGuardrailsContextTokens"
            label={intl.formatMessage({ id: "settings.agentGuardrailsContextTokens" })}
            description={intl.formatMessage({
              id: "settings.agentGuardrailsContextTokensDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.agentGuardrailsContextTokens" })}
                checked={contextTokens.enabled}
                data-testid={TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("contextTokensWarning", checked)}
              />
            }
            detail={
              contextTokens.enabled ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <NumberField
                    key={String(contextTokens.softThreshold)}
                    caption={intl.formatMessage({
                      id: "settings.agentGuardrailsSoftThresholdLabel",
                    })}
                    value={String(contextTokens.softThreshold)}
                    label={intl.formatMessage({ id: "settings.agentGuardrailsSoftThresholdLabel" })}
                    testId={TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SOFT_INPUT}
                    invalid={contextTokensInvalid}
                    onDraftChange={clearValidationFailure}
                    onCommit={(text) => commitContextTokens("softThreshold", text)}
                  />
                  <NumberField
                    key={String(contextTokens.hardThreshold)}
                    caption={intl.formatMessage({
                      id: "settings.agentGuardrailsHardThresholdLabel",
                    })}
                    value={String(contextTokens.hardThreshold)}
                    label={intl.formatMessage({ id: "settings.agentGuardrailsHardThresholdLabel" })}
                    testId={TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_HARD_INPUT}
                    invalid={contextTokensInvalid}
                    onDraftChange={clearValidationFailure}
                    onCommit={(text) => commitContextTokens("hardThreshold", text)}
                  />
                </div>
              ) : undefined
            }
          />
        </SettingsGroupCard>
        {validationFailure ? (
          <Alert variant="destructive" data-testid={TID_SETTINGS_AGENT_GUARDRAILS_ERROR_ALERT}>
            <AlertDescription>
              {intl.formatMessage({
                id:
                  validationFailure === "contextTokens"
                    ? "settings.agentGuardrailsInvalidContextTokens"
                    : "settings.agentGuardrailsInvalidThresholds",
              })}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "settings.agentGuardrailsResetToDefaults" })}
          control={
            <Button
              variant="outline"
              data-testid={TID_SETTINGS_AGENT_GUARDRAILS_RESET_BUTTON}
              onClick={() =>
                void commit(DEFAULT_AGENT_GUARDRAILS, "reset_agent_guardrails", "button")
              }
            >
              {intl.formatMessage({ id: "settings.agentGuardrailsResetToDefaults" })}
            </Button>
          }
        />
      </SettingsGroupCard>
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.agentGuardrailsEffectiveTiming" })}
      </p>
    </div>
  );
}
