// ============================================================
// Compact Transcript Archive - Full Compact 归档被摘要替换的那段历史
// 规格见 docs/design/v2/compact/antigravity-style-compaction.md 第 4 节。
// core 只把 runtime 条目转成记录；文件路径、turnIndex 与落盘归宿主（CompactTranscriptPort）。
// ============================================================

import {
  dropTrailingHighSurrogate,
  traceContextToLogContext,
  type CompactTranscriptRecord,
  type ModelMessageContent,
  type TraceContext,
} from "@zcode/contracts";
import { isRuntimeAttachmentEntry, type RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";

/** `system` 与 assistant 正文上限；用户消息不截断。 */
const TRANSCRIPT_TEXT_MAX_CHARS = 4_000;
const TRANSCRIPT_TOOL_RESULT_MAX_CHARS = 2_000;
const TRANSCRIPT_TOOL_INPUT_MAX_CHARS = 1_000;

// 用户消息里的 `<system-reminder>` 块是运行时注入的，不是用户原话；与 compact/user-requests.ts 同一条规则。
const SYSTEM_REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

// 执行器在超预算的工具结果末尾追加的提示（tool/executor/result-serialization.ts）：
// `\n\n[Tool output truncated by resultBudget: artifactPath=<路径>, originalBytes=N, maxModelBytes=N, strategy=S]`，
// 其中 `artifactPath=<路径>, ` 一段只在带落盘路径时出现。提示独占最后一行。
const RESULT_BUDGET_MARKER = /\n\n\[Tool output truncated by resultBudget: ([^\n]*)\]$/;
const RESULT_BUDGET_ARTIFACT_PATH = /(?:^|, )artifactPath=(.+?), originalBytes=\d+, /;

type TranscriptText = Pick<
  CompactTranscriptRecord,
  "text" | "truncated" | "originalChars" | "artifactPath"
>;

/** 文本块按出现顺序用 `\n` 连接；reasoning、图片、文件等非文本块不进轨迹。 */
function entryText(content: ModelMessageContent): string {
  if (typeof content === "string") return content;
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** 保留开头；标记里的数字是实际保留的原文字符数（去掉半个代理对后可能比上限少 1）。 */
function truncateHead(text: string, maxChars: number): TranscriptText {
  if (text.length <= maxChars) return { text };
  const head = dropTrailingHighSurrogate(text.slice(0, maxChars));
  return {
    text: `${head}\n…[truncated: showing ${head.length} of ${text.length} characters]`,
    truncated: true,
    originalChars: text.length,
  };
}

/**
 * 工具结果正文截断。带落盘提示时提示完整保留在预览末尾，正文只占剩余额度：
 * 提示里有落盘路径，模型回查完整输出时还要靠它。
 */
function truncateToolResult(text: string): TranscriptText {
  const markerMatch = RESULT_BUDGET_MARKER.exec(text);
  const artifactPath = markerMatch
    ? RESULT_BUDGET_ARTIFACT_PATH.exec(markerMatch[1])?.[1]
    : undefined;
  const pathFields = artifactPath ? { artifactPath } : {};
  if (text.length <= TRANSCRIPT_TOOL_RESULT_MAX_CHARS) return { text, ...pathFields };
  const marker = markerMatch?.[0];
  if (marker === undefined) {
    return { ...truncateHead(text, TRANSCRIPT_TOOL_RESULT_MAX_CHARS), ...pathFields };
  }
  const body = text.slice(0, text.length - marker.length);
  const head = dropTrailingHighSurrogate(
    body.slice(0, Math.max(0, TRANSCRIPT_TOOL_RESULT_MAX_CHARS - marker.length)),
  );
  return {
    text: `${head}${marker}\n…[truncated: showing ${head.length} of ${text.length} characters]`,
    truncated: true,
    originalChars: text.length,
    ...pathFields,
  };
}

/** 工具入参序列化；没有入参时为空串，无法序列化的入参退回 String()。超过上限后以 `…[truncated]` 结尾。 */
function serializeToolInput(input: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(input) ?? "";
  } catch {
    serialized = String(input);
  }
  if (serialized.length <= TRANSCRIPT_TOOL_INPUT_MAX_CHARS) return serialized;
  const head = dropTrailingHighSurrogate(serialized.slice(0, TRANSCRIPT_TOOL_INPUT_MAX_CHARS));
  return `${head}…[truncated]`;
}

/**
 * 把一批 runtime 条目转成轨迹记录（规格 4.3、4.4），不落盘。
 * `entries` 是本次 Full Compact 真正被摘要的那批（entriesToSummarize）。
 */
export function buildCompactTranscriptRecords(
  entries: readonly RuntimeMessageEntry[],
  options: { archivedAtMs: number },
): CompactTranscriptRecord[] {
  // 结果消息上可能没有 toolName，先记下本批次里每个工具调用的名字。
  const toolNames = new Map<string, string>();
  for (const entry of entries) {
    if (isRuntimeAttachmentEntry(entry) || entry.message.role !== "assistant") continue;
    for (const toolCall of entry.message.toolCalls ?? []) {
      toolNames.set(toolCall.id, toolCall.name);
    }
  }

  const records: CompactTranscriptRecord[] = [];
  for (const entry of entries) {
    // 附件条目（系统提醒、压缩后补回的文件等）不归档。
    if (isRuntimeAttachmentEntry(entry)) continue;
    const { message, metadata, time } = entry;
    // 冷恢复读回的 time 不是可用数字时，按「没有 time」处理，用本次归档时间。
    const timestamp = new Date(
      time !== undefined && Number.isFinite(time) ? time : options.archivedAtMs,
    ).toISOString();

    if (message.role === "assistant") {
      const toolCalls = message.toolCalls?.map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.name,
        input: serializeToolInput(toolCall.input),
      }));
      records.push({
        startsTurn: false,
        timestamp,
        role: "assistant",
        ...truncateHead(entryText(message.content), TRANSCRIPT_TEXT_MAX_CHARS),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      });
      continue;
    }

    if (message.role === "tool") {
      const toolName =
        message.toolName ??
        (message.toolCallId !== undefined ? toolNames.get(message.toolCallId) : undefined);
      records.push({
        startsTurn: false,
        timestamp,
        role: "tool",
        ...truncateToolResult(entryText(message.content)),
        ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
        ...(toolName !== undefined ? { toolName } : {}),
      });
      continue;
    }

    if (message.role === "user" && metadata?.source === "real_user") {
      // 用户原话不截断。去掉 system-reminder 后为空也照常写出，否则这一轮不会被计数。
      records.push({
        startsTurn: true,
        timestamp,
        role: "user",
        text: entryText(message.content).replace(SYSTEM_REMINDER_BLOCK, ""),
      });
      continue;
    }

    // 其余 user 侧条目是运行时合成的（上一条压缩摘要、共享上下文、中断标记、续写标记），记为 system。
    // role 为 system 的消息条目属于会话前缀，正常不进入 entriesToSummarize；万一进入，同样按 system 留档。
    records.push({
      startsTurn: false,
      timestamp,
      role: "system",
      ...truncateHead(entryText(message.content), TRANSCRIPT_TEXT_MAX_CHARS),
    });
  }
  return records;
}

/**
 * Full Compact 归档（规格 4.5、4.7）。端口缺席、`compact.archiveTranscript === false` 或没有可归档的
 * 记录时不调用端口并返回 undefined。端口抛错或 reject 只记一条 warn。两种情况摘要消息都不带轨迹指针。
 */
export async function archiveCompactTranscript(
  runtime: Pick<AgentRuntimeInternal, "compactTranscript" | "config" | "logger" | "sessionId">,
  input: {
    entries: readonly RuntimeMessageEntry[];
    nowMs: number;
    traceContext: TraceContext;
  },
): Promise<{ path: string; archivedTurnCount: number } | undefined> {
  const port = runtime.compactTranscript;
  if (!port || runtime.config.compact?.archiveTranscript === false) return undefined;
  // 生成记录与调用端口都在降级范围内：归档的任何失败都不能让压缩失败。
  let records: CompactTranscriptRecord[] = [];
  try {
    records = buildCompactTranscriptRecords(input.entries, { archivedAtMs: input.nowMs });
    if (records.length === 0) return undefined;
    return await port.appendCompactTranscript({ sessionId: runtime.sessionId, records });
  } catch (error) {
    runtime.logger?.warn(
      "Compact transcript archive failed; the summary continues without the transcript pointer",
      {
        ...traceContextToLogContext(input.traceContext),
        error: error instanceof Error ? error.message : String(error),
        event: "compact.transcript.archive_failed",
        module: "core.runtime",
        recordCount: records.length,
        sessionId: runtime.sessionId,
      },
    );
    return undefined;
  }
}
