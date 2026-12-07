import type { Code, RootContent } from "mdast";
import type { Options } from "mdast-util-to-markdown";

/** mdast removes the fence and its container prefixes from `value`. Keep the
 * original delimiters and EOF for source that cannot be reconstructed. */
export function readFence(node: Code, source: string) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new Error("Fence has no source offsets");
  const positioned = source.slice(start, end);
  const ending = source.startsWith("\r\n", end) ? "\r\n" : /^[\r\n]$/.test(source[end] ?? "") ? source[end] : "";
  const newline = positioned.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const lines = positioned.split(/\r\n|\r|\n/);
  const opening = lines[0];
  const delimiter = opening.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
  const candidate = lines.at(-1)?.match(/^[\t >]*((?:`{3,}|~{3,})[ \t]*)$/)?.[1];
  // An unclosed fence can contain a line such as `> ````, which is ordinary
  // code, not a closer. Its mdast value still includes that line.
  const bodyLines = node.value === "" ? 0 : node.value.split(/\r\n|\r|\n/).length;
  const closed = !!(delimiter && candidate?.startsWith(delimiter) && lines.length >= bodyLines + 2);
  if ((node.position?.start.column ?? 1) <= 1) {
    return { rawBlock: positioned + ending, closed };
  }
  const body = node.value === ""
    ? Array<string>(Math.max(0, lines.length - (closed ? 2 : 1))).fill("")
    : node.value.split(/\r\n|\r|\n/);
  // CommonMark replaces NUL with U+FFFD. Restore the authored byte from
  // its line, without reintroducing the list/quote prefix mdast removed.
  if (positioned.includes("\0")) {
    for (let i = 0; i < body.length; i++) {
      const line = lines[i + 1];
      if (line?.includes("\0") && line.replaceAll("\0", "\uFFFD").endsWith(body[i])) {
        body[i] = line.slice(line.length - body[i].length);
      }
    }
  }
  return { rawBlock: [opening, ...body, ...(closed ? [candidate] : [])].join(newline) + ending, closed };
}

interface RawFence {
  type: "rawFence";
  rawBlock: string;
}

export function rawFence(rawBlock: string): RootContent {
  return { type: "rawFence", rawBlock } as RawFence as unknown as RootContent;
}

export function rawFenceToMarkdown(): Options {
  return {
    handlers: {
      rawFence: (node: RawFence, parent?: { type: string }) =>
        parent?.type === "root" ? node.rawBlock : node.rawBlock.replace(/(?:\r\n|\r|\n)$/, ""),
    } as Options["handlers"],
    join: [
      (left, _right, parent) => {
        if (parent.type !== "root") return undefined;
        const fence = left as unknown as Partial<RawFence>;
        if (fence.type !== "rawFence") return undefined;
        return /[\r\n]$/.test(fence.rawBlock ?? "") ? 0 : 1;
      },
    ],
  };
}
