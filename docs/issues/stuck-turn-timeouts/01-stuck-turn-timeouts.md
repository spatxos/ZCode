# 01 — 任务卡死与长跑不收口：校验流式化、Bash 静默诊断与保底、/goal 无进展暂停

Status: done

## 现象（本机数据与源码阅读）

用户反馈「一个任务一直跑，既不报错也不停」，构建、单测脚本常常前几秒有输出之后长时间静默，Agent 一直在等。核对
`~/.zcode/cli/db/db.sqlite`、CLI 日志与源码后，定位到四条独立的根因：

- **`/goal` 完成校验挂死 8 小时**。`sess_ff0eed69` 的 `target_completion_verification` 走非流式 `generateText`，前两次各等
  300 秒被上游网关以 HTTP 524 断开，第三次挂了约 8 小时直到手动取消。`runner-generate.ts` 没有任何单次请求超时，
  `config.network.timeout` 也没有接到模型适配器上，默认重试 10 次。
- **前台 Bash 跑满超时不杀进程**。除 `sleep` 外的前台命令都走 `auto_on_timeout`：到点后进程转入后台继续存活，
  模型随即用 `TaskOutput(block: true, timeout: 600000)` 再等 10 分钟。`tool_usage` 里耗时正好 600 秒的记录全部是
  `completed`，没有一条是 `timed_out`。执行层只看总时长，不看输出停了多久；`TaskOutput` 对后台 Bash 也不报任何活跃度信息。
- **流式空闲超时随重试无限递增**。基线 600 秒，每次重试再加 30 秒，没有上限；日志不区分「首包没到」和「流中途断」。
- **`/goal` 续跑没有无进展识别**。`goalIteration` 只计数不设上限，连续多轮卡在同一个错误上也不会停。

## 证据

规格（均已先于实现更新）：

- [session-target.md](../../../apps/zcode-cli/docs/design/v2/session-target.md)：「Verifier transport, timeout, and retry bounds」、
  「Continuation stall detection and optional iteration guardrail」
- [stream-error-retry.md](../../../apps/zcode-cli/docs/design/v2/model/stream-error-retry.md)：`modelRetryMaxAttemptsCap`、
  非流式保底超时、`stallKind`、重试递增封顶
- [04-bash.md](../../../apps/zcode-cli/docs/design/v2/tool/04-bash.md)：「运行态健康诊断与前台静默保底」
- [settings-sidebar-layout.md](../../../docs/ui/settings-sidebar-layout.md)：行为与工具分区新增设置区

测试文件：

- [`goal-verifier-streaming.test.ts`](../../../apps/zcode-cli/packages/core/tests/goal-verifier-streaming.test.ts)：开启流式时校验内部消费
  `streamText` 且不向 UI 泄露增量；关闭时留在 `generateText`；重试上限 3
- [`goal-continuation-stall-guard.test.ts`](../../../apps/zcode-cli/packages/core/tests/goal-continuation-stall-guard.test.ts)：
  连续 3 轮同卡点零进展自动暂停并写入用户可见时间线；有文件进展时计数重置；`maxGoalIterations` 保底
- [`stream-idle-timeout-classification.test.ts`](../../../apps/zcode-cli/packages/adapters/tests/stream-idle-timeout-classification.test.ts)：
  `ttft_timeout` / `mid_stream_stall` 分类、递增封顶
- [`bash-idle-watchdog-and-activity.test.ts`](../../../apps/zcode-cli/packages/adapters/tests/bash-idle-watchdog-and-activity.test.ts)：
  持续输出不误杀；静默卡死被终止且不转后台；显式后台永不杀；转后台后看门狗注销；Windows 进程树清理与文件锁释放
- [`bash-idle-and-task-output-activity.test.ts`](../../../apps/zcode-cli/packages/core/tests/bash-idle-and-task-output-activity.test.ts)：
  阈值解析、前台透传、诊断文案、`TaskOutput` 两档提示
- [`bash-idle-timeout-preferences.test.ts`](../../../apps/zcode-cli/packages/bootstrap/tests/bash-idle-timeout-preferences.test.ts)：
  Schema 边界、AppSettings 缺省与补丁、协议透传、fork 沿用、阈值来源优先级
- `runner.test.ts` 中新增：非流式保底超时归一为 `ModelRequestTimeout`、环境变量开关、重试上限

## 影响

- 默认配置下没有新增行为：静默看门狗关闭、Host 不下发 `bashIdleTimeout`、`maxGoalIterations` 未设置。
- 无条件生效的改动：校验请求重试上限 3 次（失败仍按既有 `failOpen` 语义放行）；非流式 `generateText` 单次 360 秒保底超时
  （`ZCODE_MODEL_GENERATE_TIMEOUT_MS`，`0` 关闭）；流式空闲超时递增封顶 +120 秒；`TaskOutput` 对运行中的后台 Bash 输出
  活跃度；`/goal` 连续 3 轮无进展自动暂停。
- 打开静默看门狗后：前台命令连续无新输出达到阈值即终止整棵进程树，不再转后台。

## 处理方向

每个阶段独立提交，先改 spec 再实现：

1. 校验改流式、重试收敛、非流式保底超时（`d6f296bd`）。
2. `TaskOutput` 运行态诊断与可选前台静默看门狗（`64c1e3da`、`f8b63af0`、`1937ba79`）。
3. 流式超时分类与封顶、`/goal` 无进展暂停（`ce5a89d9`、`84d72e66`）。
4. `bashIdleTimeout` 设置块的 CLI 链路与设置页（`ecdb518a`、`8e423f25`）。

设置块没有放进 `agentGuardrails` 对象：那个对象只要任一开关打开就会创建护栏会话对象，把「Bash 超时」混进去会让只开超时的
用户被动创建护栏会话。所以做成独立顶层块，照 `contextCompaction` 的模式。

## 来源

- 用户提出「zcode 为什么总是出现一个任务一直跑」，并提供分阶段改造方案（阶段 0 归因 → P0 → P1 → P2），2026-12-14。

## 验证结果

2026-12-14，在分支 `feat/antigravity-style-compaction` 上执行。

通过：

- 根目录 `pnpm typecheck`（退出 0）、`pnpm lint`（退出 0，525 条警告、0 个错误，与改动前数量相同）、
  `pnpm architecture:check --changed`（新增违规 0）
- `@zcode/contracts` 全量 363 个用例；受影响的 adapters 套件 282 个用例；受影响的 core 套件 177 个通过；
  bootstrap 设置与协议套件 176 个用例；工程门禁（push 范围）45 个文件 293 个用例
- `pnpm --filter @zcode/desktop typecheck:e2e` 通过；新组件的 React Hooks 专项扫描 0 条诊断
- 全量基线对比：core 全量在基线 `f3e79f6f` 与改动后同为 89 个失败；adapters 全量基线 57、改动后 55

设置区候选用例 BT01～BT03（`packages/desktop/test/e2e/settings/agent/manual-review/pending/settings-bash-idle-timeout.test.ts`）
在 Windows 原生 Electron 152 上真实运行两轮，人工复核模式、回放模式，两轮 `upstream-provider.json` 的 `records` 均为空：

| 运行 | 结果 | 说明 |
| --- | --- | --- |
| `desktop-e2e-20261214145001820-p51972-1c3ec12f2222ac9c` | 2 通过 / 1 失败 | BT01 失败。开关关闭时阈值行整行隐藏，而「显式放到后台运行的命令不受影响」只写在阈值行里，用户在决定是否开启时看不到这条豁免说明。看截图还发现分区标题与开关行标签是同一句话 |
| `desktop-e2e-20261214150020769-p45916-ed54e42f943a8b94` | 3 通过 | 豁免说明移到开关行描述，开关行标签改为独立的文字后重跑 |

运行命令（仓库根目录）：

```bash
# 从 ZCode 客户端启动的 shell 会继承 ZCODE_*、VITE_*，运行前清除，只保留 ZCODE_E2E_*
ZCODE_E2E_MANUAL_REVIEW=1 E2E_PROVIDER_HTTP_MODE=replay \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/settings/settings-bash-idle-timeout.json \
pnpm --filter @zcode/desktop test:e2e -- --spec './test/e2e/settings/agent/manual-review/pending/settings-bash-idle-timeout.test.ts'
```

顺带确认的两件环境事实：

- 根目录 `pnpm typecheck` 此前在本机稳定报 16 条 `packages/desktop` 错误。原因是两处本地构建产物过期
  （`packages/shared/dist` 内容陈旧；`packages/desktop/out/app-control-navigation` 只剩 source map，增量信息仍认为工程是最新的），
  重建后退出 0，没有改源码。
- [agent-guardrails 票 04](../agent-guardrails/04-settings-ui-acceptance.md) 记录的 VS 2022 / v143 工具集障碍本次没有出现，
  WDIO `onPrepare` 构建通过。

未通过，按原因归类：

- **bootstrap 全量没有稳定基线**：部分测试会发真实模型请求，运行时账号并发额度已满（`user concurrency limit exceeded`），
  同一个基线提交两次全量相差 25 条失败。用户已确认按现状如实记录，只以不发外部请求的定向套件作为回归依据。
- **既有失败**：core `runtime-tool-loop.test.ts` 的 4 条（3 条 cwd 路径分隔符、1 条 rewind）与 adapters `exec.test.ts` 的
  5 条、`bash-handler.test.ts` 的 4 条，均在基线 `f3e79f6f` 上同条件复现。
- **归因为抖动但未完全确证**：adapters `auth.test.ts` 多进程备份去重用例在基线加压下也失败过一次；
  `bash-direct-execution.test.ts` 的 `does not background an exited root while its result is being read` 只在改动后的两次全量里
  失败，基线与改动后各加压 12 次均未复现。该用例假设 Git Bash + Node 在 1000 毫秒内启动并退出，单独运行就要 1.2～2 秒。

## 未验证边界

- 真实模型上没有验证：校验改走流式后能否消除 GLM-5.4 的 300 秒 524 只有机制分析和本地用例
- 设置区只在 Windows 原生 Electron、深色主题、中文界面下运行过；浅色主题、窄窗口、英文界面、Web 与手机端没有运行
- 候选用例没有转正，等人工复核；`e2e:fixture:check` 不支持设置域，夹具字段只与已转正的 `settings-agent-guardrails.json` 对照过
- 持久化只核对界面与 `setting.json`，没有核对 Runtime 实际读到的阈值；这一段由 bootstrap 与 core 的用例覆盖，
  真实会话里的生效时机（新会话与冷恢复生效、运行中的会话保持原值）没有在桌面上验证
- Windows 的 `tasklist` 不提供累计 CPU 时间，`TaskOutput` 的 60 秒无输出提示无法区分安静编译与真卡死，文案已改为引导先核查
- 静默看门狗只看输出字节数，`tail`/`grep` 这类管道缓冲会让正常命令长时间不落盘，因此默认关闭、阈值下限 30 秒
- 设置搜索、英文文案、埋点上报只有静态检查，没有在运行中的界面上验证

## 观察到但没有改动（需要产品决定）

- `session-target.md` 有一句原有文字写的是校验出错时目标保持 `active`，实际 `failOpenGoalCompletionVerification` 返回
  `passed: true`，目标会被标成 `complete`。流式路径比非流式多一种失败形态（流中途断开），更容易走到这个分支。本次没有改
  这句文字，也没有改这个行为。
