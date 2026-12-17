import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { useStats } from "#/api/index";
import { FooterControlsHost } from "#/components/codex/FooterControls";
import { useReadingProgress } from "#/components/codex/ReadingProgressContext";
import type { CodexView } from "#/components/codex/useCodexView";
import { VIEW_REGISTRY } from "#/components/codex/viewRegistry";
import { SyncIndicator } from "#/components/SyncIndicator";
import { useSaveStatus } from "#/hooks/useSaveStatus";
import { formatRelativeTime } from "#/lib/time";
import { useFooterParts } from "#/store/footerContext";

/** Re-render every 30s so relative times stay honest. Scoped to the leaves
 *  so the shell itself does not re-render on the tick. */
function useTick(ms = 30_000) {
  const [, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

function SaveState() {
  useTick();
  const { saving, savedAt } = useSaveStatus();
  if (saving)
    return (
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent"
        />
        Saving…
      </span>
    );
  if (savedAt === null) return null;
  return (
    <span className="flex items-center gap-1">
      <Check aria-hidden className="h-3 w-3" />
      {`Saved ${formatRelativeTime(new Date(savedAt).toISOString())}`}
    </span>
  );
}

/** Screens that publish footer context. Folio stays mounted behind other
 *  screens, so published parts show only on a screen that owns them. */
const CONTEXT_VIEWS: ReadonlySet<CodexView> = new Set(["folio", "feeds"]);

function Context({ view }: { view: CodexView }) {
  useTick();
  const parts = useFooterParts();
  const { progress } = useReadingProgress();
  const { data: stats } = useStats();
  const all = [
    ...(CONTEXT_VIEWS.has(view) ? parts : []),
    ...(view === "folio"
      ? [`${Math.round(Math.max(0, Math.min(1, progress)) * 100)}% read`]
      : []),
    ...(stats?.last_indexed_at
      ? [`Indexed ${formatRelativeTime(stats.last_indexed_at)}`]
      : []),
  ];
  return <span className="min-w-0 truncate">{all.join(" · ")}</span>;
}

export function ShellFooter({ view }: { view: CodexView }) {
  return (
    <footer className="order-3 col-span-full flex h-[30px] shrink-0 items-center gap-4 border-t border-keyline bg-ground px-4 text-[12px] font-semibold text-mute tabular-nums">
      <span className="shrink-0 font-bold text-ink">
        {VIEW_REGISTRY[view].label}
      </span>
      <FooterControlsHost />
      <span className="flex-1" />
      <Context view={view} />
      <SaveState />
      <SyncIndicator />
    </footer>
  );
}
