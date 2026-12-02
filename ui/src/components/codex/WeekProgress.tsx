export interface WeekProgressProps {
  week: number;
  /** Whole-percent progress through the week (0–100). */
  progress: number;
}

/** Inline week label with a compact Stone & Lamp progress bar and percentage. */
export function WeekProgress({ week, progress }: WeekProgressProps) {
  const pct = Math.min(100, Math.max(0, Math.round(progress)));
  return (
    <span className="inline-flex items-center gap-2">
      <span>Week {week}</span>
      <span
        role="progressbar"
        aria-label={`Week ${week} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="block h-1 w-12 overflow-hidden rounded-full bg-rule"
      >
        <span
          className="block h-full rounded-full bg-accent"
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="tabular-nums">{pct}%</span>
    </span>
  );
}
