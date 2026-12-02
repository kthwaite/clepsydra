import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchClient } from "#/api/client";
import type {
  BrowseResponse,
  DictionaryEntry,
  DictionaryStatus,
  LookupResponse,
  RandomWordResponse,
  SearchResponse,
  WotdResponse,
} from "#/api/dictionary";
import { DictionaryModal } from "#/components/dictionary/DictionaryModal";
import { localDateKey } from "#/lib/time";
import { useUiStore } from "#/store/ui";

function makeClientWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: 0 } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const halcyonEntry: DictionaryEntry = {
  id: 1,
  headword: "Halcyon",
  normalized: "halcyon",
  sort_key: "halcyon",
  pronunciation: "Hal*cy*on",
  part_of_speech: "a.",
  lead_definition: "Calm; peaceful; undisturbed.",
  raw_text: "Calm; peaceful; undisturbed.",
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
          definition: "Calm; quiet; peaceful; undisturbed.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: ["peaceful"],
      synonym_note: null,
      cross_references: ["Kingfisher"],
    },
  ],
};

const kingfisherEntry: DictionaryEntry = {
  id: 2,
  headword: "Kingfisher",
  normalized: "kingfisher",
  sort_key: "kingfisher",
  pronunciation: 'King"fish*er',
  part_of_speech: "n.",
  lead_definition: "Any bird of the family Alcedinidae.",
  raw_text: "Any bird of the family Alcedinidae.",
  homographs: [
    {
      headword: "Kingfisher",
      pronunciation: 'King"fish*er',
      part_of_speech: "n.",
      etymology: null,
      senses: [
        {
          number: "1",
          labels: ["Ornith."],
          definition: "Any bird of the family Alcedinidae.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: [],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

const apricityEntry: DictionaryEntry = {
  id: 3,
  headword: "Apricity",
  normalized: "apricity",
  sort_key: "apricity",
  pronunciation: 'A*pric"i*ty',
  part_of_speech: "n.",
  lead_definition: "The warmth of the sun in winter.",
  raw_text: "The warmth of the sun in winter.",
  homographs: [
    {
      headword: "Apricity",
      pronunciation: 'A*pric"i*ty',
      part_of_speech: "n.",
      etymology: "L. apricitas.",
      senses: [
        {
          number: "1",
          labels: [],
          definition: "The warmth of the sun in winter.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: [],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

const zephyrEntry: DictionaryEntry = {
  id: 4,
  headword: "Zephyr",
  normalized: "zephyr",
  sort_key: "zephyr",
  pronunciation: 'Zeph"yr',
  part_of_speech: "n.",
  lead_definition: "The west wind; a soft, gentle breeze.",
  raw_text: "The west wind; a soft, gentle breeze.",
  homographs: [
    {
      headword: "Zephyr",
      pronunciation: 'Zeph"yr',
      part_of_speech: "n.",
      etymology: "Gr. zephyros.",
      senses: [
        {
          number: "1",
          labels: ["Poet."],
          definition: "The west wind; any soft, mild, gentle breeze.",
          sub_senses: [],
          quotes: [],
        },
      ],
      synonyms: [],
      synonym_note: null,
      cross_references: [],
    },
  ],
};

const readyStatus: DictionaryStatus = {
  state: "ready",
  needs_rebuild: false,
  word_count: 162410,
  wotd_pool_size: 4200,
};

const lettersFixture = [
  { letter: "A", count: 9200 },
  { letter: "H", count: 5400 },
  { letter: "Z", count: 400 },
];

type RouteMockHandlers = {
  status?: DictionaryStatus;
  browse?: (query: {
    letter?: string;
    after?: string;
    limit?: number;
  }) => BrowseResponse;
  browseError?: (query: {
    letter?: string;
    after?: string;
    limit?: number;
  }) => string | null;
  search?: (query: {
    q?: string;
    mode?: string;
    limit?: number;
    offset?: number;
  }) => SearchResponse;
  entry?: (word: string) =>
    | { ok: true; data: LookupResponse }
    | {
        ok: false;
        status: number;
        word: string;
        suggestions: string[];
      };
  wotd?: (date?: string) => WotdResponse;
  random?: () => RandomWordResponse;
};

function mockGetEndpoints(handlers: RouteMockHandlers) {
  return vi.spyOn(fetchClient, "GET").mockImplementation(async (path, opts) => {
    if (path === "/api/dictionary/status") {
      return {
        data: handlers.status ?? readyStatus,
        response: new Response(null, { status: 200 }),
      };
    }
    if (path === "/api/dictionary/browse") {
      const q = (opts as { params?: { query?: Record<string, unknown> } })
        ?.params?.query;
      const browseQueryParams = {
        letter: typeof q?.letter === "string" ? q.letter : "A",
        after: typeof q?.after === "string" ? q.after : undefined,
        limit: typeof q?.limit === "number" ? q.limit : 50,
      };
      const errMsg = handlers.browseError?.(browseQueryParams);
      if (errMsg) {
        return {
          error: {
            status: 500,
            error: errMsg,
          },
          response: new Response(null, { status: 500 }),
        };
      }
      const data = handlers.browse
        ? handlers.browse(browseQueryParams)
        : {
            letter: browseQueryParams.letter,
            letters: lettersFixture,
            items: [
              {
                id: 10,
                headword: "Abacus",
                normalized: "abacus",
                sort_key: "abacus",
                part_of_speech: "n.",
                lead_definition: "A table or tray strewn with dust.",
                snippet: null,
              },
            ],
            next_cursor: null,
          };
      return { data, response: new Response(null, { status: 200 }) };
    }
    if (path === "/api/dictionary/search") {
      const q = (opts as { params?: { query?: Record<string, unknown> } })
        ?.params?.query;
      const data = handlers.search
        ? handlers.search({
            q: typeof q?.q === "string" ? q.q : "",
            mode: typeof q?.mode === "string" ? q.mode : "headword",
            limit: typeof q?.limit === "number" ? q.limit : 30,
            offset: typeof q?.offset === "number" ? q.offset : 0,
          })
        : { items: [], total: 0, mode: "headword" as const };
      return { data, response: new Response(null, { status: 200 }) };
    }
    if (path === "/api/dictionary/entries/{word}") {
      const word =
        (opts as { params?: { path?: { word?: string } } })?.params?.path
          ?.word ?? "";
      if (handlers.entry) {
        const res = handlers.entry(word);
        if (res.ok) {
          return {
            data: res.data,
            response: new Response(null, { status: 200 }),
          };
        }
        return {
          error: {
            status: res.status,
            error: `Dictionary entry not found: ${res.word}`,
            detail: {
              code: "entry_not_found",
              word: res.word,
              suggestions: res.suggestions,
            },
          },
          response: new Response(null, { status: res.status }),
        };
      }
      if (word.toLowerCase() === "kingfisher") {
        return {
          data: {
            entry: kingfisherEntry,
            matched_via: "exact" as const,
            related: [],
          },
          response: new Response(null, { status: 200 }),
        };
      }
      return {
        data: {
          entry: halcyonEntry,
          matched_via: "exact" as const,
          related: ["peaceful", "Kingfisher"],
        },
        response: new Response(null, { status: 200 }),
      };
    }
    if (path === "/api/dictionary/wotd") {
      const q = (opts as { params?: { query?: Record<string, unknown> } })
        ?.params?.query;
      const date =
        typeof q?.date === "string" ? q.date : localDateKey(new Date());
      const data = handlers.wotd
        ? handlers.wotd(date)
        : {
            date,
            band: "rare_gem" as const,
            entry: apricityEntry,
          };
      return { data, response: new Response(null, { status: 200 }) };
    }
    if (path === "/api/dictionary/random") {
      const data = handlers.random
        ? handlers.random()
        : {
            band: "mid_tail" as const,
            entry: zephyrEntry,
          };
      return { data, response: new Response(null, { status: 200 }) };
    }
    throw new Error(`Unexpected GET path: ${String(path)}`);
  });
}

beforeEach(() => {
  useUiStore.setState({ dictionaryDialog: null });
});

afterEach(() => {
  cleanup();
  useUiStore.setState({ dictionaryDialog: null });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DictionaryModal", () => {
  it("renders install panel with button and offline CLI hint when not_installed", async () => {
    const user = userEvent.setup();
    mockGetEndpoints({
      status: { state: "not_installed", needs_rebuild: false },
    });
    const post = vi.spyOn(fetchClient, "POST").mockResolvedValue({
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "downloading",
        progress_pct: 12,
      },
      response: new Response(null, { status: 202 }),
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const installBtn = await screen.findByRole("button", {
      name: "Install Webster's 1913",
    });
    expect(installBtn).toBeVisible();
    expect(screen.getByText(/clep dictionary install --path/)).toBeVisible();

    await user.click(installBtn);
    expect(post).toHaveBeenCalledWith("/api/dictionary/install", {
      body: { force: false },
    });
  });

  it("displays requested word immediately on right pane when opened with { word }", async () => {
    mockGetEndpoints({});
    useUiStore.setState({ dictionaryDialog: { word: "Halcyon" } });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
    expect(
      screen.getByText("Calm; quiet; peaceful; undisturbed."),
    ).toBeVisible();
  });

  it("switches left pane to ranked search on typing, toggles Full text mode with safe mark highlights, and navigates with arrows and Enter", async () => {
    const user = userEvent.setup();
    const get = mockGetEndpoints({
      search: ({ q, mode }) => {
        if (mode === "fulltext") {
          return {
            mode: "fulltext",
            total: 2,
            items: [
              {
                id: 1,
                headword: "Halcyon",
                normalized: "halcyon",
                sort_key: "halcyon",
                part_of_speech: "a.",
                lead_definition: "Calm; peaceful; undisturbed.",
                snippet:
                  "Calm; <mark>peaceful</mark>; undisturbed <script>alert(1)</script>.",
              },
              {
                id: 4,
                headword: "Zephyr",
                normalized: "zephyr",
                sort_key: "zephyr",
                part_of_speech: "n.",
                lead_definition: "The west wind; a soft, gentle breeze.",
                snippet: "A <mark>peaceful</mark> breeze from the west.",
              },
            ],
          };
        }
        return {
          mode: "headword",
          total: 1,
          items: [
            {
              id: 1,
              headword: "Halcyon",
              normalized: "halcyon",
              sort_key: "halcyon",
              part_of_speech: "a.",
              lead_definition: `Matched ${q}`,
              snippet: null,
            },
          ],
        };
      },
      entry: (word) => ({
        ok: true,
        data: {
          entry: word.toLowerCase() === "zephyr" ? zephyrEntry : halcyonEntry,
          matched_via: "exact",
          related: [],
        },
      }),
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const searchInput = await screen.findByPlaceholderText(
      /Search 1913 Webster's/i,
    );
    await user.type(searchInput, "peaceful");

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/search",
        expect.objectContaining({
          params: {
            query: expect.objectContaining({
              q: "peaceful",
              mode: "headword",
            }),
          },
        }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();

    const fullTextToggle = screen.getByRole("button", { name: "Full text" });
    expect(fullTextToggle).toHaveAttribute("aria-pressed", "false");
    await user.click(fullTextToggle);
    expect(fullTextToggle).toHaveAttribute("aria-pressed", "true");

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/search",
        expect.objectContaining({
          params: {
            query: expect.objectContaining({
              q: "peaceful",
              mode: "fulltext",
            }),
          },
        }),
      ),
    );

    const marks = await screen.findAllByText("peaceful", { selector: "mark" });
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeVisible();

    await user.click(searchInput);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Zephyr" }),
    ).toBeVisible();
  });

  it("browses by letter when clicking H and paginates with Load more", async () => {
    const user = userEvent.setup();
    const get = mockGetEndpoints({
      browse: ({ letter, after }) => {
        if (letter === "H" && after === "halcyon") {
          return {
            letter: "H",
            letters: lettersFixture,
            items: [
              {
                id: 12,
                headword: "Harmony",
                normalized: "harmony",
                sort_key: "harmony",
                part_of_speech: "n.",
                lead_definition: "Concord in sound or feeling.",
                snippet: null,
              },
            ],
            next_cursor: null,
          };
        }
        if (letter === "H") {
          return {
            letter: "H",
            letters: lettersFixture,
            items: [
              {
                id: 11,
                headword: "Halcyon",
                normalized: "halcyon",
                sort_key: "halcyon",
                part_of_speech: "a.",
                lead_definition: "Calm; peaceful; undisturbed.",
                snippet: null,
              },
            ],
            next_cursor: "halcyon",
          };
        }
        return {
          letter: "A",
          letters: lettersFixture,
          items: [
            {
              id: 10,
              headword: "Abacus",
              normalized: "abacus",
              sort_key: "abacus",
              part_of_speech: "n.",
              lead_definition: "A table or tray strewn with dust.",
              snippet: null,
            },
          ],
          next_cursor: null,
        };
      },
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(await screen.findByRole("button", { name: /Abacus/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "H" }));

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/browse",
        expect.objectContaining({
          params: { query: expect.objectContaining({ letter: "H" }) },
        }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();

    const loadMoreBtn = screen.getByRole("button", { name: "Load more" });
    await user.click(loadMoreBtn);

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/browse",
        expect.objectContaining({
          params: {
            query: expect.objectContaining({ letter: "H", after: "halcyon" }),
          },
        }),
      ),
    );
    expect(screen.getByRole("button", { name: /Halcyon/ })).toBeVisible();
    expect(
      await screen.findByRole("button", { name: /Harmony/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
  });

  it("navigates cross-references in-place with a Back history stack", async () => {
    const user = userEvent.setup();
    mockGetEndpoints({});
    useUiStore.setState({ dictionaryDialog: { word: "Halcyon" } });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Back/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Kingfisher" }));
    expect(
      await screen.findByRole("heading", { name: "Kingfisher" }),
    ).toBeVisible();

    const backBtn = screen.getByRole("button", { name: /Back to Halcyon/i });
    expect(backBtn).toBeVisible();
    await user.click(backBtn);

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Back/i }),
    ).not.toBeInTheDocument();
  });

  it("loads today's Word of the Day on Today and fetches a random entry on Random", async () => {
    const user = userEvent.setup();
    const get = mockGetEndpoints({});
    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const todayBtn = await screen.findByRole("button", { name: "Today" });
    await user.click(todayBtn);

    expect(get).toHaveBeenCalledWith(
      "/api/dictionary/wotd",
      expect.objectContaining({
        params: { query: { date: localDateKey(new Date()) } },
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Apricity" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Random" }));
    expect(get).toHaveBeenCalledWith(
      "/api/dictionary/random",
      expect.any(Object),
    );
    expect(
      await screen.findByRole("heading", { name: "Zephyr" }),
    ).toBeVisible();
  });

  it("renders clickable suggestion chips when an entry returns 404", async () => {
    const user = userEvent.setup();
    mockGetEndpoints({
      entry: (word) => {
        if (word.toLowerCase() === "halcyno") {
          return {
            ok: false,
            status: 404,
            word: "halcyno",
            suggestions: ["Halcyon", "Halcyons"],
          };
        }
        return {
          ok: true,
          data: {
            entry: halcyonEntry,
            matched_via: "exact",
            related: [],
          },
        };
      },
    });

    useUiStore.setState({ dictionaryDialog: { word: "halcyno" } });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(
      await screen.findByRole("heading", { name: /No entry for “halcyno”/ }),
    ).toBeVisible();
    const suggestion = screen.getByRole("button", { name: "Halcyon" });
    await user.click(suggestion);

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Back/i }),
    ).not.toBeInTheDocument();
  });

  it("does not push the misspelled 404 word onto Back history when navigating via a suggestion", async () => {
    const user = userEvent.setup();
    const halcyonWithBrokenRef: DictionaryEntry = {
      ...halcyonEntry,
      homographs: [
        {
          ...halcyonEntry.homographs[0],
          cross_references: ["kingfihser"],
        },
      ],
    };
    mockGetEndpoints({
      entry: (word) => {
        if (word.toLowerCase() === "kingfihser") {
          return {
            ok: false,
            status: 404,
            word: "kingfihser",
            suggestions: ["Kingfisher"],
          };
        }
        return {
          ok: true,
          data: {
            entry:
              word.toLowerCase() === "kingfisher"
                ? kingfisherEntry
                : halcyonWithBrokenRef,
            matched_via: "exact",
            related: [],
          },
        };
      },
    });

    useUiStore.setState({ dictionaryDialog: { word: "Halcyon" } });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "kingfihser" }));
    expect(
      await screen.findByRole("heading", { name: /No entry for “kingfihser”/ }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Kingfisher" }));
    expect(
      await screen.findByRole("heading", { name: "Kingfisher" }),
    ).toBeVisible();

    expect(
      screen.queryByRole("button", { name: /Back to kingfihser/i }),
    ).not.toBeInTheDocument();
    const backBtn = screen.getByRole("button", { name: /Back to Halcyon/i });
    expect(backBtn).toBeVisible();
    await user.click(backBtn);
    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
  });

  it("shows list pane on mobile until a word is selected, then switches to detail pane with Back to list", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(max-width: 767px)",
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    mockGetEndpoints({
      browse: () => ({
        letter: "A",
        letters: lettersFixture,
        items: [
          {
            id: 10,
            headword: "Halcyon",
            normalized: "halcyon",
            sort_key: "halcyon",
            part_of_speech: "a.",
            lead_definition: "Calm; peaceful.",
            snippet: null,
          },
        ],
        next_cursor: null,
      }),
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const wordRow = await screen.findByRole("button", { name: /Halcyon/ });
    expect(
      screen.queryByRole("button", { name: /Back to list/i }),
    ).not.toBeInTheDocument();

    await user.click(wordRow);

    expect(
      await screen.findByRole("heading", { name: "Halcyon" }),
    ).toBeVisible();
    const backToListBtn = screen.getByRole("button", {
      name: /Back to list/i,
    });
    expect(backToListBtn).toBeVisible();

    await user.click(backToListBtn);
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();
  });

  it("shows installing progress and error retry states before ready", async () => {
    const user = userEvent.setup();
    mockGetEndpoints({
      status: {
        state: "installing",
        needs_rebuild: false,
        phase: "indexing",
        progress_pct: 75,
      },
    });
    useUiStore.setState({ dictionaryDialog: {} });
    const view = render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    expect(
      await screen.findByText("Indexing dictionary entries…"),
    ).toBeVisible();
    expect(screen.getByText("75%")).toBeVisible();
    const determinateBar = screen.getByRole("progressbar", {
      name: "Dictionary install progress",
    });
    expect(determinateBar).toHaveAttribute("aria-valuemin", "0");
    expect(determinateBar).toHaveAttribute("aria-valuemax", "100");
    expect(determinateBar).toHaveAttribute("aria-valuenow", "75");
    view.unmount();

    mockGetEndpoints({
      status: {
        state: "installing",
        needs_rebuild: false,
        phase: "downloading",
        progress_pct: null,
      },
    });
    const indeterminateView = render(<DictionaryModal />, {
      wrapper: makeClientWrapper(),
    });
    expect(
      await screen.findByText("Downloading Webster's 1913 archive…"),
    ).toBeVisible();
    const indeterminateBar = screen.getByRole("progressbar", {
      name: "Dictionary install progress",
    });
    expect(indeterminateBar).not.toHaveAttribute("aria-valuenow");
    indeterminateView.unmount();

    mockGetEndpoints({
      status: {
        state: "error",
        needs_rebuild: false,
        error: "Archive checksum mismatch.",
      },
    });
    const post = vi.spyOn(fetchClient, "POST").mockResolvedValue({
      data: {
        state: "installing",
        needs_rebuild: false,
        phase: "downloading",
        progress_pct: 5,
      },
      response: new Response(null, { status: 202 }),
    });

    const errView = render(<DictionaryModal />, {
      wrapper: makeClientWrapper(),
    });
    expect(await screen.findByText("Archive checksum mismatch.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry install" }));
    expect(post).toHaveBeenCalledWith("/api/dictionary/install", {
      body: { force: false },
    });
    errView.unmount();

    // Fresh mutation failure takes precedence over stale status.error.
    mockGetEndpoints({
      status: {
        state: "error",
        needs_rebuild: false,
        error: "Stale previous install error.",
      },
    });
    vi.spyOn(fetchClient, "POST").mockResolvedValueOnce({
      error: { status: 500, error: "Fresh install POST failure." },
      response: new Response(null, { status: 500 }),
    });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });
    await user.click(
      await screen.findByRole("button", { name: "Retry install" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Fresh install POST failure.",
    );
  });

  it("prefills query from dictionaryDialog and closes on Close button", async () => {
    const user = userEvent.setup();
    const get = mockGetEndpoints({
      search: () => ({
        mode: "headword",
        total: 1,
        items: [
          {
            id: 1,
            headword: "Halcyon",
            normalized: "halcyon",
            sort_key: "halcyon",
            part_of_speech: "a.",
            lead_definition: "Calm; peaceful.",
            snippet: null,
          },
        ],
      }),
    });

    useUiStore.setState({ dictionaryDialog: { query: "hal" } });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const searchInput = await screen.findByPlaceholderText(
      /Search 1913 Webster's/i,
    );
    expect(searchInput).toHaveValue("hal");
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/search",
        expect.objectContaining({
          params: {
            query: expect.objectContaining({ q: "hal", mode: "headword" }),
          },
        }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(useUiStore.getState().dictionaryDialog).toBeNull();
  });

  it("hides stale search results and opens the typed query when pressing Enter inside the 150ms debounce window", async () => {
    const user = userEvent.setup();
    const get = mockGetEndpoints({
      search: ({ q }) => ({
        mode: "headword",
        total: 1,
        items:
          q === "hal"
            ? [
                {
                  id: 1,
                  headword: "Halcyon",
                  normalized: "halcyon",
                  sort_key: "halcyon",
                  part_of_speech: "a.",
                  lead_definition: "Calm; peaceful.",
                  snippet: null,
                },
              ]
            : [
                {
                  id: 4,
                  headword: "Zephyr",
                  normalized: "zephyr",
                  sort_key: "zephyr",
                  part_of_speech: "n.",
                  lead_definition: "The west wind.",
                  snippet: null,
                },
              ],
      }),
      entry: (word) => ({
        ok: true,
        data: {
          entry: word.toLowerCase() === "zephyr" ? zephyrEntry : halcyonEntry,
          matched_via: "exact",
          related: [],
        },
      }),
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    const searchInput = await screen.findByPlaceholderText(
      /Search 1913 Webster's/i,
    );
    await user.type(searchInput, "hal");
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();

    fireEvent.change(searchInput, { target: { value: "zephyr" } });

    expect(screen.getByText("Searching…")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Halcyon/ }),
    ).not.toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: "Enter" });

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/api/dictionary/entries/{word}",
        expect.objectContaining({
          params: { path: { word: "zephyr" } },
        }),
      ),
    );
    expect(
      await screen.findByRole("heading", { name: "Zephyr" }),
    ).toBeVisible();
  });

  it("shows inline error and Retry button when Load more browse pagination fails", async () => {
    const user = userEvent.setup();
    let failPageTwo = true;
    mockGetEndpoints({
      browseError: ({ letter, after }) =>
        letter === "H" && after === "halcyon" && failPageTwo
          ? "Could not load next browse page."
          : null,
      browse: ({ letter, after }) => {
        if (letter === "H" && after === "halcyon") {
          return {
            letter: "H",
            letters: lettersFixture,
            items: [
              {
                id: 12,
                headword: "Harmony",
                normalized: "harmony",
                sort_key: "harmony",
                part_of_speech: "n.",
                lead_definition: "Concord in sound or feeling.",
                snippet: null,
              },
            ],
            next_cursor: null,
          };
        }
        return {
          letter: letter ?? "A",
          letters: lettersFixture,
          items: [
            {
              id: 11,
              headword: letter === "H" ? "Halcyon" : "Abacus",
              normalized: letter === "H" ? "halcyon" : "abacus",
              sort_key: letter === "H" ? "halcyon" : "abacus",
              part_of_speech: "a.",
              lead_definition: "Calm; peaceful.",
              snippet: null,
            },
          ],
          next_cursor: letter === "H" ? "halcyon" : null,
        };
      },
    });

    useUiStore.setState({ dictionaryDialog: {} });
    render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    await user.click(await screen.findByRole("button", { name: "H" }));
    expect(
      await screen.findByRole("button", { name: /Halcyon/ }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Load more" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load next browse page.");
    expect(screen.getByRole("button", { name: /Halcyon/ })).toBeVisible();

    failPageTwo = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("button", { name: /Harmony/ }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("resets right-pane scroll on cross-reference navigation and resets left-pane scroll on A–Z letter switches", async () => {
    const user = userEvent.setup();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    try {
      const fiftyItems = (prefix: string, baseId: number) =>
        Array.from({ length: 50 }, (_, idx) => ({
          id: baseId + idx,
          headword: `${prefix}${String(idx + 1).padStart(2, "0")}`,
          normalized: `${prefix.toLowerCase()}${idx + 1}`,
          sort_key: `${prefix.toLowerCase()}${String(idx + 1).padStart(2, "0")}`,
          part_of_speech: "n.",
          lead_definition: `Definition ${idx + 1}`,
          snippet: null,
        }));

      mockGetEndpoints({
        browse: ({ letter }) => ({
          letter: letter ?? "A",
          letters: lettersFixture,
          items:
            letter === "H"
              ? fiftyItems("Hword", 200)
              : fiftyItems("Aword", 100),
          next_cursor: null,
        }),
      });

      useUiStore.setState({ dictionaryDialog: { word: "Halcyon" } });
      render(<DictionaryModal />, { wrapper: makeClientWrapper() });

      const halcyonHeading = await screen.findByRole("heading", {
        name: "Halcyon",
      });
      const detailPane = halcyonHeading.closest(".overflow-y-auto");
      expect(detailPane).not.toBeNull();
      if (!detailPane) throw new Error("Missing detail pane");
      detailPane.scrollTop = 320;
      expect(detailPane.scrollTop).toBe(320);

      await user.click(screen.getByRole("button", { name: "Kingfisher" }));
      expect(
        await screen.findByRole("heading", { name: "Kingfisher" }),
      ).toBeVisible();
      expect(detailPane.scrollTop).toBe(0);

      const firstARow = await screen.findByRole("button", { name: /Aword01/ });
      const listPane = firstARow.closest(".cl-noscroll");
      expect(listPane).not.toBeNull();
      if (!listPane) throw new Error("Missing list pane");
      listPane.scrollTop = 280;
      expect(listPane.scrollTop).toBe(280);
      scrollIntoViewSpy.mockClear();

      await user.click(screen.getByRole("button", { name: "H" }));
      expect(
        await screen.findByRole("button", { name: /Hword01/ }),
      ).toBeVisible();
      expect(listPane.scrollTop).toBe(0);
      expect(scrollIntoViewSpy).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("aborts in-flight Random requests on navigation and modal unmount", async () => {
    const user = userEvent.setup();
    const signals: Array<AbortSignal | undefined> = [];

    vi.spyOn(fetchClient, "GET").mockImplementation(async (path, opts) => {
      if (path === "/api/dictionary/status") {
        return {
          data: readyStatus,
          response: new Response(null, { status: 200 }),
        };
      }
      if (path === "/api/dictionary/browse") {
        return {
          data: {
            letter: "A",
            letters: lettersFixture,
            items: [],
            next_cursor: null,
          },
          response: new Response(null, { status: 200 }),
        };
      }
      if (path === "/api/dictionary/wotd") {
        return {
          data: {
            date: localDateKey(new Date()),
            band: "rare_gem" as const,
            entry: apricityEntry,
          },
          response: new Response(null, { status: 200 }),
        };
      }
      if (path === "/api/dictionary/random") {
        const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
        signals.push(signal);
        return await new Promise<never>(() => {});
      }
      throw new Error(`Unexpected GET path: ${String(path)}`);
    });

    useUiStore.setState({ dictionaryDialog: {} });
    const view = render(<DictionaryModal />, { wrapper: makeClientWrapper() });

    await user.click(await screen.findByRole("button", { name: "Random" }));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);

    // Navigating to Today aborts the pending random request.
    await user.click(screen.getByRole("button", { name: "Today" }));
    expect(signals[0]?.aborted).toBe(true);
    expect(
      await screen.findByRole("heading", { name: "Apricity" }),
    ).toBeVisible();

    // Unmounting aborts a newly started random request.
    await user.click(screen.getByRole("button", { name: "Random" }));
    expect(signals).toHaveLength(2);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
    expect(signals[1]?.aborted).toBe(false);

    view.unmount();
    expect(signals[1]?.aborted).toBe(true);
  });
});
