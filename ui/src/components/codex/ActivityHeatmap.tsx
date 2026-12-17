import {
  autoUpdate,
  FloatingFocusManager,
  FloatingPortal,
  flip,
  offset,
  shift,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import type { HeatmapDay } from "./atrium-data";
import "./atrium.css";

export interface ActivityHeatmapProps {
  weeks: HeatmapDay[][];
  monthLabels: string[];
  total: number;
  longest: number;
  current: number;
  onOpenPage: (path: string, title: string) => void;
}

const DOW_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VISIBLE_PAGES = 5;
const DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function formatDate(date: string): string {
  return DATE_FORMATTER.format(new Date(`${date}T00:00:00Z`));
}

function captureCount(count: number): string {
  return `${count} ${count === 1 ? "capture" : "captures"}`;
}

export function ActivityHeatmap({
  weeks,
  monthLabels,
  total,
  longest,
  current,
  onOpenPage,
}: ActivityHeatmapProps): React.JSX.Element {
  const dialogId = useId();
  const headingId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const suppressedFocusTargetRef = useRef<HTMLButtonElement | null>(null);
  const openReasonRef = useRef<"focus" | "pointer" | "press">("pointer");
  const [activeDay, setActiveDay] = useState<HeatmapDay | null>(null);
  const focusManagerEnabled =
    activeDay !== null && openReasonRef.current === "focus";

  const { context, floatingStyles, placement, refs } = useFloating({
    open: activeDay !== null,
    onOpenChange(isOpen) {
      if (!isOpen) closeDay();
    },
    placement: "top",
    strategy: "fixed",
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });

  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "dialog" });
  const { getFloatingProps } = useInteractions([dismiss, role]);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  function openDay(
    day: HeatmapDay,
    trigger: HTMLButtonElement,
    reason: "focus" | "pointer" | "press",
  ) {
    cancelClose();
    openReasonRef.current = reason;
    triggerRef.current = trigger;
    refs.setReference(trigger);
    setActiveDay(day);
  }

  function focusDay(day: HeatmapDay, trigger: HTMLButtonElement) {
    if (suppressedFocusTargetRef.current === trigger) {
      suppressedFocusTargetRef.current = null;
      return;
    }
    openDay(day, trigger, "focus");
  }

  function closeDay() {
    const shouldSuppressRestoredFocus =
      focusManagerEnabled &&
      refs.floating.current?.contains(document.activeElement);
    cancelClose();
    suppressedFocusTargetRef.current = shouldSuppressRestoredFocus
      ? triggerRef.current
      : null;
    setActiveDay(null);
  }

  function scheduleClose(trigger = triggerRef.current) {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      if (triggerRef.current !== trigger) return;
      if (refs.floating.current?.contains(document.activeElement)) return;
      if (trigger?.contains(document.activeElement)) return;
      closeDay();
    }, 100);
  }

  useEffect(() => cancelClose, [cancelClose]);
  const activeDate = activeDay ? formatDate(activeDay.date) : "";
  const summary = `${total.toLocaleString("en-US")} captures · Longest streak: ${longest} days · Current streak: ${current} days`;

  return (
    <>
      <div
        className="atrium-heat"
        style={{
          gridTemplateColumns: `34px repeat(${weeks.length}, minmax(0, 1fr))`,
        }}
      >
        <div aria-hidden="true">
          <span />
          {DOW_LABELS.map((label, i) => (
            <span key={label}>{i % 2 === 0 ? label : ""}</span>
          ))}
        </div>
        {weeks.map((week, i) => {
          const month = monthLabels[i];
          return (
            <div key={week[0].date}>
              <span
                className={
                  i === weeks.length - 1 ? "justify-self-end" : undefined
                }
              >
                {month.charAt(0) + month.slice(1).toLowerCase()}
              </span>
              {week.map((day) => {
                if (day.isFuture) {
                  return <span key={day.date} aria-hidden="true" />;
                }
                const date = formatDate(day.date);
                return (
                  <button
                    key={day.date}
                    type="button"
                    aria-label={`${date}, ${captureCount(day.count)}`}
                    aria-haspopup="dialog"
                    aria-expanded={activeDay?.date === day.date}
                    aria-controls={
                      activeDay?.date === day.date ? dialogId : undefined
                    }
                    data-level={day.level}
                    className={cn("cursor-pointer", FOCUS_RING_NATIVE)}
                    onPointerEnter={(event) =>
                      openDay(day, event.currentTarget, "pointer")
                    }
                    onPointerLeave={(event) =>
                      scheduleClose(event.currentTarget)
                    }
                    onFocus={(event) => focusDay(day, event.currentTarget)}
                    onBlur={(event) => scheduleClose(event.currentTarget)}
                    onClick={(event) =>
                      openDay(day, event.currentTarget, "press")
                    }
                  />
                );
              })}
            </div>
          );
        })}
      </div>

      {activeDay ? (
        <FloatingPortal>
          <FloatingFocusManager
            context={context}
            disabled={!focusManagerEnabled}
            initialFocus={-1}
            modal={false}
            order={["reference", "content"]}
          >
            <div
              ref={refs.setFloating}
              data-placement={placement}
              style={floatingStyles}
              className="z-50 w-72 max-w-[95vw] overflow-hidden border border-keyline bg-raise focus-visible:outline-2"
              {...getFloatingProps({
                id: dialogId,
                "aria-labelledby": headingId,
                tabIndex: -1,
                onPointerEnter: cancelClose,
                onPointerLeave: () => scheduleClose(),
                onFocusCapture: cancelClose,
                onBlurCapture: (event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    scheduleClose();
                  }
                },
              })}
            >
              <div className="px-4 pt-3.5 pb-2">
                <h2
                  id={headingId}
                  className="text-[17px] font-extrabold tracking-[-0.025em] text-ink"
                >
                  {activeDate} activity
                </h2>
                <p className="mt-0.5 text-[12.5px] text-mute">
                  {captureCount(activeDay.count)}
                </p>
              </div>
              {activeDay.pages.length > 0 ? (
                <div className="flex flex-col px-1.5 pb-1.5">
                  {activeDay.pages.slice(0, VISIBLE_PAGES).map((page) => {
                    const title = page.title || page.path;
                    return (
                      <button
                        key={`${page.path}:${page.activityAt}`}
                        type="button"
                        aria-label={`Open ${title}`}
                        className={cn(
                          "cursor-pointer truncate px-2.5 py-1.5 text-left text-[13.5px] text-ink hover:bg-hover",
                          FOCUS_RING_NATIVE,
                        )}
                        onClick={() => {
                          closeDay();
                          onOpenPage(page.path, title);
                        }}
                      >
                        {title}
                      </button>
                    );
                  })}
                  {activeDay.pages.length > VISIBLE_PAGES ? (
                    <span className="px-2.5 py-1.5 text-[12.5px] text-mute">
                      +{activeDay.pages.length - VISIBLE_PAGES} more
                    </span>
                  ) : null}
                </div>
              ) : null}
              <p className="border-t border-rule px-4 py-2 text-[12px] text-mute tabular-nums">
                {summary} · UTC
              </p>
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      ) : null}
    </>
  );
}
