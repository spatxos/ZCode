import { useCallback, useRef, useState } from "react";
import {
  bashIdleTimeoutSettingsSchema,
  DEFAULT_BASH_IDLE_TIMEOUT,
  type BashIdleTimeoutSettings,
} from "@zcode/shared";
import {
  TID_SETTINGS_BASH_IDLE_TIMEOUT_ERROR_ALERT,
  TID_SETTINGS_BASH_IDLE_TIMEOUT_SWITCH,
  TID_SETTINGS_BASH_IDLE_TIMEOUT_THRESHOLD_INPUT,
} from "@zcode/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserActionAsync, type UserActionTrigger } from "@/lib/userActionTelemetry.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type BashIdleTimeoutAction = "toggle_bash_idle_timeout" | "change_bash_idle_timeout_threshold";

/** 只做字面量解析：非负整数，其余（空串、负号、小数点、字母）返回 null，交给共享 Schema 拒绝。 */
function parseInteger(text: string): number | null {
  return /^\d+$/.test(text) ? Number(text) : null;
}

/**
 * 输入框的草稿：草稿只留在本地，失焦或回车时提交，没有改动不提交。
 * 父级用已保存的值作为 key，保存成功后整体重建，草稿自动回到已保存值。
 * 被拒绝的草稿留在输入框里并标记非法，直到用户重新输入。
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
      // 保存失败（Host 报错）已由 runUserActionAsync 记录。这里不把草稿标成非法，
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

/**
 * 设置页「前台命令无输出超时」（apps/zcode-cli/docs/design/v2/tool/04-bash.md「前台静默保底看门狗」）。
 * 整块读写：任何一次改动都提交完整对象，并先通过与 CLI 共用的 Schema，非法输入只提示、不写入。
 */
export function BashIdleTimeoutSettingsSection({
  bashIdleTimeout,
  onBashIdleTimeoutChange,
}: {
  bashIdleTimeout?: BashIdleTimeoutSettings;
  onBashIdleTimeoutChange: (next: BashIdleTimeoutSettings) => Promise<void>;
}) {
  const { intl } = useZCodeIntl();
  const [thresholdRejected, setThresholdRejected] = useState(false);
  const config = bashIdleTimeout ?? DEFAULT_BASH_IDLE_TIMEOUT;

  const commit = useCallback(
    async (
      next: unknown,
      action: BashIdleTimeoutAction,
      trigger: UserActionTrigger,
      isThresholdDraft = false,
    ) => {
      const parsed = bashIdleTimeoutSettingsSchema.safeParse(next);
      if (!parsed.success) {
        // 另一个字段取自已保存的值，能被 Schema 拒绝的只有本次提交的阈值输入框。
        if (isThresholdDraft) setThresholdRejected(true);
        return false;
      }
      if (isThresholdDraft) setThresholdRejected(false);
      await runUserActionAsync({
        input: { featureId: "settings.conversation", action, trigger },
        operation: () => onBashIdleTimeoutChange(parsed.data),
        completed: {
          resultSource: "shared_settings",
          ...(action === "toggle_bash_idle_timeout"
            ? { stateAfter: parsed.data.enabled ? "enabled" : "disabled" }
            : {}),
        },
        failureStage: "settings_commit",
      });
      return true;
    },
    [onBashIdleTimeoutChange],
  );

  // 保存失败（Host 报错）已由 runUserActionAsync 记录。开关是受控的，失败后自然回到已保存值，
  // 调用方也不读返回值，所以在这里接住 rejection，不让 void 调用留下未捕获的异常。
  const toggleEnabled = (enabled: boolean) => {
    // 关闭后阈值行会卸载，被拒绝的草稿提示不能悬空。
    if (!enabled) setThresholdRejected(false);
    void commit({ ...config, enabled }, "toggle_bash_idle_timeout", "switch").catch(
      () => undefined,
    );
  };

  const commitThreshold = useCallback(
    (text: string) =>
      // 解析不出来的文本交给 Schema 拒绝，和越界走同一条提示。
      commit(
        { ...config, thresholdSeconds: parseInteger(text) },
        "change_bash_idle_timeout_threshold",
        "keyboard",
        true,
      ),
    [commit, config],
  );

  return (
    <div className="space-y-4">
      <h3 className="text-ui-base font-semibold text-foreground">
        {intl.formatMessage({ id: "settings.bashIdleTimeout" })}
      </h3>
      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.bashIdleTimeout"
          label={intl.formatMessage({ id: "settings.bashIdleTimeoutSwitch" })}
          description={intl.formatMessage({ id: "settings.bashIdleTimeoutDescription" })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.bashIdleTimeoutSwitch" })}
              checked={config.enabled}
              data-testid={TID_SETTINGS_BASH_IDLE_TIMEOUT_SWITCH}
              onCheckedChange={toggleEnabled}
            />
          }
        />
        {config.enabled ? (
          <SettingsRow
            label={intl.formatMessage({ id: "settings.bashIdleTimeoutThreshold" })}
            description={intl.formatMessage({ id: "settings.bashIdleTimeoutThresholdDescription" })}
            control={
              <ThresholdField
                key={config.thresholdSeconds}
                value={String(config.thresholdSeconds)}
                onDraftChange={() => setThresholdRejected(false)}
                onCommit={commitThreshold}
              />
            }
          />
        ) : null}
      </SettingsGroupCard>
      {thresholdRejected ? (
        <Alert variant="destructive" data-testid={TID_SETTINGS_BASH_IDLE_TIMEOUT_ERROR_ALERT}>
          <AlertDescription>
            {intl.formatMessage({ id: "settings.bashIdleTimeoutInvalidThreshold" })}
          </AlertDescription>
        </Alert>
      ) : null}
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.bashIdleTimeoutEffectiveTiming" })}
      </p>
    </div>
  );
}

function ThresholdField({
  value,
  onDraftChange,
  onCommit,
}: {
  value: string;
  onDraftChange: () => void;
  onCommit: (draft: string) => Promise<boolean>;
}) {
  const { intl } = useZCodeIntl();
  const caption = intl.formatMessage({ id: "settings.bashIdleTimeoutThresholdLabel" });
  const field = useDraftCommit(value, onCommit);
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-ui-sm leading-5 text-foreground-subtle">{caption}</div>
      <Input
        size="lg"
        aria-label={caption}
        aria-invalid={field.invalid || undefined}
        data-testid={TID_SETTINGS_BASH_IDLE_TIMEOUT_THRESHOLD_INPUT}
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
