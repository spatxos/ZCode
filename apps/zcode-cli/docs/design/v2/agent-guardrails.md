# Agent 执行硬护栏与会话水位提醒

## 文档定位

L3 Implementation Contract。约定 App 设置 `agentGuardrails` 的 Schema、默认值、生效时机，两条执行硬护栏的判定规则，
三项会话水位提醒的触发与重置语义，以及它们在工具执行链里与外部 Hook、权限的先后顺序。

实现状态（2026-12-09）：第 2～5 节均已落地。第 2 节的配置链路（Schema、Host 下发、协议字段、CLI 接线到 Runtime 配置）已实现，
`apps/zcode-cli/packages/bootstrap/tests/agent-guardrails-preferences.test.ts`（26 个用例）覆盖 Schema 与协议字段；设置界面已实现，
界面验收用例 AG01–AG05（第 7 节）为候选，已在 Windows 原生 Electron 通过两轮，待人工 review 后转正；记录见 `docs/issues/agent-guardrails/04-settings-ui-acceptance.md`。运行时部分在 `apps/zcode-cli/packages/core`：
`src/tool/guardrails/`（`rules.ts` 规则、`watermarks.ts` 水位、`session.ts` 会话对象）与 `src/tool/executor/guardrail-flow.ts`
（准入与结算挂点）。第 7 节的测试是 core 的五个文件 `tests/agent-guardrails-rules.test.ts`、`tests/agent-guardrails-watermarks.test.ts`、
`tests/agent-guardrails-executor.test.ts`、`tests/agent-guardrails-runtime.test.ts`、`tests/agent-guardrails-subagent.test.ts`，
共 108 个用例。

状态所有者与落点：

| 关注点 | 所有者 | 位置 |
| --- | --- | --- |
| Schema、默认值、「是否全部关闭」判定 | `@zcode/shared` | `packages/shared/src/app-runtime-preferences.ts` |
| 读取设置并下发 | Host `settingService` | `packages/services/src/node.ts` 的 `resolveSessionRuntimePreferences` |
| 协议结果 → Runtime 配置 | CLI bootstrap | `zcodeSessionRuntimePreferencesResultSchema`、`SessionStartupPreferences`、`ZCodeProtocolSessionRecord` |
| 规则（纯函数）与每会话水位状态 | core | `tool/guardrails/`（`rules.ts`、`watermarks.ts`、`session.ts`） |
| 执行链接线 | core `ToolExecutor` | `tool/executor/guardrail-flow.ts`，由 `call-runner.ts` 在准入点与结算点调用 |
| 设置界面 | `@zcode/ui` | `packages/ui/src/settings/AgentGuardrailsSettingsSection.tsx` |

## 1. 目标与默认行为

- 提供两条执行硬护栏和三项会话水位提醒，用来约束两类低效行为：把工作派给子代理、用一串碎步 Shell 命令做纯搜读。
- 全部默认关闭。关闭时 Host 不下发 `agentGuardrails`，CLI 不创建护栏会话对象，`ToolExecutor` 里没有新增分支被执行：
  tool_result 字节、事件、Hook 与权限行为与旧版一致。
- 硬护栏是拦截：命中即本次工具调用不执行，并给模型一条纠偏提示。
- 水位提醒只是建议：不改 turn 状态机，不以工具调用次数做硬停止。

## 2. 配置

### 2.1 Schema 与默认值

| 字段 | 类型 | 默认 | 含义 |
| --- | --- | --- | --- |
| `blockSubagents` | boolean | `false` | 拦截子代理创建/续接调用 |
| `blockChatterShellSearch` | boolean | `false` | 拦截纯搜读/列目录的 Shell 命令 |
| `consecutiveBashWarning.enabled` | boolean | `false` | 连续 Bash 提醒开关 |
| `consecutiveBashWarning.thresholds` | number[] | `[6, 12, 20]` | 连续 Bash 次数档位 |
| `totalToolCallsWarning.enabled` | boolean | `false` | 累计工具调用提醒开关 |
| `totalToolCallsWarning.thresholds` | number[] | `[60, 120, 180]` | 累计工具调用次数档位 |
| `contextTokensWarning.enabled` | boolean | `false` | 上下文 token 提醒开关 |
| `contextTokensWarning.softThreshold` | number | `200000` | 软阈值（token） |
| `contextTokensWarning.hardThreshold` | number | `280000` | 硬阈值（token） |

约束：

- `thresholds`：1～8 个正整数，逐个严格递增。两项计数型提醒共用同一条约束。
- `softThreshold`、`hardThreshold`：正整数，且 `hardThreshold > softThreshold`。
- 对象与三个子对象都是 `strict`，未知字段整体拒绝，不静默丢弃。
- 整块读写：设置页提交的一定是完整对象，Host 不做字段级合并。
- 缺席补默认值：顶层字段或任一子对象缺席时补一份默认值，出现过的子对象只补它内部缺席的字段。
  所以 Host 只下发部分子对象（例如仅打开硬护栏）、或设置文件里只有部分子对象，都能解析成完整对象。

落点：

- `appSettingsSchema`：`agentGuardrailsSettingsSchema.default(...)`，缺席时补一份默认值的拷贝。旧设置缺字段时补默认值，
  升级后行为不变。
- `appSettingsPatchSchema`：`.optional()`。
- 协议：`zcodeSessionRuntimePreferencesResultSchema.agentGuardrails`，`.optional()`。
- `isAgentGuardrailsDisabled(config)`：字段缺席或五个开关全关时为真。Host 与 CLI 都用它保证默认情况下没有任何可观察变化。

### 2.2 生效时机

与 `totalTokensReminderEnabled` 同一口径：Host 在创建或冷恢复会话时经 `session/runtimePreferences` 读一次，
写进该会话的 Runtime 配置后固定。

- 新会话、变更后冷恢复的会话立即生效。
- 已在运行的会话保持原设置，直到它的 Runtime 被释放后重建。
- fork 与旁路会话沿用父会话记录；子代理 Runtime 继承父配置，并各自持有独立的提醒状态。
- 诊断：`runtimeConfigLogContext` 在 Runtime 创建日志里带 `agentGuardrailsActive`（至少一项打开为真），便于从启动日志确认
  本会话是否启用。它只是日志字段，不进入模型可见内容，也不改变任何执行分支。

### 2.3 协议兼容

| 组合 | 行为 |
| --- | --- |
| 全部关闭（默认） | Host 不下发 `agentGuardrails`，协议字节与旧版一致 |
| 新 Host（有开关打开）+ 新 CLI | 正常下发并生效 |
| 旧 Host + 新 CLI | 字段缺席，按全部关闭解析 |
| 新 Host（有开关打开）+ 旧 CLI | 旧 CLI 的 strict schema 会拒绝未知字段。这不落在 `-32601`/`-32020` 的兼容回退里，属于版本耦合：开关打开后 Host 与 CLI 必须同版本。桌面端两者同包发布，不涉及；只有外接旧版独立 CLI 时才会遇到（未实测） |

### 2.4 设置同步

没有针对该字段的设置同步白名单，本次不新增同步字段；设置只在本机 Host 生效。

## 3. 执行硬护栏

### 3.1 评估位置与结果

评估发生在入参校验、归一化之后，外部 `PreToolUse` 之前（见第 5 节）。命中时：

- 不运行 `PreToolUse`、权限询问与 handler（`PostToolUse` / `PostToolUseFailure` 也不运行），不产生进程或文件副作用。
- 返回与 Hook deny 同一错误通道的错误结果：`PermissionDenied`、可恢复，正文是纠偏提示，消息以
  `Blocked by the session guardrail (<规则名>)` 开头。
- 规则名只存在于内部的 CoreError（`context.source = "agent_guardrail"`、`context.guardrail = <规则名>`）。
  `createErrorResult` 只把 `type`、`message`、`code`、`detail`、`reasonSource`、`stack` 投影进结果错误，
  `ToolCallError` 事件带的是同一份错误，所以两者都看不到 `context.source` 与 `context.guardrail`。模型与事件消费方
  区分护栏拦截的依据是上面的消息前缀；排查日志看 warn 日志 `event: "tool.call.guardrail_blocked"`。
- 结果不带 `plan_approval_feedback` / `workflow_refine_feedback` 这类 `reasonSource`，所以不会触发 turn 停止或后续跟进。

### 3.2 blockSubagents

- 命中条件：工具名去掉首尾空白、忽略大小写后为 `Agent` 或 `Task`。当前版本注册表里只有 `Agent`；`Task` 是同类工具的通用名，
  一并列入，避免别名绕过。
- 提示要点：本会话已禁用子代理；请在当前会话内用自己的工具直接完成，不要再次调用。

### 3.3 blockChatterShellSearch

判定对象是 `Bash` 工具归一化后的 `command`；`Bash` 工具名忽略大小写与首尾空白，名为 `PowerShell` 的工具不在判定对象内。
规则是纯函数，输入为 `analyzeBashCommand` 给出的命令列表：与权限策略共用同一个解析器，但不改动既有的
`isSearchOrReadBashCommand`。

放行优先：解析失败、含不支持的语法、含动态词（变量、命令替换等）时一律放行。误杀的代价高于漏拦。

单条命令的分类：

1. 写操作或读不出意图，计为「其他命令」，整条放行：
   - 命令名前带环境变量赋值（如 `FOO=1 cat file.txt`）：赋值之后可能跟任何命令，不判为纯搜读。
   - 指向真实文件的重定向：`>`、`>>`、`>|`、`&>`、`&>>`、`<>`。`2>/dev/null`、`2>&1`、`1>/dev/null`、`2>NUL` 不算写；
     目标是 `/dev/null`、`NUL`、`/dev/stdout`、`/dev/stderr` 的也不算写。
   - 只读名单里的命令自带写能力：`sed` 的 `-i` / `--in-place`、`-f` / `--file`（脚本在文件里，看不到有没有 `w`），
     或脚本里含 `w` 命令；`find` 的写选项直接复用权限策略的 `isFindWriteOption`（`-delete`、`-exec`、`-execdir`、
     `-ok`、`-okdir`、`-fls`、`-fprint`、`-fprint0`、`-fprintf`、`-files0-from`）；`sort -o` / `--output`；
     `tree -o` / `--output`；带输出操作数的 `uniq`（复用权限策略的 `uniqCommandIsDangerous`）。
   - 不在只读名单里的任何命令，例如 `dotnet`、`git`、`python`、`pnpm`、`mkdir`、`rm`、`pdftotext`、`where`。
2. 壳语句，忽略：`cd`、`pushd`、`popd`、`echo`、`printf`、`true`、`false`、`:`、`[`、`test`。
3. `powershell` / `pwsh`，按下面的 PowerShell 规则判定。
4. 只读名单，计为「只读命令」：`rg`、`grep`、`egrep`、`fgrep`、`findstr`、`select-string`、`sed`、`nl`、`cat`、`head`、
   `tail`、`get-content`、`ls`、`dir`、`find`、`tree`、`wc`、`sort`、`uniq`、`gci`、`gc`、`sls`、`get-childitem`。
   其中 `select-string`、`get-content`、`gci`、`gc`、`sls`、`get-childitem` 是 PowerShell 的 cmdlet 名与别名：Windows 会话
   可以选 PowerShell 作为 Bash 工具的执行壳，那时 `command` 原文就是 PowerShell 语法。

PowerShell 规则：

- 参数含 `-File`（含缩写）或以 `.ps1` 结尾：放行。
- 不是 `-Command` 调用（例如 `-EncodedCommand`），或 `-Command` 之后拆不出任何段：放行。
- `-Command` 之后的文本先剥离引号内内容，再按 `|`、`;`、换行拆段。只有每一段的首个命令都属于
  `Get-ChildItem` / `gci` / `Get-Content` / `gc` / `Select-String` / `sls` / `ls` / `dir` / `cat` 时才拦截。
- 文本里出现 `>`、`$`、`(`、`{`、`&`、反引号或 `=`：放行。

引号处理：拆段前先剥离单/双引号内的文本，所以 `rg "dotnet|git"`、`rg "temi|PCLINK"` 里的 `|` 不参与拆段。

最终判定：至少有一条「只读命令」，且没有任何「其他命令」时拦截；否则放行。所以名单外的命令（`xargs`、`awk`、`tee`、
`cut` 等）只要出现一次，整条命令放行。

提示要点：说明这条命令只做了列目录、搜索或读文件；读已知文件请在同一轮并行调用原生 `Read`，多点搜索合并为单次脚本
或改用可用的检索工具。点名 `Read` / `Grep` / `Glob` 之前先查会话注册表，没注册的不提。

误杀边界（同时是回归用例）：

| 必须拦截 | 必须放行 |
| --- | --- |
| `cd "..." && rg -l -i "foo\|bar" \| head -30` | `dotnet test ... \| tail -6` |
| `grep ...; echo ===; grep ...` | `git status && git diff` |
| `find ...; cat ...` | `pnpm typecheck` |
| `powershell -Command "Get-ChildItem ..."` | `python -c "..."` |
| `powershell -Command "Get-Content ..."` | `powershell -File check.ps1` |
|  | `mkdir -p ... && pdftotext ...` |
|  | `rm -rf ...` |
|  | `echo hi > out.txt` |

### 3.4 覆盖范围

- 覆盖：前台会话的 executor，包括子代理 Runtime 的 executor。
- 不覆盖：MCP App 授权路径（`authorizeAppTool` 不经过 `executeToolCall`）、Memory Extraction / Dream 与 project-memory
  的独立 executor、测试注入的自定义 executor。

## 4. 会话水位提醒

### 4.1 状态与所有者

- 每个 Runtime 一个护栏会话对象（`createAgentGuardrailSessionIfEnabled`），随 Runtime 创建，经 `deps.agentGuardrail`
  注入该 Runtime 的 executor。五个开关全关、或 Host 没有下发配置时不创建，executor 里没有可注入的对象。
  Runtime 与 sessionId 一一对应，状态天然按会话隔离：没有全局表，也就没有跨会话串扰。
- `beginShutdown()` 调会话对象的 `dispose()`，之后只关闭提醒：新准入的调用不再计数，销毁前已产生、尚未结算的提醒
  也不再送达。硬护栏是纯判定，不依赖这份状态，照常生效。
- 子代理 Runtime 继承父配置，并自建会话对象：提醒计数从 0 起算，与父会话互不影响。
- 状态只有计数和「已提醒」标记，不持久化。冷恢复、fork、新会话都从 0 起算。

| 字段 | 含义 |
| --- | --- |
| `consecutiveBash` | 连续 Bash 调用次数 |
| `consecutiveBashReminded` | 已提醒过的连续 Bash 档位 |
| `totalToolCalls` | 累计工具调用次数 |
| `totalToolCallsReminded` | 已提醒过的累计档位 |
| `contextTokensSoftReminded` / `contextTokensHardReminded` | 软 / 硬阈值是否已提醒 |

### 4.2 计数口径

- 计数发生在准入点：入参校验与归一化之后、外部 `PreToolUse` 之前，与硬护栏判定同一步（会话对象的 `admit`）。
  先判硬护栏，未命中才推进水位。
- 只有通过入参校验、且未被硬护栏拦截的调用才计入。
- 调用非 Bash 工具时连续计数归零，并清空连续档位的已提醒记录：下次再连续触发会重新提醒。
  累计计数与 token 档不因换工具而重置。
- 准入之后提前结束的调用同样计数、同样收到提醒：Hook deny、Hook 改写后校验失败、权限拒绝、执行失败，
  它们同样占上下文。
- 在准入点之前就返回的调用（工具未注册、入参校验失败、调用已取消等）既不计数也不重置；被硬护栏拦截的调用同样不计。

### 4.3 触发

| 提醒 | 条件 | 去重 | 文案要点 |
| --- | --- | --- | --- |
| 连续 Bash | 连续计数越过某档 | 每一轮连续各档一次 | 改用原生 `Read` 并行读；多点搜索合并为单次脚本或用可用的检索工具 |
| 累计工具调用 | 累计计数越过某档 | 每档每会话一次 | 控制单步粒度，适时收尾并交接 |
| 上下文 token（软） | 最近一次模型请求的输入 token ≥ 软阈值 | 每会话一次 | 完成当前任务后交接，不开新任务 |
| 上下文 token（硬） | ≥ 硬阈值 | 每会话一次 | 立即收尾停止，写交接摘要，不开新任务或长工具链 |

- token 取值复用 `latestContextTokens`：最近一次已提交的 assistant 消息 usage，`contextUsageTokens ?? inputTokens`。
  不另建统计。
- 一次观测同时越过软、硬两档时只发硬提醒，两档都标记为已提醒。

### 4.4 送达

- 计数在准入点（见 4.2），结算只有一处：外层 `executeToolCall` 拿到最终结果后，调用本次调用在准入时拿到的结算函数，
  把提醒追加到结果的 `hookAdditionalContexts` 末尾。
- 结算一次即清：同一份提醒只追加一次。
- 提醒文本经 `ToolExecutionResult.hookAdditionalContexts` 进入既有的 `tool_hook_context` 附件通道：排在本次调用自己的
  Hook 上下文之后，原样成附件（不套 Hook 上下文的 `<Event>:<ToolName> hook additional context:` 前缀），每条提醒各一条；
  同一批有多个调用时，附件按 tool result 顺序分组。随历史持久化，不占 tool_result 预算，不进 `tool_call_result` 事件。
- 未达阈值时零输出：没有待发提醒的结果对象原样返回。
- 文案：连续、累计、软档 token、硬档 token 四类提醒的结尾都带同一句 `This is advice only; the call was not blocked.`，
  与硬护栏的拦截结果（`Blocked by the session guardrail (...)` 开头）区分开。
- 只是建议：不改变 turn 状态机，不做硬停止。

## 5. 执行顺序

1. 入参校验与归一化。
2. 硬护栏（本特性）。命中即返回错误结果，后面各步不执行。未命中的调用在同一处（准入点）推进水位计数，
   并拿到本次调用的结算函数。
3. 外部 `PreToolUse`，含 deny 与 updatedInput。
4. 权限：`PermissionService`、`PermissionRequest` hooks 与确认窗。
5. handler。
6. 外部 `PostToolUse` / `PostToolUseFailure`。
7. 水位提醒结算（本特性）。外层 `executeToolCall` 拿到最终结果后，把第 2 步产生的提醒追加到结果的上下文。
   第 2 步之后提前结束的调用（Hook deny、权限拒绝、执行失败）同样走到这里；在第 2 步之前就返回的调用
   （工具未注册、入参校验失败等）没有结算函数，既不计数也不带提醒。

外部 Hook 的协议、匹配与输出格式不变。用户自定义的 `PreToolUse` / `PostToolUse` 与本特性共存：护栏在前，Hook 在后。

## 6. 架构边界与依赖方向

- shared：只有 Schema、默认值与纯判定函数，不依赖运行时。
- services：读设置，组装协议结果；不知道护栏语义。
- bootstrap：协议结果 → `SessionStartupPreferences` → Runtime 配置与会话记录；不做规则判定。
- core：`tool/guardrails/` 里规则与水位状态机都是纯函数，会话对象只包一层计数与生命周期；executor 经
  `deps.agentGuardrail` 注入，缺省为空。
- ui：只经 `useSettings` 读写设置，不感知运行时。
- 不新增全局单例，不新增持久化，不改 Hook 协议，不改 MCP / 远程同步协议。

## 7. 测试要求

测试文件与下面各项一一对应：core 的 `tests/agent-guardrails-rules.test.ts`、`tests/agent-guardrails-watermarks.test.ts`、
`tests/agent-guardrails-executor.test.ts`、`tests/agent-guardrails-runtime.test.ts`、`tests/agent-guardrails-subagent.test.ts`，
以及 bootstrap 的 `tests/agent-guardrails-preferences.test.ts`。

- 规则（`agent-guardrails-rules.test.ts`）：第 3.3 节表格里的全部命令，外加引号内管道、`2>/dev/null`、`sed -i`、`find -delete`、
  PowerShell 的 `-File` / `-EncodedCommand` / 混合段。
- 水位（`agent-guardrails-watermarks.test.ts`）：各档只触发一次；穿插非 Bash 工具后连续计数与已提醒记录重置；
  不同会话互不影响；销毁后静默。
- 接线（`agent-guardrails-executor.test.ts`）：被拦截的调用不运行 Hook、权限与 handler；默认配置下 executor 行为不变。
- Runtime 装配（`agent-guardrails-runtime.test.ts`）：会话对象随 Runtime 创建与释放（`beginShutdown()` 后提醒静默、
  硬护栏照常生效）；token 读数取自该 Runtime 自己的消息历史；开关全关时不创建会话对象。
- 子代理继承（`agent-guardrails-subagent.test.ts`）：走完整的派生流程（父会话经 Agent 工具建子 Runtime），从子会话自己的
  模型请求里读结果。父配置里的硬护栏在子会话同样生效，纯搜读命令在执行之前被拦、不触达执行端口；子会话的提醒计数从 0 起算，
  父会话已提醒过的档位在子会话到达时照样提醒一次；被拦下的调用不计数。
- 配置（`agent-guardrails-preferences.test.ts`）：`appSettingsSchema` / `appSettingsPatchSchema` / 协议结果 Schema 对默认值的补齐，
  以及对非法阈值（空、非递增、0、负数、硬 ≤ 软）和未知字段的拒绝。
- 设置界面（验收场景）：开关与阈值改动后重开设置页仍保持；非法阈值只提示、不写入，已保存的值不变；
  「恢复默认值」后五个开关全关、阈值回到默认；搜索能定位到五个开关行。

### 设置界面验收用例（AG）

用例文件：`packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-agent-guardrails.test.ts`（候选；人工 review 后转正到 `settings/agent/`）。
全程不发模型请求，夹具声明 `providerRequestPolicy: "none"`；定位只用已有的 `TID_SETTINGS_AGENT_GUARDRAILS_*`。
默认值在用例里按 2.1 节写成字面量，不引用产品常量，常量被改错时用例要能发现。

| Case | 准备、操作与断言                                                                                                                                                                                      | 状态 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| AG01 | 持久化：打开开关，用回车与失焦两种方式改阈值，`setting.json` 写入完整对象；提醒开关关掉再打开，阈值不丢；关闭再打开设置页、刷新 renderer 后开关状态与数值保持                                                                     | covered，pending review |
| AG02 | 非法输入：阈值填负数、0、空、相等、递减、超过 8 个、非数字；软阈值填 0、负数、空、多个值；硬阈值等于或小于软阈值；把软阈值改到不小于硬阈值。每种都给出提示、输入框标为非法、已保存值不变；改回合法值后保存；重开设置页仍是上一次保存的值                | covered，pending review |
| AG03 | 恢复默认值：五个开关全开且阈值全部改成非默认值后点「恢复默认值」，五个开关全关，阈值回到 `[6, 12, 20]`、`[60, 120, 180]`、`200000` / `280000`；重开设置页后仍是默认值                                                                   | covered，pending review |
| AG04 | 设置搜索：空查询的结果里有五个开关行；中英文名称都能搜到并定位到对应的行（关闭搜索、高亮、聚焦、在视口内），行内是各自的开关；定位不改动配置                                                                                             | covered，pending review |
| AG05 | 中英文：两种语言下设置区的标题、五个开关的名称与说明、阈值标签、两类校验提示、按钮与生效说明与语言包逐条一致，不露出 i18n key，中文不夹英文、英文不含中文；其余 8 种语言整段回落到英文                                                             | covered，pending review |

验收记录（2026-12-10，Windows 原生 Electron，回放模式，无模型请求）：AG01–AG05 全部通过，两轮各 5/5，证据目录在 `packages/desktop/.e2e-artifacts/` 下：
`desktop-e2e-20261210010932794-p43968-1e18a4b02e0d23f0`、`desktop-e2e-20261210011116358-p25732-85d980c2e88c3389`。
前三轮运行的失败都是用例自身的期望值写错，修正后通过，没有发现产品缺陷。候选转正与手工核对清单由票 04 跟踪；没有运行 macOS、Linux 原生端。

## 8. 非范围

- 不移除、不改写用户自定义 Hook，不改 Hook 协议格式。
- 不新增或改动 MCP、远程同步协议。
- 不重构无关设置页与工具渲染器。
