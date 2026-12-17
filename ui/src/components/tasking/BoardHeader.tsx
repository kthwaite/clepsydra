import {
  ChartNoAxesGantt,
  ChevronDown,
  Columns3,
  Inbox,
  Info,
  List,
  ListFilter,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { Dialog, DialogTrigger } from "react-aria-components";
import type { BoardCycle, BoardOperation, BoardTask } from "#/api/board";
import { FilterBar } from "#/components/filters/FilterBar";
import { Button } from "#/components/ui/button";
import { TooltipIconButton } from "#/components/ui/icon-button";
import { Popover } from "#/components/ui/popover";
import { Spark } from "#/components/ui/spark";
import { cn } from "#/lib/cn";
import {
  type FilterField,
  type FilterState,
  removeFacetValue,
} from "#/lib/filters/model";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { type BoardMode, useBoardStore } from "#/store/board";
import { BoardProjects } from "./BoardProjects";
import {
  findActiveCycle,
  HealthDot,
  healthColor,
  isDone,
  isEpic,
  isInProgress,
  MODES,
} from "./board-constants";
import { type ProjectScope, scopeLabel } from "./board-projects";

const modeIcons = {
  card: Columns3,
  backlog: List,
  cycle: RefreshCw,
  timeline: ChartNoAxesGantt,
};

interface BoardHeaderProps {
  /** Project scopes (operations ∪ task slugs) — drives the header count. */
  projects: ProjectScope[];
  cycles: BoardCycle[];
  /** Op-filtered tasks (already filtered by opFilter in TaskingScreen). */
  tasks: BoardTask[];
  /** Tasks in scope before the list-mode hide rule and the FilterBar, so
   *  cycle progress does not move with filters. */
  scopedTasks: BoardTask[];
  /** The active operation object when a single op is selected, else null. */
  activeOp: BoardOperation | null;
  /** Task count after the shared FilterBar filtering (the `tasks` prop's length). */
  filteredCount: number;
  /** Task count after op-scoping but before FilterBar filtering. */
  opFilteredCount: number;
  /**
   * SEALED tasks dropped by the list-mode default (see TaskingScreen). Labels
   * the completed toggle; 0 when nothing is hidden or outside backlog mode.
   */
  hiddenCompletedCount?: number;
  /** Facet field configs for the shared FilterBar (options are data-derived). */
  filterFields: readonly FilterField[];
  /** URL-backed filter state, owned by the /tasking route. */
  filterState: FilterState;
  onFilterChange: (next: FilterState) => void;
  onOpenDossier?: (dossier: string) => void;
  onOpenPage?: (path: string, label?: string) => void;
  sealHistory?: number[];
  sealHistoryPending?: boolean;
  sealHistoryError?: boolean;
  sealHistoryApplicable?: boolean;
}

export function BoardHeader({
  projects,
  cycles,
  tasks,
  scopedTasks,
  activeOp,
  filteredCount,
  opFilteredCount,
  hiddenCompletedCount = 0,
  filterFields,
  filterState,
  onFilterChange,
  onOpenDossier,
  onOpenPage,
  sealHistory = [],
  sealHistoryPending = false,
  sealHistoryError = false,
  sealHistoryApplicable = true,
}: BoardHeaderProps) {
  // Field selectors — the shell must not re-render on ephemeral modal state.
  const mode = useBoardStore((s) => s.mode);
  const setMode = useBoardStore((s) => s.setMode);
  const showCompleted = useBoardStore((s) => s.showCompleted);
  const setShowCompleted = useBoardStore((s) => s.setShowCompleted);

  const openTaskModal = useBoardStore((s) => s.openTaskModal);
  const opFilter = useBoardStore((s) => s.opFilter);

  function handleNewTask() {
    // Only preset a real project slug — an op code is not a valid project
    // label for task creation, so a slug-less op (and the ALL/UNFILED
    // sentinels) presets nothing.
    const scoped = projects.find((p) => p.key === opFilter);
    openTaskModal(scoped?.slug ? { project: scoped.slug } : {});
  }

  function selectMode(next: BoardMode) {
    if (next === "card" && filterState.facets.status?.includes("INTAKE")) {
      // Inbox is a list-only quick view, never a constraint on kanban lanes.
      onFilterChange(removeFacetValue(filterState, "status", "INTAKE"));
    }
    setMode(next);
  }

  let open = 0;
  let inField = 0;
  let onHold = 0;
  for (const task of tasks) {
    if (isEpic(task.task_type)) continue;
    if (!isDone(task.status)) open++;
    if (isInProgress(task.status)) inField++;
    if (task.blocked) onHold++;
  }

  const opHealthColor = healthColor(activeOp?.health ?? "");
  const dossier = activeOp?.dossier;

  // The running cycle, with progress as sealed of all its tasks.
  const activeCycle = findActiveCycle(cycles);
  let cycleDone = 0;
  let cycleTotal = 0;
  let inbox = 0;
  for (const task of scopedTasks) {
    if (task.status === "INTAKE") inbox++;
    if (
      !activeCycle ||
      task.cycle !== activeCycle.code ||
      isEpic(task.task_type)
    )
      continue;
    cycleTotal++;
    if (isDone(task.status)) cycleDone++;
  }

  // Title the scope the rail selected, including No project and scopes
  // synthesized from task slugs (no Project page, so no activeOp).
  const scope = projects.find((p) => p.key === opFilter) ?? null;
  const title =
    opFilter === "ALL"
      ? "Task board"
      : opFilter === "UNFILED"
        ? "No project"
        : scope
          ? scopeLabel(scope)
          : (activeOp?.name ?? "Task board");

  const activeFacetCount = Object.values(filterState.facets).filter(
    (values) => values.length > 0,
  ).length;

  return (
    <header className="min-w-0 flex-none px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-[30px] gap-y-2 pt-6 pb-[18px] max-[1220px]:gap-x-4">
        <h1
          className="min-w-0 truncate text-[46px] leading-[1.08] font-[890] tracking-[-0.04em] text-ink max-[1220px]:text-[38px]"
          title={title}
        >
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-2 max-[1220px]:gap-x-3">
          <Stat label="Open" value={open} />
          <Stat label="In progress" value={inField} />
          <Stat label="Blocked" value={onHold} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <BoardProjects onOpenPage={onOpenPage} />
          <DialogTrigger>
            <TooltipIconButton aria-label="Details">
              <Info aria-hidden size={16} strokeWidth={1.6} />
            </TooltipIconButton>
            <Popover hideArrow placement="bottom end">
              <Dialog
                aria-label="Board details"
                className="max-h-[min(70vh,560px)] w-[360px] max-w-[calc(100vw-24px)] space-y-5 overflow-y-auto bg-raise p-5 text-[13px] text-ink outline-none [overflow-wrap:anywhere]"
              >
                <div>
                  <h2 className="text-[25px] leading-tight font-[850] tracking-[-0.04em]">
                    {title}
                  </h2>
                  <p className="mt-1 text-mute">
                    {projects.length}{" "}
                    {projects.length === 1 ? "project" : "projects"} ·{" "}
                    {cycles.length} {cycles.length === 1 ? "cycle" : "cycles"}
                  </p>
                </div>
                {activeCycle && (
                  <div className="space-y-2">
                    <p>
                      Cycle <span className="text-ink">{activeCycle.code}</span>
                      {activeCycle.start && activeCycle.end
                        ? ` · ${activeCycle.start} – ${activeCycle.end}`
                        : ""}
                    </p>
                    <div className="flex items-center gap-2.5">
                      <span
                        role="progressbar"
                        aria-label="Cycle progress"
                        aria-valuemin={0}
                        aria-valuemax={cycleTotal}
                        aria-valuenow={cycleDone}
                        className="block h-1 w-[120px] overflow-hidden bg-rule"
                      >
                        <span
                          className="block h-1 bg-ink"
                          style={{
                            width: `${cycleTotal ? (cycleDone / cycleTotal) * 100 : 0}%`,
                          }}
                        />
                      </span>
                      <span className="tabular-nums text-mute">
                        {cycleDone} of {cycleTotal}
                      </span>
                    </div>
                  </div>
                )}
                {activeOp && (
                  <div className="space-y-2">
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
                      <dt className="text-mute">Lead</dt>
                      <dd>{activeOp.lead ?? "—"}</dd>
                      <dt className="text-mute">Health</dt>
                      <dd className="flex items-center gap-2">
                        <HealthDot health={activeOp.health} />
                        <span style={{ color: opHealthColor }}>
                          {activeOp.health}
                        </span>
                      </dd>
                      <dt className="text-mute">Target</dt>
                      <dd>{activeOp.target ?? "—"}</dd>
                      {dossier && (
                        <>
                          <dt className="text-mute">Dossier</dt>
                          <dd>
                            <button
                              type="button"
                              className={cn(
                                "cursor-pointer text-left text-ink underline underline-offset-2 hover:bg-hover",
                                FOCUS_RING_NATIVE,
                              )}
                              onClick={() => onOpenDossier?.(dossier)}
                            >
                              {dossier}
                            </button>
                          </dd>
                        </>
                      )}
                    </dl>
                    {activeOp.note && (
                      <p className="text-ink-2">{activeOp.note}</p>
                    )}
                  </div>
                )}
                <div className="space-y-2">
                  <p className="text-mute">Completed · 14 days</p>
                  {!sealHistoryApplicable ? (
                    <p className="text-mute">Not applicable</p>
                  ) : sealHistoryPending ? (
                    <p className="text-mute">Loading</p>
                  ) : sealHistoryError ? (
                    <p className="text-hot">Unavailable</p>
                  ) : sealHistory.length === 0 ||
                    sealHistory.every((count) => count === 0) ? (
                    <p className="text-mute">No completed tasks</p>
                  ) : (
                    <figure
                      className="m-0"
                      aria-labelledby="board-completed-history-caption"
                    >
                      <div aria-hidden="true">
                        <Spark
                          data={sealHistory}
                          width={240}
                          height={40}
                          accent="var(--accent)"
                        />
                      </div>
                      <figcaption
                        id="board-completed-history-caption"
                        className="sr-only"
                      >
                        14-day completed task history: {sealHistory.join(", ")}
                      </figcaption>
                    </figure>
                  )}
                </div>
              </Dialog>
            </Popover>
          </DialogTrigger>
          <Button
            variant="primary"
            className="ml-2 h-[38px] gap-2 px-[15px] text-[13.5px] font-bold text-ground"
            onPress={handleNewTask}
          >
            <Plus aria-hidden size={16} strokeWidth={1.6} />
            New task
          </Button>
        </div>
      </div>

      <div className="flex min-h-[42px] min-w-0 flex-wrap items-center gap-x-5 border-b border-keyline text-[13.5px] font-[630] max-[1220px]:gap-x-3.5">
        <div
          role="tablist"
          aria-label="Board view"
          className="flex max-w-full gap-6 overflow-x-auto max-[1220px]:gap-3.5"
        >
          {MODES.map((m) => {
            const Icon = modeIcons[m.id];
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                tabIndex={mode === m.id ? 0 : -1}
                className={cn(
                  "flex h-[41px] shrink-0 cursor-pointer items-center gap-[7px] border-b-[3px] pt-[3px] focus-visible:-outline-offset-2",
                  FOCUS_RING_NATIVE,
                  mode === m.id
                    ? "border-ink font-[810] text-ink"
                    : "border-transparent text-mute hover:text-ink",
                )}
                onClick={() => selectMode(m.id)}
                onKeyDown={(event) => {
                  const index = MODES.findIndex((item) => item.id === m.id);
                  let next: number;
                  if (event.key === "ArrowRight") {
                    next = (index + 1) % MODES.length;
                  } else if (event.key === "ArrowLeft") {
                    next = (index + MODES.length - 1) % MODES.length;
                  } else if (event.key === "Home") {
                    next = 0;
                  } else if (event.key === "End") {
                    next = MODES.length - 1;
                  } else {
                    return;
                  }
                  event.preventDefault();
                  selectMode(MODES[next].id);
                  event.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                    ?.[next]?.focus();
                }}
              >
                <Icon aria-hidden size={16} strokeWidth={1.6} />
                {m.label}
              </button>
            );
          })}
        </div>
        {mode === "card" && (
          <Button
            variant="ghost"
            size="sm"
            className="gap-[7px] px-0 text-[13.5px] font-[630] tabular-nums"
            onPress={() => {
              onFilterChange({ text: "", facets: { status: ["INTAKE"] } });
              setMode("backlog");
            }}
          >
            <Inbox aria-hidden size={16} strokeWidth={1.6} />
            Inbox {inbox}
          </Button>
        )}
        {/* Keep search mounted for the board's / keyboard shortcut. Facet
            options live in an overlay rather than pushing cards down. */}
        <div className="relative ml-auto flex min-w-[130px] flex-[0_1_auto] items-center">
          <Search
            aria-hidden
            size={16}
            strokeWidth={1.6}
            className="pointer-events-none absolute left-0"
          />
          <FilterBar
            fields={[]}
            state={filterState}
            onChange={onFilterChange}
            textPlaceholder="Find a task"
            textInputId="tasking-filter"
            filteredCount={filteredCount}
            totalCount={opFilteredCount}
            className="min-w-0 flex-nowrap [&_input]:h-7 [&_input]:w-[190px] [&_input]:min-w-16 [&_input]:border-0 [&_input]:border-b [&_input]:border-rule [&_input]:bg-transparent [&_input]:pr-0 [&_input]:pl-6"
          />
        </div>
        <DialogTrigger>
          <Button
            variant="ghost"
            size="sm"
            className="gap-[7px] px-0 font-semibold text-ink"
          >
            <ListFilter aria-hidden size={16} strokeWidth={1.6} />
            Filters{activeFacetCount > 0 ? ` · ${activeFacetCount}` : ""}
            <ChevronDown aria-hidden size={14} />
          </Button>
          <Popover hideArrow placement="bottom end">
            <Dialog
              aria-label="Board filters"
              className="max-h-[min(70vh,560px)] w-[420px] max-w-[calc(100vw-24px)] space-y-3 overflow-y-auto bg-raise p-4 outline-none"
            >
              <h2 className="text-[17px] font-extrabold tracking-[-0.025em] text-ink">
                Filter tasks
              </h2>
              <FilterBar
                fields={filterFields}
                primaryFieldIds={["project", "status", "pri"]}
                state={filterState}
                onChange={onFilterChange}
                showText={false}
              />
            </Dialog>
          </Popover>
        </DialogTrigger>
        {mode === "backlog" && (hiddenCompletedCount > 0 || showCompleted) && (
          <button
            type="button"
            aria-pressed={showCompleted}
            data-testid="board-show-completed"
            className={cn(
              "h-8 cursor-pointer px-2 text-[13px] tabular-nums",
              FOCUS_RING_NATIVE,
              showCompleted
                ? "bg-ink text-ground"
                : "text-ink-2 hover:bg-hover hover:text-ink",
            )}
            onClick={() => setShowCompleted(!showCompleted)}
          >
            {showCompleted
              ? "Hide completed"
              : `Show ${hiddenCompletedCount} completed`}
          </button>
        )}
      </div>
    </header>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline gap-1.5 whitespace-nowrap text-[13px] text-mute">
      <span className="text-[15px] font-extrabold text-ink tabular-nums">
        {value}
      </span>
      <span>{label}</span>
    </div>
  );
}
