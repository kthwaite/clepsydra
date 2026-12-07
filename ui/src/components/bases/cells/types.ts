import { useLayoutEffect, useRef } from "react";

import type { PropertyDefinition, PropertyType } from "#/api/bases";

/** A JSON property value as materialized by the view endpoint. */
export type CellValue =
  | string
  | number
  | boolean
  | CellValue[]
  | { [key: string]: CellValue }
  | null;

export interface CellEditorProps {
  /** Current value from the row's columns map. */
  value: CellValue;
  /** Declared definition from the base schema (options, many, …). */
  definition: PropertyDefinition;
  /** Optional accessible name override for contextual editing surfaces. */
  ariaLabel?: string;
  /** IDs of contextual descriptions or validation messages. */
  ariaDescribedBy?: string;
  /** Commit local editor state when focus leaves; defaults to cancel-on-blur. */
  commitOnBlur?: boolean;
  /**
   * Values worth offering beyond the declared options, e.g. those already
   * used in this column. Only list-valued editors (multi-select) read it.
   */
  suggestions?: string[];
  /**
   * Commit the edited value. `null` clears the key. `hint` carries the
   * declared type for native dates or declaration-checked statuses and ratings.
   */
  onCommit: (value: CellValue, hint?: PropertyType) => void;
  /** Commit and advance. Absent: Tab is left to the browser. */
  onCommitNext?: (value: CellValue, hint?: PropertyType) => void;
  /**
   * Commit the edited value and move back to the previous editable cell.
   * Absent: Shift+Tab is left to the browser.
   */
  onCommitPrevious?: (value: CellValue, hint?: PropertyType) => void;
  /** Abandon the edit, reverting to the display state. */
  onCancel: () => void;
}

export type CellEditorComponent = (props: CellEditorProps) => React.ReactNode;

/** Ask the server to check constrained values against the current declaration. */
export function commitSelection(
  submit: CellEditorProps["onCommit"],
  value: CellValue,
  type: PropertyType,
): void {
  if (value !== null && (type === "rating" || type === "status")) {
    submit(value, type);
  } else {
    submit(value);
  }
}

/** Shared styling for inline cell inputs: a raised field inside a cobalt ring. */
export const CELL_INPUT_CLASS =
  "w-full rounded-[4px] bg-raise px-1 py-0.5 text-[12.5px] text-ink outline-none ring-1 ring-inset ring-accent";

/**
 * The commit an inline editor's Tab key performs: Tab commits forward,
 * Shift+Tab commits backward. An absent callback leaves the key to the
 * browser, independently of whether the editor saves on blur.
 */
export function tabCommit(
  event: React.KeyboardEvent,
  {
    onCommitNext,
    onCommitPrevious,
  }: Pick<CellEditorProps, "onCommitNext" | "onCommitPrevious">,
): CellEditorProps["onCommit"] | undefined {
  if (event.key !== "Tab") return undefined;
  return event.shiftKey ? onCommitPrevious : onCommitNext;
}

/** Focus an editor after React has mounted its input. */
export function useInitialFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => ref.current?.focus(), []);
  return ref;
}

/** Render a cell value for display. */
export function formatCellValue(value: CellValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value.map((v) => formatCellValue(v)).join(", ");
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
