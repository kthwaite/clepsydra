import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import type { BoardTask } from "#/api/board";
import { cn } from "#/lib/cn";
import { formatDayMonth, localDateKey } from "#/lib/time";
import { isDone, isEpic } from "./board-constants";

export const BoardDay = createContext<string | null>(null);

/** One local midnight rollover for the board, not a timer per task. */
export function BoardCalendar({ children }: { children: ReactNode }) {
  const [today, setToday] = useState(() => localDateKey(new Date()));
  useEffect(() => {
    let timeout: number;
    function refresh() {
      const now = new Date();
      setToday(localDateKey(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timeout = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    return () => clearTimeout(timeout);
  }, []);
  return <BoardDay.Provider value={today}>{children}</BoardDay.Provider>;
}

export function TaskDueDate({
  due,
  status,
}: Pick<BoardTask, "due" | "status">) {
  const boardDay = useContext(BoardDay);
  if (!due) return null;
  const today = boardDay ?? localDateKey(new Date());
  const late = !isDone(status) && due < today;
  return (
    <time
      dateTime={due}
      title={`Due ${due}`}
      className={cn(
        "whitespace-nowrap tabular-nums",
        late && "font-extrabold text-ink underline underline-offset-[3px]",
      )}
    >
      {late ? "Overdue · " : <span className="sr-only">Due </span>}
      {due === today ? "Today" : formatDayMonth(due)}
    </time>
  );
}

export interface ChecklistBarProps {
  percent: number;
  isComplete: boolean;
  className?: string;
  indicatorTestId?: string;
}

export function ChecklistBar({
  percent,
  isComplete,
  className,
  indicatorTestId,
}: ChecklistBarProps) {
  return (
    <span className={cn("block overflow-hidden bg-rule", className)}>
      <i
        className="block h-full"
        style={{
          width: `${percent}%`,
          background: isComplete ? "var(--accent)" : "var(--mute)",
        }}
        data-testid={indicatorTestId}
      />
    </span>
  );
}

export function TypeChip({ type }: { type?: string | null }) {
  if (!type) return null;
  return (
    <span
      className="inline-block max-w-full truncate text-xs font-semibold"
      style={{ color: type === "FIX" ? "var(--hot)" : "var(--mute)" }}
    >
      {isEpic(type) ? "EPIC" : type}
    </span>
  );
}
