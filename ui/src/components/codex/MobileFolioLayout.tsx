import { AlignLeft, ChevronLeft } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useReadingProgress } from "#/components/codex/ReadingProgressContext";
import { IconButton } from "#/components/ui/icon-button";
import { BottomSheet } from "#/components/ui/sheet";
import { Tab, TabList, TabPanel, Tabs } from "#/components/ui/tabs";
import { useMobileChrome } from "#/store/mobileChrome";

export interface MobileFolioLayoutProps {
  header: ReactNode;
  document: ReactNode;
  details: ReactNode;
  relationships: ReactNode;
  contents: ReactNode;
  onBack: () => void;
  /** The page's quire; null for a loose page. */
  group: { name: string; color: string } | null;
  /** Save state for the page bar. */
  status: ReactNode;
  /** Pages linking here, for the Linked tab label. */
  linkedCount: number;
}

/** Touch targets for controls rendered inside the page and the sheet. */
const TOUCH =
  "[&_button]:min-h-11 [&_input:not([type=checkbox]):not([type=radio])]:min-h-11 [&_input]:text-base [&_select]:min-h-11 [&_select]:text-base";

const SEGMENT =
  "flex min-h-11 items-center justify-center border-b-[3px] border-transparent px-1 pt-[3px] pb-0 text-center text-sm font-medium tabular-nums data-[selected]:border-ink data-[selected]:font-bold data-[selected]:no-underline data-[focus-visible]:-outline-offset-2";

/** Folio on a phone (spec §9 Q3): a reading bar, the page, a progress
 *  line, and a details sheet with Outline, Properties and Linked. */
export function MobileFolioLayout({
  header,
  document,
  details,
  relationships,
  contents,
  onBack,
  group,
  status,
  linkedCount,
}: MobileFolioLayoutProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const setOwnBar = useMobileChrome((s) => s.setOwnBar);
  // The frame hides its bar only while this page bar is on screen.
  useEffect(() => {
    setOwnBar(true);
    return () => setOwnBar(false);
  }, [setOwnBar]);
  const { progress } = useReadingProgress();
  const read = Math.round(Math.max(0, Math.min(1, progress)) * 100);

  return (
    <div
      className={`flex h-full min-h-0 min-w-0 flex-col bg-ground pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] ${TOUCH}`}
    >
      <nav
        aria-label="Page controls"
        className="cl-mobile-top flex min-h-[calc(46px+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b border-keyline px-1 text-ink"
      >
        <IconButton
          aria-label="Back"
          onPress={onBack}
          className="h-11 w-11 shrink-0 text-ink"
        >
          <ChevronLeft />
        </IconButton>
        {group && (
          <span className="min-w-0 truncate text-[15px] font-bold tracking-[-0.02em]">
            {group.name}
          </span>
        )}
        <span className="min-w-0 flex-1" />
        <span className="min-w-0 shrink-0 text-xs tabular-nums">{status}</span>
        <IconButton
          aria-label="Page details"
          aria-haspopup="dialog"
          aria-expanded={detailsOpen}
          onPress={() => setDetailsOpen(true)}
          className="h-11 w-11 shrink-0 text-ink"
        >
          <AlignLeft />
        </IconButton>
      </nav>

      <main
        aria-label="Page document"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <div className="shrink-0 px-4 pt-3 text-[13px] tabular-nums">
          {header}
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{document}</div>
      </main>

      <div
        role="progressbar"
        aria-label="Reading progress"
        aria-valuenow={read}
        className="h-[3px] shrink-0 overflow-hidden bg-rule"
      >
        <span className="block h-full bg-ink" style={{ width: `${read}%` }} />
      </div>

      <BottomSheet
        isOpen={detailsOpen}
        onOpenChange={setDetailsOpen}
        aria-label="Page details"
        className={`${TOUCH} [&_[role=option]]:min-h-11`}
      >
        <Tabs defaultSelectedKey="outline">
          <TabList
            aria-label="Details"
            className="sticky top-0 z-10 grid grid-cols-3 gap-0 border-b border-keyline bg-raise"
          >
            <Tab id="outline" className={SEGMENT}>
              Outline
            </Tab>
            <Tab id="properties" className={SEGMENT}>
              Properties
            </Tab>
            <Tab id="linked" className={SEGMENT}>
              {`Linked · ${linkedCount}`}
            </Tab>
          </TabList>
          <TabPanel id="outline" className="pt-4">
            {/* An outline row jumps to its heading; the sheet must not keep
                covering it. */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks of the outline's own buttons */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation of those buttons fires click too */}
            <div
              onClick={(e) => {
                if ((e.target as Element).closest("button"))
                  setDetailsOpen(false);
              }}
            >
              {contents}
            </div>
          </TabPanel>
          <TabPanel id="properties" className="pt-4">
            {details}
          </TabPanel>
          <TabPanel id="linked" className="pt-4">
            {relationships}
          </TabPanel>
        </Tabs>
      </BottomSheet>
    </div>
  );
}
