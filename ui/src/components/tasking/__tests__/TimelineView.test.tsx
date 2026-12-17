/**
 * TimelineView tests.
 *
 * Fixture strategy:
 *   BOARD_FIXTURE tasks have no `due` date → all unscheduled.
 *   TL_FIXTURE_* provide dated tasks/cycles for timeline-specific assertions.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardCycle, BoardOperation, BoardTask } from "#/api/board";
import { useBoardStore } from "#/store/board";
import { BoardDay } from "../board-presentation";
import { deriveProjectScopes } from "../board-projects";
import { TimelineView } from "../TimelineView";
import {
  BOARD_FIXTURE,
  FIXTURE_COL_LABEL,
  NO_SLUG_OP,
  stubBoardFetch,
} from "./fixtures";

// ── fixture helpers ───────────────────────────────────────────────────────────

/** Two cycles with real dates — used for window + band tests. */
const TL_CYCLES: BoardCycle[] = [
  {
    id: "cyc-tl-1",
    code: "C-01",
    label: "Cycle 01",
    state: "ACTIVE",
    path: "tasks/c-01.md",
    start: "2026-05-26",
    end: "2026-06-08",
    goal: null,
  },
  {
    id: "cyc-tl-2",
    code: "C-02",
    label: "Cycle 02",
    state: "PLANNED",
    path: "tasks/c-02.md",
    start: "2026-06-09",
    end: "2026-06-22",
    goal: null,
  },
];

const TL_OPS: BoardOperation[] = [
  {
    id: "op-alpha",
    code: "OPS-1",
    name: "Operation Alpha",
    health: "GREEN",
    path: "tasks/ops-1.md",
    project: "alpha",
    lead: "Kit",
    target: "2026-Q3",
    dossier: null,
    note: null,
  },
  {
    id: "op-beta",
    code: "OPS-2",
    name: "Operation Beta",
    health: "AMBER",
    path: "tasks/ops-2.md",
    project: "beta",
    lead: "Alex",
    target: "2026-Q4",
    dossier: null,
    note: null,
  },
];

/** Project scopes for TL_OPS — what TaskingScreen threads to the view. */
const TL_SCOPES = deriveProjectScopes(TL_OPS, []);

/** Scheduled task for alpha operation */
const TL_TASK_ALPHA: BoardTask = {
  blocked_by: [],
  parent_epic: null,
  child_tasks: [],
  child_progress: [0, 0],
  blocks: [],
  blocked: false,
  id: "t-alpha-1",
  code: "TSK-0010",
  title: "Alpha Scheduled",
  body_excerpt: null,
  status: "FIELD",
  priority: "P1",
  project: "alpha",
  cycle: "C-01",
  due: "2026-06-08",
  start: "2026-06-01",
  tags: [],
  checks: [],
  path: "tasks/t-alpha-1.md",
  updated_at: "2026-06-01T00:00:00Z",
};

/** Scheduled task for beta operation */
const TL_TASK_BETA: BoardTask = {
  blocked_by: [],
  parent_epic: null,
  child_tasks: [],
  child_progress: [0, 0],
  blocks: [],
  blocked: false,
  id: "t-beta-1",
  code: "TSK-0011",
  title: "Beta Scheduled",
  body_excerpt: null,
  status: "TRIAGE",
  priority: "P2",
  project: "beta",
  cycle: "C-02",
  due: "2026-06-22",
  start: "2026-06-15",
  tags: [],
  checks: [],
  path: "tasks/t-beta-1.md",
  updated_at: "2026-06-02T00:00:00Z",
};

/** Unscheduled task (no due) */
const TL_TASK_UNSCHEDULED: BoardTask = {
  blocked_by: [],
  parent_epic: null,
  child_tasks: [],
  child_progress: [0, 0],
  blocks: [],
  blocked: false,
  id: "t-unsched",
  code: "TSK-0012",
  title: "Unscheduled Task",
  body_excerpt: null,
  status: "INTAKE",
  priority: "P3",
  project: "alpha",
  cycle: null,
  due: undefined,
  tags: [],
  checks: [],
  path: "tasks/t-unsched.md",
  updated_at: "2026-06-03T00:00:00Z",
};

/** UNFILED scheduled task (no project) */
const TL_TASK_UNFILED: BoardTask = {
  blocked_by: [],
  parent_epic: null,
  child_tasks: [],
  child_progress: [0, 0],
  blocks: [],
  blocked: false,
  id: "t-unfiled",
  code: "TSK-0013",
  title: "Unfiled Scheduled",
  body_excerpt: null,
  status: "INTAKE",
  priority: "P3",
  project: null,
  cycle: null,
  due: "2026-06-10",
  tags: [],
  checks: [],
  path: "tasks/t-unfiled.md",
  updated_at: "2026-06-04T00:00:00Z",
};

// ── render wrapper ────────────────────────────────────────────────────────────

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

// ── setup/teardown ────────────────────────────────────────────────────────────

beforeEach(() => {
  useBoardStore.setState({
    mode: "timeline",
    opFilter: "ALL",
    cycleSel: "",
    railOpen: true,
    editTaskId: null,
    taskModal: null,
    cycleModal: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ══════════════════════════════════════════════════════════════════════════════
// Empty state
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — empty state", () => {
  it("shows empty state when cycles have no dates", () => {
    const undatedCycles: BoardCycle[] = [
      { ...TL_CYCLES[0], start: null, end: null },
    ];
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={undatedCycles}
      />,
    );
    expect(screen.getByTestId("tl-empty")).toHaveTextContent(
      "No scheduled tasks",
    );
  });

  it("shows empty state when no tasks have a due date", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_UNSCHEDULED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-empty")).toBeInTheDocument();
  });

  it("shows empty state with empty tasks array", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-empty")).toBeInTheDocument();
  });

  it("shows empty state with empty cycles array", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={[]}
      />,
    );
    expect(screen.getByTestId("tl-empty")).toBeInTheDocument();
  });
});

describe("TimelineView — headings", () => {
  it("labels the task grouping axis by project", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByText("Project / task")).toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Axis bands
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — axis bands", () => {
  it("renders a band per dated cycle", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-band-C-01")).toBeInTheDocument();
    expect(screen.getByTestId("tl-band-C-02")).toBeInTheDocument();
  });

  it("ACTIVE cycle band shows cycle code in the band label", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const band = screen.getByTestId("tl-band-C-01");
    expect(band.textContent).toContain("C-01");
  });

  it("identifies active and planned cycles by their names and state", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-band-C-01")).toHaveTextContent(
      /Cycle 01.*Active/,
    );
    expect(screen.getByTestId("tl-band-C-02")).toHaveTextContent(
      /Cycle 02.*Planned/,
    );
  });

  it("band shows the cycle start day and state in words", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-band-C-01")).toHaveTextContent(
      "26 May · Active",
    );
    expect(screen.getByTestId("tl-band-C-02")).toHaveTextContent(
      "9 Jun · Planned",
    );
  });

  it("band dates use Sep, not ICU's en-GB Sept", () => {
    const septCycles: BoardCycle[] = [
      { ...TL_CYCLES[0], start: "2026-09-21", end: "2026-10-04" },
    ];
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[{ ...TL_TASK_ALPHA, due: "2026-09-25" }]}
        projects={TL_SCOPES}
        cycles={septCycles}
      />,
    );
    expect(screen.getByTestId("tl-band-C-01")).toHaveTextContent("21 Sep ·");
  });

  it("bands with undated cycles are skipped", () => {
    const mixedCycles: BoardCycle[] = [
      ...TL_CYCLES,
      {
        id: "cyc-nodates",
        code: "C-ND",
        label: "No Dates",
        state: "PLANNED",
        path: "tasks/c-nd.md",
        start: null,
        end: null,
        goal: null,
      },
    ];
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={mixedCycles}
      />,
    );
    expect(screen.queryByTestId("tl-band-C-ND")).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Operation grouping
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — operation groups", () => {
  it("renders only groups that have at least one scheduled task", () => {
    // Only alpha has a due date
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNSCHEDULED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-grp-alpha")).toBeInTheDocument();
    // beta has no scheduled tasks
    expect(screen.queryByTestId("tl-grp-beta")).not.toBeInTheDocument();
  });

  it("renders each group header as a level-2 heading with name and count", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading).toHaveTextContent("Operation Alpha");
    expect(heading).toHaveTextContent("1 scheduled");
  });

  it("renders both groups when both ops have scheduled tasks", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_BETA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-grp-alpha")).toBeInTheDocument();
    expect(screen.getByTestId("tl-grp-beta")).toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// UNFILED group
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — UNFILED group", () => {
  it("renders UNFILED group for tasks with null project", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNFILED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-grp-UNFILED")).toBeInTheDocument();
  });

  it("labels tasks with no matching project in plain language", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_UNFILED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: /No project/ }),
    ).toBeInTheDocument();
  });

  it("does not render UNFILED group when there are no unfiled scheduled tasks", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.queryByTestId("tl-grp-UNFILED")).not.toBeInTheDocument();
  });

  it("does not put a task whose slug has no operation in UNFILED", () => {
    const ghost: BoardTask = {
      ...TL_TASK_ALPHA,
      id: "t-ghost",
      project: "ghost",
    };
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[ghost]}
        projects={deriveProjectScopes(TL_OPS, [ghost])}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.queryByTestId("tl-grp-UNFILED")).not.toBeInTheDocument();
    const grp = screen.getByTestId("tl-grp-ghost");
    expect(grp).toHaveTextContent("GHOST");
    expect(grp.querySelector("[data-testid='tl-row-t-ghost']")).not.toBeNull();
  });

  it("a slug-less op yields no group and null-project tasks render once", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNFILED]}
        projects={deriveProjectScopes([...TL_OPS, NO_SLUG_OP], [])}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.queryByTestId("tl-grp-OPS-3")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("tl-row-t-unfiled")).toHaveLength(1);
  });

  it("UNFILED group appears after named operation groups", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNFILED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const body = screen.getByTestId("tl-root");
    const alphaGrp = screen.getByTestId("tl-grp-alpha");
    const unfiledGrp = screen.getByTestId("tl-grp-UNFILED");
    // UNFILED should appear after alpha
    const allGrps = body.querySelectorAll("[data-testid^='tl-grp-']");
    const alphaIdx = Array.from(allGrps).indexOf(alphaGrp);
    const unfiledIdx = Array.from(allGrps).indexOf(unfiledGrp);
    expect(unfiledIdx).toBeGreaterThan(alphaIdx);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Bar positioning
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — bar positioning", () => {
  it("positions a dated task within the padded cycle window", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );

    // The padded window is May 24–June 24 (31 days); the task is June 1–8.
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    expect(Number.parseFloat(bar.style.left)).toBeCloseTo((8 / 31) * 100);
    expect(Number.parseFloat(bar.style.width)).toBeCloseTo((7 / 31) * 100);
  });

  it("bar width is at least 2.5% (min-width guard)", () => {
    // Create a task with start === due (zero-duration range)
    const pointTask: BoardTask = {
      ...TL_TASK_ALPHA,
      id: "t-point",
      due: "2026-06-01",
      start: "2026-06-01",
    };
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[pointTask]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-point");
    expect(Number.parseFloat(bar.style.width)).toBeGreaterThanOrEqual(2.5);
  });

  it("bar shows the canonical status label and names the task", () => {
    wrap(
      <TimelineView
        colLabel={(id) => (id === "FIELD" ? "In Progress" : id)}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    expect(bar.textContent).toContain("In Progress");
    expect(bar).toHaveAccessibleName(
      "Edit TSK-0010: Alpha Scheduled, In Progress",
    );
  });

  it("a blocked task's bar reads Blocked instead of its status", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[{ ...TL_TASK_ALPHA, blocked: true }]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    expect(bar).toHaveTextContent("Blocked");
    expect(bar).toHaveAccessibleName("Edit TSK-0010: Alpha Scheduled, Blocked");
  });

  it("a bar shorter than five days carries its label outside the bar", () => {
    const shortTask: BoardTask = {
      ...TL_TASK_ALPHA,
      id: "t-short",
      start: "2026-06-01",
      due: "2026-06-03",
    };
    wrap(
      <TimelineView
        colLabel={(id) => (id === "FIELD" ? "In Progress" : id)}
        tasks={[shortTask]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-short");
    expect(bar.textContent).not.toContain("In Progress");
    const outside = screen.getByTestId("tl-label-t-short");
    expect(outside).toHaveTextContent("In Progress");
    expect(Number.parseFloat(outside.style.left)).toBeCloseTo(
      Number.parseFloat(bar.style.left) + Number.parseFloat(bar.style.width),
    );
  });

  it("keeps a short Done task and its label visible at the right boundary", () => {
    wrap(
      <TimelineView
        colLabel={() => "Done"}
        tasks={[
          {
            ...TL_TASK_ALPHA,
            start: "2026-06-24",
            due: "2026-06-24",
            status: "SEALED",
          },
        ]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    expect(bar).toHaveAccessibleName("Edit TSK-0010: Alpha Scheduled, Done");
    const left = Number.parseFloat(bar.style.left);
    expect(left + Number.parseFloat(bar.style.width)).toBeLessThanOrEqual(100);
    const label = screen.getByTestId("tl-label-t-alpha-1");
    expect(label).toHaveTextContent("Done");
    expect(Number.parseFloat(label.style.right)).toBeCloseTo(100 - left);
  });

  it("puts a clipped blocked task's label after the left boundary", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[
          {
            ...TL_TASK_ALPHA,
            start: "2026-05-01",
            due: "2026-05-25",
            blocked: true,
          },
        ]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-bar-t-alpha-1").style.left).toBe("0%");
    const label = screen.getByTestId("tl-label-t-alpha-1");
    expect(label).toHaveTextContent("Blocked");
    expect(Number.parseFloat(label.style.left)).toBeGreaterThan(0);
  });

  it("bar has title attribute set to task title", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    expect(bar).toHaveAttribute("title", "Alpha Scheduled");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Bar click → editTaskId
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — bar click", () => {
  it("clicking a bar sets editTaskId via store", async () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    await userEvent.click(bar);
    expect(useBoardStore.getState().editTaskId).toBe("t-alpha-1");
  });

  it("clicking a bar calls onEditTask override when provided", async () => {
    const spy = vi.fn();
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
        onEditTask={spy}
      />,
    );
    const bar = screen.getByTestId("tl-bar-t-alpha-1");
    await userEvent.click(bar);
    expect(spy).toHaveBeenCalledWith("t-alpha-1");
    // store should NOT be updated when override is provided
    expect(useBoardStore.getState().editTaskId).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// No-due footer
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — no-due footer", () => {
  it("shows approved no-due copy when tasks have no due date", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNSCHEDULED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const footer = screen.getByTestId("tl-foot");
    expect(footer).toBeInTheDocument();
    expect(footer).toHaveTextContent("1 without a due date");
    expect(footer).not.toHaveTextContent(/unscheduled/i);
  });

  it("counts every task without a due date", () => {
    const twoUnscheduled: BoardTask[] = [
      TL_TASK_UNSCHEDULED,
      {
        ...TL_TASK_UNSCHEDULED,
        id: "t-unsched-2",
        code: "TSK-0099",
        due: undefined,
      },
    ];
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, ...twoUnscheduled]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-foot")).toHaveTextContent(
      "2 without a due date",
    );
  });

  it("footer explains where tasks without due dates appear", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, TL_TASK_UNSCHEDULED]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-foot")).toHaveTextContent(
      "In Backlog or Inbox",
    );
  });

  it("does not render footer when all tasks are scheduled", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.queryByTestId("tl-foot")).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Slug outside the passed scopes
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — slug outside the passed scopes", () => {
  it("task whose slug has no scope in `projects` renders in no group", () => {
    // TaskingScreen always derives a scope for every task slug; a unit
    // caller that omits one is scoping the view, so the task is out of view
    // rather than mislabelled as No project.
    const orphanTask: BoardTask = {
      ...TL_TASK_ALPHA,
      id: "t-orphan",
      code: "TSK-0099",
      project: "orphan-unknown-project",
      due: "2026-06-10",
    };
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA, orphanTask]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.getByTestId("tl-grp-alpha")).toBeInTheDocument();
    expect(screen.queryByTestId("tl-grp-UNFILED")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tl-row-t-orphan")).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Calendar boundaries
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — calendar boundaries", () => {
  it("aligns adjacent cycles with no empty day between them", () => {
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const first = screen.getByTestId("tl-band-C-01");
    const second = screen.getByTestId("tl-band-C-02");
    expect(
      Number.parseFloat(first.style.left) +
        Number.parseFloat(first.style.width),
    ).toBeCloseTo(Number.parseFloat(second.style.left));
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Row order within group by start date
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — row order within group by start", () => {
  it("tasks within a group are sorted by start ascending", () => {
    // Later start date first in input — should come second in rendered output
    const laterTask: BoardTask = {
      ...TL_TASK_ALPHA,
      id: "t-alpha-later",
      code: "TSK-0020",
      due: "2026-06-22",
      start: "2026-06-15", // later than TL_TASK_ALPHA's start (2026-06-01)
    };
    const earlierTask = TL_TASK_ALPHA; // start: 2026-06-01

    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        // Pass laterTask first in the array — the view should still sort it after
        tasks={[laterTask, earlierTask]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );

    const grp = screen.getByTestId("tl-grp-alpha");
    const rows = grp.querySelectorAll("[data-testid^='tl-row-']");
    expect(rows.length).toBe(2);
    // earlier start should appear first
    expect(rows[0].getAttribute("data-testid")).toBe("tl-row-t-alpha-1");
    expect(rows[1].getAttribute("data-testid")).toBe("tl-row-t-alpha-later");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Today marker
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — today marker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks today on the axis when today falls inside the window", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T15:30:00"));
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    const marker = screen.getByTestId("tl-today");
    // Padded window May 24–June 24 (31 days); today is day 8.
    expect(Number.parseFloat(marker.style.left)).toBeCloseTo((8 / 31) * 100);
    expect(marker).toHaveTextContent("Today");
    expect(marker).toHaveAttribute("aria-current", "date");
    expect(marker).toHaveAttribute("datetime", "2026-06-01");
  });

  it("moves the current date to the final day at midnight without a task change", () => {
    const timeline = (
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
        onEditTask={vi.fn()}
      />
    );
    const { rerender } = render(
      <BoardDay.Provider value="2026-06-23">{timeline}</BoardDay.Provider>,
    );
    expect(screen.getByTestId("tl-today")).toHaveAttribute(
      "datetime",
      "2026-06-23",
    );
    rerender(
      <BoardDay.Provider value="2026-06-24">{timeline}</BoardDay.Provider>,
    );
    expect(screen.getByTestId("tl-today")).toHaveAttribute(
      "datetime",
      "2026-06-24",
    );
    rerender(
      <BoardDay.Provider value="2026-06-25">{timeline}</BoardDay.Provider>,
    );
    expect(screen.queryByTestId("tl-today")).toBeNull();
  });

  it("draws no today marker when today is outside the window", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00"));
    wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={[TL_TASK_ALPHA]}
        projects={TL_SCOPES}
        cycles={TL_CYCLES}
      />,
    );
    expect(screen.queryByTestId("tl-today")).not.toBeInTheDocument();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Token colours only (charcoal night theme must restyle every fill)
// ══════════════════════════════════════════════════════════════════════════════

describe("TimelineView — token colours", () => {
  it("no inline style carries a hex colour literal", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00"));
    const statuses = ["INTAKE", "TRIAGE", "FIELD", "REVIEW", "SEALED"];
    const tasks: BoardTask[] = [
      ...statuses.map((status, i) => ({
        ...TL_TASK_ALPHA,
        id: `t-hex-${status}`,
        code: `TSK-01${i}`,
        status,
        priority: `P${i % 4}`,
      })),
      { ...TL_TASK_BETA, hold: "Waiting on review", blocked: true },
      TL_TASK_UNFILED,
      TL_TASK_UNSCHEDULED,
    ];
    const cycles: BoardCycle[] = [
      ...TL_CYCLES,
      { ...TL_CYCLES[0], id: "cyc-closed", code: "C-00", state: "CLOSED" },
    ];
    const { container } = wrap(
      <TimelineView
        colLabel={FIXTURE_COL_LABEL}
        tasks={tasks}
        projects={TL_SCOPES}
        cycles={cycles}
      />,
    );
    vi.useRealTimers();
    const styled = Array.from(container.querySelectorAll("[style]"));
    expect(styled.length).toBeGreaterThan(0);
    const offenders = styled
      .map((el) => el.getAttribute("style") ?? "")
      .filter((style) => /#[0-9a-f]{3,8}\b/i.test(style));
    expect(offenders).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// TaskingScreen integration — timeline mode
// ══════════════════════════════════════════════════════════════════════════════

import type { BoardResponse } from "#/api/board";
import { TaskingScreen } from "../TaskingScreen";

/** Augmented board fixture with dated tasks for timeline integration tests. */
const TL_BOARD: BoardResponse = {
  ...BOARD_FIXTURE,
  cycles: TL_CYCLES,
  tasks: [
    {
      ...BOARD_FIXTURE.tasks[0],
      due: "2026-06-08",
      start: "2026-06-01",
    },
    {
      ...BOARD_FIXTURE.tasks[2],
      due: "2026-06-22",
      start: "2026-06-15",
    },
    // t2, t4, t5 remain without due dates
    BOARD_FIXTURE.tasks[1],
    BOARD_FIXTURE.tasks[3],
    BOARD_FIXTURE.tasks[4],
  ],
};

function renderScreen() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <TaskingScreen />
    </QueryClientProvider>,
  );
}

describe("TaskingScreen integration — timeline mode", () => {
  it("renders TimelineView root in timeline mode", async () => {
    useBoardStore.setState({ mode: "timeline" });
    stubBoardFetch(TL_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.getByTestId("tl-root")).toBeInTheDocument();
  });

  it("ALL ops: groups by all operations with scheduled tasks", async () => {
    useBoardStore.setState({ mode: "timeline", opFilter: "ALL" });
    stubBoardFetch(TL_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    // t1 → alpha; t3 → beta
    expect(screen.getByTestId("tl-grp-alpha")).toBeInTheDocument();
    expect(screen.getByTestId("tl-grp-beta")).toBeInTheDocument();
  });

  it("single op filter: only that op's tasks are shown", async () => {
    useBoardStore.setState({ mode: "timeline", opFilter: "alpha" });
    stubBoardFetch(TL_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.getByTestId("tl-grp-alpha")).toBeInTheDocument();
    expect(screen.queryByTestId("tl-grp-beta")).not.toBeInTheDocument();
  });

  it("shows empty state when mode is timeline but no tasks have due dates", async () => {
    useBoardStore.setState({ mode: "timeline" });
    stubBoardFetch(BOARD_FIXTURE); // no due dates in base fixture
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.getByTestId("tl-empty")).toBeInTheDocument();
  });

  it("shows no BodyPlaceholder placeholder text in timeline mode", async () => {
    useBoardStore.setState({ mode: "timeline" });
    stubBoardFetch(TL_BOARD);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    expect(screen.queryByText(/COMING SOON/)).not.toBeInTheDocument();
  });

  it("UNFILED opFilter: only unfiled tasks are shown (no named-op groups)", async () => {
    // TL_BOARD has t1 (alpha, due) and t3 (beta, due); t4 is null-project/undated.
    // Add a dated unfiled task to TL_BOARD so the timeline is non-empty.
    const unfiledDated: BoardTask = {
      blocked_by: [],
      parent_epic: null,
      child_tasks: [],
      child_progress: [0, 0],
      blocks: [],
      blocked: false,
      id: "t-unfiled-dated",
      code: "TSK-9999",
      title: "Unfiled Dated",
      body_excerpt: null,
      status: "INTAKE",
      priority: "P3",
      project: null,
      cycle: null,
      due: "2026-06-10",
      start: "2026-06-08",
      tags: [],
      checks: [],
      path: "tasks/t-unfiled-dated.md",
      updated_at: "2026-06-05T00:00:00Z",
    };
    const boardWithUnfiled: BoardResponse = {
      ...TL_BOARD,
      tasks: [...TL_BOARD.tasks, unfiledDated],
    };
    useBoardStore.setState({ mode: "timeline", opFilter: "UNFILED" });
    stubBoardFetch(boardWithUnfiled);
    renderScreen();
    await screen.findByRole("tab", { name: "Board" });
    // Unfiled group should exist
    expect(screen.getByTestId("tl-grp-UNFILED")).toBeInTheDocument();
    // Named operation groups should NOT exist (filtered out by TaskingScreen)
    expect(screen.queryByTestId("tl-grp-alpha")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tl-grp-beta")).not.toBeInTheDocument();
  });
});
