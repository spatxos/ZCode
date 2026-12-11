# 04: 程序化保留 User Requests 区块

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 每次 Full Compact 时由代码直接生成 `# User Requests (Chronological)` 区块，拼在摘要正文之前。区块列出被压缩历史里的真实用户消息，并继承上一次压缩的列表；不经过模型转述，防止早期用户指令被改掉或漏掉。规格第 5 节，第 9.3 节。

**Blocked by:** 票 [03](./03-antidrift-summary-prompt.md)（区块拼在七段式摘要前面）。

## 前置条件

- 规格已在工作区：哪些消息算「真实用户请求」、去重与保序规则、条数与总长度上限、继承的载体，都在规格第 5 节。
- 票 03 已完成：七段式模板已落地。

## 要做什么（规格第 5 节）

1. 新增纯函数模块 `apps/zcode-cli/packages/core/src/compact/user-requests.ts`，经 `compact/index.ts` 导出。输入是被压缩的历史条目，输出是区块文本；没有内容时返回空。规则以规格为准：
   - 来源：本次 `entriesToSummarize` 里的真实用户消息（`message.role === "user"` 且 `metadata.source === "real_user"`），加上从上一条摘要消息正文里解析出的同名区块。
   - 去重、保序：继承的在前、新增的在后；正文相同的合并成一条，位置取最后一次出现的地方。
   - 上限：单条 500 token，最多 20 条，总量 2_000 token；超限从最旧的一条开始丢，最新的一条总是保留。
   - 格式：规格 5.3。渲染与解析对称，因为下一次压缩要从摘要正文里把它解析回来。
2. `buildCompactSummaryMessage`（`apps/zcode-cli/packages/core/src/compact/prompt.ts:174`）增加一个可选入参接收区块，位置在开场说明之后、摘要正文之前。不传时输出必须与改动前逐字节相同：`runtime-compact.test.ts:414–423` 钉住了 `covers the earlier portion of the conversation.\n\n${formatted}` 这段相邻关系。
3. 调用点在 `apps/zcode-cli/packages/core/src/runtime/methods/compact-active.ts:656`。区块只进模型可见的摘要消息正文，不进 UI 展示用的摘要正文。
4. 开工时核对一件事并把结论记进 Comments：冷恢复之后，真实用户消息的 `metadata.source` 是否仍是 `real_user`（看 `agent/session-history-hydrator.ts`）。如果不是，上一条摘要之后、冷恢复之前的用户请求会漏掉；先把结论报给用户，再决定怎么处理。

## 文件清单

源文件 3～4 个：新 `compact/user-requests.ts`、`compact/index.ts`、`compact/prompt.ts`、`runtime/methods/compact-active.ts`。

新测试 1 个：`tests/compact-user-requests.test.ts`。

## 非范围

- 不改 `BASE_COMPACT_PROMPT` 的七段结构（票 03）。
- 不改 `CompactBoundaryPayload` 等持久化结构，不改会话表结构与冷恢复边界协议。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 连续模拟两次以上 Full Compact 后，第 1 轮的真实用户请求原话仍完整留在区块里。
- [x] 超过 20 条时只留最近 20 条；重复的请求去重；没有用户消息时不输出空区块；总量上限生效。
- [x] 区块位于摘要正文之前（`<summary>` 之前）。
- [x] 既有压缩测试通过，例外已登记。2026-12-11 用户决定保留规格行为并改断言：本票涉及的两个文件共改了 15 条断言（`runtime-compact.test.ts` 13 条、`compact-preserved-inputs.test.ts` 2 条），先剥离 User Requests 区块再断言，登记在规格第 10 节。改后 `compact-preserved-inputs.test.ts` 全部通过，`runtime-compact.test.ts` 只剩改动前就失败的 8 条基线用例。
- [x] core `pnpm exec tsc --noEmit` 通过；根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/runtime-compact.test.ts tests/compact-persistence-selection.test.ts tests/compact-preserved-inputs.test.ts`（既有，必须零修改通过）
- `pnpm exec vitest run tests/compact-user-requests.test.ts`（新增）
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_04_user_requests.md`）有两处按规格补充：
  - 原票没有给出区块的具体格式。规格 5.3 定了渲染与解析规则，因为继承靠的就是从摘要正文里解析回来。
  - 新增第 4 条核对项。定稿时只确认了上一条压缩摘要（`legacy_synthetic`）会被冷恢复读回，没有确认真实用户消息的 `source` 在冷恢复后是否保留。
- 2026-12-10 开工时核对第 4 条：冷恢复之后，真实用户消息的 `metadata.source` 仍是 `real_user`。`agent/session-history-hydrator.ts` 里，`metadataFromUserParts` 对带非合成文本的 user 消息返回 `realUserRuntimeMetadata()`；上一条摘要的文本 part 是合成文本，按 `legacySyntheticRuntimeMetadata()` 读回，正文原样。冷恢复之后、上一次压缩之前的用户请求不会漏，继承不需要额外处理，冷恢复边界协议不用动。`compact-user-requests.test.ts` 里在两次 Full Compact 之间夹一次冷恢复的用例实测过。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单和票 02、03 的未提交改动原样保留，本票没有碰。
  - 改动文件：源文件 4 个，新测试 1 个，另有 `architecture-policy.yaml` 一条例外（在文件清单之外，原因见下）。
    - `compact/user-requests.ts`（新）：纯函数 `buildCompactUserRequestsBlock(entries)`，输入是被压缩的历史条目，输出区块文本，没有内容时返回空串。来源判定、继承解析、去重保序、单条与总量上限都在这里。
    - `compact/index.ts`、`runtime/deps.ts`：各加一行导出，`compact-active.ts` 经 `deps.ts` 导入。
    - `compact/prompt.ts`：`buildCompactSummaryMessage` 增加可选入参 `userRequests`，排在开场说明之后、摘要正文之前。不传时输出与改动前逐字节相同。
    - `runtime/methods/compact-active.ts`：构建摘要消息处传 `userRequests: buildCompactUserRequestsBlock(entriesToSummarize)`。手动、自动、溢出恢复三条路径共用这一处，本票净增 4 行。
    - `architecture-policy.yaml`：新文件落在未受管模块 `zcode-cli`，`pnpm architecture:check --changed` 报 `unmanaged-new-file`。按仓库对 core 新文件的既有做法登记了一条例外（`compact-user-requests-unmanaged-new-file`），没有用 `architecture:adopt` 接管整个模块。
  - 继承载体：从上一条摘要消息的正文里解析同名区块，不新增持久化字段。上一条摘要按规格 5.2 的三个条件认定；区块只存在于模型可见的摘要消息正文（摘要记录的文本 part），UI 展示用的 `persistedSummary` 里没有。
  - 规格没有逐条写明、实施时定的三处，请审阅时确认：
    - 「取文本部分」只取 `type === "text"` 的块。图片和附件的占位符不是用户说过的话，只有图片或附件的消息因此为空、不收。
    - 单条 500 token 的上限把 `…[truncated]` 标记算在内（正文预算 496），继承回来的已截断条目不会再截一次。
    - 总量按各条正文估算 token 之和计，不含编号和缩进。
  - 新增测试 `tests/compact-user-requests.test.ts` 共 25 个用例，全部通过：来源 4 个，继承 6 个，上限 8 个，位置 2 个，Runtime 5 个（含连续三次 Full Compact、两次压缩之间夹冷恢复、两个 Runtime 互不串）。
  - 既有测试一个都没改。票面三个文件零修改重跑：107 个用例，87 个通过、20 个失败；改动前的基线是 8 个失败。
  - **待用户定夺：12 个既有用例与规格冲突，验收第 4 条没有达成。** 这 12 个用例都用 `expect(<压缩后发给模型的请求全文>).not.toContain(<压缩前的用户原话>)` 断言旧历史没有被重放。规格第 5、8 节要求区块总是生成、正文原样保留，被摘要的用户原话因此会出现在摘要消息的区块里，这些断言必然失败。核对过每个失败的完整请求文本：旧原话只出现一次，都在区块的条目行上，旧的用户消息没有被重放，这些用例保护的性质仍然成立。
    - 位置：`compact-preserved-inputs.test.ts:276`（2 个用例）；`runtime-compact.test.ts` 的 `:1032`、`:1761`、`:4165`（3 个用例共用）、`:4256`、`:4377`、`:5042`、`:5132`、`:5485`（共 10 个用例）。
    - 工单规定「不修改任何既有测试」，与「既有压缩测试零修改通过」在这里不能同时满足。没有改既有测试，也没有为此加开关或兜底。
    - 建议：按规格保留行为，给这 9 处断言开例外，断言前先去掉请求全文里的区块（或改成断言旧原话只出现在区块里），并在规格第 10 节的测试矩阵里注明这两个文件不再「零修改」。
  - 另一处规格没有覆盖的缺口，本票没有改：手动 `/compact` 的摘要请求超长时会走截断兜底（`compact-active.ts` 的 `truncateEntriesAfterPromptTooLong`），把最旧的若干轮从摘要请求里丢掉。这些轮次不在保留段里，压缩后整个移出历史（`runtime/helpers/compact.ts` 的 `buildPostCompactRuntimeEntries`）。区块按规格 5.1 取最终的 `entriesToSummarize`，所以这些轮次里的用户请求既不进摘要也不进区块。要不要让区块按重试前的选择取数，需要先定规格。
  - 其他既有测试：改动前记录的 17 个文件（366 个用例）失败 9 → 21，新增的就是上面 12 个，没有消失的。另外 23 个会走到 Full Compact 入点的测试文件没有基线，跑完有 14 个失败（`runtime-tool-loop.test.ts` 11 个、`subagent-explore-permission-mode.test.ts` 3 个；报错是 Windows 路径分隔符、带非法字符的目录名、超时，另有几条 Bash cwd 与 ApplyPatch 回退的断言）。临时关掉区块入参重跑这两个文件，失败名单逐条相同，与本票无关。
  - core 全量（`pnpm exec vitest run tests`）：363 个测试文件里 326 个通过、37 个失败；6305 个用例里 6173 个通过、101 个失败、31 个跳过，另有 1 个未处理错误（`Memory extraction drain timed out`，与票 03 那次相同）。和票 03 的全量（362 个文件、89 个失败）对照：新增失败 12 个，就是上面那 12 个；消失 0 个。
  - 静态检查全部退出码 0：core `pnpm exec tsc --noEmit`，根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error）、`pnpm architecture:check --changed`（violations 0，登记例外之后）。只对本票文件跑 core 的 oxlint：0 个 error，1 个 warning 是 `compact-active.ts` 超过 800 行，HEAD 上就有。
  - 实施中修过两处：`user-requests.ts` 有一处没有排除附件条目就访问 `entry.message`，core `tsc` 报出来后改成直接返回摘要正文；新测试文件有一处把 `string` 传给 `SessionId` 参数。测试文件不在必跑的类型检查里（core 的 `tsconfig.json` 只包含 `src`），后一处是用 core 的编译选项单独检查新文件时发现的。用同样的选项检查，其余报错都在共享夹具 `tests/test-agent-runtime.ts`、`tests/test-runtime-model.ts`、`tests/runtime-output-token-continuation-test-helpers.ts` 里，是既有的。
  - 尚未验证：没有接真实模型跑过（摘要请求都是夹具）；bootstrap 和 desktop 的测试没有跑；界面展示没有看。
- 2026-12-10 票 09 收尾：12 个既有用例与规格第 5、8 节冲突这一项仍待用户定夺，没有改既有测试，也没有加开关。票 09 复跑 `runtime-compact.test.ts`，失败仍是 18 个，其中 10 个是这一类，8 个是改动前就失败的基线。用 CLI 自带的 oxfmt 重排了 `user-requests.ts` 和 `compact-user-requests.test.ts` 的折行，只动空白与折行，25 个用例重跑通过。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。
  - **12 条既有用例与规格冲突：用户决定保留规格行为、改断言。** 新增 `tests/compact-test-utils.ts`，导出 `withoutUserRequests(text)`，按 `user-requests.ts` 的解析规则去掉请求全文里的区块；断言改成 `expect(withoutUserRequests(<请求全文>)).not.toContain(<旧原话>)`。区块之外旧的用户消息仍然不能出现，这些用例保护的性质没有变。登记为规格第 10 节的例外。
  - 实际改了 15 条，不是 12 条。改完第一处失败的断言后，同一个用例里排在它后面的 3 处同类断言才报出来：`old detail that must not replay verbatim`、`oldest auto ptl setup`、`first reactive compact setup`，都在 `runtime-compact.test.ts`。合计 12 处断言：`runtime-compact.test.ts` 11 处（13 个用例，其中 1 处被 3 个用例共用），`compact-preserved-inputs.test.ts` 1 处（2 个用例）。
  - 改后在本机复跑（用 mise 安装的 Node 24.14.0）：`compact-preserved-inputs.test.ts` 8 条全部通过；`runtime-compact.test.ts` 98 条里 90 条通过、8 条失败，失败的与改动前记录的 8 条基线逐条相同。
  - 上面记的「手动 `/compact` 超长截断」缺口已立后续票 [10](./10-manual-compact-truncation-archive-scope.md)。本次提交没有改这部分代码。
