import {
  createFileRoute,
  type SearchSchemaInput,
  useNavigate,
} from "@tanstack/react-router";
import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type EntryView, useFeedEntry, useFeeds } from "#/api/feeds";
import { FeedFacetSelect } from "#/components/codex/FeedFacetSelect";
import { canonicalFeedGroups } from "#/components/codex/FeedGroupComboBox";
import { FeedManagement } from "#/components/codex/FeedManagement";
import { FeedPreferences } from "#/components/codex/FeedPreferences";
import { FeedReaderPane } from "#/components/codex/FeedReaderPane";
import { FeedRiver, type FeedRiverFilters } from "#/components/codex/FeedRiver";
import { FeatureGate } from "#/components/FeatureGate";
import { Button } from "#/components/ui/button";
import { SearchField } from "#/components/ui/search-field";
import { useDebounce } from "#/hooks/useDebounce";
import { useMobileLayout } from "#/hooks/useMobileLayout";
import { useFooterContext } from "#/store/footerContext";

type FeedsSearch = Pick<FeedRiverFilters, "group" | "feed" | "tag"> & {
  view: EntryView;
  layout?: "sources" | "timeline";
  source?: number;
  q?: string;
  manage: boolean;
  ungrouped: boolean;
  entry?: number;
};

/** A repeatable query parameter arrives as one value, a list, or not at all. */
function searchList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  return raw === undefined || raw === null || raw === "" ? [] : [raw];
}

export const Route = createFileRoute("/feeds")({
  staticData: { codexView: "feeds" },
  validateSearch: (
    search: Record<string, unknown> & SearchSchemaInput,
  ): FeedsSearch => {
    function positiveId(raw: unknown) {
      const id = typeof raw === "string" ? Number(raw) : raw;
      return typeof id === "number" && Number.isSafeInteger(id) && id > 0
        ? id
        : undefined;
    }
    const parsedGroups = searchList(search.group).filter(
      (group) => typeof group === "string" && group !== "",
    ) as string[];
    const parsedFeeds = searchList(search.feed)
      .map((feed) => (typeof feed === "number" ? feed : Number(feed)))
      .filter((feed) => Number.isFinite(feed));
    return {
      view:
        search.view === "unread" || search.view === "saved"
          ? search.view
          : "all",
      group: parsedGroups.length > 0 ? parsedGroups : undefined,
      ungrouped: search.ungrouped === true || search.ungrouped === "true",
      feed: parsedFeeds.length > 0 ? parsedFeeds : undefined,
      tag:
        typeof search.tag === "string" && search.tag ? search.tag : undefined,
      manage: search.manage === true || search.manage === "true",
      entry: positiveId(search.entry),
      source: positiveId(search.source),
      q: typeof search.q === "string" ? search.q : undefined,
      layout: search.layout === "timeline" ? "timeline" : "sources",
    };
  },
  component: FeedsRoute,
});

function FeedsRoute() {
  return (
    <FeatureGate feature="feeds">
      <FeedsPage />
    </FeatureGate>
  );
}

function FeedsPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/feeds" });
  const feedsQuery = useFeeds();
  const selectedEntryQuery = useFeedEntry(search.entry);
  const isMobile = useMobileLayout();
  const listRegionRef = useRef<HTMLElement>(null);
  const readerRegionRef = useRef<HTMLDivElement>(null);
  const previousEntryId = useRef<number | undefined>(undefined);
  const mobileListScrollTop = useRef(0);
  // The API reads an ungrouped feed as the empty group name; "" can never be a
  // real canonicalFeedGroups() value (it drops any group whose trimmed name is
  // empty), so it stays collision-free even against a group literally named
  // "__ungrouped__". A whitespace-only key is impossible for the same reason,
  // which is what makes it safe as the list's UNGROUPED option.
  const UNGROUPED_GROUP_FACET = "";
  const UNGROUPED_OPTION_KEY = " ";
  const selectedGroups = search.group ?? [];
  const selectedFeeds = search.feed ?? [];
  const apiGroups = search.ungrouped
    ? [...selectedGroups, UNGROUPED_GROUP_FACET]
    : selectedGroups;
  const q = useDebounce(search.q?.trim(), 160) || undefined;
  const layout =
    search.view === "all" ? (search.layout ?? "sources") : "timeline";
  const activeTab = search.view === "saved" ? "saved" : layout;
  const filters: FeedRiverFilters =
    search.source !== undefined
      ? {
          view: "all",
          layout: "history",
          feed: [search.source],
          q,
        }
      : {
          view: search.view,
          layout,
          q,
          group: apiGroups.length > 0 ? apiGroups : undefined,
          feed: selectedFeeds.length > 0 ? selectedFeeds : undefined,
          tag: search.tag,
        };
  const groups = feedsQuery.data?.groups ?? [];
  const feeds = groups.flatMap((group) => group.feeds);
  const source = feeds.find((feed) => feed.id === search.source);
  const sourceSummary = `${feeds.length} ${feeds.length === 1 ? "source" : "sources"}`;
  useFooterContext(
    search.entry === undefined ? ["Feeds"] : ["Feeds", `Entry ${search.entry}`],
  );

  const updateSearch = (patch: Partial<FeedsSearch>, replace = false) => {
    void navigate({
      replace,
      search: (current) => ({ ...current, ...patch }),
    });
  };

  const withinGroups = (
    feedGroup: string,
    groupNames: readonly string[],
    ungrouped: boolean,
  ) => {
    if (groupNames.length === 0 && !ungrouped) return true;
    return (
      groupNames.includes(feedGroup) ||
      (ungrouped && feedGroup === UNGROUPED_GROUP_FACET)
    );
  };

  const groupOptions = [
    ...canonicalFeedGroups(groups.map((group) => group.name)).map((name) => ({
      value: name,
      label: name,
    })),
    { value: UNGROUPED_OPTION_KEY, label: "Ungrouped" },
  ];
  const groupValue = search.ungrouped
    ? [...selectedGroups, UNGROUPED_OPTION_KEY]
    : selectedGroups;
  const feedOptions = feeds
    .filter((feed) =>
      withinGroups(feed.group, selectedGroups, search.ungrouped),
    )
    .map((feed) => ({
      value: String(feed.id),
      label: feed.title_override || feed.title,
    }));
  const tagOptions = (feedsQuery.data?.entry_tags ?? []).map((tag) => ({
    value: tag,
    label: tag,
  }));

  // A reader left open on an entry the new facets exclude misreports what you
  // are looking at, so the selection closes with the filter that excluded it.
  // Changing read or saved state should not dismiss an explicit preview.
  const selectedEntry =
    selectedEntryQuery.data?.id === search.entry
      ? selectedEntryQuery.data
      : undefined;
  const selectionSurvives = (
    groupNames: readonly string[],
    ungrouped: boolean,
    feedIds: readonly number[],
    tag?: string,
  ) => {
    // An unloaded entry cannot be judged; leave the reader as it is.
    if (!selectedEntry) return true;
    if (feedIds.length > 0 && !feedIds.includes(selectedEntry.feed_id)) {
      return false;
    }
    if (groupNames.length > 0 || ungrouped) {
      const feed = feeds.find(
        (candidate) => candidate.id === selectedEntry.feed_id,
      );
      if (feed && !withinGroups(feed.group, groupNames, ungrouped))
        return false;
    }
    return !(tag && !selectedEntry.tags.includes(tag));
  };
  const survivingEntry = (
    groupNames: readonly string[],
    ungrouped: boolean,
    feedIds: readonly number[],
    tag?: string,
  ) =>
    selectionSurvives(groupNames, ungrouped, feedIds, tag)
      ? search.entry
      : undefined;

  const hasActiveFacets =
    selectedGroups.length > 0 ||
    search.ungrouped ||
    selectedFeeds.length > 0 ||
    search.tag !== undefined;
  const [showFilters, setShowFilters] = useState(hasActiveFacets);
  const onClearFacets = () =>
    updateSearch(
      {
        group: undefined,
        ungrouped: false,
        feed: undefined,
        tag: undefined,
      },
      true,
    );

  const onGroupsChange = (next: string[]) => {
    const nextGroups = next.filter((value) => value !== UNGROUPED_OPTION_KEY);
    const nextUngrouped = next.includes(UNGROUPED_OPTION_KEY);
    // A feed id from a group that is no longer selected would silently
    // zero-result the river, so drop the orphans and keep the rest.
    const survivingFeeds = selectedFeeds.filter((id) => {
      const feed = feeds.find((candidate) => candidate.id === id);
      return feed ? withinGroups(feed.group, nextGroups, nextUngrouped) : false;
    });
    updateSearch(
      {
        group: nextGroups.length > 0 ? nextGroups : undefined,
        ungrouped: nextUngrouped,
        feed: survivingFeeds.length > 0 ? survivingFeeds : undefined,
        entry: survivingEntry(
          nextGroups,
          nextUngrouped,
          survivingFeeds,
          search.tag,
        ),
      },
      true,
    );
  };

  useEffect(() => {
    let restoreFrame: number | undefined;
    const previous = previousEntryId.current;
    previousEntryId.current = search.entry;
    if (search.entry !== undefined && previous !== search.entry) {
      readerRegionRef.current
        ?.querySelector<HTMLElement>("[data-reader-focus]")
        ?.focus();
      return;
    }
    if (search.entry === undefined && previous !== undefined) {
      if (isMobile) {
        const main = listRegionRef.current?.closest("main");
        if (main) {
          const scrollTop = mobileListScrollTop.current;
          main.scrollTop = scrollTop;
          restoreFrame = requestAnimationFrame(() => {
            const currentList = listRegionRef.current;
            if (
              previousEntryId.current === undefined &&
              currentList?.isConnected &&
              currentList.closest("main") === main
            ) {
              main.scrollTop = scrollTop;
            }
          });
        }
      }
      const selectedRow = listRegionRef.current?.querySelector<HTMLElement>(
        `[data-feed-entry-id="${previous}"]`,
      );
      (selectedRow ?? listRegionRef.current)?.focus();
    }
    return () => {
      if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame);
    };
  }, [isMobile, search.entry]);

  useEffect(() => {
    if (search.entry === undefined || search.manage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      if (
        document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement
      )
        return;
      void navigate({
        search: (current) => ({ ...current, entry: undefined }),
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, search.entry, search.manage]);
  const mobilePreview =
    isMobile && search.entry !== undefined && !search.manage;
  return (
    <div
      data-feeds-page=""
      data-mobile-preview={mobilePreview || undefined}
      className="mx-auto grid w-full max-w-[1256px] auto-rows-min px-4 py-4 md:h-full md:grid-rows-[auto_minmax(0,1fr)] md:contain-paint md:overflow-hidden md:px-10 md:py-6"
    >
      <section
        aria-label="Feed controls"
        className="min-w-0"
        hidden={mobilePreview}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-4">
          <h1 className="text-[36px] leading-none font-black tracking-[-0.04em] md:text-[46px]">
            Feeds
          </h1>
          {feedsQuery.data && (
            <span className="text-sm text-mute max-md:hidden">
              {sourceSummary}
            </span>
          )}
          <Button
            variant="secondary"
            className="ml-auto"
            onPress={() => updateSearch({ manage: !search.manage })}
          >
            {search.manage ? "Back to feeds" : "Manage subscriptions"}
          </Button>
        </div>
        {!search.manage && (
          <>
            <div className="feed-toolbar">
              <div className="feed-views">
                {(["sources", "timeline", "saved"] as const).map((tab) => (
                  <button
                    type="button"
                    key={tab}
                    aria-pressed={
                      search.source === undefined && activeTab === tab
                    }
                    onClick={() =>
                      updateSearch({
                        source: undefined,
                        layout: tab === "sources" ? "sources" : "timeline",
                        view: tab === "saved" ? "saved" : "all",
                      })
                    }
                  >
                    {
                      {
                        sources: "Sources",
                        timeline: "Timeline",
                        saved: "Saved",
                      }[tab]
                    }
                  </button>
                ))}
              </div>
              {search.source === undefined && activeTab === "timeline" && (
                <button
                  type="button"
                  className="min-h-9 cursor-pointer px-2 text-sm text-mute hover:bg-hover aria-pressed:bg-ink aria-pressed:text-ground"
                  aria-pressed={search.view === "unread"}
                  onClick={() =>
                    updateSearch({
                      view: search.view === "unread" ? "all" : "unread",
                      layout: "timeline",
                    })
                  }
                >
                  Unread only
                </button>
              )}
              <SearchField
                key={search.source ?? "all"}
                className="ml-auto w-64 max-md:ml-0 max-md:w-auto max-md:flex-1 max-md:basis-1/2"
                aria-label="Search feeds"
                placeholder={
                  search.source
                    ? "Search this source"
                    : "Search sources and headlines"
                }
                defaultValue={search.q ?? ""}
                onChange={(value) =>
                  updateSearch({ q: value || undefined }, true)
                }
              />
              {search.source === undefined && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Filter"
                  aria-expanded={showFilters}
                  onPress={() => setShowFilters(!showFilters)}
                >
                  <SlidersHorizontal className="size-4" aria-hidden /> Filter
                  {hasActiveFacets && !showFilters ? " (active)" : ""}
                </Button>
              )}
            </div>
            {search.source !== undefined && (
              <div className="flex items-center gap-3 border-b border-rule py-2">
                <h2 className="text-[21px] font-[850] tracking-[-0.025em] [overflow-wrap:anywhere]">
                  {source?.title_override ||
                    source?.title ||
                    (feedsQuery.isPending
                      ? "Loading source…"
                      : "Source unavailable")}
                </h2>
                {source && <FeedPreferences feed={source} />}
              </div>
            )}
          </>
        )}
        {!search.manage && showFilters && search.source === undefined && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-rule py-2">
            <FeedFacetSelect
              multiple
              label="Group"
              options={groupOptions}
              value={groupValue}
              onChange={onGroupsChange}
            />
            <FeedFacetSelect
              multiple
              label="Feed"
              options={feedOptions}
              value={selectedFeeds.map(String)}
              onChange={(next) => {
                const nextFeeds = next.map(Number);
                updateSearch(
                  {
                    feed: nextFeeds.length > 0 ? nextFeeds : undefined,
                    entry: survivingEntry(
                      selectedGroups,
                      search.ungrouped,
                      nextFeeds,
                      search.tag,
                    ),
                  },
                  true,
                );
              }}
            />
            <FeedFacetSelect
              label="Tag"
              options={tagOptions}
              value={search.tag ? [search.tag] : []}
              onChange={(next) =>
                updateSearch(
                  {
                    tag: next[0],
                    entry: survivingEntry(
                      selectedGroups,
                      search.ungrouped,
                      selectedFeeds,
                      next[0],
                    ),
                  },
                  true,
                )
              }
            />
            {hasActiveFacets ? (
              <Button variant="ghost" size="sm" onPress={onClearFacets}>
                Clear filters
              </Button>
            ) : null}
          </div>
        )}
      </section>

      {search.manage ? (
        <FeedManagement />
      ) : (
        <div
          className={
            search.entry === undefined
              ? "grid min-h-0 min-w-0"
              : "grid min-h-0 min-w-0 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
          }
        >
          <section
            ref={listRegionRef}
            tabIndex={-1}
            aria-label="Entry list"
            hidden={isMobile && search.entry !== undefined}
            className="min-h-0 min-w-0 overflow-y-auto outline-none"
          >
            <FeedRiver
              filters={filters}
              selectedEntryId={search.entry}
              onSelectEntry={(entry) => {
                if (isMobile) {
                  mobileListScrollTop.current =
                    listRegionRef.current?.closest("main")?.scrollTop ?? 0;
                }
                updateSearch({ entry });
              }}
            />
          </section>
          {search.entry !== undefined && (
            <div
              ref={readerRegionRef}
              className="relative min-h-0 min-w-0 md:grid md:h-full md:grid-rows-[auto_minmax(0,1fr)] md:border-l md:border-keyline"
            >
              {!isMobile && (
                <div className="flex items-center justify-between border-b border-rule bg-raise py-1 pr-1 pl-5 text-sm font-bold">
                  Preview
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Close preview"
                    onPress={() => updateSearch({ entry: undefined })}
                  >
                    <X className="size-4" aria-hidden />
                  </Button>
                </div>
              )}
              <FeedReaderPane
                showBack={isMobile}
                selectedEntryId={search.entry}
                onBack={() => updateSearch({ entry: undefined })}
                onMissing={() => updateSearch({ entry: undefined }, true)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
