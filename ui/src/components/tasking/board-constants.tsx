/** Shared vocabulary and status marks for the Tasking board. */

import type { BoardCycle, BoardOperation } from "#/api/board";
import { formatDayMonth } from "#/lib/time";
import type { BoardMode } from "#/store/board";

/** The cycle in progress: the one whose state is ACTIVE. */
export function findActiveCycle(
  cycles: readonly BoardCycle[],
): BoardCycle | null {
  return cycles.find((c) => c.state === "ACTIVE") ?? null;
}

// ── date formatting ──────────────────────────────────────────────────────────

/**
 * Formats a cycle date window as "21 Sep – 4 Oct", or "14–27 Sep" within one
 * month; "From …" / "Until …" when only one bound is set; "No dates" when
 * neither is.
 */
export function fmtCycleWindow(
  start?: string | null,
  end?: string | null,
): string {
  if (start && end) {
    const [from, to] = [formatDayMonth(start), formatDayMonth(end)];
    const sameMonth = from !== start && start.slice(0, 7) === end.slice(0, 7);
    // Same month: "14–27 Sep".
    return sameMonth ? `${from.split(" ")[0]}–${to}` : `${from} – ${to}`;
  }
  if (start) return `From ${formatDayMonth(start)}`;
  if (end) return `Until ${formatDayMonth(end)}`;
  return "No dates";
}

// ── canonical op key ─────────────────────────────────────────────────────────

/**
 * Canonical opFilter key for an operation: its project slug when one exists,
 * else its code (covers board:true PROJECT pages with no project: frontmatter).
 * Used consistently by ScopeRail row clicks/active checks and the
 * TaskingScreen activeOp lookup so selection state never diverges.
 */
export const opKey = (op: BoardOperation): string => op.project ?? op.code;

// ── column / priority ordering ───────────────────────────────────────────────

export const COL_ORDER = [
  "INTAKE",
  "TRIAGE",
  "FIELD",
  "REVIEW",
  "SEALED",
] as const;

export const COL_LABEL: Record<string, string> = {
  INTAKE: "Inbox",
  TRIAGE: "Ready",
  FIELD: "In Progress",
  REVIEW: "Review",
  SEALED: "Done",
};

export const COL_SUBLABEL: Record<string, string> = {
  INTAKE: "Unassessed",
  TRIAGE: "Ready to start",
  FIELD: "Being worked on",
  REVIEW: "Awaiting review",
  SEALED: "Completed",
};

export const PRI_ORDER = ["P0", "P1", "P2", "P3"] as const;

export const PRI_LABEL: Record<string, string> = {
  P0: "Critical",
  P1: "High",
  P2: "Medium",
  P3: "Low",
};

// ── task type ────────────────────────────────────────────────────────────────

/** The closed task type vocabulary, in picker order. */
export const TYPE_ORDER = [
  "FEATURE",
  "FIX",
  "TASK",
  "STORY",
  "SPIKE",
  "EPIC",
] as const;

export const TYPE_LABEL: Record<string, string> = {
  FEATURE: "Feature",
  FIX: "Fix",
  TASK: "Task",
  STORY: "Story",
  SPIKE: "Spike",
  EPIC: "Epic",
};

/** Manual frontmatter has the same Epic semantics as API-authored tasks. */
export const isEpic = (taskType: string | null | undefined): boolean =>
  taskType?.trim().toUpperCase() === "EPIC";

/** Type-filter sentinel for tasks with no `task_type`. */
export const TYPE_NONE = "UNTYPED";

export const CYCLE_STATE_LABEL: Record<string, string> = {
  PLANNED: "Planned",
  ACTIVE: "Active",
  CLOSED: "Closed",
  BACKLOG: "Backlog",
};

/** Resolves a persisted cycle state id to its display label. */
export function cycleStateLabel(state: string): string {
  return CYCLE_STATE_LABEL[state] ?? state;
}

/** Tones for priority indicators outside the board lanes. */
export const PRI_COLOR: Record<string, { bar: string; text: string }> = {
  P0: { bar: "var(--hot)", text: "var(--hot)" },
  P1: { bar: "var(--ink)", text: "var(--ink)" },
  P2: { bar: "var(--mute)", text: "var(--mute)" },
  // Low's label stays mute: faint text is illegible on raise cards.
  P3: { bar: "var(--faint)", text: "var(--mute)" },
};

/** Looks up a priority's color pair, falling back to a neutral default. */
export function priColor(pri: string): { bar: string; text: string } {
  return PRI_COLOR[pri] ?? { bar: "var(--mute)", text: "var(--mute)" };
}
/** Resolves a persisted Task status id to its fixed display label. */
export function taskStatusLabel(status: string): string {
  return COL_LABEL[status] ?? status;
}

/** Resolves a persisted board status id to its fixed display label. */
export type ColLabelFn = (id: string) => string;

// ── task field vocabulary ────────────────────────────────────────────────────

/** A new Task's status and priority; the server's board_vocab defaults. */
export const DEFAULT_STATUS = "INTAKE";
export const DEFAULT_PRIORITY = "P2";

/** The Done status: a sealed Task is finished. */
export const DONE_STATUS = "SEALED";
/** The In Progress status: the one a start warning guards. */
const IN_PROGRESS_STATUS = "FIELD";

/** True when the Task status is Done. */
export const isDone = (status: string): boolean => status === DONE_STATUS;

/** True when the Task status is In Progress. */
export const isInProgress = (status: string): boolean =>
  status === IN_PROGRESS_STATUS;

// ── mode descriptor ──────────────────────────────────────────────────────────

export const MODES = [
  { id: "card", label: "Board", gl: "cards" },
  { id: "backlog", label: "List", gl: "rows" },
  { id: "cycle", label: "Cycles", gl: "sprint" },
  { id: "timeline", label: "Timeline", gl: "tl" },
] as const satisfies { id: BoardMode; label: string; gl: string }[];

// ── health color helper ──────────────────────────────────────────────────────

/**
 * Returns the CSS color variable for a health status.
 * GREEN → var(--accent), AMBER → var(--warn), RED → var(--hot), else → var(--mute).
 */
export function healthColor(health: string): string {
  if (health === "GREEN") return "var(--accent)";
  if (health === "AMBER") return "var(--warn)";
  if (health === "RED") return "var(--hot)";
  return "var(--mute)";
}

export function PriChip({ pri }: { pri: string }) {
  return (
    <span className="text-xs font-extrabold text-ink tabular-nums">{pri}</span>
  );
}

/** A monochrome progression: dashed, open, half, bullseye, checked. */
export function StatePip({ col }: { col: string }) {
  const done = isDone(col);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className="size-[13px] shrink-0"
      fill="currentColor"
    >
      <circle
        cx="7"
        cy="7"
        r="6.2"
        fill={done ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.25"
        strokeDasharray={col === DEFAULT_STATUS ? "2.5 1.4" : undefined}
      />
      {isInProgress(col) && <path d="M7 1a6 6 0 0 0 0 12Z" />}
      {col === "REVIEW" && <circle cx="7" cy="7" r="3.6" />}
      {done && (
        <path
          d="m3.5 7 2.3 2.3 4.7-5"
          fill="none"
          stroke="var(--check-ink,var(--ground))"
          strokeWidth="1.55"
        />
      )}
    </svg>
  );
}

export function HealthDot({ health }: { health: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 border border-current"
      style={{ background: healthColor(health) }}
    />
  );
}
