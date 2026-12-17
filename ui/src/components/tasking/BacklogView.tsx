/**
 * BacklogView — the Tasking List, with virtualised tables for Epics,
 * the active cycle and the remaining backlog.
 *
 * - Receives pre-filtered `tasks` from TaskingScreen (same visibleTasks
 *   threading as KanbanView) and the active cycle (BoardHeader's rule).
 * - Active cycle table first (only when a cycle is active), then the
 *   backlog table with every other task; splitBacklog sorts each by
 *   priority, status, then due date.
 * - SEALED tasks show only with the board's "Show completed" toggle.
 * - Each table is a virtualised DataTable capped at ten 40px rows; its
 *   rows open the task editor on click or Enter. Priority and status are
 *   InlineEditPopover buttons inside the cells, so they never open it.
 */

import { useMemo, useState } from "react";
import type { BoardCycle, BoardTask } from "#/api/board";
import { Button } from "#/components/ui/button";
import { type DataColumn, DataTable } from "#/components/ui/data-table";
import { useMediaQuery } from "#/hooks/useMediaQuery";
import { cn } from "#/lib/cn";
import { useBoardStore } from "#/store/board";
import { splitBacklog } from "./backlog-tables";
import {
  type ColLabelFn,
  fmtCycleWindow,
  isDone,
  isEpic,
  PriChip,
  StatePip,
} from "./board-constants";
import { TaskDueDate, TypeChip } from "./board-presentation";
import { checklistProgress } from "./board-stats";
import { InlineEditPopover } from "./InlineEditPopover";
import { QuickAddRow } from "./QuickAddRow";

const ROW_HEIGHT = 40;
/** Ten rows under the compact DataTable header; more rows scroll. */
const VIRTUALIZE = { rowHeight: ROW_HEIGHT, maxHeight: 34 + 10 * ROW_HEIGHT };

const COLUMN_ORDER = [
  "task",
  "priority",
  "status",
  "code",
  "project",
  "assignee",
  "checklist",
  "due",
  "estimate",
];
const NO_WIDTHS: Record<string, number> = {};

/** Narrower screens drop columns so the title keeps room: below 1400px
 *  Assignee and Estimate go, below 1280px Project and Checklist. */
function useColumnVisibility(): Record<string, boolean> {
  const wide = useMediaQuery("(min-width: 1400px)");
  const mid = useMediaQuery("(min-width: 1280px)");
  return useMemo(
    () => ({ assignee: wide, estimate: wide, project: mid, checklist: mid }),
    [wide, mid],
  );
}

function taskColumns(colLabel: ColLabelFn): DataColumn<BoardTask>[] {
  return [
    {
      id: "task",
      label: "Task",
      fill: true,
      minWidth: 230,
      cell: (t) => (
        <span className="flex min-w-0 items-center gap-2.5">
          <span
            className="truncate text-[14.5px] font-[690] group-hover:underline underline-offset-3"
            title={t.title}
          >
            {t.title}
          </span>
          {t.blocked && (
            <strong
              data-testid={`bk-hold-tag-${t.id}`}
              className="shrink-0 border-b border-dashed text-xs font-black"
            >
              Blocked
            </strong>
          )}
          <TypeChip type={t.task_type} />
          {isEpic(t.task_type) && (
            <span className="text-xs text-mute">
              {t.child_progress[0]}/{t.child_progress[1]} children
            </span>
          )}
          {t.parent_epic && (
            <span
              className="max-w-1/3 truncate text-xs text-mute"
              title={`Parent Epic: ${t.parent_epic}`}
            >
              {t.parent_epic}
            </span>
          )}
        </span>
      ),
    },
    {
      id: "priority",
      label: "Priority",
      width: 72,
      cell: (t) => (
        <InlineEditPopover
          task={t}
          field="priority"
          testIdPrefix="bk"
          colLabel={colLabel}
        >
          <PriChip pri={t.priority} />
        </InlineEditPopover>
      ),
    },
    {
      id: "status",
      label: "Status",
      width: 132,
      cell: (t) => (
        <span className="flex min-w-0 items-center">
          <InlineEditPopover
            task={t}
            field="status"
            testIdPrefix="bk"
            colLabel={colLabel}
          >
            <span className="flex items-center gap-2">
              <StatePip col={t.status} />
              <span className="truncate">{colLabel(t.status)}</span>
            </span>
          </InlineEditPopover>
        </span>
      ),
    },
    {
      id: "code",
      label: "Code",
      width: 166,
      rowHeader: true,
      cell: (t) => (
        <span className="block truncate text-[13px] text-mute" title={t.code}>
          {t.code}
        </span>
      ),
    },
    {
      id: "project",
      label: "Project",
      width: 126,
      cell: (t) => (
        <span className="block truncate" title={t.project ?? undefined}>
          {t.project ?? "No project"}
        </span>
      ),
    },
    {
      id: "assignee",
      label: "Assignee",
      width: 90,
      cell: (t) => (
        <span
          className="block truncate text-mute"
          title={t.assignee ?? undefined}
        >
          {t.assignee ?? "—"}
        </span>
      ),
    },
    {
      id: "checklist",
      label: "Checklist",
      width: 86,
      cell: (t) => {
        const { done, total } = checklistProgress(t.checks);
        if (total > 8)
          return (
            <span>
              {done}/{total}
            </span>
          );
        return (
          <span className="flex gap-[3px]">
            <span className="sr-only">
              {done} of {total} checklist items
            </span>
            {Array.from({ length: total }, (_, position) => position + 1).map(
              (position) => (
                <span
                  key={`${t.id}-check-${position}`}
                  data-testid={`bk-dot-${t.id}-${position - 1}`}
                  data-done={position <= done ? "true" : "false"}
                  className={cn(
                    "block size-1.5",
                    position <= done ? "bg-current" : "border border-current",
                  )}
                />
              ),
            )}
          </span>
        );
      },
    },
    {
      id: "due",
      label: "Due",
      width: 140,
      cell: (t) =>
        t.due ? <TaskDueDate due={t.due} status={t.status} /> : "No date",
    },
    {
      id: "estimate",
      label: "Estimate",
      width: 68,
      align: "end",
      cell: (t) => (
        <span className="block truncate" title={t.estimate ?? undefined}>
          {t.estimate ?? "—"}
        </span>
      ),
    },
  ];
}

const countLabel = (n: number) => (n === 1 ? "1 task" : `${n} tasks`);

function TableHeading({ name, caption }: { name: string; caption: string }) {
  return (
    // Wraps at phone widths: the caption drops below the name.
    <h2 className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-[21px] pb-2 leading-[1.4]">
      <span className="text-[21px] font-[820] tracking-[-0.03em] wrap-anywhere">
        {name}
      </span>
      <span className="text-[13px] font-[520] text-mute">{caption}</span>
    </h2>
  );
}

function TaskTable({
  ariaLabel,
  tasks,
  columns,
  columnVisibility,
  empty,
}: {
  ariaLabel: string;
  tasks: BoardTask[];
  columns: DataColumn<BoardTask>[];
  columnVisibility: Record<string, boolean>;
  empty: string;
}) {
  const editTaskId = useBoardStore((s) => s.editTaskId);
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  return (
    <DataTable<BoardTask>
      ariaLabel={ariaLabel}
      rows={tasks}
      columns={columns}
      getRowId={(t) => t.id}
      density="compact"
      className="border-t border-keyline text-[13.5px] font-[520] [&_th]:border-b [&_th]:border-rule [&_th]:font-[580] [&_th]:px-1.5 [&_th:first-child]:pl-0 [&_th:last-child]:pr-0"
      columnOrder={COLUMN_ORDER}
      columnVisibility={columnVisibility}
      columnWidths={NO_WIDTHS}
      virtualize={VIRTUALIZE}
      onRowActivate={(t) => setEditTaskId(t.id)}
      isRowCurrent={(t) => t.id === editTaskId}
      rowClassName={(t) =>
        cn(
          "border-b border-rule [&>td]:px-1.5 [&>td:first-child]:pl-0 [&>td:last-child]:pr-0",
          isDone(t.status) && "text-mute",
          t.id === editTaskId
            ? "bg-ink text-ground [&_*]:text-ground"
            : "hover:bg-hover",
        )
      }
      emptyState={
        <p className="m-0 px-3 py-6 text-center text-[13px] text-mute">
          {empty}
        </p>
      }
    />
  );
}

// ── BacklogView ───────────────────────────────────────────────────────────────

export interface BacklogViewProps {
  /** Pre-filtered visible tasks (same as KanbanView.tasks). */
  tasks: BoardTask[];
  /** The cycle in progress (`state === "ACTIVE"`), or null. */
  activeCycle: BoardCycle | null;
  /** Resolves a column id to its server-supplied display label. */
  colLabel: ColLabelFn;
}

export function BacklogView({
  tasks,
  activeCycle,
  colLabel,
}: BacklogViewProps) {
  const showDone = useBoardStore((s) => s.showCompleted);
  const columnVisibility = useColumnVisibility();
  const columns = useMemo(() => taskColumns(colLabel), [colLabel]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const { groups, remaining } = useMemo(() => {
    const visible = tasks.filter((task) => showDone || !isDone(task.status));
    const epics = visible.filter((task) => isEpic(task.task_type));
    const byCode = new Map(
      epics.map((epic) => [epic.code, { epic, children: [] as BoardTask[] }]),
    );
    const remaining: BoardTask[] = [];
    for (const task of visible) {
      if (isEpic(task.task_type)) continue;
      const group = task.parent_epic ? byCode.get(task.parent_epic) : undefined;
      if (group) group.children.push(task);
      else remaining.push(task);
    }
    return { groups: [...byCode.values()], remaining };
  }, [tasks, showDone]);
  const split = useMemo(
    () => splitBacklog(remaining, activeCycle, { showDone }),
    [remaining, activeCycle, showDone],
  );

  return (
    <div className="h-full overflow-auto px-5 pb-6 text-[14px] tabular-nums">
      <QuickAddRow
        preset={{}}
        testId="qa-backlog"
        className="mt-4 h-8 border-b border-rule px-1 md:float-right md:ml-4 md:w-[190px]"
      />
      {groups.map(({ epic, children }) => (
        <section
          key={epic.id}
          className="pt-4"
          aria-label={`Epic ${epic.title}`}
        >
          <Button
            size="sm"
            variant="ghost"
            className="mb-2 max-w-full px-0 text-[15px] font-bold whitespace-normal"
            aria-label={`${collapsed.has(epic.id) ? "Expand" : "Collapse"} ${epic.title}`}
            aria-expanded={!collapsed.has(epic.id)}
            onPress={() =>
              setCollapsed((previous) => {
                const next = new Set(previous);
                if (next.has(epic.id)) next.delete(epic.id);
                else next.add(epic.id);
                return next;
              })
            }
          >
            {collapsed.has(epic.id) ? "Expand" : "Collapse"} · {epic.title} ·{" "}
            {epic.child_progress[0]}/{epic.child_progress[1]} children done
          </Button>
          <TaskTable
            ariaLabel={`Epic: ${epic.title}`}
            tasks={collapsed.has(epic.id) ? [epic] : [epic, ...children]}
            columns={columns}
            columnVisibility={columnVisibility}
            empty="No children"
          />
        </section>
      ))}

      {activeCycle && split.cycle && (
        <section>
          <TableHeading
            name={activeCycle.label}
            caption={`${activeCycle.code} · ${fmtCycleWindow(activeCycle.start, activeCycle.end)} · ${countLabel(split.cycle.length)}`}
          />
          <TaskTable
            ariaLabel={`Active cycle: ${activeCycle.label}`}
            tasks={split.cycle}
            columns={columns}
            columnVisibility={columnVisibility}
            empty="No tasks in this cycle"
          />
        </section>
      )}

      <section>
        <TableHeading
          name="Backlog"
          caption={countLabel(split.backlog.length)}
        />
        <TaskTable
          ariaLabel="Backlog"
          tasks={split.backlog}
          columns={columns}
          columnVisibility={columnVisibility}
          empty="No tasks in the backlog"
        />
      </section>
    </div>
  );
}
