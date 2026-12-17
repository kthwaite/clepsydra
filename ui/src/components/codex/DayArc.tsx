import { useId } from "react";
import { formatTimeHM } from "#/lib/time";
import type { SkyData } from "./sky";
import "./atrium.css";

interface DayArcProps {
  t: number;
  x: number;
  y: number;
  sunriseLabel: string;
  sunsetLabel: string;
  clock?: string;
  remaining?: string;
  tomorrow?: boolean;
}

const TICKS = Array.from({ length: 33 }, (_, i) => {
  const x = 12 + (456 * i) / 32;
  return `M${x} 113v${i % 4 === 0 ? 10 : 4}`;
}).join("");

/** The arc spans daylight only. At night leave the horizon unmarked. */
export function DayArc({
  t,
  sunriseLabel,
  sunsetLabel,
  clock,
  remaining,
  tomorrow,
}: DayArcProps) {
  const hatch = useId();
  const sunX = 12 + 456 * t;
  const sunY = 113 - 392 * t * (1 - t);
  const daylight = t > 0 && t < 1;
  return (
    <figure className="atrium-daylight" aria-label="Daylight">
      <div className="atrium-arc">
        <svg
          viewBox="0 0 480 128"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <pattern
              id={hatch}
              width="4"
              height="4"
              patternUnits="userSpaceOnUse"
            >
              <path d="M1 0v4" stroke="currentColor" opacity="0.42" />
            </pattern>
          </defs>
          {daylight && (
            <path
              d={`M12 113 Q${12 + 228 * t} ${113 - 196 * t} ${sunX} ${sunY} V113Z`}
              fill={`url(#${hatch})`}
              stroke="currentColor"
            />
          )}
          <path
            d="M12 113 Q240 -83 468 113"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path d={`M0 113H480${TICKS}`} stroke="currentColor" />
          {daylight && (
            <circle
              cx={sunX}
              cy={sunY}
              r="12.5"
              fill="currentColor"
              stroke="var(--ground)"
              strokeWidth="2.5"
            />
          )}
        </svg>
        {clock && <time dateTime={clock}>{clock}</time>}
      </div>
      <figcaption>
        <span>
          Sunrise{" "}
          <b>
            {sunriseLabel}
            {tomorrow ? " (tomorrow)" : ""}
          </b>
        </span>
        <span>{remaining && `${remaining} of daylight left`}</span>
        <span>
          Sunset <b>{sunsetLabel}</b>
        </span>
      </figcaption>
    </figure>
  );
}

export function Daylight({
  sky,
  hasLocation,
  onEdit,
}: {
  sky: SkyData;
  hasLocation: boolean;
  onEdit: () => void;
}) {
  const clock = formatTimeHM(sky.instant);
  if (!hasLocation || sky.sunrise === "—" || sky.sunset === "—") {
    return (
      <figure
        aria-label="Daylight"
        className="atrium-daylight grid content-center justify-items-center gap-2"
      >
        <time dateTime={clock}>{clock}</time>
        <figcaption className="text-center text-mute">
          {hasLocation ? (
            <>
              Sunrise <b>{sky.sunrise}</b> · Sunset <b>{sky.sunset}</b>
            </>
          ) : (
            <>
              Set your location for accurate sun times.{" "}
              <button
                type="button"
                onClick={onEdit}
                className="cursor-pointer font-bold text-ink underline underline-offset-2"
              >
                Set location
              </button>
            </>
          )}
        </figcaption>
      </figure>
    );
  }
  return (
    <DayArc
      {...sky.arc}
      clock={clock}
      remaining={sky.lightLeft}
      sunriseLabel={sky.sunrise}
      sunsetLabel={sky.sunset}
      tomorrow={sky.sunriseIsTomorrow}
    />
  );
}
