import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ForwardedRef } from "react";
import {
  createEditor,
  type Descendant,
  type Editor,
  Element as SlateElement,
} from "slate";
import { Editable, Slate, withReact } from "slate-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseFilter } from "#/api/bases";
import type { BaseTableViewProps } from "#/components/bases/BaseTableView";
import type {
  BaseTableModel,
  BaseTableQuery,
  BaseTableReadyModel,
} from "#/components/bases/base-table-model";
import type { BaseTableControllerOptions } from "#/components/bases/useBaseTableController";
import { EMPTY_OVERRIDES } from "#/components/bases/view-overrides";
import {
  BaseEmbedEditingProvider,
  useBaseEmbedEditingController,
} from "#/editor/baseEmbedEditing";
import { renderElement } from "#/editor/elements/renderElement";
import { withSchema } from "#/editor/schema/withSchema";
import type { BaseEmbedElement } from "#/editor/types";

const adapterState = vi.hoisted(() => ({
  options: null as BaseTableControllerOptions | null,
  tableProps: null as BaseTableViewProps | null,
  model: null as BaseTableModel | null,
}));

const inspectorMode = vi.hoisted(() => ({ real: false }));

// Most tests render the embed alone; the docked-inspector tests opt into the
// real panel with its Base registry hooks stubbed.
vi.mock("#/components/bases/BaseEmbedInspector", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("#/components/bases/BaseEmbedInspector")
    >();
  return {
    BaseEmbedInspector: (
      props: Parameters<typeof actual.BaseEmbedInspector>[0],
    ) => (inspectorMode.real ? <actual.BaseEmbedInspector {...props} /> : null),
  };
});

vi.mock("#/api/bases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("#/api/bases")>();
  const summaries = [
    {
      slug: "reading",
      name: "Reading Log",
      diagnostic_count: 0,
      views: ["All", "Unread"],
    },
    { slug: "tasks", name: "Tasks", diagnostic_count: 0, views: ["Open"] },
  ];
  const settled = { isPending: false, isFetching: false, error: null };
  return {
    ...actual,
    useBases: () => ({
      ...settled,
      data: { bases: summaries, diagnostics: [] },
    }),
    useBaseTemplates: () => ({ ...settled, data: { templates: [] } }),
    useBase: (slug: string) => ({
      ...settled,
      data: {
        slug,
        name: slug,
        properties: [
          { key: "rating", definition: { type: "number" } },
          { key: "archived", definition: { type: "bool" } },
          { key: "title", definition: { type: "text" } },
        ],
        views: (slug === "tasks" ? ["Open"] : ["All", "Unread"]).map(
          (name) => ({ name, layout: "table", columns: ["title"], sort: [] }),
        ),
        diagnostics: [],
        member_creation: [],
        revision: `${slug}-r1`,
      },
    }),
  };
});

vi.mock("#/components/bases/useBaseTableController", () => ({
  useBaseTableController: (options: BaseTableControllerOptions) => {
    adapterState.options = options;
    const model = adapterState.model;
    if (!model) throw new Error("Controller model not installed");
    if (model.status !== "ready") return model;
    return {
      ...model,
      query: {
        ...model.query,
        onViewChange: (name: string) => {
          options.onSortChange(undefined);
          options.onViewChange(name);
        },
        onSortChange: options.onSortChange,
      },
    };
  },
}));

vi.mock("#/components/bases/BaseTableView", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("#/components/bases/BaseTableView")>();
  return {
    BaseTableView: React.forwardRef(function MockBaseTableView(
      props: BaseTableViewProps,
      ref: ForwardedRef<{ focusEntry(): boolean }>,
    ) {
      adapterState.tableProps = props;
      React.useImperativeHandle(ref, () => ({ focusEntry: () => false }));
      const { model } = props;
      // Use the real renderer for layout dispatch; table adapter tests below
      // substitute their own controls to exercise Slate's command boundary.
      if (
        model.status !== "ready" ||
        model.definition.views?.some((view) => view.layout !== "table")
      ) {
        return <actual.BaseTableView {...props} />;
      }
      const { query, rowActions } = model;
      return (
        <section aria-label="Mock Base table view">
          <button type="button" onClick={() => query.onViewChange("Unread")}>
            Switch view
          </button>
          <button
            type="button"
            onClick={() => query.onSortChange([{ field: "title", dir: "asc" }])}
          >
            Sort title
          </button>
          <button
            type="button"
            onClick={() =>
              rowActions.onCommitCell(
                {
                  id: "one",
                  path: "one.md",
                  title: "One",
                  kind: "BOOK",
                  columns: {},
                },
                "rating",
                5,
                "number",
              )
            }
          >
            Commit property
          </button>
          <button type="button" onClick={() => rowActions.onOpenPage("one.md")}>
            Open title
          </button>
          {model.configureSlug ? (
            <a href={`/bases/${model.configureSlug}/edit`}>Configure Base</a>
          ) : null}
          {query.loading ? <p role="status">Refreshing cached rows…</p> : null}
          {query.error ? <p role="alert">{query.error}</p> : null}
          {props.toolbarActions}
        </section>
      );
    }),
  };
});

const filter: BaseFilter = {
  all: [
    { field: "rating", op: "gte", value: 4 },
    { not: { field: "archived", op: "eq", value: true } },
  ],
};

function configured(
  presentation: { display?: "compact" | "full"; width?: number } = {},
): BaseEmbedElement {
  return {
    type: "base-embed",
    status: "configured",
    base: "reading",
    view: "All",
    ...presentation,
    filter,
    sort: [
      { field: "rating", dir: "desc" },
      { field: "title", dir: "asc" },
    ],
    limit: 20,
    children: [{ text: "" }],
  } as BaseEmbedElement;
}

function controllerModel(
  query: Partial<BaseTableQuery> = {},
): BaseTableReadyModel {
  return {
    status: "ready",
    definition: {
      slug: "reading",
      revision: "r1",
      name: "Reading Log",
      description: "",
      properties: [{ key: "rating", definition: { type: "number" } }],
      views: [
        { name: "All", layout: "table", columns: ["title", "rating"] },
        { name: "Unread", layout: "table", columns: ["title"] },
      ],
      diagnostics: [],
      member_creation: [],
    },
    configureSlug: "reading",
    query: {
      activeView: "All",
      output: { shape: "flat", rows: [], total: 0, aggregates: [] },
      error: undefined,
      loading: false,
      sort: [
        { field: "rating", dir: "desc" },
        { field: "title", dir: "asc" },
      ],
      onViewChange: vi.fn(),
      onSortChange: vi.fn(),
      ...query,
    },
    rowActions: {
      onOpenPage: vi.fn(),
      onCommitCell: vi.fn(),
      onMoveCard: vi.fn(),
      onAddGroup: vi.fn(),
      onOpenPageInNewTab: vi.fn(),
      onCopyWikilink: vi.fn(),
      onCopyValue: vi.fn(),
      onDuplicateRow: vi.fn(),
      onArchiveRow: vi.fn(),
      onSaveTemplate: vi.fn(),
      error: undefined,
    },
    members: {
      capability: undefined,
      draftFields: [],
      titleTemplate: undefined,
      draftOpen: false,
      saving: false,
      diagnostics: [],
      error: undefined,
      notice: undefined,
      projects: [],
      focusCreatedId: undefined,
      onAdd: vi.fn(),
      onSave: vi.fn(),
      onCancel: vi.fn(),
      onEdit: vi.fn(),
      onCreatedRowFocused: vi.fn(),
    },
    overrides: {
      state: EMPTY_OVERRIDES,
      save: { phase: "idle" },
      onAddQuickFilter: vi.fn(),
      onRemoveQuickFilter: vi.fn(),
      onSetGroup: vi.fn(),
      onHideColumn: vi.fn(),
      onShowColumn: vi.fn(),
      onShowHiddenColumns: vi.fn(),
      onReorderColumns: vi.fn(),
      onResetColumnOrder: vi.fn(),
      onClear: vi.fn(),
      onSave: vi.fn(),
      onReloadDefinition: vi.fn(),
    },
    bulk: { run: vi.fn() },
    window: {
      total: 0,
      loaded: 0,
      hasMore: false,
      isLoadingMore: false,
      cappedBy: undefined,
      loadMore: vi.fn(),
    },
  };
}

function Harness({ editor, value }: { editor: Editor; value: Descendant[] }) {
  const editing = useBaseEmbedEditingController(editor);
  return (
    <Slate editor={editor} initialValue={value}>
      <BaseEmbedEditingProvider value={editing}>
        <Editable renderElement={renderElement} />
      </BaseEmbedEditingProvider>
    </Slate>
  );
}

function renderConfigured(
  model: BaseTableModel = controllerModel(),
  presentation: { display?: "compact" | "full"; width?: number } = {},
) {
  adapterState.model = model;
  const node = configured(presentation);
  const editor = withReact(withSchema(createEditor()));
  const result = render(<Harness editor={editor} value={[node]} />);
  return { ...result, editor, node };
}

beforeEach(() => {
  inspectorMode.real = false;
  adapterState.options = null;
  adapterState.tableProps = null;
  adapterState.model = null;
});

describe("BaseEmbedElement presentation", () => {
  it("renders a board inside the fence, including empty columns, without a table fallback", () => {
    const model = controllerModel({ output: { shape: "grouped", groups: [] } });
    model.definition.properties = [
      { key: "shelf", definition: { type: "select", options: ["To read"] } },
    ];
    model.definition.views = [
      { name: "All", layout: "board", group_by: "shelf", columns: ["title"] },
    ];
    // The isolated document has no router; the inspector remains available.
    renderConfigured({ ...model, configureSlug: "" });
    expect(screen.getByRole("region", { name: "To read" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Unset" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit embed" })).toBeVisible();
    expect(screen.queryByRole("grid")).toBeNull();
  });

  it("preserves the embed inspector but hides row controls for a newer layout", () => {
    const model = controllerModel();
    model.definition.views = [
      { name: "All", layout: "timeline", columns: ["title"] },
    ];
    renderConfigured(model);
    expect(screen.getByText(/newer client required.*timeline/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit embed" })).toBeVisible();
    expect(screen.queryByRole("grid")).toBeNull();
  });

  it("folds its own chrome into the table toolbar by default", () => {
    renderConfigured();

    expect(screen.queryByText("Base embed")).toBeNull();
    expect(adapterState.tableProps?.chrome).toBe("compact");
    // The controls survive the fold: they are the table's toolbar actions now.
    expect(screen.getByRole("button", { name: "Edit embed" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Remove Base embed" }),
    ).toBeEnabled();
  });

  it("keeps its own header when the author asks for the full display", () => {
    renderConfigured(controllerModel(), { display: "full" });

    expect(screen.getByText("Base embed")).toBeInTheDocument();
    expect(adapterState.tableProps?.chrome).toBe("full");
    expect(adapterState.tableProps?.toolbarActions).toBeUndefined();
    expect(screen.getByRole("button", { name: "Edit embed" })).toBeEnabled();
  });
});

describe("BaseEmbedElement width", () => {
  function embedNode(editor: Editor) {
    const node = editor.children[0];
    expect(SlateElement.isElement(node)).toBe(true);
    return node as unknown as Record<string, unknown>;
  }

  it("reports the authored width on its splitter", () => {
    renderConfigured(controllerModel(), { width: 1100 });

    const splitter = screen.getByRole("separator", {
      name: "Resize this Base embed",
    });
    expect(splitter).toHaveAttribute("aria-valuenow", "1100");
    expect(splitter).toHaveAttribute("aria-valuetext", "1100 pixels");
  });

  it("writes a width to the node by keyboard, clamped to the range", () => {
    const { editor } = renderConfigured(controllerModel(), { width: 1560 });
    const splitter = screen.getByRole("separator", {
      name: "Resize this Base embed",
    });

    splitter.focus();
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(embedNode(editor).width).toBe(1600);

    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(embedNode(editor).width).toBe(1600);

    fireEvent.keyDown(splitter, { key: "Home" });
    expect(embedNode(editor).width).toBe(480);
  });

  it("reports where it sits when the pane has clamped the authored width", () => {
    // jsdom measures nothing, so stand in for the pane's clamp directly.
    const observers: Array<(entries: unknown[]) => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: unknown[]) => void) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    renderConfigured(controllerModel(), { width: 1300 });

    act(() => {
      for (const notify of observers) notify([{ contentRect: { width: 900 } }]);
    });
    expect(
      screen.getByRole("separator", { name: "Resize this Base embed" }),
    ).toHaveAttribute("aria-valuenow", "900");
    vi.unstubAllGlobals();
  });

  it("restores filling the column on double click", () => {
    const { editor } = renderConfigured(controllerModel(), { width: 1100 });

    fireEvent.doubleClick(
      screen.getByRole("separator", { name: "Resize this Base embed" }),
    );
    expect(embedNode(editor)).not.toHaveProperty("width");
  });

  it("leaves an unconfigured embed without a splitter", () => {
    adapterState.model = controllerModel();
    const editor = withReact(withSchema(createEditor()));
    render(
      <Harness
        editor={editor}
        value={[
          {
            type: "base-embed",
            status: "unconfigured",
            children: [{ text: "" }],
          } as BaseEmbedElement,
        ]}
      />,
    );

    expect(screen.queryByRole("separator")).toBeNull();
  });
});

describe("BaseEmbedElement Slate rendering contract", () => {
  it("keeps Slate attributes and children at the top level and isolates every interactive descendant", () => {
    const { container } = renderConfigured();
    const slateElement = container.querySelector('[data-slate-node="element"]');
    expect(slateElement).not.toBeNull();
    expect(
      slateElement?.querySelector('[data-slate-node="text"]'),
    ).not.toBeNull();
    expect(
      screen.getAllByRole("region", { name: "Mock Base table view" }),
    ).toHaveLength(1);
    for (const control of screen.getAllByRole("button")) {
      expect(control.closest('[contenteditable="false"]')).not.toBeNull();
    }
    expect(container.querySelector('[role="application"]')).toBeNull();
  });
});

describe("EmbeddedBaseTable live Slate adapter", () => {
  it("passes the exact embed filter and local query configuration to the shared controller", () => {
    const { node } = renderConfigured();
    expect(adapterState.options).toMatchObject({
      mode: "embedded",
      slug: "reading",
      activeView: "All",
      sort: node.status === "configured" ? node.sort : undefined,
      limit: 20,
    });
    expect(adapterState.options?.filter).toBe(
      node.status === "configured" ? node.filter : undefined,
    );
  });

  it("view changes preserve filter and limit while removing all sort keys in one node transform", () => {
    const { editor } = renderConfigured();
    const before = editor.operations.length;
    fireEvent.click(screen.getByRole("button", { name: "Switch view" }));
    const node = editor.children[0] as BaseEmbedElement;
    expect(node).toMatchObject({
      status: "configured",
      view: "Unread",
      filter,
      limit: 20,
    });
    expect("sort" in node).toBe(false);
    expect(
      editor.operations
        .slice(before)
        .filter((operation) => operation.type === "set_node"),
    ).toHaveLength(1);
  });

  it("header sorting replaces the complete ordered sort with one key", () => {
    const { editor } = renderConfigured();
    fireEvent.click(screen.getByRole("button", { name: "Sort title" }));
    expect(
      (
        editor.children[0] as Extract<
          BaseEmbedElement,
          { status: "configured" }
        >
      ).sort,
    ).toEqual([{ field: "title", dir: "asc" }]);
  });

  it("property commits and title/configure navigation remain controller-owned and never transform Slate", () => {
    const model = controllerModel();
    const { editor } = renderConfigured(model);
    const nodeTransforms = editor.operations.filter(
      (operation) => operation.type === "set_node",
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "Commit property" }));
    expect(model.rowActions.onCommitCell).toHaveBeenCalledWith(
      expect.objectContaining({ path: "one.md" }),
      "rating",
      5,
      "number",
    );
    expect(
      editor.operations.filter((operation) => operation.type === "set_node"),
    ).toHaveLength(nodeTransforms);

    fireEvent.click(screen.getByRole("button", { name: "Open title" }));
    expect(model.rowActions.onOpenPage).toHaveBeenCalledWith("one.md");
    expect(
      screen.getByRole("link", { name: "Configure Base" }),
    ).toHaveAttribute("href", "/bases/reading/edit");
  });

  it.each([
    ["loading", { status: "loading" } satisfies BaseTableModel],
    [
      "missing Base",
      { status: "missing", slug: "reading" } satisfies BaseTableModel,
    ],
    [
      "missing view",
      controllerModel({
        error: "No saved view named All",
        output: undefined,
      }),
    ],
    ["query loading", controllerModel({ loading: true, output: undefined })],
    [
      "query error",
      controllerModel({ error: "Query failed", output: undefined }),
    ],
    [
      "cached query error",
      controllerModel({
        error: "Refresh failed",
        output: { shape: "flat", rows: [], total: 0, aggregates: [] },
      }),
    ],
  ])(
    "keeps %s state recoverable with persisted Edit and Remove controls",
    (_name, model) => {
      renderConfigured(model);
      expect(screen.getByRole("button", { name: "Edit embed" })).toBeEnabled();
      expect(
        screen.getByRole("button", { name: "Remove Base embed" }),
      ).toBeEnabled();
      if (model.status === "ready") {
        expect(
          screen.getByRole("region", { name: "Mock Base table view" }),
        ).toBeInTheDocument();
      }
    },
  );

  it("obsoletes queued and later controller work when unmounted", async () => {
    const { editor, unmount } = renderConfigured();
    const staleView = adapterState.options?.onViewChange;
    const staleSort = adapterState.options?.onSortChange;
    const original = editor.children[0];
    const apply = vi.spyOn(editor, "apply");

    staleSort?.(undefined);
    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(apply).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "set_node" }),
    );
    act(() => {
      staleView?.("Unread");
      staleSort?.([{ field: "title", dir: "asc" }]);
    });
    expect(editor.children[0]).toBe(original);
    expect(
      SlateElement.isElement(editor.children[0]) && editor.children[0].type,
    ).toBe("base-embed");
  });
});

describe("BaseEmbedElement docked inspector", () => {
  function tasksEmbed(): BaseEmbedElement {
    return {
      type: "base-embed",
      status: "configured",
      base: "tasks",
      view: "Open",
      children: [{ text: "" }],
    } as BaseEmbedElement;
  }

  function renderTwoEmbeds() {
    inspectorMode.real = true;
    adapterState.model = controllerModel();
    const editor = withReact(withSchema(createEditor()));
    const value: Descendant[] = [
      configured(),
      { type: "paragraph", children: [{ text: "Prose between embeds" }] },
      tasksEmbed(),
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness editor={editor} value={value} />
      </QueryClientProvider>,
    );
    return editor;
  }

  it("returns focus to the embed's Edit embed control on Escape", async () => {
    const user = userEvent.setup();
    renderTwoEmbeds();
    const [firstEdit] = screen.getAllByRole("button", { name: "Edit embed" });
    await user.click(firstEdit as HTMLElement);
    const panel = await screen.findByRole("dialog", {
      name: "Configure Base embed",
    });
    expect(panel).not.toHaveAttribute("aria-modal", "true");
    expect(firstEdit).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(firstEdit).toHaveFocus());
    expect(firstEdit).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the editor beside it focusable while it is open", async () => {
    const user = userEvent.setup();
    renderTwoEmbeds();
    const [firstEdit] = screen.getAllByRole("button", { name: "Edit embed" });
    await user.click(firstEdit as HTMLElement);
    await screen.findByRole("dialog", { name: "Configure Base embed" });

    const editable = screen.getByRole("textbox");
    expect(editable.closest("[aria-hidden='true'],[inert]")).toBeNull();
    act(() => editable.focus());
    expect(editable).toHaveFocus();
    expect(
      screen.getByRole("dialog", { name: "Configure Base embed" }),
    ).toBeInTheDocument();
  });

  it("replaces the open inspector when a second embed is edited", async () => {
    const user = userEvent.setup();
    renderTwoEmbeds();
    const [firstEdit, secondEdit] = screen.getAllByRole("button", {
      name: "Edit embed",
    });
    await user.click(firstEdit as HTMLElement);
    await screen.findByRole("dialog", { name: "Configure Base embed" });
    await user.click(secondEdit as HTMLElement);

    // One panel, now inspecting the second embed's Base.
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    const panel = screen.getByRole("dialog", { name: "Configure Base embed" });
    expect(
      await within(panel).findByRole("button", { name: /Tasks/ }),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: /Reading Log/ }),
    ).toBeNull();
    expect(firstEdit).toHaveAttribute("aria-expanded", "false");
    expect(secondEdit).toHaveAttribute("aria-expanded", "true");
  });

  // Changing the inspected embed itself (width, sort, view) replaced the node
  // and silently dropped the panel's draft (5.2 review I2); as under the old
  // modal, that one embed holds still while its panel is open.
  it("holds the inspected embed still while its panel is open", async () => {
    const user = userEvent.setup();
    renderTwoEmbeds();
    const [firstEdit] = screen.getAllByRole("button", { name: "Edit embed" });
    const [firstEmbed, secondEmbed] = screen.getAllByTestId("base-embed");
    await user.click(firstEdit as HTMLElement);
    await screen.findByRole("dialog", { name: "Configure Base embed" });

    const body = within(firstEmbed as HTMLElement).getByTestId(
      "base-embed-body",
    );
    expect(body).toHaveAttribute("inert");
    expect(
      within(firstEmbed as HTMLElement).queryByRole("separator", {
        name: "Resize this Base embed",
      }),
    ).toBeNull();
    expect(
      within(secondEmbed as HTMLElement).getByTestId("base-embed-body"),
    ).not.toHaveAttribute("inert");
  });

  // With no focus trap, a keyboard user who leaves the panel needs a way
  // back (5.2 review I4).
  it("offers a way back into the open panel from its embed", async () => {
    const user = userEvent.setup();
    renderTwoEmbeds();
    const [firstEdit] = screen.getAllByRole("button", { name: "Edit embed" });
    await user.click(firstEdit as HTMLElement);
    const panel = await screen.findByRole("dialog", {
      name: "Configure Base embed",
    });
    (firstEdit as HTMLElement).ownerDocument.body.focus();

    await user.click(
      screen.getByRole("button", { name: "Go to embed settings" }),
    );
    expect(panel.contains(document.activeElement)).toBe(true);
  });
});
