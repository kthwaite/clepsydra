import { useOnlineStatus } from "#/hooks/useOnlineStatus";
import { CloudCheck, CloudOff, RefreshCw } from "lucide-react";
import {
  type ConnectionStatus,
  useConnectionStore,
} from "#/offline/connectionStore";
import { useOfflineStore } from "#/offline/offlineStore";

type IndicatorStatus = ConnectionStatus | "offline";

const DOT: Record<IndicatorStatus, string> = {
  connecting: "bg-faint animate-pulse",
  connected: "bg-accent",
  disconnected: "bg-hot",
  offline: "bg-faint",
};

export function offlineLabel(lastFullSync: string | null): string {
  if (!lastFullSync) return "Offline — no offline copy";
  const time = new Date(lastFullSync).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `Offline — vault as of ${time}`;
}

function wordFor(status: IndicatorStatus, lastFullSync: string | null) {
  switch (status) {
    case "connecting":
      return "Connecting…";
    case "connected":
      return "Synced";
    case "disconnected":
      return "Disconnected";
    case "offline":
      if (!lastFullSync) return "Offline";
      return `Offline since ${new Date(lastFullSync).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
  }
}

/** Sync state shared by the footer indicator and the mobile status dot. */
export function useSyncState() {
  const sse = useConnectionStore((s) => s.status);
  const online = useOnlineStatus();
  const lastFullSync = useOfflineStore((s) => s.lastFullSync);
  const status: IndicatorStatus = online ? sse : "offline";
  return {
    status,
    word: wordFor(status, lastFullSync),
    title: status === "offline" ? offlineLabel(lastFullSync) : undefined,
    dot: DOT[status],
  };
}

export function SyncIndicator() {
  const { word, title, status } = useSyncState();
  const Icon =
    status === "connected"
      ? CloudCheck
      : status === "connecting"
        ? RefreshCw
        : CloudOff;

  return (
    <span className="flex shrink-0 items-center gap-1.5 text-ink" title={title}>
      <Icon aria-hidden size={14} />
      <span>{word}</span>
    </span>
  );
}
