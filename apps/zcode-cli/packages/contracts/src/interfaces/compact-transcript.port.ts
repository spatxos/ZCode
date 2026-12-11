// ============================================================
// Compact Transcript Port - archive of what a full compact replaces
// ============================================================

/**
 * Full Compact 追加到会话轨迹文件的一条记录，对应文件里的一行。
 * 字段规则见 docs/design/v2/compact/antigravity-style-compaction.md 4.3。
 */
export interface CompactTranscriptRecord {
  /** 一轮的第一条记录；宿主按它给 turnIndex 加一。 */
  startsTurn: boolean;
  /** ISO 8601，UTC。 */
  timestamp: string;
  /** `system` 是运行时合成的 user 侧消息（上一条压缩摘要、共享上下文、中断标记、续写标记）。 */
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  /** 仅 assistant：`input` 是工具入参 JSON 序列化后的字符串。 */
  toolCalls?: readonly { id: string; name: string; input: string }[];
  /** 仅 tool。 */
  toolCallId?: string;
  /** 仅 tool。 */
  toolName?: string;
  /** 仅在 text 被截断时出现。 */
  truncated?: boolean;
  /** 仅在 text 被截断时出现：截断前的字符数。 */
  originalChars?: number;
  /** 仅在工具结果带落盘路径时出现。 */
  artifactPath?: string;
}

/**
 * core 只生成记录；文件路径、turnIndex 与落盘归宿主。
 * 宿主在会话创建时注入，端口缺席即跳过归档；归档失败不得阻断压缩（规格 4.7）。
 */
export interface CompactTranscriptPort {
  appendCompactTranscript(input: {
    sessionId: string;
    records: readonly CompactTranscriptRecord[];
  }): Promise<{
    /** 轨迹文件的路径，写进压缩后的摘要消息供模型回查。 */
    path: string;
    /** 追加完成后文件里最大的 turnIndex。 */
    archivedTurnCount: number;
  }>;
}
