const NO_TOOLS_PREAMBLE = `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.

- Do NOT use Read, Bash, Grep, Glob, Edit, Write, or ANY other tool.
- You already have all the context you need in the conversation above.
- Tool calls will be REJECTED and will waste your only turn — you will fail the task.
- Your entire response must be plain text: an <analysis> block followed by a <summary> block.

`;

const NO_TOOLS_TRAILER =
  "\n\nREMINDER: Do NOT call any tools. Respond with plain text only — " +
  "an <analysis> block followed by a <summary> block. Tool calls will be rejected and you will fail the task.";

const BASE_COMPACT_PROMPT = `Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions.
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

Please provide your summary based on the conversation so far, following this structure and ensuring precision and thoroughness in your response.${" "}

There may be additional summarization instructions provided in the included context. If so, remember to follow these instructions when creating the above summary. Examples of instructions include:
<example>
## Compact Instructions
When summarizing the conversation focus on typescript code changes and also remember the mistakes you made and how you fixed them.
</example>

<example>
# Summary instructions
When you are using compact - please focus on test output and code changes. Include file reads verbatim.
</example>
`;

export function buildCompactPrompt(customInstructions: string | undefined): string {
  const customInstructionBlock = customInstructions?.trim()
    ? `\n\nAdditional Instructions:\n${customInstructions}`
    : "";

  return `${NO_TOOLS_PREAMBLE}${BASE_COMPACT_PROMPT}${customInstructionBlock}${NO_TOOLS_TRAILER}`;
}

/**
 * 合并配置的保留指令与本次压缩传入的手动指令，规则见 antigravity-style-compaction.md 6.5。
 * 配置的在前、手动的在后，中间空一行：与前面的指令冲突时模型倾向听后面的，手动的因此更优先。
 * 去掉首尾空白后为空的算没有；两处都没有时返回 undefined，buildCompactPrompt 不产生指令区块。
 * 只有一处时原样返回，没有配置指令的会话因此与合并前的输出逐字节相同。
 */
export function mergeCompactInstructions(
  configured: string | undefined,
  manual: string | undefined,
): string | undefined {
  const configuredText = nonBlankInstructions(configured);
  const manualText = nonBlankInstructions(manual);
  if (configuredText === undefined) return manualText;
  if (manualText === undefined) return configuredText;
  return `${configuredText.trim()}\n\n${manualText.trim()}`;
}

function nonBlankInstructions(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

/**
 * 摘要回复有多个文本块时只用一块：最后一个含 `<summary>` 的块，都不含时用最后一块（空块也算）。
 * 修复原因：原来把各块直接拼接，`<summary>A</summary>` 后面的 `B` 会贴在摘要里，变成 `Summary:\nAB`。
 * 结果没有分块信息时用整段文字。规则见 docs/design/v2/compact/README.md「摘要文本的选取」。
 */
export function selectCompactSummaryText(result: {
  text: string;
  textBlocks?: readonly { text: string }[];
}): string {
  const blocks = result.textBlocks;
  if (!blocks || blocks.length === 0) return result.text;
  return (blocks.findLast((block) => block.text.includes("<summary>")) ?? blocks.at(-1)!).text;
}

const ANALYSIS_BLOCK = /<analysis>[\s\S]*?<\/analysis>/;
const SUMMARY_BLOCK = /<summary>([\s\S]*?)<\/summary>/;
const LINE_START_SUMMARY_TAG = /^[ \t]*<summary>/m;

/**
 * 文本里有摘要：有成对的 `<summary>…</summary>`，或有一行以 `<summary>` 开头（先去掉第一个 analysis）。
 * 摘要回复带工具调用时用它判断选出的块能不能当摘要。
 * 修复原因：模型常先说一句（例如 "Let me read the file first."）再调用工具；工具调用不再导致失败后，
 * 这句话会被当作摘要，用一句话替换整段历史。
 */
export function hasCompactSummaryBlock(text: string): boolean {
  const withoutAnalysis = text.replace(ANALYSIS_BLOCK, "");
  return SUMMARY_BLOCK.test(withoutAnalysis) || LINE_START_SUMMARY_TAG.test(withoutAnalysis);
}

export function formatCompactSummary(text: string | undefined): string {
  let formatted = text?.trim() ?? "";
  if (!formatted) return "";

  formatted = formatted.replace(ANALYSIS_BLOCK, "");
  const summaryMatch = formatted.match(SUMMARY_BLOCK);
  if (summaryMatch) {
    const summary = summaryMatch[1] || "";
    // 修复原因：替换串是模板字符串时，摘要里的 $' $$ $& 会被当成替换语法，文本被改写。
    // 用回调返回替换文本，内容原样保留。
    formatted = formatted.replace(SUMMARY_BLOCK, () => `Summary:\n${summary.trim()}`);
  }

  return formatted.replace(/\n\n+/g, "\n\n").trim();
}

// 保留段非空时追加在摘要消息最后，提醒模型摘要之后的原文比摘要更新。
const PRESERVED_MESSAGES_NOTE =
  "The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.";

/**
 * `formattedSummary` 是 formatCompactSummary 的结果。
 * 修复原因：调用方已格式化一次，这里再格式化会把摘要正文里的 `<summary>` 标签再处理一遍，
 * 模型看到的文本与持久化的摘要不同；摘要只格式化一次。
 */
export function buildCompactSummaryMessage(
  formattedSummary: string,
  options: {
    preservedMessagesKept?: boolean;
    replStateCleared?: boolean;
    suppressFollowup?: boolean;
    transcriptPath?: string;
    /**
     * 归档轨迹的回查指针（Full Compact 归档成功后才有）；输出排在摘要正文之后、续写说明之前。
     * 文案见 antigravity-style-compaction.md 4.8。
     */
    transcript?: { path: string; archivedTurnCount: number };
    /** 程序生成的 User Requests 区块（buildCompactUserRequestsBlock 的结果），排在开场说明之后、摘要正文之前。 */
    userRequests?: string;
  } = {},
): string {
  // 不传区块时输出与没有这个入参时逐字节相同：runtime-compact.test.ts 钉住了开场说明与摘要的相邻关系。
  const userRequestsBlock = options.userRequests ? `${options.userRequests}\n\n` : "";
  let message = `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

${userRequestsBlock}${formattedSummary}`;

  if (options.transcriptPath) {
    message += `\n\nIf you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: ${options.transcriptPath}`;
  }

  if (options.transcript) {
    message += `\n\nA transcript of the earlier conversation is archived at: ${options.transcript.path} (${options.transcript.archivedTurnCount} turns archived so far, one JSON object per line). If you need to confirm an early interface definition, a file name, a constraint, or the user's exact words, Read or search that file instead of guessing from the summary.`;
  }

  if (options.replStateCleared) {
    message +=
      "\n\nYour REPL VM state has been cleared as part of this compaction. Variables defined in REPL calls before this point are no longer accessible — redefine any you still need.";
  }

  if (options.suppressFollowup) {
    message +=
      '\nContinue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with "I\'ll continue" or similar. Pick up the last task as if the break never happened.';
  }

  if (options.preservedMessagesKept) {
    message += `\n\n${PRESERVED_MESSAGES_NOTE}`;
  }

  return message;
}
