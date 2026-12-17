import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useJournalToday } from "#/api/journal";
import { useAgenda } from "#/api/tasks";
import { greeting } from "#/components/codex/atrium-data";
import {
  useAtriumCalendar,
  weekProgress,
} from "#/components/codex/atrium-time";
import { FeedRiverPanel } from "#/components/codex/FeedRiverPanel";
import { useReadingRows } from "#/components/codex/ReadingContinues";
import { WeekProgress } from "#/components/codex/WeekProgress";
import { MobileWordOfTheDay } from "#/components/dictionary/WordOfTheDayPanel";
import { useFeatureFlags } from "#/components/FeatureFlagsProvider";
import {
  AgendaRow,
  Eyebrow,
  EyebrowAction,
} from "#/components/mobile/MobileParts";
import { agendaItemKey, journalExcerpt } from "#/components/mobile/mobile-data";
import { useClock } from "#/hooks/useClock";
import { useOpenTab } from "#/hooks/useOpenTab";
import { useOpenTodayJournal } from "#/hooks/useOpenTodayJournal";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { localDateKey } from "#/lib/time";
import { useUiStore } from "#/store/ui";

const DUE_LIMIT = 5;

function readingMeta(row: {
  progress?: number | null;
  pages?: number | null;
  author?: string | null;
}): string {
  if (row.progress != null && row.pages)
    return `p. ${row.progress} of ${row.pages}`;
  if (row.progress != null) return `p. ${row.progress}`;
  return row.author ?? "";
}

export function MobileToday() {
  const features = useFeatureFlags();
  const now = useClock();
  const today = localDateKey(now);
  const calendar = useAtriumCalendar(now);
  const currentWeekProgress = weekProgress(now);
  const openInscribe = useUiStore((s) => s.openInscribe);
  const openJournal = useOpenTodayJournal();
  const openTab = useOpenTab();
  const navigate = useNavigate();
  const { data: journal } = useJournalToday();
  const { data: agenda } = useAgenda(today);
  const reading = useReadingRows();

  const longDate = `${now.toLocaleDateString("en-GB", { weekday: "long" })} ${now.getDate()} ${now.toLocaleDateString("en-GB", { month: "long" })}`;
  const excerpt = journal?.body ? journalExcerpt(journal.body) : null;
  const due = [...(agenda?.overdue ?? []), ...(agenda?.today ?? [])].slice(
    0,
    DUE_LIMIT,
  );

  return (
    <div className="flex min-w-0 flex-col gap-5 pt-5 pr-[max(16px,env(safe-area-inset-right))] pb-8 pl-[max(16px,env(safe-area-inset-left))] text-ink">
      <header>
        <h1 className="text-[36px] font-black leading-[1.08] tracking-[-0.04em] text-balance">
          {greeting(now)}
        </h1>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-medium text-mute tabular-nums">
          <time
            dateTime={today}
            className="text-base font-bold tracking-[-0.02em] text-ink"
          >
            {longDate}
          </time>
          <WeekProgress week={calendar.week} progress={currentWeekProgress} />
        </div>
        <button
          type="button"
          onClick={openInscribe}
          className={cn(
            "mt-4 flex min-h-11 w-full items-center justify-center gap-2 bg-ink px-4 text-[15px] font-bold text-ground hover:underline active:opacity-85",
            FOCUS_RING_NATIVE,
          )}
        >
          <Plus aria-hidden size={17} />
          Capture a thought…
        </button>
      </header>

      <section className="flex flex-col gap-2">
        <Eyebrow
          label="Journal"
          action={
            <EyebrowAction label="Open journal" onPress={openJournal}>
              Open →
            </EyebrowAction>
          }
        />
        <p
          className={cn(
            "text-[17px] leading-[1.52] tracking-[-0.012em] wrap-anywhere",
            excerpt ? "text-ink-2" : "text-mute",
          )}
        >
          {excerpt ?? "Nothing written yet."}
        </p>
      </section>

      <section className="flex min-w-0 flex-col">
        <Eyebrow
          label="Due today"
          action={
            <EyebrowAction
              label="Open agenda"
              onPress={() => void navigate({ to: "/agenda" })}
            >
              Agenda →
            </EyebrowAction>
          }
        />
        {due.length === 0 ? (
          <p className="pt-2 text-base text-mute">Nothing due.</p>
        ) : (
          due.map((item) => (
            <AgendaRow key={agendaItemKey(item)} item={item} today={today} />
          ))
        )}
      </section>

      <MobileWordOfTheDay date={today} />

      {reading.length > 0 && (
        <section className="flex min-w-0 flex-col">
          <Eyebrow label="Continue reading" />
          {reading.map((row) => (
            <button
              key={row.id}
              type="button"
              onClick={() => openTab("page", row.path, row.title ?? row.path)}
              className={cn(
                "flex min-h-11 flex-col justify-center border-b border-rule py-2 text-left wrap-anywhere last:border-0 hover:bg-hover active:bg-hover",
                FOCUS_RING_NATIVE,
              )}
            >
              <span className="text-[17px] font-bold leading-snug tracking-[-0.02em]">
                {row.title ?? row.path}
              </span>
              <span className="text-[13px] text-mute tabular-nums">
                {readingMeta(row)}
              </span>
            </button>
          ))}
        </section>
      )}

      {features.feeds ? <FeedRiverPanel mobile /> : null}
    </div>
  );
}
