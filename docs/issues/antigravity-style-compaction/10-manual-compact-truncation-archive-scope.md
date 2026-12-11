# 10: 手动 /compact 超长截断时的归档范围

Status: ready-for-agent

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 手动 `/compact` 的摘要请求超长时会走截断兜底，把最旧的若干轮从摘要请求里丢掉。这些轮次压缩后同样移出历史，却不在轨迹归档和 User Requests 区块的取数范围里，之后没有任何地方能回查。本票先在规格里定下这段历史的去向，再让轨迹归档和 User Requests 区块覆盖它。摘要请求本身仍然截断，不改。

**Blocked by:** None。依赖的是已经落地的归档（票 05、07）和 User Requests 区块（票 04），都在本地分支上。

## 背景（2026-12-11 独立审阅发现，票 04 的 Comments 先记过）

- 位置：`apps/zcode-cli/packages/core/src/runtime/methods/compact-active.ts` 的 `truncateEntriesAfterPromptTooLong`（`:330`）。它只在 `canUseCompactSummaryTruncationFallback(trigger)` 放行时生效，也就是手动触发；自动与溢出恢复不走它（`:881`）。
- 行为：摘要请求报 prompt too long 时，先按 `selectCompactEntriesAfterPromptTooLong` 重新选取；还是超长，就由 `truncateCompactSummaryRequestEntriesAfterPromptTooLong`（`runtime/helpers/compact-selection.ts:169`）丢掉最旧的若干轮，再更新 `entriesForSummary` 和 `entriesToSummarize`（`:344–345`）。
- 后果：归档（`:668`）和 User Requests 区块（`:681`）都取更新后的 `entriesToSummarize`，被丢掉的最旧几轮不在其中。压缩后的历史由摘要加保留段组成（`runtime/helpers/compact.ts:75` 的 `buildPostCompactRuntimeEntries`），这几轮整个移出历史。结果是它们不进摘要（模型没有看到）、不进轨迹、不进区块，摘要消息里的轨迹指针也不包含它们。
- 行号是 2026-12-11 工作区的行号，开工时复核。

## 前置条件

- 票 04、05、07 已提交。规格 4.5 已把这个缺口记为「已知缺口」。
- 按仓库约定先改规格，再改代码。规格 4.5 和第 5.1 节现在写的是归档和区块取 `entriesToSummarize`，改之前要先定规则。

## 要做的事

1. **先定规格**（`antigravity-style-compaction.md` 的 4.5、第 5.1 节，必要时 4.6）。建议的规则：
   - 截断兜底生效时，轨迹归档和 User Requests 区块按**截断前**的 `entriesForSummary` 取数，也就是本次压缩实际移出历史的全部条目。这几轮反正要离开历史，原话和轨迹是之后唯一能回查的来源。
   - 摘要请求保持截断，不变。模型没有看到这几轮，摘要正文不会覆盖它们；摘要消息里可以加一句说明最旧几轮没有进摘要、只在轨迹里。
   - 边界里的 `summarizedMessageCount` 怎么计要定下来：保持「实际送进摘要请求的条数」，还是改成移出历史的条数。现在它与归档范围同口径，改了之后两者会不同，规格 4.5 的相应表述要跟着改。
2. **改代码**：`compact-active.ts` 里把截断前的选择留一份，传给 `archiveCompactTranscript` 和 `buildCompactUserRequestsBlock`。归档仍然排在持久化之前（4.5 的顺序不变），宿主的尾部重叠去重照常生效（4.6）。
3. **补测试**：`compact-transcript-archive.test.ts` 和 `compact-user-requests.test.ts` 各加用例。构造一次手动压缩，让摘要请求先报 prompt too long、走一次截断，断言：
   - 轨迹文件里有被截断掉的那几轮，`archivedTurnCount` 与之相符；
   - 区块里有那几轮的用户请求；
   - 摘要请求本身确实不含那几轮（截断兜底仍然生效）；
   - 同一批历史，不超长与超长两种情况下轨迹覆盖的范围相同（对照用例）。

## 文件清单

规格 1 个：`apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md`。源文件预计 1 个：`runtime/methods/compact-active.ts`。测试 2 个：`compact-transcript-archive.test.ts`、`compact-user-requests.test.ts`。如果宿主侧（`compact-transcript-store.ts`）需要跟着改、源文件超过 3 个，就拆票。

## 非范围

- 不改截断兜底本身的触发条件和重试上限。
- 不改自动压缩与溢出恢复的条目选取。
- 不处理工作流的子运行体没有归档端口、删除会话不清理 `transcripts` 目录（规格第 0 节的「已知缺口」，没有立票）。

## Acceptance criteria

- [ ] 规格先更新：4.5 和第 5.1 节写明截断兜底生效时归档与区块的取数范围，`summarizedMessageCount` 的口径有明确结论。
- [ ] 手动 `/compact` 走过截断兜底后，被丢掉的最旧几轮在轨迹文件里，其中的真实用户请求在 User Requests 区块里。
- [ ] 摘要请求仍然是截断后的；自动与溢出恢复路径的既有用例不变。
- [ ] 新增用例里有对照：同一批历史，不超长与超长两种情况下轨迹覆盖的范围相同。
- [ ] core `pnpm exec tsc --noEmit`、根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/compact-transcript-archive.test.ts tests/compact-user-requests.test.ts tests/runtime-compact.test.ts`
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-11 由独立审阅的发现立票（GLM-5.4 对压缩分支的二次复核）。用户决定本次只立票、不改代码；票 02～09 的提交里不包含这项改动。
- 「要做的事」第 1 条的建议规则是立票时写的方案，没有经过用户逐条确认，动手前先和用户对齐规格。
