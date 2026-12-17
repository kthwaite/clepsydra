import type { ReactNode } from "react";
import { useSyncConflicts } from "#/api/index";
import type { CodexView } from "#/components/codex/useCodexView";
import { isCoreView } from "#/components/codex/viewRegistry";
import { cn } from "#/lib/cn";

function Badge({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return (
    <span
      className={cn(
        "px-1.5 text-[11.5px] tabular-nums",
        warn ? "bg-warn/12 text-warn" : "bg-accent-tint text-accent",
      )}
    >
      {children}
    </span>
  );
}

function ConflictsBadge() {
  const total = useSyncConflicts().data?.total ?? 0;
  return total > 0 ? <Badge warn>{total}</Badge> : null;
}

export function ContentsBadge({
  view,
  showCore = true,
}: {
  view: CodexView;
  showCore?: boolean;
}) {
  if (showCore && isCoreView(view)) return <Badge>core</Badge>;
  if (view === "conflicts") return <ConflictsBadge />;
  return null;
}
