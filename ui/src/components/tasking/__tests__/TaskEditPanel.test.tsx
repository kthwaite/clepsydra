/**
 * TaskEditPanel tests.
 *
 * Covers:
 *   - Render: task fields present
 *   - Immediate patches: disposition radio, priority radio, project select,
 *     cycle select (BACKLOG → null), tags
 *   - Debounced patches: title, assignee, hold reason (vi.useFakeTimers)
 *   - Hold toggle on/off payloads
 *   - Checklist: read-only, shows d/total, OPEN PAGE button calls handler
 *   - Archive two-step: pending edits save before DELETE, then the panel closes
 *   - Non-modal editor leaves the board interactive
 *   - Escape closes panel
 */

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
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BoardResponse, BoardTask } from "#/api/board";
import { queryKeys } from "#/api/keys";
import { useBoardStore } from "#/store/board";
import { COL_LABEL, type ColLabelFn } from "../board-constants";
import { deriveProjectScopes, type ProjectScope } from "../board-projects";
import { TaskEditPanel } from "../TaskEditPanel";
import {
  BOARD_FIXTURE,
  BOARD_FIXTURE_WITH_CLOSED_CYCLE,
  NO_SLUG_OP,
  PROJECT_SCOPES,
  SEALED_IN_CLOSED_CYCLE_TASK,
} from "./fixtures";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("../TaskBodyField", () => ({
  TaskBodyField: ({
    path,
    onOpenPage,
  }: {
    path: string;
    onOpenPage?: (path: string) => void;
  }) => (
    <div data-testid="edit-panel-body">
      {path}
      <button type="button" onClick={() => onOpenPage?.(bodyLinkTarget.path)}>
        body link
      </button>
    </div>
  ),
}));
const bodyLinkTarget = vi.hoisted(() => ({ path: "" }));

const { operations, cycles } = BOARD_FIXTURE;
const NEUTRAL_COL_LABEL: ColLabelFn = (id) => COL_LABEL[id] ?? id;

// A task with all optional fields populated for richer render tests
const FULL_TASK: BoardTask = {
  blocked_by: [],
  parent_epic: null,
  child_tasks: [],
  child_progress: [0, 0],
  blocks: [],
  blocked: false,
  id: "t-full",
  code: "TSK-0042",
  title: "FULL TASK",
  body_excerpt: null,
  status: "FIELD",
  priority: "P1",
  project: "alpha",
  cycle: "C-01",
  assignee: "Kit",
  estimate: "4h",
  due: "2026-12-01",
  hold: null,
  link: "tasks/alpha-dossier",
  tags: ["INFRA", "DOCS"],
  checks: [2, 5],
  path: "tasks/t-full.md",
  updated_at: "2026-06-10T00:00:00Z",
};

const HELD_TASK: BoardTask = {
  ...FULL_TASK,
  id: "t-held",
  code: "TSK-0043",
  hold: "BLOCKED — waiting on API",
};

it.each(["EPIC", " epic "])(
  "shows %s progress, opens children, and prepares child creation",
  (taskType) => {
    const epic: BoardTask = {
      ...FULL_TASK,
      task_type: taskType,
      cycle: null,
      estimate: null,
      parent_epic: null,
      child_tasks: ["TSK-CHILD"],
      child_progress: [0, 1],
    };
    const child: BoardTask = {
      ...FULL_TASK,
      id: "child",
      code: "TSK-CHILD",
      title: "Child outcome",
      parent_epic: epic.code,
      child_tasks: [],
      child_progress: [0, 0],
    };
    wrap({ task: epic, boardTasks: [epic, child] });
    expect(screen.getByText("0 / 1 children done")).toBeInTheDocument();
    expect(screen.getByLabelText("Cycle")).toBeDisabled();
    expect(screen.getByLabelText("Estimate")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Child outcome" }));
    expect(useBoardStore.getState().editTaskId).toBe("child");
    fireEvent.click(screen.getByRole("button", { name: "Create child" }));
    expect(useBoardStore.getState().taskModal).toMatchObject({
      parent_epic: epic.code,
      project: "alpha",
    });
  },
);

it("requires explicit clearing before converting a scheduled task to Epic", async () => {
  const stub = makeStub();
  wrap({ fetchStub: stub });
  await userEvent.click(screen.getByRole("radio", { name: "Epic" }));
  expect(
    stub.mock.calls.filter(([, options]) => options?.method === "PATCH"),
  ).toHaveLength(0);
  await userEvent.click(
    screen.getByRole("button", {
      name: "Clear incompatible fields and convert",
    }),
  );
  await waitFor(() => {
    const request = stub.mock.calls.find(
      ([, options]) => options?.method === "PATCH",
    );
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      task_type: "EPIC",
      cycle: null,
      estimate: null,
      parent_epic: null,
    });
  });
});

it("attaches and detaches existing tasks through the task PATCH endpoint", async () => {
  const epic: BoardTask = {
    ...FULL_TASK,
    task_type: "EPIC",
    cycle: null,
    estimate: null,
    parent_epic: null,
    child_tasks: ["TSK-C"],
    child_progress: [0, 1],
  };
  const child: BoardTask = {
    ...FULL_TASK,
    id: "child",
    code: "TSK-C",
    title: "Attached",
    parent_epic: epic.code,
    child_tasks: [],
    child_progress: [0, 0],
  };
  const candidate: BoardTask = {
    ...child,
    id: "candidate",
    code: "TSK-A",
    title: "Available",
    parent_epic: null,
  };
  const stub = makeStub();
  wrap({ task: epic, boardTasks: [epic, child, candidate], fetchStub: stub });
  await userEvent.click(
    screen.getByRole("button", { name: "Detach Attached" }),
  );
  await waitFor(() =>
    expect(stub).toHaveBeenCalledWith(
      expect.stringContaining("/child"),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ parent_epic: null }),
      }),
    ),
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Attach existing task/ }),
  );
  await userEvent.click(
    screen.getByRole("option", { name: "TSK-A · Available" }),
  );
  await waitFor(() =>
    expect(stub).toHaveBeenCalledWith(
      expect.stringContaining("/candidate"),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ parent_epic: epic.code }),
      }),
    ),
  );
});

it("renders child tasks in a left-aligned table with status, detach actions, and dangling codes", () => {
  const epic: BoardTask = {
    ...FULL_TASK,
    task_type: "EPIC",
    cycle: null,
    estimate: null,
    parent_epic: null,
    child_tasks: ["TSK-LONG", "TSK-DONE", "TSK-MISSING"],
    child_progress: [1, 3],
  };
  const longChild: BoardTask = {
    ...FULL_TASK,
    id: "child-long",
    code: "TSK-LONG",
    title: "Add a server-assigned sequence property type to Bases",
    status: "FIELD",
    parent_epic: epic.code,
    child_tasks: [],
    child_progress: [0, 0],
  };
  const doneChild: BoardTask = {
    ...FULL_TASK,
    id: "child-done",
    code: "TSK-DONE",
    title: "Ship board views",
    status: "SEALED",
    parent_epic: epic.code,
    child_tasks: [],
    child_progress: [0, 0],
  };

  wrap({ task: epic, boardTasks: [epic, longChild, doneChild] });

  const table = screen.getByRole("table", { name: "Child tasks" });
  expect(table).toHaveClass("text-left");
  expect(
    within(table).getByRole("columnheader", { name: "Task" }),
  ).toBeInTheDocument();
  expect(
    within(table).getByRole("columnheader", { name: "Status" }),
  ).toBeInTheDocument();

  const [, longRow, doneRow, missingRow] = within(table).getAllByRole("row");
  assert(longRow && doneRow && missingRow);

  const openLong = within(longRow).getByRole("button", {
    name: longChild.title,
  });
  expect(openLong).toHaveClass("text-left");
  expect(within(longRow).getByText("In Progress")).toBeInTheDocument();
  expect(
    within(longRow).getByRole("button", { name: `Detach ${longChild.title}` }),
  ).toBeInTheDocument();

  expect(
    within(doneRow).getByRole("button", { name: doneChild.title }),
  ).toBeInTheDocument();
  expect(within(doneRow).getByText("Done")).toBeInTheDocument();
  expect(
    within(doneRow).getByRole("button", { name: `Detach ${doneChild.title}` }),
  ).toBeInTheDocument();

  expect(within(missingRow).getByText("TSK-MISSING")).toBeInTheDocument();
  expect(within(missingRow).queryByRole("button")).not.toBeInTheDocument();

  fireEvent.click(openLong);
  expect(useBoardStore.getState().editTaskId).toBe("child-long");
});

it("omits the child tasks table when an Epic has no children", () => {
  const epic: BoardTask = {
    ...FULL_TASK,
    task_type: "EPIC",
    cycle: null,
    estimate: null,
    parent_epic: null,
    child_tasks: [],
    child_progress: [0, 0],
  };

  wrap({ task: epic, boardTasks: [epic] });

  expect(screen.getByText("0 / 0 children done")).toBeInTheDocument();
  expect(
    screen.queryByRole("table", { name: "Child tasks" }),
  ).not.toBeInTheDocument();
});

// ── helpers ───────────────────────────────────────────────────────────────────

interface WrapOpts {
  task?: BoardTask;
  projects?: ProjectScope[];
  cycles?: typeof cycles;
  onClose?: () => void;
  onOpenPage?: (path: string) => void;
  onOpenDossier?: (link: string) => void;
  fetchStub?: ReturnType<typeof vi.fn>;
  /** Pre-populate board cache to enable optimistic PATCH */
  seedBoard?: boolean;
  /** Board tasks the blocker pickers offer (defaults to the fixture + task). */
  boardTasks?: BoardTask[];
}

function wrap({
  task = FULL_TASK,
  projects: projectsOverride = PROJECT_SCOPES,
  cycles: cyclesOverride = cycles,
  onClose = vi.fn(),
  onOpenPage = vi.fn(),
  onOpenDossier = vi.fn(),
  fetchStub,
  seedBoard = false,
  boardTasks = [...BOARD_FIXTURE.tasks.filter((t) => t.id !== task.id), task],
}: WrapOpts = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  if (seedBoard) {
    // Insert our test task into the fixture so optimistic PATCH can find it
    const boardWithTask = { ...BOARD_FIXTURE, tasks: boardTasks };
    qc.setQueryData(queryKeys.board.all, boardWithTask);
  }

  if (fetchStub) vi.stubGlobal("fetch", fetchStub);

  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <TaskEditPanel
          task={task}
          tasks={boardTasks}
          projects={projectsOverride}
          cycles={cyclesOverride}
          colLabel={NEUTRAL_COL_LABEL}
          onClose={onClose}
          onOpenPage={onOpenPage}
          onOpenDossier={onOpenDossier}
        />
      </QueryClientProvider>,
    ),
  };
}

/**
 * Stub that handles:
 *   - PATCH /api/vault/board/tasks/{id} → returns the patched task (minimal)
 *   - DELETE /api/vault/pages/{path} → typed 201 archive summary
 *   - GET /api/vault/board → BOARD_FIXTURE
 */
function makeStub(task: BoardTask = FULL_TASK) {
  return vi.fn((_url: string, opts?: RequestInit) => {
    if (opts?.method === "PATCH") {
      const p = JSON.parse(opts.body as string);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ...task, ...p }),
      } as Response);
    }
    if (opts?.method === "DELETE") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            archive_url: null,
            deleted_at: "2026-08-14T10:00:00Z",
            item_id: "rubbish-1",
            kind: "TASK",
            original_path: task.path,
            page_id: task.id,
            title: task.title,
          }),
          {
            status: 201,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    }
    // GET board
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(BOARD_FIXTURE),
    } as Response);
  });
}

// ── setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  useBoardStore.setState({
    mode: "card",
    opFilter: "ALL",
    cycleSel: "",
    railOpen: true,
    editTaskId: null,
    taskModal: null,
    cycleModal: null,
  });
  toastError.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ══════════════════════════════════════════════════════════════════════════════
// Render
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — render", () => {
  it("renders the panel with task code and title", () => {
    wrap();
    expect(screen.getByTestId("edit-panel-code")).toHaveTextContent("TSK-0042");
    expect(screen.getByTestId("edit-panel-title")).toHaveValue("FULL TASK");
  });

  it("copies the task code from the icon beside it", async () => {
    // userEvent.setup() installs its own navigator.clipboard stub; spy after.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    wrap();

    const button = screen.getByRole("button", { name: "Copy task code" });
    expect(screen.getByTestId("edit-panel-code").nextElementSibling).toBe(
      button,
    );
    await user.click(button);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("TSK-0042"));
  });

  it("uses approved accessible names and task field labels", () => {
    wrap();
    expect(
      screen.getByRole("dialog", { name: "Edit task" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toBeInTheDocument();
    expect(
      screen.getByRole("radiogroup", { name: "Status" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radiogroup", { name: "Priority" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Project$/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cycle$/ })).toBeInTheDocument();
    for (const name of [
      "Assignee",
      "Estimate",
      "Start date",
      "Due date",
      "Tags",
      "Related page",
    ]) {
      expect(screen.getByLabelText(name)).toBeInTheDocument();
    }
    expect(screen.getByText("Checklist")).toBeInTheDocument();
    expect(screen.getByText("Blocker")).toBeInTheDocument();
    const holdToggle = screen.getByRole("button", { name: "Not blocked" });
    expect(holdToggle).toHaveAttribute("aria-pressed", "false");
  });

  it("offers No project and Backlog without changing their select values", async () => {
    wrap();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Project$/ }));
    expect(
      screen.getByRole("option", { name: "No project" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /Cycle$/ }));
    expect(screen.getByRole("option", { name: "Backlog" })).toBeInTheDocument();
  });

  it("renders priority chip with correct text", () => {
    wrap();
    expect(screen.getByTestId("edit-panel-priority")).toHaveTextContent("P1");
  });

  it("renders tags joined with comma-space", () => {
    wrap();
    expect(screen.getByTestId<HTMLInputElement>("edit-panel-tags").value).toBe(
      "INFRA, DOCS",
    );
  });

  it("renders an Open related page action when the task has a related page", () => {
    wrap();
    expect(
      screen.getByRole("button", { name: "Open related page" }),
    ).toBeInTheDocument();
  });

  it("does not render the related-page action when the task has no link", () => {
    wrap({ task: { ...FULL_TASK, link: null } });
    expect(
      screen.queryByRole("button", { name: "Open related page" }),
    ).not.toBeInTheDocument();
  });

  it("shows No project in the header when task has no project", () => {
    wrap({ task: { ...FULL_TASK, project: null } });
    expect(screen.getByTestId("edit-panel-op")).toHaveTextContent("No project");
  });

  it("shows an accessible editable blocker reason when task is blocked", () => {
    wrap({ task: HELD_TASK });
    const blocker = screen.getByRole("textbox", { name: "Blocker" });
    expect(blocker).toHaveValue("BLOCKED — waiting on API");
    expect(blocker).toBeEnabled();
    expect(screen.getByRole("button", { name: "Blocked" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("does not show hold reason input when task is not held", () => {
    wrap();
    expect(
      screen.queryByTestId("edit-panel-hold-reason"),
    ).not.toBeInTheDocument();
  });

  it("DUE input is a date field", () => {
    wrap();
    const dueInput = screen.getByTestId<HTMLInputElement>("edit-panel-due");
    expect(dueInput).toHaveAttribute("type", "date");
  });

  it("START input is a date field", () => {
    wrap();
    const startInput = screen.getByTestId<HTMLInputElement>("edit-panel-start");
    expect(startInput).toHaveAttribute("type", "date");
  });

  it("omits slug-less operations from the Project dropdown", async () => {
    wrap({ projects: deriveProjectScopes([...operations, NO_SLUG_OP], []) });
    await userEvent.click(screen.getByRole("button", { name: /Project$/ }));
    expect(
      screen.getByRole("option", { name: "Operation Alpha" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Operation Gamma" }),
    ).not.toBeInTheDocument();
  });

  it("offers a task slug with no PROJECT page as an assignable project", async () => {
    const ghostTask = { ...FULL_TASK, project: "ghost" };
    wrap({
      task: ghostTask,
      projects: deriveProjectScopes(operations, [ghostTask]),
    });
    // Header resolves the synthesized code, not the raw slug
    expect(screen.getByTestId("edit-panel-op")).toHaveTextContent("GHOST");
    await userEvent.click(screen.getByRole("button", { name: /Project$/ }));
    expect(screen.getByRole("option", { name: "GHOST" })).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Operation Alpha" }),
    ).toBeInTheDocument();
  });

  it("renders neutral cycle state labels and omits unavailable Closed cycles", async () => {
    // FULL_TASK is in C-01, not C-00 (CLOSED)
    wrap({
      task: FULL_TASK,
      projects: PROJECT_SCOPES,
      cycles: BOARD_FIXTURE_WITH_CLOSED_CYCLE.cycles,
    });
    await userEvent.click(screen.getByRole("button", { name: /Cycle/ }));
    expect(
      screen.getByRole("option", { name: "C-01 (Active)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "C-02 (Planned)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "C-00 (Closed)" }),
    ).not.toBeInTheDocument();
  });

  it("renders the current Closed cycle with a neutral state label", async () => {
    // A closed Cycle must remain representable when it is the current value.
    wrap({
      task: SEALED_IN_CLOSED_CYCLE_TASK,
      projects: PROJECT_SCOPES,
      cycles: BOARD_FIXTURE_WITH_CLOSED_CYCLE.cycles,
    });
    const trigger = screen.getByRole("button", { name: /Cycle/ });
    expect(trigger).toHaveTextContent("C-00 (Closed)");
    await userEvent.click(trigger);
    expect(
      screen.getByRole("option", { name: "C-00 (Closed)" }),
    ).toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Checklist — read-only (decision 7)
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — checklist read-only", () => {
  it("shows the 'd of total done' hint text", () => {
    wrap();
    // FULL_TASK has checks: [2, 5]
    expect(screen.getByText("2 of 5 done")).toBeInTheDocument();
  });

  it("shows the 'No items' hint when checks is empty", () => {
    wrap({ task: { ...FULL_TASK, checks: [] } });
    expect(screen.getByText("No items")).toBeInTheDocument();
  });

  it("renders OPEN PAGE → button", () => {
    wrap();
    expect(screen.getByTestId("edit-panel-open-page")).toBeInTheDocument();
  });

  it("shows the read-only page body last, under Related page", () => {
    wrap();
    const body = screen.getByTestId("edit-panel-body");
    expect(body).toHaveTextContent("tasks/t-full.md");
    const link = screen.getByTestId("edit-panel-link");
    expect(
      link.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("opens a body link to a board task as that task's card", async () => {
    const onOpenPage = vi.fn();
    const other = BOARD_FIXTURE.tasks[0];
    assert(other);
    bodyLinkTarget.path = other.path;
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ onOpenPage });

    await userEvent.click(screen.getByRole("button", { name: "body link" }));

    expect(useBoardStore.getState().editTaskId).toBe(other.id);
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it("opens a body link to any other page in the Folio", async () => {
    const onOpenPage = vi.fn();
    bodyLinkTarget.path = "notes/design.md";
    wrap({ onOpenPage });

    await userEvent.click(screen.getByRole("button", { name: "body link" }));

    expect(onOpenPage).toHaveBeenCalledWith("notes/design.md");
  });

  it("OPEN PAGE → calls onOpenPage with task.path", async () => {
    const onOpenPage = vi.fn();
    wrap({ onOpenPage });
    await userEvent.click(screen.getByTestId("edit-panel-open-page"));
    expect(onOpenPage).toHaveBeenCalledWith("tasks/t-full.md");
  });

  it("does NOT render checklist stepper buttons (no +/- for done/total)", () => {
    wrap();
    // No + or − stepper buttons — the prototype had them but we deviate
    expect(screen.queryByText("−")).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Immediate patches (radios/selects)
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — immediate patches", () => {
  it("rendered status labels preserve the raw PATCH status", async () => {
    const stub = makeStub();
    wrap({ fetchStub: stub, seedBoard: true });
    const status = screen.getByRole("radiogroup", {
      name: "Status",
    });
    const review = within(status).getByRole("radio", { name: "Review" });

    await userEvent.click(review);

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ status: "REVIEW" });
    });
  });

  it("rendered priority labels preserve the raw PATCH priority", async () => {
    const stub = makeStub();
    wrap({ fetchStub: stub, seedBoard: true });
    const priority = screen.getByRole("radiogroup", { name: "Priority" });
    const critical = within(priority).getByRole("radio", {
      name: "P0 Critical",
    });

    await userEvent.click(critical);

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ priority: "P0" });
    });
  });

  it("choosing a task type PATCHes it immediately; None PATCHes null", async () => {
    const stub = makeStub();
    wrap({
      task: { ...FULL_TASK, task_type: "FEATURE" },
      fetchStub: stub,
      seedBoard: true,
    });
    const typeGroup = screen.getByRole("radiogroup", { name: "Type" });
    expect(
      within(typeGroup).getByRole("radio", { name: "Feature" }),
    ).toBeChecked();

    const patchBodies = () =>
      stub.mock.calls
        .filter(([, opts]) => opts?.method === "PATCH")
        .map(([, opts]) => {
          const raw = opts?.body;
          assert(typeof raw === "string");
          const body: unknown = JSON.parse(raw);
          return body;
        });

    await userEvent.click(
      within(typeGroup).getByRole("radio", { name: "Fix" }),
    );
    await waitFor(() => {
      expect(patchBodies()).toContainEqual({ task_type: "FIX" });
    });

    await userEvent.click(
      within(typeGroup).getByRole("radio", { name: "None" }),
    );
    await waitFor(() => {
      expect(patchBodies()).toContainEqual({ task_type: null });
    });
  });

  it("cycle select BACKLOG fires PATCH {cycle: null}", async () => {
    const stub = makeStub();
    // Task has cycle C-01 so selecting BACKLOG is a change
    wrap({ task: FULL_TASK, fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByRole("button", { name: /Cycle/ }));
    await userEvent.click(screen.getByRole("option", { name: "Backlog" }));

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ cycle: null });
    });
  });

  it("rendered cycle state labels preserve the raw PATCH cycle code", async () => {
    const stub = makeStub();
    wrap({ task: FULL_TASK, fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByRole("button", { name: /Cycle/ }));
    await userEvent.click(
      screen.getByRole("option", { name: "C-02 (Planned)" }),
    );

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ cycle: "C-02" });
    });
  });

  it("project UNFILED select fires PATCH {project: ''}", async () => {
    const stub = makeStub();
    wrap({ task: FULL_TASK, fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByRole("button", { name: /Project$/ }));
    await userEvent.click(screen.getByRole("option", { name: "No project" }));

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      // "" is the wire sentinel for "clear project → UNFILED"
      expect(body).toMatchObject({ project: "" });
    });
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Debounced patches (text inputs, 300ms)
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — debounced patches", () => {
  it("title edit fires PATCH {title} after 300ms debounce", async () => {
    vi.useFakeTimers();
    const stub = makeStub();
    wrap({ fetchStub: stub, seedBoard: true });

    const titleInput = screen.getByTestId("edit-panel-title");

    // Use fireEvent (not userEvent) — avoids the userEvent internal tick loop
    // that stalls when fake timers are active.
    act(() => {
      fireEvent.change(titleInput, { target: { value: "UPDATED TITLE" } });
    });

    // No PATCH yet (debounce hasn't fired)
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
    ).toHaveLength(0);

    // Advance past the 300ms debounce and flush microtasks
    await act(async () => {
      vi.advanceTimersByTime(350);
    });

    const patchCalls = stub.mock.calls.filter(
      ([, opts]) => opts?.method === "PATCH",
    );
    expect(patchCalls.length).toBeGreaterThan(0);
    const requestBody = patchCalls[0]?.[1]?.body;
    assert(typeof requestBody === "string");
    const body: unknown = JSON.parse(requestBody);
    expect(body).toMatchObject({ title: "UPDATED TITLE" });
  });

  it("start edit fires PATCH {start} after 300ms debounce", async () => {
    vi.useFakeTimers();
    const stub = makeStub();
    wrap({ fetchStub: stub, seedBoard: true });

    const startInput = screen.getByTestId("edit-panel-start");

    act(() => {
      fireEvent.change(startInput, { target: { value: "2026-08-02" } });
    });

    // No PATCH yet (debounce hasn't fired)
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
    ).toHaveLength(0);

    // Advance past the 300ms debounce and flush microtasks
    await act(async () => {
      vi.advanceTimersByTime(350);
    });

    const patchCalls = stub.mock.calls.filter(
      ([, opts]) => opts?.method === "PATCH",
    );
    expect(patchCalls.length).toBeGreaterThan(0);
    const requestBody = patchCalls[0]?.[1]?.body;
    assert(typeof requestBody === "string");
    const body: unknown = JSON.parse(requestBody);
    expect(body).toEqual({ start: "2026-08-02" });
  });

  it("flushes a pending title edit when the panel closes before the debounce fires", async () => {
    vi.useFakeTimers();
    const stub = makeStub();
    const { unmount } = wrap({ fetchStub: stub, seedBoard: true });

    act(() => {
      fireEvent.change(screen.getByTestId("edit-panel-title"), {
        target: { value: "FLUSHED TITLE" },
      });
    });

    // No PATCH yet — the 300ms debounce has not elapsed
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
    ).toHaveLength(0);

    // Close the panel (Escape/✕/scrim all unmount it) WITHOUT advancing timers
    await act(async () => {
      unmount();
    });

    // The pending edit must be flushed, not dropped
    const patchCalls = stub.mock.calls.filter(
      ([, opts]) => opts?.method === "PATCH",
    );
    expect(patchCalls.length).toBe(1);
    const requestBody = patchCalls[0]?.[1]?.body;
    assert(typeof requestBody === "string");
    const body: unknown = JSON.parse(requestBody);
    expect(body).toMatchObject({ title: "FLUSHED TITLE" });
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Hold toggle
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — hold toggle", () => {
  it("hold toggle ON fires PATCH {hold: 'BLOCKED'}", async () => {
    const stub = makeStub();
    // Task starts with hold: null
    wrap({
      task: { ...FULL_TASK, hold: null },
      fetchStub: stub,
      seedBoard: true,
    });

    await userEvent.click(screen.getByTestId("edit-panel-hold-toggle"));

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ hold: "BLOCKED" });
    });
  });

  it("hold toggle OFF fires PATCH {hold: null}", async () => {
    const stub = makeStub(HELD_TASK);
    wrap({ task: HELD_TASK, fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByTestId("edit-panel-hold-toggle"));

    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ hold: null });
    });
  });

  it("holds with BLOCKED and focuses the reason input selected", async () => {
    const stub = makeStub();
    const { rerender, qc } = wrap({
      task: { ...FULL_TASK, hold: null },
      fetchStub: stub,
      seedBoard: true,
    });

    // Click toggle to turn hold on
    await userEvent.click(screen.getByTestId("edit-panel-hold-toggle"));

    // Verify the PATCH is sent with just "BLOCKED"
    await waitFor(() => {
      const patchCalls = stub.mock.calls.filter(
        ([, opts]) => opts?.method === "PATCH",
      );
      expect(patchCalls.length).toBeGreaterThan(0);
      const requestBody = patchCalls[0]?.[1]?.body;
      assert(typeof requestBody === "string");
      const body: unknown = JSON.parse(requestBody);
      expect(body).toMatchObject({ hold: "BLOCKED" });
    });

    // Re-render with task.hold = "BLOCKED" (optimistic board state)
    const updatedTask = { ...FULL_TASK, hold: "BLOCKED" };
    rerender(
      <QueryClientProvider client={qc}>
        <TaskEditPanel
          task={updatedTask}
          tasks={BOARD_FIXTURE.tasks}
          projects={PROJECT_SCOPES}
          cycles={cycles}
          colLabel={NEUTRAL_COL_LABEL}
          onClose={vi.fn()}
          onOpenPage={vi.fn()}
          onOpenDossier={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const reason = screen.getByTestId(
      "edit-panel-hold-reason",
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(reason);
    expect(reason.selectionStart).toBe(0);
    expect(reason.selectionEnd).toBe("BLOCKED".length);
  });

  it("keeps the blocker reason editable and PATCHes the existing hold field", async () => {
    vi.useFakeTimers();
    const stub = makeStub(HELD_TASK);
    wrap({ task: HELD_TASK, fetchStub: stub, seedBoard: true });

    act(() => {
      fireEvent.change(screen.getByRole("textbox", { name: "Blocker" }), {
        target: { value: "Waiting on vendor" },
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });

    const patchCall = stub.mock.calls.find(
      ([, opts]) => opts?.method === "PATCH",
    );
    expect(JSON.parse(patchCall?.[1]?.body as string)).toEqual({
      hold: "Waiting on vendor",
    });
  });

  it("does NOT focus the reason input when opening panel on an already-held task", () => {
    wrap({ task: HELD_TASK });
    const reason = screen.getByTestId(
      "edit-panel-hold-reason",
    ) as HTMLInputElement;
    // Focus should be on the panel itself (tabIndex=-1), not on the reason input
    expect(document.activeElement).not.toBe(reason);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Archive two-step
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — archive two-step", () => {
  it("shows the approved idle archive and save feedback", () => {
    wrap();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(screen.getByText("Changes saved automatically")).toBeInTheDocument();
  });

  it("first click shows the archive confirmation without sending DELETE", async () => {
    const stub = makeStub();
    wrap({ fetchStub: stub });

    await userEvent.click(screen.getByTestId("edit-panel-archive"));

    expect(
      screen.getByRole("button", { name: "Confirm archive" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("edit-panel-archive")).not.toBeInTheDocument();
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
  });

  it("accepts the 201 summary, sends no legacy query parameters, and closes", async () => {
    const stub = makeStub();
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByTestId("edit-panel-archive"));
    await userEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
    });
    const deleteCall = stub.mock.calls.find(
      ([, opts]) => opts?.method === "DELETE",
    );
    const url = new URL(deleteCall?.[0] as string, "http://localhost");
    expect(url.pathname).toContain("t-full.md");
    expect(url.search).toBe("");
    await waitFor(() => {
      expect(useBoardStore.getState().editTaskId).toBeNull();
    });
  });

  it("awaits an in-flight immediate PATCH before sending DELETE", async () => {
    let resolvePatch!: (response: Response) => void;
    const patchGate = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });
    const fallback = makeStub();
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") return patchGate;
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByTestId("edit-panel-priority-P0"));
    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
      ).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
    expect(useBoardStore.getState().editTaskId).toBe(FULL_TASK.id);
    expect(screen.getByRole("button", { name: "Archiving…" })).toBeDisabled();
    expect(screen.getByText("Moving to Rubbish Bin…")).toBeInTheDocument();

    resolvePatch(
      new Response(JSON.stringify({ ...FULL_TASK, priority: "P0" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
      expect(useBoardStore.getState().editTaskId).toBeNull();
    });
  });

  it("archives the latest path returned by a gated operation PATCH", async () => {
    let resolvePatch!: (response: Response) => void;
    const patchGate = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });
    const fallback = makeStub();
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") return patchGate;
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByRole("button", { name: /Project$/ }));
    await userEvent.click(
      screen.getByRole("option", { name: "Operation Beta" }),
    );
    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
      ).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);

    resolvePatch(
      new Response(
        JSON.stringify({
          ...FULL_TASK,
          project: "beta",
          path: "tasks/beta/t-full.md",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
    });
    const deleteCall = stub.mock.calls.find(
      ([, opts]) => opts?.method === "DELETE",
    );
    const url = new URL(deleteCall?.[0] as string, "http://localhost");
    expect(url.pathname).toBe("/api/vault/pages/tasks/beta/t-full.md");
  });

  it("keeps the task open when an immediate PATCH rejects", async () => {
    const fallback = makeStub();
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByTestId("edit-panel-priority-P0"));
    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
      ).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(screen.getByTestId("edit-panel-archive")).toBeEnabled();
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
    expect(useBoardStore.getState().editTaskId).toBe(FULL_TASK.id);
  });

  it("does not let an unchanged hold reason clear a failed hold toggle", async () => {
    const fallback = makeStub(HELD_TASK);
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: HELD_TASK.id });
    const { qc } = wrap({
      task: HELD_TASK,
      fetchStub: stub,
      seedBoard: true,
    });
    const observedHolds: Array<string | null | undefined> = [];
    const unsubscribe = qc.getQueryCache().subscribe(() => {
      const board = qc.getQueryData<BoardResponse>(queryKeys.board.all);
      observedHolds.push(
        board?.tasks.find((candidate) => candidate.id === HELD_TASK.id)?.hold,
      );
    });

    fireEvent.click(screen.getByTestId("edit-panel-hold-toggle"));

    await waitFor(() => {
      expect(observedHolds).toContain(null);
      expect(observedHolds.at(-1)).toBe(HELD_TASK.hold);
    });

    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(screen.getByTestId("edit-panel-archive")).toBeEnabled();
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
    expect(useBoardStore.getState().editTaskId).toBe(HELD_TASK.id);
    unsubscribe();
  });

  it("awaits the pending debounced PATCH before sending DELETE", async () => {
    let resolvePatch!: (response: Response) => void;
    const patchGate = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });
    let patchCount = 0;
    const stub = vi.fn((_url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) return patchGate;
        return Promise.resolve(
          new Response(
            JSON.stringify({ ...FULL_TASK, assignee: "TRAILING EDIT" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      if (opts?.method === "DELETE") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              archive_url: null,
              deleted_at: "2026-08-14T10:00:00Z",
              item_id: "rubbish-1",
              kind: "TASK",
              original_path: FULL_TASK.path,
              page_id: FULL_TASK.id,
              title: "SAVED BEFORE ARCHIVE",
            }),
            {
              status: 201,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(BOARD_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: "SAVED BEFORE ARCHIVE" },
    });
    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
      ).toHaveLength(1);
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
    expect(useBoardStore.getState().editTaskId).toBe(FULL_TASK.id);
    expect(screen.getByTestId("edit-panel-assignee")).toBeDisabled();
    await userEvent.type(
      screen.getByTestId("edit-panel-assignee"),
      "TRAILING EDIT",
    );

    resolvePatch(
      new Response(
        JSON.stringify({ ...FULL_TASK, title: "SAVED BEFORE ARCHIVE" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
    ).toHaveLength(1);
    const patchOrder =
      stub.mock.invocationCallOrder[
        stub.mock.calls.findIndex(([, opts]) => opts?.method === "PATCH")
      ];
    const deleteOrder =
      stub.mock.invocationCallOrder[
        stub.mock.calls.findIndex(([, opts]) => opts?.method === "DELETE")
      ];
    expect(patchOrder).toBeLessThan(deleteOrder);
    await waitFor(() => {
      expect(useBoardStore.getState().editTaskId).toBeNull();
    });
  });

  it("keeps the task open and does not archive when the pending save fails", async () => {
    const stub = vi.fn((_url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      if (opts?.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify(BOARD_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: "UNSAVED TITLE" },
    });
    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(screen.getByTestId("edit-panel-archive")).toBeEnabled();
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);
    expect(useBoardStore.getState().editTaskId).toBe(FULL_TASK.id);
  });

  it("archives without another PATCH after a failed title edit is reverted", async () => {
    const fallback = makeStub();
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: "FAILED TITLE" },
    });
    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));
    await waitFor(() => {
      expect(screen.getByTestId("edit-panel-archive")).toBeEnabled();
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
    ).toHaveLength(0);

    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: FULL_TASK.title },
    });
    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
      expect(useBoardStore.getState().editTaskId).toBeNull();
    });
    expect(
      stub.mock.calls.filter(([, opts]) => opts?.method === "PATCH"),
    ).toHaveLength(1);
  });

  it("retries the unsaved PATCH before archiving after a save failure", async () => {
    let patchAttempts = 0;
    const stub = vi.fn((_url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        patchAttempts += 1;
        if (patchAttempts === 1) {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ ...FULL_TASK, title: "RETRY THIS TITLE" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      if (opts?.method === "DELETE") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              archive_url: null,
              deleted_at: "2026-08-14T10:00:00Z",
              item_id: "rubbish-1",
              kind: "TASK",
              original_path: FULL_TASK.path,
              page_id: FULL_TASK.id,
              title: "RETRY THIS TITLE",
            }),
            {
              status: 201,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(BOARD_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    fireEvent.change(screen.getByTestId("edit-panel-title"), {
      target: { value: "RETRY THIS TITLE" },
    });
    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));
    await waitFor(() => {
      expect(screen.getByTestId("edit-panel-archive")).toBeEnabled();
    });

    fireEvent.click(screen.getByTestId("edit-panel-archive"));
    fireEvent.click(screen.getByTestId("edit-panel-archive-confirm"));

    await waitFor(() => {
      expect(patchAttempts).toBe(2);
      expect(
        stub.mock.calls.filter(([, opts]) => opts?.method === "DELETE"),
      ).toHaveLength(1);
      expect(useBoardStore.getState().editTaskId).toBeNull();
    });
  });

  it("reports an archive failure with action-specific feedback", async () => {
    const fallback = makeStub();
    const stub = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return fallback(url, opts);
    });
    useBoardStore.setState({ editTaskId: FULL_TASK.id });
    wrap({ fetchStub: stub, seedBoard: true });

    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm archive" }),
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn’t archive task"),
    );
    expect(useBoardStore.getState().editTaskId).toBe(FULL_TASK.id);
  });

  it("armed Confirm archive auto-disarms after 3s", async () => {
    vi.useFakeTimers();
    wrap();

    act(() => {
      fireEvent.click(screen.getByTestId("edit-panel-archive"));
    });
    expect(
      screen.getByTestId("edit-panel-archive-confirm"),
    ).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(3100);
    });

    expect(
      screen.queryByTestId("edit-panel-archive-confirm"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("edit-panel-archive")).toBeInTheDocument();
  });

  it("pointer-leave of the footer disarms a pending archive", async () => {
    wrap();

    await userEvent.click(screen.getByTestId("edit-panel-archive"));
    expect(
      screen.getByTestId("edit-panel-archive-confirm"),
    ).toBeInTheDocument();

    fireEvent.pointerLeave(screen.getByTestId("edit-panel-foot"));

    expect(
      screen.queryByTestId("edit-panel-archive-confirm"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("edit-panel-archive")).toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Scrim + escape close
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — undimmed dock and escape close", () => {
  it("Escape key calls onClose", async () => {
    const onClose = vi.fn();
    wrap({ onClose });
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clicking the ✕ close button calls onClose", async () => {
    const onClose = vi.fn();
    wrap({ onClose });
    await userEvent.click(screen.getByTestId("edit-panel-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clicking the panel itself does NOT call onClose", async () => {
    const onClose = vi.fn();
    wrap({ onClose });
    await userEvent.click(screen.getByTestId("edit-panel"));
    expect(onClose).not.toHaveBeenCalled();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Non-modal focus management
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — non-modal focus management", () => {
  it("allows keyboard focus back to the board while the editor stays open", async () => {
    const onClose = vi.fn();
    const boardAction = document.createElement("button");
    boardAction.textContent = "Another card";
    document.body.appendChild(boardAction);
    try {
      wrap({ task: HELD_TASK, onClose });
      const panel = screen.getByRole("dialog", { name: "Edit task" });
      expect(panel).not.toHaveAttribute("aria-modal", "true");
      await userEvent.tab({ shift: true });
      expect(document.activeElement).toBe(boardAction);
      await userEvent.click(boardAction);
      expect(onClose).not.toHaveBeenCalled();
      expect(panel).toBeInTheDocument();
    } finally {
      boardAction.remove();
    }
  });

  it("restores focus to the opener element when the panel unmounts", async () => {
    const opener = document.createElement("button");
    opener.textContent = "open panel";
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const { unmount } = wrap();
    // Opening the panel must move focus into it, off the opener.
    expect(document.activeElement).not.toBe(opener);

    await act(async () => {
      unmount();
    });

    // FocusScope's restoreFocus schedules the actual .focus() call inside a
    // requestAnimationFrame (only fires once focus has fallen through to
    // <body>), so the assertion must poll rather than check synchronously.
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    opener.remove();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Dossier link
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — dossier link", () => {
  it("OPEN → calls onOpenDossier with task.link", async () => {
    const onOpenDossier = vi.fn();
    wrap({ onOpenDossier });
    await userEvent.click(screen.getByTestId("edit-panel-open-dossier"));
    expect(onOpenDossier).toHaveBeenCalledWith("tasks/alpha-dossier");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Blockers
// ══════════════════════════════════════════════════════════════════════════════

describe("TaskEditPanel — blockers", () => {
  // TSK-0001 (t1) is In Progress: an open blocker. TSK-0002 (t2) is Inbox.
  const WAITER: BoardTask = {
    ...FULL_TASK,
    id: "t-wait",
    code: "TSK-0050",
    status: "TRIAGE",
    blocked_by: ["TSK-0001", "TSK-GONE"],
    blocks: ["TSK-0002"],
    blocked: true,
  };
  const T2_BLOCKED_BY_WAITER: BoardTask = {
    ...BOARD_FIXTURE.tasks[1],
    blocked_by: ["TSK-0050"],
  };
  const boardTasks = [
    BOARD_FIXTURE.tasks[0],
    T2_BLOCKED_BY_WAITER,
    ...BOARD_FIXTURE.tasks.slice(2),
    WAITER,
  ];

  function patchBodies(stub: ReturnType<typeof vi.fn>) {
    return stub.mock.calls
      .filter(([, opts]) => opts?.method === "PATCH")
      .map(([url, opts]) => [url, JSON.parse(opts.body as string)]);
  }

  it("lists blockers and blocked tasks as chips; dangling codes read as gone", () => {
    wrap({ task: WAITER, boardTasks });
    const blockedBy = screen.getByTestId("edit-panel-blocked-by");
    expect(within(blockedBy).getByText("TSK-0001")).toBeInTheDocument();
    expect(within(blockedBy).getByText("TSK-GONE")).toHaveClass("line-through");
    const blocks = screen.getByTestId("edit-panel-blocks");
    expect(within(blocks).getByText("TSK-0002")).toBeInTheDocument();
  });

  it("adding a blocker PATCHes this task's full blocked_by list", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });
    const user = userEvent.setup();

    await user.type(
      screen.getByRole("combobox", { name: "Add blocker" }),
      "Beta",
    );
    await user.click(await screen.findByRole("option", { name: /TSK-0003/ }));

    await waitFor(() =>
      expect(patchBodies(stub)).toEqual([
        [
          "/api/vault/board/tasks/t-wait",
          { blocked_by: ["TSK-0001", "TSK-GONE", "TSK-0003"] },
        ],
      ]),
    );
  });

  it("the blocker picker excludes this task and blockers already listed", async () => {
    wrap({ task: WAITER, boardTasks });
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Add blocker" }));
    expect(
      await screen.findByRole("option", { name: /TSK-0003/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /TSK-0001/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /TSK-0050/ })).toBeNull();
  });

  it("removing a blocker PATCHes this task without it", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });

    await userEvent.click(
      screen.getByRole("button", { name: "Remove blocker TSK-GONE" }),
    );

    await waitFor(() =>
      expect(patchBodies(stub)).toEqual([
        ["/api/vault/board/tasks/t-wait", { blocked_by: ["TSK-0001"] }],
      ]),
    );
  });

  it("adding a blocked task PATCHes the other task's blocked_by", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });
    const user = userEvent.setup();

    await user.type(
      screen.getByRole("combobox", { name: "Add blocked task" }),
      "TSK-0004",
    );
    await user.click(await screen.findByRole("option", { name: /TSK-0004/ }));

    await waitFor(() =>
      expect(patchBodies(stub)).toEqual([
        ["/api/vault/board/tasks/t4", { blocked_by: ["TSK-0050"] }],
      ]),
    );
  });

  it("removing a blocked task PATCHes the other task without this code", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });

    await userEvent.click(
      screen.getByRole("button", { name: "Remove blocked task TSK-0002" }),
    );

    await waitFor(() =>
      expect(patchBodies(stub)).toEqual([
        ["/api/vault/board/tasks/t2", { blocked_by: [] }],
      ]),
    );
  });

  it("shows the server's 400 message inline under the field", async () => {
    const stub = vi.fn((_url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: 400,
              error: "blocker cycle: TSK-0050 → TSK-0003 → TSK-0050",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(BOARD_FIXTURE),
      } as Response);
    });
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });
    const user = userEvent.setup();

    await user.type(
      screen.getByRole("combobox", { name: "Add blocker" }),
      "Beta",
    );
    await user.click(await screen.findByRole("option", { name: /TSK-0003/ }));

    const blockedBy = screen.getByTestId("edit-panel-blocked-by");
    expect(
      await within(blockedBy).findByText(
        "blocker cycle: TSK-0050 → TSK-0003 → TSK-0050",
      ),
    ).toBeInTheDocument();
  });

  it("warns before starting a task with open blockers; Cancel keeps the status", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });
    const status = screen.getByRole("radiogroup", { name: "Status" });

    await userEvent.click(
      within(status).getByRole("radio", { name: "In Progress" }),
    );

    const dialog = await screen.findByTestId("start-warning");
    expect(within(dialog).getByText("TSK-0001")).toBeInTheDocument();
    expect(within(dialog).queryByText("TSK-GONE")).toBeNull();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );

    expect(screen.queryByTestId("start-warning")).toBeNull();
    expect(patchBodies(stub)).toEqual([]);
  });

  it("Start anyway sends the status PATCH", async () => {
    const stub = makeStub(WAITER);
    wrap({ task: WAITER, boardTasks, fetchStub: stub, seedBoard: true });
    const status = screen.getByRole("radiogroup", { name: "Status" });

    await userEvent.click(
      within(status).getByRole("radio", { name: "In Progress" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Start anyway" }),
    );

    await waitFor(() =>
      expect(patchBodies(stub)).toEqual([
        ["/api/vault/board/tasks/t-wait", { status: "FIELD" }],
      ]),
    );
  });
});
