import { BookOpen, Shuffle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type DictionaryEntry,
  DictionaryNotInstalledError,
  type DictionaryStatus,
  fetchRandomWord,
  type ParsedQuote,
  type ParsedSense,
  useDictionaryStatus,
  useInstallDictionary,
  useWordOfTheDay,
} from "#/api/dictionary";
import { Section } from "#/components/codex/Section";
import { Eyebrow, EyebrowAction } from "#/components/mobile/MobileParts";
import { Button } from "#/components/ui/button";
import { useOnlineStatus } from "#/hooks/useOnlineStatus";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { useUiStore } from "#/store/ui";

interface LeadSenseItem {
  key: string;
  numLabel: string;
  sense: ParsedSense;
}

interface EntryPreview {
  pronunciation: string;
  partOfSpeech: string;
  etymology: string;
  leadSenses: LeadSenseItem[];
  hasMoreSenses: boolean;
  featuredQuote: ParsedQuote | null;
  fallbackDefinition: string;
}

type SurfaceState =
  | { kind: "hidden" }
  | {
      kind: "install";
      status: DictionaryStatus;
      isInstalling: boolean;
      installErrorText: string | null;
      onInstall: () => void;
    }
  | { kind: "loading" }
  | { kind: "wotd_error"; message: string; onRetry: () => void }
  | { kind: "ready"; entry: DictionaryEntry };

function cleanSenseLabel(label: string): string {
  return label.trim().replace(/^\((.*)\)$/, "$1");
}

function formatSenseNumber(
  number: string | null | undefined,
  index: number,
): string {
  const raw = number?.trim().replace(/\.$/, "");
  return `${raw || String(index + 1)}.`;
}

function describeInstallPhase(phase?: string | null): string {
  switch (phase) {
    case "downloading":
      return "Downloading…";
    case "indexing":
      return "Indexing…";
    default:
      return phase ? `${phase}…` : "Installing…";
  }
}

function pickFeaturedQuote(senses: ParsedSense[]): ParsedQuote | null {
  let firstQuote: ParsedQuote | null = null;
  for (const sense of senses) {
    for (const quote of sense.quotes) {
      if (!quote.text.trim()) continue;
      if (quote.author?.trim()) return quote;
      if (!firstQuote) firstQuote = quote;
    }
  }
  return firstQuote;
}

function extractEntryPreview(entry: DictionaryEntry): EntryPreview {
  const pronunciation =
    entry.pronunciation?.trim() ||
    entry.homographs
      .find((homograph) => homograph.pronunciation?.trim())
      ?.pronunciation?.trim() ||
    "";
  const partOfSpeech =
    entry.part_of_speech?.trim() ||
    entry.homographs
      .find((homograph) => homograph.part_of_speech?.trim())
      ?.part_of_speech?.trim() ||
    "";
  const etymology =
    entry.homographs
      .find((homograph) => homograph.etymology?.trim())
      ?.etymology?.trim() || "";
  const allSenses = entry.homographs.flatMap((homograph) => homograph.senses);
  const senseCounts = new Map<string, number>();
  const leadSenses = allSenses.slice(0, 2).map((sense, index) => {
    const numLabel = formatSenseNumber(sense.number, index);
    const sig = `${numLabel}:${sense.definition}`;
    const seen = (senseCounts.get(sig) ?? 0) + 1;
    senseCounts.set(sig, seen);
    return { key: `${seen}:${sig}`, numLabel, sense };
  });
  const hasMoreSenses = allSenses.length > 2;
  const featuredQuote = pickFeaturedQuote(allSenses);
  const fallbackDefinition =
    entry.lead_definition.trim() || entry.raw_text.trim();

  return {
    pronunciation,
    partOfSpeech,
    etymology,
    leadSenses,
    hasMoreSenses,
    featuredQuote,
    fallbackDefinition,
  };
}

function useDictionarySurfaceState(date: string): SurfaceState {
  const online = useOnlineStatus();
  const statusQuery = useDictionaryStatus();
  const installMutation = useInstallDictionary();
  const status = statusQuery.data;
  const isReady = status?.state === "ready";
  const wotdQuery = useWordOfTheDay(date, isReady);

  if (!status) {
    return { kind: "hidden" };
  }

  if (status.state !== "ready") {
    const isInstalling =
      status.state === "installing" || installMutation.isPending;
    const installErrorText = isInstalling
      ? null
      : (installMutation.error?.message ??
        (status.state === "error"
          ? status.error?.trim() || "Could not install Webster's 1913."
          : null));

    return {
      kind: "install",
      status,
      isInstalling,
      installErrorText,
      onInstall: () => installMutation.mutate(),
    };
  }

  if (wotdQuery.isPending && !wotdQuery.data) {
    return online ? { kind: "loading" } : { kind: "hidden" };
  }

  if (wotdQuery.error instanceof DictionaryNotInstalledError) {
    return { kind: "hidden" };
  }

  if (!wotdQuery.data) {
    if (!online) {
      return { kind: "hidden" };
    }
    return {
      kind: "wotd_error",
      message:
        wotdQuery.error instanceof Error
          ? wotdQuery.error.message
          : "Could not load today's word.",
      onRetry: () => void wotdQuery.refetch(),
    };
  }

  return { kind: "ready", entry: wotdQuery.data.entry };
}

/**
 * Full-width Atrium editorial band displaying Webster's 1913 Word of the Day,
 * random shuffle + today's-word reset, and one-click install progress/retry.
 */
export function WordOfTheDayPanel({
  date,
  className,
}: {
  date: string;
  className?: string;
}) {
  const openDictionary = useUiStore((s) => s.openDictionary);
  const surface = useDictionarySurfaceState(date);

  const [randomPick, setRandomPick] = useState<{
    forDate: string;
    entry: DictionaryEntry;
  } | null>(null);
  const [randomPending, setRandomPending] = useState(false);
  const [randomError, setRandomError] = useState<string | null>(null);
  const randomRequestIdRef = useRef(0);
  const randomAbortRef = useRef<AbortController | null>(null);

  const cancelRandomRequest = useCallback(() => {
    randomRequestIdRef.current += 1;
    randomAbortRef.current?.abort();
    randomAbortRef.current = null;
  }, []);

  // Reset any random draw and abort in-flight requests when the local day changes.
  useEffect(() => {
    if (!date) return;
    cancelRandomRequest();
    setRandomPick(null);
    setRandomPending(false);
    setRandomError(null);
  }, [date, cancelRandomRequest]);

  useEffect(
    () => () => {
      cancelRandomRequest();
    },
    [cancelRandomRequest],
  );

  const handleResetToday = useCallback(() => {
    cancelRandomRequest();
    setRandomPick(null);
    setRandomPending(false);
    setRandomError(null);
  }, [cancelRandomRequest]);

  const handleAnotherWord = useCallback(async () => {
    cancelRandomRequest();
    const reqId = randomRequestIdRef.current;
    const controller = new AbortController();
    randomAbortRef.current = controller;
    setRandomPending(true);
    setRandomError(null);

    try {
      const result = await fetchRandomWord(controller.signal);
      if (randomRequestIdRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      randomAbortRef.current = null;
      setRandomPick({ forDate: date, entry: result.entry });
      setRandomPending(false);
    } catch (error) {
      if (randomRequestIdRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      randomAbortRef.current = null;
      setRandomPending(false);
      setRandomError(
        error instanceof Error
          ? error.message
          : "Could not fetch a random word.",
      );
    }
  }, [cancelRandomRequest, date]);

  const activeRandom =
    surface.kind === "ready" && randomPick?.forDate === date
      ? randomPick.entry
      : null;
  const displayedEntry =
    surface.kind === "ready" ? (activeRandom ?? surface.entry) : null;

  const preview = useMemo(
    () => (displayedEntry ? extractEntryPreview(displayedEntry) : null),
    [displayedEntry],
  );

  if (surface.kind === "hidden") {
    return null;
  }

  const isErrorPip =
    (surface.kind === "install" && Boolean(surface.installErrorText)) ||
    surface.kind === "wotd_error";
  const pip = isErrorPip ? "hot" : surface.kind === "ready" ? "cool" : "dim";
  const caption = activeRandom
    ? "Random pick · Webster's 1913"
    : "Webster's 1913";

  return (
    <Section
      label="Word of the Day"
      caption={caption}
      pip={pip}
      wrapHeader
      className={className}
      action={
        <>
          {activeRandom ? (
            <Button variant="ghost" size="sm" onPress={handleResetToday}>
              Today&apos;s word
            </Button>
          ) : null}
          {displayedEntry ? (
            <Button
              variant="ghost"
              size="sm"
              aria-busy={randomPending || undefined}
              onPress={() => void handleAnotherWord()}
            >
              <Shuffle aria-hidden size={13} />
              Another word
            </Button>
          ) : null}
          <button
            type="button"
            onClick={() => openDictionary?.()}
            className={cn(
              "cursor-pointer rounded-sm text-[14px] text-accent hover:underline",
              FOCUS_RING_NATIVE,
            )}
          >
            Dictionary →
          </button>
        </>
      }
    >
      {surface.kind === "install" ? (
        <InstallBanner
          status={surface.status}
          isInstalling={surface.isInstalling}
          installErrorText={surface.installErrorText}
          onInstall={surface.onInstall}
        />
      ) : surface.kind === "loading" ? (
        <p role="status" className="m-0 text-[14px] text-mute">
          Loading today&apos;s word…
        </p>
      ) : surface.kind === "wotd_error" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sink px-5 py-4">
          <p className="m-0 text-[14px] text-ink-2">{surface.message}</p>
          <Button variant="secondary" size="sm" onPress={surface.onRetry}>
            Retry
          </Button>
        </div>
      ) : displayedEntry && preview ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-10">
          <div className="min-w-0 space-y-2.5 lg:col-span-5">
            <button
              type="button"
              onClick={() =>
                openDictionary?.({ word: displayedEntry.headword })
              }
              className={cn(
                "cursor-pointer rounded-sm text-left font-serif text-[clamp(36px,4vw,52px)] leading-[1.02] tracking-[-0.02em] text-ink transition-colors hover:text-accent",
                FOCUS_RING_NATIVE,
              )}
            >
              {displayedEntry.headword}
            </button>
            {preview.pronunciation || preview.partOfSpeech ? (
              <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-[15px] italic text-mute">
                {preview.pronunciation ? (
                  <span>{preview.pronunciation}</span>
                ) : null}
                {preview.pronunciation && preview.partOfSpeech ? (
                  <span aria-hidden>·</span>
                ) : null}
                {preview.partOfSpeech ? (
                  <span>{preview.partOfSpeech}</span>
                ) : null}
              </p>
            ) : null}
            {preview.etymology ? (
              <p className="m-0 text-[13px] leading-[1.55] text-mute">
                <span className="font-serif italic">Etym. </span>
                <span>{preview.etymology}</span>
              </p>
            ) : null}
          </div>

          <div className="min-w-0 space-y-4 lg:col-span-7">
            {preview.leadSenses.length > 0 ? (
              <ol className="m-0 list-none space-y-3 p-0">
                {preview.leadSenses.map(({ key, numLabel, sense }) => (
                  <li key={key} className="flex gap-3">
                    <span className="w-5 shrink-0 pt-0.5 text-right font-serif text-[16px] text-faint">
                      {numLabel}
                    </span>
                    <p className="m-0 min-w-0 flex-1 text-[15.5px] leading-[1.6] text-ink-2">
                      {sense.labels.length > 0 ? (
                        <span className="mr-1.5 italic text-mute">
                          ({sense.labels.map(cleanSenseLabel).join(", ")})
                        </span>
                      ) : null}
                      <span>{sense.definition}</span>
                    </p>
                  </li>
                ))}
              </ol>
            ) : preview.fallbackDefinition ? (
              <p className="m-0 text-[15.5px] leading-[1.6] text-ink-2">
                {preview.fallbackDefinition}
              </p>
            ) : null}

            {preview.featuredQuote ? (
              <figure className="m-0 pl-3.5">
                <blockquote className="m-0 font-serif text-[17px] italic leading-[1.45] text-ink">
                  <span aria-hidden>“</span>
                  <span>{preview.featuredQuote.text}</span>
                  <span aria-hidden>”</span>
                </blockquote>
                {preview.featuredQuote.author?.trim() ? (
                  <figcaption className="mt-0.5 text-[13px] text-mute">
                    — {preview.featuredQuote.author}
                  </figcaption>
                ) : null}
              </figure>
            ) : null}

            {preview.hasMoreSenses ? (
              <div>
                <button
                  type="button"
                  onClick={() =>
                    openDictionary?.({ word: displayedEntry.headword })
                  }
                  className={cn(
                    "cursor-pointer rounded-sm text-[13.5px] text-accent hover:underline",
                    FOCUS_RING_NATIVE,
                  )}
                >
                  Read full entry →
                </button>
              </div>
            ) : null}

            {randomError ? (
              <p role="status" className="m-0 text-[13px] text-hot">
                {randomError}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function InstallBanner({
  status,
  isInstalling,
  installErrorText,
  onInstall,
}: {
  status: DictionaryStatus;
  isInstalling: boolean;
  installErrorText: string | null;
  onInstall: () => void;
}) {
  const progressPct =
    typeof status.progress_pct === "number"
      ? Math.max(0, Math.min(100, status.progress_pct))
      : null;

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-sink px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="m-0 text-[14.5px] leading-[1.55] text-ink-2">
          {status.needs_rebuild
            ? "The local Webster's 1913 index needs to be rebuilt (~11 MB) for daily words and offline lookup."
            : "Install Webster's 1913 (~11 MB) for daily words and offline lookup."}
        </p>
        {isInstalling ? (
          <div className="max-w-[360px] space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between gap-2 text-[13px] text-ink">
              <span role="status">{describeInstallPhase(status.phase)}</span>
              {progressPct !== null ? (
                <span className="tabular-nums text-mute">{progressPct}%</span>
              ) : null}
            </div>
            <div
              role="progressbar"
              aria-label="Dictionary installation progress"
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
        ) : installErrorText ? (
          <p role="alert" className="m-0 text-[13.5px] text-hot">
            {installErrorText}
          </p>
        ) : null}
      </div>

      {!isInstalling ? (
        <div className="shrink-0">
          {installErrorText ? (
            <Button variant="secondary" size="sm" onPress={onInstall}>
              Retry
            </Button>
          ) : (
            <Button variant="primary" size="sm" onPress={onInstall}>
              <BookOpen aria-hidden size={14} />
              Install Webster&apos;s 1913
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Compact Mobile Today section showing today's Word of the Day or a quiet
 * one-line install/retry prompt, degrading silently when offline.
 */
export function MobileWordOfTheDay({ date }: { date: string }) {
  const openDictionary = useUiStore((s) => s.openDictionary);
  const surface = useDictionarySurfaceState(date);

  const preview = useMemo(
    () =>
      surface.kind === "ready" ? extractEntryPreview(surface.entry) : null,
    [surface],
  );

  if (surface.kind === "hidden" || surface.kind === "wotd_error") {
    return null;
  }

  const leadExcerpt =
    preview?.leadSenses[0]?.sense.definition.trim() ||
    preview?.fallbackDefinition ||
    "";

  return (
    <section className="flex flex-col gap-3">
      <Eyebrow
        label="Word of the Day"
        action={
          <EyebrowAction
            label="Open dictionary"
            onPress={() => openDictionary?.()}
          >
            Lookup →
          </EyebrowAction>
        }
      />

      {surface.kind === "install" ? (
        surface.isInstalling ? (
          <p role="status" className="m-0 ml-[17px] text-[14px] text-mute">
            {describeInstallPhase(surface.status.phase)}
            {typeof surface.status.progress_pct === "number"
              ? ` (${Math.max(0, Math.min(100, surface.status.progress_pct))}%)`
              : ""}
          </p>
        ) : surface.installErrorText ? (
          <div className="ml-[17px] flex flex-wrap items-center gap-3">
            <p role="alert" className="m-0 text-[13.5px] text-hot">
              {surface.installErrorText}
            </p>
            <Button variant="secondary" size="sm" onPress={surface.onInstall}>
              Retry
            </Button>
          </div>
        ) : (
          <button
            type="button"
            onClick={surface.onInstall}
            className={cn(
              "ml-[17px] inline-flex min-h-11 w-fit cursor-pointer items-center rounded-md text-left text-[15px] text-accent",
              FOCUS_RING_NATIVE,
            )}
          >
            Install Webster&apos;s 1913 →
          </button>
        )
      ) : surface.kind === "loading" ? (
        <p role="status" className="m-0 ml-[17px] text-[14px] text-mute">
          Loading today&apos;s word…
        </p>
      ) : preview ? (
        <button
          type="button"
          onClick={() => openDictionary?.({ word: surface.entry.headword })}
          className={cn(
            "ml-[17px] flex min-h-11 cursor-pointer flex-col gap-1 rounded-md py-1 text-left",
            FOCUS_RING_NATIVE,
          )}
        >
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-serif text-[26px] leading-[1.15] text-ink">
              {surface.entry.headword}
            </span>
            {preview.partOfSpeech ? (
              <span className="font-serif text-[14px] italic text-mute">
                {preview.partOfSpeech}
              </span>
            ) : null}
          </span>
          {leadExcerpt ? (
            <span className="line-clamp-3 text-[14.5px] leading-[1.55] text-ink-2">
              {leadExcerpt}
            </span>
          ) : null}
        </button>
      ) : null}
    </section>
  );
}
