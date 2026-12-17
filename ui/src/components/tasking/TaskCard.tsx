/**
 * TaskCard — individual kanban card with Pragmatic drag-and-drop.
 *
 * The full-row action sits behind the inline controls and description links.
 */

import { draggable } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { Ban } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BoardTask } from "#/api/board";
import { MarkdownRenderer } from "#/components/MarkdownRenderer";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { useBoardStore } from "#/store/board";
import type { OpenTabTarget } from "#/store/workspace";
import { type CardBlocker, cardBlockers } from "./blockers";
import {
  type ColLabelFn,
  isDone,
  isEpic,
  PriChip,
  StatePip,
} from "./board-constants";
import { ChecklistBar, TaskDueDate, TypeChip } from "./board-presentation";
import { checklistProgress } from "./board-stats";
import { InlineEditPopover } from "./InlineEditPopover";

// ── TaskCard ──────────────────────────────────────────────────────────────────

export interface TaskCardProps {
  task: BoardTask;
  /** Show the project when the board isn't scoped to a single project. */
  showOp: boolean;
  /** Opens the task editor from card click/keyboard activation. */
  onClick: () => void;
  onOpenDossier?: (link: string) => void;
  /** Opens a page linked from the description. */
  onOpenPage?: (path: string, label?: string, target?: OpenTabTarget) => void;
  /** Resolves a column id to its server-supplied display label. */
  colLabel: ColLabelFn;
  /** Every board task by code: resolves blocker chips. */
  taskByCode: ReadonlyMap<string, BoardTask>;
}

export function TaskCard({
  task: t,
  showOp,
  onClick,
  onOpenDossier,
  onOpenPage,
  colLabel,
  taskByCode,
}: TaskCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    const element = cardRef.current;
    const dragHandle = actionRef.current;
    if (!element || !dragHandle) return;

    return draggable({
      element,
      dragHandle,
      getInitialData: () => ({
        kind: "task-card",
        taskId: t.id,
        status: t.status,
      }),
      onDragStart: () => setIsDragging(true),
      onDrop: () => setIsDragging(false),
    });
  }, [t.id, t.status]);
  const {
    done,
    total,
    percent: pct,
    isComplete: checksDone,
  } = checklistProgress(t.checks);

  const link = t.link;
  const sealed = isDone(t.status);
  const blockers = cardBlockers(t, taskByCode);
  // More than two blockers collapse to the first plus a +N count.
  const shownBlockers = blockers.length > 2 ? blockers.slice(0, 1) : blockers;
  const hiddenBlockers = blockers.length - shownBlockers.length;
  const blocksCount = sealed ? 0 : t.blocks.length;

  return (
    <div
      ref={cardRef}
      className="group pointer-events-none relative min-w-0 shrink-0 border-b border-rule pt-[14px] pb-[13px] text-xs leading-[1.35] text-mute [overflow-wrap:anywhere] hover:bg-hover"
      style={
        isDragging
          ? { opacity: 0.35, outline: "1px dashed var(--faint)" }
          : undefined
      }
      data-testid={`task-card-${t.id}`}
    >
      <button
        ref={actionRef}
        type="button"
        aria-label={`Edit ${t.code}: ${t.title}`}
        className={cn(
          "pointer-events-auto absolute inset-0 z-0 cursor-grab bg-transparent p-0 text-left active:cursor-grabbing",
          FOCUS_RING_NATIVE,
          "focus-visible:-outline-offset-2",
        )}
        onClick={onClick}
        data-testid={`task-action-${t.id}`}
      />

      <div className="flex items-center gap-2">
        <span className="truncate tabular-nums" title={t.code}>
          {t.code}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <InlineEditPopover
            task={t}
            field="status"
            testIdPrefix="kb"
            colLabel={colLabel}
          >
            <span className="block [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
              <StatePip col={t.status} />
            </span>
          </InlineEditPopover>
          <InlineEditPopover
            task={t}
            field="priority"
            testIdPrefix="kb"
            colLabel={colLabel}
          >
            <PriChip pri={t.priority} />
          </InlineEditPopover>
        </span>
      </div>

      <div
        data-card-title
        className={cn(
          "my-[7px] text-[16.5px] leading-[1.25] font-[770] tracking-[-0.023em] text-pretty max-[1220px]:text-[15px]",
          sealed ? "text-mute" : "text-ink",
        )}
      >
        {t.title}
      </div>

      {(t.blocked || t.hold) && (
        <div className="mb-1 text-[13.5px] leading-[1.4]">
          {t.blocked && (
            <strong
              className="mr-1 inline-flex items-center gap-1 align-middle font-extrabold text-ink"
              data-testid={`hold-stamp-${t.id}`}
            >
              <Ban aria-hidden size={13} />
              Blocked
            </strong>
          )}
          {t.hold && <span data-testid={`hold-line-${t.id}`}>{t.hold}</span>}
        </div>
      )}

      {t.description ? (
        <TaskDescription
          id={t.id}
          markdown={t.description}
          onOpenPage={onOpenPage}
        />
      ) : (
        t.body_excerpt && (
          <p
            className="line-clamp-2 text-[13.5px] leading-[1.4] font-[470] max-[1220px]:text-[13px]"
            data-testid={`task-excerpt-${t.id}`}
          >
            {t.body_excerpt}
          </p>
        )
      )}

      {/* What this task waits on, and how many it holds up. */}
      {(blockers.length > 0 || blocksCount > 0) && (
        <div className="mt-2 flex flex-wrap gap-1 text-[12px] leading-5">
          {shownBlockers.map((b) => (
            <BlockerChip key={b.code} blocker={b} />
          ))}
          {hiddenBlockers > 0 && (
            <span
              className="font-bold text-ink"
              data-testid={`blocker-more-${t.id}`}
            >
              +{hiddenBlockers}
            </span>
          )}
          {blocksCount > 0 && (
            <span className="text-ink-2" data-testid={`blocks-chip-${t.id}`}>
              blocks {blocksCount}
            </span>
          )}
        </div>
      )}

      {/* Checklist progress bar */}
      {total > 0 && (
        <div className="mt-2.5 flex items-center gap-2">
          <ChecklistBar
            percent={pct}
            isComplete={checksDone}
            className="h-1 flex-1"
          />
          <span className="text-[12.5px] tabular-nums text-mute">
            {done}/{total}
          </span>
        </div>
      )}

      {(t.task_type ||
        t.parent_epic ||
        t.tags.length > 0 ||
        t.assignee ||
        t.estimate ||
        link) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <TypeChip type={t.task_type} />
          {isEpic(t.task_type) && (
            <span>
              {t.child_progress[0]}/{t.child_progress[1]} children done
            </span>
          )}
          {t.parent_epic && (
            <span title="Parent Epic">Epic: {t.parent_epic}</span>
          )}
          {t.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="before:content-['#']">
              {tag}
            </span>
          ))}
          {t.tags.length > 3 && (
            <span data-testid={`task-tags-more-${t.id}`}>
              +{t.tags.length - 3}
            </span>
          )}
          {t.assignee && <span>{t.assignee}</span>}
          {t.estimate && <span className="tabular-nums">{t.estimate}</span>}
          {link && (
            <button
              type="button"
              className={cn(
                "pointer-events-auto relative z-[1] max-w-full cursor-pointer truncate text-ink underline underline-offset-2",
                FOCUS_RING_NATIVE,
              )}
              onClick={(e) => {
                e.stopPropagation();
                onOpenDossier?.(link);
              }}
            >
              {link}
            </button>
          )}
        </div>
      )}

      {(showOp || t.due) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 font-[570]">
          {showOp && (
            <span className="mr-auto">{t.project || "No project"}</span>
          )}
          <TaskDueDate due={t.due} status={t.status} />
        </div>
      )}
    </div>
  );
}

/** No-op for links when the board has no page opener. */
const IGNORE_PAGE = () => {};

/**
 * The page body as compact markdown. Reveal overflow on keyboard focus
 * so a link beyond the two-line excerpt stays reachable. Only links take
 * pointer events. A link stops its click and pointerdown here, so neither
 * the card editor nor a drag reacts to it.
 */
function TaskDescription({
  id,
  markdown,
  onOpenPage,
}: {
  id: string;
  markdown: string;
  onOpenPage?: (path: string, label?: string, target?: OpenTabTarget) => void;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops link events bubbling to the card
    // biome-ignore lint/a11y/useKeyWithClickEvents: links inside handle their own keys
    <div
      className="line-clamp-2 text-[13.5px] leading-[1.4] font-[470] focus-within:line-clamp-none max-[1220px]:text-[13px] [&_a]:pointer-events-auto [&_a]:relative [&_a]:z-[1] [&_a]:text-ink [&_a]:underline"
      data-testid={`task-excerpt-${id}`}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <MarkdownRenderer
        content={markdown}
        restricted
        compact
        onOpenPage={onOpenPage ?? IGNORE_PAGE}
      />
    </div>
  );
}

/**
 * "blocked by CODE". An open blocker is a button that opens its editor; it
 * stops propagation so the card underneath does not act too. A dangling code
 * (no task on the board) is struck through and inert.
 */
function BlockerChip({ blocker }: { blocker: CardBlocker }) {
  const setEditTaskId = useBoardStore((s) => s.setEditTaskId);
  const label = `blocked by ${blocker.code}`;
  const target = blocker.task;
  if (!target) {
    return (
      <span
        className="text-mute line-through"
        title="No task on the board has this code"
      >
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cn(
        "pointer-events-auto relative z-[1] cursor-pointer text-left font-semibold text-ink underline underline-offset-2",
        FOCUS_RING_NATIVE,
      )}
      title={target.title}
      onClick={(e) => {
        e.stopPropagation();
        setEditTaskId(target.id);
      }}
    >
      {label}
    </button>
  );
}
