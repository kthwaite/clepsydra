import { useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Component, type ReactNode } from "react";
import { useTasks, useToggleTaskStatus } from "#/api/tasks";
import { priorityLabel } from "#/components/agenda/AgendaItemList";
import { TaskStatusButton } from "#/components/ui/task-status-button";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { isoAddDays, localDateKey, parseLocalDate } from "#/lib/time";
import "./atrium.css";

/** Priority labels arrive in caps ("HIGH"); the Atrium reads sentence case. */
const sentenceCase = (label: string) =>
  label.charAt(0) + label.slice(1).toLowerCase();

const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" });

function dueLabel(due: string | null | undefined, today: string) {
  if (!due) return "No due date";
  if (due < today) return "Overdue";
  if (due === today) return "Today";
  if (due === isoAddDays(today, 1)) return "Tomorrow";
  return weekday.format(parseLocalDate(due));
}

const AGENDA_FILTERS = { status: "todo", sort: "agenda", limit: 8 } as const;
const MAX_ROWS = 8;

interface AgendaTileProps {
  className?: string;
}

interface AgendaFrameProps extends AgendaTileProps {
  children: ReactNode;
  total?: number;
}

function AgendaFrame({ children, className, total }: AgendaFrameProps) {
  const navigate = useNavigate();

  return (
    <section className={className} aria-label="Outstanding agenda">
      <div className="atrium-heading">
        <h2 aria-label="Agenda">
          <button
            type="button"
            onClick={() => navigate({ to: "/agenda" })}
            aria-label="Open the full agenda"
            title={
              total === undefined
                ? "Open agenda"
                : `Open agenda · ${total} outstanding`
            }
            className="hover:underline"
          >
            Agenda
          </button>
        </h2>
        {total !== undefined && (
          <span className={total > MAX_ROWS ? undefined : "sr-only"}>
            {total} outstanding
          </span>
        )}
        <button
          type="button"
          onClick={() => navigate({ to: "/tasking" })}
          className="inline-flex shrink-0 items-center gap-[7px] font-bold hover:underline"
        >
          Task board <ArrowRight aria-hidden size={17} strokeWidth={1.5} />
        </button>
      </div>
      {children}
    </section>
  );
}

interface AgendaErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

class AgendaErrorBoundary extends Component<
  AgendaErrorBoundaryProps,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function AgendaTileContent({ className }: AgendaTileProps) {
  const query = useTasks(AGENDA_FILTERS);
  const toggle = useToggleTaskStatus();
  const openTab = useOpenTab();

  if (query.isLoading) {
    return (
      <AgendaFrame className={className}>
        <p role="status" className="m-0 py-2 text-[14px] text-mute">
          Loading agenda…
        </p>
      </AgendaFrame>
    );
  }

  if (query.isError) {
    return (
      <AgendaFrame className={className}>
        <p role="alert" className="m-0 py-2 text-[14px] text-hot">
          Agenda unavailable.
        </p>
      </AgendaFrame>
    );
  }

  const tasks = query.data?.tasks.slice(0, MAX_ROWS) ?? [];
  const total = query.data?.total ?? 0;
  const today = localDateKey(new Date());

  return (
    <AgendaFrame className={className} total={total}>
      {tasks.length === 0 ? (
        <p className="m-0 py-2 text-[14px] text-mute">No outstanding tasks.</p>
      ) : (
        <ul className="atrium-agenda pl-0">
          {tasks.map((task, i) => {
            const due = task.properties.due;
            const priority = task.properties.priority;
            const groupStart = i === 0 || tasks[i - 1].properties.due !== due;
            const source = task.page_title ?? task.page_path;
            const parent = task.parent_content;

            return (
              <li key={`${task.page_path}:${task.span_start}`}>
                {groupStart && (
                  <h3>
                    <span>{dueLabel(due, today)}</span>
                    {due && (
                      <time dateTime={due} title={due}>
                        {shortDate.format(parseLocalDate(due))}
                      </time>
                    )}
                  </h3>
                )}
                <div className="flex min-h-[var(--row)] items-center gap-[11px] border-b border-rule hover:bg-hover">
                  <TaskStatusButton
                    className="mt-0 size-[15px] bg-transparent focus-visible:outline-offset-[-4px]"
                    accessibleLabel={`Mark Todo done: ${task.content} (${source})`}
                    status={task.status}
                    onToggle={() =>
                      toggle.mutate({
                        pagePath: task.page_path,
                        spanStart: task.span_start,
                        status: "done",
                        expectedStatus: task.status,
                        expectedContent: task.content,
                      })
                    }
                    isDisabled={toggle.isPending}
                  />
                  <button
                    type="button"
                    aria-label={`Open ${source}`}
                    aria-description={
                      parent ? `${parent}: ${task.content}` : task.content
                    }
                    title={`${task.content} · ${source}`}
                    onClick={() => openTab("page", task.page_path, source)}
                    className={cn(
                      "min-w-0 flex-1 cursor-pointer py-1 text-left text-[15.5px] font-[600] hover:underline",
                      parent && "pl-2.5",
                    )}
                  >
                    {parent && (
                      <span
                        data-testid="agenda-row-parent"
                        title={parent}
                        className="block truncate text-[12.5px] text-mute"
                      >
                        {parent}
                      </span>
                    )}
                    <span className="block truncate">{task.content}</span>
                    <span className="sr-only">{source}</span>
                  </button>
                  {priority && (
                    <span className="text-[13px] text-mute">
                      {sentenceCase(priorityLabel(priority))}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </AgendaFrame>
  );
}

export function AgendaTile({ className }: AgendaTileProps) {
  return (
    <AgendaErrorBoundary
      fallback={
        <AgendaFrame className={className}>
          <p role="alert" className="m-0 py-2 text-[14px] text-hot">
            Agenda unavailable.
          </p>
        </AgendaFrame>
      }
    >
      <AgendaTileContent className={className} />
    </AgendaErrorBoundary>
  );
}
