import { assert, describe, expect, it, vi } from "vitest";
import {
  captureFolioHistoryLocation,
  clearFolioHistoryState,
  readFolioHistoryLocation,
  readFolioHistoryRestorationRequest,
  readFolioRestoration,
  registerFolioHistoryCapture,
  requestFolioHistoryRestoration,
  saveFolioRestoration,
} from "./folioRestoration";
import {
  migrateWorkspace,
  type OpenHistoryEntry,
  pushOpenHistory,
  registerWorkspaceTransitionGuard,
  useWorkspaceStore,
} from "./workspace";

describe("pushOpenHistory", () => {
  it("prepends the newest path", () => {
    const out = pushOpenHistory([], "a.md", 1000);
    expect(out).toEqual([{ path: "a.md", openedAt: 1000 }]);
  });

  it("de-duplicates by path, moving the existing entry to front with new time", () => {
    const start: OpenHistoryEntry[] = [
      { path: "a.md", openedAt: 1 },
      { path: "b.md", openedAt: 2 },
    ];
    const out = pushOpenHistory(start, "a.md", 3000);
    expect(out).toEqual([
      { path: "a.md", openedAt: 3000 },
      { path: "b.md", openedAt: 2 },
    ]);
  });

  it("caps the buffer at 32 entries, dropping the oldest", () => {
    let hist: OpenHistoryEntry[] = [];
    for (let i = 0; i < 40; i++) hist = pushOpenHistory(hist, `p${i}.md`, i);
    expect(hist).toHaveLength(32);
    expect(hist[0]).toEqual({ path: "p39.md", openedAt: 39 });
    expect(hist.at(-1)).toEqual({ path: "p8.md", openedAt: 8 });
  });
});

describe("useWorkspaceStore openTab wiring", () => {
  it("records page opens but not graph opens in openHistory", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });

    useWorkspaceStore.getState().openTab("page", "note-a.md", "Note A");
    expect(useWorkspaceStore.getState().openHistory.map((e) => e.path)).toEqual(
      ["note-a.md"],
    );

    useWorkspaceStore.getState().openTab("graph");
    expect(useWorkspaceStore.getState().openHistory.map((e) => e.path)).toEqual(
      ["note-a.md"],
    );
  });

  it("activateTab records page-tab activations in openHistory", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });
    const store = useWorkspaceStore.getState();
    store.addTab({ id: "t1", type: "page", path: "x.md", label: "X" });
    store.addTab({ id: "t2", type: "graph", label: "Graph" });
    useWorkspaceStore.getState().activateTab("t1");
    useWorkspaceStore.getState().activateTab("t2");
    expect(useWorkspaceStore.getState().openHistory.map((e) => e.path)).toEqual(
      ["x.md"],
    );
  });

  it("activateTabFromHistory applies activation without re-entering the guard", () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
          focusBlockId: "block-alpha",
          focusRequestId: "focus-alpha",
        },
        {
          id: "beta",
          type: "page",
          path: "notes/beta.md",
          label: "Beta",
        },
      ],
      activeTabId: "alpha",
      openHistory: [],
      quires: {},
    });
    let guardCalls = 0;
    const unregister = registerWorkspaceTransitionGuard(() => {
      guardCalls += 1;
      return true;
    });

    try {
      useWorkspaceStore.getState().activateTabFromHistory("beta");
    } finally {
      unregister();
    }

    const state = useWorkspaceStore.getState();
    expect(guardCalls).toBe(0);
    expect(state.activeTabId).toBe("beta");
    expect(state.tabs.find((tab) => tab.id === "alpha")).not.toHaveProperty(
      "focusBlockId",
    );
    expect(state.openHistory.map((entry) => entry.path)).toEqual([
      "notes/beta.md",
    ]);
  });

  it("appends a new tab for target.mode 'new' even in replace mode", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
      quires: {},
    });
    const store = useWorkspaceStore.getState();
    store.setNavigationMode("replace");
    store.openTab("page", "a.md", "A");
    store.openTab("page", "b.md", "B", { mode: "new" });
    const tabs = useWorkspaceStore.getState().tabs;
    expect(tabs.map((tab) => tab.path)).toEqual(["a.md", "b.md"]);
    expect(useWorkspaceStore.getState().activeTabId).toBe(tabs[1]?.id);
  });
});

describe("useWorkspaceStore block focus requests", () => {
  it("updates the focus request when reopening an existing page tab", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });
    const store = useWorkspaceStore.getState();
    store.openTab("page", "source.md", "Source");
    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });

    const state = useWorkspaceStore.getState();
    expect(
      state.tabs.find((tab) => tab.id === state.activeTabId)?.focusBlockId,
    ).toBe("abc123DEF0");
  });

  it("sets and clears a focus request on a newly opened page tab", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });

    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });

    const opened = useWorkspaceStore.getState();
    const activeTab = opened.tabs.find((tab) => tab.id === opened.activeTabId);
    expect(activeTab?.focusBlockId).toBe("abc123DEF0");

    assert.isDefined(activeTab);
    useWorkspaceStore.getState().clearTabFocus(activeTab.id);
    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === activeTab.id)
        ?.focusBlockId,
    ).toBeUndefined();
  });

  it("claims each focus request once and permits a later request for the same block", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });
    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });

    const first = useWorkspaceStore.getState().tabs[0];
    assert.isDefined(first.focusRequestId);
    expect(
      useWorkspaceStore.getState().takeTabFocus(first.id, first.focusRequestId),
    ).toEqual({ blockId: "abc123DEF0" });
    expect(
      useWorkspaceStore.getState().takeTabFocus(first.id, first.focusRequestId),
    ).toBeUndefined();

    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });
    const second = useWorkspaceStore.getState().tabs[0];
    expect(second.focusRequestId).not.toBe(first.focusRequestId);
    assert.isDefined(second.focusRequestId);
    expect(
      useWorkspaceStore
        .getState()
        .takeTabFocus(second.id, second.focusRequestId),
    ).toEqual({ blockId: "abc123DEF0" });
  });

  it("replaces a pending block with a heading and claims the passage exactly once", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      navigationMode: "replace",
      openHistory: [],
      quires: {},
    });
    const store = useWorkspaceStore.getState();
    store.openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });
    store.openTab("page", "source.md", "Source", { heading: "研究-1" });
    const tab = useWorkspaceStore.getState().tabs[0];
    expect(tab.focusBlockId).toBeUndefined();
    expect(tab.focusHeading).toBe("研究-1");
    assert.isDefined(tab.focusRequestId);
    expect(store.takeTabFocus(tab.id, tab.focusRequestId)).toEqual({
      heading: "研究-1",
    });
    expect(store.takeTabFocus(tab.id, tab.focusRequestId)).toBeUndefined();
    expect(useWorkspaceStore.getState().tabs[0].focusHeading).toBeUndefined();
    store.openTab("page", "source.md", "Source", { heading: "研究-1" });
    const persisted = JSON.parse(
      localStorage.getItem("clepsydra.workspace") ?? "{}",
    );
    expect(persisted.state.tabs[0].focusHeading).toBeUndefined();
  });

  it("cancels a pending request when another tab is activated", () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "other",
          type: "page",
          path: "other.md",
          label: "Other",
        },
      ],
      activeTabId: "other",
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });
    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });
    const source = useWorkspaceStore
      .getState()
      .tabs.find((tab) => tab.path === "source.md");
    assert.isDefined(source);

    useWorkspaceStore.getState().activateTab("other");

    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === source.id)
        ?.focusBlockId,
    ).toBeUndefined();
    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === source.id)
        ?.focusRequestId,
    ).toBeUndefined();
  });

  it("retains a pending request when an inactive tab closes", () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "other",
          type: "page",
          path: "other.md",
          label: "Other",
        },
      ],
      activeTabId: "other",
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });
    useWorkspaceStore
      .getState()
      .openTab("page", "source.md", "Source", { blockId: "abc123DEF0" });

    useWorkspaceStore.getState().closeTab("other");

    const source = useWorkspaceStore
      .getState()
      .tabs.find((tab) => tab.path === "source.md");
    expect(source?.focusBlockId).toBe("abc123DEF0");
    expect(source?.focusRequestId).toBeDefined();
  });

  it("does not persist transient block focus requests", () => {
    window.localStorage.clear();
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "source",
          type: "page",
          path: "source.md",
          label: "Source",
          focusBlockId: "abc123DEF0",
          focusRequestId: "request-1",
        },
      ],
      activeTabId: "source",
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });

    const persisted = JSON.parse(
      window.localStorage.getItem("clepsydra.workspace") ?? "{}",
    );
    expect(persisted.state.tabs[0].focusBlockId).toBeUndefined();
    expect(persisted.state.tabs[0].focusRequestId).toBeUndefined();
  });
});

describe("useWorkspaceStore clearActiveTab", () => {
  it("clears the active tab without removing any tabs", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
      quires: {},
    });
    const store = useWorkspaceStore.getState();
    store.addTab({ id: "g1", type: "graph", label: "Graph" });
    expect(useWorkspaceStore.getState().activeTabId).toBe("g1");

    useWorkspaceStore.getState().clearActiveTab();

    expect(useWorkspaceStore.getState().activeTabId).toBeNull();
    expect(useWorkspaceStore.getState().tabs).toHaveLength(1);
  });
});

describe("useWorkspaceStore updateTabPath", () => {
  it("updates the target tab's path and leaves other tabs untouched", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });
    const store = useWorkspaceStore.getState();
    store.addTab({ id: "t1", type: "page", path: "notes/x.md", label: "X" });
    store.addTab({ id: "t2", type: "page", path: "notes/y.md", label: "Y" });

    useWorkspaceStore.getState().updateTabPath("t1", "projects/x.md");

    const tabs = useWorkspaceStore.getState().tabs;
    const t1 = tabs.find((t) => t.id === "t1");
    const t2 = tabs.find((t) => t.id === "t2");
    expect(t1?.path).toBe("projects/x.md");
    // label preserved when not supplied
    expect(t1?.label).toBe("X");
    // sibling untouched
    expect(t2?.path).toBe("notes/y.md");
  });

  it("updates the label too when one is supplied", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });
    useWorkspaceStore
      .getState()
      .addTab({ id: "t1", type: "page", path: "notes/x.md", label: "X" });

    useWorkspaceStore.getState().updateTabPath("t1", "projects/x.md", "Moved");

    const t1 = useWorkspaceStore.getState().tabs.find((t) => t.id === "t1");
    expect(t1?.path).toBe("projects/x.md");
    expect(t1?.label).toBe("Moved");
  });

  it("removes the old path from openHistory and adds the new one", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });
    const store = useWorkspaceStore.getState();
    // openTab seeds openHistory for page tabs.
    store.openTab("page", "notes/x.md", "X");
    expect(useWorkspaceStore.getState().openHistory.map((e) => e.path)).toEqual(
      ["notes/x.md"],
    );

    const tabId = useWorkspaceStore.getState().tabs[0].id;
    useWorkspaceStore.getState().updateTabPath(tabId, "projects/x.md");

    const paths = useWorkspaceStore.getState().openHistory.map((e) => e.path);
    expect(paths).toContain("projects/x.md");
    expect(paths).not.toContain("notes/x.md");
  });

  it("preserves mountKey across in-place promotion, clears it on regular repoint, and omits it from persistence", () => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
    });
    const guard = vi.fn(() => true);
    const unregister = registerWorkspaceTransitionGuard(guard);
    try {
      useWorkspaceStore.setState({
        tabs: [
          {
            id: "t1",
            type: "page",
            path: "journals/2026-12-05.md",
            label: "2026-12-05",
          },
        ],
        activeTabId: "t1",
      });

      useWorkspaceStore
        .getState()
        .updateTabPath(
          "t1",
          "journals/20261205.2026-12-05.Ab12Cd34.md",
          "2026-12-05",
          { preserveMount: true },
        );

      expect(guard).not.toHaveBeenCalled();
      expect(useWorkspaceStore.getState().tabs[0]).toMatchObject({
        path: "journals/20261205.2026-12-05.Ab12Cd34.md",
        mountKey: "journals/2026-12-05.md",
      });
      const persisted = useWorkspaceStore.persist
        .getOptions()
        .partialize?.(useWorkspaceStore.getState());
      expect(persisted?.tabs?.[0]).not.toHaveProperty("mountKey");
    } finally {
      unregister();
    }

    useWorkspaceStore
      .getState()
      .updateTabPath("t1", "journals/2026-12-04.md", "2026-12-04");
    expect(useWorkspaceStore.getState().tabs[0]).not.toHaveProperty("mountKey");
  });
});

describe("migrateWorkspace", () => {
  it("adds an empty quires map to v2 state", () => {
    const v2 = { tabs: [], activeTabId: null, openHistory: [] };
    const out = migrateWorkspace(v2, 2);
    expect(out.quires).toEqual({});
    expect(out.openHistory).toEqual([]);
  });

  it("adds both openHistory and quires to v1 state", () => {
    const out = migrateWorkspace({ tabs: [] }, 1);
    expect(out.openHistory).toEqual([]);
    expect(out.quires).toEqual({});
  });

  it("v4 migration preserves supported tab fields and strips obsolete data", () => {
    const migrated = migrateWorkspace(
      {
        tabs: [
          {
            ...pageTab("old", "q1"),
            pageId: "page-old",
            lastActiveAt: 42,
            focusBlockId: "abc123DEF0",
            focusRequestId: "request-1",
            pinned: true,
            unrelatedLegacyKey: "discard",
          },
        ],
        quires: {
          q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
        },
        openHistory: [],
      },
      3,
    );

    expect(migrated.tabs).toStrictEqual([
      {
        id: "old",
        pageId: "page-old",
        type: "page",
        path: "old.md",
        label: "old",
        lastActiveAt: 42,
        quireId: "q1",
        focusBlockId: "abc123DEF0",
        focusRequestId: "request-1",
      },
    ]);
  });
});

function resetStore() {
  useWorkspaceStore.setState({
    tabs: [],
    activeTabId: null,
    navigationMode: "smart",
    openHistory: [],
    quires: {},
  });
}

function pageTab(id: string, quireId?: string) {
  return {
    id,
    type: "page" as const,
    path: `${id}.md`,
    label: id,
    quireId,
  };
}

describe("moveTab drop semantics", () => {
  function arrangeCollapsedDestination() {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("plain"),
        pageTab("q-a", "q1"),
        pageTab("q-b", "q1"),
        pageTab("tail"),
      ],
      activeTabId: "plain",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: true },
      },
    });
  }

  it("places a tab before a target tab by stable ID", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("a"), pageTab("b"), pageTab("c"), pageTab("d")],
      activeTabId: "a",
    });

    useWorkspaceStore
      .getState()
      .moveTab("d", { tabId: "b", position: "before" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["a", "d", "b", "c"]);
    expect(tabs.find((tab) => tab.id === "d")?.quireId).toBeUndefined();
  });

  it("places a tab after a target tab by stable ID", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("a"), pageTab("b"), pageTab("c"), pageTab("d")],
      activeTabId: "a",
    });

    useWorkspaceStore
      .getState()
      .moveTab("a", { tabId: "c", position: "after" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["b", "c", "a", "d"]);
    expect(tabs.find((tab) => tab.id === "a")?.quireId).toBeUndefined();
  });

  it("removes quire membership when moving beside a plain tab", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("q-a", "q1"),
        pageTab("q-b", "q1"),
        pageTab("plain"),
        pageTab("tail"),
      ],
      activeTabId: "q-a",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });

    useWorkspaceStore
      .getState()
      .moveTab("q-a", { tabId: "plain", position: "after" });

    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["q-b", "plain", "q-a", "tail"]);
    expect(tabs.find((tab) => tab.id === "q-a")?.quireId).toBeUndefined();
    expect(tabs.find((tab) => tab.id === "q-b")?.quireId).toBe("q1");
    expect(quires.q1).toBeDefined();
  });

  it("moves a quire member to the ungrouped end", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("q-a", "q1"),
        pageTab("q-b", "q1"),
        pageTab("plain"),
        pageTab("tail"),
      ],
      activeTabId: "q-a",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });

    useWorkspaceStore.getState().moveTab("q-a", { position: "end" });

    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["q-b", "plain", "tail", "q-a"]);
    expect(tabs.find((tab) => tab.id === "q-a")?.quireId).toBeUndefined();
    expect(tabs.find((tab) => tab.id === "q-b")?.quireId).toBe("q1");
    expect(quires.q1).toBeDefined();
  });

  it("joins a target member's quire at the requested position", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("plain"),
        pageTab("q-a", "q1"),
        pageTab("q-b", "q1"),
        pageTab("tail"),
      ],
      activeTabId: "plain",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });

    useWorkspaceStore
      .getState()
      .moveTab("plain", { tabId: "q-b", position: "before" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["q-a", "plain", "q-b", "tail"]);
    expect(tabs.find((tab) => tab.id === "plain")?.quireId).toBe("q1");
  });

  it("moves a tab into a quire at the end of its run", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("plain"),
        pageTab("q-a", "q1"),
        pageTab("q-b", "q1"),
        pageTab("tail"),
      ],
      activeTabId: "plain",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });

    useWorkspaceStore.getState().moveTab("plain", { quireId: "q1" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["q-a", "q-b", "plain", "tail"]);
    expect(tabs.find((tab) => tab.id === "plain")?.quireId).toBe("q1");
  });
  it("expands a collapsed target quire when moving the active tab relative to a member", () => {
    arrangeCollapsedDestination();

    useWorkspaceStore
      .getState()
      .moveTab("plain", { tabId: "q-b", position: "before" });

    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => [tab.id, tab.quireId ?? null])).toEqual([
      ["q-a", "q1"],
      ["plain", "q1"],
      ["q-b", "q1"],
      ["tail", null],
    ]);
    expect(quires.q1.collapsed).toBe(false);
  });

  it("expands a collapsed target quire when moving the active tab directly into it", () => {
    arrangeCollapsedDestination();

    useWorkspaceStore.getState().moveTab("plain", { quireId: "q1" });

    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => [tab.id, tab.quireId ?? null])).toEqual([
      ["q-a", "q1"],
      ["q-b", "q1"],
      ["plain", "q1"],
      ["tail", null],
    ]);
    expect(quires.q1.collapsed).toBe(false);
  });

  it("dissolves the source quire when its final member moves out", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("solo", "q1"), pageTab("plain"), pageTab("tail")],
      activeTabId: "solo",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });

    useWorkspaceStore
      .getState()
      .moveTab("solo", { tabId: "plain", position: "after" });

    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["plain", "solo", "tail"]);
    expect(tabs.find((tab) => tab.id === "solo")?.quireId).toBeUndefined();
    expect(quires.q1).toBeUndefined();
  });

  it("does nothing when a tab targets itself", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("0"), pageTab("1"), pageTab("2")],
      activeTabId: "0",
    });

    useWorkspaceStore
      .getState()
      .moveTab("2", { tabId: "2", position: "after" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["0", "1", "2"]);
    expect(tabs.find((tab) => tab.id === "2")?.quireId).toBeUndefined();
  });

  it("does nothing when the requested position is already effective", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("0"), pageTab("1"), pageTab("2")],
      activeTabId: "0",
    });

    useWorkspaceStore
      .getState()
      .moveTab("1", { tabId: "2", position: "before" });

    const { tabs } = useWorkspaceStore.getState();
    expect(tabs.map((tab) => tab.id)).toEqual(["0", "1", "2"]);
    expect(tabs.find((tab) => tab.id === "1")?.quireId).toBeUndefined();
  });
});

describe("workspace Folio history lifecycle", () => {
  function request(tabId: string, path = `${tabId}.md`) {
    requestFolioHistoryRestoration({
      tabId,
      path,
      locationId: `visit-${tabId}`,
    });
  }
  function seedRecord(tabId: string, path = `${tabId}.md`) {
    const record = {
      tabId,
      path,
      revision: `revision-${tabId}`,
      scrollTop: 10,
      anchor: null,
      focus: null,
    };
    saveFolioRestoration(record);
    const unregister = registerFolioHistoryCapture(tabId, path, () => record);
    captureFolioHistoryLocation(`visit-${tabId}`, tabId, path);
    unregister();
  }

  it("clears a pending history request when its tab closes before restoration", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha"), pageTab("beta")],
      activeTabId: "alpha",
    });
    request("alpha");

    useWorkspaceStore.getState().closeTab("alpha");

    expect(readFolioHistoryRestorationRequest("alpha", "alpha.md")).toBeNull();
  });

  it("cancels a bulk close without removing any tabs or their Folio state", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha"), pageTab("beta"), pageTab("other")],
      activeTabId: "alpha",
    });
    request("alpha");
    seedRecord("alpha");
    seedRecord("beta");
    const before = useWorkspaceStore.getState();
    let guardCalls = 0;
    const unregister = registerWorkspaceTransitionGuard(() => {
      guardCalls += 1;
      return true;
    });

    try {
      useWorkspaceStore.getState().closeTabs(["beta", "alpha", "beta"]);
    } finally {
      unregister();
    }

    expect(guardCalls).toBe(1);
    expect(useWorkspaceStore.getState()).toBe(before);
    expect(readFolioRestoration("alpha", "alpha.md")).not.toBeNull();
    expect(readFolioRestoration("beta", "beta.md")).not.toBeNull();
    expect(
      readFolioHistoryRestorationRequest("alpha", "alpha.md"),
    ).not.toBeNull();
    expect(
      readFolioHistoryLocation("visit-beta", "beta", "beta.md"),
    ).not.toBeNull();
  });

  it("re-evaluates surviving IDs after approval and closes them in one mutation", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha", "q1"), pageTab("beta", "q1"), pageTab("other")],
      activeTabId: "alpha",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
      openHistory: [{ path: "alpha.md", openedAt: 1 }],
    });
    request("alpha");
    for (const id of ["alpha", "beta", "other"]) seedRecord(id);
    let proceed: (() => void) | undefined;
    let guardCalls = 0;
    const unregister = registerWorkspaceTransitionGuard((approve) => {
      guardCalls += 1;
      proceed = approve;
      return true;
    });

    try {
      useWorkspaceStore.getState().closeTabs(["beta", "alpha", "missing"]);
      expect(useWorkspaceStore.getState().tabs).toHaveLength(3);
      useWorkspaceStore.getState().closeTab("beta");
      useWorkspaceStore.setState((state) => ({
        tabs: [...state.tabs, pageTab("new")],
      }));
      const mutations: string[][] = [];
      const unsubscribe = useWorkspaceStore.subscribe((state) => {
        mutations.push(state.tabs.map((tab) => tab.id));
      });
      try {
        assert.isDefined(proceed);
        proceed();
      } finally {
        unsubscribe();
      }
      expect(mutations).toEqual([["other", "new"]]);
    } finally {
      unregister();
    }

    expect(guardCalls).toBe(1);
    const state = useWorkspaceStore.getState();
    expect(state.activeTabId).toBe("other");
    expect(state.quires).toEqual({});
    expect(state.openHistory).toEqual([{ path: "alpha.md", openedAt: 1 }]);
    for (const id of ["alpha", "beta"]) {
      expect(readFolioRestoration(id, `${id}.md`)).toBeNull();
      expect(
        readFolioHistoryLocation(`visit-${id}`, id, `${id}.md`),
      ).toBeNull();
    }
    expect(readFolioHistoryRestorationRequest("alpha", "alpha.md")).toBeNull();
    expect(readFolioRestoration("other", "other.md")).not.toBeNull();
    expect(
      readFolioHistoryLocation("visit-other", "other", "other.md"),
    ).not.toBeNull();
  });

  it("clears pending, latest, and visit state when a tab path changes", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha"), pageTab("other")],
      activeTabId: "other",
    });
    request("alpha");
    seedRecord("alpha");
    seedRecord("other");

    useWorkspaceStore
      .getState()
      .updateTabPath("alpha", "renamed.md", "Renamed");

    expect(readFolioHistoryRestorationRequest("alpha", "alpha.md")).toBeNull();
    expect(readFolioRestoration("alpha", "alpha.md")).toBeNull();
    expect(
      readFolioHistoryLocation("visit-alpha", "alpha", "alpha.md"),
    ).toBeNull();
    expect(readFolioRestoration("other", "other.md")).not.toBeNull();
    expect(
      readFolioHistoryLocation("visit-other", "other", "other.md"),
    ).not.toBeNull();
  });

  it("clears old history identity when replace mode reuses a tab ID", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("slot")],
      activeTabId: "slot",
      navigationMode: "replace",
    });
    request("slot");

    useWorkspaceStore.getState().openTab("page", "replacement.md", "New");

    expect(readFolioHistoryRestorationRequest("slot", "slot.md")).toBeNull();
  });

  it("clears removed tabs during closeOtherTabs while preserving the kept tab", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha"), pageTab("beta")],
      activeTabId: "alpha",
    });
    const unregister = registerFolioHistoryCapture(
      "alpha",
      "alpha.md",
      () => null,
    );
    request("beta");

    useWorkspaceStore.getState().closeOtherTabs("alpha");

    expect(readFolioHistoryRestorationRequest("beta", "beta.md")).toBeNull();
    unregister();
  });

  it("clears every removed quire tab while preserving unrelated history", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        { ...pageTab("alpha"), quireId: "q1" },
        { ...pageTab("beta"), quireId: "q1" },
        pageTab("other"),
      ],
      activeTabId: "other",
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });
    for (const tabId of ["alpha", "beta", "other"]) {
      request(tabId);
      seedRecord(tabId);
    }

    useWorkspaceStore.getState().closeQuireTabs("q1");

    for (const tabId of ["alpha", "beta"]) {
      expect(
        readFolioHistoryRestorationRequest(tabId, `${tabId}.md`),
      ).toBeNull();
      expect(readFolioRestoration(tabId, `${tabId}.md`)).toBeNull();
      expect(
        readFolioHistoryLocation(`visit-${tabId}`, tabId, `${tabId}.md`),
      ).toBeNull();
    }
    expect(
      readFolioHistoryRestorationRequest("other", "other.md"),
    ).not.toBeNull();
    expect(readFolioRestoration("other", "other.md")).not.toBeNull();
    expect(
      readFolioHistoryLocation("visit-other", "other", "other.md"),
    ).not.toBeNull();
  });

  it("atomically removes archived page UUID/path tabs and their Folio state", () => {
    clearFolioHistoryState();
    resetStore();
    const archivedPageId = "page-alpha";
    const archivedPath = "notes/alpha.md";
    const archivedTabIds = ["tab-stale", "tab-current", "tab-path-copy"];
    useWorkspaceStore.setState({
      tabs: [
        {
          ...pageTab("tab-stale", "q1"),
          pageId: archivedPageId,
          path: "notes/legacy-alpha.md",
        },
        {
          ...pageTab("tab-current", "q1"),
          pageId: archivedPageId,
          path: archivedPath,
        },
        {
          ...pageTab("tab-path-copy", "q1"),
          pageId: "page-path-copy",
          path: archivedPath,
        },
        {
          ...pageTab(archivedPageId),
          pageId: "page-survivor",
          path: "other.md",
        },
      ],
      activeTabId: "tab-current",
      openHistory: [
        { path: archivedPath, openedAt: 3 },
        { path: "notes/legacy-alpha.md", openedAt: 2 },
        { path: "other.md", openedAt: 1 },
      ],
      quires: {
        q1: { id: "q1", name: "Q", color: "sepia", collapsed: false },
      },
    });
    const pathByTabId = {
      "tab-stale": "notes/legacy-alpha.md",
      "tab-current": archivedPath,
      "tab-path-copy": archivedPath,
      [archivedPageId]: "other.md",
    };
    for (const [tabId, recordPath] of Object.entries(pathByTabId)) {
      seedRecord(tabId, recordPath);
    }
    request("tab-path-copy", archivedPath);

    useWorkspaceStore
      .getState()
      .closeArchivedPageTabs(archivedPageId, archivedPath);

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual([archivedPageId]);
    expect(state.tabs[0].pageId).toBe("page-survivor");
    expect(state.activeTabId).toBe(archivedPageId);
    expect(state.openHistory).toEqual([{ path: "other.md", openedAt: 1 }]);
    expect(state.quires).toEqual({});
    for (const tabId of archivedTabIds) {
      const recordPath = pathByTabId[tabId as keyof typeof pathByTabId];
      expect(readFolioRestoration(tabId, recordPath)).toBeNull();
      expect(
        readFolioHistoryLocation(`visit-${tabId}`, tabId, recordPath),
      ).toBeNull();
    }
    expect(
      readFolioHistoryRestorationRequest("tab-path-copy", archivedPath),
    ).toBeNull();
    expect(readFolioRestoration(archivedPageId, "other.md")).not.toBeNull();
  });

  it("clears all Folio history during workspace teardown", () => {
    clearFolioHistoryState();
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("alpha")],
      activeTabId: "alpha",
    });
    request("alpha");

    useWorkspaceStore.getState().clearWorkspace();

    expect(useWorkspaceStore.getState().tabs).toEqual([]);
    expect(readFolioHistoryRestorationRequest("alpha", "alpha.md")).toBeNull();
  });
});

describe("quire actions", () => {
  it("creates one quire from live pages in workspace order across source quires", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("a", "q1"),
        pageTab("keep", "q1"),
        { id: "graph", type: "graph", label: "Graph" },
        pageTab("b", "q2"),
        pageTab("c", "q2"),
        pageTab("tail"),
      ],
      activeTabId: "c",
      quires: {
        q1: { id: "q1", name: "First", color: "sepia", collapsed: true },
        q2: { id: "q2", name: "Second", color: "slate", collapsed: false },
      },
    });

    useWorkspaceStore
      .getState()
      .createQuire(["c", "graph", "missing", "a", "b", "a"], " Research ");

    const state = useWorkspaceStore.getState();
    const created = Object.values(state.quires).find(
      (quire) => quire.name === "Research",
    );
    assert.isDefined(created);
    expect(created.collapsed).toBe(false);
    expect(state.tabs.map((tab) => tab.id)).toEqual([
      "a",
      "b",
      "c",
      "keep",
      "graph",
      "tail",
    ]);
    expect(
      state.tabs.filter((tab) => tab.quireId === created.id).map((tab) => tab.id),
    ).toEqual(["a", "b", "c"]);
    expect(state.tabs.find((tab) => tab.id === "graph")?.quireId).toBeUndefined();
    expect(state.quires.q1).toMatchObject({ collapsed: true });
    expect(state.quires.q2).toBeUndefined();
    expect(state.activeTabId).toBe("c");
  });

  it("does not create a quire for an empty, graph-only, or stale selection", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("page"), { id: "graph", type: "graph", label: "Graph" }],
      activeTabId: "page",
    });
    const before = useWorkspaceStore.getState();
    useWorkspaceStore.getState().createQuire([], "Empty");
    useWorkspaceStore.getState().createQuire(["graph", "missing"], "Invalid");
    expect(useWorkspaceStore.getState()).toBe(before);
  });

  it("createQuire assigns membership and rotates colors", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1"), pageTab("t2")],
      activeTabId: "t1",
    });
    useWorkspaceStore.getState().createQuire(["t1"], "thesis");
    useWorkspaceStore.getState().createQuire(["t2"], "garden");

    const { tabs, quires } = useWorkspaceStore.getState();
    const list = Object.values(quires);
    expect(list.map((q) => q.name).sort()).toEqual(["garden", "thesis"]);
    expect(new Set(list.map((q) => q.color)).size).toBe(2);
    expect(tabs.find((t) => t.id === "t1")?.quireId).toBe(
      list.find((q) => q.name === "thesis")?.id,
    );
  });

  it("moves selected pages after existing members in workspace order and prunes empty sources", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("a", "source"),
        pageTab("keep", "source"),
        pageTab("existing-a", "target"),
        pageTab("existing-b", "target"),
        { id: "graph", type: "graph", label: "Graph" },
        pageTab("b", "emptied"),
        pageTab("c", "emptied"),
        pageTab("tail"),
      ],
      activeTabId: "c",
      quires: {
        source: {
          id: "source",
          name: "Source",
          color: "sepia",
          collapsed: true,
        },
        target: {
          id: "target",
          name: "Target",
          color: "slate",
          collapsed: true,
        },
        emptied: {
          id: "emptied",
          name: "Emptied",
          color: "madder",
          collapsed: false,
        },
      },
    });

    useWorkspaceStore
      .getState()
      .addTabsToQuire(
        ["c", "existing-b", "graph", "missing", "b", "a", "a"],
        "target",
      );

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual([
      "keep",
      "existing-a",
      "existing-b",
      "a",
      "b",
      "c",
      "graph",
      "tail",
    ]);
    expect(
      state.tabs.filter((tab) => tab.quireId === "target").map((tab) => tab.id),
    ).toEqual(["existing-a", "existing-b", "a", "b", "c"]);
    expect(state.tabs.find((tab) => tab.id === "graph")?.quireId).toBeUndefined();
    expect(state.quires.emptied).toBeUndefined();
    expect(state.quires.source.collapsed).toBe(true);
    expect(state.quires.target.collapsed).toBe(false);
    expect(state.activeTabId).toBe("c");
  });

  it("ignores invalid group targets and selections without live page tabs", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("member", "q1"),
        pageTab("page"),
        { id: "graph", type: "graph", label: "Graph" },
      ],
      activeTabId: "page",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });
    const before = useWorkspaceStore.getState();
    useWorkspaceStore.getState().addTabsToQuire(["page"], "missing");
    useWorkspaceStore.getState().addTabsToQuire(["graph", "missing"], "q1");
    useWorkspaceStore.getState().addTabsToQuire([], "q1");
    expect(useWorkspaceStore.getState()).toBe(before);

    useWorkspaceStore.getState().addTabsToQuire(["member", "member"], "q1");
    expect(useWorkspaceStore.getState()).toBe(before);
  });

  it("keeps a collapsed target closed when moving only inactive pages", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("member", "q1"), pageTab("move"), pageTab("active")],
      activeTabId: "active",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });

    useWorkspaceStore.getState().addTabsToQuire(["move"], "q1");

    expect(useWorkspaceStore.getState().quires.q1.collapsed).toBe(true);
    expect(useWorkspaceStore.getState().activeTabId).toBe("active");
    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === "move")?.quireId,
    ).toBe("q1");
  });

  it("addTabsToQuire gathers the tab into the quire run", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2"), pageTab("t3", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().addTabsToQuire(["t2"], "q1");
    expect(useWorkspaceStore.getState().tabs.map((t) => t.id)).toEqual([
      "t1",
      "t3",
      "t2",
    ]);
  });

  it("addTabsToQuire is a no-op when the tab is already a member", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2", "q1"), pageTab("t3")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().addTabsToQuire(["t1"], "q1");
    expect(useWorkspaceStore.getState().tabs.map((t) => t.id)).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
  });

  it("addTabsToQuire expands a collapsed quire when adding the active tab", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2")],
      activeTabId: "t2",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });
    useWorkspaceStore.getState().addTabsToQuire(["t2"], "q1");
    expect(useWorkspaceStore.getState().quires.q1.collapsed).toBe(false);
  });

  it("removeTabFromQuire dissolves the quire when it empties", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().removeTabFromQuire("t1");
    const { tabs, quires } = useWorkspaceStore.getState();
    expect(tabs[0].quireId).toBeUndefined();
    expect(quires.q1).toBeUndefined();
  });

  it("toggleQuireCollapse moves activation off a hidden active tab", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2", "q1"), pageTab("t3")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().toggleQuireCollapse("q1");
    const state = useWorkspaceStore.getState();
    expect(state.quires.q1.collapsed).toBe(true);
    expect(state.activeTabId).toBe("t3");
  });

  it("toggleQuireCollapse nulls activation when nothing stays visible", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().toggleQuireCollapse("q1");
    expect(useWorkspaceStore.getState().activeTabId).toBeNull();
  });

  it("closeQuireTabs activates the nearest remaining visible tab", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("left"),
        pageTab("q1-a", "q1"),
        pageTab("q1-b", "q1"),
        pageTab("hidden", "q2"),
        pageTab("right"),
      ],
      activeTabId: "q1-a",
      quires: {
        q1: { id: "q1", name: "Q1", color: "sepia", collapsed: false },
        q2: { id: "q2", name: "Q2", color: "slate", collapsed: true },
      },
    });

    useWorkspaceStore.getState().closeQuireTabs("q1");

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual([
      "left",
      "hidden",
      "right",
    ]);
    expect(state.quires.q1).toBeUndefined();
    expect(state.activeTabId).toBe("right");
  });

  it("ungroupQuire strips membership and deletes the record", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().ungroupQuire("q1");
    const state = useWorkspaceStore.getState();
    expect(state.tabs.every((t) => t.quireId === undefined)).toBe(true);
    expect(state.quires.q1).toBeUndefined();
  });

  it("renameQuire and recolorQuire update the record", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().renameQuire("q1", "renamed");
    useWorkspaceStore.getState().recolorQuire("q1", "madder");
    const q = useWorkspaceStore.getState().quires.q1;
    expect(q.name).toBe("renamed");
    expect(q.color).toBe("madder");
  });

  it("activateTab auto-expands a collapsed quire containing the target tab", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2")],
      activeTabId: "t2",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });
    useWorkspaceStore.getState().activateTab("t1");
    const state = useWorkspaceStore.getState();
    expect(state.activeTabId).toBe("t1");
    expect(state.quires.q1.collapsed).toBe(false);
  });
});

describe("closeAllTabs", () => {
  it("closes every tab, nulls activation, and prunes empty quires", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1"), pageTab("t2", "q1"), pageTab("t3", "q1")],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });

    useWorkspaceStore.getState().closeAllTabs();

    const state = useWorkspaceStore.getState();
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.quires).toEqual({});
  });

  it("preserves openHistory", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1"), pageTab("t2")],
      activeTabId: "t1",
      openHistory: [
        { path: "t1.md", openedAt: 2 },
        { path: "t2.md", openedAt: 1 },
      ],
    });

    useWorkspaceStore.getState().closeAllTabs();

    expect(useWorkspaceStore.getState().openHistory).toEqual([
      { path: "t1.md", openedAt: 2 },
      { path: "t2.md", openedAt: 1 },
    ]);
  });

  it("is a no-op on an empty workspace", () => {
    resetStore();
    const before = useWorkspaceStore.getState();

    expect(() => useWorkspaceStore.getState().closeAllTabs()).not.toThrow();

    const after = useWorkspaceStore.getState();
    expect(after.tabs).toEqual([]);
    expect(after.activeTabId).toBeNull();
    expect(after.quires).toEqual(before.quires);
    expect(after.openHistory).toEqual(before.openHistory);
  });
});

describe("openTab quire integration", () => {
  it("a new tab inherits the active tab's quire and lands at the end of the run", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2", "q1"), pageTab("t3")],
      activeTabId: "t1",
      navigationMode: "smart",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().openTab("page", "new.md", "New");
    const { tabs } = useWorkspaceStore.getState();
    const created = tabs.find((t) => t.path === "new.md");
    expect(created?.quireId).toBe("q1");
    expect(tabs.map((t) => t.path)).toEqual([
      "t1.md",
      "t2.md",
      "new.md",
      "t3.md",
    ]);
  });

  it("does not inherit when the active tab is ungrouped", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1")],
      activeTabId: "t1",
      navigationMode: "smart",
    });
    useWorkspaceStore.getState().openTab("page", "new.md", "New");
    expect(
      useWorkspaceStore.getState().tabs.find((t) => t.path === "new.md")
        ?.quireId,
    ).toBeUndefined();
  });

  it("replace mode keeps the slot's quire membership", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1")],
      activeTabId: "t1",
      navigationMode: "replace",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().openTab("page", "other.md", "Other");
    const t1 = useWorkspaceStore.getState().tabs.find((t) => t.id === "t1");
    expect(t1?.path).toBe("other.md");
    expect(t1?.quireId).toBe("q1");
  });

  it("focusing an existing tab hidden in a collapsed quire auto-expands it", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2")],
      activeTabId: "t2",
      navigationMode: "smart",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });
    useWorkspaceStore.getState().openTab("page", "t1.md");
    const state = useWorkspaceStore.getState();
    expect(state.activeTabId).toBe("t1");
    expect(state.quires.q1.collapsed).toBe(false);
  });

  it("graph tabs never inherit a quire", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1")],
      activeTabId: "t1",
      navigationMode: "smart",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().openTab("graph");
    expect(
      useWorkspaceStore.getState().tabs.find((t) => t.type === "graph")
        ?.quireId,
    ).toBeUndefined();
  });
});

describe("visibility-aware closing", () => {
  it("bulk close anchors fallback at the active tab after removing earlier tabs", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("early"),
        pageTab("left"),
        pageTab("active"),
        pageTab("hidden", "q1"),
        pageTab("right"),
        pageTab("far"),
      ],
      activeTabId: "active",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });

    useWorkspaceStore.getState().closeTabs(["active", "early", "missing"]);

    expect(useWorkspaceStore.getState().tabs.map((tab) => tab.id)).toEqual([
      "left",
      "hidden",
      "right",
      "far",
    ]);
    expect(useWorkspaceStore.getState().activeTabId).toBe("right");
  });

  it("bulk close falls back left, then to no active tab when only hidden tabs remain", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("left"),
        pageTab("active"),
        pageTab("hidden", "q1"),
        { id: "graph", type: "graph", label: "Graph" },
      ],
      activeTabId: "active",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });

    useWorkspaceStore.getState().closeTabs(["active", "graph"]);
    expect(useWorkspaceStore.getState().activeTabId).toBe("left");
    useWorkspaceStore.getState().closeTabs(["left"]);
    expect(useWorkspaceStore.getState().activeTabId).toBeNull();
    expect(useWorkspaceStore.getState().tabs.map((tab) => tab.id)).toEqual([
      "hidden",
    ]);
    useWorkspaceStore.getState().closeTabs(["hidden", "hidden"]);
    expect(useWorkspaceStore.getState().tabs).toEqual([]);
    expect(useWorkspaceStore.getState().quires).toEqual({});
  });

  it("bulk close leaves an unselected active tab intact and ignores stale IDs", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("active"), pageTab("other")],
      activeTabId: "active",
    });
    let guardCalls = 0;
    const unregister = registerWorkspaceTransitionGuard(() => {
      guardCalls += 1;
      return true;
    });
    try {
      const before = useWorkspaceStore.getState();
      useWorkspaceStore.getState().closeTabs(["missing"]);
      expect(useWorkspaceStore.getState()).toBe(before);
      useWorkspaceStore.getState().closeTabs(["other", "other", "missing"]);
    } finally {
      unregister();
    }
    expect(guardCalls).toBe(0);
    expect(useWorkspaceStore.getState().activeTabId).toBe("active");
    expect(useWorkspaceStore.getState().tabs.map((tab) => tab.id)).toEqual([
      "active",
    ]);
  });

  it("closeTab skips hidden neighbors when re-homing activation", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("t1"),
        pageTab("t2", "q1"),
        pageTab("t3", "q1"),
        pageTab("t4"),
      ],
      activeTabId: "t1",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: true } },
    });
    useWorkspaceStore.getState().closeTab("t1");
    expect(useWorkspaceStore.getState().activeTabId).toBe("t4");
  });

  it("closeTab dissolves a quire when its last member closes", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [pageTab("t1", "q1"), pageTab("t2")],
      activeTabId: "t2",
      quires: { q1: { id: "q1", name: "Q", color: "sepia", collapsed: false } },
    });
    useWorkspaceStore.getState().closeTab("t1");
    expect(useWorkspaceStore.getState().quires.q1).toBeUndefined();
  });

  it("closeOtherTabs activates the sole survivor and retains its focus request", () => {
    resetStore();
    useWorkspaceStore.setState({
      tabs: [
        pageTab("active"),
        {
          ...pageTab("survivor"),
          focusBlockId: "abc123DEF0",
          focusRequestId: "request-1",
        },
      ],
      activeTabId: "active",
    });

    useWorkspaceStore.getState().closeOtherTabs("survivor");

    const state = useWorkspaceStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(["survivor"]);
    expect(state.activeTabId).toBe("survivor");
    expect(state.tabs[0].focusBlockId).toBe("abc123DEF0");
    expect(state.tabs[0].focusRequestId).toBe("request-1");
  });
});
