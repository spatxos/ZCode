# 03: 防漂移摘要模板与自定义保留指令

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 把 `BASE_COMPACT_PROMPT` 的 `<summary>` 换成七段式结构，写进「继承前次摘要」与「不粘贴源码」两条指示；并让设置里配置的自定义保留指令进入自动压缩路径，与手动 `/compact <text>` 的指令按序合并。解析契约不变，既有测试零修改通过。规格第 6 节，第 9.5 节。

**Blocked by:** 票 [02](./02-compaction-policy-overrides.md)（`AutoCompactPolicyConfig.customInstructions` 字段由它声明）。

## 前置条件

- 规格已在工作区，七段的标题、各段内容和完整的规范文本在第 6.2、6.3 节。
- 票 02 已完成：`customInstructions` 字段已声明。

## 要做什么（规格第 6 节）

1. **升级 `BASE_COMPACT_PROMPT`**（`apps/zcode-cli/packages/core/src/compact/prompt.ts:14`）：按规格 6.3 的规范文本落地，可以在不改变语义的前提下微调措辞。七个段是：
   1. Task Overview（当前核心目标与完成标准）
   2. Progress（已提交的 commit 与摘要，未提交改动）
   3. Key Findings & Verified Interfaces（已核实的文件路径、接口或方法签名、关键约束与同源规则）
   4. Errors & Fixes（遇到的报错、根因、已验证的修复）
   5. Active Context（活跃文件清单、当前分支、需要保留的工作区未提交脏文件）
   6. Next Steps（紧接当前任务的下一步）
   7. Commitments & Hard Constraints（用户明确要求或禁止的事项、部署边界、验证标准）
2. **保持解析契约不变**：`<analysis>` 加 `<summary>` 的外层结构照旧；`selectCompactSummaryText`（第 125 行）、`hasCompactSummaryBlock`（第 144 行）、`formatCompactSummary`（第 149 行）不改；前言、结尾段和 `buildCompactPrompt` 的拼接方式不改。
3. **保住既有测试钉住的片段**：规格 6.4 列了 `runtime-compact.test.ts:373–404` 断言的片段和它们在新模板里的位置。其中用户消息归属说明那段后面必须紧跟 `7. Pending Tasks:`，所以它和 `Pending Tasks`、`Current Work`、`Optional Next Step` 都留在分析部分的检查清单里（第 5～8 条），不在 `<summary>` 的七个段里。分析清单的条目数和顺序是规范的一部分。
4. **自定义指令接入**：
   - 合并点在 `apps/zcode-cli/packages/core/src/runtime/methods/compact-active.ts:301`。配置的指令是 `config.compact.customInstructions`，手动的指令经 `runtime/methods/compact.ts:43` 和 `:82` 传进来。
   - 合并用纯函数 `mergeCompactInstructions(configured, manual)`（放在 `compact/prompt.ts`）：配置的在前、手动的在后，中间空一行；两者都为空时不产生指令区块。
   - 手动入口已经查清（规格 6.5）：`runtime/helpers/commands.ts` 的 `parseCompactCommand` → `turn.ts:179` → `turn.ts:442–459` → `compact.ts:40`。不需要改入口文件。
   - 边界里的 `customInstructions` 是布尔值：合并后的指令非空即为 `true`。
5. `customInstructions` 的值由票 07 从设置填充。本票只管 core 的读取与合并。

## 文件清单

源文件 2 个：`compact/prompt.ts`、`runtime/methods/compact-active.ts`。`runtime/methods/compact.ts` 只在需要传参时才改。

新测试 1 个：`tests/compact-prompt-antidrift.test.ts`。

## 非范围

- 不做程序化的 User Requests 区块（票 04）。
- 不做设置项与 CLI 接线（票 06、07）。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 生成的 prompt 含七个段的标题，含「继承前次摘要」与「不粘贴源码」两条指示。
- [x] `<analysis>` 与 `<summary>` 的解析契约不变。`tests/runtime-compact.test.ts`（第 374～442 行断言了 prompt 内容和 `selectCompactSummaryText`）等既有测试零修改通过。（本机另有改动前就失败的基线用例，改动前后名单一致，见 Comments 2026-12-10。）
- [x] 自动压缩路径注入配置的指令；手动 `/compact <text>` 与配置指令合并时，配置的在前、手动的在后；两者都为空时没有空的指令区块。
- [x] core `pnpm exec tsc --noEmit` 通过；根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/runtime-compact.test.ts tests/compact-summary-model-request.test.ts tests/compact-preserved-inputs.test.ts`（既有，必须零修改通过）
- `pnpm exec vitest run tests/compact-prompt-antidrift.test.ts`（新增）
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_03_prompt.md`）有两处按规格对齐：
  - 原票只说「保持解析契约不变」。规格 6.4 另外列出了既有测试钉住的 prompt 片段，新模板必须原样保留，这是本票最容易做红的地方。
  - 原票的文件清单里有「加上查清的手动入口文件（如需）」。入口已查清，不需要改入口文件，所以文件清单从 3 个减到 2 个。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。工作区里护栏工单和票 02 的未提交改动原样保留，本票没有碰。
  - 改动文件：源文件 4 个。`compact/prompt.ts` 把 `BASE_COMPACT_PROMPT` 按规格 6.3 换成七段式（分析清单 9 条，第 2 条是继承前次摘要），并新增 `mergeCompactInstructions(configured, manual)`；`runtime/methods/compact-active.ts` 在合并点改成 `mergeCompactInstructions(this.config.compact?.customInstructions, customInstructions)`，边界的 `customInstructions` 跟随合并结果。比文件清单多 2 个：`compact/index.ts` 和 `runtime/deps.ts` 各加一行导出，因为 `compact-active.ts` 和 `buildCompactPrompt` 一样经 `deps.ts` 导入。`runtime/methods/compact.ts` 没动，自动、手动、溢出恢复三条路径本来就汇到同一个合并点（`buildCompactPrompt` 在 `src` 里只有这一处调用）。
  - 没改的部分：前言、结尾段、`buildCompactPrompt` 的拼接方式、`selectCompactSummaryText`、`hasCompactSummaryBlock`、`formatCompactSummary`。没有修改任何既有测试。
  - 与规格 6.3 的两处出入，请审阅时定夺：示例第 3 段末尾是 `all points are covered`，规格写的是 `is`，按笔误处理，沿用原模板的措辞；示例里第 3、4 段之间没有空行，其他段之间都有，按规格原样落地。规格文档没有改。
  - 行为上的一处变化：边界的 `customInstructions` 现在取合并后的结果。手动的指令只有空白时，以前记 `true`（prompt 里其实没有指令区块），现在记 `false`。手动入口 `parseCompactCommand` 会先 trim，空白输入到不了压缩入口。
  - 新增测试 `tests/compact-prompt-antidrift.test.ts` 共 25 个用例，全部通过：模板 12 个，`mergeCompactInstructions` 5 个，Runtime 8 个（自动、溢出恢复、手动三条路径的注入与合并顺序；都没有指令时不产生区块且边界为 `false`；两个 Runtime 的配置互不串）。
  - 三个既有文件零修改重跑：155 个用例，147 个通过、8 个失败。8 个都在 `runtime-compact.test.ts` 里，与本票改动前记录的失败名单逐条一致。
  - 静态检查全部退出码 0：core `pnpm exec tsc --noEmit`，根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error）、`pnpm architecture:check --changed`（violations 0）。core 的 `pnpm lint` 有 16 个 warning；只对本票 5 个文件跑 oxlint 时只有 `compact-active.ts` 行数超过 800 那一条，HEAD 上就有，本票净增 7 行。
  - 测试文件不在必跑的类型检查里（core 的 `tsconfig.json` 只包含 `src`）。用 core 的编译选项单独检查了一次新文件：新文件没有报错，报的错都在共享夹具 `tests/test-agent-runtime.ts` 和 `tests/test-runtime-model.ts` 里（`optionSpecs` 缺 `map`、`requiresMfjsToolSchema` 可选等），是夹具与当前 `Model` 契约之间既有的出入。
  - core 全量跑了一次（`pnpm test`，即 `vitest tests`）：362 个测试文件里 326 个通过、36 个失败；6280 个用例里 6160 个通过、89 个失败、31 个跳过，另有 1 个错误（`runtime-memory-drain.test.ts` 提取超时）。多出的 1 个文件、25 个用例是本票的新测试文件，全部通过。和票 02 那次全量（361 个文件、91 个失败）对照：本机留着那次运行的输出，失败名单逐条比对过，这次没有新增失败，少了 2 个（`hooks-seven-events.test.ts` 的 `runs 'SessionStart' …`、`subagent-explore.test.ts` 的 `fails a foreground run after the child runner stays inactive`），看起来是不稳定的用例，没有复查。新模板的片段和 `Additional Instructions` 没有出现在任何失败断言里。失败按报错看主要是 Windows 路径分隔符、CRLF 夹具、符号链接权限、超时和平台差异，没有逐个追到根因。
- 2026-12-10 票 09 收尾：与规格 6.3 的两处出入仍待审阅定夺，规格没有改。用 CLI 自带的 oxfmt 重排了 `compact-prompt-antidrift.test.ts` 的折行，只动空白与折行，25 个用例重跑通过。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。与规格 6.3 的两处措辞出入，审阅接受实施的做法，规格的规范文本已按实施改写：示例第 3 段末尾是 `all points are covered`，示例第 3、4 段之间不空行。本票没有改代码。
