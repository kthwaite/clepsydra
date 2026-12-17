import { ListPlus, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { type BoardTask, useBoard, useCreateTask } from "#/api/board";
import { formatApiError } from "#/api/error";
import {
  type BoardStatus,
  tasksByStatus,
} from "#/components/mobile/mobile-data";
import { BoardProjects } from "#/components/tasking/BoardProjects";
import {
  COL_LABEL,
  COL_ORDER,
  DEFAULT_STATUS,
  fmtCycleWindow,
  isDone,
  isEpic,
  PriChip,
  StatePip,
  taskStatusLabel,
} from "#/components/tasking/board-constants";
import {
  BoardCalendar,
  TaskDueDate,
  TypeChip,
} from "#/components/tasking/board-presentation";
import { deriveProjectScopes } from "#/components/tasking/board-projects";
import { NewTaskModal } from "#/components/tasking/NewTaskModal";
import { TaskEditPanel } from "#/components/tasking/TaskEditPanel";
import { filterTasks } from "#/components/tasking/TaskingScreen";
import { Button } from "#/components/ui/button";
import { IconButton } from "#/components/ui/icon-button";
import { Select, SelectItem } from "#/components/ui/select";
import { Tab, TabList, TabPanel, Tabs } from "#/components/ui/tabs";
import { useResolveWikilinkTarget } from "#/editor/useResolveWikilinkTarget";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { useBoardStore } from "#/store/board";

function firstStatus(groups: Record<BoardStatus, BoardTask[]>): BoardStatus {
  if (groups.TRIAGE.length > 0) return "TRIAGE";
  return COL_ORDER.find((s) => groups[s].length > 0) ?? DEFAULT_STATUS;
}

function TaskRow({ task }: { task: BoardTask }) {
  const openTab = useOpenTab();
  return (
    <button
      type="button"
      onClick={() => openTab("page", task.path, task.title)}
      className={cn(
        "flex min-h-11 min-w-0 scroll-my-16 flex-col gap-1 border-b border-rule py-3 text-left wrap-anywhere hover:bg-hover active:bg-hover",
        FOCUS_RING_NATIVE,
      )}
    >
      <span className="text-base font-bold leading-snug text-ink">
        {task.title}
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-mute tabular-nums">
        <PriChip pri={task.priority} />
        <span>{task.project || "No project"}</span>
        {task.blocked && <span className="font-bold text-ink">Blocked</span>}
        <span className="ml-auto">
          <TaskDueDate due={task.due} status={task.status} />
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-2 text-xs text-mute tabular-nums">
        {task.code}
        {isEpic(task.task_type) ? (
          <span>
            Epic · {task.child_progress[0]} of {task.child_progress[1]} tasks
            done
          </span>
        ) : (
          <TypeChip type={task.task_type} />
        )}
      </span>
    </button>
  );
}

export function MobileTasking() {
  const { data, isLoading, isError } = useBoard();
  const opFilter = useBoardStore((s) => s.opFilter);
  const setOpFilter = useBoardStore((s) => s.setOpFilter);
  const editTaskId = useBoardStore((s) => s.editTaskId);
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const taskModal = useBoardStore((s) => s.taskModal);
  const openTaskModal = useBoardStore((s) => s.openTaskModal);
  const selectedBoard = useBoard({
    includeRetired: true,
    enabled: editTaskId !== null,
  });
  const openTab = useOpenTab();
  const { resolve } = useResolveWikilinkTarget();
  const create = useCreateTask();
  const [status, setStatus] = useState<BoardStatus | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");

  const tasks = data?.tasks ?? [];
  const editTask =
    tasks.find((task) => task.id === editTaskId) ??
    selectedBoard.data?.tasks.find((task) => task.id === editTaskId);
  const scopes = useMemo(
    () => deriveProjectScopes(data?.operations ?? [], data?.tasks ?? []),
    [data],
  );
  const scoped = filterTasks(tasks, opFilter);
  const groups = tasksByStatus(scoped);
  const selected = status ?? firstStatus(groups);
  const scope = scopes.find((p) => p.key === opFilter) ?? null;
  const title =
    opFilter === "UNFILED"
      ? "No project"
      : scope
        ? scope.name || scope.code
        : "All projects";

  // Self-heal a stale saved project, as the desktop board does.
  useEffect(() => {
    if (!data || opFilter === "ALL" || opFilter === "UNFILED") return;
    if (!scopes.some((p) => p.key === opFilter)) setOpFilter("ALL");
  }, [data, scopes, opFilter, setOpFilter]);

  const cycle = data?.cycles.find((c) => c.state === "ACTIVE");
  const cycleTasks = cycle
    ? scoped.filter((t) => !isEpic(t.task_type) && t.cycle === cycle.code)
    : [];
  const cycleDone = cycleTasks.filter((t) => isDone(t.status)).length;

  const cancelDraft = () => {
    setAdding(false);
    setDraft("");
  };

  const submit = () => {
    const title = draft.trim();
    if (!title || create.isPending) return;
    create.mutate(
      { title, status: selected, project: scope?.slug ?? null },
      { onSuccess: () => setDraft("") },
    );
  };

  return (
    <div className="flex min-h-full min-w-0 flex-col pr-[max(16px,env(safe-area-inset-right))] pl-[max(16px,env(safe-area-inset-left))] text-ink">
      <div className="flex min-w-0 flex-col gap-3 pt-5">
        <h1 className="text-[34px] font-black leading-[1.1] tracking-[-0.04em] wrap-anywhere">
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_button]:px-2">
          <Select
            aria-label="Project"
            selectedKey={opFilter}
            onSelectionChange={(key) => {
              if (key !== null) setOpFilter(String(key));
              setStatus(null);
            }}
            className="min-w-32 flex-1"
          >
            <SelectItem id="ALL" className="min-h-11">
              All projects
            </SelectItem>
            <SelectItem id="UNFILED" className="min-h-11">
              No project
            </SelectItem>
            {scopes.map((p) => (
              <SelectItem key={p.key} id={p.key} className="min-h-11">
                {p.name || p.code}
              </SelectItem>
            ))}
          </Select>
          <BoardProjects
            onOpenPage={(path, label) => openTab("page", path, label)}
          />
        </div>
        {cycle && cycleTasks.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-mute tabular-nums">
            <span className="min-w-0 flex-auto wrap-anywhere">
              {`Cycle ${cycle.code} · ${fmtCycleWindow(cycle.start, cycle.end)}`}
            </span>
            <span
              role="progressbar"
              aria-label="Cycle progress"
              aria-valuemin={0}
              aria-valuenow={cycleDone}
              aria-valuemax={cycleTasks.length}
              className="block h-1 w-16 overflow-hidden bg-rule"
            >
              <span
                className="block h-full bg-ink"
                style={{
                  width: `${Math.round((cycleDone / cycleTasks.length) * 100)}%`,
                }}
              />
            </span>
            <span className="tabular-nums">{`${cycleDone}/${cycleTasks.length}`}</span>
          </div>
        )}
      </div>

      {isLoading && (
        <p role="status" className="pt-4 text-base text-mute">
          Loading…
        </p>
      )}
      {isError && (
        <p role="alert" className="pt-4 text-base text-ink">
          Tasks failed to load.
        </p>
      )}

      <Tabs
        selectedKey={selected}
        onSelectionChange={(key) => setStatus(key as BoardStatus)}
        className="mt-2 min-w-0 flex-auto"
      >
        <TabList
          aria-label="Status"
          className="sticky top-0 z-10 flex min-h-[46px] items-stretch gap-4 overflow-x-auto border-b border-keyline bg-ground [scrollbar-width:none]"
        >
          {COL_ORDER.map((s) => (
            <Tab
              key={s}
              id={s}
              className="flex min-h-11 shrink-0 items-center gap-1.5 border-b-[3px] border-transparent pt-[3px] pb-0 whitespace-nowrap tabular-nums data-[selected]:border-ink data-[selected]:font-bold data-[selected]:no-underline data-[focus-visible]:-outline-offset-2"
            >
              <StatePip col={s} />
              {`${COL_LABEL[s]} ${groups[s].length}`}
            </Tab>
          ))}
        </TabList>
        {COL_ORDER.map((s) => (
          <TabPanel key={s} id={s} className="flex min-w-0 flex-col">
            {data && groups[s].length === 0 ? (
              <p className="py-4 text-base text-mute">No tasks here.</p>
            ) : (
              <BoardCalendar>
                {groups[s].map((t) => (
                  <TaskRow key={t.id} task={t} />
                ))}
              </BoardCalendar>
            )}
          </TabPanel>
        ))}
      </Tabs>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-keyline bg-ground py-2">
        {adding ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <input
              // biome-ignore lint/a11y/noAutofocus: revealed on demand by "+ New task"
              autoFocus
              aria-label="New task title"
              enterKeyHint="done"
              placeholder="Task title"
              value={draft}
              readOnly={create.isPending}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                } else if (e.key === "Escape") {
                  cancelDraft();
                }
              }}
              className={cn(
                "h-11 min-w-0 flex-1 border border-keyline bg-ground px-2 text-base text-ink placeholder:text-mute",
                FOCUS_RING_NATIVE,
              )}
            />
            <Button
              variant="primary"
              className="min-h-11 min-w-11 px-3"
              onPress={submit}
              isDisabled={!draft.trim() || create.isPending}
            >
              {create.isPending ? "Adding…" : "Add"}
            </Button>
            <IconButton
              aria-label="Cancel new task"
              className="h-11 w-11"
              onPress={cancelDraft}
            >
              <X />
            </IconButton>
          </div>
        ) : (
          <Button
            aria-label="+ New task"
            variant="primary"
            className="min-h-11 flex-auto px-3"
            onPress={() => setAdding(true)}
          >
            <Plus aria-hidden size={16} />
            New task
          </Button>
        )}
        <Button
          aria-label="New task with details"
          className={
            adding ? "h-11 w-11 shrink-0 p-0" : "min-h-11 flex-auto px-2"
          }
          onPress={() =>
            openTaskModal({
              project: scope?.slug ?? undefined,
              status: selected,
            })
          }
        >
          {adding ? (
            <ListPlus aria-hidden size={18} />
          ) : (
            "New task with details"
          )}
        </Button>
      </div>
      {editTaskId && !editTask && (
        <div
          role={selectedBoard.isError ? "alert" : "status"}
          className="px-5 pt-4 text-sm text-mute"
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
      {editTask && (
        <div className="fixed inset-0 z-50 bg-ground [&_[role=dialog]]:top-[env(safe-area-inset-top)] [&_[role=dialog]]:right-[env(safe-area-inset-right)] [&_[role=dialog]]:bottom-[env(safe-area-inset-bottom)] [&_[role=dialog]]:max-w-[calc(100%-env(safe-area-inset-left)-env(safe-area-inset-right))] [&_input]:text-base [&_textarea]:text-base">
          <TaskEditPanel
            key={editTask.id}
            task={editTask}
            tasks={selectedBoard.data?.tasks ?? tasks}
            projects={
              selectedBoard.data
                ? deriveProjectScopes(
                    selectedBoard.data.operations,
                    selectedBoard.data.tasks,
                  )
                : scopes
            }
            cycles={data?.cycles ?? []}
            colLabel={taskStatusLabel}
            onClose={() => setEditTaskId(null)}
            onOpenPage={(path, label, target) =>
              openTab("page", path, label, target)
            }
            onOpenDossier={(link) => {
              void resolve(link)
                .then((target) => {
                  if (!target) throw new Error("Related page not found.");
                  openTab("page", target.path, target.title);
                })
                .catch((error) =>
                  toast.error(
                    formatApiError(error, "Couldn’t open related page."),
                  ),
                );
            }}
          />
        </div>
      )}
      {taskModal && (
        <NewTaskModal
          projects={scopes}
          cycles={data?.cycles ?? []}
          tasks={selectedBoard.data?.tasks ?? tasks}
          colLabel={taskStatusLabel}
        />
      )}
    </div>
  );
}
