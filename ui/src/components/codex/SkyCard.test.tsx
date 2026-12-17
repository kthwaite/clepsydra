import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkyCard } from "./SkyCard";
import type { SkyData } from "./sky";

const SKY: SkyData = {
  instant: new Date("2026-10-22T12:00:00Z"),
  moon: {
    phaseName: "Waxing gibbous",
    glyph: "🌔",
    illumPct: 82,
    waxing: true,
    terminatorScaleX: 0.5,
    rise: "14:21",
    set: "01:07",
    nextFull: "26 Oct",
    nextNew: "9 Nov",
    distance: "384,400 km",
  },
  sunrise: "06:58",
  sunriseIsTomorrow: false,
  sunset: "18:52",
  lightLeft: "8 h 10 m",
  arc: { t: 0.3, x: 120, y: 20 },
  place: "Harbour",
};

describe("SkyCard", () => {
  it("keeps local sun times separate from the lunar ephemeris", () => {
    render(<SkyCard sky={SKY} hasLocation onEdit={() => {}} />);
    for (const [k, v] of [
      ["Moonrise", "14:21"],
      ["Moonset", "01:07"],
      ["Next full moon", "26 Oct"],
      ["Next new moon", "9 Nov"],
      ["Distance", "384,400 km"],
    ]) {
      const term = screen.getByText(k);
      expect(term.tagName).toBe("DT");
      expect(term.nextElementSibling).toHaveTextContent(v);
    }
    const sun = screen.getByRole("figure", { name: "Daylight" });
    expect(sun).toHaveTextContent("Sunrise 06:58");
    expect(sun).toHaveTextContent("Sunset 18:52");
    expect(sun).toHaveTextContent("8 h 10 m of daylight left");
  });

  it("shows only lunar readings beside Activity", () => {
    render(<SkyCard sky={SKY} hasLocation onEdit={vi.fn()} moonOnly />);
    expect(screen.queryByRole("figure", { name: "Daylight" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Waxing gibbous" }),
    ).toBeVisible();
    expect(screen.getByText("82%")).toBeVisible();
    expect(screen.getByText("26 Oct")).toBeVisible();
    expect(screen.getByText("9 Nov")).toBeVisible();
  });

  it("opens moon details from the disc", async () => {
    const onOpenMoon = vi.fn();
    const user = userEvent.setup();
    render(
      <SkyCard
        sky={SKY}
        hasLocation
        onEdit={() => {}}
        onOpenMoon={onOpenMoon}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Moon details" }));
    expect(onOpenMoon).toHaveBeenCalledOnce();
  });

  it("keeps the moon reachable without inventing local sun times", async () => {
    const onOpenMoon = vi.fn();
    const user = userEvent.setup();
    render(
      <SkyCard
        sky={SKY}
        hasLocation={false}
        onEdit={() => {}}
        onOpenMoon={onOpenMoon}
      />,
    );
    const moon = screen.getByRole("button", { name: "Moon details" });
    expect(screen.queryByText("06:58")).toBeNull();
    expect(screen.queryByText("18:52")).toBeNull();
    await user.click(moon);
    expect(onOpenMoon).toHaveBeenCalledOnce();
  });

  it("edits the location from the place name", async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(<SkyCard sky={SKY} hasLocation onEdit={onEdit} />);
    const edit = screen.getByRole("button", { name: "Edit location" });
    expect(edit).toHaveTextContent("Harbour");
    await user.click(edit);
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("offers Set location when no location is saved", async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(<SkyCard sky={SKY} hasLocation={false} onEdit={onEdit} />);
    expect(screen.getByText(/Set your location/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Set location" }));
    expect(onEdit).toHaveBeenCalledOnce();
  });
});
