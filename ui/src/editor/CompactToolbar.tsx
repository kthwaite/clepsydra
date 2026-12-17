import {
  Bold,
  ChevronDown,
  Italic,
  Link2,
  List,
  TextQuote,
  Strikethrough,
} from "lucide-react";
import { createContext } from "react";
import { Editor, Element, Path, Range, Transforms } from "slate";
import { useSlateStatic } from "slate-react";
import {
  applyBlockConversion,
  applySelectionList,
} from "#/editor/transforms/blockConversions";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

/** The desktop toolbar lives outside the scroller but belongs to the same Slate instance. */
export const FolioToolbarHost = createContext<HTMLElement | null>(null);

const marks = [
  { mark: "bold", label: "Bold", Icon: Bold },
  { mark: "italic", label: "Italic", Icon: Italic },
  { mark: "strikethrough", label: "Strikethrough", Icon: Strikethrough },
] as const;
const levels = [1, 2, 3, 4, 5, 6] as const;
const button = cn(
  "grid size-7 shrink-0 cursor-pointer place-items-center hover:bg-hover aria-pressed:bg-ink aria-pressed:text-ground aria-[pressed=mixed]:bg-hover disabled:cursor-default disabled:text-mute",
  FOCUS_RING_NATIVE,
);

export function CompactToolbar({
  markState,
  toggle,
  apply,
  canFormat,
  linkable,
  linkOpen,
  linkPanelId,
  openLink,
}: {
  markState: (mark: (typeof marks)[number]["mark"]) => boolean | "mixed";
  toggle: (
    mark: (typeof marks)[number]["mark"],
    state: boolean | "mixed",
  ) => void;
  apply: (command: () => void) => void;
  canFormat: boolean;
  linkable: boolean;
  linkOpen: boolean;
  linkPanelId: string;
  openLink: () => void;
}) {
  const editor = useSlateStatic();
  const selection = editor.selection;
  const block =
    selection &&
    Editor.above(editor, {
      at: Range.start(selection),
      match: (node) => Element.isElement(node) && Editor.isBlock(editor, node),
    });
  const line =
    block &&
    Element.isElement(block[0]) &&
    (block[0].type === "paragraph" || block[0].type === "heading")
      ? block
      : null;
  const single =
    line && selection && Path.isAncestor(line[1], Range.end(selection).path);
  const heading =
    line && Element.isElement(line[0]) && line[0].type === "heading"
      ? line[0].level
      : 0;
  const quote =
    single &&
    Editor.above(editor, {
      at: line[1],
      match: (node) => Element.isElement(node) && node.type === "blockquote",
    });
  const asParagraph = () => {
    if (!line || !heading) return;
    Transforms.setNodes(editor, { type: "paragraph" }, { at: line[1] });
    Transforms.unsetNodes(editor, "level", { at: line[1] });
  };
  return (
    <div
      role="toolbar"
      aria-label="Page tools"
      className="flex items-center gap-0.5"
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLSelectElement))
          event.preventDefault();
      }}
    >
      <div className="relative flex h-7 w-16 items-center">
        <select
          aria-label="Block type"
          disabled={!single}
          className={cn(
            "h-full w-full cursor-pointer appearance-none bg-ground pr-4 font-bold hover:bg-hover disabled:cursor-default disabled:text-mute",
            FOCUS_RING_NATIVE,
          )}
          value={heading}
          onChange={(event) => {
            const level = levels.find(
              (item) => item === Number(event.target.value),
            );
            if (!line) return;
            apply(() => {
              if (level)
                applyBlockConversion(editor, {
                  at: line[1],
                  conversion: { type: "heading", level },
                });
              else asParagraph();
            });
          }}
        >
          <option value={0}>Text</option>
          {levels.map((level) => (
            <option key={level} value={level}>
              H{level}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          size={15}
          className="pointer-events-none absolute right-0"
        />
      </div>
      <span aria-hidden className="mx-[5px] h-4 border-l border-rule" />
      {marks.map(({ mark, label, Icon }) => {
        const state = markState(mark);
        return (
          <button
            key={mark}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={state}
            className={button}
            disabled={!canFormat}
            onClick={() => toggle(mark, state)}
          >
            <Icon size={16} aria-hidden />
          </button>
        );
      })}
      <button
        type="button"
        title="Insert link"
        aria-label="Insert link"
        aria-controls={linkOpen ? linkPanelId : undefined}
        aria-expanded={linkOpen}
        disabled={!linkable}
        className={button}
        onClick={openLink}
      >
        <Link2 size={16} aria-hidden />
      </button>
      <span aria-hidden className="mx-[5px] h-4 border-l border-rule" />
      <button
        type="button"
        title="Bulleted list"
        aria-label="Bulleted list"
        disabled={!line}
        className={button}
        onClick={() =>
          apply(() => {
            if (!line || !selection) return;
            if (Range.isExpanded(selection))
              applySelectionList(editor, "bulleted-list");
            else
              applyBlockConversion(editor, {
                at: line[1],
                conversion: { type: "bulleted-list" },
              });
          })
        }
      >
        <List size={16} aria-hidden />
      </button>
      <button
        type="button"
        title="Block quote"
        aria-label="Block quote"
        aria-pressed={Boolean(quote)}
        disabled={!single}
        className={button}
        onClick={() =>
          apply(() => {
            if (!line) return;
            if (quote) Transforms.unwrapNodes(editor, { at: quote[1] });
            else
              applyBlockConversion(editor, {
                at: line[1],
                conversion: { type: "blockquote" },
              });
          })
        }
      >
        <TextQuote size={16} aria-hidden />
      </button>
    </div>
  );
}
