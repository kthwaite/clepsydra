/**
 * CycleStrip — the cycle picker at the top of the Cycle view.
 *
 * When the scope rail is collapsed, one tab per cycle, then
 * Backlog with its unassigned-task count, then a "New cycle" button outside
 * the tablist. Selecting a tab writes `cycleSel` — the same store key the
 * ScopeRail uses — so the rail and the strip always agree.
 *
 * Keyboard: React Aria tabs. Arrow keys move focus; Enter or Space selects
 * (manual activation, so arrowing past a cycle does not load it).
 */

import { Tab, TabList, Tabs } from "react-aria-components";
import type { BoardCycle } from "#/api/board";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";
import { useBoardStore } from "#/store/board";
import { cycleStateLabel } from "./board-constants";

/** The `cycleSel` value for the Backlog pseudo-cycle. */
const BACKLOG_KEY = "BACKLOG";

const TAB = cn(
  "flex min-h-9 cursor-pointer items-center gap-2 border-b-[3px] border-transparent text-mute",
  "data-[hovered]:text-ink data-[selected]:border-ink data-[selected]:font-extrabold data-[selected]:text-ink",
  FOCUS_RING,
);

interface CycleStripProps {
  cycles: BoardCycle[];
  /** Code of the resolved cycle ("BACKLOG" for the pseudo-cycle). */
  selectedCode: string;
  /** Tasks with no cycle, counted over the same slice the view shows. */
  backlogCount: number;
}

export function CycleStrip({
  cycles,
  selectedCode,
  backlogCount,
}: CycleStripProps) {
  const setCycleSel = useBoardStore((s) => s.setCycleSel);
  const openCycleModal = useBoardStore((s) => s.openCycleModal);

  return (
    <div className="flex flex-wrap items-center gap-x-5 border-b border-rule text-[13px] font-[620]">
      <Tabs
        selectedKey={selectedCode}
        onSelectionChange={(key) => setCycleSel(String(key))}
        keyboardActivation="manual"
      >
        <TabList aria-label="Cycles" className="flex flex-wrap gap-x-5">
          {cycles.map((c) => (
            <Tab key={c.code} id={c.code} className={TAB}>
              {c.code}
              <span className="font-medium text-mute">
                {cycleStateLabel(c.state)}
              </span>
            </Tab>
          ))}
          <Tab id={BACKLOG_KEY} className={TAB}>
            Backlog
            <span className="font-normal tabular-nums text-mute">
              {backlogCount}
            </span>
          </Tab>
        </TabList>
      </Tabs>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto"
        onPress={() => openCycleModal({ kind: "new" })}
      >
        New cycle
      </Button>
    </div>
  );
}
