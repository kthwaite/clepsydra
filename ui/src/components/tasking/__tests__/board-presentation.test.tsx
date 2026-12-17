import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  BoardCalendar,
  ChecklistBar,
  TaskDueDate,
  TypeChip,
} from "../board-presentation";

it("marks open work overdue at local midnight without flagging finished work", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 11, 17, 23, 59, 59));
    render(
      <BoardCalendar>
        <TaskDueDate status="TRIAGE" due="2026-12-17" />
        <TaskDueDate status="SEALED" due="2026-12-17" />
      </BoardCalendar>,
    );
    expect(screen.getAllByText("Today")).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText("Overdue · 17 Dec")).toHaveAttribute(
      "datetime",
      "2026-12-17",
    );
    expect(screen.getByText("17 Dec")).not.toHaveTextContent("Overdue");
  } finally {
    vi.useRealTimers();
  }
});

describe("ChecklistBar", () => {
  it("renders percentage width and the incomplete color on its indicator", () => {
    render(
      <ChecklistBar
        percent={50}
        isComplete={false}
        className="h-[6px]"
        indicatorTestId="checklist-indicator"
      />,
    );

    expect(screen.getByTestId("checklist-indicator")).toHaveStyle({
      width: "50%",
      background: "var(--mute)",
    });
  });

  it("uses the completion color and permits an unlabelled indicator", () => {
    const { container } = render(
      <ChecklistBar percent={100} isComplete className="h-[4px]" />,
    );

    expect(container.querySelector("i")).toHaveStyle({
      width: "100%",
      background: "var(--accent)",
    });
  });
});

describe("TypeChip", () => {
  it("renders the task type text", () => {
    render(<TypeChip type="FEATURE" />);
    expect(screen.getByText("FEATURE")).toBeInTheDocument();
  });

  it("draws FIX in hot and other types in mute", () => {
    render(
      <>
        <TypeChip type="FIX" />
        <TypeChip type="SPIKE" />
      </>,
    );
    expect(screen.getByText("FIX")).toHaveStyle({ color: "var(--hot)" });
    expect(screen.getByText("SPIKE")).toHaveStyle({ color: "var(--mute)" });
  });

  it("renders nothing for an untyped task", () => {
    const { container } = render(<TypeChip type={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
