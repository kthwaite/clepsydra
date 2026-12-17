import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "#/api/schema";

type FeedList = components["schemas"]["FeedListResponse"];

const panelMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  feedsQuery: {
    data: undefined as FeedList | undefined,
    isPending: false,
    isLoading: false,
    isError: false,
    error: null as Error | null,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => panelMocks.navigate,
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

vi.mock("#/api/feeds", () => ({
  useFeeds: () => panelMocks.feedsQuery,
}));

vi.mock("#/components/codex/FeedRiver", () => ({
  FeedRiver: () => <section aria-label="Feed river" />,
}));

import { FeedRiverPanel } from "#/components/codex/FeedRiverPanel";

const activeFeedList: FeedList = {
  counts: {
    unread: 12,
    all: 45,
    saved: 6,
  },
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
          tags: ["systems"],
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
};

beforeEach(() => {
  vi.clearAllMocks();
  panelMocks.feedsQuery.data = undefined;
  panelMocks.feedsQuery.isPending = false;
  panelMocks.feedsQuery.isLoading = false;
  panelMocks.feedsQuery.isError = false;
  panelMocks.feedsQuery.error = null;
});

describe("FeedRiverPanel", () => {
  it("announces subscription loading without mounting the river", () => {
    panelMocks.feedsQuery.isPending = true;

    render(<FeedRiverPanel />);

    expect(
      screen.getByRole("status", { name: /loading feed subscriptions/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Feed river" })).toBeNull();
  });

  it("offers feed setup when the vault has no subscriptions", async () => {
    const user = userEvent.setup();
    panelMocks.feedsQuery.data = {
      counts: {
        unread: 0,
        all: 0,
        saved: 0,
      },
      diagnostics: [],
      groups: [],
      manifest_revision: "empty-revision",
      preference_namespace: "fixture-feed-preferences",
    };

    render(<FeedRiverPanel />);

    expect(screen.getByText(/no feed subscriptions/i)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Feed river" })).toBeNull();

    const setUp = screen.getByRole("button", { name: /set up feeds/i });
    await user.click(setUp);

    expect(panelMocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/feeds",
        search: expect.objectContaining({ manage: true }),
      }),
    );
  });

  it("surfaces line-aware manifest diagnostics while retaining the river", () => {
    panelMocks.feedsQuery.data = {
      ...activeFeedList,
      diagnostics: [
        {
          line: 12,
          message: "unknown feed option `interval`",
        },
      ],
    };

    render(<FeedRiverPanel />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /line 12.*unknown feed option `interval`/i,
    );
    expect(screen.getByRole("region", { name: "Feed river" })).toBeVisible();
  });

  it("links to all sources without counts or reader filters", () => {
    panelMocks.feedsQuery.data = activeFeedList;
    render(<FeedRiverPanel />);

    expect(
      screen.getByRole("heading", { name: "Latest from feeds" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "All sources" })).toHaveAttribute(
      "href",
      "/feeds",
    );
    expect(screen.queryByText(/unread|saved|hide read/i)).toBeNull();
  });

  it.each(["quiet", "occasional"] as const)(
    "distinguishes %s subscriptions from an unconfigured vault",
    (visibility) => {
      panelMocks.feedsQuery.data = {
        ...activeFeedList,
        groups: activeFeedList.groups.map((group) => ({
          ...group,
          feeds: group.feeds.map((feed) => ({ ...feed, visibility })),
        })),
      };

      render(<FeedRiverPanel />);

      expect(screen.getByText(/set a source to following/i)).toBeVisible();
      expect(screen.getByRole("link", { name: "All sources" })).toBeVisible();
      expect(
        screen.queryByRole("button", { name: /set up feeds/i }),
      ).toBeNull();
      expect(screen.queryByRole("region", { name: "Feed river" })).toBeNull();
    },
  );

  it("shows the server's error without suggesting the vault has no feeds", () => {
    panelMocks.feedsQuery.isError = true;
    panelMocks.feedsQuery.error = new Error("Cannot read feeds.toml");

    render(<FeedRiverPanel />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Cannot read feeds.toml",
    );
    expect(screen.queryByText(/no feed subscriptions/i)).toBeNull();
    expect(screen.getByRole("link", { name: "All sources" })).toBeVisible();
  });
});
