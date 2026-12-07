import { useEffect, useRef, useState } from "react";
import type { PropertyDefinition, PropertyType } from "#/api/bases";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { formatNumber, NumberDisplay } from "./cells/NumberDisplay";
import { RatingDisplay } from "./cells/RatingCell";
import { CELL_EDITORS } from "./cells/registry";
import {
  type CellValue,
  commitSelection,
  formatCellValue,
} from "./cells/types";

interface EditableCellCommonProps {
  value: CellValue;
  definition: PropertyDefinition;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  commitOnBlur?: boolean;
  /** Extra editor suggestions, e.g. values used elsewhere in the column. */
  suggestions?: string[];
  /** Focus the display affordance when an external async action closes edit mode. */
  focusOnDisplay?: boolean;
  /** Keep a controlled draft mounted while focus moves to sibling recovery actions. */
  preserveEditingOnBlur?: boolean;
  onCommit: (value: CellValue, hint?: PropertyType) => void;
}

interface ControlledEditableCellProps extends EditableCellCommonProps {
  isEditing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onCommitNext: (value: CellValue, hint?: PropertyType) => void;
  /** Shift+Tab: commit and move back. Absent, Shift+Tab stays native. */
  onCommitPrevious?: (value: CellValue, hint?: PropertyType) => void;
}

interface UncontrolledEditableCellProps extends EditableCellCommonProps {
  isEditing?: never;
  onEdit?: never;
  onCancel?: never;
  onCommitNext?: never;
  onCommitPrevious?: never;
}

export type EditableCellProps =
  | ControlledEditableCellProps
  | UncontrolledEditableCellProps;

/**
 * Display ↔ edit lifecycle for one property cell. Table cells are controlled
 * by the grid so keyboard advancement can move across columns. Draft fields
 * keep local edit state while sharing the same accessible editor contract.
 */
export function EditableCell({
  value,
  definition,
  isEditing,
  onEdit,
  onCancel,
  ariaLabel,
  ariaDescribedBy,
  focusOnDisplay = false,
  preserveEditingOnBlur = false,
  commitOnBlur = false,
  suggestions,
  onCommit,
  onCommitNext,
  onCommitPrevious,
}: EditableCellProps) {
  const controlled = isEditing !== undefined;
  const [localEditing, setLocalEditing] = useState(false);
  const displayButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const editing = controlled ? isEditing : localEditing;
  const Editor = CELL_EDITORS[definition.type];

  useEffect(() => {
    if (!editing && (restoreFocusRef.current || focusOnDisplay)) {
      restoreFocusRef.current = false;
      // Only recover focus the closed editor dropped. A blur commit has
      // already moved focus elsewhere; leave it there.
      const active = document.activeElement;
      if (active === null || active === document.body) {
        displayButtonRef.current?.focus();
      }
    }
  }, [editing, focusOnDisplay]);

  if (editing) {
    const editor = (
      <Editor
        value={value}
        definition={definition}
        ariaLabel={ariaLabel}
        ariaDescribedBy={ariaDescribedBy}
        commitOnBlur={commitOnBlur}
        suggestions={suggestions}
        onCommit={(next, hint) => {
          // An inline commit (Enter) returns focus to the cell, as Escape
          // does; a draft commit happens on blur, so focus has already moved.
          if (controlled) restoreFocusRef.current = true;
          else setLocalEditing(false);
          onCommit(next, hint);
        }}
        onCommitNext={
          controlled
            ? onCommitNext
            : commitOnBlur
              ? undefined
              : (next, hint) => {
                  setLocalEditing(false);
                  onCommit(next, hint);
                }
        }
        onCommitPrevious={controlled ? onCommitPrevious : undefined}
        onCancel={() => {
          if (controlled) onCancel?.();
          else setLocalEditing(false);
        }}
      />
    );

    return (
      <fieldset
        // The grid leaves every key inside an open editor alone: arrows move
        // the caret or the Select, not focus.
        data-grid-editor=""
        className="m-0 min-w-0 border-0 p-0"
        onBlurCapture={(event) => {
          if (preserveEditingOnBlur) event.stopPropagation();
        }}
        onKeyDownCapture={(event) => {
          if (preserveEditingOnBlur && event.key === "Tab") {
            event.stopPropagation();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && event.defaultPrevented) {
            restoreFocusRef.current = true;
          }
        }}
      >
        {editor}
      </fieldset>
    );
  }

  const text =
    definition.type === "number" && typeof value === "number"
      ? formatNumber(value, definition)
      : formatCellValue(value);
  return (
    <button
      ref={displayButtonRef}
      type="button"
      aria-label={ariaLabel ? `Edit ${ariaLabel}` : undefined}
      aria-describedby={ariaDescribedBy}
      className={cn(
        // No size of its own: the cell inherits the table's density.
        "block w-full cursor-text truncate rounded-md px-1 py-0.5 text-left",
        text === "" ? "text-faint" : "text-ink",
        "hover:bg-raise",
        FOCUS_RING_NATIVE,
      )}
      onClick={(event) => {
        if (controlled) onEdit?.();
        // A pointer can select the exact star in one click. Activating the
        // display button with a keyboard instead opens the focused star editor.
        const star =
          definition.type === "rating" && event.target instanceof HTMLElement
            ? event.target.dataset.ratingStar
            : undefined;
        if (star !== undefined) {
          const score = Number(star);
          commitSelection(onCommit, score === value ? null : score, "rating");
        } else if (!controlled) {
          setLocalEditing(true);
        }
      }}
    >
      {definition.type === "number" && typeof value === "number" ? (
        <NumberDisplay value={value} definition={definition} />
      ) : definition.type === "rating" ? (
        <RatingDisplay value={value} definition={definition} editable />
      ) : text === "" ? (
        "—"
      ) : (
        text
      )}
    </button>
  );
}
