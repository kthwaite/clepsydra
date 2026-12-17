import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useEffect, useLayoutEffect, useMemo } from "react";
import {
  createEditor,
  type Descendant,
  type Editor,
  Element,
  Text,
} from "slate";
import { ReactEditor } from "slate-react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as AttachmentsApi from "#/api/attachments";
import type { BoardResponse, PatchTaskRequest } from "#/api/board";
import { applyTaskPatch } from "#/api/board";
import { fetchClient } from "#/api/client";
import type {
  BacklinkEntry,
  OutlinkEntry,
  TagCount,
  UnlinkedMentionEntry,
} from "#/api/types";
import { BOARD_FIXTURE } from "#/components/tasking/__tests__/fixtures";
import { markdownToSlate } from "#/editor/convert";
import type { CustomEditor } from "#/editor/types";
import { useBoardStore } from "#/store/board";
import {
  FOLIO_LEFT_RAIL,
  FOLIO_RIGHT_RAIL,
  useFolioRails,
} from "#/store/folioRails";

// The recovery panel is the PRIMARY (declarative) invalid-tab path: usePage
// opts out of throwOnError, so a 404 surfaces as editor.error and Folio's
// early-return branch renders FolioNotFound. Mock the editor + data hooks so
// the test isolates that branch (FolioBoundary covers the thrown-error path).
const {
  blockerState,
  journalTodayState,
  outlinksState,
  backlinksState,
  unlinkedState,
  similarState,
  attachmentRemoveMock,
  attachmentUploadMock,
  mobileLayoutState,
  mountedSlateEditors,
  pageActionsMock,
  folioPropertiesMock,
  folioPropertiesState,
  navigateMock,
  restorationFrames,
  routerHistory,
  useBlockerMock,
  useAttachmentsMock,
  useCollapsibleRailMock,
  usePageEditorMock,
  useTagSuggestionsMock,
  useTagsMock,
  useScrollSpyMock,
} = vi.hoisted(() => ({
  blockerState: {
    current: { status: "idle" } as {
      status: "idle" | "blocked";
      reset?: () => void;
      proceed?: () => void;
    },
  },
  journalTodayState: {
    data: null as null | {
      path: string;
      meta: { title: string | null };
    },
    isLoading: false,
  },
  outlinksState: { data: undefined as OutlinkEntry[] | undefined },
  backlinksState: { data: undefined as BacklinkEntry[] | undefined },
  unlinkedState: {
    data: undefined as UnlinkedMentionEntry[] | undefined,
  },
  similarState: {
    data: undefined as { items: { path: string; title: string }[] } | undefined,
  },
  mobileLayoutState: { matches: false },
  mountedSlateEditors: [] as Editor[],
  pageActionsMock: vi.fn(),
  folioPropertiesMock: vi.fn(),
  folioPropertiesState: { failed: false },
  attachmentRemoveMock: vi.fn(),
  attachmentUploadMock: vi.fn(),
  navigateMock: vi.fn(),
  restorationFrames: [] as FrameRequestCallback[],
  routerHistory: {
    back: vi.fn(),
    replace: vi.fn(),
    canGoBack: vi.fn(() => false),
    location: {
      href: "/workspace",
      state: { __TSR_index: 0 } as Record<string, unknown>,
    },
  },
  useCollapsibleRailMock: vi.fn(() => ({
    collapsed: false,
    width: 240,
    toggle: vi.fn(),
    onResizeStart: vi.fn(),
  })),
  useTagSuggestionsMock: vi.fn(),
  useTagsMock: vi.fn<() => { data: TagCount[] | undefined; error?: Error }>(
    () => ({
      data: [
        { tag: "research", count: 4, computed_count: 0 },
        { tag: "ritual", count: 1, computed_count: 0 },
      ],
    }),
  ),
  useBlockerMock: vi.fn(),
  useAttachmentsMock: vi.fn(() => ({
    data: [],
    isLoading: false,
    error: null,
  })),
  usePageEditorMock: vi.fn(),
  useScrollSpyMock: vi.fn(() => ({
    activeIndex: -1,
    scrollTo: vi.fn(),
  })),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => (
    <a href="/archive">{children}</a>
  ),
  useBlocker: (options: unknown) => {
    useBlockerMock(options);
    return blockerState.current;
  },
  useLocation: () => ({ pathname: "/workspace" }),
  useNavigate: () => navigateMock,
  useRouter: () => ({ history: routerHistory }),
  useRouterState: ({
    select,
  }: {
    select: (s: {
      matches: Array<{ staticData?: { codexView?: string } }>;
    }) => unknown;
  }) => select({ matches: [{ staticData: { codexView: "workspace" } }] }),
}));
vi.mock("#/editor/usePageEditor", () => ({
  usePageEditor: usePageEditorMock,
}));
vi.mock("#/hooks/useMobileLayout", () => ({
  useMobileLayout: () => mobileLayoutState.matches,
}));
vi.mock("#/components/codex/useCollapsibleRail", () => ({
  useCollapsibleRail: useCollapsibleRailMock,
}));
vi.mock("#/components/codex/useScrollSpy", () => ({
  useScrollSpy: useScrollSpyMock,
}));
vi.mock("#/api/index", () => ({
  useBacklinks: () => backlinksState,
  useUnlinkedMentions: () => unlinkedState,
  useOutlinks: () => outlinksState,
  useSimilar: () => similarState,
  useTagSuggestions: useTagSuggestionsMock,
  useTags: useTagsMock,
}));
vi.mock("#/api/attachments", async (importOriginal) => {
  const actual = await importOriginal<typeof AttachmentsApi>();
  return {
    ...actual,
    useAttachments: useAttachmentsMock,
    useUploadAttachment: () => ({
      mutateAsync: attachmentUploadMock,
      isPending: false,
    }),
    useDeleteAttachment: () => ({
      mutateAsync: attachmentRemoveMock,
      isPending: false,
    }),
  };
});
const projectPick = vi.hoisted(() => ({ ensure: vi.fn(), assign: vi.fn() }));
vi.mock("#/api/projects", () => ({ ensureProject: projectPick.ensure }));
vi.mock("#/api/pages", () => ({
  useAssignPage: () => ({ mutate: projectPick.assign }),
}));
vi.mock("#/components/page-tree/PageActionsMenu", () => ({
  PageActionsMenu: (props: {
    path: string;
    archiveOnly?: boolean;
    onArchived: (archived: { page_id: string; original_path: string }) => void;
  }) => {
    pageActionsMock(props);
    return (
      <>
        {props.archiveOnly ? null : (
          <button type="button">Move or rename page</button>
        )}
        <button
          type="button"
          onClick={() =>
            props.onArchived({
              page_id: "page-alpha",
              original_path: props.path,
            })
          }
        >
          Archive page
        </button>
      </>
    );
  },
}));
vi.mock("#/components/page-tree/FolderActionsMenu", () => ({
  FolderActionsMenu: () => null,
}));
vi.mock("#/api/encryption", () => ({
  useEncryptionConfig: () => ({
    data: { initialized: true, wrapped_identity: "wrapped" },
    isPending: false,
    error: null,
  }),
}));
vi.mock("#/crypto/EncryptionProvider", () => ({
  useOptionalEncryptionActions: () => ({ lock: vi.fn() }),
  useEncryptionActions: () => ({
    unlockWithPassword: vi.fn(),
    unlockWithImportedIdentity: vi.fn(),
  }),
}));
vi.mock("#/components/codex/FolioProperties", () => ({
  FolioProperties: (props: {
    pageId: string;
    path: string;
    locked: boolean;
    readOnly: boolean;
  }) => {
    if (folioPropertiesState.failed) {
      return (
        <section data-testid="folio-properties">
          <p role="alert">Property projection unavailable</p>
        </section>
      );
    }
    folioPropertiesMock(props);
    return (
      <section data-testid="folio-properties">Projected properties</section>
    );
  },
}));
vi.mock("#/editor/SlateEditor", () => ({
  SlateEditor: ({
    initialValue,
    onChange,
    editorRef,
    onUnmountSnapshot,
  }: {
    initialValue: Descendant[];
    onChange: (value: Descendant[], editor: Editor) => void;
    editorRef?: { current: CustomEditor | null };
    onUnmountSnapshot?: (editor: CustomEditor) => void;
  }) => {
    const editor = useMemo(() => {
      const instance = createEditor() as CustomEditor;
      instance.children = initialValue;
      mountedSlateEditors.push(instance);
      return instance;
    }, [initialValue]);

    useEffect(() => {
      if (editorRef) editorRef.current = editor;
      return () => {
        if (editorRef?.current === editor) editorRef.current = null;
      };
    }, [editor, editorRef]);

    // Mirrors the real SlateEditor's unmount-snapshot contract, including its
    // layout-phase timing (before the replacement's layout effects run).
    useLayoutEffect(
      () => () => {
        onUnmountSnapshot?.(editor);
      },
      [editor, onUnmountSnapshot],
    );

    const first = initialValue[0];
    const firstChild =
      Element.isElement(first) && first.children.length > 0
        ? first.children[0]
        : null;
    return (
      <textarea
        aria-label="Page body"
        data-testid="slate-editor"
        defaultValue={
          firstChild && Text.isText(firstChild) ? firstChild.text : ""
        }
        onChange={(event) =>
          onChange(
            [
              {
                type: "paragraph",
                children: [{ text: event.currentTarget.value }],
              },
            ],
            editor,
          )
        }
      />
    );
  },
}));
vi.mock("#/api/journal", () => ({
  useJournalToday: () => journalTodayState,
  useJournalEditorOptions: () => undefined,
  useJournalRecent: () => ({ data: [] }),
}));
vi.mock("#/api/aiJournal", () => ({
  useAiJournalToday: () => ({ data: null, isLoading: false }),
  useAiJournalRecent: () => ({ data: [] }),
}));
const projectsState = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("#/lib/useProjects", () => ({
  useProjects: () => projectsState.list,
}));

import { TabContent } from "#/components/TabContent";
import { todayJournalPath } from "#/lib/journal";
import { queryClient } from "#/lib/queryClient";
import { useFolioDock } from "#/store/folioDock";
import {
  captureFolioHistoryLocation,
  clearFolioHistoryState,
  clearFolioRestoration,
  type FolioRestoration,
  readFolioHistoryRestorationRequest,
  readFolioRestoration,
  registerFolioHistoryCapture,
  requestFolioHistoryRestoration,
  saveFolioRestoration,
} from "#/store/folioRestoration";
import { useWorkspaceStore } from "#/store/workspace";
import { Folio } from "../Folio";

// Folio reads embed renders from the query cache; these tests mount it without a QueryClient.
vi.mock("#/components/codex/useEmbedTocExpander", () => ({
  useEmbedTocExpander: () => undefined,
}));

// The rail calendar queries the index; these tests mount Folio without a QueryClient.
const calendarSectionMock = vi.hoisted(() =>
  vi.fn((_props: unknown): ReactNode => null),
);
vi.mock("#/components/calendar/FolioCalendarSection", () => ({
  FolioCalendarSection: (props: unknown) => calendarSectionMock(props),
}));

beforeEach(() => {
  useFolioRails.setState({ inspector: "Links" });
  useCollapsibleRailMock.mockImplementation(() => ({
    collapsed: false,
    width: 240,
    toggle: vi.fn(),
    onResizeStart: vi.fn(),
  }));
  blockerState.current = { status: "idle" };
  useBlockerMock.mockClear();
  routerHistory.replace.mockClear();
  journalTodayState.data = null;
  journalTodayState.isLoading = false;
  outlinksState.data = undefined;
  backlinksState.data = undefined;
  unlinkedState.data = undefined;
  similarState.data = undefined;
  clearFolioRestoration("t1");
  clearFolioHistoryState();
  folioPropertiesMock.mockClear();
  folioPropertiesState.failed = false;
  mountedSlateEditors.length = 0;
  pageActionsMock.mockClear();
  restorationFrames.length = 0;
  useTagSuggestionsMock.mockImplementation((query: string) => ({
    data: query.startsWith("clep")
      ? [{ tag: "clepsydra", count: 9, computed_count: 0 }]
      : [
          { tag: "research", count: 4, computed_count: 0 },
          { tag: "ritual", count: 1, computed_count: 0 },
        ],
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }));
  useTagsMock.mockReturnValue({
    data: [
      { tag: "research", count: 4, computed_count: 0 },
      { tag: "ritual", count: 1, computed_count: 0 },
    ],
  });
  useAttachmentsMock.mockReturnValue({
    data: [],
    isLoading: false,
    error: null,
  });
  attachmentUploadMock.mockReset().mockResolvedValue({
    name: "diagram.png",
    path: "diagram.png",
    size: 5,
  });
  attachmentRemoveMock.mockReset().mockResolvedValue(undefined);
});

function errorEditor() {
  return {
    isLoading: false,
    error: new Error("404"),
    pageNotFound: true,
    tags: [],
    computedTags: [],
    title: undefined,
    saveNow: vi.fn(),
    kind: undefined,
    bodyMarkdown: "",
    inferred: undefined,
    project: undefined,
    initialValue: [],
    editorRevision: 0,
  };
}
function editableEditor() {
  const initialValue = [
    { type: "paragraph", children: [{ text: "Editable body" }] },
  ];
  let editorValue = initialValue;
  const onSlateChange = vi.fn(
    (value: Array<{ type: string; children: Array<{ text: string }> }>) => {
      editorValue = value;
    },
  );
  return {
    isLoading: false,
    error: null,
    isDraft: false,
    title: "Alpha",
    setTitle: vi.fn(),
    tags: ["mobile"],
    setTags: vi.fn(),
    aliases: [],
    setAliases: vi.fn(),
    attachments: [],
    attachAttachment: vi.fn(),
    saveNow: vi.fn().mockResolvedValue(undefined),
    saveStatus: "saved" as const,
    saveError: null,
    revisionConflict: null,
    reloadAfterConflict: vi.fn(),
    kind: "NOTE",
    bodyMarkdown: "Editable body",
    inferred: false,
    project: null,
    initialValue,
    get editorValue() {
      return editorValue;
    },
    onSlateChange,
    editorRevision: 1,
    createdAt: "2026-08-08T00:00:00Z",
    updatedAt: "2026-08-08T00:00:00Z",
    encrypted: false,
    pageId: "page-alpha",
    getPlaintext: vi.fn(() => "Editable body"),
    getRevision: vi.fn(() => "revision-1"),
    setBodyMarkdown: vi.fn(),
  };
}

function activeSlateEditor(): Editor {
  const editor = mountedSlateEditors[mountedSlateEditors.length - 1];
  if (!editor) throw new Error("Expected SlateEditor to mount an editor");
  return editor;
}

function folioScrollContainer(): HTMLDivElement {
  let element = screen.getByTestId("slate-editor").parentElement;
  while (element) {
    if (
      element.classList.contains("cl-noscroll") &&
      (element.classList.contains("overflow-auto") ||
        element.classList.contains("overflow-y-auto"))
    ) {
      return element as HTMLDivElement;
    }
    element = element.parentElement;
  }
  throw new Error("Expected a Folio scroll container");
}

function flushRestorationFrame() {
  const callbacks = restorationFrames.splice(0);
  expect(callbacks).not.toHaveLength(0);
  act(() => {
    for (const callback of callbacks) callback(performance.now());
  });
}

function restorationRecord(
  overrides: Partial<FolioRestoration> = {},
): FolioRestoration {
  return {
    tabId: "t1",
    path: "notes/alpha.md",
    revision: "revision-1",
    scrollTop: 48,
    anchor: { path: [0, 0], offset: 2, text: "Editable body" },
    focus: { path: [0, 0], offset: 7, text: "Editable body" },
    ...overrides,
  };
}

function queueHistoryRestoration(
  locationId: string,
  path: string,
  restoration: FolioRestoration | null,
) {
  if (restoration) {
    const unregister = registerFolioHistoryCapture(
      restoration.tabId,
      restoration.path,
      () => restoration,
    );
    expect(
      captureFolioHistoryLocation(
        locationId,
        restoration.tabId,
        restoration.path,
      ),
    ).toBe(true);
    unregister();
  }
  requestFolioHistoryRestoration({ tabId: "t1", path, locationId });
}

describe("Folio invalid-tab recovery", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    useCollapsibleRailMock.mockClear();
    usePageEditorMock.mockReturnValue(errorEditor());
    useWorkspaceStore.setState({
      tabs: [{ id: "t1", type: "page", path: "notes/gone.md", label: "gone" }],
      activeTabId: "t1",
    });
  });

  it("renders the recovery panel when the page query 404s", () => {
    render(<Folio tabId="t1" path="notes/gone.md" />);
    expect(screen.getByText("Folio not found.")).toBeInTheDocument();
    expect(screen.getByText("notes/gone.md")).toBeInTheDocument();
  });

  it("renders the error panel, not a not-found claim, for non-404 query errors", () => {
    usePageEditorMock.mockReturnValue({
      ...errorEditor(),
      error: { status: 500, error: "index unavailable" },
      pageNotFound: false,
    });

    render(<Folio tabId="t1" path="notes/gone.md" />);

    expect(screen.getByText("Folio hit an error.")).toBeInTheDocument();
    expect(screen.getByText("index unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Folio not found.")).not.toBeInTheDocument();
  });

  it("retry on the error panel resets errored queries so they can refetch", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue({
      ...errorEditor(),
      error: { status: 500, error: "index unavailable" },
      pageNotFound: false,
    });
    await queryClient.prefetchQuery({
      queryKey: ["folio-test-errored"],
      queryFn: () => Promise.reject(new Error("nope")),
      retry: false,
    });
    expect(queryClient.getQueryState(["folio-test-errored"])?.status).toBe(
      "error",
    );

    render(<Folio tabId="t1" path="notes/gone.md" />);
    await user.click(screen.getByRole("button", { name: /retry/i }));

    expect(queryClient.getQueryState(["folio-test-errored"])?.status).not.toBe(
      "error",
    );
  });

  it("closes the offending tab from the recovery panel", async () => {
    const user = userEvent.setup();
    render(<Folio tabId="t1" path="notes/gone.md" />);
    await user.click(screen.getByRole("button", { name: /close tab/i }));
    expect(useWorkspaceStore.getState().tabs).toHaveLength(0);
  });

  it("renders the reading column at its stored width, with a splitter", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    window.localStorage.setItem("clp.folio.column.w", "1024");

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const splitter = screen.getByRole("separator", {
      name: /resize the reading column/i,
    });
    expect(splitter).toHaveAttribute("aria-valuenow", "1024");
    const column = document.querySelector<HTMLElement>(
      "[style*='max-width: 1024px']",
    );
    expect(column).not.toBeNull();

    splitter.focus();
    await user.keyboard("{ArrowRight}");

    expect(
      screen.getByRole("separator", { name: /resize the reading column/i }),
    ).toHaveAttribute("aria-valuenow", "1056");
    // The preference outlives the session, not just the render.
    expect(window.localStorage.getItem("clp.folio.column.w")).toBe("1056");
  });

  it("keeps the editor, its overlays, and the rails working at the widest column", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    window.localStorage.setItem("clp.folio.column.w", "1400");

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    expect(
      screen.getByRole("separator", { name: /resize the reading column/i }),
    ).toHaveAttribute("aria-valuenow", "1400");

    // An overlay anchored inside the column still opens and lands its choice.
    const tags = screen.getByRole("combobox", { name: "Add tags" });
    await user.type(tags, "res");
    expect(
      await screen.findByRole("option", { name: "research" }),
    ).toBeInTheDocument();

    // The document surface and the rails are unaffected by the width.
    expect(screen.getByTestId("slate-editor")).toBeInTheDocument();
  });

  it("switches inspector tabs by keyboard without replacing the editor or losing scroll", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const editor = activeSlateEditor();
    folioScrollContainer().scrollTop = 220;
    const links = screen.getByRole("tab", { name: "Links", selected: true });
    links.focus();
    await user.keyboard("{ArrowRight}");
    expect(
      screen.getByRole("tab", { name: "Files", selected: true }),
    ).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Manage attachments" }),
    ).toBeVisible();
    await user.keyboard("{ArrowRight}");
    expect(
      screen.getByRole("tab", { name: "Page", selected: true }),
    ).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Page" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Manage attachments" }),
    ).toBeNull();
    await user.keyboard("{End}{ArrowLeft}");
    expect(links).toHaveFocus();
    expect(activeSlateEditor()).toBe(editor);
    expect(folioScrollContainer().scrollTop).toBe(220);
  });

  it("keeps the document mounted while reading and editing the same draft", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const editor = activeSlateEditor();
    const mode = screen.getByRole("combobox", { name: "Page mode" });
    await user.selectOptions(mode, "read");
    expect(screen.queryByRole("textbox", { name: "Page title" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeVisible();
    await user.selectOptions(mode, "edit");
    expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue(
      "Alpha",
    );
    expect(activeSlateEditor()).toBe(editor);
  });

  it("jumps to the selected heading from the Page outline", () => {
    const scrollTo = vi.fn();
    useScrollSpyMock.mockReturnValue({ activeIndex: 0, scrollTo });
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      editorValue: markdownToSlate("## First\n\n## Next"),
    });
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(scrollTo).toHaveBeenCalledWith(1);
  });

  // A docked panel (the base embed inspector) takes the right column's place
  // instead of covering the reading column (5.2 review I3).
  it("gives a right dock the right column's place while it is open", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    act(() => useFolioDock.getState().setRightDock(true));
    try {
      render(<Folio tabId="t1" path="notes/alpha.md" />);
      expect(
        screen.queryByRole("complementary", { name: "Page inspector" }),
      ).toBeNull();
      const grid = document.querySelector(
        "[data-folio-dock-slot]",
      )?.parentElement;
      expect(grid?.style.gridTemplateColumns).toMatch(/ 400px$/);
    } finally {
      act(() => useFolioDock.getState().setRightDock(false));
    }
  });

  it("temporarily exchanges rails on a narrow desktop without overwriting user choices", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
    const preference = window.localStorage.getItem("clp.folio.r.collapsed");
    const wide = window.innerWidth;
    try {
      vi.stubGlobal("innerWidth", 800);
      render(<Folio tabId="t1" path="notes/alpha.md" />);
      const editor = activeSlateEditor();
      expect(
        screen.getByRole("button", { name: "Show right sidebar" }),
      ).toBeVisible();
      act(() => useFolioRails.getState().toggle(FOLIO_RIGHT_RAIL));
      expect(
        screen.getByRole("button", { name: "Show left sidebar" }),
      ).toBeVisible();
      expect(screen.getByRole("tab", { name: "Links" })).toBeVisible();
      vi.stubGlobal("innerWidth", 1440);
      fireEvent(window, new Event("resize"));
      expect(
        screen.getByRole("button", { name: "Hide left sidebar" }),
      ).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Hide right sidebar" }),
      ).toBeVisible();
      expect(window.localStorage.getItem("clp.folio.r.collapsed")).toBe(
        preference,
      );
      expect(activeSlateEditor()).toBe(editor);
    } finally {
      vi.stubGlobal("innerWidth", wide);
      act(() => useFolioRails.setState({ preferred: FOLIO_LEFT_RAIL }));
    }
  });

  it("supports collapsing either sidebar independently", async () => {
    const user = userEvent.setup();
    const toggle = vi.fn();
    useCollapsibleRailMock.mockImplementation(() => ({
      collapsed: false,
      width: 240,
      toggle,
      onResizeStart: vi.fn(),
    }));
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const hideLeft = screen.getByRole("button", { name: "Hide left sidebar" });
    await user.click(hideLeft);
    await user.click(
      screen.getByRole("button", { name: "Hide right sidebar" }),
    );
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("offers both reopen actions with the rails collapsed", async () => {
    const user = userEvent.setup();
    const toggle = vi.fn();
    useCollapsibleRailMock.mockImplementation(() => ({
      collapsed: true,
      width: 240,
      toggle,
      onResizeStart: vi.fn(),
    }));
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const showLeft = screen.getByRole("button", { name: "Show left sidebar" });
    expect(
      screen.getByRole("button", { name: "Show right sidebar" }),
    ).toBeVisible();
    await user.click(showLeft);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("groups outline, properties and organization in Page", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const rail = screen.getByRole("tabpanel", { name: "Page" });
    const names = within(rail)
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent);
    expect(names).toEqual(["On this page", "Properties", "Organization"]);
    for (const old of ["Document", "Chronology", "Vitals"]) {
      expect(within(rail).queryByText(old)).toBeNull();
    }
    expect(within(rail).getByText("No headings yet.")).toBeInTheDocument();
  });

  it("gathers the page facts into one Properties list", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const rail = screen.getByRole("tabpanel", { name: "Page" });
    const dl = rail.querySelector("dl");
    assert(dl, "Properties is a definition list");
    const terms = Array.from(dl.querySelectorAll("dt")).map(
      (dt) => dt.textContent,
    );
    expect(terms).toEqual([
      "Kind",
      "Project",
      "ID",
      "Path",
      "Protection",
      "Created",
      "Modified",
      "Words",
      "Tags",
    ]);
    const tags = Array.from(dl.querySelectorAll("dt")).find(
      (dt) => dt.textContent === "Tags",
    )?.nextElementSibling;
    expect(tags).toHaveTextContent("mobile");
    expect(
      within(dl).getByRole("button", { name: /Plaintext · protect/ }),
    ).toBeInTheDocument();
  });

  it("renders the calendar section in the Page inspector", () => {
    calendarSectionMock.mockImplementation(() => (
      <div data-testid="rail-calendar" />
    ));
    try {
      usePageEditorMock.mockReturnValue(editableEditor());
      render(<Folio tabId="t1" path="notes/alpha.md" />);

      fireEvent.click(screen.getByRole("tab", { name: "Page" }));
      expect(
        within(screen.getByRole("tabpanel", { name: "Page" })).getByTestId(
          "rail-calendar",
        ),
      ).toBeVisible();
      expect(calendarSectionMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          path: "notes/alpha.md",
          createdAt: "2026-08-08T00:00:00Z",
        }),
      );
    } finally {
      calendarSectionMock.mockImplementation(() => null);
    }
  });

  it("stacks Linked from, Links out and Similar in the Links tab", () => {
    backlinksState.data = [
      {
        kind: "wiki",
        source_id: "p-hero",
        source_path: "notes/hero.md",
        source_title: "Hero of Alexandria",
        target_raw: "Alpha",
        context: "builds on alpha with the siphon",
      },
    ];
    similarState.data = { items: [{ path: "notes/near.md", title: "Near" }] };
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const rail = screen.getByRole("tabpanel", { name: "Links" });
    expect(
      within(rail)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Linked from", "Links out", "Similar"]);
    expect(within(rail).queryByRole("button", { name: /^Tags/ })).toBeNull();

    const title = within(rail).getByRole("link", {
      name: /Hero of Alexandria/,
    });
    expect(title).toBeVisible();
    const mark = rail.querySelector("mark");
    expect(mark).toHaveTextContent("alpha");
    expect(mark?.closest("[data-link-snippet]")).toHaveTextContent(
      "builds on alpha with the siphon",
    );
  });

  it("leaves the page itself out of Linked from (its own alias property)", () => {
    backlinksState.data = [
      {
        kind: "property_ref",
        source_id: "page-alpha",
        source_path: "notes/alpha.md",
        source_title: "Alpha",
        target_raw: "Alpha",
        context: "frontmatter field: aliases",
      },
    ];
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const rail = screen.getByRole("tabpanel", { name: "Links" });
    expect(within(rail).getByText("No pages link here yet.")).toBeVisible();
  });

  it("shows one Linked from entry per source page", () => {
    const link = {
      kind: "wiki",
      source_id: "p-hero",
      source_path: "notes/hero.md",
      source_title: "Hero",
      target_raw: "Alpha",
    };
    backlinksState.data = [
      { ...link, context: "first alpha mention" },
      { ...link, context: "second alpha mention" },
    ];
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const rail = screen.getByRole("tabpanel", { name: "Links" });
    expect(within(rail).getAllByRole("link", { name: /Hero/ })).toHaveLength(1);
    const section = within(rail)
      .getByRole("heading", { name: "Linked from" })
      .closest("section");
    expect(section?.querySelector("[data-section-caption]")).toHaveTextContent(
      "1",
    );
  });

  it("lists unlinked mentions after Linked from", () => {
    unlinkedState.data = [
      {
        source_id: "p-water",
        source_path: "notes/water.md",
        source_title: "Water and the city",
        matched: "alpha",
        context: "the alpha of all clocks",
      },
    ];
    similarState.data = { items: [{ path: "notes/near.md", title: "Near" }] };
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const rail = screen.getByRole("tabpanel", { name: "Links" });
    expect(
      within(rail)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Linked from", "Unlinked mentions", "Links out", "Similar"]);
    const section = within(rail)
      .getByRole("heading", { name: "Unlinked mentions" })
      .closest("section");
    assert(section, "Unlinked mentions section");
    expect(section.querySelector("[data-section-caption]")).toHaveTextContent(
      "1",
    );
    const entry = within(section).getByRole("link", {
      name: /Water and the city/,
    });
    expect(entry).toBeVisible();
    expect(entry.querySelector("[data-link-snippet] mark")).toHaveTextContent(
      "alpha",
    );
  });

  it("hides Unlinked mentions when there are none", () => {
    unlinkedState.data = [];
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(
      screen.queryByRole("heading", { name: "Unlinked mentions" }),
    ).toBeNull();
  });

  it("says so when nothing links here, and hides Similar when empty", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const rail = screen.getByRole("tabpanel", { name: "Links" });
    expect(within(rail).getByText("No pages link here yet.")).toBeVisible();
    expect(within(rail).queryByRole("heading", { name: "Similar" })).toBeNull();
  });

  it("suggests indexed tags while editing folio tags", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.type(screen.getByRole("combobox", { name: "Add tags" }), "res");

    expect(
      await screen.findByRole("option", { name: "research" }),
    ).toBeInTheDocument();
  });

  it("queries a bounded suggestion set as the Folio draft changes", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    useTagsMock.mockClear();

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const input = screen.getByRole("combobox", { name: "Add tags" });
    await user.type(input, "clep");

    await waitFor(() =>
      expect(useTagSuggestionsMock).toHaveBeenCalledWith("clep", 12, true),
    );
    expect(screen.getByRole("option", { name: "clepsydra" })).toBeVisible();
    expect(useTagsMock).not.toHaveBeenCalled();

    await user.type(input, "sydra");
    await waitFor(() =>
      expect(useTagSuggestionsMock).toHaveBeenCalledWith("clepsydra", 12, true),
    );
    expect(screen.getByRole("option", { name: "clepsydra" })).toBeVisible();
  });

  it("keeps raw tag editing and blur-save operational without a tag index", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    useTagSuggestionsMock.mockReturnValue({
      data: undefined,
      error: new Error("tag suggestions unavailable"),
      isLoading: false,
      refetch: vi.fn(),
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const input = screen.getByRole("combobox", { name: "Add tags" });
    await user.type(input, "ad-hoc");

    expect(
      screen.queryByRole("listbox", { name: "Tag suggestions" }),
    ).toBeNull();
    fireEvent.blur(input);

    expect(editor.setTags).toHaveBeenCalledOnce();
    expect(editor.setTags).toHaveBeenCalledWith(["mobile", "ad-hoc"]);
    expect(editor.saveNow).toHaveBeenCalledOnce();
  });

  it("renders a locked folio without mounting Slate or exposing armor", () => {
    const armor = "-----BEGIN AGE ENCRYPTED FILE----- SECRET ARMOR";
    usePageEditorMock.mockReturnValue({
      isLoading: false,
      error: null,
      isDraft: false,
      title: "Private plans",
      tags: ["private"],
      saveNow: vi.fn(),
      kind: "NOTE",
      bodyMarkdown: "",
      inferred: true,
      project: null,
      initialValue: [{ type: "paragraph", children: [{ text: armor }] }],
      editorRevision: 1,
      encrypted: true,
      pageId: "page-private",
      encryptionState: { status: "locked" },
    });

    render(<Folio tabId="t1" path="notes/private.md" />);

    expect(
      screen.getByRole("heading", { name: "Private plans" }),
    ).toBeVisible();
    expect(screen.queryByTestId("slate-editor")).toBeNull();
    expect(document.body.textContent).not.toContain(armor);
    expect(screen.getByTestId("folio-properties")).toBeVisible();
    expect(folioPropertiesMock).toHaveBeenLastCalledWith({
      pageId: "page-private",
      path: "notes/private.md",
      locked: true,
      readOnly: false,
    });
    expect(
      screen.queryByRole("button", { name: "Raw Markdown" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/END OF FILE/)).toBeNull();
  });
});

describe("Folio outbound links", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
  });

  it("excludes metadata edges from the Links count, badge, and list", async () => {
    outlinksState.data = [
      ...Array.from({ length: 5 }, (_, index) => ({
        kind: "property_ref",
        source_field: "tags",
        target_id: `tag-${index}`,
        target_path: `notes/tag-${index}.md`,
        target_raw: `tag-${index}`,
      })),
      {
        kind: "wiki",
        source_field: null,
        target_id: "page-1",
        target_path: "notes/real.md",
        target_raw: "Real",
      },
    ];

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const rail = screen.getByRole("tabpanel", { name: "Links" });
    const linksOut = within(rail)
      .getByRole("heading", { name: "Links out" })
      .closest("section");
    assert(linksOut, "Links out section");
    expect(linksOut.querySelector("[data-section-caption]")).toHaveTextContent(
      "1",
    );
    expect(within(linksOut).getByText("Real")).toBeVisible();
    expect(screen.queryByText("tag-0")).toBeNull();
  });
});

describe("Folio raw Markdown mode", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
  });

  it("offers raw Markdown on a generic editable Folio", () => {
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    expect(screen.getByRole("button", { name: "Raw Markdown" })).toBeVisible();
  });

  it("snapshots the current unsaved rich draft instead of stale server Markdown", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    const exactDraft = "Current unsaved draft  \n\n- [ ] still local\n";
    editor.getPlaintext.mockReturnValue(exactDraft);
    usePageEditorMock.mockReturnValue(editor);

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));

    expect(editor.getPlaintext).toHaveBeenCalledOnce();
    expect(editor.getRevision).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      exactDraft,
    );
    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("cancels an unchanged session without normalizing or saving", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen.queryByRole("textbox", { name: "Raw Markdown" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Page body" })).toHaveValue(
      "Editable body",
    );
    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("discards an exact changed raw draft on Cancel without mutating the page editor", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    const discarded = "  exact raw text  \r\n\r\nwith spacing\t";

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: discarded },
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("textbox", { name: "Page body" })).toHaveValue(
      "Editable body",
    );
    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("applies the exact raw draft once and returns to the rich editor", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    const exactRaw = "# Exact  \n\n- item\n\n";

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: exactRaw },
    });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(editor.setBodyMarkdown).toHaveBeenCalledOnce();
    expect(editor.setBodyMarkdown).toHaveBeenCalledWith(exactRaw);
    expect(
      screen.queryByRole("textbox", { name: "Raw Markdown" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Page body" })).toBeVisible();
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("keeps an exact dirty raw draft recoverable when an encrypted Folio locks", async () => {
    const user = userEvent.setup();
    const plainEditor = {
      ...editableEditor(),
      encrypted: true,
      encryptionState: { status: "plain" as const, body: "Editable body" },
    };
    usePageEditorMock.mockReturnValue(plainEditor);
    const view = render(<Folio tabId="t1" path="notes/private.md" />);

    expect(
      screen.getByRole("button", { name: "Lock encrypted notes" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    const exactRaw = "Private raw draft stays recoverable  \n";
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: exactRaw },
    });

    usePageEditorMock.mockReturnValue({
      ...plainEditor,
      encryptionState: { status: "locked" as const },
    });
    view.rerender(<Folio tabId="t1" path="notes/private.md" />);

    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      exactRaw,
    );
    expect(
      screen.queryByRole("button", { name: "Lock encrypted notes" }),
    ).toBeNull();
    const options = useBlockerMock.mock.calls.at(-1)?.[0] as {
      shouldBlockFn: () => boolean;
      enableBeforeUnload: boolean;
    };
    expect(options.shouldBlockFn()).toBe(true);
    expect(options.enableBeforeUnload).toBe(true);
  });

  it("guards a today-draft retarget through Stay and consumes it once on Leave", async () => {
    const user = userEvent.setup();
    const draftPath = todayJournalPath();
    const canonicalPath = "journals/archive/today.md";
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    useWorkspaceStore.setState({
      tabs: [{ id: "t1", type: "page", path: draftPath, label: "Today" }],
      activeTabId: "t1",
    });
    const view = render(<TabContent />);

    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    const exactRaw = "Today draft before canonical retarget  \n";
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: exactRaw },
    });

    journalTodayState.data = {
      path: canonicalPath,
      meta: { title: "Today" },
    };
    view.rerender(<TabContent />);

    expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(draftPath);
    expect(
      screen.getByRole("dialog", { name: "Unsaved raw Markdown" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(draftPath);
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      exactRaw,
    );

    journalTodayState.data = {
      path: canonicalPath,
      meta: { title: "Today" },
    };
    view.rerender(<TabContent />);
    await user.click(screen.getByRole("button", { name: "Leave" }));

    await waitFor(() =>
      expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(canonicalPath),
    );
    expect(usePageEditorMock).toHaveBeenLastCalledWith(
      canonicalPath,
      undefined,
    );
    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
  });

  it("retains exact raw text and reports a conversion diagnostic when Apply throws", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    editor.setBodyMarkdown.mockImplementation(() => {
      throw new Error("Unexpected construct on line 2");
    });
    usePageEditorMock.mockReturnValue(editor);
    const exactRaw = "# Keep me\n\n<broken  \n";

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: exactRaw },
    });
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(editor.setBodyMarkdown).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      exactRaw,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /could not be applied.*Unexpected construct on line 2/i,
    );
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("refuses Apply when the page revision changed after entry", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: "Local raw draft" },
    });
    editor.getRevision.mockReturnValue("revision-2");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Local raw draft",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /changed after raw Markdown mode opened/i,
    );
  });

  it("blocks only a changed raw draft and resolves Stay or Leave explicitly", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    const view = render(<Folio tabId="t1" path="notes/alpha.md" />);

    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    let options = useBlockerMock.mock.calls.at(-1)?.[0] as {
      shouldBlockFn: () => boolean;
      enableBeforeUnload: boolean;
      withResolver: boolean;
    };
    expect(options.shouldBlockFn()).toBe(false);
    expect(options.enableBeforeUnload).toBe(false);
    expect(options.withResolver).toBe(true);

    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: "Dirty raw draft" },
    });
    options = useBlockerMock.mock.calls.at(-1)?.[0] as typeof options;
    expect(options.shouldBlockFn()).toBe(true);
    expect(options.enableBeforeUnload).toBe(true);

    const reset = vi.fn();
    blockerState.current = { status: "blocked", reset };
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(reset).toHaveBeenCalledOnce();
    blockerState.current = { status: "idle" };
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Dirty raw draft",
    );

    const proceed = vi.fn();
    blockerState.current = { status: "blocked", proceed };
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Leave" }));

    expect(proceed).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("textbox", { name: "Raw Markdown" }),
    ).not.toBeInTheDocument();
    expect(editor.setBodyMarkdown).not.toHaveBeenCalled();
    expect(editor.onSlateChange).not.toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();
  });

  it("blocks active-tab remounts before workspace mutation and resolves the pending activation once", async () => {
    const user = userEvent.setup();
    const alphaEditor = editableEditor();
    const betaEditor = editableEditor();
    betaEditor.title = "Beta";
    betaEditor.initialValue = [
      { type: "paragraph", children: [{ text: "Beta body" }] },
    ];
    usePageEditorMock.mockImplementation((path: string) =>
      path === "notes/alpha.md" ? alphaEditor : betaEditor,
    );
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "t1",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
          lastActiveAt: 2,
        },
        {
          id: "t2",
          type: "page",
          path: "notes/beta.md",
          label: "Beta",
          lastActiveAt: 1,
        },
      ],
      activeTabId: "t1",
    });
    render(<TabContent />);

    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: "Do not lose this exact draft  \n" },
    });
    await user.click(screen.getByRole("button", { name: "Beta" }));

    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
    expect(
      screen.getByRole("dialog", { name: "Unsaved raw Markdown" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Do not lose this exact draft  \n",
    );

    await user.click(screen.getByRole("button", { name: "Beta" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));

    await waitFor(() =>
      expect(useWorkspaceStore.getState().activeTabId).toBe("t2"),
    );
    expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue(
      "Beta",
    );
    expect(alphaEditor.setBodyMarkdown).not.toHaveBeenCalled();
  });

  it("blocks an active path retarget before TabContent remounts", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    render(<TabContent />);

    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Raw Markdown" }), {
      target: { value: "Pending across move\n" },
    });
    act(() => {
      useWorkspaceStore
        .getState()
        .updateTabPath("t1", "archive/alpha.md", "Alpha");
    });

    expect(useWorkspaceStore.getState().tabs[0]?.path).toBe("notes/alpha.md");
    expect(
      screen.getByRole("dialog", { name: "Unsaved raw Markdown" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Pending across move\n",
    );
    act(() => {
      useWorkspaceStore
        .getState()
        .updateTabPath("t1", "archive/alpha.md", "Alpha");
    });

    await user.click(screen.getByRole("button", { name: "Leave" }));

    await waitFor(() =>
      expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(
        "archive/alpha.md",
      ),
    );
    expect(usePageEditorMock).toHaveBeenLastCalledWith(
      "archive/alpha.md",
      undefined,
    );
  });
});
describe("Folio kind assignment", () => {
  it("renders the resolved Journal kind as fixed", () => {
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      kind: "JOURNAL",
    });
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const kind = screen.getByRole("combobox", { name: "Kind" });
    expect(kind).toBeDisabled();
    expect(kind).toHaveValue("Journal");
    expect(screen.getByText("· fixed")).toBeInTheDocument();
    expect(kind).toHaveAccessibleDescription("Journal kind cannot be changed.");
  });

  it("displays an existing quotation kind without offering it for reassignment", async () => {
    const user = userEvent.setup();
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      kind: "QUOTE",
    });
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "quotes/example.md", label: "Example" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="quotes/example.md" />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const kind = screen.getByRole("combobox", { name: "Kind" });
    expect(kind).toHaveValue("Quote");
    await user.click(kind);
    expect(screen.queryByRole("option", { name: "Quote" })).toBeNull();
    expect(screen.getByRole("option", { name: "Note" })).toBeVisible();
  });
});

describe("Folio project field", () => {
  afterEach(() => {
    projectsState.list = [];
  });

  it("assigns the durable declaration through the normal refile operation", async () => {
    const user = userEvent.setup();
    projectPick.ensure.mockResolvedValueOnce("River");
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    await user.type(screen.getByRole("combobox", { name: "Project" }), "river");
    await user.click(
      await screen.findByRole("option", { name: /Create Project/ }),
    );
    expect(projectPick.assign).toHaveBeenCalledWith(
      {
        params: { path: { path: "notes/alpha.md" } },
        body: { project: "River" },
      },
      expect.anything(),
    );
  });

  it("opens the project list on click, like Kind", async () => {
    const user = userEvent.setup();
    projectsState.list = ["clepsydra", "falls"];
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    expect(screen.getByRole("option", { name: "clepsydra" })).toBeVisible();
    expect(screen.getByRole("option", { name: "falls" })).toBeVisible();
  });
});

describe("Folio property placement", () => {
  it("places editable projected properties between the title and body", () => {
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const title = screen.getByRole("textbox", { name: "Page title" });
    const properties = screen.getByTestId("folio-properties");
    const body = screen.getByRole("textbox", { name: "Page body" });
    expect(
      title.compareDocumentPosition(properties) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      properties.compareDocumentPosition(body) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(properties.closest("aside")).toBeNull();
    expect(screen.getAllByTestId("folio-properties")).toHaveLength(1);
    expect(screen.getAllByRole("textbox", { name: "Page body" })).toHaveLength(
      1,
    );
    expect(folioPropertiesMock).toHaveBeenLastCalledWith({
      pageId: "page-alpha",
      path: "notes/alpha.md",
      locked: false,
      readOnly: false,
    });
  });

  // The read-only Kind read "NOTE" beside an editable KindSelect reading
  // "Note" (5.3 review I2).
  it("shows a read-only kind in sentence case", () => {
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue({ ...editableEditor(), offline: true });
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const properties = screen.getByRole("tabpanel", { name: "Page" });
    expect(within(properties).getByText("Note")).toBeVisible();
    expect(within(properties).queryByText("NOTE")).toBeNull();
  });

  it("places projected properties between the read-only header and body", () => {
    mobileLayoutState.matches = false;
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      readonly: true,
      setReadonly: vi.fn().mockResolvedValue(undefined),
    });
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const header = screen.getByRole("region", { name: "Page metadata" });
    const properties = screen.getByTestId("folio-properties");
    const body = screen.getByRole("textbox", { name: "Page body" });
    expect(
      within(header).getByRole("heading", { name: "Alpha", level: 1 }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Raw Markdown" })).toBeVisible();
    expect(properties).toBeVisible();
    expect(body).toBeVisible();
    expect(
      header.compareDocumentPosition(properties) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      properties.compareDocumentPosition(body) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(properties.closest("aside")).toBeNull();
    expect(
      screen.getAllByRole("region", { name: "Page metadata" }),
    ).toHaveLength(1);
    expect(screen.getAllByTestId("folio-properties")).toHaveLength(1);
    expect(screen.getAllByRole("textbox", { name: "Page body" })).toHaveLength(
      1,
    );
    expect(folioPropertiesMock).toHaveBeenLastCalledWith({
      pageId: "page-alpha",
      path: "notes/alpha.md",
      locked: false,
      readOnly: true,
    });
  });

  it("keeps the normal Folio usable when the property projection fails", () => {
    mobileLayoutState.matches = false;
    folioPropertiesState.failed = true;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Property projection unavailable",
    );
    expect(screen.getByRole("textbox", { name: "Page body" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Page title" })).toBeVisible();
  });
});

describe("Folio attachment protection plumbing", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
  });

  it("gates encrypted-page uploads while plaintext-page uploads remain immediate", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      encrypted: true,
    });
    const protectedView = render(<Folio tabId="t1" path="notes/alpha.md" />);

    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    await user.click(
      screen.getByRole("button", { name: "Manage attachments" }),
    );
    fireEvent.change(await screen.findByLabelText("Upload attachment"), {
      target: {
        files: [new File(["image"], "diagram.png", { type: "image/png" })],
      },
    });
    expect(
      screen.getByRole("dialog", { name: "Store plaintext attachment?" }),
    ).toBeVisible();
    expect(attachmentUploadMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    protectedView.unmount();

    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    await user.click(
      screen.getByRole("button", { name: "Manage attachments" }),
    );
    fireEvent.change(await screen.findByLabelText("Upload attachment"), {
      target: {
        files: [new File(["image"], "diagram.png", { type: "image/png" })],
      },
    });

    await waitFor(() => expect(attachmentUploadMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hands decrypted Markdown to the protected attachment audit without mutating", async () => {
    const user = userEvent.setup();
    const body =
      "[Missing paper](/api/vault/attachments/private/missing%20paper.pdf)";
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      encrypted: true,
      bodyMarkdown: body,
      initialValue: markdownToSlate(body),
      editorValue: markdownToSlate(body),
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    await user.click(
      screen.getByRole("button", { name: "Manage attachments" }),
    );

    const audit = await screen.findByRole("region", {
      name: "Plaintext attachment references",
    });
    expect(within(audit).getByText("private/missing paper.pdf")).toBeVisible();
    expect(attachmentUploadMock).not.toHaveBeenCalled();
    expect(attachmentRemoveMock).not.toHaveBeenCalled();
  });
});

describe("Folio page archival wiring", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    navigateMock.mockClear();
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "tab-alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
      ],
      activeTabId: "tab-alpha",
      navigationMode: "smart",
      openHistory: [],
      quires: {},
    });
  });

  it("stores the loaded page UUID separately from the random tab ID", async () => {
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<Folio tabId="tab-alpha" path="notes/alpha.md" />);

    await waitFor(() =>
      expect(useWorkspaceStore.getState().tabs[0]).toMatchObject({
        id: "tab-alpha",
        pageId: "page-alpha",
      }),
    );
  });

  it.each([
    [
      "read-only captured",
      {
        readonly: true,
        archive: { snapshot_hash: "sha256:captured" },
      },
    ],
    [
      "locked encrypted",
      {
        encrypted: true,
        encryptionState: { status: "locked" as const },
      },
    ],
  ])(
    "keeps persisted %s pages archivable without changing their state",
    async (_label, editorOverrides) => {
      const editor = { ...editableEditor(), ...editorOverrides };
      usePageEditorMock.mockReturnValue(editor);

      render(<Folio tabId="tab-alpha" path="notes/alpha.md" />);
      if ("readonly" in editorOverrides)
        fireEvent.click(screen.getByRole("tab", { name: "Page" }));
      expect(
        await screen.findByRole("button", { name: "Archive page" }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: /move or rename page/i }),
      ).not.toBeInTheDocument();
    },
  );

  it("closes every matching tab and lands desktop on the workspace launcher", async () => {
    const user = userEvent.setup();
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "tab-alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
        },
        {
          id: "tab-legacy-alpha",
          pageId: "page-alpha",
          type: "page",
          path: "notes/legacy-alpha.md",
          label: "Legacy Alpha",
        },
        {
          id: "duplicate-alpha",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha duplicate",
        },
      ],
      activeTabId: "tab-alpha",
      openHistory: [{ path: "notes/alpha.md", openedAt: 1 }],
    });

    render(<TabContent />);
    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    await user.click(
      within(screen.getByRole("tabpanel", { name: "Page" })).getByRole(
        "button",
        { name: "Page actions" },
      ),
    );
    await user.click(
      await screen.findByRole("button", { name: "Archive page" }),
    );

    await waitFor(() => expect(useWorkspaceStore.getState().tabs).toEqual([]));
    expect(useWorkspaceStore.getState().activeTabId).toBeNull();
    expect(screen.getByRole("button", { name: /^Open console/ })).toBeVisible();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("returns mobile home after successful archival", async () => {
    const user = userEvent.setup();
    mobileLayoutState.matches = true;
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<TabContent />);
    await user.click(screen.getByRole("button", { name: "Page details" }));
    const detailsDialog = screen.getByRole("dialog", {
      name: "Page details",
    });
    await user.click(
      within(detailsDialog).getByRole("tab", { name: "Properties" }),
    );
    await user.click(
      within(detailsDialog).getByRole("button", { name: "Page actions" }),
    );
    await user.click(
      await within(detailsDialog).findByRole("button", {
        name: "Archive page",
      }),
    );

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({ to: "/" }));
    expect(useWorkspaceStore.getState().tabs).toEqual([]);
  });
});

describe("Folio mobile presentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mobileLayoutState.matches = true;
    usePageEditorMock.mockReturnValue(editableEditor());
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
  });

  it("keeps the page editable without initializing desktop rails", async () => {
    const user = userEvent.setup();
    render(<Folio tabId="t1" path="notes/alpha.md" />);

    const title = screen.getByRole("textbox", { name: "Page title" });
    const properties = screen.getByTestId("folio-properties");
    const body = screen.getByRole("textbox", { name: "Page body" });
    expect(
      title.compareDocumentPosition(properties) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      properties.compareDocumentPosition(body) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(screen.getAllByTestId("folio-properties")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Hide right sidebar" }),
    ).not.toBeInTheDocument();
    expect(useCollapsibleRailMock).not.toHaveBeenCalled();

    const pageBar = screen.getByRole("navigation", { name: "Page controls" });
    expect(pageBar).toHaveTextContent("Saved");
    expect(screen.getByRole("main")).not.toHaveTextContent("Saved");

    await user.click(screen.getByRole("button", { name: "Page details" }));
    const detailsDialog = screen.getByRole("dialog", {
      name: "Page details",
    });
    expect(detailsDialog).toBeVisible();
    await user.click(
      within(detailsDialog).getByRole("tab", { name: "Properties" }),
    );
    expect(screen.getByText("notes/alpha.md")).toBeVisible();
    expect(within(detailsDialog).queryByTestId("folio-properties")).toBeNull();
    expect(folioPropertiesMock).toHaveBeenLastCalledWith({
      pageId: "page-alpha",
      path: "notes/alpha.md",
      locked: false,
      readOnly: false,
    });

    await user.click(
      within(detailsDialog).getByRole("tab", { name: /^Linked · \d+$/ }),
    );
    expect(within(detailsDialog).getByText("Linked from")).toBeVisible();
  });

  it("labels the page bar with the page's quire", () => {
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "t1",
          type: "page",
          path: "notes/alpha.md",
          label: "Alpha",
          quireId: "q1",
        },
      ],
      activeTabId: "t1",
      quires: {
        q1: { id: "q1", name: "Research", color: "ochre", collapsed: false },
      },
    });
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(
      screen.getByRole("navigation", { name: "Page controls" }),
    ).toHaveTextContent("Research");
  });

  it("shows a save conflict compactly in the page bar", () => {
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      saveStatus: "error",
      revisionConflict: { current_revision: "r2" },
      reloadAfterConflict: vi.fn(async () => {}),
    });
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const pageBar = screen.getByRole("navigation", { name: "Page controls" });
    expect(within(pageBar).getByText("Page changed on disk")).toHaveClass(
      "sr-only",
    );
    expect(
      within(pageBar).getByRole("button", { name: "Reload from disk" }),
    ).toBeVisible();
  });

  it("rehydrates unsaved body state across breakpoint changes", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    mobileLayoutState.matches = false;
    const { rerender } = render(<Folio tabId="t1" path="notes/alpha.md" />);

    const desktopBody = screen.getByRole("textbox", { name: "Page body" });
    await user.clear(desktopBody);
    await user.type(desktopBody, "Unsaved across layouts");
    expect(editor.onSlateChange).toHaveBeenCalled();
    expect(editor.saveNow).not.toHaveBeenCalled();

    mobileLayoutState.matches = true;
    rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(screen.getByRole("textbox", { name: "Page body" })).toHaveValue(
      "Unsaved across layouts",
    );

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(editor.saveNow).toHaveBeenCalledOnce();

    mobileLayoutState.matches = false;
    rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(screen.getByRole("textbox", { name: "Page body" })).toHaveValue(
      "Unsaved across layouts",
    );
  });

  it("keeps raw Markdown controls directly usable on mobile", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    editor.getPlaintext.mockReturnValue("Mobile raw draft\n");
    usePageEditorMock.mockReturnValue(editor);

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    await user.click(screen.getByRole("button", { name: "Raw Markdown" }));

    expect(screen.getByRole("textbox", { name: "Raw Markdown" })).toHaveValue(
      "Mobile raw draft\n",
    );
    expect(screen.getByRole("button", { name: "Apply" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("delegates mobile usable-history Back to the router blocker lifecycle", async () => {
    const user = userEvent.setup();
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    routerHistory.canGoBack.mockReturnValue(true);
    routerHistory.location.state = {
      __TSR_index: 1,
      folioOriginTabId: "origin",
    };
    useWorkspaceStore.setState({
      tabs: [
        {
          id: "origin",
          type: "page",
          path: "notes/origin.md",
          label: "Origin",
        },
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
    render(<TabContent />);

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(routerHistory.back).toHaveBeenCalledOnce();
    expect(useWorkspaceStore.getState().activeTabId).toBe("t1");
  });

  it("passes breakpoint changes as the scroll-spy reattach discriminator", () => {
    const editor = editableEditor();
    usePageEditorMock.mockReturnValue(editor);
    mobileLayoutState.matches = false;
    const { rerender } = render(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(useScrollSpyMock).toHaveBeenLastCalledWith(
      expect.anything(),
      1,
      false,
    );

    mobileLayoutState.matches = true;
    rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    expect(useScrollSpyMock).toHaveBeenLastCalledWith(
      expect.anything(),
      1,
      true,
    );
  });
});

describe("Folio in-session restoration", () => {
  beforeEach(() => {
    mobileLayoutState.matches = false;
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/alpha.md", label: "Alpha" },
      ],
      activeTabId: "t1",
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      restorationFrames.push(callback);
      return restorationFrames.length;
    });
  });

  it("restores scroll and selection only after the remounted editor is available", () => {
    const departing = editableEditor();
    departing.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(departing);
    const firstMount = render(<Folio tabId="t1" path="notes/alpha.md" />);
    const savedSelection = {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    };
    activeSlateEditor().selection = savedSelection;
    folioScrollContainer().scrollTop = 96;
    screen.getByRole("textbox", { name: "Page body" }).focus();

    firstMount.unmount();

    const returning = editableEditor();
    returning.initialValue[0].children[0].text =
      "Edited leaf, unchanged revision";
    returning.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(returning);
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredEditor = activeSlateEditor();
    const restoredScroller = folioScrollContainer();
    expect(restoredEditor.selection).toBeNull();
    expect(restoredScroller.scrollTop).toBe(0);

    flushRestorationFrame();

    expect(restoredScroller.scrollTop).toBe(96);
    expect(restoredEditor.selection).toEqual(savedSelection);
  });

  it("restores scroll when changed-revision selection text is stale", () => {
    const departing = editableEditor();
    departing.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(departing);
    const firstMount = render(<Folio tabId="t1" path="notes/alpha.md" />);
    activeSlateEditor().selection = {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    };
    folioScrollContainer().scrollTop = 64;
    firstMount.unmount();

    const returning = editableEditor();
    returning.initialValue[0].children[0].text = "Different leaf text";
    returning.getRevision.mockReturnValue("revision-2");
    usePageEditorMock.mockReturnValue(returning);
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredEditor = activeSlateEditor();
    const restoredScroller = folioScrollContainer();

    flushRestorationFrame();

    // Defect caught: invalid stale selection used to abort independent scroll restoration.
    expect(restoredScroller.scrollTop).toBe(64);
    expect(restoredEditor.selection).toBeNull();
  });

  it("prefers a matching history snapshot over latest tab state", () => {
    saveFolioRestoration(restorationRecord({ scrollTop: 12 }));
    queueHistoryRestoration(
      "history-alpha",
      "notes/alpha.md",
      restorationRecord({ scrollTop: 91 }),
    );
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    // Defect caught: latest-per-tab state used to override the visited history location.
    expect(restoredScroller.scrollTop).toBe(91);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
    act(() => {
      for (const callback of restorationFrames.splice(0)) {
        callback(performance.now());
      }
    });
    // Defect caught: consuming history used to schedule latest-per-tab on the next RAF.
    expect(restoredScroller.scrollTop).toBe(91);
  });

  it("consumes a matching missing snapshot without applying latest tab state", () => {
    saveFolioRestoration(restorationRecord({ scrollTop: 70 }));
    queueHistoryRestoration("history-missing", "notes/alpha.md", null);
    usePageEditorMock.mockReturnValue(editableEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    restoredScroller.scrollTop = 23;
    flushRestorationFrame();

    // Defect caught: a missing history snapshot used to fall through to a different visit.
    expect(restoredScroller.scrollTop).toBe(23);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
    act(() => {
      for (const callback of restorationFrames.splice(0)) {
        callback(performance.now());
      }
    });
    // Defect caught: consuming a missing snapshot used to apply latest state one RAF later.
    expect(restoredScroller.scrollTop).toBe(23);
  });

  it("keeps a history request through loading and retryable error", () => {
    queueHistoryRestoration(
      "history-after-retry",
      "notes/alpha.md",
      restorationRecord({ scrollTop: 83 }),
    );
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      isLoading: true,
    });
    const view = render(<Folio tabId="t1" path="notes/alpha.md" />);

    // Defect caught: loading used to strand the request before content could restore it.
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md")?.request
        .locationId,
    ).toBe("history-after-retry");

    usePageEditorMock.mockReturnValue({
      ...errorEditor(),
      error: { status: 500, error: "index unavailable" },
      pageNotFound: false,
    });
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    // Defect caught: a retryable failure used to discard the pending visit.
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md")?.request
        .locationId,
    ).toBe("history-after-retry");

    usePageEditorMock.mockReturnValue(editableEditor());
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    expect(restoredScroller.scrollTop).toBe(83);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
  });

  it("keeps a history request locked until the Folio unlocks", () => {
    useWorkspaceStore.setState({
      tabs: [
        { id: "t1", type: "page", path: "notes/private.md", label: "Private" },
      ],
      activeTabId: "t1",
    });
    queueHistoryRestoration(
      "history-private",
      "notes/private.md",
      restorationRecord({
        path: "notes/private.md",
        scrollTop: 57,
        anchor: null,
        focus: null,
      }),
    );
    const lockedEditor = {
      ...editableEditor(),
      encrypted: true,
      encryptionState: { status: "locked" as const },
    };
    usePageEditorMock.mockReturnValue(lockedEditor);
    const view = render(<Folio tabId="t1" path="notes/private.md" />);

    // Defect caught: the locked shell used to lose the visit before an editor existed.
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/private.md")?.request
        .locationId,
    ).toBe("history-private");

    usePageEditorMock.mockReturnValue({
      ...lockedEditor,
      encryptionState: { status: "plain" as const, body: "Editable body" },
    });
    view.rerender(<Folio tabId="t1" path="notes/private.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    expect(restoredScroller.scrollTop).toBe(57);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/private.md"),
    ).toBeNull();
  });

  it("consumes a valid history request in read-only conversation mode", () => {
    queueHistoryRestoration(
      "history-conversation",
      "notes/alpha.md",
      restorationRecord({
        scrollTop: 36,
        anchor: null,
        focus: null,
      }),
    );
    usePageEditorMock.mockReturnValue({
      ...editableEditor(),
      kind: "AI_CONVERSATION",
    });

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    // Defect caught: read-only presentation used to leave a valid visit pending forever.
    expect(restoredScroller.scrollTop).toBe(36);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
  });

  it("applies and consumes a superseding same-tab request", () => {
    queueHistoryRestoration(
      "history-first",
      "notes/alpha.md",
      restorationRecord({ scrollTop: 44 }),
    );
    usePageEditorMock.mockReturnValue(editableEditor());
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();

    act(() => {
      queueHistoryRestoration(
        "history-second",
        "notes/alpha.md",
        restorationRecord({
          scrollTop: 58,
          anchor: { path: [0, 0], offset: 1, text: "Editable body" },
          focus: { path: [0, 0], offset: 4, text: "Editable body" },
        }),
      );
    });
    flushRestorationFrame();

    // Defect caught: the first scheduled restore used to strand its newer replacement.
    expect(restoredScroller.scrollTop).toBe(58);
    expect(activeSlateEditor().selection).toEqual({
      anchor: { path: [0, 0], offset: 1 },
      focus: { path: [0, 0], offset: 4 },
    });
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
  });

  it("restores a same-tab history request that arrives after mount", () => {
    usePageEditorMock.mockReturnValue(editableEditor());
    const view = render(<Folio tabId="t1" path="notes/alpha.md" />);
    restorationFrames.length = 0;
    queueHistoryRestoration(
      "history-same-tab",
      "notes/alpha.md",
      restorationRecord({
        scrollTop: 62,
        anchor: null,
        focus: null,
      }),
    );

    act(() => {
      useWorkspaceStore.getState().activateTabFromHistory("t1");
    });
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    // Defect caught: an already-mounted same-tab visit had no changed restore dependency.
    expect(restoredScroller.scrollTop).toBe(62);
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
  });

  it("discards a matching history request after a settled not-found", () => {
    queueHistoryRestoration(
      "history-gone",
      "notes/alpha.md",
      restorationRecord(),
    );
    usePageEditorMock.mockReturnValue(errorEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    // Defect caught: an impossible destination used to remain pending after a settled 404.
    expect(
      readFolioHistoryRestorationRequest("t1", "notes/alpha.md"),
    ).toBeNull();
  });

  it("restores scroll and selection when changed-revision text remains compatible", () => {
    saveFolioRestoration(restorationRecord({ scrollTop: 80 }));
    const returning = editableEditor();
    returning.getRevision.mockReturnValue("revision-2");
    usePageEditorMock.mockReturnValue(returning);
    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredEditor = activeSlateEditor();
    const restoredScroller = folioScrollContainer();

    flushRestorationFrame();

    expect(restoredScroller.scrollTop).toBe(80);
    expect(restoredEditor.selection).toEqual({
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    });
  });

  it("clears restoration when the same tab is repointed to another path", () => {
    saveFolioRestoration(restorationRecord());
    const departing = editableEditor();
    departing.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(departing);
    const mounted = render(<Folio tabId="t1" path="notes/alpha.md" />);
    activeSlateEditor().selection = {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    };
    folioScrollContainer().scrollTop = 88;
    useWorkspaceStore.getState().updateTabPath("t1", "notes/beta.md", "Beta");
    mounted.unmount();

    expect(readFolioRestoration("t1", "notes/alpha.md")).toBeNull();
  });

  it("restores the mobile document scroll container", () => {
    mobileLayoutState.matches = true;
    saveFolioRestoration(
      restorationRecord({ scrollTop: 72, anchor: null, focus: null }),
    );
    const returning = editableEditor();
    returning.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(returning);

    render(<Folio tabId="t1" path="notes/alpha.md" />);
    const restoredScroller = folioScrollContainer();
    flushRestorationFrame();

    expect(restoredScroller).toHaveClass("overflow-y-auto");
    expect(restoredScroller.scrollTop).toBe(72);
  });

  it("clears restoration when the page is unavailable", () => {
    saveFolioRestoration(restorationRecord());
    usePageEditorMock.mockReturnValue(errorEditor());

    render(<Folio tabId="t1" path="notes/alpha.md" />);

    expect(readFolioRestoration("t1", "notes/alpha.md")).toBeNull();
  });

  it("clears restoration when its tab is deleted", () => {
    saveFolioRestoration(restorationRecord());

    useWorkspaceStore.getState().closeTab("t1");

    expect(readFolioRestoration("t1", "notes/alpha.md")).toBeNull();
  });

  it("restores selection and focus across an in-place editor remount", () => {
    const departing = editableEditor();
    departing.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(departing);
    const view = render(<Folio tabId="t1" path="notes/alpha.md" />);
    const first = activeSlateEditor();
    const savedSelection = {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    };
    first.selection = savedSelection;
    const isFocusedSpy = vi
      .spyOn(ReactEditor, "isFocused")
      .mockReturnValue(true);
    const focusSpy = vi
      .spyOn(ReactEditor, "focus")
      .mockImplementation(() => {});

    usePageEditorMock.mockReturnValue({ ...departing, editorRevision: 2 });
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    const second = activeSlateEditor();
    expect(second).not.toBe(first);

    flushRestorationFrame();

    expect(second.selection).toEqual(savedSelection);
    expect(focusSpy).toHaveBeenCalledWith(second);
    isFocusedSpy.mockRestore();
    focusSpy.mockRestore();
  });

  it("keeps selection but does not take focus when the swapped-out editor was blurred", () => {
    const departing = editableEditor();
    departing.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(departing);
    const view = render(<Folio tabId="t1" path="notes/alpha.md" />);
    const first = activeSlateEditor();
    const savedSelection = {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    };
    first.selection = savedSelection;
    const isFocusedSpy = vi
      .spyOn(ReactEditor, "isFocused")
      .mockReturnValue(false);
    const focusSpy = vi
      .spyOn(ReactEditor, "focus")
      .mockImplementation(() => {});

    usePageEditorMock.mockReturnValue({ ...departing, editorRevision: 2 });
    view.rerender(<Folio tabId="t1" path="notes/alpha.md" />);
    const second = activeSlateEditor();

    flushRestorationFrame();

    expect(second.selection).toEqual(savedSelection);
    expect(focusSpy).not.toHaveBeenCalled();
    isFocusedSpy.mockRestore();
    focusSpy.mockRestore();
  });

  it("restores selection without taking focus from an explicit control", () => {
    saveFolioRestoration(restorationRecord());
    const returning = editableEditor();
    returning.getRevision.mockReturnValue("revision-1");
    usePageEditorMock.mockReturnValue(returning);
    render(
      <>
        <button type="button">Dialog action</button>
        <Folio tabId="t1" path="notes/alpha.md" />
      </>,
    );
    const dialogAction = screen.getByRole("button", {
      name: "Dialog action",
    });
    dialogAction.focus();

    flushRestorationFrame();

    expect(activeSlateEditor().selection).toEqual({
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [0, 0], offset: 7 },
    });
    expect(dialogAction).toHaveFocus();
  });
});

describe("Task Folio metadata", () => {
  function mountTask(
    options: {
      readonly?: boolean;
      encrypted?: boolean;
      locked?: boolean;
      rejectBlockers?: boolean;
      movedPath?: string;
      patchGate?: Promise<void>;
    } = {},
  ) {
    let board: BoardResponse = structuredClone(BOARD_FIXTURE);
    const task = board.tasks[0];
    assert(task);
    const editor = {
      ...editableEditor(),
      kind: "TASK",
      pageId: task.id,
      ...options,
      encryptionState: options.locked
        ? { status: "locked" as const }
        : { status: "plain" as const, body: "Editable body" },
      beginGeneratedChange: async () => ({
        cancel: () => {},
        apply: async (write: () => Promise<unknown>) => {
          await write();
        },
      }),
    };
    usePageEditorMock.mockReturnValue(editor);
    const requests: Array<{ id: string; patch: PatchTaskRequest }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (init?.method === "PATCH") {
          const id = url.split("/").at(-1) ?? "";
          const patch = JSON.parse(String(init.body)) as PatchTaskRequest;
          requests.push({ id, patch });
          await options.patchGate;
          if (options.rejectBlockers && patch.blocked_by) {
            return Response.json(
              { error: "Blocker cycle is not allowed." },
              { status: 400 },
            );
          }
          board = applyTaskPatch(board, id, patch);
          if (patch.project !== undefined && options.movedPath) {
            board = {
              ...board,
              tasks: board.tasks.map((entry) =>
                entry.id === id
                  ? { ...entry, path: options.movedPath ?? entry.path }
                  : entry,
              ),
            };
          }
          return Response.json(board.tasks.find((entry) => entry.id === id));
        }
        if (url.includes("/api/vault/board")) return Response.json(board);
        if (url.includes("/api/vault/pages/")) {
          return Response.json({
            body: "Editable body",
            revision: "revision-2",
          });
        }
        return Response.json([]);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(fetchClient, "GET").mockImplementation(async () => {
      const response = await fetch("/api/vault/pages/task");
      return { data: await response.json(), response };
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    client.setQueryData(["board", "including-retired"], board);
    useWorkspaceStore.setState({ tabs: [], activeTabId: null });
    useWorkspaceStore.getState().openTab("page", task.path, task.title);
    const tabId = useWorkspaceStore.getState().activeTabId;
    assert(tabId);
    const view = render(
      <QueryClientProvider client={client}>
        <Folio tabId={tabId} path={task.path} />
      </QueryClientProvider>,
    );
    if (!options.locked)
      fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    return { ...view, requests, task, client, editor, tabId };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("edits Tasking metadata without duplicating the Folio document editor", async () => {
    const { requests } = mountTask();
    const metadata = await screen.findByRole("region", {
      name: "Task details",
    });
    expect(
      within(metadata).queryByRole("textbox", { name: "Title" }),
    ).toBeNull();
    expect(
      within(metadata).queryByRole("button", { name: "Archive" }),
    ).toBeNull();
    for (const name of [
      "Assignee",
      "Estimate",
      "Start date",
      "Due date",
      "Related page",
    ]) {
      expect(within(metadata).getByLabelText(name)).toBeInTheDocument();
    }
    fireEvent.change(within(metadata).getByLabelText("Assignee"), {
      target: { value: "Ada" },
    });
    fireEvent.click(
      within(metadata).getByRole("radio", { name: "P0 Critical" }),
    );
    await waitFor(() =>
      expect(requests.some(({ patch }) => patch.assignee === "Ada")).toBe(true),
    );
    expect(
      within(metadata).getByRole("radio", { name: "P0 Critical" }),
    ).toBeChecked();
    fireEvent.change(within(metadata).getByLabelText("Assignee"), {
      target: { value: "" },
    });
    await waitFor(() =>
      expect(requests.some(({ patch }) => patch.assignee === null)).toBe(true),
    );
  });

  it.each([{ readonly: true }, { encrypted: true }])(
    "refuses metadata edits on protected Folios: %j",
    async (protection) => {
      const { requests } = mountTask(protection);
      const metadata = await screen.findByRole("region", {
        name: "Task details",
      });
      expect(within(metadata).getByLabelText("Assignee")).toBeDisabled();
      expect(
        within(metadata).getByRole("radio", { name: "P0 Critical" }),
      ).toBeDisabled();
      expect(requests).toEqual([]);
    },
  );

  it("opens the exact task even with stale Tasking filters", async () => {
    useBoardStore.setState({
      opFilter: "beta",
      mode: "cycle",
      cycleSel: "old",
      editTaskId: "t3",
    });
    const { task } = mountTask();
    fireEvent.click(
      await screen.findByRole("button", { name: "Open in Tasking" }),
    );
    await waitFor(() =>
      expect(useBoardStore.getState().editTaskId).toBe(task.id),
    );
    expect(useBoardStore.getState().opFilter).toBe("ALL");
    expect(navigateMock).toHaveBeenCalledWith({ to: "/tasking", search: {} });
  });

  it("does not expose Tasking writes while the Folio is locked", () => {
    const { requests } = mountTask({ encrypted: true, locked: true });
    expect(screen.queryByRole("region", { name: "Task details" })).toBeNull();
    expect(requests).toEqual([]);
  });

  it("keeps the last edit attached to its original task when switching Folios", async () => {
    const { requests, rerender, client, editor, task } = mountTask();
    fireEvent.change(await screen.findByLabelText("Assignee"), {
      target: { value: "Ada" },
    });
    const other = BOARD_FIXTURE.tasks[2];
    assert(other);
    usePageEditorMock.mockReturnValue({ ...editor, pageId: other.id });
    rerender(
      <QueryClientProvider client={client}>
        <Folio key={other.path} tabId="other-task" path={other.path} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(requests).toContainEqual({
        id: task.id,
        patch: { assignee: "Ada" },
      }),
    );
    expect(screen.getByLabelText("Assignee")).toHaveValue("");
    expect(requests.some(({ id }) => id === other.id)).toBe(false);
  });

  it("keeps rejected blockers unchanged and still opens the task in Tasking", async () => {
    const { task } = mountTask({ rejectBlockers: true });
    const combo = await screen.findByRole("combobox", { name: "Add blocker" });
    await userEvent.click(combo);
    await userEvent.type(combo, "Task Beta");
    await userEvent.click(
      await screen.findByRole("option", { name: /TSK-0003/ }),
    );
    expect(
      (await screen.findAllByText("Blocker cycle is not allowed.")).length,
    ).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("button", { name: "Remove blocker TSK-0003" }),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Open in Tasking" }),
    );
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith({ to: "/tasking", search: {} }),
    );
    expect(useBoardStore.getState().editTaskId).toBe(task.id);
  });

  it("edits inverse blockers on the dependent task", async () => {
    const { requests } = mountTask();
    const combo = await screen.findByRole("combobox", {
      name: "Add blocked task",
    });
    await userEvent.click(combo);
    await userEvent.type(combo, "Task Beta");
    await userEvent.click(
      await screen.findByRole("option", { name: /TSK-0003/ }),
    );
    await waitFor(() =>
      expect(requests).toContainEqual({
        id: "t3",
        patch: { blocked_by: ["TSK-0001"] },
      }),
    );
    await userEvent.keyboard("{Escape}");
    expect(
      await screen.findByRole("button", {
        name: "Remove blocked task TSK-0003",
      }),
    ).toBeInTheDocument();
  });

  it("follows a project refile without discarding the Folio body", async () => {
    const movedPath = "tasks/beta/task.md";
    const { tabId } = mountTask({ movedPath });
    const metadata = await screen.findByRole("region", {
      name: "Task details",
    });
    await userEvent.click(
      within(metadata).getByRole("button", { name: /Project/ }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: /Operation Beta/ }),
    );
    await waitFor(() =>
      expect(
        useWorkspaceStore.getState().tabs.find((tab) => tab.id === tabId)?.path,
      ).toBe(movedPath),
    );
    expect(screen.getByRole("textbox", { name: "Page body" })).toHaveValue(
      "Editable body",
    );
  });

  it.each([false, true])(
    "settles a refile after unmount without hijacking a reused tab (reused=%s)",
    async (reused) => {
      let release!: () => void;
      const patchGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const movedPath = "tasks/beta/task.md";
      const { tabId, requests, unmount } = mountTask({ movedPath, patchGate });
      const metadata = await screen.findByRole("region", {
        name: "Task details",
      });
      await userEvent.click(
        within(metadata).getByRole("button", { name: /Project/ }),
      );
      await userEvent.click(
        await screen.findByRole("option", { name: /Operation Beta/ }),
      );
      await waitFor(() =>
        expect(requests).toContainEqual({
          id: "t1",
          patch: { project: "beta" },
        }),
      );
      unmount();
      if (reused) {
        useWorkspaceStore.getState().updateTabPath(tabId, "notes/another.md");
        useWorkspaceStore.getState().setTabPageId(tabId, "another-id");
      }
      await act(async () => {
        release();
        await patchGate;
      });
      await waitFor(() =>
        expect(
          useWorkspaceStore.getState().tabs.find((tab) => tab.id === tabId)
            ?.path,
        ).toBe(reused ? "notes/another.md" : movedPath),
      );
    },
  );
});
