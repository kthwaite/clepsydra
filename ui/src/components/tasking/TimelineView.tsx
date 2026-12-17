import { type CSSProperties, useContext, useMemo } from "react";
import type { BoardCycle, BoardTask } from "#/api/board";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { formatDayMonth, localDateKey, parseLocalDate } from "#/lib/time";
import { useBoardStore } from "#/store/board";
import {
  type ColLabelFn,
  cycleStateLabel,
  HealthDot,
  isDone,
  isInProgress,
  PriChip,
} from "./board-constants";
import { BoardDay } from "./board-presentation";
import { type ProjectScope, scopeLabel } from "./board-projects";
import {
  parseDay,
  pct,
  taskRange,
  type TLWindow,
  windowOf,
} from "./timeline-math";

interface ScheduledTask {
  task: BoardTask;
  s: number;
  e: number;
}

interface TLGroup {
  scope: ProjectScope | null;
  items: ScheduledTask[];
}

const DAY_MS = 864e5;
const ROW_GRID = "grid grid-cols-[var(--names)_minmax(0,1fr)]";
const monthYear = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
});
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const month = new Intl.DateTimeFormat("en-GB", { month: "short" });

function groupTasks(tasks: BoardTask[], projects: ProjectScope[]) {
  // Seed in rail order. A slugless Project is not the No project group.
  const byProject = new Map<string | null, TLGroup>();
  for (const scope of projects) {
    if (scope.slug) byProject.set(scope.slug, { scope, items: [] });
  }
  byProject.set(null, { scope: null, items: [] });
  let unscheduled = 0;
  let scheduled = 0;
  for (const task of tasks) {
    const group = byProject.get(task.project || null);
    if (!group) continue;
    const range = taskRange(task);
    if (!range) {
      unscheduled++;
      continue;
    }
    group.items.push({ task, s: range.s, e: range.e });
    scheduled++;
  }
  const groups: TLGroup[] = [];
  for (const group of byProject.values()) {
    if (!group.items.length) continue;
    group.items.sort((a, b) => a.s - b.s);
    groups.push(group);
  }
  return { groups, scheduled, unscheduled };
}

/** Calendar ticks share the task window, including both end dates. Sample
 * longer ranges instead of creating a DOM node for every day in the vault. */
function timelineAxis(win: TLWindow, cycles: BoardCycle[], today: number) {
  const days = Math.max(1, Math.round((win.end - win.start) / DAY_MS));
  const step = Math.ceil(days / 24);
  const interval = (100 * step) / days;
  const now = today >= win.start && today <= win.end ? pct(today, win) : null;
  const ticks = [];
  // The fixed-duration window padding can land at 23:00 or 01:00
  // across DST. Anchor near noon before stepping by calendar day.
  const start = new Date(win.start + DAY_MS / 2);
  for (let offset = 0; offset <= days; offset += step) {
    const left = (offset * 100) / days;
    // A sampled tick must not collide with the independently positioned today.
    if (now !== null && Math.abs(now - left) < interval * 0.94) continue;
    const date = new Date(start);
    date.setDate(start.getDate() + offset);
    ticks.push({ date, left });
  }
  if (now !== null) ticks.push({ date: new Date(today), left: now });
  ticks.sort((a, b) => a.left - b.left);

  const bands = [];
  for (const cycle of cycles) {
    const s = parseDay(cycle.start);
    const e = parseDay(cycle.end);
    if (s === null && e === null) continue;
    const left = s === null ? 0 : pct(s, win);
    // A cycle's end is inclusive. Consecutive cycles meet at midnight.
    const end = e === null ? null : new Date(e);
    if (end) end.setDate(end.getDate() + 1);
    const right = end ? pct(end.getTime(), win) : 100 + interval;
    const when = cycle.start
      ? formatDayMonth(cycle.start)
      : `to ${formatDayMonth(cycle.end ?? "")}`;
    bands.push({ cycle, left, width: Math.max(0, right - left), when });
  }
  return { ticks, bands, interval, step, now };
}

function barStyle(status: string, blocked: boolean) {
  if (blocked) return "border-dashed bg-ground text-ink font-black";
  if (isDone(status)) return "border-keyline bg-ground text-mute";
  if (isInProgress(status)) return "border-ink bg-ink text-ground";
  if (status === "REVIEW") return "border-b-[3px] bg-ground pt-0.5 text-ink";
  return "bg-ground text-ink";
}

function TaskBar({
  item: { task, s, e },
  win,
  colLabel,
  onEdit,
}: {
  item: ScheduledTask;
  win: TLWindow;
  colLabel: ColLabelFn;
  onEdit: (id: string) => void;
}) {
  const start = pct(s, win);
  const width = Math.max(2.5, pct(e, win) - start);
  // Keep a point or an off-window task clickable at either boundary.
  const left = Math.min(start, 100 - width);
  const inside = Math.round((e - s) / DAY_MS) >= 5 && width >= 15;
  const before = left + width > 80;
  const label = task.blocked ? "Blocked" : colLabel(task.status);
  const content = (
    <>
      {isDone(task.status) && !task.blocked && (
        <svg
          aria-hidden="true"
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
        >
          <path d="m2 8 4 4 8-8" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
      {label}
    </>
  );
  return (
    <div className="relative mr-[var(--last-tick)] flex items-center text-xs font-bold whitespace-nowrap">
      <button
        type="button"
        className={cn(
          "absolute flex h-[23px] cursor-pointer scroll-mt-[var(--axis)] scroll-ml-[var(--names)] items-center justify-center gap-1 border hover:outline-2 hover:outline-ink",
          barStyle(task.status, task.blocked),
          FOCUS_RING_NATIVE,
        )}
        style={{ left: `${left}%`, width: `${width}%` }}
        title={task.title}
        aria-label={`Edit ${task.code}: ${task.title}, ${label}`}
        data-testid={`tl-bar-${task.id}`}
        onClick={() => onEdit(task.id)}
      >
        {inside && content}
      </button>
      {!inside && (
        <span
          aria-hidden
          className="pointer-events-none absolute flex items-center gap-1 bg-ground px-1.5 text-ink"
          style={
            before ? { right: `${100 - left}%` } : { left: `${left + width}%` }
          }
          data-testid={`tl-label-${task.id}`}
        >
          {content}
        </span>
      )}
    </div>
  );
}

export interface TimelineViewProps {
  tasks: BoardTask[];
  /** The project scopes selected in the rail, including slug-only projects. */
  projects: ProjectScope[];
  cycles: BoardCycle[];
  onEditTask?: (id: string) => void;
  colLabel: ColLabelFn;
}

export function TimelineView({
  tasks,
  projects,
  cycles,
  onEditTask,
  colLabel,
}: TimelineViewProps) {
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const win = useMemo(() => windowOf(cycles), [cycles]);
  const { groups, scheduled, unscheduled } = useMemo(
    () => groupTasks(tasks, projects),
    [tasks, projects],
  );
  const day = useContext(BoardDay) ?? localDateKey(new Date());
  const today = parseLocalDate(day).getTime();
  const axis = useMemo(
    () => win && timelineAxis(win, cycles, today),
    [win, cycles, today],
  );

  if (!win || !axis || !scheduled) {
    return (
      <div
        className="flex h-full items-center justify-center text-base text-mute"
        data-testid="tl-empty"
      >
        No scheduled tasks
      </div>
    );
  }

  // pct() measures the distance between the first and last day. Leave a
  // final cell after 100% so that the end date is visible, even when today.
  const { ticks, bands, step, interval, now } = axis;
  const metrics = {
    "--last-tick": `${(100 * interval) / (100 + interval)}%`,
    "--tick": `${interval}%`,
    minWidth: `max(910px, calc(var(--names) + ${(1 + 100 / interval) * 44}px))`,
  } as CSSProperties;
  return (
    <div
      className="@container h-full overflow-auto px-5 pb-6 text-[14px] font-medium tabular-nums"
      data-testid="tl-root"
    >
      <div
        className="[--names:clamp(260px,33cqw,440px)] [--row:38px] [--axis:94px] [@media(max-height:820px)]:[--row:34px] [@media(max-height:820px)]:[--axis:86px] @max-[520px]:[--names:44cqw]"
        style={metrics}
      >
        <div
          className={cn(
            ROW_GRID,
            "sticky top-0 z-10 h-[var(--axis)] border-b border-keyline bg-ground",
          )}
        >
          <div className="sticky left-0 z-10 flex flex-col justify-center bg-ground pr-3">
            <span className="sr-only">Project / task</span>
            <strong className="text-[26px] leading-[1.12] font-black tracking-[-0.035em] @max-[520px]:text-[16px]">
              {monthYear.formatRange(win.start, win.end)}
            </strong>
            <div className="mt-1.5 text-[13px] text-mute @max-[520px]:text-xs">
              {scheduled} scheduled
              {unscheduled > 0 && (
                <span data-testid="tl-foot" title="In Backlog or Inbox">
                  {` · ${unscheduled} without a due date`}
                  <span className="sr-only"> In Backlog or Inbox</span>
                </span>
              )}
            </div>
          </div>
          <div className="relative mr-[var(--last-tick)]">
            {bands.map(({ cycle, left, width, when }) => (
              <div
                key={cycle.id}
                className={cn(
                  "absolute top-0 flex h-[43%] items-center justify-between gap-2 overflow-hidden border-b border-l border-keyline bg-ground px-3 text-[13px] whitespace-nowrap",
                  cycle.state === "ACTIVE" && "border-b-[3px] pt-0.5",
                )}
                style={{ left: `${left}%`, width: `${width}%` }}
                title={`${cycle.label} · ${cycle.code} · ${when} · ${cycleStateLabel(cycle.state)}`}
                data-testid={`tl-band-${cycle.code}`}
              >
                <strong className="truncate text-[16px] font-extrabold tracking-[-0.02em]">
                  {cycle.label}
                </strong>
                <span>
                  <span className="sr-only">
                    {cycle.code} · {when} ·{" "}
                  </span>
                  {cycleStateLabel(cycle.state)}
                </span>
              </div>
            ))}
            {ticks.map(({ date, left }) => {
              const current = left === now;
              return (
                <time
                  key={date.getTime()}
                  dateTime={localDateKey(date)}
                  aria-current={current ? "date" : undefined}
                  data-testid={current ? "tl-today" : undefined}
                  title={localDateKey(date)}
                  className={cn(
                    "absolute top-[43%] bottom-0 grid w-[var(--tick)] content-center justify-items-center gap-0.5 border-l text-[12px] leading-[1.15]",
                    current
                      ? "border-ink bg-ink font-bold text-ground"
                      : "border-rule text-mute",
                  )}
                  style={{ left: `${left}%` }}
                >
                  {current
                    ? "Today"
                    : (step > 1 ? month : weekday).format(date)}
                  <strong
                    className={cn(
                      "text-[17px] font-extrabold",
                      !current && "text-ink",
                    )}
                  >
                    {date.getDate()}
                  </strong>
                </time>
              );
            })}
          </div>
        </div>

        <div className="relative">
          {/* One shared set of guides, not cycles × tasks DOM nodes. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 left-[var(--names)]"
          >
            <div className="relative mr-[var(--last-tick)] h-full">
              {ticks.map(({ left }) => (
                <span
                  key={left}
                  className={cn(
                    "absolute inset-y-0 border-l",
                    left === now
                      ? "w-[var(--tick)] border-r border-keyline"
                      : "border-grid",
                  )}
                  style={{ left: `${left}%` }}
                />
              ))}
              {bands.map(({ cycle, left }) => (
                <span
                  key={cycle.id}
                  className="absolute inset-y-0 border-l border-keyline"
                  style={{ left: `${left}%` }}
                />
              ))}
            </div>
          </div>
          {groups.map(({ scope, items }) => {
            const key = scope?.key ?? "UNFILED";
            const label = scope ? scopeLabel(scope) : "No project";
            return (
              <section
                key={key}
                className="border-b border-keyline"
                data-testid={`tl-grp-${key}`}
              >
                <h2 className="sticky left-0 z-[1] m-0 flex h-[var(--row)] w-[var(--names)] items-center gap-2.5 bg-ground pr-3 text-[17px] font-black tracking-[-0.025em]">
                  {scope?.health && scope.health !== "NONE" && (
                    <span title={`Project health: ${scope.health}`}>
                      <HealthDot health={scope.health} />
                      <span className="sr-only">
                        Project health: {scope.health}
                      </span>
                    </span>
                  )}
                  <span className="truncate" title={label}>
                    {label}
                  </span>
                  <span className="shrink-0 text-[13px] font-semibold tracking-[-0.01em] text-mute">
                    {items.length}
                    <span className="sr-only"> scheduled</span>
                  </span>
                </h2>
                {items.map((item) => (
                  <div
                    key={item.task.id}
                    className={cn(
                      ROW_GRID,
                      "group relative h-[var(--row)] border-t border-grid",
                    )}
                    data-testid={`tl-row-${item.task.id}`}
                  >
                    <div className="sticky left-0 z-[1] grid grid-cols-[34px_minmax(0,1fr)] items-center bg-ground pr-4 group-hover:bg-hover group-focus-within:bg-hover">
                      <PriChip pri={item.task.priority} />
                      <span
                        className={cn(
                          "truncate font-bold underline-offset-3 group-hover:underline group-focus-within:underline",
                          isDone(item.task.status) && "text-mute",
                        )}
                        title={`${item.task.code}: ${item.task.title}`}
                      >
                        {item.task.title}
                      </span>
                    </div>
                    <TaskBar
                      item={item}
                      win={win}
                      colLabel={colLabel}
                      onEdit={onEditTask ?? setEditTaskId}
                    />
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
