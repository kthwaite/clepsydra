import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import wikiLinkPlugin from "remark-wiki-link";
import type { Descendant } from "slate";
import { unified } from "unified";
import {
  type ConversationMarker,
  parseConversationMarker,
} from "#/editor/conversation/marker";
import { inlinePropertyScanner } from "#/editor/properties";
import { kindIsInline } from "#/editor/schema/descriptor";
import { getDescriptor } from "#/editor/schema/registry";
import type {
  BlockRefElement,
  CustomElement,
  CustomText,
  ImageElement,
  InlineMathElement,
  LinkElement,
  ListItemElement,
  MathBlockElement,
  ParagraphElement,
  TableAlign,
  TableCellElement,
  TableElement,
  TableRowElement,
  WikilinkElement,
} from "#/editor/types";
import { remarkFolioMath } from "#/lib/markdown/folioMath";
import { baseEmbedFromCode } from "./baseEmbedMarkdown";
import { parseBookmarkFence } from "./bookmarkFence";
import { generatedRegionBlocks } from "./generatedRegionMarkdown";
import type { FolioInlineMathMdast, FolioMathMdast } from "./mdastTypes";
import { searchEmbedFromCode } from "./searchEmbedMarkdown";

// Re-export for the barrel
export type { Descendant };

/**
 * Marks accumulator carried through inline/phrasing content conversion.
 */
interface Marks {
  bold?: true;
  italic?: true;
  underline?: true;
  code?: true;
  strikethrough?: true;
  superscript?: true;
  subscript?: true;
  color?: string;
  backgroundColor?: string;
}

interface ConversionContext {
  blockRefsEnabled: boolean;
  definitions: ReadonlyMap<string, string>;
}

/**
 * The remark-wiki-link plugin produces nodes with this shape.
 * Not part of the standard mdast types, so we define it here.
 */
interface WikiLinkMdastNode {
  type: "wikiLink";
  value: string;
  data: {
    alias: string;
    permalink: string;
    exists: boolean;
    hName: string;
    hProperties: Record<string, unknown>;
    hChildren: Array<{ type: string; value: string }>;
  };
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(wikiLinkPlugin, { aliasDivider: "|" })
  .use(remarkFolioMath);

/**
 * Convert a markdown string to a Slate Descendant[] tree.
 *
 * Pure function: no side effects, no React dependencies.
 */
export function mdastToSlate(markdown: string): Descendant[] {
  const tree = processor.runSync(processor.parse(markdown), {
    value: markdown,
  }) as Root;
  const definitions = new Map<string, string>();
  for (const node of tree.children) {
    if (node.type === "definition") {
      definitions.set(node.identifier, node.url);
    }
  }
  const context: ConversionContext = {
    blockRefsEnabled: true,
    definitions,
  };

  const result: Descendant[] = [];
  for (const node of generatedRegionBlocks(tree.children, markdown)) {
    if (node.type === "generated-region") {
      result.push(node);
    } else if (node.type === "recovered-markdown") {
      result.push(...mdastToSlate(node.source));
    } else {
      const converted = convertBlockNode(node, markdown, context, true, true);
      if (converted !== null) result.push(converted);
    }
  }

  // Slate invariant: document must have at least one block
  if (result.length === 0) {
    return [{ type: "paragraph", children: [{ text: "" }] }];
  }

  // Slate does not normalize its initial value. Make the annotation line
  // reachable on the first open, even before the author edits the URL.
  const last = result.at(-1);
  if (last && "type" in last && last.type === "bookmark") {
    result.push({ type: "paragraph", bookmarkTrailingSentinel: true, children: [{ text: "" }] });
  }
  return result.map(withInlineBoundaries);
}

const isInlineElement = (node: Descendant): boolean => {
  if (isTextNode(node)) return false;
  const descriptor = getDescriptor((node as CustomElement).type);
  return descriptor !== undefined && kindIsInline(descriptor.kind);
};

/**
 * Slate needs a text leaf on both sides of every inline, or the caret has nowhere
 * to go there: after a wikilink at a line's end it lands inside the void and typing
 * is dropped. Normalization adds these, but an initial value is not normalized, so
 * the page would load without them.
 */
function withInlineBoundaries(node: Descendant): Descendant {
  if (isTextNode(node)) return node;
  const element = node as CustomElement;
  if (!element.children) return node;

  const children: Descendant[] = [];
  for (const child of element.children) {
    const inline = isInlineElement(child);
    const previous = children[children.length - 1];
    if (inline && (!previous || !isTextNode(previous))) {
      children.push({ text: "" });
    }
    children.push(withInlineBoundaries(child));
  }
  const last = children[children.length - 1];
  if (last && isInlineElement(last)) children.push({ text: "" });

  return { ...element, children } as Descendant;
}

/**
 * Convert an array of mdast block-level nodes to Slate Descendant[].
 * When `extractMetadata` is true, block-level metadata (^blockId, [key:: value])
 * is extracted from paragraphs and headings.
 */
function convertChildren(
  nodes: RootContent[],
  source: string,
  context: ConversionContext,
  extractMetadata = true,
  recognizeJournalTime = false,
): Descendant[] {
  const result: Descendant[] = [];
  for (const node of nodes) {
    const converted = convertBlockNode(
      node,
      source,
      context,
      extractMetadata,
      recognizeJournalTime,
    );
    if (converted != null) {
      result.push(converted);
    }
  }
  return result;
}

/**
 * A container with no content parses with no children, and the page loads this
 * value without normalizing it. Give it a line the caret can reach.
 */
function withEmptyLine(
  children: Descendant[],
  emptyLine: Descendant = { type: "paragraph", children: [{ text: "" }] },
): Descendant[] {
  return children.length > 0 ? children : [emptyLine];
}

/**
 * The parser hands over math as raw source, so each continuation line starts
 * with its container's indent or `>` markers, as wide as the column the math
 * starts in. The serializer writes that prefix again, so it must not stay in tex.
 */
function withoutContainerPrefix(body: string, startColumn = 1): string {
  if (startColumn <= 1) return body;
  const prefix = new RegExp(`\\n[ \\t>]{0,${startColumn - 1}}`, "g");
  return body.replace(prefix, "\n");
}

function conversationMarkerFromBlockquote(
  node: Extract<RootContent, { type: "blockquote" }>,
): { marker: ConversationMarker; body: RootContent[] } | null {
  const first = node.children[0];
  if (first?.type !== "paragraph" || first.children.length === 0) {
    return null;
  }
  const firstChild = first.children[0];
  if (firstChild.type !== "text" && firstChild.type !== "html") return null;

  const marker = parseConversationMarker(firstChild.value);
  if (marker && first.children.length === 1) {
    return { marker, body: node.children.slice(1) as RootContent[] };
  }

  // The capture renderer emits `> marker` immediately followed by `> body`.
  // CommonMark can therefore merge the marker and first body line into one
  // paragraph, including separate phrasing children for formatting.
  if (firstChild.type !== "text") return null;
  const lineEnd = firstChild.value.indexOf("\n");
  if (lineEnd < 0) return null;
  const prefixMarker = parseConversationMarker(
    firstChild.value.slice(0, lineEnd),
  );
  if (!prefixMarker) return null;

  const bodyChildren = first.children.slice(1);
  const remainder = firstChild.value.slice(lineEnd + 1);
  if (remainder) {
    bodyChildren.unshift({ type: "text", value: remainder });
  }
  const body = node.children.slice(1) as RootContent[];
  if (bodyChildren.length > 0) {
    body.unshift({ type: "paragraph", children: bodyChildren });
  }
  return { marker: prefixMarker, body };
}

/**
 * Convert a single mdast block-level node to a Slate element.
 * Returns null for node types we choose to skip (e.g., yaml, html, definition).
 */
function convertBlockNode(
  node: RootContent,
  source: string,
  context: ConversionContext,
  extractMetadata = true,
  recognizeJournalTime = false,
): Descendant | null {
  switch (node.type) {
    case "paragraph": {
      const el = {
        type: "paragraph" as const,
        children: convertPhrasingContent(node.children, {}, context),
      };
      return extractMetadata ? extractBlockMetadata(el) : el;
    }

    case "heading": {
      const onlyChild = node.children.length === 1 ? node.children[0] : null;
      const journalTime =
        recognizeJournalTime && node.depth === 2 && onlyChild?.type === "text"
          ? JOURNAL_TIME_RE.exec(onlyChild.value)
          : null;
      if (journalTime) {
        const [, date, time] = journalTime;
        return {
          type: "journal-time",
          ...(date ? { date } : {}),
          time,
          children: [{ text: "" }],
        };
      }
      const el = {
        type: "heading" as const,
        level: node.depth,
        children: convertPhrasingContent(node.children, {}, context),
      };
      return extractMetadata ? extractBlockMetadata(el) : el;
    }

    case "code": {
      const bookmark = parseBookmarkFence(node, source);
      if (bookmark) {
        return "literal" in bookmark
          ? { type: "code-block", literalFence: true, children: [{ text: bookmark.literal }] }
          : { type: "bookmark", url: bookmark.url, children: [{ text: "" }] };
      }
      const baseEmbed = baseEmbedFromCode(node, source);
      if (baseEmbed) return baseEmbed;
      const searchEmbed = searchEmbedFromCode(node, source);
      if (searchEmbed) return searchEmbed;
      const blockIdMatch = CODE_BLOCK_ID_RE.exec(node.value);
      return {
        type: "code-block",
        ...(node.lang ? { language: node.lang } : {}),
        ...(blockIdMatch ? { blockId: blockIdMatch[1] } : {}),
        children: [
          {
            text: blockIdMatch
              ? node.value.slice(0, blockIdMatch.index)
              : node.value,
          },
        ],
      };
    }

    case "blockquote": {
      const conversation = conversationMarkerFromBlockquote(node);
      if (conversation) {
        const children = convertChildren(
          conversation.body,
          source,
          context,
          true,
          false,
        );
        return {
          type: "conversation-turn",
          role: conversation.marker.role,
          source: conversation.marker.source,
          ...(conversation.marker.sequence === null
            ? {}
            : { sourceSequence: conversation.marker.sequence }),
          ...(conversation.marker.timestamp === null
            ? {}
            : { timestamp: conversation.marker.timestamp }),
          origin: conversation.marker.origin,
          children:
            children.length > 0
              ? children
              : [{ type: "paragraph", children: [{ text: "" }] }],
        };
      }
      return {
        type: "blockquote",
        children: withEmptyLine(
          convertChildren(
            node.children as RootContent[],
            source,
            context,
            true,
            false,
          ),
        ),
      };
    }

    case "list":
      return {
        type: node.ordered ? "numbered-list" : "bulleted-list",
        children: node.children.map((item) =>
          convertListItem(item, source, context),
        ),
      };

    case "math": {
      const math = node as FolioMathMdast;
      return {
        type: "math-block",
        tex: withoutContainerPrefix(
          math.data.folioSourceBody,
          math.position?.start.column,
        ),
        delimiter: math.data.folioDelimiter,
        children: [{ text: "" }],
      } satisfies MathBlockElement;
    }

    case "thematicBreak":
      return {
        type: "thematic-break",
        children: [{ text: "" }],
      };

    case "html": {
      // CommonMark may emit a block-level `html` node when an HTML tag opens on
      // a line of its own (e.g. `<u>\nfoo\n</u>`). The inline-html path that
      // strips `<u>` / `</u>` doesn't see these, so the content would otherwise
      // be silently dropped. Recognise an isolated `<u>...</u>` block and
      // re-emit it as a paragraph with the underline mark applied. Anything
      // else falls through to `null` (existing behaviour).
      const value = (node as { value: string }).value.trim();
      const underlineMatch = value.match(/^<u\s*>([\s\S]*?)<\/u\s*>$/i);
      if (underlineMatch) {
        const inner = underlineMatch[1];
        const el = {
          type: "paragraph" as const,
          children: [{ text: inner, underline: true } as CustomText],
        };
        return el;
      }
      const supMatch = value.match(/^<sup\s*>([\s\S]*?)<\/sup\s*>$/i);
      if (supMatch) {
        return {
          type: "paragraph" as const,
          children: [{ text: supMatch[1], superscript: true } as CustomText],
        };
      }
      const subMatch = value.match(/^<sub\s*>([\s\S]*?)<\/sub\s*>$/i);
      if (subMatch) {
        return {
          type: "paragraph" as const,
          children: [{ text: subMatch[1], subscript: true } as CustomText],
        };
      }
      return null;
    }

    case "footnoteDefinition":
      return {
        type: "footnote-def",
        identifier: (node as { identifier: string }).identifier,
        children: withEmptyLine(
          convertChildren(node.children as RootContent[], source, context),
          { text: "" },
        ),
      };

    case "table":
      return convertTable(node, context);

    // Node types we intentionally skip
    case "definition":
    case "yaml":
      return null;

    default:
      // Unknown block node: skip
      return null;
  }
}

/**
 * Convert a GFM table to a Slate table element.
 *
 * The delimiter row's alignment is kept on the table (authoritative for
 * serialization) and mirrored onto each cell so rendering needs no lookup.
 * The table normalizer reconciles alignment and pads every row to the widest
 * source row, giving each logical column a header cell and editing control.
 */
function convertTable(
  node: Extract<RootContent, { type: "table" }>,
  context: ConversionContext,
): TableElement | null {
  if (node.children.length === 0) return null;

  const align: (TableAlign | null)[] = (node.align ?? []).map((a) =>
    a === "left" || a === "center" || a === "right" ? a : null,
  );

  const rows = node.children.map(
    (row, rowIndex): TableRowElement => ({
      type: "table-row",
      children: row.children.map((cell, columnIndex): TableCellElement => {
        const columnAlign = align[columnIndex] ?? null;
        return {
          type: "table-cell",
          ...(rowIndex === 0 ? { header: true as const } : {}),
          ...(columnAlign ? { align: columnAlign } : {}),
          children: convertPhrasingContent(cell.children, {}, context),
        };
      }),
    }),
  );

  return {
    type: "table",
    ...(align.some((a) => a !== null) ? { align } : {}),
    children: rows,
  };
}

/**
 * Convert an mdast listItem to a Slate list-item element.
 * Metadata extraction is done at the list-item level (not on child paragraphs).
 */
function convertListItem(
  node: {
    type: "listItem";
    checked?: boolean | null;
    children: RootContent[];
  },
  source: string,
  context: ConversionContext,
): ListItemElement {
  // remark-gfm does not classify a terminal task marker with no following
  // content as a task; it leaves the marker as the paragraph's literal text.
  // Recover that conventional empty-task syntax at the conversion boundary,
  // with or without blocks after it.
  const [firstChild, ...laterChildren] = node.children;
  if (
    node.checked == null &&
    firstChild?.type === "paragraph" &&
    firstChild.children.length === 1 &&
    firstChild.children[0].type === "text"
  ) {
    const emptyTask = /^\[([ xX])\]$/.exec(firstChild.children[0].value);
    // A marker is written as a bare `[`. An escaped or encoded one is text.
    const start = firstChild.children[0].position?.start.offset;
    const isMarker = start === undefined || source[start] === "[";
    if (emptyTask && isMarker) {
      return {
        type: "list-item",
        checked: emptyTask[1] !== " ",
        children: [
          { type: "paragraph", children: [{ text: "" }] },
          ...convertChildren(laterChildren, source, context, false),
        ],
      };
    }
  }

  // Convert children WITHOUT metadata extraction — we extract at the list-item level
  const el: ListItemElement = {
    type: "list-item",
    children: convertChildren(
      node.children as RootContent[],
      source,
      context,
      false,
    ),
  };

  // An empty item parses with no children, or led by its nested list when it has
  // one, since Markdown cannot write an empty line above a list. The page loads
  // this value without normalizing it, so restore the canonical lead here.
  const lead = el.children[0];
  if (!lead || isNestedList(lead)) {
    el.children.unshift({ type: "paragraph", children: [{ text: "" }] });
  }

  // Propagate checkbox state from GFM task list items
  if (node.checked === true) {
    el.checked = true;
  } else if (node.checked === false) {
    el.checked = false;
  }
  // node.checked === null or undefined → leave checked off

  return extractBlockMetadata(el) as ListItemElement;
}

/**
 * Convert an array of mdast phrasing content nodes into Slate inline nodes
 * (CustomText and inline elements like wikilinks and links).
 *
 * The `marks` parameter accumulates formatting (bold, italic, code) as we
 * recurse through strong/emphasis/inlineCode wrappers.
 */
/** Match an isolated <u> opening tag (case-insensitive, optional whitespace). */
const U_OPEN_RE = /^<u\s*>$/i;
/** Match an isolated </u> closing tag (case-insensitive, optional whitespace). */
const U_CLOSE_RE = /^<\/u\s*>$/i;
/** Match an isolated <sup> opening tag (case-insensitive, optional whitespace). */
const SUP_OPEN_RE = /^<sup\s*>$/i;
/** Match an isolated </sup> closing tag (case-insensitive, optional whitespace). */
const SUP_CLOSE_RE = /^<\/sup\s*>$/i;
/** Match an isolated <sub> opening tag (case-insensitive, optional whitespace). */
const SUB_OPEN_RE = /^<sub\s*>$/i;
/** Match an isolated </sub> closing tag (case-insensitive, optional whitespace). */
const SUB_CLOSE_RE = /^<\/sub\s*>$/i;
/** Match an isolated span opening tag with one quoted style attribute. */
const SPAN_OPEN_RE = /^<span\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')\s*>$/i;
/** Match any isolated, non-self-closing span opening tag. */
const SPAN_ANY_OPEN_RE = /^<span(?:\s[\s\S]*)?>$/i;
/** Match an isolated </span> closing tag (case-insensitive, optional whitespace). */
const SPAN_CLOSE_RE = /^<\/span\s*>$/i;
const UNSAFE_STYLE_VALUE_RE = /['"<>&]/;

function isSafeColorValue(value: string): boolean {
  if (!value || UNSAFE_STYLE_VALUE_RE.test(value)) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

type ColorMarks = Pick<Marks, "color" | "backgroundColor">;
interface SpanFrame {
  consumed: boolean;
  marks: ColorMarks;
}

function parseSpanMarks(tag: string): ColorMarks | null {
  const match = SPAN_OPEN_RE.exec(tag);
  if (!match) return null;

  const spanMarks: ColorMarks = {};
  for (const declaration of (match[1] ?? match[2] ?? "").split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;

    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim();
    if (!isSafeColorValue(value)) continue;

    if (property === "color") {
      spanMarks.color = value;
    } else if (property === "background-color") {
      spanMarks.backgroundColor = value;
    }
  }

  return spanMarks;
}

function convertPhrasingContent(
  nodes: readonly (RootContent | WikiLinkMdastNode)[],
  marks: Marks,
  context: ConversionContext,
): Descendant[] {
  const result: Descendant[] = [];
  let underlineDepth = 0;
  let superscriptDepth = 0;
  let subscriptDepth = 0;
  const spanStack: SpanFrame[] = [];

  for (const node of nodes) {
    if (node.type === "html") {
      const value = (node as { value: string }).value.trim();
      const spanMarks = parseSpanMarks(value);
      if (SPAN_ANY_OPEN_RE.test(value) && !/\/\s*>$/.test(value)) {
        const inherited =
          spanStack[spanStack.length - 1]?.marks ??
          ({
            ...(marks.color ? { color: marks.color } : {}),
            ...(marks.backgroundColor
              ? { backgroundColor: marks.backgroundColor }
              : {}),
          } satisfies ColorMarks);
        spanStack.push({
          consumed: spanMarks !== null,
          marks: spanMarks ? { ...inherited, ...spanMarks } : inherited,
        });
        if (spanMarks) continue;
      }
      if (SPAN_CLOSE_RE.test(value)) {
        const frame = spanStack.pop();
        if (frame?.consumed) continue;
      }
      if (U_OPEN_RE.test(value)) {
        underlineDepth++;
        continue;
      }
      if (U_CLOSE_RE.test(value)) {
        if (underlineDepth > 0) underlineDepth--;
        continue;
      }
      if (SUP_OPEN_RE.test(value)) {
        superscriptDepth++;
        continue;
      }
      if (SUP_CLOSE_RE.test(value)) {
        if (superscriptDepth > 0) superscriptDepth--;
        continue;
      }
      if (SUB_OPEN_RE.test(value)) {
        subscriptDepth++;
        continue;
      }
      if (SUB_CLOSE_RE.test(value)) {
        if (subscriptDepth > 0) subscriptDepth--;
        continue;
      }
    }
    const activeSpanMarks = spanStack[spanStack.length - 1]?.marks;
    const effectiveMarks: Marks = {
      ...marks,
      ...activeSpanMarks,
      ...(underlineDepth > 0 ? { underline: true } : {}),
      ...(superscriptDepth > 0 ? { superscript: true } : {}),
      ...(subscriptDepth > 0 ? { subscript: true } : {}),
    };
    const converted = convertPhrasingNode(node, effectiveMarks, context);
    for (const item of converted) {
      result.push(item);
    }
  }

  // Slate invariant: every element must have at least one child
  if (result.length === 0) {
    result.push(textNode("", marks));
  }

  return result;
}

/**
 * Convert a single mdast phrasing node to one or more Slate inline nodes.
 */
function convertPhrasingNode(
  node: RootContent | WikiLinkMdastNode,
  marks: Marks,
  context: ConversionContext,
): Descendant[] {
  switch (node.type) {
    case "text":
      return context.blockRefsEnabled
        ? splitBlockRefs(node.value, marks)
        : [textNode(node.value, marks)];

    case "strong":
      return convertPhrasingContent(
        node.children as (RootContent | WikiLinkMdastNode)[],
        { ...marks, bold: true },
        context,
      );

    case "emphasis":
      return convertPhrasingContent(
        node.children as (RootContent | WikiLinkMdastNode)[],
        { ...marks, italic: true },
        context,
      );

    case "inlineCode":
      return [textNode(node.value, { ...marks, code: true })];

    case "link":
      return [
        {
          type: "link",
          url: node.url,
          children: convertPhrasingContent(
            node.children as (RootContent | WikiLinkMdastNode)[],
            marks,
            { ...context, blockRefsEnabled: false },
          ),
        } satisfies LinkElement as unknown as Descendant,
      ];

    case "linkReference": {
      const children = convertPhrasingContent(
        node.children as (RootContent | WikiLinkMdastNode)[],
        marks,
        { ...context, blockRefsEnabled: false },
      );
      const url = context.definitions.get(node.identifier);
      return url
        ? [
            {
              type: "link",
              url,
              children,
            } satisfies LinkElement as unknown as Descendant,
          ]
        : children;
    }

    case "wikiLink": {
      const wl = node as unknown as WikiLinkMdastNode;
      const target = wl.value;
      const alias = wl.data.alias;
      const element: WikilinkElement = {
        type: "wikilink",
        target,
        // Only include alias when it differs from the target
        ...(alias !== target ? { alias } : {}),
        children: [{ text: "" }],
      };
      return [element as unknown as Descendant];
    }

    case "inlineMath": {
      const math = node as FolioInlineMathMdast;
      return [
        {
          type: "inline-math",
          tex: math.data.folioSourceBody,
          delimiter: math.data.folioDelimiter,
          children: [{ text: "" }],
        } satisfies InlineMathElement as unknown as Descendant,
      ];
    }

    case "break":
      return [textNode("\n", marks)];

    case "delete":
      return convertPhrasingContent(
        (node as { children: RootContent[] }).children as (
          | RootContent
          | WikiLinkMdastNode
        )[],
        { ...marks, strikethrough: true },
        context,
      );

    case "image":
      return [
        {
          type: "image",
          url: node.url,
          alt: node.alt ?? "",
          ...(node.title ? { title: node.title } : {}),
          children: [{ text: "" }],
        } satisfies ImageElement as unknown as Descendant,
      ];

    case "footnoteReference":
      return [
        {
          type: "footnote-ref",
          identifier: (node as { identifier: string }).identifier,
          children: [{ text: "" }],
        } as unknown as Descendant,
      ];

    case "html":
      // Inline HTML — render as text
      return [textNode(node.value, marks)];

    default:
      return [];
  }
}

/**
 * Create a Slate CustomText node with the given marks.
 * Only includes mark properties that are `true` to keep output clean.
 */
function textNode(text: string, marks: Marks): CustomText {
  const node: CustomText = { text };
  if (marks.bold) node.bold = true;
  if (marks.italic) node.italic = true;
  if (marks.underline) node.underline = true;
  if (marks.code) node.code = true;
  if (marks.strikethrough) node.strikethrough = true;
  if (marks.superscript) node.superscript = true;
  if (marks.subscript) node.subscript = true;
  if (marks.color) node.color = marks.color;
  if (marks.backgroundColor) node.backgroundColor = marks.backgroundColor;
  return node;
}

/**
 * Pattern for block references: ((10-12 alphanumeric chars))
 */
const BLOCK_REF_RE = /\(\(([A-Za-z0-9]{10,12})\)\)/g;

/**
 * Split a text value into text nodes and BlockRefElement nodes.
 * If no block references are found, returns a single text node.
 */
function splitBlockRefs(value: string, marks: Marks): Descendant[] {
  const result: Descendant[] = [];
  let lastIndex = 0;
  BLOCK_REF_RE.lastIndex = 0;
  let match = BLOCK_REF_RE.exec(value);

  while (match !== null) {
    // Text before the match
    if (match.index > lastIndex) {
      result.push(textNode(value.slice(lastIndex, match.index), marks));
    }
    // The block reference element
    const element: BlockRefElement = {
      type: "block-ref",
      blockId: match[1],
      children: [{ text: "" }],
    };
    result.push(element as unknown as Descendant);
    lastIndex = match.index + match[0].length;
    match = BLOCK_REF_RE.exec(value);
  }

  // Remaining text after last match (or entire string if no matches)
  if (lastIndex < value.length) {
    result.push(textNode(value.slice(lastIndex), marks));
  }

  // If nothing was produced (empty string, no matches), return a single text node
  if (result.length === 0) {
    result.push(textNode("", marks));
  }

  return result;
}

// ---------------------------------------------------------------------------
// Post-processing: extract block IDs and inline properties from text nodes
// ---------------------------------------------------------------------------

/** Pattern for block IDs: whitespace + ^ + 10-12 alphanumeric chars at end of text */
const BLOCK_ID_RE = /\s+\^([A-Za-z0-9]{10,12})$/;
/** `HH:MM`, optionally preceded by a `YYYY-MM-DD` date and one space. */
const JOURNAL_TIME_RE =
  /^(?:(\d{4}-\d{2}-\d{2}) )?((?:[01]\d|2[0-3]):[0-5]\d)$/;
const CODE_BLOCK_ID_RE = /\s+\^([A-Za-z0-9]{10,12})\s*$/;

const NESTED_LIST_TYPES: ReadonlySet<string> = new Set([
  "bulleted-list",
  "numbered-list",
]);

function isTextNode(node: Descendant): node is CustomText {
  return "text" in node;
}

function isParagraph(node: Descendant): node is ParagraphElement {
  return !isTextNode(node) && (node as CustomElement).type === "paragraph";
}

function isNestedList(node: Descendant): boolean {
  return (
    !isTextNode(node) && NESTED_LIST_TYPES.has((node as CustomElement).type)
  );
}

/**
 * Find the last CustomText node in a Descendant[] tree (depth-first, rightmost).
 */
function findLastTextNode(children: Descendant[]): CustomText | null {
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (isTextNode(child)) {
      return child;
    }
    const el = child as CustomElement;
    if (el.children) {
      const found = findLastTextNode(el.children);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Scan contiguous phrasing runs, including wikilink voids. A linked property
 * is split by remark into text/wikiLink/text; stripping each text leaf alone
 * cannot own its closing brackets. Keep offsets into the original leaves so
 * surrounding marks and ordinary links survive unchanged.
 */
function extractProperties(
  children: Descendant[],
  properties: Record<string, string>,
): void {
  let start = 0;
  while (start < children.length) {
    const pieces: string[] = [];
    let end = start;
    while (end < children.length) {
      const child = children[end];
      if (isTextNode(child) && !child.code) pieces.push(child.text);
      else if (!isTextNode(child) && child.type === "wikilink") {
        pieces.push(
          `[[${child.target}${child.alias ? `|${child.alias}` : ""}]]`,
        );
      } else break;
      end++;
    }
    if (end === start) {
      const child = children[start];
      if (!isTextNode(child) && child.type === "paragraph") {
        extractProperties(child.children, properties);
      }
      start++;
      continue;
    }
    const matches = [...pieces.join("").matchAll(inlinePropertyScanner())];
    for (const match of matches) properties[match[1]] = match[2].trim();
    if (matches.length > 0) {
      let offset = 0;
      const retained: Descendant[] = [];
      for (let i = start; i < end; i++) {
        const child = children[i];
        const length = pieces[i - start].length;
        let text = pieces[i - start];
        for (let m = matches.length - 1; m >= 0; m--) {
          const match = matches[m];
          const from = Math.max(0, match.index - offset);
          const to = Math.min(length, match.index + match[0].length - offset);
          if (from < to) text = text.slice(0, from) + text.slice(to);
        }
        if (isTextNode(child)) retained.push({ ...child, text });
        else if (text) retained.push(child);
        offset += length;
      }
      children.splice(start, end - start, ...retained);
      start += retained.length;
    } else start = end;
  }
}

function trimMetadataWhitespace(children: Descendant[]): void {
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index];
    if (isTextNode(child)) {
      child.text = child.text.trimEnd();
      if (child.text) return;
    } else {
      if (child.type === "paragraph") trimMetadataWhitespace(child.children);
      return;
    }
  }
}

/**
 * Post-process a block element to extract ^blockId and [key:: value]
 * inline properties from its text content. Mutates the element in place
 * and returns it for convenience.
 *
 * For list-item elements, only direct paragraph children are searched —
 * nested lists (bulleted-list, numbered-list) are excluded so that a
 * child item's text is never mistaken for the parent's block metadata.
 */
function extractBlockMetadata<T extends Descendant>(element: T): T {
  const el = element as unknown as CustomElement & {
    blockId?: string;
    properties?: Record<string, string>;
  };

  // For list-items, restrict metadata search to non-list children (paragraphs)
  // so nested list text doesn't contaminate the parent's metadata extraction.
  const searchChildren =
    el.type === "list-item"
      ? el.children.filter((c) => !isNestedList(c))
      : el.children;

  // Linked values span text and wikilink nodes, but never nested task items.
  const properties: Record<string, string> = {};
  extractProperties(searchChildren, properties);
  if (Object.keys(properties).length > 0) {
    el.properties = properties;
  }

  // The serializer writes an item's metadata onto its first paragraph, whatever
  // blocks follow it, so look there before the end of the item.
  const paragraphs =
    el.type === "list-item" ? searchChildren.filter(isParagraph) : [];

  // 2. Extract block ID from the last text node (within search scope)
  const idCandidates = [
    paragraphs[0] && findLastTextNode(paragraphs[0].children),
    findLastTextNode(searchChildren),
  ];
  for (const text of idCandidates) {
    const blockIdMatch = text && BLOCK_ID_RE.exec(text.text);
    if (text && blockIdMatch) {
      el.blockId = blockIdMatch[1];
      text.text = text.text.slice(0, text.text.length - blockIdMatch[0].length);
      break;
    }
  }

  // 3. Clean up trailing whitespace left by property/blockId removal
  if (el.blockId || el.properties) {
    if (paragraphs.length > 0) {
      for (const paragraph of paragraphs) {
        trimMetadataWhitespace(paragraph.children);
      }
    } else {
      trimMetadataWhitespace(searchChildren);
    }
  }

  return element;
}
