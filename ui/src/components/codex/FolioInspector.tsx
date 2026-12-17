import { PanelRightClose } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { formatChord, SHORTCUTS } from "#/lib/shortcuts";

const tabs = ["Page", "Links", "Files"] as const;
export type InspectorTab = (typeof tabs)[number];

/** Each panel retains its own scroll position and any pending field edits. */
export function FolioInspector({
  panels,
  selected,
  onSelect,
  onHide,
}: {
  panels: Record<InspectorTab, ReactNode>;
  selected: InspectorTab;
  onSelect: (tab: InspectorTab) => void;
  onHide: () => void;
}) {
  const id = useId();
  const buttons = useRef(new Map<InspectorTab, HTMLButtonElement>());
  return (
    <div className="flex h-full min-w-0 flex-col px-4 text-[14px] tracking-[-0.01em]">
      <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-rule">
        <div
          role="tablist"
          aria-label="Page information"
          className="flex h-full gap-5"
        >
          {tabs.map((tab, index) => (
            <button
              type="button"
              key={tab}
              ref={(button) => {
                if (button) buttons.current.set(tab, button);
                else buttons.current.delete(tab);
              }}
              id={`${id}-${tab}`}
              role="tab"
              aria-selected={selected === tab}
              aria-controls={`${id}-${tab}-panel`}
              tabIndex={selected === tab ? 0 : -1}
              onClick={() => onSelect(tab)}
              onKeyDown={(event) => {
                let next: InspectorTab;
                switch (event.key) {
                  case "Home":
                    next = tabs[0];
                    break;
                  case "End":
                    next = tabs[tabs.length - 1];
                    break;
                  case "ArrowLeft":
                    next = tabs[(index + tabs.length - 1) % tabs.length];
                    break;
                  case "ArrowRight":
                    next = tabs[(index + 1) % tabs.length];
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                onSelect(next);
                buttons.current.get(next)?.focus();
              }}
              className={cn(
                "relative cursor-pointer text-[13.5px] font-[600] text-mute hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                selected === tab &&
                  "font-[820] text-ink after:absolute after:inset-x-0 after:-bottom-px after:border-b-[3px]",
              )}
            >
              {tab}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Hide right sidebar"
          title={`Hide inspector ${formatChord(SHORTCUTS["folio.toggleRight"].chord)}`}
          className={cn(
            "-mr-1.5 grid size-7 cursor-pointer place-items-center text-mute hover:bg-hover hover:text-ink",
            FOCUS_RING_NATIVE,
          )}
          onClick={onHide}
        >
          <PanelRightClose size={16} aria-hidden />
        </button>
      </div>
      {tabs.map((tab) => (
        <div
          key={tab}
          role="tabpanel"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: APG tabs pattern; the panel must scroll by keyboard even with no links.
          tabIndex={0}
          id={`${id}-${tab}-panel`}
          aria-labelledby={`${id}-${tab}`}
          hidden={tab !== selected}
          className="cl-noscroll -mx-4 min-h-0 flex-1 overflow-auto px-4 pt-2 pb-5 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-[-3px]"
        >
          <div className="flex flex-col gap-5">{panels[tab]}</div>
        </div>
      ))}
    </div>
  );
}
