import type { Code } from "mdast";
import { isBookmarkUrl } from "#/editor/bookmarkUrl";
import { readFence } from "./rawFence";

type BookmarkFence = { url: string } | { literal: string };

export function parseBookmarkFence(node: Code, source: string): BookmarkFence | undefined {
  if (node.lang !== "bookmark") return undefined;
  const { closed, rawBlock } = readFence(node, source);
  if (closed && node.meta == null && !rawBlock.includes("\0") && (node.value === "" || isBookmarkUrl(node.value))) {
    return { url: node.value };
  }
  return { literal: rawBlock };
}
