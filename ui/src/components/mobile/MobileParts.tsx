import type { ReactNode } from "react";
import type { AgendaItem } from "#/api/tasks";
import { useToggleTaskStatus } from "#/api/tasks";
import { TodoAssignee } from "#/components/agenda/TodoAssignee";
import { Tick } from "#/components/codex/Tick";
import {
  agendaItemPath,
  agendaItemTitle,
} from "#/components/mobile/mobile-data";
import {
  PRI_LABEL,
  taskStatusLabel,
} from "#/components/tasking/board-constants";
import { Checkbox } from "#/components/ui/checkbox";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

/** A ruled section heading, optionally paired with a count or action. */
export function Eyebrow({
  label,
  tick,
  tone = "text-ink",
  count,
  action,
}: {
  label: string;
  /** Tick fill class. */
  tick?: string;
  /** Label colour class. */
  tone?: string;
  count?: number;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-9 items-center gap-2 border-b border-keyline">
      {tick && <Tick className={tick} />}
      <h2
        className={cn(
          "text-[21px] font-[850] leading-tight tracking-[-0.035em]",
          tone,
        )}
      >
        {label}
      </h2>
      {count !== undefined && (
        <span className="text-[13px] font-medium text-mute tabular-nums">
          {count}
        </span>
      )}
      <span className="flex-1" />
      {action}
    </div>
  );
}

/** "Open →"-style link beside an eyebrow. */
export function EyebrowAction({
  label,
  children,
  onPress,
}: {
  label: string;
  children: ReactNode;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onPress}
      className={cn(
        "min-h-11 min-w-11 shrink-0 text-sm font-bold text-ink hover:underline active:bg-hover",
        FOCUS_RING_NATIVE,
      )}
    >
      {children}
    </button>
  );
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "2026-09-22" → "22 Sep" (fixed names: ICU writes "Sept" for en-GB). */
function shortDate(dateKey: string): string {
  const [, m, d] = dateKey.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

function dueOf(item: AgendaItem): string | undefined {
  return item.kind === "task" ? item.due : item.properties.due;
}

/** The line under an agenda row: overdue date, or the item's source. */
function agendaMeta(
  item: AgendaItem,
  today: string,
  withDate = false,
): { text: string; overdue: boolean } {
  const due = dueOf(item);
  if (due && due < today)
    return { text: `Overdue · ${shortDate(due)}`, overdue: true };
  const source =
    item.kind === "task"
      ? [
          item.code,
          taskStatusLabel(item.status),
          PRI_LABEL[item.priority] ?? item.priority,
        ].join(" · ")
      : (item.page_title ?? item.page_path);
  const date = withDate && due && due !== today ? `${shortDate(due)} · ` : "";
  return { text: `${date}${source}`, overdue: false };
}

/** One agenda row: todos check off in place; tasks open their page (their
 *  status is set on the task, not with a checkbox). */
export function AgendaRow({
  item,
  today,
  withDate = false,
}: {
  item: AgendaItem;
  today: string;
  withDate?: boolean;
}) {
  const toggle = useToggleTaskStatus();
  const openTab = useOpenTab();
  const meta = agendaMeta(item, today, withDate);
  const metaLine = (
    <span
      className={cn(
        "block max-w-full truncate text-[13px] leading-5 tabular-nums",
        meta.overdue
          ? "font-bold text-ink underline underline-offset-2"
          : "text-mute",
      )}
    >
      {meta.text}
    </span>
  );

  if (item.kind === "task") {
    return (
      <button
        type="button"
        onClick={() => openTab("page", item.path, item.title)}
        className={cn(
          "flex min-h-11 min-w-0 flex-col border-b border-rule py-2 text-left wrap-anywhere last:border-0 hover:bg-hover active:bg-hover",
          FOCUS_RING_NATIVE,
        )}
      >
        <span className="text-base font-semibold leading-snug text-ink">
          {item.title}
        </span>
        {metaLine}
      </button>
    );
  }

  return (
    <div className="flex min-w-0 flex-col border-b border-rule pb-2 last:border-0">
      <Checkbox
        isSelected={toggle.isPending || toggle.isSuccess}
        isDisabled={toggle.isPending || toggle.isSuccess}
        onChange={(checked) => {
          if (!checked) return;
          toggle.mutate({
            pagePath: agendaItemPath(item),
            spanStart: item.span_start,
            status: "done",
            expectedStatus: item.status,
            expectedContent: item.content,
          });
        }}
        className="[&_[data-slot=checkbox-box]]:size-[18px] [&_label]:min-h-11 [&_label]:py-2 [&_label]:active:bg-hover"
      >
        <span className="text-base font-semibold leading-snug wrap-anywhere">
          {agendaItemTitle(item)}
        </span>
      </Checkbox>
      <span className="pointer-events-none -mt-2 pl-[26px]">{metaLine}</span>
      {item.properties.assignee && (
        <span className="pl-[26px]">
          <TodoAssignee value={item.properties.assignee} />
        </span>
      )}
    </div>
  );
}
