import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  useAtriumCalendar,
  weekProgress,
} from "#/components/codex/atrium-time";

it("reuses day-derived values across same-day clock ticks", () => {
  const { result, rerender } = renderHook(({ now }) => useAtriumCalendar(now), {
    initialProps: { now: new Date(2026, 7, 8, 10, 0, 0) },
  });
  const morning = result.current;

  rerender({ now: new Date(2026, 7, 8, 10, 0, 1) });
  expect(result.current).toBe(morning);

  rerender({ now: new Date(2026, 7, 9, 0, 0, 0) });
  expect(result.current).not.toBe(morning);
});

it("retains a local-midnight date for day-derived display values", () => {
  const now = new Date(2026, 7, 8, 10, 30, 45);
  const { result } = renderHook(() => useAtriumCalendar(now));

  expect(result.current.date).toEqual(new Date(2026, 7, 8));
});

it("exposes the compact calendar fields without a Julian day", () => {
  const now = new Date(2026, 7, 9, 12, 0, 0);
  const { result } = renderHook(() => useAtriumCalendar(now));

  expect(result.current).toMatchObject({
    date: new Date(2026, 7, 9),
    dayKey: "2026-7-9",
    dotDate: "2026.08.09",
    doy: 221,
    todayLabel: "2026.08.09 (SUN)",
    week: 32,
    yearDays: 365,
  });
  expect(result.current).not.toHaveProperty("julian");
});

it("retains the actual UTC day key in positive-offset zones", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "Pacific/Kiritimati";
  try {
    const now = new Date(2026, 7, 8, 0, 30, 0);
    const { result } = renderHook(() => useAtriumCalendar(now));

    expect(result.current.date).toEqual(new Date(2026, 7, 8));
    expect(result.current.utcDate).toEqual(new Date(Date.UTC(2026, 7, 7)));
    expect(result.current.utcDate.toISOString().slice(0, 10)).toBe(
      "2026-08-07",
    );
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

it("uses Monday-first ISO week numbers matching the calendar", () => {
  const cases: Array<[Date, number]> = [
    [new Date(2026, 10, 29, 23, 59), 48], // Sun 29 Nov 2026
    [new Date(2026, 10, 30, 0, 0), 49], // Mon 30 Nov 2026
    [new Date(2026, 11, 1, 12, 0), 49], // Tue 1 Dec 2026 (doy 335, ceil(doy/7) would be 48)
    [new Date(2026, 11, 31, 12, 0), 53], // Thu 31 Dec 2026
    [new Date(2027, 0, 1, 12, 0), 53], // Fri 1 Jan 2027
  ];

  for (const [now, expectedWeek] of cases) {
    const { result } = renderHook(() => useAtriumCalendar(now));
    expect(result.current.week).toBe(expectedWeek);
  }
});

describe("weekProgress", () => {
  it.each([
    {
      label: "Monday midnight start",
      now: new Date(2026, 7, 3, 0, 0, 0),
      expected: 0,
    },
    {
      label: "Tuesday noon",
      now: new Date(2026, 7, 4, 12, 0, 0),
      expected: 21,
    },
    {
      label: "exact 29% boundary without IEEE 754 under-floor",
      now: new Date(2026, 7, 5, 0, 43, 12),
      expected: 29,
    },
    {
      label: "Thursday noon midpoint",
      now: new Date(2026, 7, 6, 12, 0, 0),
      expected: 50,
    },
    {
      label: "Friday morning",
      now: new Date(2026, 8, 25, 9, 0, 0),
      expected: 62,
    },
    { label: "Sunday noon", now: new Date(2026, 7, 9, 12, 0, 0), expected: 92 },
    {
      label: "Sunday final second stays at 99",
      now: new Date(2026, 7, 9, 23, 59, 59),
      expected: 99,
    },
  ])("$label → $expected%", ({ now, expected }) => {
    expect(weekProgress(now)).toBe(expected);
  });

  it("handles DST spring-forward and fall-back weeks without over- or under-shooting", () => {
    const previousTz = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      // Spring-forward week: Mon 23 Mar 2026 .. Sun 29 Mar 2026 (167h)
      expect(weekProgress(new Date(2026, 2, 23, 0, 0, 0))).toBe(0);
      expect(weekProgress(new Date(2026, 2, 29, 12, 0, 0))).toBe(92);
      expect(weekProgress(new Date(2026, 2, 29, 23, 59, 59))).toBe(99);

      // Fall-back week: Mon 19 Oct 2026 .. Sun 25 Oct 2026 (169h)
      expect(weekProgress(new Date(2026, 9, 19, 0, 0, 0))).toBe(0);
      expect(weekProgress(new Date(2026, 9, 25, 12, 0, 0))).toBe(92);
      expect(weekProgress(new Date(2026, 9, 25, 23, 59, 59))).toBe(99);
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});
