import { useNavigate } from "@tanstack/react-router";
import { Library, Search, Settings } from "lucide-react";
import { lazy, Suspense, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { CodexFrameChromeProps } from "#/components/codex/CodexFrame";
import { ContentsMenu } from "#/components/codex/ContentsMenu";
import { FramePageRail } from "#/components/codex/PageRail";
import { ShellFooter } from "#/components/codex/ShellFooter";
import { type CodexView, useCodexView } from "#/components/codex/useCodexView";
import {
  CORE_NAV,
  goToView,
  VIEW_REGISTRY,
} from "#/components/codex/viewRegistry";
import { ThemeToggle } from "#/components/ThemeToggle";
import { IconButton } from "#/components/ui/icon-button";
import {
  useActivateTabWithFolioHistory,
  useLeaveFolioWorkspace,
} from "#/hooks/useFolioHistoryNavigation";
import { useOpenTab } from "#/hooks/useOpenTab";
import { cn } from "#/lib/cn";
import { formatChord, SHORTCUTS } from "#/lib/shortcuts";
import { useUiStore } from "#/store/ui";
import { useViewHistory } from "#/store/viewHistory";

const TabGrid = lazy(() =>
  import("#/components/codex/TabGrid").then((module) => ({
    default: module.TabGrid,
  })),
);

export function DesktopCodexFrame({
  bottomSlot,
  forceView,
}: CodexFrameChromeProps) {
  const navigate = useNavigate();
  const openSettings = useUiStore((s) => s.openSettings);
  const openSearch = useUiStore((s) => s.openSearch);
  const contentsOpen = useUiStore((s) => s.isContentsOpen);
  const tabGridOpen = useUiStore((s) => s.isTabGridOpen);
  const setTabGridOpen = useUiStore((s) => s.setTabGridOpen);
  const openSavedQuires = useUiStore((s) => s.openSavedQuires);
  const openTab = useOpenTab();
  const activateTab = useActivateTabWithFolioHistory();
  const leaveWorkspace = useLeaveFolioWorkspace();
  const record = useViewHistory((s) => s.record);
  const headerRef = useRef<HTMLElement>(null);

  const resolved = useCodexView();
  const view = forceView ?? resolved;
  const descriptor = VIEW_REGISTRY[view];
  const home = descriptor.navRoot === "atrium";
  const go = (target: CodexView) =>
    goToView(target, { navigate, openTab, activateTab, leaveWorkspace });

  useEffect(() => record(view), [record, view]);

  return (
    <>
      <header
        ref={headerRef}
        className="order-0 col-span-full flex h-[46px] min-w-0 shrink-0 items-center gap-1 border-b border-keyline px-3 font-[650]"
      >
        <button
          type="button"
          onClick={() => go("atrium")}
          aria-label="Clepsydra — Atrium (home)"
          aria-current={home ? "page" : undefined}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 pl-1 text-[21px] font-black leading-none tracking-[-0.04em] text-ink lg:w-[calc(clamp(190px,15vw,224px)-12px)] max-lg:mr-6"
        >
          <span
            aria-hidden
            className="size-[23px] bg-current [mask:url(/favicon.svg)_center/contain_no-repeat]"
          />
          Clepsydra
        </button>

        <nav
          aria-label="Primary navigation"
          className="flex h-full shrink-0 items-center gap-4 lg:gap-6 lg:pl-3"
        >
          {CORE_NAV.map((key) => {
            const active = descriptor.navRoot === key;
            return (
              <button
                key={key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => go(key)}
                className={cn(
                  "relative flex h-full shrink-0 cursor-pointer items-center text-sm focus-visible:outline-2 focus-visible:-outline-offset-2",
                  active
                    ? "text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:bg-ink"
                    : "text-mute hover:text-ink",
                )}
              >
                {VIEW_REGISTRY[key].label}
              </button>
            );
          })}
          <ContentsMenu view={view} onGo={go} anchorRef={headerRef} />
        </nav>

        <div className="flex-1" />
        <button
          type="button"
          aria-label="Search"
          className="mr-1 flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-rule px-1 text-[13px] text-mute hover:border-ink hover:text-ink focus-visible:outline-2 sm:max-lg:w-auto lg:w-[156px]"
          onClick={openSearch}
        >
          <Search aria-hidden size={15} />
          <span className="max-lg:sr-only">Search</span>
          <kbd className="ml-auto text-[12px] tabular-nums max-lg:hidden">
            {formatChord(SHORTCUTS["palette.toggle"].chord)}
          </kbd>
        </button>
        <IconButton
          aria-label="Saved quires"
          className="size-8 text-ink"
          onPress={() => openSavedQuires({ kind: "picker" })}
        >
          <Library aria-hidden />
        </IconButton>

        <ThemeToggle className="flex size-8 shrink-0 cursor-pointer items-center justify-center text-ink hover:bg-hover focus-visible:outline-2" />
        <IconButton
          className="size-8 text-ink"
          onPress={() => openSettings()}
          aria-label="Settings"
        >
          <Settings aria-hidden />
        </IconButton>
      </header>

      {contentsOpen && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 bottom-0 top-[46px] z-40 bg-scrim"
        />
      )}

      {descriptor.showsSheaf && view !== "folio" && <FramePageRail />}
      {tabGridOpen && (
        <Suspense fallback={null}>
          <TabGrid onClose={() => setTabGridOpen(false)} />
        </Suspense>
      )}

      {bottomSlot
        ? createPortal(<ShellFooter view={view} />, bottomSlot)
        : null}
    </>
  );
}
