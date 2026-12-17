/**
 * Shared form-field primitives for the Tasking board panels
 * (NewTaskModal, TaskEditPanel and the cycle modals).
 */

import { useLayoutEffect, useRef } from "react";
import { Radio, RadioGroup } from "#/components/ui/radio-group";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import {
  COL_ORDER,
  type ColLabelFn,
  PRI_LABEL,
  PRI_ORDER,
  StatePip,
  TYPE_LABEL,
  TYPE_ORDER,
} from "./board-constants";

// ── EdField ───────────────────────────────────────────────────────────────────

/** Labelled field wrapper: mute label, optional right-hand hint. */
export function EdField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-mute">{label}</span>
        {hint && <span className="text-[12px] text-mute">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

// ── input classes ─────────────────────────────────────────────────────────────

export const INPUT_CLS = cn(
  "w-full min-w-0 border border-keyline bg-ground px-2.5 py-2 text-[14px] leading-5 text-ink tabular-nums placeholder:text-mute disabled:opacity-45",
  FOCUS_RING_NATIVE,
);

// ── radio-row classes / styles ────────────────────────────────────────────────

/** One option in a segmented choice row (radio or plain button). */
const RADIO_CLS_BASE = cn(
  "min-h-8 min-w-fit flex-1 cursor-pointer justify-center gap-1.5 whitespace-nowrap border border-rule px-2 py-1 text-[13px] font-semibold text-ink-2",
  "data-[hovered]:bg-hover data-[selected]:border-ink data-[selected]:bg-ink data-[selected]:text-ground data-[hovered]:data-[selected]:bg-ink data-[hovered]:data-[selected]:text-ground",
  "data-[selected]:[--check-ink:var(--ink)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
);

const CHOICE_TRACK_CLS = "flex w-full flex-wrap gap-1";

function TaskRadio({
  value,
  className,
  children,
  "data-testid": testId,
}: {
  value: string;
  className: string;
  children: React.ReactNode;
  "data-testid": string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    inputRef.current?.setAttribute("data-testid", testId);
  }, [testId]);

  return (
    <Radio value={value} className={className} inputRef={inputRef}>
      {children}
    </Radio>
  );
}

// ── radio rows ────────────────────────────────────────────────────────────────

/**
 * 5-option status row (board status columns).
 * data-testid: `${testIdPrefix}-status-${colId}`.
 */
export function DispositionRow({
  value,
  onChange,
  testIdPrefix,
  colLabel,
  isDisabled = false,
}: {
  value: string;
  onChange: (colId: string) => void;
  testIdPrefix: string;
  /** Resolves a column id to its display label. */
  colLabel: ColLabelFn;
  isDisabled?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="Status"
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      optionsClassName={CHOICE_TRACK_CLS}
    >
      {COL_ORDER.map((colId) => (
        <TaskRadio
          key={colId}
          value={colId}
          className={RADIO_CLS_BASE}
          data-testid={`${testIdPrefix}-status-${colId}`}
        >
          <StatePip col={colId} />
          {colLabel(colId)}
        </TaskRadio>
      ))}
    </RadioGroup>
  );
}

/**
 * 4-option priority row (P0–P3).
 * data-testid: `${testIdPrefix}-priority-${pri}`.
 */
export function PriorityRow({
  value,
  onChange,
  testIdPrefix,
  isDisabled = false,
}: {
  value: string;
  onChange: (pri: string) => void;
  testIdPrefix: string;
  isDisabled?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="Priority"
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      optionsClassName={CHOICE_TRACK_CLS}
    >
      {PRI_ORDER.map((p) => (
        <TaskRadio
          key={p}
          value={p}
          className={RADIO_CLS_BASE}
          data-testid={`${testIdPrefix}-priority-${p}`}
        >
          {`${p} ${PRI_LABEL[p]}`}
        </TaskRadio>
      ))}
    </RadioGroup>
  );
}

/** Radio value standing in for "no task type" (RadioGroup needs a string). */
const TYPE_NONE_VALUE = "NONE";

/**
 * 6-option task type row: None, then the five types.
 * onChange receives the type id, or null for None.
 * data-testid: `${testIdPrefix}-type-${type}` / `${testIdPrefix}-type-none`.
 */
export function TypeRow({
  value,
  onChange,
  testIdPrefix,
  isDisabled = false,
}: {
  value: string | null | undefined;
  onChange: (type: string | null) => void;
  testIdPrefix: string;
  isDisabled?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="Type"
      value={value || TYPE_NONE_VALUE}
      onChange={(v) => onChange(v === TYPE_NONE_VALUE ? null : v)}
      isDisabled={isDisabled}
      optionsClassName={CHOICE_TRACK_CLS}
    >
      <TaskRadio
        value={TYPE_NONE_VALUE}
        className={RADIO_CLS_BASE}
        data-testid={`${testIdPrefix}-type-none`}
      >
        None
      </TaskRadio>
      {TYPE_ORDER.map((t) => (
        <TaskRadio
          key={t}
          value={t}
          className={RADIO_CLS_BASE}
          data-testid={`${testIdPrefix}-type-${t}`}
        >
          {TYPE_LABEL[t]}
        </TaskRadio>
      ))}
    </RadioGroup>
  );
}
