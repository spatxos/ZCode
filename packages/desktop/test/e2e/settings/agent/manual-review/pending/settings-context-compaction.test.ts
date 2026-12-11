import { join } from "node:path";
import { Key } from "webdriverio";
import {
  TID_SETTINGS_BACK_BUTTON,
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
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  readSettings,
} from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// 用例定义见 apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md 第 10 节「设置界面验收用例」（CC01–CC05）。
// 全程不发模型请求。整块读写：任何一次改动都提交完整对象，范围由共享 Schema 校验，非法输入只提示、不写入。
// 数值输入框按条件渲染：百分比只在「按窗口百分比」下、Token 数只在「按固定 Token 数」下、比例与条数只在微压缩打开时。
type Compaction = NonNullable<Awaited<ReturnType<typeof readSettings>>["contextCompaction"]>;
type ThresholdMode = Compaction["autoCompactThresholdMode"];
type SwitchKey = "autoCompact" | "microcompact" | "archive";
type InputKey = "percent" | "tokens" | "ratio" | "keepRecent" | "instructions";
type InputState = { value: string; invalid: boolean };
type UiState = {
  switches: Record<SwitchKey, boolean>;
  mode: string | null;
  inputs: Record<InputKey, InputState | null>;
  alert: string | null;
  alertRole: string | null;
};

const SWITCH_IDS = {
  autoCompact: TID_SETTINGS_CONTEXT_COMPACTION_AUTO_COMPACT_SWITCH,
  microcompact: TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_SWITCH,
  archive: TID_SETTINGS_CONTEXT_COMPACTION_ARCHIVE_SWITCH,
} as const;
const INPUT_IDS = {
  percent: TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_PERCENT_INPUT,
  tokens: TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_TOKENS_INPUT,
  ratio: TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_RATIO_INPUT,
  keepRecent: TID_SETTINGS_CONTEXT_COMPACTION_MICROCOMPACT_KEEP_RECENT_INPUT,
  instructions: TID_SETTINGS_CONTEXT_COMPACTION_INSTRUCTIONS_INPUT,
} as const;
const INPUT_KEYS: readonly InputKey[] = Object.keys(INPUT_IDS) as readonly InputKey[];
const MODES: readonly ThresholdMode[] = ["default", "percent", "tokens"];

// 默认值按规格第 2 节写成字面量，不引用产品常量：常量被改错时用例要能发现。
// microcompactThresholdRatio 缺省不写入设置文件，运行时按 0.9（规格 9.2），所以这里没有这个键。
const DEFAULTS: Compaction = {
  autoCompactEnabled: true,
  autoCompactThresholdMode: "default",
  autoCompactThresholdPercent: 85,
  autoCompactThresholdTokens: 140_000,
  microcompactEnabled: false,
  microcompactKeepRecentToolResults: 5,
  archiveTranscriptOnCompact: true,
  customCompactInstructions: "",
};
// 设置页只在输入框里显示缺省比例，不写进设置文件。
const DISPLAY_RATIO = "0.9";

const COPY = {
  "zh-CN": {
    title: "上下文压缩",
    autoCompact: "自动压缩上下文",
    autoCompactDescription:
      "上下文接近模型窗口上限时自动压缩对话。关闭后不再自动压缩，微压缩同时停用；上下文溢出时这一轮会直接报错，需要手动输入 /compact。",
    threshold: "自动压缩阈值",
    thresholdDescription: "上下文用量按哪种口径接近上限时触发自动压缩。",
    modes: { default: "按模型窗口（默认）", percent: "按窗口百分比", tokens: "按固定 Token 数" },
    percentLabel: "窗口百分比（%，30～100）",
    tokensLabel: "Token 数（16,000～1,000,000）",
    microcompact: "微压缩",
    microcompactDescription:
      "在全量压缩之前，按自动压缩阈值的比例提前触发，清理较早的 Read、Bash、Grep 等工具结果，只保留最近几组，减少全量压缩的次数。",
    ratioLabel: "触发比例（0.3～0.95）",
    keepRecentLabel: "保留最近工具结果条数（1～20）",
    archive: "归档对话轨迹",
    archiveDescription:
      "每次全量压缩前，把被压缩的对话归档到会话目录的 transcript.jsonl，并在摘要里留下路径，供 Agent 回查早期的接口、文件和原话。",
    instructions: "自定义保留指令",
    instructionsDescription:
      "全量压缩时附加到摘要要求里，离开输入框时保存。手动 /compact 后面写的指令排在它之后，优先级更高。",
    placeholder: "保留已提交 commit、跨文件约束、工作区脏文件清单与未完成项",
    reset: "恢复默认值",
    effectiveTiming: "对新会话及变更后恢复的会话生效；已在运行中的会话保持原设置，直到其被释放。",
    invalidPercent: "窗口百分比须为 30～100 的整数，本次未保存。",
    invalidTokens: "Token 数须为 16,000～1,000,000 的整数，本次未保存。",
    invalidRatio: "触发比例须为 0.3～0.95 之间的数，本次未保存。",
    invalidKeepRecent: "保留条数须为 1～20 的整数，本次未保存。",
    invalidInstructions: "自定义保留指令最多 2000 个字符，本次未保存。",
  },
  "en-US": {
    title: "Context compaction",
    autoCompact: "Auto-compact context",
    autoCompactDescription:
      "Compacts the conversation when the context nears the model's window limit. When off, nothing is compacted automatically and micro-compact is off too: an overflowing turn fails until you run /compact yourself.",
    threshold: "Auto-compact threshold",
    thresholdDescription:
      "How context usage is measured against the limit before auto-compact triggers.",
    modes: {
      default: "Model window (default)",
      percent: "Percent of window",
      tokens: "Fixed token count",
    },
    percentLabel: "Percent of window (%, 30 to 100)",
    tokensLabel: "Tokens (16,000 to 1,000,000)",
    microcompact: "Micro-compact",
    microcompactDescription:
      "Before a full compaction is needed, triggers at a ratio of the auto-compact threshold and clears older Read, Bash and Grep results, keeping only the most recent groups, so full compactions happen less often.",
    ratioLabel: "Trigger ratio (0.3 to 0.95)",
    keepRecentLabel: "Keep recent tool results (1 to 20)",
    archive: "Archive transcript",
    archiveDescription:
      "Before each full compaction, archives the compacted conversation to transcript.jsonl in the session folder and leaves the path in the summary, so the agent can look up early interfaces, files and your original words.",
    instructions: "Custom retention instructions",
    instructionsDescription:
      "Added to the summary requirements on full compaction. Saved when you leave the field. Instructions written after a manual /compact come later and take precedence.",
    placeholder:
      "Keep the commits already made, cross-file constraints, the list of uncommitted files and unfinished work",
    reset: "Restore defaults",
    effectiveTiming:
      "Applies to new sessions and to sessions restored after the change. Sessions that are already running keep their previous settings until they are released.",
    invalidPercent: "The percent of window must be an integer from 30 to 100. Nothing was saved.",
    invalidTokens:
      "The token count must be an integer from 16,000 to 1,000,000. Nothing was saved.",
    invalidRatio: "The trigger ratio must be a number from 0.3 to 0.95. Nothing was saved.",
    invalidKeepRecent: "The keep count must be an integer from 1 to 20. Nothing was saved.",
    invalidInstructions:
      "Custom retention instructions can be at most 2000 characters. Nothing was saved.",
  },
} as const;
type Locale = keyof typeof COPY;
const LOCALES: readonly Locale[] = ["zh-CN", "en-US"];
// 这 8 种语言没有本设置区的 key，整段回落到英文。
const FALLBACK_LOCALES = ["es-ES", "hi-IN", "id-ID", "ja-JP", "ko-KR", "pt-BR", "ru-RU", "tr-TR"];

// 搜索索引里的固定 id 与设置行一一对应；标签取自语言包文案，不另写一份。
const SEARCH_ROWS = [
  {
    id: "settings.contextCompactionAutoCompact",
    control: SWITCH_IDS.autoCompact,
    label: { "zh-CN": COPY["zh-CN"].autoCompact, "en-US": COPY["en-US"].autoCompact },
  },
  {
    id: "settings.contextCompactionThreshold",
    control: TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT,
    label: { "zh-CN": COPY["zh-CN"].threshold, "en-US": COPY["en-US"].threshold },
  },
  {
    id: "settings.contextCompactionMicrocompact",
    control: SWITCH_IDS.microcompact,
    label: { "zh-CN": COPY["zh-CN"].microcompact, "en-US": COPY["en-US"].microcompact },
  },
  {
    id: "settings.contextCompactionArchive",
    control: SWITCH_IDS.archive,
    label: { "zh-CN": COPY["zh-CN"].archive, "en-US": COPY["en-US"].archive },
  },
  {
    id: "settings.contextCompactionInstructions",
    control: INPUT_IDS.instructions,
    label: { "zh-CN": COPY["zh-CN"].instructions, "en-US": COPY["en-US"].instructions },
  },
] as const;

const agentNav = testId(TID_SETTINGS_SECTION_NAV, "agentBehavior");
const page = () => $(`[data-testid="${TID_SETTINGS_PAGE}"]`);
const switchEl = (key: SwitchKey) => $(`[data-testid="${SWITCH_IDS[key]}"]`);
const inputEl = (key: InputKey) => $(`[data-testid="${INPUT_IDS[key]}"]`);
const modeSelect = () =>
  $(`[data-testid="${TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT}"]`);
const modeOption = (mode: ThresholdMode) =>
  $(`[data-testid="${testId(TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_OPTION, mode)}"]`);
const searchInput = () => $('[data-testid="settings-search-input"]');
const searchResult = (id: string) => $(`[data-settings-search-result="${id}"]`);
const searchAnchor = (id: string) => $(`[data-settings-search-id="${id}"]`);

const readCompaction = async () => (await readSettings()).contextCompaction;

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
      const fieldState = (id: string) => {
        const node = find(id);
        return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
          ? { value: node.value, invalid: node.getAttribute("aria-invalid") === "true" }
          : null;
      };
      const alert = find(ids.errorAlert);
      return {
        switches: {
          autoCompact: checked(ids.switches.autoCompact),
          microcompact: checked(ids.switches.microcompact),
          archive: checked(ids.switches.archive),
        },
        // 触发器里还带着一个隐藏的原生 select（每个选项一行），只读值所在的那一段。
        mode:
          find(ids.modeSelect)?.querySelector('[data-slot="select-value"]')?.textContent?.trim() ||
          null,
        inputs: {
          percent: fieldState(ids.inputs.percent),
          tokens: fieldState(ids.inputs.tokens),
          ratio: fieldState(ids.inputs.ratio),
          keepRecent: fieldState(ids.inputs.keepRecent),
          instructions: fieldState(ids.inputs.instructions),
        },
        alert: alert?.textContent?.trim() || null,
        alertRole: alert?.getAttribute("role") ?? null,
      };
    },
    {
      switches: SWITCH_IDS,
      inputs: INPUT_IDS,
      modeSelect: TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT,
      errorAlert: TID_SETTINGS_CONTEXT_COMPACTION_ERROR_ALERT,
    },
  );

// 按条件渲染的输入框不存在时为 null；下拉显示当前模式的名称；比例缺省显示 0.9。
function expectedUi(expected: Compaction, locale: Locale): UiState {
  const text = (value: string | number) => ({ value: String(value), invalid: false });
  return {
    switches: {
      autoCompact: expected.autoCompactEnabled,
      microcompact: expected.microcompactEnabled,
      archive: expected.archiveTranscriptOnCompact,
    },
    mode: COPY[locale].modes[expected.autoCompactThresholdMode],
    inputs: {
      percent:
        expected.autoCompactThresholdMode === "percent"
          ? text(expected.autoCompactThresholdPercent)
          : null,
      tokens:
        expected.autoCompactThresholdMode === "tokens"
          ? text(expected.autoCompactThresholdTokens)
          : null,
      ratio: expected.microcompactEnabled
        ? text(expected.microcompactThresholdRatio ?? DISPLAY_RATIO)
        : null,
      keepRecent: expected.microcompactEnabled
        ? text(expected.microcompactKeepRecentToolResults)
        : null,
      instructions: text(expected.customCompactInstructions),
    },
    alert: null,
    alertRole: null,
  };
}

// 等不到期望状态时把实际值带进错误信息，失败报告里能直接看出差在哪。
async function waitForUiState(expected: Compaction, label: string, locale: Locale = "zh-CN") {
  try {
    await browser.waitUntil(
      async () => stable(await readUi()) === stable(expectedUi(expected, locale)),
      { timeout: 15_000 },
    );
  } catch {
    throw new Error(`${label}：界面与期望不一致，实际为 ${JSON.stringify(await readUi())}`);
  }
  expect(await readUi()).toEqual(expectedUi(expected, locale));
}

async function waitForSaved(expected: Compaction, label: string) {
  try {
    await browser.waitUntil(async () => stable(await readCompaction()) === stable(expected), {
      timeout: 15_000,
    });
  } catch {
    throw new Error(
      `${label}：setting.json 的 contextCompaction 与期望不一致，实际为 ${stable(await readCompaction())}`,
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

// Radix Select 的触发器和选项都依赖真实指针事件，不能用 DOM click。
async function selectMode(mode: ThresholdMode) {
  await clickTestIdByWebDriver(TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT);
  const option = modeOption(mode);
  await option.waitForDisplayed({ timeout: 15_000, timeoutMsg: `阈值模式下拉没有 ${mode} 选项` });
  await option.click();
  // 等列表收起再继续，避免后面的断言读到残留在 DOM 里的选项。
  await option.waitForExist({ reverse: true, timeout: 15_000 });
}

async function readModeOptions() {
  await clickTestIdByWebDriver(TID_SETTINGS_CONTEXT_COMPACTION_THRESHOLD_MODE_SELECT);
  const labels = {} as Record<ThresholdMode, string>;
  for (const mode of MODES) {
    await modeOption(mode).waitForDisplayed({ timeout: 15_000 });
    labels[mode] = (await modeOption(mode).getText()).trim();
  }
  await browser.keys("Escape");
  await modeOption("default").waitForExist({ reverse: true, timeout: 15_000 });
  return labels;
}

// 一律用真实按键替换输入框内容：点击、全选、退格清空，再输入，最后核对实际值。
// 不用 setValue：它的 clear 只改 DOM 的 value，React 收不到 input 事件，草稿仍是旧值；
// 输入框里留着被拒绝的草稿时，随后输入的内容会接在旧草稿后面（实测想输入 85，得到 2985）。
async function typeInto(key: InputKey, text: string) {
  const field = inputEl(key);
  await field.waitForDisplayed({ timeout: 15_000, timeoutMsg: `${key} 输入框没有显示` });
  await field.click();
  await browser.keys([process.platform === "darwin" ? Key.Command : Key.Control, "a"]);
  await browser.keys("Backspace");
  if (!text) {
    await browser.waitUntil(async () => (await field.getValue()) === "", {
      timeoutMsg: `${key} 没有清空`,
    });
    return;
  }
  await field.addValue(text);
  await browser.waitUntil(async () => (await field.getValue()) === text, {
    timeoutMsg: `${key} 没有替换为 ${text.length} 个字符的新内容`,
  });
}

// 多行指令：回车在多行文本框里换行而不是提交，逐行输入。
async function typeInstructions(lines: readonly string[]) {
  const [first, ...rest] = lines;
  await typeInto("instructions", first ?? "");
  for (const line of rest) {
    await browser.keys("Enter");
    await inputEl("instructions").addValue(line);
  }
}

async function commitBy(how: "enter" | "blur") {
  if (how === "enter") await browser.keys("Enter");
  else await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function commitAndExpectSaved(
  key: InputKey,
  text: string,
  how: "enter" | "blur",
  expected: Compaction,
  label: string,
) {
  await typeInto(key, text);
  await commitBy(how);
  await waitForSaved(expected, label);
  // 保存后输入框按已保存的值重建，草稿回到已保存值，也不再标记非法。
  await waitForUiState(expected, label);
}

async function commitInstructionsAndExpectSaved(
  lines: readonly string[],
  expected: Compaction,
  label: string,
) {
  await typeInstructions(lines);
  await commitBy("blur");
  await waitForSaved(expected, label);
  await waitForUiState(expected, label);
}

async function expectRejected(
  key: InputKey,
  text: string,
  how: "enter" | "blur",
  message: string,
  baseline: Compaction,
  label: string,
  // 其它还留着被拒绝草稿的输入框：上一次的提示是针对它们的，输入时不要求清除。
  staysInvalid: readonly InputKey[] = [],
) {
  await typeInto(key, text);
  if (staysInvalid.length === 0) {
    // 开始输入即清除针对同一个输入框的上一次提示。
    await browser.waitUntil(async () => (await readUi()).alert === null, {
      timeoutMsg: `${label}：输入时没有清除提示`,
    });
  }
  await commitBy(how);
  const state = await readUi();
  if (state.alertRole !== "alert") throw new Error(`${label}：提示应为 role=alert`);
  if (state.alert !== message)
    throw new Error(
      `${label}：提示文案为 ${JSON.stringify(state.alert)}，期望 ${JSON.stringify(message)}`,
    );
  if (!state.inputs[key]?.invalid) throw new Error(`${label}：被编辑的输入框应标记非法`);
  for (const other of staysInvalid)
    if (!state.inputs[other]?.invalid)
      throw new Error(`${label}：输入框 ${other} 的非法草稿应继续标记非法`);
  // 除了被编辑的和已列出非法的输入框，其它输入框不标为非法。
  for (const other of INPUT_KEYS)
    if (other !== key && !staysInvalid.includes(other) && state.inputs[other]?.invalid)
      throw new Error(`${label}：未编辑的输入框 ${other} 不应标记非法`);
  // 等待可能误写入的落盘，再确认 setting.json 没有变化。
  await browser.pause(500);
  const after = await readCompaction();
  if (stable(after) !== stable(baseline))
    throw new Error(`${label}：非法输入不得写入，setting.json 变成 ${stable(after)}`);
}

// 改回已保存的值：没有改动不提交，输入框不再标记非法，setting.json 也不变。
async function revertDraft(
  key: InputKey,
  text: string,
  expected: Compaction,
  label: string,
  how: "enter" | "blur" = "enter",
  // 下拉显示的是当前模式的名称，非中文界面要按对应语言比对。
  locale: Locale = "zh-CN",
) {
  await typeInto(key, text);
  await commitBy(how);
  await browser.pause(500);
  await waitForUiState(expected, label, locale);
  await waitForSaved(expected, label);
}

async function resetToDefaults(label: string) {
  await clickTestIdByDom(TID_SETTINGS_CONTEXT_COMPACTION_RESET_BUTTON);
  await waitForUiState(DEFAULTS, label);
}

async function openCompaction() {
  if (!(await page().isExisting())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await page().waitForDisplayed();
  }
  await clickTestIdByDom(agentNav);
  await switchEl("autoCompact").waitForDisplayed();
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
    join(process.env.ZCODE_E2E_ARTIFACT_DIR, `settings-context-compaction-${name}.png`),
  );
};

function expectContains(text: string, expected: string, label: string) {
  if (!text.includes(expected)) throw new Error(`${label}：缺少文案 ${JSON.stringify(expected)}`);
}

describe("上下文压缩设置", () => {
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
  // 不把「恢复默认值会落盘」当作前提，这一条由 CC03 单独验证。
  // 设置快照是异步载入的，界面可能先显示默认值：同时核对磁盘，已保存的不是默认值就恢复。
  beforeEach(async () => {
    await setLocale("zh-CN");
    await openCompaction();
    const saved = await readCompaction();
    const dirty =
      (saved !== undefined && stable(saved) !== stable(DEFAULTS)) ||
      stable(await readUi()) !== stable(expectedUi(DEFAULTS, "zh-CN"));
    if (dirty) await resetToDefaults("用例前清理");
  });

  it("CC01：开关、模式、数值与指令修改后即时保存，重开设置页和刷新应用仍保持", async () => {
    const autoOff: Compaction = { ...DEFAULTS, autoCompactEnabled: false };
    await setSwitch("autoCompact", false);
    await waitForSaved(autoOff, "关闭自动压缩");

    // 百分比模式才显示百分比输入框，初始是已保存的值。
    const percentMode: Compaction = { ...autoOff, autoCompactThresholdMode: "percent" };
    await selectMode("percent");
    await waitForSaved(percentMode, "切换到按窗口百分比");
    await waitForUiState(percentMode, "切换到按窗口百分比");

    const percentSaved: Compaction = { ...percentMode, autoCompactThresholdPercent: 70 };
    await commitAndExpectSaved("percent", "70", "enter", percentSaved, "回车保存百分比");

    // 固定 Token 模式才显示 Token 数输入框，百分比输入框消失。
    const tokensMode: Compaction = { ...percentSaved, autoCompactThresholdMode: "tokens" };
    await selectMode("tokens");
    await waitForSaved(tokensMode, "切换到按固定 Token 数");
    await waitForUiState(tokensMode, "切换到按固定 Token 数");

    const tokensSaved: Compaction = { ...tokensMode, autoCompactThresholdTokens: 200_000 };
    await commitAndExpectSaved("tokens", "200000", "blur", tokensSaved, "失焦保存 Token 数");

    // 回到按模型窗口：两个数值输入框都不显示。
    const defaultMode: Compaction = { ...tokensSaved, autoCompactThresholdMode: "default" };
    await selectMode("default");
    await waitForSaved(defaultMode, "切回按模型窗口");
    await waitForUiState(defaultMode, "切回按模型窗口");

    const autoOn: Compaction = { ...defaultMode, autoCompactEnabled: true };
    await setSwitch("autoCompact", true);
    await waitForSaved(autoOn, "重新打开自动压缩");

    // 微压缩开关初始是关；打开后比例显示 0.9，设置文件里没有这个字段。
    const microOn: Compaction = { ...autoOn, microcompactEnabled: true };
    await setSwitch("microcompact", true);
    await waitForSaved(microOn, "打开微压缩");
    await waitForUiState(microOn, "打开微压缩");
    const microSaved = await readCompaction();
    if (!microSaved) throw new Error("打开微压缩后 setting.json 里没有 contextCompaction");
    expect("microcompactThresholdRatio" in microSaved).toBe(false);

    const keepSaved: Compaction = { ...microOn, microcompactKeepRecentToolResults: 12 };
    await commitAndExpectSaved("keepRecent", "12", "enter", keepSaved, "回车保存保留条数");
    const ratioSaved: Compaction = { ...keepSaved, microcompactThresholdRatio: 0.65 };
    await commitAndExpectSaved("ratio", "0.65", "blur", ratioSaved, "失焦保存触发比例");

    // 关掉再打开微压缩，比例与条数不丢。
    await setSwitch("microcompact", false);
    await waitForUiState({ ...ratioSaved, microcompactEnabled: false }, "关闭微压缩");
    expect((await readUi()).inputs.ratio).toBeNull();
    await setSwitch("microcompact", true);
    await waitForUiState(ratioSaved, "重新打开微压缩");

    const archiveOff: Compaction = { ...ratioSaved, archiveTranscriptOnCompact: false };
    await setSwitch("archive", false);
    await waitForSaved(archiveOff, "关闭归档对话轨迹");

    const saved: Compaction = {
      ...archiveOff,
      customCompactInstructions: "保留已提交 commit\n跨文件约束",
    };
    await commitInstructionsAndExpectSaved(
      ["保留已提交 commit", "跨文件约束"],
      saved,
      "保存多行指令",
    );

    await closeSettings();
    await openCompaction();
    await waitForUiState(saved, "重开设置页");
    await waitForSaved(saved, "重开设置页");

    await browser.refresh();
    await $(`[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`).waitForExist({ timeout: 30_000 });
    await openCompaction();
    await waitForUiState(saved, "刷新应用");
    await waitForSaved(saved, "刷新应用");
  });

  it("CC02：非法值只提示不写入，改回合法值后保存，重开设置页仍是上次保存的值", async () => {
    const copy = COPY["zh-CN"];
    // 基线：百分比模式 80、微压缩开、条数 8、指令「基线」。
    const percentBase: Compaction = {
      ...DEFAULTS,
      autoCompactThresholdMode: "percent",
      autoCompactThresholdPercent: 80,
    };
    await selectMode("percent");
    // 切换模式要等设置服务往返后输入框才渲染，先等界面再输入；此时显示的是已保存的默认值 85。
    await waitForUiState(
      { ...DEFAULTS, autoCompactThresholdMode: "percent" },
      "切换到按窗口百分比",
    );
    await commitAndExpectSaved("percent", "80", "enter", percentBase, "保存基线百分比");
    const microBase: Compaction = { ...percentBase, microcompactEnabled: true };
    await setSwitch("microcompact", true);
    await waitForSaved(microBase, "打开微压缩");
    const keepBase: Compaction = { ...microBase, microcompactKeepRecentToolResults: 8 };
    await commitAndExpectSaved("keepRecent", "8", "enter", keepBase, "保存基线条数");
    let baseline: Compaction = { ...keepBase, customCompactInstructions: "基线" };
    await commitInstructionsAndExpectSaved(["基线"], baseline, "保存基线指令");

    // 百分比：低于下限、超过上限、0、负数、空、小数、非数字。
    for (const text of ["29", "101", "0", "-5", "", "80.5", "8a0"])
      await expectRejected(
        "percent",
        text,
        "enter",
        copy.invalidPercent,
        baseline,
        `百分比 ${JSON.stringify(text)}`,
      );
    // 被拒绝的草稿留在输入框里：重新输入同一份非法文本并再次提交，仍要提示。
    await expectRejected(
      "percent",
      "8a0",
      "enter",
      copy.invalidPercent,
      baseline,
      "再次提交同一份非法百分比",
    );
    // 失焦提交同样校验。
    await expectRejected("percent", "29", "blur", copy.invalidPercent, baseline, "失焦提交百分比");

    // 百分比还留着被拒绝的草稿时提交另一个输入框：两个输入框各自标记非法，提示换成最近提交的那个。
    await expectRejected(
      "ratio",
      "0.2",
      "enter",
      copy.invalidRatio,
      baseline,
      "两个输入框各有非法草稿",
      ["percent"],
    );
    // 两个输入框都改回已保存的值：焦点从一个移到另一个时，前者会再次提交，中间状态不作断言。
    await typeInto("percent", "80");
    await commitBy("enter");
    await typeInto("ratio", DISPLAY_RATIO);
    await commitBy("enter");
    await browser.pause(500);
    await waitForUiState(baseline, "两个输入框改回已保存的值");
    await waitForSaved(baseline, "两个输入框改回已保存的值");

    // 比例：低于下限、超过上限、1、空、百分比写法、非数字、不带整数位的小数。
    for (const text of ["0.2", "0.96", "1", "", "70%", "abc", ".5"])
      await expectRejected(
        "ratio",
        text,
        "enter",
        copy.invalidRatio,
        baseline,
        `触发比例 ${JSON.stringify(text)}`,
      );
    // 比例改回缺省显示值：没有改动不提交，设置文件里仍然没有这个字段。
    await revertDraft("ratio", DISPLAY_RATIO, baseline, "比例改回缺省显示值");
    // 条数：0、超过上限、小数、空、非数字。
    for (const text of ["0", "21", "1.5", "", "abc"])
      await expectRejected(
        "keepRecent",
        text,
        "enter",
        copy.invalidKeepRecent,
        baseline,
        `保留条数 ${JSON.stringify(text)}`,
      );
    await revertDraft("keepRecent", "8", baseline, "条数改回已保存的值");

    // Token 数只在固定 Token 模式下显示。
    const tokensBase: Compaction = { ...baseline, autoCompactThresholdMode: "tokens" };
    await selectMode("tokens");
    await waitForSaved(tokensBase, "切换到按固定 Token 数");
    await waitForUiState(tokensBase, "切换到按固定 Token 数");
    baseline = tokensBase;
    for (const text of ["15999", "1000001", "", "abc", "20000.5", "-1"])
      await expectRejected(
        "tokens",
        text,
        "enter",
        copy.invalidTokens,
        baseline,
        `Token 数 ${JSON.stringify(text)}`,
      );
    await revertDraft("tokens", "140000", baseline, "Token 数改回已保存的值");

    // 指令：超过 2000 个字符只提示、不写入。
    const tooLong = "保".repeat(2001);
    await expectRejected(
      "instructions",
      tooLong,
      "blur",
      copy.invalidInstructions,
      baseline,
      "指令超过 2000 字符",
    );
    await revertDraft("instructions", "基线", baseline, "指令改回已保存的值", "blur");

    // 边界值合法：下限与上限都能保存。
    const percentLow: Compaction = {
      ...baseline,
      autoCompactThresholdMode: "percent",
      autoCompactThresholdPercent: 30,
    };
    await selectMode("percent");
    await commitAndExpectSaved("percent", "30", "enter", percentLow, "百分比下限 30");
    const percentHigh: Compaction = { ...percentLow, autoCompactThresholdPercent: 100 };
    await commitAndExpectSaved("percent", "100", "blur", percentHigh, "百分比上限 100");

    const ratioLow: Compaction = { ...percentHigh, microcompactThresholdRatio: 0.3 };
    await commitAndExpectSaved("ratio", "0.3", "enter", ratioLow, "触发比例下限 0.3");
    const ratioHigh: Compaction = { ...ratioLow, microcompactThresholdRatio: 0.95 };
    await commitAndExpectSaved("ratio", "0.95", "enter", ratioHigh, "触发比例上限 0.95");

    const keepLow: Compaction = { ...ratioHigh, microcompactKeepRecentToolResults: 1 };
    await commitAndExpectSaved("keepRecent", "1", "enter", keepLow, "保留条数下限 1");
    const keepHigh: Compaction = { ...keepLow, microcompactKeepRecentToolResults: 20 };
    await commitAndExpectSaved("keepRecent", "20", "enter", keepHigh, "保留条数上限 20");

    const tokensMode: Compaction = { ...keepHigh, autoCompactThresholdMode: "tokens" };
    await selectMode("tokens");
    await waitForUiState(tokensMode, "切换到按固定 Token 数");
    const tokensLow: Compaction = { ...tokensMode, autoCompactThresholdTokens: 16_000 };
    await commitAndExpectSaved("tokens", "16000", "enter", tokensLow, "Token 数下限 16000");
    const tokensHigh: Compaction = { ...tokensLow, autoCompactThresholdTokens: 1_000_000 };
    await commitAndExpectSaved("tokens", "1000000", "blur", tokensHigh, "Token 数上限 1000000");

    // 恰好 2000 个字符可以保存。
    const atLimit = "留".repeat(2000);
    const corrected: Compaction = { ...tokensHigh, customCompactInstructions: atLimit };
    await commitInstructionsAndExpectSaved([atLimit], corrected, "指令恰好 2000 字符");
    expect((await readUi()).alert).toBeNull();

    await closeSettings();
    await openCompaction();
    await waitForUiState(corrected, "重开设置页");
    await waitForSaved(corrected, "重开设置页");
  });

  it("CC03：全部改成非默认值后恢复默认值，重开设置页仍为默认", async () => {
    const autoOff: Compaction = { ...DEFAULTS, autoCompactEnabled: false };
    await setSwitch("autoCompact", false);
    await waitForSaved(autoOff, "关闭自动压缩");

    const tokensMode: Compaction = { ...autoOff, autoCompactThresholdMode: "tokens" };
    await selectMode("tokens");
    await waitForUiState(tokensMode, "切换到按固定 Token 数");
    const tokensSaved: Compaction = { ...tokensMode, autoCompactThresholdTokens: 300_000 };
    await commitAndExpectSaved("tokens", "300000", "enter", tokensSaved, "修改 Token 数");

    const microOn: Compaction = { ...tokensSaved, microcompactEnabled: true };
    await setSwitch("microcompact", true);
    const keepSaved: Compaction = { ...microOn, microcompactKeepRecentToolResults: 15 };
    await commitAndExpectSaved("keepRecent", "15", "enter", keepSaved, "修改保留条数");
    const ratioSaved: Compaction = { ...keepSaved, microcompactThresholdRatio: 0.5 };
    await commitAndExpectSaved("ratio", "0.5", "enter", ratioSaved, "修改触发比例");

    const archiveOff: Compaction = { ...ratioSaved, archiveTranscriptOnCompact: false };
    await setSwitch("archive", false);
    await waitForSaved(archiveOff, "关闭归档对话轨迹");

    const changed: Compaction = { ...archiveOff, customCompactInstructions: "保留所有待办" };
    await commitInstructionsAndExpectSaved(["保留所有待办"], changed, "修改自定义指令");
    expect(stable(await readCompaction())).not.toBe(stable(DEFAULTS));

    await resetToDefaults("恢复默认值");
    await waitForSaved(DEFAULTS, "恢复默认值");
    expect(await readCompaction()).toEqual(DEFAULTS);

    await closeSettings();
    await openCompaction();
    await waitForUiState(DEFAULTS, "重开设置页");
    await waitForSaved(DEFAULTS, "重开设置页");

    // 被拒绝的草稿停在一个本来就是默认值的输入框里（自定义指令默认为空）：恢复默认值后它也回到已保存的值。
    const copy = COPY["zh-CN"];
    await expectRejected(
      "instructions",
      "留".repeat(2001),
      "blur",
      copy.invalidInstructions,
      DEFAULTS,
      "默认值上留下非法草稿",
    );
    const autoOffAgain: Compaction = { ...DEFAULTS, autoCompactEnabled: false };
    await setSwitch("autoCompact", false);
    await waitForSaved(autoOffAgain, "再次关闭自动压缩");
    await resetToDefaults("带着非法草稿恢复默认值");
    await waitForSaved(DEFAULTS, "带着非法草稿恢复默认值");
    expect(await readCompaction()).toEqual(DEFAULTS);

    // 恢复默认值后比例回到缺省：重新打开微压缩，输入框显示 0.9，设置文件里没有这个字段。
    const microDefault: Compaction = { ...DEFAULTS, microcompactEnabled: true };
    await setSwitch("microcompact", true);
    await waitForUiState(microDefault, "恢复默认值后重新打开微压缩");
    await waitForSaved(microDefault, "恢复默认值后重新打开微压缩");
  });

  it("CC04：设置搜索能定位到五个设置行，只定位不改动配置", async () => {
    const before = stable(await readCompaction());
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
        expect(await searchAnchor(row.id).$(`[data-testid="${row.control}"]`).isExisting()).toBe(
          true,
        );
      }
    };

    // 空查询列出全部固定设置项，五个设置行都在索引里。
    await openSearch();
    for (const row of SEARCH_ROWS) expect(await searchResult(row.id).isExisting()).toBe(true);
    await browser.keys("Escape");

    await locateAll("zh-CN", "行为与工具");
    await locateAll("en-US", "Behavior and tools");
    expect(stable(await readCompaction())).toBe(before);
  });

  it("CC05：中英文文案完整，没有露出 i18n key，其余语言整段回落到英文", async () => {
    // 百分比模式 + 微压缩打开，除 Token 数标签外的文案都在界面上。
    const layout: Compaction = {
      ...DEFAULTS,
      autoCompactThresholdMode: "percent",
      microcompactEnabled: true,
    };
    await selectMode("percent");
    await setSwitch("microcompact", true);
    await waitForSaved(layout, "准备文案布局");
    await waitForUiState(layout, "准备文案布局");
    const cleanText = {} as Record<Locale, string>;

    for (const locale of LOCALES) {
      const copy = COPY[locale];
      await setLocale(locale);
      const text = await sectionText(copy.title);
      if (text === null) throw new Error(`${locale}：没有渲染出设置区`);
      const visible = [
        copy.title,
        ...SEARCH_ROWS.map((row) => row.label[locale]),
        copy.autoCompactDescription,
        copy.thresholdDescription,
        copy.percentLabel,
        copy.microcompactDescription,
        copy.ratioLabel,
        copy.keepRecentLabel,
        copy.archiveDescription,
        copy.instructionsDescription,
        copy.reset,
        copy.effectiveTiming,
      ];
      for (const str of visible) expectContains(text, str, locale);
      // Token 数标签只在固定 Token 模式下显示。
      expect(text).not.toContain(copy.tokensLabel);
      expect(await page().getText()).not.toMatch(/settings\.contextCompaction[A-Za-z]/);
      // 开关、下拉与输入框的无障碍名称。
      expect(await switchEl("autoCompact").getAttribute("aria-label")).toBe(copy.autoCompact);
      expect(await switchEl("microcompact").getAttribute("aria-label")).toBe(copy.microcompact);
      expect(await switchEl("archive").getAttribute("aria-label")).toBe(copy.archive);
      expect(await modeSelect().getAttribute("aria-label")).toBe(copy.threshold);
      expect(await inputEl("percent").getAttribute("aria-label")).toBe(copy.percentLabel);
      expect(await inputEl("ratio").getAttribute("aria-label")).toBe(copy.ratioLabel);
      expect(await inputEl("keepRecent").getAttribute("aria-label")).toBe(copy.keepRecentLabel);
      expect(await inputEl("instructions").getAttribute("aria-label")).toBe(copy.instructions);
      expect(await inputEl("instructions").getAttribute("placeholder")).toBe(copy.placeholder);
      cleanText[locale] = text;
      await shot(`${locale}-percent`);

      await selectMode("tokens");
      await waitForUiState(
        { ...layout, autoCompactThresholdMode: "tokens" },
        `${locale} 切到按固定 Token 数`,
        locale,
      );
      const tokensText = await sectionText(copy.title);
      if (tokensText === null) throw new Error(`${locale}：固定 Token 模式下没有渲染出设置区`);
      expectContains(tokensText, copy.tokensLabel, `${locale} 固定 Token 模式`);
      expect(tokensText).not.toContain(copy.percentLabel);
      expect(await inputEl("tokens").getAttribute("aria-label")).toBe(copy.tokensLabel);
      // 三个模式的名称。
      const options = await readModeOptions();
      expect(options).toEqual({ ...copy.modes });
      await selectMode("percent");
      await waitForUiState(layout, `${locale} 切回按窗口百分比`, locale);
    }

    // 中文界面不夹带英文文案，英文界面不夹带中日韩文字和全角标点。
    expect(cleanText["zh-CN"]).toMatch(/[\u4e00-\u9fff]/);
    for (const str of [COPY["en-US"].title, COPY["en-US"].autoCompactDescription])
      expect(cleanText["zh-CN"]).not.toContain(str);
    expect(cleanText["en-US"]).not.toMatch(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/);

    for (const locale of FALLBACK_LOCALES) {
      await setLocale(locale);
      const text = await sectionText(COPY["en-US"].title);
      if (text !== cleanText["en-US"])
        throw new Error(`${locale}：设置区没有整段回落到英文，实际为 ${JSON.stringify(text)}`);
    }

    // 提示文案随语言切换。两种语言用不同的非法值；每验证完一个输入框就改回已保存的值。
    await setLocale("en-US");
    await expectRejected(
      "percent",
      "29",
      "enter",
      COPY["en-US"].invalidPercent,
      layout,
      "英文百分比提示",
    );
    await revertDraft("percent", "85", layout, "英文百分比改回已保存的值", "enter", "en-US");
    await expectRejected(
      "ratio",
      "0.2",
      "enter",
      COPY["en-US"].invalidRatio,
      layout,
      "英文触发比例提示",
    );
    await shot("en-US-error");
    await revertDraft(
      "ratio",
      DISPLAY_RATIO,
      layout,
      "英文触发比例改回缺省显示值",
      "enter",
      "en-US",
    );
    await setLocale("zh-CN");
    await expectRejected(
      "percent",
      "101",
      "enter",
      COPY["zh-CN"].invalidPercent,
      layout,
      "中文百分比提示",
    );
    await revertDraft("percent", "85", layout, "中文百分比改回已保存的值");
    await expectRejected(
      "keepRecent",
      "21",
      "blur",
      COPY["zh-CN"].invalidKeepRecent,
      layout,
      "中文保留条数提示",
    );
    await shot("zh-CN-error");
    await revertDraft("keepRecent", "5", layout, "中文保留条数改回已保存的值");
  });
});
