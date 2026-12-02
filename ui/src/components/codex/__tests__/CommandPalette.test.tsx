import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const {
  featureFlagsState,
  navigateMock,
  openTabMock,
  searchRefetchMock,
  useSearchMock,
  useTagsMock,
  useDictionaryStatusMock,
  useDictionarySearchMock,
  workspaceStateMock,
  layout,
} = vi.hoisted(() => {
  const searchRefetchMock = vi.fn();
  return {
    layout: { mobile: false },
    featureFlagsState: { academic: true, feeds: true },
    navigateMock: vi.fn(),
    openTabMock: vi.fn(),
    searchRefetchMock,
    useSearchMock: vi.fn((_query: string, _limit?: number) => ({
      data: [] as unknown[] | undefined,
      isFetching: false,
      isError: false,
      error: null as unknown,
      refetch: searchRefetchMock,
    })),
    useTagsMock: vi.fn(() => ({ data: [] })),
    useDictionaryStatusMock: vi.fn(() => ({
      data: {
        state: "ready" as "not_installed" | "installing" | "ready" | "error",
        needs_rebuild: false,
      },
    })),
    useDictionarySearchMock: vi.fn(
      (_q: string, _mode?: string, _limit?: number, _enabled?: boolean) => ({
        data: {
          items: [] as Array<{
            id: number;
            headword: string;
            normalized: string;
            part_of_speech?: string | null;
            lead_definition: string;
            sort_key: string;
          }>,
          mode: "headword" as const,
          total: 0,
        },
        isFetching: false,
        isError: false,
        error: null as unknown,
      }),
    ),
    workspaceStateMock: {
      tabs: [] as Array<{
        id: string;
        type: string;
        path: string;
        label: string;
        quireId?: string;
      }>,
      quires: {} as Record<
        string,
        {
          id: string;
          name: string;
          color: string;
          collapsed: boolean;
        }
      >,
      activeTabId: null as string | null,
      createQuire: vi.fn(),
      addTabsToQuire: vi.fn(),
      removeTabFromQuire: vi.fn(),
    },
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));
vi.mock("#/api/journal", () => ({
  useJournalToday: () => ({ data: null, refetch: vi.fn() }),
}));
vi.mock("#/api/aiJournal", () => ({
  useAiJournalToday: () => ({ data: null, refetch: vi.fn() }),
}));
vi.mock("#/api/index", () => ({
  useSearch: useSearchMock,
  useTags: useTagsMock,
}));
vi.mock("#/api/dictionary", () => ({
  useDictionaryStatus: useDictionaryStatusMock,
  useDictionarySearch: useDictionarySearchMock,
}));
vi.mock("#/components/FeatureFlagsProvider", () => ({
  useFeatureFlags: () => featureFlagsState,
}));
vi.mock("#/components/ThemeProvider", () => ({
  useTheme: () => ({
    toggle: vi.fn(),
  }),
}));
vi.mock("#/hooks/useOpenTab", () => ({
  useOpenTab: () => openTabMock,
}));
vi.mock("#/hooks/useFolioHistoryNavigation", () => ({
  useActivateTabWithFolioHistory: () => vi.fn(),
  useLeaveFolioWorkspace: () => (proceed: () => void) => proceed(),
}));
vi.mock("#/hooks/useMobileLayout", () => ({
  useMobileLayout: () => layout.mobile,
}));
vi.mock("#/components/codex/MobileGoTo", () => ({
  MobileGoTo: ({ onGo }: { onGo: () => void }) => (
    <section>
      <h2>Go to</h2>
      <button type="button" onClick={onGo}>
        Gazetteer
      </button>
    </section>
  ),
}));
vi.mock("#/store/workspace", () => {
  const useWorkspaceStore = Object.assign(
    (selector: (state: unknown) => unknown) => selector(workspaceStateMock),
    { getState: () => workspaceStateMock },
  );
  const selectActiveTab = (state: typeof workspaceStateMock) =>
    state.tabs.find((t) => t.id === state.activeTabId);
  return { useWorkspaceStore, selectActiveTab };
});

import { CommandPalette } from "#/components/codex/CommandPalette";
import { STATIC_COMMANDS } from "#/components/codex/commandRegistry";
import { todayAiJournalPath, todayJournalPath } from "#/lib/journal";
import { useUiStore } from "#/store/ui";

describe("CommandPalette keyboard navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.mobile = false;
    featureFlagsState.academic = true;
    featureFlagsState.feeds = true;
    workspaceStateMock.tabs = [];
    workspaceStateMock.quires = {};
    workspaceStateMock.activeTabId = null;
    useUiStore.setState({ isSearchOpen: true, dictionaryDialog: null });
    useSearchMock.mockReturnValue({
      data: [],
      isFetching: false,
      isError: false,
      error: null,
      refetch: searchRefetchMock,
    });
    useDictionaryStatusMock.mockReturnValue({
      data: {
        state: "ready",
        needs_rebuild: false,
      },
    });
    useDictionarySearchMock.mockReturnValue({
      data: { items: [], mode: "headword", total: 0 },
      isFetching: false,
      isError: false,
      error: null,
    });
  });

  it("moves down and dispatches the selected command with Enter", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.click(screen.getByRole("textbox"));
    await user.keyboard("{ArrowDown}{Enter}");

    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      todayJournalPath(),
      expect.any(String),
    );
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("closes on Escape without dispatching a command", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.click(screen.getByRole("textbox"));
    await user.keyboard("{Escape}");

    expect(navigateMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("offers no diegetic chrome command", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await user.type(screen.getByRole("textbox"), "chrome");
    expect(screen.queryByText("Toggle diegetic chrome")).toBeNull();
  });

  it("lists Today's journal and not Open Diurnal", () => {
    render(<CommandPalette />);

    expect(screen.getByText("Today's journal")).toBeInTheDocument();
    expect(screen.queryByText("Open Diurnal")).not.toBeInTheDocument();
  });

  it("lists Today's AI journal and opens a tab when run", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    expect(screen.getByText("Today's AI journal")).toBeInTheDocument();

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Today's AI journal{Enter}");

    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      todayAiJournalPath(),
      expect.any(String),
    );
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("resets the selected command as soon as typing changes the query", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox");

    await user.click(input);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await user.type(input, "today");
    await user.keyboard("{Enter}");

    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      todayJournalPath(),
      expect.any(String),
    );
  });

  it("does not subscribe to search or tags while closed", () => {
    useUiStore.setState({ isSearchOpen: false });

    render(<CommandPalette />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useSearchMock).not.toHaveBeenCalled();
    expect(useTagsMock).not.toHaveBeenCalled();
  });

  it("guides structured search from the command-query placeholder", () => {
    render(<CommandPalette />);

    expect(
      screen.getByRole("textbox", { name: "Command query" }),
    ).toHaveAttribute(
      "placeholder",
      "Search pages · kind:recipe (tag:beer | tag:wine)",
    );
  });

  it("forwards the raw structured query after debounce", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(
      screen.getByRole("textbox", { name: "Command query" }),
      "kind:recipe",
    );

    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("kind:recipe", 12),
    );
  });

  it("resets selection in the same commit as a query change", () => {
    const commits: string[] = [];
    render(
      <Profiler id="palette" onRender={() => commits.push("commit")}>
        <CommandPalette />
      </Profiler>,
    );
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    commits.length = 0;

    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    flushSync(() => {
      setValue?.call(input, "open");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(commits).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Open Atrium/ })).toHaveClass(
      "bg-accent-tint",
    );
  });

  it("opens the Bases index with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Open Bases{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({ to: "/bases" });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("opens guided Base creation with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Create Base{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/bases",
      search: { create: true },
    });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("opens book import with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Add book by ISBN{Enter}");

    expect(useUiStore.getState().isSearchOpen).toBe(false);
    expect(useUiStore.getState().isBookImportOpen).toBe(true);
  });

  it("opens Reference Repairs with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Open Reference Repairs{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({ to: "/repairs" });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("opens the Rubbish Bin with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Open Rubbish Bin{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({ to: "/rubbish" });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("opens the Calendar with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Open Calendar{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({ to: "/calendar" });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("opens the Academic library with the keyboard", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const query = screen.getByRole("textbox", { name: "Command query" });
    await user.type(query, "Open Academic Library{Enter}");

    expect(navigateMock).toHaveBeenCalledWith({ to: "/academic" });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });
  it("omits Academic commands when Academic is disabled", async () => {
    featureFlagsState.academic = false;
    render(<CommandPalette />);
    const query = screen.getByRole("textbox", { name: "Command query" });

    await userEvent.setup().type(query, "Academic");
    expect(screen.queryByText("Open Academic Library")).not.toBeInTheDocument();

    await userEvent.setup().clear(query);
    await userEvent.setup().type(query, "Add book");
    expect(screen.queryByText("Add book by ISBN")).not.toBeInTheDocument();
  });

  it("announces while the current query is waiting for search", async () => {
    useSearchMock.mockImplementation((query: string) => ({
      data: undefined,
      isFetching: query === "clep",
      isError: false,
      error: null,
      refetch: searchRefetchMock,
    }));
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    fireEvent.change(input, { target: { value: "clep" } });

    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("clep", 12),
    );
    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
  });

  it("shows a current syntax error without offering a retry", async () => {
    useSearchMock.mockImplementation((query: string) => ({
      data: undefined,
      isFetching: false,
      isError: query === "knd:recipe",
      error:
        query === "knd:recipe"
          ? {
              status: 400,
              error: "unknown search field 'knd' at column 1",
              detail: {
                code: "invalid_search_query",
                span: { start: 0, end: 3 },
                kind: "unknown_field",
              },
            }
          : null,
      refetch: searchRefetchMock,
    }));
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "knd:recipe");
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("knd:recipe", 12),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "unknown search field 'knd' at column 1",
    );
    expect(
      screen.queryByRole("button", { name: "Retry search" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a stale syntax error out of the current loading and results", async () => {
    useSearchMock.mockImplementation((query: string) => ({
      data:
        query === "cleps"
          ? [
              {
                page_id: "current",
                path: "notes/current.md",
                title: "Current result",
                snippet: "",
                rank: -1,
              },
            ]
          : undefined,
      isFetching: false,
      isError: query === "clep",
      error:
        query === "clep"
          ? {
              status: 400,
              error: "unknown search field 'clep' at column 1",
              detail: {
                code: "invalid_search_query",
                span: { start: 0, end: 4 },
                kind: "unknown_field",
              },
            }
          : null,
      refetch: searchRefetchMock,
    }));
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "clep");
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("clep", 12),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "unknown search field 'clep' at column 1",
    );

    fireEvent.change(input, { target: { value: "cleps" } });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("cleps", 12),
    );
    expect(await screen.findByText("Current result")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers an accessible retry for a failed vault search", async () => {
    useSearchMock.mockImplementation((query: string) => ({
      data: undefined,
      isFetching: false,
      isError: query === "clep",
      error: query === "clep" ? new Error("Search failed") : null,
      refetch: searchRefetchMock,
    }));
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.type(
      screen.getByRole("textbox", { name: "Command query" }),
      "clep",
    );
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("clep", 12),
    );
    await user.click(
      screen.getByRole("button", { name: /retry (vault )?search/i }),
    );

    expect(searchRefetchMock).toHaveBeenCalledOnce();
  });

  it("keeps a newer keyed result visible when an older query resolves last", async () => {
    type SearchState = {
      data: unknown[] | undefined;
      isFetching: boolean;
      isError: boolean;
      error: Error | null;
      refetch: typeof searchRefetchMock;
    };
    const alpha = deferred<unknown[]>();
    const beta = deferred<unknown[]>();
    const listeners = new Set<() => void>();
    const states = new Map<string, SearchState>();
    let revision = 0;
    const publish = (query: string, pending: Promise<unknown[]>) => {
      states.set(query, {
        data: undefined,
        isFetching: true,
        isError: false,
        error: null,
        refetch: searchRefetchMock,
      });
      void pending.then((data) => {
        states.set(query, {
          data,
          isFetching: false,
          isError: false,
          error: null,
          refetch: searchRefetchMock,
        });
        revision += 1;
        listeners.forEach((listener) => {
          listener();
        });
      });
    };
    publish("alpha", alpha.promise);
    publish("beta", beta.promise);

    function useDeferredSearch(query: string): SearchState {
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => revision,
        () => revision,
      );
      return (
        states.get(query) ?? {
          data: [],
          isFetching: false,
          isError: false,
          error: null,
          refetch: searchRefetchMock,
        }
      );
    }
    useSearchMock.mockImplementation(useDeferredSearch);
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "alpha");
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("alpha", 12),
    );
    fireEvent.change(input, { target: { value: "beta" } });
    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
    await waitFor(() =>
      expect(useSearchMock).toHaveBeenLastCalledWith("beta", 12),
    );

    await act(async () => {
      beta.resolve([
        {
          page_id: "beta",
          path: "notes/beta.md",
          title: "Beta current",
          snippet: "current result",
          rank: -1,
        },
      ]);
      await beta.promise;
    });
    expect(await screen.findByText("Beta current")).toBeInTheDocument();

    await act(async () => {
      alpha.resolve([
        {
          page_id: "alpha",
          path: "notes/alpha.md",
          title: "Beta stale from alpha",
          snippet: "stale result",
          rank: -1,
        },
      ]);
      await alpha.promise;
    });
    expect(screen.queryByText("Beta stale from alpha")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      "notes/beta.md",
      "Beta current",
    );
    expect(openTabMock).not.toHaveBeenCalledWith(
      "page",
      "notes/alpha.md",
      "Beta stale from alpha",
    );
  });

  it("exposes every static command descriptor through the palette", () => {
    render(<CommandPalette />);
    const query = screen.getByRole("textbox", { name: "Command query" });

    for (const command of STATIC_COMMANDS) {
      fireEvent.change(query, { target: { value: command.title } });
      expect(screen.getByText(command.title)).toBeInTheDocument();
    }
  });

  it("scrolls the active row into view as the selection moves", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    const user = userEvent.setup();
    render(<CommandPalette />);
    await user.click(screen.getByRole("textbox", { name: "Command query" }));
    scrollIntoView.mockClear();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    const active = document.querySelector("[data-active]");
    expect(active).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(active);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
  });
});

describe("CommandPalette pointer highlight", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.mobile = false;
    featureFlagsState.academic = true;
    featureFlagsState.feeds = true;
    workspaceStateMock.tabs = [];
    workspaceStateMock.quires = {};
    workspaceStateMock.activeTabId = null;
    useUiStore.setState({ isSearchOpen: true, dictionaryDialog: null });
    useSearchMock.mockReturnValue({
      data: [],
      isFetching: false,
      isError: false,
      error: null,
      refetch: searchRefetchMock,
    });
    useDictionaryStatusMock.mockReturnValue({
      data: {
        state: "ready",
        needs_rebuild: false,
      },
    });
    useDictionarySearchMock.mockReturnValue({
      data: { items: [], mode: "headword", total: 0 },
      isFetching: false,
      isError: false,
      error: null,
    });
  });

  // The modal overlay adds hidden "Dismiss" buttons; only the result rows count.
  const rows = () =>
    screen.getAllByRole("button", { name: (name) => name !== "Dismiss" });
  const activeRow = () => rows().find((row) => row.hasAttribute("data-active"));

  it("ignores a mousemove that repeats the last pointer position after the query changes", () => {
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    fireEvent.mouseMove(rows()[2], { clientX: 10, clientY: 10 });
    expect(activeRow()).toBe(rows()[2]);

    fireEvent.change(input, { target: { value: "re" } });
    expect(activeRow()).toBe(rows()[0]);

    fireEvent.mouseMove(rows()[1], { clientX: 10, clientY: 10 });
    expect(activeRow()).toBe(rows()[0]);

    fireEvent.mouseMove(rows()[1], { clientX: 10, clientY: 24 });
    expect(activeRow()).toBe(rows()[1]);
  });

  it("highlights the best-ranked command first after typing", () => {
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    fireEvent.change(input, { target: { value: "re" } });

    const [first, second] = rows();
    expect(first).toHaveTextContent("Re-run boot sequence");
    expect(second).toHaveTextContent("Open Reference Repairs");
    expect(activeRow()).toBe(first);
  });

  it("has no Vessel prompt and a 21px query input", () => {
    render(<CommandPalette />);
    expect(screen.queryByText("CLP>")).toBeNull();
    expect(screen.queryByText("CHANNEL")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Command query" })).toHaveClass(
      "text-[21px]",
    );
  });

  it("groups results under one italic eyebrow per kind", () => {
    render(<CommandPalette />);
    const eyebrows = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(eyebrows).toContain("Commands");
    expect(new Set(eyebrows).size).toBe(eyebrows.length);
    expect(screen.getByRole("heading", { name: "Commands" })).toHaveClass(
      "font-serif",
      "italic",
    );
  });

  it("shows a shortcut hint, never a raw command id", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await user.type(
      screen.getByRole("textbox", { name: "Command query" }),
      "boot sequence",
    );
    const row = screen.getByRole("button", { name: /Re-run boot sequence/ });
    expect(row.textContent).not.toContain("sys.boot");
  });

  it("uses sentence-case footer hints and a result count", () => {
    render(<CommandPalette />);
    expect(screen.getByText("↑↓ move")).toBeInTheDocument();
    expect(screen.getByText(/^\d+ results?$/)).toBeInTheDocument();
    expect(screen.queryByText(/HITS/)).toBeNull();
  });
});

describe("CommandPalette on mobile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.mobile = true;
    useUiStore.setState({ isSearchOpen: true });
  });

  it("shows a pill search with Cancel and the Go to block, without key hints", async () => {
    render(<CommandPalette />);
    expect(
      screen.getByRole("textbox", { name: "Command query" }),
    ).toHaveAttribute("placeholder", "Search pages, tasks and screens");
    expect(screen.getByRole("heading", { name: "Go to" })).toBeVisible();
    expect(screen.queryByText("esc close")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("lets Enter on a Go to chip act on the chip, not the highlighted result", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    // The palette focuses its query field after opening; wait for that.
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Command query" }),
      ).toHaveFocus(),
    );
    screen.getByRole("button", { name: "Gazetteer" }).focus();
    await user.keyboard("{Enter}");
    // The first highlighted command is "Open Atrium" (navigate to /).
    expect(navigateMock).not.toHaveBeenCalled();
    expect(openTabMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("closes after a Go to chip", async () => {
    render(<CommandPalette />);
    await userEvent.click(screen.getByRole("button", { name: "Gazetteer" }));
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("keeps the desktop layout off mobile", () => {
    layout.mobile = false;
    render(<CommandPalette />);
    expect(screen.getByText("esc close")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Cancel" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Go to" }),
    ).not.toBeInTheDocument();
  });
});

describe("CommandPalette dictionary integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layout.mobile = false;
    featureFlagsState.academic = true;
    featureFlagsState.feeds = true;
    workspaceStateMock.tabs = [];
    workspaceStateMock.quires = {};
    workspaceStateMock.activeTabId = null;
    useUiStore.setState({ isSearchOpen: true, dictionaryDialog: null });
    useSearchMock.mockReturnValue({
      data: [],
      isFetching: false,
      isError: false,
      error: null,
      refetch: searchRefetchMock,
    });
    useDictionaryStatusMock.mockReturnValue({
      data: {
        state: "ready",
        needs_rebuild: false,
      },
    });
    useDictionarySearchMock.mockReturnValue({
      data: { items: [], mode: "headword", total: 0 },
      isFetching: false,
      isError: false,
      error: null,
    });
  });

  it("surfaces Open Dictionary under Commands and opens the dictionary on selection", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    const input = screen.getByRole("textbox", { name: "Command query" });
    await user.type(input, "dictionary");

    const row = screen.getByRole("button", { name: /Open Dictionary/ });
    expect(row).toBeInTheDocument();
    await user.click(row);

    expect(useUiStore.getState().dictionaryDialog).toEqual({});
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it.each(["dict:halcyon", "define halcyon"])(
    "looks up %s in Dictionary mode without firing vault search",
    async (queryText) => {
      useDictionarySearchMock.mockImplementation(
        (q: string, _mode, _limit, enabled) => ({
          data:
            enabled && q === "halcyon"
              ? {
                  items: [
                    {
                      id: 42,
                      headword: "Halcyon",
                      normalized: "halcyon",
                      part_of_speech: "a.",
                      lead_definition:
                        "Pertaining to the kingfisher; calm, peaceful, and undisturbed.",
                      sort_key: "halcyon",
                    },
                  ],
                  mode: "headword",
                  total: 1,
                }
              : { items: [], mode: "headword", total: 0 },
          isFetching: false,
          isError: false,
          error: null,
        }),
      );

      const user = userEvent.setup();
      render(<CommandPalette />);
      const input = screen.getByRole("textbox", { name: "Command query" });

      await user.type(input, queryText);

      await waitFor(() =>
        expect(useDictionarySearchMock).toHaveBeenLastCalledWith(
          "halcyon",
          "headword",
          10,
          true,
        ),
      );

      // Vault search must never receive a non-empty query in dictionary mode.
      for (const call of useSearchMock.mock.calls) {
        expect(call[0]).toBe("");
      }

      expect(
        screen.getByRole("heading", { name: "Dictionary" }),
      ).toBeInTheDocument();
      const headwordSpan = screen.getByText("Halcyon");
      expect(headwordSpan).toHaveClass("font-serif", "text-[20px]");
      expect(screen.getByText("a.")).toBeInTheDocument();
      expect(
        screen.getByText(
          "Pertaining to the kingfisher; calm, peaceful, and undisturbed.",
        ),
      ).toBeInTheDocument();

      await user.keyboard("{Enter}");

      expect(useUiStore.getState().dictionaryDialog).toEqual({
        word: "Halcyon",
      });
      expect(useUiStore.getState().isSearchOpen).toBe(false);
    },
  );

  it("keeps a selectable fallback lookup row while fetching or when 0 results return", async () => {
    useDictionarySearchMock.mockReturnValue({
      data: { items: [], mode: "headword", total: 0 },
      isFetching: true,
      isError: false,
      error: null,
    });

    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    fireEvent.change(input, { target: { value: "dict:apricity" } });
    const fallbackBtn = screen.getByRole("button", {
      name: /Look up “apricity” in Dictionary/,
    });
    expect(fallbackBtn).toBeInTheDocument();
    const fallbackTitle = screen.getByText("Look up “apricity” in Dictionary");
    expect(fallbackTitle).toHaveClass("text-[15.5px]");
    expect(fallbackTitle).not.toHaveClass("font-serif", "text-[20px]");

    await user.click(input);
    await user.keyboard("{Enter}");

    expect(useUiStore.getState().dictionaryDialog).toEqual({
      word: "apricity",
    });
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("does not flash stale results from an earlier word during the 150ms debounce", async () => {
    useDictionarySearchMock.mockImplementation(
      (q: string, _mode, _limit, enabled) => ({
        data:
          enabled && q === "halcyon"
            ? {
                items: [
                  {
                    id: 42,
                    headword: "Halcyon",
                    normalized: "halcyon",
                    part_of_speech: "a.",
                    lead_definition: "Calm and peaceful.",
                    sort_key: "halcyon",
                  },
                ],
                mode: "headword",
                total: 1,
              }
            : { items: [], mode: "headword", total: 0 },
        isFetching: false,
        isError: false,
        error: null,
      }),
    );

    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "dict:halcyon");
    expect(await screen.findByText("Halcyon")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "dict:apricity" } });
    expect(screen.queryByText("Halcyon")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Look up “apricity” in Dictionary/ }),
    ).toBeInTheDocument();
  });

  it("renders an install row when dictionary status is not_installed", async () => {
    useDictionaryStatusMock.mockReturnValue({
      data: {
        state: "not_installed",
        needs_rebuild: false,
      },
    });

    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "dict:halcyon");

    const installRow = screen.getByRole("button", {
      name: /Install Webster's 1913 dictionary…/,
    });
    expect(installRow).toBeInTheDocument();
    const installTitle = screen.getByText("Install Webster's 1913 dictionary…");
    expect(installTitle).toHaveClass("text-[15.5px]");
    expect(installTitle).not.toHaveClass("font-serif", "text-[20px]");
    await user.click(installRow);

    expect(useUiStore.getState().dictionaryDialog).toEqual({});
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("renders an installing status row when dictionary status is installing", async () => {
    useDictionaryStatusMock.mockReturnValue({
      data: {
        state: "installing",
        needs_rebuild: false,
      },
    });

    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "dict:halcyon");

    const row = screen.getByRole("button", {
      name: /Installing Webster's 1913 dictionary…/,
    });
    expect(row).toBeInTheDocument();
    const installingTitle = screen.getByText(
      "Installing Webster's 1913 dictionary…",
    );
    expect(installingTitle).toHaveClass("text-[15.5px]");
    expect(installingTitle).not.toHaveClass("font-serif", "text-[20px]");
    await user.click(row);

    expect(useUiStore.getState().dictionaryDialog).toEqual({});
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });

  it("renders a browse hint when dict: has an empty term and opens Dictionary on Enter", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Command query" });

    await user.type(input, "dict:");
    const browseTitle = screen.getByText(
      "Type a word to look up in Webster's 1913 (or press Enter to browse)",
    );
    expect(browseTitle).toHaveClass("text-[15.5px]");
    expect(browseTitle).not.toHaveClass("font-serif", "text-[20px]");
    await user.keyboard("{Enter}");

    expect(useUiStore.getState().dictionaryDialog).toEqual({});
    expect(useUiStore.getState().isSearchOpen).toBe(false);
  });
});
