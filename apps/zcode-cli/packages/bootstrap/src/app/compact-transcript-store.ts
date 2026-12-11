// ============================================================
// Node Compact Transcript Store - CompactTranscriptPort 的宿主实现
// 规格见 docs/design/v2/compact/antigravity-style-compaction.md 4.1～4.8。
// ============================================================

import { appendFile, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CompactTranscriptPort, CompactTranscriptRecord } from "@zcode/contracts";

/** 追加前读取的文件尾部；最后几行比窗口还大时按需扩大。 */
const TAIL_READ_BYTES = 256 * 1024;
/** 参与尾部去重的最多记录数；一次归档的记录数远小于这个值。 */
const MAX_DEDUP_KEYS = 256;

export interface NodeCompactTranscriptStoreOptions {
  /** 所有会话轨迹的根目录；每个会话一个子目录。 */
  rootDir: string;
}

/** 落盘的一行；键的顺序即文件里的顺序（规格 4.3 的示例）。 */
interface TranscriptLine {
  /** 轮序号，从 1 起；每行都带，由宿主按 startsTurn 累加。 */
  turnIndex: number;
  timestamp: string;
  role: CompactTranscriptRecord["role"];
  /** 只有 true 才写；false 不写这个键。 */
  startsTurn?: true;
  /** 仅 tool。 */
  toolCallId?: string;
  /** 仅 tool。 */
  toolName?: string;
  text: string;
  toolCalls?: CompactTranscriptRecord["toolCalls"];
  truncated?: boolean;
  originalChars?: number;
  artifactPath?: string;
}

interface TranscriptTail {
  /** 文件存在且不以换行结束时为 true：追加前先补一个换行，不接在残行后面。 */
  missingFinalNewline: boolean;
  /** 文件里出现过的最大 turnIndex；没有则 0。 */
  maxTurnIndex: number;
  /** 文件尾部记录的去重键，按文件顺序；无法解析的残行跳过。 */
  dedupKeys: string[];
}

/** 与 NodeToolArtifactStore 同一规则：会话 ID 只留安全字符，目录名有长度上限。 */
function sanitizePathSegment(value: string): string {
  const safe = value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  // "." 与 ".." 全是安全字符，但会被当成目录跳转，不能当会话目录名。
  return !safe || safe === "." || safe === ".." ? "unknown" : safe;
}

/** 去重只看角色、工具调用 ID 与正文（规格 4.6）。 */
function dedupKeyOf(record: { role?: unknown; toolCallId?: unknown; text?: unknown }): string {
  return JSON.stringify([
    typeof record.role === "string" ? record.role : "",
    typeof record.toolCallId === "string" ? record.toolCallId : "",
    typeof record.text === "string" ? record.text : "",
  ]);
}

function toTranscriptLine(record: CompactTranscriptRecord, turnIndex: number): TranscriptLine {
  return {
    turnIndex,
    timestamp: record.timestamp,
    role: record.role,
    ...(record.startsTurn ? { startsTurn: true as const } : {}),
    ...(record.toolCallId !== undefined ? { toolCallId: record.toolCallId } : {}),
    ...(record.toolName !== undefined ? { toolName: record.toolName } : {}),
    text: record.text,
    ...(record.toolCalls !== undefined ? { toolCalls: record.toolCalls } : {}),
    ...(record.truncated !== undefined ? { truncated: record.truncated } : {}),
    ...(record.originalChars !== undefined ? { originalChars: record.originalChars } : {}),
    ...(record.artifactPath !== undefined ? { artifactPath: record.artifactPath } : {}),
  };
}

function inspectTail(lines: readonly string[]): Pick<TranscriptTail, "maxTurnIndex" | "dedupKeys"> {
  let maxTurnIndex = 0;
  const dedupKeys: string[] = [];
  for (const line of lines) {
    // 残行（写到一半中断、不是完整 JSON）跳过，不影响之后的追加。
    let parsed: unknown;
    try {
      parsed = line ? JSON.parse(line) : null;
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const written = parsed as Partial<TranscriptLine>;
    if (typeof written.turnIndex === "number" && Number.isFinite(written.turnIndex)) {
      maxTurnIndex = Math.max(maxTurnIndex, written.turnIndex);
    }
    if (typeof written.role === "string" && typeof written.text === "string") {
      dedupKeys.push(dedupKeyOf(written));
      if (dedupKeys.length > MAX_DEDUP_KEYS) dedupKeys.shift();
    }
  }
  return { maxTurnIndex, dedupKeys };
}

/** 只读文件尾部；文件不存在按空处理。 */
async function readTail(path: string): Promise<TranscriptTail> {
  let windowBytes = TAIL_READ_BYTES;
  for (;;) {
    let handle;
    try {
      handle = await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        return { missingFinalNewline: false, maxTurnIndex: 0, dedupKeys: [] };
      }
      throw error;
    }
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, size - windowBytes);
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      const chunk = buffer.toString("utf8");
      const parts = chunk.split("\n");
      // 从文件中间读起时第一段是被截断的半行；文件以换行结尾时最后一段是空串。
      const body = parts.slice(
        start > 0 ? 1 : 0,
        chunk.endsWith("\n") ? parts.length - 1 : parts.length,
      );
      const tail = inspectTail(body);
      // 窗口里没读到带轮次的完整行（最后一条记录比窗口还大）：扩大窗口重读，直到读到文件开头，
      // 否则轮次计数和去重都会漏掉文件真正的末尾。
      if (tail.maxTurnIndex > 0 || start === 0) {
        return {
          ...tail,
          missingFinalNewline: size > 0 && !chunk.endsWith("\n"),
        };
      }
    } finally {
      await handle.close();
    }
    windowBytes *= 4;
  }
}

/** 文件末尾 k 条与新批次前 k 条逐条相同时，返回最大的 k。 */
function overlapLength(tailKeys: readonly string[], headKeys: readonly string[]): number {
  for (let k = Math.min(tailKeys.length, headKeys.length); k > 0; k -= 1) {
    let same = true;
    for (let i = 0; i < k; i += 1) {
      if (tailKeys[tailKeys.length - k + i] !== headKeys[i]) {
        same = false;
        break;
      }
    }
    if (same) return k;
  }
  return 0;
}

/**
 * CompactTranscriptPort 的 Node 宿主实现：每个会话一个 JSONL 文件，Full Compact 时追加。
 * 路径 <rootDir>/<sanitizePathSegment(sessionId)>/transcript.jsonl。
 */
export function createNodeCompactTranscriptStore(
  options: NodeCompactTranscriptStoreOptions,
): CompactTranscriptPort {
  // 同一会话的追加在进程内串行：读尾部和追加是同一步骤，并发调用各读各的尾部会让去重和轮次计数都算错。
  const queues = new Map<string, Promise<unknown>>();

  const runSerial = <T>(sessionId: string, task: () => Promise<T>): Promise<T> => {
    const queued = (queues.get(sessionId) ?? Promise.resolve()).catch(() => undefined).then(task);
    queues.set(sessionId, queued);
    void queued
      .catch(() => undefined)
      .then(() => {
        if (queues.get(sessionId) === queued) queues.delete(sessionId);
      });
    return queued;
  };

  return {
    appendCompactTranscript: ({ sessionId, records }) =>
      runSerial(sessionId, async () => {
        const path = join(options.rootDir, sanitizePathSegment(sessionId), "transcript.jsonl");
        const tail = await readTail(path);
        // 新批次开头与文件尾部重叠的部分不再写第二遍（规格 4.6），也不重复计轮。
        const skipped = overlapLength(
          tail.dedupKeys,
          records.map((record) => dedupKeyOf(record)),
        );
        // 轮次接着文件里已有的最大值数：每遇到一条 startsTurn 的记录加一。
        let turnIndex = tail.maxTurnIndex;
        const lines: string[] = [];
        for (const record of records.slice(skipped)) {
          if (record.startsTurn) turnIndex += 1;
          lines.push(JSON.stringify(toTranscriptLine(record, turnIndex)) + "\n");
        }
        if (lines.length > 0) {
          await mkdir(dirname(path), { recursive: true });
          await appendFile(path, (tail.missingFinalNewline ? "\n" : "") + lines.join(""), "utf8");
        }
        return { path, archivedTurnCount: turnIndex };
      }),
  };
}
