import { useId } from "react";
import { Button, TooltipTrigger } from "react-aria-components";
import { VesselTooltip } from "#/components/ui/tooltip";
import { useMediaQuery } from "#/hooks/useMediaQuery";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";
import { MoonFace } from "./moon/MoonFace";
import { MOON_NAMES, type MoonInfo } from "./sky";

/** The colour and stippled views share a projection. Keep phase help outside
 * the press target so inspecting a phase never opens the globe. */
export function MoonDisc({
  info,
  date,
  onOpen,
}: {
  info: MoonInfo;
  date: Date;
  onOpen?: () => void;
}) {
  const compact = useMediaQuery("(max-height: 840px), (max-width: 420px)");
  const size = compact ? 112 : 128;
  const labelId = useId();
  return (
    <figure aria-labelledby={labelId} className="group/moon relative w-fit">
      <figcaption id={labelId} className="sr-only">
        {info.phaseName} · {info.illumPct}%
      </figcaption>
      {onOpen ? (
        <Button
          aria-label="Moon details"
          onPress={onOpen}
          className={cn("block cursor-zoom-in p-0", FOCUS_RING)}
        >
          {({ isHovered, isFocusVisible, isPressed }) => (
            <MoonFace
              date={date}
              size={size}
              dithered={!isHovered && !isFocusVisible && !isPressed}
            />
          )}
        </Button>
      ) : (
        <MoonFace date={date} size={size} dithered />
      )}
      <div className="absolute inset-x-0 bottom-0 flex translate-y-full bg-ground opacity-0 group-hover/moon:opacity-100 group-focus-within/moon:opacity-100">
        {MOON_NAMES.map((name) => {
          const current = name === info.phaseName;
          return (
            <TooltipTrigger key={name} delay={250} closeDelay={0}>
              <Button
                aria-label={name}
                aria-current={current || undefined}
                className={cn(
                  "flex h-5 flex-1 items-center justify-center",
                  FOCUS_RING,
                )}
              >
                <span
                  className={cn(
                    "w-px",
                    current ? "h-3 bg-ink" : "h-1.5 bg-mute",
                  )}
                />
              </Button>
              <VesselTooltip placement="top">
                {name}
                {current ? " · now" : ""}
              </VesselTooltip>
            </TooltipTrigger>
          );
        })}
      </div>
    </figure>
  );
}
