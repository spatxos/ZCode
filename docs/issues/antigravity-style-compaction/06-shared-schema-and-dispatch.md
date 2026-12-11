# 06: 共享配置 Schema 与服务下发

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 在共享配置里新增可选的 `contextCompaction` 设置块（九个字段），带范围校验与默认值；加协议结果字段；Host 只在取值不是全默认时才下发。这样旧设置文件、旧版 CLI 收到的东西与改动前完全一致。规格第 2 节，第 7.1、7.2、7.5 节，第 9.2、9.6 节。

**Blocked by:** None。只依赖规格，可以立即开始。

## 前置条件

- 规格已定稿字段表：九个字段的类型、范围、默认值，以及全为默认值时不下发（规格第 2 节、第 7.1 节）。
- 当前分支是 `feat/antigravity-style-compaction`；工作区里不能有护栏 Issue 的未提交改动。

## 要做什么

1. **`packages/shared`：新增可选的 `contextCompaction` 设置块**，九个字段。类型、范围、默认值以规格第 2 节的字段表为准。
   - 与原票的表相比有两处按规格定稿调整：`microcompactEnabled` 默认是 `false`（规格 9.6）；`microcompactThresholdRatio` 缺省、不填默认值，运行时按 0.9（规格 9.2）。
   - Schema、默认值、「是否全为默认值」的判定放 `packages/shared/src/app-runtime-preferences.ts`。照护栏的做法并列加一块：护栏的 `agentGuardrailsSettingsSchema` 在第 75 行，`DEFAULT_AGENT_GUARDRAILS` 在第 87 行，`isAgentGuardrailsDisabled` 在第 99 行（2026-12-10 带护栏改动的工作区行号，开工时复核）。
   - 设置与补丁的校验放 `packages/shared/src/validationAppSettings.ts`。护栏在第 600 行（设置默认值）和第 708 行（补丁里可选）。
2. **协议**：`packages/shared/src/zcode-protocol/index.ts` 第 2209 行附近的 `zcodeSessionRuntimePreferencesResultSchema`（开工时核对名称），给 `contextCompaction` 加可选字段，写法照同处的 `agentGuardrails`（Schema 导入在第 91 行）。`packages/shared/src/protocol.ts` 同步类型（护栏在第 10 行导入、第 391 行声明字段）。
3. **服务下发**：`packages/services/src/node.ts` 第 2680～2682 行是护栏决定「是否下发」的地方。给压缩设置加同样的判断：全为默认值时不下发这个字段，旧版 CLI 收到的协议字节不变。
4. **测试**：照 `apps/zcode-cli/packages/bootstrap/tests/agent-guardrails-preferences.test.ts` 的做法，新建 `apps/zcode-cli/packages/bootstrap/tests/context-compaction-preferences.test.ts`。本票覆盖 Schema 与下发：默认值补齐、九个字段范围校验的正反例、未知字段被拒绝、全默认时不下发、非默认值原样下发。协议字段与 CLI 接线的用例由票 07 补进同一个文件。

## 注意

- 仓库规定 App 业务单测已退役，不要新增 test/spec 或 `contract.test.ts`。测试放在 bootstrap 的 tests 目录，和护栏保持一致。
- 护栏的 `agentGuardrails` 占着同一批文件。并列加一块，不要改动它的任何一行。

## 文件清单

源文件 5 个：`packages/shared/src/app-runtime-preferences.ts`、`packages/shared/src/validationAppSettings.ts`、`packages/shared/src/protocol.ts`、`packages/shared/src/zcode-protocol/index.ts`、`packages/services/src/node.ts`。

新测试 1 个：`apps/zcode-cli/packages/bootstrap/tests/context-compaction-preferences.test.ts`。

## 非范围

- 不做 CLI 接线与 Runtime 配置映射（票 07）。
- 不做设置页（票 08）。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 设置里没有 `contextCompaction` 时，解析结果与改动前完全一致。（照护栏的做法，App 设置解析会补出一个全默认的块，对应票面的「默认值补齐」；「完全一致」核对的是 Host 下发的协议字节和运行时行为：全默认不下发，协议解析之后也没有这个键。）
- [x] 九个字段的范围校验生效；越界值、未知字段被拒绝。
- [x] 全默认时 Host 下发的运行时偏好里没有这个字段；有非默认值时原样下发。（用例覆盖判定函数 `isContextCompactionDefault` 和协议 schema；`node.ts` 里调用它的那几行没有单独的用例，覆盖范围与护栏测试相同。）
- [x] 既有护栏测试 `apps/zcode-cli/packages/bootstrap/tests/agent-guardrails-preferences.test.ts` 零修改通过。（26 个用例通过。）
- [x] 根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

bootstrap 的测试引用 `core/dist` 和 shared 的构建产物。先在仓库根目录执行 `pnpm --filter @zcode/core build`（shared 是否也要先构建，按该测试文件现有的跑法）。

然后在 `apps/zcode-cli/packages/bootstrap`：

- `pnpm exec vitest run tests/context-compaction-preferences.test.ts`（新增）
- `pnpm exec vitest run tests/agent-guardrails-preferences.test.ts`（既有，必须零修改通过）
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_06_shared_schema.md`）：字段表按规格定稿改了两处默认值（见「要做的事」第 1 条）。其中 `microcompactEnabled` 默认 `false` 与产品 Issue 的字段表不同，规格 9.6 写了理由，仍待用户确认；用户如果决定改成默认开启，本票开工前先改规格第 2 节和第 9.6 节。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单和票 02～05 的未提交改动原样保留，本票没有碰。
  - 改动文件：源文件 5 个，新测试 1 个，都在票面清单内。
    - `packages/shared/src/app-runtime-preferences.ts`：新增 `contextCompactionSettingsSchema`（九个字段，strict，带范围与默认值）、类型 `ContextCompactionSettings`、`DEFAULT_CONTEXT_COMPACTION`、`isContextCompactionDefault`。接在护栏块后面，并列一块。
    - `packages/shared/src/validationAppSettings.ts`：完整设置的 schema 给 `contextCompaction` 补默认块，补丁 schema 里为可选。各加导入和一个字段。
    - `packages/shared/src/zcode-protocol/index.ts`：`zcodeSessionRuntimePreferencesResultSchema` 加可选的 `contextCompaction`，沿用同一个 schema，带运行时校验。
    - `packages/shared/src/protocol.ts`：`AppSettings` 同步类型 `contextCompaction?: ContextCompactionSettings`。
    - `packages/services/src/node.ts`：`resolveSessionRuntimePreferences` 里全为默认值时不写这个键，否则原样下发 `settings.contextCompaction`。
    - `apps/zcode-cli/packages/bootstrap/tests/context-compaction-preferences.test.ts`（新）：68 个用例。
  - 与护栏的交界：护栏的代码一行没有改。唯一动到护栏写过的是 `protocol.ts` 的导入语句——护栏写的是单行，加上 `ContextCompactionSettings` 后超过 100 列，改成了多行，导入的符号没有变。其余四处都是在护栏的导入列表或字段旁边并列加行。分开提交时，这几处相邻的行要用 `git add -p` 手工编辑。
  - 规格没有逐条写明、实施时定的三处，请审阅时确认：
    - 「全为默认值」是逐字段与默认值比较，不看字段组合之后的实际效果。例如阈值模式还是 `default` 时把百分比改成 70，也算非默认，Host 会下发；票 07 的映射在 `default` 模式下不使用这个百分比，运行时没有影响。
    - `microcompactThresholdRatio` 只有缺席算默认。显式写了 0.9（与运行时缺省相同）也算非默认，照样下发。
    - `customCompactInstructions` 与空串精确比较，不 trim。只有空白的文本算非默认、会下发；票 07 的映射按规格会先 trim 再判断，运行时同样没有影响。
  - 核对过的一个前提：`SettingService.update` 按顶层键浅合并（`{...current, ...validatedPatch}`）后再过完整 schema，所以带 `contextCompaction` 的补丁是整块替换。票 08 要把比例恢复成缺省，补丁里不带 `microcompactThresholdRatio` 即可。
  - 新增测试 68 个用例，全部通过：Schema 58 个（默认值补齐、比例保持缺席、九个字段各自取非默认值时其余字段补齐、11 个边界正例、24 个反例、每个字段都有正反例的核对、全默认与非默认的判定），协议 4 个，App 设置与补丁 6 个。
  - 既有护栏测试 `agent-guardrails-preferences.test.ts` 零修改重跑：26 个用例全部通过。
  - 静态检查全部退出码 0：bootstrap `pnpm exec tsc --noEmit`；根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error，与票 02、03 记录的数字相同）、`pnpm architecture:check --changed`（violations 0，改动前后各跑一次）。
  - 票面检查之外补做的两项：新测试文件不在根目录 typecheck 和 lint 的覆盖范围里，所以用 bootstrap 的编译选项对它单独跑了一次 `tsc --noEmit`，在 bootstrap 目录下对它单独跑了一次 oxlint，都没有报错。只对本票的源文件跑 oxlint 有 4 个 warning，都在既有的代码行上（`validationAppSettings.ts:11` 未使用的 `AppSettings` 导入，`node.ts:1873`、`:1874`、`:1877` 未使用的变量），不在本票改动的行里。
  - `@zcode/shared` 的包入口直接指向 `src/index.ts`，bootstrap 的测试读的是源码，不需要先构建 shared。`pnpm --filter @zcode/core build` 按票面照跑了一次，通过。
  - `node scripts/check-workspace-freshness.mjs` 的 `git fetch` 因网络失败（Connection was reset），改用 `--no-fetch` 通过：相对 `origin/main` ahead 0 / behind 0。
  - 没有覆盖到的部分：
    - `node.ts` 里决定是否下发的那几行没有自动化用例直接执行。用例覆盖的是它调用的 `isContextCompactionDefault` 和协议 schema，范围与护栏测试相同。
    - 真实 Host 进程里的下发、桌面端与 CLI 的端到端都没有实测，要等票 07 接上 CLI 之后才能看到完整链路。
    - 「用户改了设置 + 旧 CLI」这一组合（旧 CLI 的 strict schema 会拒绝未知字段）没有实测，与规格 7.5 的说明一致。
  - 仍然待用户确认：`microcompactEnabled` 默认 `false`（规格 9.6）。本票按规格落地。如果决定改成默认开启，要改 `app-runtime-preferences.ts` 里的默认值和 `DEFAULT_CONTEXT_COMPACTION`、规格第 2 节与 9.6，本票测试里以 `microcompactEnabled` 取非默认值的用例也要跟着改。
  - 规格的一处笔误，没有改：字段表里 `microcompactEnabled` 的「见 8.6」应为 9.6（第 8 节没有子节）。留给票 09。
- 2026-12-10 票 09 收尾：规格字段表的「见 8.6」已改成 9.6。`microcompactEnabled` 默认 `false` 仍待用户确认（规格 9.6）。用 CLI 自带的 oxfmt 重排了 `context-compaction-preferences.test.ts` 的折行，只动空白与折行，75 个用例重跑通过。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。`microcompactEnabled` 默认 `false`（规格 9.6），用户确认接受，不改。「全为默认值」逐字段比较等三处实施决定已写回规格第 2 节。本票没有改代码。与护栏相邻的几处行，提交时拆到了各自的提交里。
