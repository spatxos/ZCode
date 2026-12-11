# 11: 摘要第 7 段不重抄常驻注入的全局规则

Status: in-progress

**Parent:** [Antigravity 风格上下文压缩（实现契约）](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 压测会话 `db.sqlite` 的压缩产物显示，摘要第 7 段 `Commitments & Hard Constraints` 把系统提示里每轮常驻注入的整篇全局 `AGENTS.md` 逐字抄录（摘要正文 6,543 字符，其中约 2,000 token 是纯重复）。在 `BASE_COMPACT_PROMPT` 第 7 段补一条指示：只记录用户在本会话对话中明确提出、或由前次摘要继承的约束；系统提示与 `AGENTS.md` 类指令文件每轮重新注入，不得逐字抄进摘要，最多按文件名引用。规格 6.2、6.3 同步登记（见第 0 节「2026-12-11 压测后修订」）。

## 根因证据

- 实测 token 变化：压缩前 16,677 → 压缩后 14,975，净省约 1,702；压缩调用本身输出 6,976 token，摘要正文 6,543 字符。
- 摘要第 7 段原文与全局 `AGENTS.md` 逐字一致（`[RULE-01]`～`[RULE-03]` 等全部在内）；该文件属于系统提示每轮注入的常驻内容，压缩后也不会消失，抄录是纯冗余。
- 旧模板第 7 段只写「What the user explicitly required or forbade」，没有排除常驻注入来源，模型把系统级规则也算作「要求或禁止的事项」。

## 要做什么

1. `apps/zcode-cli/packages/core/src/compact/prompt.ts`：`BASE_COMPACT_PROMPT` 第 7 段末尾追加一句，限定约束来源为本会话对话或前次摘要，禁止重抄系统提示与指令文件，允许按文件名引用。
2. 规格 `apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md`：6.2 表格第 7 段行、指示清单加第 3 条「不重抄常驻规则」、6.3 规范文本同步、第 0 节加修订记录。
3. `apps/zcode-cli/packages/core/tests/compact-prompt-antidrift.test.ts`：第 7 段 `it.each` 的 details 补两个片段断言；新增独立用例断言完整指示。

## 非范围

- 不改 `<analysis>`/`<summary>` 解析契约、前言、结尾段与 `buildCompactPrompt` 拼接。
- 不改分析清单九条的条目数与顺序（6.4 钉住的片段全部原样保留）。
- 不处理压测同时发现的「压缩后 token 超阈值未二次触发」问题：已定案为规格 7.4 生效时机的设计内行为，见 Comments 2026-12-11 的日志证据；本票不动代码。

## Acceptance criteria

- [x] 生成的 prompt 第 7 段含「不重抄常驻规则」指示，含「按文件名引用」限定。
- [x] `compact-prompt-antidrift.test.ts` 新旧用例全部通过（26/26）；`runtime-compact.test.ts` 90/98，8 条失败经 stash 前后两次运行对比，名单逐条一致，全部是票 03 已记录的既有基线用例。
- [x] core `pnpm exec tsc --noEmit` 通过（exit 0）。根目录 `pnpm lint` 0 error、525 warning，与票 03 基线一致。根目录 `pnpm typecheck` exit 2，失败全部在 `packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-context-compaction.test.ts`（引用的 `AppSettings.contextCompaction` 与 `TID_SETTINGS_CONTEXT_COMPACTION_*` 在其解析到的类型里缺失；`packages/shared/src/test-ids.ts:464` 在 HEAD 就有导出，shared 也无 build 脚本可刷新产物），与本票改动无 import 关系，属既有失败。

## Verification

在 `apps/zcode-cli/packages/core`：

- `pnpm exec vitest run tests/compact-prompt-antidrift.test.ts tests/runtime-compact.test.ts`
- `pnpm exec tsc --noEmit`

在仓库根目录：`pnpm typecheck`、`pnpm lint`。

## Comments

- 2026-12-11 由压测数据分析（db.sqlite token 变化 + 摘要原文比对）立票并实施，停在未提交状态等待审阅。
- 2026-12-11 验证完成：基线对比方法为 `git stash push -- src/compact/prompt.ts` 后重跑 `runtime-compact.test.ts`，与含改动的运行逐条 diff 失败名单，输出一致。
- 摘要体积的实际收敛幅度（预期砍掉常驻规则那约 2,000 token）需要下一次真实压缩才能测得，本票只验证 prompt 与断言。
- 2026-12-11「压缩后 token 超阈值未二次触发」定案（日志 `~/.zcode/cli/log/zcode-2026-12-11.jsonl`）：
  - 会话于 11:41:09 由桌面端 `v4-draft-prewarm` 预热创建，`bootstrap.app.startup.runtime_config.completed` 记 `contextCompactionConfigured: false`——16,000 覆盖项从未进入该会话的 Runtime 配置。
  - 此后历次 `compact.auto.skipped` 均为 `reason: "below_threshold"`、`threshold: 447000`（500K 窗口默认阈值 `500,000 − 40,000 − 13,000`）、`thresholdPercent: 100`；各轮 `tokenCount` 16,720 → 18,840，全部远低于默认阈值。T9 的那次压缩是手动 `/compact`，不是阈值触发。
  - 属规格 7.4 的设计内行为（改设置只对之后创建/恢复的会话生效），不改代码。用户侧注意：桌面端会提前预热空白草稿会话，改压缩设置后要新建会话才拿到新阈值，直接使用改设置前已打开的预热草稿不生效。若要让预热草稿在首次真实使用时刷新配置，属于 7.4 语义的行为变更，需另行立票。
