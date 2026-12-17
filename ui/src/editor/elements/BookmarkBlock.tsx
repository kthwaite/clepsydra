import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { HistoryEditor } from "slate-history";
import {
  ReactEditor,
  type RenderElementProps,
  useReadOnly,
  useSlateStatic,
} from "slate-react";
import { Button } from "#/components/ui/button";
import { useBaseEmbedEditing } from "#/editor/baseEmbedEditing";
import { useBaseRendering } from "#/editor/baseRendering";
import { isBookmarkUrl } from "#/editor/bookmarkUrl";
import type { BookmarkElement } from "#/editor/schema/types";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { BookmarkLink } from "./BookmarkLink";

function UrlEditor({
  url,
  save,
  cancel,
}: {
  url: string;
  save: (value: string) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(url);
  const input = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  useEffect(() => {
    input.current?.focus();
  }, []);
  const invalid = draft !== "" && !isBookmarkUrl(draft);
  return (
    <form
      aria-label="Edit bookmark"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid) save(draft);
      }}
    >
      <label className="flex min-w-0 grow flex-col gap-1 text-sm text-ink-2">
        Bookmark URL
        {/* A single-line input silently strips newlines on paste before the
            validator sees them, turning malformed text into a different URL. */}
        <textarea
          ref={input}
          rows={1}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          className={cn(
            "w-full resize-none bg-sink px-3 py-2 text-ink",
            FOCUS_RING_NATIVE,
          )}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!invalid) save(draft);
            }
          }}
        />
      </label>
      <Button type="submit" size="sm" isDisabled={invalid}>
        Save URL
      </Button>
      <Button size="sm" variant="ghost" onPress={cancel}>
        Cancel
      </Button>
      {invalid && (
        <span id={errorId} className="w-full text-sm text-hot">
          Use an absolute http:// or https:// URL without credentials or spaces.
        </span>
      )}
    </form>
  );
}

export function BookmarkBlock({
  attributes,
  element,
  children,
}: RenderElementProps & { element: BookmarkElement }) {
  const editor = useSlateStatic();
  const readOnly = useReadOnly();
  const host = useBaseRendering();
  const editable = !readOnly && !host?.readonly;
  const {
    begin,
    cancel,
    commit,
    isActive,
    registerEntryFocus,
    restoreFocus,
    exit,
    disposeNode,
  } = useBaseEmbedEditing();
  const path = ReactEditor.findPath(editor, element);
  const active = isActive(path);
  const edit = useRef<HTMLButtonElement>(null);
  const liveElement = useRef<BookmarkElement | null>(null);
  useLayoutEffect(() => {
    liveElement.current = element;
    const focus = () => {
      edit.current?.focus();
      return !!edit.current;
    };
    const unregister = registerEntryFocus(element, {
      focusEntry: focus,
      focusEdit: focus,
    });
    return () => {
      unregister();
      liveElement.current = null;
      queueMicrotask(() => {
        if (liveElement.current !== element) disposeNode(element);
      });
    };
  }, [element, registerEntryFocus, disposeNode]);
  useEffect(() => {
    if (!editable && active) disposeNode(element);
  }, [editable, active, disposeNode, element]);
  return (
    <div {...attributes} className="my-3 bg-raise p-3">
      <div contentEditable={false}>
        {editable && active ? (
          <UrlEditor
            url={element.url}
            save={(url) => {
              HistoryEditor.withNewBatch(editor, () =>
                commit({ ...element, url }),
              );
              exit(path, "after");
            }}
            cancel={() => {
              cancel();
              restoreFocus(path);
            }}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <BookmarkLink url={element.url} />
            {editable && (
              <Button ref={edit} size="sm" onPress={() => begin(path)}>
                {element.url ? "Edit URL" : "Add URL"}
              </Button>
            )}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
