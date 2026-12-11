import { useCallback, useRef, useState } from "react";
import {
  contextCompactionSettingsSchema,
  DEFAULT_CONTEXT_COMPACTION,
  type ContextCompactionSettings,
} from "@zcode/shared";
import {
  TID_SETTINGS_CONTEXT_COMPACTION_ARCHIVE_SWITCH,
  TID_SETTINGS_CONTEXT_COMPACTION_AUTO_COMPACT_SWITCH,
  TID_SETTINGS_CONTEXT_COMPACTION_ERROR_ALERT,
  TID_SETTINGS_CONTEXT_COMPACTION_INSTRUCTIONS_INPUT,
  TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_KEEP_RECENT_INPUT,
  TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_RATIO_INPUT,
  TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_SWITCH,
  TID_SETTINGS_CONTEXT_COMPACTION_RESET_BUTTON,
  TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_OPTION,
  TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT,
  TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_PERCENT_INPUT,
  TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_TOKENS_INPUT,
  testId,
} from "@zcode/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  runUserActionAsync,
  type UserActionResult,
  type UserActionTrigger,
} from "@/lib/userActionTelemetry.js";
import { SettingsFormTextarea } from "@/settings/SettingsFormTextarea.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type ThresholdMode = ContextCompactionSettings["autoCompactThresholdMode"];
type CompactionSwitchKey =
  | "archiveTranscriptOnCompact"
  | "autoCompactEnabled"
  | "microcompactEnabled";
/** 可以单独提交草稿的输入框；校验失败按它定位提示和非法态。 */
type DraftField =
  | "autoCompactThresholdPercent"
  | "autoCompactThresholdTokens"
  | "customCompactInstructions"
  | "microcompactKeepRecentToolResults"
  | "microcompactThresholdRatio";
type CompactionAction =
  | "change_context_compaction_instructions"
  | "change_context_compaction_microcompact"
  | "change_context_compaction_threshold"
  | "reset_context_compaction"
  | "toggle_context_compaction";

const THRESHOLD_MODES: readonly ThresholdMode[] = ["default", "percent", "tokens"];

/**
 * 比例缺省不写入设置文件，只在输入框里显示 0.9（规格 9.2）。
 * 与 core 的 DEFAULT_MICROCOMPACT_THRESHOLD_RATIO 是同一个数，改一处要同步另一处。
 */
const DISPLAY_MICROCOMPACT_THRESHOLD_RATIO = 0.9;

const DRAFT_ACTION: Record<DraftField, CompactionAction> = {
  autoCompactThresholdPercent: "change_context_compaction_threshold",
  autoCompactThresholdTokens: "change_context_compaction_threshold",
  customCompactInstructions: "change_context_compaction_instructions",
  microcompactKeepRecentToolResults: "change_context_compaction_microcompact",
  microcompactThresholdRatio: "change_context_compaction_microcompact",
};

const INVALID_MESSAGE_ID: Record<DraftField, string> = {
  autoCompactThresholdPercent: "settings.contextCompactionInvalidPercent",
  autoCompactThresholdTokens: "settings.contextCompactionInvalidTokens",
  customCompactInstructions: "settings.contextCompactionInvalidInstructions",
  microcompactKeepRecentToolResults: "settings.contextCompactionInvalidKeepRecent",
  microcompactThresholdRatio: "settings.contextCompactionInvalidRatio",
};

/**
 * 只做字面量解析：非负的整数或小数，其余（空串、负号、百分号、字母）返回 null。
 * 这里不判断范围，范围与上限都在与 CLI 共用的 Schema 里，避免两处规则漂移。
 */
function parseNumber(text: string): number | null {
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

/**
 * 输入框的草稿：草稿只留在本地，失焦或回车时提交，没有改动不提交。
 * 父级用已保存的值作为 key，保存成功后整体重建，草稿自动回到已保存值。
 * 被拒绝的草稿留在输入框里并标记非法，直到用户重新输入；再次提交会重新校验并重新提示。
 */
function useDraftCommit(value: string, onCommit: (draft: string) => Promise<boolean>) {
  const [draft, setDraft] = useState(value);
  const [rejectedDraft, setRejectedDraft] = useState<string | null>(null);
  // 回车提交后紧接着的失焦不重复提交：保存进行中时跳过，同一份文本保存成功后也不再提交。
  const submitting = useRef(false);
  const acceptedDraft = useRef<string | null>(null);

  const submit = useCallback(async () => {
    if (submitting.current || draft === value || acceptedDraft.current === draft) return;
    submitting.current = true;
    try {
      if (await onCommit(draft)) acceptedDraft.current = draft;
      setRejectedDraft(acceptedDraft.current === draft ? null : draft);
    } catch {
      // 保存失败（Host 报错）已由 runUserActionAsync 记录。这里不把草稿标成非法（规格 7.6），
      // 也不让异常冒到调用方的 void submit() 变成未捕获的 rejection；草稿留在框里，可以再次提交。
    } finally {
      submitting.current = false;
    }
  }, [draft, value, onCommit]);

  const onChange = useCallback((next: string) => {
    setDraft(next);
    setRejectedDraft(null);
  }, []);

  return { draft, invalid: rejectedDraft === draft, onChange, submit };
}

function NumberField({
  caption,
  value,
  testId,
  onDraftChange,
  onCommit,
}: {
  caption: string;
  value: string;
  testId: string;
  onDraftChange: () => void;
  onCommit: (draft: string) => Promise<boolean>;
}) {
  const field = useDraftCommit(value, onCommit);
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-ui-sm leading-5 text-foreground-subtle">{caption}</div>
      <Input
        size="lg"
        aria-label={caption}
        aria-invalid={field.invalid || undefined}
        data-testid={testId}
        className="w-full max-w-xs"
        value={field.draft}
        onChange={(event) => {
          field.onChange(event.target.value);
          onDraftChange();
        }}
        onBlur={() => void field.submit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") void field.submit();
        }}
      />
    </div>
  );
}

/** 多行指令：回车换行而不是提交，只在失焦时保存；原样写入，不去首尾空白。 */
function InstructionsField({
  label,
  placeholder,
  value,
  onDraftChange,
  onCommit,
}: {
  label: string;
  placeholder: string;
  value: string;
  onDraftChange: () => void;
  onCommit: (draft: string) => Promise<boolean>;
}) {
  const field = useDraftCommit(value, onCommit);
  return (
    <SettingsFormTextarea
      aria-label={label}
      aria-invalid={field.invalid || undefined}
      data-testid={TID_SETTINGS_CONTEXT_COMPACTION_INSTRUCTIONS_INPUT}
      placeholder={placeholder}
      value={field.draft}
      onChange={(event) => {
        field.onChange(event.target.value);
        onDraftChange();
      }}
      onBlur={() => void field.submit()}
    />
  );
}

interface CommitOptions {
  /** 本次提交来自哪个输入框；Schema 拒绝时提示归到它上面。 */
  field?: DraftField;
  /** 「恢复默认值」：其它输入框被拒绝的草稿也一并作废，提示全部清除。 */
  resetsDrafts?: boolean;
  result?: UserActionResult;
}

/**
 * 设置页「上下文压缩」（apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md 7.6）。
 * 整块读写：任何一次改动都提交完整对象，并先通过与 CLI 共用的 Schema，非法输入只提示、不写入。
 */
export function ContextCompactionSettingsSection({
  contextCompaction,
  onContextCompactionChange,
}: {
  contextCompaction?: ContextCompactionSettings;
  onContextCompactionChange: (next: ContextCompactionSettings) => Promise<void>;
}) {
  const { intl } = useZCodeIntl();
  const [validationFailure, setValidationFailure] = useState<{ field: DraftField } | null>(null);
  const [resetVersion, setResetVersion] = useState(0);
  const config = contextCompaction ?? DEFAULT_CONTEXT_COMPACTION;

  const commit = useCallback(
    async (
      next: unknown,
      action: CompactionAction,
      trigger: UserActionTrigger,
      options: CommitOptions = {},
    ) => {
      const parsed = contextCompactionSettingsSchema.safeParse(next);
      if (!parsed.success) {
        // 其余字段都取自已保存的值，能被 Schema 拒绝的只有本次提交的这个输入框。
        if (options.field) setValidationFailure({ field: options.field });
        return false;
      }
      if (options.field) {
        setValidationFailure((current) => (current?.field === options.field ? null : current));
      } else if (options.resetsDrafts) {
        setValidationFailure(null);
      }
      await runUserActionAsync({
        input: { featureId: "settings.conversation", action, trigger },
        operation: () => onContextCompactionChange(parsed.data),
        completed: { resultSource: "shared_settings", ...options.result },
        failureStage: "settings_commit",
      });
      return true;
    },
    [onContextCompactionChange],
  );

  // 保存失败（Host 报错）已由 runUserActionAsync 记录。开关、下拉和「恢复默认值」是受控的，失败后自然
  // 回到已保存值，调用方也不读返回值，所以在这里接住 rejection，不让 void 调用留下未捕获的异常。
  const commitQuietly = (
    next: unknown,
    action: CompactionAction,
    trigger: UserActionTrigger,
    options?: CommitOptions,
  ) => {
    void commit(next, action, trigger, options).catch(() => undefined);
  };

  // 只清除针对这个输入框的提示；别的输入框被拒绝的草稿还在，提示保留。
  const clearDraftFailure = useCallback((field: DraftField) => {
    setValidationFailure((current) => (current?.field === field ? null : current));
  }, []);

  const commitDraft = useCallback(
    (field: DraftField, text: string) =>
      commit(
        // 解析不出来的文本交给 Schema 拒绝，和越界走同一条提示。
        { ...config, [field]: field === "customCompactInstructions" ? text : parseNumber(text) },
        DRAFT_ACTION[field],
        "keyboard",
        { field },
      ),
    [commit, config],
  );

  const toggleSwitch = (key: CompactionSwitchKey, enabled: boolean) => {
    // 从已保存的对象出发整块提交：比例这个键原本不存在，就不会被带进去。
    commitQuietly({ ...config, [key]: enabled }, "toggle_context_compaction", "switch", {
      result: { stateAfter: enabled ? "enabled" : "disabled" },
    });
  };

  const changeThresholdMode = (mode: string) => {
    commitQuietly(
      { ...config, autoCompactThresholdMode: mode },
      "change_context_compaction_threshold",
      "select",
      { result: { valueAfter: mode } },
    );
  };

  const resetToDefaults = () => {
    // 被拒绝的草稿可能停在一个本来就是默认值的输入框里，恢复默认后它的已保存值不变、不会重建：整体重建一次。
    setResetVersion((version) => version + 1);
    commitQuietly(DEFAULT_CONTEXT_COMPACTION, "reset_context_compaction", "button", {
      resetsDrafts: true,
    });
  };

  const thresholdMode = config.autoCompactThresholdMode;
  const microcompactRatio = String(
    config.microcompactThresholdRatio ?? DISPLAY_MICROCOMPACT_THRESHOLD_RATIO,
  );

  return (
    <div className="space-y-4">
      <h3 className="text-ui-base font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.contextCompaction" })}
      </h3>
      <div key={resetVersion} className="space-y-4">
        <SettingsGroupCard>
          <SettingsRow
            searchId="settings.contextCompactionAutoCompact"
            label={intl.formatMessage({ id: "settings.contextCompactionAutoCompact" })}
            description={intl.formatMessage({
              id: "settings.contextCompactionAutoCompactDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.contextCompactionAutoCompact" })}
                checked={config.autoCompactEnabled}
                data-testid={TID_SETTINGS_CONTEXT_COMPACTION_AUTO_COMPACT_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("autoCompactEnabled", checked)}
              />
            }
          />
          <SettingsRow
            searchId="settings.contextCompactionThreshold"
            label={intl.formatMessage({ id: "settings.contextCompactionThreshold" })}
            description={intl.formatMessage({
              id: "settings.contextCompactionThresholdDescription",
            })}
            control={
              <Select value={thresholdMode} onValueChange={changeThresholdMode}>
                <SelectTrigger
                  size="lg"
                  aria-label={intl.formatMessage({ id: "settings.contextCompactionThreshold" })}
                  data-testid={TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT}
                  className="w-full min-w-0 justify-between"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {THRESHOLD_MODES.map((mode) => (
                    <SelectItem
                      key={mode}
                      value={mode}
                      data-testid={testId(
                        TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_OPTION,
                        mode,
                      )}
                    >
                      {intl.formatMessage({
                        id: `settings.contextCompactionThresholdMode.${mode}`,
                      })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
            detail={
              thresholdMode === "percent" ? (
                <NumberField
                  key={String(config.autoCompactThresholdPercent)}
                  caption={intl.formatMessage({
                    id: "settings.contextCompactionThresholdPercentLabel",
                  })}
                  value={String(config.autoCompactThresholdPercent)}
                  testId={TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_PERCENT_INPUT}
                  onDraftChange={() => clearDraftFailure("autoCompactThresholdPercent")}
                  onCommit={(text) => commitDraft("autoCompactThresholdPercent", text)}
                />
              ) : thresholdMode === "tokens" ? (
                <NumberField
                  key={String(config.autoCompactThresholdTokens)}
                  caption={intl.formatMessage({
                    id: "settings.contextCompactionThresholdTokensLabel",
                  })}
                  value={String(config.autoCompactThresholdTokens)}
                  testId={TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_TOKENS_INPUT}
                  onDraftChange={() => clearDraftFailure("autoCompactThresholdTokens")}
                  onCommit={(text) => commitDraft("autoCompactThresholdTokens", text)}
                />
              ) : undefined
            }
          />
          <SettingsRow
            searchId="settings.contextCompactionMicrocompact"
            label={intl.formatMessage({ id: "settings.contextCompactionMicrocompact" })}
            description={intl.formatMessage({
              id: "settings.contextCompactionMicrocompactDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.contextCompactionMicrocompact" })}
                checked={config.microcompactEnabled}
                data-testid={TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("microcompactEnabled", checked)}
              />
            }
            detail={
              config.microcompactEnabled ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <NumberField
                    key={microcompactRatio}
                    caption={intl.formatMessage({
                      id: "settings.contextCompactionMicrocompactRatioLabel",
                    })}
                    value={microcompactRatio}
                    testId={TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_RATIO_INPUT}
                    onDraftChange={() => clearDraftFailure("microcompactThresholdRatio")}
                    onCommit={(text) => commitDraft("microcompactThresholdRatio", text)}
                  />
                  <NumberField
                    key={String(config.microcompactKeepRecentToolResults)}
                    caption={intl.formatMessage({
                      id: "settings.contextCompactionMicrocompactKeepRecentLabel",
                    })}
                    value={String(config.microcompactKeepRecentToolResults)}
                    testId={TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_KEEP_RECENT_INPUT}
                    onDraftChange={() => clearDraftFailure("microcompactKeepRecentToolResults")}
                    onCommit={(text) => commitDraft("microcompactKeepRecentToolResults", text)}
                  />
                </div>
              ) : undefined
            }
          />
          <SettingsRow
            searchId="settings.contextCompactionArchive"
            label={intl.formatMessage({ id: "settings.contextCompactionArchive" })}
            description={intl.formatMessage({ id: "settings.contextCompactionArchiveDescription" })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.contextCompactionArchive" })}
                checked={config.archiveTranscriptOnCompact}
                data-testid={TID_SETTINGS_CONTEXT_COMPACTION_ARCHIVE_SWITCH}
                onCheckedChange={(checked) => toggleSwitch("archiveTranscriptOnCompact", checked)}
              />
            }
          />
          <SettingsRow
            searchId="settings.contextCompactionInstructions"
            label={intl.formatMessage({ id: "settings.contextCompactionInstructions" })}
            description={intl.formatMessage({
              id: "settings.contextCompactionInstructionsDescription",
            })}
            control={null}
            detail={
              <InstructionsField
                key={config.customCompactInstructions}
                label={intl.formatMessage({ id: "settings.contextCompactionInstructions" })}
                placeholder={intl.formatMessage({
                  id: "settings.contextCompactionInstructionsPlaceholder",
                })}
                value={config.customCompactInstructions}
                onDraftChange={() => clearDraftFailure("customCompactInstructions")}
                onCommit={(text) => commitDraft("customCompactInstructions", text)}
              />
            }
          />
        </SettingsGroupCard>
        {validationFailure ? (
          <Alert variant="destructive" data-testid={TID_SETTINGS_CONTEXT_COMPACTION_ERROR_ALERT}>
            <AlertDescription>
              {intl.formatMessage({ id: INVALID_MESSAGE_ID[validationFailure.field] })}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "settings.contextCompactionResetToDefaults" })}
          control={
            <Button
              variant="outline"
              data-testid={TID_SETTINGS_CONTEXT_COMPACTION_RESET_BUTTON}
              onClick={resetToDefaults}
            >
              {intl.formatMessage({ id: "settings.contextCompactionResetToDefaults" })}
            </Button>
          }
        />
      </SettingsGroupCard>
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.contextCompactionEffectiveTiming" })}
      </p>
    </div>
  );
}
