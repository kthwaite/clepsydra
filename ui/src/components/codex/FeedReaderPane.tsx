import { ArrowLeft, ArrowUpRight } from "lucide-react";
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type FeedEntry,
  useFeedEntry,
  useFeeds,
  usePatchFeedEntry,
} from "#/api/feeds";
import { useQuickCapture } from "#/api/journal";
import { Button, buttonStyles } from "#/components/ui/button";
import { Dialog } from "#/components/ui/dialog";
import { useCopyToClipboard } from "#/hooks/useCopyToClipboard";
import { useOpenTodayJournal } from "#/hooks/useOpenTodayJournal";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { formatFeedTime } from "#/lib/time";

// The reader unmounts when a preview closes. Keep offsets, not article bodies,
// for the last few articles read in this tab.
const readingPositions = new Map<string, number>();

export function FeedReaderPane({
  selectedEntryId,
  feedName,
  onBack,
  onMissing,
  showBack = true,
}: {
  selectedEntryId?: number;
  feedName?: string;
  onBack: () => void;
  onMissing: (id: number) => void;
  /** The river hides behind the reader on mobile, so only that layout needs a
   * way back. Where both panes are visible the control is noise. */
  showBack?: boolean;
}) {
  const entryQuery = useFeedEntry(selectedEntryId);
  const feedsQuery = useFeeds();
  const readerRef = useRef<HTMLElement>(null);
  const scrollTop = useRef(0);
  const reportedMissingId = useRef<number | undefined>(undefined);
  const entry =
    entryQuery.data?.id === selectedEntryId ? entryQuery.data : undefined;
  const missing =
    typeof entryQuery.error === "object" &&
    entryQuery.error !== null &&
    "status" in entryQuery.error &&
    entryQuery.error.status === 404;
  const manifestFeedName = useMemo(() => {
    if (!entry) return undefined;
    for (const group of feedsQuery.data?.groups ?? []) {
      const feed = group.feeds.find(
        (candidate) => candidate.id === entry.feed_id,
      );
      if (feed) return feed.title_override || feed.title;
    }
    return undefined;
  }, [entry, feedsQuery.data]);

  const positionKey =
    entry && !entryQuery.isError
      ? `${feedsQuery.data?.preference_namespace ?? ""}:${entry.id}`
      : undefined;
  useLayoutEffect(() => {
    const reader = readerRef.current;
    if (!reader) return;
    scrollTop.current = positionKey
      ? (readingPositions.get(positionKey) ?? 0)
      : 0;
    reader.scrollTop = scrollTop.current;
    return () => {
      if (!positionKey) return;
      readingPositions.delete(positionKey);
      if (scrollTop.current <= 0) return;
      readingPositions.set(positionKey, scrollTop.current);
      if (readingPositions.size > 64) {
        const oldest = readingPositions.keys().next();
        if (!oldest.done) readingPositions.delete(oldest.value);
      }
    };
  }, [positionKey]);

  useEffect(() => {
    if (selectedEntryId === undefined) reportedMissingId.current = undefined;
  }, [selectedEntryId]);

  useEffect(() => {
    if (
      selectedEntryId === undefined ||
      !missing ||
      reportedMissingId.current === selectedEntryId
    ) {
      return;
    }
    reportedMissingId.current = selectedEntryId;
    onMissing(selectedEntryId);
  }, [missing, onMissing, selectedEntryId]);

  return (
    <section
      ref={readerRef}
      aria-label="Feed reader"
      data-reader-focus={showBack ? undefined : ""}
      tabIndex={showBack ? undefined : -1}
      className="h-full min-h-0 min-w-0 overflow-y-auto bg-ground outline-none"
      onScroll={(event) => {
        scrollTop.current = event.currentTarget.scrollTop;
      }}
    >
      {showBack ? (
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-rule bg-ground px-4 py-1">
          <Button
            aria-label="Back to entries"
            data-reader-focus
            variant="ghost"
            size="sm"
            onPress={onBack}
          >
            <ArrowLeft aria-hidden className="size-4" />
            Back to entries
          </Button>
          {selectedEntryId !== undefined ? (
            <span className="text-[12.5px] text-mute tabular-nums">
              Entry {selectedEntryId}
            </span>
          ) : null}
        </div>
      ) : null}

      {selectedEntryId === undefined ? (
        <div className="grid min-h-64 place-content-center px-6 py-12 text-center">
          <p className="font-[800] tracking-[-0.025em] text-[26px] leading-tight text-ink">
            Select an entry to read
          </p>
          <p className="mt-2 max-w-sm text-[13.5px] text-mute">
            Choose Preview from an entry’s menu to read its stored copy.
          </p>
        </div>
      ) : entryQuery.isPending ||
        entryQuery.isLoading ||
        (!entry && !entryQuery.isError) ? (
        <div
          role="status"
          className="px-4 py-12 text-center text-[13.5px] text-mute"
        >
          Loading entry {selectedEntryId}…
        </div>
      ) : missing ? (
        <div className="px-4 py-10 text-center">
          <p className="text-[15px] font-medium text-ink">
            Entry {selectedEntryId} is no longer available
          </p>
          <p className="mt-1 text-[13.5px] text-mute">Returning to entries.</p>
        </div>
      ) : entryQuery.isError ? (
        <div
          role="alert"
          className="m-4 bg-hot/5 px-4 py-3 text-[13.5px] text-hot"
        >
          <p>
            Entry {selectedEntryId} could not be loaded.{" "}
            {errorMessage(entryQuery.error)}
          </p>
          <Button
            size="sm"
            className="mt-3"
            onPress={() => entryQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : entry ? (
        <ReaderArticle
          key={entry.id}
          entry={entry}
          feedName={manifestFeedName ?? feedName}
        />
      ) : null}
    </section>
  );
}

function ReaderArticle({
  entry,
  feedName,
}: {
  entry: FeedEntry;
  feedName?: string;
}) {
  const titleId = `feed-reader-title-${entry.id}`;
  const originalUrl = safeFeedEntryUrl(entry.url);
  const markdownLink = feedEntryMarkdownLink(entry.title, entry.url);
  const timestamp = entry.published_at ?? entry.fetched_at;
  const { copied, copy } = useCopyToClipboard();
  const patchEntry = usePatchFeedEntry();
  const [mutationError, setMutationError] = useState<unknown>(null);
  const [isEditingTags, setIsEditingTags] = useState(false);
  const [capture, setCapture] = useState<"editing" | "captured" | null>(null);

  async function mutate(change: { read: boolean } | { bookmarked: boolean }) {
    setMutationError(null);
    try {
      await patchEntry.mutateAsync({ id: entry.id, ...change });
    } catch (error) {
      setMutationError(error);
    }
  }

  return (
    <article
      aria-labelledby={titleId}
      className="mx-auto min-w-0 max-w-[748px] wrap-anywhere px-4 pt-4 pb-8 md:px-6"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {originalUrl ? (
          <a
            href={originalUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonStyles("primary", "sm", FOCUS_RING_NATIVE)}
          >
            Open original
            <ArrowUpRight aria-hidden className="size-4" />
          </a>
        ) : null}
        {markdownLink ? (
          <Button size="sm" onPress={() => setCapture("editing")}>
            Capture in journal
          </Button>
        ) : null}
        {markdownLink ? (
          <Button size="sm" onPress={() => void copy(markdownLink)}>
            {copied ? "Copied" : "Copy link"}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-ink-2"
          isDisabled={patchEntry.isPending}
          onPress={() => void mutate({ read: !entry.read })}
        >
          {entry.read ? "Mark unread" : "Mark read"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={entry.bookmarked ? "text-ink" : "text-ink-2"}
          isDisabled={patchEntry.isPending}
          onPress={() => void mutate({ bookmarked: !entry.bookmarked })}
        >
          {entry.bookmarked ? "Unsave" : "Save"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-ink-2"
          isDisabled={patchEntry.isPending}
          onPress={() => {
            setMutationError(null);
            setIsEditingTags(true);
          }}
        >
          Edit tags
        </Button>
      </div>

      {mutationError ? (
        <div
          role="alert"
          className="mt-3 bg-hot/5 px-4 py-3 text-[13.5px] text-hot"
        >
          {errorMessage(mutationError, "The entry change could not be saved.")}
        </div>
      ) : null}

      {capture === "editing" && markdownLink ? (
        <FeedCaptureEditor
          markdownLink={markdownLink}
          onCancel={() => setCapture(null)}
          onCaptured={() => setCapture("captured")}
        />
      ) : null}
      {capture === "captured" ? <CapturedEntry /> : null}
      {isEditingTags ? (
        <FeedTagEditor entry={entry} onClose={() => setIsEditingTags(false)} />
      ) : null}

      <header className="mt-6 flex flex-col gap-3">
        <h2
          id={titleId}
          className="text-[25px] leading-[1.2] font-[850] tracking-[-0.04em] text-ink"
        >
          {originalUrl ? (
            <a
              href={originalUrl}
              target="_blank"
              rel="noreferrer"
              className={cn(
                "decoration-accent decoration-2 underline-offset-[6px] hover:underline",
                FOCUS_RING_NATIVE,
              )}
            >
              {entry.title}
            </a>
          ) : (
            entry.title
          )}
        </h2>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-mute">
          {feedName ? <span className="text-ink-2">{feedName}</span> : null}
          {entry.author ? <span>{entry.author}</span> : null}
          <time dateTime={timestamp} className="tabular-nums">
            {formatFeedTime(timestamp)}
          </time>
          <span>{entry.read ? "Read" : "Unread"}</span>
          {entry.bookmarked ? <span className="text-ink">Saved</span> : null}
          {entry.tags.map((tag) => (
            <span
              key={tag}
              className="bg-sink px-2.5 py-0.5 text-[12.5px] text-ink-2"
            >
              #{tag}
            </span>
          ))}
        </div>
      </header>

      <div className="mt-5 border-t border-rule pt-5">
        {entry.content_html ? (
          <StoredBody html={entry.content_html} />
        ) : (
          <p className="text-[14px] text-mute">
            This entry has no stored body.
            {originalUrl ? " Open the original to continue reading." : null}
          </p>
        )}
      </div>
    </article>
  );
}

const StoredBody = memo(function StoredBody({ html }: { html: string }) {
  function observeBlocks(body: HTMLDivElement | null) {
    const blocks = body?.querySelectorAll<HTMLElement>("table, pre");
    if (!blocks?.length) return;

    // CSS already confines horizontal overflow to each table/code block.
    // Only add a tab stop when there's actually something to scroll.
    const update = () => {
      for (const block of blocks) {
        if (block.scrollWidth > block.clientWidth) block.tabIndex = 0;
        else block.removeAttribute("tabindex");
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    for (const block of blocks) observer.observe(block);
    return () => observer.disconnect();
  }

  return (
    <div
      ref={observeBlocks}
      className="feed-entry-content [&_:is(table,pre):focus-visible]:outline-2 [&_:is(table,pre):focus-visible]:outline-offset-2 [&_:is(table,pre):focus-visible]:outline-ink"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: the backend sanitizes feed HTML with ammonia before storage, and the DTO returns that stored HTML unchanged
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

function CapturedEntry() {
  const openTodayJournal = useOpenTodayJournal();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 bg-sink px-4 py-2.5">
      <div role="status" className="text-[13.5px] text-ink-2">
        Captured in today’s journal.
      </div>
      <Button size="sm" onPress={openTodayJournal}>
        Open today’s journal
      </Button>
    </div>
  );
}

export function FeedCaptureEditor({
  markdownLink,
  onCaptured,
  onCancel,
  dialog = false,
}: {
  markdownLink: string;
  onCaptured: () => void;
  onCancel: () => void;
  dialog?: boolean;
}) {
  const capture = useQuickCapture();
  return (
    <EntryEditor
      dialog={dialog}
      label="Journal entry"
      initialValue={`- ${markdownLink}`}
      pending={capture.isPending}
      onCancel={onCancel}
      onSubmit={async (draft) => {
        await capture.mutateAsync(draft.trim());
        onCaptured();
      }}
    />
  );
}

export function FeedTagEditor({
  entry,
  onClose,
  dialog = false,
}: {
  entry: FeedEntry;
  onClose: () => void;
  dialog?: boolean;
}) {
  const patch = usePatchFeedEntry();
  return (
    <EntryEditor
      dialog={dialog}
      tags
      label={`Tags for ${entry.title}`}
      initialValue={entry.tags.join(", ")}
      pending={patch.isPending}
      onCancel={onClose}
      onSubmit={async (draft) => {
        await patch.mutateAsync({
          id: entry.id,
          tags: normalizeFeedEntryTags(draft),
        });
        onClose();
      }}
    />
  );
}

function EntryEditor({
  dialog,
  tags = false,
  label,
  initialValue,
  pending,
  onCancel,
  onSubmit,
}: {
  dialog: boolean;
  tags?: boolean;
  label: string;
  initialValue: string;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (draft: string) => Promise<void>;
}) {
  const fieldId = useId();
  const [draft, setDraft] = useState(initialValue);
  const [failure, setFailure] = useState<string | null>(null);
  const lock = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const invalid = !tags && !draft.trim();

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }, []);

  function cancel() {
    if (!pending && !lock.current) onCancel();
  }

  const form = (
    <form
      ref={formRef}
      className={cn("grid gap-3", !dialog && "mt-3 bg-sink p-3")}
      onSubmit={async (event) => {
        event.preventDefault();
        if (invalid || pending || lock.current) return;
        lock.current = true;
        setFailure(null);
        try {
          await onSubmit(draft);
        } catch (err) {
          setFailure(
            errorMessage(
              err,
              tags
                ? "Could not save tags. Try again."
                : "Capture failed. Try again.",
            ),
          );
        } finally {
          lock.current = false;
        }
      }}
    >
      <label
        htmlFor={fieldId}
        className="min-w-0 wrap-anywhere text-[13px] text-ink-2"
      >
        {label}
        {tags ? (
          <input
            id={fieldId}
            disabled={pending}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="reading, systems"
            className={cn(
              "mt-1 block h-9 w-full border border-keyline bg-ground px-3 text-[14px] text-ink",
              FOCUS_RING_NATIVE,
            )}
          />
        ) : (
          <textarea
            id={fieldId}
            disabled={pending}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className={cn(
              "mt-1 block min-h-24 w-full resize-y border border-keyline bg-ground px-3 py-2 text-[14px] text-ink",
              FOCUS_RING_NATIVE,
            )}
          />
        )}
      </label>
      {failure ? (
        <div role="alert" className="text-[13.5px] font-bold text-ink">
          {failure}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          isDisabled={pending || invalid}
        >
          {tags
            ? pending
              ? "Saving…"
              : "Save tags"
            : pending
              ? "Capturing…"
              : "Capture"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          isDisabled={pending}
          onPress={cancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );

  return dialog ? (
    <Dialog
      isOpen
      title={tags ? "Edit tags" : "Capture in journal"}
      isDismissable={!pending}
      isCloseDisabled={pending}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      {form}
    </Dialog>
  ) : (
    form
  );
}

export function safeFeedEntryUrl(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function feedEntryMarkdownLink(
  title: string,
  url: string | null | undefined,
): string | null {
  const safeUrl = safeFeedEntryUrl(url);
  if (!safeUrl) return null;
  const label = title
    .replace(/[\r\n]+/g, " ")
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
  const destination = /[()]/.test(safeUrl) ? `<${safeUrl}>` : safeUrl;
  return `[${label}](${destination})`;
}

export function normalizeFeedEntryTags(value: string) {
  return [
    ...new Set(
      value
        .split(",")
        .map((tag) => tag.trim().replace(/^#+/, ""))
        .filter(Boolean),
    ),
  ];
}

function errorMessage(error: unknown, fallback = "Try again.") {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    if ("error" in error && error.error) return String(error.error);
    if ("message" in error && error.message) return String(error.message);
  }
  return fallback;
}
