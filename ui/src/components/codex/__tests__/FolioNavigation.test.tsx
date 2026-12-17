import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type RefObject,
  StrictMode,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import "./FolioProperties.mock";
import { createEditor, type Descendant, type Editor, Transforms } from "slate";
import { Editable, Slate, withReact } from "slate-react";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

// The rail calendar queries the index; Folio mounts here without a QueryClient.
vi.mock("#/components/calendar/FolioCalendarSection", () => ({
  FolioCalendarSection: () => null,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal()),
  useIsMutating: () => 0,
  useQueryClient: () => ({
    getMutationCache: () => ({ subscribe: () => () => {} }),
  }),
}));
vi.mock("#/components/FeatureFlagsProvider", () => ({
  useFeatureFlags: () => ({ academic: true, feeds: true }),
}));

import { CodexFrame } from "#/components/codex/CodexFrame";
import { Constellation } from "#/components/codex/Constellation";
import { Folio } from "#/components/codex/Folio";
import {
  type GazetteerSearch,
  validateGazetteerSearch,
} from "#/components/codex/gazetteer-filter";
import { IndexHealthPanel } from "#/components/settings/IndexHealthPanel";
import { renderElement } from "#/editor/elements/renderElement";
import { withSchema } from "#/editor/schema/withSchema";
import type { CustomEditor } from "#/editor/types";
import {
  registerFolioHistoryTraversalGuard,
  useFolioHistoryController,
} from "#/hooks/useFolioHistoryNavigation";
import { GlobalShortcuts } from "#/hooks/useGlobalShortcuts";
import { useOpenTab } from "#/hooks/useOpenTab";
import { useConstellationStore } from "#/store/constellation";
import * as folioRestorationStore from "#/store/folioRestoration";
import {
  clearFolioHistoryState,
  clearFolioRestoration,
  readFolioHistoryDestination,
  readFolioHistoryLocation,
  readFolioHistoryRestorationRequest,
} from "#/store/folioRestoration";
import { useUiStore } from "#/store/ui";
import { useWorkspaceStore } from "#/store/workspace";

// Folio reads embed renders from the query cache; these tests mount it without a QueryClient.
vi.mock("#/components/codex/useEmbedTocExpander", () => ({
  useEmbedTocExpander: () => undefined,
}));

const {
  editorCapture,
  editorMountCount,
  mobileLayout,
  mutatePage,
  pageEditorState,
  showIndexHealth,
  refetchPage,
} = vi.hoisted(() => ({
  editorCapture: { current: null as CustomEditor | null },
  editorMountCount: { current: 0 },
  mobileLayout: { current: true },
  mutatePage: vi.fn().mockResolvedValue(undefined),
  pageEditorState: {
    body: "Focused source block ^abc123DEF0\n",
    error: null as Error | null,
    isLoading: false,
    kind: "NOTE",
    listeners: new Set<() => void>(),
    revision: "revision-a",
    version: 0,
  },
  showIndexHealth: { current: false },
  refetchPage: vi.fn(),
}));

function publishPageState(
  next: Partial<
    Pick<
      typeof pageEditorState,
      "body" | "error" | "isLoading" | "kind" | "revision"
    >
  >,
) {
  Object.assign(pageEditorState, next);
  pageEditorState.version += 1;
  for (const listener of pageEditorState.listeners) listener();
}

vi.mock("#/hooks/useMobileLayout", () => ({
  useMobileLayout: () => mobileLayout.current,
}));
vi.mock("#/api/index", () => ({
  useBacklinks: () => ({ data: undefined }),
  useUnlinkedMentions: () => ({ data: [] }),
  useOutlinks: () => ({ data: undefined }),
  useSimilar: () => ({ data: undefined }),
  useTags: () => ({ data: [] }),
  useStats: () => ({ data: undefined, isError: false }),
  useIndexWarnings: () => ({ data: [], isPending: false, error: null }),
  useRebuildIndex: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTagSuggestions: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useGraph: () => ({
    data: {
      nodes: [
        {
          id: "alpha-id",
          path: "notes/alpha.md",
          title: "Alpha",
          kind: "NOTE",
        },
        { id: "beta-id", path: "notes/beta.md", title: "Beta", kind: "NOTE" },
        {
          id: "daily-id",
          path: "journals/2026-08-08.md",
          title: "Daily",
          kind: "JOURNAL",
        },
        {
          id: "orphan-id",
          path: "notes/orphan.md",
          title: "Orphan",
          kind: "NOTE",
        },
      ],
      edges: [
        { source: "alpha-id", target: "beta-id", kind: "wikilink" },
        { source: "beta-id", target: "daily-id", kind: "wikilink" },
      ],
    },
    isLoading: false,
  }),
}));
vi.mock("#/api/attachments", async (importOriginal) => ({
  ...(await importOriginal()),
  useUploadAttachment: () => ({
    mutateAsync: () => {
      throw new Error("Unexpected attachment upload in isolated Folio test.");
    },
  }),
}));
vi.mock("#/api/pages", () => ({
  useAssignPage: () => ({ mutate: vi.fn() }),
  usePage: (path: string) => {
    const pageStateVersion = useSyncExternalStore(
      (listener) => {
        pageEditorState.listeners.add(listener);
        return () => pageEditorState.listeners.delete(listener);
      },
      () => pageEditorState.version,
      () => pageEditorState.version,
    );
    const data = useMemo(() => {
      void pageStateVersion;
      return pageEditorState.isLoading
        ? undefined
        : {
            path,
            canonical_name:
              path.split("/").at(-1)?.replace(/\.md$/, "") ?? path,
            body: pageEditorState.body,
            revision: pageEditorState.revision,
            kind: pageEditorState.kind,
            inferred: false,
            project: null,
            encrypted: false,
            conversation: null,
            meta: {
              id: `page:${path}`,
              title: "Alpha",
              tags: ["mobile"],
              aliases: [],
              created_at: "2026-08-08T00:00:00Z",
              updated_at: "2026-08-08T00:00:00Z",
            },
          };
    }, [pageStateVersion, path]);
    return {
      data,
      isLoading: pageEditorState.isLoading,
      error: pageEditorState.error,
      refetch: refetchPage,
    };
  },
  useUpdatePage: () => ({
    mutateAsync: mutatePage,
  }),
}));
vi.mock("#/api/journal", () => ({
  useJournalToday: () => ({ data: null, isLoading: false }),
  useJournalEditorOptions: () => undefined,
}));
vi.mock("#/api/aiJournal", () => ({
  useAiJournalToday: () => ({ data: null, isLoading: false }),
}));
vi.mock("#/crypto/EncryptionProvider", () => ({
  useOptionalEncryptionActions: () => ({ lock: vi.fn() }),
  useOptionalEncryptionStatus: () => null,
}));
vi.mock("#/components/ThemeProvider", () => ({
  useTheme: () => ({
    toggle: vi.fn(),
    resolvedTheme: "light",
  }),
}));
vi.mock("#/components/page-tree/PageActionsMenu", () => ({
  PageActionsMenu: ({
    path,
    onArchived,
  }: {
    path: string;
    onArchived: (archived: { page_id: string; original_path: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onArchived({
          page_id: `page:${path}`,
          original_path: path,
        })
      }
    >
      Complete page archival
    </button>
  ),
}));
vi.mock("#/components/page-tree/FolderActionsMenu", () => ({
  FolderActionsMenu: () => null,
}));
vi.mock("#/hooks/useVaultEvents", () => ({
  useVaultEvents: () => "connected",
}));
vi.mock("#/lib/useProjects", () => ({ useProjects: () => [] }));
vi.mock("#/components/ForceGraph", () => ({
  ForceGraph: () => <div role="img" aria-label="Constellation graph" />,
  KindGlyph: () => null,
}));
vi.mock("#/components/codex/useScrollSpy", () => ({
  useScrollSpy: () => ({ activeIndex: -1, scrollTo: vi.fn() }),
}));
vi.mock("#/editor/SlateEditor", () => ({
  SlateEditor: ({
    initialValue,
    onChange,
    readOnly = false,
    editorRef,
  }: {
    initialValue: Descendant[];
    onChange: (value: Descendant[], editor: Editor) => void;
    readOnly?: boolean;
    editorRef?: RefObject<CustomEditor | null>;
  }) => {
    const editor = useMemo(() => {
      editorMountCount.current += 1;
      return withReact(withSchema(createEditor()));
    }, []);
    if (editorRef) editorRef.current = editor;
    editorCapture.current = editorRef ? editor : null;
    useEffect(
      () => () => {
        if (editorRef?.current === editor) editorRef.current = null;
        if (editorCapture.current === editor) editorCapture.current = null;
      },
      [editor, editorRef],
    );
    return (
      <Slate
        editor={editor}
        initialValue={initialValue}
        onChange={(value) => onChange(value, editor)}
      >
        <Editable
          aria-label="Page body"
          readOnly={readOnly}
          renderElement={renderElement}
        />
      </Slate>
    );
  },
}));

function OpenAlpha({ origin, blockId }: { origin: string; blockId?: string }) {
  const openTab = useOpenTab();
  return (
    <button
      type="button"
      onClick={() =>
        openTab(
          "page",
          "notes/alpha.md",
          "Alpha",
          blockId ? { blockId } : undefined,
        )
      }
    >
      Open Alpha from {origin}
    </button>
  );
}

function HistoryControls() {
  const openTab = useOpenTab();
  return (
    <div>
      <button
        type="button"
        onClick={() => openTab("page", "notes/alpha.md", "Alpha")}
      >
        Visit Alpha
      </button>
      <button
        type="button"
        onClick={() => openTab("page", "notes/beta.md", "Beta")}
      >
        Visit Beta
      </button>
      <button type="button" onClick={() => openTab("graph")}>
        Visit graph
      </button>
    </div>
  );
}

function AtriumOrigin() {
  return (
    <CodexFrame>
      <section>
        <h1>Atrium origin</h1>
        <OpenAlpha origin="Atrium" />
        <OpenAlpha origin="source reference" blockId="abc123DEF0" />
      </section>
    </CodexFrame>
  );
}

function GazetteerOrigin() {
  const search = useSearch({ strict: false }) as GazetteerSearch;
  return (
    <section>
      <h1>Gazetteer origin</h1>
      <p>
        {search.q} · {search.tags?.join(",")} · {search.sort} · page{" "}
        {search.page}
      </p>
      <OpenAlpha origin="Gazetteer" />
    </section>
  );
}
function RepairsOrigin() {
  return <h1>Reference repairs</h1>;
}

function Workspace() {
  const tabs = useWorkspaceStore((state) => state.tabs);
  useFolioHistoryController();
  const activeTabId = useWorkspaceStore((state) => state.activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const content =
    activeTab?.type === "graph" ? (
      <Constellation />
    ) : activeTab?.type === "page" && activeTab.path ? (
      <Folio tabId={activeTab.id} path={activeTab.path} />
    ) : (
      <p>No active workspace tab</p>
    );

  return (
    <>
      <HistoryControls />
      <GlobalShortcuts />
      {showIndexHealth.current ? <IndexHealthPanel /> : null}
      <CodexFrame>{content}</CodexFrame>
    </>
  );
}

function renderNavigation(initialEntry: string, strictMode = false) {
  const rootRoute = createRootRoute({ component: Outlet });
  const atriumRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: AtriumOrigin,
  });
  const gazetteerRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/gazetteer",
    validateSearch: validateGazetteerSearch,
    component: GazetteerOrigin,
  });
  const workspaceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workspace",
    staticData: { codexView: "workspace" },
    component: Workspace,
  });
  const repairsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/repairs",
    component: RepairsOrigin,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      atriumRoute,
      repairsRoute,
      gazetteerRoute,
      workspaceRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });

  const provider = <RouterProvider router={router} />;
  render(strictMode ? <StrictMode>{provider}</StrictMode> : provider);
  return router;
}

function pageTabStillExists() {
  return useWorkspaceStore
    .getState()
    .tabs.some((tab) => tab.type === "page" && tab.path === "notes/alpha.md");
}

function seedHistoryTabs(activeTabId: "alpha" | "beta" | "graph" = "alpha") {
  useWorkspaceStore.setState({
    tabs: [
      {
        id: "alpha",
        type: "page",
        path: "notes/alpha.md",
        label: "Alpha",
      },
      {
        id: "beta",
        type: "page",
        path: "notes/beta.md",
        label: "Beta",
      },
      { id: "graph", type: "graph", label: "Graph" },
    ],
    activeTabId,
  });
}

function activePagePath() {
  const workspace = useWorkspaceStore.getState();
  return workspace.tabs.find((tab) => tab.id === workspace.activeTabId)?.path;
}

function currentFolioScroller() {
  const editor = screen.getByRole("textbox", { name: "Page body" });
  const scrollContainer =
    editor.closest<HTMLDivElement>(".cl-noscroll.overflow-y-auto") ??
    editor.closest<HTMLDivElement>(".cl-noscroll.overflow-auto");
  if (!scrollContainer) throw new Error("Expected mobile Folio scroller");
  return scrollContainer;
}

function setFolioPosition(scrollTop: number, offset: number) {
  const editor = editorCapture.current;
  if (!editor) throw new Error("Expected the hydrated Slate editor");
  currentFolioScroller().scrollTop = scrollTop;
  act(() => {
    Transforms.select(editor, {
      anchor: { path: [0, 0], offset },
      focus: { path: [0, 0], offset },
    });
  });
}

async function expectFolioPosition(
  path: string,
  scrollTop: number,
  offset: number,
) {
  await waitFor(() => expect(activePagePath()).toBe(path));
  await screen.findByRole("textbox", { name: "Page body" });
  await waitFor(() => expect(currentFolioScroller().scrollTop).toBe(scrollTop));
  await waitFor(() =>
    expect(editorCapture.current?.selection).toEqual({
      anchor: { path: [0, 0], offset },
      focus: { path: [0, 0], offset },
    }),
  );
}

describe("mobile Folio Back", () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    window.scrollTo = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    scrollIntoView.mockReset();
    mobileLayout.current = true;
    showIndexHealth.current = false;
    editorCapture.current = null;
    editorMountCount.current = 0;
    clearFolioRestoration("alpha");
    clearFolioRestoration("beta");
    clearFolioRestoration("other");
    clearFolioHistoryState();
    pageEditorState.body = "Focused source block ^abc123DEF0\n";
    pageEditorState.isLoading = false;
    pageEditorState.kind = "NOTE";
    pageEditorState.listeners.clear();
    pageEditorState.error = null;
    pageEditorState.revision = "revision-a";
    pageEditorState.version = 0;
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      navigationMode: "new",
      openHistory: [],
      quires: {},
    });
    useConstellationStore.setState({
      selectedAnchorId: null,
      depth: null,
      hiddenKinds: [],
      propertyRefsVisible: true,
      selectedNodeId: null,
      focusHops: 1,
      groupBy: "none",
      orphansVisible: true,
      mode: "graph",
    });
  });

  it("keeps Slate selection and focus after fetched content bumps the editor revision", async () => {
    const user = userEvent.setup();
    pageEditorState.isLoading = true;
    const router = renderNavigation("/");

    await user.click(
      await screen.findByRole("button", {
        name: "Open Alpha from source reference",
      }),
    );
    await screen.findByText(/^Fetching notes\/alpha\.md…$/);
    act(() => publishPageState({ isLoading: false }));

    await screen.findByText("Focused source block");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    const editor = editorCapture.current;
    expect(editor?.selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Page body" })).toHaveFocus(),
    );
    expect(router.state.location.pathname).toBe("/workspace");
    expect(editorMountCount.current).toBeGreaterThanOrEqual(2);
    const state = useWorkspaceStore.getState();
    expect(
      state.tabs.find((tab) => tab.id === state.activeTabId)?.focusBlockId,
    ).toBeUndefined();
  });

  it("focuses the retained local tree when a dirty editor rejects a newer server revision", async () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");
    await waitFor(() =>
      expect(editorMountCount.current).toBeGreaterThanOrEqual(2),
    );
    const editor = editorCapture.current;
    if (!editor) throw new Error("Expected the hydrated Slate editor");

    act(() => {
      Transforms.insertText(editor, "Local ", {
        at: { path: [0, 0], offset: 0 },
      });
    });
    await screen.findByText("Local Focused source block");
    act(() =>
      publishPageState({
        body: "Server replacement ^abc123DEF0\n",
        revision: "revision-b",
      }),
    );
    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(editorCapture.current).toBe(editor);
    expect(editor.selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });
    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === "alpha")
        ?.focusBlockId,
    ).toBeUndefined();
  });

  it("consumes a focus request while a retained-data terminal error shows the error panel", async () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");
    const editor = editorCapture.current;
    if (!editor) throw new Error("Expected the hydrated Slate editor");
    act(() => {
      Transforms.insertText(editor, "Local ", {
        at: { path: [0, 0], offset: 0 },
      });
    });
    await screen.findByText("Local Focused source block");

    act(() =>
      publishPageState({
        body: "Retained server body ^abc123DEF0\n",
        error: new Error("Refetch failed"),
        revision: "revision-b",
      }),
    );
    await screen.findByText("Folio hit an error.");
    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() =>
      expect(
        useWorkspaceStore.getState().tabs.find((tab) => tab.id === "alpha")
          ?.focusBlockId,
      ).toBeUndefined(),
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("focuses a source block when reopening an existing page tab", async () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(editorCapture.current?.selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Page body" })).toHaveFocus(),
    );
    expect(
      useWorkspaceStore.getState().tabs.find((tab) => tab.id === "alpha")
        ?.focusBlockId,
    ).toBeUndefined();
  });

  it("focuses a fenced code block loaded from real Markdown", async () => {
    pageEditorState.body =
      "```typescript\nconst answer = 42;\n^abc123DEF0\n```\n";
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("const answer = 42;");

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(
      document.querySelector('[data-block-id="abc123DEF0"]'),
    ).not.toBeNull();
    expect(editorCapture.current?.selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });
  });

  it("moves the editable caret to the same duplicate heading addressed by a preview", async () => {
    pageEditorState.body =
      "## 研究 Café\n\nEarlier context\n\n## 研究 Café\n\nAddressed context\n";
    useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
      heading: "研究-café-1",
    });
    renderNavigation("/workspace");
    await screen.findByText("Addressed context");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(editorCapture.current?.selection).toEqual({
      anchor: { path: [2, 0], offset: 0 },
      focus: { path: [2, 0], offset: 0 },
    });
    expect(useWorkspaceStore.getState().tabs[0].focusHeading).toBeUndefined();
  });

  it("claims a StrictMode focus request once and accepts a later request for the same block", async () => {
    useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
      blockId: "abc123DEF0",
    });
    renderNavigation("/workspace", true);

    await screen.findByText("Focused source block");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
  });

  it("does not revive a loading focus request after another tab supersedes it", async () => {
    pageEditorState.isLoading = true;
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "other",
          type: "page",
          path: "notes/other.md",
          label: "Other",
        },
      ],
      activeTabId: "other",
    });
    useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
      blockId: "abc123DEF0",
    });
    renderNavigation("/workspace");
    await screen.findByText(/^Fetching notes\/alpha\.md…$/);

    act(() => useWorkspaceStore.getState().activateTab("other"));
    pageEditorState.isLoading = false;
    const alphaTab = useWorkspaceStore
      .getState()
      .tabs.find((tab) => tab.path === "notes/alpha.md");
    assert.isDefined(alphaTab);
    act(() => useWorkspaceStore.getState().activateTab(alphaTab.id));

    await screen.findByText("Focused source block");
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(
      useWorkspaceStore
        .getState()
        .tabs.find((tab) => tab.path === "notes/alpha.md")?.focusBlockId,
    ).toBeUndefined();
  });

  it("focuses the DOM block without changing Slate selection in read-only mode", async () => {
    pageEditorState.kind = "AI_CONVERSATION";
    pageEditorState.body = "Focused source block ^abc123DEF0\n";
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(
      document.querySelector('[data-block-id="abc123DEF0"]'),
    ).toHaveFocus();
    expect(editorCapture.current?.selection).toBeNull();
  });

  it("preserves block focus by using the source editor for Recipes with block IDs", async () => {
    pageEditorState.kind = "RECIPE";
    pageEditorState.body =
      "Focused source block ^abc123DEF0\n\nINGREDIENTS\n• salt\n\nSTEPS\n1. Serve.\n\nNOTES\n";
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "abc123DEF0",
      });
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(editorCapture.current?.selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });
  });

  it("consumes a focus request when the source block is missing", async () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    renderNavigation("/workspace");
    await screen.findByText("Focused source block");

    act(() => {
      useWorkspaceStore.getState().openTab("page", "notes/alpha.md", "Alpha", {
        blockId: "missing123",
      });
    });

    await waitFor(() =>
      expect(
        useWorkspaceStore.getState().tabs.find((tab) => tab.id === "alpha")
          ?.focusBlockId,
      ).toBeUndefined(),
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("opens an already-active persisted Folio from the desktop control off-workspace", async () => {
    const user = userEvent.setup();
    mobileLayout.current = false;
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "alpha",
    });
    const router = renderNavigation("/");

    await user.click(await screen.findByRole("button", { name: /^Folio$/ }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/workspace"),
    );
    expect(readFolioHistoryDestination(router.history.location.state)).toEqual({
      folioTabId: "alpha",
      folioPath: "notes/alpha.md",
      folioLocationId: expect.any(String),
    });
    expect(router.history.location.state.folioOriginTabId).toBeNull();
  });

  it("returns to Atrium through history without closing the page tab", async () => {
    const user = userEvent.setup();
    const router = renderNavigation("/");

    await user.click(
      await screen.findByRole("button", { name: "Open Alpha from Atrium" }),
    );
    await user.click(await screen.findByRole("button", { name: "Back" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(
      screen.getByRole("heading", { name: "Atrium origin" }),
    ).toBeVisible();
    expect(pageTabStillExists()).toBe(true);
  });

  it("returns to filtered Gazetteer through history, preserving query, tag, sort, and page without closing the page tab", async () => {
    const user = userEvent.setup();
    const router = renderNavigation(
      "/gazetteer?q=atlas&tags=research&sort=title&page=2",
    );

    expect(
      await screen.findByText("atlas · research · title · page 2"),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Open Alpha from Gazetteer" }),
    );
    await user.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/gazetteer"),
    );
    expect(screen.getByText("atlas · research · title · page 2")).toBeVisible();
    expect(pageTabStillExists()).toBe(true);
  });

  it("checkpoints before restoring the Constellation origin on Back", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.setState({
      tabs: [{ id: "graph", type: "graph", label: "Graph" }],
      activeTabId: "graph",
    });
    const router = renderNavigation("/workspace");

    await user.click(
      await screen.findByRole("button", { name: "Filters and details" }),
    );
    const anchorTrigger = await screen.findByRole("button", {
      name: /Anchor page/,
    });
    await user.click(anchorTrigger);
    await user.click(
      screen.getByRole("option", { name: "Alpha · notes/alpha.md" }),
    );
    await user.click(screen.getByRole("button", { name: "Depth 2" }));
    await user.click(screen.getByRole("switch", { name: "Journal" }));
    await user.click(screen.getByRole("switch", { name: "Show orphans" }));
    await user.click(screen.getByRole("button", { name: "Close details" }));
    await user.click(screen.getByRole("button", { name: "List view" }));
    await user.click(screen.getByRole("button", { name: "Open Alpha" }));
    const editor = await screen.findByRole("textbox", { name: "Page body" });
    const scrollContainer = editor.closest<HTMLDivElement>(
      ".cl-noscroll.overflow-y-auto",
    );
    if (!scrollContainer) throw new Error("Expected mobile Folio scroller");
    scrollContainer.scrollTop = 137;
    const destination = readFolioHistoryDestination(
      router.history.location.state,
    );
    if (!destination) throw new Error("Expected Folio history destination");

    await user.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/workspace"),
    );
    expect(useWorkspaceStore.getState().activeTabId).toBe("graph");
    await user.click(
      screen.getByRole("button", { name: "Filters and details" }),
    );
    expect(
      screen.getByRole("button", { name: /Anchor page/ }),
    ).toHaveTextContent("Alpha · notes/alpha.md");
    expect(screen.getByRole("button", { name: "Depth 2" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(pageTabStillExists()).toBe(true);
    // Defect caught: origin activation used to unmount Folio before its visit was checkpointed.
    expect(
      readFolioHistoryLocation(
        destination.folioLocationId,
        destination.folioTabId,
        destination.folioPath,
      )?.scrollTop,
    ).toBe(137);
  });

  it("checkpoints before falling back from direct-loaded Folio to Atrium", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "page",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "page",
    });
    const router = renderNavigation("/workspace");
    const editor = await screen.findByRole("textbox", { name: "Page body" });
    const scrollContainer = editor.closest<HTMLDivElement>(
      ".cl-noscroll.overflow-y-auto",
    );
    if (!scrollContainer) throw new Error("Expected mobile Folio scroller");
    scrollContainer.scrollTop = 149;
    await waitFor(() =>
      expect(
        readFolioHistoryDestination(router.history.location.state),
      ).not.toBeNull(),
    );
    const destination = readFolioHistoryDestination(
      router.history.location.state,
    );
    if (!destination) throw new Error("Expected Folio history destination");

    await user.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(
      screen.getByRole("heading", { name: "Atrium origin" }),
    ).toBeVisible();
    expect(pageTabStillExists()).toBe(true);
    // Defect caught: fallback navigation used to leave before synchronously checkpointing.
    expect(
      readFolioHistoryLocation(
        destination.folioLocationId,
        destination.folioTabId,
        destination.folioPath,
      )?.scrollTop,
    ).toBe(149);
  });

  it("keeps a frame root navigation in one raw-draft confirmation", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "page",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "page",
    });
    const router = renderNavigation("/workspace");
    await screen.findByRole("button", { name: "Raw Markdown" });
    const navigateSpy = vi.spyOn(router, "navigate");
    navigateSpy.mockClear();

    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: "Frame graph draft stays local  \n" },
    });
    await user.click(screen.getByRole("button", { name: "Today" }));

    expect(useWorkspaceStore.getState().activeTabId).toBe("page");
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "Unsaved raw Markdown" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(useWorkspaceStore.getState().activeTabId).toBe("page");
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Frame graph draft stays local  \n",
    );

    await user.click(screen.getByRole("button", { name: "Today" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
      expect(router.state.status).toBe("idle");
    });
    expect(navigateSpy).toHaveBeenCalledOnce();
    expect(navigateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ to: "/" }),
    );
  });

  it("routes mobile home after archival closes the active page", async () => {
    const user = userEvent.setup();
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "page",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "page",
    });
    const router = renderNavigation("/workspace");
    await screen.findByRole("textbox", { name: "Page body" });
    const navigateSpy = vi.spyOn(router, "navigate");
    navigateSpy.mockClear();

    await user.click(screen.getByRole("button", { name: "Page details" }));
    await user.click(screen.getByRole("tab", { name: "Properties" }));
    await user.click(screen.getByRole("button", { name: "Page actions" }));
    await user.click(
      await screen.findByRole("button", { name: "Complete page archival" }),
    );

    await waitFor(() => {
      expect(pageTabStillExists()).toBe(false);
      expect(router.state.location.pathname).toBe("/");
      expect(router.state.status).toBe("idle");
    });
    expect(navigateSpy).toHaveBeenCalledOnce();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/" });
  });

  describe("real memory-history traversal", () => {
    it("restores both departure positions across A to B, Back, and Forward", async () => {
      const user = userEvent.setup();
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioTabId: "alpha" }),
      );
      setFolioPosition(111, 1);

      await user.click(screen.getByRole("button", { name: "Visit Beta" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
      await screen.findByRole("textbox", { name: "Page body" });
      setFolioPosition(222, 2);

      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 111, 1);

      act(() => router.history.forward());
      await expectFolioPosition("notes/beta.md", 222, 2);
      expect(router.state.location.pathname).toBe("/workspace");
    });

    it("replaces the archived desktop destination before Back and Forward", async () => {
      const user = userEvent.setup();
      mobileLayout.current = false;
      seedHistoryTabs();
      useWorkspaceStore.setState((state) => ({
        tabs: state.tabs.filter((tab) => tab.type === "page"),
      }));
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/alpha.md" }),
      );

      await user.click(screen.getByRole("button", { name: "Visit Beta" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/beta.md" }),
      );
      await user.click(screen.getByRole("tab", { name: "Page" }));
      await user.click(
        within(screen.getByRole("tabpanel", { name: "Page" })).getByRole(
          "button",
          { name: "Page actions" },
        ),
      );
      await user.click(
        await screen.findByRole("button", { name: "Complete page archival" }),
      );

      await waitFor(() => expect(activePagePath()).toBe("notes/alpha.md"));
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/alpha.md" }),
      );

      act(() => router.history.back());
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/alpha.md" }),
      );
      act(() => router.history.forward());
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/alpha.md" }),
      );
      expect(
        useWorkspaceStore
          .getState()
          .tabs.some((tab) => tab.path === "notes/beta.md"),
      ).toBe(false);
    });

    it("keeps distinct restoration locations for repeated visits to A", async () => {
      const user = userEvent.setup();
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      const firstA = readFolioHistoryDestination(router.history.location.state);
      setFolioPosition(101, 1);

      await user.click(screen.getByRole("button", { name: "Visit Beta" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
      setFolioPosition(202, 2);

      const betaEditor = editorCapture.current;
      await user.click(screen.getByRole("button", { name: "Visit Alpha" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/alpha.md"));
      await waitFor(() => expect(editorCapture.current).not.toBe(betaEditor));
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state)
            ?.folioLocationId,
        ).not.toBe(firstA?.folioLocationId),
      );
      setFolioPosition(303, 3);

      act(() => router.history.back());
      await expectFolioPosition("notes/beta.md", 202, 2);
      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 101, 1);
      act(() => router.history.forward());
      await expectFolioPosition("notes/beta.md", 202, 2);
      act(() => router.history.forward());
      await expectFolioPosition("notes/alpha.md", 303, 3);
    });

    it("refreshes A's checkpoint when A moves between Back and Forward", async () => {
      const user = userEvent.setup();
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      setFolioPosition(110, 1);

      await user.click(screen.getByRole("button", { name: "Visit Beta" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));

      setFolioPosition(220, 2);

      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 110, 1);
      setFolioPosition(330, 3);

      act(() => router.history.forward());
      await expectFolioPosition("notes/beta.md", 220, 2);
      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 330, 3);
    });
    it("defers Settings repairs departure until raw-draft Leave captures and exits", async () => {
      const user = userEvent.setup();
      showIndexHealth.current = true;
      useUiStore.setState({ isSettingsOpen: true });
      seedHistoryTabs("alpha");
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      const destination = readFolioHistoryDestination(
        router.history.location.state,
      );
      if (!destination) throw new Error("Expected Folio destination");
      setFolioPosition(246, 2);
      await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
        target: { value: "dirty settings departure\n" },
      });
      const workspaceBefore = {
        tabs: useWorkspaceStore.getState().tabs,
        activeTabId: useWorkspaceStore.getState().activeTabId,
      };

      await user.click(
        screen.getByRole("button", { name: "Open Reference Repairs" }),
      );

      expect(
        await screen.findByRole("dialog", { name: "Unsaved raw Markdown" }),
      ).toBeVisible();
      expect(router.state.location.pathname).toBe("/workspace");
      expect(useUiStore.getState().isSettingsOpen).toBe(true);
      expect({
        tabs: useWorkspaceStore.getState().tabs,
        activeTabId: useWorkspaceStore.getState().activeTabId,
      }).toEqual(workspaceBefore);
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toBeNull();

      await user.click(screen.getByRole("button", { name: "Stay" }));
      expect(router.state.location.pathname).toBe("/workspace");
      expect(useUiStore.getState().isSettingsOpen).toBe(true);

      await user.click(
        screen.getByRole("button", { name: "Open Reference Repairs" }),
      );
      await user.click(await screen.findByRole("button", { name: "Leave" }));

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/repairs"),
      );
      expect(useUiStore.getState().isSettingsOpen).toBe(false);
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        )?.scrollTop,
      ).toBe(246);
    });

    it("keeps dirty native Back inert until Leave checkpoints and traverses once", async () => {
      const user = userEvent.setup();
      const router = renderNavigation("/");
      await user.click(
        await screen.findByRole("button", {
          name: "Open Alpha from Atrium",
        }),
      );
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      const destination = readFolioHistoryDestination(
        router.history.location.state,
      );
      if (!destination) throw new Error("Expected Folio history destination");
      setFolioPosition(404, 4);
      const tabsBefore = useWorkspaceStore.getState().tabs;
      const stateBefore = router.history.location.state;
      const actions: string[] = [];
      const unsubscribe = router.history.subscribe(({ action }) => {
        actions.push(action.type);
      });
      const captureSpy = vi.spyOn(
        folioRestorationStore,
        "captureFolioHistoryLocation",
      );
      captureSpy.mockClear();

      await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
        target: { value: "Dirty native Back draft  \n" },
      });
      act(() => router.history.back());

      expect(
        await screen.findByRole("dialog", { name: "Unsaved raw Markdown" }),
      ).toBeVisible();
      expect(router.state.location.pathname).toBe("/workspace");
      expect(router.history.location.state).toEqual(stateBefore);
      expect(useWorkspaceStore.getState().tabs).toEqual(tabsBefore);
      expect(useWorkspaceStore.getState().activeTabId).toBe(
        destination.folioTabId,
      );
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toBeNull();
      expect(actions).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Stay" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Unsaved raw Markdown" }),
        ).not.toBeInTheDocument(),
      );
      expect(router.history.location.state).toEqual(stateBefore);
      expect(router.history.location.state.__TSR_index).toBe(
        stateBefore.__TSR_index,
      );
      expect(router.history.canGoBack()).toBe(true);
      expect(router.state.location.pathname).toBe("/workspace");
      expect(activePagePath()).toBe(destination.folioPath);
      expect(useWorkspaceStore.getState().activeTabId).toBe(
        destination.folioTabId,
      );
      expect(useWorkspaceStore.getState().tabs).toEqual(tabsBefore);
      expect(actions).toEqual([]);
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toBeNull();
      expect(captureSpy).not.toHaveBeenCalled();

      act(() => router.history.back());
      expect(
        await screen.findByRole("dialog", { name: "Unsaved raw Markdown" }),
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Leave" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      expect(actions).toEqual(["BACK"]);
      expect(captureSpy).toHaveBeenCalledOnce();
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toMatchObject({
        scrollTop: 404,
        anchor: { offset: 4 },
        focus: { offset: 4 },
      });
      unsubscribe();
      captureSpy.mockRestore();
    });

    it("scopes raw approval so another traversal blocker can still reject Back", async () => {
      const user = userEvent.setup();
      const router = renderNavigation("/");
      await user.click(
        await screen.findByRole("button", {
          name: "Open Alpha from Atrium",
        }),
      );
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      const destination = readFolioHistoryDestination(
        router.history.location.state,
      );
      if (!destination) throw new Error("Expected Folio history destination");
      setFolioPosition(505, 5);
      const actions: string[] = [];
      const unsubscribeHistory = router.history.subscribe(({ action }) => {
        actions.push(action.type);
      });
      const captureSpy = vi.spyOn(
        folioRestorationStore,
        "captureFolioHistoryLocation",
      );
      captureSpy.mockClear();

      await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
        target: { value: "Two blockers must approve  \n" },
      });
      let permitSecondBlocker: (() => void) | null = null;
      let secondBlockerCalls = 0;
      const unregisterSecondBlocker = registerFolioHistoryTraversalGuard(
        (proceed) => {
          secondBlockerCalls += 1;
          permitSecondBlocker = proceed;
          return true;
        },
      );

      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(
        await screen.findByRole("dialog", { name: "Unsaved raw Markdown" }),
      ).toBeVisible();
      expect(secondBlockerCalls).toBe(0);

      await user.click(screen.getByRole("button", { name: "Leave" }));

      await waitFor(() => expect(secondBlockerCalls).toBe(1));

      expect(router.state.location.pathname).toBe("/workspace");
      expect(activePagePath()).toBe(destination.folioPath);
      expect(actions).toEqual([]);
      expect(captureSpy).not.toHaveBeenCalled();
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toBeNull();

      act(() => permitSecondBlocker?.());

      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      expect(actions).toEqual(["BACK"]);
      expect(captureSpy).toHaveBeenCalledOnce();
      expect(
        readFolioHistoryLocation(
          destination.folioLocationId,
          destination.folioTabId,
          destination.folioPath,
        ),
      ).toMatchObject({
        scrollTop: 505,
        anchor: null,
        focus: null,
      });
      unregisterSecondBlocker();
      unsubscribeHistory();
      captureSpy.mockRestore();
    });

    it.each(["closed", "replace-reused"] as const)(
      "does not activate a %s stale tuple when its snapshot is missing",
      async (staleKind) => {
        const user = userEvent.setup();
        if (staleKind === "replace-reused") {
          useWorkspaceStore.setState({
            tabs: [
              {
                id: "slot",
                type: "page",
                path: "notes/alpha.md",
                label: "Alpha",
              },
            ],
            activeTabId: "slot",
            navigationMode: "replace",
          });
        } else {
          useWorkspaceStore.setState({
            tabs: [
              {
                id: "alpha",
                type: "page",
                path: "notes/alpha.md",
                label: "Alpha",
              },
            ],
            activeTabId: "alpha",
          });
        }
        const router = renderNavigation("/workspace");
        await screen.findByRole("textbox", { name: "Page body" });
        await waitFor(() =>
          expect(
            readFolioHistoryDestination(router.history.location.state),
          ).toMatchObject({ folioPath: "notes/alpha.md" }),
        );

        await user.click(screen.getByRole("button", { name: "Visit Beta" }));
        await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
        if (staleKind === "closed") {
          act(() => useWorkspaceStore.getState().closeTab("alpha"));
        }
        clearFolioHistoryState();

        act(() => router.history.back());

        await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
        expect(router.state.location.pathname).toBe("/workspace");
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({ folioPath: "notes/alpha.md" });
      },
    );

    it("replaces direct workspace initialization without adding a Back step", async () => {
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).toMatchObject({
          folioTabId: "alpha",
          folioPath: "notes/alpha.md",
        }),
      );
      expect(router.history.length).toBe(1);
      expect(router.history.canGoBack()).toBe(false);

      act(() => router.history.back());

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/workspace"),
      );
      expect(activePagePath()).toBe("notes/alpha.md");
      expect(router.history.length).toBe(1);
    });

    it("ignores explicit-null graph entries during later traversal", async () => {
      const user = userEvent.setup();
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      setFolioPosition(707, 7);

      await user.click(screen.getByRole("button", { name: "Visit graph" }));
      await screen.findByRole("img", { name: "Constellation graph" });
      expect(useWorkspaceStore.getState().activeTabId).toBe("graph");
      expect(router.history.location.state).toMatchObject({
        folioTabId: null,
        folioPath: null,
        folioLocationId: null,
      });

      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 707, 7);
      act(() => router.history.forward());

      await waitFor(() =>
        expect(router.history.location.state).toMatchObject({
          folioTabId: null,
          folioPath: null,
          folioLocationId: null,
        }),
      );
      expect(useWorkspaceStore.getState().activeTabId).toBe("alpha");
      expect(activePagePath()).toBe("notes/alpha.md");
      expect(
        readFolioHistoryRestorationRequest("alpha", "notes/alpha.md"),
      ).toBeNull();
    });

    it("restores a direct Folio after fallback to Atrium and browser Back", async () => {
      const user = userEvent.setup();
      useWorkspaceStore.setState({
        tabs: [
          {
            id: "alpha",
            type: "page",
            path: "notes/alpha.md",
            label: "Alpha",
          },
        ],
        activeTabId: "alpha",
      });
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      setFolioPosition(808, 8);

      await user.click(screen.getByRole("button", { name: "Back" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      expect(
        screen.getByRole("heading", { name: "Atrium origin" }),
      ).toBeVisible();

      act(() => router.history.back());

      await expectFolioPosition("notes/alpha.md", 808, 8);
      expect(router.state.location.pathname).toBe("/workspace");
    });

    it.each([
      {
        name: "mobile root",
        setup: () => undefined,
        to: "/",
        exit: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole("button", { name: "Today" }));
        },
      },
      {
        name: "desktop rail",
        setup: () => {
          mobileLayout.current = false;
        },
        to: "/gazetteer",
        exit: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole("button", { name: /^Gazetteer$/ }));
        },
      },
      {
        name: "keyboard shortcut",
        setup: () => undefined,
        to: "/gazetteer",
        exit: async () => {
          fireEvent.keyDown(window, { key: "i", ctrlKey: true });
        },
      },
    ])(
      "checkpoints a positioned Folio for $name exit and restores it on Back",
      async ({ setup, to, exit }) => {
        const user = userEvent.setup();
        setup();
        useWorkspaceStore.setState({
          tabs: [
            {
              id: "alpha",
              type: "page",
              path: "notes/alpha.md",
              label: "Alpha",
            },
          ],
          activeTabId: "alpha",
        });
        const router = renderNavigation("/workspace");
        await screen.findByRole("textbox", { name: "Page body" });
        await waitFor(() =>
          expect(
            readFolioHistoryDestination(router.history.location.state),
          ).not.toBeNull(),
        );
        setFolioPosition(919, 9);

        await exit(user);
        await waitFor(() => expect(router.state.location.pathname).toBe(to));
        act(() => router.history.back());

        await expectFolioPosition("notes/alpha.md", 919, 9);
      },
    );

    it("pushes a fresh tuple for next-tab shortcut and restores Back position", async () => {
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await waitFor(() =>
        expect(
          readFolioHistoryDestination(router.history.location.state),
        ).not.toBeNull(),
      );
      const alphaDestination = readFolioHistoryDestination(
        router.history.location.state,
      );
      setFolioPosition(313, 3);

      fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });

      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
      const betaDestination = readFolioHistoryDestination(
        router.history.location.state,
      );
      expect(betaDestination?.folioLocationId).not.toBe(
        alphaDestination?.folioLocationId,
      );
      act(() => router.history.back());
      await expectFolioPosition("notes/alpha.md", 313, 3);
    });

    it("applies Back without pushing, replacing, or recursively traversing", async () => {
      const user = userEvent.setup();
      seedHistoryTabs();
      const router = renderNavigation("/workspace");
      await screen.findByRole("textbox", { name: "Page body" });
      await user.click(screen.getByRole("button", { name: "Visit Beta" }));
      await waitFor(() => expect(activePagePath()).toBe("notes/beta.md"));
      const actions: string[] = [];
      const unsubscribe = router.history.subscribe(({ action }) => {
        actions.push(action.type);
      });
      const navigateSpy = vi.spyOn(router, "navigate");
      navigateSpy.mockClear();

      act(() => router.history.back());

      await waitFor(() => expect(activePagePath()).toBe("notes/alpha.md"));
      expect(actions).toEqual(["BACK"]);
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(router.state.location.pathname).toBe("/workspace");
      unsubscribe();
    });
  });
});
