import type { AgentGuardrailsSettings } from "@zcode/shared";
import { analyzeBashCommand, type BashCommandInvocation } from "../handlers/bash-command-parser.js";
import {
  isSedInPlaceOption,
  uniqCommandIsDangerous,
} from "../handlers/bash-readonly-policy-callbacks.js";
import { isFindWriteOption } from "../handlers/bash-readonly-policy-argv-direct.js";
import { commandBasename } from "../handlers/guarded/word.js";

/** 护栏名，同时是错误结果 `context.guardrail` 的取值。 */
export type AgentGuardrailName = "blockSubagents" | "blockChatterShellSearch";

export interface AgentGuardrailBlock {
  guardrail: AgentGuardrailName;
  /** 给模型的纠偏提示，同时是错误结果的 message。 */
  message: string;
}

export interface AgentGuardrailCall {
  toolName: string;
  input: unknown;
  /** 会话工具注册表探针：提示里只点名本会话真有的原生工具，没注册的不提。 */
  hasTool?: (toolName: string) => boolean;
}

export function isBashToolName(toolName: string): boolean {
  return toolName.trim().toLowerCase() === "bash";
}

/**
 * 两条硬护栏的判定（agent-guardrails.md 第 3 节）。纯函数：不读会话状态、不产生副作用，
 * 同一入参永远得到同一结论。返回 undefined 表示放行。
 */
export function evaluateAgentGuardrails(
  config: AgentGuardrailsSettings,
  call: AgentGuardrailCall,
): AgentGuardrailBlock | undefined {
  if (config.blockSubagents && SUBAGENT_TOOL_NAMES.has(call.toolName.trim().toLowerCase())) {
    return {
      guardrail: "blockSubagents",
      message:
        `Blocked by the session guardrail (blockSubagents): subagents are disabled in this session. ` +
        `Do the work directly in this session with your own tools, and do not call ${call.toolName} again.`,
    };
  }
  if (config.blockChatterShellSearch && isBashToolName(call.toolName)) {
    const command = readBashCommand(call.input);
    if (command !== undefined && isChatterShellSearchCommand(command)) {
      return {
        guardrail: "blockChatterShellSearch",
        message:
          `Blocked by the session guardrail (blockChatterShellSearch): this command only lists, searches, ` +
          `or reads, which should not be done one shell command at a time. ` +
          `${agentGuardrailToolAdvice(call.hasTool)}. Do not retry it as smaller pieces.`,
      };
    }
  }
  return undefined;
}

/** 当前版本注册表里只有 Agent；Task 是同类工具的通用名，一并列入，避免别名绕过。 */
const SUBAGENT_TOOL_NAMES = new Set(["agent", "task"]);

function readBashCommand(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const command = (input as { command?: unknown }).command;
  return typeof command === "string" ? command : undefined;
}

/**
 * 纠偏提示里对原生工具的指引。工具名每次现查注册表：ToolSearch 或 allowlist 会话里未必有 Read / Grep / Glob，
 * 点名一个不存在的工具只会换来一次 ToolNotFound。
 */
export function agentGuardrailToolAdvice(
  hasTool: ((toolName: string) => boolean) | undefined,
): string {
  const read = hasTool?.("Read") === true;
  const search = ["Grep", "Glob"].filter((toolName) => hasTool?.(toolName) === true);
  const readAdvice = read
    ? "read known files with the native Read tool, several calls in one turn"
    : "read known files in one batched step instead of one shell command per file";
  const searchAdvice =
    search.length > 0
      ? `merge multi-point searches into a single command, or use ${search.join(" / ")}`
      : "merge multi-point searches into a single command";
  return `${readAdvice[0]?.toUpperCase()}${readAdvice.slice(1)}; ${searchAdvice}`;
}

/**
 * 纯搜读 Shell 命令的判定（agent-guardrails.md 3.3）。输入是 Bash 工具的 command 原文，
 * 与权限策略共用同一个解析器，但不改动既有的 isSearchOrReadBashCommand。
 */
export function isChatterShellSearchCommand(command: string): boolean {
  const analysis = analyzeBashCommand(command);
  // 放行优先：解析不出可靠结构（含超长命令）、含不支持的语法或动态词时不下结论。误杀的代价高于漏拦。
  if (
    analysis.commands.length === 0 ||
    analysis.hasParseErrors ||
    analysis.hasUnsupportedSyntax ||
    analysis.hasDynamicWords
  ) {
    return false;
  }
  let readOnly = 0;
  for (const bashCommand of analysis.commands) {
    const kind = classifyBashCommand(bashCommand);
    // 只要有一条会落盘或不在只读名单里的命令，整条命令就不是「纯搜读」。
    if (kind === "other") return false;
    if (kind === "readonly") readOnly += 1;
  }
  return readOnly > 0;
}

type CommandKind = "readonly" | "other" | "ignored";

/**
 * 只读名单与壳语句名单见 agent-guardrails.md 3.3；名单外的命令一律按「其他命令」放行。
 * PowerShell 的 cmdlet 名与别名也在名单里：Windows 会话可以选 PowerShell 作为 Bash 工具的执行壳，
 * 那时 command 原文就是 PowerShell 语法。
 */
const READ_ONLY_BASH_COMMANDS = new Set([
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "findstr",
  "select-string",
  "sed",
  "nl",
  "cat",
  "head",
  "tail",
  "get-content",
  "ls",
  "dir",
  "find",
  "tree",
  "wc",
  "sort",
  "uniq",
  "gci",
  "gc",
  "sls",
  "get-childitem",
]);
const SHELL_STATEMENT_COMMANDS = new Set([
  "cd",
  "pushd",
  "popd",
  "echo",
  "printf",
  "true",
  "false",
  ":",
  "[",
  "test",
]);
const POWERSHELL_COMMANDS = new Set(["powershell", "pwsh"]);
const READ_ONLY_POWERSHELL_COMMANDS = new Set([
  "get-childitem",
  "gci",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "ls",
  "dir",
  "cat",
]);

/** 会落盘的输出重定向；`2>&1`、`2>/dev/null` 这类不算写。 */
const OUTPUT_REDIRECT_OPERATORS = new Set([">", ">>", ">|", "&>", "&>>", "<>"]);

function classifyBashCommand(command: BashCommandInvocation): CommandKind {
  const name = commandName(command);
  // 带环境变量前置赋值的命令不判为纯搜读：赋值之后可能跟任何命令，读不出意图时一律放行。
  if (!name || command.hasAssignmentPrefix) return "other";
  if (hasFileWriteRedirect(command)) return "other";
  if (SHELL_STATEMENT_COMMANDS.has(name)) return "ignored";
  if (POWERSHELL_COMMANDS.has(name)) return classifyPowerShellCommand(command.argv.slice(1));
  if (!READ_ONLY_BASH_COMMANDS.has(name)) return "other";
  return hasWriteOption(name, command) ? "other" : "readonly";
}

/**
 * 命令名取 argv 首词对应的原文词：words 只比 argv 多出一项，且多出的只可能是被提升的 time 关键字
 * （bash-command-parser.ts 的 collectPipelineCommands）。commandBasename 对动态词返回 undefined。
 */
function commandName(command: BashCommandInvocation): string | undefined {
  const word = command.words[command.words.length - command.argv.length];
  return word ? commandBasename(word, process.platform === "win32")?.toLowerCase() : undefined;
}

function hasFileWriteRedirect(command: BashCommandInvocation): boolean {
  return command.redirects.some(
    (redirect) =>
      OUTPUT_REDIRECT_OPERATORS.has(redirect.operator) && !isNullRedirectTarget(redirect.target),
  );
}

/** /dev/null、NUL 这类空设备与标准流不是真实文件，往它们里写不产生副作用。 */
function isNullRedirectTarget(target: string): boolean {
  const normalized = target.trim().replace(/\\/g, "/").toLowerCase();
  return (
    normalized === "/dev/null" ||
    normalized === "nul" ||
    normalized === "/dev/stdout" ||
    normalized === "/dev/stderr"
  );
}

/**
 * 只读名单里自带写能力的命令。find / sed 的 -i / uniq 逐个复用权限策略的同一批判定，
 * 两处对「这条命令会不会落盘」的结论保持一致；sed 的脚本文件与 w 命令、tree / sort 的输出选项是这里另补的。
 */
function hasWriteOption(name: string, command: BashCommandInvocation): boolean {
  const args = command.argv.slice(1);
  switch (name) {
    case "sed":
      return args.some(
        (arg) =>
          isSedInPlaceOption(arg) ||
          SED_SCRIPT_FILE_OPTION.test(arg) ||
          SED_WRITE_COMMAND.test(arg),
      );
    case "find":
      return args.some(isFindWriteOption);
    case "tree":
      return args.some(isTreeOutputOption);
    case "uniq":
      return uniqCommandIsDangerous(command.commandText, args);
    case "sort":
      return args.some(isSortOutputOption);
    default:
      return false;
  }
}

/** sed 的 w / W 命令与 s 命令的 w 标志会把结果写进文件；w 前面只可能是行首、空白、分号、花括号或地址的斜杠。 */
const SED_WRITE_COMMAND = /(?:^|[\s;{}\/])w/i;
/** sed -f / --file 的脚本内容在文件里，看不到有没有 w，同样按写处理。 */
const SED_SCRIPT_FILE_OPTION = /^-[a-z]*f|^--file(=|$)/i;

function isSortOutputOption(arg: string): boolean {
  return arg === "--output" || arg.startsWith("--output=") || /^-[a-z]*o[a-z]*$/i.test(arg);
}

/** 与权限策略的 treeArgvHasOutputOption 同口径：`-o`、`--output`，以及任何含 o 的短选项簇。 */
function isTreeOutputOption(arg: string): boolean {
  return (
    arg === "-o" ||
    arg === "--output" ||
    arg.startsWith("--output=") ||
    (arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes("o"))
  );
}

/** PowerShell 的参数名允许缩写：-c / -co / … / -command 都指向 -Command，-f 系列指向 -File。 */
const POWERSHELL_FILE_OPTION = /^-(?:f|fi|fil|file)$/i;
const POWERSHELL_COMMAND_OPTION = /^-(?:c|co|com|comm|comma|comman|command)$/i;
/** 重定向、变量、子表达式、脚本块、调用操作符、转义与赋值都会让静态判断失效，出现即放行。 */
const POWERSHELL_DYNAMIC_TEXT = /[>${(&`=]/;

/**
 * `powershell -Command "<脚本>"` 的判定。脚本是 PowerShell 自己的语法，Bash 解析器只负责剥掉外层引号，
 * 段落要在这里另拆。
 */
function classifyPowerShellCommand(args: readonly string[]): CommandKind {
  if (args.some((arg) => POWERSHELL_FILE_OPTION.test(arg) || /\.ps1$/i.test(arg))) return "other";
  const commandIndex = args.findIndex((arg) => POWERSHELL_COMMAND_OPTION.test(arg));
  // -EncodedCommand 等不是 -Command 的调用：读不出脚本内容，放行。
  if (commandIndex < 0) return "other";
  const script = args.slice(commandIndex + 1).join(" ");
  if (POWERSHELL_DYNAMIC_TEXT.test(script)) return "other";
  const segments = stripQuotedText(script)
    .split(/[|;\n]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) return "other";
  const readOnly = segments.every((segment) =>
    READ_ONLY_POWERSHELL_COMMANDS.has(segment.split(/\s+/)[0]?.toLowerCase() ?? ""),
  );
  return readOnly ? "readonly" : "other";
}

/** 去掉单/双引号内的文本，让 `Select-String -Pattern 'a|b'` 里的管道符不参与拆段。 */
function stripQuotedText(text: string): string {
  let result = "";
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) {
        // 同风格连续两个引号是转义后的字面量，不是结束符。
        if (text[index + 1] === quote) index += 1;
        else quote = undefined;
      } else if (quote === '"' && char === "\\" && text[index + 1] === '"') {
        index += 1;
      }
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else result += char;
  }
  return result;
}
