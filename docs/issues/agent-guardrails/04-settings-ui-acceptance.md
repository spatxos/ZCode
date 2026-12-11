# 04: 设置区验收用例

Status: done

**Parent:** [Agent 执行硬护栏与会话水位提醒](../../../apps/zcode-cli/docs/design/v2/agent-guardrails.md)

**What to build:** 「Agent 执行护栏与水位提醒」设置区已经实现（`packages/ui/src/settings/AgentGuardrailsSettingsSection.tsx`），目前只有 Schema 与协议层的测试，没有可重复执行的界面验收。仓库 `AGENTS.md` 要求交互改动先维护 E2E。本票按 `.agents/skills/e2e-case-lifecycle` 把规格第 7 节的验收场景登记成可重复运行的用例，并附一份桌面端手工核对清单。用例跑出缺陷就修；修不了的单独立票。

**Blocked by:** None。与票 02、03 改动的文件不重叠。同一工作区串行进行时，建议排在 03 之后。

## 要做的事

1. 读 `.agents/skills/e2e-case-lifecycle/SKILL.md` 与 `docs/testing/e2e-business-scenarios.md`，确定设置页所属的业务域目录和用例登记方式。会话类用例在 `packages/desktop/test/e2e/conversation-session/` 下；设置页是否另有目录，以这两份文档为准。
2. 为下面的每个场景写一条用例。优先复用 `packages/desktop/test/e2e/helpers/` 里已有的设置页辅助函数；元素定位用 `packages/shared/src/test-ids.ts` 里已有的 `TID_SETTINGS_AGENT_GUARDRAILS_*`。
3. 写一份桌面端手工核对清单，放进本票的 Comments，标明由人执行。

## 场景

- **持久化**：打开任一开关、修改阈值，关闭再打开设置页，状态与数值保持。
- **非法输入**：阈值填负数、0、空、非递增，或硬阈值不大于软阈值，界面给出明确提示，且不写入；重开设置页后仍是上一次保存的值。
- **恢复默认值**：五个开关全关，阈值回到 `[6, 12, 20]`、`[60, 120, 180]`、`200000` / `280000`。
- **设置搜索**：能定位到五个开关行。
- **中英文**：中文、英文界面各自文案完整，没有露出 i18n key。

## Acceptance criteria

- [x] 上面五个场景各有可重复运行的用例。
- [x] 用例放在正确的业务域目录，fixture 契约符合 skill 的要求；只登记本票范围内的用例。
- [x] 不新增 App 业务单测（仓库已退役）。
- [x] 新增用例全部通过；失败的用例已记录原因并单独立票。
- [x] 手工清单已写入 Comments，并标注尚未执行。

## Verification

- 按 skill 的 Verification 一节执行：先做 fixture 检查，再逐条运行本票新增的用例。
- `pnpm typecheck`、`pnpm lint` 通过。

## Comments

### 改动（2026-12-10）

| 文件 | 说明 |
| --- | --- |
| `packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-agent-guardrails.test.ts` | 新增候选用例，AG01–AG05 五条 |
| `packages/desktop/test/e2e/fixtures/cases/settings/settings-agent-guardrails.json`、`packages/desktop/test/e2e/fixtures/upstream/settings/settings-agent-guardrails.json` | 新增夹具契约，`spec` 指向转正后的正式路径，`providerRequestPolicy: "none"`、`requests: []` |
| `apps/zcode-cli/docs/design/v2/agent-guardrails.md` 第 7 节、`docs/ui/settings-sidebar-layout.md` | 登记用例与验收记录 |

没有改产品代码，没有新增 App 业务单测。候选转正（把用例移到 `settings/agent/` 并把 fixture 的 `spec` 指向新路径）需要人工 review，本次没有做。

### 验证结果（Windows 原生 Electron 152，回放模式）

| 检查 | 结果 |
| --- | --- |
| `pnpm --filter @zcode/desktop e2e:fixture:check -- --spec <候选 spec>` | 退出 1：`Fixture check supports formal/pending conversation-session and plugin specs outside recursive globs`。该工具只覆盖会话域与插件域，设置域不在范围内。夹具字段已与转正的 `settings-agent-behavior.json` 逐项对照，只有名称不同。 |
| AG01–AG05 | 两轮各 5/5 通过：`desktop-e2e-20261210010932794-p43968-1e18a4b02e0d23f0`（41.5 s）、`desktop-e2e-20261210011116358-p25732-85d980c2e88c3389`（42.5 s），目录在 `packages/desktop/.e2e-artifacts/` |
| 模型请求 | 两轮 `network-capture/upstream-provider.json` 均为 `"mode": "replay"`、`"records": []` |
| `pnpm --filter @zcode/desktop typecheck:e2e` | 通过 |
| 根目录 `pnpm typecheck` | 通过 |
| 根目录 `pnpm lint` | 退出 0，525 条警告、0 个错误；新增用例文件单独跑 oxlint 为 0 警告 0 错误 |
| 根目录 `pnpm architecture:check --changed` | 通过，新增违规 0 |

运行命令（仓库根目录。首轮不带 `ZCODE_E2E_SKIP_BUILD`，让 `onPrepare` 按官方顺序构建）：

```bash
ZCODE_E2E_MANUAL_REVIEW=1 E2E_PROVIDER_HTTP_MODE=replay \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/settings/settings-agent-guardrails.json \
pnpm --filter @zcode/desktop test:e2e -- --spec './test/e2e/settings/agent/manual-review/pending/settings-agent-guardrails.test.ts'
```

各用例实际覆盖：

- AG01：回车与失焦两种提交；提醒开关关掉再打开，已保存阈值不丢；重开设置页与刷新 renderer 后界面和 `setting.json` 一致。
- AG02：阈值列表 7 种非法值（负数、0、空、递减、相等、9 个、非数字）与失焦提交；软阈值 5 种（0、负数、空、两个数、等于硬阈值）；硬阈值小于、等于软阈值。每种都断言 `role=alert` 的提示文案、被编辑的输入框 `aria-invalid`、`setting.json` 不变；改回合法值后保存并清除提示；重开设置页显示上次保存的值。
- AG03：五个开关全开、阈值全部改成非默认值后恢复默认值，落盘等于默认值；重开设置页仍为默认；重新打开提醒时输入框显示默认阈值。
- AG04：空查询结果包含五个开关行；中英文名称各搜索并点击五次，断言搜索关闭、行高亮、聚焦、在视口内、分类回到「行为与工具」、行内是对应开关，`setting.json` 不变。
- AG05：中英文各 21 条文案（19 条界面文案、开关与输入框的无障碍名称、2 条校验提示）与语言包逐条比对；不露出 `settings.agentGuardrails*`；中文不夹英文，英文不含中日韩文字与全角标点；其余 8 种语言的设置区文本与英文完全相同；截图 4 张保存在证据目录。

前三轮运行的失败都是用例自身的期望值写错（分步保存时把后一步的期望提前用在前一步、把合法值当成非法值），修正后通过。没有发现产品缺陷，没有因为用例失败新立缺陷票。

### 环境偏差：Windows 原生构建工具集

本机只装了 VS 18（v145），WDIO `onPrepare` 必须先构建的 runtime host 与入口 shim 写死 VS 2022 / v143，直接报 MSB8020，所有桌面 E2E 在进入用例前中止。本次用仓库同一份 CMake 配置加 `-T v145` 手工构建，按脚本格式写清单后让官方 `--ensure` / `--check` 通过；跑完已删除这些产物，不进入提交与打包。已单独记录：[Windows 原生构建工具集](../windows-native-build-toolset/01-vs2022-generator-requires-v143-toolset.md)。

从 ZCode 客户端启动的 shell 会继承 `ZCODE_*`、`VITE_*` 环境变量（含正式端点与供应商配置路径）。本次每次构建和运行前都先清除这些变量，避免把正式端点编进产物，或让 E2E 应用读到本机的供应商配置。

### 未验证边界

- 只在 Windows 原生 Electron 上运行。没有运行 macOS、Linux 原生端、Web 浏览器与手机实机。
- 只覆盖 renderer 层。真实退出重启、升级前没有 `agentGuardrails` 字段的旧 `setting.json`、真实会话里的生效时机与拦截/提醒效果都没有验证，见下面的手工清单。
- 持久化只核对界面与 `setting.json`，没有核对 Runtime 实际读到的配置；这一段由 core 与 bootstrap 的既有用例覆盖。
- 4 张截图保存在证据目录，没有做人工视觉复核。
- 其余 8 种语言只断言整段回落到英文，没有逐条比对。
- `pnpm fmt:check` 与 `pnpm knip` 没有重跑；票 03 记录的既有失败没有处理。新增的三个文件已用 oxfmt 格式化。

### 观察到但没有改动（需要产品决定）

以下三条来自阅读组件代码（`packages/ui/src/settings/AgentGuardrailsSettingsSection.tsx`）与 `useSettings.update`，没有在界面上单独复现。

1. **被拒绝的草稿留在输入框里。** 非法输入提交后提示出现，草稿继续显示在输入框里。在别的输入框里输入会清除提示，但这份草稿既不再标红，也不回到已保存值，再次失焦也不会重新提示，直到已保存值变化或分区重新挂载。用户可能把界面上显示的值当成生效值。是否改成「拒绝后恢复已保存值」由产品决定。
2. **同类输入共用一个非法状态。** 两个阈值列表输入框共用 `aria-invalid`，软、硬阈值共用一个。一个输入框填错时，另一个也会被标为非法。用例只断言被编辑的输入框。
3. **快速连续修改有丢更新的可能。** 设置区每次提交整块对象，而设置快照在写入完成后才刷新。两次修改间隔很短时，后一次可能基于旧快照，覆盖前一次。见手工清单第 9 项。

### 桌面端手工核对清单（由人执行，**尚未执行**）

自动化只覆盖 Electron 渲染层的行为与文案。下面各项需要人在真实桌面端操作，本次没有执行，结果待填：

| #   | 核对项                                                                                                 | 期望                                                                                                   | 结果 |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---- |
| 1   | 浅色 / 深色主题、宽侧栏 / 窄窗口图标侧栏下查看本设置区                                                  | 标题、三张卡片、输入框、错误提示、「恢复默认值」按钮和生效时机说明完整可读，不横向溢出、不截断         | 待填 |
| 2   | 窗口较矮时在下方输入框填入非法值并提交                                                                  | 错误提示（水位提醒卡片下方）无需滚动即可看到，或界面自动滚动到提示                                     | 待填 |
| 3   | 只用键盘：Tab 到开关按 Space，在阈值输入框按 Enter 提交，Tab 离开失焦保存，触发一次非法输入             | 全程可用键盘完成；错误提示以 `role=alert` 被读屏播报                                                   | 待填 |
| 4   | 中文输入法在阈值输入框处于组合（候选未上屏）状态时按 Enter                                              | 不把半截组合文本当提交，不误保存；上屏后再按 Enter 才提交                                              | 待填 |
| 5   | 修改后完全退出应用再启动（不是刷新渲染层）                                                              | 开关、阈值与重启前一致                                                                                 | 待填 |
| 6   | 用升级前的 `setting.json`（没有 `agentGuardrails` 字段）启动并打开设置页                                | 显示默认值，不报错，不改写旧配置的其他字段                                                             | 待填 |
| 7   | 修改设置后分别在新会话和已运行的会话里观察                                                              | 新会话与变更后恢复的会话用新设置；已运行的会话保持原设置直到被释放（规格 2.2 生效时机）                | 待填 |
| 8   | 在真实会话里触发五项护栏各一次（需要真实模型）                                                          | 两项硬护栏在执行前被拦截；三项水位提醒在越过阈值时各提醒一次，换其他工具或新会话后按规格重新计数      | 待填 |
| 9   | 快速连续切换两个开关，或连续改两个输入框                                                                | 最终界面与 `setting.json` 一致，没有后一次覆盖前一次的情况                                             | 待填 |
| 10  | macOS、Linux 原生端各跑一遍本用例                                                                       | 结果与 Windows 一致                                                                                    | 待填 |

### 修复：保存失败时留下未捕获的 rejection（2026-12-11）

压缩 Issue 的独立审阅顺带指出（同一次扫描也查了压缩设置区）：`AgentGuardrailsSettingsSection.tsx` 的 `commit` 里 `await runUserActionAsync({...})` 在 Host 报错时重新抛出，而四个调用方都是 `void commit(...)`（两个开关、阈值列表、软硬阈值），异常没有人接，每处都会留下未捕获的 rejection。上面「观察到但没有改动」的三条不含这一条，它是读代码发现的，没有在界面上复现。

- 根因：`runUserActionAsync`（`packages/ui/src/lib/userActionTelemetry.ts`）记录失败后重新抛出；调用方以 `void` 调用，没有 `.catch`。
- 修复：`commit` 里改成 `await runUserActionAsync({...}).catch(() => undefined)`，并加中文注释说明原因。失败已经由 `runUserActionAsync` 记录；受控的开关和输入框会回到已保存值，也不会被误标成非法输入，接住 rejection 不丢信息。没有改调用方。
- 验证：根目录 `pnpm typecheck`、`pnpm lint` 退出码 0（525 个 warning、0 个 error，本文件没有诊断）；`pnpm architecture:check --changed` 通过；按 `docs/testing/react-hooks-lint.md` 对本组件做 Hooks 专项扫描 0 条；`oxfmt --check` 通过。
- 没有验证：没有用例覆盖保存失败，也没有在运行中的界面里复现（仓库没有 App 业务单测，本机跑不了桌面 E2E）。AG01–AG05 没有因为这次改动重跑，改动只在失败分支上。
