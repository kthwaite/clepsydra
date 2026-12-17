import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { KindIcon } from "#/components/KindIcon";
import { Button } from "#/components/ui/button";
import { IconButton } from "#/components/ui/icon-button";
import { ReorderAnnouncement } from "#/components/ui/reorder-feedback";
import { BottomSheet } from "#/components/ui/sheet";
import { useActivateTabWithFolioHistory } from "#/hooks/useFolioHistoryNavigation";
import { useFolioReorder } from "#/hooks/useFolioReorder";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { resolveKindFromPath } from "#/lib/kind";
import { type Quire, sheafRuns, sheafSegments } from "#/store/quires";
import { useUiStore } from "#/store/ui";
import { type TabDescriptor, useWorkspaceStore } from "#/store/workspace";

interface OpenPagesSheetProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

interface PageMovement {
  moveBy: (tabId: string, delta: -1 | 1) => void;
  firstTabId?: string;
  lastTabId?: string;
  hintId: string;
}

/** Mobile open pages (spec §9 Q3): the Sheaf's groups as a bottom sheet.
 *  Collapsed quires still list their pages; collapse saves desktop space. */
export function OpenPagesSheet({ isOpen, onOpenChange }: OpenPagesSheetProps) {
  const tabs = useWorkspaceStore((s) => s.tabs);
  const quires = useWorkspaceStore((s) => s.quires);
  const closeAllTabs = useWorkspaceStore((s) => s.closeAllTabs);
  const openInscribe = useUiStore((s) => s.openInscribe);
  const openSavedQuires = useUiStore((s) => s.openSavedQuires);
  const pageTabs = tabs.filter((tab) => tab.type === "page");
  const runs = sheafRuns(sheafSegments(pageTabs, quires)).filter((run) =>
    run.kind === "quire" ? run.members.length > 0 : run.tabs.length > 0,
  );
  const [confirming, setConfirming] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const { announcement, moveBy } = useFolioReorder(root);
  const hintId = useId();
  const movement: PageMovement = {
    moveBy,
    firstTabId: pageTabs[0]?.id,
    lastTabId: pageTabs.at(-1)?.id,
    hintId,
  };
  const changeOpen = (open: boolean) => {
    if (!open) setConfirming(false);
    onOpenChange(open);
  };
  const close = () => changeOpen(false);

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={changeOpen}
      aria-label="Open pages"
      className="[&_button]:min-h-11"
    >
      <div ref={root} className="flex min-w-0 flex-col gap-3">
        <ReorderAnnouncement role="status" announcement={announcement} />
        <div className="sticky top-0 z-10 flex min-h-11 flex-wrap items-center gap-2 border-b border-keyline bg-raise">
          <h2 className="flex-1 text-[25px] font-[850] leading-tight tracking-[-0.04em]">
            Open pages
          </h2>
          {pageTabs.length > 0 && !confirming && (
            <Button
              variant="ghost"
              onPress={() => setConfirming(true)}
              className="min-h-11"
            >
              Close all
            </Button>
          )}
        </div>
        <Button
          variant="secondary"
          className="min-h-11 self-start px-3"
          onPress={() => {
            close();
            openSavedQuires({ kind: "picker" });
          }}
        >
          Saved quires…
        </Button>
        {pageTabs.length > 1 && (
          <p id={hintId} className="text-[13px] leading-snug text-mute">
            Move pages with the up and down buttons. Crossing a quire boundary
            joins the destination quire.
          </p>
        )}
        {confirming && (
          <div className="flex flex-col gap-2 border-y border-keyline py-3">
            <p className="text-[15px] text-ink">
              Close every tab and dissolve all quires?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                autoFocus
                variant="secondary"
                onPress={() => setConfirming(false)}
              >
                Keep them
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  closeAllTabs();
                  setConfirming(false);
                }}
              >
                Close all tabs
              </Button>
            </div>
          </div>
        )}
        {pageTabs.length === 0 && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-[15px] text-mute">No open pages.</p>
            <Button
              variant="secondary"
              onPress={() => {
                openInscribe();
                close();
              }}
            >
              New page
            </Button>
          </div>
        )}
        {runs.map((run) =>
          run.kind === "quire" ? (
            <PageGroup
              key={run.quire.id}
              name={run.quire.name}
              quire={run.quire}
              tabs={run.members}
              onPicked={close}
              movement={movement}
            />
          ) : (
            <PageGroup
              key={`loose:${run.tabs[0]?.id}`}
              name="Ungrouped"
              tabs={run.tabs}
              onPicked={close}
              movement={movement}
            />
          ),
        )}
      </div>
    </BottomSheet>
  );
}

function PageGroup({
  name,
  quire,
  tabs,
  onPicked,
  movement,
}: {
  name: string;
  quire?: Quire;
  tabs: TabDescriptor[];
  onPicked: () => void;
  movement: PageMovement;
}) {
  const openSavedQuires = useUiStore((s) => s.openSavedQuires);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a list of page rows, not form controls; a fieldset would add form semantics, so an ARIA group names the quire.
    <div aria-label={name} role="group" className="flex min-w-0 flex-col">
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 border-b border-keyline">
        <h3 className="min-w-0 flex-auto text-[17px] font-[850] tracking-[-0.035em] wrap-anywhere">
          {name}
        </h3>
        {quire && (
          <Button
            variant="ghost"
            className="px-1"
            aria-label={`Save quire ${name}`}
            onPress={() => {
              onPicked();
              openSavedQuires({ kind: "save", quireId: quire.id });
            }}
          >
            Save quire…
          </Button>
        )}
        {quire?.savedId && (
          <Button
            variant="ghost"
            className="px-1"
            aria-label={`Update saved quire ${name}`}
            onPress={() => {
              onPicked();
              openSavedQuires({ kind: "update", quireId: quire.id });
            }}
          >
            Update saved quire
          </Button>
        )}
      </div>
      {tabs.map((tab) => (
        <PageRow
          key={tab.id}
          tab={tab}
          onPicked={onPicked}
          movement={movement}
        />
      ))}
    </div>
  );
}

function PageRow({
  tab,
  onPicked,
  movement,
}: {
  tab: TabDescriptor;
  onPicked: () => void;
  movement: PageMovement;
}) {
  const active = useWorkspaceStore((s) => s.activeTabId === tab.id);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const activate = useActivateTabWithFolioHistory();
  return (
    <div
      className={cn(
        "flex min-h-11 items-center border-b border-rule last:border-0",
        active
          ? "bg-ink text-ground [&_button]:text-ground [&_button]:outline-ground [&_button]:-outline-offset-2 [&_button:hover]:bg-ground/15"
          : "text-ink hover:bg-hover",
      )}
    >
      <button
        type="button"
        data-folio-id={tab.id}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onKeyDown={(event) => {
          if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          movement.moveBy(tab.id, event.key === "ArrowUp" ? -1 : 1);
        }}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          activate(tab.id);
          onPicked();
        }}
        className={cn(
          "flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[15px] leading-snug wrap-anywhere",
          active ? "font-bold" : "font-medium",
          FOCUS_RING_NATIVE,
          "focus-visible:-outline-offset-2",
        )}
      >
        <KindIcon
          kind={resolveKindFromPath(tab.path ?? "")}
          tone="mono"
          size={16}
          className="shrink-0"
        />
        {tab.label}
      </button>
      <IconButton
        aria-label={`Move ${tab.label} up`}
        aria-describedby={
          movement.firstTabId !== movement.lastTabId
            ? movement.hintId
            : undefined
        }
        isDisabled={tab.id === movement.firstTabId}
        onPress={() => movement.moveBy(tab.id, -1)}
        className="h-11 w-11 shrink-0 text-mute"
      >
        <ArrowUp aria-hidden="true" />
      </IconButton>
      <IconButton
        aria-label={`Move ${tab.label} down`}
        aria-describedby={
          movement.firstTabId !== movement.lastTabId
            ? movement.hintId
            : undefined
        }
        isDisabled={tab.id === movement.lastTabId}
        onPress={() => movement.moveBy(tab.id, 1)}
        className="h-11 w-11 shrink-0 text-mute"
      >
        <ArrowDown aria-hidden="true" />
      </IconButton>
      <IconButton
        aria-label={`Close ${tab.label}`}
        onPress={() => closeTab(tab.id)}
        className="h-11 w-11 shrink-0 text-mute"
      >
        <X />
      </IconButton>
    </div>
  );
}
