# 09: 整体验收与收尾

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 票 02～08 全部完成后做整体验收：跑齐检查，失败按「本次回归、既有失败、环境限制」三类归因；对照产品 Issue 的验收条件逐项核对，把结果写进规格的「实现状态」段；更新各票状态和 `docs/agents/issue-tracker.md` 的索引；补一份桌面端手工核对清单。规格第 10 节（测试矩阵）、第 11 节（实施票）。

**Blocked by:** 票 [02](./02-compaction-policy-overrides.md)、[03](./03-antidrift-summary-prompt.md)、[04](./04-user-requests-block.md)、[05](./05-compact-transcript-archive.md)、[06](./06-shared-schema-and-dispatch.md)、[07](./07-cli-wiring-and-transcript-host.md)、[08](./08-settings-section.md) 全部。

## 前置条件

- 票 02～08 全部完成，改动都在同一分支的工作区里。

## 要做什么

1. 跑齐下面的全部检查。失败按「本次回归、既有失败、环境限制」三类归因，每条给出证据。不把既有失败写成通过。
2. 对照产品 Issue 的验收条件 1～6 逐项核对，把结果写进规格 `apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md` 的「实现状态」段（第 0 节）。核对时顺带处理规格里两处待用户确认的结论（第 9.4 节关闭自动压缩的后果、第 9.6 节 `microcompactEnabled` 的默认值）：到那时还没有确认，就在交付里单列出来。
3. 更新 `docs/issues/antigravity-style-compaction/` 下各票的 `Status`，以及 `docs/agents/issue-tracker.md` 的索引。
4. 补一份桌面端手工核对清单（设置页外观、切换语言、手机 Web 布局、真实长会话里触发一次压缩后轨迹文件与回查指针的内容），标明由人执行。
5. 更新两份文档里为本功能留的指向说明，让它们与最终实现一致：`apps/zcode-cli/docs/design/v2/compact/README.md` 的入口段，`apps/zcode-cli/docs/design/v2/rewind-compact.md` 第 145 行附近关于 50k 总预算的那一句。

## 验收对照（产品 Issue 第 4 节）

- [x] 1 规格先行：规格写明了 transcript 的格式与路径、User Requests 的继承与上限、恢复预算公式、各字段的默认值与优先级。（达成。收尾时改了规格里两处笔误：字段表的「见 8.6」是 9.6；3.3 举例用的基础阈值和预算按 200K 窗口重算成 166_000 和 41_500。）
- [x] 2 零回归：未配置 `contextCompaction` 时，既有压缩与微压缩测试通过，例外已登记。（2026-12-11 用户决定：`compact-policy.test.ts` 1 条，加两个文件里的 15 条断言，共 16 处改动登记在规格第 10 节；另有 9 条既有用例在本机改动前就失败，没有改。见 Comments。）
- [x] 3 轨迹可回查：触发 Full Compact 后会话目录里有被追加的 `transcript.jsonl`；压缩后的摘要消息含准确路径；写入异常时压缩仍成功。（达成。core 30 个、bootstrap 12 个用例。真实模型的长会话没有实测，列在手工核对清单里。）
- [x] 4 多轮防漂移：连续两次以上 Full Compact 后，第 1 轮的用户请求原话仍在区块里；prompt 含 7 段结构与继承要求。（达成。）
- [x] 5 降频与阈值：`autoCompactThreshold = 100_000` 时恢复预算是 25_000；`thresholdPercentOverride`、`thresholdTokensOverride`、`microcompact.thresholdRatio`、`customInstructions`（自动与手动合并）都有正反边界用例。（达成。）
- [ ] 6 仓库检查：`pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed` 与受影响的 Vitest 套件。（部分达成，剩下一项是环境限制。`typecheck`、`lint`、`architecture:check` 通过，2026-12-11 改动后重跑结果相同；受影响的既有套件里与本 Issue 相关的失败只剩 9 条基线用例；`fmt:check` 在本机对干净树就不过，本次没有重跑。见 Comments。）

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/compact-policy.test.ts tests/microcompact.test.ts tests/post-compact-file-restore.test.ts tests/runtime-compact.test.ts tests/token-estimation-regression.test.ts`（既有）
- `pnpm exec vitest run tests/compact-policy-override.test.ts tests/microcompact-threshold-ratio.test.ts tests/post-compact-file-restore-budget.test.ts tests/compact-prompt-antidrift.test.ts tests/compact-user-requests.test.ts tests/compact-transcript-archive.test.ts tests/compact-settings-mapping.test.ts`（本次新增；文件名以各票实际落地的为准）
- `pnpm exec tsc --noEmit`

bootstrap：先在仓库根目录 `pnpm --filter @zcode/core build`，再进 `apps/zcode-cli/packages/bootstrap` 执行 `pnpm exec tsc --noEmit` 和 `pnpm exec vitest run tests/context-compaction-preferences.test.ts`。

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed`。

## 注意

- `pnpm fmt:check` 在这台机器上对未改动的干净树就不过（证据在 `docs/issues/agent-guardrails/` 各票的 Comments）。报告时列出失败文件，逐个说明是不是本次新增或改动的文件。是的话修掉，不是的话如实标注为既有失败。
- 不要为了做基线对比去临时改写工作区里的文件。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 2026-12-10 整体验收完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。
  - **结论**：产品 Issue 的验收条件 1、3、4、5 达成，2、6 没有完全达成。条件 2 卡在三件事上，都要用户先定；条件 6 没过的两项是 `fmt:check`（本机环境）和受影响的既有套件（原因见下面「失败归因」，主体是条件 2 的三类原因）。结论已写进规格第 0 节。
  - **没有发现本次回归**。新增的 292 个单元用例（core 205、bootstrap 87）全部通过；压缩相关的 3 个既有文件里 21 条失败，名单与票 02、票 04 记录的逐条相同；全量比票 05 的记录多 1 条失败，来自两条时好时坏的既有用例之一（见下面「失败归因」）。
  - 实际执行的命令与结果。最后一次改动代码之后跑了一遍，整理折行之后又整体复跑了一遍，两次结果相同：
    - core（`apps/zcode-cli/packages/core`）
      - `pnpm exec tsc --noEmit`：退出码 0。
      - 新增 7 个测试文件：205 个用例全部通过。`compact-policy-override` 43、`microcompact-threshold-ratio` 31、`post-compact-file-restore-budget` 32、`compact-prompt-antidrift` 25、`compact-user-requests` 25、`compact-transcript-archive` 30、`compact-settings-mapping` 19。
      - 票面的 5 个既有文件：154 个用例，135 个通过、19 个失败。
      - 文件名带 `compact` 的 12 个既有测试文件，加 `token-estimation-regression.test.ts`：235 个用例，214 个通过、21 个失败。失败都在 `runtime-compact.test.ts`、`post-compact-file-restore.test.ts`、`compact-preserved-inputs.test.ts` 里；其余 10 个文件通过，其中 `compact-policy.test.ts` 有 1 条用例是经用户确认改过的。
      - 全量 `pnpm exec vitest run tests`：365 个文件里 327 个通过、38 个失败；6354 个用例里 6221 个通过、102 个失败、31 个跳过，另有 1 个未处理错误。
    - bootstrap（`apps/zcode-cli/packages/bootstrap`；之前在仓库根目录跑过 `pnpm --filter @zcode/core build`，退出码 0）
      - `pnpm exec tsc --noEmit`：退出码 0。
      - `pnpm exec vitest run tests/context-compaction-preferences.test.ts tests/compact-transcript-host.test.ts tests/runtime-config.test.ts`：3 个文件 130 个用例全部通过（75、12、43）。
      - `pnpm exec vitest run tests/zcode-protocol.test.ts`（既有；票 07 改过它覆盖的 `server-operations.ts`）：123 个用例，122 个通过、1 个失败。
    - 仓库根目录
      - `pnpm typecheck`：退出码 0。
      - `pnpm lint`：退出码 0，525 个 warning、0 个 error。
      - `pnpm architecture:check --changed`：`architecture: OK`，violations 0、new 0。
      - `pnpm fmt:check`：退出码 1，10_288 个文件里 9_884 个不符。
      - `node scripts/check-workspace-freshness.mjs --no-fetch`：通过，相对 `origin/main` ahead 0 / behind 0。不带 `--no-fetch` 时 `git fetch` 因网络失败（Connection was reset）。
  - **失败归因**
    - 本次回归：没有发现，依据见上。
    - 既有失败，按规格是预期的行为变化，待用户决定：
      - 12 条用例断言压缩后发给模型的请求全文不含压缩前的用户原话。规格第 5、8 节要求 User Requests 区块总是生成、正文原样保留，这些断言必然失败。位置：`runtime-compact.test.ts` 10 条（`:1032`、`:1761`、`:4165`、`:4256`、`:4377`、`:5042`、`:5132`、`:5485`），`compact-preserved-inputs.test.ts:276` 2 条。票 04 核对过旧原话只出现在区块的条目行上，旧的用户消息没有被重放。这些用例没有改，也没有为此加开关。
      - `compact-policy.test.ts` 里有 1 条用例原本断言百分比覆盖被忽略，与规格 3.1 冲突，经用户确认改成了断言新行为（票 02）。
    - 既有失败，与本 Issue 的改动无关。前两条有改动前后的名单或各票的记录为证，后两条的依据只有报错内容和文件状态：
      - 9 条基线用例，票 02 记录过改动前后的名单一致。`runtime-compact.test.ts` 8 条：`re-reads recent files from disk…`、`skips files denied by read rules…`、`cancels compact when a restore read is aborted…`、`persists post-compact read reminders across resume…`（2 条）、`persists approved plan file reference…`、`cleans up earlier persisted compact reminders…`、`preserves the reactive compact recent tail across resume`。`post-compact-file-restore.test.ts` 1 条：`resolves preserved Read paths against the working directory…`。报错集中在压缩后的文件补回、读提醒跨恢复和 plan 文件引用。
      - `runtime-memory-drain.test.ts` 的 `preserves the default bounded drain used by session close`：报 `Memory extraction drain timed out`，全量里那 1 个未处理错误是同一个超时。测试文件和被测的 `project-memory-extraction.ts` 都与 HEAD 一致。票 02、03、04 的全量记录里是同一个错误；票 05 的记录写的是没有未处理错误，与那三次和这次都不一致，以这次实测为准。
      - `zcode-protocol.test.ts` 的 `does not initialize an unavailable configured integrated terminal shell as the effective snapshot`：票 07 点名的环境相关用例，没有修。
      - 其余 33 个失败文件与压缩无关。按报错粗分是 Windows 路径分隔符或盘符差异、CRLF 夹具、符号链接权限（`bash-cmd-readonly-policy` 报 EPERM）、目录名含 Windows 不允许的字符（`subagent-explore-permission-mode` 报 ENOENT）、持久记忆夹具读出来是空的。没有改动前的全量基线（工单禁止为了对比改写工作区），所以这是按报错归类，没有逐条追到根因。
    - 环境限制：
      - `subagent-explore.test.ts` 的 `fails a foreground run after the child runner stays inactive` 是真实计时器的竞态（20ms 的不活跃超时对 160ms 的兜底）。全量里失败，单独跑两轮都通过；票 02 的全量里失败，票 03 的全量里通过（票 03 的记录）。
      - 与票 05 的全量记录对照：文件多 1 个、用例多 19 个，是票 07 的新测试文件，全部通过；失败多 1 个文件、1 个用例和 1 个未处理错误，来自上面两条时好时坏的用例。票 05 没有留失败的文件名单，分不出多的是哪一条。
      - `pnpm fmt:check`：本机 `core.autocrlf=true`，检出的文件是 CRLF，oxfmt 输出 LF，所以干净树就不过。本次改动的 90 个文件逐个核对过：
        - 54 个在 `apps/zcode-cli/` 下，不在根目录检查的范围里。其中本 Issue 的 33 个 ts 文件用 CLI 自带的 oxfmt 核对过（CLI 的 `format:check` 覆盖 `packages/**` 下的 ts）：32 个通过；`server-operations.ts` 有 3 行不符，都不在工作区新增的行里，是 HEAD 上就有的。
        - 其余 36 个在根目录检查的范围内，31 个通过。仍被列出的 5 个：
          - `docs/issues/agent-guardrails/04-settings-ui-acceptance.md`：护栏工单的新文件，不属于本 Issue。
          - `docs/ui/settings-sidebar-layout.md`：本 Issue 的 CC 表格已按 oxfmt 的输出对齐列宽；剩下的差异是护栏票 04 的 AG 表格（第 142～148 行），没有动。
          - `architecture-policy.yaml`：HEAD 上就有整文件的风格差异；本 Issue 新增的条目沿用文件现有的写法。
          - `docs/agents/issue-tracker.md`：只差行尾。文件末尾多出的一个空行 HEAD 上就有，本次去掉了。
          - `docs/model-request-output-tokens.md`：只差行尾，内容与 oxfmt 的输出一致。
      - `git fetch` 因网络失败，见上。
  - **待用户决定**（规格第 0 节也列了）
    1. 上面 12 条既有用例：按规格保留行为并修改断言，还是改区块的行为。
    2. 规格 9.4：关闭自动压缩后，上下文溢出时这一轮直接报错，要手动 `/compact` 才能恢复。
    3. 规格 9.6：`microcompactEnabled` 默认 `false`，与产品 Issue 字段表里的 `true` 不同。
  - **收尾时改动的文件**
    - 规格：第 0 节补「实现状态」和验收结果；第 10 节三行的状态改成实际情况；字段表的「见 8.6」改成 9.6；3.3 举例的数字按 200K 窗口的基础阈值重算。
    - `apps/zcode-cli/docs/design/v2/compact/README.md` 的入口段、`rewind-compact.md` 第 145 行关于 50k 总预算的一句、`docs/model-request-output-tokens.md` 第 81 行，改成与实现一致。
    - `docs/ui/settings-sidebar-layout.md`：本 Issue 的 CC 表格对齐列宽，单元格文字不变。
    - `docs/agents/issue-tracker.md`：索引改成当前状态，去掉文件末尾多出的空行。
    - 票 02～08 各追加一条收尾记录，`Status` 都保持 `in-progress`。
    - 13 个 CLI 文件用 CLI 自带的 oxfmt 重排了新增行的折行，只动空白和折行；逐个核对过去掉空白后的内容不变。重跑结果与上面一致。
  - **桌面端手工核对清单（由人执行，尚未执行）**。`<storage.dir>` 的来源见票 07：环境变量 `ZCODE_STORAGE_DIR`，其次是项目配置、全局配置。

| #   | 核对项                                              | 期望                                                                                                                                                             | 结果 |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| M01 | 设置页外观：浅色与深色主题，宽窗口与窄侧栏          | 「上下文压缩」分组排在护栏分组之后；标签、说明、控件不重叠、不被截断；自定义指令的文本框占满整行                                                                 | 待填 |
| M02 | 切换语言：中文、英文互切，再切到其余 8 种语言之一   | 文案跟着切换，不露出 `settings.contextCompaction` 开头的 key；其余语言整段显示英文                                                                               | 待填 |
| M03 | 手机 Web：用手机浏览器打开设置页，改一个值          | 分组可读、可操作；保存后桌面端显示同一个值                                                                                                                       | 待填 |
| M04 | 数值输入：百分比、固定 Token 数、触发比例、保留条数 | 只在对应的模式下出现；非法值只提示、不写入，被编辑的输入框标成非法；点「恢复默认值」回到默认                                                                     | 待填 |
| M05 | 真实长会话里手动 `/compact` 一次                    | 这一轮继续完成；`<storage.dir>/cli/transcripts/<会话 ID>/transcript.jsonl` 出现，每行是合法 JSON，字段与规格 4.3 一致，真实用户消息所在的行有 `startsTurn: true` | 待填 |
| M06 | 回查指针                                            | 摘要消息里的路径与 M05 的文件一致，轮数与文件里最大的 `turnIndex` 一致，并写明需要早期细节时去读文件、不要凭摘要猜；把路径告诉模型，它能用 `Read` 读到           | 待填 |
| M07 | 同一会话再压缩一次                                  | 文件是追加而不是覆盖，没有重复行；指针里的轮数比上一次大                                                                                                         | 待填 |
| M08 | User Requests 区块                                  | 压缩后让模型复述本会话第一条用户请求，能逐字说出；界面的摘要里不显示 `# User Requests (Chronological)` 区块                                                      | 待填 |
| M09 | 关闭「压缩后归档轨迹」后再压缩                      | 不写文件，摘要消息里没有指针                                                                                                                                     | 待填 |
| M10 | 设置何时生效                                        | 新开的会话按新设置运行；重启应用后设置还在                                                                                                                       | 待填 |
| M11 | 关闭自动压缩（规格 9.4，已确认）                    | 上下文溢出时这一轮直接报错，手动 `/compact` 后恢复                                                                                                               | 待填 |
| M12 | 微压缩的触发比例设成 0.6                            | 微压缩比以前早触发，Full Compact 的次数变少                                                                                                                      | 待填 |
| M13 | 阈值模式换成百分比或固定 Token 数                   | 更早触发自动压缩；切回「按模型窗口」后恢复默认                                                                                                                   | 待填 |
| M14 | 子代理里的压缩（票 07，审阅接受）                 | 子代理的 Full Compact 写进以子会话 ID 命名的轨迹文件                                                                                                             | 待填 |
| M15 | 删除会话                                            | `transcripts/<会话 ID>` 目录还留在盘上（规格没有定要不要清理，待定）                                                                                             | 待填 |
- 2026-12-11 独立审阅通过，用户对三项待决事项做了决定，状态改为 `done`。改动按「护栏」「压缩」两个提交落到本地分支 `feat/antigravity-style-compaction`，没有 push。结论已写回规格第 0 节。
  - **用户决定**：① 保留 User Requests 区块的行为，改既有断言并登记在规格第 10 节；② 规格 9.4（关闭自动压缩后溢出直接报错）接受；③ 规格 9.6（`microcompactEnabled` 默认 `false`）接受。
  - **本次改动**
    - 既有测试的断言：`runtime-compact.test.ts` 13 条、`compact-preserved-inputs.test.ts` 2 条，先剥离区块再断言；新增辅助文件 `tests/compact-test-utils.ts`。原来数的是 12 条，实际 15 条，另外 3 条之前被同一用例里靠前的失败挡住。加上票 02 的 1 条，既有测试共改 16 条断言。
    - 票 08 的修复：两处设置区保存失败时不再留下未捕获的 rejection（压缩设置区 6 处调用、护栏设置区 4 处；护栏那边的记录在 `docs/issues/agent-guardrails/04-settings-ui-acceptance.md`）。规格 7.6 补了「保存失败」的约定。
    - 规格：第 0 节改成审阅结论；实施时定下的细节写回第 2 节、4.1、4.3、4.4、4.7、4.8、第 5.4 节、6.3、7.3、7.6；第 10 节登记既有测试的例外；第 11 节加后续票 10；第 12 节注明提交是用户审阅后的决定。
    - 后续票 [10](./10-manual-compact-truncation-archive-scope.md)：手动 `/compact` 超长截断时被丢的最旧几轮不进摘要、轨迹和区块。只立票，没有改代码。
  - **本机复跑结果**（用 mise 安装的 Node 24.14.0、pnpm 10.33.2）
    - 改断言之前先取了基线：`runtime-compact.test.ts` 98 条里 18 条失败（8 条基线加 10 条区块冲突），`compact-preserved-inputs.test.ts` 8 条里 2 条失败，与上面 2026-12-10 的记录逐条相同。
    - 改后定向复跑：`runtime-compact.test.ts` 90 条通过、8 条失败，失败的就是 8 条基线；`compact-preserved-inputs.test.ts` 8 条全部通过。
    - core 全量 `pnpm exec vitest run tests` 跑了一次：365 个文件里 329 个通过、36 个失败；6354 个用例里 6234 个通过、89 个失败、31 个跳过，另有 1 个未处理错误（`Memory extraction drain timed out`）。与 2026-12-10 的记录对照：失败少 13 个，12 个是改了断言的那一类，1 个是 `subagent-explore.test.ts` 里时好时坏的那条（见上面「环境限制」）；失败文件少 2 个（`compact-preserved-inputs.test.ts` 和 `subagent-explore.test.ts`）。没有新增失败。压缩相关的失败只剩 9 条基线：`runtime-compact.test.ts` 8 条，`post-compact-file-restore.test.ts` 1 条。护栏的测试文件没有失败。
    - 根目录 `pnpm typecheck` 退出码 0；`pnpm lint` 退出码 0，525 个 warning、0 个 error；`pnpm architecture:check --changed` 为 `architecture: OK`（violations 0、new 0）；Hooks 专项扫描（两个设置组件和 `SettingsPage.tsx`）0 条。
  - **没有验证**
    - 两处设置区「保存失败」的修复没有用例，也没有在运行中的界面里复现，只过了类型检查、lint、Hooks 扫描和格式检查。仓库没有 App 业务单测，本机跑不了桌面 E2E。
    - 「9 条基线在改动前就失败」依据的是票 02 的改动前后记录，这次没有回到 HEAD 重取基线。
    - `pnpm fmt:check`、bootstrap 的测试、桌面 E2E、手工核对清单 M01～M15 都没有重跑。
- 2026-12-11 拆成两个提交，并验证了只保留「护栏」提交时的状态。「护栏」提交 `666e237a` 在前，只含护栏的改动；两个功能都改过的 21 个已跟踪文件按行拆开，其中三处两个功能改在同一条 import 或同一行上（`packages/shared/src/protocol.ts` 与 `packages/shared/src/zcode-protocol/index.ts` 的 import、`docs/ui/settings-sidebar-layout.md` 第 62 行），护栏提交里只保留护栏的部分。本票和其余压缩改动在后一个提交里。
  - **只保留护栏提交时的结果**：根目录 `pnpm typecheck` 退出码 0，`pnpm lint` 525 个 warning、0 个 error；CLI 的 contracts、core、bootstrap 三个包 `typecheck` 通过，`lint` 0 个 error；core 的护栏测试 5 个文件 108 条通过，bootstrap 的 `agent-guardrails-preferences.test.ts` 26 条通过，`zcode-protocol.test.ts` 里护栏透传的那 1 条通过。
  - **这一步的局限**：bootstrap 的测试和 typecheck 读的可能是 core 之前构建好的 `dist`，那份 `dist` 带着压缩的改动，没有重新构建后确认；CLI 各包的 `typecheck` 只覆盖 `src`，`tests` 目录不在类型检查范围内。
  - **格式**：本机工作区被 autocrlf 检出成 CRLF，直接跑 `oxfmt --check` 连没改过的文件也会报，所以按提交内容核对：两个提交涉及的 70 个代码文件里，只有 `server-operations.ts` 有一处与 oxfmt 的结果不同，是既有的 `resolveLegacyGoalContinuation` 签名，不是这次改的。全量 `pnpm fmt:check` 没有跑。
  - **工作区**：验证时把压缩的改动 stash 了几分钟再恢复。恢复后 68 个文件与 stash 之前逐字节一致，其中 47 个被 git 重新检出成 CRLF 的文件已按备份还原行尾。
