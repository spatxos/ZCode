export interface BashTimeoutPolicy {
  defaultTimeoutMs: number;
  maxTimeoutMs: number;
  /** 可选前台无输出静默保底阈值（ms）；缺省或 <= 0 表示关闭，不误杀正常慢构建/测试。 */
  idleTimeoutMs?: number;
}

export const DEFAULT_BASH_TIMEOUT_MS = 120_000;
export const DEFAULT_BASH_MAX_TIMEOUT_MS = 600_000;

export const DEFAULT_BASH_TIMEOUT_POLICY: BashTimeoutPolicy = {
  defaultTimeoutMs: DEFAULT_BASH_TIMEOUT_MS,
  maxTimeoutMs: DEFAULT_BASH_MAX_TIMEOUT_MS,
};

export function resolveBashTimeoutPolicy(
  env: Readonly<Record<string, string | undefined>>,
): BashTimeoutPolicy {
  const defaultTimeoutMs =
    parsePositiveTimeout(env.BASH_DEFAULT_TIMEOUT_MS) ?? DEFAULT_BASH_TIMEOUT_MS;
  const configuredMaxTimeoutMs = parsePositiveTimeout(env.BASH_MAX_TIMEOUT_MS);
  const idleTimeoutMs = parsePositiveTimeout(env.BASH_IDLE_TIMEOUT_MS);

  return {
    defaultTimeoutMs,
    maxTimeoutMs:
      configuredMaxTimeoutMs !== undefined
        ? Math.max(configuredMaxTimeoutMs, defaultTimeoutMs)
        : Math.max(DEFAULT_BASH_MAX_TIMEOUT_MS, defaultTimeoutMs),
    ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
  };
}

export function resolveBashTimeoutMs(
  inputTimeoutMs: number | undefined,
  policy: BashTimeoutPolicy,
): number {
  return Math.min(inputTimeoutMs || policy.defaultTimeoutMs, policy.maxTimeoutMs);
}

/**
 * 组装会话的 Bash 超时策略，并决定前台静默保底阈值的来源（04-bash.md「前台静默保底看门狗」）。
 * 唯一所有者在此：bootstrap 只调用，不自行拼策略，避免默认超时与上限在两处漂移。
 *
 * - 显式 `explicit`（runtimeConfig.bashTimeoutPolicy）整体优先，与加入前 `??` 的语义一致；
 *   只在它没有指定静默阈值、且设置块已开启时，才补上设置块的阈值。
 * - 没有显式策略时以环境变量策略为底（保留 BASH_DEFAULT_TIMEOUT_MS / BASH_MAX_TIMEOUT_MS），
 *   已开启的设置块覆盖环境变量 `BASH_IDLE_TIMEOUT_MS`；设置块缺席或关闭则沿用环境变量（独立 CLI 的入口）。
 * 阈值一定是正整数毫秒：schema 已限定 30～3600 秒，这里再兜底一次，非法值一律视为关闭。
 */
export function resolveSessionBashTimeoutPolicy(input: {
  env: Readonly<Record<string, string | undefined>>;
  explicit?: BashTimeoutPolicy;
  setting?: { enabled?: boolean; thresholdSeconds?: number } | null;
}): BashTimeoutPolicy {
  if (input.explicit) {
    return input.explicit.idleTimeoutMs === undefined
      ? applyBashIdleTimeoutSetting(input.explicit, input.setting)
      : input.explicit;
  }
  return applyBashIdleTimeoutSetting(resolveBashTimeoutPolicy(input.env), input.setting);
}

function applyBashIdleTimeoutSetting(
  policy: BashTimeoutPolicy,
  setting: { enabled?: boolean; thresholdSeconds?: number } | null | undefined,
): BashTimeoutPolicy {
  const thresholdSeconds = setting?.thresholdSeconds;
  const thresholdMs =
    setting?.enabled === true &&
    typeof thresholdSeconds === "number" &&
    Number.isFinite(thresholdSeconds)
      ? Math.round(thresholdSeconds * 1000)
      : 0;
  return thresholdMs > 0 ? { ...policy, idleTimeoutMs: thresholdMs } : policy;
}

function parsePositiveTimeout(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;

  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) || parsed <= 0 ? undefined : parsed;
}
