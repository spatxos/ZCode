import { modelMessageContentToText } from "@zcode/contracts";
import { isRuntimeAttachmentEntry, type RuntimeMessageEntry } from "../agent/message-history.js";
import { estimateTokens } from "../context/utils.js";

// 规则见 antigravity-style-compaction.md 第 5 节。区块由程序生成，不经模型转述，早期用户指令不会在
// 多轮「摘要的摘要」里被改掉或漏掉。继承靠下一轮压缩从摘要正文里把区块解析回来，所以渲染与解析
// 必须对称（5.3）。

/** 区块标题，独占一行。 */
const USER_REQUESTS_TITLE = "# User Requests (Chronological)";
// 上限是模块常量，不做成设置项。
const MAX_USER_REQUESTS = 20;
const MAX_USER_REQUEST_TOKENS = 500;
const MAX_USER_REQUESTS_TOTAL_TOKENS = 2_000;

/** buildCompactSummaryMessage 生成的摘要消息以这句开头，继承时靠它认出上一条摘要。 */
const COMPACT_SUMMARY_OPENING = "This session is being continued from a previous conversation";

const SYSTEM_REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const USER_REQUEST_ITEM = /^(\d+)\. (.*)$/;
/** 续行与只有空白的行的缩进；解析时去掉同样多的字符。 */
const CONTINUATION_INDENT = "   ";
const TRUNCATED_MARKER = "…[truncated]";

/**
 * 生成 User Requests 区块：被压缩历史里的真实用户消息，接在从上一条摘要消息继承的列表之后。
 * 没有内容时返回空串，调用方不输出空区块。
 */
export function buildCompactUserRequestsBlock(entries: readonly RuntimeMessageEntry[]): string {
  const previousSummary = findPreviousSummaryText(entries);
  const requests = previousSummary ? parseUserRequests(previousSummary) : [];
  for (const entry of entries) {
    const text = realUserRequestText(entry);
    if (text !== undefined) requests.push(text);
  }

  const kept = limitUserRequests(mergeDuplicateRequests(requests));
  if (kept.length === 0) return "";
  return [USER_REQUESTS_TITLE, ...kept.map(renderUserRequest)].join("\n");
}

/**
 * 最后一条压缩摘要消息的正文，历史里没有时返回 undefined。
 * 判定：user 角色、legacy_synthetic 来源、正文以摘要消息的开场说明开头。
 */
function findPreviousSummaryText(entries: readonly RuntimeMessageEntry[]): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (isRuntimeAttachmentEntry(entry)) continue;
    if (entry.message.role !== "user" || entry.metadata?.source !== "legacy_synthetic") continue;
    const text = modelMessageContentToText(entry.message.content);
    if (text.startsWith(COMPACT_SUMMARY_OPENING)) return text;
  }
  return undefined;
}

/**
 * 真实用户消息的正文，不是真实用户消息或处理后为空时返回 undefined。
 * 工具结果、附件条目和其他来源都不算，没有 source 字段的条目也不算。
 */
function realUserRequestText(entry: RuntimeMessageEntry): string | undefined {
  if (isRuntimeAttachmentEntry(entry)) return undefined;
  if (entry.message.role !== "user" || entry.metadata?.source !== "real_user") return undefined;

  // 只取文本块：图片、附件的占位符不是用户说过的话，只有图片或附件的消息因此为空。
  const content = entry.message.content;
  const body =
    typeof content === "string"
      ? content
      : content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .filter(Boolean)
          .join("\n\n");
  // `<system-reminder>` 块是运行时注入的，不是用户的原话。
  const text = body.replace(SYSTEM_REMINDER_BLOCK, "").replace(/\r\n?/g, "\n").trim();
  return text || undefined;
}

/** 正文相同的请求合并成一条，位置取最后一次出现的地方。 */
function mergeDuplicateRequests(requests: readonly string[]): string[] {
  const lastOccurrence = new Map<string, number>();
  requests.forEach((text, index) => lastOccurrence.set(text, index));
  return requests.filter((text, index) => lastOccurrence.get(text) === index);
}

function limitUserRequests(requests: readonly string[]): string[] {
  let kept = requests.map(truncateUserRequest);
  kept = kept.slice(-MAX_USER_REQUESTS);
  // 总量按各条正文的估算 token 之和计。从最旧的一条开始丢，最新的一条总是保留。
  let totalTokens = sumTokens(kept);
  while (kept.length > 1 && totalTokens > MAX_USER_REQUESTS_TOTAL_TOKENS) {
    totalTokens -= estimateTokens(kept[0]!);
    kept = kept.slice(1);
  }
  return kept;
}

/** 超过单条上限时保留开头，结尾加截断标记。标记算在单条上限内，继承回来的条目不会再截一次。 */
function truncateUserRequest(text: string): string {
  if (estimateTokens(text) <= MAX_USER_REQUEST_TOKENS) return text;
  const budget = MAX_USER_REQUEST_TOKENS - estimateTokens(TRUNCATED_MARKER);
  return `${longestPrefixWithinTokens(text, budget)}${TRUNCATED_MARKER}`;
}

/** 估算 token 不超过 budget 的最长前缀；估算值随前缀变长只增不减，所以可以二分。 */
function longestPrefixWithinTokens(text: string, budget: number): string {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  // 不把代理对切成两半。
  const end = low > 0 && /[\uD800-\uDBFF]/.test(text[low - 1]!) ? low - 1 : low;
  return text.slice(0, end);
}

function sumTokens(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + estimateTokens(text), 0);
}

/** `N. 正文`；正文里的换行写成续行，空行写成只有空格的一行，区块内因此没有空行。 */
function renderUserRequest(text: string, index: number): string {
  const [firstLine = "", ...restLines] = text.split("\n");
  return [
    `${index + 1}. ${firstLine}`,
    ...restLines.map((line) => `${CONTINUATION_INDENT}${line}`),
  ].join("\n");
}

/** 从摘要消息正文里解析区块，与 renderUserRequest 对称。没有区块时返回空数组。 */
function parseUserRequests(summaryText: string): string[] {
  const lines = summaryText.replace(/\r\n?/g, "\n").split("\n");
  const titleIndex = lines.indexOf(USER_REQUESTS_TITLE);
  if (titleIndex < 0) return [];

  const requests: string[] = [];
  for (const line of lines.slice(titleIndex + 1)) {
    const item = USER_REQUEST_ITEM.exec(line);
    if (item) {
      requests.push(item[2]!);
      continue;
    }
    if (line.startsWith(" ") && requests.length > 0) {
      requests[requests.length - 1] += `\n${line.slice(CONTINUATION_INDENT.length)}`;
      continue;
    }
    // 空行，或顶格的非条目行：区块结束。
    break;
  }
  return requests;
}
