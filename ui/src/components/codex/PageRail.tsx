import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { formatChord, SHORTCUTS } from "#/lib/shortcuts";
import { FOLIO_LEFT_RAIL, useFolioRails } from "#/store/folioRails";
import { Sheaf } from "./Sheaf";

/** Folio allocates the column and owns its splitter. Elsewhere this rail
 * supplies its intrinsic width to the frame and shares the collapse preference. */
export function PageRail({
  collapsed,
  onToggle,
  children,
  inFolio = false,
}: {
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
  inFolio?: boolean;
}) {
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  const action = collapsed ? "Show" : "Hide";
  return (
    <aside
      aria-label="Open pages"
      className={cn(
        "group/rail relative min-h-0 min-w-0 border-r border-keyline",
        !inFolio && (collapsed ? "w-8" : "w-[clamp(190px,15vw,224px)]"),
      )}
    >
      {!collapsed && children}
      <button
        type="button"
        aria-label={`${action} left sidebar`}
        title={`${action} open pages${inFolio ? ` ${formatChord(SHORTCUTS["folio.toggleLeft"].chord)}` : ""}`}
        onClick={onToggle}
        className={cn(
          "absolute top-[5px] grid size-7 cursor-pointer place-items-center text-mute hover:bg-hover hover:text-ink",
          collapsed
            ? "left-0.5"
            : "right-10 pointer-fine:opacity-0 group-hover/rail:opacity-100 focus-visible:opacity-100",
          FOCUS_RING_NATIVE,
        )}
      >
        <Toggle size={16} aria-hidden />
      </button>
    </aside>
  );
}

export function FramePageRail() {
  const collapsed = useFolioRails((state) =>
    state.isCollapsed(FOLIO_LEFT_RAIL),
  );
  return (
    <PageRail
      collapsed={collapsed}
      onToggle={() =>
        useFolioRails.getState().setCollapsed(FOLIO_LEFT_RAIL, !collapsed)
      }
    >
      <Sheaf activeTabVisible={false} />
    </PageRail>
  );
}
