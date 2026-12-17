import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useFeeds } from "#/api/feeds";
import { ContentsBadge } from "#/components/codex/ContentsBadge";
import type { CodexView } from "#/components/codex/useCodexView";
import {
  contentsGroups,
  enabledNavItems,
  goToView,
  MOBILE_GO_TO,
  VIEW_REGISTRY,
} from "#/components/codex/viewRegistry";
import { useFeatureFlags } from "#/components/FeatureFlagsProvider";
import {
  useActivateTabWithFolioHistory,
  useLeaveFolioWorkspace,
} from "#/hooks/useFolioHistoryNavigation";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

const SHORTCUT = cn(
  "flex min-h-11 items-center justify-center border border-rule px-2 text-sm font-semibold text-ink hover:bg-hover active:bg-hover aria-expanded:bg-ink aria-expanded:text-ground",
  FOCUS_RING_NATIVE,
);

function Eyebrow({ children }: { children: string }) {
  return (
    <h2 className="border-b border-keyline pb-1.5 text-[17px] font-[850] tracking-[-0.035em] text-ink">
      {children}
    </h2>
  );
}

/** Mounted only while Feeds is enabled, so the feeds query never runs
 *  otherwise. */
function FeedsLabel() {
  const unread = useFeeds().data?.counts.unread ?? 0;
  return <>{unread > 0 ? `Feeds · ${unread}` : "Feeds"}</>;
}

/** Shortcuts for the screens outside the bottom bar and Contents for all views. */
export function MobileGoTo({ onGo }: { onGo: () => void }) {
  const features = useFeatureFlags();
  const navigate = useNavigate();
  const openTab = useOpenTab();
  const activateTab = useActivateTabWithFolioHistory();
  const leaveWorkspace = useLeaveFolioWorkspace();
  const [contentsOpen, setContentsOpen] = useState(false);
  const contentsId = useId();

  const go = (view: CodexView) => {
    goToView(view, { navigate, openTab, activateTab, leaveWorkspace });
    onGo();
  };

  return (
    <section className="flex flex-col gap-2 px-3 pt-4 pb-[max(16px,env(safe-area-inset-bottom))]">
      <Eyebrow>Go to</Eyebrow>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {enabledNavItems(MOBILE_GO_TO, features).map((view) => (
          <button
            key={view}
            type="button"
            onClick={() => go(view)}
            className={SHORTCUT}
          >
            {view === "feeds" ? <FeedsLabel /> : VIEW_REGISTRY[view].label}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={contentsOpen}
          aria-controls={contentsOpen ? contentsId : undefined}
          onClick={() => setContentsOpen((open) => !open)}
          className={SHORTCUT}
        >
          Contents…
        </button>
      </div>
      {contentsOpen && (
        <div id={contentsId} className="flex flex-col gap-5 pt-2">
          {contentsGroups(features).map(({ group, views }) => (
            <div key={group} className="flex min-w-0 flex-col">
              <Eyebrow>{group}</Eyebrow>
              {views.map((view) => (
                <button
                  key={view}
                  type="button"
                  onClick={() => go(view)}
                  className={cn(
                    "flex min-h-11 flex-col border-b border-rule py-2 text-left last:border-0 hover:bg-hover active:bg-hover",
                    FOCUS_RING_NATIVE,
                  )}
                >
                  <span className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
                    {VIEW_REGISTRY[view].label}
                    <ContentsBadge view={view} showCore={false} />
                  </span>
                  <span className="text-[13px] text-mute">
                    {VIEW_REGISTRY[view].description}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
