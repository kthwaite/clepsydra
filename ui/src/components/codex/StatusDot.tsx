import { CloudCheck, CloudOff, RefreshCw, Save } from "lucide-react";
import { useSyncState } from "#/components/SyncIndicator";
import { useSaveStatus } from "#/hooks/useSaveStatus";

/** Sync problems outrank saving; saving outranks the calm states. */
export function StatusDot() {
  const sync = useSyncState();
  const { saving } = useSaveStatus();
  const problem = sync.status === "offline" || sync.status === "disconnected";
  const showSaving = !problem && saving;
  const state = problem
    ? sync.status
    : showSaving
      ? "saving"
      : sync.status === "connecting"
        ? "connecting"
        : "synced";
  const word = showSaving ? "Saving…" : sync.word;
  const Icon = problem
    ? CloudOff
    : showSaving
      ? Save
      : state === "connecting"
        ? RefreshCw
        : CloudCheck;

  return (
    <span
      role="status"
      data-state={state}
      title={word}
      className="flex min-h-11 items-center gap-1 pr-2 text-xs font-medium text-mute tabular-nums"
    >
      <Icon aria-hidden size={16} />
      <span className={problem ? "max-w-20 font-bold text-ink" : "sr-only"}>
        {word}
      </span>
    </span>
  );
}
