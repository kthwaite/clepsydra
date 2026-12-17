import { PhaseGlyph } from "./PhaseGlyph";

/** A location-independent phase silhouette if the NASA map or canvas fails. */
export function CssMoon({
  illumPct,
  waxing,
  size,
  className,
}: {
  illumPct: number;
  waxing: boolean;
  size: number;
  className?: string;
}) {
  return (
    <span data-css-moon className={className}>
      <PhaseGlyph size={size} illumFraction={illumPct / 100} waxing={waxing} />
    </span>
  );
}
