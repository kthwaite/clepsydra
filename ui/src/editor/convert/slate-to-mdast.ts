import type {
  BlockContent,
  Delete,
  InlineCode,
  ListItem,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import type {} from "mdast-util-gfm-strikethrough";
import type { Join, Options } from "mdast-util-to-markdown";
import { toMarkdown } from "mdast-util-to-markdown";
import type { Descendant } from "slate";
import { Text as SlateText } from "slate";
import type { SerializeCtx } from "#/editor/schema/descriptor";
import { getDescriptor } from "#/editor/schema/registry";
import type { CustomElement, CustomText } from "#/editor/types";
import { folioMathToMarkdown } from "#/lib/markdown/folioMath";
import { baseFenceToMarkdown } from "./baseEmbedMarkdown";
import { generatedRegionToMarkdown } from "./generatedRegionMarkdown";
import type {
  BaseFenceMdast,
  FolioInlineMathMdast,
  FolioMathMdast,
  WikiLinkMdast,
} from "./mdastTypes";
import { rawFenceToMarkdown } from "./rawFence";

// ---------------------------------------------------------------------------
// toMarkdown extension for wikilinks
// ---------------------------------------------------------------------------

/**
 * An escaped `[` that starts a line opens display math on reload, and an
 * unclosed one takes every following block in its container with it. Text must
 * stay text, so write that bracket as an entity. Everywhere else `\\[` is safe.
 */
function literalBracketToMarkdown(): Options {
  return {
    handlers: {
      text(node, _parent, state, info) {
        const atLineStart = info.before === "\n";
        return state
          .safe(node.value, info)
          .replace(/(^|\n[ \t]*)\\\[/g, (match, lead: string) =>
            lead === "" && !atLineStart ? match : `${lead}&#x5B;`,
          );
      },
    } as Options["handlers"],
  };
}

function wikiLinkToMarkdownExtension(): Options {
  return {
    handlers: {
      wikiLink(node: WikiLinkMdast) {
        const { permalink, alias } = node.data;
        if (alias && alias !== permalink) {
          return `[[${permalink}|${alias}]]`;
        }
        return `[[${permalink}]]`;
      },
    } as Options["handlers"],
    unsafe: [
      { character: "[", inConstruct: "phrasing" as never },
      { character: "]", inConstruct: "phrasing" as never },
    ],
  };
}

// ---------------------------------------------------------------------------
// toMarkdown extension for single-tilde strikethrough
// ---------------------------------------------------------------------------

function singleTildeStrikethroughExtension(): Options {
  return {
    handlers: {
      delete(node: Delete, _parent, state, info) {
        const exit = state.enter("strikethrough");
        const value = state.containerPhrasing(node, {
          ...info,
          before: "~",
          after: "~",
        });
        exit();
        return `~${value}~`;
      },
    },
  };
}

/**
 * mdast-util-gfm's task-list handler delegates to the default list-item
 * handler before adding the checkbox marker. For an empty paragraph, the
 * default handler ends its bare marker with a newline and the GFM handler
 * appends the checkbox after that newline. Wrap only that handler so the
 * split marker and checkbox become one parseable task line.
 */
function gfmToMarkdownWithEmptyTasks(): Options {
  const gfm = gfmToMarkdown();
  return {
    ...gfm,
    extensions: gfm.extensions?.map((extension): Options => {
      const listItem = extension.handlers?.listItem;
      if (!listItem) return extension;

      return {
        ...extension,
        handlers: {
          ...extension.handlers,
          listItem(node, parent, state, info) {
            let value = listItem(node, parent, state, info);
            if (
              node.type !== "listItem" ||
              typeof node.checked !== "boolean" ||
              node.children[0]?.type !== "paragraph"
            ) {
              return value;
            }

            // remark gives an ordered list right after another the `)` marker,
            // which the wrapped handler does not recognize as a list marker.
            value = value.replace(
              /^(\d+\) {1,3})/,
              `$1[${node.checked ? "x" : " "}] `,
            );

            const splitEmptyTask = value.match(
              /^((?:[*+-]|\d+\.))\r?\n\[([ xX])\][ \t]*$/,
            );
            if (splitEmptyTask) {
              return `${splitEmptyTask[1]} [${splitEmptyTask[2]}] `;
            }

            // With children after the empty paragraph, the checkbox lands on
            // the first child's line instead. Put it back on the marker's line.
            const splitEmptyParent = value.match(
              /^((?:[*+-]|\d+\.))\r?\n\[([ xX])\] (\r?\n)?( +[^\r\n][\s\S]*)$/,
            );
            if (splitEmptyParent) {
              const [, marker, box, blankLine = "", children] =
                splitEmptyParent;
              return `${marker} [${box}] \n${blankLine}${children}`;
            }

            value = value.replace(
              /^(?:[*+-]|\d+[.)])(?=\r?\n|$)/,
              (marker) => `${marker} [${node.checked ? "x" : " "}] `,
            );
            return value.replace(
              /^((?:[*+-]|\d+[.)])[ \t]+\[[ xX]\])(?=\r?\n|$)/,
              "$1 ",
            );
          },
        },
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Text leaf → mdast phrasing content
// ---------------------------------------------------------------------------

const UNSAFE_STYLE_VALUE_RE = /[;'"<>&]/;

function safeColorValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || UNSAFE_STYLE_VALUE_RE.test(trimmed)) return undefined;
  for (let index = 0; index < trimmed.length; index++) {
    const code = trimmed.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  return trimmed;
}
function textToMdast(leaf: CustomText): PhrasingContent | PhrasingContent[] {
  // An empty leaf keeps its marks while the caret holds them for typing. Written
  // out they are bare delimiters: `****` even reads as a thematic break.
  if (leaf.text === "") return { type: "text", value: "" };

  // Inline code takes absolute precedence — markdown cannot nest marks inside code spans
  if (leaf.code) {
    const node: InlineCode = { type: "inlineCode", value: leaf.text };
    return node;
  }

  let node: PhrasingContent = { type: "text", value: leaf.text };

  if (leaf.italic) {
    node = { type: "emphasis", children: [node] };
  }
  if (leaf.bold) {
    node = { type: "strong", children: [node] };
  }
  if (leaf.strikethrough) {
    node = { type: "delete", children: [node] };
  }
  const color = safeColorValue(leaf.color);
  const backgroundColor = safeColorValue(leaf.backgroundColor);
  const style = color
    ? `color: ${color}${
        backgroundColor ? `; background-color: ${backgroundColor}` : ""
      }`
    : backgroundColor
      ? `background-color: ${backgroundColor}`
      : undefined;
  let htmlMarkedNodes: PhrasingContent[] | undefined;

  // Underline has no native markdown representation; emit as inline HTML
  // <u>…</u> so it roundtrips through save/reload.
  if (leaf.underline) {
    htmlMarkedNodes = [
      { type: "html", value: "<u>" } as unknown as PhrasingContent,
      node,
      { type: "html", value: "</u>" } as unknown as PhrasingContent,
    ];
  } else if (leaf.superscript) {
    // Superscript/subscript have no native markdown; emit as inline HTML
    // <sup>…</sup> / <sub>…</sub> so they roundtrip through save/reload.
    htmlMarkedNodes = [
      { type: "html", value: "<sup>" } as unknown as PhrasingContent,
      node,
      { type: "html", value: "</sup>" } as unknown as PhrasingContent,
    ];
  } else if (leaf.subscript) {
    htmlMarkedNodes = [
      { type: "html", value: "<sub>" } as unknown as PhrasingContent,
      node,
      { type: "html", value: "</sub>" } as unknown as PhrasingContent,
    ];
  }

  if (style) {
    return [
      {
        type: "html",
        value: `<span style="${style}">`,
      } as unknown as PhrasingContent,
      ...(htmlMarkedNodes ?? [node]),
      {
        type: "html",
        value: "</span>",
      } as unknown as PhrasingContent,
    ];
  }

  return htmlMarkedNodes ?? node;
}

// ---------------------------------------------------------------------------
// Slate element → mdast node
// ---------------------------------------------------------------------------

function convertInlineChildren(children: Descendant[]): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  for (const child of children) {
    if (SlateText.isText(child)) {
      const converted = textToMdast(child as CustomText);
      if (Array.isArray(converted)) {
        result.push(...converted);
      } else {
        result.push(converted);
      }
    } else {
      const el = child as CustomElement;
      switch (el.type) {
        case "inline-math": {
          const math: FolioInlineMathMdast = {
            type: "inlineMath",
            value: el.tex,
            data: {
              folioDelimiter: el.delimiter,
              folioSourceBody: el.tex,
            },
          };
          result.push(math as PhrasingContent);
          break;
        }
        case "link": {
          result.push({
            type: "link",
            url: el.url,
            children: convertInlineChildren(el.children),
          });
          break;
        }
        case "image": {
          result.push({
            type: "image",
            url: el.url,
            alt: el.alt,
            title: el.title ?? null,
          });
          break;
        }
        case "wikilink": {
          const wl: WikiLinkMdast = {
            type: "wikiLink",
            data: {
              permalink: el.target,
              alias: el.alias,
            },
          };
          result.push(wl as unknown as PhrasingContent);
          break;
        }
        case "block-ref": {
          result.push({
            type: "text",
            value: `((${el.blockId}))`,
          } as PhrasingContent);
          break;
        }
        case "footnote-ref": {
          result.push({
            type: "footnoteReference",
            identifier: el.identifier,
            label: el.identifier,
          } as unknown as PhrasingContent);
          break;
        }
        default:
          // Unexpected inline element — treat its children as inline text
          result.push(...convertInlineChildren((el as CustomElement).children));
      }
    }
  }
  return result;
}

function convertElement(node: CustomElement): RootContent {
  if (node.type === "math-block") {
    const math: FolioMathMdast = {
      type: "math",
      value: node.tex,
      data: {
        folioDelimiter: node.delimiter,
        folioSourceBody: node.tex,
      },
    };
    return math as RootContent;
  }
  const desc = getDescriptor(node.type);
  if (desc?.toMdast) return desc.toMdast(node as never, ctx);
  // Fallback mirrors the old default: serialize children as a paragraph.
  return { type: "paragraph", children: convertInlineChildren(node.children) };
}

function convertListItem(
  node: CustomElement & { type: "list-item" },
): ListItem {
  const li: ListItem = {
    type: "listItem",
    spread: false,
    children: dropEmptyLeadParagraphs(convertBlockChildren(node.children)),
  };

  // Propagate checkbox state for GFM task list items
  if (node.checked === true || node.checked === false) {
    li.checked = node.checked;
  }

  // Append properties and blockId to the last text node in the list item's
  // first paragraph (if any). We need to find the deepest phrasing content.
  appendBlockMetadataToListItem(li, node);

  return li;
}

/**
 * CommonMark lets an item start with at most one blank line, so a bare marker,
 * a blank line, and text ends the item: the text leaves the list and swallows
 * the bullets after it. An empty lead before a paragraph has no valid Markdown
 * form, so it is dropped and the text leads the item.
 */
function dropEmptyLeadParagraphs(children: BlockContent[]): BlockContent[] {
  let first = 0;
  while (
    children[first]?.type === "paragraph" &&
    isEmptyParagraph(children[first]) &&
    children[first + 1]?.type === "paragraph"
  ) {
    first++;
  }
  return children.slice(first);
}

function isEmptyParagraph(block: BlockContent): boolean {
  return (
    block.type === "paragraph" &&
    block.children.every((c) => c.type === "text" && c.value === "")
  );
}

// ---------------------------------------------------------------------------
// Block metadata serialization helpers
// ---------------------------------------------------------------------------

/**
 * Build the suffix string for properties and blockId.
 * Uses inline HTML node to bypass markdown escaping of brackets.
 */
function buildMetadataSuffix(element: {
  properties?: Record<string, string>;
  blockId?: string;
}): string {
  let suffix = "";
  if (element.properties) {
    for (const [key, value] of Object.entries(element.properties)) {
      suffix += ` [${key}:: ${value}]`;
    }
  }
  if (element.blockId) {
    suffix += ` ^${element.blockId}`;
  }
  return suffix;
}

/**
 * The loader finds a block id by the space before it, and parsing strips a plain
 * space at the start of a line. A block with no text has to encode that space.
 */
function metadataSuffixValue(
  suffix: string,
  phrasing: PhrasingContent[],
): string {
  const noText = phrasing.every((n) => n.type === "text" && n.value === "");
  return noText && suffix.startsWith(" ^")
    ? `&#x20;${suffix.slice(1)}`
    : suffix;
}

/**
 * Append properties/blockId suffix as an inline HTML node to a PhrasingContent[].
 * Using HTML type prevents toMarkdown from escaping brackets in [key:: value].
 */
function appendBlockMetadataSuffix(
  children: PhrasingContent[],
  element: { properties?: Record<string, string>; blockId?: string },
): void {
  const suffix = buildMetadataSuffix(element);
  if (!suffix) return;
  // Append as inline HTML to bypass bracket escaping
  children.push({
    type: "html",
    value: metadataSuffixValue(suffix, children),
  } as unknown as PhrasingContent);
}

/**
 * Append properties/blockId to the content of a list item's first paragraph.
 */
function appendBlockMetadataToListItem(
  li: ListItem,
  slateNode: { properties?: Record<string, string>; blockId?: string },
): void {
  const suffix = buildMetadataSuffix(slateNode);
  if (!suffix) return;

  // Find the first paragraph in the list item and append as inline HTML
  for (const child of li.children) {
    if (child.type === "paragraph") {
      // On a line with no text, the suffix's space would follow the marker and
      // push the item's content a column right of its children's indent.
      const noText = child.children.every(
        (c) => c.type === "text" && c.value === "",
      );
      child.children.push({
        type: "html",
        value: noText
          ? metadataSuffixValue(suffix, child.children).trimStart()
          : suffix,
      } as unknown as PhrasingContent);
      return;
    }
  }
  // No paragraph found — add one with just the suffix
  li.children.push({
    type: "paragraph",
    children: [
      {
        type: "html",
        value: metadataSuffixValue(suffix, []).trimStart(),
      } as unknown as PhrasingContent,
    ],
  });
}

function convertBlockChildren(children: Descendant[]): Array<BlockContent> {
  const result: Array<BlockContent> = [];
  for (const child of children) {
    if (SlateText.isText(child)) {
      // Stray text at block level — wrap in paragraph
      const leaf = child as CustomText;
      if (leaf.text !== "") {
        const converted = textToMdast(leaf);
        result.push({
          type: "paragraph",
          children: Array.isArray(converted) ? converted : [converted],
        });
      }
    } else {
      result.push(convertElement(child as CustomElement) as BlockContent);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Serialization context — recursive helpers handed to each descriptor.toMdast
// ---------------------------------------------------------------------------

const ctx: SerializeCtx = {
  inlineChildren: convertInlineChildren,
  blockChildren: convertBlockChildren,
  appendBlockMetadata: appendBlockMetadataSuffix,
  listItem: convertListItem,
};

// ---------------------------------------------------------------------------
// Public API
function withoutAtomicTrailingSentinel(nodes: Descendant[]): Descendant[] {
  if (nodes.length < 2) return nodes;
  const base = nodes[nodes.length - 2];
  const sentinel = nodes[nodes.length - 1];
  if (
    SlateText.isText(base) ||
    SlateText.isText(sentinel) ||
    sentinel.type !== "paragraph" ||
    !(
      ((base.type === "bookmark" || (base.type === "code-block" && base.literalFence)) &&
        sentinel.bookmarkTrailingSentinel) ||
      (base.type === "base-embed" && sentinel.baseEmbedTrailingSentinel) ||
      (base.type === "search-embed" && sentinel.searchEmbedTrailingSentinel) ||
      (base.type === "generated-region" && sentinel.generatedRegionTrailingSentinel)
    ) ||
    Object.keys(sentinel).length !== 3 ||
    sentinel.children.length !== 1
  ) {
    return nodes;
  }
  const child = sentinel.children[0];
  if (
    !SlateText.isText(child) ||
    child.text !== "" ||
    Object.keys(child).length !== 1
  ) {
    return nodes;
  }
  return nodes.slice(0, -1);
}

// ---------------------------------------------------------------------------

const isBlankParagraph = (node: Nodes | undefined): boolean =>
  node?.type === "paragraph" &&
  node.children.every((c) => c.type === "text" && c.value === "");

/**
 * List items are written tight, and these neighbours change meaning without a
 * blank line between them:
 * - An empty list item cannot interrupt a paragraph, so a bare marker reads as
 *   more of the parent's text. An item cannot start with a blank line followed by
 *   content, so an empty parent, whose marker line has no text, gets none. An
 *   empty task's marker line does hold text: the `[ ]` the task handler writes.
 * - A paragraph after a list or blockquote reads as its lazy continuation.
 * - `---` after a paragraph makes that paragraph a heading.
 */
const separateUnsafeNeighbours: Join = (left, right, parent) => {
  if (parent.type !== "listItem") return undefined;
  if (
    (left.type === "list" || left.type === "blockquote") &&
    right.type === "paragraph"
  ) {
    return 1;
  }
  if (left.type !== "paragraph") return undefined;
  if (right.type === "thematicBreak") return 1;
  if (right.type !== "list") return undefined;

  const firstItem = right.children[0];
  if (
    !firstItem ||
    typeof firstItem.checked === "boolean" ||
    (firstItem.children.length > 0 && !isBlankParagraph(firstItem.children[0]))
  ) {
    return undefined;
  }
  const hasMarkerText = typeof parent.checked === "boolean";
  return !isBlankParagraph(left) || hasMarkerText ? 1 : undefined;
};

/**
 * Convert a Slate `Descendant[]` tree to a markdown string.
 */
export function slateToMdast(nodes: Descendant[]): string {
  const root: Root = {
    type: "root",
    children: convertBlockChildren(
      withoutAtomicTrailingSentinel(nodes),
    ) as RootContent[],
  };

  const markdown = toMarkdown(root as Nodes, {
    bullet: "*",
    rule: "-",
    join: [separateUnsafeNeighbours],
    extensions: [
      baseFenceToMarkdown(),
      rawFenceToMarkdown(),
      generatedRegionToMarkdown(),
      folioMathToMarkdown(),
      gfmToMarkdownWithEmptyTasks(),
      wikiLinkToMarkdownExtension(),
      literalBracketToMarkdown(),
      singleTildeStrikethroughExtension(),
    ],
  });
  const last = root.children.at(-1) as unknown as
    | BaseFenceMdast
    | { type: "generatedRegion"; rawBlock: string }
    | { type: "rawFence"; rawBlock: string }
    | undefined;
  if (
    (last?.type === "baseFence" ||
      last?.type === "generatedRegion" ||
      last?.type === "rawFence") &&
    !/[\r\n]$/.test(last.rawBlock)
  ) {
    return markdown.slice(0, -1);
  }
  return markdown;
}
