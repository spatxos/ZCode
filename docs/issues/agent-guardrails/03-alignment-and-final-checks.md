# 03: 行为对齐、补测与末轮校验

Status: done

**Parent:** [Agent 执行硬护栏与会话水位提醒](../../../apps/zcode-cli/docs/design/v2/agent-guardrails.md)

**What to build:** 护栏功能已可用，还差三处收尾。其一，软档 token 提醒缺一句其余三类提醒都有的「仅提醒、未拦截」尾句。其二，子代理 Runtime 继承护栏配置目前只有代码阅读证据，没有测试。其三，有一组仓库级检查还没有在最终代码状态下跑完。本票补齐后，在 issue 记录里写下验证结果与未验证边界。

**Blocked by:** [02](02-sync-spec-with-runtime.md)。两张票在同一工作区进行，且都要改 issue 记录 01；先文档后代码，避免记录里的状态来回改。

## 要做的事

1. **软档提醒尾句**（`apps/zcode-cli/packages/core/src/tool/guardrails/watermarks.ts`）：`advanceAgentGuardrailWatermarks` 里软档 token 提醒的文案结尾补 `This is advice only; the call was not blocked.`，与连续、累计、硬档三类一致。同步更新 `tests/agent-guardrails-watermarks.test.ts`：「每条提醒都标明只是建议」那条用例现在用的配置一次越过硬档，测不到软档文案，要补一条落到软档的断言。如果判断不该改，在规格 4.3 写明理由。
2. **子代理继承**（`apps/zcode-cli/packages/core/src/runtime/methods/subagent.ts`，子 Runtime 配置里的 `agentGuardrails: this.config.agentGuardrails`）：补一条测试，证明子 Runtime 拿到自己的会话对象、提醒计数从 0 起，且硬护栏随配置继承。夹具可参考 `tests/agent-guardrails-runtime.test.ts`（`createTestAgentRuntime` 加假执行端口）。如果完整子代理流程的夹具成本过高，不要为测试往生产代码里加钩子，改为在 issue 记录里如实写明「子代理继承只有代码阅读证据」。
3. **末轮校验**：按下面的命令跑完，结果如实写进 issue 记录。失败要分清是本次回归、既有失败还是环境限制。

## Acceptance criteria

- [x] 四类提醒的结尾一致，水位测试覆盖软档文案；或未对齐的理由已写进规格。
- [x] 子代理继承有测试，或未验证的边界被明确记录。
- [x] 下面的检查全部实际执行，结果如实记录，既有失败不写成通过。
- [x] `docs/issues/agent-guardrails/01-configurable-agent-guardrails.md` 更新：Status 改为 `done`（界面验收由票 04 另行跟踪），补「验证结果」与「未验证边界」两节。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/agent-guardrails-rules.test.ts tests/agent-guardrails-watermarks.test.ts tests/agent-guardrails-executor.test.ts tests/agent-guardrails-runtime.test.ts`（当前 106 个用例全过）
- 新增的子代理测试按文件名单独跑
- `pnpm exec tsc --noEmit`
- `pnpm --filter @zcode/core build`（bootstrap 的测试依赖 `core/dist`）

在 `apps/zcode-cli/packages/bootstrap`：

- `pnpm exec tsc --noEmit`
- `pnpm exec vitest run tests/agent-guardrails-preferences.test.ts tests/zcode-protocol.test.ts`

在 `apps/zcode-cli`：

- `pnpm lint`

在仓库根目录：

- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`
- `pnpm fmt:check`
- 按 `docs/testing/react-hooks-lint.md`，对 `packages/ui/src/settings/AgentGuardrailsSettingsSection.tsx` 补 React Hooks 专项扫描
- 可选：`pnpm knip`

## 2026-12-09 已有的检查结果（供对照）

已通过：

- core 四个护栏测试文件，106 个用例；core `tsc --noEmit` 与 `build`。
- bootstrap `tsc --noEmit`；`agent-guardrails-preferences.test.ts` 26 个用例。
- 根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（violations 0）。
- 新增的 8 个 core 文件 `oxfmt --check`。

已知的环境相关失败（不是本次回归；没有做基线对比，按以下证据归因）：

- bootstrap `tests/zcode-protocol.test.ts` 的 `does not initialize an unavailable configured integrated terminal shell as the effective snapshot` 在本机稳定失败，单独运行同样失败。`session/send` 先返回 ACK，`app.sendInput` 在后台任务里才执行（`server-operations.ts` 里的后台 turn 函数），用例在 ACK 之后立刻断言 shell 初始化结果。它配置的 shell 路径不可用，要回落到真实的 Git Bash 发现；本机 Git 装在 `D:\Program Files\Git`，不在固定探测路径里，只能走注册表探测，约 250 ms，断言先于初始化完成。单独调用这个解析器能正常返回结果。
- 根目录 `pnpm fmt:check` 与 CLI 的 `format:check` 在未改动的干净树上本机就不过（core 的 oxfmt 配置在这台机器上写出 CRLF）。只需确认本次新增与改动的文件不在失败清单里。

尚未在最终状态下跑过：CLI `pnpm lint`、根目录 `pnpm fmt:check`、React Hooks 专项扫描、`pnpm knip`。

## 审阅时需要知道的事实

- 早先一次基线对比命令用 `git show HEAD:<file> >` 覆盖了 6 个已改文件，已按原改动逐个手工恢复并重新验证（shared 构建通过；护栏 bootstrap 用例 26 个通过；bootstrap `tsc --noEmit` 通过）。之后没有再做基线对比，所以上面既有失败的归因只凭签名证据。
- bootstrap 全量套件在本机本身就是红的。改动前的一次全量运行：61 个测试文件失败、223 个通过、6 个跳过；主要签名是 `Test timed out`、`No "createConfigWithPluginMigrations" export is defined on the "@zcode/adapters/config" mock`、Windows 下的 `ENOTEMPTY` / `EBUSY` / `EPERM`、POSIX 路径假设、`SKILL.md` 里的 `\r\n`。没有任何失败信息提到 `agentGuardrails`。
- `call-runner.ts` 约 990 行，超过 `maxFileLines: 800`，这是改动前就有的。
- 拦截错误的 `context.source` / `context.guardrail` 不会出现在工具结果和 `ToolCallError` 事件里（见票 02 的 3.1 更正）。
- 没有实测的部分：桌面端手工 UI；「新 Host + 旧 CLI」的版本耦合（旧 CLI 的 strict schema 会拒绝未知字段）；fork 继承路径。

## Comments

### 2026-12-09 完成

**改动**

- 软档提醒尾句：`watermarks.ts` 里软档 token 提醒的结尾补上 `This is advice only; the call was not blocked.`，四类提醒以同一句收尾；规格 4.4 的文案说明同步
- `agent-guardrails-watermarks.test.ts`：「每条提醒都标明只是建议」那条用例在循环之后补一段读数落在软、硬两档之间的断言（软档 100、硬档 200、读数 150），确认软档文案带尾句。文件 14 个用例通过
- 子代理继承：新增 `tests/agent-guardrails-subagent.test.ts`，2 个用例。子 Runtime 的实例从外部拿不到，用例走完整的派生流程（父会话经 Agent 工具派一个前台 Explore 子代理），从子会话自己的模型请求里读结果，没有往生产代码里加钩子
  - 硬护栏随配置继承：父配置打开 `blockChatterShellSearch` 时，子会话的纯搜读命令在执行之前被拦，执行端口一次都没被调用；对照组不传护栏配置，同一条命令照常执行
  - 提醒计数从 0 起：累计档位设为 2，父会话每次请求里提醒出现的次数是 `[0, 0, 1, 1]`，子会话是 `[0, 0, 0, 1]`。父会话已经提醒过的档位，子会话到达自己的第 2 次已准入调用时照样提醒；子会话的请求里也没有父会话那条提醒。两个 Runtime 共用同一个会话对象的话子会话不会再提醒，所以这条同时说明子 Runtime 拿到的是自己的会话对象
  - 灵敏度：把 `subagent.ts` 里的 `agentGuardrails: this.config.agentGuardrails` 临时改成 `undefined`，两条用例都变红（拦截消息消失，子会话的次数变成 `[0, 0, 0, 0]`）；还原后文件的 sha256 与改动前一致
  - 规格 7 的文件清单与实现状态段已加上这个文件（五个文件共 108 个用例）
- 两个文件里只动折行的格式修正，不在上面列的三件事里：`packages/shared/src/zcode-protocol/index.ts` 有一行 import 超过 100 列，`apps/zcode-cli/packages/bootstrap/tests/agent-guardrails-preferences.test.ts` 有 5 处折行。两处都是本功能新写或新改的行，不改语义

**验证结果（最终代码状态）**

归因里与 HEAD 的对照都是只读的：`git show HEAD:<file>` 只输出到管道，没有写回工作区。

在 `apps/zcode-cli/packages/core`：

- 四个护栏测试文件 106 个用例全过（rules 78、watermarks 14、executor 9、runtime 5），退出码 0
- `tests/agent-guardrails-subagent.test.ts` 2 个用例通过，退出码 0
- `pnpm exec tsc --noEmit`：退出码 0
- `pnpm --filter @zcode/core build`：退出码 0

在 `apps/zcode-cli/packages/bootstrap`：

- `pnpm exec tsc --noEmit`：退出码 0
- `agent-guardrails-preferences.test.ts` 26 个用例通过
- `zcode-protocol.test.ts` 123 个里 122 个通过。失败的一条是 `does not initialize an unavailable configured integrated terminal shell as the effective snapshot`（`tests/zcode-protocol.test.ts:4505:37`），与上文记录的同一条，单独运行同样失败，归为环境限制，不是本次回归。护栏字段下发那条用例（`passes agent guardrails from the Host into the runtime config`）通过

在 `apps/zcode-cli`：

- `pnpm lint`：退出码 0，0 errors、89 warnings，另有 3 条 pristine upstream 的行数诊断。落在本功能文件上的警告分两类：
  - 既有：`agent-runtime.ts` 与 `call-runner.ts` 的 `maxFileLines`（HEAD 里两个文件就已超过 800 行）；`server-types.ts` 未使用的 `ZCodeSessionMode`；`server-operations.ts` 两处未使用的 import；`runtime-config.ts` 未使用的 `resolveRegistryModelSelection` 与第 160 行的 `no-useless-fallback-in-spread`
  - 本功能带入：`rules.ts:240` 正则里的 `no-useless-escape`（`[\s;{}\/]`），不影响行为，留作遗留
- `pnpm format:check`（不在票里的清单上，顺带跑的）：退出码 2。本功能改过的 8 个 core 文件还在失败清单里，原因只是行尾——git 按 CRLF 检出，oxfmt 期望 LF，把内容按 LF 喂给 `oxfmt --stdin-filepath` 没有别的差异；`server-operations.ts` 第 2977 行的折行在 HEAD 里就有。折行过的 `agent-guardrails-preferences.test.ts` 已不在清单里

在仓库根目录：

- `pnpm typecheck`：退出码 0
- `pnpm lint`：退出码 0，525 warnings、0 errors（5913 个文件），随后的 `session-control` 隔离依赖检查通过。落在本功能改过的文件上的 6 条都是 `no-unused-vars`，全部既有——这些标识符在 HEAD 与工作区的出现次数相同，本功能的 diff 里没有它们：`validationAppSettings.ts:9` 的 `AppSettings`，`SettingsPage.tsx:328`、`:330` 的 `onOpenWorkspace`、`allowOpenWorkspace`，`node.ts:1872`、`:1873`、`:1876` 的 `commandsService`、`hooksService`、`memoryService`
- `pnpm architecture:check --changed`：通过，violations 0（baseline 0、new 0）
- `pnpm fmt:check`：退出码 1，9883 个文件有格式差异。本功能新增与改动的文件里还在清单上的两个，都不是这次改动造成的：
  - `architecture-policy.yaml`：全文件的列表排版与本机 oxfmt 的输出不一致，本功能加的那行 `paths: [...]` 沿用文件原有写法
  - `docs/agents/issue-tracker.md`：只差文件末尾多一个空行，HEAD 里就有
  - 折行过的 `packages/shared/src/zcode-protocol/index.ts` 已不在清单里
  - 规格 `apps/zcode-cli/docs/design/v2/agent-guardrails.md` 不在根目录检查的目标范围内（点名检查时 oxfmt 提示 `Expected at least one target file`），CLI 的 `format:check` 也只覆盖 `packages/**` 下的 json、ts、mjs。它单独用 CLI 的 oxfmt 检查不过，差在表格列宽；`docs/design/v2` 下 142 份文档单独检查全都如此，没有为它单独排版
- React Hooks 专项扫描：`AgentGuardrailsSettingsSection.tsx` 0 条诊断（文件里用到 `useCallback`、`useRef`、`useState`、`useZCodeIntl`）。同一条命令扫 `apps/zcode-cli/packages/tui/src/app.tsx` 会报出 2 条 `exhaustive-deps`，说明扫描本身生效
- `pnpm knip`（可选）：退出码 1，全仓存量很多（未使用导出 2026 个、未使用文件 942 个）。落在本功能文件上的 5 条都是没有被引用的导出：`AGENT_GUARDRAIL_SOURCE`（`guardrail-flow.ts:13`）、`AgentGuardrailBlock` 与 `AgentGuardrailCall`（`rules.ts:13`、`:19`）、`AgentGuardrailWatermarkInput` 与 `AgentGuardrailWatermarkResult`（`watermarks.ts:32`、`:41`）

没有跑：bootstrap 与 core 的全量套件（bootstrap 全量在本机本身是红的，见上文事实）。

**环境**

- node 与 pnpm 不在 `PATH` 上，早先用的 DeepSeek Harness 目录已经不存在。这次每条命令临时前置了本机的两处目录：node 24.14.0（`%LOCALAPPDATA%\OpenAI\Codex\bin\<版本目录>`，与 `mise.toml` 一致）和 pnpm 10.33.2（`%LOCALAPPDATA%\pnpm`）
- `node scripts/check-workspace-freshness.mjs --no-fetch`：退出码 0，相对 `origin/main` ahead 0 / behind 0

**遗留（不在本票范围，没有改）**

- `rules.ts:240` 的 `no-useless-escape` 警告
- `guardrail-flow.ts:12` 与 `rules.ts:10` 的注释还把 `context.source`、`context.guardrail` 写成拦截结果上的字段（票 02 已指出）
- 上面 5 条 knip 未使用导出
- `apps/zcode-cli/docs/design/v2/tool/00-tool-change-chain.md:59` 的回归清单只列了四个 core 测试文件，没有 `agent-guardrails-subagent.test.ts`
- 格式门禁在本机不过：根目录 `fmt:check` 与 CLI 的 `format:check` 都是既有差异加行尾问题，不是这次的改动造成的
