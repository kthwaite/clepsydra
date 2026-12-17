import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./FolioProperties.mock";

const {
  collapsibleRailState,
  mobileLayoutState,
  usePageEditorMock,
  usePageMock,
  commitMock,
  historyMock,
  outlinksMock,
} = vi.hoisted(() => ({
  collapsibleRailState: { collapsed: false },
  mobileLayoutState: { matches: false },
  usePageEditorMock: vi.fn(),
  usePageMock: vi.fn(),
  commitMock: vi.fn(),
  historyMock: vi.fn(),
  outlinksMock: vi.fn(),
}));
// The rail calendar queries the index; Folio mounts here without a QueryClient.
vi.mock("#/components/calendar/FolioCalendarSection", () => ({
  FolioCalendarSection: () => null,
}));

vi.mock("#/editor/usePageEditor", () => ({
  usePageEditor: usePageEditorMock,
}));
vi.mock("#/hooks/useMobileLayout", () => ({
  useMobileLayout: () => mobileLayoutState.matches,
}));
// The expanded META rail mounts OpenFilesAccordion, which reads router history
// state through useRouterState. Stub the module so that path doesn't need a
// RouterProvider.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => (
    <a href="/archive">{children}</a>
  ),
  useBlocker: () => ({ status: "idle" as const }),
  useLocation: () => ({ pathname: "/workspace" }),
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    history: {
      back: vi.fn(),
      replace: vi.fn(),
      canGoBack: () => false,
      location: { href: "/workspace", state: {} },
    },
  }),
  useRouterState: ({
    select,
  }: {
    select: (s: {
      matches: Array<{ staticData?: { codexView?: string } }>;
    }) => unknown;
  }) => select({ matches: [{ staticData: { codexView: "workspace" } }] }),
}));
vi.mock("#/editor/SaveIndicator", () => ({ SaveIndicator: () => null }));
vi.mock("#/editor/SlateEditor", () => ({ SlateEditor: () => null }));
vi.mock("#/api/meetingHistory", () => ({ useMeetingHistory: historyMock }));
vi.mock("#/api/outlinks", () => ({ useOutlinks: outlinksMock }));
vi.mock("#/api/index", () => ({
  useBacklinks: () => ({ data: [] }),
  useUnlinkedMentions: () => ({ data: [] }),
  useOutlinks: () => ({ data: [] }),
  useSimilar: () => ({
    data: {
      items: [
        { path: "meetings/similar.md", title: "Similar meeting", score: 1 },
      ],
    },
  }),
  useTags: () => ({ data: [] }),
  useTagSuggestions: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: vi.fn(),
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
  useArchivePage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePage: usePageMock,
  // MeetingMeta resolves attendee names through usePeople, which reads the
  // page index and creates PERSON pages; CLink opens tabs.
  usePages: () => ({ data: { items: [] } }),
  useCreatePage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => vi.fn() }));
vi.mock("#/api/bases", () => ({ usePropertyCommit: () => commitMock }));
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
vi.mock("#/api/journal", () => ({
  useJournalEditorOptions: () => undefined,
  useJournalToday: () => ({ data: null, isLoading: false }),
  useJournalRecent: () => ({ data: [] }),
  useEnsureJournalToday: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("#/api/aiJournal", () => ({
  useAiJournalToday: () => ({ data: null, isLoading: false }),
  useEnsureAiJournalToday: () => ({ mutateAsync: vi.fn() }),
  useAiJournalRecent: () => ({ data: [] }),
}));
vi.mock("#/lib/useProjects", () => ({ useProjects: () => [] }));
vi.mock("#/components/codex/useCollapsibleRail", () => ({
  useCollapsibleRail: () => ({
    collapsed: collapsibleRailState.collapsed,
    width: 240,
    toggle: vi.fn(),
    onResizeStart: vi.fn(),
  }),
}));
vi.mock("#/components/codex/useScrollSpy", () => ({
  useScrollSpy: () => ({ activeIndex: -1, scrollTo: vi.fn() }),
}));
vi.mock("#/components/codex/ReadingProgressContext", () => ({
  useReadingProgress: () => ({ setProgress: vi.fn() }),
  useSetReadingProgress: () => vi.fn(),
}));

import { useWorkspaceStore } from "#/store/workspace";
import { Folio } from "../Folio";

// Folio reads embed renders from the query cache; these tests mount it without a QueryClient.
vi.mock("#/components/codex/useEmbedTocExpander", () => ({
  useEmbedTocExpander: () => undefined,
}));

const PATH = "meetings/kickoff.md";

function meetingEditor() {
  return {
    isLoading: false,
    error: null,
    isDraft: false,
    initialValue: [{ type: "paragraph", children: [{ text: "" }] }],
    editorRevision: 1,
    title: "Kickoff",
    setTitle: vi.fn(),
    tags: [],
    computedTags: [],
    setTags: vi.fn(),
    aliases: [],
    setAliases: vi.fn(),
    saveStatus: "saved" as const,
    saveError: null,
    onSlateChange: vi.fn(),
    saveNow: vi.fn(),
    revisionConflict: null,
    reloadAfterConflict: vi.fn(),
    createdAt: "2026-08-27T00:00:00Z",
    updatedAt: "2026-08-27T00:00:00Z",
    bodyMarkdown: "",
    kind: "MEETING",
    inferred: false,
    project: null,
    encrypted: false,
    pageId: "page-uuid",
  };
}

describe("Folio meeting header band", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mobileLayoutState.matches = false;
    collapsibleRailState.collapsed = false;
    usePageEditorMock.mockReturnValue(meetingEditor());
    historyMock.mockReturnValue({ data: [], isPending: false, error: null });
    outlinksMock.mockReturnValue({ data: [], isSuccess: true, error: null });
    usePageMock.mockReturnValue({
      data: {
        path: PATH,
        kind: "MEETING",
        meta: {
          id: "page-uuid",
          attendees: ["[[Ada]]"],
          occurred_at: undefined,
        },
      },
    });
    useWorkspaceStore.setState({ tabs: [], activeTabId: null });
  });

  it("shows API-ordered meeting links and dates directly above Similar", () => {
    usePageEditorMock.mockReturnValue({ ...meetingEditor(), tags: ["1:1"] });
    historyMock.mockReturnValue({
      data: [
        {
          id: "later",
          path: "meetings/later.md",
          title: "Later meeting",
          columns: { occurred_at: "2026-11-12T12:00:00Z" },
        },
        {
          id: "earlier",
          path: "meetings/earlier.md",
          title: "Earlier meeting",
          columns: { occurred_at: null },
        },
      ],
      isPending: false,
      error: null,
    });
    render(<Folio tabId="t1" path={PATH} />);
    const rail = screen.getByRole("tabpanel", { name: "Links" });
    const headings = within(rail)
      .getAllByRole("heading")
      .map((heading) => heading.textContent);
    expect(headings.slice(-2)).toEqual(["1:1 meetings", "Similar"]);
    const section = within(rail)
      .getByRole("heading", { name: "1:1 meetings" })
      .closest("section");
    expect(section).not.toBeNull();
    if (!section) throw new Error("Missing meeting section");
    expect(
      within(section)
        .getAllByRole("link")
        .map((link) => link.firstElementChild?.textContent),
    ).toEqual(["Later meeting", "Earlier meeting"]);
    const date = within(section).getByText(
      /12.*November.*2026|November.*12.*2026/,
    );
    expect(date).toHaveAttribute("datetime", "2026-11-12T12:00:00Z");
    expect(
      within(section).getByRole("link", { name: /Later meeting/ }),
    ).toHaveAttribute("href", "/pages/meetings%2Flater.md");
  });

  it.each([
    { tags: [] },
    { tags: ["1:1"], kind: "NOTE" },
    { tags: ["1:1"], isDraft: true },
    { tags: ["1:1"], encrypted: true },
    { tags: ["1:1"], encrypted: true, encryptionState: { status: "locked" } },
  ])("does not request history for an ineligible source %j", (state) => {
    usePageEditorMock.mockReturnValue({ ...meetingEditor(), ...state });
    render(<Folio tabId="t1" path={PATH} />);
    expect(historyMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "1:1 meetings" })).toBeNull();
  });

  it("removes history immediately when the pending tag is removed", () => {
    usePageEditorMock.mockReturnValue({ ...meetingEditor(), tags: ["1:1"] });
    const view = render(<Folio tabId="t1" path={PATH} />);
    expect(screen.getByText("No other 1:1 meetings yet.")).toBeVisible();
    usePageEditorMock.mockReturnValue(meetingEditor());
    view.rerender(<Folio tabId="t1" path={PATH} />);
    expect(screen.queryByRole("heading", { name: "1:1 meetings" })).toBeNull();
  });

  it.each([{ attendees: [] }, { attendees: ["Ada", "Grace"] }])(
    "hides history unless there is one attendee: %j",
    ({ attendees }) => {
      usePageEditorMock.mockReturnValue({ ...meetingEditor(), tags: ["1:1"] });
      usePageMock.mockReturnValue({ data: { meta: { attendees } } });
      render(<Folio tabId="t1" path={PATH} />);
      expect(
        screen.queryByRole("heading", { name: "1:1 meetings" }),
      ).toBeNull();
      expect(historyMock).toHaveBeenCalledWith(PATH, null);
    },
  );

  it("waits for outlinks before falling back to the attendee name", () => {
    usePageEditorMock.mockReturnValue({
      ...meetingEditor(),
      computedTags: ["1:1"],
    });
    outlinksMock.mockReturnValue({
      data: undefined,
      isSuccess: false,
      error: null,
    });
    const view = render(<Folio tabId="t1" path={PATH} />);
    expect(historyMock).toHaveBeenLastCalledWith(PATH, null);
    expect(screen.getByText("Loading 1:1 meetings…")).toBeVisible();
    outlinksMock.mockReturnValue({
      data: [
        { source_field: "attendees", target_id: "ada-id", target_raw: "Ada" },
      ],
      isSuccess: true,
      error: null,
    });
    view.rerender(<Folio tabId="t1" path={PATH} />);
    expect(historyMock).toHaveBeenLastCalledWith(PATH, "ada-id");
    outlinksMock.mockReturnValue({ data: [], isSuccess: true, error: null });
    view.rerender(<Folio tabId="t1" path={PATH} />);
    expect(historyMock).toHaveBeenLastCalledWith(PATH, "Ada");
  });

  it("keeps history failures local to the section", () => {
    usePageEditorMock.mockReturnValue({ ...meetingEditor(), tags: ["1:1"] });
    historyMock.mockReturnValue({
      data: undefined,
      error: new Error("Unavailable"),
      isPending: false,
    });
    render(<Folio tabId="t1" path={PATH} />);
    expect(screen.getByText("Could not load 1:1 meetings.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Similar" })).toBeVisible();
  });

  it("keeps meeting facts in the Page inspector", () => {
    render(<Folio tabId="t1" path={PATH} />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const band = screen.getByRole("region", { name: "Meeting details" });
    expect(within(band).getByText("Ada")).toBeInTheDocument();
    expect(
      within(band).getByRole("combobox", { name: "add attendee" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Page" })).toBeInTheDocument();
  });

  it("keeps the band on the mobile layout", () => {
    mobileLayoutState.matches = true;

    render(<Folio tabId="t1" path={PATH} />);

    const document = screen.getByRole("main", { name: "Page document" });
    expect(
      within(document).getByRole("region", { name: "Meeting details" }),
    ).toBeInTheDocument();
  });

  it.each([
    { protection: "read-only", readonly: true },
    { protection: "offline", offline: true },
    { protection: "encrypted", encrypted: true },
  ])("does not offer meeting mutations in a $protection Folio", (state) => {
    usePageEditorMock.mockReturnValue({ ...meetingEditor(), ...state });
    render(<Folio tabId="t1" path={PATH} />);

    fireEvent.click(screen.getByRole("tab", { name: "Page" }));
    const details = screen.getByRole("region", { name: "Meeting details" });
    expect(
      within(details).getByRole("list", { name: "Attendees:" }),
    ).toBeInTheDocument();
    expect(within(details).getByText("Ada")).toBeInTheDocument();
    expect(
      within(details).queryByRole("button", { name: "remove Ada" }),
    ).toBeNull();
    expect(
      within(details).queryByRole("button", { name: "Edit occurred at" }),
    ).toBeNull();
    expect(within(details).queryByRole("combobox")).toBeNull();
    expect(commitMock).not.toHaveBeenCalled();
  });

  it("keeps attendee facts and controls hidden in a locked Folio", () => {
    usePageEditorMock.mockReturnValue({
      ...meetingEditor(),
      encrypted: true,
      encryptionState: { status: "locked" },
    });
    render(<Folio tabId="t1" path={PATH} />);

    expect(
      screen.queryByRole("region", { name: "Meeting details" }),
    ).toBeNull();
    expect(screen.queryByText("Ada")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "add attendee" })).toBeNull();
  });
});
