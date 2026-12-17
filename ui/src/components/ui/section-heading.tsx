import type { ReactNode } from "react";
import { cn } from "#/lib/cn";

export interface SectionHeadingProps {
  children: ReactNode;
  className?: string;
}

export function SectionHeading({ children, className }: SectionHeadingProps) {
  return (
    <h2
      className={cn(
        "mb-3 text-[21px] leading-tight font-[820] tracking-[-0.03em] text-ink",
        className,
      )}
    >
      {children}
    </h2>
  );
}
