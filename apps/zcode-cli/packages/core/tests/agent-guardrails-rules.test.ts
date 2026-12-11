/**
 * Agent 执行硬护栏的规则判定（apps/zcode-cli/docs/design/v2/agent-guardrails.md 第 3 节）。
 *
 * 规则是纯函数，这里只钉「入参 → 结论」：
 *   1. 开关关闭时任何调用都不拦，默认配置零侵入；
 *   2. blockSubagents 按工具名拦 Agent / Task，不区分大小写；
 *   3. blockChatterShellSearch 只拦「整条命令都是只读搜读」的 Bash 调用：Issue 点名的应拦 / 应放行命令逐条列出，
 *      读类命令自带的写能力（sed -i、find -delete、sort -o 等）按放行处理；
 *   4. 读不出可靠结构（动态词、不支持的语法、超长）时放行：误杀的代价高于漏拦。
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_GUARDRAILS, type AgentGuardrailsSettings } from "@zcode/shared";
import {
  agentGuardrailToolAdvice,
  evaluateAgentGuardrails,
  isBashToolName,
  isChatterShellSearchCommand,
} from "../src/tool/guardrails/rules.js";

const chatterSearch: AgentGuardrailsSettings = {
  ...DEFAULT_AGENT_GUARDRAILS,
  blockChatterShellSearch: true,
};

const blockSubagents: AgentGuardrailsSettings = {
  ...DEFAULT_AGENT_GUARDRAILS,
  blockSubagents: true,
};

function evaluateBash(config: AgentGuardrailsSettings, command: string) {
  return evaluateAgentGuardrails(config, { toolName: "Bash", input: { command } });
}

describe("blockSubagents", () => {
  it.each(["Agent", "agent", "TASK", " Task "])(
    "blocks the %s tool by name, case-insensitively",
    (toolName) => {
      const block = evaluateAgentGuardrails(blockSubagents, {
        toolName,
        input: { description: "scan the repo" },
      });

      expect(block?.guardrail).toBe("blockSubagents");
      expect(block?.message).toContain("subagents are disabled in this session");
      expect(block?.message).toContain(toolName.trim());
    },
  );

  it("leaves every other tool alone", () => {
    for (const toolName of ["Read", "SendMessage", "Agents", "AgentOutput"]) {
      expect(evaluateAgentGuardrails(blockSubagents, { toolName, input: {} })).toBeUndefined();
    }
  });

  it("does nothing when the switch is off", () => {
    expect(
      evaluateAgentGuardrails(DEFAULT_AGENT_GUARDRAILS, { toolName: "Agent", input: {} }),
    ).toBeUndefined();
  });
});

describe("blockChatterShellSearch", () => {
  it.each([
    // Issue 验收条件 ③：必须拦下的「一条一条搜读」
    ['cd "D:/Github/ZCode" && rg -l -i "foo|bar" | head -30'],
    ['grep -n "alpha" a.txt; echo ===; grep -n "beta" b.txt'],
    ['find . -name "*.ts"; cat package.json'],
    ['powershell -Command "Get-ChildItem -Recurse -Filter *.md"'],
    ['powershell -Command "Get-Content README.md -TotalCount 40"'],
    // 单条只读命令与只读命令之间的组合
    ["ls -la"],
    ["cat notes.md"],
    ['rg -n "pattern" src'],
    ["wc -l a.txt"],
    ["nl -ba server.ts"],
    ["tail -n 20 run.log"],
    ["head -n 5 a.txt"],
    ["sed -n '1,20p' file.txt"],
    ['find . -type f -name "*.md" | head -5'],
    ["rg --files | wc -l"],
    ["ls -la | grep foo"],
    ["sort names.txt | uniq -c | sort -rn"],
    // 不落盘的重定向不改变「纯搜读」
    ["rg missing src 2>/dev/null"],
    ["cat a.txt 2>&1"],
    // PowerShell 的缩写、别名，以及引号里的管道符
    ['pwsh -NoProfile -Command "gc notes.md"'],
    ["powershell -Command \"Select-String -Path a.txt -Pattern 'x|y'\""],
  ])("blocks %s", (command) => {
    const block = evaluateBash(chatterSearch, command);

    expect(block?.guardrail).toBe("blockChatterShellSearch");
    expect(block?.message).toContain("blockChatterShellSearch");
    expect(block?.message).toContain("Do not retry it as smaller pieces.");
    expect(isChatterShellSearchCommand(command)).toBe(true);
  });

  it.each([
    // Issue 验收条件 ③：必须原样放行
    ["dotnet test tests/Foo.Tests.csproj --filter Bar | tail -6"],
    ["git status && git diff"],
    ["pnpm typecheck"],
    ['python -c "print(1)"'],
    ["powershell -File check.ps1"],
    ["mkdir -p out && pdftotext in.pdf out/in.txt"],
    ["rm -rf out"],
    ["echo hi > out.txt"],
    // 名单外的命令，哪怕整条命令里只出现一次
    ["find . -name x | xargs grep -l foo"],
    ["cat a.txt | awk '{print $1}'"],
    ["cat a.txt | tee b.txt"],
    ["ls && pnpm install"],
    ["git log --oneline -n 5"],
    // 会落盘的输出重定向
    ["ls -l > out.txt"],
    ["cat a.txt >> log.txt"],
    ["cat a.txt <> b.txt"],
    // 只读名单里自带写能力的选项
    ["sed -i 's/a/b/' file.txt"],
    ["sed --in-place=.bak 's/a/b/' file.txt"],
    ["sed -n '/foo/w out.txt'"],
    ["sed 's/a/b/w out.txt'"],
    ["sed 'w out.txt'"],
    ["sed -f script.sed file.txt"],
    ["sed --file=script.sed file.txt"],
    ["find . -name x -delete"],
    ["find . -name x -exec rm {} +"],
    ["find . -name x -fprint out.txt"],
    ["sort -o out.txt in.txt"],
    ["sort --output=out.txt in.txt"],
    ["tree -o out.txt"],
    ["uniq a.txt b.txt"],
    // PowerShell：脚本文件、编码命令、带副作用或读不出意图的段落
    ["powershell -File check.ps1"],
    ["powershell -F check.ps1"],
    ['powershell -Command "Get-ChildItem | Remove-Item -Recurse"'],
    ['powershell -Command "Set-Content a.txt hi"'],
    ['powershell -Command "Get-ChildItem > out.txt"'],
    ['powershell -Command "(Get-Content a.txt).Length"'],
    ['powershell -Command "Get-ChildItem; $x = 1"'],
    ["powershell -EncodedCommand R2V0LUNoaWxkSXRlbQ=="],
    ["powershell -Command"],
    // 读不出可靠结构：动态词、不支持的语法、环境变量前置赋值、空输入
    ["cat $(pwd)/notes.md"],
    ["ls $HOME"],
    ['for f in a b; do cat "$f"; done'],
    ["FOO=1 cat file.txt"],
    [""],
    // 没有任何只读命令
    ["echo hi"],
    ["cd src"],
    [": && true"],
  ])("passes %s", (command) => {
    expect(evaluateBash(chatterSearch, command)).toBeUndefined();
    expect(isChatterShellSearchCommand(command)).toBe(false);
  });

  it("only inspects Bash tool calls, matched case-insensitively", () => {
    for (const toolName of ["Bash", "BASH", " bash "]) {
      expect(isBashToolName(toolName)).toBe(true);
      expect(
        evaluateAgentGuardrails(chatterSearch, { toolName, input: { command: "cat a.txt" } })
          ?.guardrail,
      ).toBe("blockChatterShellSearch");
    }

    expect(isBashToolName("BashOutput")).toBe(false);
    // 同一条命令经别的工具名进来不归这条护栏管
    expect(
      evaluateAgentGuardrails(chatterSearch, {
        toolName: "PowerShell",
        input: { command: "cat a.txt" },
      }),
    ).toBeUndefined();
  });

  it("passes when the input carries no command string", () => {
    for (const input of [{}, { command: 42 }, { command: null }, "cat a.txt", null, undefined]) {
      expect(evaluateAgentGuardrails(chatterSearch, { toolName: "Bash", input })).toBeUndefined();
    }
  });

  it("does not inspect shell commands when the switch is off", () => {
    expect(evaluateBash(DEFAULT_AGENT_GUARDRAILS, "cat a.txt")).toBeUndefined();
  });

  it("points only at the native tools this session actually registered", () => {
    const call = { toolName: "Bash", input: { command: "cat a.txt" } };

    expect(
      evaluateAgentGuardrails(chatterSearch, { ...call, hasTool: () => true })?.message,
    ).toContain("Read known files with the native Read tool");
    expect(
      evaluateAgentGuardrails(chatterSearch, { ...call, hasTool: () => true })?.message,
    ).toContain("use Grep / Glob");
    expect(
      evaluateAgentGuardrails(chatterSearch, { ...call, hasTool: () => false })?.message,
    ).not.toContain("native Read tool");
    expect(
      evaluateAgentGuardrails(chatterSearch, { ...call, hasTool: () => false })?.message,
    ).not.toContain("Grep");

    expect(agentGuardrailToolAdvice(undefined)).toBe(agentGuardrailToolAdvice(() => false));
    expect(agentGuardrailToolAdvice((toolName) => toolName === "Grep")).toBe(
      "Read known files in one batched step instead of one shell command per file; " +
        "merge multi-point searches into a single command, or use Grep",
    );
  });
});
