import type { BaseEditor, Descendant } from "slate";
import type { HistoryEditor } from "slate-history";
import type { ReactEditor } from "slate-react";
import type { BaseEmbedPresentation } from "#/components/bases/embed-presentation";
import type { BaseEmbedConfig } from "#/components/bases/embed-query";
import type { MathDelimiter } from "#/lib/markdown/folioMath";

// --- Element types ---

export interface ParagraphElement {
  type: "paragraph";
  blockId?: string;
  /** Editor-only caret escape synthesized after a terminal Base embed. */
  baseEmbedTrailingSentinel?: true;
  /** Editor-only caret escape synthesized after a terminal generated region. */
  generatedRegionTrailingSentinel?: true;
  searchEmbedTrailingSentinel?: true;
  bookmarkTrailingSentinel?: true;
  properties?: Record<string, string>;
  children: Descendant[];
}

export interface HeadingElement {
  type: "heading";
  level: 1 | 2 | 3 | 4 | 5 | 6;
  blockId?: string;
  properties?: Record<string, string>;
  children: Descendant[];
}

export interface CodeBlockElement {
  type: "code-block";
  language?: string;
  /** The text includes the delimiters of a bookmark fence we could not parse. */
  literalFence?: true;
  blockId?: string;
  properties?: Record<string, string>;
  children: CustomText[];
}

export interface BlockquoteElement {
  type: "blockquote";
  blockId?: string;
  properties?: Record<string, string>;
  children: Descendant[];
}

export interface BulletedListElement {
  type: "bulleted-list";
  children: ListItemElement[];
}

export interface NumberedListElement {
  type: "numbered-list";
  children: ListItemElement[];
}

export interface ListItemElement {
  type: "list-item";
  checked?: boolean | null;
  blockId?: string;
  properties?: Record<string, string>;
  collapsed?: boolean;
  children: Descendant[];
}

export interface JournalTimeElement {
  type: "journal-time";
  /** Optional local calendar date (`YYYY-MM-DD`) written before the time. */
  date?: string;
  time: string;
  children: CustomText[];
}

export interface ThematicBreakElement {
  type: "thematic-break";
  children: CustomText[];
}

export interface WikilinkElement {
  type: "wikilink";
  target: string;
  alias?: string;
  children: CustomText[];
}

export interface LinkElement {
  type: "link";
  url: string;
  children: Descendant[];
}

export interface ImageElement {
  type: "image";
  url: string;
  alt: string;
  title?: string;
  children: CustomText[];
}

export interface BlockRefElement {
  type: "block-ref";
  blockId: string;
  children: CustomText[];
}

export interface FootnoteRefElement {
  type: "footnote-ref";
  identifier: string;
  children: CustomText[];
}

export interface FootnoteDefElement {
  type: "footnote-def";
  identifier: string;
  children: Descendant[];
}

export interface InlineMathElement {
  type: "inline-math";
  tex: string;
  delimiter: Extract<MathDelimiter, "$" | "\\(">;
  children: CustomText[];
}

export interface MathBlockElement {
  type: "math-block";
  tex: string;
  delimiter: Extract<MathDelimiter, "$$" | "\\[">;
  children: CustomText[];
}

/** Column alignment declared by a GFM table's delimiter row. */
export type TableAlign = "left" | "center" | "right";

export interface TableElement {
  type: "table";
  /**
   * Per-column alignment from the delimiter row; `null` for an unaligned
   * column. Authoritative — the table normalizer mirrors it onto each cell
   * so a cell can style itself without walking back up to its table.
   */
  align?: (TableAlign | null)[];
  children: TableRowElement[];
}

export interface TableRowElement {
  type: "table-row";
  children: TableCellElement[];
}

export interface TableCellElement {
  type: "table-cell";
  /** Set on the leading row's cells — a GFM table is always headed. */
  header?: true;
  /** Mirror of the owning table's column alignment; maintained by normalize. */
  align?: TableAlign;
  children: Descendant[];
}

export interface ConversationTurnElement {
  type: "conversation-turn";
  role: "user" | "assistant";
  source: string;
  sourceSequence?: number;
  timestamp?: string;
  origin: "source" | "local";
  children: Descendant[];
}

interface BaseEmbedElementBase {
  type: "base-embed";
  children: [{ text: "" }];
}

export interface UnconfiguredBaseEmbedElement extends BaseEmbedElementBase {
  status: "unconfigured";
}

export type ConfiguredBaseEmbedElement = BaseEmbedElementBase &
  BaseEmbedConfig &
  BaseEmbedPresentation & {
    status: "configured";
  };

export interface InvalidBaseEmbedElement extends BaseEmbedElementBase {
  status: "invalid";
  rawBlock: string;
  parseError: string;
}

export type BaseEmbedElement =
  | UnconfiguredBaseEmbedElement
  | ConfiguredBaseEmbedElement
  | InvalidBaseEmbedElement;

export type GeneratedRegionDescriptor = Pick<
  BaseEmbedConfig,
  "base" | "filter" | "sort" | "limit"
> & {
  version: 1;
  id: string;
  view?: string;
  template: string;
  output_hash: string;
};

interface GeneratedRegionElementBase {
  type: "generated-region";
  /** Original marker and payload bytes; never rebuilt during ordinary saves. */
  rawBlock: string;
  children: [{ text: "" }];
}

export interface ValidGeneratedRegionElement
  extends GeneratedRegionElementBase {
  /** Structural validity only; the backend verifies the BLAKE3 fingerprint. */
  status: "valid";
  descriptor: GeneratedRegionDescriptor;
  payload: string;
}

export interface InvalidGeneratedRegionElement
  extends GeneratedRegionElementBase {
  status: "invalid";
  parseError: string;
}

export type GeneratedRegionElement =
  | ValidGeneratedRegionElement
  | InvalidGeneratedRegionElement;

export interface BookmarkElement {
  type: "bookmark";
  url: string;
  children: [{ text: "" }];
}

export type SearchEmbedElement = {
  type: "search-embed";
  children: [{ text: "" }];
} & (
  | { status: "unconfigured" }
  | { status: "configured"; query: string; limit?: number; rawBlock?: string }
  | { status: "invalid"; rawBlock: string; source: string; parseError: string }
);

export type CustomElement =
  | ParagraphElement
  | HeadingElement
  | CodeBlockElement
  | BlockquoteElement
  | BulletedListElement
  | NumberedListElement
  | ListItemElement
  | ThematicBreakElement
  | JournalTimeElement
  | WikilinkElement
  | LinkElement
  | ImageElement
  | BlockRefElement
  | FootnoteRefElement
  | InlineMathElement
  | MathBlockElement
  | ConversationTurnElement
  | FootnoteDefElement
  | TableElement
  | TableRowElement
  | TableCellElement
  | BaseEmbedElement
  | BookmarkElement
  | SearchEmbedElement
  | GeneratedRegionElement;

export type ElementType = CustomElement["type"];

// --- Text type ---

export interface CustomText {
  text: string;
  color?: string;
  backgroundColor?: string;
  bold?: true;
  italic?: true;
  underline?: true;
  code?: true;
  strikethrough?: true;
  superscript?: true;
  subscript?: true;
  /** Prism token type applied by code-block decorations (e.g. "keyword"). */
  token?: string;
}

// --- Editor type ---

export type CustomEditor = BaseEditor & ReactEditor & HistoryEditor;

// --- Module augmentation ---

declare module "slate" {
  interface CustomTypes {
    Editor: CustomEditor;
    Element: CustomElement;
    Text: CustomText;
  }
  interface BaseRange {
    token?: string;
  }
}
