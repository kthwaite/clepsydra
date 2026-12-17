import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { formatApiError } from "#/api/error";
import {
  type EntryFilters,
  type EntryView,
  type Feed,
  type FeedEntry,
  feedEntriesInfiniteOptions,
  useFeeds,
  useMarkFeedEntriesRead,
  usePatchFeedEntry,
} from "#/api/feeds";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import {
  feedEntryBoundary,
  formatFeedDay,
  formatRelativeTime,
} from "#/lib/time";
import { FeedEntryActions, FeedEntryActionsProvider } from "./FeedEntryActions";
import { ExcludedTitle, FeedPreferences } from "./FeedPreferences";
import { safeFeedEntryUrl } from "./FeedReaderPane";
import "./feeds.css";

export type FeedRiverFilters = EntryFilters & { view: EntryView };

function errorMessage(error: unknown, fallback: string) {
  if (typeof error === "object" && error && "message" in error)
    return String(error.message);
  return formatApiError(error, fallback);
}

function host(url: string | null | undefined) {
  const safe = safeFeedEntryUrl(url);
  if (safe) return new URL(safe).hostname.replace(/^www\./i, "");
}

function SourceLink({ feed }: { feed: Feed }) {
  const navigate = useNavigate();
  return (
    <a
      className="feed-source"
      href={`/feeds?source=${feed.id}`}
      onClick={(event) => {
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        )
          return;
        event.preventDefault();
        void navigate({ to: "/feeds", search: { source: feed.id } });
      }}
    >
      {feed.title_override || feed.title || host(feed.url)}
    </a>
  );
}

function useHeadlineKeys(compact: boolean, preview: (id: number) => void) {
  const list = useRef<HTMLElement>(null);
  const openPreview = useEffectEvent(preview);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const root = list.current;
      if (
        !root ||
        event.defaultPrevented ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.isComposing ||
        root.closest("[hidden], [inert], [aria-hidden=true]")
      )
        return;
      const target = event.target;
      const headline =
        target instanceof HTMLElement &&
        root.contains(target) &&
        target.hasAttribute("data-feed-entry-id")
          ? target
          : null;
      if (
        !headline &&
        (compact || (target !== document.body && target !== root.parentElement))
      )
        return;
      if (event.key === "j" || event.key === "k") {
        const links = root.querySelectorAll<HTMLElement>(
          "[data-feed-entry-id]",
        );
        const index = headline
          ? Array.prototype.indexOf.call(links, headline)
          : -1;
        const next =
          event.key === "j"
            ? index + 1
            : index === -1
              ? links.length - 1
              : index - 1;
        event.preventDefault();
        links[next]?.focus();
      } else if (headline && event.key === " ") {
        event.preventDefault();
        openPreview(Number(headline.dataset.feedEntryId));
      } else if (headline && event.key === "s" && !event.repeat) {
        event.preventDefault();
        headline
          .closest("article")
          ?.querySelector<HTMLButtonElement>("[data-feed-save]")
          ?.click();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [compact]);
  return list;
}

export function FeedRiver({
  filters,
  compact = false,
  selectedEntryId,
  onSelectEntry,
}: {
  filters: FeedRiverFilters;
  compact?: boolean;
  selectedEntryId?: number;
  onSelectEntry?: (id: number) => void;
}) {
  const results = useInfiniteQuery(feedEntriesInfiniteOptions(filters));
  const subscriptions = useFeeds();
  const read = usePatchFeedEntry();
  const bulk = useMarkFeedEntriesRead();
  const navigate = useNavigate();
  const preview =
    onSelectEntry ??
    ((entry: number) => void navigate({ to: "/feeds", search: { entry } }));
  const list = useHeadlineKeys(compact, preview);
  const [suggestion, setSuggestion] = useState<FeedEntry | null>(null);
  const sources = useMemo(() => {
    const map = new Map<number, Feed>();
    for (const group of subscriptions.data?.groups ?? [])
      for (const feed of group.feeds) map.set(feed.id, feed);
    return map;
  }, [subscriptions.data]);
  const suggestedFeed = suggestion && sources.get(suggestion.feed_id);
  const grouped = filters.layout === "sources";
  const history = filters.layout === "history";
  // The server orders whole source groups by their lead article. Never sort
  // their individual headlines back into a global chronological stream.
  const sections = useMemo(() => {
    const groups = new Map<string | number, FeedEntry[]>();
    for (const page of results.data?.pages ?? [])
      for (const entry of page.entries) {
        const key = compact
          ? "home"
          : grouped
            ? entry.feed_id
            : formatFeedDay(entry.published_at ?? entry.fetched_at);
        const group = groups.get(key);
        if (group) group.push(entry);
        else groups.set(key, [entry]);
      }
    return [...groups];
  }, [compact, grouped, results.data]);
  const first = sections[0]?.[1][0];
  const error = results.error ?? (compact ? null : subscriptions.error);
  const changeError = read.error ?? bulk.error;
  if (results.isPending)
    return (
      <p
        className="py-4 text-mute"
        role="status"
        aria-label="Loading feed entries"
      >
        Loading feed entries…
      </p>
    );

  function row(entry: FeedEntry) {
    const feed = sources.get(entry.feed_id);
    const time = entry.published_at ?? entry.fetched_at;
    const url = safeFeedEntryUrl(entry.url);
    const domain = host(url);
    const offSite = domain && domain !== host(feed?.site_url ?? feed?.url);
    const titleId = `feed-entry-${entry.id}`;
    const title = entry.title || domain || "Untitled post";
    const markOpened = () => {
      if (!entry.read) read.mutate({ id: entry.id, read: true });
    };
    return (
      <article
        key={entry.id}
        aria-labelledby={titleId}
        aria-current={selectedEntryId === entry.id || undefined}
        className={cn(
          "feed-article",
          !grouped && !history && "feed-with-source",
        )}
      >
        {!grouped &&
          !history &&
          (feed ? (
            <SourceLink feed={feed} />
          ) : (
            <span className="text-mute">{domain ?? "Saved source"}</span>
          ))}
        <div className="feed-copy">
          <h3 id={titleId} className={entry.read ? "text-mute" : "text-ink"}>
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                data-feed-entry-id={entry.id}
                onClick={markOpened}
                onAuxClick={(event) => {
                  if (event.button === 1) markOpened();
                }}
              >
                {title}
                <ArrowUpRight
                  aria-hidden
                  className="ml-1 inline size-3.5 align-baseline text-mute"
                />
              </a>
            ) : (
              <button
                type="button"
                data-feed-entry-id={entry.id}
                onClick={() => preview(entry.id)}
              >
                {title}
              </button>
            )}
          </h3>
          {offSite && feed && <span>{domain}</span>}
          {!compact && !grouped && entry.author && <span>{entry.author}</span>}
          {!compact && entry.tags.map((tag) => <span key={tag}>#{tag}</span>)}
          {history && feed && <ExcludedTitle feed={feed} title={entry.title} />}
        </div>
        <time title={new Date(time).toLocaleString()} dateTime={time}>
          {formatRelativeTime(time)}
        </time>
        <div className="feed-actions">
          <FeedEntryActions
            entry={entry}
            compact={compact}
            onPreview={() => preview(entry.id)}
            onExclude={feed ? () => setSuggestion(entry) : undefined}
          />
        </div>
      </article>
    );
  }
  return (
    <section aria-label="Feed river" ref={list} className="feed-river">
      {error && (
        <p className="py-3" role="alert">
          {errorMessage(
            error,
            results.error
              ? "Feed entries could not be loaded."
              : "Feed subscriptions could not be loaded.",
          )}
        </p>
      )}
      {changeError && (
        <p className="py-3" role="alert">
          {errorMessage(changeError, "The read status could not be saved.")}
        </p>
      )}
      {!first && !error && (
        <p className="py-5 text-mute">
          {filters.q ||
          filters.tag ||
          filters.group?.length ||
          (!history && filters.feed?.length)
            ? "No matching posts. Try a different search or filter."
            : filters.view === "saved"
              ? "No saved entries. Use Save on a headline to keep it here."
              : filters.view === "unread"
                ? "No unread entries."
                : compact
                  ? "No recent posts from followed sources."
                  : history
                    ? "No posts retained for this source."
                    : "No posts to show. Check your subscriptions or refresh feeds."}
        </p>
      )}
      {!compact && first && filters.view === "unread" && !filters.q && (
        <div className="flex justify-end pt-2">
          <Button
            size="sm"
            isDisabled={bulk.isPending}
            onPress={() =>
              bulk.mutate({
                before: feedEntryBoundary(
                  first.published_at ?? first.fetched_at,
                  first.id,
                ),
                feed: filters.feed,
                group: filters.group,
                tag: filters.tag,
                layout: "timeline",
              })
            }
          >
            {bulk.isPending ? "Marking…" : "Mark all read"}
          </Button>
        </div>
      )}
      <FeedEntryActionsProvider>
        {sections.map(([key, entries]) => {
          if (compact) return entries.map(row);
          const feed = sources.get(entries[0].feed_id);
          if (grouped)
            return (
              <section key={key} className="feed-cluster">
                <div className="feed-byline">
                  {feed && (
                    <>
                      <h2>
                        <SourceLink feed={feed} />
                      </h2>
                      <FeedPreferences feed={feed} />
                    </>
                  )}
                </div>
                <div className="min-w-0">{entries.map(row)}</div>
              </section>
            );
          return (
            <section key={key}>
              <div className="sticky top-0 z-10 border-b border-rule bg-ground py-2">
                <h2 className="text-[14px] font-[800]">{key}</h2>
              </div>
              {entries.map(row)}
            </section>
          );
        })}
      </FeedEntryActionsProvider>
      {suggestion && suggestedFeed && (
        <FeedPreferences
          feed={suggestedFeed}
          suggest={suggestion.title}
          onClose={() => setSuggestion(null)}
        />
      )}
      {!compact && results.hasNextPage && (
        <Button
          className="my-4 w-full"
          isDisabled={results.isFetchingNextPage}
          onPress={() => results.fetchNextPage()}
        >
          {results.isFetchingNextPage ? "Loading more…" : "Load more"}
        </Button>
      )}
    </section>
  );
}
