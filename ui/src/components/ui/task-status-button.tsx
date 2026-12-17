import { Check, CircleDot, X } from "lucide-react";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

const STATUS_ICONS: Record<string, typeof CircleDot> = {
  doing: CircleDot,
  done: Check,
  cancelled: X,
};

function nextStatus(current: string): string {
  switch (current) {
    case "todo":
      return "done";
    case "doing":
      return "done";
    case "done":
      return "todo";
    case "cancelled":
      return "todo";
    default:
      return "done";
  }
}

export interface TaskStatusButtonProps {
  status: string;
  onToggle: () => void;
  isDisabled?: boolean;
  className?: string;
  accessibleLabel?: string;
}

export function TaskStatusButton({
  status,
  onToggle,
  isDisabled,
  className,
  accessibleLabel,
}: TaskStatusButtonProps) {
  const Icon = STATUS_ICONS[status];
  const next = nextStatus(status);

  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={isDisabled}
      aria-label={accessibleLabel ?? `Mark Todo ${next}`}
      className={cn(
        "relative mt-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center border border-keyline text-ink after:absolute after:-inset-1.5 hover:border-ink disabled:cursor-not-allowed disabled:opacity-45",
        status === "done" && "border-ink bg-ink text-ground",
        FOCUS_RING_NATIVE,
        className,
      )}
    >
      {Icon && <Icon aria-hidden className="size-3" />}
    </button>
  );
}

export { nextStatus };
