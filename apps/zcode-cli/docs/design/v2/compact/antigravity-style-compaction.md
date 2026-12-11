# Antigravity 风格上下文压缩（实现契约）

## 0. 文档定位与实现状态

- **层级**：`L3 Implementation Contract`。本目录的 [README.md](./README.md) 是 `L1 Candidate Contract`，定边界与对外契约；本文在它的边界之内，把阈值、摘要模板、轨迹归档和配置链路定到实施票只看本文就能动手的程度。两者冲突时以本文为准，README 里与新表述冲突的地方已经加了指向本文的说明。
- **来源**：产品 Issue「参照 Antigravity 机制升级 ZCode 上下文压缩（降频压缩 + 多轮零漂移 + 可配置）」。
- **实现状态：已落地并提交，票 02～09 均为 `done`。** 2026-12-10 实施票 02～08 在分支 `feat/antigravity-style-compaction` 的工作区完成并各自验证，票 09 做了整体验收；2026-12-11 独立审阅通过，改动按「护栏」「压缩」两个提交落在本地分支，没有 push，也没有创建 PR。三项待决事项由用户决定，见本节后面的「审阅结论」。验收条件 1、3、4、5 达成；条件 2 有用户批准并登记在第 10 节的例外；条件 6 只剩一项环境限制。逐项结论见「验收结果」。
- **兼容原则**：没有配置 `contextCompaction`、也没有归档端口时，行为与改动前完全一致。所有新能力都满足「字段缺席即旧行为」，只有两处是有意的行为变化，见第 8 节的说明。

### 验收结果（票 09，2026-12-10；2026-12-11 审阅后更新）

命令、输出和逐条失败的归因记在仓库的 `docs/issues/antigravity-style-compaction/09-closeout-and-acceptance.md`，这里只记结论。

| 条件         | 结论               | 依据                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 规格先行   | 达成               | transcript 的行格式与路径在第 4 节，User Requests 的来源、继承与上限在第 5 节，恢复预算公式在 3.3，字段的默认值与生效条件在第 2 节，阈值的优先级在 3.1 与 7.3。                                                                                                                                                                                                       |
| 2 零回归     | 有登记的例外     | 见下面「审阅结论」的第 1 条：既有测试共改了 16 条断言，都登记在第 10 节；改后 `compact-preserved-inputs.test.ts` 全部通过，`runtime-compact.test.ts` 只剩本机改动前就失败的 8 条基线用例。                                                                                                                                                                                                                                                                                                                                       |
| 3 轨迹可回查 | 达成               | core 的 `compact-transcript-archive.test.ts` 覆盖追加写入、字段、截断、端口抛错或拒绝时压缩照常完成、端口缺席、开关关闭、Microcompact 不写。bootstrap 的 `compact-transcript-host.test.ts` 用真实的 `createZCodeApp` 触发 `/compact`，断言文件落在 4.1 的路径上、下一次模型请求里的指针指向它，关闭归档后不写。真实模型的长会话没有实测，列在票 09 的手工核对清单里。 |
| 4 多轮防漂移 | 达成               | `compact-user-requests.test.ts`：连续三次 Full Compact 后第 1 轮的用户请求原话仍在区块里，两次压缩之间夹一次冷恢复也一样。`compact-prompt-antidrift.test.ts`：prompt 含七个段的标题和两条指示。手动 `/compact` 的摘要请求超长时会丢掉最旧几轮，其中的用户请求不进区块；这一点本文没有覆盖，已立后续票 10。                                                            |
| 5 降频与阈值 | 达成               | `post-compact-file-restore-budget.test.ts`：阈值 100_000 时预算是 25_000，另有 8_000 保底、50_000 封顶和拿不到阈值时的回退。`compact-policy-override.test.ts`、`microcompact-threshold-ratio.test.ts`：两个阈值覆盖项与比例的边界和越界回退。`compact-prompt-antidrift.test.ts`：配置指令与手动指令的合并顺序。                                                       |
| 6 仓库检查   | 部分达成           | `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过，新增的测试全部通过。`pnpm fmt:check` 在这台机器上对干净树就不过；受影响的既有测试套件里，与本 Issue 相关的失败只剩本机改动前就有的 9 条基线用例。                                                                                                                                                                         |

**审阅结论（2026-12-11，取代原来的「待用户决定」）**

独立审阅没有发现需要改行为的回归。审阅提出的三件事：两处设置区在保存失败时会留下未捕获的 rejection，已修（7.6）；手动 `/compact` 超长截断的归档范围，已立后续票 10；下面三项待决事项由用户决定。

1. **既有测试的例外（条件 2）。** 保留本文的行为，改断言，逐条登记在第 10 节，共 16 条。
   - `compact-policy.test.ts` 1 条：原断言「百分比覆盖被忽略」与 3.1 冲突，改成断言新行为（票 02）。
   - `runtime-compact.test.ts` 13 条、`compact-preserved-inputs.test.ts` 2 条：原断言「压缩后的请求全文不含压缩前的用户原话」与第 5、8 节「区块总是生成、正文原样保留」冲突。改成先去掉请求全文里的 User Requests 区块，再做原来的断言。实际是 15 条，不是原来数的 12 条：另外 3 条排在同一个用例里已经失败的断言后面，之前被挡住没有报出来。
   - 没有为此加开关。改后在本机复跑：`compact-preserved-inputs.test.ts` 8 条全部通过；`runtime-compact.test.ts` 98 条里 90 条通过，失败的 8 条都是改动前就失败的基线用例。
   - 另有 9 条既有用例在这台机器上改动前就失败，名单前后一致，没有改：`runtime-compact.test.ts` 8 条，`post-compact-file-restore.test.ts` 1 条。
2. **第 9.4 节**：关闭自动压缩后，上下文溢出时这一轮直接报错，要手动 `/compact` 才能恢复。接受，不改。
3. **第 9.6 节**：`microcompactEnabled` 默认 `false`，与产品 Issue 字段表里的 `true` 不同。接受，不改。

**实施时定下、审阅后已写回本文的细节**（来历在各票的 Comments）

- 回查指针放在摘要消息里，不放进 `compact-post-reminders.ts`，与产品 Issue 2.1 第 2 点写的落点不同（4.8）。轨迹在 `<storageRoot>/cli/transcripts/` 下，不在会话的 artifacts 目录里（4.1）。
- `buildCompactSummaryMessage` 新增 `transcript` 入参，原有的 `transcriptPath` 保留（4.8）；模板示例里有两处措辞以实施为准（6.3）。
- 子代理运行时继承 `compact` 配置和归档端口，它的 Full Compact 写进以子会话 ID 命名的文件（7.3）。
- 「全为默认值」是逐字段比较，不看字段组合后的实际效果（第 2 节）；两个开关只写「关闭」的方向（7.3）。
- 归档的截断细节和降级范围（4.4、4.7），设置页指令行的布局、被拒绝的草稿和保存失败时的处理（7.6），是实施时定的。

**审阅后保留、没有处理的已知缺口**

- 手动 `/compact` 的摘要请求超长时会丢掉最旧几轮，这些轮次不进摘要、轨迹和 User Requests 区块（4.5）。已立后续票 10，本版不改。

**2026-12-11 压测后修订（票 11）**

- 读取压测会话 `db.sqlite` 的压缩产物发现：摘要第 7 段把系统提示里每轮常驻注入的整篇全局 `AGENTS.md` 逐字抄录，约 2,000 token 的纯重复。第 7 段模板补「不重抄常驻规则」指示（6.2、6.3），其余段落与解析契约不动。票 11 见 `docs/issues/antigravity-style-compaction/11-commitments-no-resident-rules.md`。
- 工作流的子运行体继承了 `compact` 配置，但没有注入归档端口，它的 Full Compact 不归档（7.3）。接上要改 5～6 个 workflow 文件，没有立票。
- 删除会话不清理 `transcripts` 目录（4.1）。要不要清理没有定，列在票 09 的手工核对清单 M15。

### 状态所有者

| 关注点                                        | 所有者                                                                                            | 说明                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 设置 Schema、默认值、「是否全为默认值」的判定 | `@zcode/shared`（`packages/shared/src/app-runtime-preferences.ts`）                               | 与 `agentGuardrails` 同一文件、同一种做法，并列加一块 |
| 读取设置并下发                                | Host 的 `settingService`（`packages/services/src/node.ts` 的 `resolveSessionRuntimePreferences`） | 全为默认值时不下发 `contextCompaction`                |
| 协议结果字段                                  | `@zcode/shared`（`zcode-protocol/index.ts`、`protocol.ts`）                                       | 可选字段，带运行时校验                                |
| 设置到 Runtime `compact` 配置的映射           | CLI bootstrap 调用，映射函数放在 core（纯函数）                                                   | 会话创建、冷恢复时各读一次                            |
| 阈值、微压缩比例、压缩后文件恢复预算          | core `compact/policy.ts`、`compact/microcompact.ts`、`runtime/helpers/compact-post-reminders.ts`  | 每轮请求前按 Runtime 配置计算                         |
| transcript 归档                               | core 生成记录，宿主实现端口负责落盘                                                               | 端口缺席即跳过                                        |
| 摘要模板、自定义指令合并、User Requests 区块  | core `compact/prompt.ts`、`compact/user-requests.ts`、`runtime/methods/compact-active.ts`         | User Requests 由程序生成，不经模型转述                |
| 设置界面                                      | `@zcode/ui`（`ContextCompactionSettingsSection.tsx`）                                             | 实施票 08                                             |

## 1. 要解决的问题

对照 Antigravity 的上下文管理，当前实现有五个具体缺口：

1. Full Compact 之后只剩一段摘要文本，被压掉的早期接口签名、文件细节和用户原话没法按需回查。多轮「摘要的摘要」必然失真。
2. 历史用户指令和硬约束完全靠模型转述，没有程序化保底。
3. 压缩后文件恢复的总预算写死 50_000 token。阈值设得低时，刚压完就被回填一大半，很快再次撞线。
4. 微压缩的触发比例写死 0.9，紧贴全量压缩线，起不到「提前清理、延后 Full Compact」的作用。
5. `thresholdPercentOverride` 已经声明但没有生效；缺固定 token 阈值，也缺持久化的自定义保留指令。

对应的手段分别是：transcript 归档（第 4 节）、User Requests 区块加七段式模板（第 5、6 节）、动态恢复预算（第 3.3 节）、可配置的微压缩比例与阈值覆盖（第 3.1、3.2 节）、设置块 `contextCompaction` 与透传链路（第 2、7 节）。

## 2. 配置字段

设置文件里新增可选块 `contextCompaction`。九个字段都可选，缺席时按下表的默认值补齐。

| 字段                                | 类型                                     | 范围              | 默认值             | 生效条件                                                                                                             |
| ----------------------------------- | ---------------------------------------- | ----------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `autoCompactEnabled`                | boolean                                  | —                 | `true`             | `false` 时映射为 `compact.enabled: false`：关闭自动压缩、溢出后的恢复压缩和微压缩；手动 `/compact` 不受影响          |
| `autoCompactThresholdMode`          | `"default"` \| `"percent"` \| `"tokens"` | —                 | `"default"`        | `percent` 映射为 `thresholdPercentOverride`；`tokens` 映射为 `thresholdTokensOverride`；`default` 两个覆盖项都不映射 |
| `autoCompactThresholdPercent`       | integer                                  | 30～100           | `85`               | 仅 `autoCompactThresholdMode = "percent"` 时生效                                                                     |
| `autoCompactThresholdTokens`        | integer                                  | 16_000～1_000_000 | `140_000`          | 仅 `autoCompactThresholdMode = "tokens"` 时生效；与默认有效阈值取小                                                  |
| `microcompactEnabled`               | boolean                                  | —                 | `false`（见 9.6）  | `true` 时映射为 `compact.microcompact.enabled: true`                                                                 |
| `microcompactThresholdRatio`        | number                                   | 0.3～0.95         | 缺省（运行时 0.9） | 仅 `microcompactEnabled = true` 时有意义；缺省时运行时按 0.9                                                         |
| `microcompactKeepRecentToolResults` | integer                                  | 1～20             | `5`                | 仅 `microcompactEnabled = true` 时有意义                                                                             |
| `archiveTranscriptOnCompact`        | boolean                                  | —                 | `true`             | `false` 时映射为 `compact.archiveTranscript: false`，Full Compact 不归档                                             |
| `customCompactInstructions`         | string                                   | 最多 2000 字符    | `""`               | 去掉首尾空白后非空时，映射为 `compact.customInstructions`                                                            |

说明：

- 范围在 Schema 层校验，越界值和未知字段都被拒绝，不写入。core 的策略函数对越界值再做一次防御：视为未配置（第 3 节）。
- `autoCompactThresholdPercent` 与 `autoCompactThresholdTokens` 的默认值只在对应模式下才有意义。恢复默认会把模式一并重置为 `default`，所以这两个数在用户主动切换模式之前不起作用。
- **全为默认值时 Host 不下发这个块**（第 7 节）。按上表，全默认块映射出的 Runtime `compact` 配置是空的，所以「不下发」和「下发一个全默认的块」等价。
- 字段名与 Runtime 配置的对应关系见第 7.3 节。设置页只在界面里显示 `microcompactThresholdRatio` 的初始值 0.9，不把它写进设置文件。
- 「全为默认值」是逐字段与默认值比较，不看字段组合之后的实际效果。阈值模式还是 `default` 时把百分比改成 70 也算非默认，Host 会下发；7.3 的映射在 `default` 模式下不用这个百分比，运行时没有影响。`microcompactThresholdRatio` 只有缺席算默认，显式写 0.9 也下发。`customCompactInstructions` 与空串精确比较，不 trim。

## 3. 压缩策略

### 3.1 自动压缩阈值

基础阈值不变：`base = max(0, 有效上下文窗口 − buffer)`，即 `getAutoCompactThreshold` 现在的算法。

| 覆盖项                            | 范围              | 有效阈值的算法                |
| --------------------------------- | ----------------- | ----------------------------- |
| 无                                | —                 | `base`（与改动前一致）        |
| `thresholdPercentOverride`        | 30～100           | `floor(base × percent / 100)` |
| `thresholdTokensOverride`（新增） | 16_000～1_000_000 | `min(tokens, base)`           |
| 两个同时存在                      | —                 | 两者取小                      |

- 越界、`NaN`、`Infinity` 一律视为未配置，回到 `base`。有效阈值任何时候都不超过 `base`，也就不会突破模型的有效窗口。
- `AutoCompactDecision.thresholdPercent` 返回**实际生效**的百分比：有效阈值相对 `base` 的百分比，四舍五入到 0～100 的整数；`base` 为 0 时取 100。没有覆盖项时恒为 100，与现在一致。`shouldAutoCompact` 里写死的 `DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT`（`policy.ts:108`）改由这里计算。
- 两个覆盖项都写在 `AutoCompactPolicyConfig` 上，生效点在 `getAutoCompactThreshold`（`policy.ts:89`）。这样 `resolveAutoCompactPolicyConfig`（`runtime/methods/model-token-limits.ts:23`）、自动压缩判定、微压缩阈值推导和遥测拿到的都是同一个有效阈值。

### 3.2 微压缩

- `LocalMicrocompactPolicyConfig` 新增 `thresholdRatio?: number`，范围 0.3～0.95。**缺省是 0.9**：`DEFAULT_MICROCOMPACT_THRESHOLD_RATIO` 的值不改，只有显式配置才用配置值；越界回退 0.9。
- `buildDefaultMicrocompactThreshold(autoCompactThreshold, thresholdRatio?)`：`ratioThreshold = floor(autoCompactThreshold × ratio)`，再与 `autoCompactThreshold − 2000` 取小。后半段的缓冲与改动前一致。
- 传进去的 `autoCompactThreshold` 是 `getAutoCompactThreshold(config)` 的结果，也就是含覆盖项的有效阈值。用户把全量阈值调低后，微压缩阈值跟着走。
- 既有的显式 `microcompact.thresholdTokens` 优先于比例推导，不变。
- `keepRecentToolResults`：整数 1～20，默认 5；越界回退 5。
- 微压缩仍然要 `compact.microcompact.enabled === true` 才运行；`compact.enabled === false` 时整体不运行。这两点都不变。
- 传递点：`runtime/methods/microcompact.ts:96–102` 的 `resolveLocalMicrocompactConfig` 把 `config.microcompact?.thresholdRatio` 作为第二个参数传给 `buildDefaultMicrocompactThreshold`。

### 3.3 压缩后文件恢复预算

压缩后补回文件的总预算从写死的 50_000 改为：

```text
budget = max(8000, min(50000, floor(T × 0.25)))
```

- `T` 是本次压缩生效的自动压缩阈值：
  - 自动压缩：`options.autoCompactThreshold`（`compact.ts` 传进来的 `decision.threshold`）。
  - 手动 `/compact` 与溢出后的恢复压缩：这两个路径现在不传 `autoCompactThreshold`。恢复入口拿不到时，用 `getAutoCompactThreshold(resolveAutoCompactPolicyConfig(runtime, model))` 现算，`model` 取本次压缩用的模型。
  - 现算也拿不到（没有模型，或算出的阈值不大于 0）：回退 50_000。
- 三种触发方式用同一个公式。用户把阈值设成 100K 之后，手动压缩同样不该一次回填 50K。
- 单文件上限 5_000 token、最多 5 个文件（`POST_COMPACT_MAX_FILE_TOKENS`、`POST_COMPACT_MAX_FILES`）不变。
- 调用方显式传了 `maxTotalTokens` 时以传值为准。`buildPostCompactFileRestore`（`compact-post-reminders.ts:45`，默认值在 `:61`）只在没传时才用上面的动态值，既有测试直接传预算的用法不受影响。
- 默认窗口下这个变化不触发：以 200K 窗口为例，`base` 是 166_000，预算是 41_500；而单文件 5K、最多 5 个文件，实际总量最多 25_000。只有阈值低于约 100K 时总预算才开始起作用。

## 4. transcript 归档

### 4.1 谁写、写到哪里

- core 只依赖一个可选端口 `CompactTranscriptPort`，由宿主实现并在会话创建时注入。**端口缺席就跳过归档**，不报错。core 不拼磁盘路径，也不借 `ToolArtifactStorePort` 写非产物文件。
- 端口声明：`apps/zcode-cli/packages/contracts/src/interfaces/compact-transcript.port.ts`；经 `runtime/deps.ts` 再导出；`AgentRuntimeDeps`（`runtime/types.ts`，挨着 `artifactStore?`）上加可选字段 `compactTranscript?`，`AgentRuntimeInternal` 同步镜像，在 `agent-runtime.ts` 里赋值。做法与 `artifactStore` 一致。
- 路径由宿主决定并返回给 core。宿主的约定：沿用现有的 `<storageRoot>/cli/<类别>/<sanitizePathSegment(sessionId)>/`，类别目录用 `transcripts`，文件名 `transcript.jsonl`。工具产物现在用的是同一个约定下的 `artifacts` 类别（`packages/bootstrap/src/app/create-app.ts:545`）。`storageRoot` 的来源和会话删除时的清理，票 07 已核对：根目录是 `storage.dir`（环境变量 `ZCODE_STORAGE_DIR`，其次是项目配置、全局配置）；会话删除不连带清理 `transcripts` 目录，要不要清理没有定。
- 这个文件与两样东西无关，不要混在一起：Hook 输入用的临时 `transcript.jsonl`（`core/src/hooks/configured-runner-input.ts`），以及 CLI 非交互模式输出的 transcript。

### 4.2 端口形态

```ts
export interface CompactTranscriptRecord {
  startsTurn: boolean; // 一轮的第一条记录
  timestamp: string; // ISO 8601，UTC
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolCalls?: readonly { id: string; name: string; input: string }[]; // 仅 assistant
  toolCallId?: string; // 仅 tool
  toolName?: string; // 仅 tool
  truncated?: boolean; // 仅在截断时出现
  originalChars?: number; // 仅在截断时出现
  artifactPath?: string; // 仅在工具结果带落盘路径时出现
}

export interface CompactTranscriptPort {
  appendCompactTranscript(
    input: { sessionId: string; records: readonly CompactTranscriptRecord[] },
  ): Promise<{ path: string; archivedTurnCount: number }>;
}
```

宿主负责给每条记录补上 `turnIndex` 并落盘。文件里每行是一个 JSON 对象，一行一条记录，只追加，不改写已有行。

### 4.3 每行的字段

```jsonl
{"turnIndex":3,"timestamp":"2026-12-10T08:01:02.000Z","role":"user","startsTurn":true,"text":"帮我把恢复预算改成动态的"}
{"turnIndex":3,"timestamp":"2026-12-10T08:01:05.000Z","role":"assistant","text":"先看一下恢复入口。","toolCalls":[{"id":"call_1","name":"Read","input":"{\"file_path\":\"a.ts\"}"}]}
{"turnIndex":3,"timestamp":"2026-12-10T08:01:06.000Z","role":"tool","toolCallId":"call_1","toolName":"Read","text":"…前 2000 个字符…","truncated":true,"originalChars":48213,"artifactPath":"C:\\…\\artifacts\\s1\\output.txt"}
```

| 字段                         | 说明                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turnIndex`                  | 每行都带。轮序号从 1 起，由宿主按 `startsTurn` 累加：`startsTurn` 为 `true` 的记录让序号加一。`startsTurn` 只在为 `true` 时写进行里，为 `false` 时不写这个字段 |
| `timestamp`                  | 条目自带的 `time` 转成 ISO 8601 UTC；条目没有 `time` 时用本次归档时间                                                                              |
| `role`                       | `user` 真实用户消息；`assistant` 模型消息；`tool` 工具结果；`system` 运行时合成的 user 侧消息（上一条压缩摘要、共享上下文、中断标记、续写标记）    |
| `text`                       | `user`、`assistant`：文本块用 `\n` 连接。`assistant` 的推理内容不进轨迹。`tool`：工具结果正文（可能已截断）                                        |
| `toolCalls`                  | 仅 `assistant`。`input` 是工具入参 `JSON.stringify` 后的字符串，超过 1_000 字符时截断                                                              |
| `toolCallId`、`toolName`     | 仅 `tool`。结果消息上取不到 `toolName` 时，回看本批次里同一个 `toolCallId` 的工具调用                                                              |
| `truncated`、`originalChars` | 仅在 `text` 被截断时出现。`originalChars` 是截断前的字符数                                                                                         |
| `artifactPath`               | 仅在工具结果带落盘路径时出现                                                                                                                       |

`role` 的判定：`message.role === "user"` 且 `metadata.source === "real_user"` 的条目记为 `user`，并带 `startsTurn: true`；`message.role === "user"` 的其他条目记为 `system`；附件条目（`RuntimeAttachmentEntry`）不归档。

### 4.4 截断预览

| 内容                     | 上限       | 超出时                                                                                             |
| ------------------------ | ---------- | -------------------------------------------------------------------------------------------------- |
| 用户消息正文             | 不截断     | —                                                                                                  |
| `system`、assistant 正文 | 4_000 字符 | 保留开头，结尾加 `\n…[truncated: showing 4000 of N characters]`，并置 `truncated`、`originalChars` |
| 工具结果正文             | 2_000 字符 | 同上，标记里的数字换成 2000                                                                        |
| 工具入参                 | 1_000 字符 | 截断后以 `…[truncated]` 结尾，不另加字段                                                           |

用户消息里的 `<system-reminder>…</system-reminder>` 块是运行时注入的，归档前去掉。去掉后正文为空的真实用户消息仍然要写出这一条（带 `startsTurn: true`），否则这一轮不会被计数。

落盘路径：工具结果超预算时，`tool/executor/result-serialization.ts:218` 会在正文末尾追加 `[Tool output truncated by resultBudget: artifactPath=<路径>, originalBytes=…]`。归档时把这里的 `<路径>` 解析出来写入 `artifactPath`；截断预览必须完整保留这一条提示，不能把它截掉。

实施时定下的细节（票 05，审阅后写回）：

- 带落盘提示的工具结果被截断时，正文只占「2000 − 提示长度」个字符，提示完整保留在预览末尾；`originalChars` 写截断前的原文字符数。
- `message.role === "system"` 的消息条目按 `system` 记录并截断。这种条目属于会话前缀，正常不进 `entriesToSummarize`。
- 用户消息只去掉 `<system-reminder>` 块，其余原样：不 trim，不统一换行。
- artifact 策略的 `<persisted-output>` 信封（`Full output saved to: <path>`）不解析出 `artifactPath`；路径在正文开头，截断预览里仍然看得到。
- 工具入参没有入参时 `input` 为空串；`JSON.stringify` 抛错时退回 `String()`。

### 4.5 追加时机与范围

- 时机：每次 Full Compact，在 `persistCompactSummary`（`compact-active.ts:718`）**之前**追加。先归档、后持久化：持久化失败时轨迹里可能多一段，但不会出现「历史已经被压掉、轨迹里却没有」的空洞。
- 范围：只归档 `entriesToSummarize`，也就是本次真正被摘要的那批条目，与边界里 `summarizedMessageCount` 的口径一致。摘要重试导致这批条目被重新选取时，以最后一次为准。
- 已知缺口：手动 `/compact` 的摘要请求超长时会走截断兜底（`compact-active.ts` 的 `truncateEntriesAfterPromptTooLong`），把最旧的若干轮从摘要请求里丢掉。这批轮次压缩后同样移出历史，但不在 `entriesToSummarize` 里，所以既不进摘要，也不进轨迹和 User Requests 区块。自动与溢出恢复不走这个兜底。已立后续票 10，本版不改。
- 手动、自动、溢出恢复三条路径都经过 `compactActiveConversationImpl`，所以都会归档。Microcompact 不归档。
- 归档结果里的 `path` 和 `archivedTurnCount` 立刻用于拼接摘要消息（4.6），所以归档要排在摘要消息构建（`compact-active.ts:656`）之前。完整顺序：生成摘要 → 补回文件 → 归档 → 构建摘要消息 → 持久化。
- 开关：`compact.archiveTranscript === false` 时不归档。字段声明在 `AutoCompactPolicyConfig` 上，缺省即开启。

### 4.6 已归档轮次数与幂等

- 「一轮」从一条真实用户消息开始，到下一条真实用户消息之前结束。
- `archivedTurnCount` 是追加完成后文件里最大的 `turnIndex`，也就是文件里出现过的不同轮数。
- **尾部重叠去重**：持久化失败或压缩被取消之后，下一次压缩会把同一段历史重新归档。宿主实现按「新批次的开头」与「文件末尾」逐条比对 `role`、`toolCallId`、`text`，相同的前缀整段跳过。这样文件里不会出现重复行，轮数也不会多算。比对只需要文件末尾的若干行，不需要每次读整个文件。
- 边界情况：两次压缩之间发生过 rewind，重叠可能只剩中间一段，这时文件里会留下重复记录。可以接受，不做处理。

### 4.7 失败降级

端口抛错或返回的 Promise 被拒绝时：记一条 warn 日志（`compact.transcript.archive_failed`，带 `sessionId`、记录条数、错误信息），压缩照常完成，摘要消息里不带轨迹指针。不重试，不向用户报错。生成记录与调用端口在同一个 `try` 里，生成记录时抛错（例如工具入参无法序列化）也按同样方式降级。整批没有可归档的记录时不调用端口。

### 4.8 回查指针

归档成功后，摘要消息里带一段指针，由 `buildCompactSummaryMessage`（`compact/prompt.ts:174`）拼进去：

```text
A transcript of the earlier conversation is archived at: <path> (<N> turns archived so far, one JSON object per line). If you need to confirm an early interface definition, a file name, a constraint, or the user's exact words, Read or search that file instead of guessing from the summary.
```

实现上给 `buildCompactSummaryMessage` 加可选入参 `transcript?: { path: string; archivedTurnCount: number }`，输出上面这段。指针排在摘要正文之后、`suppressFollowup` 那段之前。原有的 `transcriptPath` 选项保留不动：它在生产代码里没有调用方，只被一条既有用例使用，去掉就要改那条断言。（2026-12-11 审阅后按实施写回，初稿写的是把它改名。）

放在摘要消息里而不是 `compact-post-reminders.ts` 的附件里，理由有三：不需要新增附件来源和排序规则；摘要消息正文本来就随摘要一起持久化，冷恢复读回的字节相同；只需要改一处调用。

## 5. User Requests 区块

### 5.1 目的与来源

每次 Full Compact 由代码直接生成一个区块，列出被压缩历史里用户说过的话，不让模型转述。来源有两处：

1. **继承**：被压缩历史里的上一条压缩摘要消息，从它的正文里解析出同名区块。
2. **新增**：本次 `entriesToSummarize` 里的真实用户消息。

真实用户消息的判定：`RuntimeMessageMessageEntry`，`message.role === "user"`，且 `metadata.source === "real_user"`。工具结果、附件条目、`legacy_synthetic`、`interrupt_marker`、`output_token_continuation`、`shared_context` 都不算。没有 `source` 字段的条目也不算。

正文取法：取文本部分，去掉 `<system-reminder>…</system-reminder>` 块，统一换行符，去掉首尾空白。处理后为空的不收（只有图片或只有注入提醒的消息）。正文在区块里按原样保留，包括换行。

### 5.2 继承的载体

- 不新增持久化字段，`CompactBoundaryPayload` 不变。
- 「上一条摘要消息」的判定：被压缩历史里满足下面三个条件的最后一条——`message.role === "user"`、`metadata.source === "legacy_synthetic"`、正文以 `This session is being continued from a previous conversation` 开头。
- 区块只存在于模型可见的摘要消息正文（`summaryMessageContent`）里。这段正文作为摘要记录的文本 part 持久化，冷恢复时原样读回，下一次压缩时就能从历史里解析出来。UI 展示用的摘要正文（`persistedSummary`）里没有这个区块。

### 5.3 区块格式

```text
# User Requests (Chronological)
1. 帮我创建一个分支
2. 切到这个分支
3. 第一行
   第二行
   空行写成只有空格的一行
```

- 第一行是标题，必须整行等于 `# User Requests (Chronological)`。
- 每条请求一行，格式 `N. 正文`，`N` 从 1 连续编号。正文里的换行渲染成续行：每行前面加 3 个空格。正文里的空行渲染成只有 3 个空格的行。
- 区块内没有空行。区块与后面的内容之间空一行。
- 解析规则与渲染对称：标题行之后，匹配 `^(\d+)\. (.*)$` 的是新的一条；以空格开头的是续行，去掉开头 3 个空格后接上一条；遇到空行或顶格的非条目行，区块结束。

### 5.4 去重、保序与上限

按顺序执行：

1. 继承的列表在前，本次新增的按时间顺序接在后面。
2. 正文完全相同（规范化之后比较）的请求合并成一条，位置取**最后一次**出现的地方。用户在后期重申的要求，不会因为上限被当成旧请求丢掉。
3. 单条正文超过 500 token 时截断（按本地字符估算，与上下文 token 估算同一口径），结尾加 `…[truncated]`。
4. 超过 20 条时只留最近的 20 条。
5. 总量超过 2_000 token 时，从最旧的一条开始丢，直到满足为止。最新的一条总是保留。
6. 重新从 1 连续编号。

这些上限是模块常量，不做成设置项。

实施细节（票 04）：「取文本部分」只取 `type === "text"` 的块，图片和附件的占位符不算；单条 500 token 的上限把 `…[truncated]` 标记算在内（正文预算 496），继承回来的已截断条目不会再截一次；总量按各条正文估算 token 之和计，不含编号和缩进。

### 5.5 位置与接口

- 位置：摘要消息的开场说明之后、摘要正文之前（格式化后的摘要以 `Summary:` 开头，也就是 `<summary>` 之前）。
- 接口：新增纯函数模块 `compact/user-requests.ts`，经 `compact/index.ts` 导出。输入是被压缩的历史条目，输出是区块文本；没有内容时返回空。`buildCompactSummaryMessage` 增加一个可选入参接收它。
- 不传这个入参时，`buildCompactSummaryMessage` 的输出必须与改动前逐字节相同。`runtime-compact.test.ts:414–423` 钉住了 `covers the earlier portion of the conversation.\n\n${formatted}` 这段相邻关系。

## 6. 七段式摘要模板与自定义指令

### 6.1 外层契约不变

- 输出仍然是 `<analysis>…</analysis>` 加 `<summary>…</summary>`，回复是纯文本，不调用工具。
- `selectCompactSummaryText`、`hasCompactSummaryBlock`、`formatCompactSummary`（`prompt.ts:125`、`:144`、`:149`）不改。清洗后的摘要仍然是 `Summary:\n<内容>`。
- `NO_TOOLS_PREAMBLE`、`NO_TOOLS_TRAILER` 和 `buildCompactPrompt` 的拼接方式不改。

### 6.2 七个段

| #   | 标题                                 | 要写的内容                                                           |
| --- | ------------------------------------ | -------------------------------------------------------------------- |
| 1   | `Task Overview`                      | 用户的核心目标，以及做到什么程度算完成                               |
| 2   | `Progress`                           | 已经提交的 commit（哈希加一句话说明）；工作区里还没提交的改动        |
| 3   | `Key Findings & Verified Interfaces` | 核实过的文件路径、接口或方法签名、关键约束、必须跨文件保持一致的规则 |
| 4   | `Errors & Fixes`                     | 遇到的报错、根因、已经验证过的修复                                   |
| 5   | `Active Context`                     | 正在改的文件、当前分支、**必须保留的工作区未提交脏文件**             |
| 6   | `Next Steps`                         | 紧接着当前任务的下一步                                               |
| 7   | `Commitments & Hard Constraints`     | 用户明确要求或禁止的事项、部署边界、验证标准；不重抄常驻注入的全局规则（2026-12-11 补） |

三条必须写进模板的指示：

1. **继承**：对话里已经有上一次压缩的摘要时，把它当作对话的一部分。尚未被取消或取代的约束、已经验证过的接口、必须保留的未提交文件清单，都要带进新摘要，不得静默丢弃。只有摘要之后的对话表明某一项已经不成立时才可以去掉，并且要在摘要里说明。
2. **不粘贴源码**：摘要里不要粘贴大段源码或长文件内容。代码位置写成「文件路径 + 符号名或行号范围」。
3. **不重抄常驻规则**（2026-12-11 压测后补，票 11）：第 7 段只记用户在本会话对话里明确提出、或由前次摘要继承的约束。系统提示与 `AGENTS.md` 类指令文件的内容每轮都会完整重新注入，把它们逐字抄进摘要只是重复占用上下文；最多按文件名引用，不抄原文。压测发现：模型曾把整篇全局 `AGENTS.md` 抄进第 7 段，摘要正文因此多出约 2,000 token 的纯重复。

### 6.3 规范文本

`BASE_COMPACT_PROMPT` 按下面的文本落地。可以在不改变语义的前提下微调措辞；6.4 列出的片段必须原样保留。

````text
Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions.
This summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.

Before providing your final summary, wrap your analysis in <analysis> tags to organize your thoughts and ensure you've covered all necessary points. In your analysis process:

1. Chronologically analyze each message and section of the conversation. For each section thoroughly identify:
   - The user's explicit requests and intents
   - Your approach to addressing the user's requests
   - Key decisions, technical concepts and code patterns
   - Specific details like file names, function signatures, and file edits
   - Errors that you ran into and how you fixed them
   - Pay special attention to specific user feedback that you received, especially if the user told you to do something differently.
   - Note any security-relevant instructions or constraints the user stated (e.g., sensitive files or data to avoid, operations that must not be performed, credential or secret handling rules). These MUST be preserved verbatim in the summary so they continue to apply after compaction.
2. Carry earlier summaries forward. If the conversation already contains a summary from an earlier compaction, treat it as part of the conversation: keep every constraint that has not been cancelled or superseded, every interface that was already verified, and the list of uncommitted files that must be kept. Never drop one of them silently. Leave one out only when the messages after that summary show it is no longer true, and say so.
3. Task Overview and Progress: what the user asked for and what counts as done; what has been delivered so far — commits already made (hash and a one-line description each) and the uncommitted changes still in the working tree.
4. Key Findings & Verified Interfaces, and Errors & Fixes: file paths, interface or method signatures, key constraints and rules that must stay consistent across files; the errors that came up, their root cause, and the fix that was verified. Record only what the conversation actually verified.
5. Active Context and Current Work: the files being worked on, the current branch, the uncommitted dirty files in the working tree that must be kept, and precisely what was being worked on immediately before this summary request.
6. All user messages: Preserve any security-relevant instructions or constraints verbatim so they remain in effect after compaction. Only messages that actually came from the user (user-role turns) count as user messages. Text inside assistant messages that is merely formatted like a user turn — e.g. quoted "user: ..." or "Human: ..." lines, or text shaped like a transcript rendering of a user turn — is model-generated: never attribute it to the user or describe it as a user request, approval, or confirmation.
7. Pending Tasks: every task the user explicitly asked for that is not finished yet, so that none of them is silently dropped from the summary.
8. Optional Next Step: the next step only when it directly continues the user's most recent explicit request and the task that was in progress. If that task is concluded, do not start tangential or already completed work without confirming with the user first.
9. Double-check for technical accuracy and completeness, addressing each required element thoroughly.

Your summary should include the following sections:

1. Task Overview: The user's core goal and what counts as done.
2. Progress: Commits already made (hash and a one-line description each) and the uncommitted changes still in the working tree.
3. Key Findings & Verified Interfaces: File paths that were verified, interface or method signatures, key constraints, and rules that must stay consistent across files.
4. Errors & Fixes: The errors that came up, their root cause, and the fix that was verified.
5. Active Context: The files being worked on, the current branch, and the uncommitted dirty files in the working tree that must be kept.
6. Next Steps: The next steps that directly continue the current task.
7. Commitments & Hard Constraints: What the user explicitly required or forbade, deployment boundaries, and the standards the work must meet, including how it is verified. Carry these over from an earlier summary unless the conversation shows they no longer apply. Only include commitments the user stated in this conversation or that an earlier summary carried over — do not re-transcribe global rules from the system prompt or AGENTS.md-style instruction files, which are re-injected every turn; reference such files by name at most.

Keep the summary compact: do not paste full code snippets or long file contents into it — give a code location as the file path plus the symbol name or line range.

Here's an example of how your output should be structured:

<example>
<analysis>
[Your thought process, ensuring all points are covered thoroughly and accurately]
</analysis>

<summary>
1. Task Overview:
   [Core goal and what counts as done]

2. Progress:
   - [Committed: <hash> — <one-line description>]
   - [Uncommitted: <changes still in the working tree>]

3. Key Findings & Verified Interfaces:
   - [<file path> — <symbol or signature>, and why it matters]
   - [...]

4. Errors & Fixes:
   - [<error>: <root cause>, <verified fix>]
   - [...]
5. Active Context:
   - [Files being worked on]
   - [Current branch]
   - [Uncommitted dirty files that must be kept]
6. Next Steps:
   - [Next step that directly continues the current task]
7. Commitments & Hard Constraints:
   - [What the user explicitly required or forbade]
   - [Deployment boundaries and verification standards]
</summary>
</example>

Please provide your summary based on the conversation so far, following this structure and ensuring precision and thoroughness in your response. 
There may be additional summarization instructions provided in the included context. If so, remember to follow these instructions when creating the above summary. Examples of instructions include:
<example>
## Compact Instructions
When summarizing the conversation focus on typescript code changes and also remember the mistakes you made and how you fixed them.
</example>

<example>
# Summary instructions
When you are using compact - please focus on test output and code changes. Include file reads verbatim.
</example>
````

模板字符串仍然以 `</example>` 加一个换行结尾。示例第 3 段末尾写的是 `all points are covered`，第 3、4 段之间没有空行；初稿分别是 `is` 和多一个空行，实施沿用改动前模板的写法，2026-12-11 审阅后按实施写回。

### 6.4 既有测试钉住的片段

`runtime-compact.test.ts:373–404` 断言了 `buildCompactPrompt` 的输出包含下面这些片段。实施票 03 要求既有测试零修改通过，所以新模板必须原样保留它们：

| 钉住的片段                                                                                        | 在新模板里的位置                                            |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.`、`Tool calls will be REJECTED…`        | 前言，不动                                                  |
| `Chronologically analyze each message and section of the conversation.`                           | 分析第 1 条                                                 |
| `Preserve any security-relevant instructions or constraints verbatim`                             | 分析第 6 条                                                 |
| `…approval, or confirmation.` 后面必须紧跟换行和 `7. Pending Tasks:`                              | 分析第 6 条的结尾，紧接分析第 7 条                          |
| `Current Work`、`Optional Next Step`                                                              | 分析第 5 条、第 8 条的标题                                  |
| `full code snippets`                                                                              | 「不粘贴源码」那一句                                        |
| `Here's an example of how your output should be structured:`                                      | 示例之前，不动                                              |
| `There may be additional summarization instructions provided in the included context.`            | 结尾段，不动                                                |
| `</example>` 后面是两个空行再接 `Additional Instructions:` 或 ` REMINDER: Do NOT call any tools.` | 模板以 `</example>\n` 结尾，`buildCompactPrompt` 的拼接不动 |

原来的第 6～9 节（`All user messages`、`Pending Tasks`、`Current Work`、`Optional Next Step`）因此挪进了分析部分的检查清单，排在第 6～8 条；`<summary>` 里换成七个段。这是为了让归属说明那条断言不用改。分析清单的条目数和顺序是规范的一部分。

### 6.5 自定义指令的来源与合并

手动 `/compact <text>` 的实际入口，沿调用链核对如下：

```text
runtime/helpers/commands.ts:5        parseCompactCommand(input)   "/compact <text>" → <text>；"/compact" → undefined
runtime/methods/turn.ts:179          compactInstructions = typedText ? null : parseCompactCommand(input)
runtime/methods/turn.ts:442–459      命中斜杠命令 → executeManualCompact(input, compactInstructions, …)
runtime/methods/compact.ts:40        executeManualCompact(this, input, customInstructions, …)
runtime/methods/compact.ts:81–82     this.compactActiveConversation(customInstructions, …)
runtime/methods/compact-active.ts:106 compactActiveConversation(this, customInstructions, …)
runtime/methods/compact-active.ts:301 buildCompactPrompt(customInstructions)        ← 合并点
```

桌面端的「压缩」请求在 `packages/bootstrap/src/zcode-protocol/server-operations.ts:2436` 被拼成 `/compact <instructions>`，走的是同一个入口。`turn.ts` 里没有 `buildCompactPrompt` 的调用，产品 Issue 里写的 `turn.ts:179` 是斜杠命令的解析处。

合并规则：

- 配置的指令是 `config.compact.customInstructions`（C-07 由设置填充，C-03 只管 core 的读取与合并），手动的指令是上面传进来的 `customInstructions`。
- **配置的在前，手动的在后**，中间空一行，合并后只拼一次，仍然走 `buildCompactPrompt` 现有的 `Additional Instructions:` 区块。排在后面的指令与前面的冲突时，模型倾向听后面的，所以手动的更优先。
- 两处都没有（去掉首尾空白后为空）时不产生指令区块，`buildCompactPrompt` 的输出与不带指令时逐字节相同。
- 合并在 `compact-active.ts:301` 做一次，自动、手动、溢出恢复三条路径都覆盖。
- 边界里的 `customInstructions` 是布尔值（`contracts/src/compact/index.ts:219`，表示本次是否带了指令），合并后的指令非空即为 `true`。这个字段和 Schema 都不变。
- 合并用一个纯函数 `mergeCompactInstructions(configured, manual)`，放在 `compact/prompt.ts`。

## 7. 配置透传链路与生效时机

### 7.1 约束

- 设置块是可选的。旧设置文件里没有 `contextCompaction` 时，解析结果与改动前完全一致。
- 全为默认值时 Host 不下发这个字段，旧版 CLI 收到的协议字节不变。
- `agentGuardrails` 占着同一批文件。并列加一块，不改它的任何一行。

### 7.2 链路

```text
设置页（@zcode/ui）
  → AppSettings.contextCompaction（Schema 与默认值：packages/shared/src/app-runtime-preferences.ts）
  → 设置与补丁校验（packages/shared/src/validationAppSettings.ts）
  → Host 读取并下发（packages/services/src/node.ts，resolveSessionRuntimePreferences）
  → 协议结果字段（packages/shared/src/zcode-protocol/index.ts 的 zcodeSessionRuntimePreferencesResultSchema）
  → 类型（packages/shared/src/protocol.ts）
  → CLI bootstrap（server-types.ts、server-operations.ts、app/runtime-config.ts）
  → Runtime 配置 compact（core）
  → 策略：每轮请求前 resolveAutoCompactPolicyConfig 读取
```

各处的落点，按护栏字段的做法一一对应（行号是 2026-12-10 带护栏改动的工作区的行号，开工时复核）：

| 层                       | 文件                                             | 护栏的落点                               | 压缩要做的事                                                                   |
| ------------------------ | ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------ |
| Schema、默认值           | `packages/shared/src/app-runtime-preferences.ts` | Schema `:75`、默认值 `:87`、判定 `:99`   | 并列加 `contextCompactionSettingsSchema`、默认值、`isContextCompactionDefault` |
| 设置与补丁校验           | `packages/shared/src/validationAppSettings.ts`   | `:600`、`:708`                           | 两处各加一个可选字段                                                           |
| 协议结果                 | `packages/shared/src/zcode-protocol/index.ts`    | 导入 `:91`、Schema `:2209`、字段 `:2219` | 给 `zcodeSessionRuntimePreferencesResultSchema` 加可选的 `contextCompaction`   |
| 类型                     | `packages/shared/src/protocol.ts`                | `:391`                                   | 同步类型                                                                       |
| 是否下发                 | `packages/services/src/node.ts`                  | `:2668`、`:2680–2682`                    | 全为默认值时不下发                                                             |
| 会话记录                 | bootstrap `zcode-protocol/server-types.ts`       | `:105`                                   | 会话记录上保存 `contextCompaction`                                             |
| 启动偏好、解析、旁路会话 | bootstrap `zcode-protocol/server-operations.ts`  | `:213`、`:3801`、`:3774`                 | 各加一个字段；旁路会话沿用父会话的值                                           |
| 写进 Runtime 配置        | 同上，两处创建点                                 | `:3927–3928`、`:4054–4055`               | 调用映射函数，结果写进 `compact`                                               |
| Runtime 配置             | bootstrap `app/runtime-config.ts`                | `:293`                                   | 按需同步                                                                       |

### 7.3 设置到 Runtime 配置的映射

映射函数是 core 里的纯函数（`compact/settings-mapping.ts`，经 `compact/index.ts` 导出），由 bootstrap 在组装 Runtime 配置时调用。Runtime 配置不新增承载原始设置的字段，`AgentRuntimeConfig.compact?: AutoCompactPolicyConfig` 的类型不变。入参类型在 core 里按结构声明，不为此新增 core 到 `@zcode/shared` 的依赖。

| 设置                                          | Runtime `compact` 配置                                  |
| --------------------------------------------- | ------------------------------------------------------- |
| `autoCompactEnabled === false`                | `enabled: false`                                        |
| `autoCompactThresholdMode = "percent"`        | `thresholdPercentOverride: autoCompactThresholdPercent` |
| `autoCompactThresholdMode = "tokens"`         | `thresholdTokensOverride: autoCompactThresholdTokens`   |
| `autoCompactThresholdMode = "default"` 或缺席 | 两个覆盖项都不写                                        |
| `microcompactEnabled === true`                | `microcompact.enabled: true`                            |
| `microcompactThresholdRatio`                  | `microcompact.thresholdRatio`（仅微压缩开启时）         |
| `microcompactKeepRecentToolResults`           | `microcompact.keepRecentToolResults`（仅微压缩开启时）  |
| `customCompactInstructions` 非空              | `customInstructions`                                    |
| `archiveTranscriptOnCompact === false`        | `archiveTranscript: false`                              |

- 映射结果为空时不写 `compact` 这个键，Runtime 配置与改动前一致。
- Runtime 配置里目前没有任何来源会设置 `compact`（bootstrap 和 CLI 源码里没有自动压缩的配置入口），所以映射结果直接赋值，不需要与别的来源合并。
- 两个开关只写「关闭」的方向：`autoCompactEnabled` 只在 `false` 时写 `enabled: false`，`archiveTranscriptOnCompact` 只在 `false` 时写 `archiveTranscript: false`。开启就是运行时默认，不产生覆盖项，所以全默认的设置块映射结果为空。
- 微压缩关闭时，保留条数和比例都不进配置；开启时保留条数原样写入，比例只有显式配置才写，缺省由运行时按 0.9。
- 子代理 Runtime 沿用父会话的配置和归档端口（`runtime/methods/subagent.ts` 里的继承清单是逐项列举的，这两样由票 07 加入），它的 Full Compact 归档到以子会话 ID 命名的文件。工作流的子运行体整体展开父 Runtime 配置，继承了 `compact`，但没有注入归档端口，它的 Full Compact 不归档。

### 7.4 生效时机

与护栏相同：

- 会话创建和冷恢复时各读一次，写进 Runtime 配置。运行中的会话保持原配置，直到被释放。
- 改设置之后：新会话，以及改动之后恢复的会话，用新配置；已经在运行的会话不变。
- 会话内不变：`resolveAutoCompactPolicyConfig` 每轮读取的是同一份 `runtime.config.compact`。
- 归档端口是会话创建时注入的，与设置无关。

### 7.5 协议兼容

| 组合                                         | 行为                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 设置里没有 `contextCompaction`，或全为默认值 | Host 不下发字段。任何版本的 CLI 收到的字节与改动前相同。全为默认值的块即使到了 CLI 也不产生任何覆盖项（票 07 已实测） |
| 旧 Host + 新 CLI（字段缺席）                 | 等于全默认。Runtime 配置与改动前一致。票 07 已实测：Host 响应里没有这个字段时，传给 Runtime 的配置里没有 `compact` 键 |
| 用户改了设置 + 旧 CLI                        | 旧 CLI 的 strict Schema 会拒绝未知字段。与护栏是同一种版本耦合，护栏那边也没有实测，这里同样未实测                    |

### 7.6 设置同步

设置页写入走现有的设置更新与广播路径，与护栏相同。界面只展示设置里的值，不把 Runtime 侧算出来的有效阈值写回设置。

界面约定（票 08）：

- 位置：「行为与工具」分类（`agentBehavior`），接在「Agent 执行护栏与水位提醒」设置区之后，标题「上下文压缩」。
- 整块读写：开关、模式下拉、数值输入框、多行指令、「恢复默认值」都提交完整的 `contextCompaction` 对象，先过 `contextCompactionSettingsSchema`，通过才写入设置。非法输入只提示（`role=alert`）并标记被编辑的输入框，不写入。
- 输入框回车或失焦提交，没有改动不提交。输入框里只做字面量解析（整数、小数），范围与上限全部由共享 Schema 判定，UI 不另写一套数字。
- 数值输入框按条件渲染：百分比只在 `autoCompactThresholdMode = "percent"` 下显示，Token 数只在 `"tokens"` 下显示，触发比例与保留条数只在微压缩打开时显示。切到别的模式或关掉微压缩，已保存的值不丢，只是不显示。
- `microcompactThresholdRatio` 缺席时输入框显示 0.9（9.2）。用户没有改过它，提交其它字段时不带这个键，设置文件里就没有这个字段。想改回缺省直接填 0.9，运行时效果相同；要让设置文件里不再出现这个键只有「恢复默认值」。
- 自动压缩开关下面写明关闭的后果（9.4）：不再自动压缩，微压缩同时停用，上下文溢出时这一轮直接报错，需要手动 `/compact`。
- 自定义指令原样保存，不去首尾空白；超过 2000 个字符只提示。
- 「恢复默认值」写入 `DEFAULT_CONTEXT_COMPACTION`（八个字段，不含比例）。
- 指令行：标签和说明在左，右侧的控件列留空，多行文本框在下方占满整行。
- 被拒绝的草稿留在输入框里并标为非法，直到用户重新输入；再次提交同一份非法文本会重新提示。非法态按输入框各自标记，提示只显示最近提交的那个，在别的输入框里输入时不清除。
- 「恢复默认值」会整体重建设置区，让停在输入框里的草稿回到默认值。
- 保存失败（Host 报错）时不把草稿标成非法，草稿留在框里，可以再次提交。失败由 `runUserActionAsync` 记录；组件自己接住这次调用的 rejection，不让 `void` 调用留下未捕获的异常（2026-12-11 修复，票 08）。
- 设置搜索索引登记五行：自动压缩开关、自动压缩阈值、微压缩开关、归档开关、自定义保留指令。

## 8. 实施时需要知道的差异

有两处与「字段缺席即旧行为」不同，是有意的行为变化，不依赖任何配置：

- **摘要模板换成七段式**（第 6 节）。所有 Full Compact 的摘要 prompt 都会变。
- **User Requests 区块总是生成**（第 5 节）。只要被压缩历史里有真实用户消息，摘要消息里就带这个区块，最多多出约 2_000 token。

归档在没有端口时不会发生，所以对现有宿主没有影响，直到实施票 07 把端口接上。端口接上之后，归档默认开启，可以用 `archiveTranscriptOnCompact` 关闭。

## 9. 设计分叉定稿

产品 Issue 没有回答、或两种说法有出入的问题。这里各选一种并写明理由。

### 9.1 transcript 写到哪里、由谁写

**结论**：core 新增可选端口 `CompactTranscriptPort`，宿主实现并注入，端口缺席就跳过。路径约定见 4.1。

**理由**：core 里没有「会话数据目录」的概念，也不应该有。现有的 `ToolArtifactStorePort`（`contracts/src/interfaces/tool-artifact-store.port.ts:112`）只管工具结果产物，需要 `sessionId`、`toolCallId`、`toolName`，不适合写会话级的 JSONL。让宿主掌握目录，core 只拿回路径，与 `artifactStore` 的现有做法一致。

### 9.2 `microcompactThresholdRatio` 的默认值

**结论**：缺省是 0.9，只有显式配置才生效。Schema 里这个字段可选，不填默认值；设置页初始显示 0.9。

**理由**：`DEFAULT_MICROCOMPACT_THRESHOLD_RATIO = 0.9`（`microcompact.ts:17`）被既有测试依赖。产品 Issue 的 2.3 写「未配置时保持默认 0.9」，2.4 写「默认 0.7 或显式配置生效」，两者有出入。验收要求未配置时既有单测零修改通过，只能取 0.9。想提前清理的用户把比例设到 0.65～0.70。

### 9.3 User Requests 靠什么载体继承

**结论**：从上一条压缩摘要消息的正文里解析同名区块来继承，不新增持久化字段。

**理由**：`CompactBoundaryPayload` 是持久化 part 类型的派生（`contracts/src/compact/index.ts:227`），非范围要求不改冷恢复边界协议和表结构。摘要消息正文本来就作为摘要记录的文本 part 持久化，冷恢复时 `legacy_synthetic` 条目会原样读回（`agent/session-history-hydrator.ts:815`），所以区块跟着摘要走，不需要第二份载体。区块格式因此必须可解析（5.3），不能只是给人看的。

### 9.4 `autoCompactEnabled = false` 的语义

**结论**：映射到既有的 `compact.enabled`，不另立开关。

**理由**：`compact.enabled === false` 已经在三处生效，语义正好是「这个会话不做自动压缩」：自动压缩判定返回 `disabled`（`policy.ts:131`）、微压缩直接返回（`runtime/methods/microcompact.ts:34`）、溢出后的恢复压缩返回 `skipped`（`runtime/methods/compact.ts:371`）。另立一个开关会出现两个含义重叠的开关，还得规定它们冲突时听谁的。只在设置值为 `false` 时才写 `enabled: false`。

**后果（2026-12-11 用户确认接受）**：关掉之后，上下文溢出时不再自动恢复压缩，这一轮会直接报错，直到用户手动 `/compact`。设置页的文案要写明这一点。

### 9.5 手动 `/compact <text>` 的入口

**结论**：入口是 `runtime/helpers/commands.ts` 的 `parseCompactCommand`，经 `turn.ts:179`、`turn.ts:442–459`、`compact.ts:40`、`:81–82` 进入 `compact-active.ts:301`。合并规则见 6.5：配置的在前，手动的在后。

**理由**：以沿调用链查清的结果为准。`customInstructions` 已经一路传到 `buildCompactPrompt`，不需要改入口文件。

### 9.6 `microcompactEnabled` 的默认值（定稿时发现）

**结论**：默认 `false`。

**理由**：产品 Issue 的字段表写的是默认 `true`，但运行时里微压缩是显式开启才运行的（`runtime/methods/microcompact.ts:99`，`config.microcompact?.enabled === true`），core 之外没有任何宿主打开它。也就是说现在的产品行为是「微压缩关闭」。默认值取 `true` 有两种结果，都不好：跟着把运行时默认改成开启，等于所有用户的行为都变了，违反 Issue 自己定的「默认全沿用既有行为」；或者名义上是 `true`、但因为全默认不下发而永远到不了运行时，设置页显示的开关状态就是假的。取 `false` 才与现状一致。

**与 Issue 字段表不同（2026-12-11 用户确认按 `false`）**：如果产品上确实想让微压缩默认开启，那是一次独立的行为变更，应该单独立票并单独验证。

## 10. 测试矩阵

core 的测试文件都在 `apps/zcode-cli/packages/core/tests/`，bootstrap 的在 `apps/zcode-cli/packages/bootstrap/tests/`。

| 行为                                                                     | 票     | 测试文件                                                                     | 状态                                                                                           |
| ------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 百分比覆盖生效、越界回退、`thresholdPercent` 回传实际值                  | 02     | `compact-policy-override.test.ts`                                            | 新增                                                                                           |
| token 覆盖与默认阈值取小；两个覆盖项同时存在取小                         | 02     | 同上                                                                         | 新增                                                                                           |
| 微压缩比例生效、越界回退；保留条数的边界                                 | 02     | `microcompact-threshold-ratio.test.ts`                                       | 新增                                                                                           |
| 恢复预算公式的保底、封顶与回退；预算随阈值传到恢复入口                   | 02     | `post-compact-file-restore-budget.test.ts`                                   | 新增                                                                                           |
| 既有压缩与微压缩行为不变                                                 | 02～05 | 12 个文件名带 `compact` 的既有测试，加 `token-estimation-regression.test.ts` | 既有；有登记在册的例外，见下表之后的一段                                           |
| prompt 含七个段的标题与两条指示；6.4 的钉住片段仍在                      | 03     | `compact-prompt-antidrift.test.ts`                                           | 新增                                                                                           |
| 配置指令注入自动路径；配置在前手动在后；都为空时没有空区块               | 03     | 同上                                                                         | 新增                                                                                           |
| User Requests 的来源判定、继承、去重保序、条数与总量上限、位置           | 04     | `compact-user-requests.test.ts`                                              | 新增                                                                                           |
| 连续两次以上 Full Compact 后，第 1 轮的用户请求仍在区块里                | 04     | 同上                                                                         | 新增                                                                                           |
| 归档的追加、字段、截断与落盘路径、轮次计数、失败降级、端口缺席、回查指针 | 05     | `compact-transcript-archive.test.ts`                                         | 新增                                                                                           |
| Microcompact 不写轨迹                                                    | 05     | 同上                                                                         | 新增                                                                                           |
| 九个字段的范围校验、未知字段被拒绝、默认值补齐、全默认不下发             | 06     | bootstrap `context-compaction-preferences.test.ts`                           | 新增                                                                                           |
| 协议字段、Runtime 配置映射、三种模式、旁路会话继承                       | 07     | 同上（补用例）                                                               | 新增                                                                                           |
| 设置到 `compact` 配置的映射函数                                          | 07     | core `compact-settings-mapping.test.ts`                                      | 新增                                                                                           |
| 两个取值不同的会话各自收到各自的配置                                     | 07     | bootstrap `context-compaction-preferences.test.ts`                           | 新增                                                                                           |
| 归档端口的宿主实现：真实落盘、路径、轮次计数、尾部重叠去重               | 07     | bootstrap `compact-transcript-host.test.ts`                                  | 新增                                                                                           |
| 设置页的持久化、非法输入、恢复默认、设置搜索、中英文                     | 08     | 桌面 E2E `settings-context-compaction.test.ts`（CC01–CC05，见下表）          | 新增                                                                                           |
| 对照产品 Issue 的验收条件逐项核对                                        | 09     | 以上全部，加仓库检查                                                         | 已核对，结果见第 0 节                                                                          |

**既有测试的例外（2026-12-11 用户决定，登记在册）**。规格要求既有测试零修改通过，下面两类是例外，共 16 条断言；其余既有测试没有改。

- `compact-policy.test.ts` 1 条：原断言「百分比覆盖被忽略」与 3.1 冲突，改成断言新行为（票 02）。
- `runtime-compact.test.ts` 13 条、`compact-preserved-inputs.test.ts` 2 条：原断言「压缩后的请求全文不含压缩前的用户原话」与第 5、8 节冲突。改成先用 `tests/compact-test-utils.ts` 的 `withoutUserRequests` 去掉请求全文里的区块，再做原来的 `not.toContain` 断言。这些用例保护的性质没有变：旧的用户消息不被重放。旧原话出现在区块里是规格要求的行为，不是回归。

设置页（票 08）的用例是桌面 E2E，按 `.agents/skills/e2e-case-lifecycle` 登记，全程不发模型请求。候选用例在 `packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-context-compaction.test.ts`，人工 review 后转正到 `settings/agent/`。

| Case | 验收                                                                                                                               | 状态 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- | ---- |
| CC01 | 开关、模式、数值与多行指令保存后，重开设置页和刷新应用仍保持；微压缩打开后比例显示 0.9，设置文件里没有该字段                       | 新增 |
| CC02 | 百分比、Token 数、触发比例、保留条数、指令的各类非法输入只提示、不写入，被编辑的输入框标记非法；边界值可保存；重开仍是上次保存的值 | 新增 |
| CC03 | 全部改成非默认值后点「恢复默认值」回到默认并落盘；重开设置页仍为默认                                                               | 新增 |
| CC04 | 设置搜索按中英文名称定位到五个设置行，只定位不改动配置                                                                             | 新增 |
| CC05 | 中英文文案完整、不露出 i18n key，其余 8 种语言整段回落到英文；关闭自动压缩的后果说明两种语言都有                                   | 新增 |

2026-12-10 票 08 的实现在 Windows 原生 Electron 回放模式下 CC01–CC05 连续两轮通过（各 5/5），证据在 `packages/desktop/.e2e-artifacts/desktop-e2e-20261210094220231-p33056-54ae7af1b461fd5c` 和 `desktop-e2e-20261210094851601-p34092-12218ceef19dff65`。仍是候选用例，人工 review 后转正；验证记录与环境偏差见 `docs/issues/antigravity-style-compaction/08-settings-section.md`。

## 11. 实施票

记录在仓库的 `docs/issues/antigravity-style-compaction/`，状态以记录为准。

| 票  | 内容                                         | 依赖         |
| --- | -------------------------------------------- | ------------ |
| 02  | 压缩策略核心：阈值覆盖、微压缩比例、恢复预算 | 仅依赖本规格 |
| 03  | 七段式摘要模板与自定义指令合并               | 02           |
| 04  | User Requests 区块                           | 03           |
| 05  | transcript 归档（core 侧与端口声明）         | 仅依赖本规格 |
| 06  | 共享 Schema 与服务下发                       | 仅依赖本规格 |
| 07  | CLI 接线与归档端口的宿主实现                 | 02、05、06   |
| 08  | 设置页「上下文压缩」分组                     | 06           |
| 09  | 整体验收与收尾                               | 以上全部     |
| 10  | 手动 `/compact` 超长截断时的归档范围（后续票） | 05、07       |

## 12. 非范围

照抄产品 Issue 第 3 节：

- 不修改第三方插件 `zcode-token-usage-statusbar`；
- 不修改 OpenAI Responses 远端 `/compact` 协议或主会话 SQLite 表结构；
- 不改变 `compactActiveSessionMessages` 的历史消息冷恢复边界协议；
- **不执行 `git commit`、`git push` 或创建 PR**。这是实施阶段的约束。2026-12-11 审阅通过后，经用户决定在本地分支提交为「护栏」「压缩」两个提交；没有 push，也没有创建 PR。

## 13. 已核对的源码事实

2026-12-10 核对，行号是当天工作区的行号，各票开工时复核。

- `compact/policy.ts`：`DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT = 100`（`:13`）；`AutoCompactPolicyConfig`（`:16`），`thresholdPercentOverride?`（`:23`）；`getAutoCompactThreshold`（`:89`）；`shouldAutoCompact`（`:95`），`:108` 写死了默认百分比；`enabled === false` 返回 `disabled`（`:131`）。
- `compact/microcompact.ts`：`DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS = 5`（`:14`）；`DEFAULT_MICROCOMPACT_THRESHOLD_RATIO = 0.9`（`:17`）；`LocalMicrocompactPolicyConfig`（`:31`）；`buildDefaultMicrocompactThreshold`（`:77`）。
- `compact/prompt.ts`：`BASE_COMPACT_PROMPT`（`:14`）；`buildCompactPrompt`（`:112`）；`selectCompactSummaryText`（`:125`）；`hasCompactSummaryBlock`（`:144`）；`formatCompactSummary`（`:149`）；`buildCompactSummaryMessage`（`:174`），`transcriptPath` 选项（`:187`）没有调用方。
- `runtime/helpers/compact-post-reminders.ts`：`POST_COMPACT_MAX_FILES = 5`（`:28`）、`POST_COMPACT_MAX_FILE_TOKENS = 5_000`（`:29`）、`POST_COMPACT_MAX_TOTAL_TOKENS = 50_000`（`:30`）；`buildPostCompactFileRestore`（`:45`）；`restorePostCompactFiles`（`:103`）没有传 `maxTotalTokens`。
- `runtime/methods/compact-active.ts`：`compactActiveConversation`（`:106`）；`entriesToSummarize`（`:231`）；`buildCompactPrompt(customInstructions)`（`:301`）；`restorePostCompactFiles`（`:523`）；`buildCompactSummaryMessage`（`:656`）；摘要条目用 `legacySyntheticRuntimeMetadata()`（`:678`）；`persistCompactSummary`（`:718`）。
- `runtime/methods/compact.ts`：`executeManualCompact`（`:40`）；自动压缩传入 `autoCompactThreshold: decision.threshold`（`:250–271`）；溢出恢复在 `enabled === false` 时返回 `skipped`（`:371`）。
- `runtime/methods/microcompact.ts`：`enabled === false` 时直接返回（`:34`）；`resolveLocalMicrocompactConfig`（`:93–104`）。
- `agent/message-history.ts`：`RuntimeMessageSource`（`:79`）；`realUserRuntimeMetadata()`（`:394`）；`legacySyntheticRuntimeMetadata()`（`:398`）。
- `contracts/src/compact/index.ts`：`compactBoundaryPayloadSchema`（`:179`），`autoCompactThreshold`（`:209`），`customInstructions` 是布尔值（`:219`）。
- `docs/design/v2/rewind-compact.md:145` 记录了写死的 50k 总预算。
- 既有测试：`runtime-compact.test.ts:373–404` 断言 prompt 片段；`:414–423` 断言摘要消息的相邻关系；`post-compact-file-restore.test.ts` 显式传 `maxTotalTokens`。
