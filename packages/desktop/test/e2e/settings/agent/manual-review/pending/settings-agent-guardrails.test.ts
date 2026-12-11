import { join } from "node:path";
import { Key } from "webdriverio";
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
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import { clearAppData, clickTestIdByDom, readSettings } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// 用例定义见 apps/zcode-cli/docs/design/v2/agent-guardrails.md 第 7 节「设置界面验收用例」（AG01–AG05）。
// 全程不发模型请求。数值输入框只在对应开关打开时渲染，回车或失焦提交，非法输入只提示、不写入。
type Guardrails = NonNullable<Awaited<ReturnType<typeof readSettings>>["agentGuardrails"]>;
type SwitchKey =
  | "blockSubagents"
  | "blockChatterShellSearch"
  | "consecutiveBash"
  | "totalToolCalls"
  | "contextTokens";
type InputKey =
  | "consecutiveBashThresholds"
  | "totalToolCallsThresholds"
  | "contextTokensSoft"
  | "contextTokensHard";
type InputState = { value: string; invalid: boolean };
type UiState = {
  switches: Record<SwitchKey, boolean>;
  inputs: Record<InputKey, InputState | null>;
  alert: string | null;
  alertRole: string | null;
};

const SWITCH_IDS = {
  blockSubagents: TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_SUBAGENTS_SWITCH,
  blockChatterShellSearch: TID_SETTINGS_AGENT_GUARDRAILS_BLOCK_CHATTER_SHELL_SEARCH_SWITCH,
  consecutiveBash: TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_SWITCH,
  totalToolCalls: TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_SWITCH,
  contextTokens: TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SWITCH,
} as const;
const SWITCH_KEYS: readonly SwitchKey[] = Object.keys(SWITCH_IDS) as readonly SwitchKey[];
const WATERMARK_KEYS: readonly SwitchKey[] = ["consecutiveBash", "totalToolCalls", "contextTokens"];
const INPUT_IDS = {
  consecutiveBashThresholds: TID_SETTINGS_AGENT_GUARDRAILS_CONSECUTIVE_BASH_THRESHOLDS_INPUT,
  totalToolCallsThresholds: TID_SETTINGS_AGENT_GUARDRAILS_TOTAL_TOOL_CALLS_THRESHOLDS_INPUT,
  contextTokensSoft: TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_SOFT_INPUT,
  contextTokensHard: TID_SETTINGS_AGENT_GUARDRAILS_CONTEXT_TOKENS_HARD_INPUT,
} as const;

// 默认值按规格 2.1 写成字面量，不引用产品常量：常量被改错时用例要能发现。
const DEFAULTS: Guardrails = {
  blockSubagents: false,
  blockChatterShellSearch: false,
  consecutiveBashWarning: { enabled: false, thresholds: [6, 12, 20] },
  totalToolCallsWarning: { enabled: false, thresholds: [60, 120, 180] },
  contextTokensWarning: { enabled: false, softThreshold: 200_000, hardThreshold: 280_000 },
};

// 搜索索引里的固定 id 与五个开关行一一对应。
const SEARCH_ROWS = [
  {
    id: "settings.agentGuardrailsBlockSubagents",
    key: "blockSubagents",
    label: { "zh-CN": "拦截子智能体调用", "en-US": "Block subagent calls" },
  },
  {
    id: "settings.agentGuardrailsBlockChatterShellSearch",
    key: "blockChatterShellSearch",
    label: {
      "zh-CN": "拦截纯搜读类 Shell 命令",
      "en-US": "Block shell commands that only search or read",
    },
  },
  {
    id: "settings.agentGuardrailsConsecutiveBash",
    key: "consecutiveBash",
    label: { "zh-CN": "连续 Shell 调用", "en-US": "Consecutive shell calls" },
  },
  {
    id: "settings.agentGuardrailsTotalToolCalls",
    key: "totalToolCalls",
    label: { "zh-CN": "累计工具调用", "en-US": "Total tool calls" },
  },
  {
    id: "settings.agentGuardrailsContextTokens",
    key: "contextTokens",
    label: { "zh-CN": "上下文 Token", "en-US": "Context tokens" },
  },
] as const;

const COPY = {
  "zh-CN": {
    title: "Agent 执行护栏与水位提醒",
    visible: [
      "Agent 执行护栏与水位提醒",
      "执行硬护栏",
      "Agent/Task 调用在执行前即被拦截，并提示 Agent 在当前会话内直接完成。",
      "仅用于列目录、搜索、读文件的 Bash 命令会被拦截，并引导改用 Read/Grep 或合并为单次脚本；构建、版本控制、脚本与文件变更命令不受影响。",
      "会话水位提醒",
      "通过工具结果向 Agent 注入建议性提醒。未达阈值时完全静默，每档阈值每个会话只提醒一次。",
      "连续调用 Bash 时提醒 Agent；调用其他工具即重新计数，并重置已发送的提醒。",
      "提醒 Agent 控制单步粒度，并在持续过久时适时收尾交接。",
      "按最近一次模型请求的输入 Token 与软、硬阈值比较。软阈值提醒完成当前任务后交接；硬阈值提醒立即收尾，不再开始新任务。",
      "阈值（逐个递增的正整数，逗号分隔）",
      "软阈值（Token）",
      "硬阈值（Token）",
      "恢复默认值",
      "对新会话及变更后恢复的会话生效；已在运行中的会话保持原设置，直到其被释放。",
    ],
    invalidThresholds: "阈值须为 1～8 个逐个递增的正整数，本次未保存。",
    invalidContextTokens: "硬阈值必须大于软阈值，且均为正整数，本次未保存。",
  },
  "en-US": {
    title: "Agent guardrails & session watermarks",
    visible: [
      "Agent guardrails & session watermarks",
      "Execution guardrails",
      "Stops Agent and Task calls before they run and tells the agent to do the work itself in this session.",
      "Stops Bash commands that only list, search or read files, and points the agent to Read/Grep or one merged script. Builds, version control, scripts and file changes are never blocked.",
      "Session watermark reminders",
      "Advisory notes added to the tool result for the agent. Silent until a threshold is crossed, and each threshold reminds once per session.",
      "Reminds the agent when Bash calls happen back to back. Any other tool call resets the count and the reminders already sent.",
      "Reminds the agent to keep each step small and to wrap up with a handoff when the work has gone on for long.",
      "Compares the input tokens of the latest model request with a soft and a hard threshold. Soft: finish the current task, then hand off. Hard: stop and hand off without starting new work.",
      "Thresholds (ascending positive integers, separated by commas)",
      "Soft threshold (tokens)",
      "Hard threshold (tokens)",
      "Restore defaults",
      "Applies to new sessions and to sessions restored after the change. Sessions that are already running keep their previous settings until they are released.",
    ],
    invalidThresholds:
      "Thresholds must be 1 to 8 positive integers in strictly ascending order. Nothing was saved.",
    invalidContextTokens:
      "The hard threshold must be greater than the soft threshold, and both must be positive integers. Nothing was saved.",
  },
} as const;
type Locale = keyof typeof COPY;
// 这 8 种语言没有本设置区的 key，整段回落到英文。
const FALLBACK_LOCALES = ["es-ES", "hi-IN", "id-ID", "ja-JP", "ko-KR", "pt-BR", "ru-RU", "tr-TR"];

const agentNav = testId(TID_SETTINGS_SECTION_NAV, "agentBehavior");
const page = () => $(`[data-testid="${TID_SETTINGS_PAGE}"]`);
const switchEl = (key: SwitchKey) => $(`[data-testid="${SWITCH_IDS[key]}"]`);
const inputEl = (key: InputKey) => $(`[data-testid="${INPUT_IDS[key]}"]`);
const searchInput = () => $('[data-testid="settings-search-input"]');
const searchResult = (id: string) => $(`[data-settings-search-result="${id}"]`);
const searchAnchor = (id: string) => $(`[data-settings-search-id="${id}"]`);

const readGuardrails = async () => (await readSettings()).agentGuardrails;

// setting.json 的键顺序由写入方决定，比较前统一按键排序。
function sorted(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sorted(item)]),
  );
}
const stable = (value: unknown) => JSON.stringify(sorted(value));

async function setLocale(locale: string) {
  await browser.execute((locale) => {
    const actions = (
      window as typeof window & { __testActions?: { setLocale(value: string): void } }
    ).__testActions;
    if (!actions) throw new Error("Missing UI test actions");
    actions.setLocale(locale);
  }, locale);
  await browser.waitUntil(() =>
    browser.execute((locale) => document.documentElement.lang === locale, locale),
  );
}

const readUi = () =>
  browser.execute(
    (ids) => {
      const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);
      const checked = (id: string) => find(id)?.getAttribute("aria-checked") === "true";
      const inputState = (id: string) => {
        const node = find(id);
        return node instanceof HTMLInputElement
          ? { value: node.value, invalid: node.getAttribute("aria-invalid") === "true" }
          : null;
      };
      const alert = find(ids.errorAlert);
      return {
        switches: {
          blockSubagents: checked(ids.switches.blockSubagents),
          blockChatterShellSearch: checked(ids.switches.blockChatterShellSearch),
          consecutiveBash: checked(ids.switches.consecutiveBash),
          totalToolCalls: checked(ids.switches.totalToolCalls),
          contextTokens: checked(ids.switches.contextTokens),
        },
        inputs: {
          consecutiveBashThresholds: inputState(ids.inputs.consecutiveBashThresholds),
          totalToolCallsThresholds: inputState(ids.inputs.totalToolCallsThresholds),
          contextTokensSoft: inputState(ids.inputs.contextTokensSoft),
          contextTokensHard: inputState(ids.inputs.contextTokensHard),
        },
        alert: alert?.textContent?.trim() || null,
        alertRole: alert?.getAttribute("role") ?? null,
      };
    },
    {
      switches: SWITCH_IDS,
      inputs: INPUT_IDS,
      errorAlert: TID_SETTINGS_AGENT_GUARDRAILS_ERROR_ALERT,
    },
  );

// 开关关闭时对应的数值输入框不渲染；阈值列表回显为逗号分隔，Token 回显为原样数字。
function expectedUi(expected: Guardrails): UiState {
  const thresholds = (values: number[]) => ({ value: values.join(", "), invalid: false });
  const tokens = (value: number) => ({ value: String(value), invalid: false });
  return {
    switches: {
      blockSubagents: expected.blockSubagents,
      blockChatterShellSearch: expected.blockChatterShellSearch,
      consecutiveBash: expected.consecutiveBashWarning.enabled,
      totalToolCalls: expected.totalToolCallsWarning.enabled,
      contextTokens: expected.contextTokensWarning.enabled,
    },
    inputs: {
      consecutiveBashThresholds: expected.consecutiveBashWarning.enabled
        ? thresholds(expected.consecutiveBashWarning.thresholds)
        : null,
      totalToolCallsThresholds: expected.totalToolCallsWarning.enabled
        ? thresholds(expected.totalToolCallsWarning.thresholds)
        : null,
      contextTokensSoft: expected.contextTokensWarning.enabled
        ? tokens(expected.contextTokensWarning.softThreshold)
        : null,
      contextTokensHard: expected.contextTokensWarning.enabled
        ? tokens(expected.contextTokensWarning.hardThreshold)
        : null,
    },
    alert: null,
    alertRole: null,
  };
}

// 等不到期望状态时把实际值带进错误信息，失败报告里能直接看出差在哪。
async function waitForUiState(expected: Guardrails, label: string) {
  try {
    await browser.waitUntil(async () => stable(await readUi()) === stable(expectedUi(expected)), {
      timeout: 15_000,
    });
  } catch {
    throw new Error(`${label}：界面与期望不一致，实际为 ${JSON.stringify(await readUi())}`);
  }
  expect(await readUi()).toEqual(expectedUi(expected));
}

async function waitForSaved(expected: Guardrails, label: string) {
  try {
    await browser.waitUntil(async () => stable(await readGuardrails()) === stable(expected), {
      timeout: 15_000,
    });
  } catch {
    throw new Error(
      `${label}：setting.json 的 agentGuardrails 与期望不一致，实际为 ${stable(await readGuardrails())}`,
    );
  }
}

async function setSwitch(key: SwitchKey, enabled: boolean) {
  const control = switchEl(key);
  await control.scrollIntoView();
  if ((await control.getAttribute("aria-checked")) === String(enabled)) return;
  await control.click();
  await browser.waitUntil(
    async () => (await control.getAttribute("aria-checked")) === String(enabled),
    { timeout: 15_000, timeoutMsg: `开关 ${key} 没有切换为 ${enabled}` },
  );
}

async function typeInto(key: InputKey, text: string) {
  const field = inputEl(key);
  await field.scrollIntoView();
  if (text) {
    await field.setValue(text);
    return;
  }
  // WebDriver clear 直接改 value 属性，React 收不到 input 事件，草稿不变；用真实全选和退格清空。
  await field.click();
  await browser.keys([process.platform === "darwin" ? Key.Command : Key.Control, "a"]);
  await browser.keys("Backspace");
  await browser.waitUntil(async () => (await field.getValue()) === "", {
    timeoutMsg: `${key} 没有清空`,
  });
}

async function commitAndExpectSaved(
  key: InputKey,
  text: string,
  how: "enter" | "blur",
  expected: Guardrails,
  label: string,
) {
  await typeInto(key, text);
  if (how === "enter") await browser.keys("Enter");
  else await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  await waitForSaved(expected, label);
  // 保存后输入框按已保存的值重建，草稿回到已保存值，也不再标记非法。
  await waitForUiState(expected, label);
}

async function expectRejected(
  key: InputKey,
  text: string,
  how: "enter" | "blur",
  message: string,
  baseline: Guardrails,
  label: string,
) {
  await typeInto(key, text);
  // 开始输入即清除上一次的校验提示。
  await browser.waitUntil(async () => (await readUi()).alert === null, {
    timeoutMsg: `${label}：输入时没有清除提示`,
  });
  if (how === "enter") await browser.keys("Enter");
  else await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  const state = await readUi();
  if (state.alertRole !== "alert") throw new Error(`${label}：提示应为 role=alert`);
  if (state.alert !== message)
    throw new Error(
      `${label}：提示文案为 ${JSON.stringify(state.alert)}，期望 ${JSON.stringify(message)}`,
    );
  if (!state.inputs[key]?.invalid) throw new Error(`${label}：被编辑的输入框应标记非法`);
  // 等待可能误写入的落盘，再确认 setting.json 没有变化。
  await browser.pause(500);
  const after = await readGuardrails();
  if (stable(after) !== stable(baseline))
    throw new Error(`${label}：非法输入不得写入，setting.json 变成 ${stable(after)}`);
}

async function resetToDefaults(label: string) {
  await clickTestIdByDom(TID_SETTINGS_AGENT_GUARDRAILS_RESET_BUTTON);
  await waitForUiState(DEFAULTS, label);
}

async function openGuardrails() {
  if (!(await page().isExisting())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await page().waitForDisplayed();
  }
  await clickTestIdByDom(agentNav);
  await switchEl("blockSubagents").waitForDisplayed();
}

async function closeSettings() {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
  await page().waitForExist({ reverse: true });
}

async function openSearch() {
  await clickTestIdByDom("settings-search-open");
  await searchInput().waitForDisplayed();
}

// 与 settings/general/settings-navigation-search.test.ts 的 expectLocated 同口径。
async function expectLocated(id: string) {
  await $('[data-testid="settings-search-dialog"]').waitForDisplayed({ reverse: true });
  await searchAnchor(id).waitForDisplayed({ timeout: 15000 });
  expect(await searchAnchor(id).getAttribute("data-settings-search-highlighted")).toBe("true");
  await browser.waitUntil(() =>
    browser.execute((id) => {
      const target = document.querySelector(`[data-settings-search-id="${id}"]`);
      if (!target) return false;
      const rect = target.getBoundingClientRect();
      return (
        document.activeElement === target &&
        rect.top >= 0 &&
        rect.top < innerHeight &&
        rect.bottom > 0
      );
    }, id),
  );
}

// 分区根节点没有独立的 test id：标题是 h3，它的父元素就是整个设置区。
const sectionText = (title: string) =>
  browser.execute((title) => {
    const heading = [...document.querySelectorAll("h3")].find(
      (node) => node.textContent?.trim() === title,
    );
    return heading?.parentElement?.innerText ?? null;
  }, title);

const shot = async (name: string) => {
  if (!process.env.ZCODE_E2E_ARTIFACT_DIR) return;
  await browser.saveScreenshot(
    join(process.env.ZCODE_E2E_ARTIFACT_DIR, `settings-agent-guardrails-${name}.png`),
  );
};

function expectContains(text: string, expected: string, label: string) {
  if (!text.includes(expected)) throw new Error(`${label}：缺少文案 ${JSON.stringify(expected)}`);
}

describe("Agent 执行护栏与水位提醒设置", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
    await setLocale("zh-CN");
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await page().waitForDisplayed();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  // 用例彼此独立，每条都从默认值开始。本身已是默认值时不点「恢复默认值」，
  // 不把「恢复默认值会落盘」当作前提，这一条由 AG03 单独验证。
  beforeEach(async () => {
    await setLocale("zh-CN");
    await openGuardrails();
    if (stable(await readUi()) !== stable(expectedUi(DEFAULTS)))
      await resetToDefaults("用例前清理");
  });

  it("AG01：开关与阈值保存后，重开设置页和刷新应用仍保持", async () => {
    const blockOn: Guardrails = { ...DEFAULTS, blockSubagents: true };
    await setSwitch("blockSubagents", true);
    await waitForSaved(blockOn, "打开拦截子智能体调用");

    const bashOn: Guardrails = {
      ...blockOn,
      consecutiveBashWarning: { enabled: true, thresholds: [3, 9, 15] },
    };
    await setSwitch("consecutiveBash", true);
    await commitAndExpectSaved(
      "consecutiveBashThresholds",
      "3, 9, 15",
      "enter",
      bashOn,
      "回车保存阈值",
    );

    // 关掉再打开水位提醒，已保存的阈值不丢。
    const bashOff: Guardrails = {
      ...blockOn,
      consecutiveBashWarning: { enabled: false, thresholds: [3, 9, 15] },
    };
    await setSwitch("consecutiveBash", false);
    await waitForSaved(bashOff, "关闭连续 Shell 调用提醒");
    expect((await readUi()).inputs.consecutiveBashThresholds).toBeNull();
    await setSwitch("consecutiveBash", true);
    await waitForUiState(bashOn, "重新打开连续 Shell 调用提醒");

    const totalsOn: Guardrails = {
      ...bashOn,
      totalToolCallsWarning: { enabled: true, thresholds: [100, 200] },
    };
    await setSwitch("totalToolCalls", true);
    await commitAndExpectSaved(
      "totalToolCallsThresholds",
      "100, 200",
      "blur",
      totalsOn,
      "失焦保存阈值",
    );

    const softSaved: Guardrails = {
      ...totalsOn,
      contextTokensWarning: { enabled: true, softThreshold: 150_000, hardThreshold: 280_000 },
    };
    const saved: Guardrails = {
      ...totalsOn,
      contextTokensWarning: { enabled: true, softThreshold: 150_000, hardThreshold: 400_000 },
    };
    await setSwitch("contextTokens", true);
    await commitAndExpectSaved("contextTokensSoft", "150000", "enter", softSaved, "回车保存软阈值");
    await commitAndExpectSaved("contextTokensHard", "400000", "blur", saved, "失焦保存硬阈值");

    await closeSettings();
    await openGuardrails();
    await waitForUiState(saved, "重开设置页");
    await waitForSaved(saved, "重开设置页");

    await browser.refresh();
    await $(`[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`).waitForExist({ timeout: 30_000 });
    await openGuardrails();
    await waitForUiState(saved, "刷新应用");
    await waitForSaved(saved, "刷新应用");
  });

  it("AG02：非法阈值只提示不写入，重开设置页仍是上次保存的值", async () => {
    const invalidThresholds = COPY["zh-CN"].invalidThresholds;
    const invalidContextTokens = COPY["zh-CN"].invalidContextTokens;
    for (const key of WATERMARK_KEYS) await setSwitch(key, true);

    const bashSaved: Guardrails = {
      ...DEFAULTS,
      consecutiveBashWarning: { enabled: true, thresholds: [3, 9] },
      totalToolCallsWarning: { enabled: true, thresholds: [60, 120, 180] },
      contextTokensWarning: { enabled: true, softThreshold: 200_000, hardThreshold: 280_000 },
    };
    const softSaved: Guardrails = {
      ...bashSaved,
      contextTokensWarning: { enabled: true, softThreshold: 100_000, hardThreshold: 280_000 },
    };
    const baseline: Guardrails = {
      ...bashSaved,
      contextTokensWarning: { enabled: true, softThreshold: 100_000, hardThreshold: 350_000 },
    };
    await commitAndExpectSaved(
      "consecutiveBashThresholds",
      "3, 9",
      "enter",
      bashSaved,
      "保存基线阈值",
    );
    await commitAndExpectSaved("contextTokensSoft", "100000", "enter", softSaved, "保存基线软阈值");
    await commitAndExpectSaved("contextTokensHard", "350000", "enter", baseline, "保存基线硬阈值");

    // 同一个输入框重复提交同一份文本不会再次校验，每次用不同的非法值。
    // 阈值列表：负数、0、空、非递增、超出个数、非数字。
    for (const text of ["-1, 5", "0", "", "8, 3", "5, 5", "1,2,3,4,5,6,7,8,9", "abc"])
      await expectRejected(
        "consecutiveBashThresholds",
        text,
        "enter",
        invalidThresholds,
        baseline,
        `阈值列表 ${JSON.stringify(text)}`,
      );
    // 失焦提交同样校验。
    await expectRejected(
      "totalToolCallsThresholds",
      "-3",
      "blur",
      invalidThresholds,
      baseline,
      "失焦提交负数",
    );
    // 上下文 Token：0、负数、空、多个数、软阈值不小于硬阈值、硬阈值不大于软阈值。
    // 基线是软 100000 / 硬 350000：软阈值取等于硬阈值的边界值。
    for (const text of ["0", "-5", "", "1 2", "350000"])
      await expectRejected(
        "contextTokensSoft",
        text,
        "enter",
        invalidContextTokens,
        baseline,
        `软阈值 ${JSON.stringify(text)}`,
      );
    await expectRejected(
      "contextTokensHard",
      "90000",
      "enter",
      invalidContextTokens,
      baseline,
      "硬阈值小于软阈值",
    );
    await expectRejected(
      "contextTokensHard",
      "100000",
      "enter",
      invalidContextTokens,
      baseline,
      "硬阈值等于软阈值",
    );

    // 改成合法值后提示消失并保存。
    // 被拒绝的草稿会留在各自的输入框里，直到已保存的值变化或分区重新挂载，所以这里只看被改正的输入框。
    const corrected: Guardrails = {
      ...baseline,
      consecutiveBashWarning: { enabled: true, thresholds: [5, 10, 15] },
    };
    await typeInto("consecutiveBashThresholds", "5, 10, 15");
    await browser.keys("Enter");
    await waitForSaved(corrected, "改正为合法阈值");
    const afterCorrection = await readUi();
    expect(afterCorrection.alert).toBeNull();
    expect(afterCorrection.inputs.consecutiveBashThresholds).toEqual({
      value: "5, 10, 15",
      invalid: false,
    });
    await closeSettings();
    await openGuardrails();
    await waitForUiState(corrected, "重开设置页");
    await waitForSaved(corrected, "重开设置页");
  });

  it("AG03：恢复默认值后五个开关全关、阈值回到默认，重开设置页仍为默认", async () => {
    const bashChanged: Guardrails = {
      blockSubagents: true,
      blockChatterShellSearch: true,
      consecutiveBashWarning: { enabled: true, thresholds: [2, 7] },
      totalToolCallsWarning: { enabled: true, thresholds: [60, 120, 180] },
      contextTokensWarning: { enabled: true, softThreshold: 200_000, hardThreshold: 280_000 },
    };
    const totalsChanged: Guardrails = {
      ...bashChanged,
      totalToolCallsWarning: { enabled: true, thresholds: [5, 55] },
    };
    const softChanged: Guardrails = {
      ...totalsChanged,
      contextTokensWarning: { enabled: true, softThreshold: 90_000, hardThreshold: 280_000 },
    };
    const changed: Guardrails = {
      ...totalsChanged,
      contextTokensWarning: { enabled: true, softThreshold: 90_000, hardThreshold: 95_000 },
    };

    // 先确认确实改过，恢复默认值不是空操作。
    for (const key of SWITCH_KEYS) await setSwitch(key, true);
    await commitAndExpectSaved(
      "consecutiveBashThresholds",
      "2, 7",
      "enter",
      bashChanged,
      "修改连续 Shell 调用阈值",
    );
    await commitAndExpectSaved(
      "totalToolCallsThresholds",
      "5, 55",
      "enter",
      totalsChanged,
      "修改累计工具调用阈值",
    );
    await commitAndExpectSaved("contextTokensSoft", "90000", "enter", softChanged, "修改软阈值");
    await commitAndExpectSaved("contextTokensHard", "95000", "enter", changed, "修改硬阈值");
    expect(stable(await readGuardrails())).not.toBe(stable(DEFAULTS));

    await resetToDefaults("恢复默认值");
    await waitForSaved(DEFAULTS, "恢复默认值");
    expect(await readGuardrails()).toEqual(DEFAULTS);

    await closeSettings();
    await openGuardrails();
    await waitForUiState(DEFAULTS, "重开设置页");
    await waitForSaved(DEFAULTS, "重开设置页");

    // 重新打开水位提醒，输入框显示的也是默认阈值。
    await setSwitch("consecutiveBash", true);
    await waitForUiState(
      { ...DEFAULTS, consecutiveBashWarning: { enabled: true, thresholds: [6, 12, 20] } },
      "恢复默认值后重新打开连续 Shell 调用提醒",
    );
    await setSwitch("consecutiveBash", false);
  });

  it("AG04：设置搜索能定位到五个开关行，只定位不改动配置", async () => {
    const before = stable(await readGuardrails());
    const locateAll = async (locale: Locale, sectionTitle: string) => {
      await setLocale(locale);
      // 先离开「行为与工具」，确认搜索会导航回该分类。
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"));
      for (const row of SEARCH_ROWS) {
        const label = row.label[locale];
        await openSearch();
        await searchInput().setValue(label);
        await searchResult(row.id).waitForDisplayed();
        expect(await searchResult(row.id).getText()).toContain(label);
        expect(await searchResult(row.id).getText()).toContain(sectionTitle);
        await searchResult(row.id).scrollIntoView();
        await searchResult(row.id).click();
        await expectLocated(row.id);
        expect(await page().getAttribute("data-active-section")).toBe("agentBehavior");
        expect(
          await searchAnchor(row.id).$(`[data-testid="${SWITCH_IDS[row.key]}"]`).isExisting(),
        ).toBe(true);
      }
    };

    // 空查询列出全部固定设置项，五个开关行都在索引里。
    await openSearch();
    for (const row of SEARCH_ROWS) expect(await searchResult(row.id).isExisting()).toBe(true);
    await browser.keys("Escape");

    await locateAll("zh-CN", "行为与工具");
    await locateAll("en-US", "Behavior and tools");
    expect(stable(await readGuardrails())).toBe(before);
  });

  it("AG05：中英文文案完整，没有露出 i18n key，其余语言整段回落到英文", async () => {
    for (const key of WATERMARK_KEYS) await setSwitch(key, true);
    const baseline: Guardrails = {
      ...DEFAULTS,
      consecutiveBashWarning: { enabled: true, thresholds: [6, 12, 20] },
      totalToolCallsWarning: { enabled: true, thresholds: [60, 120, 180] },
      contextTokensWarning: { enabled: true, softThreshold: 200_000, hardThreshold: 280_000 },
    };
    const cleanText = {} as Record<Locale, string>;

    for (const locale of ["zh-CN", "en-US"] as const) {
      const copy = COPY[locale];
      await setLocale(locale);
      const text = await sectionText(copy.title);
      if (text === null) throw new Error(`${locale}：没有渲染出设置区`);
      for (const str of [...SEARCH_ROWS.map((row) => row.label[locale]), ...copy.visible])
        expectContains(text, str, locale);
      expect(await page().getText()).not.toMatch(/settings\.agentGuardrails[A-Za-z]/);
      // 开关与输入框的无障碍名称。
      for (const row of SEARCH_ROWS)
        expect(await switchEl(row.key).getAttribute("aria-label")).toBe(row.label[locale]);
      const inputLabels: [InputKey, string][] = [
        ["consecutiveBashThresholds", copy.visible[9]],
        ["totalToolCallsThresholds", copy.visible[9]],
        ["contextTokensSoft", copy.visible[10]],
        ["contextTokensHard", copy.visible[11]],
      ];
      for (const [key, label] of inputLabels)
        expect(await inputEl(key).getAttribute("aria-label")).toBe(label);
      cleanText[locale] = text;
      await shot(`${locale}-section`);
    }

    // 中文界面不夹带英文文案，英文界面不夹带中日韩文字和全角标点。
    expect(cleanText["zh-CN"]).toMatch(/[\u4e00-\u9fff]/);
    for (const str of COPY["en-US"].visible) expect(cleanText["zh-CN"]).not.toContain(str);
    expect(cleanText["en-US"]).not.toMatch(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/);

    for (const locale of FALLBACK_LOCALES) {
      await setLocale(locale);
      const text = await sectionText(COPY["en-US"].title);
      if (text !== cleanText["en-US"])
        throw new Error(`${locale}：设置区没有整段回落到英文，实际为 ${JSON.stringify(text)}`);
    }

    // 提示文案随语言切换；同一个输入框重复提交同一份文本不会再次校验，两种语言用不同的非法值。
    await setLocale("en-US");
    await expectRejected(
      "consecutiveBashThresholds",
      "-1, 5",
      "enter",
      COPY["en-US"].invalidThresholds,
      baseline,
      "英文阈值提示",
    );
    await expectRejected(
      "contextTokensSoft",
      "500000",
      "enter",
      COPY["en-US"].invalidContextTokens,
      baseline,
      "英文 Token 提示",
    );
    await shot("en-US-error");
    await setLocale("zh-CN");
    await expectRejected(
      "consecutiveBashThresholds",
      "0",
      "enter",
      COPY["zh-CN"].invalidThresholds,
      baseline,
      "中文阈值提示",
    );
    await expectRejected(
      "contextTokensSoft",
      "400000",
      "enter",
      COPY["zh-CN"].invalidContextTokens,
      baseline,
      "中文 Token 提示",
    );
    await shot("zh-CN-error");
  });
});
