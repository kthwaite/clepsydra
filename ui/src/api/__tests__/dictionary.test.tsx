import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock("#/api/client", () => ({
  fetchClient: {
    GET: mocks.get,
    POST: mocks.post,
  },
}));

import {
  DictionaryNotInstalledError,
  fetchRandomWord,
  LookupNotFoundError,
  useDictionaryBrowse,
  useDictionaryEntry,
  useDictionarySearch,
  useDictionaryStatus,
  useInstallDictionary,
  useWordOfTheDay,
} from "#/api/dictionary";
import { queryKeys } from "#/api/keys";

function createHarness() {
  const client = new QueryClient();
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

const sampleEntry = {
  id: 1,
  headword: "Halcyon",
  normalized: "halcyon",
  sort_key: "halcyon",
  pronunciation: "Hal*cy*on",
  part_of_speech: "a.",
  lead_definition: "Calm; peaceful; undisturbed.",
  homographs: [],
  raw_text: "Calm; peaceful; undisturbed.",
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("dictionary API hooks", () => {
  it("polls status every 600ms while installing and invalidates dictionary queries on ready", async () => {
    vi.useFakeTimers();
    const { client, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    mocks.get
      .mockResolvedValueOnce({
        data: { state: "installing", needs_rebuild: false, progress_pct: 40 },
        response: new Response(null, { status: 200 }),
      })
      .mockResolvedValue({
        data: { state: "ready", needs_rebuild: false, word_count: 1000 },
        response: new Response(null, { status: 200 }),
      });

    const { result } = renderHook(() => useDictionaryStatus(), { wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.data?.state).toBe("installing");
    expect(invalidateSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(result.current.data?.state).toBe("ready");
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.dictionary.all,
    });

    const callsAtReady = mocks.get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(mocks.get.mock.calls.length).toBe(callsAtReady);
  });

  it("installs the dictionary and invalidates status", async () => {
    const { client, wrapper } = createHarness();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    mocks.post.mockResolvedValueOnce({
      data: { state: "installing", needs_rebuild: false },
      response: new Response(null, { status: 202 }),
    });

    const { result } = renderHook(() => useInstallDictionary(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(mocks.post).toHaveBeenCalledWith("/api/dictionary/install", {
      body: { force: false },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.dictionary.status,
    });
  });

  it("throws LookupNotFoundError with suggestions on 404", async () => {
    const { wrapper } = createHarness();
    mocks.get.mockResolvedValueOnce({
      error: {
        status: 404,
        error: "dictionary entry not found: halcyno",
        detail: {
          code: "entry_not_found",
          word: "halcyno",
          suggestions: ["halcyon", "halcyons"],
        },
      },
      response: new Response(null, { status: 404 }),
    });

    const { result } = renderHook(() => useDictionaryEntry("halcyno"), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(LookupNotFoundError);
    expect((result.current.error as LookupNotFoundError).suggestions).toEqual([
      "halcyon",
      "halcyons",
    ]);
  });

  it("throws DictionaryNotInstalledError without retrying on 503 for WOTD", async () => {
    const { wrapper } = createHarness();
    mocks.get.mockResolvedValue({
      error: {
        status: 503,
        error: "dictionary is not installed",
        detail: { code: "not_installed" },
      },
      response: new Response(null, { status: 503 }),
    });

    const { result } = renderHook(() => useWordOfTheDay("2026-12-02"), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(DictionaryNotInstalledError);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.get).toHaveBeenCalledWith(
      "/api/dictionary/wotd",
      expect.objectContaining({
        params: { query: { date: "2026-12-02" } },
      }),
    );
  });

  it("queries search, browse, and random word endpoints", async () => {
    const { wrapper } = createHarness();
    mocks.get
      .mockResolvedValueOnce({
        data: { items: [], total: 0, mode: "fulltext" },
        response: new Response(null, { status: 200 }),
      })
      .mockResolvedValueOnce({
        data: { letter: "H", letters: [], items: [], next_cursor: null },
        response: new Response(null, { status: 200 }),
      })
      .mockResolvedValueOnce({
        data: { band: "rare_gem", entry: sampleEntry },
        response: new Response(null, { status: 200 }),
      });

    const searchHook = renderHook(
      () => useDictionarySearch("peaceful", "fulltext", 10, true),
      { wrapper },
    );
    const browseHook = renderHook(
      () => useDictionaryBrowse("H", "hal", 25, true),
      { wrapper },
    );

    await waitFor(() => expect(searchHook.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(browseHook.result.current.isSuccess).toBe(true));

    expect(mocks.get).toHaveBeenCalledWith(
      "/api/dictionary/search",
      expect.objectContaining({
        params: {
          query: { q: "peaceful", mode: "fulltext", limit: 10, offset: 0 },
        },
      }),
    );
    expect(mocks.get).toHaveBeenCalledWith(
      "/api/dictionary/browse",
      expect.objectContaining({
        params: { query: { letter: "H", after: "hal", limit: 25 } },
      }),
    );

    const random = await fetchRandomWord();
    expect(random.entry.headword).toBe("Halcyon");
  });
});
