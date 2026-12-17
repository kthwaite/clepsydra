import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import {
  attachClosestEdge,
  extractClosestEdge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { useRouterState } from "@tanstack/react-router";
import { ChevronDown, Grid2X2, Plus, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PageActionsMenu,
  SheafContextMenu,
} from "#/components/codex/SheafContextMenu";
import { TabPreviewCard } from "#/components/codex/TabPreviewCard";
import {
  duplicateTabLabels,
  shouldPreviewTab,
} from "#/components/codex/tab-preview";
import { routeViewFromMatches } from "#/components/codex/useCodexView";
import { ReorderAnnouncement } from "#/components/ui/reorder-feedback";
import { useActivateTabWithFolioHistory } from "#/hooks/useFolioHistoryNavigation";
import { useFolioReorder } from "#/hooks/useFolioReorder";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { type Quire, sheafRuns, sheafSegments } from "#/store/quires";
import { useUiStore } from "#/store/ui";
import {
  type TabDescriptor,
  type TabMoveTarget,
  useWorkspaceStore,
} from "#/store/workspace";

type SheafProps = {
  activeTabId?: string | null;
  /** Off Folio, the active page previews like any other. */
  activeTabVisible?: boolean;
  className?: string;
};

// Cold-open delay; once a card is showing, scrubbing to another tab is instant.
const HOVER_DELAY = 220;

type SheafTabDragData = {
  kind: "sheaf-tab";
  tabId: string;
};

type SheafDropFeedback =
  | { kind: "tab"; tabId: string; edge: "top" | "bottom" }
  | { kind: "quire"; quireId: string }
  | null;

function getSheafTabId(data: Record<string, unknown>): string | null {
  return data.kind === "sheaf-tab" && typeof data.tabId === "string"
    ? data.tabId
    : null;
}

const ROW_SELECTOR = "[data-folio-id], [data-quire-id]";

// Pressable wraps context-menu triggers and consumes keyboard presses. Keep
// plain button activation native; Shift+F10 still reaches the menu.
function keepNativeActivation(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

function navigateRows(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const { key, currentTarget } = event;
  if (
    key !== "ArrowUp" &&
    key !== "ArrowDown" &&
    key !== "Home" &&
    key !== "End"
  )
    return;
  const rows = currentTarget
    .closest("[data-page-list]")
    ?.querySelectorAll<HTMLButtonElement>(ROW_SELECTOR);
  if (!rows) return;
  event.preventDefault();
  event.stopPropagation();
  const index = Array.prototype.indexOf.call(rows, currentTarget);
  if (key === "Home") rows[0].focus();
  else if (key === "End") rows[rows.length - 1].focus();
  else rows[index + (key === "ArrowUp" ? -1 : 1)]?.focus();
}

export function Sheaf({
  activeTabId: activeId,
  activeTabVisible: visible,
  className,
}: SheafProps) {
  const activeTabId = useWorkspaceStore((s) =>
    activeId === undefined ? s.activeTabId : activeId,
  );
  const onWorkspace = useRouterState({
    select: (s) => routeViewFromMatches(s.matches) === "workspace",
  });
  const activeTabVisible = visible ?? onWorkspace;
  const openInscribe = useUiStore((state) => state.openInscribe);
  const setTabGridOpen = useUiStore((state) => state.setTabGridOpen);
  const tabs = useWorkspaceStore((s) => s.tabs);
  const quires = useWorkspaceStore((s) => s.quires);
  const activateTab = useActivateTabWithFolioHistory();
  const toggleQuireCollapse = useWorkspaceStore((s) => s.toggleQuireCollapse);
  const pageTabs = useMemo(
    () => tabs.filter((tab) => tab.type === "page"),
    [tabs],
  );
  const repeated = useMemo(() => duplicateTabLabels(pageTabs), [pageTabs]);
  const runs = useMemo(
    () => sheafRuns(sheafSegments(pageTabs, quires)),
    [pageTabs, quires],
  );

  const [hovered, setHovered] = useState<{ id: string; rect: DOMRect } | null>(
    null,
  );
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dropFeedback, setFeedback] = useState<SheafDropFeedback>(null);
  const setDropFeedback = useCallback((next: SheafDropFeedback) => {
    setFeedback((current) =>
      current?.kind === "tab" &&
      next?.kind === "tab" &&
      current.tabId === next.tabId &&
      current.edge === next.edge
        ? current
        : next,
    );
  }, []);
  const sheafRef = useRef<HTMLDivElement>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const closedIndex = useRef<number | null>(null);
  const { announcement, move, moveBy, cancel } = useFolioReorder(sheafRef);
  const reorderHintId = useId();
  const openTimer = useRef<number | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
  }, []);

  useEffect(() => clearOpenTimer, [clearOpenTimer]);

  const onTabDndStart = useCallback(
    (tabId: string) => {
      clearOpenTimer();
      setHovered(null);
      setDraggedTabId(tabId);
      setFeedback(null);
    },
    [clearOpenTimer],
  );

  const onTabDndEnd = useCallback(() => {
    clearOpenTimer();
    setHovered(null);
    setDraggedTabId(null);
    setFeedback(null);
  }, [clearOpenTimer]);

  const onClose = (id: string) => {
    const { closeTab } = useWorkspaceStore.getState();
    const controls =
      sheafRef.current?.querySelectorAll<HTMLElement>("[data-folio-id]");
    if (controls) {
      closedIndex.current = Array.prototype.findIndex.call(
        controls,
        (tab: HTMLElement) => tab.dataset.folioId === id,
      );
    }
    closeTab(id);
    // A guard may have deferred the close to ask about unsaved changes.
    if (useWorkspaceStore.getState().tabs === tabs) closedIndex.current = null;
  };

  useLayoutEffect(() => {
    const index = closedIndex.current;
    if (index === null) return;
    closedIndex.current = null;
    const controls =
      sheafRef.current?.querySelectorAll<HTMLElement>("[data-folio-id]");
    const next =
      controls?.[index] ?? controls?.[index - 1] ?? createRef.current;
    next?.focus();
  });

  const onTabEnter = (
    id: string,
    path: string | undefined,
    el: HTMLElement,
  ) => {
    if (draggedTabId !== null) return;
    if (!shouldPreviewTab(path, id, activeTabId, activeTabVisible)) return;
    clearOpenTimer();
    const show = () => {
      if (el.isConnected) setHovered({ id, rect: el.getBoundingClientRect() });
    };
    // Instant-scrub: if a card is already open, switch with no re-delay.
    if (hovered) {
      show();
    } else {
      openTimer.current = window.setTimeout(show, HOVER_DELAY);
    }
  };

  const onTabLeave = () => {
    clearOpenTimer();
    setHovered(null);
  };

  const onActivate = (id: string) => {
    clearOpenTimer();
    setHovered(null);
    activateTab(id);
  };

  const hoveredPath = hovered
    ? (pageTabs.find((t) => t.id === hovered.id)?.path ?? null)
    : null;

  useEffect(() => {
    const list = sheafRef.current;
    if (!list) return;
    let frame = 0;
    let speed = 0;
    const stopScroll = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const scroll = () => {
      const before = list.scrollTop;
      list.scrollTop += speed;
      frame = list.scrollTop === before ? 0 : requestAnimationFrame(scroll);
    };
    return combine(
      stopScroll,
      monitorForElements({
        canMonitor: ({ source }) => getSheafTabId(source.data) !== null,
        onDragStart: ({ source }) => {
          const sourceTabId = getSheafTabId(source.data);
          if (sourceTabId) onTabDndStart(sourceTabId);
        },
        onDrag: ({ location }) => {
          const { clientX, clientY } = location.current.input;
          const { left, right, top, bottom, height } =
            list.getBoundingClientRect();
          if (
            clientX < left ||
            clientX > right ||
            clientY < top ||
            clientY > bottom
          )
            return stopScroll();
          const zone = Math.min(40, height / 3);
          const distance = Math.min(clientY - top, bottom - clientY);
          if (distance >= zone) return stopScroll();
          speed =
            Math.ceil((zone - distance) / 4) * (clientY - top < zone ? -1 : 1);
          if (!frame) frame = requestAnimationFrame(scroll);
        },
        onDrop: ({ source, location }) => {
          stopScroll();
          onTabDndEnd();
          const tabId = getSheafTabId(source.data);
          if (tabId && location.current.dropTargets.length === 0) cancel(tabId);
        },
      }),
    );
  }, [cancel, onTabDndEnd, onTabDndStart]);

  const renderTab = (tab: TabDescriptor) => (
    <FolioTab
      key={tab.id}
      tab={tab}
      duplicate={repeated.has(tab.label)}
      active={tab.id === activeTabId}
      onClose={onClose}
      dragged={tab.id === draggedTabId}
      move={move}
      moveBy={moveBy}
      reorderHintId={reorderHintId}
      dropEdge={
        dropFeedback?.kind === "tab" && dropFeedback.tabId === tab.id
          ? dropFeedback.edge
          : null
      }
      setDropFeedback={setDropFeedback}
      onDndStart={onTabDndStart}
      onDndEnd={onTabDndEnd}
      onActivate={onActivate}
      onEnter={onTabEnter}
      onLeave={onTabLeave}
    />
  );

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full min-w-0 flex-col bg-ground text-[13.5px] font-[610] tracking-[-0.01em] text-ink",
        className,
      )}
    >
      <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-rule pr-2 pl-4">
        <h2 className="text-[15px] font-extrabold tracking-[-0.025em]">
          Open pages
        </h2>
        <button
          ref={createRef}
          type="button"
          aria-label="New page"
          title="New page"
          onClick={openInscribe}
          className={cn(
            "grid size-8 cursor-pointer place-items-center hover:bg-hover",
            FOCUS_RING_NATIVE,
          )}
        >
          <Plus aria-hidden size={19} />
        </button>
      </div>
      <p id={reorderHintId} className="sr-only">
        Reorder with Alt+ArrowUp or Alt+ArrowDown. Moving across a quire
        boundary joins the destination quire.
      </p>
      <ReorderAnnouncement role="status" announcement={announcement} />
      <div
        ref={sheafRef}
        data-page-list
        onScroll={onTabLeave}
        className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-1.5"
      >
        {runs.map((run, index) =>
          run.kind === "quire" ? (
            <Segment
              key={run.quire.id}
              label={run.quire.name}
              drop={{ quireId: run.quire.id }}
              move={move}
            >
              <QuireHeader
                quire={run.quire}
                move={move}
                memberCount={run.members.length}
                highlighted={
                  dropFeedback?.kind === "quire" &&
                  dropFeedback.quireId === run.quire.id
                }
                setDropFeedback={setDropFeedback}
                onToggle={() => toggleQuireCollapse(run.quire.id)}
              />
              {!run.quire.collapsed && run.members.map(renderTab)}
            </Segment>
          ) : (
            <Segment
              // biome-ignore lint/suspicious/noArrayIndexKey: Loose runs have no stable id.
              key={`loose-${index}`}
              label="Ungrouped"
              grow={index === runs.length - 1}
              drop={looseDrop(run.tabs, index === runs.length - 1)}
              move={move}
            >
              {run.tabs.map(renderTab)}
            </Segment>
          ),
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center justify-between border-t border-rule px-2">
        <button
          type="button"
          onClick={() => setTabGridOpen(true)}
          className={cn(
            "flex h-8 cursor-pointer items-center gap-2 px-2 text-[13px] font-[650] hover:bg-hover",
            FOCUS_RING_NATIVE,
          )}
        >
          <Grid2X2 aria-hidden size={17} />
          All tabs
        </button>
        <PageActionsMenu />
      </div>
      {hoveredPath &&
        hovered &&
        shouldPreviewTab(
          hoveredPath,
          hovered.id,
          activeTabId,
          activeTabVisible,
        ) && <TabPreviewCard path={hoveredPath} rect={hovered.rect} />}
    </div>
  );
}

/** Where a drop on a loose segment's own space lands: the trailing segment
 *  means "end of the list"; an earlier one means "after its last tab". */
function looseDrop(tabs: TabDescriptor[], trailing: boolean): TabMoveTarget {
  const last = tabs.at(-1);
  return trailing || !last
    ? { position: "end" }
    : { tabId: last.id, position: "after" };
}

/** Empty space within a run accepts drops; gaps between runs do not. */
function Segment({
  label,
  grow,
  drop,
  move,
  children,
}: {
  label: string;
  grow?: boolean;
  drop: TabMoveTarget;
  move: (tabId: string, target: TabMoveTarget) => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [highlighted, setHighlighted] = useState(false);
  const target = useRef(drop);
  useLayoutEffect(() => {
    target.current = drop;
  }, [drop]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return dropTargetForElements({
      element,
      getData: () => ({ kind: "sheaf-segment" }),
      canDrop: ({ source }) => getSheafTabId(source.data) !== null,
      onDragEnter: ({ self, location }) =>
        setHighlighted(
          location.current.dropTargets[0]?.element === self.element,
        ),
      onDrag: ({ self, location }) =>
        setHighlighted(
          location.current.dropTargets[0]?.element === self.element,
        ),
      onDragLeave: () => setHighlighted(false),
      onDrop: ({ source, self, location }) => {
        setHighlighted(false);
        // Tabs and the quire label inside handle their own drops.
        if (location.current.dropTargets[0]?.element !== self.element) return;
        const sourceTabId = getSheafTabId(source.data);
        if (sourceTabId) move(sourceTabId, target.current);
      },
    });
  }, [move]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a run of tab buttons, not form controls; a fieldset would add form semantics and default borders, so an ARIA group names the quire instead.
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className={cn(
        "flex shrink-0 flex-col border-t border-rule pt-1.5 first:border-0 first:pt-0 empty:border-0",
        grow && "min-h-8 grow",
        highlighted && "bg-hover outline-2 -outline-offset-2 outline-ink",
      )}
    >
      {children}
    </div>
  );
}

type QuireHeaderProps = {
  quire: Quire;
  memberCount: number;
  highlighted: boolean;
  setDropFeedback: (feedback: SheafDropFeedback) => void;
  onToggle: () => void;
  move: (tabId: string, target: TabMoveTarget) => void;
};

function QuireHeader({
  quire,
  memberCount,
  highlighted,
  setDropFeedback,
  onToggle,
  move,
}: QuireHeaderProps) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    return dropTargetForElements({
      element,
      getData: () => ({ kind: "sheaf-quire", quireId: quire.id }),
      canDrop: ({ source }) => getSheafTabId(source.data) !== null,
      onDragEnter: () => setDropFeedback({ kind: "quire", quireId: quire.id }),
      onDragLeave: () => setDropFeedback(null),
      onDrop: ({ source }) => {
        setDropFeedback(null);
        const sourceTabId = getSheafTabId(source.data);
        if (sourceTabId) move(sourceTabId, { quireId: quire.id });
      },
    });
  }, [move, quire.id, setDropFeedback]);

  return (
    <SheafContextMenu target={{ kind: "quire", quireId: quire.id }}>
      <button
        ref={ref}
        type="button"
        data-quire-id={quire.id}
        data-drop-target={highlighted || undefined}
        onClick={onToggle}
        onKeyDownCapture={keepNativeActivation}
        onKeyDown={navigateRows}
        aria-expanded={!quire.collapsed}
        aria-label={`quire ${quire.name}, ${memberCount} ${memberCount === 1 ? "folio" : "folios"}${
          quire.collapsed ? ", collapsed" : ""
        }`}
        title={quire.name}
        className={cn(
          "flex h-[30px] shrink-0 cursor-pointer items-center gap-[5px] pr-2 pl-1 text-left font-[780] hover:bg-hover data-drop-target:bg-hover data-drop-target:outline-2 data-drop-target:-outline-offset-2 data-drop-target:outline-ink",
          FOCUS_RING_NATIVE,
        )}
      >
        <ChevronDown
          aria-hidden
          size={15}
          className={cn("shrink-0", quire.collapsed && "-rotate-90")}
        />
        <span className="truncate">{quire.name}</span>
        <span className="ml-auto text-xs font-[550] text-mute tabular-nums">
          {memberCount}
        </span>
      </button>
    </SheafContextMenu>
  );
}

type FolioTabProps = {
  tab: TabDescriptor;
  duplicate: boolean;
  active: boolean;
  onClose: (id: string) => void;
  dragged: boolean;
  move: (tabId: string, target: TabMoveTarget) => void;
  moveBy: (tabId: string, delta: -1 | 1) => void;
  reorderHintId: string;
  dropEdge: "top" | "bottom" | null;
  setDropFeedback: (feedback: SheafDropFeedback) => void;
  onDndStart: (tabId: string) => void;
  onActivate: (id: string) => void;
  onDndEnd: () => void;
  onEnter: (id: string, path: string | undefined, el: HTMLElement) => void;
  onLeave: () => void;
};

function FolioTab({
  tab: t,
  duplicate,
  active,
  onClose,
  dragged,
  dropEdge,
  move,
  moveBy,
  reorderHintId,
  setDropFeedback,
  onDndStart,
  onDndEnd,
  onActivate,
  onEnter,
  onLeave,
}: FolioTabProps) {
  const dragHandleRef = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const label = t.label || t.path || "(untitled)";
  const name = duplicate && t.path ? `${label}, ${t.path}` : label;
  const showPreview = () => {
    if (ref.current) onEnter(t.id, t.path, ref.current);
  };

  useLayoutEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  useEffect(() => {
    const element = ref.current;
    const dragHandle = dragHandleRef.current;
    if (!element || !dragHandle) return;

    return combine(
      draggable({
        element,
        dragHandle,
        getInitialData: (): SheafTabDragData => ({
          kind: "sheaf-tab",
          tabId: t.id,
        }),
        onDragStart: () => onDndStart(t.id),
        onDrop: onDndEnd,
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) => getSheafTabId(source.data) !== null,
        getData: ({ input }) =>
          attachClosestEdge(
            { kind: "sheaf-tab-target", tabId: t.id },
            { element, input, allowedEdges: ["top", "bottom"] },
          ),
        onDragEnter: ({ self }) => {
          const edge = extractClosestEdge(self.data);
          setDropFeedback(
            edge === "top" || edge === "bottom"
              ? { kind: "tab", tabId: t.id, edge }
              : null,
          );
        },
        onDrag: ({ self }) => {
          const edge = extractClosestEdge(self.data);
          setDropFeedback(
            edge === "top" || edge === "bottom"
              ? { kind: "tab", tabId: t.id, edge }
              : null,
          );
        },
        onDragLeave: () => setDropFeedback(null),
        onDrop: ({ source, self }) => {
          setDropFeedback(null);
          const sourceTabId = getSheafTabId(source.data);
          const edge = extractClosestEdge(self.data);
          if (!sourceTabId || (edge !== "top" && edge !== "bottom")) return;
          move(sourceTabId, {
            tabId: t.id,
            position: edge === "top" ? "before" : "after",
          });
        },
      }),
    );
  }, [move, onDndEnd, onDndStart, setDropFeedback, t.id]);

  return (
    <div
      ref={ref}
      data-drop-edge={dropEdge ?? undefined}
      className={cn(
        "group relative flex h-[29px] shrink-0 items-stretch whitespace-nowrap",
        active ? "bg-ink font-[750] text-ground" : "text-ink-2 hover:bg-hover",
        dropEdge &&
          "after:pointer-events-none after:absolute after:inset-x-0 after:h-[3px] after:bg-current",
        dropEdge === "top" && "after:top-0",
        dropEdge === "bottom" && "after:bottom-0",
      )}
    >
      <SheafContextMenu target={{ kind: "tab", tabId: t.id }}>
        <button
          ref={dragHandleRef}
          type="button"
          data-folio-id={t.id}
          onKeyDownCapture={keepNativeActivation}
          aria-current={active ? "page" : undefined}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          aria-describedby={reorderHintId}
          onKeyDown={(event) => {
            if (event.key === "Escape") onLeave();
            if (!event.altKey) return navigateRows(event);
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            event.stopPropagation();
            onLeave();
            moveBy(t.id, event.key === "ArrowUp" ? -1 : 1);
          }}
          onClick={() => onActivate(t.id)}
          onMouseEnter={showPreview}
          onMouseLeave={onLeave}
          onFocus={showPreview}
          onBlur={onLeave}
          onContextMenu={onLeave}
          title={duplicate || !t.path ? name : undefined}
          aria-label={name}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left",
            t.quireId ? "pl-6" : "pl-2.5",
            !active &&
              "pr-2 group-focus-within:pr-[30px] group-hover:pr-[30px] pointer-coarse:pr-[30px]",
            FOCUS_RING_NATIVE,
            dragged && "opacity-50",
          )}
        >
          <span className="truncate select-none">{label}</span>
          {duplicate && t.path && (
            <span className="min-w-0 flex-1 truncate text-xs font-medium">
              {t.path}
            </span>
          )}
        </button>
      </SheafContextMenu>
      <button
        type="button"
        onClick={() => onClose(t.id)}
        aria-label="close folio"
        aria-description={name}
        className={cn(
          "grid w-[30px] shrink-0 cursor-pointer place-items-center hover:bg-current/10 focus-visible:opacity-100",
          FOCUS_RING_NATIVE,
          !active &&
            "absolute inset-y-0 right-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
        )}
      >
        <X aria-hidden size={15} />
      </button>
    </div>
  );
}
