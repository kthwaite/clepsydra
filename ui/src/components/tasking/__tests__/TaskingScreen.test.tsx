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
import type { Middleware } from "openapi-fetch";
import { useState } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BoardResponse } from "#/api/board";
import { fetchClient } from "#/api/client";
import {
  EMPTY_FILTER_STATE,
  type FilterState,
  FLAG_ON,
} from "#/lib/filters/model";
import { useBoardStore } from "#/store/board";
import {
  BOARD_FILTER_CONFIG,
  filterTasks,
  TaskingScreen,
} from "../TaskingScreen";
import {
  BOARD_FIXTURE,
  BOARD_FIXTURE_WITH_NO_SLUG_OP,
  stubBoardFetch,
} from "./fixtures";

const httpBoundary: Middleware = {
  onRequest: ({ request }) => fetch(request),
};
const { tasks } = BOARD_FIXTURE;

/** Minimal 3-task fixture for filter-strip composition tests. */
const FILTER_FIXTURE: BoardResponse = {
  ...BOARD_FIXTURE,
  tasks: [
    {
      blocked_by: [],
      parent_epic: null,
      child_tasks: [],
      child_progress: [0, 0],
      blocks: [],
      blocked: false,
      id: "f1",
      code: "TSK-F1",
      title: "Alpha task",
      body_excerpt: null,
      status: "INTAKE",
      priority: "P0",
      project: null,
      cycle: null,
      tags: [],
      checks: [],
      path: "tasks/f1.md",
      updated_at: "2026-06-01T00:00:00Z",
    },
    {
      blocked_by: [],
      parent_epic: null,
      child_tasks: [],
      child_progress: [0, 0],
      blocks: [],
      blocked: false,
      id: "f2",
      code: "TSK-F2",
      title: "Beta task",
      body_excerpt: null,
      status: "INTAKE",
      priority: "P1",
      project: null,
      cycle: null,
      tags: [],
      checks: [],
      path: "tasks/f2.md",
      updated_at: "2026-06-01T00:00:00Z",
    },
    {
      blocked_by: [],
      parent_epic: null,
      child_tasks: [],
      child_progress: [0, 0],
      blocks: [],
      blocked: false,
      id: "f3",
      code: "TSK-F3",
      title: "Gamma task",
      body_excerpt: null,
      status: "INTAKE",
      priority: "P2",
      project: null,
      cycle: null,
      tags: [],
      checks: [],
      path: "tasks/f3.md",
      updated_at: "2026-06-01T00:00:00Z",
    },
  ],
};

/** Fresh client per render — retry off so error states surface immediately. */
function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskingScreen />
    </QueryClientProvider>,
  );
}

/**
 * Local stateful harness standing in for the /tasking route: TaskingScreen is
 * a controlled component (filterState/onFilterChange are route-owned props),
 * so filter-interaction tests need a real state round-trip the same way the
 * route's useMemo/navigate wiring provides it in production.
 */
function ControlledTaskingScreen({
  initial = EMPTY_FILTER_STATE,
}: {
  initial?: FilterState;
}) {
  const [filterState, setFilterState] = useState<FilterState>(initial);
  return (
    <TaskingScreen filterState={filterState} onFilterChange={setFilterState} />
  );
}

function renderScreenWithFilter(initial?: FilterState) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ControlledTaskingScreen initial={initial} />
    </QueryClientProvider>,
  );
}

/** A list-mode task row: the DataTable row carrying the task id. */
const queryBacklogRow = (id: string) =>
  document.querySelector<HTMLTableRowElement>(`tr[data-row-id="${id}"]`);
const backlogRow = (id: string) => {
  const row = queryBacklogRow(id);
  if (!row) throw new Error(`No list row for ${id}`);
  return row;
};

beforeEach(() => {
  useBoardStore.setState({
    mode: "card",
    opFilter: "ALL",
    cycleSel: "",
    railOpen: true,
    showCompleted: false,
    editTaskId: null,
    taskModal: null,
    cycleModal: null,
  });
});

afterEach(() => {
  fetchClient.eject(httpBoundary);
  vi.unstubAllGlobals();
});

it("opens a selected retired-project task despite the ordinary board filters", async () => {
  const retired = {
    ...BOARD_FIXTURE.tasks[0],
    id: "retired-task",
    title: "Retired project task",
    project: "retired",
  };
  const normalFetch = stubBoardFetch(BOARD_FIXTURE);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("include_retired=true")) {
        return Promise.resolve(
          Response.json({
            ...BOARD_FIXTURE,
            tasks: [...BOARD_FIXTURE.tasks, retired],
          }),
        );
      }
      return normalFetch();
    }),
  );
  useBoardStore.setState({ editTaskId: retired.id, opFilter: "beta" });
  renderScreen();
  const panel = await screen.findByRole("dialog", { name: "Edit task" });
  expect(within(panel).getByRole("textbox", { name: "Title" })).toHaveValue(
    "Retired project task",
  );
});

it("keeps Inbox out of kanban and opens its scoped tasks in the list", async () => {
  stubBoardFetch();
  useBoardStore.setState({ opFilter: "alpha" });
  renderScreenWithFilter({ text: "unmatched", facets: { status: ["SEALED"] } });
  const inbox = await screen.findByRole("button", { name: "Inbox 1" });
  expect(screen.queryByTestId("kb-col-INTAKE")).not.toBeInTheDocument();
  expect(screen.queryByText("Task Alpha 2")).not.toBeInTheDocument();
  await userEvent.click(inbox);
  expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByText("Task Alpha 2")).toBeInTheDocument();
  expect(screen.queryByText("Task Alpha 1")).not.toBeInTheDocument();
  expect(screen.queryByText("Task Unfiled")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  expect(screen.getByTestId("filter-bar-chip-status")).toHaveTextContent(
    "Inbox",
  );
});

it("returns from the Inbox quick-view to Board without losing project scope or search", async () => {
  stubBoardFetch();
  useBoardStore.setState({ opFilter: "alpha" });
  renderScreenWithFilter();
  await userEvent.click(await screen.findByRole("button", { name: "Inbox 1" }));
  await userEvent.type(screen.getByTestId("filter-bar-input"), "Alpha");
  await userEvent.click(screen.getByRole("tab", { name: "Board" }));
  expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
  expect(screen.queryByText("Task Alpha 2")).not.toBeInTheDocument();
  expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
  expect(screen.getByTestId("filter-bar-input")).toHaveValue("Alpha");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Operation Alpha",
  );
});

it("keyboard return to Board removes only Inbox from mixed status filters", async () => {
  stubBoardFetch();
  useBoardStore.setState({ mode: "backlog", opFilter: "alpha" });
  renderScreenWithFilter({
    text: "Alpha",
    facets: { status: ["INTAKE", "FIELD"], pri: ["P1"] },
  });
  const list = await screen.findByRole("tab", { name: "List" });
  list.focus();
  await userEvent.keyboard("{Home}");
  expect(screen.getByRole("tab", { name: "Board" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
  expect(screen.queryByText("Task Sealed")).not.toBeInTheDocument();
  expect(screen.getByTestId("filter-bar-input")).toHaveValue("Alpha");
  await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  expect(screen.getByTestId("filter-bar-chip-status")).toHaveTextContent(
    "In Progress",
  );
  expect(screen.getByTestId("filter-bar-chip-status")).not.toHaveTextContent(
    "Inbox",
  );
  expect(screen.getByTestId("filter-bar-chip-pri")).toHaveTextContent("P1");
});

// ── filterTasks ───────────────────────────────────────────────────────────────

describe("filterTasks", () => {
  it("ALL returns all tasks", () => {
    expect(filterTasks(tasks, "ALL")).toHaveLength(tasks.length);
  });

  it("specific project slug filters to matching tasks only", () => {
    const result = filterTasks(tasks, "alpha");
    expect(result.every((t) => t.project === "alpha")).toBe(true);
    expect(result).toHaveLength(3); // t1, t2, t5
  });

  it("specific project slug with no match returns empty", () => {
    const result = filterTasks(tasks, "ghost");
    expect(result).toHaveLength(0);
  });

  it("a slug with no backing operation still filters to its tasks", () => {
    const ghost = { ...tasks[0], id: "tg", project: "ghost" };
    const result = filterTasks([ghost, ...tasks], "ghost");
    expect(result).toEqual([ghost]);
  });

  it("UNFILED returns tasks with null project", () => {
    const result = filterTasks(tasks, "UNFILED");
    expect(result.every((t) => !t.project)).toBe(true);
    expect(result).toHaveLength(1); // t4
  });

  it("UNFILED does NOT return tasks whose slug has no operation", () => {
    const orphan = { ...tasks[0], project: "orphan-project" };
    const result = filterTasks([orphan, ...tasks.slice(1)], "UNFILED");
    // only t4 (null project) — a real slug is a project, page or not
    expect(result.some((t) => t.project === "orphan-project")).toBe(false);
    expect(result).toHaveLength(1);
  });

  it("UNFILED with no unfiled tasks returns empty array", () => {
    const cleanTasks = tasks.filter(
      (t) => t.project === "alpha" || t.project === "beta",
    );
    const result = filterTasks(cleanTasks, "UNFILED");
    expect(result).toHaveLength(0);
  });
});

// ── TaskingScreen smoke ───────────────────────────────────────────────────────

describe("TaskingScreen smoke", () => {
  it("renders the loading state while the board query is in flight", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderScreen();
    expect(screen.getByText("Loading the board…")).toBeInTheDocument();
  });

  it("renders the error state when the board fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );
    renderScreen();
    expect(
      await screen.findByText("The board is unavailable."),
    ).toBeInTheDocument();
  });

  it("RETRY button refetches and renders board on success", async () => {
    let fetchAttempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        fetchAttempt++;
        if (fetchAttempt === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(BOARD_FIXTURE),
        } as Response);
      }),
    );
    renderScreen();
    expect(
      await screen.findByText("The board is unavailable."),
    ).toBeInTheDocument();

    const retryButton = screen.getByRole("button", { name: "Retry" });
    await userEvent.click(retryButton);

    expect(await screen.findByTestId("kb-col-TRIAGE")).toBeInTheDocument();
  });

  it("renders the board shell when data loads successfully", async () => {
    stubBoardFetch();
    renderScreen();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Task board" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Board scope" }),
    ).toBeInTheDocument();
    for (const name of ["Ready", "In Progress", "Review", "Done"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
  });

  it("renders neutral mode labels after load", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.getByRole("tab", { name: "Board" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "List" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Cycles" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Timeline" })).toBeInTheDocument();
  });

  it("renders ALL OPS rail row after load", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.getAllByText("All projects").length).toBeGreaterThan(0);
  });

  it("shows fixed human-facing status labels in board mode", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    for (const [id, label] of [
      ["TRIAGE", "Ready"],
      ["FIELD", "In Progress"],
      ["REVIEW", "Review"],
      ["SEALED", "Done"],
    ]) {
      expect(
        within(screen.getByTestId(`kb-col-${id}`)).getByText(label),
      ).toBeInTheDocument();
    }
  });

  it("shows the backlog register in backlog mode (not the placeholder)", async () => {
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    // BacklogView's tables are mounted: the active cycle's and the backlog
    expect(
      screen.getAllByRole("grid").map((g) => g.getAttribute("aria-label")),
    ).toEqual(["Active cycle: Cycle 01", "Backlog"]);
    expect(screen.queryByText(/COMING SOON/)).not.toBeInTheDocument();
  });

  it("keeps the cycle picker available when the rail collapses", async () => {
    useBoardStore.setState({ mode: "cycle" });
    stubBoardFetch();
    renderScreen();
    const rail = await screen.findByRole("complementary", {
      name: "Board scope",
    });
    expect(
      within(rail).getByRole("button", { name: /C-01/, pressed: true }),
    ).toBeInTheDocument();
    await userEvent.click(
      within(rail).getByRole("button", { name: "Collapse scope rail" }),
    );
    const strip = await screen.findByRole("tablist", { name: "Cycles" });
    expect(
      within(strip).getByRole("tab", { name: /C-01/ }),
    ).toBeInTheDocument();
  });

  it("op with null project: clicking its row shows op-meta and zero tasks", async () => {
    stubBoardFetch(BOARD_FIXTURE_WITH_NO_SLUG_OP);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    const row = screen.getByRole("button", { name: /Operation Gamma/ });
    await userEvent.click(row);

    // opFilter falls back to the op code.
    expect(useBoardStore.getState().opFilter).toBe("OPS-3");
    await userEvent.click(screen.getByRole("button", { name: "Details" }));

    // op-meta line resolves the same op (LEAD label only renders there)
    expect(screen.getByText("Lead")).toBeInTheDocument();
    expect(screen.getByText("Riva")).toBeInTheDocument();

    // no task carries the op code as a project → zero visible tasks
    const openStat = screen.getByText("Open").parentElement;
    assert(openStat !== null);
    expect(within(openStat).getByText("0")).toBeInTheDocument();
  });
});

// ── kanban + button project preset (mirrors ScopeRail) ───────────────────────

describe("TaskingScreen — kanban column + project preset", () => {
  it("op with slug selected: + presets both status and project", async () => {
    useBoardStore.setState({ opFilter: "alpha" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("kb-add-FIELD"));
    expect(useBoardStore.getState().taskModal).toEqual({
      status: "FIELD",
      project: "alpha",
    });
  });

  it("ALL ops: + presets status only, no project key", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("kb-add-FIELD"));
    const modal = useBoardStore.getState().taskModal;
    expect(modal).toEqual({ status: "FIELD" });
    expect(modal).not.toHaveProperty("project");
  });

  it("slug-less op selected: + omits the project preset (a code is not a project)", async () => {
    useBoardStore.setState({ opFilter: "OPS-3" });
    stubBoardFetch(BOARD_FIXTURE_WITH_NO_SLUG_OP);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("kb-add-FIELD"));
    const modal = useBoardStore.getState().taskModal;
    expect(modal).toEqual({ status: "FIELD" });
    expect(modal).not.toHaveProperty("project");
  });
});

// ── integration: modal and panel mounting ────────────────────────────────────

describe("TaskingScreen — NewTaskModal + TaskEditPanel integration", () => {
  it("mounts NewTaskModal when taskModal is non-null", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    useBoardStore.setState({ taskModal: { status: "INTAKE" } });

    // The modal should appear and contain the title text
    const modal = await screen.findByTestId("new-task-modal");
    expect(modal).toBeInTheDocument();
    expect(modal).toHaveTextContent("New task");
  });

  it("does not mount NewTaskModal when taskModal is null", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    expect(screen.queryByTestId("new-task-modal")).not.toBeInTheDocument();
  });

  it("mounts TaskEditPanel when editTaskId matches a task in board data", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    // t1 exists in BOARD_FIXTURE
    useBoardStore.setState({ editTaskId: "t1" });

    // Panel should appear with the task code
    expect(await screen.findByTestId("edit-panel")).toBeInTheDocument();
    expect(screen.getByTestId("edit-panel-code")).toHaveTextContent("TSK-0001");
  });

  it("does not mount TaskEditPanel when editTaskId is null", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    expect(screen.queryByTestId("edit-panel")).not.toBeInTheDocument();
  });

  it("does not mount TaskEditPanel when editTaskId does not match any task", async () => {
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    useBoardStore.setState({ editTaskId: "ghost-task" });

    // Panel should NOT appear
    expect(screen.queryByTestId("edit-panel")).not.toBeInTheDocument();
  });

  it("switching editTaskId flushes the old panel's pending edit (key remount)", async () => {
    // Stub that also answers PATCH (the GET path returns the fixture)
    const stub = vi.fn((_url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        const patch = JSON.parse(opts.body as string) as Record<
          string,
          unknown
        >;
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ id: "patched", ...patch }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(BOARD_FIXTURE),
      } as Response);
    });
    vi.stubGlobal("fetch", stub);

    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    act(() => useBoardStore.setState({ editTaskId: "t1" }));
    await screen.findByTestId("edit-panel");

    // Type into the title — debounce (300ms) pending
    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: "SWITCH FLUSH" },
    });

    // Switch to another task — key={task.id} remounts the panel, and the
    // old panel's unmount flush must deliver the pending edit for t1
    act(() => useBoardStore.setState({ editTaskId: "t3" }));

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        (args) =>
          typeof args[0] === "string" &&
          (args[0] as string).includes("/tasks/t1") &&
          (args[1] as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const body = JSON.parse(
        (patchCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(body.title).toBe("SWITCH FLUSH");
    });

    // The remounted panel shows the new task
    expect(screen.getByTestId("edit-panel-code")).toHaveTextContent("TSK-0003");
  });
});

// ── onOpenPage / onOpenDossier prop threading ─────────────────────────────────

describe("TaskingScreen — onOpenPage / onOpenDossier prop threading", () => {
  function renderScreenWithProps(
    onOpenPage: (path: string) => void,
    onOpenDossier: (link: string) => void,
  ) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <TaskingScreen onOpenPage={onOpenPage} onOpenDossier={onOpenDossier} />
      </QueryClientProvider>,
    );
  }

  it("OPEN PAGE → in TaskEditPanel calls onOpenPage with the task path", async () => {
    const onOpenPage = vi.fn();
    const onOpenDossier = vi.fn();
    stubBoardFetch();
    renderScreenWithProps(onOpenPage, onOpenDossier);
    await screen.findByRole("tab", { name: "Board" });

    // Open the edit panel for t1
    useBoardStore.setState({ editTaskId: "t1" });
    await screen.findByTestId("edit-panel");

    await userEvent.click(screen.getByTestId("edit-panel-open-page"));
    // t1's path is "tasks/t1.md"
    expect(onOpenPage).toHaveBeenCalledWith("tasks/t1.md");
    expect(onOpenDossier).not.toHaveBeenCalled();
  });

  it("OPEN → dossier button in TaskEditPanel calls onOpenDossier with task.link", async () => {
    // Override fetch to return a fixture where t1 has a link field
    const boardWithLink = {
      ...BOARD_FIXTURE,
      tasks: BOARD_FIXTURE.tasks.map((t) =>
        t.id === "t1" ? { ...t, link: "ops-1" } : t,
      ),
    };
    const fetchStub = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(boardWithLink),
      } as Response),
    );
    vi.stubGlobal("fetch", fetchStub);

    const onOpenPage = vi.fn();
    const onOpenDossier = vi.fn();
    renderScreenWithProps(onOpenPage, onOpenDossier);
    await screen.findByRole("tab", { name: "Board" });

    useBoardStore.setState({ editTaskId: "t1" });
    await screen.findByTestId("edit-panel");

    await userEvent.click(screen.getByTestId("edit-panel-open-dossier"));
    expect(onOpenDossier).toHaveBeenCalledWith("ops-1");
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it("op-meta DOSSIER button in BoardHeader calls onOpenDossier with the op dossier", async () => {
    const onOpenPage = vi.fn();
    const onOpenDossier = vi.fn();
    stubBoardFetch();
    renderScreenWithProps(onOpenPage, onOpenDossier);
    await screen.findByRole("tab", { name: "Board" });

    // Select OPS-1 via its ScopeRail row → the op-meta line renders
    await userEvent.click(
      screen.getByRole("button", { name: /Operation Alpha/ }),
    );
    expect(useBoardStore.getState().opFilter).toBe("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Details" }));

    // The DOSSIER button shows the op's dossier value ("tasks/ops-1")
    await userEvent.click(screen.getByRole("button", { name: "tasks/ops-1" }));
    expect(onOpenDossier).toHaveBeenCalledWith("tasks/ops-1");
    expect(onOpenPage).not.toHaveBeenCalled();
  });
});

// ── filter strip: shared FilterBar composition ────────────────────────────────

describe("TaskingScreen — shared FilterBar composition", () => {
  beforeEach(() => {
    useBoardStore.setState({ mode: "backlog", showCompleted: true });
  });
  it("renders priority filter labels while applying the raw priority id", async () => {
    stubBoardFetch(FILTER_FIXTURE);
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByTestId("filter-bar-chip-pri"));

    for (const label of ["P0 Critical", "P1 High", "P2 Medium", "P3 Low"]) {
      expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
    }
    await userEvent.click(screen.getByTestId("filter-bar-option-pri-P0"));

    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.queryByText("Beta task")).not.toBeInTheDocument();
    expect(screen.queryByText("Gamma task")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-option-pri-P0")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("renders status filter labels while applying the raw status id", async () => {
    stubBoardFetch();
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByTestId("filter-bar-chip-status"));

    for (const label of ["Inbox", "Ready", "In Progress", "Review", "Done"]) {
      expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
    }
    await userEvent.click(screen.getByTestId("filter-bar-option-status-FIELD"));

    expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.queryByText("Task Alpha 2")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("filter-bar-option-status-FIELD"),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("typing text filters visible cards and shows the N OF M count", async () => {
    stubBoardFetch(FILTER_FIXTURE);
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });

    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.getByText("Beta task")).toBeInTheDocument();
    expect(screen.getByText("Gamma task")).toBeInTheDocument();
    expect(screen.queryByTestId("filter-bar-count")).not.toBeInTheDocument();

    await userEvent.type(screen.getByTestId("filter-bar-input"), "alpha");

    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.queryByText("Beta task")).not.toBeInTheDocument();
    expect(screen.queryByText("Gamma task")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("1 of 3");
  });

  it("adding a project facet chip narrows to that project's tasks", async () => {
    stubBoardFetch();
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });

    expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.getByText("Task Beta 1")).toBeInTheDocument();
    expect(screen.getByText("Task Unfiled")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByTestId("filter-bar-chip-project"));
    await userEvent.click(
      screen.getByTestId("filter-bar-option-project-alpha"),
    );

    // t1, t2, t5 carry project="alpha"; t3 (beta) and t4 (unfiled) drop out
    expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.getByText("Task Alpha 2")).toBeInTheDocument();
    expect(screen.getByText("Task Sealed")).toBeInTheDocument();
    expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Unfiled")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("3 of 5");
  });

  it("composes a project facet with the text filter", async () => {
    stubBoardFetch();
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByTestId("filter-bar-chip-project"));
    await userEvent.click(
      screen.getByTestId("filter-bar-option-project-alpha"),
    );
    // Each nested overlay restores focus on the next animation frame.
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByTestId("filter-bar-chip-project")).toHaveFocus(),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Filters/ })).toHaveFocus(),
    );
    await userEvent.type(screen.getByTestId("filter-bar-input"), "sealed");

    expect(screen.getByText("Task Sealed")).toBeInTheDocument();
    expect(screen.queryByText("Task Alpha 1")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Alpha 2")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("1 of 5");
  });

  it("clearing the filter restores all cards and hides the count line", async () => {
    stubBoardFetch(FILTER_FIXTURE);
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.type(screen.getByTestId("filter-bar-input"), "alpha");
    expect(screen.queryByText("Beta task")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("filter-bar-clear"));

    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.getByText("Beta task")).toBeInTheDocument();
    expect(screen.getByText("Gamma task")).toBeInTheDocument();
    expect(screen.queryByTestId("filter-bar-count")).not.toBeInTheDocument();
  });

  it("the hold flag shows only held tasks", async () => {
    // t2 in BOARD_FIXTURE carries hold="blocker"
    stubBoardFetch();
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.click(screen.getByTestId("filter-bar-add"));
    await userEvent.click(screen.getByTestId("filter-bar-field-hold"));

    expect(screen.getByText("Task Alpha 2")).toBeInTheDocument();
    expect(screen.queryByText("Task Alpha 1")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Unfiled")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Sealed")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("1 of 5");
  });
});

// ── fixed human-facing status labels ──────────────────────────────────────────

describe("TaskingScreen — fixed human-facing status labels", () => {
  it("keeps FIELD displayed as In Progress when the server sends DEPLOYED", async () => {
    const relabeled: BoardResponse = {
      ...BOARD_FIXTURE,
      columns: BOARD_FIXTURE.columns.map((c) =>
        c.id === "FIELD" ? { ...c, label: "DEPLOYED" } : c,
      ),
    };
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch(relabeled);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    const row = backlogRow("t1");
    expect(within(row).getByText("In Progress")).toBeInTheDocument();
    expect(within(row).queryByText("DEPLOYED")).not.toBeInTheDocument();
  });

  it("uses the fixed FIELD label in the inline status popover", async () => {
    const relabeled: BoardResponse = {
      ...BOARD_FIXTURE,
      columns: BOARD_FIXTURE.columns.map((c) =>
        c.id === "FIELD" ? { ...c, label: "DEPLOYED" } : c,
      ),
    };
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch(relabeled);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("bk-inline-status-t1"));

    const fieldOption = screen.getByTestId("inline-status-FIELD");
    const fieldLabel = fieldOption.closest("label");
    expect(fieldLabel).toHaveTextContent("In Progress");
    expect(fieldLabel).not.toHaveTextContent("DEPLOYED");
  });
});

// ── stale opFilter self-heal ──────────────────────────────────────────────────

describe("TaskingScreen — stale opFilter self-heal", () => {
  it("resets a persisted opFilter matching no operation to ALL once data loads", async () => {
    useBoardStore.setState({ opFilter: "ghost-op", mode: "backlog" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    // The effect resets the stale filter to ALL…
    await waitFor(() => expect(useBoardStore.getState().opFilter).toBe("ALL"));
    // …and the full task set renders (would be empty under "ghost-op")
    expect(await screen.findByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.getByText("Task Unfiled")).toBeInTheDocument();
  });

  it("does not reset UNFILED or a valid op filter", async () => {
    useBoardStore.setState({ opFilter: "UNFILED" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(useBoardStore.getState().opFilter).toBe("UNFILED");

    act(() => useBoardStore.setState({ opFilter: "alpha" }));
    await waitFor(() =>
      expect(useBoardStore.getState().opFilter).toBe("alpha"),
    );
  });
});

// ── task slugs with no PROJECT page (operations empty) ───────────────────────

describe("TaskingScreen — task slugs with no operation", () => {
  const NO_OPS_BOARD: BoardResponse = { ...BOARD_FIXTURE, operations: [] };

  it("derives rail rows from task slugs; No project counts null-project tasks only", async () => {
    stubBoardFetch(NO_OPS_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    const alphaRow = screen.getByRole("button", { name: /ALPHA/ });
    expect(within(alphaRow).getByText("3")).toBeInTheDocument(); // t1, t2, t5
    const betaRow = screen.getByRole("button", { name: /BETA/ });
    expect(within(betaRow).getByText("1")).toBeInTheDocument(); // t3
    const noProjectRow = screen.getByRole("button", { name: /No project/ });
    expect(within(noProjectRow).getByText("1")).toBeInTheDocument(); // t4
  });

  it("clicking a synthesized row scopes the board to that slug", async () => {
    stubBoardFetch(NO_OPS_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByRole("button", { name: /ALPHA/ }));
    expect(useBoardStore.getState().opFilter).toBe("alpha");

    // Open = non-SEALED alpha tasks (t1, t2)
    const openStat = screen.getByText("Open").parentElement;
    assert(openStat !== null);
    expect(within(openStat).getByText("2")).toBeInTheDocument();
    expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
    expect(screen.queryByText("Task Unfiled")).not.toBeInTheDocument();
    // No page behind the slug → no op-meta strip
    expect(screen.queryByText("LEAD")).not.toBeInTheDocument();
  });

  it("self-heal keeps a persisted opFilter that a task slug backs", async () => {
    useBoardStore.setState({ opFilter: "alpha" });
    stubBoardFetch(NO_OPS_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    await screen.findByText("Task Alpha 1");

    expect(useBoardStore.getState().opFilter).toBe("alpha");
  });

  it("kanban + presets the synthesized slug as project", async () => {
    useBoardStore.setState({ opFilter: "beta" });
    stubBoardFetch(NO_OPS_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("kb-add-FIELD"));
    expect(useBoardStore.getState().taskModal).toEqual({
      status: "FIELD",
      project: "beta",
    });
  });
});

// ── list view: completed (SEALED) hidden by default ───────────────────────────

describe("TaskingScreen — list view completed toggle", () => {
  it("hides SEALED tasks in backlog mode by default and offers to show them", async () => {
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    // t5 is the only SEALED fixture task
    expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.queryByText("Task Sealed")).not.toBeInTheDocument();
    expect(queryBacklogRow("t5")).toBeNull();

    const toggle = screen.getByTestId("board-show-completed");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveTextContent("Show 1 completed");
  });

  it("pressing the toggle reveals SEALED tasks and persists showCompleted", async () => {
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    await userEvent.click(screen.getByTestId("board-show-completed"));

    expect(useBoardStore.getState().showCompleted).toBe(true);
    await waitFor(() => expect(queryBacklogRow("t5")).not.toBeNull());
    expect(screen.getByText("Task Sealed")).toBeInTheDocument();
    const toggle = screen.getByTestId("board-show-completed");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveTextContent("Hide completed");

    // Pressing again hides them once more
    await userEvent.click(toggle);
    expect(useBoardStore.getState().showCompleted).toBe(false);
    await waitFor(() => expect(queryBacklogRow("t5")).toBeNull());
  });

  it("the FilterBar count strip excludes hidden completed tasks", async () => {
    useBoardStore.setState({ mode: "backlog" });
    stubBoardFetch();
    renderScreenWithFilter();
    await screen.findByRole("tab", { name: "Board" });
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));

    await userEvent.click(screen.getByTestId("filter-bar-chip-project"));
    await userEvent.click(
      screen.getByTestId("filter-bar-option-project-alpha"),
    );

    // alpha = t1, t2, t5; t5 is SEALED and hidden → 2 of (5 − 1 hidden) = 4
    expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
    expect(screen.getByText("Task Alpha 2")).toBeInTheDocument();
    expect(screen.queryByText("Task Sealed")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("2 of 4");

    // Wait for focus restoration before dismissing the parent overlay.
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByTestId("filter-bar-chip-project")).toHaveFocus(),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Filters/ })).toHaveFocus(),
    );
    await userEvent.click(screen.getByTestId("board-show-completed"));
    expect(await screen.findByText("Task Sealed")).toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-count")).toHaveTextContent("3 of 5");
  });

  it("kanban mode is unaffected: SEALED tasks stay in the Done column and no toggle renders", async () => {
    useBoardStore.setState({ mode: "card", showCompleted: false });
    stubBoardFetch();
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });

    expect(
      within(screen.getByTestId("kb-col-SEALED")).getByText("Task Sealed"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("board-show-completed"),
    ).not.toBeInTheDocument();
  });
});

describe("Type filter facet", () => {
  const [task] = BOARD_FIXTURE.tasks;
  assert(task);

  it("maps a typed task to its type and an untyped task to UNTYPED", () => {
    const typeOf = BOARD_FILTER_CONFIG.accessors.type;
    assert(typeOf);
    expect(typeOf({ ...task, task_type: "FIX" })).toEqual(["FIX"]);
    expect(typeOf({ ...task, task_type: null })).toEqual(["UNTYPED"]);
    expect(typeOf({ ...task })).toEqual(["UNTYPED"]);
  });
});

describe("Blocked filter flag", () => {
  const [task] = BOARD_FIXTURE.tasks;
  assert(task);

  it("reads the derived blocked flag, not hold", () => {
    const blockedOf = BOARD_FILTER_CONFIG.accessors.hold;
    assert(blockedOf);
    expect(blockedOf({ ...task, blocked: true, hold: null })).toEqual([
      FLAG_ON,
    ]);
    expect(blockedOf({ ...task, blocked: false, hold: "stale" })).toEqual([]);
  });
});

it("returns a task to Inbox through its status editor, then finds it from the board Inbox link", async () => {
  fetchClient.use(httpBoundary);
  let board = BOARD_FIXTURE;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(String(input), "http://localhost"), init);
      const url = new URL(request.url);
      if (request.method === "PATCH") {
        const patch = await request.json();
        const saved = { ...board.tasks[0], ...patch };
        board = { ...board, tasks: [saved, ...board.tasks.slice(1)] };
        return Response.json(saved);
      }
      if (url.pathname === "/api/vault/board") return Response.json(board);
      if (url.pathname === "/api/vault/tasks/history")
        return Response.json({ days: [] });
      throw new Error(`Unexpected request: ${request.method} ${url}`);
    }),
  );
  renderScreenWithFilter();
  await userEvent.click(await screen.findByRole("tab", { name: "List" }));
  await userEvent.click(screen.getByTestId("bk-inline-status-t1"));
  await userEvent.click(screen.getByTestId("inline-status-INTAKE"));
  await waitFor(() =>
    expect(within(backlogRow("t1")).getByText("Inbox")).toBeInTheDocument(),
  );
  await userEvent.click(screen.getByRole("tab", { name: "Board" }));
  expect(screen.queryByText("Task Alpha 1")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Inbox 3" }));
  expect(screen.getByText("Task Alpha 1")).toBeInTheDocument();
  expect(screen.getByText("Task Alpha 2")).toBeInTheDocument();
  expect(screen.getByText("Task Unfiled")).toBeInTheDocument();
  expect(screen.queryByText("Task Beta 1")).not.toBeInTheDocument();
});
