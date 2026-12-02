import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WeekProgress } from "#/components/codex/WeekProgress";

describe("WeekProgress", () => {
  it("renders the week label, accessible progress bar, and percentage", () => {
    render(<WeekProgress week={49} progress={22} />);

    expect(screen.getByText("Week 49")).toBeVisible();
    const bar = screen.getByRole("progressbar", { name: "Week 49 progress" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", "22");
    expect(bar.firstElementChild).toHaveStyle({ width: "22%" });

    const pct = screen.getByText("22%");
    expect(pct).toBeVisible();
    expect(pct).toHaveClass("tabular-nums");
  });

  it("clamps out-of-range progress values to 0..100", () => {
    const { rerender } = render(<WeekProgress week={1} progress={-5} />);
    const bar = screen.getByRole("progressbar", { name: "Week 1 progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar.firstElementChild).toHaveStyle({ width: "0%" });
    expect(screen.getByText("0%")).toBeVisible();

    rerender(<WeekProgress week={52} progress={120} />);
    const fullBar = screen.getByRole("progressbar", {
      name: "Week 52 progress",
    });
    expect(fullBar).toHaveAttribute("aria-valuenow", "100");
    expect(fullBar.firstElementChild).toHaveStyle({ width: "100%" });
    expect(screen.getByText("100%")).toBeVisible();
  });
});
