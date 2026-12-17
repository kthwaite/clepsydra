import { useNavigate } from "@tanstack/react-router";
import {
  Columns3,
  Files,
  ListChecks,
  type LucideIcon,
  Plus,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { CodexFrameChromeProps } from "#/components/codex/CodexFrame";
import { OpenPagesSheet } from "#/components/codex/OpenPagesSheet";
import { StatusDot } from "#/components/codex/StatusDot";
import { useCodexView } from "#/components/codex/useCodexView";
import {
  goToView,
  MOBILE_BAR,
  type MobileSlot,
  VIEW_REGISTRY,
} from "#/components/codex/viewRegistry";
import { IconButton } from "#/components/ui/icon-button";
import {
  useActivateTabWithFolioHistory,
  useLeaveFolioWorkspace,
} from "#/hooks/useFolioHistoryNavigation";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { useMobileChrome } from "#/store/mobileChrome";
import { useUiStore } from "#/store/ui";
import { useWorkspaceStore } from "#/store/workspace";

const SLOT_ICON: Partial<Record<MobileSlot, LucideIcon>> = {
  atrium: Sun,
  agenda: ListChecks,
  tasking: Columns3,
  search: Search,
  folio: Files,
};

/** The on-screen keyboard can shrink only the visual viewport. Reserve that
 *  space below the bar so the routed scroller and sticky actions shrink too.
 *  Pinch zoom should pan freely rather than reflowing the workspace. */
function reserveKeyboardSpace(nav: HTMLElement | null) {
  const viewport = window.visualViewport;
  if (!viewport || !nav) return;
  const update = () => {
    const inset =
      viewport.scale === 1
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
        : 0;
    nav.style.marginBottom = inset ? `${inset}px` : "";
  };
  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
  };
}

export function MobileCodexFrame({
  bottomSlot,
  forceView,
}: CodexFrameChromeProps) {
  const navigate = useNavigate();
  const openSearch = useUiStore((state) => state.openSearch);
  const isSearchOpen = useUiStore((state) => state.isSearchOpen);
  const openInscribe = useUiStore((state) => state.openInscribe);
  const openSettings = useUiStore((state) => state.openSettings);
  const resolved = useCodexView();
  const view = forceView ?? resolved;
  const openTab = useOpenTab();
  const activateTab = useActivateTabWithFolioHistory();
  const leaveWorkspace = useLeaveFolioWorkspace();
  const pageCount = useWorkspaceStore((s) =>
    s.tabs.reduce((n, tab) => (tab.type === "page" ? n + 1 : n), 0),
  );
  const [pagesOpen, setPagesOpen] = useState(false);
  const ownBar = useMobileChrome((s) => s.ownBar);
  const root = VIEW_REGISTRY[view].navRoot;

  const press = (slot: MobileSlot) => {
    if (slot === "search") openSearch();
    else if (slot === "folio") setPagesOpen(true);
    else goToView(slot, { navigate, openTab, activateTab, leaveWorkspace });
  };

  return (
    <>
      {/* Folio carries its own page bar (MobileFolioLayout). */}
      {!(view === "folio" && ownBar) && (
        <header className="cl-mobile-top order-0 flex min-h-[calc(46px+env(safe-area-inset-top))] min-w-0 shrink-0 items-center gap-1.5 border-b border-keyline bg-ground pr-[max(4px,env(safe-area-inset-right))] pl-[max(16px,env(safe-area-inset-left))] text-ink">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {view === "atrium" ? (
              <>
                <span
                  aria-hidden
                  className="size-[23px] shrink-0 bg-current [mask:url(/favicon.svg)_center/contain_no-repeat]"
                />
                <span className="truncate text-[21px] font-black leading-snug tracking-[-0.04em]">
                  Clepsydra
                </span>
              </>
            ) : (
              <span className="truncate text-sm font-bold">
                {VIEW_REGISTRY[view].label}
              </span>
            )}
          </span>
          <fieldset className="m-0 flex min-w-0 shrink-0 items-center border-0 p-0">
            <legend className="sr-only">Global actions</legend>
            <StatusDot />
            <IconButton
              aria-label="New note"
              onPress={openInscribe}
              className="h-11 w-11 text-ink [&_svg]:size-[18px]"
            >
              <Plus />
            </IconButton>
            <IconButton
              aria-label="Settings"
              onPress={() => openSettings("appearance")}
              className="h-11 w-11 text-ink [&_svg]:size-[18px]"
            >
              <Settings />
            </IconButton>
          </fieldset>
        </header>
      )}

      {bottomSlot
        ? createPortal(
            <nav
              ref={reserveKeyboardSpace}
              aria-label="Mobile roots"
              className="cl-mobile-bottom order-3 grid shrink-0 grid-cols-5 border-t border-keyline bg-ground pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
            >
              {MOBILE_BAR.map((slot) => {
                const Icon = SLOT_ICON[slot] ?? Search;
                const label =
                  slot === "search"
                    ? "Search"
                    : (VIEW_REGISTRY[slot].mobile?.label ?? slot);
                const current = slot !== "search" && root === slot;
                const lit =
                  current ||
                  (slot === "search" && isSearchOpen) ||
                  (slot === "folio" && pagesOpen);
                return (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => press(slot)}
                    aria-current={current ? "page" : undefined}
                    {...slotAria(slot, pageCount, isSearchOpen, pagesOpen)}
                    className={cn(
                      "relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 py-1.5 text-xs leading-4 tracking-[-0.01em] hover:bg-hover active:bg-hover",
                      lit
                        ? "font-extrabold text-ink after:absolute after:inset-x-1/4 after:top-0 after:border-t-[3px]"
                        : "font-medium text-mute",
                      FOCUS_RING_NATIVE,
                      "focus-visible:-outline-offset-2",
                    )}
                  >
                    <span className="relative">
                      <Icon
                        aria-hidden
                        size={19}
                        strokeWidth={lit ? 2.1 : 1.7}
                      />
                      {slot === "folio" && pageCount > 0 && (
                        <span
                          aria-hidden
                          className="absolute -top-0.5 left-3.5 min-w-4 bg-ink px-0.5 text-center text-xs font-bold leading-4 text-ground tabular-nums"
                        >
                          {pageCount > 99 ? "99+" : pageCount}
                        </span>
                      )}
                    </span>
                    {label}
                  </button>
                );
              })}
            </nav>,
            bottomSlot,
          )
        : null}
      <OpenPagesSheet isOpen={pagesOpen} onOpenChange={setPagesOpen} />
    </>
  );
}

function slotAria(
  slot: MobileSlot,
  pageCount: number,
  searchOpen: boolean,
  pagesOpen: boolean,
) {
  if (slot === "search") return { "aria-expanded": searchOpen };
  if (slot === "folio")
    return {
      "aria-haspopup": "dialog" as const,
      "aria-expanded": pagesOpen,
      "aria-label": pageCount
        ? `Folio, ${pageCount} open ${pageCount === 1 ? "page" : "pages"}`
        : "Folio",
    };
  return {};
}
