import type { ElementDescriptor } from "./descriptor";
import { baseEmbedDescriptor } from "./elements/baseEmbed";
import { blockquoteDescriptor } from "./elements/blockquote";
import { blockRefDescriptor } from "./elements/blockRef";
import { bookmarkDescriptor } from "./elements/bookmark";
import { codeBlockDescriptor } from "./elements/codeBlock";
import { conversationTurnDescriptor } from "./elements/conversationTurn";
import { footnoteDefDescriptor } from "./elements/footnoteDef";
import { footnoteRefDescriptor } from "./elements/footnoteRef";
import { generatedRegionDescriptor } from "./elements/generatedRegion";
import { headingDescriptor } from "./elements/heading";
import { imageDescriptor } from "./elements/image";
import { journalTimeDescriptor } from "./elements/journalTime";
import { linkDescriptor } from "./elements/link";
import {
  bulletedListDescriptor,
  listItemDescriptor,
  numberedListDescriptor,
} from "./elements/list";
import { inlineMathDescriptor, mathBlockDescriptor } from "./elements/math";
import { paragraphDescriptor } from "./elements/paragraph";
import { searchEmbedDescriptor } from "./elements/searchEmbed";
import {
  tableCellDescriptor,
  tableDescriptor,
  tableRowDescriptor,
} from "./elements/table";
import { thematicBreakDescriptor } from "./elements/thematicBreak";
import { wikilinkDescriptor } from "./elements/wikilink";
import type { CustomElement, ElementType } from "./types";

const ALL: ElementDescriptor[] = [
  paragraphDescriptor,
  headingDescriptor,
  codeBlockDescriptor,
  conversationTurnDescriptor,
  blockquoteDescriptor,
  bulletedListDescriptor,
  numberedListDescriptor,
  listItemDescriptor,
  thematicBreakDescriptor,
  journalTimeDescriptor,
  wikilinkDescriptor,
  inlineMathDescriptor,
  linkDescriptor,
  imageDescriptor,
  blockRefDescriptor,
  footnoteRefDescriptor,
  footnoteDefDescriptor,
  mathBlockDescriptor,
  tableDescriptor,
  tableRowDescriptor,
  tableCellDescriptor,
  baseEmbedDescriptor,
  bookmarkDescriptor,
  searchEmbedDescriptor,
  generatedRegionDescriptor,
];

export const REGISTRY = Object.fromEntries(
  ALL.map((d) => [d.type, d]),
) as Record<ElementType, ElementDescriptor>;

export function getDescriptor<T extends ElementType>(
  type: T,
): ElementDescriptor<Extract<CustomElement, { type: T }>> | undefined;
export function getDescriptor(type: ElementType): ElementDescriptor | undefined;
export function getDescriptor(
  type: ElementType,
): ElementDescriptor | undefined {
  return REGISTRY[type];
}
