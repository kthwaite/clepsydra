import type * as ReactQuery from "@tanstack/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import type * as FeedApi from "#/api/feeds";
import type { components } from "#/api/schema";

type FeedEntry = components["schemas"]["FeedEntryDto"];
type FeedList = components["schemas"]["FeedListResponse"];

const riverMocks = vi.hoisted(() => {
  const NativeRequest = globalThis.Request;
  class BrowserLikeRequest extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(
        typeof input === "string" ? new URL(input, "https://ui.test") : input,
        init,
      );
    }
  }
  const fetchMock = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("Request", BrowserLikeRequest);
  vi.stubGlobal("fetch", fetchMock);

  type Page = components["schemas"]["FeedEntryPageResponse"];

  const entriesQuery: {
    data: { pages: Page[]; pageParams: Array<string | undefined> } | undefined;
    isPending: boolean;
    isLoading: boolean;
    isError: boolean;
    error: Error | null;
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    fetchNextPage: Mock;
  } = {
    data: undefined,
    isPending: false,
    isLoading: false,
    isError: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  };

  return {
    NativeRequest,
    fetchMock,
    useRealHooks: false,
    entriesQuery,
    detailQuery: {
      data: undefined as FeedEntry | undefined,
    },
    feedsQuery: {
      data: undefined as FeedList | undefined,
      isPending: false,
      isLoading: false,
      isError: false,
      error: null as Error | null,
    },
    feedEntriesInfiniteOptions: vi.fn(),
    patchEntry: vi.fn(),
    patchEntryAsync: vi.fn(),
    patchState: {
      isPending: false,
      error: null as Error | null,
      reset: vi.fn(),
    },
    markEntriesRead: vi.fn(),
    markState: {
      isPending: false,
      error: null as Error | null,
      reset: vi.fn(),
    },
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactQuery>();
  return {
    ...actual,
    useInfiniteQuery: (options: never) => {
      const useSelectedInfiniteQuery = riverMocks.useRealHooks
        ? actual.useInfiniteQuery
        : () => riverMocks.entriesQuery;
      return useSelectedInfiniteQuery(options);
    },
  };
});

vi.mock("#/api/feeds", async (importOriginal) => {
  const actual = await importOriginal<typeof FeedApi>();
  return {
    ...actual,
    feedEntriesInfiniteOptions: (filters: never) =>
      riverMocks.useRealHooks
        ? actual.feedEntriesInfiniteOptions(filters)
        : riverMocks.feedEntriesInfiniteOptions(filters),
    useFeeds: () => riverMocks.feedsQuery,
    useFeedEntry: (id?: number) => {
      const useSelectedFeedEntry = riverMocks.useRealHooks
        ? actual.useFeedEntry
        : () => riverMocks.detailQuery;
      return useSelectedFeedEntry(id);
    },
    usePatchFeedEntry: () => {
      const useSelectedPatchFeedEntry = riverMocks.useRealHooks
        ? actual.usePatchFeedEntry
        : () => ({
            mutate: riverMocks.patchEntry,
            mutateAsync: riverMocks.patchEntryAsync,
            ...riverMocks.patchState,
          });
      return useSelectedPatchFeedEntry();
    },
    useMarkFeedEntriesRead: () => ({
      mutate: riverMocks.markEntriesRead,
      mutateAsync: riverMocks.markEntriesRead,
      ...riverMocks.markState,
    }),
  };
});

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./FeedPreferences", () => ({
  FeedPreferences: () => null,
  ExcludedTitle: () => null,
}));

import { FeedRiver } from "#/components/codex/FeedRiver";

const baseEntry: FeedEntry = {
  id: 101,
  feed_id: 7,
  guid: "entry-101",
  title: "Cache semantics",
  url: "https://one.example/posts/cache-semantics",
  author: "Kit",
  content_html: "<p>The complete entry body.</p>",
  published_at: "2026-08-09T12:00:00Z",
  fetched_at: "2026-08-09T12:01:00Z",
  read: false,
  bookmarked: false,
  tags: ["rust"],
};

const feeds = {
  diagnostics: [],
  groups: [
    {
      name: "Engineering",
      feeds: [
        {
          id: 7,
          title: "One Example",
          title_override: null,
          url: "https://one.example/feed.xml",
          fetch_url: "https://one.example/feed.xml",
          site_url: "https://one.example",
          group: "Engineering",
          tags: ["rust"],
          last_fetch_at: "2026-08-09T12:05:00Z",
          next_fetch_at: "2026-08-09T13:05:00Z",
          error_count: 0,
          last_error: null,
        },
      ],
    },
  ],
  manifest_revision: "revision-1",
  preference_namespace: "fixture-feed-preferences",
  counts: { unread: 1, all: 1, saved: 0 },
};

function entry(overrides: Partial<FeedEntry> = {}): FeedEntry {
  return { ...baseEntry, ...overrides };
}

function setEntries(entries: FeedEntry[], nextCursor: string | null = null) {
  riverMocks.entriesQuery.data = {
    pages: [{ entries, next_cursor: nextCursor }],
    pageParams: [undefined],
  };
  riverMocks.entriesQuery.hasNextPage = nextCursor !== null;
}

function renderRiver(
  filters: {
    view: "unread" | "all" | "saved";
    group?: string[];
    feed?: number[];
    tag?: string;
  } = { view: "unread" },
  compact = false,
  selectedEntryId?: number,
  onSelectEntry = vi.fn(),
) {
  return render(
    <FeedRiver
      filters={filters}
      compact={compact}
      selectedEntryId={selectedEntryId}
      onSelectEntry={onSelectEntry}
    />,
  );
}

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  riverMocks.fetchMock.mockReset();
  riverMocks.useRealHooks = false;
  riverMocks.detailQuery.data = undefined;
  riverMocks.patchState.isPending = false;
  riverMocks.patchState.error = null;
  riverMocks.markState.isPending = false;
  riverMocks.markState.error = null;
  riverMocks.patchEntryAsync.mockImplementation((variables) => {
    riverMocks.patchEntry(variables);
    return Promise.resolve();
  });
  riverMocks.feedEntriesInfiniteOptions.mockImplementation((filters) => ({
    queryKey: [
      "get",
      "/api/vault/feeds/entries",
      { params: { query: filters } },
    ],
  }));
  riverMocks.feedsQuery.data = feeds;
  riverMocks.feedsQuery.isPending = false;
  riverMocks.feedsQuery.isLoading = false;
  riverMocks.feedsQuery.isError = false;
  riverMocks.feedsQuery.error = null;
  riverMocks.entriesQuery.data = undefined;
  riverMocks.entriesQuery.isPending = false;
  riverMocks.entriesQuery.isLoading = false;
  riverMocks.entriesQuery.isError = false;
  riverMocks.entriesQuery.error = null;
  riverMocks.entriesQuery.hasNextPage = false;
  riverMocks.entriesQuery.isFetchingNextPage = false;
  setEntries([entry()]);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("FeedRiver", () => {
  it("keeps source clusters in server order even when their older posts predate the next source", () => {
    const feed = feeds.groups[0].feeds[0];
    riverMocks.feedsQuery.data = {
      ...feeds,
      groups: [
        {
          name: feed.group,
          feeds: [feed, { ...feed, id: 8, title: "Another source" }],
        },
      ],
    };
    setEntries([
      entry(),
      entry({
        id: 77,
        title: "Older article",
        published_at: "2025-06-10T00:00:00Z",
      }),
      entry({ id: 22, feed_id: 8, title: "Other article" }),
    ]);
    render(<FeedRiver filters={{ view: "all", layout: "sources" }} />);
    expect(screen.getByRole("link", { name: "One Example" })).toHaveAttribute(
      "href",
      "/feeds?source=7",
    );
    expect(screen.getByRole("link", { name: "Older article" })).toAppearBefore(
      screen.getByRole("link", { name: "Another source" }),
    );
    expect(screen.queryByText(/complete entry body/i)).toBeNull();
  });

  it("uses real publisher links, saving and previewing from the focused headline without visiting it", async () => {
    const user = userEvent.setup();
    setEntries([entry(), entry({ id: 102, title: "Second article" })]);
    const preview = vi.fn();
    renderRiver({ view: "all" }, false, undefined, preview);
    const headline = screen.getByRole("link", { name: "Cache semantics" });
    expect(headline).toHaveAttribute("target", "_blank");
    headline.focus();
    await user.keyboard("j");
    expect(screen.getByRole("link", { name: "Second article" })).toHaveFocus();
    await user.keyboard(" ");
    expect(preview).toHaveBeenCalledWith(102);
    await user.keyboard("ks");
    expect(riverMocks.patchEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: 101, bookmarked: true }),
    );
    expect(riverMocks.patchEntry).not.toHaveBeenCalledWith(
      expect.objectContaining({ read: true }),
    );
    await user.click(headline);
    expect(riverMocks.patchEntry).toHaveBeenCalledWith({ id: 101, read: true });
  });

  it("opens stored content when there is no safe publisher URL", async () => {
    setEntries([entry({ url: null })]);
    const preview = vi.fn();
    renderRiver({ view: "all" }, false, undefined, preview);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Cache semantics" }));
    expect(preview).toHaveBeenCalledWith(101);
    expect(riverMocks.patchEntry).not.toHaveBeenCalled();
  });

  it("never offers a broader mark-read operation from a text search", () => {
    render(
      <FeedRiver
        filters={{ view: "unread", layout: "timeline", q: "Cache" }}
      />,
    );
    expect(screen.queryByRole("button", { name: /mark all read/i })).toBeNull();
  });

  it("appends a fetched page without replacing the first loaded page", async () => {
    const user = userEvent.setup();
    setEntries([entry()], "cursor-page-2");
    const page = renderRiver({ view: "all" }, false);

    await user.click(screen.getByRole("button", { name: /load more/i }));
    riverMocks.entriesQuery.data = {
      pages: [
        { entries: [entry()], next_cursor: "cursor-page-2" },
        {
          entries: [
            entry({
              id: 88,
              guid: "entry-88",
              title: "Page two dispatch",
              published_at: "2026-08-08T12:00:00Z",
            }),
          ],
          next_cursor: null,
        },
      ],
      pageParams: [undefined, "cursor-page-2"],
    };
    riverMocks.entriesQuery.hasNextPage = false;
    page.rerender(
      <FeedRiver filters={{ view: "all" }} onSelectEntry={vi.fn()} />,
    );

    expect(
      screen.getByRole("article", { name: /cache semantics/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("article", { name: /page two dispatch/i }),
    ).toBeVisible();
  });

  it("groups newest-first entries under calendar-day headings", () => {
    setEntries([
      entry(),
      entry({
        id: 102,
        guid: "entry-102",
        title: "Same day",
        published_at: "2026-08-09T09:00:00Z",
      }),
      entry({
        id: 103,
        guid: "entry-103",
        title: "Previous day",
        published_at: "2026-08-08T12:00:00Z",
      }),
    ]);

    renderRiver({ view: "all" });

    expect(
      screen.getAllByRole("heading", { name: "9 August 2026" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("heading", { name: "8 August 2026" }),
    ).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: /cache semantics/i }),
    ).toAppearBefore(screen.getByRole("link", { name: /previous day/i }));
  });

  it("pins each day heading to the top of the scrolling river", () => {
    setEntries([
      entry(),
      entry({
        id: 103,
        guid: "entry-103",
        title: "Previous day",
        published_at: "2026-08-08T12:00:00Z",
      }),
    ]);
    renderRiver({ view: "all" });

    for (const label of ["9 August 2026", "8 August 2026"]) {
      const heading = screen.getByRole("heading", { name: label });
      const bar = heading.parentElement;
      expect(bar?.className).toContain("sticky");
      expect(bar?.className).toContain("top-0");
      // Opaque so rows scroll under it rather than through it.
      expect(bar?.className).toContain("bg-ground");
    }
  });

  it("renders a named loading status", () => {
    riverMocks.entriesQuery.data = undefined;
    riverMocks.entriesQuery.isPending = true;
    riverMocks.entriesQuery.isLoading = true;

    renderRiver();

    expect(
      screen.getByRole("status", { name: /loading feed entries/i }),
    ).toBeVisible();
  });

  it("renders a useful query error", () => {
    riverMocks.entriesQuery.data = undefined;
    riverMocks.entriesQuery.isError = true;
    riverMocks.entriesQuery.error = new Error("feed database unavailable");

    renderRiver();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "feed database unavailable",
    );
  });

  it("renders an empty state without removing the river surface", () => {
    setEntries([]);

    renderRiver({ view: "saved" });

    expect(screen.getByText(/no saved entries/i)).toBeVisible();
    expect(screen.getByRole("region", { name: /feed river/i })).toBeVisible();
  });

  it.each(["unread", "all", "saved"] as const)(
    "requests the %s river mode through the generated query boundary",
    (view) => {
      renderRiver({ view });

      expect(riverMocks.feedEntriesInfiniteOptions).toHaveBeenCalledWith(
        expect.objectContaining({ view }),
      );
    },
  );

  it("bounds mark-all-read at the newest visible cursor and preserves active filters", async () => {
    const user = userEvent.setup();
    setEntries([
      entry(),
      entry({
        id: 102,
        guid: "entry-102",
        title: "Earlier",
        published_at: "2026-08-09T11:00:00Z",
      }),
    ]);
    renderRiver({
      view: "unread",
      group: ["Engineering", "Ops"],
      feed: [7],
      tag: "rust",
    });

    await user.click(screen.getByRole("button", { name: /mark all read/i }));

    expect(riverMocks.markEntriesRead).toHaveBeenCalledWith({
      before: "2026-08-09T12:00:00Z|101",
      layout: "timeline",
      feed: [7],
      group: ["Engineering", "Ops"],
      tag: "rust",
    });
  });

  it("loads the next cursor page in the full river", async () => {
    const user = userEvent.setup();
    setEntries([entry()], "2026-08-08T12:00:00Z|88");
    renderRiver({ view: "all" });

    await user.click(screen.getByRole("button", { name: /load more/i }));

    expect(riverMocks.entriesQuery.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("leaves pagination and date headings out of the home panel", () => {
    setEntries([entry()], "next");
    renderRiver({ view: "all" }, true);
    expect(screen.queryByRole("heading", { name: "9 August 2026" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("surfaces a mark-all failure and disables the pending boundary action", async () => {
    const user = userEvent.setup();
    const view = renderRiver();
    await user.click(screen.getByRole("button", { name: /mark all read/i }));

    riverMocks.markState.isPending = true;
    view.rerender(<FeedRiver filters={{ view: "unread" }} />);
    expect(
      screen.getByRole("button", { name: /mark all read|marking/i }),
    ).toBeDisabled();

    riverMocks.markState.isPending = false;
    riverMocks.markState.error = new Error("Bulk mark failed");
    view.rerender(<FeedRiver filters={{ view: "unread" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Bulk mark failed");
  });

  it("opens the original from the compact title and marks the entry read", async () => {
    const user = userEvent.setup();
    renderRiver({ view: "unread" }, true);

    const title = screen.getByRole("link", { name: "Cache semantics" });
    expect(title).toHaveAttribute(
      "href",
      "https://one.example/posts/cache-semantics",
    );
    expect(title).toHaveAttribute("target", "_blank");
    expect(title).toHaveAttribute("rel", "noreferrer");

    await user.click(title);

    expect(riverMocks.patchEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: 101, read: true }),
    );
  });

  it("drops an unread timeline row through the real optimistic read mutation", async () => {
    riverMocks.useRealHooks = true;
    const initialPages = {
      pages: [{ entries: [entry()], next_cursor: null }],
      pageParams: [undefined],
    };
    const queryKey = [
      "get",
      "/api/vault/feeds/entries",
      { params: { query: { view: "unread" } } },
    ] as const;
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
        mutations: { retry: false },
      },
    });
    client.setQueryData(queryKey, initialPages);
    riverMocks.fetchMock.mockImplementation(async (input, init) => {
      const request =
        input instanceof riverMocks.NativeRequest
          ? input
          : new riverMocks.NativeRequest(input, init);
      if (request.method === "PATCH") {
        const body = (await request.clone().json()) as { read?: boolean };
        return new Response(
          JSON.stringify(entry({ read: body.read ?? baseEntry.read })),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        request.method === "GET" &&
        request.url.includes("/api/vault/feeds/entries")
      ) {
        return new Response(
          JSON.stringify({ entries: [], next_cursor: null }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(
        `Unexpected feed request: ${request.method} ${request.url}`,
      );
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <FeedRiver filters={{ view: "unread" }} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("link", { name: "Cache semantics" }));

    await waitFor(() => {
      expect(
        client.getQueryData<typeof initialPages>(queryKey)?.pages[0].entries,
      ).toEqual([]);
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("article", { name: /cache semantics/i }),
      ).not.toBeInTheDocument();
    });
    const patchRequests = riverMocks.fetchMock.mock.calls
      .map(([input]) =>
        input instanceof riverMocks.NativeRequest
          ? input
          : new riverMocks.NativeRequest(input),
      )
      .filter((request) => request.method === "PATCH");
    await expect(patchRequests.at(-1)?.clone().json()).resolves.toEqual(
      expect.objectContaining({ read: true }),
    );
  });

  it.each([
    "javascript:alert(document.domain)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "custom-protocol://publisher/action",
  ])("omits the compact original link for unsafe URL %s", (url) => {
    setEntries([entry({ read: true, url })]);
    renderRiver({ view: "all" }, true);

    expect(screen.queryByRole("link", { name: /open original/i })).toBeNull();
    expect(screen.queryByRole("link", { name: "Cache semantics" })).toBeNull();
    expect(
      screen.getByRole("article", { name: /cache semantics/i }),
    ).toBeVisible();
  });

  it("keeps the compact row visible when the title read patch fails", async () => {
    const user = userEvent.setup();
    const view = renderRiver({ view: "unread" }, true);

    await user.click(screen.getByRole("link", { name: "Cache semantics" }));
    riverMocks.patchState.error = new Error("Read state could not be saved");
    view.rerender(<FeedRiver filters={{ view: "unread" }} compact />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Read state could not be saved",
    );
    expect(
      screen.getByRole("article", { name: /cache semantics/i }),
    ).toBeVisible();
  });

  it("omits the domain when a compact entry stays on the feed's own site", () => {
    renderRiver({ view: "all" }, true);

    const row = screen.getByRole("article", { name: /cache semantics/i });
    expect(within(row).getByText("One Example")).toBeVisible();
    expect(within(row).queryByText("one.example")).toBeNull();
  });

  it("shows the stripped domain when a compact entry points off the feed's site", () => {
    setEntries([entry({ url: "https://www.github.com/kit/clepsydra/pull/3" })]);
    renderRiver({ view: "all" }, true);

    const row = screen.getByRole("article", { name: /cache semantics/i });
    expect(within(row).getByText("One Example")).toBeVisible();
    expect(within(row).getByText("github.com")).toBeVisible();
  });

  it("shows the domain on a full-reader row that points off the feed's site", () => {
    setEntries([entry({ url: "https://github.com/kit/clepsydra/pull/3" })]);
    renderRiver({ view: "all" });

    const row = screen.getByRole("article", { name: /cache semantics/i });
    expect(within(row).getByText("github.com")).toBeVisible();
  });

  it("compares the domain against the feed URL host when no site URL is published", () => {
    const group = feeds.groups[0];
    riverMocks.feedsQuery.data = {
      ...feeds,
      groups: [{ ...group, feeds: [{ ...group.feeds[0], site_url: null }] }],
    };
    setEntries([
      entry(),
      entry({
        id: 102,
        guid: "entry-102",
        title: "Off site",
        url: "https://github.com/kit/clepsydra",
      }),
    ]);
    renderRiver({ view: "all" }, true);

    expect(
      within(
        screen.getByRole("article", { name: /cache semantics/i }),
      ).queryByText("one.example"),
    ).toBeNull();
    expect(
      within(screen.getByRole("article", { name: /off site/i })).getByText(
        "github.com",
      ),
    ).toBeVisible();
  });

  it("omits the domain for an unsafe entry URL", () => {
    setEntries([entry({ url: "javascript:alert(document.domain)" })]);
    renderRiver({ view: "all" }, true);

    const row = screen.getByRole("article", { name: /cache semantics/i });
    expect(within(row).queryByText(/javascript|document\.domain/i)).toBeNull();
    expect(within(row).getByText("One Example")).toBeVisible();
  });

  it("keeps visited headlines available in Sources", () => {
    setEntries([entry({ read: true })]);
    render(<FeedRiver filters={{ view: "all", layout: "sources" }} />);
    expect(screen.getByRole("link", { name: "Cache semantics" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /mark all read/i })).toBeNull();
  });
});
