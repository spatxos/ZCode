# 02: 压缩策略核心（阈值生效、微压缩比例、恢复预算封顶）

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 让自动压缩的两个阈值覆盖项生效，让微压缩的触发比例和保留条数可配置，并把压缩后文件恢复的总预算从写死的 50_000 改成按阈值动态封顶。三件事都只做 core 侧的策略函数和必要的传参；设置项和 CLI 接线不在本票。规格第 2、3 节，第 9.2 节。

**Blocked by:** None。只依赖规格，可以立即开始。

## 前置条件

- 规格已在工作区。两个覆盖项越界时的处理方式、拿不到 `autoCompactThreshold` 时的回退预算，以规格第 3 节为准。
- 在分支 `feat/antigravity-style-compaction` 上工作；工作区里不能有护栏 Issue 的未提交改动。

## 要做的事（规格第 3 节）

1. **`apps/zcode-cli/packages/core/src/compact/policy.ts`**
   - 让已声明但没生效的 `thresholdPercentOverride?: number`（第 23 行）起作用：取值 30～100；`getAutoCompactThreshold()`（第 89 行）按「基础阈值 × 百分比」向下取整；`shouldAutoCompact()`（第 95 行，第 108 行目前写死 `DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT`）在 `AutoCompactDecision.thresholdPercent` 里返回实际生效的百分比。
   - 新增 `thresholdTokensOverride?: number`：取值 16_000～1_000_000；与默认有效阈值取小；两个覆盖项同时存在时取小；越界、`NaN`、`Infinity` 视为未配置。任何情况下不超过模型有效窗口。
   - 新增两个字段，只声明，不接使用方：`customInstructions?: string`（使用在票 03）、`archiveTranscript?: boolean`（读取在票 05）。
2. **`apps/zcode-cli/packages/core/src/compact/microcompact.ts`**
   - `LocalMicrocompactPolicyConfig`（第 31 行）新增 `thresholdRatio?: number`：取值 0.3～0.95，未配置时是 0.9，越界回退 0.9。
   - `buildDefaultMicrocompactThreshold(autoCompactThreshold, thresholdRatio?)`（第 77 行）优先使用配置的比例，仍与「阈值 − 2000」取小。
   - `keepRecentToolResults`：取值 1～20，默认 5，越界回退默认。
   - `runtime/methods/microcompact.ts` 第 96～102 行把配置的比例传进去。
3. **`apps/zcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts`**
   - 总预算改为 `max(8000, min(50000, floor(autoCompactThreshold × 0.25)))`。
   - `buildPostCompactFileRestore`（第 45 行）在调用方没传 `maxTotalTokens` 时（第 61 行）用这个动态值。
   - 调用链上把 `autoCompactThreshold` 传到恢复入口：`runtime/methods/compact-active.ts:523` 的 `restorePostCompactFiles`。自动压缩路径的值由 `compact.ts` 传入；手动与溢出恢复两个路径不传，恢复入口按规格 3.3 现算，拿不到时回退 50_000。

## 文件清单

源文件 4 个：`compact/policy.ts`、`compact/microcompact.ts`、`runtime/helpers/compact-post-reminders.ts`、`runtime/methods/microcompact.ts`。传 `autoCompactThreshold` 如果需要动 `runtime/methods/compact-active.ts` 或 `compact.ts`，只做必要的传参，不要顺手改压缩流程。

新测试 3 个：

- `tests/compact-policy-override.test.ts`：百分比取 30、85、100 与越界值；token 覆盖与默认阈值取小；两个覆盖项同时存在时取小；不超过模型窗口；`thresholdPercent` 回传实际生效值。
- `tests/microcompact-threshold-ratio.test.ts`：比例取 0.3、0.65、0.95 与越界值；未配置时等价于 0.9；`keepRecentToolResults` 取 1、20 与越界值。
- `tests/post-compact-file-restore-budget.test.ts`：阈值 100_000 时预算是 25_000；阈值 20_000 时落到保底 8_000；阈值 400_000 时封顶 50_000；拿不到阈值时保持 50_000。

## 非范围

- 不改 `BASE_COMPACT_PROMPT`，不接 `customInstructions`、`archiveTranscript` 的使用方（票 03、05）。
- 不做设置项、协议、设置页（票 06 到 08）。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 未配置任何覆盖项时行为与改动前一致：既有压缩测试全部不改就能通过。（有一处例外，经用户确认：`compact-policy.test.ts` 原有一条用例断言「percent override 被忽略」，与本票要求直接冲突，已改成断言新行为，其余既有测试未改。本机另有改动前就失败的基线用例，见 Comments 2026-12-10。）
- [x] `thresholdPercentOverride`、`thresholdTokensOverride` 生效，边界值符合范围，任何情况下不超过模型有效窗口。
- [x] `thresholdRatio` 取 0.65、`keepRecentToolResults` 取 3 时，微压缩比默认提前触发，并保留最近 3 条工具结果。
- [x] `autoCompactThreshold = 100_000` 时，压缩后文件恢复的总预算是 25_000，不是 50_000；保底与封顶两端的用例通过。
- [x] 新增测试里有阈值取不同值的对照用例，证明不同取值互不影响。
- [x] core `pnpm exec tsc --noEmit` 通过；根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/compact-policy.test.ts tests/microcompact.test.ts tests/post-compact-file-restore.test.ts tests/runtime-compact.test.ts tests/token-estimation-regression.test.ts`（既有，必须零修改通过）
- `pnpm exec vitest run tests/compact-policy-override.test.ts tests/microcompact-threshold-ratio.test.ts tests/post-compact-file-restore-budget.test.ts`（新增）
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_02_policy.md`）有一处补充：`AutoCompactPolicyConfig` 多声明一个 `archiveTranscript?: boolean`。它原本写在票 05 的「留出读取位」里，挪到这里是因为字段声明本来就在本票要改的 `policy.ts` 里，票 05 只负责读取。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单的未提交改动原样保留，本票没有碰。
  - 改动文件：源文件 4 个（`compact/policy.ts`、`compact/microcompact.ts`、`runtime/helpers/compact-post-reminders.ts`、`runtime/methods/microcompact.ts`）。`runtime/methods/compact-active.ts` 只在 `restorePostCompactFiles` 调用处加了 `autoCompactThreshold` 和 `model: compactModel` 两个入参，共 3 行。`runtime/methods/compact.ts` 没动，它原本就把 `autoCompactThreshold: decision.threshold` 传进了压缩入口。
  - 恢复入口新增两个导出：`resolvePostCompactMaxTotalTokens(autoCompactThreshold)` 按 `max(8000, min(50000, floor(autoCompactThreshold × 0.25)))` 算预算；`resolveFileRestoreAutoCompactThreshold(runtime, input)` 在调用方没带决策阈值时，按本次压缩用的模型和 Runtime 配置现算。调用方显式传入的 `maxTotalTokens` 仍然优先。
  - 既有测试的例外：`tests/compact-policy.test.ts` 里有一条用例断言 `thresholdPercentOverride` 被忽略，与本票第一条要求直接冲突。经用户确认，已就地改成断言新行为（50% 时阈值是 83_000）；其余既有测试没有改动。两个覆盖项目前没有生产代码写入，让百分比生效不会改变现有用户的行为。
  - 新增测试 3 个文件共 106 个用例，全部通过：`compact-policy-override.test.ts` 43 个、`microcompact-threshold-ratio.test.ts` 31 个、`post-compact-file-restore-budget.test.ts` 32 个。
  - 引用了本次改动符号的 10 个既有测试文件：225 个通过、14 个失败。
    - 其中 9 个是改动前就失败的基线用例（`runtime-compact.test.ts` 8 个、`post-compact-file-restore.test.ts` 1 个），改动前后名单一致，错误信息是 Windows 路径分隔符一类。
    - 另外 5 个没有做改动前后的对照，失败原因是本机环境：`context-builder.test.ts` 3 个期望 `\r\n`、实际读到 `\n`（既有文件是 CRLF 检出）；`tool-executor-read-deny-probe.test.ts` 2 个是 `/tmp/...` 路径断言在本机被解析成 `D:\tmp\...`，文件补回本身是成功的（这条用例不传阈值和模型，预算仍是 50_000）。
  - 静态检查全部退出码 0：core `pnpm exec tsc --noEmit`，根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error）、`pnpm architecture:check --changed`。core 的 `pnpm lint` 有 16 个 warning，落在 `compact-active.ts` 末尾的那条是文件行数超过 800：该文件在 HEAD 上已有 889 行，本次只加了 3 行。
  - core 全量只跑了一次：361 个测试文件里 323 个通过、38 个失败；6255 个用例里 6133 个通过、91 个失败、31 个跳过，另有 1 个错误（`runtime-memory-drain.test.ts` 提取超时）。失败按错误信息归类是 Windows 路径分隔符、CRLF 夹具、符号链接权限、超时和平台差异，压缩相关的只有上面 9 个基线用例。没有改动前的全量基线（工单禁止 stash、worktree、clone），所以这是按原因归类，不是前后对照，也没有逐个追到根因。
  - 没有处理的检查：根目录 `pnpm fmt:check` 在本机本来就全仓库不过（10_284 个文件里 9_884 个不符），不是必跑项；`node scripts/check-workspace-freshness.mjs` 的 `git fetch` 因网络失败，改用 `--no-fetch` 通过。
  - 留给后续票、本票没有改：规格 3.3 末条举例用的 187_000 / 46_750 与 200K 窗口的基础阈值 166_000 对不上（按 166_000 算预算是 41_500）；`docs/model-request-output-tokens.md` 第 81 行还写着旧 percent override 不改变算法，已经过时，不在本票文件清单内，留给票 09。
- 2026-12-10 票 09 收尾：上面留给票 09 的两处已处理。规格 3.3 末条的举例数字改成 166_000 / 41_500；`docs/model-request-output-tokens.md` 第 81 行改成现行行为并指向规格 3.1。另用 CLI 自带的 oxfmt 重排了本票 5 个文件里新增行的折行（`policy.ts`、`compact-post-reminders.ts` 与 3 个新测试文件），只动空白与折行，重跑 core `tsc --noEmit` 和这 3 个测试文件全部通过。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`。本票的改动随本 Issue 一起提交到本地分支（没有 push）。独立审阅没有对本票提出改动。本机复跑结果见票 09 的 2026-12-11 记录：本票的 3 个新测试文件全部通过。
