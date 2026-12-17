import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface BclFixture {
  birth_date: string;
  bcl_date: string;
  remaining_seconds: number;
}

const atriumMocks = vi.hoisted(() => ({
  bcl: undefined as BclFixture | undefined,
  navigate: vi.fn(),
  openSearch: vi.fn(),
  openInscribe: vi.fn(),
  openLocation: vi.fn(),
  openDictionary: vi.fn(),
  openTab: vi.fn(),
  openTodayJournal: vi.fn(),
  openTodayAiJournal: vi.fn(),
  featureFlags: { academic: true, feeds: true },
  feedHook: vi.fn(),
  readingContinues: false,
  now: new Date(2026, 7, 9, 12),
  contentItems: [] as Array<Record<string, unknown>>,
  workspaceState: {
    openHistory: [] as Array<{ path: string; openedAt: number }>,
  },
  dictionaryStatus: {
    state: "ready" as const,
    needs_rebuild: false,
    word_count: 160_000,
  },
  wotdDateCalls: [] as Array<string | undefined>,
  wotdEntry: {
    id: 1,
    headword: "Halcyon",
    normalized: "halcyon",
    sort_key: "halcyon",
    pronunciation: "Hal*cy*on",
    part_of_speech: "a.",
    lead_definition: "Calm; quiet; peaceful; undisturbed; happy.",
    raw_text: "Calm; quiet; peaceful; undisturbed; happy.",
    homographs: [
      {
        headword: "Halcyon",
        pronunciation: "Hal*cy*on",
        part_of_speech: "a.",
        etymology: "L. halcyon, Gr. halkyon.",
        senses: [
          {
            number: "1",
            labels: ["Poet."],
            definition: "Calm; quiet; peaceful; undisturbed; happy.",
            sub_senses: [],
            quotes: [],
          },
        ],
        synonyms: [],
        synonym_note: null,
        cross_references: [],
      },
    ],
  },
  installDictionary: vi.fn(),
  fetchRandomWord: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => atriumMocks.navigate,
}));

vi.mock("#/components/FeatureFlagsProvider", () => ({
  useFeatureFlags: () => atriumMocks.featureFlags,
}));

vi.mock("#/api/bcl", () => ({
  useBcl: () => ({ data: atriumMocks.bcl }),
}));

vi.mock("#/api/index", () => ({
  useTags: () => ({ data: [] }),
  useStats: () => ({ data: undefined }),
  useContentIndex: () => ({ data: { items: atriumMocks.contentItems } }),
  useReferenceIssues: () => ({
    data: { items: [], total: 0, limit: 1, offset: 0 },
  }),
}));

vi.mock("#/api/journal", () => ({
  useJournalToday: () => ({ data: undefined }),
}));

vi.mock("#/api/location", () => ({
  useLocation: () => ({ data: undefined }),
}));

vi.mock("#/api/dictionary", () => ({
  DictionaryNotInstalledError: class DictionaryNotInstalledError extends Error {},
  useDictionaryStatus: () => ({
    data: atriumMocks.dictionaryStatus,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInstallDictionary: () => ({
    mutate: atriumMocks.installDictionary,
    isPending: false,
    isError: false,
    error: null,
  }),
  useWordOfTheDay: (date?: string) => {
    atriumMocks.wotdDateCalls.push(date);
    return {
      data: {
        date: date ?? "2026-08-09",
        band: "mid_tail" as const,
        entry: atriumMocks.wotdEntry,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  fetchRandomWord: atriumMocks.fetchRandomWord,
}));

vi.mock("#/hooks/useClock", () => ({
  useClock: () => atriumMocks.now,
}));

vi.mock("#/hooks/useOpenTab", () => ({
  useOpenTab: () => atriumMocks.openTab,
}));

vi.mock("#/hooks/useOpenTodayJournal", () => ({
  useOpenTodayJournal: () => atriumMocks.openTodayJournal,
}));

vi.mock("#/hooks/useOpenTodayAiJournal", () => ({
  useOpenTodayAiJournal: () => atriumMocks.openTodayAiJournal,
}));

vi.mock("#/store/ui", () => ({
  useUiStore: (
    selector: (state: {
      openSearch: typeof atriumMocks.openSearch;
      openInscribe: typeof atriumMocks.openInscribe;
      openLocation: typeof atriumMocks.openLocation;
      openDictionary: typeof atriumMocks.openDictionary;
    }) => unknown,
  ) =>
    selector({
      openSearch: atriumMocks.openSearch,
      openInscribe: atriumMocks.openInscribe,
      openLocation: atriumMocks.openLocation,
      openDictionary: atriumMocks.openDictionary,
    }),
}));

vi.mock("#/store/workspace", () => ({
  useWorkspaceStore: (
    selector: (state: typeof atriumMocks.workspaceState) => unknown,
  ) => selector(atriumMocks.workspaceState),
}));

vi.mock("#/components/codex/ActivityHeatmap", () => ({
  ActivityHeatmap: () => <div data-testid="activity-heatmap" />,
}));

vi.mock("#/components/codex/AgendaTile", () => ({
  AgendaTile: ({ className }: { className?: string }) => (
    <section aria-label="Outstanding agenda" className={className} />
  ),
}));

vi.mock("#/components/codex/FeedRiverPanel", () => ({
  FeedRiverPanel: () => {
    atriumMocks.feedHook();
    return (
      <section
        aria-label="Feed river panel"
        className="col-span-12"
        data-testid="feed-river-panel"
      />
    );
  },
}));

vi.mock("#/components/codex/ReadingContinues", () => ({
  ReadingContinuesPanel: () =>
    atriumMocks.readingContinues ? (
      <section aria-label="Reading Continues" className="col-span-12" />
    ) : null,
}));

vi.mock("#/components/codex/SkyCard", () => ({
  SkyCard: ({
    className,
    onOpenMoon,
  }: {
    className?: string;
    onOpenMoon?: () => void;
  }) => (
    <section aria-label="Sky" className={className}>
      {onOpenMoon && (
        <button type="button" onClick={onOpenMoon}>
          Moon details
        </button>
      )}
    </section>
  ),
}));

// three.js stays out of jsdom: the lazy globe shows its fallback.
vi.mock("#/components/codex/moon/LazyMoonGlobe", () => ({
  LazyMoonGlobe: ({ fallback }: { fallback: ReactNode }) => fallback,
}));

import { Atrium } from "#/components/codex/Atrium";

function closestSection(element: HTMLElement): HTMLElement {
  const section = element.closest("section");
  if (!section) throw new Error("Expected content inside a section");
  return section;
}

function expectBefore(first: HTMLElement, second: HTMLElement) {
  expect(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
}

beforeEach(() => {
  vi.clearAllMocks();
  atriumMocks.contentItems = [];
  atriumMocks.workspaceState.openHistory = [];
  atriumMocks.now = new Date(2026, 7, 9, 12);
  atriumMocks.bcl = undefined;
  atriumMocks.readingContinues = false;
  atriumMocks.featureFlags = { academic: true, feeds: true };
  atriumMocks.wotdDateCalls = [];
});

describe("Atrium composition", () => {
  it("keeps the three dashboard pairs together before optional sections", () => {
    atriumMocks.bcl = {
      birth_date: "1980-01-01",
      bcl_date: "2050-01-01",
      remaining_seconds: 86_400,
    };
    atriumMocks.readingContinues = true;

    render(<Atrium />);

    const daystart = closestSection(screen.getByText(/^Week \d+$/));
    const recents = closestSection(screen.getByText(/^\d+ of [\d,]+$/));
    const agenda = screen.getByRole("region", { name: "Outstanding agenda" });
    const feed = screen.getByRole("region", { name: "Feed river panel" });
    const wotd = closestSection(
      screen.getByRole("heading", { name: "Word of the Day" }),
    );
    const bcl = closestSection(screen.getByText("Brimley-Cocoon Line"));
    const sky = screen.getByRole("region", { name: "Sky" });
    const activity = closestSection(
      screen.getByRole("heading", { name: "Activity" }),
    );
    const reading = screen.getByRole("region", {
      name: "Reading Continues",
    });

    const daylight = screen.getByRole("figure", { name: "Daylight" });
    expectBefore(daystart, daylight);
    expectBefore(daylight, recents);
    expectBefore(recents, agenda);
    expectBefore(agenda, activity);
    expectBefore(activity, sky);
    expectBefore(sky, feed);
    expectBefore(feed, wotd);
    expectBefore(wotd, bcl);
    expectBefore(bcl, reading);
  });

  it("uses the local date for Word of the Day after Feeds", async () => {
    const user = userEvent.setup();
    render(<Atrium />);

    expect(atriumMocks.wotdDateCalls).toContain("2026-08-09");
    const feed = screen.getByRole("region", { name: "Feed river panel" });
    const wotd = closestSection(
      screen.getByRole("heading", { name: "Word of the Day" }),
    );
    expectBefore(feed, wotd);

    await user.click(within(wotd).getByRole("button", { name: "Halcyon" }));
    expect(atriumMocks.openDictionary).toHaveBeenCalledWith({
      word: "Halcyon",
    });
  });

  it("omits the feed panel without mounting its feed hook when feeds are disabled", () => {
    atriumMocks.featureFlags = { academic: true, feeds: false };

    render(<Atrium />);

    expect(
      screen.queryByRole("region", { name: "Feed river panel" }),
    ).not.toBeInTheDocument();
    expect(atriumMocks.feedHook).not.toHaveBeenCalled();
  });

  it("updates the clock, date, greeting and dictionary across midnight without a location or BCL", () => {
    atriumMocks.now = new Date(2026, 11, 31, 23, 59);
    const { rerender } = render(<Atrium />);
    expect(screen.queryByText("Brimley-Cocoon Line")).not.toBeInTheDocument();
    expect(screen.getByText("23:59")).toBeVisible();
    expect(screen.getByText("Good night")).toBeVisible();
    atriumMocks.now = new Date(2027, 0, 1, 0, 0);
    rerender(<Atrium />);
    expect(screen.getByText("00:00")).toBeVisible();
    expect(screen.getByText("Still awake?!")).toBeVisible();
    expect(screen.getByText("Friday 1 January 2027")).toBeVisible();
    expect(atriumMocks.wotdDateCalls.at(-1)).toBe("2027-01-01");
  });

  it("keeps Reading Continues conditional", () => {
    const { rerender } = render(<Atrium />);

    expect(
      screen.queryByRole("region", { name: "Reading Continues" }),
    ).not.toBeInTheDocument();

    atriumMocks.readingContinues = true;
    rerender(<Atrium />);

    const activity = closestSection(
      screen.getByRole("heading", { name: "Activity" }),
    );
    const reading = screen.getByRole("region", {
      name: "Reading Continues",
    });
    expectBefore(activity, reading);
  });

  it("opens the Moon dialog from the Sky card, without a location", async () => {
    const user = userEvent.setup();
    render(<Atrium />);
    expect(screen.queryByRole("dialog", { name: "Moon" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Moon details" }));
    const dialog = screen.getByRole("dialog", { name: "Moon" });
    expect(
      within(dialog).getByText("Sunday 9 August at 12:00"),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Close dialog" }),
    );
    expect(screen.queryByRole("dialog", { name: "Moon" })).toBeNull();
  });

  it("returns keyboard focus to the Moon after Escape", async () => {
    const user = userEvent.setup();
    render(<Atrium />);
    const trigger = screen.getByRole("button", { name: "Moon details" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Moon" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("offers Stats from Activity", async () => {
    const user = userEvent.setup();
    render(<Atrium />);

    await user.click(screen.getByRole("button", { name: /Stats/i }));

    expect(atriumMocks.navigate).toHaveBeenCalledWith({ to: "/stats" });
  });

  it("does not count earlier or future captures in the Activity period", () => {
    atriumMocks.contentItems = [
      { path: "old.md", updated_at: "2025-01-01T10:00:00Z" },
      { path: "current.md", updated_at: "2026-08-01T10:00:00Z" },
      { path: "future.md", updated_at: "2027-01-01T10:00:00Z" },
    ];
    render(<Atrium />);
    expect(screen.getByText("1 capture in 26 weeks")).toBeVisible();
  });

  it("keeps daystart compact and action-oriented without Julian time", async () => {
    const user = userEvent.setup();
    render(<Atrium />);

    const daystart = closestSection(screen.getByText(/^Week \d+$/));
    expect(daystart).toHaveTextContent("Sunday 9 August 2026");
    expect(daystart).toHaveTextContent("Week 32");
    const weekBar = within(daystart).getByRole("progressbar", {
      name: "Week 32 progress",
    });
    expect(weekBar).toHaveAttribute("aria-valuemin", "0");
    expect(weekBar).toHaveAttribute("aria-valuemax", "100");
    expect(weekBar).toHaveAttribute("aria-valuenow", "92");
    expect(weekBar.firstElementChild).toHaveStyle({ width: "92%" });
    expect(within(daystart).getByText("92%")).toHaveClass("tabular-nums");
    expect(daystart).toHaveTextContent("Day 221 of 365");
    expect(screen.getByText("12:00")).toBeVisible();
    expect(daystart).not.toHaveTextContent(/\bJD\s/);

    const journal = within(daystart).getByRole("button", {
      name: /Open today’s journal/i,
    });
    const capture = within(daystart).getByRole("button", {
      name: /^Capture/i,
    });
    // ⌘K covers search (spec decision 11): no hero Search tile.
    expect(
      within(daystart).queryByRole("button", { name: /^Search/i }),
    ).toBeNull();
    const aiJournal = within(daystart).getByRole("button", {
      name: /^AI journal/i,
    });

    await user.click(journal);
    await user.click(capture);
    await user.click(aiJournal);

    expect(atriumMocks.openTodayJournal).toHaveBeenCalledOnce();
    expect(atriumMocks.openInscribe).toHaveBeenCalledOnce();
    expect(atriumMocks.openTodayAiJournal).toHaveBeenCalledOnce();
  });

  it("does not restore removed cards", () => {
    render(<Atrium />);

    expect(screen.queryByText("Vessel · Inventory")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Subjects, by frequency"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Aphorism")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/The notebook is a net for catching days\./),
    ).not.toBeInTheDocument();
  });

  it("opens the selected page in all three Recent orders, skipping stale history", async () => {
    const user = userEvent.setup();
    atriumMocks.contentItems = [
      {
        path: "a.md",
        title: "First",
        created_at: "2026-08-01",
        updated_at: "2026-08-09",
      },
      {
        path: "b.md",
        title: "Second",
        created_at: "2026-08-08",
        updated_at: "2026-08-08",
      },
      {
        path: "c.md",
        title: "Third",
        created_at: "2026-08-03",
        updated_at: "2026-08-03",
      },
    ];
    atriumMocks.workspaceState.openHistory = [
      { path: "gone.md", openedAt: 200 },
      { path: "c.md", openedAt: 100 },
    ];
    render(<Atrium />);
    const recent = within(
      closestSection(screen.getByRole("heading", { name: "Recent" })),
    );
    for (const [order, first, path] of [
      ["Edited", "First", "a.md"],
      ["Created", "Second", "b.md"],
      ["Opened", "Third", "c.md"],
    ]) {
      const tab = recent.getByRole("button", { name: order });
      await user.click(tab);
      expect(tab).toHaveAttribute("aria-pressed", "true");
      const rows = recent.getAllByRole("button", {
        name: /First|Second|Third/,
      });
      expect(rows[0]).toHaveTextContent(first);
      await user.click(rows[0]);
      expect(atriumMocks.openTab).toHaveBeenLastCalledWith("page", path, first);
    }
    expect(recent.getByText("1 of 3")).toBeVisible();
  });

  it("distinguishes empty history from an empty vault", async () => {
    const user = userEvent.setup();
    render(<Atrium />);
    expect(screen.getByText("No pages yet.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Opened" }));
    expect(screen.getByText("Nothing opened yet this session.")).toBeVisible();
  });

  it("shows the configured Brimley-Cocoon Line countdown", () => {
    atriumMocks.bcl = {
      birth_date: "1980-01-01",
      bcl_date: "2050-01-01",
      remaining_seconds: 86_400 * 10,
    };
    render(<Atrium />);
    expect(screen.getByTestId("bcl-figure")).toHaveTextContent("10d · 0h");
    expect(screen.getByText(/natal 1980-01-01/)).toBeVisible();
  });
});
