import { isBookmarkUrl } from "#/editor/bookmarkUrl";
import { rawFence } from "#/editor/convert/rawFence";
import { BookmarkBlock } from "#/editor/elements/BookmarkBlock";
import type { ElementDescriptor } from "../descriptor";
import type { BookmarkElement } from "../types";

export function makeBookmark({ url = "" } = {}): BookmarkElement {
  return { type: "bookmark", url, children: [{ text: "" }] };
}

export const bookmarkDescriptor: ElementDescriptor<BookmarkElement> = {
  type: "bookmark",
  kind: "void-block",
  create: makeBookmark,
  render: (props) => <BookmarkBlock {...props} />,
  toMdast: ({ url }) => {
    // Rich clipboard fragments bypass the Markdown parser. Let the standard
    // code serializer choose a safe delimiter for unexpected multiline text.
    if (url && !isBookmarkUrl(url)) return { type: "code", lang: "bookmark", value: url };
    return rawFence(`\`\`\`bookmark\n${url ? `${url}\n` : ""}\`\`\`\n`);
  },
};
