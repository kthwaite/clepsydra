import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "#/lib/cn";

type Pip = "cool" | "hot" | "dim";

export function Section({
  label,
  caption,
  action,
  pip = "cool",
  compact = false,
  wrapHeader = false,
  headingLevel = 2,
  className,
  children,
}: {
  label: string;
  caption?: ReactNode;
  action?: ReactNode;
  pip?: Pip;
  compact?: boolean;
  wrapHeader?: boolean;
  headingLevel?: 2 | 3 | 4;
  className?: string;
  children: ReactNode;
}) {
  const Heading = `h${headingLevel}` as const;
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col",
        compact ? "gap-2" : "gap-3",
        className,
      )}
    >
      <div
        className={cn(
          "flex items-center border-b pb-2",
          compact ? "gap-2 border-rule" : "gap-3 border-keyline",
          wrapHeader && "min-w-0 flex-wrap",
        )}
      >
        {pip === "hot" && <CircleAlert aria-hidden size={16} />}
        <Heading
          className={cn(
            "truncate font-[850] leading-[1.2] tracking-[-0.035em] text-ink",
            compact ? "text-[17px]" : "text-[25px]",
          )}
        >
          {label}
        </Heading>
        {caption ? (
          <span
            data-section-caption
            className={cn(
              "text-[13px] text-mute",
              wrapHeader ? "whitespace-normal" : "whitespace-nowrap",
            )}
          >
            {caption}
          </span>
        ) : null}
        <span className="flex-1" />
        {action ? (
          <div
            className={cn(
              "flex items-center gap-2.5 text-[13.5px] text-accent",
              wrapHeader ? "min-w-0 flex-wrap" : "flex-shrink-0",
            )}
          >
            {action}
          </div>
        ) : null}
      </div>
      <div data-section-body className="min-w-0">
        {children}
      </div>
    </section>
  );
}
