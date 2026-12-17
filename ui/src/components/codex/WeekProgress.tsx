export interface WeekProgressProps {
  week: number;
  /** Whole-percent progress through the week (0–100). */
  progress: number;
}

/** Keep percentage information available alongside the local ISO week. */
export function WeekProgress({ week, progress }: WeekProgressProps) {
  const pct = Math.min(100, Math.max(0, Math.round(progress)));
  return (
    <span
      className="inline-flex items-center gap-2"
      title={`${pct}% through the week`}
    >
      <span>Week {week}</span>
      <span
        role="progressbar"
        aria-label={`Week ${week} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="block h-1 w-12 overflow-hidden bg-rule"
      >
        <span className="block h-full bg-ink" style={{ width: `${pct}%` }} />
      </span>
      <span className="tabular-nums">{pct}%</span>
    </span>
  );
}
