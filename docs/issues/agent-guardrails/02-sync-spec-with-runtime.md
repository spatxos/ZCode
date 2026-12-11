# 02: 规格与实现同步

Status: done

**Parent:** [Agent 执行硬护栏与会话水位提醒](../../../apps/zcode-cli/docs/design/v2/agent-guardrails.md)

**What to build:** 运行时部分（规则纯函数、水位状态机、executor 与 Runtime 接线）已经实现并通过测试，规格文档的「实现状态」段却还写着「core 尚未实现」，第 3～5、7 节也有几处与落地实现不一致。本票只改文档：把规格、工具执行链说明和 issue 记录同步到当前实现。差异逐条列在下面，改之前先对照源码确认。

**Blocked by:** None (can start immediately).

## 要同步的差异

改动前先读这几个源文件：`apps/zcode-cli/packages/core/src/tool/guardrails/` 下的 `rules.ts`、`watermarks.ts`、`session.ts`，`src/tool/executor/guardrail-flow.ts`，以及 `src/tool/executor/call-runner.ts` 里 `guardrailSlot` 的用法。

### agent-guardrails.md

- [x] **实现状态段（第 8～10 行）**：改为已落地。运行时部分在 `core/src/tool/guardrails/`（规则、水位、会话对象）与 `core/src/tool/executor/guardrail-flow.ts`；测试是 core 的四个文件（`agent-guardrails-rules`、`-watermarks`、`-executor`、`-runtime`，共 106 个用例）和 bootstrap 的 `agent-guardrails-preferences.test.ts`（26 个用例）。
- [x] **3.1 可观测性（更正）**：`context.source = "agent_guardrail"` 与 `context.guardrail` 只存在于内部的 CoreError。结果错误（`createErrorResult`）只投影 `type`、`message`、`code`、`detail`、`reasonSource`、`stack`，`ToolCallError` 事件同样不带它们。模型与事件消费方能看到的标识是消息前缀 `Blocked by the session guardrail (<规则名>)`，以及一条 warn 日志（`event: "tool.call.guardrail_blocked"`）。
- [x] **3.3 判定细节（与实现对齐）**：
  - 命令名前带环境变量赋值（如 `FOO=1 cat file.txt`）归「其他命令」，整条放行。
  - 写重定向的操作符补上 `&>>`。
  - `sed` 的 `-f` / `--file` 与脚本里的 `w` 命令一样按「带写能力」处理，放行。
  - `sort -o` / `--output`、`tree -o` / `--output`、带两个文件操作数的 `uniq` 按写处理；`find` 的写选项直接复用权限策略的 `isFindWriteOption`。
  - `Bash` 工具名忽略大小写与首尾空白；名为 `PowerShell` 的工具不在判定对象内。
  - PowerShell 段的只读名单实际是 `Get-ChildItem` / `gci` / `Get-Content` / `gc` / `Select-String` / `sls` / `ls` / `dir` / `cat`；bash 只读名单里也包含这些 cmdlet 名。
  - 放行边界补一句：名单外的命令（`xargs`、`awk`、`tee`、`cut` 等）只要出现一次，整条命令放行。
- [x] **4.1 生命周期**：五个开关全关时不创建会话对象（`createAgentGuardrailSessionIfEnabled`）。`beginShutdown()` 调 `dispose()`，之后只关闭提醒，硬护栏照常生效。子代理 Runtime 继承配置并自建会话对象，提醒计数从 0 起算。
- [x] **4.2 / 4.4 计数与结算**：计数发生在准入点（入参校验与归一化之后、`PreToolUse` 之前）。结算点只有一处，在外层 `executeToolCall`。同一份提醒只追加一次。已准入的调用即使 handler 失败，同样计数并收到提醒。连续、累计、硬档三类提醒的结尾都带一句 `This is advice only; the call was not blocked.`；软档 token 提醒目前没有（是否对齐见票 03）。
- [x] **5 执行顺序第 7 步（更正）**：原文写「计数并追加到结果的上下文」，并把「第 2 步之外提前结束的调用」都算进来。实际是准入点计数、结算点追加；在准入点之前就返回的调用（入参校验失败等）既不计数也收不到提醒。
- [x] **7 测试要求**：文件名与实际一致（core 四个文件、bootstrap 一个文件），并补一条 Runtime 装配层的要求：会话对象随 Runtime 创建与释放，token 读数取自该 Runtime 自己的消息历史。

### tool/00-tool-change-chain.md

- [x] 「Agent 执行硬护栏与会话水位提醒」一节：链路那条里的 `context.source = "agent_guardrail"` 按 3.1 的更正改写；回归那条补上 `agent-guardrails-runtime.test.ts`。

### hooks.md

- [x] 核对第 219～238 行的两处护栏描述与实现是否一致。不一致的改正，一致的不动。

### 本目录的 issue 记录

- [x] `01-configurable-agent-guardrails.md` 的「证据」节指向实际的测试文件。Status 与验证结果留给票 03 更新。

## Acceptance criteria

- [x] 上面各条全部处理，纯文档改动，不碰代码与测试。
- [x] 规格里不再有「尚未实现」「也还不存在」这类与现状相反的表述。
- [x] `pnpm architecture:check --changed` 通过。

## Verification

- `git diff --stat` 里本票只新增 `.md` 文件的改动。
- 逐条拿规格描述对照上面列出的源文件，确认没有写进与代码不符的描述。

## Comments

- 2026-12-09 完成，纯文档改动。
- 票外一并改正的三处（对照源码确认，都在本票要改的段落里）：
  1. 提醒附件不是「排在本批 Hook 上下文之后的一条」。`runtime/helpers/tool-result.ts` 的 `toolBatchModelEntries` 按结果顺序把每条
     `hookAdditionalContexts` 各写成一条附件，所以提醒排在该调用自己的 Hook 上下文之后，每条提醒各一条。已改规格 4.4、
     `00-tool-change-chain.md` 与 `hooks.md` 第 238 行。
  2. `find` 的写选项按权限策略的 `FIND_WRITE_OPTIONS` 列全（10 个），并补上 `tree -o` / `--output`、`-Command` 之后拆不出段时放行。
  3. `00-tool-change-chain.md` 的「落地状态」仍写着 executor 接线「尚未实现」，一并改为已落地；规格所有者表的「执行链接线」补上 `guardrail-flow.ts`。
- `hooks.md` 第 219～221 行与实现一致，未改。
- 验证结果：
  - 规格里不再有「尚未实现」「也还不存在」的护栏表述。`00-tool-change-chain.md` 第 1218 行的 ReportFindings 是无关的既有内容。
  - core 四个护栏测试文件 106 个用例、bootstrap `agent-guardrails-preferences.test.ts` 26 个用例，均通过，与写进规格的数字一致。
  - `architecture:check --changed`：violations 0。
  - `git status` 条目与改动前一致（27 个已改、10 个未跟踪），非 `.md` 文件的 diff 指纹前后相同。
  - 附带跑了 `oxfmt --check`（不在本票验收内）：`hooks.md`、`00-tool-change-chain.md` 通过；`docs/agents/issue-tracker.md` 不过，
    唯一差异是文件末尾多一个空行，HEAD 版本就有，不是票 01、02 引入的。`agent-guardrails.md` 经 stdin 送检时 oxfmt 会重排
    表格对齐（表格原本就是紧凑写法），带文件参数的 `--check` 没有把它列入。仓库级 `pnpm fmt:check`、`pnpm typecheck`、
    `pnpm lint` 本票没有跑，留给票 03。
- 环境说明：本机 shell 的 PATH 里没有 node 和 mise。测试与检查用的是 DeepSeek Harness 自带的 node v24.21.0，不是 `mise.toml`
  钉的 24.14.0；`architecture:check` 是用 node 直接跑 `scripts/architecture/architecture-check.mjs check --changed`
  （即该 pnpm 脚本的内容），没有经过 pnpm。`check-workspace-freshness.mjs` 的 `git fetch` 连 github.com 被重置，
  改用 `--no-fetch`：分支相对 `origin/main` ahead 0 / behind 0。
- 供票 03 参考：`guardrail-flow.ts` 第 12 行、`rules.ts` 第 10 行的注释仍把 `context.source` / `context.guardrail` 说成
  「错误结果」的字段，与实际的投影不符。本票不改代码，未动。
