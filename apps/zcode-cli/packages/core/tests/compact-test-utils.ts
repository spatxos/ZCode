// 规格见 compact/antigravity-style-compaction.md 第 5、8 节：Full Compact 的摘要消息总是带 User Requests
// 区块，由程序生成并原样保留被摘要的用户原话。既有用例里「压缩后的请求全文不含旧用户原话」的断言因此
// 要先剥离区块再判断，登记为规格第 10 节的例外。

/** 区块标题，与 compact/user-requests.ts 的 USER_REQUESTS_TITLE 相同。 */
const USER_REQUESTS_TITLE = "# User Requests (Chronological)";

/**
 * 去掉请求全文里的 User Requests 区块，其余内容原样保留；没有区块时返回原文。
 * 结束位置与 compact/user-requests.ts 的 parseUserRequests 对称：标题行之后是条目行（`N. 正文`），
 * 以空格开头的是上一条的续行；遇到空行或顶格的非条目行，区块结束。
 */
export function withoutUserRequests(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.indexOf(USER_REQUESTS_TITLE);
  if (start < 0) return text;
  let end = start + 1;
  let hasItem = false;
  while (end < lines.length) {
    const line = lines[end]!;
    if (/^\d+\. /.test(line)) hasItem = true;
    else if (!(line.startsWith(" ") && hasItem)) break;
    end += 1;
  }
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}
