import type { ReactNode } from "react";
import { Tooltip, type TooltipProps } from "react-aria-components";
import { cn } from "#/lib/cn";

export function VesselTooltip({
  children,
  className,
  placement = "top",
  offset = 4,
  ...props
}: Omit<TooltipProps, "children" | "className"> & {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip
      {...props}
      placement={placement}
      offset={offset}
      className={cn(
        "z-50 max-w-[min(20rem,calc(100vw-16px))] bg-ink px-2.5 py-1 text-[13px] text-ground wrap-anywhere",
        className,
      )}
    >
      {children}
    </Tooltip>
  );
}
