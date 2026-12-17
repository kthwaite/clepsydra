import { cn } from "#/lib/cn";
import { Daylight } from "./DayArc";
import { MoonDisc } from "./MoonDisc";
import type { SkyData } from "./sky";

/** The standalone Sky view includes daylight. In the Atrium it sits beside the greeting. */
export function SkyCard({
  sky,
  hasLocation,
  onEdit,
  onOpenMoon,
  moonOnly = false,
  className,
}: {
  sky: SkyData;
  hasLocation: boolean;
  onEdit: () => void;
  onOpenMoon?: () => void;
  moonOnly?: boolean;
  className?: string;
}) {
  const { moon } = sky;
  return (
    <section className={cn("min-w-0 text-[14px] tabular-nums", className)}>
      {!moonOnly && (
        <Daylight sky={sky} hasLocation={hasLocation} onEdit={onEdit} />
      )}
      <div className={cn("atrium-heading", !moonOnly && "mt-6")}>
        <h2>Moon</h2>
        <button
          type="button"
          aria-label="Edit location"
          title={sky.place ? `Edit location: ${sky.place}` : "Edit location"}
          onClick={onEdit}
          className="truncate text-mute hover:text-ink hover:underline"
        >
          {sky.place || "Edit location"}
        </button>
      </div>
      <div className="atrium-moon">
        <MoonDisc info={moon} date={sky.instant} onOpen={onOpenMoon} />
        <div>
          <h3 className="mb-1.5 text-[19px] leading-tight font-extrabold tracking-[-0.025em]">
            {moon.phaseName}
          </h3>
          <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 leading-[1.4]">
            <KVLine k="Illuminated" v={`${moon.illumPct}%`} />
            <KVLine k="Next full moon" v={moon.nextFull} />
            {moon.nextNew && <KVLine k="Next new moon" v={moon.nextNew} />}
            {!moonOnly && (
              <>
                <KVLine k="Moonrise" v={moon.rise} />
                <KVLine k="Moonset" v={moon.set} />
                <KVLine k="Distance" v={moon.distance} />
              </>
            )}
          </dl>
        </div>
      </div>
    </section>
  );
}

function KVLine({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt className="text-mute">{k}</dt>
      <dd className="text-right font-bold">{v}</dd>
    </>
  );
}
