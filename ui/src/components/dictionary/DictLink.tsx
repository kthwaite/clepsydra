import {
  autoUpdate,
  FloatingFocusManager,
  FloatingPortal,
  flip,
  offset,
  safePolygon,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { BookOpen, Check, Copy, Pencil } from "lucide-react";
import {
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { RenderElementProps } from "slate-react";
import {
  DictionaryNotInstalledError,
  LookupNotFoundError,
  useDictionaryEntry,
} from "#/api/dictionary";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { useUiStore } from "#/store/ui";

export interface DictLinkProps {
  word: string;
  url: string;
  editable?: boolean;
  onEditSource?: () => void;
  slateAttributes?: RenderElementProps["attributes"];
  children: ReactNode;
}

type PendingAction = { kind: "edit" } | { kind: "modal"; word: string } | null;

const GHOST_ACTION = cn(
  "inline-flex h-7 cursor-pointer items-center gap-1 px-2 text-[12.5px] text-ink-2 transition-colors hover:bg-sink hover:text-ink",
  FOCUS_RING_NATIVE,
);

const PRIMARY_PEEK_ACTION = cn(
  "inline-flex h-8 cursor-pointer items-center gap-1.5 bg-accent px-3.5 text-[13px] font-medium text-raise transition-colors hover:bg-accent/90",
  FOCUS_RING_NATIVE,
);

const QUIET_PEEK_ACTION = cn(
  "inline-flex h-7 cursor-pointer items-center gap-1 bg-sink px-2.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-accent-tint hover:text-accent",
  FOCUS_RING_NATIVE,
);

function DictLinkPeekCard({
  word,
  editable,
  copied,
  onOpenWord,
  onEdit,
  onCopy,
}: {
  word: string;
  editable: boolean;
  copied: boolean;
  onOpenWord: (targetWord: string) => void;
  onEdit: (event: ReactMouseEvent) => void;
  onCopy: (event: ReactMouseEvent) => void;
}) {
  const entryQuery = useDictionaryEntry(word, true);
  const notInstalled = entryQuery.error instanceof DictionaryNotInstalledError;
  const notFound =
    entryQuery.error instanceof LookupNotFoundError ? entryQuery.error : null;

  const editableActions = editable ? (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onEdit}
        className={GHOST_ACTION}
      >
        <Pencil aria-hidden size={13} /> Edit
      </button>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCopy}
        className={GHOST_ACTION}
      >
        {copied ? (
          <Check aria-hidden size={13} />
        ) : (
          <Copy aria-hidden size={13} />
        )}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  ) : null;

  if (notInstalled) {
    return (
      <div>
        <p className="font-[800] tracking-[-0.025em] text-[22px] leading-tight text-ink">
          {word}
        </p>
        <p className="mt-1.5 text-[13.5px] leading-[1.55] text-ink-2">
          Webster&apos;s 1913 is not installed
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5">
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onOpenWord(word)}
            className={PRIMARY_PEEK_ACTION}
          >
            <BookOpen aria-hidden size={13} /> Install dictionary
          </button>
          {editableActions}
        </div>
      </div>
    );
  }

  let body: ReactNode;
  if (entryQuery.isPending) {
    body = (
      <div>
        <p className="font-[800] tracking-[-0.025em] text-[22px] leading-tight text-ink">
          {word}
        </p>
        <p role="status" className="mt-1.5 text-[13px] text-mute">
          Looking up…
        </p>
      </div>
    );
  } else if (notFound) {
    const suggestion = notFound.suggestions[0];
    body = (
      <div>
        <p className="font-[800] tracking-[-0.025em] text-[22px] leading-tight text-ink">
          {word}
        </p>
        <p className="mt-1.5 text-[13.5px] leading-[1.55] text-ink-2">
          No entry for “{word}”
        </p>
        {suggestion ? (
          <p className="mt-1 text-[13px] text-mute">
            Did you mean{" "}
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onOpenWord(suggestion)}
              className={cn(
                "cursor-pointer text-accent underline decoration-1 underline-offset-2 hover:decoration-2",
                FOCUS_RING_NATIVE,
              )}
            >
              {suggestion}
            </button>
            ?
          </p>
        ) : null}
      </div>
    );
  } else if (entryQuery.isError || !entryQuery.data) {
    body = (
      <div>
        <p className="font-[800] tracking-[-0.025em] text-[22px] leading-tight text-ink">
          {word}
        </p>
        <p role="status" className="mt-1.5 text-[13px] text-mute">
          Dictionary entry is unavailable right now.
        </p>
      </div>
    );
  } else {
    const { entry } = entryQuery.data;
    const summary = entry.lead_definition.trim() || entry.raw_text.trim();
    body = (
      <div>
        <p className="font-[800] tracking-[-0.025em] text-[22px] leading-tight text-ink">
          {entry.headword}
        </p>
        {entry.pronunciation || entry.part_of_speech ? (
          <p className="mt-0.5 text-[13px] italic text-mute">
            {entry.pronunciation ? <span>{entry.pronunciation}</span> : null}
            {entry.pronunciation && entry.part_of_speech ? (
              <span aria-hidden> · </span>
            ) : null}
            {entry.part_of_speech ? <span>{entry.part_of_speech}</span> : null}
          </p>
        ) : null}
        {summary ? (
          <p className="mt-1.5 line-clamp-4 text-[13.5px] leading-[1.55] text-ink-2">
            {summary}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      {body}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5">
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onOpenWord(word)}
          className={QUIET_PEEK_ACTION}
        >
          Open in Dictionary <span aria-hidden>→</span>
        </button>
        {editableActions}
      </div>
    </div>
  );
}

/**
 * Portable `dict:` link with a lazy floating Webster's 1913 peek card and
 * click/modifier-click handoff to `DictionaryModal`.
 */
export function DictLink({
  word,
  url,
  editable = false,
  onEditSource,
  slateAttributes,
  children,
}: DictLinkProps) {
  const openDictionary = useUiStore((state) => state.openDictionary);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [focusInsideFloating, setFocusInsideFloating] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const suppressRestoredFocus = useRef(false);
  const suppressPointerFocus = useRef(false);
  const restoreFocusRaf = useRef<number | null>(null);
  const pointerFocusRaf = useRef<number | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (restoreFocusRaf.current !== null) {
        window.cancelAnimationFrame(restoreFocusRaf.current);
      }
      if (pointerFocusRaf.current !== null) {
        window.cancelAnimationFrame(pointerFocusRaf.current);
      }
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    },
    [],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean, _event?: Event, reason?: string) => {
      if (!nextOpen) {
        suppressRestoredFocus.current = true;
        setOpen(false);
        if (restoreFocusRaf.current !== null) {
          window.cancelAnimationFrame(restoreFocusRaf.current);
        }
        restoreFocusRaf.current = window.requestAnimationFrame(() => {
          suppressRestoredFocus.current = false;
          restoreFocusRaf.current = null;
        });
        return;
      }
      if (suppressRestoredFocus.current) return;
      if (reason === "focus" && suppressPointerFocus.current) return;
      setOpen(true);
    },
    [],
  );

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: handleOpenChange,
    placement: "top-start",
    strategy: "fixed",
    middleware: [offset(6), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });

  const hover = useHover(context, {
    delay: { open: 220, close: 80 },
    handleClose: safePolygon(),
  });
  const focus = useFocus(context);
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "dialog" });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    hover,
    focus,
    dismiss,
    role,
  ]);

  const closePopover = useCallback(() => {
    context.onOpenChange(false, undefined, "reference-press");
  }, [context]);

  useEffect(() => {
    if (pendingAction) {
      if (focusInsideFloating) {
        setFocusInsideFloating(false);
        return;
      }
      if (open) {
        closePopover();
        return;
      }
      setPendingAction(null);
      if (pendingAction.kind === "edit") {
        onEditSource?.();
      } else {
        openDictionary({ word: pendingAction.word });
      }
      return;
    }
    if (!open && focusInsideFloating) {
      setFocusInsideFloating(false);
    }
  }, [
    pendingAction,
    focusInsideFloating,
    open,
    closePopover,
    onEditSource,
    openDictionary,
  ]);

  const markPointerInteraction = useCallback(() => {
    suppressPointerFocus.current = true;
    if (pointerFocusRaf.current !== null) {
      window.cancelAnimationFrame(pointerFocusRaf.current);
    }
    pointerFocusRaf.current = window.requestAnimationFrame(() => {
      suppressPointerFocus.current = false;
      pointerFocusRaf.current = null;
    });
  }, []);

  // Compose Slate's managed ref with floating-ui's reference callback so a
  // single <a> node remains both editable and the popover anchor.
  const slateRef = slateAttributes?.ref;
  const setRef = useCallback(
    (node: HTMLAnchorElement | null) => {
      refs.setReference(node);
      if (typeof slateRef === "function") {
        slateRef(node);
      } else if (
        slateRef &&
        typeof slateRef === "object" &&
        "current" in slateRef
      ) {
        (slateRef as { current: HTMLAnchorElement | null }).current = node;
      }
    },
    [refs, slateRef],
  );

  const openModal = useCallback(
    (targetWord: string) => {
      if (open && focusInsideFloating) {
        setPendingAction({ kind: "modal", word: targetWord });
        return;
      }
      closePopover();
      openDictionary({ word: targetWord });
    },
    [closePopover, focusInsideFloating, open, openDictionary],
  );

  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      suppressPointerFocus.current = false;
      if (editable && !(event.metaKey || event.ctrlKey)) {
        // Editable Slate links keep plain clicks for caret placement.
        return;
      }
      openModal(word);
    },
    [editable, openModal, word],
  );

  const handleEdit = useCallback((event: ReactMouseEvent) => {
    event.preventDefault();
    setPendingAction({ kind: "edit" });
  }, []);

  const handleFloatingFocusCapture = useCallback(() => {
    setFocusInsideFloating(true);
  }, []);

  const handleFloatingBlurCapture = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setFocusInsideFloating(false);
      }
    },
    [],
  );

  const handleCopy = useCallback(
    async (event: ReactMouseEvent) => {
      event.preventDefault();
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        if (copyTimer.current !== null) {
          window.clearTimeout(copyTimer.current);
        }
        copyTimer.current = window.setTimeout(() => {
          setCopied(false);
          copyTimer.current = null;
        }, 1200);
      } catch {
        // clipboard unavailable — silently ignore
      }
    },
    [url],
  );

  return (
    <>
      <a
        {...slateAttributes}
        ref={setRef}
        href={url}
        data-link-resource="dictionary"
        tabIndex={0}
        className={cn("cl-link cl-link-underline", FOCUS_RING_NATIVE)}
        {...getReferenceProps({
          onPointerDown: markPointerInteraction,
          onMouseDown: markPointerInteraction,
          onClick: handleClick,
          onKeyDown(event) {
            // A focused link uses Tab to enter its peek card and Escape to
            // dismiss it without indenting or exiting the enclosing Slate block.
            if (event.key === "Tab" || event.key === "Escape") {
              event.stopPropagation();
            }
          },
        })}
      >
        {children}
      </a>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager
            context={context}
            initialFocus={-1}
            returnFocus={focusInsideFloating}
            modal={false}
            order={["reference", "content"]}
          >
            <div
              ref={refs.setFloating}
              style={floatingStyles}
              contentEditable={false}
              className="z-50 w-[320px] max-w-[calc(100vw-24px)] bg-raise p-3.5 text-ink border border-keyline"
              {...getFloatingProps({
                "aria-label": `Dictionary entry for ${word}`,
                onFocusCapture: handleFloatingFocusCapture,
                onBlurCapture: handleFloatingBlurCapture,
                onKeyDown(event) {
                  event.stopPropagation();
                },
              })}
            >
              <DictLinkPeekCard
                word={word}
                editable={editable}
                copied={copied}
                onOpenWord={openModal}
                onEdit={handleEdit}
                onCopy={handleCopy}
              />
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
