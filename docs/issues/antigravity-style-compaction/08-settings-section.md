# 08: 设置页「上下文压缩（Context Compaction）」分组

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 在设置页新增「上下文压缩（Context Compaction）」分组，把 `contextCompaction` 的九个字段暴露给用户：自动压缩开关、阈值模式与数值、微压缩开关与比例和条数、轨迹归档开关、自定义保留指令、恢复默认按钮。范围与默认值直接复用共享 Schema，不在界面里另写一套数字。规格第 2 节，第 9.2、9.4、9.6 节。

**Blocked by:** 票 [06](./06-shared-schema-and-dispatch.md)（共享 Schema）。

## 前置条件

- 票 06 已完成：共享 Schema 里已有 `contextCompaction` 九个字段，范围与默认值可以直接复用。
- 当前分支是 `feat/antigravity-style-compaction`；工作区里不能有护栏 Issue 的未提交改动。

## 要做什么

1. **先维护验收用例，再改实现。** 按 `.agents/skills/e2e-case-lifecycle/SKILL.md` 和 `docs/testing/e2e-business-scenarios.md` 确定设置页用例的落点。护栏那组的登记方式可以参考 `docs/issues/agent-guardrails/04-settings-ui-acceptance.md`（那时应已在 `main` 上）。
2. **新增分组** `packages/ui/src/settings/ContextCompactionSettingsSection.tsx`。结构、校验、恢复默认、即时持久化都参照 `packages/ui/src/settings/AgentGuardrailsSettingsSection.tsx`。内容：
   - 自动压缩开关。开关下面写明后果：关闭后上下文溢出时不再自动恢复压缩，需要手动 `/compact`（规格 9.4）。
   - 阈值模式下拉（按模型窗口、按窗口百分比、按固定 Token 数）；对应的数值输入。百分比模式才显示百分比，固定 token 模式才显示 token 数。
   - 微压缩开关；触发比例（30%～95%）；保留最近工具结果条数（1～20）。开关初始是关（默认 `false`，规格 9.6）；比例输入框初始显示 0.9，用户不动它就不写入设置（规格 9.2）。
   - 轨迹归档开关。
   - 自定义保留指令：多行文本框，上限 2000 字符，占位示例「保留已提交 commit、跨文件约束、工作区脏文件清单与未完成项」。
   - 恢复默认按钮。
3. **校验**：前端做范围校验。非法输入给出明确提示，并且不写入。
4. **挂载与配套**：
   - `packages/ui/src/SettingsPage.tsx`
   - 中英文：`packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts`
   - 设置搜索：`packages/ui/src/settings-search/settingsSearchIndex.ts`
   - 埋点目录：`packages/ui/src/lib/userActionTraceCatalog.ts`
   - 测试标识：`packages/shared/src/test-ids.ts`
5. **架构例外**：`architecture-policy.yaml` 的 `unmanaged-new-file` 规则要求新文件登记。照 `agent-guardrails-settings-section-unmanaged-new-file` 那一条的写法（2026-12-10 带护栏改动的工作区在第 2740～2743 行，开工时复核），给新组件加一条。
6. 组件通过 `packages/ui/src/hooks/` 访问服务，平台操作走 `IPlatformService`，不直接调用 `window.zcode`。兼顾桌面与手机 Web 的布局，遵守 `DESIGN.md`。

## 文件清单

8 个：新设置组件、`SettingsPage.tsx`、两个 locale、`settingsSearchIndex.ts`、`userActionTraceCatalog.ts`、`test-ids.ts`、`architecture-policy.yaml`；加上验收用例文件。

## 非范围

- 不改 Runtime 行为、协议与 CLI 接线（票 02 到 07）。
- 不修改 `zcode-token-usage-statusbar` 等第三方插件。
- 不新增 App 业务单测、`contract.test.ts`（已退役）。

## Acceptance criteria

- [x] 中英文文案完整，切换语言后没有露出 i18n key。（CC05）
- [x] 开关、模式、数值修改后即时保存，重开设置页回显正确。（CC01）
- [x] 非法值只提示、不写入，已保存的值不变。非法值包括：百分比不在 30～100，token 不在 16_000～1_000_000，比例不在 0.3～0.95，条数不在 1～20，指令超过 2000 字符。（CC02）
- [x] 恢复默认后回到默认值。（CC03）
- [x] 微压缩开关初始是关；比例初始显示 0.9，用户不动它时设置文件里没有这个字段。（CC01、CC03）
- [x] 自动压缩开关关闭时的后果说明在中英文里都有。（CC05）
- [x] 设置搜索能定位到这个分组的开关行。（CC04）
- [x] 根目录 `pnpm typecheck`、`pnpm lint` 通过。（结果见 Comments）
- [x] 按 `docs/testing/react-hooks-lint.md` 对新组件做 React Hooks 专项扫描（`react/exhaustive-deps`、`react/rules-of-hooks`），本次改动没有新增诊断。（结果见 Comments）
- [x] `pnpm architecture:check --changed` 通过。（结果见 Comments）

## Verification

在仓库根目录：

- `pnpm typecheck`
- `pnpm lint`
- `pnpm architecture:check --changed`

渲染效果只靠 lint 证明不了。按 `.agents/skills/e2e-case-lifecycle` 的指引跑本票新增的用例；跑不了就列出没跑的条目和原因。只装了 VS 18 的机器跑不了 Windows 原生桌面 E2E，绕过方法见 `docs/issues/windows-native-build-toolset/01-vs2022-generator-requires-v143-toolset.md`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_08_settings_ui.md`）：内容按规格补了三点——微压缩开关默认关、比例初始显示 0.9 但不写入、自动压缩开关的后果说明。验收条件相应多两条。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单和票 02～07 的未提交改动原样保留；本票没有改护栏的任何一行。
  - 改动文件：票面清单的 8 个文件全部在内，另加验收用例 3 个文件和 3 处文档。
    - `packages/ui/src/settings/ContextCompactionSettingsSection.tsx`（新）：设置区本体。五个设置行（自动压缩开关、阈值模式下拉、微压缩开关、归档开关、自定义保留指令）、「恢复默认值」和生效时机说明。整块读写：每次提交完整的 `contextCompaction` 对象，先过 `contextCompactionSettingsSchema`，通过才写入；非法输入只提示（`role=alert`）并标记被编辑的输入框。
    - `packages/ui/src/SettingsPage.tsx`：导入组件，在护栏设置区之后挂载，新增 `handleContextCompactionChange`（调用 `updateSharedSettings({ contextCompaction })`）。仍在 `activeSection === "agentBehavior"` 下。
    - `packages/ui/src/i18n/locales/zh-CN.ts`、`en-US.ts`：各 26 个 key（`settings.contextCompaction*`），与组件和搜索索引用到的 id 一一对应。
    - `packages/ui/src/settings-search/settingsSearchIndex.ts`：登记五行（自动压缩开关、自动压缩阈值、微压缩、归档、自定义保留指令），都在 `agentBehavior` 分类。
    - `packages/ui/src/lib/userActionTraceCatalog.ts`：`settings.conversation` 下加五个 action。
    - `packages/shared/src/test-ids.ts`：12 个 `TID_SETTINGS_CONTEXT_COMPACTION_*`，字符串前缀 `settings-context-compaction-`。
    - `architecture-policy.yaml`：一条 `unmanaged-new-file`（`context-compaction-settings-section-unmanaged-new-file`）。
    - 验收用例：`packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-context-compaction.test.ts`（CC01–CC05），加两份夹具契约 `packages/desktop/test/e2e/fixtures/cases/settings/settings-context-compaction.json`、`packages/desktop/test/e2e/fixtures/upstream/settings/settings-context-compaction.json`（`providerRequestPolicy: "none"`）。落点和登记方式照护栏那组。
    - 文档：规格 7.6 的「界面约定（票 08）」与第 10 节的 CC 表、`docs/ui/settings-sidebar-layout.md` 的 CC 小节。
  - 环境偏差：票面的前置条件写的是工作区里没有护栏 Issue 的未提交改动，实际护栏工单和票 02～07 的改动都还没有提交。本票在相邻的文件里只是在护栏的导入、key、条目旁边并列加行。当前工作区的 `git diff --numstat`（含护栏工单自己的改动）：`zh-CN.ts` 61 增 0 删、`en-US.ts` 70 增 0 删、`settingsSearchIndex.ts` 60 增 0 删、`userActionTraceCatalog.ts` 8 增 0 删、`test-ids.ts` 56 增 0 删、`architecture-policy.yaml` 28 增 0 删；`SettingsPage.tsx` 是 67 增 38 删，删除行不在本票加的导入、保存回调和 JSX 调用上。分开提交时，下面几处与护栏相邻的行要用 `git add -p` 手工编辑：`SettingsPage.tsx` 的 `@zcode/shared` 导入与两处 JSX、两个 locale 里护栏块之后的 key、搜索索引里护栏五项之后的条目、埋点目录的同一个数组、`architecture-policy.yaml` 的末尾。
  - E2E：Windows 原生 Electron 回放模式（`ZCODE_E2E_MANUAL_REVIEW=1`，夹具 `common.json` 加本用例的 upstream 夹具），CC01–CC05 连续两轮通过（各 5/5），没有模型请求。证据：`packages/desktop/.e2e-artifacts/desktop-e2e-20261210094220231-p33056-54ae7af1b461fd5c`、`packages/desktop/.e2e-artifacts/desktop-e2e-20261210094851601-p34092-12218ceef19dff65`。
  - 用例一共跑了四轮。前两轮各 3/5，失败都在用例侧，产品实现没有因此改动；修正后第三轮 5/5，之后没有改任何代码，复跑一轮确认（第四轮）同样 5/5。前两轮的失败原因：
    - 第一轮：`setValue` 的 clear 只改 DOM 的 value，React 收不到 input 事件，草稿仍是旧值；输入框里留着被拒绝的草稿时，后面输入的内容接在旧草稿后面（想输入 85 得到 2985）。改成真实按键（点击、全选、退格、输入）并在输入后核对实际值。
    - 第二轮：改用例时的两处笔误。CC02 在还没有输入 80 时就把期望写成 80（界面显示已保存的默认值 85 是对的）；CC05 在英文界面下按中文的模式名比对。
  - 静态检查（用例最后一次修改之后跑的）：
    - `pnpm typecheck` 退出码 0。
    - `pnpm lint` 退出码 0，525 个 warning、0 个 error，与票 02～07 记录的数字相同。本票文件里只有 `SettingsPage.tsx:330`、`:332` 两条既有的 `no-unused-vars`，不在本票改动的行上。
    - `pnpm architecture:check --changed` 为 `architecture: OK`，violations 0、new 0。
    - 按 `docs/testing/react-hooks-lint.md` 的 Hooks 专项扫描共 446 条（exhaustive-deps 428、rules-of-hooks 18，与该文档首轮扫描的总数相同），本票的组件和 `SettingsPage.tsx` 都是 0 条。
    - 本票 8 个源码文件 `oxfmt --check` 通过。
  - `node scripts/check-workspace-freshness.mjs` 的 `git fetch` 因网络失败（Connection was reset），改用 `--no-fetch` 通过：相对 `origin/main` ahead 0 / behind 0。
  - 机器上只装了 VS 18，按 `docs/issues/windows-native-build-toolset/01-vs2022-generator-requires-v143-toolset.md` 的办法手工构建两个原生产物（`-T v145`）并通过 `--ensure`，跑完已删除；它们在 git 忽略的目录里，不进工作区改动。
  - 规格没有逐条写明、实施时定的几处，请审阅时确认：
    - 指令行用 `SettingsRow` 的 `control={null}` 加全宽 `detail`：标签和说明在左，右侧 192px 的控件列留空，多行文本框在下方占满整行。没有找到「只有 detail、没有控件」的先例。
    - 被拒绝的草稿留在输入框里并标为非法，直到用户重新输入；再次提交同一份非法文本会重新提示。非法态按输入框各自标记，提示只显示最近提交的那个，在别的输入框里输入时不清除。
    - 「恢复默认值」会整体重建设置区：被拒绝的草稿可能停在一个本来就是默认值的输入框里，它的已保存值不变，不重建的话输入框不会刷新。
    - 数值输入框和它的草稿逻辑（`NumberField`、`useDraftCommit`）没有和护栏的同类输入框抽成共享件，两个 Issue 的改动要能拆开提交。是否以后合并由审阅者定。
    - 界面上显示的比例缺省值 0.9 是 UI 里的一个常量（`DISPLAY_MICROCOMPACT_THRESHOLD_RATIO`），与 core 的 `DEFAULT_MICROCOMPACT_THRESHOLD_RATIO`（`apps/zcode-cli/packages/core/src/compact/microcompact.ts`）是同一个数。UI 包不依赖 CLI 的 core，所以没有直接导入；改 core 的默认值时要同步这里。
    - 关闭自动压缩的后果写在开关下方：「关闭后不再自动压缩，微压缩同时停用；上下文溢出时这一轮会直接报错，需要手动输入 /compact」。
  - 没有覆盖到的部分：
    - 外观只在 Windows 原生 Electron、1200×800、深色主题下看过 E2E 自己截的图（证据目录里的 `settings-context-compaction-*.png`）。浅色主题、窄窗口、macOS / Linux 原生端、Web 浏览器与手机 Web 的布局都没有实测，切换语言的观感需要人工确认。
    - 设置保存失败（Host 报错）时的表现没有用例。`runUserActionAsync` 记录失败后重新抛出，与护栏一致；输入框不会误标为非法，草稿留在框里。
    - 其余 8 种语言没有本设置区的文案，整段回落到英文；用例验证的是回落后的文字与英文一致。
  - 留给后续的事项，不在本票范围：
    - 护栏的候选用例 `settings-agent-guardrails.test.ts` 的 `typeInto` 是同一种 `setValue` 写法，AG02 在同一个输入框里连续输入非法值。按本轮观察到的行为，那里第二个起的非法值也是拼接值：用例仍然通过，但「0」「硬阈值等于软阈值」这些断言测的不是票面写的值。这是依据同类写法的推断，没有跑护栏用例验证，建议单独开票修。
    - 比例没法通过清空恢复成缺省，空值会被判非法；要回到缺省就填 0.9 或点「恢复默认值」。
    - 规格字段表里 `microcompactEnabled` 的「见 8.6」是笔误，应为 9.6，留给票 09；`microcompactEnabled` 默认 `false` 仍待用户确认（票 06 的记录）。
- 2026-12-10 票 09 收尾：规格字段表的「见 8.6」已改成 9.6。`docs/ui/settings-sidebar-layout.md` 里本票新增的 CC 表格按 oxfmt 的输出对齐了列宽，单元格文字不变；该文件在根目录 `fmt:check` 里还剩护栏票 04 的 AG 表格。外观、切换语言、手机 Web 布局等人工项并入票 09 的手工核对清单。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。
  - **修复：保存失败时留下未捕获的 rejection。** 上面「没有覆盖到的部分」记的是 `runUserActionAsync` 记录失败后重新抛出。审阅指出这个异常没有调用方接，共 6 处：输入框的提交是 `void field.submit()`（失焦和回车，3 处），开关、模式下拉和「恢复默认值」是 `void commit(...)`（3 处）。Host 报错时每处都会变成未捕获的 rejection。
    - 改法：`useDraftCommit` 的 `submit` 加 `catch`，只写注释说明，不把草稿标成非法（规格 7.6），`finally` 里照常复位提交状态，草稿留在框里可以再次提交。另加 `commitQuietly`，内部是 `void commit(...).catch(() => undefined)`，三个调用方改用它。失败已经由 `runUserActionAsync` 记录，调用方也不读返回值，接住 rejection 不丢信息。
    - 规格 7.6 补了一条「保存失败」的约定。
  - 静态检查（改后重跑）：根目录 `pnpm typecheck` 退出码 0；`pnpm lint` 退出码 0，525 个 warning、0 个 error，改动的文件里没有诊断；`pnpm architecture:check --changed` 为 `architecture: OK`；按 `docs/testing/react-hooks-lint.md` 对本组件、护栏组件和 `SettingsPage.tsx` 做 Hooks 专项扫描，0 条。本组件 `oxfmt --check` 通过。
  - 没有验证：保存失败的表现仍然没有用例，也没有在运行中的界面里复现（仓库没有 App 业务单测，本机跑不了桌面 E2E）。行为靠阅读代码、类型检查和 Hooks 扫描确认。CC01–CC05 没有因为这次改动重跑，改动只在失败分支上。
  - 实施时定的几处（指令行布局、被拒绝的草稿、「恢复默认值」整体重建）审阅接受，已写回规格 7.6。
