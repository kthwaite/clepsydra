import { render, screen, within } from "@testing-library/react";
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
  useClock: () => new Date(2026, 7, 9, 12),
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
  atriumMocks.bcl = undefined;
  atriumMocks.readingContinues = false;
  atriumMocks.featureFlags = { academic: true, feeds: true };
  atriumMocks.wotdDateCalls = [];
});

describe("Atrium composition", () => {
  it("uses the approved single-column DOM order and desktop spans", () => {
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

    expectBefore(daystart, recents);
    expectBefore(recents, agenda);
    expectBefore(agenda, feed);
    expectBefore(feed, wotd);
    expectBefore(wotd, bcl);
    expectBefore(bcl, sky);
    expectBefore(sky, activity);
    expectBefore(activity, reading);

    expect(daystart).toHaveClass("col-span-12");
    expect(recents).toHaveClass("col-span-12", "lg:col-span-7");
    expect(agenda).toHaveClass("col-span-12", "lg:col-span-5");
    expect(feed).toHaveClass("col-span-12");
    expect(wotd).toHaveClass("col-span-12");
    expect(bcl).toHaveClass("col-span-12", "lg:col-span-7");
    expect(sky).toHaveClass("col-span-12", "lg:col-span-5");
    expect(activity).toHaveClass("col-span-12");
    expect(activity).not.toHaveClass("lg:col-span-8");
    expect(reading).toHaveClass("col-span-12");

    expect(recents.parentElement).toBe(agenda.parentElement);
    expect(bcl.parentElement).toBe(sky.parentElement);
    expect(bcl.parentElement).toHaveClass(
      "col-span-12",
      "grid",
      "grid-cols-12",
    );
  });

  it("places Word of the Day after Feeds and before Sky using the local date key", async () => {
    const user = userEvent.setup();
    render(<Atrium />);

    expect(atriumMocks.wotdDateCalls).toContain("2026-08-09");
    const feed = screen.getByRole("region", { name: "Feed river panel" });
    const wotd = closestSection(
      screen.getByRole("heading", { name: "Word of the Day" }),
    );
    const sky = screen.getByRole("region", { name: "Sky" });
    expectBefore(feed, wotd);
    expectBefore(wotd, sky);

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

  it("expands Sky across the row when BCL is not configured", () => {
    render(<Atrium />);

    const feed = screen.getByRole("region", { name: "Feed river panel" });
    const sky = screen.getByRole("region", { name: "Sky" });
    const activity = closestSection(
      screen.getByRole("heading", { name: "Activity" }),
    );

    expect(screen.queryByText("Brimley-Cocoon Line")).not.toBeInTheDocument();
    expect(sky).toHaveClass("col-span-12", "lg:col-span-12");
    expect(sky).not.toHaveClass("lg:col-span-5");
    expectBefore(feed, sky);
    expectBefore(sky, activity);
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

  it("offers Stats from Activity", async () => {
    const user = userEvent.setup();
    render(<Atrium />);

    await user.click(screen.getByRole("button", { name: /Stats/i }));

    expect(atriumMocks.navigate).toHaveBeenCalledWith({ to: "/stats" });
  });

  it("lets the Activity caption and Stats action wrap in the shared card header", () => {
    render(<Atrium />);

    const stats = screen.getByRole("button", { name: /Stats/i });
    const actionCluster = stats.parentElement;
    const header = actionCluster?.parentElement;
    expect(header).toHaveClass("min-w-0", "flex-wrap");
    expect(actionCluster).toHaveClass("min-w-0", "flex-wrap");
    expect(
      screen.getByText("Rolling 26 weeks · captures per day · UTC"),
    ).toHaveClass("whitespace-normal");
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
    expect(daystart).toHaveTextContent("12:00 local");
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

  it("greets in serif without the Vessel grid texture", () => {
    render(<Atrium />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("font-serif");
    expect(document.querySelector(".cl-grid-texture")).toBeNull();
  });

  it("shows Recent as an eyebrowed list with text tabs and serif numbering", () => {
    atriumMocks.contentItems = [
      {
        path: "notes/ctesibius.md",
        title: "Ctesibius",
        kind: "NOTE",
        created_at: "2026-08-01T10:00:00Z",
        updated_at: "2026-08-09T10:00:00Z",
      },
    ];
    render(<Atrium />);
    const heading = screen.getByRole("heading", { name: "Recent" });
    expect(heading).toHaveClass("font-serif", "italic");
    const edited = screen.getByRole("button", { name: /Edited/ });
    expect(edited).toHaveClass("underline", "decoration-accent");
    const count = screen.getByText(/^\d+ of [\d,]+$/);
    const recents = count.closest("section") as HTMLElement;
    const row = within(recents).getByRole("button", { name: /Ctesibius/ });
    expect(row.querySelector(".font-serif")).toHaveTextContent("01");
    expect(row).toHaveTextContent("notes");
  });

  it("sets the Brimley-Cocoon Line figure in cobalt serif numerals", () => {
    atriumMocks.bcl = {
      birth_date: "1980-01-01",
      bcl_date: "2050-01-01",
      remaining_seconds: 86_400 * 10,
    };
    render(<Atrium />);
    const figure = screen.getByTestId("bcl-figure");
    expect(figure).toHaveClass("font-serif", "text-accent", "tabular-nums");
  });

  it("scales the column gap with the viewport so narrow screens never overflow", () => {
    render(<Atrium />);
    const page = screen
      .getByRole("heading", { level: 1 })
      .closest("div.grid-cols-12") as HTMLElement;
    expect(page.className).not.toMatch(/(^|\s)gap-x-24\b/);
    expect(page).toHaveClass("gap-x-6", "2xl:gap-x-24");
  });

  it("keeps UTC in the Activity caption, since days are bucketed in UTC", () => {
    render(<Atrium />);
    expect(
      screen.getByText("Rolling 26 weeks · captures per day · UTC"),
    ).toBeInTheDocument();
  });
});
