import type {
  draggable as draggableAdapter,
  dropTargetForElements as dropTargetForElementsAdapter,
  ElementDragPayload,
  ElementDropTargetEventPayloadMap,
  ElementDropTargetGetFeedbackArgs,
  ElementEventPayloadMap,
  monitorForElements as monitorForElementsAdapter,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { attachClosestEdge as attachClosestEdgeAdapter } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(async () => {
  const { installMemoryStorage } = await import("#/test/memoryStorage");
  installMemoryStorage();
});

import { useUiStore } from "#/store/ui";
import { useWorkspaceStore } from "#/store/workspace";
import { Sheaf } from "../Sheaf";

type DraggableRegistration = Parameters<typeof draggableAdapter>[0];
type DropTargetRegistration = Parameters<
  typeof dropTargetForElementsAdapter
>[0];
type MonitorRegistration = Parameters<typeof monitorForElementsAdapter>[0];
type AttachClosestEdge = typeof attachClosestEdgeAdapter;
type ClosestEdge = "top" | "bottom";
type DropPayload = ElementDropTargetEventPayloadMap["onDrop"];
type DropTargetRecord = DropPayload["self"];
type DragSource = {
  registration: DraggableRegistration;
  source: ElementDragPayload;
};

const dnd = vi.hoisted(() => ({
  draggables: [] as DraggableRegistration[],
  dropTargets: [] as DropTargetRegistration[],
  monitors: [] as MonitorRegistration[],
  closestEdge: "top" as ClosestEdge,
  closestEdgeKey: Symbol("closest-edge"),
}));

function register<T>(registrations: T[], registration: T) {
  registrations.push(registration);
  return () => {
    const index = registrations.indexOf(registration);
    if (index !== -1) registrations.splice(index, 1);
  };
}

vi.mock("@atlaskit/pragmatic-drag-and-drop/element/adapter", () => ({
  draggable: (registration: DraggableRegistration) =>
    register(dnd.draggables, registration),
  dropTargetForElements: (registration: DropTargetRegistration) =>
    register(dnd.dropTargets, registration),
  monitorForElements: (registration: MonitorRegistration) =>
    register(dnd.monitors, registration),
}));

vi.mock("@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge", () => ({
  attachClosestEdge: (
    data: Parameters<AttachClosestEdge>[0],
    { allowedEdges }: Parameters<AttachClosestEdge>[1],
  ) => ({
    ...data,
    [dnd.closestEdgeKey]: allowedEdges.includes(dnd.closestEdge)
      ? dnd.closestEdge
      : null,
  }),
  extractClosestEdge: (data: Record<string | symbol, unknown>) =>
    (data[dnd.closestEdgeKey] as ClosestEdge | null | undefined) ?? null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => {},
  useRouterState: () => true,
}));
vi.mock("#/api/index", () => ({
  useStats: () => ({ data: undefined }),
}));
vi.mock("#/components/codex/TabPreviewCard", () => ({
  TabPreviewCard: ({ path }: { path: string }) => (
    <div data-testid="tab-preview">{path}</div>
  ),
}));

const input: ElementDropTargetGetFeedbackArgs["input"] = {
  altKey: false,
  button: 0,
  buttons: 1,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  clientX: 0,
  clientY: 0,
  pageX: 0,
  pageY: 0,
};

function dragLocation(
  dropTargets: DropTargetRecord[] = [],
): DropPayload["location"] {
  return {
    initial: { input, dropTargets: [] },
    current: { input, dropTargets },
    previous: { dropTargets: [] },
  };
}

function draggableFor(element: HTMLElement) {
  const registration = dnd.draggables.find(
    (candidate) =>
      candidate.element === element || candidate.dragHandle === element,
  );
  if (!registration) {
    throw new Error(`No draggable registered for "${element.textContent}"`);
  }
  return registration;
}

function dropTargetFor(element: Element) {
  const exact = dnd.dropTargets.find(
    (candidate) => candidate.element === element,
  );
  const containing = dnd.dropTargets.filter((candidate) =>
    candidate.element.contains(element),
  );
  const registration =
    exact ??
    containing.find((candidate) =>
      containing.every(
        (other) =>
          other === candidate || !candidate.element.contains(other.element),
      ),
    );
  if (!registration) {
    throw new Error(`No drop target registered for "${element.textContent}"`);
  }
  return registration;
}

function sourceFor(element: HTMLElement): DragSource {
  const registration = draggableFor(element);
  const dragHandle = registration.dragHandle ?? null;
  const feedback = { input, element: registration.element, dragHandle };
  if (registration.canDrag?.(feedback) === false) {
    throw new Error(`Dragging is disabled for "${element.textContent}"`);
  }
  const source: ElementDragPayload = {
    element: registration.element,
    dragHandle,
    data: registration.getInitialData?.(feedback) ?? {},
  };
  return { registration, source };
}

function dropRecordFor(
  source: DragSource,
  target: DropTargetRegistration,
): DropTargetRecord {
  const feedback: ElementDropTargetGetFeedbackArgs = {
    input,
    source: source.source,
    element: target.element,
  };
  if (target.canDrop?.(feedback) === false) {
    throw new Error(`Drop rejected by "${target.element.textContent}"`);
  }
  return {
    element: target.element,
    data: target.getData?.(feedback) ?? {},
    dropEffect: target.getDropEffect?.(feedback) ?? "move",
    isActiveDueToStickiness: false,
  };
}

function dispatchTargetEnter(
  source: DragSource,
  target: DropTargetRegistration,
  edge?: ClosestEdge,
) {
  if (edge) dnd.closestEdge = edge;
  const self = dropRecordFor(source, target);
  const event: ElementDropTargetEventPayloadMap["onDragEnter"] = {
    location: dragLocation([self]),
    self,
    source: source.source,
  };
  act(() => target.onDragEnter?.(event));
  return self;
}

function dispatchTargetDrag(
  source: DragSource,
  target: DropTargetRegistration,
  edge: ClosestEdge,
) {
  dnd.closestEdge = edge;
  const self = dropRecordFor(source, target);
  const event: ElementDropTargetEventPayloadMap["onDrag"] = {
    location: dragLocation([self]),
    self,
    source: source.source,
  };
  act(() => target.onDrag?.(event));
  return self;
}

function dispatchTargetLeave(
  source: DragSource,
  target: DropTargetRegistration,
) {
  const self = dropRecordFor(source, target);
  const event: ElementDropTargetEventPayloadMap["onDragLeave"] = {
    location: dragLocation(),
    self,
    source: source.source,
  };
  act(() => target.onDragLeave?.(event));
}

function dispatchDrop({
  source,
  target,
  edge,
}: {
  source: DragSource;
  target: DropTargetRegistration;
  edge?: ClosestEdge;
}) {
  if (edge) dnd.closestEdge = edge;
  const self = dropRecordFor(source, target);
  const location = dragLocation([self]);
  const base: ElementEventPayloadMap["onDrop"] = {
    location,
    source: source.source,
  };

  act(() => {
    source.registration.onDrop?.(base);
    target.onDrop?.({ ...base, self });
    for (const monitor of dnd.monitors) {
      if (
        monitor.canMonitor?.({
          initial: location.initial,
          source: source.source,
        }) === false
      ) {
        continue;
      }
      monitor.onDrop?.(base);
    }
  });
}

function dispatchDragStart(source: DragSource) {
  const location = dragLocation();
  const event: ElementEventPayloadMap["onDragStart"] = {
    location,
    source: source.source,
  };
  act(() => {
    source.registration.onDragStart?.(event);
    for (const monitor of dnd.monitors) {
      if (
        monitor.canMonitor?.({
          initial: location.initial,
          source: source.source,
        }) !== false
      ) {
        monitor.onDragStart?.(event);
      }
    }
  });
}

function dispatchDragEnd(source: DragSource) {
  const event: ElementEventPayloadMap["onDrop"] = {
    location: dragLocation(),
    source: source.source,
  };
  act(() => source.registration.onDrop?.(event));
}

function dispatchMonitorDrop(
  source: DragSource,
  dropTargets: DropTargetRecord[] = [],
) {
  const location = dragLocation(dropTargets);
  const event: ElementEventPayloadMap["onDrop"] = {
    location,
    source: source.source,
  };
  const monitors = dnd.monitors.filter(
    (monitor) =>
      monitor.canMonitor?.({
        initial: location.initial,
        source: source.source,
      }) !== false,
  );
  if (monitors.length === 0) {
    throw new Error("No monitor registered for the active sheaf-tab drag");
  }
  act(() => {
    for (const monitor of monitors) monitor.onDrop?.(event);
  });
}

function seed(collapsed: boolean) {
  useWorkspaceStore.setState({
    tabs: [
      { id: "t1", type: "page", path: "a.md", label: "Alpha", quireId: "q1" },
      { id: "t2", type: "page", path: "b.md", label: "Beta", quireId: "q1" },
      { id: "t3", type: "page", path: "c.md", label: "Gamma" },
    ],
    activeTabId: "t3",
    quires: { q1: { id: "q1", name: "thesis", color: "sepia", collapsed } },
    openHistory: [],
  });
}

beforeEach(() => {
  dnd.draggables.splice(0);
  dnd.dropTargets.splice(0);
  dnd.monitors.splice(0);
  dnd.closestEdge = "top";
  useUiStore.setState({
    isInscribeOpen: false,
    isTabGridOpen: false,
    savedQuireDialog: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Sheaf accessible ordering", () => {
  it("moves a focused folio with Alt+Arrow, announces its position and preserves the active page", async () => {
    seed(false);
    const user = userEvent.setup();
    render(<Sheaf activeTabId="t3" />);
    screen.getByRole("button", { name: "Alpha" }).focus();

    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");

    const group = screen.getByRole("group", { name: "thesis" });
    expect(group).toHaveTextContent(/thesis.*Beta.*Alpha/);
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Alpha to position 2 of 3 in thesis.",
    );
    expect(useWorkspaceStore.getState().activeTabId).toBe("t3");

    expect(useWorkspaceStore.getState().tabs.map((tab) => tab.id)).toEqual([
      "t2",
      "t1",
      "t3",
    ]);

    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Alpha to position 1 of 3 in thesis.",
    );
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveFocus();
    expect(useWorkspaceStore.getState().tabs.map((tab) => tab.id)).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
  });

  it("moves into a collapsed quire without losing focus or opening an inactive folio", async () => {
    seed(true);
    useWorkspaceStore.setState({
      tabs: [
        ...useWorkspaceStore.getState().tabs,
        { id: "t4", type: "page", path: "d.md", label: "Delta" },
      ],
      activeTabId: "t4",
    });
    const user = userEvent.setup();
    render(<Sheaf activeTabId="t4" />);
    screen.getByRole("button", { name: "Gamma" }).focus();

    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");

    expect(
      screen.queryByRole("button", { name: "Gamma" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /quire thesis, 3 folios, collapsed/i,
      }),
    ).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Moved Gamma to position 2 of 4 in thesis.",
    );
    expect(useWorkspaceStore.getState().activeTabId).toBe("t4");
    expect(useWorkspaceStore.getState().quires.q1.collapsed).toBe(true);
  });
});

describe("Sheaf quire rendering", () => {
  it("renders the quire label cell before its member tabs", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    expect(
      screen.getByRole("button", { name: /quire thesis/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("hides member tabs and shows the count when collapsed", () => {
    seed(true);
    render(<Sheaf activeTabId="t3" />);
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("tracks the current page when switching between identically named pages", async () => {
    const user = userEvent.setup();
    seed(false);
    useWorkspaceStore.getState().updateTabLabel("t3", "Alpha");
    render(<Sheaf />);
    const first = screen.getByRole("button", { name: "Alpha, a.md" });
    const second = screen.getByRole("button", { name: "Alpha, c.md" });
    expect(second).toHaveAttribute("aria-current", "page");
    await user.click(first);
    expect(first).toHaveAttribute("aria-current", "page");
    expect(second).not.toHaveAttribute("aria-current");
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
  });

  it("moves focus through visible rows without activating skipped pages", async () => {
    const user = userEvent.setup();
    seed(true);
    render(<Sheaf />);
    const header = screen.getByRole("button", { name: /quire thesis/i });
    header.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "Gamma" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(header).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(header).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveFocus();
    expect(useWorkspaceStore.getState().activeTabId).toBe("t3");
    await user.keyboard(" ");
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
  });

  it("clicking the label toggles collapse in the store", async () => {
    seed(false);
    const user = userEvent.setup();
    render(<Sheaf activeTabId="t3" />);
    await user.click(screen.getByRole("button", { name: /quire thesis/i }));
    expect(useWorkspaceStore.getState().quires.q1.collapsed).toBe(true);
  });

  it("keeps activation and close controls without tab pin controls", async () => {
    const user = userEvent.setup();
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    expect(
      screen.queryByRole("button", { name: /pin folio/i }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "close folio" })).toHaveLength(
      3,
    );

    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
  });
});

describe("Sheaf creation action", () => {
  it("returns focus to New page after the last page closes", async () => {
    seed(false);
    useWorkspaceStore.getState().closeOtherTabs("t3");
    const user = userEvent.setup();
    render(<Sheaf />);
    await user.click(screen.getByRole("button", { name: "close folio" }));
    expect(screen.getByRole("button", { name: "New page" })).toHaveFocus();
    expect(useWorkspaceStore.getState().activeTabId).toBeNull();
    await user.click(screen.getByRole("button", { name: "All tabs" }));
    expect(useUiStore.getState().isTabGridOpen).toBe(true);
  });

  it("opens saved quires from the rail menu even without open pages", async () => {
    useWorkspaceStore.setState({ tabs: [], activeTabId: null, quires: {} });
    const user = userEvent.setup();
    render(<Sheaf />);
    await user.click(screen.getByRole("button", { name: "Page actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Saved quires…" }),
    );
    expect(useUiStore.getState().savedQuireDialog).toEqual({ kind: "picker" });
  });

  it("opens the existing Intake page-creation dialog state", async () => {
    const user = userEvent.setup();
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    await user.click(screen.getByRole("button", { name: "New page" }));

    expect(useUiStore.getState().isInscribeOpen).toBe(true);
    expect(useWorkspaceStore.getState().tabs).toHaveLength(3);
  });

  it("does not represent the creation action as a sheaf tab", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    expect(
      screen.getByRole("button", { name: "New page" }),
    ).not.toHaveAttribute("aria-selected");
  });

  it("keeps duplicate activation idempotent", async () => {
    const user = userEvent.setup();
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    await user.dblClick(screen.getByRole("button", { name: "New page" }));

    expect(useUiStore.getState().isInscribeOpen).toBe(true);
    expect(useWorkspaceStore.getState().tabs).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: "New page" })).toHaveLength(1);
  });
});

describe("Sheaf context menu integration", () => {
  it("opens tab actions from the live tab target", async () => {
    seed(false);
    const user = userEvent.setup();
    render(<Sheaf activeTabId="t3" />);

    await user.pointer({
      target: screen.getByRole("button", { name: "Gamma" }),
      keys: "[MouseRight]",
    });

    const menu = await screen.findByRole("menu", { name: "Gamma" });
    expect(
      await within(menu).findByRole("menuitem", { name: "Close" }),
    ).toBeVisible();
  });

  it("replaces an open tab menu with quire actions in one gesture", async () => {
    seed(false);
    const user = userEvent.setup();
    render(<Sheaf activeTabId="t3" />);
    const quireButton = screen.getByRole("button", { name: /quire thesis/i });

    await user.pointer({
      target: screen.getByRole("button", { name: "Gamma" }),
      keys: "[MouseRight]",
    });
    expect(
      await screen.findByRole("menuitem", { name: "Close" }),
    ).toBeVisible();

    await user.pointer({
      target: quireButton,
      keys: "[MouseRight]",
    });

    const quireMenu = await screen.findByRole("menu", {
      name: /quire thesis/i,
    });
    expect(
      await within(quireMenu).findByRole("menuitem", { name: "Rename…" }),
    ).toBeVisible();
    expect(
      within(quireMenu).getByRole("menuitem", { name: "Collapse" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(
        screen.queryByRole("menu", { name: "Gamma" }),
      ).not.toBeInTheDocument();
      expect(screen.getAllByRole("menu")).toHaveLength(1);
    });
  });

  it("keeps the outer DnD container out of keyboard order and the activation button as drag handle", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    const tabButton = screen.getByRole("button", { name: "Alpha" });
    const tabContainer = tabButton.parentElement;
    if (!(tabContainer instanceof HTMLDivElement)) {
      throw new Error("Alpha tab container was not rendered");
    }
    const tabDraggable = draggableFor(tabButton);
    const tabDropTarget = dropTargetFor(tabButton);
    expect(tabContainer).not.toHaveAttribute("tabindex");
    expect(tabDraggable.dragHandle).toBe(tabButton);
    expect(tabDraggable.element).toBe(tabContainer);
    expect(tabDropTarget.element).toBe(tabContainer);

    const quireButton = screen.getByRole("button", { name: /quire thesis/i });
    const quireDropTarget = dropTargetFor(quireButton);
    expect(quireButton).toBeVisible();
    expect(quireDropTarget.element).toBe(quireButton);
  });
});

describe("Sheaf tab drag-and-drop wiring", () => {
  it("scrolls vertically at the rail edges and stops when the drag is cancelled", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf />);
    const source = sourceFor(screen.getByRole("button", { name: "Alpha" }));
    const list = screen.getByRole("group", { name: "thesis" }).parentElement;
    if (!list) throw new Error("Missing page list");
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 80, 200, 400),
    );
    dispatchDragStart(source);
    const drag = (clientY: number) => {
      const location = dragLocation();
      dnd.monitors[0].onDrag?.({
        location: {
          ...location,
          current: {
            ...location.current,
            input: { ...input, clientX: 100, clientY },
          },
        },
        source: source.source,
      });
      act(() => vi.advanceTimersByTime(32));
    };
    drag(475);
    const lower = list.scrollTop;
    expect(lower).toBeGreaterThan(0);
    drag(85);
    expect(list.scrollTop).toBeLessThan(lower);
    dispatchMonitorDrop(source);
    const stopped = list.scrollTop;
    act(() => vi.advanceTimersByTime(32));
    expect(list.scrollTop).toBe(stopped);
  });

  it.each([
    {
      edge: "top" as const,
      expectedIds: ["t2", "t1", "t3"],
      position: "before",
    },
    {
      edge: "bottom" as const,
      expectedIds: ["t2", "t3", "t1"],
      position: "after",
    },
  ])(
    "uses the closest $edge edge to drop $position a plain tab",
    ({ edge, expectedIds }) => {
      seed(false);
      render(<Sheaf activeTabId="t3" />);

      const source = sourceFor(screen.getByRole("button", { name: "Alpha" }));
      const target = dropTargetFor(
        screen.getByRole("button", { name: "Gamma" }),
      );
      dispatchDrop({ source, target, edge });

      const state = useWorkspaceStore.getState();
      expect(state.tabs.map((tab) => tab.id)).toEqual(expectedIds);
      expect(
        state.tabs.find((tab) => tab.id === "t1")?.quireId,
      ).toBeUndefined();
    },
  );

  it("takes the target member's quire when a tab is dropped relative to it", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);

    const source = sourceFor(screen.getByRole("button", { name: "Gamma" }));
    const target = dropTargetFor(screen.getByRole("button", { name: "Beta" }));
    dispatchDrop({ source, target, edge: "top" });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t1", "t3", "t2"]);
    expect(state.tabs.find((tab) => tab.id === "t3")?.quireId).toBe("q1");
  });

  it("reveals the active page when it is dropped into a collapsed group", () => {
    seed(true);
    render(<Sheaf />);
    const header = screen.getByRole("button", { name: /quire thesis/i });
    dispatchDrop({
      source: sourceFor(screen.getByRole("button", { name: "Gamma" })),
      target: dropTargetFor(header),
    });
    expect(header).toHaveAttribute("aria-expanded", "true");
    const active = within(
      screen.getByRole("group", { name: "thesis" }),
    ).getByRole("button", { name: "Gamma" });
    expect(active).toHaveAttribute("aria-current", "page");
    expect(active).toHaveFocus();
  });

  it("registers a collapsed quire header so a drop joins at the member end", () => {
    seed(true);
    useWorkspaceStore.setState({
      tabs: [
        { id: "t3", type: "page", path: "c.md", label: "Gamma" },
        {
          id: "t1",
          type: "page",
          path: "a.md",
          label: "Alpha",
          quireId: "q1",
        },
        {
          id: "t2",
          type: "page",
          path: "b.md",
          label: "Beta",
          quireId: "q1",
        },
        { id: "t4", type: "page", path: "d.md", label: "Delta" },
      ],
      activeTabId: "t4",
    });
    render(<Sheaf activeTabId="t4" />);

    const source = sourceFor(screen.getByRole("button", { name: "Gamma" }));
    const target = dropTargetFor(
      screen.getByRole("button", { name: /quire thesis/i }),
    );
    dispatchDrop({ source, target });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(state.tabs.find((tab) => tab.id === "t3")?.quireId).toBe("q1");
    expect(state.quires.q1.collapsed).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Gamma" }),
    ).not.toBeInTheDocument();
  });

  it("registers the trailing segment so a drop ungroups the tab at the end", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const trailing = screen.getAllByRole("group").at(-1) as HTMLElement;

    const source = sourceFor(screen.getByRole("button", { name: "Alpha" }));
    const target = dropTargetFor(trailing);
    expect(target.element).toBe(trailing);
    dispatchDrop({ source, target });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t2", "t3", "t1"]);
    expect(state.tabs.find((tab) => tab.id === "t1")?.quireId).toBeUndefined();
  });

  it("joins a quire when a tab is dropped on the quire's segment", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const segment = screen.getByRole("group", { name: "thesis" });

    const source = sourceFor(screen.getByRole("button", { name: "Gamma" }));
    const target = dropTargetFor(segment);
    expect(target.element).toBe(segment);
    dispatchDrop({ source, target });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t1", "t2", "t3"]);
    expect(state.tabs.find((tab) => tab.id === "t3")?.quireId).toBe("q1");
  });

  it("places a tab after an earlier loose segment's last tab, ungrouped", () => {
    useWorkspaceStore.setState({
      tabs: [
        { id: "t0", type: "page", path: "z.md", label: "Zero" },
        { id: "t1", type: "page", path: "a.md", label: "Alpha", quireId: "q1" },
        { id: "t2", type: "page", path: "b.md", label: "Beta", quireId: "q1" },
        { id: "t3", type: "page", path: "c.md", label: "Gamma" },
      ],
      activeTabId: "t3",
      quires: {
        q1: { id: "q1", name: "thesis", color: "sepia", collapsed: false },
      },
      openHistory: [],
    });
    render(<Sheaf activeTabId="t3" />);
    const first = screen.getAllByRole("group")[0];

    const source = sourceFor(screen.getByRole("button", { name: "Beta" }));
    dispatchDrop({ source, target: dropTargetFor(first) });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t0", "t2", "t1", "t3"]);
    expect(state.tabs.find((tab) => tab.id === "t2")?.quireId).toBeUndefined();
  });

  it("does not treat the gaps between segments as a drop target", () => {
    seed(false);
    const { container } = render(<Sheaf activeTabId="t3" />);
    const root = container.firstElementChild;
    expect(dnd.dropTargets.some((t) => t.element === root)).toBe(false);
  });

  it("sits tabs flush inside a segment, so no gap falls between them", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    for (const group of screen.getAllByRole("group")) {
      expect(group.className).not.toMatch(/(^|\s)gap-/);
    }
  });

  it("keeps drag cleanup alive after the source tab closes", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const alpha = screen.getByRole("button", { name: "Alpha" });
    const source = sourceFor(alpha);

    const close = source.registration.element.querySelector(
      '[aria-label="close folio"]',
    );
    if (!(close instanceof HTMLElement)) {
      throw new Error("Alpha close control was not rendered");
    }
    dispatchDragStart(source);
    fireEvent.click(close);

    expect(
      screen.queryByRole("button", { name: "Alpha" }),
    ).not.toBeInTheDocument();
    const beta = screen.getByRole("button", { name: "Beta" });
    fireEvent.mouseEnter(beta);
    act(() => vi.advanceTimersByTime(220));
    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();

    fireEvent.mouseLeave(beta);
    dispatchMonitorDrop(source);
    fireEvent.mouseEnter(beta);
    act(() => vi.advanceTimersByTime(220));
    expect(screen.getByTestId("tab-preview")).toHaveTextContent("b.md");
  });

  it("limits the drag handle to the tab activation surface", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const alpha = screen.getByRole("button", { name: "Alpha" });

    const registration = draggableFor(alpha);
    const dragHandle = registration.dragHandle;
    const close = registration.element.querySelector(
      '[aria-label="close folio"]',
    );
    if (!(close instanceof HTMLElement)) {
      throw new Error("Alpha close control was not rendered");
    }

    expect(dragHandle).toBeInstanceOf(HTMLElement);
    expect(registration.element).toContainElement(dragHandle as HTMLElement);
    expect(dragHandle).toHaveTextContent("Alpha");
    expect(dragHandle).not.toContainElement(close);
  });

  it("lets only the innermost tab target handle a bubbled drop", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    // Gamma's own segment is the ancestor target the drop bubbles to.
    const sheaf = screen.getAllByRole("group").at(-1) as HTMLElement;
    const source = sourceFor(screen.getByRole("button", { name: "Alpha" }));
    const tabTarget = dropTargetFor(
      screen.getByRole("button", { name: "Gamma" }),
    );
    const sheafTarget = dropTargetFor(sheaf);
    dnd.closestEdge = "top";
    const tabRecord = dropRecordFor(source, tabTarget);
    const sheafRecord = dropRecordFor(source, sheafTarget);
    const location = dragLocation([tabRecord, sheafRecord]);
    const base: ElementEventPayloadMap["onDrop"] = {
      location,
      source: source.source,
    };

    act(() => {
      tabTarget.onDrop?.({ ...base, self: tabRecord });
      sheafTarget.onDrop?.({ ...base, self: sheafRecord });
    });

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["t2", "t1", "t3"]);
    expect(state.tabs.find((tab) => tab.id === "t1")?.quireId).toBeUndefined();
  });

  it("clears preview and marks only the dragged tab without activating it", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const alpha = screen.getByRole("button", { name: "Alpha" });
    const source = sourceFor(alpha);
    const idlePresentation = {
      className: alpha.className,
      style: alpha.getAttribute("style"),
    };

    fireEvent.mouseEnter(alpha);
    act(() => vi.advanceTimersByTime(220));
    expect(screen.getByTestId("tab-preview")).toHaveTextContent("a.md");

    dispatchDragStart(source);

    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().activeTabId).toBe("t3");
    expect({
      className: alpha.className,
      style: alpha.getAttribute("style"),
    }).not.toEqual(idlePresentation);

    fireEvent.mouseLeave(alpha);
    fireEvent.mouseEnter(alpha);
    act(() => vi.advanceTimersByTime(220));
    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();

    dispatchDragEnd(source);

    expect({
      className: alpha.className,
      style: alpha.getAttribute("style"),
    }).toEqual(idlePresentation);
    expect(useWorkspaceStore.getState().activeTabId).toBe("t3");
  });

  it("shows the tab insertion rule at the live closest edge and clears it", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const source = sourceFor(screen.getByRole("button", { name: "Alpha" }));
    const activation = screen.getByRole("button", { name: "Gamma" });
    const wrapper = activation.parentElement;
    if (!(wrapper instanceof HTMLElement)) {
      throw new Error("Gamma tab wrapper was not rendered");
    }
    const target = dropTargetFor(wrapper);
    dispatchDragStart(source);

    dispatchTargetEnter(source, target, "top");
    expect(wrapper).toHaveAttribute("data-drop-edge", "top");
    dispatchTargetDrag(source, target, "bottom");
    expect(wrapper).toHaveAttribute("data-drop-edge", "bottom");
    dispatchTargetLeave(source, target);
    expect(wrapper).not.toHaveAttribute("data-drop-edge");
    dispatchTargetEnter(source, target, "bottom");
    dispatchDrop({ source, target, edge: "bottom" });
    expect(wrapper).not.toHaveAttribute("data-drop-edge");
  });

  it("highlights a quire join target distinctly and clears it on leave or drop", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const source = sourceFor(screen.getByRole("button", { name: "Gamma" }));
    const quire = screen.getByRole("button", { name: /quire thesis/i });
    const target = dropTargetFor(quire);
    dispatchDragStart(source);
    dispatchTargetEnter(source, target);
    expect(quire).toHaveAttribute("data-drop-target");
    dispatchTargetLeave(source, target);
    expect(quire).not.toHaveAttribute("data-drop-target");
    dispatchTargetEnter(source, target);
    dispatchDrop({ source, target });
    expect(quire).not.toHaveAttribute("data-drop-target");
  });

  it.each([
    { completion: "drop", includeTarget: true },
    { completion: "cancel", includeTarget: false },
  ])(
    "parent monitor clears target feedback on $completion after the source closes",
    ({ includeTarget }) => {
      seed(false);
      render(<Sheaf activeTabId="t3" />);
      const alpha = screen.getByRole("button", { name: "Alpha" });
      const source = sourceFor(alpha);
      const gamma = screen.getByRole("button", { name: "Gamma" });
      const gammaWrapper = gamma.parentElement;
      if (!(gammaWrapper instanceof HTMLElement)) {
        throw new Error("Gamma tab wrapper was not rendered");
      }
      const target = dropTargetFor(gamma);
      dispatchDragStart(source);
      const targetRecord = dispatchTargetEnter(source, target, "top");
      expect(gammaWrapper).toHaveAttribute("data-drop-edge", "top");
      const close = source.registration.element.querySelector(
        '[aria-label="close folio"]',
      );
      if (!(close instanceof HTMLElement)) {
        throw new Error("Alpha close control was not rendered");
      }

      fireEvent.click(close);
      expect(
        screen.queryByRole("button", { name: "Alpha" }),
      ).not.toBeInTheDocument();
      dispatchMonitorDrop(source, includeTarget ? [targetRecord] : []);

      expect(gammaWrapper).not.toHaveAttribute("data-drop-edge");
    },
  );
});

describe("Sheaf tab preview gating", () => {
  it("supports keyboard inspection and dismisses the preview with Escape", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf />);
    const alpha = screen.getByRole("button", { name: "Alpha" });
    alpha.focus();
    act(() => vi.advanceTimersByTime(220));
    expect(screen.getByTestId("tab-preview")).toHaveTextContent("a.md");
    fireEvent.keyDown(alpha, { key: "Escape" });
    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();
    expect(alpha).toHaveFocus();
    expect(useWorkspaceStore.getState().activeTabId).toBe("t3");
  });

  it("dismisses anchored previews when the list scrolls", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf />);
    const group = screen.getByRole("group", { name: "thesis" });
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Alpha" }));
    act(() => vi.advanceTimersByTime(220));
    expect(screen.getByTestId("tab-preview")).toHaveTextContent("a.md");
    if (!group.parentElement) throw new Error("Missing page list");
    fireEvent.scroll(group.parentElement);
    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();
  });

  it("suppresses the active tab's preview while its folio is on screen", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf activeTabId="t3" activeTabVisible />);

    fireEvent.mouseEnter(screen.getByRole("button", { name: "Gamma" }));
    act(() => vi.advanceTimersByTime(220));

    expect(screen.queryByTestId("tab-preview")).not.toBeInTheDocument();
  });

  it("previews the active tab when no folio is on screen", () => {
    vi.useFakeTimers();
    seed(false);
    render(<Sheaf activeTabId="t3" activeTabVisible={false} />);

    fireEvent.mouseEnter(screen.getByRole("button", { name: "Gamma" }));
    act(() => vi.advanceTimersByTime(220));

    expect(screen.getByTestId("tab-preview")).toHaveTextContent("c.md");
  });
});

describe("Sheaf page groups", () => {
  it("keeps ungrouped runs in place, each on a neutral segment", () => {
    useWorkspaceStore.setState({
      tabs: [
        { id: "t0", type: "page", path: "z.md", label: "Zero" },
        { id: "t1", type: "page", path: "a.md", label: "Alpha", quireId: "q1" },
        { id: "t3", type: "page", path: "c.md", label: "Gamma" },
      ],
      activeTabId: "t3",
      quires: {
        q1: { id: "q1", name: "thesis", color: "sepia", collapsed: false },
      },
      openHistory: [],
    });
    render(<Sheaf activeTabId="t3" />);
    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Ungrouped",
      "thesis",
      "Ungrouped",
    ]);
    expect(within(groups[0]).getByText("Zero")).toBeInTheDocument();
    expect(within(groups[2]).getByText("Gamma")).toBeInTheDocument();
  });

  it("keeps an ungrouped drop destination after the final quire", () => {
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "a.md", label: "Alpha", quireId: "q1" },
      ],
      activeTabId: "t1",
      quires: {
        q1: { id: "q1", name: "thesis", color: "sepia", collapsed: false },
      },
      openHistory: [],
    });
    render(<Sheaf activeTabId="t1" />);
    const last = screen.getAllByRole("group").at(-1) as HTMLElement;
    expect(last.getAttribute("aria-label")).toBe("Ungrouped");
    dispatchDrop({
      source: sourceFor(screen.getByRole("button", { name: "Alpha" })),
      target: dropTargetFor(last),
    });
    expect(useWorkspaceStore.getState().tabs[0].quireId).toBeUndefined();
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
  });

  it("still offers + with no tabs open", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      quires: {},
      openHistory: [],
    });
    render(<Sheaf activeTabId={null} />);
    expect(
      screen.getByRole("button", { name: "New page" }),
    ).toBeInTheDocument();
  });

  it("keeps the count visible as the quire opens and closes", async () => {
    const user = userEvent.setup();
    seed(true);
    render(<Sheaf />);
    const label = screen.getByRole("button", { name: /quire thesis/i });
    expect(label).toHaveAttribute("aria-expanded", "false");
    expect(within(label).getByText("2")).toBeVisible();
    await user.click(label);
    expect(label).toHaveAttribute("aria-expanded", "true");
    expect(within(label).getByText("2")).toBeVisible();
  });

  it("shows × on the active tab and reveals it on hover or focus elsewhere", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    const [alphaClose, , gammaClose] = screen.getAllByRole("button", {
      name: "close folio",
    });
    expect(gammaClose).not.toHaveClass("opacity-0");
    expect(alphaClose).toHaveClass(
      "opacity-0",
      "group-hover:opacity-100",
      "focus-visible:opacity-100",
    );
  });

  it("drops the Vessel tab counter", () => {
    seed(false);
    render(<Sheaf activeTabId="t3" />);
    expect(screen.queryByText(/\d+ tabs/)).toBeNull();
  });
});
