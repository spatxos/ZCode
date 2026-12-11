# 01 — 新增可配置的 Agent 执行硬护栏与会话水位提醒

Status: done

## 现象（代码阅读）

- Agent 可以把工作整体派给子代理，也可以用一串只做列目录、搜索、读文件的碎步 Shell 命令代替一次并行读取。
  现有权限策略与外部 Hook 能拦住个别命令，但没有一个面向用户的开关来表达「本会话不要这样做」。
- 连续碎步、累计调用过多、上下文逼近上限这三种情况都没有面向模型的提醒。

## 证据

- 规格与判定规则见 [Agent 执行硬护栏](../../../apps/zcode-cli/docs/design/v2/agent-guardrails.md)。
- 拦截 / 放行命令、提醒触发与重置、Schema 校验的验收清单见规格第 3.3、4、7 节，对应测试文件：
  - [`agent-guardrails-rules.test.ts`](../../../apps/zcode-cli/packages/core/tests/agent-guardrails-rules.test.ts)：拦截 / 放行命令
  - [`agent-guardrails-watermarks.test.ts`](../../../apps/zcode-cli/packages/core/tests/agent-guardrails-watermarks.test.ts)：提醒触发与重置、会话隔离、销毁后静默
  - [`agent-guardrails-executor.test.ts`](../../../apps/zcode-cli/packages/core/tests/agent-guardrails-executor.test.ts)：执行链落点，被拦截的调用不运行 Hook、权限与 handler
  - [`agent-guardrails-runtime.test.ts`](../../../apps/zcode-cli/packages/core/tests/agent-guardrails-runtime.test.ts)：会话对象随 Runtime 创建与释放、token 读数来源
  - [`agent-guardrails-subagent.test.ts`](../../../apps/zcode-cli/packages/core/tests/agent-guardrails-subagent.test.ts)：子代理 Runtime 继承硬护栏、提醒计数从 0 起
  - [`agent-guardrails-preferences.test.ts`](../../../apps/zcode-cli/packages/bootstrap/tests/agent-guardrails-preferences.test.ts)：Schema 校验与协议字段

## 影响

- 默认配置下无变化：全部关闭，Host 不下发字段，executor 没有新增分支被执行。
- 打开后：硬护栏在工具执行前拦截并返回纠偏提示；水位提醒只在越过阈值时各提醒一次，其余时间静默。

## 处理方向

按原子批次拆分，每批独立可验证：

1. 规格与配置模型：Schema、默认值、协议字段、Host 下发、CLI 接线到 Runtime 配置、设置界面（中英文）。
2. 运行时：规则纯函数、水位状态机、executor 接线、生命周期清理，以及 core 侧测试。

## 来源

- 产品 Issue「新增可配置的 Agent 执行硬护栏与会话水位提醒（设置项 + 运行时生效）」，2026-12-09。

## 验证结果

2026-12-09，在分支 `feat/agent-guardrails-closeout` 的最终代码状态上执行。逐条命令的输出与归因见票 [03](03-alignment-and-final-checks.md) 的 Comments。

通过：

- core 五个护栏测试文件共 108 个用例；core `tsc --noEmit` 与 `build`
- bootstrap `tsc --noEmit`；`agent-guardrails-preferences.test.ts` 26 个用例
- CLI `pnpm lint`（0 errors）
- 根目录 `pnpm typecheck`、`pnpm lint`（0 errors）、`pnpm architecture:check --changed`（violations 0）
- `AgentGuardrailsSettingsSection.tsx` 的 React Hooks 专项扫描（0 条诊断）

未通过，按原因归类：

- 环境限制：bootstrap `tests/zcode-protocol.test.ts` 123 个里 1 个失败（集成终端 shell 初始化那条用例），本机稳定失败、单独运行同样失败，与护栏无关
- 既有加环境：根目录 `pnpm fmt:check` 与 CLI 的 `format:check` 退出码非 0。本功能文件里还在失败清单上的，原因是行尾（git 按 CRLF 检出）或改动前就有的差异；本功能新写、新改的行里两个文件的折行问题已修正
- 存量为主：`pnpm knip` 退出码 1，全仓未使用导出 2026 个；本功能文件占 5 条（见下）

本功能带入、先记在这里的：

- `rules.ts:240` 一条 `no-useless-escape` 警告
- `guardrail-flow.ts:12` 与 `rules.ts:10` 两处过时注释：还把 `context.source`、`context.guardrail` 写成拦截结果上的字段
- 5 条 knip 未使用导出：`AGENT_GUARDRAIL_SOURCE`、`AgentGuardrailBlock`、`AgentGuardrailCall`、`AgentGuardrailWatermarkInput`、`AgentGuardrailWatermarkResult`

## 未验证边界

- 桌面端设置区的界面验收没有做，由票 [04](04-settings-ui-acceptance.md) 跟踪。`AgentGuardrailsSettingsSection.tsx` 目前只有 Hooks 静态扫描，没有跑过渲染或交互验证
- 「新 Host + 旧 CLI」的版本耦合没有实测：旧 CLI 的 strict schema 会拒绝未知的 `agentGuardrails` 字段
- 子代理继承的测试只走前台 Explore 这一条路径。core/src 里 `new AgentRuntime` 只出现在 `subagent.ts` 的一处创建点上，后台派生按代码阅读走的是同一个创建点，但没有用例；fork 与旁路会话不经过它，继承路径同样只有代码阅读证据
- 子会话里只断言了 `blockChatterShellSearch` 的继承和累计调用提醒的计数。token 水位提醒在子会话里没有断言
- 子会话不能再派生是靠子 Runtime 自己的 `subagents.enabled: false`，不是靠硬护栏 `blockSubagents`，后者在子会话里的效果没有用例
- bootstrap 与 core 的全量套件没有在最终状态下重跑（bootstrap 全量在本机本身是红的，见票 03「审阅时需要知道的事实」一节）
