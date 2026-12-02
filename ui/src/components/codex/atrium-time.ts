import { useMemo } from "react";
import { daystampLabel, formatDotDate } from "#/components/codex/atrium-data";
import { isoWeek } from "#/lib/calendar/dates";
import { dayOfYear, isLeapYear, localDateKey } from "#/lib/time";

/** Whole-percent elapsed progress (0–99) through the local Mon 00:00 → Mon 00:00 week. */
export function weekProgress(now: Date): number {
  const mondayOffset = (now.getDay() + 6) % 7;
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - mondayOffset,
  ).getTime();
  const end = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - mondayOffset + 7,
  ).getTime();
  const span = end - start;
  if (span <= 0) return 0;
  const pct = Math.floor(((now.getTime() - start) * 100) / span);
  return Math.min(99, Math.max(0, pct));
}

export function useAtriumCalendar(now: Date) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const date = now.getDate();
  const utcYear = now.getUTCFullYear();
  const utcMonth = now.getUTCMonth();
  const utcDay = now.getUTCDate();
  const dayKey = `${year}-${month}-${date}`;
  return useMemo(() => {
    const day = new Date(year, month, date);
    const utcDate = new Date(Date.UTC(utcYear, utcMonth, utcDay));
    const doy = dayOfYear(day);
    return {
      date: day,
      dayKey,
      dotDate: formatDotDate(day),
      doy,
      todayLabel: daystampLabel(day),
      utcDate,
      week: isoWeek(localDateKey(day)).week,
      yearDays: isLeapYear(year) ? 366 : 365,
    };
  }, [date, dayKey, month, utcDay, utcMonth, utcYear, year]);
}
