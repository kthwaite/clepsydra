import { useState } from "react";
import type { PropertyDefinition } from "#/api/bases";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { DEFAULT_RATING_MAX, isRating, RATING_LIMIT } from "../rating";
import {
  type CellEditorProps,
  commitSelection,
  formatCellValue,
  tabCommit,
  useInitialFocus,
} from "./types";

function starCount(definition: PropertyDefinition) {
  const max = definition.max ?? DEFAULT_RATING_MAX;
  // The definition editor can preview a draft before validation has passed.
  return isRating(max, RATING_LIMIT) ? max : DEFAULT_RATING_MAX;
}

export function RatingDisplay({
  value,
  definition,
  editable = false,
}: Pick<CellEditorProps, "value" | "definition"> & { editable?: boolean }) {
  const max = starCount(definition);
  if (value !== null && !isRating(value, max)) {
    return formatCellValue(value);
  }
  const score = value ?? 0;
  return (
    <span
      role="img"
      aria-label={score ? `${score} of ${max} stars` : "Not rated"}
    >
      <span aria-hidden>
        {editable
          ? Array.from({ length: max }, (_, index) => {
              const star = index + 1;
              return (
                <span
                  key={star}
                  data-rating-star={star}
                  title={
                    star === score ? "Clear rating" : `Rate ${star} of ${max}`
                  }
                  className="inline-block cursor-pointer px-0.5 hover:text-accent"
                >
                  {star <= score ? "★" : "☆"}
                </span>
              );
            })
          : "★".repeat(score) + "☆".repeat(max - score)}
      </span>
    </span>
  );
}

export function RatingCell({
  value,
  definition,
  ariaLabel,
  ariaDescribedBy,
  onCommit,
  onCommitNext,
  onCommitPrevious,
  onCancel,
}: CellEditorProps) {
  const max = starCount(definition);
  const current = isRating(value, max) ? value : 0;
  const [focused, setFocused] = useState(current || 1);
  const initial = useInitialFocus<HTMLButtonElement>();
  return (
    <fieldset
      className="m-0 inline-flex min-w-0 p-0"
      aria-label={ariaLabel ?? "Edit rating"}
      aria-describedby={ariaDescribedBy}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onCancel();
      }}
    >
      {Array.from({ length: max }, (_, index) => {
        const score = index + 1;
        return (
          <button
            key={score}
            type="button"
            ref={score === (current || 1) ? initial : undefined}
            tabIndex={score === focused ? 0 : -1}
            onFocus={() => setFocused(score)}
            aria-pressed={score === current}
            aria-label={`${score} ${score === 1 ? "star" : "stars"}`}
            className={cn(
              "cursor-pointer rounded-sm px-0.5 text-ink hover:text-accent",
              FOCUS_RING_NATIVE,
            )}
            onClick={() =>
              commitSelection(
                onCommit,
                score === current ? null : score,
                "rating",
              )
            }
            onKeyDown={(event) => {
              const tab = tabCommit(event, { onCommitNext, onCommitPrevious });
              if (tab) {
                event.preventDefault();
                event.stopPropagation();
                commitSelection(tab, value, "rating");
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                onCancel();
                return;
              }
              const button = event.currentTarget;
              const destination =
                event.key === "ArrowRight" || event.key === "ArrowUp"
                  ? button.nextElementSibling
                  : event.key === "ArrowLeft" || event.key === "ArrowDown"
                    ? button.previousElementSibling
                    : event.key === "Home"
                      ? button.parentElement?.firstElementChild
                      : event.key === "End"
                        ? button.parentElement?.lastElementChild
                        : undefined;
              if (destination !== undefined) {
                event.preventDefault();
                if (destination instanceof HTMLButtonElement)
                  destination.focus();
              }
            }}
          >
            <span aria-hidden>{score <= current ? "★" : "☆"}</span>
          </button>
        );
      })}
    </fieldset>
  );
}
