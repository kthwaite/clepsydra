/**
 * CycleView — cycle progress is calculated across the selected project;
 * filters affect the status groups, not the completion denominator.
 */

import { useMemo } from "react";
import type { BoardCycle, BoardTask } from "#/api/board";
import { Button } from "#/components/ui/button";
import { Spark } from "#/components/ui/spark";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { parseLocalDate } from "#/lib/time";
import { useBoardStore } from "#/store/board";
import {
  COL_ORDER,
  type ColLabelFn,
  cycleStateLabel,
  fmtCycleWindow,
  isDone,
  isEpic,
  PRI_ORDER,
  PriChip,
  StatePip,
} from "./board-constants";
import { TaskDueDate, TypeChip } from "./board-presentation";
import { checklistProgress, cycleStats } from "./board-stats";
import { CycleStrip } from "./CycleStrip";
import { InlineEditPopover } from "./InlineEditPopover";

// ── resolveCycle ──────────────────────────────────────────────────────────────

/** The pseudo-cycle object used when no named cycle is selected. */
export const BACKLOG_PSEUDO_CYCLE: Omit<BoardCycle, "id" | "path"> & {
  id?: string;
  path?: string;
} = {
  code: "BACKLOG",
  label: "BACKLOG",
  state: "OPEN",
  start: null,
  end: null,
  goal: "Tasks not assigned to a Cycle.",
};

/**
 * Resolves the displayed cycle from a persisted cycleSel value and the live
 * cycles array.
 *
 * Resolution rules:
 *   "BACKLOG"        → BACKLOG pseudo-cycle
 *   <cycle code>     → the matching BoardCycle if found; else ACTIVE → else first → else BACKLOG
 *   "" (empty)       → ACTIVE cycle if one exists; else first cycle; else BACKLOG
 */
export function resolveCycle(
  cycleSel: string,
  cycles: BoardCycle[],
): BoardCycle | typeof BACKLOG_PSEUDO_CYCLE {
  if (cycleSel === "BACKLOG") return BACKLOG_PSEUDO_CYCLE;

  const activeCycle = cycles.find((c) => c.state === "ACTIVE");

  if (cycleSel !== "") {
    // Explicit cycle code — return it if found, else fall through to default
    const found = cycles.find((c) => c.code === cycleSel);
    if (found) return found;
    // stale/no-match
  }

  // "" or stale → active → first → backlog
  if (activeCycle) return activeCycle;
  if (cycles.length > 0) return cycles[0];
  return BACKLOG_PSEUDO_CYCLE;
}

// ── CycleView ─────────────────────────────────────────────────────────────────

const cycleDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

function cycleWindow({ start, end }: Pick<BoardCycle, "start" | "end">) {
  if (!start || !end || start > end) return fmtCycleWindow(start, end);
  return cycleDate.formatRange(parseLocalDate(start), parseLocalDate(end));
}

function cycleItems(tasks: BoardTask[], code: string) {
  return tasks.filter(
    (t) =>
      !isEpic(t.task_type) &&
      (code === "BACKLOG" ? !t.cycle : t.cycle === code),
  );
}

// Estimates are free text. Sum point estimates only when all supplied
// values are numeric; don't accidentally turn "3 hours" into 3 points.
function estimateSummary(items: BoardTask[]) {
  let count = 0;
  let points = 0;
  for (const { estimate } of items) {
    if (!estimate?.trim()) continue;
    count++;
    points += Number(estimate);
  }
  if (!count) return null;
  if (!Number.isFinite(points)) return `${count} estimated`;
  return `${points.toLocaleString("en-GB")} ${points === 1 ? "point" : "points"}`;
}

export interface CycleViewProps {
  /**
   * The resolved cycle to display (may be the BACKLOG pseudo-cycle — code
   * === "BACKLOG" with no `id` field).
   */
  cycle: BoardCycle | typeof BACKLOG_PSEUDO_CYCLE;
  /** Every cycle on the board, in board order — drives the cycle strip. */
  cycles: BoardCycle[];
  /**
   * Op-filtered tasks from TaskingScreen (same `visibleTasks` slice used by
   * KanbanView and BacklogView). CycleView filters to items whose cycle
   * matches internally.
   */
  tasks: BoardTask[];
  /** Project scope before applying the board's search and facet filters. */
  scopedTasks?: BoardTask[];
  /**
   * Project slug of the currently selected operation, when a real op with a
   * slug is active (mirrors KanbanView's `activeOp?.project ?? undefined` —
   * never an op code). Threaded into the COMMIT TASK preset.
   */
  activeProject?: string;
  /** Optional: called when a task row is clicked. Defaults to store action. */
  onEditTask?: (id: string) => void;
  burndown?: number[];
  burndownPending?: boolean;
  burndownError?: boolean;
  burndownApplicable?: boolean;
  /** Resolves a column id to its server-supplied display label. */
  colLabel: ColLabelFn;
}

export function CycleView({
  cycle,
  cycles,
  tasks,
  scopedTasks = tasks,
  activeProject,
  onEditTask,
  burndown = [],
  burndownPending = false,
  burndownError = false,
  burndownApplicable = true,
  colLabel,
}: CycleViewProps) {
  // Store actions — field-selector pattern (no ephemeral re-renders)
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const openTaskModal = useBoardStore((s) => s.openTaskModal);
  const openCycleModal = useBoardStore((s) => s.openCycleModal);

  const handleEditTask = onEditTask ?? setEditTaskId;

  const railOpen = useBoardStore((s) => s.railOpen);
  const scope = useMemo(
    () => cycleItems(scopedTasks, cycle.code),
    [scopedTasks, cycle.code],
  );
  const items = useMemo(
    () => (tasks === scopedTasks ? scope : cycleItems(tasks, cycle.code)),
    [tasks, scopedTasks, scope, cycle.code],
  );
  const stats = useMemo(() => cycleStats(scope), [scope]);
  const estimates = useMemo(() => estimateSummary(scope), [scope]);
  const filtered = items.length !== scope.length;

  // Disposition lanes — only non-empty, in COL_ORDER
  const byCol = useMemo(
    () =>
      COL_ORDER.map((cid) => ({
        cid,
        items: items
          .filter((t) => t.status === cid)
          .sort(
            (a, b) =>
              PRI_ORDER.indexOf(a.priority as (typeof PRI_ORDER)[number]) -
              PRI_ORDER.indexOf(b.priority as (typeof PRI_ORDER)[number]),
          ),
      })).filter((g) => g.items.length > 0),
    [items],
  );

  // Whether this is a real BoardCycle with an id (can open modals).
  // The BACKLOG pseudo-cycle has no `id` field; everything else is a real cycle.
  function isRealCycle(
    c: BoardCycle | typeof BACKLOG_PSEUDO_CYCLE,
  ): c is BoardCycle {
    return "id" in c && c.id !== undefined;
  }

  // Whether this is the BACKLOG pseudo-cycle (no id → can't open modals)
  const isBacklog = cycle.code === "BACKLOG";

  // Window label
  const windowLabel = isBacklog ? "No cycle" : cycleWindow(cycle);

  // Display label — the Backlog pseudo-cycle's stored label is "BACKLOG".
  const displayLabel = isBacklog ? "Backlog" : cycle.label;

  const backlogCount = useMemo(
    () =>
      railOpen
        ? 0
        : scopedTasks.reduce(
            (total, t) => total + Number(!t.cycle && !isEpic(t.task_type)),
            0,
          ),
    [railOpen, scopedTasks],
  );

  function handleCommitTask() {
    const preset: { cycle?: string; project?: string } = {};
    if (!isBacklog) preset.cycle = cycle.code;
    if (activeProject) preset.project = activeProject;
    openTaskModal(preset);
  }

  return (
    <div className="@container/cycle h-full overflow-auto px-5 pb-8 text-sm tabular-nums">
      {!railOpen && (
        <CycleStrip
          cycles={cycles}
          selectedCode={cycle.code}
          backlogCount={backlogCount}
        />
      )}

      <div className="grid items-center gap-4 pt-[26px] pb-7 @min-[680px]/cycle:grid-cols-[minmax(0,1fr)_43%] [@media(max-height:820px)]:py-5">
        <div className="min-w-0">
          <h2 className="m-0 text-[36px] font-black leading-[1.12] tracking-[-0.04em] wrap-anywhere">
            {displayLabel}
          </h2>
          <div
            data-testid="cv-meta"
            className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[15px] font-medium"
          >
            {windowLabel}
            <strong className="border-l border-rule pl-3.5 leading-[1.1]">
              {cycleStateLabel(isBacklog ? "BACKLOG" : cycle.state)}
            </strong>
            {cycle.state === "PLANNED" && isRealCycle(cycle) && (
              <Button
                size="sm"
                onPress={() =>
                  openCycleModal({ kind: "open", cycleId: cycle.id })
                }
              >
                Start cycle
              </Button>
            )}
            {cycle.state === "ACTIVE" && isRealCycle(cycle) && (
              <Button
                variant="ghost"
                size="sm"
                onPress={() =>
                  openCycleModal({ kind: "seal", cycleId: cycle.id })
                }
              >
                Close cycle
              </Button>
            )}
            {cycle.state === "CLOSED" && (
              <span className="text-[13px] text-mute">Cycle closed</span>
            )}
          </div>
          {cycle.goal && (
            <p className="mt-2 max-w-[560px] text-[14px] text-ink-2 wrap-anywhere">
              {cycle.goal}
            </p>
          )}
        </div>

        <div className="grid min-w-0 gap-2 text-[13px] leading-[1.25] text-mute">
          <div className="flex items-baseline justify-between gap-2 text-[16px] font-extrabold tracking-[-0.02em] text-ink">
            <span>
              {stats.sealed} of {stats.committed}{" "}
              {stats.committed === 1 ? "task" : "tasks"} done
            </span>
            <span>{stats.pct}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={`${displayLabel} completion`}
            aria-valuenow={stats.pct}
            aria-valuetext={`${stats.pct}% complete`}
            className="flex h-[7px] gap-0.5"
          >
            {scope.length > 0 && scope.length <= 64 ? (
              scope.map((task, index) => (
                <span
                  key={task.id}
                  className={cn(
                    "flex-1",
                    index < stats.sealed ? "bg-ink" : "bg-rule",
                  )}
                />
              ))
            ) : (
              <span className="block w-full bg-rule">
                <span
                  className="block h-full bg-ink"
                  style={{ width: `${stats.pct}%` }}
                />
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span>{stats.field} in progress</span>
            <span
              className={stats.hold ? "font-extrabold text-ink" : undefined}
            >
              {stats.hold} blocked
            </span>
            {estimates && <span>{estimates}</span>}
          </div>
          <div
            data-testid="cv-burndown"
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
          >
            <span className="text-[12.5px] text-mute">Progress</span>
            {!burndownApplicable ? (
              <span className="text-[12.5px] text-mute">Not applicable</span>
            ) : burndownPending ? (
              <span className="text-[12.5px] text-mute">Loading</span>
            ) : burndownError ? (
              <span className="text-[12.5px] text-hot">Unavailable</span>
            ) : burndown.length === 0 ? (
              <span className="text-[12.5px] text-mute">No history</span>
            ) : (
              <figure
                className="m-0"
                aria-labelledby={`cycle-progress-caption-${cycle.id}`}
              >
                <div aria-hidden="true">
                  <Spark
                    data={burndown}
                    width={150}
                    height={30}
                    accent="var(--ink)"
                  />
                </div>
                <figcaption
                  id={`cycle-progress-caption-${cycle.id}`}
                  className="sr-only"
                >
                  Cycle progress: {burndown.join(", ")}
                </figcaption>
              </figure>
            )}
            {stats.checkTot > 0 && (
              <span className="ml-auto">
                {stats.checkDone} of {stats.checkTot} checklist items
              </span>
            )}
          </div>
        </div>
      </div>

      {filtered && (
        <p className="mb-2 text-[13px] font-bold">
          Showing {items.length} of {scope.length}{" "}
          {scope.length === 1 ? "task" : "tasks"}
        </p>
      )}
      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-4 border-t border-rule py-14 text-center">
          <span className="text-base text-mute">
            {filtered
              ? `No matching tasks in ${displayLabel}`
              : `No tasks in ${displayLabel}`}
          </span>
          <Button onPress={handleCommitTask}>New task</Button>
        </div>
      ) : (
        <div className="min-w-[910px] [--stage:16%] [--fields:66px_minmax(0,1fr)_164px_124px_120px_68px] [--detail:46px] [@media(max-height:820px)]:[--detail:42px]">
          <div className="sticky top-0 z-10 grid h-[35px] grid-cols-[var(--stage)_var(--fields)] items-center border-y border-keyline bg-ground text-[13px] font-bold text-mute">
            <span>Status</span>
            <span>Priority</span>
            <span>Task</span>
            <span>Code</span>
            <span>Project</span>
            <span className="text-right">Due</span>
            <span className="text-right">Estimate</span>
          </div>
          {byCol.map(({ cid, items: rows }) => (
            <section
              key={cid}
              className="grid grid-cols-[var(--stage)_minmax(0,1fr)] items-start border-b border-keyline"
              data-testid={`cv-lane-${cid}`}
            >
              <h3 className="sticky top-[35px] m-0 flex min-h-[var(--detail)] items-baseline gap-2.5 bg-ground pr-2 text-[17px] font-black leading-[var(--detail)] tracking-[-0.025em]">
                {colLabel(cid)}
                <span
                  className="text-[13px] font-semibold tracking-[-0.01em] text-mute"
                  data-testid={`cv-lane-count-${cid}`}
                >
                  {rows.length}
                </span>
              </h3>
              <div className="divide-y divide-rule">
                {rows.map((task) => (
                  <CycleRow
                    key={task.id}
                    task={task}
                    colLabel={colLabel}
                    onEdit={handleEditTask}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function CycleRow({
  task,
  colLabel,
  onEdit,
}: {
  task: BoardTask;
  colLabel: ColLabelFn;
  onEdit: (id: string) => void;
}) {
  const { done, total } = checklistProgress(task.checks);
  return (
    <div
      data-testid={`cv-row-${task.id}`}
      className={cn(
        "group relative grid min-h-[var(--detail)] grid-cols-[var(--fields)] items-center text-[14px] font-medium hover:bg-hover",
        isDone(task.status) && "text-mute",
      )}
    >
      <button
        type="button"
        aria-label={`Edit ${task.code}: ${task.title}`}
        className={cn(
          "absolute inset-0 cursor-pointer scroll-mt-9 bg-transparent",
          FOCUS_RING_NATIVE,
        )}
        onClick={() => onEdit(task.id)}
        data-testid={`cv-action-${task.id}`}
      />
      <div className="flex items-center gap-1 [&_button]:size-6 [&_button]:scroll-mt-9">
        <InlineEditPopover
          task={task}
          field="priority"
          testIdPrefix="cv"
          colLabel={colLabel}
        >
          <PriChip pri={task.priority} />
        </InlineEditPopover>
        <InlineEditPopover
          task={task}
          field="status"
          testIdPrefix="cv"
          colLabel={colLabel}
        >
          <StatePip col={task.status} />
        </InlineEditPopover>
      </div>
      <div className="min-w-0 pr-3">
        <div className="flex items-baseline gap-2">
          <span
            className="truncate font-bold underline-offset-3 group-hover:underline group-focus-within:underline"
            title={task.title}
          >
            {task.title}
          </span>
          {task.blocked && (
            <strong
              data-testid={`cv-hold-${task.id}`}
              className="shrink-0 border-b border-dashed text-xs font-black text-ink"
            >
              Blocked
            </strong>
          )}
          <TypeChip type={task.task_type} />
        </div>
        {(task.assignee || total > 0) && (
          <div className="flex gap-2 text-xs text-mute">
            {task.assignee && <span className="truncate">{task.assignee}</span>}
            {total > 0 && (
              <span title="Checklist">
                {done}/{total}
              </span>
            )}
          </div>
        )}
      </div>
      <span className="truncate pr-3 text-[13px] text-mute" title={task.code}>
        {task.code}
      </span>
      <span className="truncate pr-2" title={task.project ?? undefined}>
        {task.project ?? "No project"}
      </span>
      <span className="text-right text-[13px]">
        {task.due ? <TaskDueDate due={task.due} status={task.status} /> : "—"}
      </span>
      <span className="truncate text-right" title={task.estimate ?? undefined}>
        {task.estimate ?? "—"}
      </span>
    </div>
  );
}
