import { PanelLeft, Plus } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { BoardCycle, BoardTask } from "#/api/board";
import { useWidthDrag, WidthResizer } from "#/components/ui/width-resizer";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import {
  clampRailWidth,
  SCOPE_RAIL_MAX,
  SCOPE_RAIL_MIN,
  useBoardStore,
} from "#/store/board";
import { cycleStateLabel, fmtCycleWindow, isEpic } from "./board-constants";
import { type ProjectScope, scopeLabel } from "./board-projects";
import { resolveCycle } from "./CycleView";

export function hasUnfiledTasks(tasks: BoardTask[]): boolean {
  return tasks.some((t) => !t.project);
}

interface ScopeRailProps {
  projects: ProjectScope[];
  cycles: BoardCycle[];
  tasks: BoardTask[];
}

function subscribeViewport(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

// Give the keyboard splitter and drag origin the same width as the default rail.
function defaultWidth() {
  return Math.max(190, Math.min(224, Math.round(window.innerWidth * 0.15)));
}

function ScopeRow({
  label,
  title,
  count,
  active,
  onSelect,
  cycle,
}: {
  label: string;
  title?: string;
  count: number;
  active: boolean;
  onSelect: () => void;
  cycle?: Pick<BoardCycle, "code" | "state" | "start" | "end">;
}) {
  const named = cycle && cycle.code !== "BACKLOG";
  const dates = named ? fmtCycleWindow(cycle.start, cycle.end) : "";
  const state = named ? cycleStateLabel(cycle.state) : "";
  const name = named ? `${title}, ${dates}, ${state}` : label;
  return (
    <button
      type="button"
      data-cycle-code={cycle?.code}
      aria-label={`${name}, ${count} ${count === 1 ? "task" : "tasks"}`}
      aria-pressed={active}
      title={title ?? label}
      className={cn(
        "flex min-h-[30px] w-full min-w-0 cursor-pointer items-baseline gap-2 text-left text-[13.5px] leading-5 tracking-[-0.01em]",
        cycle
          ? "border-b border-rule px-2 py-[9px] font-[730]"
          : "px-[9px] py-[5px] font-[610]",
        active ? "bg-ink text-ground" : "text-ink hover:bg-hover",
        FOCUS_RING_NATIVE,
      )}
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {named && (
          <span
            className={cn(
              "mt-0.5 block text-xs leading-4 font-medium tabular-nums",
              !active && "text-mute",
            )}
          >
            <span>{dates}</span> · {state}
          </span>
        )}
      </span>
      <span
        className={cn(
          "shrink-0 text-xs font-[540] tabular-nums",
          !active && "text-mute",
        )}
      >
        {count}
      </span>
    </button>
  );
}

export function ScopeRail({ projects, cycles, tasks }: ScopeRailProps) {
  const {
    railOpen,
    railWidth,
    opFilter,
    mode,
    cycleSel,
    setRailOpen,
    setRailWidth,
    setOpFilter,
    setCycleSel,
    setMode,
    openCycleModal,
  } = useBoardStore(
    useShallow((s) => ({
      railOpen: s.railOpen,
      railWidth: s.railWidth,
      opFilter: s.opFilter,
      mode: s.mode,
      cycleSel: s.cycleSel,
      setRailOpen: s.setRailOpen,
      setRailWidth: s.setRailWidth,
      setOpFilter: s.setOpFilter,
      setCycleSel: s.setCycleSel,
      setMode: s.setMode,
      openCycleModal: s.openCycleModal,
    })),
  );
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const autoWidth = useSyncExternalStore(subscribeViewport, defaultWidth);
  const width =
    previewWidth ??
    (railWidth === null ? autoWidth : clampRailWidth(railWidth));
  const { onDragStart } = useWidthDrag({
    width,
    scale: 1,
    onPreview: (nextWidth) => setPreviewWidth(clampRailWidth(nextWidth)),
    onCommit: (nextWidth) => {
      setRailWidth(nextWidth);
      setPreviewWidth(null);
    },
  });

  const { projectCounts, cycleCounts } = useMemo(() => {
    const projectCounts = new Map<string, number>();
    const cycleCounts = new Map<string, number>();
    for (const task of tasks) {
      const project = task.project || "UNFILED";
      projectCounts.set(project, (projectCounts.get(project) ?? 0) + 1);
      // Cycle inventory follows the project scope, not text/facet filters.
      if (opFilter !== "ALL" && project !== opFilter) continue;
      if (isEpic(task.task_type)) continue;
      const cycle = task.cycle || "BACKLOG";
      cycleCounts.set(cycle, (cycleCounts.get(cycle) ?? 0) + 1);
    }
    return { projectCounts, cycleCounts };
  }, [tasks, opFilter]);

  const currentCycle =
    mode === "cycle" ? resolveCycle(cycleSel, cycles).code : null;
  function selectCycle(code: string) {
    setCycleSel(code);
    setMode("cycle");
  }

  return (
    <aside
      aria-label="Board scope"
      className="relative h-full min-h-0 shrink-0 border-r border-keyline"
      style={{ width: railOpen ? width : 42 }}
    >
      <div className="h-full overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
        <div className="sticky top-0 z-[2] flex h-[38px] items-center justify-between border-b border-rule bg-ground px-4">
          {railOpen && (
            <h2
              className="text-[15px] font-extrabold tracking-[-0.025em]"
              aria-label={`Projects (${projects.length})`}
            >
              Projects
            </h2>
          )}
          <button
            type="button"
            className={cn(
              "-mr-1.5 flex size-7 shrink-0 cursor-pointer items-center justify-center hover:bg-hover",
              !railOpen && "-ml-2.5",
              FOCUS_RING_NATIVE,
            )}
            title={railOpen ? "Collapse" : "Open scope rail"}
            aria-label={railOpen ? "Collapse scope rail" : "Open scope rail"}
            aria-expanded={railOpen}
            onClick={() => setRailOpen(!railOpen)}
          >
            <PanelLeft aria-hidden size={16} strokeWidth={1.7} />
          </button>
        </div>
        {railOpen && (
          <div className="p-2">
            <ScopeRow
              label="All projects"
              count={tasks.length}
              active={opFilter === "ALL"}
              onSelect={() => setOpFilter("ALL")}
            />
            {projects.map((scope) => (
              <ScopeRow
                key={scope.key}
                label={scopeLabel(scope)}
                title={
                  scope.name ? `${scope.name} (${scope.code})` : scope.code
                }
                count={projectCounts.get(scope.key) ?? 0}
                active={opFilter === scope.key}
                onSelect={() => setOpFilter(scope.key)}
              />
            ))}
            {(projectCounts.has("UNFILED") || opFilter === "UNFILED") && (
              <ScopeRow
                label="No project"
                count={projectCounts.get("UNFILED") ?? 0}
                active={opFilter === "UNFILED"}
                onSelect={() => setOpFilter("UNFILED")}
              />
            )}
            <div className="mx-2 mt-5 mb-[5px] flex h-[38px] items-center justify-between border-b border-keyline">
              <h2 className="text-[15px] font-extrabold tracking-[-0.025em]">
                Cycles
              </h2>
              <button
                type="button"
                className={cn(
                  "-mr-1.5 grid size-7 cursor-pointer place-items-center hover:bg-hover",
                  FOCUS_RING_NATIVE,
                )}
                title="New cycle"
                aria-label="New cycle"
                onClick={() => openCycleModal({ kind: "new" })}
              >
                <Plus aria-hidden size={16} strokeWidth={1.6} />
              </button>
            </div>
            {cycles.map((cycle) => (
              <ScopeRow
                key={cycle.id}
                label={cycle.label || cycle.code}
                title={
                  cycle.label ? `${cycle.label} (${cycle.code})` : cycle.code
                }
                cycle={cycle}
                count={cycleCounts.get(cycle.code) ?? 0}
                active={currentCycle === cycle.code}
                onSelect={() => selectCycle(cycle.code)}
              />
            ))}
            <ScopeRow
              label="Backlog"
              title="Tasks without a Cycle"
              cycle={{ code: "BACKLOG", state: "BACKLOG" }}
              count={cycleCounts.get("BACKLOG") ?? 0}
              active={currentCycle === "BACKLOG"}
              onSelect={() => selectCycle("BACKLOG")}
            />
          </div>
        )}
      </div>
      {railOpen && (
        <WidthResizer
          label="Resize scope rail"
          width={width}
          min={SCOPE_RAIL_MIN}
          max={SCOPE_RAIL_MAX}
          step={16}
          onWidth={setRailWidth}
          onReset={() => setRailWidth(null)}
          onDragStart={onDragStart}
          className="right-0 translate-x-1/2 touch-none"
        />
      )}
    </aside>
  );
}
