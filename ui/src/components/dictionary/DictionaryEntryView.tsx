import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DictionaryEntry,
  MatchKind,
  ParsedHomograph,
} from "#/api/dictionary";
import { Tick } from "#/components/codex/Tick";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import { formatDictUrl } from "#/lib/dictionaryLinks";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

export interface DictionaryEntryViewProps {
  entry: DictionaryEntry;
  matchedVia?: MatchKind;
  related?: string[];
  onSelectWord: (word: string) => void;
}

const CHIP_CLASS = cn(
  "cursor-pointer bg-sink px-3 py-1 text-[13px] text-ink-2 transition-colors hover:bg-accent-tint hover:text-accent",
  FOCUS_RING_NATIVE,
);

function dedupeWords(words: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of words) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function cleanSenseLabel(label: string): string {
  return label.trim().replace(/^\((.*)\)$/, "$1");
}

function cleanSubSenseLabel(label: string): string {
  return label.trim().replace(/\.$/, "");
}

function formatSenseNumber(
  number: string | null | undefined,
  index: number,
): string {
  const raw = number?.trim().replace(/\.$/, "");
  return `${raw || String(index + 1)}.`;
}

function splitRawParagraphs(
  rawText: string,
): Array<{ id: string; text: string }> {
  const counts = new Map<string, number>();
  return rawText
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
    .map((text) => {
      const seen = (counts.get(text) ?? 0) + 1;
      counts.set(text, seen);
      return { id: `${seen}:${text}`, text };
    });
}

function homographKey(homograph: ParsedHomograph): string {
  return [
    homograph.headword,
    homograph.part_of_speech ?? "",
    homograph.pronunciation ?? "",
    homograph.etymology ?? "",
    homograph.senses[0]?.definition ?? "",
  ].join("|");
}

function WordChipGroup({
  label,
  words,
  onSelectWord,
}: {
  label: string;
  words: string[];
  onSelectWord: (word: string) => void;
}) {
  const unique = useMemo(() => dedupeWords(words), [words]);
  if (unique.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[12.5px] text-mute">{label}</span>
      {unique.map((word) => (
        <button
          key={word}
          type="button"
          onClick={() => onSelectWord(word)}
          className={CHIP_CLASS}
        >
          {word}
        </button>
      ))}
    </div>
  );
}

function HomographHeader({
  headword,
  pronunciation,
  partOfSpeech,
  showHeadword = false,
}: {
  headword?: string;
  pronunciation?: string | null;
  partOfSpeech?: string | null;
  showHeadword?: boolean;
}) {
  const pron = pronunciation?.trim() ?? "";
  const pos = partOfSpeech?.trim() ?? "";
  const subHead = showHeadword ? (headword?.trim() ?? "") : "";
  if (!subHead && !pron && !pos) return null;

  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-[14px] text-mute">
      {subHead ? (
        <span className="font-[800] tracking-[-0.025em] text-[20px] leading-tight text-ink">
          {subHead}
        </span>
      ) : null}
      {pron ? <span className="text-ink-2">{pron}</span> : null}
      {pron && pos ? <span aria-hidden>·</span> : null}
      {pos ? (
        <span className="font-medium text-[16px] italic text-mute">{pos}</span>
      ) : null}
    </div>
  );
}

function EtymologyBlock({ etymology }: { etymology?: string | null }) {
  const trimmed = etymology?.trim();
  if (!trimmed) return null;
  return (
    <div className="bg-sink px-4 py-3 text-[13.5px] leading-[1.55] text-ink-2">
      <span className="font-medium italic text-mute">Etym. </span>
      <span>{trimmed}</span>
    </div>
  );
}

function HomographLinks({
  homograph,
  onSelectWord,
}: {
  homograph: ParsedHomograph;
  onSelectWord: (word: string) => void;
}) {
  const synonymNote = homograph.synonym_note?.trim();
  if (
    !synonymNote &&
    homograph.synonyms.length === 0 &&
    homograph.cross_references.length === 0
  ) {
    return null;
  }

  return (
    <div className="space-y-3">
      {synonymNote ? (
        <p className="text-[14px] leading-[1.6] text-ink-2">
          <span className="font-medium italic text-mute">Syn. </span>
          <span>{synonymNote}</span>
        </p>
      ) : null}
      <WordChipGroup
        label="Synonyms"
        words={homograph.synonyms}
        onSelectWord={onSelectWord}
      />
      <WordChipGroup
        label="See also"
        words={homograph.cross_references}
        onSelectWord={onSelectWord}
      />
    </div>
  );
}

function HomographSection({
  homograph,
  entry,
  homographCount,
  onSelectWord,
}: {
  homograph: ParsedHomograph;
  entry: DictionaryEntry;
  homographCount: number;
  onSelectWord: (word: string) => void;
}) {
  const pronunciation =
    homograph.pronunciation?.trim() ||
    (homographCount === 1 ? entry.pronunciation?.trim() : "") ||
    "";
  const partOfSpeech =
    homograph.part_of_speech?.trim() ||
    (homographCount === 1 ? entry.part_of_speech?.trim() : "") ||
    "";
  const showSubHeadword =
    homographCount > 1 &&
    homograph.headword.trim().length > 0 &&
    homograph.headword.trim() !== entry.headword.trim();

  return (
    <section className="space-y-4">
      <HomographHeader
        headword={homograph.headword}
        pronunciation={pronunciation}
        partOfSpeech={partOfSpeech}
        showHeadword={showSubHeadword}
      />
      <EtymologyBlock etymology={homograph.etymology} />

      <ol className="m-0 list-none space-y-4 p-0">
        {homograph.senses.map((sense, senseIndex) => (
          <li
            key={`${sense.number ?? senseIndex}-${sense.definition.slice(0, 24)}`}
            className="flex gap-3"
          >
            <span className="w-6 shrink-0 pt-0.5 text-right font-[800] tracking-[-0.025em] text-[16px] text-faint">
              {formatSenseNumber(sense.number, senseIndex)}
            </span>
            <div className="min-w-0 flex-1 space-y-2.5">
              <p className="text-[15.5px] leading-[1.65] text-ink">
                {sense.labels.length > 0 ? (
                  <span className="mr-1.5 italic text-mute">
                    ({sense.labels.map(cleanSenseLabel).join(", ")})
                  </span>
                ) : null}
                <span>{sense.definition}</span>
              </p>

              {sense.sub_senses.length > 0 ? (
                <ol className="m-0 list-none space-y-1.5 pl-4">
                  {sense.sub_senses.map((sub) => (
                    <li
                      key={`${sub.label}-${sub.definition}`}
                      className="flex gap-2.5 text-[14.5px] leading-[1.6] text-ink-2"
                    >
                      <span className="shrink-0 font-medium italic text-mute">
                        {cleanSubSenseLabel(sub.label)}.
                      </span>
                      <span className="min-w-0 flex-1">{sub.definition}</span>
                    </li>
                  ))}
                </ol>
              ) : null}

              {sense.quotes.length > 0 ? (
                <div className="space-y-2 pt-0.5">
                  {sense.quotes.map((quote) => (
                    <figure
                      key={`${quote.author ?? ""}-${quote.text}`}
                      className="m-0 pl-3.5"
                    >
                      <blockquote className="m-0 font-medium text-[17px] italic leading-[1.45] text-ink">
                        <span aria-hidden>“</span>
                        <span>{quote.text}</span>
                        <span aria-hidden>”</span>
                      </blockquote>
                      {quote.author?.trim() ? (
                        <figcaption className="mt-0.5 text-[13px] text-mute">
                          — {quote.author}
                        </figcaption>
                      ) : null}
                    </figure>
                  ))}
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>

      <HomographLinks homograph={homograph} onSelectWord={onSelectWord} />
    </section>
  );
}

/**
 * Formatted Webster's 1913 dictionary entry view with Stone & Lamp editorial
 * typography, clickable cross-reference/synonym chips, and Markdown link copy.
 */
export function DictionaryEntryView({
  entry,
  matchedVia,
  related,
  onSelectWord,
}: DictionaryEntryViewProps) {
  const entryKey = `${entry.id}:${entry.headword}`;
  const [copiedForKey, setCopiedForKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copied = copiedForKey === entryKey;

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const handleCopyLink = useCallback(async () => {
    if (!navigator.clipboard?.writeText) return;
    // Use normalized lowercase headword for portable dict: links while preserving the entry display label.
    const target = entry.normalized.trim() || entry.headword.toLowerCase();
    const markdown = `[${entry.headword}](${formatDictUrl(target)})`;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopiedForKey(entryKey);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedForKey(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }, [entry.headword, entry.normalized, entryKey]);

  const hasAnySenses = entry.homographs.some((h) => h.senses.length > 0);
  const fallbackPronunciation =
    entry.pronunciation?.trim() ||
    entry.homographs
      .find((h) => h.pronunciation?.trim())
      ?.pronunciation?.trim() ||
    "";
  const fallbackPos =
    entry.part_of_speech?.trim() ||
    entry.homographs
      .find((h) => h.part_of_speech?.trim())
      ?.part_of_speech?.trim() ||
    "";
  const rawParagraphs = useMemo(
    () => splitRawParagraphs(entry.raw_text),
    [entry.raw_text],
  );

  const remainingRelated = useMemo(() => {
    if (!related || related.length === 0) return [];
    const shown = new Set<string>();
    for (const h of entry.homographs) {
      for (const word of h.synonyms) {
        const key = word.trim().toLowerCase();
        if (key) shown.add(key);
      }
      for (const word of h.cross_references) {
        const key = word.trim().toLowerCase();
        if (key) shown.add(key);
      }
    }
    return dedupeWords(related).filter(
      (word) => !shown.has(word.toLowerCase()),
    );
  }, [entry.homographs, related]);

  return (
    <article className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-black tracking-[-0.04em] text-[38px] leading-[1.05] tracking-[-0.02em] text-ink">
            {entry.headword}
          </h2>
          {matchedVia && matchedVia !== "exact" ? (
            <p className="mt-1.5 flex items-center gap-2 text-[13px] text-mute">
              <Tick variant="faint" />
              <span>Matched via {matchedVia}</span>
            </p>
          ) : null}
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          onPress={() => void handleCopyLink()}
        >
          {copied ? (
            <Check aria-hidden size={13} />
          ) : (
            <Copy aria-hidden size={13} />
          )}
          {copied ? "Copied" : "Copy dict: link"}
        </Button>
      </header>

      {hasAnySenses ? (
        <div className="space-y-6">
          {entry.homographs.map((homograph) => (
            <HomographSection
              key={homographKey(homograph)}
              homograph={homograph}
              entry={entry}
              homographCount={entry.homographs.length}
              onSelectWord={onSelectWord}
            />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <HomographHeader
            pronunciation={fallbackPronunciation}
            partOfSpeech={fallbackPos}
          />
          {rawParagraphs.length > 0 ? (
            <div className="space-y-3">
              {rawParagraphs.map((paragraph) => (
                <p
                  key={paragraph.id}
                  className="whitespace-pre-line text-[15.5px] leading-[1.68] text-ink"
                >
                  {paragraph.text}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-[14px] text-mute">
              No definition text available.
            </p>
          )}
          {entry.homographs.map((homograph) => (
            <div key={`meta-${homographKey(homograph)}`} className="space-y-3">
              <EtymologyBlock etymology={homograph.etymology} />
              <HomographLinks
                homograph={homograph}
                onSelectWord={onSelectWord}
              />
            </div>
          ))}
        </div>
      )}

      <WordChipGroup
        label="Related"
        words={remainingRelated}
        onSelectWord={onSelectWord}
      />
    </article>
  );
}
