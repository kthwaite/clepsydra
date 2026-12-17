import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaResponse } from "#/api/tasks";

const m = vi.hoisted(() => ({
  journal: { data: null as unknown },
  useFeeds: vi.fn(),
  agenda: { data: undefined as AgendaResponse | undefined },
  reading: [] as Array<{
    id: string;
    path: string;
    title?: string;
    progress?: number | null;
    pages?: number | null;
    author?: string | null;
  }>,
  toggle: vi.fn(),
  openTab: vi.fn(),
  openJournal: vi.fn(),
  openInscribe: vi.fn(),
  openDictionary: vi.fn(),
  navigate: vi.fn(),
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
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => m.navigate }));
vi.mock("#/components/FeatureFlagsProvider", () => ({
  useFeatureFlags: () => ({ feeds: false }),
}));
vi.mock("#/api/feeds", () => ({ useFeeds: m.useFeeds }));
vi.mock("#/api/journal", () => ({ useJournalToday: () => m.journal }));
vi.mock("#/api/tasks", () => ({
  useAgenda: () => m.agenda,
  useToggleTaskStatus: () => ({ mutate: m.toggle, isPending: false }),
}));
vi.mock("#/api/dictionary", () => ({
  DictionaryNotInstalledError: class DictionaryNotInstalledError extends Error {},
  useDictionaryStatus: () => ({
    data: m.dictionaryStatus,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInstallDictionary: () => ({
    mutate: m.installDictionary,
    isPending: false,
    isError: false,
    error: null,
  }),
  useWordOfTheDay: (date?: string) => {
    m.wotdDateCalls.push(date);
    return {
      data: {
        date: date ?? "2026-09-25",
        band: "mid_tail" as const,
        entry: m.wotdEntry,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  fetchRandomWord: vi.fn(),
}));
vi.mock("#/components/codex/ReadingContinues", () => ({
  useReadingRows: () => m.reading,
}));
vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => m.openTab }));
vi.mock("#/hooks/useOpenTodayJournal", () => ({
  useOpenTodayJournal: () => m.openJournal,
}));
vi.mock("#/hooks/useClock", () => ({
  useClock: () => new Date(2026, 8, 25, 9, 0),
}));
vi.mock("#/store/ui", () => ({
  useUiStore: (
    sel: (s: {
      openInscribe: () => void;
      openDictionary: typeof m.openDictionary;
    }) => unknown,
  ) =>
    sel({
      openInscribe: m.openInscribe,
      openDictionary: m.openDictionary,
    }),
}));

import { MobileToday } from "#/components/mobile/MobileToday";

const todo = (content: string, span: number, due?: string) => ({
  kind: "todo" as const,
  content,
  page_path: "notes/a.md",
  page_title: "Stray Thoughts",
  properties: (due ? { due } : {}) as Record<string, string>,
  span_start: span,
  span_end: span + 5,
  status: "todo" as const,
});

describe("MobileToday", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.wotdDateCalls = [];
    m.journal = { data: null };
    m.agenda = {
      data: {
        overdue: [todo("Rebuild extension icons", 1, "2026-09-22")],
        today: [
          {
            kind: "task",
            id: "00000000-0000-0000-0000-000000000009",
            code: "TSK-brave-finch",
            title: "Book the room",
            path: "tasks/book.md",
            due: "2026-09-25",
            priority: "P1",
            status: "TRIAGE",
          },
        ],
        upcoming: [],
        undated: [],
      },
    };
    m.reading = [];
  });

  it("greets with the local date and week progress", () => {
    render(<MobileToday />);
    expect(screen.getByText("Friday 25 September")).toBeVisible();
    expect(screen.getByText("Week 39")).toBeVisible();
    const weekBar = screen.getByRole("progressbar", {
      name: "Week 39 progress",
    });
    expect(weekBar).toHaveAttribute("aria-valuemin", "0");
    expect(weekBar).toHaveAttribute("aria-valuemax", "100");
    expect(weekBar).toHaveAttribute("aria-valuenow", "62");
    expect(weekBar.firstElementChild).toHaveStyle({ width: "62%" });
    expect(screen.getByText("62%")).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 1, name: "Good morning" }),
    ).toBeVisible();
  });

  it("does not request subscriptions when feeds are disabled", () => {
    render(<MobileToday />);

    expect(
      screen.queryByRole("heading", { name: "Latest from feeds" }),
    ).not.toBeInTheDocument();
    expect(m.useFeeds).not.toHaveBeenCalled();
  });

  it("opens a new note from the capture action", async () => {
    render(<MobileToday />);
    await userEvent.click(
      screen.getByRole("button", { name: "Capture a thought…" }),
    );
    expect(m.openInscribe).toHaveBeenCalledOnce();
  });

  it("shows the journal excerpt and opens the journal", async () => {
    m.journal = { data: { body: "# Friday\n\nFinished the **chapter**." } };
    render(<MobileToday />);
    expect(screen.getByText("Finished the chapter.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Open journal" }));
    expect(m.openJournal).toHaveBeenCalledOnce();
  });

  it("says when nothing is written yet", () => {
    render(<MobileToday />);
    expect(screen.getByText("Nothing written yet.")).toBeVisible();
  });

  it("lists overdue and today's items and checks a todo off", async () => {
    render(<MobileToday />);
    expect(screen.getByText("Overdue · 22 Sep")).toBeVisible();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Rebuild extension icons" }),
    );
    expect(m.toggle).toHaveBeenCalledWith({
      pagePath: "notes/a.md",
      spanStart: 1,
      status: "done",
      expectedContent: "Rebuild extension icons",
      expectedStatus: "todo",
    });
  });

  it("opens a task's page", async () => {
    render(<MobileToday />);
    await userEvent.click(
      screen.getByRole("button", { name: /Book the room/ }),
    );
    expect(m.openTab).toHaveBeenCalledWith(
      "page",
      "tasks/book.md",
      "Book the room",
    );
  });

  it("caps Due today at five rows and links to the Agenda", async () => {
    m.agenda = {
      data: {
        overdue: Array.from({ length: 7 }, (_, i) => todo(`late ${i}`, i)),
        today: [],
        upcoming: [],
        undated: [],
      },
    };
    render(<MobileToday />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: "Open agenda" }));
    expect(m.navigate).toHaveBeenCalledWith({ to: "/agenda" });
  });

  it("lists pages in progress and omits the section when there are none", async () => {
    const { unmount } = render(<MobileToday />);
    expect(
      screen.queryByRole("heading", { name: "Continue reading" }),
    ).not.toBeInTheDocument();
    unmount();

    m.reading = [
      {
        id: "1",
        path: "books/de.md",
        title: "De architectura",
        progress: 142,
        pages: 331,
      },
    ];
    render(<MobileToday />);
    expect(screen.getByText("p. 142 of 331")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: /De architectura/ }),
    );
    expect(m.openTab).toHaveBeenCalledWith(
      "page",
      "books/de.md",
      "De architectura",
    );
  });

  it("renders Word of the Day between Due today and Continue reading and opens DictionaryModal on tap", async () => {
    m.reading = [
      {
        id: "1",
        path: "books/de.md",
        title: "De architectura",
        progress: 142,
        pages: 331,
      },
    ];

    render(<MobileToday />);

    expect(m.wotdDateCalls).toContain("2026-09-25");
    const dueSection = screen
      .getByRole("heading", { name: "Due today" })
      .closest("section") as HTMLElement;
    const wotdSection = screen
      .getByRole("heading", { name: "Word of the Day" })
      .closest("section") as HTMLElement;
    const readingSection = screen
      .getByRole("heading", { name: "Continue reading" })
      .closest("section") as HTMLElement;

    expect(
      dueSection.compareDocumentPosition(wotdSection) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      wotdSection.compareDocumentPosition(readingSection) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(
      within(wotdSection).getByRole("button", { name: /Halcyon/ }),
    );
    expect(m.openDictionary).toHaveBeenCalledWith({ word: "Halcyon" });
  });
});
