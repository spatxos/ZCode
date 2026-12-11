# 07: CLI 接线与归档端口的宿主实现

Status: done

**Parent:** [参照 Antigravity 机制升级 ZCode 上下文压缩](../../../apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md)

**What to build:** 把 Host 下发的 `contextCompaction` 设置接进 CLI：bootstrap 保存并解析协议字段，在创建会话记录时调用 core 的映射函数，写进 Runtime 的 `compact` 配置。另外实现 transcript 归档端口的宿主侧，在会话创建时注入。规格第 4.1、4.6 节，第 7.2～7.5 节。

**Blocked by:** 票 [02](./02-compaction-policy-overrides.md)（策略字段）、票 [05](./05-compact-transcript-archive.md)（端口在 core 侧的声明）、票 [06](./06-shared-schema-and-dispatch.md)（共享 Schema 与下发）。

## 前置条件

- 票 02、05、06 已完成并留在工作区。
- 规格第 7.3 节已定稿每个设置字段映射到哪个 Runtime 配置项。
- 当前分支是 `feat/antigravity-style-compaction`；工作区里不能有护栏 Issue 的未提交改动。

## 要做什么

1. **bootstrap 透传**，照护栏字段的加法一一对应（行号是 2026-12-10 带护栏改动的工作区行号，开工时复核）：
   - `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-types.ts`：会话记录上保存 `contextCompaction`（护栏在第 20 行导入、第 105 行声明）。
   - `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts`：启动偏好类型里加字段（护栏在第 98 行导入、第 213 行声明）；解析函数从协议结果取值（护栏在第 3801 行）；旁路会话沿用父会话的值（护栏在第 3774 行）；创建会话记录的两处写进 Runtime 配置（护栏在第 3927～3928 行和第 4054～4055 行）。
   - `apps/zcode-cli/packages/bootstrap/src/app/runtime-config.ts` 的 `resolveAppRuntimeConfig`：护栏在第 6 行导入、第 293 行使用。按需同步。
2. **设置到 Runtime 配置的映射**（规格 7.3）：映射函数是 core 里的纯函数，新建 `apps/zcode-cli/packages/core/src/compact/settings-mapping.ts`，经 `compact/index.ts` 导出，由 bootstrap 在上面两处创建点调用。映射结果为空时不写 `compact` 这个键。
   - Runtime 配置上的 `compact?: AutoCompactPolicyConfig` 在 `runtime/types.ts:155`。策略在 `runtime/methods/model-token-limits.ts:23` 的 `resolveAutoCompactPolicyConfig` 里读取，这个函数不需要改。
   - 微压缩的配置在 `compact.microcompact` 下，取配置处是 `runtime/methods/microcompact.ts:96–102`，由票 02 接好。
   - 开工时再搜一遍 `compact?.enabled` 和 `compact.enabled` 的读取点，确认关闭开关的效果与规格 9.4 列的三处一致。多出来的读取点记进 Comments。
3. **transcript 端口的宿主实现**（规格 4.1、4.6）：
   - 路径约定：`<storageRoot>/cli/transcripts/<sanitizePathSegment(sessionId)>/transcript.jsonl`，沿用工具产物 `<storageRoot>/cli/artifacts/…` 的同一套目录约定（`packages/bootstrap/src/app/create-app.ts:545`）。
   - 开工时查清并记进 Comments：`storageRoot` 的实际来源；会话删除时这个目录是否连带清理；经 Host 的装配路径和桌面端路径分别在哪里注入。不要凭空另造一套目录约定。
   - 宿主负责补 `turnIndex`、做尾部重叠去重、返回 `path` 与 `archivedTurnCount`。
   - 经 Host 的装配路径和桌面端路径都要接上。`archiveTranscriptOnCompact` 关闭时 core 侧已经不调用端口，宿主不需要再判断。
4. **兼容**：字段缺席（旧 Host）等于全默认，行为与旧版一致。规格 7.5 的协议兼容表已有这一行；有实测结果就补进去。

## 文件清单

- bootstrap 3 个：`server-types.ts`、`server-operations.ts`、`runtime-config.ts`。
- core 2 个：新 `compact/settings-mapping.ts`、`compact/index.ts`。
- transcript 端口的宿主实现：按规格定下的落点，预计 1～2 个文件。如果它需要改动的文件超过 3 个，把它拆成单独一张票，登记到 `docs/issues/antigravity-style-compaction/`，不要在本票里硬塞。
- 测试：`apps/zcode-cli/packages/bootstrap/tests/context-compaction-preferences.test.ts`（票 06 已建）补协议字段、Runtime 配置映射、旁路会话继承的用例；core 新增 `tests/compact-settings-mapping.test.ts`；宿主实现在所在包补测试。

## 非范围

- 不做设置页（票 08）。
- 不修改任何既有测试。

## Acceptance criteria

- [x] 设置项经协议进入 Runtime 配置，三种阈值模式各映射到正确的覆盖项；百分比和固定 token 的边界值符合范围。（core 的映射用例覆盖 default、percent、tokens 三种模式和 30、100、16_000、1_000_000 四个边界值；bootstrap 的用例经真实的协议服务各走一遍三种模式。）
- [x] 至少一条用例构造两个取值不同的会话，断言各自收到各自的配置（旁路会话沿用父会话的值）。（core 和 bootstrap 各有一条两会话用例；fork 出的会话沿用父会话的值，Host 只被问一次。）
- [x] transcript 端口在宿主侧装配后，真实触发 Full Compact 能写出轨迹文件；`archiveTranscriptOnCompact` 关闭时不写。（用真实的 `createZCodeApp` 触发 `/compact`，断言文件落在 `<storageDir>/cli/transcripts/<sessionId>/transcript.jsonl`，下一次模型请求里的指针指向这个文件。）
- [x] 旧 Host 不下发字段时，Runtime 配置与改动前一致。（Host 的响应里没有这个字段时，不写 `compact` 键。）
- [x] bootstrap `pnpm exec tsc --noEmit`、新测试、根目录检查通过。（新测试共 38 个用例全部通过；根目录 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 退出码都是 0。既有的 `zcode-protocol.test.ts` 仍有票面点名的那条 shell 初始化用例失败，没有动它。）

## Verification

bootstrap 的测试引用 `core/dist`，先在仓库根目录执行 `pnpm --filter @zcode/core build`。

然后在 `apps/zcode-cli/packages/bootstrap`：

- `pnpm exec tsc --noEmit`
- `pnpm exec vitest run tests/context-compaction-preferences.test.ts`
- `pnpm exec vitest run tests/zcode-protocol.test.ts tests/runtime-config.test.ts`（既有）

本机已知的环境相关失败见 `docs/issues/agent-guardrails/` 各票的 Comments。`zcode-protocol.test.ts` 里那条 shell 初始化用例如果仍失败，不算本次回归，也不要去修。

在仓库根目录：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## Comments

- 2026-12-10 由规格票 C-01 登记进仓库。
- 相对原票（Antigravity 的 `zcode_compaction_07_cli_wiring.md`）有两处按规格对齐：
  - 原票把 core 侧映射的入口指向 `resolveAutoCompactPolicyConfig`。规格 7.3 定为独立的纯函数 `compact/settings-mapping.ts`，由 bootstrap 调用：Runtime 配置不新增承载原始设置的字段，`AgentRuntimeConfig.compact` 的类型不变，测试夹具里 `compact: { … }` 的写法也不受影响。
  - 原票说没有搜到现成的会话目录入口。定稿时找到了工具产物用的目录约定（`create-app.ts:545` 的 `<storageRoot>/cli/artifacts`），规格 4.1 据此定了路径；`storageRoot` 的来源和清理策略仍留给本票查清。
- 2026-12-10 实施完成，按工单要求停在未提交状态，等待独立审阅。状态保持 `in-progress`，审阅通过后再改 `done`。前置条件写的是工作区里不能有护栏 Issue 的未提交改动；实际工作区里有，也有票 02～06 的未提交改动，照前几张票的做法原样保留，本票没有碰。
  - 改动文件：源文件 8 个，治理配置 1 个，规格 1 个，测试 3 个。行号是 2026-12-10 的工作区行号。
    - `apps/zcode-cli/packages/core/src/compact/settings-mapping.ts`（新）：`resolveCompactPolicyConfig`，设置块到 Runtime `compact` 配置的纯函数，不依赖 `@zcode/shared`。经 `compact/index.ts` 导出（加了 2 行导出）。
    - `apps/zcode-cli/packages/core/src/runtime/methods/subagent.ts`：子运行体的配置加 `compact: this.config.compact`（第 373 行），依赖加 `compactTranscript: deps.compactTranscript`（第 461 行）。这个文件不在票面清单里，理由见下面「请审阅时确认」第 1 条。
    - `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-types.ts`：会话记录加 `contextCompaction?`（第 108 行）。
    - `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts`：启动偏好类型加字段（第 217 行）；旁路会话沿用父记录（第 3779 行），Host 分支取协议结果（第 3807 行）；`createRecord` 里调映射（第 3904 行），结果非空才写 `compact` 键（第 3939 行）；记录上保存原设置块（第 4067 行）。
    - `apps/zcode-cli/packages/bootstrap/src/app/runtime-config.ts`：`runtimeConfigLogContext` 加 `contextCompactionConfigured`（第 295 行），照护栏的 `agentGuardrailsActive`。`resolveAppRuntimeConfig` 本身没有改：`compact` 由 `createRecord` 按 Host 下发的结果逐会话给出，没有别的来源。
    - `apps/zcode-cli/packages/bootstrap/src/app/compact-transcript-store.ts`（新）：`CompactTranscriptPort` 的 Node 宿主实现。
    - `apps/zcode-cli/packages/bootstrap/src/app/create-app.ts`：`createZCodeApp` 里创建端口并注入主运行体的依赖（第 556、1080 行）。
    - `architecture-policy.yaml`：登记两条 `unmanaged-new-file` 例外，对应上面两个新文件。
    - `apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md`：7.5 兼容表的前两行补上实测结果（票面「要做的事」第 4 条）。
  - 测试：新文件 2 个，追加 1 个，共 38 个新用例，没有改任何既有用例。
    - `apps/zcode-cli/packages/core/tests/compact-settings-mapping.test.ts`（新，19 个）：缺席、空对象、全默认都返回 undefined；default 模式忽略两个阈值取值；percent 与 tokens 各自映射；边界值 30、100、16_000、1_000_000 生效；越界值原样透传、策略视为未配置；至多一个阈值覆盖项；关闭开关、微压缩、归档开关、自定义指令（trim）；组合块；两个取值不同的会话各自得到配置和阈值。
    - `apps/zcode-cli/packages/bootstrap/tests/context-compaction-preferences.test.ts`（票 06 已建，追加 7 个，现 75 个）：经真实的 `ZCodeProtocolAgentServer` 创建会话，断言传给 `createZCodeApp` 的 `runtimeConfig.compact`。Host 下发、旧 Host 缺席、全默认三种情况；三种阈值模式各一条；两个取值不同的会话各收各的；fork 会话沿用父会话的值且 Host 只被问一次；日志上下文的开关。追加的这几行按 `Omit<ZCodeAppOptions, "providerRegistry">` 声明类型，与协议服务回调的签名一致；既有用例直接把 `options` 传给 `createFakeApp`，两者类型其实对不上，只是测试目录不做类型检查。
    - `apps/zcode-cli/packages/bootstrap/tests/compact-transcript-host.test.ts`（新，12 个）：10 个直接测端口（行格式与键序、轮次编号与续接、尾部去重、会话隔离、非法会话 ID 不出根目录、并发串行、残行、最后一条记录大于尾部窗口）；2 个用真实的 `createZCodeApp` 触发 `/compact`，一个断言写出文件和指针，一个断言关闭归档后不写。
  - transcript 端口的宿主实现（源文件 2 个，在票面 3 个文件的上限内）：
    - 落点只有一处：`create-app.ts` 的 `createZCodeApp`。Host 协议、桌面端的 app-server、TUI 都经这一个入口创建 App，三条路径都接上了，没有分别注入的地方。根目录是 `join(storageRoot, "cli", "transcripts")`，与工具产物的 `<storageRoot>/cli/artifacts` 同一套约定。
    - `storageRoot` 的来源：`create-app.ts:260` 的 `resolvePath(configResult.config.storage.dir)`。`storage.dir` 由 `adapters/src/config/config-factory.ts` 的 `resolveWorkspaceStorageDir` 解析，顺序是环境变量 `ZCODE_STORAGE_DIR`、项目配置、全局配置。用例用 `ZCODE_STORAGE_DIR` 指到临时目录，并有前置断言确认解析结果。
    - 会话删除不会连带清理轨迹目录：`adapters/src/storage/session-data-files/index.ts:15` 的 `SESSION_DIRECTORY_ROOTS` 只有 `artifacts`、`exec`、`agents`、`sessions`，永久删除会话或删除项目数据时 `transcripts` 留在盘上。本票没有改 adapters。建议后续单独定：把这个目录加进清理清单，或者在规格里写明轨迹要跨会话删除保留。
    - 宿主做的事：每行补 `turnIndex`（从文件里已有的最大值接着数，遇到 `startsTurn` 加一）；新批次开头与文件尾部按角色、工具调用 ID、正文比对，重叠部分不再写（规格 4.6）；返回 `path` 与 `archivedTurnCount`（文件里的最大轮次）。同一会话的追加在进程内串行。
  - 请审阅时确认的几处：
    1. `subagent.ts` 不在票面清单里。规格 7.3 的说明写「子代理 Runtime 沿用父会话的配置，自动继承」，但代码里这份继承清单是逐项列举的，原本没有 `compact`，实际不会继承。加这两行之后才与规格一致。行为变化有两条：主会话关闭自动压缩时，子代理溢出也不再自压缩；子代理的 Full Compact 也会归档，写进以子会话 ID 命名的文件。子代理要不要归档，规格没有明确写，本票按「与主会话共用同一个端口」处理；不要的话删掉第 461 行即可。
    2. 规格 4.3 的字段表写「`startsTurn` 为 `false` 时不写这个字段」，同一格里在讲 `turnIndex`，容易读成两个字段都不写；示例里每行都带 `turnIndex`。本票按示例落地：每行都有 `turnIndex`，只有 `startsTurn` 为 true 时才出现。
    3. 映射里两个开关只写「关闭」的方向：`autoCompactEnabled` 只在 false 时写 `enabled: false`，`archiveTranscriptOnCompact` 只在 false 时写 `archiveTranscript: false`。开启就是运行时默认，不产生覆盖项，所以全默认的设置块映射结果为空。
    4. 微压缩关闭时，保留条数和比例都不进配置；开启时保留条数原样写入，比例只有显式配置才写，缺省由运行时按 0.9。
    5. 工作流的子运行体（`script-workflow-child-runtime.ts:122`）整体展开父 `runtimeConfig`，所以已经继承 `compact` 配置，但没有注入 transcript 端口，它的 Full Compact 不归档。接上要改 5～6 个 workflow 文件，超过票面 3 个文件的上限，本票没有做，建议另开一张票或并入票 09。
  - `compact?.enabled` 的读取点核对：只有规格 9.4 列的三处（`runtime/methods/compact.ts:371`、`runtime/methods/microcompact.ts:34`、`compact/policy.ts:173` 的阈值函数），没有多出来的读取点。
  - 实际执行的命令与结果：
    - `pnpm --filter @zcode/core build`：退出码 0。
    - bootstrap `pnpm exec tsc --noEmit`：退出码 0。
    - bootstrap `vitest run tests/context-compaction-preferences.test.ts`：75 个通过。`vitest run tests/compact-transcript-host.test.ts`：12 个通过。
    - bootstrap 既有 `vitest run tests/runtime-config.test.ts tests/agent-guardrails-preferences.test.ts`：43 个、26 个通过，后者零修改。
    - bootstrap 既有 `vitest run tests/zcode-protocol.test.ts`：122 个通过，1 个失败。失败的是 `does not initialize an unavailable configured integrated terminal shell as the effective snapshot`，即票面点名不算回归的 shell 初始化用例，没有修。
    - core `vitest run tests/compact-settings-mapping.test.ts tests/agent-guardrails-subagent.test.ts`：19 个、2 个通过。
    - core `vitest run subagent`（连同映射用例，32 个文件）：419 个通过，7 个失败。为了确认与本票无关，临时去掉 `subagent.ts` 里新加的两行再跑同样 3 个文件，还是这 7 个失败，然后原样恢复，并逐字节核对过。属于既有失败或环境限制：
      - `subagent-explore-permission-mode.test.ts` 3 个：会话 ID 里带 `{"mode":"build"}`，在 Windows 上是非法目录名，`mkdir` 报 ENOENT。
      - `subagent-prompt-assembly.test.ts` 3 个：持久记忆夹具的 MEMORY.md 读出来是空的，与压缩无关。
      - `subagent-tool-events.test.ts` 1 个：`mirrors child tool calls to the parent live event sink…`，`mirroredResult` 为 undefined。
    - 根目录 `pnpm typecheck`、`pnpm lint`（525 个 warning、0 个 error，与票 02～06 的数字相同）、`pnpm architecture:check --changed`（violations 0）：退出码都是 0。
    - 票面检查之外补做的两项：
      - 新测试文件不在根目录 typecheck 的覆盖范围里，用各包自己的编译选项单独跑了 `tsc --noEmit`。core 的映射用例没有错误。bootstrap 的两个文件自身没有错误，但报出 12 个错误，全部在它们引用的既有夹具里（`tests/helpers/fake-zcode-app.ts` 5 个、`tests/helpers/registry-backed-test-app.ts` 4 个、`tests/provider-config-fixtures.ts` 3 个）。这三个文件与 HEAD 逐字一致，错误是原有的，本票没有修。
      - 只对本票改动的文件跑 oxlint：bootstrap 3 个、core 4 个文件都是 0 个 warning。
  - 没有覆盖到的部分：
    - 真实 Host 进程到 CLI 的端到端链路没有实测。bootstrap 的用例用假 Host 应答运行时偏好请求，覆盖到「协议结果 → Runtime 配置」这一段。
    - 桌面端和 TUI 的真实进程没有跑，依据是装配入口只有 `createZCodeApp` 一处。
    - 会话删除后轨迹目录残留只有代码核对，没有用例。
- 2026-12-10 票 09 收尾：本票留的三件事（`subagent.ts` 不在票面清单、工作流的子运行体没有归档端口、会话删除不清理 `transcripts` 目录）仍待审阅定夺，代码没有改。用 CLI 自带的 oxfmt 重排了 `create-app.ts`、`compact-transcript-store.ts` 和 2 个测试文件里新增行的折行，只动空白与折行；`create-app.ts` 的折行改了 4 处；核对后本票记的行号没有变（第 82、556、1080 行）。重跑 bootstrap `tsc --noEmit`、这 2 个测试文件和 core `compact-settings-mapping.test.ts` 全部通过。状态保持 `in-progress`，审阅通过后再改 `done`；整体验收见规格第 0 节。
- 2026-12-11 审阅通过，状态改为 `done`，随本 Issue 一起提交到本地分支（没有 push）。请审阅时确认的五处，结论：`subagent.ts` 的两行保留，规格 7.3 已写明子代理继承配置和归档端口；4.3 的字段说明已改得不再有歧义；两个开关只写「关闭」的方向、微压缩的比例只有显式配置才写，已写回规格 7.3；`storageRoot` 的来源和会话删除时的清理已写回规格 4.1。工作流的子运行体没有归档端口、删除会话不清理 `transcripts` 目录，这两件没有处理，记在规格第 0 节的「已知缺口」里，没有立票。
  - 审阅另指出宿主的尾部去重有上限：`MAX_DEDUP_KEYS` 是 256 条，`TAIL_READ_BYTES` 是 256 KB，去重只比对文件末尾这个范围里的记录，一次归档的记录数超过上限时，更早的重叠部分不会被识别。属于低频场景，没有改，也没有立票。
  - 手动压缩超长截断的归档范围已立后续票 [10](./10-manual-compact-truncation-archive-scope.md)。本票没有改代码。
