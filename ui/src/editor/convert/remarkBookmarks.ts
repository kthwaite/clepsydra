import type { Parents, Root } from "mdast";
import type { Plugin } from "unified";
import { parseBookmarkFence } from "./bookmarkFence";

/** Only the Markdown preview uses this HTML bridge. Ordinary link renderers
 * have external-preview behavior; a bookmark has no such network contract. */
export const remarkBookmarks: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file);
  function visit(parent: Parents) {
    for (const [index, node] of parent.children.entries()) {
      if (node.type === "code") {
        const bookmark = parseBookmarkFence(node, source);
        if (bookmark && "url" in bookmark) {
          parent.children[index] = {
            type: "paragraph",
            position: node.position,
            data: { hName: "div", hProperties: { "data-bookmark-url": bookmark.url } },
            children: [],
          };
        }
      } else if ("children" in node) visit(node);
    }
  }
  visit(tree);
};
