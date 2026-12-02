import {
  ArrowLeft,
  BookOpen,
  Search,
  Shuffle,
  Sparkles,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type DictionaryEntry,
  type DictionaryEntrySummary,
  DictionaryNotInstalledError,
  type DictionaryStatus,
  fetchRandomWord,
  LookupNotFoundError,
  type SearchMode,
  useDictionaryBrowse,
  useDictionaryEntry,
  useDictionarySearch,
  useDictionaryStatus,
  useInstallDictionary,
  useWordOfTheDay,
} from "#/api/dictionary";
import { CodexModalShell } from "#/components/codex/CodexModalShell";
import { Tick } from "#/components/codex/Tick";
import { DictionaryEntryView } from "#/components/dictionary/DictionaryEntryView";
import { Button } from "#/components/ui/button";
import { useDebounce } from "#/hooks/useDebounce";
import { useMobileLayout } from "#/hooks/useMobileLayout";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { localDateKey } from "#/lib/time";
import { type DictionaryDialogRequest, useUiStore } from "#/store/ui";

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const MARK_SEGMENT_RE = /(<mark>[\s\S]*?<\/mark>)/gi;

type ActiveEntryTarget =
  | { kind: "none" }
  | { kind: "word"; word: string; label?: string }
  | { kind: "wotd"; date: string; label?: string }
  | { kind: "inline"; entry: DictionaryEntry; label: string; badge?: string };

type HistoryEntry = Exclude<ActiveEntryTarget, { kind: "none" }>;

function initialTarget(
  request: DictionaryDialogRequest | null,
): ActiveEntryTarget {
  const word = request?.word?.trim();
  if (word) {
    return { kind: "word", word, label: word };
  }
  return { kind: "none" };
}

function renderHighlightedSnippet(snippet: string): ReactNode {
  const parts = snippet.split(MARK_SEGMENT_RE);
  return parts.map((part, idx) => {
    if (/^<mark>[\s\S]*<\/mark>$/i.test(part)) {
      const inner = part.slice(6, -7);
      return (
        <mark
          // biome-ignore lint/suspicious/noArrayIndexKey: positional segments split from one immutable snippet string
          key={idx}
          className="rounded-sm bg-accent-tint px-0.5 text-ink"
        >
          {inner}
        </mark>
      );
    }
    return part;
  });
}

function describeInstallPhase(phase?: string | null): string {
  switch (phase) {
    case "downloading":
      return "Downloading Webster's 1913 archive…";
    case "indexing":
      return "Indexing dictionary entries…";
    default:
      return phase ? `${phase}…` : "Installing Webster's 1913…";
  }
}

function InstallPanel({
  status,
  installError,
  isPending,
  onInstall,
}: {
  status: DictionaryStatus;
  installError: Error | null;
  isPending: boolean;
  onInstall: () => void;
}) {
  const isInstalling = status.state === "installing" || isPending;
  const errorText = isInstalling
    ? null
    : (installError?.message ??
      (status.state === "error"
        ? status.error?.trim() || "Could not install Webster's 1913."
        : null));
  const progressPct =
    typeof status.progress_pct === "number"
      ? Math.max(0, Math.min(100, status.progress_pct))
      : null;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-7 py-10">
      <div className="w-full max-w-[440px] space-y-5 text-center">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 text-[13px] text-mute">
            <Tick variant={isInstalling ? "pulse" : "live"} />
            <span className="font-serif text-[18px] italic text-mute">
              Local reference
            </span>
          </div>
          <h2 className="font-serif text-[34px] leading-[1.08] tracking-[-0.02em] text-ink">
            Webster&apos;s 1913 Dictionary
          </h2>
          <p className="text-[14px] leading-[1.6] text-ink-2">
            {status.needs_rebuild
              ? "The local dictionary index needs to be rebuilt for this version (~11 MB download, indexed locally)."
              : "Download and index the 1913 Revised Unabridged edition locally (~11 MB) for instant headword, full-text, and Word of the Day lookup."}
          </p>
        </div>

        {isInstalling ? (
          <div className="space-y-2.5 rounded-xl bg-sink p-4 text-left">
            <div className="flex items-center justify-between gap-2 text-[13.5px] text-ink">
              <span role="status">{describeInstallPhase(status.phase)}</span>
              {progressPct !== null ? (
                <span className="text-mute">{progressPct}%</span>
              ) : null}
            </div>
            <div
              role="progressbar"
              aria-label="Dictionary install progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct ?? undefined}
              className="h-1.5 w-full overflow-hidden rounded-full bg-ground"
            >
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{ width: `${progressPct ?? 25}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            {errorText ? (
              <p role="alert" className="text-[13.5px] text-hot">
                {errorText}
              </p>
            ) : null}
            <Button variant="primary" onPress={onInstall}>
              <BookOpen aria-hidden size={15} />
              {errorText ? "Retry install" : "Install Webster's 1913"}
            </Button>
          </div>
        )}

        <p className="text-[13px] leading-[1.6] text-mute">
          Offline or air-gapped? Install from a local StarDict archive with{" "}
          <code className="rounded bg-sink px-1.5 py-0.5 text-[12.5px] text-ink">
            clep dictionary install --path &lt;dir&gt;
          </code>
          .
        </p>
      </div>
    </div>
  );
}

/**
 * Dedicated Webster's 1913 search, A–Z browse, Word of the Day, and entry modal.
 */
export function DictionaryModal() {
  const dictionaryDialog = useUiStore((s) => s.dictionaryDialog);
  const closeDictionary = useUiStore((s) => s.closeDictionary);

  if (!dictionaryDialog) return null;

  return (
    <DictionaryModalContent
      dictionaryDialog={dictionaryDialog}
      onClose={closeDictionary}
    />
  );
}

function DictionaryModalContent({
  dictionaryDialog,
  onClose,
}: {
  dictionaryDialog: DictionaryDialogRequest;
  onClose: () => void;
}) {
  const mobile = useMobileLayout();
  const statusQuery = useDictionaryStatus();
  const installMutation = useInstallDictionary();
  const status = statusQuery.data;
  const isReady = status?.state === "ready";

  const [query, setQuery] = useState(() => dictionaryDialog.query ?? "");
  const [mode, setMode] = useState<SearchMode>("headword");
  const [browseLetter, setBrowseLetter] = useState("A");
  const [browseCursor, setBrowseCursor] = useState<string | null>(null);
  const [priorBrowse, setPriorBrowse] = useState<{
    letter: string;
    items: DictionaryEntrySummary[];
  }>({ letter: "A", items: [] });
  const [activeIndex, setActiveIndex] = useState(0);
  const [activeTarget, setActiveTarget] = useState<ActiveEntryTarget>(() =>
    initialTarget(dictionaryDialog),
  );
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(() =>
    dictionaryDialog.word?.trim() ? "detail" : "list",
  );
  const [randomState, setRandomState] = useState<{
    pending: boolean;
    error: string | null;
  }>({ pending: false, error: null });

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const lastDialogRef = useRef<DictionaryDialogRequest>(dictionaryDialog);
  const randomRequestIdRef = useRef(0);
  const randomAbortRef = useRef<AbortController | null>(null);

  const cancelRandomRequest = useCallback(() => {
    randomRequestIdRef.current += 1;
    randomAbortRef.current?.abort();
    randomAbortRef.current = null;
  }, []);

  useEffect(
    () => () => {
      cancelRandomRequest();
    },
    [cancelRandomRequest],
  );

  // Sync external openDictionary({ word, query }) calls if modal stays mounted.
  useEffect(() => {
    if (lastDialogRef.current === dictionaryDialog) return;
    lastDialogRef.current = dictionaryDialog;
    cancelRandomRequest();
    setRandomState({ pending: false, error: null });
    setHistory([]);
    setActiveIndex(0);
    const nextWord = dictionaryDialog.word?.trim();
    if (nextWord) {
      setActiveTarget({ kind: "word", word: nextWord, label: nextWord });
      setMobilePane("detail");
    } else {
      setActiveTarget({ kind: "none" });
      setMobilePane("list");
    }
    setQuery(dictionaryDialog.query ?? "");
  }, [cancelRandomRequest, dictionaryDialog]);

  // Autofocus search input when opened without a preselected word on desktop.
  useEffect(() => {
    if (!isReady || mobile || dictionaryDialog.word?.trim()) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isReady, mobile, dictionaryDialog.word]);

  const trimmedQuery = query.trim();
  const debouncedQuery = useDebounce(query, 150);
  const effectiveQuery = trimmedQuery.length === 0 ? "" : debouncedQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  const searchQuery = useDictionarySearch(
    effectiveQuery,
    mode,
    30,
    isReady && effectiveQuery.length > 0,
  );
  const browseQuery = useDictionaryBrowse(
    browseLetter,
    browseCursor,
    50,
    isReady && !isSearching,
  );

  const lookupWord = activeTarget.kind === "word" ? activeTarget.word : "";
  const entryQuery = useDictionaryEntry(
    lookupWord,
    isReady && activeTarget.kind === "word",
  );
  const wotdDate = activeTarget.kind === "wotd" ? activeTarget.date : undefined;
  const wotdQuery = useWordOfTheDay(
    wotdDate,
    isReady && activeTarget.kind === "wotd",
  );

  const browseItems = useMemo(() => {
    const base = priorBrowse.letter === browseLetter ? priorBrowse.items : [];
    const pageItems = browseQuery.data?.items ?? [];
    if (browseCursor === null) {
      return pageItems;
    }
    const seen = new Set(base.map((item) => item.id));
    const merged = [...base];
    for (const item of pageItems) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    return merged;
  }, [priorBrowse, browseLetter, browseQuery.data, browseCursor]);

  const searchIsCurrent = effectiveQuery === trimmedQuery;
  const searchItems = searchIsCurrent ? (searchQuery.data?.items ?? []) : [];
  const visibleItems = isSearching ? searchItems : browseItems;
  const browsePageError =
    !isSearching &&
    browseCursor !== null &&
    browseQuery.isError &&
    !browseQuery.isFetching;
  const hasMoreBrowse =
    !isSearching &&
    !browsePageError &&
    (Boolean(browseQuery.data?.next_cursor) ||
      (browseQuery.isFetching && browseCursor !== null));

  const letterCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of browseQuery.data?.letters ?? []) {
      map.set(entry.letter, entry.count);
    }
    return map;
  }, [browseQuery.data?.letters]);

  const activeRowKey = `${isSearching}:${browseLetter}:${visibleItems.length}:${activeIndex}`;
  useEffect(() => {
    if (!activeRowKey) return;
    listRef.current
      ?.querySelector<HTMLElement>("[data-active]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeRowKey]);

  const detailScrollKey = useMemo(() => {
    if (activeTarget.kind === "word") return `word:${activeTarget.word}`;
    if (activeTarget.kind === "wotd") return `wotd:${activeTarget.date}`;
    if (activeTarget.kind === "inline")
      return `inline:${activeTarget.entry.id}`;
    return "none";
  }, [activeTarget]);

  useEffect(() => {
    if (!detailScrollKey || !detailRef.current) return;
    detailRef.current.scrollTop = 0;
  }, [detailScrollKey]);

  const currentResolvedHeadword = useMemo(() => {
    if (activeTarget.kind === "word") {
      return entryQuery.data?.entry.headword ?? activeTarget.word;
    }
    if (activeTarget.kind === "wotd") {
      return wotdQuery.data?.entry.headword ?? null;
    }
    if (activeTarget.kind === "inline") {
      return activeTarget.entry.headword;
    }
    return null;
  }, [
    activeTarget,
    entryQuery.data?.entry.headword,
    wotdQuery.data?.entry.headword,
  ]);

  const selectTopLevelWord = useCallback(
    (word: string) => {
      const normalized = word.trim();
      if (!normalized) return;
      cancelRandomRequest();
      setRandomState({ pending: false, error: null });
      setHistory([]);
      setActiveTarget({ kind: "word", word: normalized, label: normalized });
      if (mobile) setMobilePane("detail");
    },
    [cancelRandomRequest, mobile],
  );

  const navigateFromEntry = useCallback(
    (nextWord: string) => {
      const target = nextWord.trim();
      if (!target) return;
      cancelRandomRequest();
      setRandomState({ pending: false, error: null });

      let previousToPush: HistoryEntry | null = null;
      if (activeTarget.kind === "word") {
        if (
          !(entryQuery.error instanceof LookupNotFoundError) &&
          !entryQuery.isError
        ) {
          const label =
            entryQuery.data?.entry.headword ??
            activeTarget.label ??
            activeTarget.word;
          if (label.toLowerCase() !== target.toLowerCase()) {
            previousToPush = {
              kind: "word",
              word: activeTarget.word,
              label,
            };
          }
        }
      } else if (activeTarget.kind === "wotd") {
        const label = wotdQuery.data?.entry.headword ?? "Word of the Day";
        if (label.toLowerCase() !== target.toLowerCase()) {
          previousToPush = {
            kind: "wotd",
            date: activeTarget.date,
            label,
          };
        }
      } else if (activeTarget.kind === "inline") {
        if (
          activeTarget.entry.headword.toLowerCase() !== target.toLowerCase()
        ) {
          previousToPush = activeTarget;
        }
      }

      if (previousToPush) {
        setHistory((prev) => [...prev, previousToPush]);
      }
      setActiveTarget({ kind: "word", word: target, label: target });
      if (mobile) setMobilePane("detail");
    },
    [
      activeTarget,
      cancelRandomRequest,
      entryQuery.data?.entry.headword,
      entryQuery.error,
      entryQuery.isError,
      wotdQuery.data?.entry.headword,
      mobile,
    ],
  );

  const handleBackHistory = useCallback(() => {
    if (history.length === 0) return;
    cancelRandomRequest();
    setRandomState({ pending: false, error: null });
    const target = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    setActiveTarget(target);
  }, [cancelRandomRequest, history]);

  const handleToday = useCallback(() => {
    cancelRandomRequest();
    setRandomState({ pending: false, error: null });
    setHistory([]);
    setActiveTarget({
      kind: "wotd",
      date: localDateKey(new Date()),
      label: "Word of the Day",
    });
    if (mobile) setMobilePane("detail");
  }, [cancelRandomRequest, mobile]);

  const handleRandom = useCallback(async () => {
    cancelRandomRequest();
    const reqId = randomRequestIdRef.current;
    const controller = new AbortController();
    randomAbortRef.current = controller;
    setRandomState({ pending: true, error: null });
    setHistory([]);
    if (mobile) setMobilePane("detail");
    try {
      const result = await fetchRandomWord(controller.signal);
      if (randomRequestIdRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      randomAbortRef.current = null;
      setRandomState({ pending: false, error: null });
      setActiveTarget({
        kind: "inline",
        entry: result.entry,
        label: result.entry.headword,
        badge: "Random entry",
      });
    } catch (error) {
      if (randomRequestIdRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      randomAbortRef.current = null;
      setRandomState({
        pending: false,
        error:
          error instanceof Error
            ? error.message
            : "Could not fetch a random word.",
      });
      setActiveTarget({ kind: "none" });
    }
  }, [cancelRandomRequest, mobile]);

  const handleSelectLetter = useCallback((letter: string) => {
    setBrowseLetter(letter);
    setBrowseCursor(null);
    setPriorBrowse({ letter, items: [] });
    setActiveIndex(0);
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, []);

  const handleLoadMoreBrowse = useCallback(() => {
    const nextCursor = browseQuery.data?.next_cursor;
    if (!nextCursor) return;
    setPriorBrowse({ letter: browseLetter, items: browseItems });
    setBrowseCursor(nextCursor);
  }, [browseQuery.data?.next_cursor, browseLetter, browseItems]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.target !== searchInputRef.current) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((idx) =>
          Math.min(idx + 1, Math.max(visibleItems.length - 1, 0)),
        );
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((idx) => Math.max(idx - 1, 0));
      } else if (event.key === "Enter") {
        event.preventDefault();
        const item = visibleItems[activeIndex];
        if (item) {
          selectTopLevelWord(item.headword);
        } else if (trimmedQuery.length > 0) {
          selectTopLevelWord(trimmedQuery);
        }
      }
    },
    [activeIndex, onClose, selectTopLevelWord, trimmedQuery, visibleItems],
  );

  const previousEntry = history.length > 0 ? history[history.length - 1] : null;

  const renderLeftPane = () => (
    <div className={cn("flex min-h-0 flex-col bg-ground", mobile && "flex-1")}>
      {!isSearching ? (
        <nav
          aria-label="Browse by letter"
          className="grid grid-cols-7 gap-1 px-3 pt-3 pb-2"
        >
          {LETTERS.map((letter) => {
            const count = letterCounts.get(letter);
            const selected = browseLetter === letter;
            const emptyBucket = count === 0;
            return (
              <button
                key={letter}
                type="button"
                aria-pressed={selected}
                onClick={() => handleSelectLetter(letter)}
                className={cn(
                  "h-7 cursor-pointer rounded-md text-[12.5px] transition-colors",
                  selected
                    ? "bg-accent-tint text-accent"
                    : emptyBucket
                      ? "text-faint hover:bg-sink hover:text-mute"
                      : "text-mute hover:bg-sink hover:text-ink",
                  FOCUS_RING_NATIVE,
                )}
              >
                {letter}
              </button>
            );
          })}
        </nav>
      ) : null}

      <div
        ref={listRef}
        className="cl-noscroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-2.5"
      >
        {isSearching ? (
          searchQuery.isPending || !searchIsCurrent ? (
            <p
              role="status"
              className="px-2 py-6 text-center text-[13px] text-mute"
            >
              Searching…
            </p>
          ) : searchQuery.isError ? (
            <p
              role="alert"
              className="px-2 py-6 text-center text-[13px] text-hot"
            >
              {searchQuery.error instanceof Error
                ? searchQuery.error.message
                : "Search failed."}
            </p>
          ) : searchItems.length === 0 ? (
            <p className="px-2 py-6 text-center text-[13px] text-mute">
              No dictionary matches for “{trimmedQuery}”.
            </p>
          ) : null
        ) : browseQuery.isPending && browseItems.length === 0 ? (
          <p
            role="status"
            className="px-2 py-6 text-center text-[13px] text-mute"
          >
            Loading {browseLetter}…
          </p>
        ) : browseQuery.isError && browseItems.length === 0 ? (
          <p
            role="alert"
            className="px-2 py-6 text-center text-[13px] text-hot"
          >
            {browseQuery.error instanceof Error
              ? browseQuery.error.message
              : "Could not load letter index."}
          </p>
        ) : browseItems.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-mute">
            No entries under {browseLetter}.
          </p>
        ) : null}

        {visibleItems.map((item, idx) => {
          const isKeyboardActive = idx === activeIndex;
          const isSelectedEntry =
            currentResolvedHeadword !== null &&
            currentResolvedHeadword.toLowerCase() ===
              item.headword.toLowerCase();
          return (
            <button
              key={item.id}
              type="button"
              data-active={isKeyboardActive || undefined}
              onClick={() => {
                setActiveIndex(idx);
                selectTopLevelWord(item.headword);
              }}
              className={cn(
                "flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-colors",
                isKeyboardActive || isSelectedEntry
                  ? "bg-accent-tint"
                  : "hover:bg-sink",
                FOCUS_RING_NATIVE,
              )}
            >
              <span className="flex w-full min-w-0 items-baseline justify-between gap-2">
                <span className="min-w-0 truncate font-serif text-[18px] leading-tight text-ink">
                  {item.headword}
                </span>
                {item.part_of_speech ? (
                  <span className="shrink-0 font-serif text-[13px] italic text-mute">
                    {item.part_of_speech}
                  </span>
                ) : null}
              </span>
              {isSearching && mode === "fulltext" && item.snippet ? (
                <span className="line-clamp-2 w-full text-[12.5px] leading-[1.45] text-mute">
                  {renderHighlightedSnippet(item.snippet)}
                </span>
              ) : item.lead_definition ? (
                <span className="w-full truncate text-[12.5px] text-mute">
                  {item.lead_definition}
                </span>
              ) : null}
            </button>
          );
        })}

        {browsePageError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl bg-sink px-3 py-2 text-[12.5px] text-hot"
          >
            <span className="min-w-0 truncate">
              {browseQuery.error instanceof Error
                ? browseQuery.error.message
                : "Could not load more entries."}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => void browseQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : hasMoreBrowse ? (
          <div className="pt-2 pb-1">
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              isDisabled={browseQuery.isFetching}
              onPress={handleLoadMoreBrowse}
            >
              {browseQuery.isFetching && browseCursor !== null
                ? "Loading more…"
                : "Load more"}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );

  const renderRightPane = () => {
    let content: ReactNode;

    if (randomState.pending) {
      content = (
        <p role="status" className="text-[14px] text-mute">
          Drawing a random entry…
        </p>
      );
    } else if (randomState.error) {
      content = (
        <div className="space-y-3">
          <p role="alert" className="text-[14px] text-hot">
            {randomState.error}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onPress={() => void handleRandom()}
          >
            Try again
          </Button>
        </div>
      );
    } else if (activeTarget.kind === "none") {
      content = (
        <div className="flex h-full min-h-[240px] flex-col items-center justify-center text-center">
          <p className="font-serif text-[26px] leading-tight text-ink">
            Webster&apos;s 1913
          </p>
          <p className="mt-2 max-w-[34ch] text-[14px] leading-[1.6] text-mute">
            Select a headword from the index, search definitions, or pick
            Today&apos;s word or a Random entry.
          </p>
          {typeof status?.word_count === "number" ? (
            <p className="mt-3 text-[12.5px] text-faint">
              {status.word_count.toLocaleString()} entries indexed locally
            </p>
          ) : null}
        </div>
      );
    } else if (activeTarget.kind === "inline") {
      content = (
        <div className="space-y-3">
          {activeTarget.badge ? (
            <p className="flex items-center gap-2 text-[12.5px] text-mute">
              <Tick />
              <span>{activeTarget.badge}</span>
            </p>
          ) : null}
          <DictionaryEntryView
            entry={activeTarget.entry}
            onSelectWord={navigateFromEntry}
          />
        </div>
      );
    } else if (activeTarget.kind === "wotd") {
      if (wotdQuery.isPending) {
        content = (
          <p role="status" className="text-[14px] text-mute">
            Loading Word of the Day…
          </p>
        );
      } else if (wotdQuery.isError || !wotdQuery.data) {
        content = (
          <div className="space-y-3">
            <p role="alert" className="text-[14px] text-hot">
              {wotdQuery.error instanceof Error
                ? wotdQuery.error.message
                : "Could not load Word of the Day."}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void wotdQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        );
      } else {
        content = (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-[12.5px] text-mute">
              <Tick />
              <span>Word of the Day · {wotdQuery.data.date}</span>
            </p>
            <DictionaryEntryView
              entry={wotdQuery.data.entry}
              onSelectWord={navigateFromEntry}
            />
          </div>
        );
      }
    } else {
      // activeTarget.kind === "word"
      if (entryQuery.isPending) {
        content = (
          <p role="status" className="text-[14px] text-mute">
            Looking up “{activeTarget.word}”…
          </p>
        );
      } else if (entryQuery.error instanceof LookupNotFoundError) {
        const notFound = entryQuery.error;
        content = (
          <div className="space-y-4">
            <h2 className="font-serif text-[32px] leading-[1.1] tracking-[-0.02em] text-ink">
              No entry for “{notFound.word}”
            </h2>
            {notFound.suggestions.length > 0 ? (
              <div className="space-y-2.5">
                <p className="text-[14px] text-mute">Did you mean:</p>
                <div className="flex flex-wrap gap-2">
                  {notFound.suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => navigateFromEntry(suggestion)}
                      className={cn(
                        "cursor-pointer rounded-full bg-sink px-3 py-1 text-[13px] text-ink-2 transition-colors hover:bg-accent-tint hover:text-accent",
                        FOCUS_RING_NATIVE,
                      )}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-[14px] text-mute">
                Try another spelling or switch to Full text search.
              </p>
            )}
          </div>
        );
      } else if (entryQuery.error instanceof DictionaryNotInstalledError) {
        content = (
          <p role="status" className="text-[14px] text-mute">
            Webster&apos;s 1913 is not installed.
          </p>
        );
      } else if (entryQuery.isError || !entryQuery.data) {
        content = (
          <div className="space-y-3">
            <p role="alert" className="text-[14px] text-hot">
              {entryQuery.error instanceof Error
                ? entryQuery.error.message
                : `Could not load entry for “${activeTarget.word}”.`}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void entryQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        );
      } else {
        content = (
          <DictionaryEntryView
            entry={entryQuery.data.entry}
            matchedVia={entryQuery.data.matched_via}
            related={entryQuery.data.related}
            onSelectWord={navigateFromEntry}
          />
        );
      }
    }

    return (
      <div
        ref={detailRef}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto bg-raise px-5 py-5 md:px-7 md:py-6",
          mobile && "flex-1",
        )}
      >
        {mobile || previousEntry ? (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {mobile ? (
              <Button
                variant="ghost"
                size="sm"
                onPress={() => setMobilePane("list")}
              >
                <ArrowLeft aria-hidden size={14} />
                Back to list
              </Button>
            ) : null}
            {previousEntry ? (
              <Button variant="ghost" size="sm" onPress={handleBackHistory}>
                <ArrowLeft aria-hidden size={14} />
                Back to {previousEntry.label ?? "previous"}
              </Button>
            ) : null}
          </div>
        ) : null}
        {content}
      </div>
    );
  };

  return (
    <CodexModalShell
      ariaLabel="Webster's 1913 Dictionary"
      maxWidthClassName="max-w-[960px]"
      widthClassName="w-[94%]"
      panelClassName="flex h-[min(78dvh,720px)] flex-col rounded-[18px]"
      onDismiss={onClose}
      onKeyDown={handleKeyDown}
    >
      <div className="flex flex-wrap items-center gap-2.5 bg-ground px-4 py-3 md:px-5">
        {isReady ? (
          <>
            <label className="flex h-10 min-w-[180px] flex-1 items-center gap-2.5 rounded-full bg-raise px-3.5">
              <Search aria-hidden size={15} className="shrink-0 text-mute" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                  if (listRef.current) {
                    listRef.current.scrollTop = 0;
                  }
                  if (mobile) setMobilePane("list");
                }}
                placeholder="Search 1913 Webster's…"
                aria-label="Search dictionary"
                className={cn(
                  "min-w-0 flex-1 rounded bg-transparent text-[14.5px] text-ink placeholder:text-faint",
                  FOCUS_RING_NATIVE,
                )}
              />
              {query.length > 0 ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    setActiveIndex(0);
                    searchInputRef.current?.focus();
                  }}
                  className={cn(
                    "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-mute hover:bg-sink hover:text-ink",
                    FOCUS_RING_NATIVE,
                  )}
                >
                  <X aria-hidden size={13} />
                </button>
              ) : null}
            </label>

            <fieldset
              aria-label="Search mode"
              className="m-0 inline-flex items-center rounded-full border-0 bg-sink p-0.5"
            >
              {(
                [
                  ["headword", "Headwords"],
                  ["fulltext", "Full text"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value);
                    setActiveIndex(0);
                  }}
                  className={cn(
                    "cursor-pointer rounded-full px-3 py-1.5 text-[12.5px] text-mute transition-colors hover:text-ink aria-pressed:bg-raise aria-pressed:text-ink",
                    FOCUS_RING_NATIVE,
                  )}
                >
                  {label}
                </button>
              ))}
            </fieldset>

            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onPress={handleToday}>
                <Sparkles aria-hidden size={13} />
                Today
              </Button>
              <Button
                variant="ghost"
                size="sm"
                isDisabled={randomState.pending}
                onPress={() => void handleRandom()}
              >
                <Shuffle aria-hidden size={13} />
                Random
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center gap-2.5">
            <Tick variant="live" />
            <span className="font-serif text-[20px] leading-none text-ink">
              Webster&apos;s 1913 Dictionary
            </span>
          </div>
        )}

        <Button variant="ghost" size="sm" aria-label="Close" onPress={onClose}>
          Close
        </Button>
      </div>

      {statusQuery.isPending && !status ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-12">
          <p role="status" className="text-[14px] text-mute">
            Checking dictionary status…
          </p>
        </div>
      ) : statusQuery.isError && !status ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <p role="alert" className="text-[14px] text-hot">
            {statusQuery.error instanceof Error
              ? statusQuery.error.message
              : "Could not check dictionary status."}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onPress={() => void statusQuery.refetch()}
          >
            Retry
          </Button>
        </div>
      ) : status?.state !== "ready" ? (
        <InstallPanel
          status={status ?? { state: "not_installed", needs_rebuild: false }}
          installError={installMutation.error}
          isPending={installMutation.isPending}
          onInstall={() => installMutation.mutate()}
        />
      ) : mobile ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {mobilePane === "list" ? renderLeftPane() : renderRightPane()}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 md:grid-cols-[290px_minmax(0,1fr)]">
          {renderLeftPane()}
          {renderRightPane()}
        </div>
      )}
    </CodexModalShell>
  );
}
