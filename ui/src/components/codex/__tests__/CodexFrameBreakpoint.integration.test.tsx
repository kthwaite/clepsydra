import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createEditor, type Descendant, type Editor } from "slate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./FolioProperties.mock";

const {
  graph,
  matchMediaController,
  navigateMock,
  openInscribeMock,
  openSearchMock,
  openSettingsMock,
  saveNowMock,
  toggleThemeMock,
  usePageEditorMock,
} = vi.hoisted(() => {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mediaQuery = {
    matches: false,
    media: "(max-width: 767px)",
    onchange: null,
    addEventListener: (
      _type: string,
      listener: (event: MediaQueryListEvent) => void,
    ) => listeners.add(listener),
    removeEventListener: (
      _type: string,
      listener: (event: MediaQueryListEvent) => void,
    ) => listeners.delete(listener),
    addListener: (listener: (event: MediaQueryListEvent) => void) =>
      listeners.add(listener),
    removeListener: (listener: (event: MediaQueryListEvent) => void) =>
      listeners.delete(listener),
    dispatchEvent: () => true,
  } as MediaQueryList;

  const setMatches = (matches: boolean) => {
    Object.defineProperty(mediaQuery, "matches", {
      configurable: true,
      value: matches,
    });
    const event = { matches, media: mediaQuery.media } as MediaQueryListEvent;
    for (const listener of listeners) listener(event);
  };

  return {
    graph: {
      nodes: [
        {
          id: "alpha-id",
          path: "notes/alpha.md",
          title: "Alpha",
          kind: "NOTE",
        },
        {
          id: "daily-id",
          path: "journals/2026-08-08.md",
          title: "Daily",
          kind: "JOURNAL",
        },
      ],
      edges: [{ source: "alpha-id", target: "daily-id", kind: "wikilink" }],
    },
    matchMediaController: {
      query: vi.fn(() => mediaQuery),
      setMatches,
      setWidth(width: number) {
        setMatches(width <= 767);
      },
    },
    navigateMock: vi.fn(),
    openInscribeMock: vi.fn(),
    openSearchMock: vi.fn(),
    openSettingsMock: vi.fn(),
    saveNowMock: vi.fn(),
    toggleThemeMock: vi.fn(),
    usePageEditorMock: vi.fn(),
  };
});

vi.stubGlobal("matchMedia", matchMediaController.query);
// The rail calendar queries the index; Folio mounts here without a QueryClient.
vi.mock("#/components/calendar/FolioCalendarSection", () => ({
  FolioCalendarSection: () => null,
}));

vi.mock("@tanstack/react-query", () => ({
  useIsMutating: () => 0,
  useQueryClient: () => ({
    getMutationCache: () => ({ subscribe: () => () => {} }),
  }),
  // FolioError constructs the app QueryClient singleton at module load.
  QueryClient: class {},
}));
vi.mock("#/components/FeatureFlagsProvider", () => ({
  useFeatureFlags: () => ({ academic: true, feeds: true }),
}));
vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/workspace" }),
  useNavigate: () => navigateMock,
  useRouter: () => ({
    history: {
      back: vi.fn(),
      canGoBack: () => false,
      location: { state: { __TSR_index: 0 } },
    },
  }),
  useRouterState: ({
    select,
  }: {
    select: (s: { matches: unknown[] }) => unknown;
  }) => select({ matches: [{ staticData: { codexView: "workspace" } }] }),
}));
vi.mock("#/api/index", () => ({
  useBacklinks: () => ({ data: [] }),
  useUnlinkedMentions: () => ({ data: [] }),
  useGraph: () => ({ data: graph, isLoading: false }),
  useOutlinks: () => ({ data: [] }),
  useSimilar: () => ({ data: [] }),
  useTags: () => ({ data: [] }),
  useTagSuggestions: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useStats: () => ({
    data: { pages: 2, links_total: 1, last_indexed_at: null },
    isError: false,
  }),
  useSyncConflicts: () => ({ data: undefined }),
}));
vi.mock("#/api/feeds", () => ({ useFeeds: () => ({ data: undefined }) }));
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
}));
vi.mock("#/api/encryption", () => ({
  useEncryptionConfig: () => ({
    data: { initialized: true, wrapped_identity: "wrapped" },
    isPending: false,
    error: null,
  }),
}));
vi.mock("#/api/journal", () => ({
  useJournalToday: () => ({ data: null, isLoading: false }),
  useJournalEditorOptions: () => undefined,
  useJournalRecent: () => ({ data: [] }),
}));
vi.mock("#/api/aiJournal", () => ({
  useAiJournalToday: () => ({ data: null, isLoading: false }),
  useAiJournalRecent: () => ({ data: [] }),
}));
vi.mock("#/components/codex/ReadingProgressContext", () => ({
  useReadingProgress: () => ({ progress: 0 }),
  useSetReadingProgress: () => vi.fn(),
}));
vi.mock("#/components/ThemeProvider", () => ({
  useTheme: () => ({
    toggle: toggleThemeMock,
    resolvedTheme: "light",
  }),
}));
vi.mock("#/components/codex/useCollapsibleRail", () => ({
  useCollapsibleRail: () => ({
    collapsed: false,
    width: 240,
    toggle: vi.fn(),
    onResizeStart: vi.fn(),
  }),
}));
vi.mock("#/components/codex/useScrollSpy", () => ({
  useScrollSpy: () => ({ activeIndex: -1, scrollTo: vi.fn() }),
}));
vi.mock("#/crypto/EncryptionProvider", () => ({
  useOptionalEncryptionActions: () => ({ lock: vi.fn() }),
}));
vi.mock("#/editor/usePageEditor", () => ({
  usePageEditor: usePageEditorMock,
}));
vi.mock("#/editor/SlateEditor", () => ({
  SlateEditor: ({
    initialValue,
    onChange,
  }: {
    initialValue: Array<{ children?: Array<{ text?: string }> }>;
    onChange: (value: Descendant[], editor: Editor) => void;
  }) => (
    <textarea
      aria-label="Page body"
      defaultValue={initialValue[0]?.children?.[0]?.text ?? ""}
      onChange={(event) =>
        onChange(
          [
            {
              type: "paragraph",
              children: [{ text: event.currentTarget.value }],
            } as Descendant,
          ],
          createEditor(),
        )
      }
    />
  ),
}));
vi.mock("#/editor/wikilinkResolution", () => ({
  WikilinkResolutionProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("#/hooks/useClock", () => ({ useClock: () => new Date(0) }));
vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => vi.fn() }));
vi.mock("#/hooks/useVaultEvents", () => ({
  useVaultEvents: () => "connected",
}));
vi.mock("#/lib/useProjects", () => ({ useProjects: () => [] }));
vi.mock("#/store/ui", () => ({
  useUiStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      openInscribe: openInscribeMock,
      openSearch: openSearchMock,
      openSettings: openSettingsMock,
      isSettingsOpen: false,
    }),
}));

import { CodexFrame } from "#/components/codex/CodexFrame";
import { Constellation } from "#/components/codex/Constellation";
import { Folio } from "#/components/codex/Folio";
import { useConstellationStore } from "#/store/constellation";
import { useWorkspaceStore } from "#/store/workspace";

// Folio reads embed renders from the query cache; these tests mount it without a QueryClient.
vi.mock("#/components/codex/useEmbedTocExpander", () => ({
  useEmbedTocExpander: () => undefined,
}));

describe("CodexFrame real breakpoint transitions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    matchMediaController.setMatches(true);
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
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "page-alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "page-alpha",
    });
    saveNowMock.mockRejectedValue(new Error("offline"));
    let editorValue: Descendant[] = [
      {
        type: "paragraph",
        children: [{ text: "Original body" }],
      } as Descendant,
    ];
    usePageEditorMock.mockReturnValue({
      isLoading: false,
      error: null,
      isDraft: false,
      title: "Alpha",
      setTitle: vi.fn(),
      tags: [],
      setTags: vi.fn(),
      aliases: [],
      setAliases: vi.fn(),
      saveNow: saveNowMock,
      saveStatus: "error",
      saveError: new Error("offline"),
      revisionConflict: null,
      reloadAfterConflict: vi.fn(),
      kind: "NOTE",
      bodyMarkdown: "Original body",
      inferred: false,
      project: null,
      initialValue: editorValue,
      get editorValue() {
        return editorValue;
      },
      onSlateChange: vi.fn((value: Descendant[]) => {
        editorValue = value;
      }),
      editorRevision: 1,
      createdAt: "2026-08-08T00:00:00Z",
      updatedAt: "2026-08-08T00:00:00Z",
      encrypted: false,
      pageId: "page-alpha",
      getPlaintext: vi.fn(),
      getRevision: vi.fn(),
    });
  });

  it.each([768, 1024])(
    "keeps desktop-only routes and actions reachable at %ipx",
    async (width) => {
      const user = userEvent.setup();
      matchMediaController.setWidth(width);
      render(
        <CodexFrame forceView="atrium">
          <div>Responsive content</div>
        </CodexFrame>,
      );

      expect(matchMediaController.query).toHaveBeenCalledWith(
        "(max-width: 767px)",
      );
      const primary = screen.getByRole("navigation", {
        name: "Primary navigation",
      });
      for (const name of ["Folio", "Tasking", "Gazetteer", "Contents"]) {
        expect(within(primary).getByRole("button", { name })).toBeVisible();
      }
      expect(
        screen.queryByRole("navigation", { name: "Mobile roots" }),
      ).not.toBeInTheDocument();

      await user.click(
        within(primary).getByRole("button", { name: "Contents" }),
      );
      expect(
        await screen.findByRole("option", { name: /Stats/ }),
      ).toBeVisible();
    },
  );

  it("switches to mobile roots at the shared 767px boundary", () => {
    matchMediaController.setWidth(767);
    render(
      <CodexFrame forceView="atrium">
        <div>Phone content</div>
      </CodexFrame>,
    );

    expect(
      screen.getByRole("navigation", { name: "Mobile roots" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("navigation", { name: "Primary navigation" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Global actions" })).toBeVisible();
  });

  it("reserves the keyboard inset without treating panning or pinch zoom as a keyboard", () => {
    const viewport = Object.assign(new EventTarget(), {
      height: window.innerHeight,
      offsetTop: 0,
      scale: 1,
    });
    const original = window.visualViewport;
    vi.stubGlobal("visualViewport", viewport);
    try {
      matchMediaController.setWidth(390);
      render(
        <CodexFrame forceView="atrium">
          <div>Phone content</div>
        </CodexFrame>,
      );
      const nav = screen.getByRole("navigation", { name: "Mobile roots" });
      viewport.height -= 240;
      viewport.dispatchEvent(new Event("resize"));
      expect(nav.style.marginBottom).toBe("240px");
      viewport.offsetTop = 32;
      viewport.dispatchEvent(new Event("scroll"));
      expect(nav.style.marginBottom).toBe("208px");
      viewport.scale = 2;
      viewport.dispatchEvent(new Event("resize"));
      expect(nav.style.marginBottom).toBe("");
    } finally {
      vi.stubGlobal("visualViewport", original);
    }
  });

  it("keeps every global action reachable in the compact phone header", () => {
    matchMediaController.setWidth(390);
    render(
      <CodexFrame forceView="atrium">
        <div>Phone content</div>
      </CodexFrame>,
    );

    const banner = screen.getByRole("banner");
    const actions = within(banner).getByRole("group", {
      name: "Global actions",
    });
    expect(banner).toHaveClass("min-w-0");
    expect(banner.firstElementChild).toHaveClass("min-w-0", "overflow-hidden");
    expect(actions).toHaveClass("shrink-0");

    expect(
      within(actions)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["New note", "Settings"]);
    for (const button of within(actions).getAllByRole("button")) {
      expect(button).toHaveClass("h-11", "w-11");
    }
    expect(within(actions).getByRole("status")).toBeInTheDocument();
  });

  it("preserves real Constellation controls through real media-query changes", async () => {
    const user = userEvent.setup();
    render(
      <CodexFrame forceView="constellation">
        <Constellation />
      </CodexFrame>,
    );

    await user.click(
      screen.getByRole("button", { name: "Filters and details" }),
    );
    const anchorTrigger = screen.getByRole("button", { name: /Anchor page/ });
    await user.click(anchorTrigger);
    await user.click(
      screen.getByRole("option", { name: "Alpha · notes/alpha.md" }),
    );
    await user.click(screen.getByRole("switch", { name: "Journal" }));
    await user.click(screen.getByRole("button", { name: "Close details" }));

    act(() => matchMediaController.setMatches(false));
    expect(screen.getByRole("heading", { name: "Hubs" })).toBeVisible();
    act(() => matchMediaController.setMatches(true));
    await user.click(
      screen.getByRole("button", { name: "Filters and details" }),
    );

    expect(
      screen.getByRole("button", { name: /Anchor page/ }),
    ).toHaveTextContent("Alpha · notes/alpha.md");
    expect(screen.getByRole("switch", { name: "Journal" })).not.toBeChecked();
  });

  it("preserves real Folio editor input after a rejected save and breakpoint changes", async () => {
    const user = userEvent.setup();
    render(
      <CodexFrame forceView="folio">
        <Folio tabId="page-alpha" path="notes/alpha.md" />
      </CodexFrame>,
    );

    const editor = screen.getByRole("textbox", { name: "Page body" });
    await user.type(editor, " — unsaved");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(saveNowMock).toHaveBeenCalledOnce());

    act(() => matchMediaController.setMatches(false));
    act(() => matchMediaController.setMatches(true));

    const remountedEditor = screen.getByRole("textbox", { name: "Page body" });
    expect(remountedEditor).toHaveValue("Original body — unsaved");
    expect(saveNowMock).toHaveBeenCalledOnce();
  });
});
