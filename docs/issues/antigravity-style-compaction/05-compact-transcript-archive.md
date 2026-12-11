# 05: transcript 归档（core 侧与端口声明）

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 每次 Full Compact 持久化之前，把将被压缩的历史条目增量追加到当前会话的轨迹文件 `transcript.jsonl`，并在压缩后的摘要消息里留一条回查指针（路径、已归档轮数、「去读文件，不要凭摘要猜」）。core 只依赖一个可选端口，端口的宿主实现归票 07；写入失败只记一条 warn，压缩照常完成。规格第 4 节，第 9.1 节。

**Blocked by:** None。只依赖规格。与票 02 改的文件有重叠（`compact-active.ts`），同一个工作目录串行进行。

## 前置条件

- 规格已在工作区：路径约定、行格式、截断规则、端口形态都已定稿（规格第 4 节）。
- 本票只做 core 与 contracts 侧：归档逻辑、端口声明、回查指针。端口的宿主实现在票 07。

## 要做什么（规格第 4 节）

1. **端口声明**：新建 `apps/zcode-cli/packages/contracts/src/interfaces/compact-transcript.port.ts`，形态见规格 4.2；经 `runtime/deps.ts` 再导出；`AgentRuntimeDeps`（`runtime/types.ts`）上加可选字段 `compactTranscript?`，`AgentRuntimeInternal`（`runtime/internal.ts`）同步镜像，在 `runtime/agent-runtime.ts` 里赋值。做法与 `artifactStore` 一致。
2. **归档模块**：新建 `apps/zcode-cli/packages/core/src/runtime/helpers/compact-transcript-archive.ts`。
   - 时机：在 `persistCompactSummary`（`runtime/methods/compact-active.ts:718`）之前，也在摘要消息构建（同文件第 656 行）之前。范围是 `entriesToSummarize`。
   - 行格式、`role` 的判定、截断预览、落盘路径怎么附带：规格 4.3、4.4。
   - 轮次：真实用户消息所在的记录带 `startsTurn: true`；已归档轮数取端口返回的 `archivedTurnCount`。
3. **开关**：`compact.archiveTranscript === false` 时跳过（字段由票 02 声明）。端口缺席时同样跳过，不报错。
4. **失败降级**：端口抛错或返回的 Promise 被拒绝时，只记一条 warn 日志（`compact.transcript.archive_failed`），压缩主流程照常完成，摘要消息里不带指针。不重试，不抛给用户。
5. **回查指针**：把 `buildCompactSummaryMessage`（`apps/zcode-cli/packages/core/src/compact/prompt.ts:174`）现有的 `transcriptPath` 选项改成 `transcript?: { path: string; archivedTurnCount: number }`，输出规格 4.8 的那段文字。
6. Microcompact 不归档。

## 文件清单

源文件 8 个：

- 端口接线 5 个，每个一两行：新 `apps/zcode-cli/packages/contracts/src/interfaces/compact-transcript.port.ts`、`core/src/runtime/deps.ts`、`core/src/runtime/types.ts`、`core/src/runtime/internal.ts`、`core/src/runtime/agent-runtime.ts`。
- 归档逻辑 3 个：新 `core/src/runtime/helpers/compact-transcript-archive.ts`、`core/src/runtime/methods/compact-active.ts`、`core/src/compact/prompt.ts`。

新测试 1 个：`apps/zcode-cli/packages/core/tests/compact-transcript-archive.test.ts`（用假端口；行格式用临时目录验证）。

## 非范围

- 不做端口的宿主实现（票 07）。
- 不改 OpenAI Responses 远端 `/compact` 协议，不改会话表结构。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 触发 Full Compact 后，轨迹文件被追加写入，包含被压缩轮次的 user、assistant、tool 摘要；字段齐全，每行是合法 JSON。
- [x] 第二次压缩是追加，不覆盖第一次的内容；「已归档轮次数」随之增长。
- [x] 超长 tool result 被截断成预览，并带落盘路径。
- [x] 写入抛错时压缩仍然成功完成；端口缺席时同样不报错；`archiveTranscript` 为 `false` 时不归档。
- [x] 压缩后的摘要消息里有准确的轨迹文件路径和轮次数。
- [x] Microcompact 不写轨迹。
- [x] 既有压缩测试通过，例外已登记。既有测试的改动只有票 04 记录的那 15 条断言（2026-12-11 用户决定），登记在规格第 10 节；本票没有改任何既有测试。
- [x] core `pnpm exec tsc --noEmit` 通过；根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/runtime-compact.test.ts tests/post-compact-file-restore.test.ts tests/compact-persistence-selection.test.ts`（既有，必须零修改通过）
- `pnpm exec vitest run tests/compact-transcript-archive.test.ts`（新增）
- `pnpm exec tsc --noEmit`

contracts 包有改动，按它 `package.json` 里现有的方式跑一遍类型检查。

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_05_transcript.md`）有三处按规格对齐：
  - **回查指针的落点不同。** 原票写在 `compact-post-reminders.ts` 里注入一条附件。定稿后改为放进摘要消息本身，复用 `buildCompactSummaryMessage` 里已有、但一直没有调用方的 `transcriptPath` 选项。理由在规格 4.8：不需要新增附件来源和排序规则，摘要消息本来就随摘要持久化、冷恢复读回相同的字节。这一条改变了产品 Issue 2.1 第 2 点写的落点，审阅时请留意。
  - 原票把端口声明放在「`runtime/deps.ts` 或 `runtime/types.ts`」。规格定为 contracts 里的端口文件加四处接线，所以源文件从 4 个变成 8 个，其中 5 个是一两行的接线。如果审阅认为应该拆开，可以把端口接线单独成票。
  - 新增了轮次怎么数、持久化失败后怎么去重（规格 4.6）。原票要求「已归档轮次数随之增长」，但归档排在持久化之前，持久化失败后重新归档会让轮数多算，规格用尾部重叠去重解决。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单和票 02、03、04 的未提交改动原样保留，本票没有碰。
  - **待审阅定夺：`transcriptPath` 没有按规格 4.8 改名，而是新增了 `transcript`。** 规格 4.8 写「把它改成 `transcript?: { path; archivedTurnCount }`」，并说 `transcriptPath` 没有任何调用方。生产代码里确实没有，但既有用例 `runtime-compact.test.ts:462-470`（"formats compact summaries and continuation messages…"）传了 `transcriptPath: "/tmp/session.jsonl"` 并断言旧文案。工单规定不改既有测试，按规格改名会让这个用例失败。现在 `transcriptPath` 原样保留，新增的 `transcript` 输出规格 4.8 的文字。若审阅认为应按规格替换，需要删掉旧分支并改那一处既有断言。
  - 改动文件：票面的 8 个源文件，另有 2 个一行导出、1 条架构例外和 1 个新测试文件。
    - `contracts/src/interfaces/compact-transcript.port.ts`（新）：`CompactTranscriptRecord` 与 `CompactTranscriptPort`，形态即规格 4.2。
    - `contracts/src/interfaces/index.ts`、`contracts/src/index.ts`：各加一行导出，不在票面清单里。core 经 `@zcode/contracts` 的根入口取类型，这两行不加就取不到。
    - `core/src/runtime/deps.ts`、`types.ts`、`internal.ts`、`agent-runtime.ts`：`deps.ts` 再导出两个类型；`AgentRuntimeDeps` 与 `AgentRuntimeInternal` 各加可选字段 `compactTranscript`；构造函数里赋值。做法同 `artifactStore`。
    - `core/src/runtime/helpers/compact-transcript-archive.ts`（新）：`buildCompactTranscriptRecords` 是纯函数，把一批 runtime 条目转成记录；`archiveCompactTranscript` 判断开关与端口、调用端口并降级。
    - `core/src/runtime/methods/compact-active.ts`：加 1 行导入；摘要成功、最后一次取消检查之后，在 `persistCompactSummary` 与摘要消息构建之前调用归档。手动、自动、溢出恢复三条路径共用这一处。
    - `core/src/compact/prompt.ts`：`buildCompactSummaryMessage` 增加可选入参 `transcript`，指针排在摘要正文之后、续写说明之前。不传时输出与改动前逐字节相同。
    - `architecture-policy.yaml`：两个新源文件落在未受管模块 `zcode-cli`，`pnpm architecture:check --changed` 报 2 条 `unmanaged-new-file`。按票 04 的做法登记了一条例外（`compact-transcript-archive-unmanaged-new-file`），没有接管整个模块。
    - `core/tests/compact-transcript-archive.test.ts`（新）：见下面的测试统计。
  - 规格没有逐条写明、实施时定的几处，请审阅时确认：
    - 带落盘提示的工具结果被截断时，正文只占「2000 − 提示长度」个字符，提示完整保留在预览末尾；标记里的数字写实际保留的原文字符数（规格只写了换成 2000）。
    - `message.role === "system"` 的消息条目按 `system` 记录并截断。这种条目属于会话前缀，正常不进 `entriesToSummarize`。
    - 用户消息只去掉 `<system-reminder>` 块，其余原样：不 trim，不统一换行，去掉后只剩空白也照常写出。规格 4.4 只说了去块。
    - 降级范围比规格 4.7 写的宽一格：生成记录与调用端口在同一个 `try` 里。生成记录时抛错（例如工具入参无法序列化）同样只记一条 warn，压缩照常完成，此时 `recordCount` 为 0。
    - 条目的 `time` 不是可用数字（NaN、Infinity）时按「没有 time」处理，用本次归档时间。
    - 整批没有可归档的记录（只有附件条目）时不调用端口，摘要消息不带指针。
    - 端口的返回值不额外校验，规格 4.7 只列了抛错与 reject。
    - 工具入参没有入参时 `input` 为空串；`JSON.stringify` 抛错时退回 `String()`。
  - 范围内没有做、需要后面定或归后面票的：
    - 子代理运行时没有继承端口。`runtime/methods/subagent.ts` 构造子运行时 deps 的地方没有传 `compactTranscript`，子代理的 Full Compact 不归档。是否继承归票 07。
    - 规格 4.4 只点名了 `resultBudget` 的落盘提示。artifact 策略的 `<persisted-output>` 信封（`Full output saved to: <path>`）不解析 `artifactPath`；路径在正文开头，截断预览里仍然看得到，只是没有单独成字段。
    - 票 04 记录过的同一个缺口：手动压缩的摘要请求超长时会走截断兜底，被丢掉的最旧几轮不在 `entriesToSummarize` 里，既不进摘要也不进轨迹。
  - 新增测试 `tests/compact-transcript-archive.test.ts` 共 30 个用例，全部通过：记录生成 7 个，截断 8 个，降级 2 个，摘要消息指针 3 个，Runtime 10 个。Runtime 的 10 个覆盖工具轮次落盘与指针持久化、第二次压缩追加且轮数增长、超长工具结果、端口抛错与 reject、端口缺席、开关关闭、没有可压缩历史、Microcompact、两个 Runtime 共用一个端口时各写各的文件。端口是测试里的假宿主，在临时目录里按会话写 JSONL。
  - 既有测试一个都没改。票面三个文件零修改重跑：109 个用例，90 个通过、19 个失败，与改动前在本机取的基线逐条相同，没有新增，也没有消失。
    - 19 个里有 10 个是票 04 记录的「与规格第 5、8 节冲突、待用户定夺」那一种（断言压缩后的请求全文不含压缩前的用户原话），都在 `runtime-compact.test.ts`。
    - 其余 9 个改动前就失败，没有逐条定因：`post-compact-file-restore.test.ts` 1 个，`runtime-compact.test.ts` 8 个，集中在压缩后的文件补回、读提醒跨恢复、plan 文件引用。
    - 验收第 7 条的前半（既有压缩测试零修改通过）因此没有达成，与本票无关。
  - 票 04 的 `compact-user-requests.test.ts` 25 个用例全过。本票改了同一个 `buildCompactSummaryMessage`。
  - core 全量（`pnpm exec vitest run tests`）：364 个测试文件里 327 个通过、37 个失败；6335 个用例里 6203 个通过、101 个失败、31 个跳过，没有未处理错误。和票 04 记录的全量（363 个文件，326 过 37 败；6305 个用例，6173 过 101 败 31 跳过）对照：多出的 1 个文件、30 个用例就是本票的新测试，失败数不变。其余 34 个失败文件没有名单级基线，只对了数量；`runtime-tool-loop.test.ts` 11 个、`subagent-explore-permission-mode.test.ts` 3 个与票 04 记录的相同。
  - 静态检查全部退出码 0：contracts `pnpm build` 与 `pnpm typecheck`；core `pnpm exec tsc --noEmit`；根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error，都在 `packages/*`，本票没动）、`pnpm architecture:check --changed`（登记例外后 violations 0）；`apps/zcode-cli` 的 `pnpm lint`（0 个 error、89 个 warning）。只对本票改动的文件跑 oxlint：0 个 error，warning 是 `compact-active.ts`（829 行）与 `agent-runtime.ts`（863 行）超过 800 行，两个文件在本票之前就已超线，本票分别加了 11 行、3 行。
  - 新测试文件不在 `tsc` 范围内（core 的 `tsconfig.json` 只含 `src`）。按票 04 的做法用 core 的编译选项单独检查：新文件 0 个错误，其余 10 个在共享夹具 `test-runtime-model.ts`、`test-agent-runtime.ts`、`runtime-output-token-continuation-test-helpers.ts` 里，是既有的。
  - `oxfmt --check` 在没改过的文件上也报（`subagent.port.ts`、`tool-artifact-store.port.ts`），是仓库里的既有漂移，没有当作门禁。三个新文件用 oxfmt 规整过，`--check` 通过；其余改动过的文件没有整体格式化，以免混入别的票的改动。
  - 尚未验证：
    - 没有接真实宿主或真实模型跑过。端口是测试里的假宿主，摘要请求是夹具。
    - 只用手动触发验证了归档。自动与溢出恢复路径共用同一处调用，没有单独写用例。
    - 超长工具结果的落盘提示是在测试里按 `result-serialization.ts` 的格式手工构造的，没有经过真实的执行器截断。
    - 冷恢复后摘要消息里的指针读回没有单独测，只验证了指针随摘要消息的文本 part 一起持久化。
    - bootstrap、desktop 的测试没有跑。
- 2026-12-10 票 09 收尾：本票的 3 个新文件在 CLI 自带的 oxfmt 下没有差异，文件没有改。`transcriptPath` 没有按规格 4.8 改名这一项仍待审阅定夺。本票记录的「bootstrap 的测试没有跑」已由票 07 补上，宿主实现的 12 个用例在 `compact-transcript-host.test.ts`。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。`transcriptPath` 没有按规格 4.8 改名这一项，审阅接受实施的做法，规格 4.8 已按实施改写；「规格没有逐条写明」的几处细节已写回规格 4.4、4.7；4.3 的 `turnIndex` 说明改得不再有歧义。手动压缩超长截断的归档范围已立后续票 [10](./10-manual-compact-truncation-archive-scope.md)。本票没有改代码。
