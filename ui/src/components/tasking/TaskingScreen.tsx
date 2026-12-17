import { useEffect, useMemo } from "react";
import type { BoardTask } from "#/api/board";
import { useBoard } from "#/api/board";
import { useCycleBurndown, useTaskCompletionHistory } from "#/api/tasks";
import {
  applyClientFilter,
  type ClientFilterConfig,
  EMPTY_FILTER_STATE,
  type FilterState,
  FLAG_ON,
} from "#/lib/filters/model";
import { facetFields } from "#/lib/filters/route";
import { useBoardStore } from "#/store/board";
import type { OpenTabTarget } from "#/store/workspace";
import { Button } from "../ui/button";
import { BacklogView } from "./BacklogView";
import { BoardHeader } from "./BoardHeader";
import {
  COL_SUBLABEL,
  type ColLabelFn,
  findActiveCycle,
  isDone,
  isEpic,
  TYPE_NONE,
  taskStatusLabel,
} from "./board-constants";
import { BoardCalendar } from "./board-presentation";
import {
  deriveProjectScopes,
  type ProjectScope,
  scopeLabel,
} from "./board-projects";
import { CycleView, resolveCycle } from "./CycleView";
import { KanbanView } from "./KanbanView";
import { NewCycleModal } from "./NewCycleModal";
import { NewTaskModal } from "./NewTaskModal";
import { OpenCycleModal } from "./OpenCycleModal";
import { ScopeRail } from "./ScopeRail";
import { SealCycleModal } from "./SealCycleModal";
import { TaskEditPanel } from "./TaskEditPanel";
import { TimelineView } from "./TimelineView";
import { TASKING_FACETS } from "./taskingFacets";

// ── filterTasks ──────────────────────────────────────────────────────────────

/**
 * Filter tasks by the active opFilter value:
 *  - "ALL"     → return all tasks
 *  - "UNFILED" → tasks whose project is null/empty
 *  - <key>     → tasks whose project === opFilter
 *
 * Note: opFilter stores a ProjectScope key (the project slug, falling back to
 * op.code when an operation has no slug), except for the sentinels "ALL" and
 * "UNFILED". A slug is a project whether or not a PROJECT page backs it, so
 * UNFILED never absorbs tasks that carry one. An op without a project slug
 * correctly yields zero tasks here, since no task carries its code as a
 * project.
 */
export function filterTasks(tasks: BoardTask[], opFilter: string): BoardTask[] {
  if (opFilter === "ALL") return tasks;
  if (opFilter === "UNFILED") return tasks.filter((t) => !t.project);
  return tasks.filter((t) => t.project === opFilter);
}

// ── shared FilterBar wiring ───────────────────────────────────────────────────

/** Client-side facet/text predicate config for the shared FilterBar. */
export const BOARD_FILTER_CONFIG: ClientFilterConfig<BoardTask> = {
  textHay: (t) => [t.title, t.code, t.assignee ?? "", ...t.tags].join("\n"),
  accessors: {
    project: (t) => (t.project ? [t.project] : []),
    tags: (t) => t.tags,
    pri: (t) => [t.priority],
    type: (t) => [isEpic(t.task_type) ? "EPIC" : t.task_type || TYPE_NONE],
    status: (t) => [t.status],
    // "Blocked" = an open Blocker or a hold (server-derived).
    hold: (t) => (t.blocked ? [FLAG_ON] : []),
  },
};

const colLabel: ColLabelFn = taskStatusLabel;
// ── TaskingScreen ─────────────────────────────────────────────────────────────

export function TaskingScreen({
  onOpenDossier,
  onOpenPage,
  filterState = EMPTY_FILTER_STATE,
  onFilterChange = () => {},
}: {
  onOpenDossier?: (link: string) => void;
  onOpenPage?: (path: string, label?: string, target?: OpenTabTarget) => void;
  filterState?: FilterState;
  onFilterChange?: (next: FilterState) => void;
} = {}) {
  const { data, isLoading, isError, refetch } = useBoard();
  // Field selectors — the shell must not re-render on ephemeral modal state.
  const mode = useBoardStore((s) => s.mode);
  const opFilter = useBoardStore((s) => s.opFilter);
  const cycleSel = useBoardStore((s) => s.cycleSel);
  const editTaskId = useBoardStore((s) => s.editTaskId);
  const taskModal = useBoardStore((s) => s.taskModal);
  const cycleModal = useBoardStore((s) => s.cycleModal);
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const setOpFilter = useBoardStore((s) => s.setOpFilter);
  const showCompleted = useBoardStore((s) => s.showCompleted);
  const selectedBoard = useBoard({
    includeRetired: true,
    enabled: editTaskId !== null,
  });

  const {
    projects,
    cycles,
    tasks,
    activeScope,
    activeOp,
    visibleTasks,
    scopedTasks,
    opFilteredCount,
    hiddenCompletedCount,
    editTask,
  } = useMemo(() => {
    if (!data) {
      return {
        projects: [] as ProjectScope[],
        cycles: [],
        tasks: [],
        activeScope: null,
        activeOp: null,
        visibleTasks: [],
        scopedTasks: [],
        opFilteredCount: 0,
        hiddenCompletedCount: 0,
        editTask: null,
      };
    }

    const scopes = deriveProjectScopes(data.operations, data.tasks);
    const scoped = filterTasks(data.tasks, opFilter);
    // List mode hides SEALED tasks unless the header toggle is on. The
    // exclusion sits before the FilterBar so its N OF M strip counts only
    // what the list can show. Kanban keeps its own closed-cycle rule
    // (visibleInKanban); cycle and timeline modes are untouched.
    const hideCompleted = mode === "backlog" && !showCompleted;
    const opFiltered = hideCompleted
      ? scoped.filter((t) => !isDone(t.status))
      : scoped;
    const filtered = applyClientFilter(
      opFiltered,
      filterState,
      BOARD_FILTER_CONFIG,
    );
    const active =
      opFilter !== "ALL" && opFilter !== "UNFILED"
        ? (scopes.find((p) => p.key === opFilter) ?? null)
        : null;

    return {
      projects: scopes,
      cycles: data.cycles,
      tasks: data.tasks,
      activeScope: active,
      // The backing PROJECT page, when one exists — drives the op-meta strip.
      activeOp: active?.op ?? null,
      visibleTasks: filtered,
      scopedTasks: scoped,
      opFilteredCount: opFiltered.length,
      hiddenCompletedCount: scoped.length - opFiltered.length,
      editTask: editTaskId
        ? (data.tasks.find((t) => t.id === editTaskId) ?? null)
        : null,
    };
  }, [data, opFilter, filterState, editTaskId, mode, showCompleted]);
  const selectedTask =
    editTask ??
    selectedBoard.data?.tasks.find((task) => task.id === editTaskId);

  // Self-heal a stale persisted opFilter: if the filter names a scope that no
  // longer exists (project renamed/deleted since last session), the board
  // would render silently empty — reset to ALL once board data is available.
  // A slug that only tasks declare is a live scope, so it is kept.
  useEffect(() => {
    if (!data || opFilter === "ALL" || opFilter === "UNFILED") return;
    if (!projects.some((p) => p.key === opFilter)) {
      setOpFilter("ALL");
    }
  }, [data, projects, opFilter, setOpFilter]);

  // Data-derived options: project scope slugs (operations ∪ task projects)
  // and task tags. The fixed vocabularies live in TASKING_FACETS.
  const filterFields = useMemo(
    () =>
      facetFields(TASKING_FACETS, {
        project: projects.flatMap((project) =>
          project.slug
            ? [{ value: project.slug, label: scopeLabel(project) }]
            : [],
        ),
        tags: [...new Set(tasks.flatMap((t) => t.tags))]
          .sort()
          .map((value) => ({ value })),
      }),
    [projects, tasks],
  );

  const telemetryProject = activeScope?.slug ?? undefined;
  const telemetryUnfiled = opFilter === "UNFILED";
  const telemetryApplicable =
    opFilter === "ALL" || telemetryUnfiled || Boolean(telemetryProject);
  const telemetryEnabled = Boolean(data) && telemetryApplicable;
  const completionHistory = useTaskCompletionHistory(
    telemetryProject,
    telemetryUnfiled,
    telemetryEnabled,
  );
  const columns = useMemo(
    () =>
      data?.columns
        .filter((column) => column.id !== "INTAKE")
        .map((column) => ({
          ...column,
          label: colLabel(column.id),
          sub: COL_SUBLABEL[column.id] ?? column.id,
        })) ?? [],
    [data],
  );

  const selectedCycle = data ? resolveCycle(cycleSel, cycles) : null;
  const cycleBurndown = useCycleBurndown(
    mode === "cycle" && selectedCycle?.code !== "BACKLOG"
      ? (selectedCycle?.code ?? null)
      : null,
    telemetryProject,
    telemetryUnfiled,
    telemetryEnabled,
  );

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center text-[13.5px] text-mute">
        Loading the board…
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-[13.5px] text-hot">
        The board is unavailable.
        <Button variant="secondary" onPress={() => refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  // Resolve cycle for open/seal modals (only when cycleModal has a cycleId)
  const cycleModalCycle =
    cycleModal !== null && cycleModal.kind !== "new"
      ? (cycles.find((c) => c.id === cycleModal.cycleId) ?? null)
      : null;

  return (
    <>
      {/* Creation modal — rendered at root level so it's not clipped */}
      {taskModal !== null && (
        <NewTaskModal
          projects={projects}
          cycles={cycles}
          tasks={tasks}
          colLabel={colLabel}
        />
      )}

      {/* Cycle lifecycle modals */}
      {cycleModal?.kind === "new" && <NewCycleModal cycles={cycles} />}
      {cycleModal?.kind === "open" && cycleModalCycle !== null && (
        <OpenCycleModal cycle={cycleModalCycle} cycles={cycles} tasks={tasks} />
      )}
      {cycleModal?.kind === "seal" && cycleModalCycle !== null && (
        <SealCycleModal cycle={cycleModalCycle} cycles={cycles} tasks={tasks} />
      )}

      <div className="@container relative flex h-full min-h-0 min-w-0 overflow-hidden">
        <ScopeRail projects={projects} cycles={cycles} tasks={tasks} />

        {/* Header and board share the space left by the two sidebars. */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <BoardHeader
            projects={projects}
            cycles={cycles}
            tasks={visibleTasks}
            scopedTasks={scopedTasks}
            activeOp={activeOp}
            filteredCount={visibleTasks.length}
            opFilteredCount={opFilteredCount}
            hiddenCompletedCount={hiddenCompletedCount}
            filterFields={filterFields}
            filterState={filterState}
            onFilterChange={onFilterChange}
            onOpenDossier={onOpenDossier}
            onOpenPage={onOpenPage}
            sealHistory={
              telemetryApplicable
                ? completionHistory.data?.days.map((day) => day.count)
                : undefined
            }
            sealHistoryPending={completionHistory.isPending && telemetryEnabled}
            sealHistoryError={completionHistory.isError}
            sealHistoryApplicable={telemetryApplicable}
          />

          <BoardCalendar>
            <div className="relative min-h-0 flex-1 overflow-hidden">
              {mode === "card" && (
                <KanbanView
                  columns={columns}
                  tasks={visibleTasks}
                  boardTasks={tasks}
                  cycles={cycles}
                  showOp={opFilter === "ALL"}
                  activeProject={activeScope?.slug ?? undefined}
                  onOpenDossier={onOpenDossier}
                  onOpenPage={onOpenPage}
                  colLabel={colLabel}
                />
              )}
              {mode === "backlog" && (
                <BacklogView
                  tasks={visibleTasks}
                  activeCycle={findActiveCycle(cycles)}
                  colLabel={colLabel}
                />
              )}
              {mode === "cycle" && (
                <CycleView
                  cycle={resolveCycle(cycleSel, cycles)}
                  cycles={cycles}
                  tasks={visibleTasks}
                  scopedTasks={scopedTasks}
                  activeProject={activeScope?.slug ?? undefined}
                  burndown={
                    telemetryApplicable
                      ? cycleBurndown.data?.points.map(
                          (point) => point.remaining,
                        )
                      : undefined
                  }
                  burndownPending={cycleBurndown.isPending && telemetryEnabled}
                  burndownError={cycleBurndown.isError}
                  burndownApplicable={telemetryApplicable}
                  colLabel={colLabel}
                />
              )}
              {mode === "timeline" && (
                <TimelineView
                  tasks={visibleTasks}
                  projects={
                    opFilter === "ALL" || opFilter === "UNFILED"
                      ? projects
                      : activeScope
                        ? [activeScope]
                        : []
                  }
                  cycles={cycles}
                  colLabel={colLabel}
                />
              )}
            </div>
          </BoardCalendar>
        </div>
        {/* Right-dock edit panel — keyed by task id so switching tasks
                is a real remount: the unmount flush delivers any pending
                debounced edit for the old task before the new panel mounts. */}
        {editTaskId && !selectedTask && (
          <div
            role={selectedBoard.isError ? "alert" : "status"}
            className="absolute top-0 right-0 z-30 flex max-w-sm flex-wrap items-center gap-2 border border-keyline bg-raise p-4 text-sm text-ink-2"
          >
            {selectedBoard.isLoading
              ? "Loading selected task…"
              : selectedBoard.isError
                ? "Couldn’t load the selected task."
                : "The selected task is no longer available."}
            {selectedBoard.isError && (
              <Button
                onPress={() => {
                  void selectedBoard.refetch();
                }}
              >
                Retry
              </Button>
            )}
            <Button onPress={() => setEditTaskId(null)}>Dismiss</Button>
          </div>
        )}
        {selectedTask && (
          <TaskEditPanel
            key={selectedTask.id}
            task={selectedTask}
            tasks={selectedBoard.data?.tasks ?? tasks}
            projects={
              selectedBoard.data
                ? deriveProjectScopes(
                    selectedBoard.data.operations,
                    selectedBoard.data.tasks,
                  )
                : projects
            }
            cycles={cycles}
            colLabel={colLabel}
            onClose={() => setEditTaskId(null)}
            onOpenPage={onOpenPage}
            onOpenDossier={onOpenDossier}
          />
        )}
      </div>
    </>
  );
}
