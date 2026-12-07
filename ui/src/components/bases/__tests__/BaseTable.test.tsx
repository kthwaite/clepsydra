import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as BasesApi from "#/api/bases";
import type { BaseDetailResponse, QueryOutput } from "#/api/bases";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    ...props
  }: {
    children: ReactNode;
    to: string;
    params: { slug: string };
  }) => (
    <a {...props} href={to.replace("$slug", params.slug)}>
      {children}
    </a>
  ),
}));

const mocks = vi.hoisted(() => ({
  createMember: vi.fn(),
  commit: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  updateBase: vi.fn(),
  refetchBase: vi.fn(),
  refetchView: vi.fn(),
  useBase: vi.fn(),
  useBaseView: vi.fn(),
  useBaseViewWindows: vi.fn(),
  viewState: {
    data: undefined as QueryOutput | undefined,
    error: null as unknown,
    isLoading: false,
    isFetching: false,
  },
}));

const definition: BaseDetailResponse = {
  slug: "reading",
  revision: "base-rev-1",
  name: "Reading Log",
  properties: [
    {
      key: "status",
      definition: {
        type: "select",
        options: ["queued", "reading"],
      },
    },
    { key: "rating", definition: { type: "number" } },
    { key: "optional_rating", definition: { type: "number" } },
    {
      key: "optional_status",
      definition: { type: "select", options: ["one", "two"] },
    },
  ],
  views: [
    {
      name: "Continues",
      layout: "table",
      group_by: "status",
      columns: ["title", "kind", "status", "rating"],
    },
    {
      name: "Shelf",
      layout: "table",
      columns: ["title", "status"],
    },
  ],
  diagnostics: [],
  member_creation: [
    {
      view: "continues",
      enabled: true,
      fields: [
        { field: "kind", membership: true, view: false, embed: false },
        { field: "status", membership: false, view: true, embed: false },
        { field: "project", membership: false, view: false, embed: false },
        { field: "tags", membership: false, view: false, embed: false },
        { field: "aliases", membership: false, view: false, embed: false },
        {
          field: "optional_rating",
          membership: false,
          view: false,
          embed: false,
        },
        {
          field: "optional_status",
          membership: false,
          view: false,
          embed: false,
        },
      ],
      blockers: [],
    },
    {
      view: "Shelf",
      enabled: true,
      fields: [],
      blockers: [],
    },
  ],
};

const shelves: BaseDetailResponse = {
  ...definition,
  slug: "shelves",
  properties: [
    {
      key: "stage",
      definition: {
        type: "status",
        options: ["queued", { value: "reading", group: "in_progress" }],
      },
    },
    ...(definition.properties ?? []),
  ],
  views: [
    {
      name: "By shelf",
      layout: "board",
      group_by: "stage",
      columns: ["title", "rating"],
      aggregates: [{ fn: "count" }],
    },
  ],
  member_creation: [
    { view: "By shelf", enabled: true, fields: [], blockers: [] },
  ],
};

vi.mock("#/api/bases", async (importOriginal) => {
  const actual = await importOriginal<typeof BasesApi>();
  return {
    ...actual,
    useBase: (slug: string) => {
      mocks.useBase(slug);
      return {
        data: slug === "shelves" ? shelves : definition,
        error: null,
        isLoading: false,
        refetch: mocks.refetchBase,
      };
    },
    useBaseView: (
      slug: string,
      view: string | undefined,
      overrides: BasesApi.ViewOverrides,
    ) => {
      mocks.useBaseView(slug, view, overrides);
      return { ...mocks.viewState, refetch: mocks.refetchView };
    },
    useBaseViewWindows: (config: unknown) => {
      mocks.useBaseViewWindows(config);
      return {
        data: undefined,
        error: null,
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
        total: undefined,
        loaded: 0,
        hasMore: false,
        isLoadingMore: false,
        cappedBy: undefined,
        loadMore: vi.fn(),
      };
    },
    useCreateBaseMember: () => ({
      mutateAsync: mocks.createMember,
      isPending: false,
    }),
    useUpdateBase: () => ({
      mutateAsync: mocks.updateBase,
      isPending: false,
    }),
    usePropertyCommit: () => mocks.commit,
  };
});

vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => vi.fn() }));
vi.mock("#/hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copied: false, copy: vi.fn() }),
}));
vi.mock("#/api/pages", () => ({
  useArchivePage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("#/api/client", () => ({ fetchClient: { GET: mocks.get } }));
vi.mock("#/lib/useProjects", () => ({ useProjects: () => ["clepsydra"] }));
vi.mock("#/components/bases/BaseCsvActions", () => ({
  BaseCsvActions: () => null,
}));

import { BaseTable } from "#/components/bases/BaseTable";

const existingRow = {
  id: "existing",
  path: "existing.md",
  title: "Always Coming Home",
  kind: "BOOK",
  columns: { status: "reading", rating: 8 },
};
const createdRow = {
  id: "created",
  path: "the-dispossessed.md",
  title: "The Dispossessed",
  kind: "BOOK",
  columns: { status: "reading", rating: 9 },
};

function groupedOutput(rows = [existingRow]): QueryOutput {
  return {
    shape: "grouped",
    groups: [{ key: "reading", total: rows.length, aggregates: [], rows }],
  };
}

async function fillMemberDraft(user: UserEvent) {
  const title = screen.getByRole("textbox", { name: "New member — Title" });
  await user.type(title, "The Dispossessed");
  await user.click(screen.getByRole("combobox", { name: "New member — Kind" }));
  await user.click(screen.getByRole("option", { name: "Book" }));
  await user.click(
    screen.getByRole("button", { name: "Edit New member — Status" }),
  );
  await user.click(
    screen.getByRole("button", {
      name: /—.*New member — Status/,
    }),
  );
  await user.click(screen.getByRole("option", { name: "reading" }));
  await user.click(
    screen.getByRole("button", { name: "Edit New member — Rating" }),
  );
  await user.type(
    screen.getByRole("spinbutton", { name: "New member — Rating" }),
    "9{Enter}",
  );
  return title;
}

// A view switch now writes to real `window.localStorage` (view-state.ts).
// Clear it before every test in this file so a switch in one test (e.g. the
// "Shelf" clicks below) can't leak a remembered view into an unrelated test.
beforeEach(() => {
  window.localStorage.clear();
});

describe("BaseTable standalone regression", () => {
  it("keeps the saved-view GET query, first-key sorting, and property commit path", async () => {
    const user = userEvent.setup();
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.useBase.mockReset();
    mocks.useBaseView.mockReset();
    mocks.commit.mockReset().mockResolvedValue(undefined);

    render(<BaseTable slug="reading" />);

    expect(mocks.useBase).toHaveBeenLastCalledWith("reading");
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Continues",
      {},
    );

    await user.click(screen.getByRole("columnheader", { name: /^rating/ }));
    await waitFor(() =>
      expect(mocks.useBaseView).toHaveBeenLastCalledWith(
        "reading",
        "Continues",
        { sort: "rating", dir: "asc" },
      ),
    );

    await user.click(screen.getByRole("button", { name: "8" }));
    const rating = screen.getByRole("spinbutton", { name: "Edit number" });
    await user.clear(rating);
    await user.type(rating, "10{Enter}");
    expect(mocks.commit).toHaveBeenCalledWith(
      expect.objectContaining({ id: "existing" }),
      "rating",
      10,
      undefined,
    );

    await user.click(screen.getByRole("button", { name: "Shelf" }));
    await waitFor(() =>
      expect(mocks.useBaseView).toHaveBeenLastCalledWith(
        "reading",
        "Shelf",
        {},
      ),
    );
  });
});

describe("BaseTable member creation", () => {
  it("opens the same draft from a final row beneath the listing", async () => {
    const user = userEvent.setup();
    render(<BaseTable slug="reading" />);

    const finalRow = await screen.findByRole("button", {
      name: "Add member to Reading Log",
    });
    await user.click(finalRow);

    expect(
      screen.getByRole("group", { name: "New base member" }),
    ).toBeInTheDocument();
    // The draft is open, so the entry points step aside until it resolves.
    expect(
      screen.queryByRole("button", { name: "Add member to Reading Log" }),
    ).toBeNull();
  });

  it("preserves a rejected draft, clears stale diagnostics on edit, then focuses the authoritative grouped row", async () => {
    const user = userEvent.setup();
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.createMember.mockReset();
    mocks.refetchView.mockReset();

    mocks.createMember
      .mockRejectedValueOnce({
        status: 422,
        error: "Candidate rejected",
        detail: {
          diagnostics: [
            {
              scope: "view",
              field: "rating",
              filter_path: "filter",
              message: "rating is not eligible",
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        id: "created",
        path: "the-dispossessed.md",
        title: "The Dispossessed",
        revision: "page-rev-1",
      });
    mocks.refetchView.mockImplementation(async () => {
      mocks.viewState.data = groupedOutput([createdRow, existingRow]);
      return { data: mocks.viewState.data };
    });

    render(<BaseTable slug="reading" />);
    await user.click(screen.getByRole("button", { name: "Add member" }));
    const title = await fillMemberDraft(user);
    await user.click(screen.getByRole("button", { name: "Save new member" }));

    expect(mocks.createMember).toHaveBeenCalledWith({
      params: { path: { slug: "reading" } },
      body: {
        base_revision: "base-rev-1",
        view: "Continues",
        title: "The Dispossessed",
        fields: {
          kind: "BOOK",
          status: "reading",
          rating: 9,
          tags: [],
          aliases: [],
        },
      },
    });
    expect(title).toHaveValue("The Dispossessed");
    expect(
      screen.getByRole("button", { name: "Edit New member — Rating" }),
    ).toHaveTextContent("9");
    expect(screen.getByRole("alert")).toHaveTextContent("Candidate rejected");

    await user.type(title, " ");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.keyboard("{Backspace}");
    await user.click(screen.getByRole("button", { name: "Save new member" }));

    expect(mocks.createMember).toHaveBeenLastCalledWith({
      params: { path: { slug: "reading" } },
      body: {
        base_revision: "base-rev-1",
        view: "Continues",
        title: "The Dispossessed",
        fields: {
          kind: "BOOK",
          status: "reading",
          rating: 9,
          tags: [],
          aliases: [],
        },
      },
    });
    expect(mocks.refetchView).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("textbox", { name: "New member — Title" }),
    ).not.toBeInTheDocument();

    const createdTitle = screen.getByRole("button", {
      name: "The Dispossessed",
    });
    expect(createdTitle.closest("section")).toHaveTextContent("reading");
    expect(createdTitle).toHaveFocus();
  });

  it("keeps the refreshed server placement authoritative when the created row is absent", async () => {
    const user = userEvent.setup();
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.createMember.mockReset();
    mocks.refetchView.mockReset();
    mocks.createMember.mockResolvedValue({
      id: "created",
      path: "the-dispossessed.md",
      title: "The Dispossessed",
      revision: "page-rev-1",
    });
    mocks.refetchView.mockResolvedValue({ data: mocks.viewState.data });

    render(<BaseTable slug="reading" />);
    await user.click(screen.getByRole("button", { name: "Add member" }));
    await fillMemberDraft(user);
    await user.click(screen.getByRole("button", { name: "Save new member" }));

    expect(
      screen.queryByRole("button", { name: "The Dispossessed" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "The member was created, but it is not included in the current view.",
    );
  });

  it("cancels the controlled draft and starts the next draft empty", async () => {
    const user = userEvent.setup();
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;

    render(<BaseTable slug="reading" />);
    const add = screen.getByRole("button", { name: "Add member" });
    await user.click(add);
    await user.type(
      screen.getByRole("textbox", { name: "New member — Title" }),
      "Discard me",
    );
    await user.click(screen.getByRole("button", { name: "Cancel new member" }));

    expect(
      screen.queryByRole("textbox", { name: "New member — Title" }),
    ).not.toBeInTheDocument();
    expect(add).toBeEnabled();

    await user.click(add);
    expect(
      screen.getByRole("textbox", { name: "New member — Title" }),
    ).toHaveValue("");
  });

  it("keeps Add disabled through refresh and resolves focus when the saved view omits title", async () => {
    const user = userEvent.setup();
    const savedView = definition.views?.[0];
    if (!savedView) throw new Error("Continues view fixture is required");
    const originalColumns = savedView.columns;
    savedView.columns = ["kind", "status", "rating"];
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.createMember.mockReset();
    mocks.refetchView.mockReset();
    mocks.createMember.mockResolvedValue({
      id: "created",
      path: "the-dispossessed.md",
      title: "The Dispossessed",
      revision: "page-rev-1",
    });
    let resolveRefresh: (() => void) | undefined;
    mocks.refetchView.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = () => {
            mocks.viewState.data = groupedOutput([createdRow, existingRow]);
            resolve({ data: mocks.viewState.data });
          };
        }),
    );

    render(<BaseTable slug="reading" />);
    await user.click(screen.getByRole("button", { name: "Add member" }));
    await fillMemberDraft(user);
    await user.click(screen.getByRole("button", { name: "Save new member" }));
    await waitFor(() => expect(mocks.refetchView).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Add member" })).toBeDisabled();

    resolveRefresh?.();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The member was created, but this view does not display its title.",
    );
    expect(screen.getByRole("button", { name: "Add member" })).toBeEnabled();
    savedView.columns = originalColumns;
  });

  it("refetches a revision conflict and resubmits the preserved draft with the refreshed revision", async () => {
    const user = userEvent.setup();
    definition.revision = "base-rev-1";
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.createMember.mockReset();
    mocks.refetchBase.mockReset();
    mocks.refetchView.mockReset();
    mocks.createMember
      .mockRejectedValueOnce({
        status: 409,
        error: "Base revision conflict",
        detail: { code: "base_revision_conflict" },
      })
      .mockResolvedValueOnce({
        id: "created",
        path: "the-dispossessed.md",
        title: "The Dispossessed",
        revision: "page-rev-1",
      });
    mocks.refetchBase.mockImplementation(async () => {
      definition.revision = "base-rev-2";
      return { data: definition };
    });
    mocks.refetchView.mockImplementation(async () => {
      mocks.viewState.data = groupedOutput([createdRow, existingRow]);
      return { data: mocks.viewState.data };
    });

    render(<BaseTable slug="reading" />);
    await user.click(screen.getByRole("button", { name: "Add member" }));
    const title = await fillMemberDraft(user);
    await user.click(screen.getByRole("button", { name: "Save new member" }));

    await waitFor(() => expect(mocks.refetchBase).toHaveBeenCalledTimes(1));
    expect(title).toHaveValue("The Dispossessed");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Base revision conflict",
    );

    await user.click(screen.getByRole("button", { name: "Save new member" }));
    await waitFor(() => expect(mocks.createMember).toHaveBeenCalledTimes(2));
    expect(mocks.createMember.mock.calls[1][0].body.base_revision).toBe(
      "base-rev-2",
    );
  });

  it("keeps the original operation busy and settles without stale focus after a view switch", async () => {
    const user = userEvent.setup();
    mocks.viewState.data = groupedOutput();
    mocks.viewState.error = null;
    mocks.viewState.isLoading = false;
    mocks.viewState.isFetching = false;
    mocks.createMember.mockReset();
    mocks.refetchView.mockReset();
    mocks.createMember.mockResolvedValue({
      id: "created",
      path: "the-dispossessed.md",
      title: "The Dispossessed",
      revision: "page-rev-1",
    });
    let resolveRefresh: (() => void) | undefined;
    mocks.refetchView.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = () => {
            mocks.viewState.data = groupedOutput([createdRow, existingRow]);
            resolve({ data: mocks.viewState.data });
          };
        }),
    );

    render(<BaseTable slug="reading" />);
    await user.click(screen.getByRole("button", { name: "Add member" }));
    await fillMemberDraft(user);
    await user.click(screen.getByRole("button", { name: "Save new member" }));
    await waitFor(() => expect(mocks.refetchView).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Shelf" }));
    const add = screen.getByRole("button", { name: "Add member" });
    expect(add).toBeDisabled();
    await user.click(add);
    expect(
      screen.queryByRole("textbox", { name: "New member — Title" }),
    ).not.toBeInTheDocument();

    resolveRefresh?.();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The member was created, but focus was skipped because the active view changed.",
    );
    const oldCreatedTitle = screen.getByRole("button", {
      name: "The Dispossessed",
    });
    expect(oldCreatedTitle).not.toHaveFocus();
    const readyAdd = screen.getByRole("button", { name: "Add member" });
    expect(readyAdd).toBeEnabled();

    await user.click(readyAdd);
    expect(
      screen.getByRole("textbox", { name: "New member — Title" }),
    ).toHaveFocus();
    expect(oldCreatedTitle).not.toHaveFocus();
  });
});

describe("BaseTable view restore", () => {
  const LAST_VIEW_KEY = "clepsydra.bases.lastView.reading";

  beforeEach(() => {
    window.localStorage.clear();
    mocks.useBaseView.mockClear();
  });

  it("opens the URL view, case-insensitively, over memory", () => {
    window.localStorage.setItem(LAST_VIEW_KEY, "Continues");
    const onScrubView = vi.fn();
    render(
      <BaseTable
        slug="reading"
        requestedView="shelf"
        onScrubView={onScrubView}
      />,
    );
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Shelf",
      expect.anything(),
    );
    expect(onScrubView).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LAST_VIEW_KEY)).toBe("Continues");
  });

  it("scrubs an unknown URL view and falls back to memory", async () => {
    window.localStorage.setItem(LAST_VIEW_KEY, "Shelf");
    const onScrubView = vi.fn();
    render(
      <BaseTable
        slug="reading"
        requestedView="bogus"
        onScrubView={onScrubView}
      />,
    );
    await waitFor(() => expect(onScrubView).toHaveBeenCalledTimes(1));
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Shelf",
      expect.anything(),
    );
  });

  it("restores the remembered view on a plain open and ignores a stale one", () => {
    window.localStorage.setItem(LAST_VIEW_KEY, "Shelf");
    const { unmount } = render(<BaseTable slug="reading" />);
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Shelf",
      expect.anything(),
    );
    unmount();
    window.localStorage.setItem(LAST_VIEW_KEY, "Gone");
    render(<BaseTable slug="reading" />);
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Continues",
      expect.anything(),
    );
  });

  it("remembers and reports an explicit switch", async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    render(<BaseTable slug="reading" onViewChange={onViewChange} />);
    await user.click(screen.getByRole("button", { name: "Shelf" }));
    expect(onViewChange).toHaveBeenCalledWith("Shelf");
    expect(window.localStorage.getItem(LAST_VIEW_KEY)).toBe("Shelf");
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Shelf",
      expect.anything(),
    );
  });

  it("lets a URL change back to an earlier view win over the session's choice", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <BaseTable slug="reading" requestedView="Continues" />,
    );
    await user.click(screen.getByRole("button", { name: "Shelf" }));
    expect(mocks.useBaseView).toHaveBeenLastCalledWith(
      "reading",
      "Shelf",
      expect.anything(),
    );
    rerender(<BaseTable slug="reading" requestedView="Shelf" />);
    rerender(<BaseTable slug="reading" requestedView="Continues" />);
    await waitFor(() =>
      expect(mocks.useBaseView).toHaveBeenLastCalledWith(
        "reading",
        "Continues",
        expect.anything(),
      ),
    );
  });
});

describe("Base board", () => {
  function showBoard() {
    mocks.viewState.data = {
      shape: "grouped",
      groups: [
        { key: "reading", rows: [existingRow], total: 9, aggregates: [9] },
      ],
    };
    mocks.viewState.error = null;
    return render(<BaseTable slug="shelves" />);
  }

  it("keeps empty shelves in option order, collapses a shelf, and prefills its member even when grouping is not a card field", async () => {
    const user = userEvent.setup();
    showBoard();
    const board = screen.getByRole("region", { name: "Board columns" });
    expect(
      within(board)
        .getAllByRole("region")
        .map((region) => region.getAttribute("aria-label")),
    ).toEqual(["queued", "reading", "Unset"]);
    const reading = within(board).getByRole("region", { name: "reading" });
    expect(within(reading).getByText("count 9")).toBeVisible();
    await user.click(within(reading).getByRole("button", { name: "reading" }));
    expect(within(reading).queryByRole("article")).toBeNull();
    await user.click(
      within(board).getByRole("button", { name: "Add member to queued" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "New member — Title" }),
      "Bearing Notes",
    );
    mocks.createMember.mockRejectedValueOnce(
      new Error("Test rejected creation"),
    );
    await user.click(screen.getByRole("button", { name: "Save new member" }));
    expect(mocks.createMember).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          title: "Bearing Notes",
          fields: { stage: "queued" },
        }),
      }),
    );
  });

  it.each(["drag", "keyboard"])(
    "moves via %s before the guarded write completes, then restores the card on conflict",
    async (method) => {
      const user = userEvent.setup();
      showBoard();
      const source = screen.getByRole("region", { name: "reading" });
      const target = screen.getByRole("region", { name: "Unset" });
      const card = within(source).getByRole("article");
      mocks.get.mockResolvedValueOnce({
        data: {
          revision: "page-r2",
          properties: [{ key: "stage", value: "reading", patchable: true }],
        },
      });
      let reject!: (reason: unknown) => void;
      mocks.commit.mockImplementationOnce(
        () =>
          new Promise((_, r) => {
            reject = r;
          }),
      );
      if (method === "drag") {
        const dataTransfer = { setData: vi.fn() };
        fireEvent.dragStart(card, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });
      } else {
        await user.selectOptions(within(card).getByRole("combobox"), "null");
      }
      expect(
        within(target).getByRole("article", { name: existingRow.title }),
      ).toBeVisible();
      await waitFor(() =>
        expect(mocks.commit).toHaveBeenCalledWith(
          existingRow,
          "stage",
          null,
          "status",
          "page-r2",
          { quiet: true },
        ),
      );
      await act(async () => reject({ status: 409, error: "Stale revision" }));
      expect(screen.getByRole("alert")).toHaveTextContent("changed elsewhere");
      expect(
        within(source).getByRole("article", { name: existingRow.title }),
      ).toBeVisible();
      expect(within(target).queryByRole("article")).toBeNull();
    },
  );

  it("does not write over an earlier move discovered by the property read", async () => {
    const user = userEvent.setup();
    showBoard();
    mocks.commit.mockClear();
    mocks.get.mockResolvedValueOnce({
      data: {
        revision: "new",
        properties: [{ key: "stage", value: "queued", patchable: true }],
      },
    });
    await user.selectOptions(
      screen.getByRole("combobox", {
        name: `Move ${existingRow.title} to group`,
      }),
      "null",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "group was not changed",
    );
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it("adds an option without dropping the existing schema or changing member pages", async () => {
    const user = userEvent.setup();
    showBoard();
    await user.type(
      screen.getByRole("textbox", { name: "New group" }),
      "finished",
    );
    await user.click(screen.getByRole("button", { name: "Add group" }));
    expect(mocks.updateBase).toHaveBeenCalledWith({
      params: { path: { slug: "shelves" } },
      body: expect.objectContaining({
        expected_revision: "base-rev-1",
        definition: expect.objectContaining({
          properties: [
            {
              key: "stage",
              definition: {
                type: "status",
                options: [
                  "queued",
                  { value: "reading", group: "in_progress" },
                  { value: "finished", group: "todo" },
                ],
              },
            },
            ...(definition.properties ?? []),
          ],
        }),
      }),
    });
  });
});
