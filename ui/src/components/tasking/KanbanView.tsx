/**
 * KanbanView — resizable drag-and-drop lanes for the task board.
 *
 * - Cards bucketed by task.status, sorted by PRI_ORDER within each column.
 * - Decision 8 (sealed filter): SEALED column excludes tasks whose cycle
 *   refers to a cycle with state "CLOSED" — see `visibleInKanban`.
 * - DnD via Pragmatic drag-and-drop; optimistic patch via usePatchTask.
 * - Column header + button → openTaskModal({ status }) preset.
 * - Card click → setEditTaskId(task.id).
 * - Dossier link click → onOpenDossier prop (stopPropagation internally).
 * - Description link click → onOpenPage prop.
 * - A drop into In Progress goes through useStartWarning: a task with open
 *   Blockers asks first.
 */

import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { Plus } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { BoardColumn, BoardCycle, BoardTask } from "#/api/board";
import { usePatchTask } from "#/api/board";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import {
  KANBAN_COL_DEFAULT,
  KANBAN_COL_MAX,
  KANBAN_COL_MIN,
  useBoardStore,
} from "#/store/board";
import type { OpenTabTarget } from "#/store/workspace";
import { indexByCode } from "./blockers";
import {
  type ColLabelFn,
  isDone,
  PRI_ORDER,
  StatePip,
} from "./board-constants";
import { QuickAddRow } from "./QuickAddRow";
import { useStartWarning } from "./StartWarning";
import { TaskCard } from "./TaskCard";

// ── sealed-cycle filter (Decision 8) ─────────────────────────────────────────

/**
 * Returns only the tasks that should appear in the kanban board.
 *
 * Rule: SEALED-status tasks whose `cycle` matches a CLOSED cycle are excluded
 * (they belong to history, not the live board). Tasks in all other statuses,
 * or SEALED tasks in open/planned/no cycles, are always included.
 *
 * Exported as a pure function so it can be unit-tested in isolation.
 */
export function visibleInKanban(
  tasks: BoardTask[],
  cycles: BoardCycle[],
): BoardTask[] {
  const closedCycleCodes = new Set(
    cycles.filter((c) => c.state === "CLOSED").map((c) => c.code),
  );

  return tasks.filter((t) => {
    if (!isDone(t.status)) return true;
    // Done: exclude if its cycle is closed
    if (t.cycle && closedCycleCodes.has(t.cycle)) return false;
    return true;
  });
}

type TaskCardDragData = {
  kind: "task-card";
  taskId: string;
  status: string;
};

function getTaskCardDragData(
  data: Record<string | symbol, unknown>,
): TaskCardDragData | null {
  if (
    data.kind !== "task-card" ||
    typeof data.taskId !== "string" ||
    typeof data.status !== "string"
  ) {
    return null;
  }

  return {
    kind: "task-card",
    taskId: data.taskId,
    status: data.status,
  };
}

// ── column resize handle ─────────────────────────────────────────────────────

function ColumnResizeHandle({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const setColumnWidth = useBoardStore((s) => s.setColumnWidth);
  const resetColumnWidth = useBoardStore((s) => s.resetColumnWidth);
  const width = useBoardStore((s) => s.columnWidths[status]);
  const current = width ?? KANBAN_COL_DEFAULT;

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const column = handle.parentElement;
    const startX = event.clientX;
    const startWidth = column?.getBoundingClientRect().width ?? current;
    handle.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      if (move.buttons === 0) return; // defense in depth: button already released
      setColumnWidth(status, startWidth + (move.clientX - startX));
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      handle.removeEventListener("lostpointercapture", onEnd);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
    handle.addEventListener("lostpointercapture", onEnd);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: <hr> can't be focusable or carry drag/keyboard handlers — this is the ARIA APG focusable-separator (splitter) pattern
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuemin={KANBAN_COL_MIN}
      aria-valuemax={KANBAN_COL_MAX}
      aria-valuenow={current}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => resetColumnWidth(status)}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setColumnWidth(status, current + 16);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          setColumnWidth(status, current - 16);
        }
      }}
      className="absolute right-0 top-0 z-[3] h-full w-[5px] touch-none cursor-col-resize outline-none hover:bg-ink/30 focus-visible:bg-ink"
    />
  );
}

interface KanbanDropColumnProps {
  status: string;
  label: string;
  onMoveTask: (taskId: string, status: string) => void;
  taskStatusById: ReadonlyMap<string, string>;
  children: ReactNode;
}

function KanbanDropColumn({
  status,
  label,
  onMoveTask,
  taskStatusById,
  children,
}: KanbanDropColumnProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const width = useBoardStore((s) => s.columnWidths[status]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    return dropTargetForElements({
      element,
      getData: () => ({ kind: "task-card-column", status }),
      canDrop: ({ source }) => {
        const data = getTaskCardDragData(source.data);
        return data !== null && taskStatusById.has(data.taskId);
      },
      onDragEnter: () => setIsDropTarget(true),
      onDragLeave: () => setIsDropTarget(false),
      onDrop: ({ source }) => {
        setIsDropTarget(false);
        const data = getTaskCardDragData(source.data);
        if (!data) return;
        const currentStatus = taskStatusById.get(data.taskId);
        if (currentStatus === undefined || currentStatus === status) return;
        onMoveTask(data.taskId, status);
      },
    });
  }, [onMoveTask, status, taskStatusById]);

  return (
    <div
      ref={ref}
      className="group/lane relative flex min-h-0 min-w-0 flex-[1_0_220px] flex-col border-l border-rule px-4 first:border-l-0 first:pl-0 last:pr-0 max-[1220px]:px-2.5"
      style={{
        ...(isDropTarget
          ? {
              background: "color-mix(in oklab, var(--accent) 7%, transparent)",
            }
          : undefined),
        ...(width ? { flex: `0 0 ${width}px` } : {}),
      }}
      data-testid={`kb-col-${status}`}
    >
      {children}
      <ColumnResizeHandle status={status} label={label} />
    </div>
  );
}

// ── KanbanView ────────────────────────────────────────────────────────────────

export interface KanbanViewProps {
  columns: BoardColumn[];
  tasks: BoardTask[];
  /**
   * Every board task, before filters: resolves blocker chips. Defaults to
   * `tasks`.
   */
  boardTasks?: BoardTask[];
  cycles: BoardCycle[];
  /** Whether ALL ops are showing (drives showOp on cards) */
  showOp: boolean;
  /**
   * Project slug of the currently selected operation, when a real op with a
   * slug is active (mirrors ScopeRail's preset logic — never an op code).
   * Threaded into the column + button's taskModal preset.
   */
  activeProject?: string;
  onOpenDossier?: (link: string) => void;
  /** Opens a page linked from a card description. */
  onOpenPage?: (path: string, label?: string, target?: OpenTabTarget) => void;
  /** Resolves a column id to its server-supplied display label. */
  colLabel: ColLabelFn;
}

export function KanbanView({
  columns,
  tasks,
  boardTasks = tasks,
  cycles,
  showOp,
  activeProject,
  onOpenDossier,
  onOpenPage,
  colLabel,
}: KanbanViewProps) {
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const openTaskModal = useBoardStore((s) => s.openTaskModal);

  const { mutate: patchTask } = usePatchTask();
  const { guard: guardStart, dialog: startWarningDialog } = useStartWarning();
  // A ref keeps moveTask stable, so drop targets don't re-register on every
  // board change.
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const moveTask = useCallback(
    (taskId: string, status: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      const commit = () => patchTask({ id: taskId, patch: { status } });
      if (task) guardStart(task, status, commit);
      else commit();
    },
    [patchTask, guardStart],
  );
  const taskByCode = useMemo(() => indexByCode(boardTasks), [boardTasks]);

  const visible = useMemo(
    () => visibleInKanban(tasks, cycles),
    [tasks, cycles],
  );
  const taskStatusById = useMemo(
    () => new Map(visible.map((task) => [task.id, task.status])),
    [visible],
  );

  return (
    <div className="mx-5 flex h-full min-h-0 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]">
      {startWarningDialog}
      {columns.map((col) => {
        const items = visible
          .filter((t) => t.status === col.id)
          .sort(
            (a, b) =>
              PRI_ORDER.indexOf(a.priority as (typeof PRI_ORDER)[number]) -
              PRI_ORDER.indexOf(b.priority as (typeof PRI_ORDER)[number]),
          );

        const displayLabel = colLabel(col.id);

        return (
          <KanbanDropColumn
            key={col.id}
            status={col.id}
            label={displayLabel}
            onMoveTask={moveTask}
            taskStatusById={taskStatusById}
          >
            <div
              className="sticky top-0 z-[2] flex h-[54px] shrink-0 items-center gap-2 border-b border-keyline bg-ground"
              data-testid={`kb-head-${col.id}`}
            >
              <StatePip col={col.id} />
              <h2
                className="truncate text-[19px] font-[810] tracking-[-0.03em] text-ink max-[1220px]:text-[17px]"
                title={col.sub}
              >
                {displayLabel}
              </h2>
              <span
                className="shrink-0 whitespace-nowrap text-[13px] tabular-nums text-mute"
                data-testid={`kb-cnt-${col.id}`}
              >
                {items.length}
                <span className="sr-only">
                  {items.length === 1 ? " task" : " tasks"}
                </span>
              </span>
              <button
                type="button"
                className={cn(
                  "ml-auto grid size-7 shrink-0 cursor-pointer place-items-center text-ink-2 hover:bg-hover hover:text-ink",
                  FOCUS_RING_NATIVE,
                )}
                aria-label={`New task in ${displayLabel}`}
                title={`New task in ${displayLabel}`}
                onClick={() =>
                  openTaskModal(
                    activeProject
                      ? { status: col.id, project: activeProject }
                      : { status: col.id },
                  )
                }
                data-testid={`kb-add-${col.id}`}
              >
                <Plus aria-hidden size={16} strokeWidth={1.6} />
              </button>
            </div>

            {/* Column body */}
            <div
              className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-4 [scrollbar-width:thin]"
              data-testid={`kb-body-${col.id}`}
            >
              {items.length === 0 ? (
                <div
                  className="py-5 text-[13px] text-mute"
                  data-testid={`kb-empty-${col.id}`}
                >
                  No tasks
                </div>
              ) : (
                items.map((t) => (
                  <TaskCard
                    key={t.id}
                    task={t}
                    showOp={showOp}
                    onClick={() => setEditTaskId(t.id)}
                    onOpenDossier={onOpenDossier}
                    onOpenPage={onOpenPage}
                    colLabel={colLabel}
                    taskByCode={taskByCode}
                  />
                ))
              )}
              <QuickAddRow
                className="[@media(hover:hover)]:placeholder:text-transparent group-hover/lane:placeholder:text-mute focus:placeholder:text-mute"
                preset={
                  activeProject
                    ? { status: col.id, project: activeProject }
                    : { status: col.id }
                }
                testId={`qa-${col.id}`}
              />
            </div>
          </KanbanDropColumn>
        );
      })}
    </div>
  );
}
