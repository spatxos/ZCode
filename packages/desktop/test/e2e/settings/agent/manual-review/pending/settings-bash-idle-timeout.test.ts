import { join } from "node:path";
import { Key } from "webdriverio";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_BASH_IDLE_TIMEOUT_ERROR_ALERT,
  TID_SETTINGS_BASH_IDLE_TIMEOUT_SWITCH,
  TID_SETTINGS_BASH_IDLE_TIMEOUT_THRESHOLD_INPUT,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  readSettings,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { sel } from "#e2e/helpers/selectors";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

/**
 * 候选用例（人工复核中，未转正）：设置页「前台命令无输出超时」。
 * 用例定义见 apps/zcode-cli/docs/design/v2/tool/04-bash.md「运行态健康诊断与前台静默保底」。
 * 全程不发模型请求。阈值输入框只在开关打开时渲染，回车或失焦提交，非法输入只提示、不写入。
 */
type BashIdleTimeout = NonNullable<Awaited<ReturnType<typeof readSettings>>["bashIdleTimeout"]>;

const CASE_TIMEOUT_MS = 240_000;
const agentNav = testId(TID_SETTINGS_SECTION_NAV, "agentBehavior");

// 默认值按规格写成字面量，不引用产品常量：常量被改错时用例要能发现。
const DEFAULTS: BashIdleTimeout = { enabled: false, thresholdSeconds: 300 };

const INVALID_MESSAGE = "秒数须为 30～3600 的整数，本次未保存。";

const readSaved = async () => (await readSettings()).bashIdleTimeout;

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

const page = () => $(sel(TID_SETTINGS_PAGE));
const switchEl = () => $(sel(TID_SETTINGS_BASH_IDLE_TIMEOUT_SWITCH));
const inputEl = () => $(sel(TID_SETTINGS_BASH_IDLE_TIMEOUT_THRESHOLD_INPUT));

type UiState = {
  enabled: boolean;
  input: { value: string; invalid: boolean } | null;
  alert: string | null;
};

const readUi = () =>
  browser.execute(
    (ids) => {
      const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);
      const input = find(ids.input);
      return {
        enabled: find(ids.switch)?.getAttribute("aria-checked") === "true",
        input:
          input instanceof HTMLInputElement
            ? { value: input.value, invalid: input.getAttribute("aria-invalid") === "true" }
            : null,
        alert: find(ids.alert)?.textContent?.trim() || null,
      };
    },
    {
      switch: TID_SETTINGS_BASH_IDLE_TIMEOUT_SWITCH,
      input: TID_SETTINGS_BASH_IDLE_TIMEOUT_THRESHOLD_INPUT,
      alert: TID_SETTINGS_BASH_IDLE_TIMEOUT_ERROR_ALERT,
    },
  );

// 开关关闭时阈值输入框不渲染；开启后回显已保存的秒数。
function expectedUi(expected: BashIdleTimeout): UiState {
  return {
    enabled: expected.enabled,
    input: expected.enabled ? { value: String(expected.thresholdSeconds), invalid: false } : null,
    alert: null,
  };
}

// 等不到期望状态时把实际值带进错误信息，失败报告里能直接看出差在哪。
async function waitForUiState(expected: BashIdleTimeout, label: string) {
  try {
    await browser.waitUntil(async () => stable(await readUi()) === stable(expectedUi(expected)), {
      timeout: 15_000,
    });
  } catch {
    throw new Error(`${label}：界面与期望不一致，实际为 ${JSON.stringify(await readUi())}`);
  }
  expect(await readUi()).toEqual(expectedUi(expected));
}

async function waitForSaved(expected: BashIdleTimeout, label: string) {
  try {
    await browser.waitUntil(async () => stable(await readSaved()) === stable(expected), {
      timeout: 15_000,
    });
  } catch {
    throw new Error(
      `${label}：setting.json 的 bashIdleTimeout 与期望不一致，实际为 ${stable(await readSaved())}`,
    );
  }
}

async function setEnabled(enabled: boolean, expected: BashIdleTimeout, label: string) {
  const control = switchEl();
  await control.scrollIntoView();
  if ((await control.getAttribute("aria-checked")) === String(enabled)) return;
  await control.click();
  await browser.waitUntil(
    async () => (await control.getAttribute("aria-checked")) === String(enabled),
    {
      timeout: 15_000,
      timeoutMsg: `${label}：开关没有切换为 ${enabled}`,
    },
  );
  await waitForSaved(expected, label);
  await waitForUiState(expected, label);
}

async function typeInto(text: string) {
  const field = inputEl();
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
    timeoutMsg: "阈值输入框没有清空",
  });
}

async function commitAndExpectSaved(
  text: string,
  how: "enter" | "blur",
  expected: BashIdleTimeout,
  label: string,
) {
  await typeInto(text);
  if (how === "enter") await browser.keys("Enter");
  else await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  await waitForSaved(expected, label);
  // 保存后输入框按已保存的值重建，草稿回到已保存值，也不再标记非法。
  await waitForUiState(expected, label);
}

async function expectRejected(
  text: string,
  how: "enter" | "blur",
  baseline: BashIdleTimeout,
  label: string,
) {
  await typeInto(text);
  // 开始输入即清除上一次的校验提示。
  await browser.waitUntil(async () => (await readUi()).alert === null, {
    timeoutMsg: `${label}：输入时没有清除提示`,
  });
  if (how === "enter") await browser.keys("Enter");
  else await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  const state = await readUi();
  if (state.alert !== INVALID_MESSAGE)
    throw new Error(
      `${label}：提示文案为 ${JSON.stringify(state.alert)}，期望 ${JSON.stringify(INVALID_MESSAGE)}`,
    );
  if (!state.input?.invalid) throw new Error(`${label}：阈值输入框应标记非法`);
  // 等待可能误写入的落盘，再确认 setting.json 没有变化。
  await browser.pause(500);
  const after = await readSaved();
  if (stable(after) !== stable(baseline))
    throw new Error(`${label}：非法输入不得写入，setting.json 变成 ${stable(after)}`);
}

async function openSection() {
  if (!(await page().isExisting())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 15_000, timeoutMsg: "设置页没有渲染" });
  }
  await clickTestIdByDom(agentNav, {
    timeout: 15_000,
    timeoutMsg: "设置页没有出现行为与工具分区入口",
  });
  await switchEl().waitForDisplayed({ timeout: 15_000 });
}

async function closeSettings() {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
  await page().waitForExist({ reverse: true });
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
    join(process.env.ZCODE_E2E_ARTIFACT_DIR, `settings-bash-idle-timeout-${name}.png`),
  );
};

function expectContains(text: string, expected: string, label: string) {
  if (!text.includes(expected)) throw new Error(`${label}：缺少文案 ${JSON.stringify(expected)}`);
}

describe("前台命令无输出超时设置", () => {
  before(async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await prepareV4ConversationE2E({ skipProvider: true });
    await setLocale("zh-CN");
    await openSection();
  });

  after(async () => {
    await clearAppData();
  });

  it("BT01: 默认关闭、不渲染阈值输入框，setting.json 为缺省值", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await waitForSaved(DEFAULTS, "BT01 初始状态");
    await waitForUiState(DEFAULTS, "BT01 初始状态");

    const text = (await sectionText("前台命令无输出超时")) ?? "";
    expectContains(text, "前台命令无输出超时", "BT01");
    expectContains(text, "显式放到后台运行的命令不受影响。", "BT01 关闭时仍说明后台命令豁免");
    if (text.includes("秒数（30～3600）")) throw new Error("BT01：关闭时不应渲染阈值输入行");
    await shot("01-default-off");
  });

  it("BT02: 打开开关后渲染阈值行，合法阈值回车保存、失焦保存并正确回显", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    const enabledDefault: BashIdleTimeout = { enabled: true, thresholdSeconds: 300 };
    await setEnabled(true, enabledDefault, "BT02 打开开关");

    const text = (await sectionText("前台命令无输出超时")) ?? "";
    expectContains(text, "无输出阈值", "BT02 阈值行");
    expectContains(text, "秒数（30～3600）", "BT02 阈值行");

    await commitAndExpectSaved(
      "480",
      "enter",
      { enabled: true, thresholdSeconds: 480 },
      "BT02 回车保存",
    );
    await commitAndExpectSaved(
      "90",
      "blur",
      { enabled: true, thresholdSeconds: 90 },
      "BT02 失焦保存",
    );
    // 边界值可保存。
    await commitAndExpectSaved("30", "enter", { enabled: true, thresholdSeconds: 30 }, "BT02 下界");
    await commitAndExpectSaved(
      "3600",
      "enter",
      { enabled: true, thresholdSeconds: 3600 },
      "BT02 上界",
    );
    await shot("02-enabled-threshold");
  });

  it("BT03: 越界、小数与非数字的阈值只提示不写入；关闭开关保留阈值但隐藏输入行", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    const baseline: BashIdleTimeout = { enabled: true, thresholdSeconds: 3600 };
    await waitForSaved(baseline, "BT03 起始状态");

    await expectRejected("29", "enter", baseline, "BT03 低于下界");
    await expectRejected("3601", "blur", baseline, "BT03 高于上界");
    await expectRejected("300.5", "enter", baseline, "BT03 小数");
    await expectRejected("abc", "blur", baseline, "BT03 非数字");
    await shot("03-invalid");

    const offKeepsThreshold: BashIdleTimeout = { enabled: false, thresholdSeconds: 3600 };
    await setEnabled(false, offKeepsThreshold, "BT03 关闭开关");
    // 关闭后提示不得悬空，阈值行隐藏，但已保存的阈值保留供下次打开时回显。
    const state = await readUi();
    if (state.alert !== null) throw new Error(`BT03：关闭后提示应消失，实际为 ${state.alert}`);
    if (state.input !== null) throw new Error("BT03：关闭后不应渲染阈值输入行");

    await closeSettings();
    await openSection();
    await waitForUiState(offKeepsThreshold, "BT03 重新进入");
    await setEnabled(true, { enabled: true, thresholdSeconds: 3600 }, "BT03 重新打开回显原阈值");
  });
});
